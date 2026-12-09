import 'reflect-metadata'

import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, test } from '@jest/globals'

import { moneyInJobPdfLine, moneyInReferenceLine } from '../src/config/jobClientInvoice'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

const xeroInvoice = { provider: 'xero', number: 'INV-7001', source: 'connected', recordedBy: 'import', recordedAt: '2026-11-25T11:44:00Z' }

describe('a job invoice on Money in says whether its PDF is on the job (2026-12-09)', () => {
  test('an invoice with its PDF on the job says so', () => {
    expect(moneyInJobPdfLine({ clientInvoice: { ...xeroInvoice, source: 'manual', attachmentId: 'att-1', filename: 'INV-7001.pdf' } })).toBe(
      'Invoice PDF on the job',
    )
  })

  test('an invoice read from Xero with no PDF says there is none yet', () => {
    expect(moneyInJobPdfLine({ clientInvoice: xeroInvoice })).toBe('No invoice PDF on the job yet')
  })

  test('a job with no client invoice adds no line', () => {
    expect(moneyInJobPdfLine({})).toBeUndefined()
    expect(moneyInJobPdfLine(undefined)).toBeUndefined()
  })

  test('the job reference and the invoice number are on the row, next to the PDF line', () => {
    expect(moneyInReferenceLine({ jobReference: 'J-7001', externalInvoiceRef: 'INV-7001' })).toBe(
      'Job J-7001 · External invoice ref INV-7001',
    )
  })
})

describe('the Money in list loads every recent job invoice and opens the job from its row (2026-12-09)', () => {
  test('the website asks for 200 payment links and 200 job runs, not the default 50', () => {
    const page = read('credo-ui/portal/pages/finance/index.tsx')
    expect(page).toContain("safeGet(`${backendUrl}/api/payment-links`, { limit: 200 })")
    expect(page).toContain("safeGet(`${backendUrl}/workflows/runs`, { limit: 200 })")
  })

  test('the phone asks for 200 payment links', () => {
    const phone = read('credo-ui/mobile/pages/finance.tsx')
    expect(phone).toContain("hasArCollections ? undefined : { params: { limit: 200 } }")
  })

  test('a job invoice row has an Open job button on both apps, and the PDF line is shared', () => {
    const portal = read('credo-ui/portal/pages/finance/index.tsx')
    const phone = read('credo-ui/mobile/pages/finance.tsx')
    expect(portal).toContain('aria-label="Open job"')
    expect(portal).toContain('/finance/job-cards?runId=${encodeURIComponent(String(row.sourceRunId))}')
    expect(phone).toContain('aria-label="Open job"')
    expect(phone).toContain('/finance?tab=field&runId=${encodeURIComponent(String(link.sourceRunId))}')
    for (const screen of [portal, phone]) {
      expect(screen).toContain('moneyInJobPdfLine')
    }
  })

  test('the row keeps its own click (billing sheet, payment details); the button only shows when there is a job', () => {
    const portal = read('credo-ui/portal/pages/finance/index.tsx')
    expect(portal).toContain('{row.sourceRunId && (')
    expect(portal).toContain('onClick: () => setBillingItem({ link: row }),')
  })

})
