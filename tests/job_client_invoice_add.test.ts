import 'reflect-metadata'

import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, test } from '@jest/globals'

import {
  JOB_CLIENT_INVOICE_ADD_LABEL,
  JOB_CLIENT_INVOICE_EDIT_LABEL,
  officeMayRecordClientInvoice,
} from '../src/config/jobClientInvoice'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

describe('Client invoice on every job: add or edit, from a new or unassigned job too', () => {
  test('the control is a + Add while there is no invoice and Edit once there is one', () => {
    expect(JOB_CLIENT_INVOICE_ADD_LABEL).toBe('Add client invoice')
    expect(JOB_CLIENT_INVOICE_EDIT_LABEL).toBe('Edit client invoice')
    const section = read('credo-ui/shared/operations/JobBillingSection.tsx')
    expect(section).toContain('IconPlus')
    expect(section).toContain('data-billing-add')
    expect(section).toMatch(/invoice \? JOB_CLIENT_INVOICE_EDIT_LABEL : JOB_CLIENT_INVOICE_ADD_LABEL/)
  })

  test('the Client invoice step in the timeline uses the same words on both apps', () => {
    for (const file of [
      'credo-ui/portal/components/finance/StageActorTimeline.tsx',
      'credo-ui/mobile/components/shared/StageActorTimeline.tsx',
    ]) {
      const source = read(file)
      expect(source).toContain('stageEditLabel')
      expect(source).toContain("startsWith('Add')")
    }
  })

  test.each([
    ['website', 'credo-ui/portal/components/workflows/JobCardDetail.tsx'],
    ['phone', 'credo-ui/mobile/pages/finance.tsx'],
  ])('the %s passes the Add or Edit words to the Client invoice step', (_name, file) => {
    const source = read(file)
    expect(source).toContain('stageEditLabel={{')
    expect(source).toContain('CLIENT_INVOICE: jobClientInvoiceOf')
    expect(source).toContain('JOB_CLIENT_INVOICE_ADD_LABEL')
  })

  test('a new job with no status yet may record a client invoice when the office can', () => {
    // The gate only refuses cancelled or failed work; a job that is new or unassigned is open for billing.
    expect(officeMayRecordClientInvoice({ status: 'running', output: {} })).toBe(true)
    expect(officeMayRecordClientInvoice({ status: undefined, output: {} })).toBe(true)
    expect(officeMayRecordClientInvoice({ status: 'cancelled', output: {} })).toBe(false)
  })

  test.each([
    ['website', 'credo-ui/portal/components/workflows/NewJobModal.tsx'],
    ['phone', 'credo-ui/mobile/pages/finance.tsx'],
  ])('the %s New job form has the optional Client invoice block and saves it on the job made', (_name, file) => {
    const source = read(file)
    expect(source).toContain('NewJobInvoiceFields')
    expect(source).toContain('recordNewJobInvoice(')
    expect(source).toContain('newJobInvoiceProblem(')
  })

  test('the New job invoice block reads the configured accounts software and saves through the same call', () => {
    const block = read('credo-ui/shared/operations/NewJobInvoiceFields.tsx')
    expect(block).toContain('useConfiguredInvoiceProvider')
    expect(block).toContain('recordClientInvoice(runId')
    expect(block).toContain('Upload the invoice PDF')
    expect(block).toContain('data-new-job-invoice')
    // One accounts-software lookup, shared with the job's billing sheet.
    const hook = read('credo-ui/shared/operations/useConfiguredInvoiceProvider.ts')
    expect(hook).toContain("moneyConnected()")
    expect(hook).toContain("capability === 'customer_invoicing'")
  })

  test('the billing sheet starts from the configured accounts software and lets the person change it', () => {
    const sheet = read('credo-ui/shared/operations/OutsideInvoiceSheet.tsx')
    expect(sheet).toContain('useConfiguredInvoiceProvider(api, opened)')
    expect(sheet).toContain('const provider = picked || configured')
  })
})
