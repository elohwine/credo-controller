/**
 * Bank statements beside the books (SGK edition). A statement CSV is read with the same readers
 * as the job and staff imports (`utils/importTable`: header aliases, UK day-first dates, money
 * cells), each line is suggested a match against payments already in the books, and someone
 * confirms it. A line with no payment behind it (bank charges, interest, a transfer) becomes its
 * own journal through `LedgerService`.
 */
import type { Database } from 'better-sqlite3'

import { createHash, randomUUID } from 'crypto'

import { StatusException } from '../errors'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { cleanText, importAmount, importDate, mapColumns, readFile, type ColumnSpec } from '../utils/importTable'

import { ledgerPostingService } from './LedgerPostingService'
import { ledgerService, type SystemAccountKey } from './LedgerService'
import { orgBrandService } from './OrgBrandService'

export interface BankAccountView {
  id: string
  name: string
  sortCode?: string
  accountLast4?: string
  currency: string
  ledgerAccountId: string
  ledgerCode: string
  lines: number
  matched: number
  unmatched: number
  /** Every line on or before this date is matched. */
  reconciledTo?: string
  /** The last balance the bank printed. */
  statementBalance?: number
  /** What the books say is in this account. */
  booksBalance: number
}

export interface StatementLineView {
  id: string
  bankAccountId: string
  date: string
  description: string
  reference?: string
  amount: number
  balance?: number
  status: 'unmatched' | 'matched'
  match?: { type: 'allocation' | 'journal'; targetId: string; journalId?: string; label: string; matchedAt: string }
}

export interface MatchSuggestion {
  type: 'allocation'
  targetId: string
  label: string
  date: string
  amount: number
  score: number
  why: string
}

export interface StatementPreviewRow {
  line: number
  date?: string
  description: string
  reference?: string
  amount?: number
  balance?: number
  duplicate?: boolean
  problem?: string
}

export interface StatementPreview {
  rows: StatementPreviewRow[]
  newLines: number
  duplicates: number
  problems: number
  columns: Record<string, string[]>
}

export type LineJournalKind = 'bank_charges' | 'interest' | 'transfer' | 'other'

const STATEMENT_COLUMNS: ColumnSpec[] = [
  { key: 'date', meaning: 'Date', aliases: ['date', 'transactiondate', 'postingdate', 'posteddate', 'valuedate'], required: true },
  {
    key: 'description',
    meaning: 'Description',
    aliases: ['description', 'details', 'narrative', 'transactiondescription', 'memo', 'payee', 'name'],
  },
  { key: 'reference', meaning: 'Reference', aliases: ['reference', 'ref', 'transactionreference', 'chequenumber', 'type'] },
  { key: 'amount', meaning: 'Amount (money out negative)', aliases: ['amount', 'value', 'transactionamount', 'net'] },
  { key: 'paidIn', meaning: 'Money in', aliases: ['paidin', 'moneyin', 'credit', 'credits', 'deposit', 'deposits', 'in'] },
  { key: 'paidOut', meaning: 'Money out', aliases: ['paidout', 'moneyout', 'debit', 'debits', 'withdrawal', 'withdrawals', 'out'] },
  { key: 'balance', meaning: 'Balance', aliases: ['balance', 'runningbalance', 'closingbalance'] },
]

const toMinor = (n: number) => Math.round(Number(n || 0) * 100)
const toMajor = (n: number) => Math.round(Number(n || 0)) / 100
const DAY = 86400000

export class BankReconciliationService {
  private db(): Database {
    return DatabaseManager.getDatabase()
  }

