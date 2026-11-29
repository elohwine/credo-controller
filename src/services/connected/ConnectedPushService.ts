/**
 * Sends a money event to the holder of its job (`connected.push` outbox topic, queued by
 * `ConnectedSendingRules.queue` beside the journal): an amount owed becomes an invoice or a bill,
 * a payment taken here becomes a payment against it, a cancel becomes a void. The outbox dedupe
 * key is the idempotency key, so a retry returns the first result instead of a second record.
 * Each result is a record link (`external_record_links`) and one line in the sync log.
 */
import { createHash } from 'crypto'

import { ConnectedWriteError, type AccountsWriter } from '../../integrations/connected/types'
import { xeroWriter } from '../../integrations/connected/xeroApi'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { DispatchError } from '../OutboxService'

import { workEventService } from '../WorkEventService'
import { connectedCapabilityService } from './ConnectedCapabilityService'
import {
  connectedSendingRules,
  type SendEventKind,
  type SendItem,
  type SendProvider,
  type SendingObligation,
} from './ConnectedSendingRules'
import { externalConnectionService } from './ExternalConnectionService'

const MAX_ATTEMPTS = 5

interface PushPayload {
  kind: SendEventKind
  id: string
  tenantId: string
  provider?: SendProvider
}

function parse(value: string | null | undefined): Record<string, any> {
  try {
    const parsed = JSON.parse(value || '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

const day = (value: string | null | undefined) => String(value || new Date().toISOString()).slice(0, 10)

export class ConnectedPushService {
  /** Tests replace this; the server reads the organisation's live link. */
  public writerFor: (orgTenantId: string, provider: SendProvider) => Promise<AccountsWriter> = async (orgTenantId) =>
    xeroWriter(await externalConnectionService.xeroAccessFor(orgTenantId))

  private db() {
    return DatabaseManager.getDatabase()
  }

  /** Outbox handler. Throws `DispatchError` so the outbox retries or stops. */
  public async send(payload: PushPayload): Promise<void> {
    const provider = payload.provider || 'xero'
    const item = connectedSendingRules.item(payload.tenantId, provider, payload.kind, payload.id)
    if (!item || item.status === 'sent' || item.status === 'skipped') return
    try {
      const writer = await this.writerFor(payload.tenantId, provider)
      const outcome = await this.run(writer, item)
      if (outcome === 'skipped') {
        connectedSendingRules.mark(item.id, { status: 'skipped' })
        return
      }
      connectedSendingRules.mark(item.id, { status: 'sent', externalId: outcome.externalId, externalNumber: outcome.number, attempt: true })
      this.log(item, { added: 1, problems: 0 })
      workEventService.record({
        orgTenantId: item.orgTenantId,
        caseId: item.obligationId,
        caseKind: item.eventKind,
        activity: 'books.sent',
        source: item.provider,
        outsideId: `${item.eventKind}:${outcome.externalId}`,
        detail: outcome.number,
      })
    } catch (error: any) {
      const disposition = error instanceof ConnectedWriteError ? error.disposition : error?.status === 409 ? 'permanent' : 'retry'
      const message = String(error?.message || 'Could not be sent.').slice(0, 300)
      const finalTry = disposition === 'permanent' || item.attempts + 1 >= MAX_ATTEMPTS
      connectedSendingRules.mark(item.id, { status: finalTry ? 'failed' : 'waiting', error: message, attempt: true })
      if (finalTry) this.log(item, { added: 0, problems: 1 })
      throw new DispatchError(message, finalTry ? 'permanent' : 'retry')
    }
  }

  private async run(writer: AccountsWriter, item: SendItem): Promise<{ externalId: string; number?: string } | 'skipped'> {
    const ob = connectedSendingRules.obligation(item.obligationId)
    if (!ob) return 'skipped'
    if (item.eventKind === 'obligation') {
      if (this.isQuote(ob.id)) return 'skipped'
      return this.sendDocument(writer, item, ob)
    }
    if (item.eventKind === 'allocation') return this.sendPayment(writer, item, ob)
    return this.sendVoid(writer, item, ob)
  }

  /** A quote asks for money but is not a debt until the client pays it. */
  private isQuote(obligationId: string): boolean {
    try {
      const link = this.db()
        .prepare(`SELECT metadata FROM payment_links WHERE obligation_id = ? ORDER BY created_at DESC LIMIT 1`)
        .get(obligationId) as { metadata?: string } | undefined
      return parse(link?.metadata).kind === 'quote'
    } catch {
      return false
    }
  }

  private async contactFor(writer: AccountsWriter, ob: SendingObligation, sales: boolean): Promise<string> {
    const supplier = sales ? undefined : this.supplierBill(ob.source_id)
    const name = String(ob.counterparty_name || supplier?.name || (sales ? 'Customer' : 'Supplier')).trim()
    const ref = String(ob.counterparty_ref || '').trim()
    const email = ref.includes('@') ? ref.toLowerCase() : supplier?.email?.toLowerCase()
    const key = (email || name).toLowerCase()
    const known = connectedCapabilityService
      .linksFor(ob.tenant_id, 'counterparty', key)
      .find((link) => link.provider === writer.provider && link.externalType === 'contact' && link.syncStatus === 'linked')
    if (known) return known.externalId
    const hash = createHash('sha256').update(`${ob.tenant_id}:${key}`).digest('hex').slice(0, 32)
    const contact = await writer.ensureContact({ name, email, direction: sales ? 'sales' : 'purchases' }, `contact:${hash}`)
    connectedCapabilityService.link(
      { orgTenantId: ob.tenant_id, provider: writer.provider, capability: sales ? 'customer_invoicing' : 'supplier_bills', externalType: 'contact', externalId: contact.externalId },
      { type: 'counterparty', id: key },
      { name: contact.name },
    )
    return contact.externalId
  }

  private supplierBill(apInvoiceId: string): { name?: string; email?: string; number?: string } | undefined {
    try {
      const row = this.db()
        .prepare(
          `SELECT i.invoice_ref, s.supplier_name, s.supplier_email FROM ap_invoices i
           LEFT JOIN ap_suppliers s ON s.id = i.supplier_id WHERE i.id = ?`,
        )
        .get(apInvoiceId) as { invoice_ref?: string; supplier_name?: string; supplier_email?: string } | undefined
      if (!row) return undefined
      return { name: row.supplier_name || undefined, email: row.supplier_email || undefined, number: row.invoice_ref || undefined }
    } catch {
      return undefined
    }
  }

  private async sendDocument(writer: AccountsWriter, item: SendItem, ob: SendingObligation): Promise<{ externalId: string; number?: string }> {
    const existing = connectedSendingRules.documentThere(ob, item.provider)
    if (existing) return { externalId: existing, number: item.externalNumber }
    const settings = connectedSendingRules.settings(ob.tenant_id, item.provider) || {}
    const sales = ob.direction === 'receivable'
    const contactId = await this.contactFor(writer, ob, sales)
    const document = {
      direction: sales ? ('sales' as const) : ('purchases' as const),
      contactId,
      number: sales ? undefined : this.supplierBill(ob.source_id)?.number || parse(ob.metadata).invoiceNumber || undefined,
      reference: ob.reference || ob.id,
      description: ob.description || (sales ? 'Invoice' : 'Bill'),
      date: day(ob.created_at),
      dueDate: ob.due_date ? day(ob.due_date) : undefined,
      total: Math.round(Number(ob.original_amount) * 100) / 100,
      currency: ob.currency,
      accountCode: sales ? settings.salesAccount : settings.purchaseAccount,
      taxType: sales ? settings.salesTaxType : settings.purchaseTaxType,
    }
    const made = sales ? await writer.createInvoice(document, item.idempotencyKey) : await writer.createBill(document, item.idempotencyKey)
    connectedCapabilityService.link(
      { orgTenantId: ob.tenant_id, provider: writer.provider, capability: item.capability, externalType: sales ? 'invoice' : 'bill', externalId: made.externalId },
      sales ? { type: 'obligation', id: ob.id } : { type: 'ap_invoice', id: ob.source_id },
      { number: made.number, sentFromHere: true, obligationId: ob.id, total: document.total },
    )
    return made
  }

  private async sendPayment(writer: AccountsWriter, item: SendItem, ob: SendingObligation): Promise<{ externalId: string } | 'skipped'> {
    const allocation = this.db().prepare(`SELECT * FROM settlement_allocations WHERE id = ?`).get(item.localId) as Record<string, any> | undefined
    const settings = connectedSendingRules.settings(ob.tenant_id, item.provider)
    if (!allocation || allocation.status !== 'applied' || !settings?.paymentAccount) return 'skipped'
    let documentId = connectedSendingRules.documentThere(ob, item.provider)
    if (!documentId) {
      // Paid before its invoice was sent (a quote, or a send still waiting): send the invoice first.
      const own = connectedSendingRules.ensureItem({
        orgTenantId: ob.tenant_id,
        provider: item.provider,
        capability: item.capability,
        kind: 'obligation',
        localId: ob.id,
        obligationId: ob.id,
      })
      const made = await this.sendDocument(writer, own, ob)
      connectedSendingRules.mark(own.id, { status: 'sent', externalId: made.externalId, externalNumber: made.number, attempt: true })
      documentId = made.externalId
    }
    const payment = await writer.recordPayment(
      {
        documentId,
        amount: Math.round(Number(allocation.amount) * 100) / 100,
        date: day(allocation.applied_at),
        accountCode: settings.paymentAccount,
        reference: `Paid here: ${allocation.settlement_type}`,
      },
      item.idempotencyKey,
    )
    connectedCapabilityService.link(
      { orgTenantId: ob.tenant_id, provider: writer.provider, capability: item.capability, externalType: 'payment', externalId: payment.externalId },
      { type: 'allocation', id: item.localId },
      { obligationId: ob.id, amount: Number(allocation.amount), sentFromHere: true },
    )
    return payment
  }

  private async sendVoid(writer: AccountsWriter, item: SendItem, ob: SendingObligation): Promise<{ externalId: string } | 'skipped'> {
    const documentId = connectedSendingRules.documentThere(ob, item.provider)
    if (!documentId) return 'skipped'
    const capability = item.capability
    const externalType = ob.direction === 'receivable' ? 'invoice' : 'bill'
    const link = connectedCapabilityService.find({ orgTenantId: ob.tenant_id, provider: writer.provider, capability, externalType, externalId: documentId })
    // Voided over there first: the cancel here came from reading it back.
    if (link?.metadata?.voidedThere) return 'skipped'
    await writer.void(documentId, item.idempotencyKey)
    if (link?.localType && link.localId) {
      connectedCapabilityService.link(
        { orgTenantId: ob.tenant_id, provider: writer.provider, capability, externalType, externalId: documentId },
        { type: link.localType, id: link.localId },
        { ...link.metadata, voided: true },
      )
    }
    return { externalId: documentId }
  }

  private log(item: SendItem, counts: { added: number; problems: number }) {
    connectedCapabilityService.recordRun({
      orgTenantId: item.orgTenantId,
      provider: item.provider,
      capability: item.capability,
      how: 'api',
      kind: `send_${item.eventKind}`,
      added: counts.added,
      alreadyThere: 0,
      problems: counts.problems,
      nameHolder: false,
    })
  }
}

export const connectedPushService = new ConnectedPushService()
