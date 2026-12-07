import 'reflect-metadata'
import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import type { AccountsAdapter, AccountsWriter, ExternalDocument } from '../../integrations/connected/types'
import { mapXeroDocumentState } from '../../integrations/connected/xeroApi'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { AccountsImportService, accountsImportService } from '../AccountsImportService'
import { connectedCapabilityService } from '../connected/ConnectedCapabilityService'
import { connectedPullService } from '../connected/ConnectedPullService'
import { connectedPushService } from '../connected/ConnectedPushService'
import { businessTransactionService } from '../BusinessTransactionService'
import { jobHistoryPromotionService } from '../JobHistoryPromotionService'
import { ledgerService } from '../LedgerService'
import { LedgerPostingService } from '../LedgerPostingService'
import { orgBrandService } from '../OrgBrandService'
import { outboxService } from '../OutboxService'
import { paymentLinkService } from '../PaymentLinkService'
import { ReconciliationService } from '../ReconciliationService'
import {
  JOB_INVOICE_REF_LABELS,
  clientInvoiceStepLine,
  jobClientInvoiceOf,
  jobInvoiceRefs,
  moneyInReferenceLine,
  officeMayRecordClientInvoice,
} from '../../config/jobClientInvoice'
import { connectedSendingRules } from '../connected/ConnectedSendingRules'
import { FieldJobSheetService } from '../FieldJobSheetService'
import { clientInvoiceOutcome } from '../../../credo-ui/shared/fieldJobOutcomes'

const ORG = 'org-sgk'

