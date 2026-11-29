import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { accountsPayableLedgerService } from '../AccountsPayableLedgerService'
import { businessTransactionService } from '../BusinessTransactionService'
import { ledgerService } from '../LedgerService'
import { LedgerPostingService } from '../LedgerPostingService'

const ORG = 'org-sgk'

function financeDb(): Database.Database {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE requests (
      id TEXT PRIMARY KEY, organization_id TEXT, requester_person_id TEXT, request_type TEXT, title TEXT,
      amount NUMERIC, currency TEXT, parent_request_id TEXT, context_json TEXT DEFAULT '{}'
    );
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
    CREATE TABLE payment_links (
      id TEXT PRIMARY KEY, merchant_id TEXT, amount REAL, currency TEXT, sector TEXT, status TEXT, metadata TEXT,
      obligation_id TEXT, created_at TEXT
    );
    CREATE TABLE ap_invoices (id TEXT PRIMARY KEY, buyer_tenant_id TEXT, source_request_id TEXT, created_at TEXT);
    CREATE TABLE ap_payments (id TEXT PRIMARY KEY, source_request_id TEXT);
  `)
  db.exec(readFileSync(join(process.cwd(), 'migrations/166_ledger.sql'), 'utf-8'))
  return db
}

function owe(input: {
  direction: 'payable' | 'receivable'
  sourceType: string
  sourceId: string
  amount: number
  transactionType?: 'sale' | 'purchase' | 'fee_assessment' | 'field_job' | 'payroll'
  metadata?: Record<string, unknown>
}): string {
  const transactionId = businessTransactionService.ensureTransaction({
    tenantId: ORG,
    transactionType: input.transactionType || (input.direction === 'receivable' ? 'sale' : 'purchase'),
    sourceType: `t-${input.sourceType}`,
    sourceId: input.sourceId,
    title: input.sourceId,
  })
  return businessTransactionService.ensureObligation({
    transactionId,
    tenantId: ORG,
    direction: input.direction,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    description: input.sourceId,
    amount: input.amount,
    currency: 'GBP',
    metadata: input.metadata,
  })
}

function balances(): Record<string, number> {
  return Object.fromEntries(ledgerService.trialBalance(ORG).rows.map((row) => [row.code, row.balance]))
}

describe('LedgerPostingService', () => {
  let db: Database.Database
  let poster: LedgerPostingService

  beforeEach(() => {
    db = financeDb()
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db as any)
    poster = new LedgerPostingService()
  })

  afterEach(() => jest.restoreAllMocks())

  it('posts a job bill with the VAT on the bill, then its payment, once', () => {
    const obligationId = owe({ direction: 'receivable', sourceType: 'job_bill', sourceId: 'run-1', amount: 120 })
    db.prepare(
      `INSERT INTO payment_links (id, merchant_id, amount, currency, sector, status, metadata, obligation_id, created_at)
       VALUES ('PL-1', ?, 120, 'GBP', 'general', 'active', ?, ?, '2026-10-01T09:00:00Z')`,
    ).run(ORG, JSON.stringify({ tax: { rate: 20, amount: 20, included: true } }), obligationId)
    poster.post({ kind: 'obligation', id: obligationId })
    poster.post({ kind: 'obligation', id: obligationId })
    expect(balances()).toMatchObject({ '610': 120, '200': -100, '820': -20 })

    const allocationId = businessTransactionService.allocateSettlement({
      obligationId,
      settlementType: 'payment_link',
      settlementId: 'PL-1',
      amount: 120,
    })!
    poster.post({ kind: 'allocation', id: allocationId })
    expect(balances()).toMatchObject({ '090': 120, '200': -100, '820': -20 })
    expect(balances()['610'] || 0).toBe(0)
    expect(ledgerService.listJournals(ORG).total).toBe(2)
  })

  it('keeps school fees out of VAT and waits for a quote to be paid', () => {
    const fee = owe({ direction: 'receivable', sourceType: 'ar_installment', sourceId: 'TERM-1', amount: 300, transactionType: 'fee_assessment' })
    db.prepare(
      `INSERT INTO payment_links (id, merchant_id, amount, currency, sector, status, metadata, obligation_id, created_at)
       VALUES ('PL-F', ?, 300, 'GBP', 'education', 'active', ?, ?, '2026-10-01')`,
    ).run(ORG, JSON.stringify({ tax: { rate: 20, amount: 50, included: true } }), fee)
    const quote = owe({ direction: 'receivable', sourceType: 'payment_link', sourceId: 'Q-1', amount: 50 })
    db.prepare(
      `INSERT INTO payment_links (id, merchant_id, amount, currency, sector, status, metadata, obligation_id, created_at)
       VALUES ('PL-Q', ?, 50, 'GBP', 'general', 'active', ?, ?, '2026-10-01')`,
    ).run(ORG, JSON.stringify({ kind: 'quote' }), quote)
    poster.backfill()
    expect(balances()).toEqual({ '610': 300, '200': -300 })

    const paid = businessTransactionService.allocateSettlement({ obligationId: quote, settlementType: 'payment_link', settlementId: 'PL-Q', amount: 50 })!
    poster.post({ kind: 'allocation', id: paid })
    expect(balances()).toMatchObject({ '090': 50, '200': -350 })
  })

  it('posts supplier bills, worker payouts and wages to their own accounts', () => {
    owe({ direction: 'payable', sourceType: 'ap_invoice', sourceId: 'APINV-1', amount: 60, metadata: { taxAmount: 10 } })
    owe({ direction: 'payable', sourceType: 'worker_payout', sourceId: 'run-1', amount: 110 })
    owe({ direction: 'payable', sourceType: 'payroll_run', sourceId: 'PR-1', amount: 800, transactionType: 'payroll', metadata: { gross: 1000 } })
    const result = poster.backfill()
    expect(result).toMatchObject({ obligations: 3, failed: 0 })
    expect(balances()).toMatchObject({
      '300': 50,
      '821': 10,
      '310': 110,
      '800': -170,
      '477': 1000,
      '814': -800,
      '825': -200,
    })
  })

  it('records an expense claim and a salary advance when they are paid', () => {
    db.prepare(
      `INSERT INTO requests (id, organization_id, requester_person_id, request_type, title, amount, currency)
       VALUES ('EXP-1', 'o', 'person-1', 'finance.expense_claim', 'Fuel', 40, 'GBP'),
              ('ADV-1', 'o', 'person-2', 'hr.salary_advance', 'Advance', 200, 'GBP')`,
    ).run()
    db.prepare(
      `INSERT INTO requests (id, organization_id, request_type, title, parent_request_id)
       VALUES ('PAYREQ-1', 'o', 'finance.payment_request', 'Expense payment', 'EXP-1'),
              ('PAYREQ-2', 'o', 'finance.payment_request', 'Advance payment', 'ADV-1')`,
    ).run()
    for (const requestId of ['PAYREQ-1', 'PAYREQ-2', 'PAYREQ-1']) {
      accountsPayableLedgerService.recordFromRequestCompletion({
        tenantId: ORG,
        requestId,
        requestType: 'finance.payment_request',
        context: {},
        payload: { amountPaid: requestId === 'PAYREQ-1' ? 40 : 200 },
      })
    }
    expect(businessTransactionService.obligationForSource('expense_claim', 'EXP-1')).toMatchObject({ status: 'settled' })
    expect(businessTransactionService.obligationForSource('salary_advance', 'ADV-1')).toMatchObject({ status: 'settled' })
    poster.backfill()
    expect(balances()).toMatchObject({ '429': 40, '615': 200, '090': -240 })
    expect(balances()['800'] || 0).toBe(0)
  })

  it('takes back only the unpaid part of a cancelled bill', () => {
    const obligationId = owe({ direction: 'receivable', sourceType: 'payment_link', sourceId: 'INV-9', amount: 100 })
    const allocationId = businessTransactionService.allocateSettlement({ obligationId, settlementType: 'payment_link', settlementId: 'x', amount: 40 })!
    poster.post({ kind: 'allocation', id: allocationId })
    businessTransactionService.setObligationStatus(obligationId, 'cancelled')
    poster.post({ kind: 'cancel', id: obligationId })
    poster.backfill()
    expect(balances()).toMatchObject({ '090': 40, '200': -40 })
    expect(balances()['610'] || 0).toBe(0)
  })

  it('posts nothing for a bill cancelled before anything was paid', () => {
    const obligationId = owe({ direction: 'receivable', sourceType: 'payment_link', sourceId: 'INV-0', amount: 70 })
    businessTransactionService.setObligationStatus(obligationId, 'cancelled')
    poster.backfill()
    expect(ledgerService.listJournals(ORG).total).toBe(0)
  })
})
