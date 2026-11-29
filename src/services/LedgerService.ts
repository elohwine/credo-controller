/**
 * The organisation's books: a chart of accounts, balanced journals and month locks (SGK edition).
 * Journals come from money events through the outbox (`LedgerPostingService`), from bank lines and
 * from opening balances. Nothing else writes `ledger_*`. Amounts are kept in minor units (pence).
 */
import type { Database } from 'better-sqlite3'

import { createHash, randomUUID } from 'crypto'

import { StatusException } from '../errors'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { csvMoney, toCsv } from '../utils/csv'
import { importAmount, mapColumns, readFile, squash, type ColumnSpec } from '../utils/importTable'

import { orgBrandService } from './OrgBrandService'

export type LedgerAccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense'
export type ReportGroup =
  | 'cost_of_sales'
  | 'overheads'
  | 'current_asset'
  | 'fixed_asset'
  | 'current_liability'
  | 'long_term_liability'

/** Accounts the platform posts to by name. The code is the one most UK accountants (and Xero) use. */
export type SystemAccountKey =
  | 'bank'
  | 'debtors'
  | 'staff_advances'
  | 'vat_input'
  | 'clearing'
  | 'equipment'
  | 'creditors'
  | 'vat_output'
  | 'wages_payable'
  | 'paye_payable'
  | 'loans'
  | 'sales'
  | 'interest_income'
  | 'other_income'
  | 'materials'
  | 'subcontract'
  | 'wages'
  | 'expenses'
  | 'bank_charges'
  | 'capital'
  | 'retained_earnings'
  | 'opening_balances'

interface ChartEntry {
  key: SystemAccountKey
  code: string
  name: string
  type: LedgerAccountType
  group?: ReportGroup
}

/** A short UK small-business chart. An organisation may add its own accounts beside these. */
export const UK_SME_CHART: ChartEntry[] = [
  { key: 'bank', code: '090', name: 'Bank current account', type: 'asset', group: 'current_asset' },
  { key: 'debtors', code: '610', name: 'Trade debtors', type: 'asset', group: 'current_asset' },
  { key: 'staff_advances', code: '615', name: 'Staff advances', type: 'asset', group: 'current_asset' },
  { key: 'vat_input', code: '821', name: 'VAT on purchases', type: 'asset', group: 'current_asset' },
  { key: 'clearing', code: '855', name: 'Transfers between accounts', type: 'asset', group: 'current_asset' },
  { key: 'equipment', code: '720', name: 'Equipment and vans', type: 'asset', group: 'fixed_asset' },
  { key: 'creditors', code: '800', name: 'Trade creditors', type: 'liability', group: 'current_liability' },
  { key: 'vat_output', code: '820', name: 'VAT on sales', type: 'liability', group: 'current_liability' },
  { key: 'wages_payable', code: '814', name: 'Wages to pay', type: 'liability', group: 'current_liability' },
  { key: 'paye_payable', code: '825', name: 'PAYE and NI to pay', type: 'liability', group: 'current_liability' },
  { key: 'loans', code: '900', name: 'Loans', type: 'liability', group: 'long_term_liability' },
  { key: 'sales', code: '200', name: 'Sales', type: 'income' },
  { key: 'interest_income', code: '270', name: 'Interest received', type: 'income' },
  { key: 'other_income', code: '260', name: 'Other income', type: 'income' },
  { key: 'materials', code: '300', name: 'Materials', type: 'expense', group: 'cost_of_sales' },
  { key: 'subcontract', code: '310', name: 'Subcontractors and field payouts', type: 'expense', group: 'cost_of_sales' },
  { key: 'wages', code: '477', name: 'Wages and salaries', type: 'expense', group: 'overheads' },
  { key: 'expenses', code: '429', name: 'General expenses', type: 'expense', group: 'overheads' },
  { key: 'bank_charges', code: '404', name: 'Bank charges', type: 'expense', group: 'overheads' },
  { key: 'capital', code: '970', name: 'Share capital', type: 'equity' },
  { key: 'retained_earnings', code: '960', name: 'Retained earnings', type: 'equity' },
  { key: 'opening_balances', code: '980', name: 'Opening balance adjustments', type: 'equity' },
]

export interface LedgerAccount {
  id: string
  code: string
  name: string
  type: LedgerAccountType
  systemKey?: string
  reportGroup?: ReportGroup
  active: boolean
}