  public listAccounts(tenantId: string): BankAccountView[] {
    const db = this.db()
    const accounts = db
      .prepare(
        `SELECT b.*, a.code AS ledger_code FROM bank_accounts b JOIN ledger_accounts a ON a.id = b.ledger_account_id
         WHERE b.tenant_id = ? ORDER BY b.created_at`,
      )
      .all(tenantId) as Array<Record<string, any>>
    const tb = accounts.length ? ledgerService.trialBalance(tenantId) : undefined
    return accounts.map((row) => {
      const counts = db
        .prepare(
          `SELECT COUNT(*) AS lines, SUM(CASE WHEN status = 'matched' THEN 1 ELSE 0 END) AS matched
           FROM bank_statement_lines WHERE bank_account_id = ?`,
        )
        .get(row.id) as { lines: number; matched: number | null }
      const firstOpen = db
        .prepare(`SELECT MIN(line_date) AS d FROM bank_statement_lines WHERE bank_account_id = ? AND status = 'unmatched'`)
        .get(row.id) as { d?: string }
      const lastMatched = db
        .prepare(
          `SELECT MAX(line_date) AS d FROM bank_statement_lines WHERE bank_account_id = ? AND status = 'matched'
             ${firstOpen?.d ? 'AND line_date < ?' : ''}`,
        )
        .get(...(firstOpen?.d ? [row.id, firstOpen.d] : [row.id])) as { d?: string }
      const last = db
        .prepare(
          `SELECT balance_minor FROM bank_statement_lines WHERE bank_account_id = ? AND balance_minor IS NOT NULL
           ORDER BY line_date DESC, created_at DESC LIMIT 1`,
        )
        .get(row.id) as { balance_minor?: number } | undefined
      const lines = Number(counts?.lines || 0)
      const matched = Number(counts?.matched || 0)
      return {
        id: row.id,
        name: row.name,
        sortCode: row.sort_code || undefined,
        accountLast4: row.account_last4 || undefined,
        currency: row.currency,
        ledgerAccountId: row.ledger_account_id,
        ledgerCode: row.ledger_code,
        lines,
        matched,
        unmatched: lines - matched,
        reconciledTo: lastMatched?.d || undefined,
        statementBalance: last?.balance_minor !== undefined && last?.balance_minor !== null ? toMajor(last.balance_minor) : undefined,
        booksBalance: tb?.rows.find((r) => r.accountId === row.ledger_account_id)?.balance || 0,
      }
    })
  }

