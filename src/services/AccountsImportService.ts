/**
 * Unpaid customer invoices and supplier bills brought in from the old accounts package (Xero's
 * Invoices / Bills export, one row per line item).
 *
 * Rules the rest of the platform relies on:
 *  - An unpaid invoice becomes an ordinary bill in Money in (a pay link and the amount owed), an
 *    unpaid bill an ordinary supplier bill in Money out. Payments, reminders, statements and bank
 *    matching then work on them as on any other.
 *  - Each is put under the job it was for when the job number, PO number or invoice number matches a
 *    job already brought in (or run here), so the job's money family holds it.
 *  - Dated on or before the opening balances date, it is already inside the opening debtors or
 *    creditors: it is marked `openingBalance` and never posted again (`LedgerPostingService`).
 *    A payment then moves bank against debtors or creditors; a write-off goes to "Opening balance
 *    adjustments". Dated after that day, it is posted like a new sale or cost.
 *  - Paid invoices and bills only add a line to their job. Nothing is ever sent to the client.
 *  - Bringing the same file in again adds nothing.
 *  - The records come from an `AccountsAdapter` (today Xero's export file). Each one keeps its
 *    outside id against what it became here (`ConnectedCapabilityService.link`), and each file is
 *    one sync run.
 */
import {
  ACCOUNTS_IMPORT_KIND_INFO,
  type AccountsImportKind,
  type OldSystemImportPreview,
  type OldSystemImportResult,
  type OldSystemImportRow,
} from '../config/accountsImport'
import type { ConnectedCapability } from '../config/connectedCapabilities'
import { StatusException } from '../errors'
import type { AccountsAdapter, ExternalBatch, ExternalDocument } from '../integrations/connected/types'
import { xeroFileAdapter } from '../integrations/connected/xeroFile'
import { upsertContact } from '../persistence/ContactRepository'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { squash } from '../utils/importTable'
import { rootLogger } from '../utils/pinoLogger'

import { accountsPayableLedgerService } from './AccountsPayableLedgerService'
import { businessTransactionService } from './BusinessTransactionService'
import { connectedCapabilityService } from './connected/ConnectedCapabilityService'
import { jobHistoryPromotionService } from './JobHistoryPromotionService'
import { ledgerService } from './LedgerService'
import { orgBrandService } from './OrgBrandService'
import { paymentLinkService } from './PaymentLinkService'

const logger = rootLogger.child({ module: 'AccountsImportService' })

const CAPABILITY: Record<AccountsImportKind, ConnectedCapability> = {
  xero_invoices: 'customer_invoicing',
  xero_bills: 'supplier_bills',
}
const EXTERNAL_TYPE: Record<AccountsImportKind, string> = { xero_invoices: 'invoice', xero_bills: 'bill' }

interface JobMatch {
  reference: string
  runId?: string
  historyId?: string
}

interface Planned {
  row: number
  externalId: string
  number: string
  contact: string
  email?: string
  reference?: string
  description?: string
  date?: string
  dueDate?: string
  total: number
  due: number
  tax: number
  currency: string
  opening: boolean
  job?: JobMatch
  status: OldSystemImportRow['status']
  problem?: string
  note?: string
  summary: string
}

interface Plan {
  preview: OldSystemImportPreview<AccountsImportKind>
  rows: Planned[]
  asOf: string
  adapter: AccountsAdapter
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const round = (n: number) => Math.round(n * 100) / 100

function moneyText(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(amount)
  } catch {
    return `${currency} ${amount.toFixed(2)}`
  }
}