export interface JournalLineInput {
  /** One of these names the account. */
  accountKey?: SystemAccountKey
  accountId?: string
  accountCode?: string
  /** In major units (pounds). One of debit or credit is set. */
  debit?: number
  credit?: number
  vatCode?: string
  description?: string
}

export interface PostJournalInput {
  tenantId: string
  /** YYYY-MM-DD */
  date: string
  sourceType: string
  sourceId: string
  /** Lets one source carry more than one journal (bill, then payment). Defaults to `post`. */
  kind?: string
  memo?: string
  currency?: string
  lines: JournalLineInput[]
  createdBy?: string
}

export interface JournalView {
  id: string
  date: string
  period: string
  sourceType: string
  sourceId: string
  kind: string
  memo?: string
  currency: string
  status: 'posted' | 'reversed'
  reversesJournalId?: string
  createdAt: string
  lines: Array<{
    accountId: string
    code: string
    name: string
    debit: number
    credit: number
    vatCode?: string
    description?: string
  }>
}

export interface TrialBalanceRow {
  accountId: string
  code: string
  name: string
  type: LedgerAccountType
  reportGroup?: ReportGroup
  debit: number
  credit: number
  /** Debit minus credit. */
  balance: number
}

export interface TrialBalance {
  from?: string
  to?: string
  currency: string
  rows: TrialBalanceRow[]
  totalDebit: number
  totalCredit: number
}

export interface PeriodView {
  period: string
  status: 'open' | 'locked'
  lockedBy?: string
  lockedAt?: string
}

export interface OpeningBalancePreview {
  asOf: string
  rows: Array<{ line: number; account: string; code?: string; accountId?: string; debit: number; credit: number; problem?: string }>
  totalDebit: number
  totalCredit: number
  /** Posted to "Opening balance adjustments" so the journal balances. Positive = debit. */
  difference: number
  ready: boolean
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const PERIOD = /^\d{4}-\d{2}$/
const toMinor = (n: number) => Math.round(Number(n || 0) * 100)
const toMajor = (n: number) => Math.round(Number(n || 0)) / 100

const OPENING_COLUMNS: ColumnSpec[] = [
  { key: 'code', meaning: 'Account code', aliases: ['accountcode', 'code', 'acccode', 'nominalcode', 'nominal'] },
  { key: 'account', meaning: 'Account name', aliases: ['account', 'accountname', 'name', 'description'] },
  { key: 'debit', meaning: 'Debit', aliases: ['debit', 'dr', 'debits', 'ytddebit'] },
  { key: 'credit', meaning: 'Credit', aliases: ['credit', 'cr', 'credits', 'ytdcredit'] },
  { key: 'balance', meaning: 'Balance (debit positive)', aliases: ['balance', 'netbalance', 'closingbalance'] },
]

export class LedgerService {
  private db(): Database {
    return DatabaseManager.getDatabase()
  }

  /** Adds the UK chart for an organisation the first time it is needed. Safe to call every time. */
  public seedChart(tenantId: string, db: Database = this.db()): void {
    const exists = db.prepare(`SELECT 1 FROM ledger_accounts WHERE tenant_id = ? LIMIT 1`).get(tenantId)
    if (exists) return
    const insert = db.prepare(
      `INSERT OR IGNORE INTO ledger_accounts (id, tenant_id, code, name, type, system_key, report_group, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    )
    const now = new Date().toISOString()
    db.transaction(() => {
      for (const entry of UK_SME_CHART) {
        insert.run(randomUUID(), tenantId, entry.code, entry.name, entry.type, entry.key, entry.group || null, now)
      }
    })()
  }

  public listAccounts(tenantId: string): LedgerAccount[] {
    this.seedChart(tenantId)
    return (
      this.db()
        .prepare(`SELECT * FROM ledger_accounts WHERE tenant_id = ? ORDER BY code`)
        .all(tenantId) as Array<Record<string, any>>
    ).map((row) => this.account(row))
  }

  public addAccount(
    tenantId: string,
    input: { code: string; name: string; type: LedgerAccountType; reportGroup?: ReportGroup },
  ): LedgerAccount {
    this.seedChart(tenantId)
    const code = String(input.code || '').trim().slice(0, 20)
    const name = String(input.name || '').trim().slice(0, 120)
    if (!code || !name) throw new StatusException('Give the account a code and a name.', 400)
    if (!['asset', 'liability', 'equity', 'income', 'expense'].includes(input.type)) {
      throw new StatusException('Choose what kind of account this is.', 400)
    }
    const db = this.db()
    if (db.prepare(`SELECT 1 FROM ledger_accounts WHERE tenant_id = ? AND code = ?`).get(tenantId, code)) {
      throw new StatusException(`Account ${code} already exists.`, 409)
    }
    const id = randomUUID()
    db.prepare(
      `INSERT INTO ledger_accounts (id, tenant_id, code, name, type, report_group, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
    ).run(id, tenantId, code, name, input.type, input.reportGroup || null, new Date().toISOString())
    return this.account(db.prepare(`SELECT * FROM ledger_accounts WHERE id = ?`).get(id) as Record<string, any>)
  }

  private account(row: Record<string, any>): LedgerAccount {
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      type: row.type,
      systemKey: row.system_key || undefined,
      reportGroup: row.report_group || undefined,
      active: Boolean(row.active),
    }
  }

