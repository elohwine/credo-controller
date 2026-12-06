/**
 * When a record made here is sent to the system that keeps the books (Xero first).
 *
 *  - Nothing is sent until an owner or admin turns sending on (`send_from`) and the connection
 *    was approved with the write scopes. Every other organisation keeps today's branch.
 *  - Only the job's holder receives it: customer invoices when Xero holds customer invoicing,
 *    supplier bills when Xero holds supplier bills. Branches on the record, never the screen:
 *    receivables of `field_job`, `sale`, `fee_assessment`, `collection_plan`; payables from a
 *    supplier invoice (`ap_invoice`). Payroll, payouts, expense claims and advances are not sent.
 *  - A record that came from the other system (imported, or a payment read back) never goes back.
 *  - Once sent, the amount is not changed on both sides: a change here is a cancel (a void there)
 *    and a new record, which is how amounts owed already work.
 *
 * Kept free of the importers and the HTTP client, so `BusinessTransactionService` can ask it.
 */
import { randomUUID } from 'crypto'

import type { ConnectedCapability } from '../../config/connectedCapabilities'
import { XERO_SEND_SCOPES } from '../../integrations/connected/xeroApi'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { outboxService } from '../OutboxService'

import { connectedCapabilityService } from './ConnectedCapabilityService'

export type SendEventKind = 'obligation' | 'allocation' | 'cancel'
export type SendProvider = 'xero'

export const SENDABLE_SALES = new Set(['field_job', 'sale', 'fee_assessment', 'collection_plan'])
export const SENDABLE_PAYABLES = new Set(['ap_invoice'])
/** Payments that came from the books themselves. */
export const READ_BACK_SETTLEMENT = 'xero_payment'

export interface SendingSettings {
  salesAccount?: string
  purchaseAccount?: string
  salesTaxType?: string
  purchaseTaxType?: string
  /** Bank account code in the other system where payments taken here land. Empty: payments are not sent. */
  paymentAccount?: string
  /** First day whose records are sent. Empty: sending is off. */
  sendFrom?: string
}

export interface SendItem {
  id: string
  orgTenantId: string
  provider: SendProvider
  capability: ConnectedCapability
  eventKind: SendEventKind
  localId: string
  obligationId: string
  idempotencyKey: string
  status: 'waiting' | 'sent' | 'failed' | 'skipped'
  externalId?: string
  externalNumber?: string
  attempts: number
  lastError?: string
  updatedAt: string
}

export interface SendingObligation {
  id: string
  tenant_id: string
  direction: 'payable' | 'receivable'
  description: string
  original_amount: number
  balance_due: number
  currency: string
  status: string
  source_type: string
  source_id: string
  counterparty_ref: string | null
  counterparty_name: string | null
  due_date: string | null
  metadata: string | null
  created_at: string
  transaction_type: string | null
  reference: string | null
}

type ItemRow = {
  id: string
  org_tenant_id: string
  provider: SendProvider
  capability: ConnectedCapability
  event_kind: SendEventKind
  local_id: string
  obligation_id: string
  idempotency_key: string
  status: SendItem['status']
  external_id: string | null
  external_number: string | null
  attempts: number
  last_error: string | null
  updated_at: string
}

const clean = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 50) : undefined)