  /** The first account uses the chart's bank account; each further one gets its own (091, 092, ...). */
  public addAccount(
    tenantId: string,
    input: { name: string; sortCode?: string; accountNumber?: string; currency?: string },
  ): BankAccountView {
    const name = cleanText(input.name, 80)
    if (!name) throw new StatusException('Name the bank account, for example "Business current account".', 400)
    const db = this.db()
    ledgerService.seedChart(tenantId)
    const existing = db.prepare(`SELECT ledger_account_id FROM bank_accounts WHERE tenant_id = ?`).all(tenantId) as Array<{
      ledger_account_id: string
    }>
    let ledgerAccountId: string
    const bank = ledgerService.listAccounts(tenantId).find((a) => a.systemKey === 'bank')!
    if (!existing.some((row) => row.ledger_account_id === bank.id)) {
      ledgerAccountId = bank.id
    } else {
      const codes = new Set(ledgerService.listAccounts(tenantId).map((a) => a.code))
      let n = 91
      while (codes.has(String(n).padStart(3, '0'))) n += 1
      ledgerAccountId = ledgerService.addAccount(tenantId, {
        code: String(n).padStart(3, '0'),
        name,
        type: 'asset',
        reportGroup: 'current_asset',
      }).id
    }
    const id = randomUUID()
    const digits = String(input.accountNumber || '').replace(/\D/g, '')
    db.prepare(
      `INSERT INTO bank_accounts (id, tenant_id, name, sort_code, account_last4, currency, ledger_account_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      tenantId,
      name,
      cleanText(input.sortCode, 12) || null,
      digits ? digits.slice(-4) : null,
      (input.currency || orgBrandService.currency(tenantId)).toUpperCase(),
      ledgerAccountId,
      new Date().toISOString(),
    )
    return this.listAccounts(tenantId).find((a) => a.id === id)!
  }

  private account(tenantId: string, bankAccountId: string): Record<string, any> {
    const row = this.db()
      .prepare(`SELECT * FROM bank_accounts WHERE id = ? AND tenant_id = ?`)
      .get(bankAccountId, tenantId) as Record<string, any> | undefined
    if (!row) throw new StatusException('Bank account not found.', 404)
    return row
  }

  private parse(content: string): { rows: Array<StatementPreviewRow & { hash: string }>; columns: Record<string, string[]> } {
    let table
    try {
      table = readFile(content, 'csv')
    } catch (error: any) {
      throw new StatusException(error?.message || 'The file could not be read.', 400)
    }
    const { mapped } = mapColumns(table.headers, STATEMENT_COLUMNS)
    if (!mapped.date) throw new StatusException('The file needs a Date column.', 400)
    if (!mapped.amount && !mapped.paidIn && !mapped.paidOut) {
      throw new StatusException('The file needs an Amount column, or Money in and Money out columns.', 400)
    }
    const cell = (record: Record<string, string>, key: string) => (mapped[key] ? record[mapped[key][0]] : '')
    const rows = table.records.map((record, index) => {
      const date = importDate(cell(record, 'date'))
      const description = cleanText(cell(record, 'description'), 200) || cleanText(cell(record, 'reference'), 200) || 'Bank line'
      const reference = cleanText(cell(record, 'reference'), 80) || undefined
      let amount: number | null | undefined
      if (mapped.amount) amount = importAmount(cell(record, 'amount'), true)
      else {
        const paidIn = importAmount(cell(record, 'paidIn'))
        const paidOut = importAmount(cell(record, 'paidOut'))
        amount = paidIn ? paidIn : paidOut ? -paidOut : paidIn === null || paidOut === null ? null : undefined
      }
      const balance = importAmount(cell(record, 'balance'), true)
      const problem = !date
        ? 'The date is missing or not understood.'
        : amount === null || amount === undefined || amount === 0
          ? 'The amount is missing or not a number.'
          : undefined
      const hash = createHash('sha256')
        .update(`${description}|${reference || ''}|${balance ?? ''}`)
        .digest('hex')
        .slice(0, 24)
      return {
        line: index + 2,
        date: date || undefined,
        description,
        reference,
        amount: amount ?? undefined,
        balance: balance ?? undefined,
        problem,
        hash,
      }
    })
    return { rows, columns: mapped }
  }

  private isDuplicate(bankAccountId: string, row: { date?: string; amount?: number; hash: string }): boolean {
    return Boolean(
      this.db()
        .prepare(
          `SELECT 1 FROM bank_statement_lines WHERE bank_account_id = ? AND line_date = ? AND amount_minor = ? AND ref_hash = ?`,
        )
        .get(bankAccountId, row.date, toMinor(row.amount || 0), row.hash),
    )
  }

  public preview(tenantId: string, bankAccountId: string, content: string): StatementPreview {
    this.account(tenantId, bankAccountId)
    const { rows, columns } = this.parse(content)
    const out = rows.map(({ hash, ...row }) => ({
      ...row,
      duplicate: !row.problem && this.isDuplicate(bankAccountId, { ...row, hash }),
    }))
    return {
      rows: out,
      newLines: out.filter((r) => !r.problem && !r.duplicate).length,
      duplicates: out.filter((r) => r.duplicate).length,
      problems: out.filter((r) => r.problem).length,
      columns,
    }
  }

  /** Adds the new lines. Importing the same file again adds nothing. */
  public commit(tenantId: string, bankAccountId: string, content: string): { added: number; duplicates: number; skipped: number } {
    this.account(tenantId, bankAccountId)
    const { rows } = this.parse(content)
    const db = this.db()
    const importId = randomUUID()
    const now = new Date().toISOString()
    const insert = db.prepare(
      `INSERT OR IGNORE INTO bank_statement_lines
         (id, tenant_id, bank_account_id, line_date, description, reference, amount_minor, balance_minor, ref_hash, import_id, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unmatched', ?)`,
    )
    let added = 0
    let duplicates = 0
    let skipped = 0
    db.transaction(() => {
      for (const row of rows) {
        if (row.problem || !row.date || !row.amount) {
          skipped += 1
          continue
        }
        const result = insert.run(
          randomUUID(),
          tenantId,
          bankAccountId,
          row.date,
          row.description,
          row.reference || null,
          toMinor(row.amount),
          row.balance !== undefined ? toMinor(row.balance) : null,
          row.hash,
          importId,
          now,
        )
        if (result.changes) added += 1
        else duplicates += 1
      }
    })()
    return { added, duplicates, skipped }
  }

  public lines(
    tenantId: string,
    bankAccountId: string,
    filter: { status?: 'unmatched' | 'matched'; limit?: number; offset?: number } = {},
  ): { items: StatementLineView[]; total: number } {
    this.account(tenantId, bankAccountId)
    const where = ['l.bank_account_id = ?']
    const params: unknown[] = [bankAccountId]
    if (filter.status) {
      where.push('l.status = ?')
      params.push(filter.status)
    }
    const db = this.db()
    const total = (
      db.prepare(`SELECT COUNT(*) AS n FROM bank_statement_lines l WHERE ${where.join(' AND ')}`).get(...params) as { n: number }
    ).n
    const limit = Math.min(Math.max(Number(filter.limit) || 50, 1), 500)
    const offset = Math.max(Number(filter.offset) || 0, 0)
    const rows = db
      .prepare(
        `SELECT l.*, m.match_type, m.target_id, m.journal_id, m.matched_at FROM bank_statement_lines l
         LEFT JOIN bank_matches m ON m.line_id = l.id
         WHERE ${where.join(' AND ')} ORDER BY l.line_date DESC, l.created_at DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Array<Record<string, any>>
    return { items: rows.map((row) => this.lineView(row)), total }
  }

  private lineView(row: Record<string, any>): StatementLineView {
    return {
      id: row.id,
      bankAccountId: row.bank_account_id,
      date: row.line_date,
      description: row.description,
      reference: row.reference || undefined,
      amount: toMajor(row.amount_minor),
      balance: row.balance_minor !== null && row.balance_minor !== undefined ? toMajor(row.balance_minor) : undefined,
      status: row.status,
      match: row.match_type
        ? {
            type: row.match_type,
            targetId: row.target_id,
            journalId: row.journal_id || undefined,
            label: this.matchLabel(row.match_type, row.target_id, row.journal_id),
            matchedAt: row.matched_at,
          }
        : undefined,
    }
  }

  private matchLabel(type: string, targetId: string, journalId?: string): string {
    const db = this.db()
    if (type === 'allocation') {
      const row = db
        .prepare(
          `SELECT o.description, o.direction FROM settlement_allocations a JOIN financial_obligations o ON o.id = a.obligation_id WHERE a.id = ?`,
        )
        .get(targetId) as { description?: string; direction?: string } | undefined
      return row ? `${row.direction === 'receivable' ? 'Paid in' : 'Paid out'}: ${row.description}` : 'Payment'
    }
    const journal = db.prepare(`SELECT memo FROM ledger_journals WHERE id = ?`).get(journalId || targetId) as
      | { memo?: string }
      | undefined
    return journal?.memo || 'Journal'
  }

  private line(tenantId: string, lineId: string): Record<string, any> {
    const row = this.db()
      .prepare(`SELECT * FROM bank_statement_lines WHERE id = ? AND tenant_id = ?`)
      .get(lineId, tenantId) as Record<string, any> | undefined
    if (!row) throw new StatusException('Bank line not found.', 404)
    return row
  }

  /**
   * Payments in the books that could be this line: the same amount (money in for a payment
   * received, money out for one made), within a week, not matched yet. A reference that appears
   * in the line ranks it first.
   */
  public suggestions(tenantId: string, lineId: string): MatchSuggestion[] {
    const line = this.line(tenantId, lineId)
    const amount = Math.abs(Number(line.amount_minor)) / 100
    const direction = Number(line.amount_minor) > 0 ? 'receivable' : 'payable'
    const date = new Date(`${line.line_date}T00:00:00Z`).getTime()
    const from = new Date(date - 7 * DAY).toISOString()
    const to = new Date(date + 8 * DAY).toISOString()
    const rows = this.db()
      .prepare(
        `SELECT a.id, a.amount, a.unapplied_amount, a.applied_at, a.settlement_id, a.metadata, o.description, o.counterparty_name
         FROM settlement_allocations a JOIN financial_obligations o ON o.id = a.obligation_id
         WHERE o.tenant_id = ? AND o.direction = ? AND a.status = 'applied' AND a.applied_at >= ? AND a.applied_at < ?
           AND NOT EXISTS (SELECT 1 FROM bank_matches m WHERE m.match_type = 'allocation' AND m.target_id = a.id)`,
      )
      .all(tenantId, direction, from, to) as Array<Record<string, any>>
    const haystack = `${line.description} ${line.reference || ''}`.toLowerCase()
    return rows
      .map((row) => {
        const paid = Math.round((Number(row.amount) + (direction === 'receivable' ? Number(row.unapplied_amount || 0) : 0)) * 100) / 100
        if (Math.abs(paid - amount) >= 0.005) return undefined
        let meta: Record<string, any> = {}
        try {
          meta = JSON.parse(row.metadata || '{}')
        } catch {
          meta = {}
        }
        const refs = [row.settlement_id, meta.reference, meta.providerRef, row.counterparty_name]
          .map((ref) => String(ref || '').trim().toLowerCase())
          .filter((ref) => ref.length >= 4)
        const byRef = refs.some((ref) => haystack.includes(ref))
        const days = Math.abs(new Date(row.applied_at).getTime() - date) / DAY
        return {
          type: 'allocation' as const,
          targetId: row.id,
          label: `${direction === 'receivable' ? 'Paid in' : 'Paid out'}: ${row.description}`,
          date: String(row.applied_at).slice(0, 10),
          amount: paid,
          score: (byRef ? 100 : 0) + Math.max(0, 10 - Math.round(days)),
          why: byRef ? 'Same amount and the reference matches' : `Same amount, ${Math.round(days)} day(s) apart`,
        }
      })
      .filter((s): s is MatchSuggestion => Boolean(s))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
  }

  /**
   * Confirms a line is a payment already in the books. Payments are posted to the chart's bank
   * account; when this line is in another account, a transfer journal moves it there.
   */
  public matchAllocation(tenantId: string, lineId: string, allocationId: string, userId?: string): StatementLineView {
    const db = this.db()
    const line = this.line(tenantId, lineId)
    if (line.status === 'matched') throw new StatusException('This line is already matched.', 409)
    const allocation = db
      .prepare(
        `SELECT a.*, o.direction, o.tenant_id FROM settlement_allocations a JOIN financial_obligations o ON o.id = a.obligation_id
         WHERE a.id = ? AND o.tenant_id = ?`,
      )
      .get(allocationId, tenantId) as Record<string, any> | undefined
    if (!allocation) throw new StatusException('Payment not found.', 404)
    if (db.prepare(`SELECT 1 FROM bank_matches WHERE match_type = 'allocation' AND target_id = ?`).get(allocationId)) {
      throw new StatusException('That payment is already matched to another bank line.', 409)
    }
    const signed = (allocation.direction === 'receivable' ? 1 : -1) *
      toMinor(Number(allocation.amount) + (allocation.direction === 'receivable' ? Number(allocation.unapplied_amount || 0) : 0))
    if (signed !== Number(line.amount_minor)) throw new StatusException('The amounts are different.', 400)
    const journalId = ledgerPostingService.postAllocation(allocationId)
    const account = this.account(tenantId, line.bank_account_id)
    const matchId = randomUUID()
    db.transaction(() => {
      const bank = ledgerService.listAccounts(tenantId).find((a) => a.systemKey === 'bank')!
      if (account.ledger_account_id !== bank.id) {
        const amount = Math.abs(Number(line.amount_minor)) / 100
        const into = Number(line.amount_minor) > 0
        ledgerService.postJournal({
          tenantId,
          date: ledgerService.openDateFor(tenantId, line.line_date),
          sourceType: 'bank_match',
          sourceId: matchId,
          memo: `Moved to ${account.name}`,
          currency: account.currency,
          lines: into
            ? [
                { accountId: account.ledger_account_id, debit: amount },
                { accountId: bank.id, credit: amount },
              ]
            : [
                { accountId: bank.id, debit: amount },
                { accountId: account.ledger_account_id, credit: amount },
              ],
        })
      }
      db.prepare(
        `INSERT INTO bank_matches (id, tenant_id, line_id, match_type, target_id, journal_id, matched_by, matched_at)
         VALUES (?, ?, ?, 'allocation', ?, ?, ?, ?)`,
      ).run(matchId, tenantId, lineId, allocationId, journalId || null, userId || null, new Date().toISOString())
      db.prepare(`UPDATE bank_statement_lines SET status = 'matched' WHERE id = ?`).run(lineId)
    })()
    return this.lineView(this.lineRow(lineId))
  }

  private lineRow(lineId: string): Record<string, any> {
    return this.db()
      .prepare(
        `SELECT l.*, m.match_type, m.target_id, m.journal_id, m.matched_at FROM bank_statement_lines l
         LEFT JOIN bank_matches m ON m.line_id = l.id WHERE l.id = ?`,
      )
      .get(lineId) as Record<string, any>
  }

  /** A line with nothing behind it in the books becomes its own journal: bank charges, interest, a transfer or another account. */
  public postLine(
    tenantId: string,
    lineId: string,
    input: { kind: LineJournalKind; accountId?: string; toBankAccountId?: string; memo?: string },
    userId?: string,
  ): StatementLineView {
    const db = this.db()
    const line = this.line(tenantId, lineId)
    if (line.status === 'matched') throw new StatusException('This line is already matched.', 409)
    const account = this.account(tenantId, line.bank_account_id)
    const amount = Math.abs(Number(line.amount_minor)) / 100
    const into = Number(line.amount_minor) > 0
    let other: { accountKey?: SystemAccountKey; accountId?: string }
    if (input.kind === 'bank_charges') other = { accountKey: 'bank_charges' }
    else if (input.kind === 'interest') other = { accountKey: 'interest_income' }
    else if (input.kind === 'transfer') {
      other = input.toBankAccountId
        ? { accountId: this.account(tenantId, input.toBankAccountId).ledger_account_id }
        : { accountKey: 'clearing' }
    } else {
      if (!input.accountId) throw new StatusException('Choose the account this line belongs to.', 400)
      other = { accountId: input.accountId }
    }
    if (input.kind === 'transfer' && input.toBankAccountId) {
      // The other account's statement shows the same transfer; once one side is recorded, the other side links to it.
      const twin = db
        .prepare(
          `SELECT m.journal_id FROM bank_matches m
           JOIN bank_statement_lines l ON l.id = m.line_id
           JOIN ledger_journals j ON j.id = m.journal_id
           WHERE m.tenant_id = ? AND m.match_type = 'journal' AND l.bank_account_id = ? AND l.amount_minor = ?
             AND j.status = 'posted' AND ABS(julianday(l.line_date) - julianday(?)) <= 7
             AND EXISTS (SELECT 1 FROM ledger_lines x WHERE x.journal_id = j.id AND x.account_id = ?)
             AND (SELECT COUNT(*) FROM bank_matches o WHERE o.journal_id = j.id) = 1
           ORDER BY ABS(julianday(l.line_date) - julianday(?)) LIMIT 1`,
        )
        .get(tenantId, input.toBankAccountId, -Number(line.amount_minor), line.line_date, account.ledger_account_id, line.line_date) as
        | { journal_id: string }
        | undefined
      if (twin) {
        db.transaction(() => {
          db.prepare(
            `INSERT INTO bank_matches (id, tenant_id, line_id, match_type, target_id, journal_id, matched_by, matched_at)
             VALUES (?, ?, ?, 'journal', ?, ?, ?, ?)`,
          ).run(randomUUID(), tenantId, lineId, twin.journal_id, twin.journal_id, userId || null, new Date().toISOString())
          db.prepare(`UPDATE bank_statement_lines SET status = 'matched' WHERE id = ?`).run(lineId)
        })()
        return this.lineView(this.lineRow(lineId))
      }
    }
    const memo = cleanText(input.memo, 200) || line.description
    // A line unmatched and posted again gets a new journal; the reversed one stays in the history.
    const earlier = (
      db.prepare(`SELECT COUNT(*) AS n FROM ledger_journals WHERE tenant_id = ? AND source_type = 'bank_line' AND source_id = ? AND reverses_journal_id IS NULL`).get(tenantId, lineId) as { n: number }
    ).n
    const journal = ledgerService.postJournal({
      tenantId,
      date: ledgerService.openDateFor(tenantId, line.line_date),
      sourceType: 'bank_line',
      sourceId: lineId,
      kind: earlier ? `post:${earlier}` : 'post',
      memo,
      currency: account.currency,
      createdBy: userId,
      lines: into
        ? [
            { accountId: account.ledger_account_id, debit: amount, description: memo },
            { ...other, credit: amount, description: memo },
          ]
        : [
            { ...other, debit: amount, description: memo },
            { accountId: account.ledger_account_id, credit: amount, description: memo },
          ],
    })
    db.transaction(() => {
      db.prepare(
        `INSERT INTO bank_matches (id, tenant_id, line_id, match_type, target_id, journal_id, matched_by, matched_at)
         VALUES (?, ?, ?, 'journal', ?, ?, ?, ?)`,
      ).run(randomUUID(), tenantId, lineId, journal.journalId, journal.journalId, userId || null, new Date().toISOString())
      db.prepare(`UPDATE bank_statement_lines SET status = 'matched' WHERE id = ?`).run(lineId)
    })()
    return this.lineView(this.lineRow(lineId))
  }

  /** Undoes a match. A journal made from the line, or a transfer made by the match, is reversed. */
  public unmatch(tenantId: string, lineId: string, userId?: string): StatementLineView {
    const db = this.db()
    this.line(tenantId, lineId)
    const match = db.prepare(`SELECT * FROM bank_matches WHERE line_id = ? AND tenant_id = ?`).get(lineId, tenantId) as
      | Record<string, any>
      | undefined
    if (!match) return this.lineView(this.lineRow(lineId))
    db.transaction(() => {
      const shared =
        match.match_type === 'journal' &&
        (db.prepare(`SELECT COUNT(*) AS n FROM bank_matches WHERE journal_id = ?`).get(match.journal_id) as { n: number }).n > 1
      if (shared) {
        // The other side of a transfer still points at this journal; only this line lets go.
      } else if (match.match_type === 'journal') {
        ledgerService.reverseJournal(tenantId, match.journal_id, { userId, memo: 'Bank line unmatched' })
      } else {
        const transfer = ledgerService.journalFor(tenantId, 'bank_match', match.id)
        if (transfer) ledgerService.reverseJournal(tenantId, transfer, { userId, memo: 'Bank line unmatched' })
      }
      db.prepare(`DELETE FROM bank_matches WHERE id = ?`).run(match.id)
      db.prepare(`UPDATE bank_statement_lines SET status = 'unmatched' WHERE id = ?`).run(lineId)
    })()
    return this.lineView(this.lineRow(lineId))
  }
}

export const bankReconciliationService = new BankReconciliationService()