  private resolveAccount(db: Database, tenantId: string, line: JournalLineInput): string {
    const row = line.accountId
      ? db.prepare(`SELECT id FROM ledger_accounts WHERE tenant_id = ? AND id = ?`).get(tenantId, line.accountId)
      : line.accountKey
        ? db.prepare(`SELECT id FROM ledger_accounts WHERE tenant_id = ? AND system_key = ?`).get(tenantId, line.accountKey)
        : line.accountCode
          ? db.prepare(`SELECT id FROM ledger_accounts WHERE tenant_id = ? AND code = ?`).get(tenantId, line.accountCode)
          : undefined
    if (!row) {
      throw new StatusException(
        `Account ${line.accountKey || line.accountCode || line.accountId || '(none)'} is not in the chart.`,
        400,
      )
    }
    return (row as { id: string }).id
  }

  /** The latest month that is locked, or undefined. Nothing may be posted on or before it. */
  public lockedThrough(tenantId: string, db: Database = this.db()): string | undefined {
    const row = db
      .prepare(`SELECT MAX(period) AS period FROM ledger_periods WHERE tenant_id = ? AND status = 'locked'`)
      .get(tenantId) as { period?: string } | undefined
    return row?.period || undefined
  }

  public isLocked(tenantId: string, date: string, db: Database = this.db()): boolean {
    const through = this.lockedThrough(tenantId, db)
    return Boolean(through && date.slice(0, 7) <= through)
  }

  /** The date a late event is posted on: its own date when that month is open, else the first open day after the lock. */
  public openDateFor(tenantId: string, date: string, db: Database = this.db()): string {
    const through = this.lockedThrough(tenantId, db)
    if (!through || date.slice(0, 7) > through) return date
    const [year, month] = through.split('-').map(Number)
    return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10)
  }