function parse(value: string | null | undefined): Record<string, any> {
  try {
    const parsed = JSON.parse(value || '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function toItem(row: ItemRow): SendItem {
  return {
    id: row.id,
    orgTenantId: row.org_tenant_id,
    provider: row.provider,
    capability: row.capability,
    eventKind: row.event_kind,
    localId: row.local_id,
    obligationId: row.obligation_id,
    idempotencyKey: row.idempotency_key,
    status: row.status,
    externalId: row.external_id || undefined,
    externalNumber: row.external_number || undefined,
    attempts: row.attempts,
    lastError: row.last_error || undefined,
    updatedAt: row.updated_at,
  }
}

export class ConnectedSendingRules {
  private db() {
    return DatabaseManager.getDatabase()
  }

  public settings(orgTenantId: string, provider: SendProvider = 'xero'): SendingSettings | undefined {
    try {
      const row = this.db()
        .prepare(`SELECT * FROM connected_sending_settings WHERE org_tenant_id = ? AND provider = ?`)
        .get(orgTenantId, provider) as Record<string, string | null> | undefined
      if (!row) return undefined
      return {
        salesAccount: row.sales_account || undefined,
        purchaseAccount: row.purchase_account || undefined,
        salesTaxType: row.sales_tax_type || undefined,
        purchaseTaxType: row.purchase_tax_type || undefined,
        paymentAccount: row.payment_account || undefined,
        sendFrom: row.send_from || undefined,
      }
    } catch {
      return undefined
    }
  }

  public saveSettings(orgTenantId: string, input: SendingSettings & { on?: boolean }, userId?: string, provider: SendProvider = 'xero'): SendingSettings {
    const sendFrom = input.on === false ? null : /^\d{4}-\d{2}-\d{2}$/.test(String(input.sendFrom || '')) ? String(input.sendFrom) : input.on ? new Date().toISOString().slice(0, 10) : null
    this.db()
      .prepare(
        `INSERT INTO connected_sending_settings (org_tenant_id, provider, sales_account, purchase_account, sales_tax_type,
           purchase_tax_type, payment_account, send_from, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(org_tenant_id, provider) DO UPDATE SET sales_account = excluded.sales_account,
           purchase_account = excluded.purchase_account, sales_tax_type = excluded.sales_tax_type,
           purchase_tax_type = excluded.purchase_tax_type, payment_account = excluded.payment_account,
           send_from = excluded.send_from, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(
        orgTenantId,
        provider,
        clean(input.salesAccount) || null,
        clean(input.purchaseAccount) || null,
        clean(input.salesTaxType) || null,
        clean(input.purchaseTaxType) || null,
        clean(input.paymentAccount) || null,
        sendFrom,
        userId || null,
        new Date().toISOString(),
      )
    return this.settings(orgTenantId, provider)!
  }

  public linkState(orgTenantId: string, provider: SendProvider = 'xero'): { scopes: string[]; changesSince?: string; reconciledAt?: string } {
    try {
      const row = this.db()
        .prepare(`SELECT scopes, changes_since, reconciled_at FROM connected_link_state WHERE org_tenant_id = ? AND provider = ?`)
        .get(orgTenantId, provider) as { scopes: string | null; changes_since: string | null; reconciled_at: string | null } | undefined
      return {
        scopes: String(row?.scopes || '').split(/\s+/).filter(Boolean),
        changesSince: row?.changes_since || undefined,
        reconciledAt: row?.reconciled_at || undefined,
      }
    } catch {
      return { scopes: [] }
    }
  }

  public saveLinkState(orgTenantId: string, provider: SendProvider, patch: { scopes?: string; changesSince?: string; reconciledAt?: string }): void {
    try {
      this.db()
        .prepare(
          `INSERT INTO connected_link_state (org_tenant_id, provider, scopes, changes_since, reconciled_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(org_tenant_id, provider) DO UPDATE SET
             scopes = COALESCE(excluded.scopes, connected_link_state.scopes),
             changes_since = COALESCE(excluded.changes_since, connected_link_state.changes_since),
             reconciled_at = COALESCE(excluded.reconciled_at, connected_link_state.reconciled_at),
             updated_at = excluded.updated_at`,
        )
        .run(orgTenantId, provider, patch.scopes ?? null, patch.changesSince ?? null, patch.reconciledAt ?? null, new Date().toISOString())
    } catch {
      // Older test databases have no link state; the connection itself still works.
    }
  }

  public clearLinkState(orgTenantId: string, provider: SendProvider): void {
    try {
      this.db().prepare(`DELETE FROM connected_link_state WHERE org_tenant_id = ? AND provider = ?`).run(orgTenantId, provider)
    } catch {
      // Nothing stored.
    }
  }

  /** The connection was approved with what sending needs. */
  public canSend(orgTenantId: string, provider: SendProvider = 'xero'): boolean {
    const scopes = this.linkState(orgTenantId, provider).scopes
    return XERO_SEND_SCOPES.every((scope) => scopes.includes(scope))
  }

  public connected(orgTenantId: string, provider: SendProvider = 'xero'): boolean {
    try {
      const row = this.db()
        .prepare(`SELECT status, external_org_id FROM org_external_connections WHERE org_tenant_id = ? AND provider = ?`)
        .get(orgTenantId, provider) as { status?: string; external_org_id?: string } | undefined
      return row?.status === 'connected' && Boolean(row.external_org_id)
    } catch {
      return false
    }
  }

  /** Sending is on, the link is live and was approved for writing. */
  public sendingOn(orgTenantId: string, provider: SendProvider = 'xero'): boolean {
    return Boolean(this.settings(orgTenantId, provider)?.sendFrom) && this.connected(orgTenantId, provider) && this.canSend(orgTenantId, provider)
  }

  /** Organisations with a live link, whether or not they send: the scheduled read covers all of them. */
  public connectedOrganisations(provider: SendProvider = 'xero'): string[] {
    try {
      const rows = this.db()
        .prepare(
          `SELECT org_tenant_id FROM org_external_connections
           WHERE provider = ? AND status = 'connected' AND external_org_id IS NOT NULL AND external_org_id != ''`,
        )
        .all(provider) as Array<{ org_tenant_id: string }>
      return rows.map((row) => row.org_tenant_id)
    } catch {
      return []
    }
  }

  public obligation(id: string): SendingObligation | undefined {
    return this.db()
      .prepare(
        `SELECT o.*, t.transaction_type, t.reference FROM financial_obligations o
         LEFT JOIN business_transactions t ON t.id = o.business_transaction_id WHERE o.id = ?`,
      )
      .get(id) as SendingObligation | undefined
  }

  public capabilityOf(ob: SendingObligation): ConnectedCapability | undefined {
    if (ob.direction === 'receivable') return SENDABLE_SALES.has(String(ob.transaction_type || '')) ? 'customer_invoicing' : undefined
    return SENDABLE_PAYABLES.has(ob.source_type) ? 'supplier_bills' : undefined
  }

  /** Came from the other system: brought in from a file or a live read. */
  public cameFromOutside(ob: SendingObligation): boolean {
    const meta = parse(ob.metadata)
    return Boolean(meta.importedFrom || meta.openingBalance)
  }

  /** The record's own invoice or bill already exists in the books: sent from here, or brought in from there. */
  public documentThere(ob: SendingObligation, provider: SendProvider = 'xero'): string | undefined {
    const sent = this.item(ob.tenant_id, provider, 'obligation', ob.id)
    if (sent?.status === 'sent' && sent.externalId) return sent.externalId
    const local = ob.direction === 'receivable' ? { type: 'obligation', id: ob.id } : { type: 'ap_invoice', id: ob.source_id }
    const link = connectedCapabilityService
      .linksFor(ob.tenant_id, local.type, local.id)
      .find((entry) => entry.provider === provider && entry.syncStatus === 'linked' && (entry.externalType === 'invoice' || entry.externalType === 'bill'))
    // A file import links by invoice number, not Xero's id: only a live id can take a payment.
    return link && /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(link.externalId) ? link.externalId : undefined
  }

  /** Whether a money event is sent, and as which job. Undefined: today's branch, nothing sent. */
  public wanted(kind: SendEventKind, id: string, tenantId: string, provider: SendProvider = 'xero'): { capability: ConnectedCapability; obligationId: string } | undefined {
    const settings = this.settings(tenantId, provider)
    if (!settings?.sendFrom || !this.sendingOn(tenantId, provider)) return undefined
    let obligationId = id
    if (kind === 'allocation') {
      const allocation = this.db().prepare(`SELECT obligation_id, settlement_type FROM settlement_allocations WHERE id = ?`).get(id) as
        | { obligation_id: string; settlement_type: string }
        | undefined
      if (!allocation || allocation.settlement_type === READ_BACK_SETTLEMENT || !settings.paymentAccount) return undefined
      obligationId = allocation.obligation_id
    }
    const ob = this.obligation(obligationId)
    if (!ob || ob.tenant_id !== tenantId) return undefined
    const capability = this.capabilityOf(ob)
    if (!capability || connectedCapabilityService.holder(tenantId, capability).provider !== provider) return undefined
    if (kind === 'cancel') {
      const sent = this.item(tenantId, provider, 'obligation', ob.id)
      return sent && sent.status !== 'skipped' ? { capability, obligationId } : undefined
    }
    if (kind === 'allocation' && this.documentThere(ob, provider)) return { capability, obligationId }
    if (this.cameFromOutside(ob) || String(ob.created_at).slice(0, 10) < settings.sendFrom) return undefined
    return { capability, obligationId }
  }

  /** Called beside the journal for every money event. Never blocks the money event. */
  public queue(kind: SendEventKind, id: string, tenantId: string, provider: SendProvider = 'xero'): boolean {
    const target = this.wanted(kind, id, tenantId, provider)
    if (!target) return false
    const key = `push:${kind}:${id}`
    const now = new Date().toISOString()
    this.db()
      .prepare(
        `INSERT OR IGNORE INTO connected_send_items (id, org_tenant_id, provider, capability, event_kind, local_id, obligation_id,
           idempotency_key, status, attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting', 0, ?, ?)`,
      )
      .run(randomUUID(), tenantId, provider, target.capability, kind, id, target.obligationId, key, now, now)
    outboxService.enqueue({ topic: 'connected.push', aggregateKey: tenantId, dedupeKey: key, payload: { kind, id, tenantId, provider } })
    return true
  }

  public item(orgTenantId: string, provider: SendProvider, kind: SendEventKind, localId: string): SendItem | undefined {
    try {
      const row = this.db()
        .prepare(`SELECT * FROM connected_send_items WHERE org_tenant_id = ? AND provider = ? AND event_kind = ? AND local_id = ?`)
        .get(orgTenantId, provider, kind, localId) as ItemRow | undefined
      return row ? toItem(row) : undefined
    } catch {
      return undefined
    }
  }

  /** The obligation's own document item, made when a payment arrives before the invoice was sent. */
  public ensureItem(input: { orgTenantId: string; provider: SendProvider; capability: ConnectedCapability; kind: SendEventKind; localId: string; obligationId: string }): SendItem {
    const now = new Date().toISOString()
    this.db()
      .prepare(
        `INSERT OR IGNORE INTO connected_send_items (id, org_tenant_id, provider, capability, event_kind, local_id, obligation_id,
           idempotency_key, status, attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting', 0, ?, ?)`,
      )
      .run(randomUUID(), input.orgTenantId, input.provider, input.capability, input.kind, input.localId, input.obligationId, `push:${input.kind}:${input.localId}`, now, now)
    return this.item(input.orgTenantId, input.provider, input.kind, input.localId)!
  }

  public mark(itemId: string, patch: { status: SendItem['status']; externalId?: string; externalNumber?: string; error?: string; attempt?: boolean }): void {
    this.db()
      .prepare(
        `UPDATE connected_send_items SET status = ?, external_id = COALESCE(?, external_id), external_number = COALESCE(?, external_number),
           last_error = ?, attempts = attempts + ?, updated_at = ? WHERE id = ?`,
      )
      .run(patch.status, patch.externalId || null, patch.externalNumber || null, patch.error ? patch.error.slice(0, 300) : null, patch.attempt ? 1 : 0, new Date().toISOString(), itemId)
  }

  public counts(orgTenantId: string, provider: SendProvider = 'xero'): Array<{ capability: string; sent: number; waiting: number; failed: number }> {
    try {
      return this.db()
        .prepare(
          `SELECT capability,
                  SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
                  SUM(CASE WHEN status = 'waiting' THEN 1 ELSE 0 END) AS waiting,
                  SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
             FROM connected_send_items WHERE org_tenant_id = ? AND provider = ? GROUP BY capability`,
        )
        .all(orgTenantId, provider) as Array<{ capability: string; sent: number; waiting: number; failed: number }>
    } catch {
      return []
    }
  }

  public failedItems(orgTenantId: string, provider: SendProvider = 'xero'): Array<SendItem & { description: string }> {
    try {
      const rows = this.db()
        .prepare(
          `SELECT i.*, o.description FROM connected_send_items i LEFT JOIN financial_obligations o ON o.id = i.obligation_id
            WHERE i.org_tenant_id = ? AND i.provider = ? AND i.status = 'failed' ORDER BY i.updated_at DESC LIMIT 50`,
        )
        .all(orgTenantId, provider) as Array<ItemRow & { description: string | null }>
      return rows.map((row) => ({ ...toItem(row), description: row.description || '' }))
    } catch {
      return []
    }
  }

  /** Try a failed send again: the same key, so it can never land twice. */
  public retry(orgTenantId: string, itemId: string): SendItem | undefined {
    const row = this.db().prepare(`SELECT * FROM connected_send_items WHERE id = ? AND org_tenant_id = ?`).get(itemId, orgTenantId) as ItemRow | undefined
    if (!row || row.status !== 'failed') return row ? toItem(row) : undefined
    this.mark(row.id, { status: 'waiting' })
    const reopened = this.db()
      .prepare(`UPDATE integration_outbox SET status = 'pending', attempts = 0, error_message = NULL, available_at = ?, lease_until = NULL WHERE dedupe_key = ?`)
      .run(Date.now(), row.idempotency_key)
    if (!reopened.changes) {
      outboxService.enqueue({
        topic: 'connected.push',
        aggregateKey: orgTenantId,
        dedupeKey: row.idempotency_key,
        payload: { kind: row.event_kind, id: row.local_id, tenantId: orgTenantId, provider: row.provider },
      })
    } else {
      void outboxService.processPending('connected.push').catch(() => undefined)
    }
    return this.item(orgTenantId, row.provider, row.event_kind, row.local_id)
  }

  /** What the books show for these records here, for the timeline line. */
  public statusFor(orgTenantId: string, obligationIds: string[], provider: SendProvider = 'xero') {
    if (!obligationIds.length) return []
    const placeholders = obligationIds.map(() => '?').join(', ')
    try {
      const rows = this.db()
        .prepare(
          `SELECT i.obligation_id, i.status, i.external_number, i.last_error, o.status AS local_status, o.balance_due
             FROM connected_send_items i JOIN financial_obligations o ON o.id = i.obligation_id
            WHERE i.org_tenant_id = ? AND i.provider = ? AND i.event_kind = 'obligation' AND i.obligation_id IN (${placeholders})`,
        )
        .all(orgTenantId, provider, ...obligationIds) as Array<{
        obligation_id: string
        status: SendItem['status']
        external_number: string | null
        last_error: string | null
        local_status: string
        balance_due: number
      }>
      return rows
        .filter((row) => row.status !== 'skipped')
        .map((row) => ({
          obligationId: row.obligation_id,
          provider,
          number: row.external_number || undefined,
          state:
            row.status !== 'sent'
              ? row.status
              : row.local_status === 'cancelled'
                ? 'voided'
                : Number(row.balance_due) === 0
                  ? 'paid'
                  : 'sent',
          error: row.status === 'failed' ? row.last_error || undefined : undefined,
        }))
    } catch {
      return []
    }
  }
}

export const connectedSendingRules = new ConnectedSendingRules()
