/**
 * Turns money events into journals. `BusinessTransactionService` queues `ledger.post` for each
 * amount owed (obligation), payment (settlement allocation) and cancellation; this service maps
 * the record's `source_type` to accounts and posts through `LedgerService`. The old flows only
 * gain a journal: nothing here changes an amount, a status or a document.
 */
import type { Database } from 'better-sqlite3'

import { DatabaseManager } from '../persistence/DatabaseManager'
import { rootLogger } from '../utils/pinoLogger'

import { billDocumentClaims, isTaxExempt } from './documentFacts'
import { ledgerService, type JournalLineInput, type SystemAccountKey } from './LedgerService'
import { orgBrandService, vatBreakdown, vatOf } from './OrgBrandService'

const logger = rootLogger.child({ module: 'LedgerPostingService' })

export interface LedgerPostPayload {
  kind: 'obligation' | 'allocation' | 'cancel'
  id: string
  tenantId?: string
}

interface ObligationRow {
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
  metadata: string
  created_at: string
  transaction_type?: string
}

/** Where the cost of each kind of payable lands. Anything not listed is a general expense. */
const PAYABLE_DEBIT: Record<string, SystemAccountKey> = {
  ap_invoice: 'materials',
  worker_payout: 'subcontract',
  expense_claim: 'expenses',
  salary_advance: 'staff_advances',
  payroll_run: 'wages',
}

/** What the payable is owed on: wages go to "Wages to pay", everything else to "Trade creditors". */
const PAYABLE_CREDIT: Record<string, SystemAccountKey> = {
  payroll_run: 'wages_payable',
}

const round = (n: number) => Math.round(n * 100) / 100