  /**
   * Posts one balanced journal. The same (source type, source id, kind) posts once: a retry returns
   * the journal that is already there.
   */
  public postJournal(input: PostJournalInput, db: Database = this.db()): { journalId: string; created: boolean } {
    const tenantId = String(input.tenantId || '')
    if (!tenantId) throw new StatusException('No organisation for this journal.', 400)
    if (!DATE.test(String(input.date || ''))) throw new StatusException('The journal needs a date (YYYY-MM-DD).', 400)
    const kind = input.kind || 'post'
    const existing = db
      .prepare(`SELECT id FROM ledger_journals WHERE tenant_id = ? AND source_type = ? AND source_id = ? AND kind = ?`)
      .get(tenantId, input.sourceType, input.sourceId, kind) as { id: string } | undefined
    if (existing) return { journalId: existing.id, created: false }

    this.seedChart(tenantId, db)
    if (this.isLocked(tenantId, input.date, db)) {
      throw new StatusException(`${input.date.slice(0, 7)} is locked. Post it in an open month.`, 409)
    }
    const lines = (input.lines || [])
      .map((line) => ({ ...line, debitMinor: toMinor(line.debit || 0), creditMinor: toMinor(line.credit || 0) }))
      .filter((line) => line.debitMinor !== 0 || line.creditMinor !== 0)
    if (lines.length < 2) throw new StatusException('A journal needs at least two lines.', 400)
    for (const line of lines) {
      if (line.debitMinor < 0 || line.creditMinor < 0 || (line.debitMinor && line.creditMinor)) {
        throw new StatusException('Each line is either a debit or a credit, never negative.', 400)
      }
    }
    const debit = lines.reduce((sum, line) => sum + line.debitMinor, 0)
    const credit = lines.reduce((sum, line) => sum + line.creditMinor, 0)
    if (debit !== credit) {
      throw new StatusException(
        `The journal does not balance: debits ${toMajor(debit).toFixed(2)}, credits ${toMajor(credit).toFixed(2)}.`,
        400,
      )
    }
    const currency = (input.currency || orgBrandService.currency(tenantId)).toUpperCase()
    const journalId = randomUUID()
    const now = new Date().toISOString()
    db.transaction(() => {
      db.prepare(
        `INSERT INTO ledger_journals (id, tenant_id, journal_date, period, source_type, source_id, kind, memo, currency,
           status, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?)`,
      ).run(
        journalId,
        tenantId,
        input.date,
        input.date.slice(0, 7),
        input.sourceType,
        input.sourceId,
        kind,
        input.memo ? String(input.memo).slice(0, 300) : null,
        currency,
        input.createdBy || null,
        now,
      )
      const insertLine = db.prepare(
        `INSERT INTO ledger_lines (id, journal_id, tenant_id, account_id, debit_minor, credit_minor, currency, vat_code, description)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const line of lines) {
        insertLine.run(
          randomUUID(),
          journalId,
          tenantId,
          this.resolveAccount(db, tenantId, line),
          line.debitMinor,
          line.creditMinor,
          currency,
          line.vatCode || null,
          line.description ? String(line.description).slice(0, 200) : null,
        )
      }
    })()
    return { journalId, created: true }
  }

  /** Posts the mirror image of a journal and marks the original reversed. Reversing twice does nothing more. */
  public reverseJournal(
    tenantId: string,
    journalId: string,
    options: { date?: string; userId?: string; memo?: string } = {},
    db: Database = this.db(),
  ): { journalId: string; created: boolean } {
    const original = db
      .prepare(`SELECT * FROM ledger_journals WHERE id = ? AND tenant_id = ?`)
      .get(journalId, tenantId) as Record<string, any> | undefined
    if (!original) throw new StatusException('Journal not found.', 404)
    if (original.reverses_journal_id) throw new StatusException('A reversal cannot itself be reversed.', 409)
    const lines = db.prepare(`SELECT * FROM ledger_lines WHERE journal_id = ?`).all(journalId) as Array<Record<string, any>>
    const date = this.openDateFor(tenantId, options.date || new Date().toISOString().slice(0, 10), db)
    let result: { journalId: string; created: boolean } = { journalId: '', created: false }
    db.transaction(() => {
      result = this.postJournal(
        {
          tenantId,
          date,
          sourceType: original.source_type,
          sourceId: original.source_id,
          kind: `reversal:${original.kind}`,
          memo: options.memo || `Reverses: ${original.memo || original.source_type}`,
          currency: original.currency,
          createdBy: options.userId,
          lines: lines.map((line) => ({
            accountId: line.account_id,
            debit: toMajor(line.credit_minor),
            credit: toMajor(line.debit_minor),
            vatCode: line.vat_code || undefined,
            description: line.description || undefined,
          })),
        },
        db,
      )
      db.prepare(`UPDATE ledger_journals SET status = 'reversed' WHERE id = ?`).run(journalId)
      db.prepare(`UPDATE ledger_journals SET reverses_journal_id = ? WHERE id = ?`).run(journalId, result.journalId)
    })()
    return result
  }

  /** The journal posted for a source, if any. */
  public journalFor(tenantId: string, sourceType: string, sourceId: string, kind = 'post'): string | undefined {
    const row = this.db()
      .prepare(`SELECT id FROM ledger_journals WHERE tenant_id = ? AND source_type = ? AND source_id = ? AND kind = ?`)
      .get(tenantId, sourceType, sourceId, kind) as { id: string } | undefined
    return row?.id
  }

  public listJournals(
    tenantId: string,
    filter: { from?: string; to?: string; sourceType?: string; limit?: number; offset?: number } = {},
  ): { items: JournalView[]; total: number } {
    const where = ['j.tenant_id = ?']
    const params: unknown[] = [tenantId]
    if (filter.from && DATE.test(filter.from)) {
      where.push('j.journal_date >= ?')
      params.push(filter.from)
    }
    if (filter.to && DATE.test(filter.to)) {
      where.push('j.journal_date <= ?')
      params.push(filter.to)
    }
    if (filter.sourceType) {
      where.push('j.source_type = ?')
      params.push(filter.sourceType)
    }
    const db = this.db()
    const total = (
      db.prepare(`SELECT COUNT(*) AS n FROM ledger_journals j WHERE ${where.join(' AND ')}`).get(...params) as { n: number }
    ).n
    const limit = Math.min(Math.max(Number(filter.limit) || 50, 1), 500)
    const offset = Math.max(Number(filter.offset) || 0, 0)
    const journals = db
      .prepare(
        `SELECT j.* FROM ledger_journals j WHERE ${where.join(' AND ')}
         ORDER BY j.journal_date DESC, j.created_at DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Array<Record<string, any>>
    return { items: journals.map((row) => this.journalView(db, row)), total }
  }

  private journalView(db: Database, row: Record<string, any>): JournalView {
    const lines = db
      .prepare(
        `SELECT l.*, a.code, a.name FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
         WHERE l.journal_id = ? ORDER BY l.debit_minor DESC, a.code`,
      )
      .all(row.id) as Array<Record<string, any>>
    return {
      id: row.id,
      date: row.journal_date,
      period: row.period,
      sourceType: row.source_type,
      sourceId: row.source_id,
      kind: row.kind,
      memo: row.memo || undefined,
      currency: row.currency,
      status: row.status,
      reversesJournalId: row.reverses_journal_id || undefined,
      createdAt: row.created_at,
      lines: lines.map((line) => ({
        accountId: line.account_id,
        code: line.code,
        name: line.name,
        debit: toMajor(line.debit_minor),
        credit: toMajor(line.credit_minor),
        vatCode: line.vat_code || undefined,
        description: line.description || undefined,
      })),
    }
  }

  /** Debits and credits per account between two dates (both optional, inclusive). */
  public trialBalance(tenantId: string, range: { from?: string; to?: string } = {}): TrialBalance {
    this.seedChart(tenantId)
    const where = ['l.tenant_id = ?']
    const params: unknown[] = [tenantId]
    if (range.from && DATE.test(range.from)) {
      where.push('j.journal_date >= ?')
      params.push(range.from)
    }
    if (range.to && DATE.test(range.to)) {
      where.push('j.journal_date <= ?')
      params.push(range.to)
    }
    const sums = this.db()
      .prepare(
        `SELECT l.account_id, SUM(l.debit_minor) AS debit, SUM(l.credit_minor) AS credit
         FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id
         WHERE ${where.join(' AND ')} GROUP BY l.account_id`,
      )
      .all(...params) as Array<{ account_id: string; debit: number; credit: number }>
    const byAccount = new Map(sums.map((row) => [row.account_id, row]))
    const rows: TrialBalanceRow[] = this.listAccounts(tenantId)
      .map((account) => {
        const sum = byAccount.get(account.id)
        const debit = Number(sum?.debit || 0)
        const credit = Number(sum?.credit || 0)
        return {
          accountId: account.id,
          code: account.code,
          name: account.name,
          type: account.type,
          reportGroup: account.reportGroup,
          debit: toMajor(debit),
          credit: toMajor(credit),
          balance: toMajor(debit - credit),
        }
      })
      .filter((row) => row.debit !== 0 || row.credit !== 0)
    return {
      from: range.from,
      to: range.to,
      currency: orgBrandService.currency(tenantId),
      rows,
      totalDebit: toMajor(rows.reduce((sum, row) => sum + toMinor(row.debit), 0)),
      totalCredit: toMajor(rows.reduce((sum, row) => sum + toMinor(row.credit), 0)),
    }
  }

  public trialBalanceCsv(tenantId: string, range: { from?: string; to?: string } = {}): string {
    const tb = this.trialBalance(tenantId, range)
    return toCsv(
      ['Account code', 'Account', 'Type', 'Debit', 'Credit'],
      tb.rows.map((row) => [
        row.code,
        row.name,
        row.type,
        row.balance > 0 ? csvMoney(row.balance) : '',
        row.balance < 0 ? csvMoney(-row.balance) : '',
      ]),
    )
  }

  /** One row per journal line, in the shape accountants import (Xero manual journal columns). */
  public journalCsv(tenantId: string, range: { from?: string; to?: string } = {}): string {
    const where = ['j.tenant_id = ?']
    const params: unknown[] = [tenantId]
    if (range.from && DATE.test(range.from)) {
      where.push('j.journal_date >= ?')
      params.push(range.from)
    }
    if (range.to && DATE.test(range.to)) {
      where.push('j.journal_date <= ?')
      params.push(range.to)
    }
    const rows = this.db()
      .prepare(
        `SELECT j.journal_date, j.id, j.memo, j.source_type, j.currency, a.code, a.name, l.debit_minor, l.credit_minor,
                l.vat_code, l.description
         FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id JOIN ledger_accounts a ON a.id = l.account_id
         WHERE ${where.join(' AND ')} ORDER BY j.journal_date, j.created_at, l.debit_minor DESC`,
      )
      .all(...params) as Array<Record<string, any>>
    return toCsv(
      ['Date', 'Journal', 'Narration', 'Source', 'Account code', 'Account', 'Description', 'Debit', 'Credit', 'VAT', 'Currency'],
      rows.map((row) => [
        row.journal_date,
        String(row.id).slice(0, 8),
        row.memo || '',
        row.source_type,
        row.code,
        row.name,
        row.description || '',
        row.debit_minor ? csvMoney(toMajor(row.debit_minor)) : '',
        row.credit_minor ? csvMoney(toMajor(row.credit_minor)) : '',
        row.vat_code || '',
        row.currency,
      ]),
    )
  }

  public listPeriods(tenantId: string): PeriodView[] {
    return (
      this.db()
        .prepare(`SELECT * FROM ledger_periods WHERE tenant_id = ? ORDER BY period DESC`)
        .all(tenantId) as Array<Record<string, any>>
    ).map((row) => ({
      period: row.period,
      status: row.status,
      lockedBy: row.locked_by || undefined,
      lockedAt: row.locked_at || undefined,
    }))
  }

  /** Locks a month (and so every month before it) against new postings. */
  public lockPeriod(tenantId: string, period: string, userId?: string): PeriodView {
    if (!PERIOD.test(period)) throw new StatusException('Choose a month (YYYY-MM).', 400)
    if (period >= new Date().toISOString().slice(0, 7)) {
      throw new StatusException('Only a month that has ended can be locked.', 400)
    }
    const now = new Date().toISOString()
    this.db()
      .prepare(
        `INSERT INTO ledger_periods (tenant_id, period, status, locked_by, locked_at) VALUES (?, ?, 'locked', ?, ?)
         ON CONFLICT(tenant_id, period) DO UPDATE SET status = 'locked', locked_by = excluded.locked_by, locked_at = excluded.locked_at`,
      )
      .run(tenantId, period, userId || null, now)
    return { period, status: 'locked', lockedBy: userId, lockedAt: now }
  }

  /** Opens a month again so a correction can be posted. Months after it stay as they are. */
  public unlockPeriod(tenantId: string, period: string): PeriodView {
    if (!PERIOD.test(period)) throw new StatusException('Choose a month (YYYY-MM).', 400)
    const db = this.db()
    const through = this.lockedThrough(tenantId, db)
    db.transaction(() => {
      db.prepare(
        `UPDATE ledger_periods SET status = 'open', locked_by = NULL, locked_at = NULL WHERE tenant_id = ? AND period >= ?`,
      ).run(tenantId, period)
      if (through && period <= through) {
        // Reopening one month leaves the months before it closed.
        const [year, month] = period.split('-').map(Number)
        const before = new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7)
        db.prepare(
          `INSERT INTO ledger_periods (tenant_id, period, status, locked_at) VALUES (?, ?, 'locked', ?)
           ON CONFLICT(tenant_id, period) DO UPDATE SET status = 'locked'`,
        ).run(tenantId, before, new Date().toISOString())
      }
    })()
    return { period, status: 'open' }
  }

  /**
   * Reads a trial balance exported from the old accounts package (Xero: Reports → Trial Balance →
   * Export → CSV). Rows are matched to this chart by code, then by name.
   */
  public previewOpeningBalances(tenantId: string, content: string, asOf: string): OpeningBalancePreview {
    if (!DATE.test(String(asOf || ''))) throw new StatusException('Choose the date the balances are at.', 400)
    this.seedChart(tenantId)
    let table
    try {
      table = readFile(content, 'csv')
    } catch (error: any) {
      throw new StatusException(error?.message || 'The file could not be read.', 400)
    }
    const { mapped } = mapColumns(table.headers, OPENING_COLUMNS)
    if (!mapped.account && !mapped.code) throw new StatusException('The file needs an account code or name column.', 400)
    if (!mapped.debit && !mapped.credit && !mapped.balance) {
      throw new StatusException('The file needs Debit and Credit columns (or one Balance column).', 400)
    }
    const accounts = this.listAccounts(tenantId)
    const byCode = new Map(accounts.map((account) => [account.code.toLowerCase(), account]))
    const byName = new Map(accounts.map((account) => [squash(account.name), account]))
    const cell = (record: Record<string, string>, key: string) => (mapped[key] ? record[mapped[key][0]] : '')
    const rows: OpeningBalancePreview['rows'] = []
    table.records.forEach((record, index) => {
      const rawName = String(cell(record, 'account') || '').trim()
      // Xero writes "Sales (200)" in one column.
      const inline = rawName.match(/^(.*)\((\w+)\)\s*$/)
      const code = String(cell(record, 'code') || inline?.[2] || '').trim()
      const name = (inline ? inline[1] : rawName).trim()
      if (!code && !name) return
      if (/^total\b/i.test(name)) return
      let debit = Number(importAmount(cell(record, 'debit')) || 0)
      let credit = Number(importAmount(cell(record, 'credit')) || 0)
      if (!debit && !credit && mapped.balance) {
        const balance = Number(importAmount(cell(record, 'balance'), true) || 0)
        if (balance > 0) debit = balance
        else credit = -balance
      }
      if (!debit && !credit) return
      const account = (code ? byCode.get(code.toLowerCase()) : undefined) || (name ? byName.get(squash(name)) : undefined)
      rows.push({
        line: index + 2,
        account: account?.name || name || code,
        code: account?.code || code || undefined,
        accountId: account?.id,
        debit,
        credit,
        problem: account ? undefined : 'No account with this code or name. Add it to the chart first.',
      })
    })
    const totalDebit = toMajor(rows.reduce((sum, row) => sum + toMinor(row.debit), 0))
    const totalCredit = toMajor(rows.reduce((sum, row) => sum + toMinor(row.credit), 0))
    return {
      asOf,
      rows,
      totalDebit,
      totalCredit,
      difference: toMajor(toMinor(totalCredit) - toMinor(totalDebit)),
      ready: rows.length > 0 && rows.every((row) => !row.problem),
    }
  }

  /** Posts the opening balances as one journal. Importing the same file again does nothing; a new file replaces the old one. */
  public importOpeningBalances(
    tenantId: string,
    content: string,
    asOf: string,
    userId?: string,
  ): { journalId: string; created: boolean; preview: OpeningBalancePreview } {
    const preview = this.previewOpeningBalances(tenantId, content, asOf)
    if (!preview.ready) throw new StatusException('Some rows do not match an account. Fix them and try again.', 400)
    const digest = createHash('sha256').update(`${asOf}\n${content}`).digest('hex').slice(0, 24)
    const db = this.db()
    let result = { journalId: '', created: false }
    db.transaction(() => {
      const earlier = db
        .prepare(
          `SELECT id, source_id FROM ledger_journals WHERE tenant_id = ? AND source_type = 'opening_balance'
           AND kind = 'post' AND status = 'posted' AND source_id != ?`,
        )
        .all(tenantId, digest) as Array<{ id: string }>
      for (const journal of earlier) this.reverseJournal(tenantId, journal.id, { date: asOf, userId }, db)
      const lines: JournalLineInput[] = preview.rows.map((row) => ({
        accountId: row.accountId,
        debit: row.debit,
        credit: row.credit,
        description: 'Opening balance',
      }))
      if (preview.difference > 0) lines.push({ accountKey: 'opening_balances', debit: preview.difference })
      if (preview.difference < 0) lines.push({ accountKey: 'opening_balances', credit: -preview.difference })
      result = this.postJournal(
        {
          tenantId,
          date: asOf,
          sourceType: 'opening_balance',
          sourceId: digest,
          memo: `Opening balances at ${asOf}`,
          createdBy: userId,
          lines,
        },
        db,
      )
    })()
    return { ...result, preview }
  }
}

export const ledgerService = new LedgerService()
