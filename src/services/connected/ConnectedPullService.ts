/**
 * Reads back what the books did (`connected.pull` outbox topic), for every organisation with a live
 * Xero link, whether or not it sends records to Xero.
 *
 *  - A payment made in Xero on a linked invoice or bill becomes a payment here through the existing
 *    `allocateSettlement` path, keyed on Xero's payment id, so it is applied once. Payments that
 *    were sent from here are already linked and are skipped. It reduces what is owed here; it does
 *    not mark the pay link paid.
 *  - An invoice voided in Xero cancels the amount owed here (`setObligationStatus`); the cancel is
 *    not sent back.
 *  - A sales invoice made in Xero and not linked here yet goes through the same importer as
 *    "Bring in from Xero" (`AccountsImportService.commit`): it lands on the job it matches as the
 *    client invoice, and is added to Money in unless that job already has its bill. Unlinked bills
 *    are read and left alone.
 *  - Triggers: a signed Xero webhook (it only says "something changed": the record is fetched),
 *    a changes-since read every 15 minutes with 15 minutes of overlap, and a nightly reconcile of
 *    every linked record still open here.
 */
import { ConnectedWriteError, type AccountsWriter, type ExternalDocumentState } from '../../integrations/connected/types'
import { verifyXeroSignature, xeroLiveAdapter } from '../../integrations/connected/xeroApi'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { rootLogger } from '../../utils/pinoLogger'
import { accountsImportService } from '../AccountsImportService'
import { businessTransactionService } from '../BusinessTransactionService'
import { workEventService } from '../WorkEventService'
import { DispatchError, outboxService } from '../OutboxService'

import { connectedCapabilityService } from './ConnectedCapabilityService'
import { connectedPushService } from './ConnectedPushService'
import { READ_BACK_SETTLEMENT, connectedSendingRules, type SendProvider } from './ConnectedSendingRules'
import { externalConnectionService } from './ExternalConnectionService'

const logger = rootLogger.child({ module: 'ConnectedPullService' })

const OVERLAP_MS = 15 * 60_000
const RECONCILE_EVERY_MS = 24 * 60 * 60_000
/** The first read of an organisation that never sent: invoices changed in the last 30 days. */
const FIRST_READ_MS = 30 * 24 * 60 * 60_000

interface PullPayload {
  tenantId: string
  provider?: SendProvider
  ids?: string[]
  reconcile?: boolean
}

export interface PullResult {
  read: number
  payments: number
  voided: number
  differences: number
  /** Sales invoices not linked here before, brought in this read. */
  brought?: number
}

export class ConnectedPullService {
  private db() {
    return DatabaseManager.getDatabase()
  }

  private writer(orgTenantId: string, provider: SendProvider): Promise<AccountsWriter> {
    return connectedPushService.writerFor(orgTenantId, provider)
  }

  /** Outbox handler. */
  public async handle(payload: PullPayload): Promise<void> {
    try {
      if (payload.reconcile) await this.reconcile(payload.tenantId, payload.provider || 'xero')
      else await this.pull(payload.tenantId, { ids: payload.ids, provider: payload.provider || 'xero' })
    } catch (error: any) {
      const disposition = error instanceof ConnectedWriteError ? error.disposition : error?.status === 409 ? 'permanent' : 'retry'
      throw new DispatchError(String(error?.message || 'Xero could not be read.').slice(0, 300), disposition)
    }
  }