function parse(value: string | null | undefined): Record<string, any> {
  try {
    const parsed = JSON.parse(value || '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export class LedgerPostingService {
  private db(): Database {
    return DatabaseManager.getDatabase()
  }

  private obligation(id: string): ObligationRow | undefined {
    return this.db()
      .prepare(
        `SELECT o.*, t.transaction_type FROM financial_obligations o
         LEFT JOIN business_transactions t ON t.id = o.business_transaction_id WHERE o.id = ?`,
      )
      .get(id) as ObligationRow | undefined
  }

  /** The pay link that collects a receivable, newest first. */
  private linkFor(obligationId: string): Record<string, any> | undefined {
    try {
      return this.db()
        .prepare(`SELECT * FROM payment_links WHERE obligation_id = ? ORDER BY created_at DESC LIMIT 1`)
        .get(obligationId) as Record<string, any> | undefined
    } catch {
      return undefined
    }
  }

  /** A quote asks for money but is not a debt until the client pays it. */
  private isQuote(ob: ObligationRow): boolean {
    const link = this.linkFor(ob.id)
    return parse(link?.metadata).kind === 'quote'
  }

  /** The VAT inside a gross receivable: the bill's own VAT when it has one, else the organisation's rate. */
  public receivableVat(ob: ObligationRow, gross: number): number {
    const meta = parse(ob.metadata)
    // An invoice brought in from the old accounts package carries the VAT it was raised with, zero included.
    if (meta.importedFrom && Number.isFinite(Number(meta.taxAmount))) {
      const original = Number(ob.original_amount || gross)
      return original > 0 ? Math.min(round((Number(meta.taxAmount) * gross) / original), gross) : 0
    }
    const link = this.linkFor(ob.id)
    if (link) {
      const claims = billDocumentClaims('InvoiceVC', link as { merchant_id: string }, { amount: Number(link.amount || gross) })
      const tax = Number(claims.taxAmount)
      if (!Number.isFinite(tax) || tax <= 0) return 0
      const linkGross = Number(link.amount || gross)
      return linkGross > 0 ? round((tax * gross) / linkGross) : 0
    }
    if (isTaxExempt({ transactionType: ob.transaction_type })) return 0
    let vat: ReturnType<typeof vatOf>
    try {
      vat = vatOf(orgBrandService.current(ob.tenant_id))
    } catch {
      vat = undefined
    }
    return vat ? vatBreakdown(gross, { rate: vat.rate, included: true }).taxAmount : 0
  }

  /** The lines that record an amount owed, for `gross` of it (the whole amount, or what is left when cancelled). */
  public obligationLines(ob: ObligationRow, gross: number): JournalLineInput[] {
    const meta = parse(ob.metadata)
    const memo = ob.description
    if (ob.direction === 'receivable') {
      const vat = this.receivableVat(ob, gross)
      return [
        { accountKey: 'debtors', debit: gross, description: memo },
        { accountKey: 'sales', credit: round(gross - vat), description: memo, vatCode: vat ? 'STD' : 'NONE' },
        ...(vat ? [{ accountKey: 'vat_output' as const, credit: vat, vatCode: 'STD', description: memo }] : []),
      ]
    }
    if (ob.source_type === 'payroll_run') {
      const wagesGross = round(Math.max(Number(meta.gross) || 0, gross))
      const scale = Number(ob.original_amount) > 0 ? gross / Number(ob.original_amount) : 1
      const total = round(wagesGross * scale)
      return [
        { accountKey: 'wages', debit: total, description: memo },
        { accountKey: 'wages_payable', credit: gross, description: memo },
        ...(total > gross ? [{ accountKey: 'paye_payable' as const, credit: round(total - gross), description: memo }] : []),
      ]
    }
    const inputVat = Math.min(Number(meta.taxAmount) > 0 ? round((Number(meta.taxAmount) * gross) / Number(ob.original_amount || gross)) : 0, gross)
    return [
      {
        accountKey: PAYABLE_DEBIT[ob.source_type] || 'expenses',
        debit: round(gross - inputVat),
        description: memo,
        vatCode: inputVat ? 'STD' : 'NONE',
      },
      ...(inputVat ? [{ accountKey: 'vat_input' as const, debit: inputVat, vatCode: 'STD', description: memo }] : []),
      { accountKey: PAYABLE_CREDIT[ob.source_type] || 'creditors', credit: gross, description: memo },
    ]
  }

  private swap(lines: JournalLineInput[]): JournalLineInput[] {
    return lines.map((line) => ({ ...line, debit: line.credit, credit: line.debit }))
  }

  /** An unpaid invoice or bill brought in from the old accounts package: already inside the opening debtors or creditors. */
  private isOpeningItem(ob: ObligationRow): boolean {
    return parse(ob.metadata).openingBalance === true
  }

  /** Posts the amount owed. A quote waits until it is paid; an opening item is never posted again. */
  public postObligation(obligationId: string, options: { force?: boolean } = {}): string | undefined {
    const ob = this.obligation(obligationId)
    if (!ob || !(Number(ob.original_amount) > 0)) return undefined
    if (this.isOpeningItem(ob)) return undefined
    const existing = ledgerService.journalFor(ob.tenant_id, 'obligation', ob.id)
    if (existing) return existing
    // Cancelled before anything was paid: nothing was ever owed in the books.
    if (!options.force && ob.status === 'cancelled') return undefined
    if (!options.force && ob.direction === 'receivable' && this.isQuote(ob)) return undefined
    const date = ledgerService.openDateFor(ob.tenant_id, String(ob.created_at).slice(0, 10))
    return ledgerService.postJournal({
      tenantId: ob.tenant_id,
      date,
      sourceType: 'obligation',
      sourceId: ob.id,
      memo: ob.description,
      currency: ob.currency,
      lines: this.obligationLines(ob, round(Number(ob.original_amount))),
    }).journalId
  }

  /** Posts a payment: money into or out of the bank against what was owed. */
  public postAllocation(allocationId: string): string | undefined {
    const allocation = this.db()
      .prepare(`SELECT * FROM settlement_allocations WHERE id = ?`)
      .get(allocationId) as Record<string, any> | undefined
    if (!allocation || allocation.status !== 'applied') return undefined
    const ob = this.obligation(allocation.obligation_id)
    if (!ob) return undefined
    const existing = ledgerService.journalFor(ob.tenant_id, 'allocation', allocationId)
    if (existing) return existing
    this.postObligation(ob.id, { force: true })
    const amount = round(Number(allocation.amount || 0) + (ob.direction === 'receivable' ? Number(allocation.unapplied_amount || 0) : 0))
    if (!(amount > 0)) return undefined
    const date = ledgerService.openDateFor(ob.tenant_id, String(allocation.applied_at).slice(0, 10))
    const owed: SystemAccountKey =
      ob.direction === 'receivable' ? 'debtors' : PAYABLE_CREDIT[ob.source_type] || 'creditors'
    const memo = `Payment: ${ob.description}`
    const lines: JournalLineInput[] =
      ob.direction === 'receivable'
        ? [
            { accountKey: 'bank', debit: amount, description: memo },
            { accountKey: owed, credit: amount, description: memo },
          ]
        : [
            { accountKey: owed, debit: amount, description: memo },
            { accountKey: 'bank', credit: amount, description: memo },
          ]
    return ledgerService.postJournal({
      tenantId: ob.tenant_id,
      date,
      sourceType: 'allocation',
      sourceId: allocationId,
      memo,
      currency: allocation.currency || ob.currency,
      lines,
    }).journalId
  }

  /** A cancelled amount owed takes back what was still unpaid. */
  public postCancel(obligationId: string): string | undefined {
    const ob = this.obligation(obligationId)
    if (!ob || ob.status !== 'cancelled') return undefined
    const opening = this.isOpeningItem(ob)
    if (!opening && !ledgerService.journalFor(ob.tenant_id, 'obligation', ob.id)) return undefined
    const existing = ledgerService.journalFor(ob.tenant_id, 'obligation', ob.id, 'cancel')
    if (existing) return existing
    const left = round(Number(ob.balance_due || 0))
    if (!(left > 0)) return undefined
    if (opening) {
      // The opening debtors or creditors held it: writing it off takes it back out of them.
      const memo = `Written off: ${ob.description}`
      const owed: SystemAccountKey = ob.direction === 'receivable' ? 'debtors' : 'creditors'
      return ledgerService.postJournal({
        tenantId: ob.tenant_id,
        date: ledgerService.openDateFor(ob.tenant_id, new Date().toISOString().slice(0, 10)),
        sourceType: 'obligation',
        sourceId: ob.id,
        kind: 'cancel',
        memo,
        currency: ob.currency,
        lines:
          ob.direction === 'receivable'
            ? [
                { accountKey: 'opening_balances', debit: left, description: memo },
                { accountKey: owed, credit: left, description: memo },
              ]
            : [
                { accountKey: owed, debit: left, description: memo },
                { accountKey: 'opening_balances', credit: left, description: memo },
              ],
      }).journalId
    }
    return ledgerService.postJournal({
      tenantId: ob.tenant_id,
      date: ledgerService.openDateFor(ob.tenant_id, new Date().toISOString().slice(0, 10)),
      sourceType: 'obligation',
      sourceId: ob.id,
      kind: 'cancel',
      memo: `Cancelled: ${ob.description}`,
      currency: ob.currency,
      lines: this.swap(this.obligationLines(ob, left)),
    }).journalId
  }

  public post(payload: LedgerPostPayload): string | undefined {
    if (payload.kind === 'obligation') return this.postObligation(payload.id)
    if (payload.kind === 'allocation') return this.postAllocation(payload.id)
    if (payload.kind === 'cancel') return this.postCancel(payload.id)
    return undefined
  }

  /**
   * Posts every amount owed, payment and cancellation that has no journal yet: the history from
   * before the ledger, and anything whose outbox event was lost. Safe on every start.
   */
  public backfill(tenantId?: string): { obligations: number; allocations: number; cancels: number; failed: number } {
    const db = this.db()
    const scope = tenantId ? 'AND o.tenant_id = ?' : ''
    const params = tenantId ? [tenantId] : []
    const counts = { obligations: 0, allocations: 0, cancels: 0, failed: 0 }
    const attempt = (fn: () => string | undefined, key: 'obligations' | 'allocations' | 'cancels', id: string) => {
      try {
        if (fn()) counts[key] += 1
      } catch (error: any) {
        counts.failed += 1
        logger.warn({ id, error: error?.message }, 'Ledger backfill skipped a record')
      }
    }
    const obligations = db
      .prepare(
        `SELECT o.id FROM financial_obligations o WHERE NOT EXISTS (
           SELECT 1 FROM ledger_journals j WHERE j.tenant_id = o.tenant_id AND j.source_type = 'obligation'
             AND j.source_id = o.id AND j.kind = 'post') ${scope} ORDER BY o.created_at`,
      )
      .all(...params) as Array<{ id: string }>
    for (const row of obligations) attempt(() => this.postObligation(row.id), 'obligations', row.id)
    const allocations = db
      .prepare(
        `SELECT a.id FROM settlement_allocations a JOIN financial_obligations o ON o.id = a.obligation_id
         WHERE a.status = 'applied' AND NOT EXISTS (
           SELECT 1 FROM ledger_journals j WHERE j.tenant_id = o.tenant_id AND j.source_type = 'allocation'
             AND j.source_id = a.id) ${scope} ORDER BY a.applied_at`,
      )
      .all(...params) as Array<{ id: string }>
    for (const row of allocations) attempt(() => this.postAllocation(row.id), 'allocations', row.id)
    const cancels = db
      .prepare(
        `SELECT o.id FROM financial_obligations o WHERE o.status = 'cancelled' AND NOT EXISTS (
           SELECT 1 FROM ledger_journals j WHERE j.tenant_id = o.tenant_id AND j.source_type = 'obligation'
             AND j.source_id = o.id AND j.kind = 'cancel') ${scope}`,
      )
      .all(...params) as Array<{ id: string }>
    for (const row of cancels) attempt(() => this.postCancel(row.id), 'cancels', row.id)
    return counts
  }
}

export const ledgerPostingService = new LedgerPostingService()
