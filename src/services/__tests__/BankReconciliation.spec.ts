import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { BankReconciliationService } from '../BankReconciliationService'
import { businessTransactionService } from '../BusinessTransactionService'
import { ledgerService } from '../LedgerService'

const ORG = 'org-sgk'

function db(): Database.Database {
  const d = new Database(':memory:')
  d.exec(`
    CREATE TABLE business_transactions (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, transaction_type TEXT NOT NULL, reference TEXT, title TEXT NOT NULL,
      status TEXT NOT NULL, parent_transaction_id TEXT, source_type TEXT NOT NULL, source_id TEXT NOT NULL,
      metadata TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(tenant_id, source_type, source_id)
    );
    CREATE TABLE business_transaction_links (
      id TEXT PRIMARY KEY, business_transaction_id TEXT NOT NULL, link_type TEXT NOT NULL, link_id TEXT NOT NULL,
      relation TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(link_type, link_id, relation)
    );
    CREATE TABLE financial_obligations (
      id TEXT PRIMARY KEY, business_transaction_id TEXT NOT NULL, tenant_id TEXT NOT NULL, direction TEXT NOT NULL,
      counterparty_ref TEXT, counterparty_name TEXT, description TEXT NOT NULL, original_amount REAL NOT NULL,
      currency TEXT NOT NULL, due_date TEXT, balance_due REAL NOT NULL, status TEXT NOT NULL, source_type TEXT NOT NULL,
      source_id TEXT NOT NULL, metadata TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(tenant_id, direction, source_type, source_id)
    );
    CREATE TABLE settlement_allocations (
      id TEXT PRIMARY KEY, obligation_id TEXT NOT NULL, settlement_type TEXT NOT NULL, settlement_id TEXT NOT NULL,
      amount REAL NOT NULL, currency TEXT NOT NULL, status TEXT NOT NULL, applied_at TEXT NOT NULL, metadata TEXT NOT NULL,
      unapplied_amount REAL NOT NULL DEFAULT 0, UNIQUE(obligation_id, settlement_type, settlement_id)
    );
  `)
  for (const file of ['166_ledger.sql', '167_bank_statements.sql']) {
    d.exec(readFileSync(join(process.cwd(), 'migrations', file), 'utf-8'))
  }
  return d
}

const STATEMENT = [
  'Date,Description,Reference,Paid in,Paid out,Balance',
  '03/11/2026,FASTER PAYMENT LIDL STORE 214,PL-ABC123,120.00,,1120.00',
  '04/11/2026,MONTHLY ACCOUNT FEE,,,7.50,1112.50',
  '05/11/2026,,,,,',
].join('\n')