  /** Changes since the last read (with overlap), or exactly these Xero ids. */
  public async pull(orgTenantId: string, options: { ids?: string[]; provider?: SendProvider } = {}): Promise<PullResult> {
    const provider = options.provider || 'xero'
    if (!connectedSendingRules.connected(orgTenantId, provider)) return { read: 0, payments: 0, voided: 0, differences: 0 }
    const writer = await this.writer(orgTenantId, provider)
    const started = new Date().toISOString()
    const state = connectedSendingRules.linkState(orgTenantId, provider)
    const sendFrom = connectedSendingRules.settings(orgTenantId, provider)?.sendFrom
    const since = state.changesSince
      ? new Date(Date.parse(state.changesSince) - OVERLAP_MS).toISOString()
      : sendFrom
        ? `${sendFrom}T00:00:00`
        : new Date(Date.parse(started) - FIRST_READ_MS).toISOString()
    const documents = options.ids?.length ? await writer.changedSince(undefined, options.ids) : await writer.changedSince(since)
    const result = this.applyAll(orgTenantId, provider, documents)
    result.brought = this.bringIn(orgTenantId, provider, documents)
    if (!options.ids?.length) connectedSendingRules.saveLinkState(orgTenantId, provider, { changesSince: started })
    if (result.payments || result.voided) this.log(orgTenantId, provider, 'read_back', result)
    return result
  }

  /** Sales invoices with no link here, through the same importer as "Bring in from Xero". */
  private bringIn(orgTenantId: string, provider: SendProvider, documents: ExternalDocumentState[]): number {
    const unlinked = documents.flatMap((state) => {
      const document = state.document
      if (state.direction !== 'sales' || !document || document.documentType !== 'sales') return []
      if (document.state === 'draft' || document.state === 'voided') return []
      const link = connectedCapabilityService.find({ orgTenantId, provider, capability: 'customer_invoicing', externalType: 'invoice', externalId: state.externalId })
      return link?.syncStatus === 'linked' ? [] : [document]
    })
    if (unlinked.length === 0) return 0
    const records = unlinked.map((document, index) => ({ ...document, row: index + 1 }))
    try {
      return accountsImportService.commit(orgTenantId, 'xero_invoices', xeroLiveAdapter(records)).added
    } catch (error: any) {
      logger.warn({ orgTenantId, count: records.length, error: error?.message }, 'Invoices read from Xero were not brought in')
      return 0
    }
  }

