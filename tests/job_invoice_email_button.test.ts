import 'reflect-metadata'

import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, test } from '@jest/globals'

import {
  JOB_CLIENT_INVOICE_ADD_LABEL,
  JOB_CLIENT_INVOICE_EDIT_LABEL,
  JOB_EMAIL_INVOICE_LABEL,
  JOB_EMAIL_INVOICE_MISSING_WORDS,
  jobInvoiceEmailReadiness,
} from '../src/config/jobClientInvoice'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

const withInvoice = {
  clientInvoice: { provider: 'xero', number: 'INV-0042', attachmentId: 'att-1', filename: 'INV-0042.pdf' },
}

describe('Email the invoice on the job’s Client billing section', () => {
  test('is called Email the invoice, in one place for both apps', () => {
    expect(JOB_EMAIL_INVOICE_LABEL).toBe('Email the invoice')
    expect(read('credo-ui/shared/operations/JobBillingSection.tsx')).toContain('{JOB_EMAIL_INVOICE_LABEL}')
  })

  test('with no invoice the button stays and says what is missing', () => {
    const none = jobInvoiceEmailReadiness({})
    expect(none.ready).toBe(false)
    expect(none.words).toBe(JOB_EMAIL_INVOICE_MISSING_WORDS)
    expect(none.words).toMatch(/No invoice/i)
    const section = read('credo-ui/shared/operations/JobBillingSection.tsx')
    // The button is drawn whenever the app passes onEmail; only `disabled` follows the invoice.
    expect(section).toMatch(/\{onEmail && \(/)
    expect(section).toContain('disabled={!emailing.ready}')
    expect(section).toContain('emailing.words')
  })

  test('an invoice PDF or an external invoice ref opens the sheet', () => {
    expect(jobInvoiceEmailReadiness(withInvoice)).toEqual({ ready: true, words: '' })
    expect(jobInvoiceEmailReadiness({ clientInvoice: { provider: 'xero', number: 'INV-7' } }).ready).toBe(true)
    expect(jobInvoiceEmailReadiness({ clientBill: { receiptId: 'RC-1' } }).ready).toBe(true)
  })

  test.each([
    ['website', 'credo-ui/portal/components/workflows/JobCardDetail.tsx'],
    ['phone', 'credo-ui/mobile/pages/finance.tsx'],
  ])('the %s passes onEmail that opens the existing sheet, with the existing makeFiles', (_name, file) => {
    const source = read(file)
    const start = source.indexOf('<JobBillingSection')
    expect(start).toBeGreaterThan(-1)
    const billing = source.slice(start, start + 900)
    expect(billing).toMatch(/onEmail=\{[^}]*setInvoiceEmailOpen\(true\)/)
    expect(source).toContain('<InvoiceEmailSheet')
    expect(source).toContain('invoiceEmailFiles(')
    // No second mailer on either app.
    expect(source).not.toMatch(/sendMail|sendNew|\/invoice-email/)
  })

  test('sending still goes through the existing API and service', () => {
    const sheet = read('credo-ui/shared/operations/InvoiceEmailSheet.tsx')
    expect(sheet).toContain('api.sendInvoiceEmail(runId')
    expect(sheet).toContain('.invoiceEmailDraft(runId)')
    expect(read('credo-ui/shared/operations/operationsApi.ts')).toContain('/invoice-email`')
    const controller = read('src/controllers/workflow/WorkflowController.ts')
    expect(controller).toContain('jobInvoiceEmailService.send(run.tenantId, runId, body, callerUserId)')
    expect(controller).toContain('jobInvoiceEmailService.draft(run.tenantId, runId)')
  })
  test('Add client invoice is a visible "+" on the billing section, the Client invoice step and New job, on both apps', () => {
    expect(JOB_CLIENT_INVOICE_ADD_LABEL).toBe('Add client invoice')
    expect(JOB_CLIENT_INVOICE_EDIT_LABEL).toBe('Edit client invoice')
    const section = read('credo-ui/shared/operations/JobBillingSection.tsx')
    expect(section).toContain('IconPlus')
    expect(section).toContain('JOB_CLIENT_INVOICE_ADD_LABEL')
    for (const file of [
      'credo-ui/portal/components/workflows/JobCardDetail.tsx',
      'credo-ui/mobile/pages/finance.tsx',
    ]) {
      const source = read(file)
      expect(source).toMatch(/stageEditLabel=\{\{\s*CLIENT_INVOICE:/)
    }
    expect(read('credo-ui/mobile/pages/finance.tsx')).toContain('<NewJobInvoiceFields')
    expect(read('credo-ui/portal/components/workflows/NewJobModal.tsx')).toContain('<NewJobInvoiceFields')
    // The sheet starts from the accounts software the organisation set under Who keeps what.
    expect(read('credo-ui/shared/operations/OutsideInvoiceSheet.tsx')).toContain('useConfiguredInvoiceProvider')
  })
})

describe('Client billing and the New job invoice are behind a button, not a block of fields (2026-12-09)', () => {
  test('the job shows a line and one button; the rows, Edit and Email the invoice are in a dialog', () => {
    const section = read('credo-ui/shared/operations/JobBillingSection.tsx')
    expect(section).toContain("import { ViewerFrame } from '../FileViewer'")
    const page = section.slice(0, section.indexOf('<ViewerFrame'))
    // Outside the dialog: the summary, the visible + (no invoice yet) and Review client billing. No rows, no Email button.
    expect(page).toContain('{summary}')
    expect(page).toContain('data-billing-add')
    expect(page).toContain('Review client billing')
    expect(page).not.toContain("row('Customer'")
    expect(page).not.toContain('{onEmail && (')
    const dialog = section.slice(section.indexOf('<ViewerFrame'))
    expect(dialog).toContain("row('Customer', clientName)")
    expect(dialog).toContain('{onEmail && (')
    expect(dialog).toContain('disabled={!emailing.ready}')
    expect(dialog).toContain('{JOB_EMAIL_INVOICE_LABEL}')
    // Edit and Email step out of the dialog before their own sheet opens.
    expect(dialog).toMatch(/setOpen\(false\)\s*onEdit\(\)/)
    expect(dialog).toMatch(/setOpen\(false\)\s*onEmail\(\)/)
  })

  test('New job shows one button and the saved line; the fields are in a dialog and stay filled', () => {
    const fields = read('credo-ui/shared/operations/NewJobInvoiceFields.tsx')
    const form = fields.slice(fields.indexOf('data-new-job-invoice'), fields.indexOf('<ViewerFrame'))
    expect(form).toContain("summary ? 'Edit client invoice' : 'Add client invoice'")
    expect(form).not.toContain('<TextInput')
    const dialog = fields.slice(fields.indexOf('<ViewerFrame'), fields.indexOf('export async function recordNewJobInvoice'))
    expect(dialog).toContain('<TextInput')
    expect(dialog).toContain('<FileButton')
  })
})