function financeDb(): Database.Database {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE organizations (id TEXT, tenant_id TEXT, name TEXT);
    INSERT INTO organizations VALUES ('o1', '${ORG}', 'SGK Construction');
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
      obligation_id TEXT, business_transaction_id TEXT, invoice_ref TEXT, created_at TEXT
    );
    CREATE TABLE ap_suppliers (id TEXT PRIMARY KEY, buyer_tenant_id TEXT, supplier_name TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE ap_invoices (
      id TEXT PRIMARY KEY, buyer_tenant_id TEXT, supplier_id TEXT, invoice_ref TEXT, description TEXT, amount REAL, currency TEXT,
      due_date TEXT, status TEXT, balance_due REAL, created_at TEXT, updated_at TEXT, business_transaction_id TEXT,
      obligation_id TEXT, match_status TEXT, match_note TEXT, project_ref TEXT, source_request_id TEXT
    );
    CREATE TABLE ap_payments (id TEXT PRIMARY KEY, source_request_id TEXT);
    CREATE TABLE job_history (
      id TEXT PRIMARY KEY, org_tenant_id TEXT, external_reference TEXT, po_number TEXT, details_json TEXT, workflow_run_id TEXT
    );
    CREATE TABLE workflow_runs (
      id TEXT PRIMARY KEY, workflow_id TEXT, tenant_id TEXT, status TEXT, input TEXT, output TEXT, error TEXT,
      trigger_type TEXT, trigger_ref TEXT, actions_snapshot TEXT, current_step INTEGER, total_steps INTEGER,
      started_at TEXT, completed_at TEXT, created_at TEXT
    );
    INSERT INTO job_history VALUES ('h1', '${ORG}', 'J-1001', 'PO-55', '{"invoiceNote":"INV-0042"}', 'run-1001');
    INSERT INTO job_history VALUES ('h2', '${ORG}', 'J-1002', NULL, '{}', 'run-1002');
  `)
  db.exec(readFileSync(join(process.cwd(), 'migrations/166_ledger.sql'), 'utf-8'))
  db.exec(readFileSync(join(process.cwd(), 'migrations/172_connected_capabilities.sql'), 'utf-8'))
  return db
}

const TRIAL_BALANCE = [
  'Account,Debit,Credit',
  'Bank current account (090),1000.00,',
  'Trade debtors (610),1500.00,',
  'Trade creditors (800),,400.00',
  'Retained earnings (960),,2100.00',
].join('\n')

// Xero's invoice export: one row per line item, invoice cells repeated.
const INVOICES = [
  '*ContactName,EmailAddress,*InvoiceNumber,Reference,*InvoiceDate,*DueDate,Total,TaxTotal,InvoiceAmountPaid,InvoiceAmountDue,*Description,LineAmount,Currency,Status,Type',
  'Greendale Spar,,INV-0042,Job J-1001,15/10/2026,14/11/2026,1200.00,200.00,0.00,1200.00,Labour,700.00,GBP,AUTHORISED,Sales invoice',
  'Greendale Spar,,INV-0042,Job J-1001,15/10/2026,14/11/2026,1200.00,200.00,0.00,1200.00,Materials,300.00,GBP,AUTHORISED,Sales invoice',
  'Avondale Lidl,ap@lidl.example,INV-0043,misc,20/10/2026,19/11/2026,500.00,0.00,200.00,300.00,Repairs,500.00,GBP,AUTHORISED,Sales invoice',
  'Greendale Spar,,INV-0044,J-1001,01/09/2026,01/10/2026,250.00,0.00,250.00,0.00,Callout,250.00,GBP,PAID,Sales invoice',
  'Avondale Lidl,,INV-0050,J-1002,10/11/2026,10/12/2026,600.00,100.00,0.00,600.00,Survey,500.00,GBP,AUTHORISED,Sales invoice',
  'Avondale Lidl,,INV-0051,,12/11/2026,12/12/2026,90.00,0.00,0.00,90.00,Draft,90.00,GBP,DRAFT,Sales invoice',
  'Greendale Spar,,INV-0052,,12/11/2026,12/12/2026,90.00,0.00,0.00,90.00,Old,90.00,USD,AUTHORISED,Sales invoice',
].join('\n')

const BILLS = [
  'ContactName,InvoiceNumber,Reference,InvoiceDate,DueDate,Total,InvoiceAmountDue,Currency,Status,Type',
  'Harare Timber,BILL-77,PO-55,20/10/2026,19/11/2026,400.00,400.00,GBP,AUTHORISED,Bill',
].join('\n')

describe('AccountsImportService (Xero unpaid invoices and bills)', () => {
  let db: Database.Database
  let service: AccountsImportService
  const posting = new LedgerPostingService()
  const balanceOf = (key: string) => {
    const account = ledgerService.listAccounts(ORG).find((entry) => entry.systemKey === key)!
    return ledgerService.trialBalance(ORG).rows.find((row) => row.accountId === account.id)?.balance || 0
  }

  beforeEach(() => {
    db = financeDb()
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db as any)
    jest.spyOn(orgBrandService, 'currency').mockReturnValue('GBP')
    jest.spyOn(orgBrandService, 'current').mockImplementation(() => {
      throw new Error('no brand')
    })
    jest.spyOn(jobHistoryPromotionService, 'promote').mockReturnValue({ converted: 0, updated: 1 })
    jest.spyOn(paymentLinkService, 'create').mockImplementation((input: any) => {
      const id = `link-${input.invoiceRef}`
      db.prepare(
        `INSERT INTO payment_links (id, merchant_id, amount, currency, sector, status, metadata, obligation_id, business_transaction_id, invoice_ref, created_at)
         VALUES (?, ?, ?, ?, 'general', 'active', ?, ?, ?, ?, ?)`,
      ).run(id, input.merchantId, input.amount, input.currency, JSON.stringify(input.metadata), input.obligationId, input.transactionId, input.invoiceRef, new Date().toISOString())
      return { id } as any
    })
    service = new AccountsImportService()
    jest.spyOn(service as any, 'contactFor').mockImplementation((...args: unknown[]) => `contact-${args[1]}`)
    ledgerService.importOpeningBalances(ORG, TRIAL_BALANCE, '2026-10-31')
  })

  afterEach(() => jest.restoreAllMocks())

  it('previews each invoice once, matches jobs, and checks the total against the opening debtors', () => {
    const preview = service.preview(ORG, 'xero_invoices', INVOICES)
    expect(preview.counts).toEqual({ total: 6, new: 4, exists: 0, problem: 2 })
    const byNumber = (n: string) => preview.rows.find((row) => row.summary.startsWith(n))!
    expect(byNumber('INV-0042').note).toBe('Unpaid. For job J-1001.')
    expect(byNumber('INV-0043').note).toBe('£300.00 of it still unpaid. Not matched to a job.')
    expect(byNumber('INV-0044').note).toBe('Paid; noted on job J-1001.')
    expect(byNumber('INV-0050').note).toContain('Dated after 31 Oct 2026, so it goes in the books as new.')
    expect(byNumber('INV-0051').problem).toMatch(/draft/)
    expect(byNumber('INV-0052').problem).toMatch(/In USD/)
    expect(preview.facts).toEqual(
      expect.arrayContaining([
        { label: 'Unpaid in this file on 31 Oct 2026', value: '£1,500.00' },
        { label: 'Customers owed you in the opening balances', value: '£1,500.00' },
        { label: 'Check', value: 'The file matches the opening balances.', tone: 'ok' },
        { label: 'Matched to a job', value: '2 of 3' },
      ]),
    )
  })

  it('adds unpaid invoices to Money in under their job, without posting opening debtors twice', () => {
    const result = service.commit(ORG, 'xero_invoices', INVOICES)
    expect(result).toMatchObject({ added: 4, alreadyThere: 0, problems: 2 })

    const ob = db.prepare(`SELECT * FROM financial_obligations WHERE source_type = 'xero_invoice' AND source_id = 'INV-0042'`).get() as any
    expect(ob).toMatchObject({ direction: 'receivable', original_amount: 1200, balance_due: 1200, counterparty_name: 'Greendale Spar' })
    expect(JSON.parse(ob.metadata)).toMatchObject({ openingBalance: true, jobReference: 'J-1001', invoiceTotal: 1200 })
    const tx = db.prepare(`SELECT * FROM business_transactions WHERE id = ?`).get(ob.business_transaction_id) as any
    expect(tx).toMatchObject({ transaction_type: 'field_job', source_type: 'workflow_run', source_id: 'run-1001', reference: 'J-1001' })
    expect(db.prepare(`SELECT obligation_id FROM payment_links WHERE invoice_ref = 'INV-0042'`).get()).toEqual({ obligation_id: ob.id })
    // A paid invoice adds no debt, only a line on its job.
    expect(db.prepare(`SELECT 1 FROM financial_obligations WHERE source_id = 'INV-0044'`).get()).toBeUndefined()
    const details = JSON.parse((db.prepare(`SELECT details_json FROM job_history WHERE id = 'h1'`).get() as any).details_json)
    expect(details.accountsInvoices).toBe('INV-0042 · £1,200.00 · £1,200.00 unpaid | INV-0044 · £250.00 · paid')
    expect(jobHistoryPromotionService.promote).toHaveBeenCalledWith(ORG)

    posting.backfill(ORG)
    // Opening debtors 1,500 stay as they were; only the November invoice is a new sale.
    expect(balanceOf('debtors')).toBe(2100)
    // The VAT is the £100 on the Xero invoice, not worked out again from the organisation's rate.
    expect(balanceOf('sales')).toBe(-500)
    expect(balanceOf('vat_output')).toBe(-100)
    const link = db.prepare(`SELECT metadata FROM payment_links WHERE invoice_ref = 'INV-0050'`).get() as any
    expect(JSON.parse(link.metadata).tax).toEqual({ rate: 20, amount: 100, included: true, subtotal: 500 })

    // The client pays INV-0042: bank up, debtors down, no new sale.
    businessTransactionService.allocateSettlement({ obligationId: ob.id, settlementType: 'bank', settlementId: 'pay-1', amount: 1200 })
    posting.backfill(ORG)
    expect(balanceOf('debtors')).toBe(900)
    expect(balanceOf('bank')).toBe(2200)

    // INV-0043 is written off: it leaves debtors through the opening adjustments.
    const other = db.prepare(`SELECT id FROM financial_obligations WHERE source_id = 'INV-0043'`).get() as any
    businessTransactionService.setObligationStatus(other.id, 'cancelled')
    posting.backfill(ORG)
    expect(balanceOf('debtors')).toBe(600)
    expect(balanceOf('opening_balances')).toBe(300)

    const trial = ledgerService.trialBalance(ORG)
    expect(trial.totalDebit).toBe(trial.totalCredit)
  })

  it('adds nothing when the same file comes in again', () => {
    service.commit(ORG, 'xero_invoices', INVOICES)
    const again = service.commit(ORG, 'xero_invoices', INVOICES)
    expect(again).toMatchObject({ added: 0, alreadyThere: 4 })
    expect(db.prepare(`SELECT COUNT(*) AS n FROM financial_obligations`).get()).toEqual({ n: 3 })
  })

  it('adds unpaid supplier bills to Money out under their job, matched on the PO number', () => {
    const preview = service.preview(ORG, 'xero_bills', BILLS)
    expect(preview.facts).toEqual(expect.arrayContaining([{ label: 'Check', value: 'The file matches the opening balances.', tone: 'ok' }]))
    expect(service.commit(ORG, 'xero_bills', BILLS)).toMatchObject({ added: 1 })
    const bill = db.prepare(`SELECT * FROM ap_invoices WHERE invoice_ref = 'BILL-77'`).get() as any
    expect(bill).toMatchObject({ amount: 400, balance_due: 400, status: 'outstanding', project_ref: 'J-1001', match_note: 'Brought in from Xero.' })
    const ob = db.prepare(`SELECT * FROM financial_obligations WHERE id = ?`).get(bill.obligation_id) as any
    expect(JSON.parse(ob.metadata)).toMatchObject({ openingBalance: true, importedFrom: 'xero' })
    const purchase = db.prepare(`SELECT * FROM business_transactions WHERE id = ?`).get(bill.business_transaction_id) as any
    const job = db.prepare(`SELECT id FROM business_transactions WHERE source_id = 'run-1001'`).get() as any
    expect(purchase.parent_transaction_id).toBe(job.id)
    posting.backfill(ORG)
    expect(balanceOf('creditors')).toBe(-400)
    expect(service.commit(ORG, 'xero_bills', BILLS)).toMatchObject({ added: 0, alreadyThere: 1 })
  })

  it('refuses a bills file chosen as invoices, row by row', () => {
    const preview = service.preview(ORG, 'xero_invoices', BILLS)
    expect(preview.rows[0].problem).toBe('A supplier bill. Choose "Supplier bills" for this file.')
  })

  it('keeps each Xero invoice id against what it became, logs the file, and records Xero as the holder', () => {
    expect(connectedCapabilityService.holder(ORG, 'customer_invoicing')).toEqual({ provider: 'native', how: 'here' })
    service.commit(ORG, 'xero_invoices', INVOICES, undefined, 'user-1')
    const ob = db.prepare(`SELECT id FROM financial_obligations WHERE source_id = 'INV-0042'`).get() as any
    const link = connectedCapabilityService.find({ orgTenantId: ORG, provider: 'xero', capability: 'customer_invoicing', externalType: 'invoice', externalId: 'INV-0042' })
    expect(link).toMatchObject({ localType: 'obligation', localId: ob.id, syncStatus: 'linked', metadata: { jobReference: 'J-1001' } })
    // The paid invoice is linked to the job it was noted on.
    expect(connectedCapabilityService.find({ ...link!, externalId: 'INV-0044' })).toMatchObject({ localType: 'job_history', localId: 'h1' })
    const route = connectedCapabilityService.routes(ORG, 'money').find((entry) => entry.capability === 'customer_invoicing')!
    expect(route).toMatchObject({ provider: 'xero', how: 'file', providerLabel: 'Xero', linked: 4, failed: 0 })
    expect(route.lastBroughtIn).toBeTruthy()
    expect(db.prepare(`SELECT added, problems, run_by FROM connected_sync_runs`).get()).toEqual({ added: 4, problems: 2, run_by: 'user-1' })
    // An owner's own choice is not overwritten by the next file.
    connectedCapabilityService.setHolder(ORG, 'customer_invoicing', 'native', 'owner')
    service.commit(ORG, 'xero_invoices', INVOICES)
    expect(connectedCapabilityService.holder(ORG, 'customer_invoicing')).toEqual({ provider: 'native', how: 'here' })
    expect(() => connectedCapabilityService.setHolder(ORG, 'supplier_bills', 'sensehr')).toThrow('SenseHR cannot hold supplier bills.')
  })

  it('takes the same records from any accounts adapter, such as a live Xero link', () => {
    const live: AccountsAdapter = {
      provider: 'xero',
      how: 'api',
      documents: () => ({
        understood: [],
        ignored: [],
        missing: [],
        records: [
          {
            row: 1,
            externalId: '7d1c-guid',
            number: 'INV-0042',
            contact: 'Greendale Spar',
            date: '2026-10-15',
            dueDate: '2026-11-14',
            total: 1200,
            due: 1200,
            tax: 200,
            currency: 'GBP',
            state: 'open',
            documentType: 'sales',
          },
        ],
      }),
    }
    expect(service.commit(ORG, 'xero_invoices', live)).toMatchObject({ added: 1 })
    const link = connectedCapabilityService.find({ orgTenantId: ORG, provider: 'xero', capability: 'customer_invoicing', externalType: 'invoice', externalId: '7d1c-guid' })
    expect(link?.localType).toBe('obligation')
    expect(connectedCapabilityService.holder(ORG, 'customer_invoicing')).toEqual({ provider: 'xero', how: 'api' })
    expect(service.commit(ORG, 'xero_invoices', live)).toMatchObject({ added: 0, alreadyThere: 1 })
  })
})

describe('a Xero invoice for a job run here lands on that job', () => {
  let db: Database.Database
  let service: AccountsImportService
  const recorded = '2026-11-18T09:00:00.000Z'
  const manual = (number: string) => ({ source: 'manual', provider: 'xero', number, attachmentId: 'att-1', recordedBy: 'user-office', recordedAt: recorded })

  const run = (id: string, input: Record<string, unknown>, output: Record<string, unknown> = {}) =>
    db
      .prepare(`INSERT INTO workflow_runs (id, workflow_id, tenant_id, status, input, output, created_at) VALUES (?, 'tpl-fept-field-execution', ?, 'paused', ?, ?, ?)`)
      .run(id, ORG, JSON.stringify(input), JSON.stringify(output), recorded)
  const stateOf = (id: string) => JSON.parse((db.prepare(`SELECT output FROM workflow_runs WHERE id = ?`).get(id) as any).output)
  const doc = (number: string, patch: Partial<ExternalDocument> = {}): ExternalDocument => ({
    row: 1,
    externalId: `a1b2c3d4-0000-4000-8000-${number.replace(/\D/g, '').padStart(12, '0')}`,
    number,
    contact: 'Greendale Spar',
    date: '2026-11-20',
    dueDate: '2026-12-20',
    total: 300,
    due: 300,
    tax: 0,
    currency: 'GBP',
    state: 'open',
    documentType: 'sales',
    ...patch,
  })
  const live = (records: ExternalDocument[]): AccountsAdapter => ({
    provider: 'xero',
    how: 'api',
    documents: () => ({ understood: [], ignored: [], missing: [], records: records.map((record, index) => ({ ...record, row: index + 1 })) }),
  })
  const receivables = (number: string) =>
    db.prepare(`SELECT * FROM financial_obligations WHERE source_type = 'xero_invoice' AND source_id = ?`).all(number) as any[]

  beforeEach(() => {
    db = financeDb()
    db.exec(readFileSync(join(process.cwd(), 'migrations/173_external_connections.sql'), 'utf-8'))
    db.exec(readFileSync(join(process.cwd(), 'migrations/174_connected_sending.sql'), 'utf-8'))
    db.exec(readFileSync(join(process.cwd(), 'migrations/175_work_events.sql'), 'utf-8'))
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db as any)
    jest.spyOn(orgBrandService, 'currency').mockReturnValue('GBP')
    jest.spyOn(orgBrandService, 'current').mockImplementation(() => {
      throw new Error('no brand')
    })
    jest.spyOn(ReconciliationService.prototype, 'recordEvent').mockImplementation(() => undefined as any)
    jest.spyOn(jobHistoryPromotionService, 'promote').mockReturnValue({ converted: 0, updated: 1 })
    jest.spyOn(paymentLinkService, 'create').mockImplementation((input: any) => {
      db.prepare(
        `INSERT INTO payment_links (id, merchant_id, amount, currency, sector, status, metadata, obligation_id, business_transaction_id, invoice_ref, created_at)
         VALUES (?, ?, ?, ?, 'general', 'active', ?, ?, ?, ?, ?)`,
      ).run(`link-${input.invoiceRef}`, input.merchantId, input.amount, input.currency, JSON.stringify(input.metadata), input.obligationId, input.transactionId, input.invoiceRef, recorded)
      return { id: `link-${input.invoiceRef}` } as any
    })
    service = new AccountsImportService()
    for (const target of [service, accountsImportService]) {
      jest.spyOn(target as any, 'contactFor').mockImplementation((...args: unknown[]) => `contact-${args[1]}`)
    }
    ledgerService.importOpeningBalances(ORG, TRIAL_BALANCE, '2026-10-31')

    run('run-po', { reference: 'SGK-2001', poNumber: '45001234', clientName: 'Greendale Spar' })
    run('run-same', { reference: 'SGK-2002' }, { clientInvoice: manual('INV-0700') })
    run('run-other', { reference: 'SGK-2003' }, { clientInvoice: manual('INV-0800') })
    run('run-billed', { reference: 'SGK-2004' })
    run('run-tie-a', { reference: 'SGK-3001', poNumber: 'PO-9001', clientName: 'Harare Mall' })
    run('run-tie-b', { reference: 'SGK-3002', poNumber: 'PO-9001', clientName: 'Mutare Mall' })
    run('run-pick-a', { reference: 'SGK-3101', poNumber: 'PO-9100', clientName: 'Greendale Spar' })
    run('run-pick-b', { reference: 'SGK-3102', poNumber: 'PO-9100', clientName: 'Avondale Lidl' })
    const jobTx = businessTransactionService.ensureTransaction({ tenantId: ORG, transactionType: 'field_job', sourceType: 'workflow_run', sourceId: 'run-billed', title: 'Job SGK-2004', reference: 'SGK-2004' })
    const billTx = businessTransactionService.ensureTransaction({ tenantId: ORG, transactionType: 'sale', sourceType: 'workflow_run', sourceId: 'run-billed-bill', title: 'Bill', parentTransactionId: jobTx })
    businessTransactionService.ensureObligation({ transactionId: billTx, tenantId: ORG, direction: 'receivable', sourceType: 'job_bill', sourceId: 'run-billed', description: 'Job SGK-2004', amount: 300, currency: 'GBP' })
  })

  afterEach(() => jest.restoreAllMocks())

  it('matches on the job PO number and writes the invoice on the job as read from Xero', () => {
    const result = service.commit(ORG, 'xero_invoices', live([doc('INV-0900', { reference: 'PO 45001234' })]), undefined, 'user-1')
    expect(result.rows[0].note).toBe('Unpaid. For job SGK-2001. Dated after 31 Oct 2026, so it goes in the books as new.')
    const [ob] = receivables('INV-0900')
    const tx = db.prepare(`SELECT * FROM business_transactions WHERE id = ?`).get(ob.business_transaction_id) as any
    expect(tx).toMatchObject({ transaction_type: 'field_job', source_id: 'run-po' })
    expect(db.prepare(`SELECT 1 FROM payment_links WHERE invoice_ref = 'INV-0900'`).get()).toBeTruthy()
    const invoice = stateOf('run-po').clientInvoice
    expect(invoice).toMatchObject({ source: 'connected', provider: 'xero', number: 'INV-0900', externalId: 'a1b2c3d4-0000-4000-8000-000000000900', recordedBy: 'user-1' })
    expect(invoice.attachmentId).toBeUndefined()
    expect(jobClientInvoiceOf(stateOf('run-po'))).toBeTruthy()
    expect(clientInvoiceOutcome(stateOf('run-po'))).toEqual({ status: 'done', note: 'In Xero as INV-0900 · From Xero' })
    expect(clientInvoiceStepLine(manual('INV-0700') as any)).toBe('In Xero as INV-0700 · Recorded by hand')
  })

  it('links the invoice the office recorded with the same number, and keeps a different one', () => {
    service.commit(ORG, 'xero_invoices', live([doc('INV-0700', { contact: 'Avondale Lidl' }), doc('INV-0801', { reference: 'SGK-2003' })]))
    expect(stateOf('run-same').clientInvoice).toEqual({ ...manual('INV-0700'), source: 'connected', externalId: 'a1b2c3d4-0000-4000-8000-000000000700' })
    expect(stateOf('run-other').clientInvoice).toEqual(manual('INV-0800'))
    const notes = db.prepare(`SELECT detail, source FROM work_events WHERE case_id = 'run-other'`).all()
    expect(notes).toEqual([{ detail: 'Xero has invoice INV-0801 for this job. Invoice INV-0800 recorded here is kept.', source: 'xero' }])
    // Reading the same invoices again adds no second note.
    service.commit(ORG, 'xero_invoices', live([doc('INV-0801', { reference: 'SGK-2003' })]))
    expect(db.prepare(`SELECT COUNT(*) AS n FROM work_events WHERE case_id = 'run-other'`).get()).toEqual({ n: 1 })
  })

  it('adds no second amount owed when the job already has its bill, and a job without one gets it', () => {
    const result = service.commit(ORG, 'xero_invoices', live([doc('INV-0950', { reference: 'SGK-2004' })]))
    expect(result.added).toBe(1)
    expect(result.rows[0].note).toBe('Unpaid. For job SGK-2004. The job already has its bill here, so no second one is added.')
    expect(receivables('INV-0950')).toEqual([])
    expect(db.prepare(`SELECT 1 FROM payment_links WHERE invoice_ref = 'INV-0950'`).get()).toBeUndefined()
    expect(stateOf('run-billed').clientInvoice).toMatchObject({ source: 'connected', number: 'INV-0950' })
    const link = connectedCapabilityService.find({ orgTenantId: ORG, provider: 'xero', capability: 'customer_invoicing', externalType: 'invoice', externalId: doc('INV-0950').externalId })
    expect(link).toMatchObject({ localType: 'workflow_run', localId: 'run-billed', metadata: { billedHere: true } })
    expect(service.commit(ORG, 'xero_invoices', live([doc('INV-0950', { reference: 'SGK-2004' })]))).toMatchObject({ added: 0, alreadyThere: 1 })
  })

  it('does not guess between two jobs; the client name settles a tie when it can', () => {
    const result = service.commit(ORG, 'xero_invoices', live([doc('INV-0960', { reference: 'PO-9001' }), doc('INV-0970', { reference: 'PO-9100', contact: 'Avondale Lidl' })]))
    expect(result.rows[0].note).toContain('Not matched to a job: it fits jobs SGK-3001 and SGK-3002, and the client and total do not say which.')
    const [tied] = receivables('INV-0960')
    expect((db.prepare(`SELECT transaction_type FROM business_transactions WHERE id = ?`).get(tied.business_transaction_id) as any).transaction_type).toBe('sale')
    expect(stateOf('run-tie-a').clientInvoice).toBeUndefined()
    expect(stateOf('run-tie-b').clientInvoice).toBeUndefined()
    expect(stateOf('run-pick-b').clientInvoice).toMatchObject({ number: 'INV-0970' })
    expect(stateOf('run-pick-a').clientInvoice).toBeUndefined()
  })

  it('reads Xero with sending off and brings in a new invoice like the import, once', async () => {
    db.prepare(
      `INSERT INTO org_external_connections (org_tenant_id, provider, external_org_id, external_org_name, access_token, access_expires_at, status, updated_at)
       VALUES (?, 'xero', 'xt-1', 'SGK Construction', 'access', '2099-01-01T00:00:00Z', 'connected', '2026-11-01')`,
    ).run(ORG)
    const raw = {
      InvoiceID: 'b7e1c0de-0000-4000-8000-000000000990',
      InvoiceNumber: 'INV-0990',
      Type: 'ACCREC',
      Status: 'AUTHORISED',
      Reference: 'SGK-2001',
      Contact: { Name: 'Greendale Spar' },
      DateString: '2026-11-25T00:00:00',
      DueDateString: '2026-12-25T00:00:00',
      Total: 420,
      AmountDue: 420,
      TotalTax: 0,
      CurrencyCode: 'GBP',
    }
    const writer = { provider: 'xero', changedSince: async () => [mapXeroDocumentState(raw)!] } as unknown as AccountsWriter
    const writerFor = connectedPushService.writerFor
    connectedPushService.writerFor = async () => writer
    try {
      const first = await connectedPullService.pull(ORG)
      expect(first.brought).toBe(1)
      expect(receivables('INV-0990')).toHaveLength(1)
      expect(stateOf('run-po').clientInvoice).toMatchObject({ source: 'connected', number: 'INV-0990', externalId: raw.InvoiceID })
      const again = await connectedPullService.pull(ORG)
      expect(again.brought).toBe(0)
      expect(receivables('INV-0990')).toHaveLength(1)
    } finally {
      connectedPushService.writerFor = writerFor
    }
    const queued: any[] = []
    jest.spyOn(outboxService, 'enqueue').mockImplementation((input: any) => {
      queued.push(input)
      return 'ob-1'
    })
    expect(connectedPullService.sweep(Date.parse('2026-12-07T00:00:00Z'))).toBe(1)
    expect(queued.map((entry) => entry.payload)).toContainEqual({ tenantId: ORG, provider: 'xero' })
  })
})

describe('client billing saved on a job: the outside invoice is a receivable, never a supplier bill', () => {
  let db: Database.Database
  const sheets = new FieldJobSheetService()
  const posting = new LedgerPostingService()
  const recorded = '2026-12-07T09:00:00.000Z'
  const pdf = { dataUrl: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 invoice').toString('base64')}`, fileName: 'INV-0042.pdf' }
  const run = (id: string, input: Record<string, unknown>, output: Record<string, unknown> = {}, status = 'paused') =>
    db
      .prepare(`INSERT INTO workflow_runs (id, workflow_id, tenant_id, status, input, output, created_at) VALUES (?, 'tpl-fept-field-execution-org', ?, ?, ?, ?, ?)`)
      .run(id, ORG, status, JSON.stringify(input), JSON.stringify({ workflowInput: input, ...output }), recorded)
  const stateOf = (id: string) => JSON.parse((db.prepare(`SELECT output FROM workflow_runs WHERE id = ?`).get(id) as any).output)
  const inputOf = (id: string) => JSON.parse((db.prepare(`SELECT input FROM workflow_runs WHERE id = ?`).get(id) as any).input)
  const owed = (id: string) => db.prepare(`SELECT * FROM financial_obligations WHERE direction = 'receivable' AND source_type = 'job_bill' AND source_id = ?`).all(id) as any[]
  const balanceOf = (key: string) => {
    const account = ledgerService.listAccounts(ORG).find((entry) => entry.systemKey === key)!
    return ledgerService.trialBalance(ORG).rows.find((row) => row.accountId === account.id)?.balance || 0
  }

  beforeEach(() => {
    db = financeDb()
    db.exec(readFileSync(join(process.cwd(), 'migrations/173_external_connections.sql'), 'utf-8'))
    db.exec(readFileSync(join(process.cwd(), 'migrations/174_connected_sending.sql'), 'utf-8'))
    db.exec(readFileSync(join(process.cwd(), 'migrations/175_work_events.sql'), 'utf-8'))
    db.exec(`CREATE TABLE job_intakes (id TEXT PRIMARY KEY, tenant_id TEXT, workflow_run_id TEXT, payload_json TEXT, updated_at TEXT);`)
    db.exec(`ALTER TABLE payment_links ADD COLUMN description TEXT`)
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db as any)
    jest.spyOn(orgBrandService, 'currency').mockReturnValue('GBP')
    jest.spyOn(ReconciliationService.prototype, 'recordEvent').mockImplementation(() => undefined as any)
    jest.spyOn(paymentLinkService, 'create').mockImplementation((input: any) => {
      const id = `link-${input.invoiceRef}`
      db.prepare(
        `INSERT INTO payment_links (id, merchant_id, amount, currency, sector, status, metadata, obligation_id, business_transaction_id, invoice_ref, created_at)
         VALUES (?, ?, ?, ?, 'general', 'active', ?, ?, ?, ?, ?)`,
      ).run(id, input.merchantId, input.amount, input.currency, JSON.stringify(input.metadata), input.obligationId, input.transactionId, input.invoiceRef, recorded)
      return { id, currency: input.currency || 'GBP' } as any
    })
    ledgerService.importOpeningBalances(ORG, TRIAL_BALANCE, '2026-10-31')
    // Created with no client and no billing details, and not signed off.
    run('run-bare', { reference: 'SGK-5001', poNumber: '45005001' }, { workflowStage: 'IN_PROGRESS' })
    run('run-billed', { reference: 'SGK-5002', poNumber: '45005002', amount: 300, currency: 'GBP', clientName: 'Greendale Spar' }, { workflowStage: 'IN_PROGRESS' })
    const jobTx = businessTransactionService.ensureTransaction({ tenantId: ORG, transactionType: 'field_job', sourceType: 'workflow_run', sourceId: 'run-billed', title: 'Job SGK-5002', reference: 'SGK-5002' })
    businessTransactionService.ensureObligation({ transactionId: jobTx, tenantId: ORG, direction: 'receivable', sourceType: 'job_bill', sourceId: 'run-billed', description: 'Job SGK-5002', amount: 300, currency: 'GBP' })
  })

  afterEach(() => jest.restoreAllMocks())

  it('keeps the client and the external invoice ref on a job with no client, before sign-off, without the PDF', () => {
    const result = sheets.saveClientBilling(ORG, 'run-bare', { clientName: 'Greendale Spar', clientPhone: '+263771234567', number: 'INV-0042' }, 'user-boss')
    expect(result).toMatchObject({ moneyIn: 'needs_amount', invoice: { source: 'manual', provider: 'xero', number: 'INV-0042' } })
    expect(result.invoice?.attachmentId).toBeUndefined()
    expect(inputOf('run-bare')).toMatchObject({ clientName: 'Greendale Spar', clientPhone: '+263771234567' })
    expect(stateOf('run-bare').workflowInput).toMatchObject({ clientName: 'Greendale Spar' })
    expect(jobInvoiceRefs(stateOf('run-bare'))).toEqual({ external: 'INV-0042', invoice: '' })
    // No amount yet: no money record is invented.
    expect(owed('run-bare')).toHaveLength(0)
    // The PDF can follow later and the worker's steps are untouched.
    sheets.saveClientBilling(ORG, 'run-bare', { number: 'INV-0042', file: pdf }, 'user-boss')
    expect(stateOf('run-bare').stageAttachments.filter((file: any) => file.purpose === 'outside_invoice')).toHaveLength(1)
    expect(stateOf('run-bare').workflowStage).toBe('IN_PROGRESS')
  })

  it('puts the job invoice under Money in with the job and the external ref, and under no supplier bill', () => {
    const result = sheets.saveClientBilling(ORG, 'run-bare', { clientName: 'Greendale Spar', amount: 1200, currency: 'GBP', number: 'INV-0042', file: pdf }, 'user-boss')
    expect(result.moneyIn).toBe('added')
    expect(result.message).toContain('Money in')
    const [ob] = owed('run-bare')
    expect(ob).toMatchObject({ direction: 'receivable', original_amount: 1200, balance_due: 1200, counterparty_name: 'Greendale Spar' })
    expect(JSON.parse(ob.metadata)).toMatchObject({ externalInvoiceRef: 'INV-0042', jobReference: 'SGK-5001', importedFrom: 'xero' })
    const tx = db.prepare(`SELECT * FROM business_transactions WHERE id = ?`).get(ob.business_transaction_id) as any
    expect(tx).toMatchObject({ transaction_type: 'field_job', source_type: 'workflow_run', source_id: 'run-bare' })
    const link = db.prepare(`SELECT * FROM payment_links WHERE obligation_id = ?`).get(ob.id) as any
    expect(link.invoice_ref).toBe('INV-0042')
    expect(JSON.parse(link.metadata)).toMatchObject({ kind: 'invoice', parentRunId: 'run-bare', jobReference: 'SGK-5001', externalInvoiceRef: 'INV-0042' })
    expect(moneyInReferenceLine({ invoiceRef: link.invoice_ref, jobReference: 'SGK-5001', externalInvoiceRef: 'INV-0042' })).toBe('Job SGK-5001 · External invoice ref INV-0042')
    expect(moneyInReferenceLine({ invoiceRef: 'R-1' })).toBe('Reference R-1')
    // It is not a supplier bill and it is not sent back to the accounts software.
    expect(db.prepare(`SELECT COUNT(*) AS n FROM ap_invoices`).get()).toEqual({ n: 0 })
    expect(db.prepare(`SELECT COUNT(*) AS n FROM financial_obligations WHERE direction = 'payable'`).get()).toEqual({ n: 0 })
    expect(connectedSendingRules.cameFromOutside(ob)).toBe(true)
    expect(stateOf('run-bare').clientInvoice.moneyIn).toMatchObject({ added: true, amount: 1200, obligationId: ob.id })

    posting.backfill(ORG)
    // Opening debtors 1,500, the job's own 300 bill and this 1,200 invoice; the creditors are the opening 400 only.
    expect(balanceOf('debtors')).toBe(3000)
    expect(balanceOf('creditors')).toBe(-400)

    // Saving the same invoice again, or with a new number, adds no second amount owed.
    sheets.saveClientBilling(ORG, 'run-bare', { number: 'INV-0042', amount: 1200 }, 'user-boss')
    const renumbered = sheets.saveClientBilling(ORG, 'run-bare', { number: 'INV-0043' }, 'user-boss')
    expect(renumbered.moneyIn).toBe('kept')
    expect(owed('run-bare')).toHaveLength(1)
    expect((db.prepare(`SELECT invoice_ref FROM payment_links WHERE obligation_id = ?`).get(ob.id) as any).invoice_ref).toBe('INV-0043')
  })

  it('notes the ref on the bill the job already has, and adds no second amount', () => {
    const result = sheets.saveClientBilling(ORG, 'run-billed', { number: 'INV-0777', amount: 999 }, 'user-boss')
    expect(result.moneyIn).toBe('linked')
    const rows = owed('run-billed')
    expect(rows).toHaveLength(1)
    expect(rows[0].original_amount).toBe(300)
    expect(JSON.parse(rows[0].metadata)).toMatchObject({ externalInvoiceRef: 'INV-0777', jobReference: 'SGK-5002' })
    expect(inputOf('run-billed').amount).toBe(300)
  })

  it('asks for something to save, and only the office on a job still open may record', () => {
    expect(() => sheets.saveClientBilling(ORG, 'run-bare', {}, 'user-boss')).toThrow('external invoice ref')
    expect(() => sheets.saveClientBilling(ORG, 'run-bare', { number: 'INV-1', amount: -4 }, 'user-boss')).toThrow('zero or more')
    expect(officeMayRecordClientInvoice({ status: 'paused', input: {}, output: { workflowStage: 'IN_PROGRESS' } })).toBe(true)
    expect(officeMayRecordClientInvoice({ status: 'cancelled', input: {}, output: {} })).toBe(false)
    expect(JOB_INVOICE_REF_LABELS).toEqual({ external: 'External invoice ref', invoice: 'Invoice ref' })
    // The Invoice ref is the receipt raised here, empty until there is one.
    expect(jobInvoiceRefs({ clientInvoice: { source: 'manual', provider: 'xero', number: 'INV-9', recordedBy: 'u', recordedAt: 'x' }, reconciliation: { receiptId: 'RCPT-0001' } })).toEqual({ external: 'INV-9', invoice: 'RCPT-0001' })
  })
})
