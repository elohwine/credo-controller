import 'reflect-metadata'
import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import type { AccountsAdapter } from '../../integrations/connected/types'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { AccountsImportService } from '../AccountsImportService'
import { connectedCapabilityService } from '../connected/ConnectedCapabilityService'
import { businessTransactionService } from '../BusinessTransactionService'
import { jobHistoryPromotionService } from '../JobHistoryPromotionService'
import { ledgerService } from '../LedgerService'
import { LedgerPostingService } from '../LedgerPostingService'
import { orgBrandService } from '../OrgBrandService'
import { paymentLinkService } from '../PaymentLinkService'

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
