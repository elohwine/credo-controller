/**
 * The accounts software a job's client invoice can be made in. SGK keeps its invoices in Xero, so the
 * list is Xero alone: Zoho Books is set up for the multi-organisation platform, not for SGK.
 */
import { describe, expect, test } from '@jest/globals'

import { invoiceProviders } from '../src/config/jobClientInvoice'

describe('client invoice providers on SGK', () => {
  test('only Xero is offered for a job invoice', () => {
    expect(invoiceProviders()).toEqual(['xero'])
  })
})