function dayText(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

function parse(json?: string | null): Record<string, any> {
  try {
    const value = JSON.parse(json || '{}')
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

/** Words long enough to be a job or PO number: "Job 10234 / PO 5561" → ["10234", "5561"]. */
function tokens(text?: string): string[] {
  return String(text || '')
    .split(/[^A-Za-z0-9-]+/)
    .map((token) => squash(token))
    .filter((token) => token.length >= 4 && /\d/.test(token))
}

export class AccountsImportService {
  private db() {
    return DatabaseManager.getDatabase()
  }

  /** The day the opening balances are at, or today when none were brought in yet. */
  public openingDate(tenantId: string): string | undefined {
    const row = this.db()
      .prepare(
        `SELECT journal_date AS date FROM ledger_journals WHERE tenant_id = ? AND source_type = 'opening_balance'
         AND kind = 'post' AND status = 'posted' ORDER BY journal_date DESC LIMIT 1`,
      )
      .get(tenantId) as { date?: string } | undefined
    return row?.date || undefined
  }

  /** Jobs this organisation already has, by job number, PO number and the invoice number the old job system kept. */
  private jobIndex(tenantId: string): { byInvoice: Map<string, JobMatch>; byRef: Map<string, JobMatch> } {
    const byInvoice = new Map<string, JobMatch>()
    const byRef = new Map<string, JobMatch>()
    const history = this.db()
      .prepare(
        `SELECT id, external_reference AS reference, po_number AS po, details_json AS details, workflow_run_id AS runId
         FROM job_history WHERE org_tenant_id = ?`,
      )
      .all(tenantId) as Array<{ id: string; reference: string; po?: string; details?: string; runId?: string }>
    for (const job of history) {
      const match: JobMatch = { reference: job.reference, runId: job.runId || undefined, historyId: job.id }
      const ref = squash(job.reference || '')
      if (ref && !byRef.has(ref)) byRef.set(ref, match)
      const po = squash(job.po || '')
      if (po && !byRef.has(po)) byRef.set(po, match)
      for (const token of tokens(parse(job.details).invoiceNote)) if (!byInvoice.has(token)) byInvoice.set(token, match)
    }
    const runs = this.db()
      .prepare(
        `SELECT reference, source_id AS runId FROM business_transactions
         WHERE tenant_id = ? AND transaction_type = 'field_job' AND source_type = 'workflow_run' AND reference IS NOT NULL`,
      )
      .all(tenantId) as Array<{ reference: string; runId: string }>
    for (const run of runs) {
      const ref = squash(run.reference)
      if (ref && !byRef.has(ref)) byRef.set(ref, { reference: run.reference, runId: run.runId })
    }
    return { byInvoice, byRef }
  }

  private matchJob(index: ReturnType<AccountsImportService['jobIndex']>, row: { number: string; reference?: string; description?: string }) {
    const byNumber = index.byInvoice.get(squash(row.number))
    if (byNumber) return byNumber
    const ref = squash(row.reference || '')
    if (ref && index.byRef.has(ref)) return index.byRef.get(ref)
    for (const token of [...tokens(row.reference), ...tokens(row.description)]) {
      const found = index.byRef.get(token)
      if (found) return found
    }
    return undefined
  }

  private exists(kind: AccountsImportKind, tenantId: string, number: string, contact: string): boolean {
    if (kind === 'xero_invoices') {
      return Boolean(
        this.db()
          .prepare(`SELECT 1 FROM financial_obligations WHERE tenant_id = ? AND source_type = 'xero_invoice' AND source_id = ? LIMIT 1`)
          .get(tenantId, number),
      )
    }
    return Boolean(
      this.db()
        .prepare(
          `SELECT 1 FROM ap_invoices i JOIN ap_suppliers s ON s.id = i.supplier_id
           WHERE i.buyer_tenant_id = ? AND lower(i.invoice_ref) = lower(?) AND lower(s.supplier_name) = lower(?) LIMIT 1`,
        )
        .get(tenantId, number, contact),
    )
  }

  private jobNoted(job: JobMatch | undefined, kind: AccountsImportKind, number: string): boolean {
    if (!job?.historyId) return false
    const row = this.db().prepare(`SELECT details_json AS details FROM job_history WHERE id = ?`).get(job.historyId) as { details?: string } | undefined
    const line = String(parse(row?.details)[kind === 'xero_invoices' ? 'accountsInvoices' : 'accountsBills'] || '')
    return line.split(' | ').some((entry) => entry.split(' · ')[0] === number)
  }

  /** What the owed side of the opening balances holds on the opening day: debtors for invoices, creditors for bills. */
  private openingControl(tenantId: string, kind: AccountsImportKind, asOf: string): number | undefined {
    if (!this.openingDate(tenantId)) return undefined
    const key = kind === 'xero_invoices' ? 'debtors' : 'creditors'
    const account = ledgerService.listAccounts(tenantId).find((entry) => entry.systemKey === key)
    if (!account) return undefined
    const balance = ledgerService.trialBalance(tenantId, { to: asOf }).rows.find((row) => row.accountId === account.id)?.balance || 0
    return round(kind === 'xero_invoices' ? balance : -balance)
  }

  /** The adapter for a file the office brought in. */
  public fileAdapter(content: string): AccountsAdapter {
    try {
      return xeroFileAdapter(content)
    } catch (error: any) {
      throw new StatusException(error?.message || 'The file could not be read.', 400)
    }
  }

  public plan(tenantId: string, kind: AccountsImportKind, source: string | AccountsAdapter, asOfInput?: string): Plan {
    const info = ACCOUNTS_IMPORT_KIND_INFO.find((entry) => entry.kind === kind)
    if (!info) throw new StatusException('Choose customer invoices or supplier bills.', 400)
    const asOf = asOfInput && DATE.test(asOfInput) ? asOfInput : this.openingDate(tenantId) || new Date().toISOString().slice(0, 10)
    const adapter = typeof source === 'string' ? this.fileAdapter(source) : source
    const batch: ExternalBatch<ExternalDocument> = adapter.documents(kind === 'xero_invoices' ? 'sales' : 'purchases')
    const { understood, ignored, missing } = batch
    const orgCurrency = orgBrandService.currency(tenantId)
    const system = adapter.provider === 'xero' ? 'Xero' : 'the accounts package'

    const index = this.jobIndex(tenantId)
    const rows: Planned[] = []
    const seen = new Set<string>()
    for (const doc of batch.records) {
      const { row, number, contact, total, due } = doc
      const currency = doc.currency || orgCurrency
      const job = number ? this.matchJob(index, { number, reference: doc.reference, description: doc.description }) : undefined
      const planned: Planned = {
        row,
        externalId: doc.externalId || number,
        number,
        contact,
        email: doc.email,
        reference: doc.reference,
        description: doc.description,
        date: doc.date || undefined,
        dueDate: doc.dueDate || undefined,
        total,
        due,
        tax: doc.tax,
        currency,
        opening: !doc.date || doc.date <= asOf,
        job,
        status: 'new',
        summary: [number || 'No number', contact || 'No contact', moneyText(total, currency)].join(' · '),
      }
      const wrongType = kind === 'xero_invoices' ? doc.documentType === 'purchases' : doc.documentType === 'sales'
      if (!number) planned.problem = 'No invoice number.'
      else if (!contact) planned.problem = 'No contact name.'
      else if (seen.has(`${squash(contact)}|${number}`)) planned.problem = 'In the file twice.'
      else if (doc.documentType === 'credit') planned.problem = 'A credit note. Enter it by hand against the bill it reduces.'
      else if (wrongType) planned.problem = kind === 'xero_invoices' ? 'A supplier bill. Choose "Supplier bills" for this file.' : 'A customer invoice. Choose "Customer invoices" for this file.'
      else if (doc.state === 'draft') planned.problem = `Still a draft in ${system}, so nobody owes it yet.`
      else if (doc.state === 'voided') planned.problem = `Voided in ${system}.`
      else if (doc.date === null || doc.dueDate === null) planned.problem = 'A date we could not read.'
      else if (!(total > 0)) planned.problem = 'No amount.'
      else if (currency !== orgCurrency) planned.problem = `In ${currency}; these books are in ${orgCurrency}. Enter it by hand.`
      else if (due <= 0 && !job) planned.problem = `Paid in ${system} and not for a job here, so there is nothing to bring in.`
      seen.add(`${squash(contact)}|${number}`)

      if (!planned.problem) {
        const linked = connectedCapabilityService.find(this.ref(tenantId, kind, adapter, planned.externalId))?.syncStatus === 'linked'
        const already = linked || (due > 0 ? this.exists(kind, tenantId, number, contact) : this.jobNoted(job, kind, number))
        if (already) planned.status = 'exists'
        const parts: string[] = []
        if (due <= 0) parts.push(`Paid; noted on job ${job!.reference}.`)
        else {
          parts.push(due < total ? `${moneyText(due, currency)} of it still unpaid.` : 'Unpaid.')
          parts.push(job ? `For job ${job.reference}.` : 'Not matched to a job.')
          if (!planned.opening) parts.push(`Dated after ${dayText(asOf)}, so it goes in the books as new.`)
        }
        planned.note = parts.join(' ')
      } else {
        planned.status = 'problem'
      }
      rows.push(planned)
    }

    const live = rows.filter((row) => row.status !== 'problem' && row.due > 0)
    const openingDue = round(live.filter((row) => row.opening).reduce((sum, row) => sum + row.due, 0))
    const control = this.openingControl(tenantId, kind, asOf)
    const who = kind === 'xero_invoices' ? 'Customers owed you' : 'You owed suppliers'
    const facts: OldSystemImportPreview['facts'] = [
      { label: `Unpaid in this file on ${dayText(asOf)}`, value: moneyText(openingDue, orgCurrency) },
      control === undefined
        ? { label: 'Opening balances', value: 'Not brought in yet. Bring in the trial balance first so these are in the books.', tone: 'warn' }
        : { label: `${who} in the opening balances`, value: moneyText(control, orgCurrency) },
    ]
    if (control !== undefined) {
      const gap = round(control - openingDue)
      facts.push(
        gap === 0
          ? { label: 'Check', value: 'The file matches the opening balances.', tone: 'ok' }
          : { label: 'Difference', value: `${moneyText(Math.abs(gap), orgCurrency)}. Check with your accountant before saving.`, tone: 'warn' },
      )
    }
    const linked = live.filter((row) => row.job).length
    facts.push({ label: 'Matched to a job', value: `${linked} of ${live.length}` })
    const later = live.filter((row) => !row.opening).length
    if (later) facts.push({ label: `Dated after ${dayText(asOf)}`, value: `${later}, added to the books as new ${kind === 'xero_invoices' ? 'sales' : 'costs'}` })

    return {
      asOf,
      rows,
      adapter,
      preview: {
        kind,
        label: info.label,
        understood,
        ignored,
        missing,
        counts: {
          total: rows.length,
          new: rows.filter((row) => row.status === 'new').length,
          exists: rows.filter((row) => row.status === 'exists').length,
          problem: rows.filter((row) => row.status === 'problem').length,
        },
        rows: rows.map(({ row, status, summary, problem, note }) => ({ row, status, summary, problem, note })),
        facts,
      },
    }
  }

  public preview(tenantId: string, kind: AccountsImportKind, source: string | AccountsAdapter, asOf?: string): OldSystemImportPreview<AccountsImportKind> {
    return this.plan(tenantId, kind, source, asOf).preview
  }

  private ref(tenantId: string, kind: AccountsImportKind, adapter: AccountsAdapter, externalId: string) {
    return { orgTenantId: tenantId, provider: adapter.provider, capability: CAPABILITY[kind], externalType: EXTERNAL_TYPE[kind], externalId }
  }

  private orgName(tenantId: string): string | undefined {
    const row = this.db().prepare(`SELECT name FROM organizations WHERE tenant_id = ? LIMIT 1`).get(tenantId) as { name?: string } | undefined
    return row?.name || undefined
  }

  private contactFor(tenantId: string, name: string, email?: string): string {
    const found = this.db()
      .prepare(`SELECT id FROM org_contacts WHERE org_tenant_id = ? AND contact_scope = 'external' AND lower(name) = lower(?) LIMIT 1`)
      .get(tenantId, name) as { id: string } | undefined
    if (found) return found.id
    return upsertContact({ orgTenantId: tenantId, contactScope: 'external', name, email, notes: 'Brought in from Xero' }).id
  }

  private jobTransaction(tenantId: string, job?: JobMatch): string | undefined {
    if (!job?.runId) return undefined
    return businessTransactionService.ensureTransaction({
      tenantId,
      transactionType: 'field_job',
      sourceType: 'workflow_run',
      sourceId: job.runId,
      title: `Job ${job.reference}`,
      reference: job.reference,
    })
  }

  private noteOnJob(kind: AccountsImportKind, row: Planned): boolean {
    if (!row.job?.historyId || this.jobNoted(row.job, kind, row.number)) return false
    const field = kind === 'xero_invoices' ? 'accountsInvoices' : 'accountsBills'
    const db = this.db()
    const current = db.prepare(`SELECT details_json AS details FROM job_history WHERE id = ?`).get(row.job.historyId) as { details?: string }
    const details = parse(current?.details)
    const entry = [row.number, moneyText(row.total, row.currency), row.due > 0 ? `${moneyText(row.due, row.currency)} unpaid` : 'paid'].join(' · ')
    details[field] = details[field] ? `${details[field]} | ${entry}` : entry
    db.prepare(`UPDATE job_history SET details_json = ? WHERE id = ?`).run(JSON.stringify(details), row.job.historyId)
    return true
  }

  private addInvoice(tenantId: string, row: Planned, merchantName?: string): { type: string; id: string } {
    const contactId = this.contactFor(tenantId, row.contact, row.email)
    const transactionId =
      this.jobTransaction(tenantId, row.job) ||
      businessTransactionService.ensureTransaction({
        tenantId,
        transactionType: 'sale',
        sourceType: 'xero_invoice',
        sourceId: row.number,
        title: `Invoice ${row.number}`,
        reference: row.number,
        metadata: { kind: 'invoice', importedFrom: 'xero' },
      })
    const description = row.job ? `Invoice ${row.number} for job ${row.job.reference}` : `Invoice ${row.number}${row.description ? ` · ${row.description}` : ''}`
    const facts = { importedFrom: 'xero', openingBalance: row.opening, invoiceDate: row.date, invoiceTotal: row.total, jobReference: row.job?.reference }
    const taxAmount = row.total > 0 ? round((row.tax * row.due) / row.total) : 0
    const tax = taxAmount > 0 && row.due > taxAmount ? { rate: round((taxAmount / (row.due - taxAmount)) * 100), amount: taxAmount, included: true, subtotal: round(row.due - taxAmount) } : undefined
    const obligationId = businessTransactionService.ensureObligation({
      transactionId,
      tenantId,
      direction: 'receivable',
      sourceType: 'xero_invoice',
      sourceId: row.number,
      description,
      amount: row.due,
      currency: row.currency,
      dueDate: row.dueDate,
      counterpartyRef: contactId,
      counterpartyName: row.contact,
      metadata: { invoiceRef: row.number, ...facts, ...(row.opening ? {} : { taxAmount }) },
    })
    paymentLinkService.create({
      merchantId: tenantId,
      merchantName,
      description,
      amount: row.due,
      currency: row.currency,
      invoiceRef: row.number,
      ttlHours: 24 * 120,
      metadata: { kind: 'invoice', payerName: row.contact, payerEmail: row.email, reference: row.job?.reference || row.number, ...facts, ...(tax ? { tax } : {}) },
      transactionId,
      obligationId,
    })
    return { type: 'obligation', id: obligationId }
  }

  private addBill(tenantId: string, row: Planned): { type: string; id: string } {
    const supplier = accountsPayableLedgerService.ensureSupplier(tenantId, row.contact)
    const taxAmount = !row.opening && row.tax > 0 && row.total > 0 ? round((row.tax * row.due) / row.total) : undefined
    const { billId } = accountsPayableLedgerService.recordManualBill({
      tenantId,
      supplierId: supplier.id,
      supplierName: supplier.supplierName,
      invoiceRef: row.number,
      description: row.job ? `Supplier bill ${row.number} for job ${row.job.reference}` : row.description || `Supplier bill ${row.number}`,
      amount: row.due,
      currency: row.currency,
      dueDate: row.dueDate,
      projectRef: row.job?.reference,
      parentTransactionId: this.jobTransaction(tenantId, row.job),
      obligationMetadata: {
        importedFrom: 'xero',
        openingBalance: row.opening,
        invoiceDate: row.date,
        invoiceTotal: row.total,
        ...(taxAmount ? { taxAmount } : {}),
      },
      matchNote: 'Brought in from Xero.',
      sourceType: 'xero_bill',
    })
    return { type: 'ap_invoice', id: billId }
  }

  public commit(
    tenantId: string,
    kind: AccountsImportKind,
    source: string | AccountsAdapter,
    asOf?: string,
    userId?: string,
  ): OldSystemImportResult<AccountsImportKind> {
    const plan = this.plan(tenantId, kind, source, asOf)
    if (plan.preview.missing.length) throw new StatusException(`The file needs a ${plan.preview.missing.join(' and a ')} column.`, 400)
    const merchantName = this.orgName(tenantId)
    let added = 0
    let jobsTouched = 0
    const rows: OldSystemImportRow[] = []
    for (const row of plan.rows) {
      const { row: line, status, summary, problem, note } = row
      const ref = this.ref(tenantId, kind, plan.adapter, row.externalId)
      if (status !== 'new') {
        rows.push({ row: line, status, summary, problem, note })
        continue
      }
      try {
        this.db().transaction(() => {
          let local: { type: string; id: string } | undefined
          if (row.due > 0) local = kind === 'xero_invoices' ? this.addInvoice(tenantId, row, merchantName) : this.addBill(tenantId, row)
          if (this.noteOnJob(kind, row)) jobsTouched += 1
          if (!local && row.job?.historyId) local = { type: 'job_history', id: row.job.historyId }
          if (local) connectedCapabilityService.link(ref, local, { number: row.number, jobReference: row.job?.reference, due: row.due, total: row.total })
        })()
        added += 1
        rows.push({ row: line, status, summary, note })
      } catch (error: any) {
        logger.warn({ tenantId, kind, row: line, error: error?.message }, 'Accounts import row skipped')
        connectedCapabilityService.failed(ref, error?.message || 'Could not be added.')
        rows.push({ row: line, status: 'problem', summary, problem: error?.message || 'Could not be added.' })
      }
    }
    connectedCapabilityService.recordRun({
      orgTenantId: tenantId,
      provider: plan.adapter.provider,
      capability: CAPABILITY[kind],
      how: plan.adapter.how,
      kind,
      added,
      alreadyThere: rows.filter((row) => row.status === 'exists').length,
      problems: rows.filter((row) => row.status === 'problem').length,
      userId,
    })
    if (jobsTouched) {
      try {
        jobHistoryPromotionService.promote(tenantId)
      } catch (error: any) {
        logger.warn({ tenantId, error: error?.message }, 'Jobs were not refreshed after the accounts import')
      }
    }
    return {
      kind,
      label: plan.preview.label,
      added,
      alreadyThere: rows.filter((row) => row.status === 'exists').length,
      problems: rows.filter((row) => row.status === 'problem').length,
      rows,
      facts: plan.preview.facts,
    }
  }
}

export const accountsImportService = new AccountsImportService()
