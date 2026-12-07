import 'reflect-metadata'

import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, test } from '@jest/globals'

import {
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
})
