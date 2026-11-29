import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { LedgerService } from '../LedgerService'

const ORG = 'org-sgk'

function ledgerDb(): Database.Database {
  const db = new Database(':memory:')
  db.exec(readFileSync(join(process.cwd(), 'migrations/166_ledger.sql'), 'utf-8'))
  return db
}

describe('LedgerService', () => {
  let db: Database.Database
  let ledger: LedgerService

  beforeEach(() => {
    db = ledgerDb()
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db as any)
    ledger = new LedgerService()
  })

  afterEach(() => jest.restoreAllMocks())

  it('seeds the UK chart once', () => {
    ledger.seedChart(ORG)
    ledger.seedChart(ORG)
    const accounts = ledger.listAccounts(ORG)
    expect(accounts.find((a) => a.systemKey === 'bank')?.code).toBe('090')
    expect(accounts.filter((a) => a.systemKey === 'sales')).toHaveLength(1)
  })

  it('posts a balanced journal once, in pounds by default', () => {
    const input = {
      tenantId: ORG,
      date: '2026-10-05',
      sourceType: 'job_bill',
      sourceId: 'ob-1',
      memo: 'Job FR-1',
      lines: [
        { accountKey: 'debtors' as const, debit: 120 },
        { accountKey: 'sales' as const, credit: 100 },
        { accountKey: 'vat_output' as const, credit: 20, vatCode: 'STD' },
      ],
    }
    const first = ledger.postJournal(input)
    const again = ledger.postJournal(input)
    expect(first.created).toBe(true)
    expect(again).toEqual({ journalId: first.journalId, created: false })
    const tb = ledger.trialBalance(ORG)
    expect(tb.currency).toBe('GBP')
    expect(tb.totalDebit).toBe(120)
    expect(tb.totalCredit).toBe(120)
    expect(tb.rows.find((r) => r.code === '820')?.balance).toBe(-20)
  })

  it('refuses a journal that does not balance', () => {
    expect(() =>
      ledger.postJournal({
        tenantId: ORG,
        date: '2026-10-05',
        sourceType: 'manual',
        sourceId: 'x',
        lines: [
          { accountKey: 'bank', debit: 10 },
          { accountKey: 'sales', credit: 9.99 },
        ],
      }),
    ).toThrow(/does not balance/)
  })

  it('refuses posting into a locked month and moves late events to the first open day', () => {
    ledger.lockPeriod(ORG, '2026-09')
    expect(ledger.isLocked(ORG, '2026-08-31')).toBe(true)
    expect(ledger.openDateFor(ORG, '2026-09-14')).toBe('2026-10-01')
    expect(() =>
      ledger.postJournal({
        tenantId: ORG,
        date: '2026-09-14',
        sourceType: 'manual',
        sourceId: 'late',
        lines: [
          { accountKey: 'bank', debit: 10 },
          { accountKey: 'sales', credit: 10 },
        ],
      }),
    ).toThrow(/locked/)
    ledger.unlockPeriod(ORG, '2026-09')
    expect(ledger.isLocked(ORG, '2026-09-14')).toBe(false)
    expect(ledger.isLocked(ORG, '2026-08-31')).toBe(true)
  })

  it('reverses a journal once, leaving the books at zero', () => {
    const { journalId } = ledger.postJournal({
      tenantId: ORG,
      date: '2026-10-05',
      sourceType: 'manual',
      sourceId: 'rev',
      lines: [
        { accountKey: 'expenses', debit: 50 },
        { accountKey: 'bank', credit: 50 },
      ],
    })
    const reversal = ledger.reverseJournal(ORG, journalId, { date: '2026-10-06' })
    const replay = ledger.reverseJournal(ORG, journalId, { date: '2026-10-06' })
    expect(replay.journalId).toBe(reversal.journalId)
    expect(ledger.trialBalance(ORG).rows.every((row) => row.balance === 0)).toBe(true)
    expect(() => ledger.reverseJournal(ORG, reversal.journalId)).toThrow(/cannot itself be reversed/)
  })

  it('imports a Xero trial balance as opening balances, and a second file replaces the first', () => {
    const xero = ['Account,Debit,Credit', 'Bank current account (090),1500.00,', 'Sales (200),,1200.00', 'Total,1500.00,1200.00'].join('\n')
    const preview = ledger.previewOpeningBalances(ORG, xero, '2026-09-30')
    expect(preview.ready).toBe(true)
    expect(preview.rows).toHaveLength(2)
    expect(preview.difference).toBe(-300)
    ledger.importOpeningBalances(ORG, xero, '2026-09-30')
    expect(ledger.importOpeningBalances(ORG, xero, '2026-09-30').created).toBe(false)
    let tb = ledger.trialBalance(ORG)
    expect(tb.rows.find((r) => r.code === '980')?.balance).toBe(-300)

    const corrected = ['Account Code,Account,Debit,Credit', '090,Bank,1600,', '200,Sales,,1600'].join('\n')
    ledger.importOpeningBalances(ORG, corrected, '2026-09-30')
    tb = ledger.trialBalance(ORG)
    expect(tb.rows.find((r) => r.code === '090')?.balance).toBe(1600)
    expect(tb.rows.find((r) => r.code === '980')?.balance || 0).toBe(0)
  })

  it('flags rows that match no account', () => {
    const preview = ledger.previewOpeningBalances(ORG, 'Account,Debit,Credit\nMystery,10,\n', '2026-09-30')
    expect(preview.ready).toBe(false)
    expect(preview.rows[0].problem).toMatch(/No account/)
  })

  it('exports journals and the trial balance as CSV with negatives kept as numbers', () => {
    ledger.postJournal({
      tenantId: ORG,
      date: '2026-10-05',
      sourceType: 'manual',
      sourceId: 'csv',
      memo: '=cmd',
      lines: [
        { accountKey: 'bank', debit: 10 },
        { accountKey: 'sales', credit: 10 },
      ],
    })
    const journal = ledger.journalCsv(ORG)
    expect(journal.startsWith('\uFEFFDate,Journal')).toBe(true)
    expect(journal).toContain("'=cmd")
    expect(ledger.trialBalanceCsv(ORG)).toContain('200,Sales,income,,10.00')
  })
})