  /** Every linked record still open here, checked against the books. Differences go in the sync log. */
  public async reconcile(orgTenantId: string, provider: SendProvider = 'xero'): Promise<PullResult> {
    const total: PullResult = { read: 0, payments: 0, voided: 0, differences: 0 }
    if (!connectedSendingRules.connected(orgTenantId, provider)) return total
    const rows = this.db()
      .prepare(
        `SELECT DISTINCT l.external_id FROM external_record_links l
          WHERE l.org_tenant_id = ? AND l.provider = ? AND l.sync_status = 'linked' AND l.external_type IN ('invoice', 'bill')
            AND EXISTS (SELECT 1 FROM financial_obligations o
                         WHERE (o.id = COALESCE(json_extract(l.metadata, '$.obligationId'), l.local_id)
                                OR (l.local_type = 'ap_invoice' AND o.source_type = 'ap_invoice' AND o.source_id = l.local_id))
                           AND o.tenant_id = l.org_tenant_id AND o.status NOT IN ('settled', 'cancelled'))`,
      )
      .all(orgTenantId, provider) as Array<{ external_id: string }>
    const ids = rows.map((row) => row.external_id).filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id))
    const writer = ids.length ? await this.writer(orgTenantId, provider) : undefined
    for (let index = 0; writer && index < ids.length; index += 40) {
      const part = this.applyAll(orgTenantId, provider, await writer.changedSince(undefined, ids.slice(index, index + 40)), true)
      total.read += part.read
      total.payments += part.payments
      total.voided += part.voided
      total.differences += part.differences
    }
    connectedSendingRules.saveLinkState(orgTenantId, provider, { reconciledAt: new Date().toISOString() })
    this.log(orgTenantId, provider, 'reconcile', total)
    return total
  }

  /** Every 15 minutes: read changes for each organisation with a live Xero link, and reconcile once a day. */
  public sweep(now = Date.now()): number {
    let queued = 0
    for (const orgTenantId of connectedSendingRules.connectedOrganisations('xero')) {
      const bucket = Math.floor(now / OVERLAP_MS)
      outboxService.enqueue({ topic: 'connected.pull', aggregateKey: orgTenantId, dedupeKey: `pull:xero:${orgTenantId}:${bucket}`, payload: { tenantId: orgTenantId, provider: 'xero' } })
      const reconciledAt = connectedSendingRules.linkState(orgTenantId, 'xero').reconciledAt
      if (!reconciledAt || now - Date.parse(reconciledAt) >= RECONCILE_EVERY_MS) {
        const dayKey = new Date(now).toISOString().slice(0, 10)
        outboxService.enqueue({
          topic: 'connected.pull',
          aggregateKey: orgTenantId,
          dedupeKey: `reconcile:xero:${orgTenantId}:${dayKey}`,
          payload: { tenantId: orgTenantId, provider: 'xero', reconcile: true },
        })
      }
      queued += 1
    }
    return queued
  }

  /**
   * Xero's webhook. An empty event list is Xero's "intent to receive" check. Each event only names
   * a record, which is then read; payments are found by reading changed invoices.
   */
  public webhook(rawBody: Buffer | undefined, signature: string | undefined): { accepted: boolean; queued: number } {
    const key = process.env.XERO_WEBHOOK_KEY?.trim() || ''
    if (!rawBody || !verifyXeroSignature(rawBody, signature, key)) return { accepted: false, queued: 0 }
    let events: Array<Record<string, any>> = []
    try {
      const parsed = JSON.parse(rawBody.toString('utf8'))
      events = Array.isArray(parsed?.events) ? parsed.events : []
    } catch {
      return { accepted: true, queued: 0 }
    }
    let queued = 0
    for (const event of events) {
      const orgTenantId = externalConnectionService.orgForXeroTenant(String(event.tenantId || ''))
      if (!orgTenantId || !connectedSendingRules.connected(orgTenantId, 'xero')) continue
      const category = String(event.eventCategory || '').toUpperCase()
      const resourceId = String(event.resourceId || '')
      const at = String(event.eventDateUtc || '')
      if (category === 'INVOICE' && resourceId) {
        outboxService.enqueue({
          topic: 'connected.pull',
          aggregateKey: orgTenantId,
          dedupeKey: `pull:xero:${resourceId}:${at}`,
          payload: { tenantId: orgTenantId, provider: 'xero', ids: [resourceId] },
        })
        queued += 1
      } else if (category === 'PAYMENT') {
        // A payment changes its invoice's update time; the changes read finds it.
        outboxService.enqueue({
          topic: 'connected.pull',
          aggregateKey: orgTenantId,
          dedupeKey: `pull:xero:payment:${resourceId}:${at}`,
          payload: { tenantId: orgTenantId, provider: 'xero' },
        })
        queued += 1
      }
    }
    return { accepted: true, queued }
  }

  private applyAll(orgTenantId: string, provider: SendProvider, documents: ExternalDocumentState[], compare = false): PullResult {
    const result: PullResult = { read: documents.length, payments: 0, voided: 0, differences: 0 }
    for (const document of documents) {
      try {
        const applied = this.apply(orgTenantId, provider, document)
        result.payments += applied.payments
        result.voided += applied.voided ? 1 : 0
        if (compare && applied.obligationId) {
          const ob = connectedSendingRules.obligation(applied.obligationId)
          if (ob && ob.status !== 'cancelled' && Math.abs(Number(ob.balance_due) - document.due) >= 0.01) result.differences += 1
        }
      } catch (error: any) {
        result.differences += 1
        logger.warn({ orgTenantId, externalId: document.externalId, error: error?.message }, 'Read-back skipped a record')
      }
    }
    return result
  }

  private obligationFor(orgTenantId: string, provider: SendProvider, document: ExternalDocumentState): { obligationId: string; capability: 'customer_invoicing' | 'supplier_bills'; externalType: string } | undefined {
    const externalType = document.direction === 'sales' ? 'invoice' : 'bill'
    const capability = document.direction === 'sales' ? 'customer_invoicing' : 'supplier_bills'
    const link = connectedCapabilityService.find({ orgTenantId, provider, capability, externalType, externalId: document.externalId })
    if (!link?.localId || link.syncStatus !== 'linked') return undefined
    if (typeof link.metadata.obligationId === 'string') return { obligationId: link.metadata.obligationId, capability, externalType }
    if (link.localType === 'obligation') return { obligationId: link.localId, capability, externalType }
    if (link.localType === 'ap_invoice') {
      const row = this.db()
        .prepare(`SELECT id FROM financial_obligations WHERE tenant_id = ? AND direction = 'payable' AND source_type = 'ap_invoice' AND source_id = ? LIMIT 1`)
        .get(orgTenantId, link.localId) as { id: string } | undefined
      return row ? { obligationId: row.id, capability, externalType } : undefined
    }
    return undefined
  }

  private apply(orgTenantId: string, provider: SendProvider, document: ExternalDocumentState): { payments: number; voided: boolean; obligationId?: string } {
    const target = this.obligationFor(orgTenantId, provider, document)
    if (!target) return { payments: 0, voided: false }
    const ob = connectedSendingRules.obligation(target.obligationId)
    if (!ob || ob.tenant_id !== orgTenantId) return { payments: 0, voided: false }
    let payments = 0
    for (const payment of document.payments) {
      const ref = { orgTenantId, provider, capability: target.capability, externalType: 'payment', externalId: payment.externalId }
      if (connectedCapabilityService.find(ref)?.syncStatus === 'linked') continue
      try {
        const allocationId = businessTransactionService.allocateSettlement({
          obligationId: ob.id,
          settlementType: READ_BACK_SETTLEMENT,
          settlementId: payment.externalId,
          amount: payment.amount,
          metadata: { from: provider, paidOn: payment.date, number: document.number },
        })
        if (allocationId) {
          connectedCapabilityService.link(ref, { type: 'allocation', id: allocationId }, { obligationId: ob.id, amount: payment.amount, readBack: true })
          payments += 1
          workEventService.record({
            orgTenantId,
            caseId: ob.id,
            caseKind: target.capability,
            activity: 'books.read_back',
            source: provider,
            outsideId: payment.externalId,
            detail: document.number,
          })
        }
      } catch (error: any) {
        connectedCapabilityService.failed(ref, String(error?.message || 'The payment could not be applied.'))
      }
    }
    let voided = false
    if (document.state === 'voided' && ob.status !== 'cancelled' && Number(ob.balance_due) > 0) {
      const link = connectedCapabilityService.find({ orgTenantId, provider, capability: target.capability, externalType: target.externalType, externalId: document.externalId })
      if (link?.localType && link.localId) {
        connectedCapabilityService.link(
          { orgTenantId, provider, capability: target.capability, externalType: target.externalType, externalId: document.externalId },
          { type: link.localType, id: link.localId },
          { ...link.metadata, voidedThere: true },
        )
      }
      businessTransactionService.setObligationStatus(ob.id, 'cancelled')
      voided = true
      workEventService.record({
        orgTenantId,
        caseId: ob.id,
        caseKind: target.capability,
        activity: 'books.read_back',
        source: provider,
        outsideId: `void:${document.externalId}`,
        detail: document.number,
      })
    }
    return { payments, voided, obligationId: ob.id }
  }

  private log(orgTenantId: string, provider: SendProvider, kind: 'read_back' | 'reconcile', result: PullResult) {
    connectedCapabilityService.recordRun({
      orgTenantId,
      provider,
      capability: 'customer_invoicing',
      how: 'api',
      kind,
      added: result.payments + result.voided,
      alreadyThere: Math.max(0, result.read - result.payments - result.voided),
      problems: result.differences,
      nameHolder: false,
    })
  }
}

export const connectedPullService = new ConnectedPullService()