describe('BankReconciliationService', () => {
  let bank: BankReconciliationService
  let accountId: string

  beforeEach(() => {
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db() as any)
    bank = new BankReconciliationService()
    accountId = bank.addAccount(ORG, { name: 'Business current account', accountNumber: '12345678' }).id
  })

  afterEach(() => jest.restoreAllMocks())

  it('uses the chart bank account first and a new account for the second bank', () => {
    const second = bank.addAccount(ORG, { name: 'Savings' })
    const accounts = bank.listAccounts(ORG)
    expect(accounts.map((a) => a.ledgerCode)).toEqual(['090', '091'])
    expect(accounts[0].accountLast4).toBe('5678')
    expect(second.currency).toBe('GBP')
  })

  it('reads day-first dates and money in/out columns, and importing twice adds nothing', () => {
    const preview = bank.preview(ORG, accountId, STATEMENT)
    expect(preview.newLines).toBe(2)
    expect(preview.problems).toBe(1)
    expect(preview.rows[0]).toMatchObject({ date: '2026-11-03', amount: 120, balance: 1120 })
    expect(preview.rows[1]).toMatchObject({ date: '2026-11-04', amount: -7.5 })
    expect(bank.commit(ORG, accountId, STATEMENT)).toEqual({ added: 2, duplicates: 0, skipped: 1 })
    expect(bank.commit(ORG, accountId, STATEMENT)).toEqual({ added: 0, duplicates: 2, skipped: 1 })
    expect(bank.preview(ORG, accountId, STATEMENT).duplicates).toBe(2)
  })

  it('suggests the payment with the same amount and reference, and matches it once', () => {
    bank.commit(ORG, accountId, STATEMENT)
    const transactionId = businessTransactionService.ensureTransaction({ tenantId: ORG, transactionType: 'sale', sourceType: 'x', sourceId: '1', title: 'Job' })
    const obligationId = businessTransactionService.ensureObligation({
      transactionId, tenantId: ORG, direction: 'receivable', sourceType: 'job_bill', sourceId: 'run-1', description: 'Job FR-1', amount: 120, currency: 'GBP',
    })
    const allocationId = businessTransactionService.allocateSettlement({ obligationId, settlementType: 'payment_link', settlementId: 'PL-ABC123', amount: 120 })!
    DatabaseManager.getDatabase().prepare(`UPDATE settlement_allocations SET applied_at = '2026-11-02T16:00:00Z'`).run()
    const line = bank.lines(ORG, accountId).items.find((l) => l.amount === 120)!
    const [best] = bank.suggestions(ORG, line.id)
    expect(best).toMatchObject({ targetId: allocationId, why: 'Same amount and the reference matches' })
    const matched = bank.matchAllocation(ORG, line.id, allocationId)
    expect(matched.status).toBe('matched')
    expect(matched.match?.label).toBe('Paid in: Job FR-1')
    expect(() => bank.matchAllocation(ORG, line.id, allocationId)).toThrow(/already matched/)
    expect(bank.suggestions(ORG, line.id)).toHaveLength(0)
    const tb = Object.fromEntries(ledgerService.trialBalance(ORG).rows.map((r) => [r.code, r.balance]))
    expect(tb['090']).toBe(120)
  })

  it('records a transfer between our own accounts once, from whichever side comes first', () => {
    const savings = bank.addAccount(ORG, { name: 'Savings' }).id
    bank.commit(ORG, accountId, 'Date,Description,Amount\n06/11/2026,TO SAVINGS,-500.00')
    bank.commit(ORG, savings, 'Date,Description,Amount\n07/11/2026,FROM CURRENT,500.00')
    const out = bank.lines(ORG, accountId).items[0]
    const into = bank.lines(ORG, savings).items[0]
    bank.postLine(ORG, out.id, { kind: 'transfer', toBankAccountId: savings })
    bank.postLine(ORG, into.id, { kind: 'transfer', toBankAccountId: accountId })
    const tb = Object.fromEntries(ledgerService.trialBalance(ORG).rows.map((r) => [r.code, r.balance]))
    expect(tb).toMatchObject({ '090': -500, '091': 500 })
    expect(bank.lines(ORG, savings).items[0].status).toBe('matched')
    bank.unmatch(ORG, into.id)
    expect(Object.fromEntries(ledgerService.trialBalance(ORG).rows.map((r) => [r.code, r.balance]))).toMatchObject({ '090': -500, '091': 500 })
  })

  it('turns a bank fee into a journal, and unmatching reverses it', () => {
    bank.commit(ORG, accountId, STATEMENT)
    const fee = bank.lines(ORG, accountId).items.find((l) => l.amount === -7.5)!
    bank.postLine(ORG, fee.id, { kind: 'bank_charges' })
    let tb = Object.fromEntries(ledgerService.trialBalance(ORG).rows.map((r) => [r.code, r.balance]))
    expect(tb).toMatchObject({ '404': 7.5, '090': -7.5 })
    expect(bank.listAccounts(ORG)[0]).toMatchObject({ matched: 1, unmatched: 1, statementBalance: 1112.5 })
    bank.unmatch(ORG, fee.id)
    bank.postLine(ORG, fee.id, { kind: 'bank_charges' })
    tb = Object.fromEntries(ledgerService.trialBalance(ORG).rows.map((r) => [r.code, r.balance]))
    expect(tb).toMatchObject({ '404': 7.5, '090': -7.5 })
  })
})
