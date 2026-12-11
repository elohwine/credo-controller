/**
 * The client invoice on a field job, when the invoice is made in the organisation's own books
 * (Xero today, another provider tomorrow) and not here.
 *
 * The office records it, or an invoice read from the provider (live link or exported file) that
 * matches the job writes it. Both fill this one record, and it says which provider made the invoice
 * and whether it was read from there (`connected`, no PDF yet) or typed here (`manual`, the PDF optional). The timeline,
 * the evidence pack and the job list read it. The office may record it at any time, also before sign-off.
 * With an amount it is a client receivable under Money in with the job and this number (never a supplier bill); it
 * is not sent to the client and not sent back to the accounts software. Providers come from "Who keeps what"
 * (`connectedCapabilities`), so a new provider appears here without a change to this file.
 */

import {
  CONNECTED_CAPABILITY_INFO,
  CONNECTED_PROVIDER_LABELS,
  isConnectedProvider,
  type ConnectedProvider,
} from './connectedCapabilities'
import { editionAllowsProvider, editionInvoicesKeptOutside } from './productEdition'

/** Any provider that is not this platform. */
export type InvoiceProvider = Exclude<ConnectedProvider, 'native'>

export interface JobClientInvoice {
  /** `manual` when someone typed it. `connected` when a live link wrote it. */
  source: 'manual' | 'connected'
  /** The provider that made the invoice. */
  provider: InvoiceProvider
  /** The invoice number people see, such as INV-0042. */
  number: string
  /** The provider's own id for the invoice, when it is known. */
  externalId?: string
  /** The PDF on the job. A record written by a live link, or typed without its PDF yet, has none. */
  attachmentId?: string
  filename?: string
  recordedBy: string
  recordedAt: string
  /** The amount the client owes for it under Money in. `added` when recording it put the job there. */
  moneyIn?: JobInvoiceMoneyIn
}

export interface JobInvoiceMoneyIn {
  obligationId: string
  linkId?: string
  amount: number
  currency?: string
  added: boolean
}

export interface OutsideInvoiceFile {
  dataUrl: string
  fileName?: string
}

export interface OutsideInvoiceInput {
  provider?: string
  number?: string
  externalId?: string
  file?: OutsideInvoiceFile
}

/** The client billing section of a job: the client, the amount and the invoice made outside. Every field is optional. */
export interface ClientBillingInput extends OutsideInvoiceInput {
  clientName?: string
  clientPhone?: string
  amount?: number | string | null
  currency?: string
}

export interface JobClientBillingResult {
  invoice?: JobClientInvoice
  /** `added`: now under Money in. `linked`/`kept`: the job already was; the ref is noted on it. */
  moneyIn: 'added' | 'linked' | 'kept' | 'needs_amount' | 'none'
  message: string
}

export const JOB_INVOICE_REF_LABELS = {
  external: 'External invoice ref',
  invoice: 'Invoice ref',
} as const

/**
 * External invoice ref: the number of the invoice made outside (the customer's or the Xero invoice).
 * Invoice ref: the receipt raised here for the job, kept for a later sync to the accounts software.
 * Either is an empty string when there is none yet.
 */
export function jobInvoiceRefs(state: unknown): { external: string; invoice: string } {
  const current = (state || {}) as { reconciliation?: { receiptId?: string }; clientBill?: { receiptId?: string } }
  return {
    external: jobClientInvoiceOf(state)?.number || '',
    invoice: String(current.reconciliation?.receiptId || current.clientBill?.receiptId || '').trim(),
  }
}

/** The line under a Money in row: the job and the external invoice ref when it has them, else its reference. */
export function moneyInReferenceLine(link: {
  invoiceRef?: string
  invoice_ref?: string
  jobReference?: string
  externalInvoiceRef?: string
}): string | undefined {
  const reference = String(link.invoiceRef || link.invoice_ref || '').trim()
  const job = String(link.jobReference || '').trim()
  const external = String(link.externalInvoiceRef || '').trim()
  const parts = [
    job ? `Job ${job}` : '',
    external ? `${JOB_INVOICE_REF_LABELS.external} ${external}` : '',
    reference && reference !== external && reference !== job ? `Reference ${reference}` : '',
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : undefined
}

/**
 * Money in, on a job's invoice row: whether the invoice PDF is on that job (uploaded by the office, or
 * kept with the Xero/ERP record). A number read from the accounts software with no PDF says so. Same
 * words on the website and the phone. `output` is the job run's output.
 */
export function moneyInJobPdfLine(output: unknown): string | undefined {
  const invoice = jobClientInvoiceOf(output)
  if (!invoice) return undefined
  return invoice.attachmentId ? 'Invoice PDF on the job' : 'No invoice PDF on the job yet'
}

export const JOB_BILLING_EMPTY_WORDS =
  'No client or billing details on this job yet. Add them now or later; the work carries on without them.'

/** The control on the Client invoice step: a "+" while the job has no invoice, Edit once it has one. */
export const JOB_CLIENT_INVOICE_ADD_LABEL = 'Add client invoice'
export const JOB_CLIENT_INVOICE_EDIT_LABEL = 'Edit client invoice'

/** The control on the job's Client billing section that opens the invoicing email sheet. */
export const JOB_EMAIL_INVOICE_LABEL = 'Email the invoice'
export const JOB_EMAIL_INVOICE_MISSING_WORDS =
  'No invoice on this job yet. Add the invoice PDF or its External invoice ref with Add client invoice, then email it.'

/**
 * Whether the invoice can be emailed from this job: the invoice PDF or an invoice number was recorded.
 * When it cannot, `words` says what is missing; the button stays on screen either way.
 */
export function jobInvoiceEmailReadiness(state: unknown): { ready: boolean; words: string } {
  const invoice = jobClientInvoiceOf(state)
  const refs = jobInvoiceRefs(state)
  const ready = Boolean(invoice?.attachmentId || invoice?.filename || refs.external || refs.invoice)
  return { ready, words: ready ? '' : JOB_EMAIL_INVOICE_MISSING_WORDS }
}

/**
 * Providers this organisation can keep customer invoices with, other than this platform. On SGK the edition
 * allows Xero only, so Zoho Books is not offered for a job's invoice (`EDITION_CONNECTED_PROVIDERS`).
 */
export function invoiceProviders(): InvoiceProvider[] {
  const info = CONNECTED_CAPABILITY_INFO.find((entry) => entry.capability === 'customer_invoicing')
  return (info?.providers || []).filter(
    (provider): provider is InvoiceProvider => provider !== 'native' && editionAllowsProvider(provider),
  )
}

export function invoiceProviderLabel(provider?: string): string {
  return isConnectedProvider(provider) ? CONNECTED_PROVIDER_LABELS[provider] : 'the accounts software'
}

/** The name to use before a provider is chosen: the one provider there is, or a plain phrase when there are several. */
export function invoiceProviderWords(provider?: string): string {
  if (provider) return invoiceProviderLabel(provider)
  const all = invoiceProviders()
  return all.length === 1 ? invoiceProviderLabel(all[0]) : 'the accounts software'
}

/** Badge when the office still has to record the outside invoice. Absent when this edition sends its own bill. */
export function pausedOutsideInvoiceLabel(pause?: string): string | undefined {
  if (pause !== 'await_job_price' || !editionInvoicesKeptOutside() || invoiceProviders().length === 0) return undefined
  return `Waiting: ${invoiceProviderWords()} invoice`
}

/** The "Waiting for" line under Next step. */
export function outsideInvoiceWaitFor(pause?: string): string | undefined {
  if (!pausedOutsideInvoiceLabel(pause)) return undefined
  return `The office to record the invoice from ${invoiceProviderWords()}`
}

export function checkedInvoiceProvider(value: unknown): InvoiceProvider {
  const all = invoiceProviders()
  const provider = String(value ?? '').trim() || (all.length === 1 ? all[0] : '')
  if (!provider) throw new Error('Choose which provider made the invoice.')
  if (!(all as string[]).includes(provider)) throw new Error('That provider is not set up for client invoices here.')
  return provider as InvoiceProvider
}

/** "In Xero as INV-0042": names the provider that made the invoice. */
export function invoiceKeptLine(provider: string, number: string): string {
  return `In ${invoiceProviderLabel(provider)} as ${number}`
}

export function outsideInvoiceRecordWords(provider?: string): string {
  return `The invoice is the one in ${invoiceProviderWords(provider)}. Record the invoice number and the PDF.`
}

export function outsideInvoiceAfterSignOffWords(provider?: string): string {
  return `The invoice is the one in ${invoiceProviderWords(provider)}. The office can record it now or after sign-off, under Client billing.`
}

export function outsideInvoiceAfterReportWords(provider?: string): string {
  return `The invoice is the one in ${invoiceProviderWords(provider)}. The office can record it now or once the attendance report is in, under Client billing.`
}

export function jobClientInvoiceOf(state: unknown): JobClientInvoice | undefined {
  const invoice = (state as { clientInvoice?: JobClientInvoice } | null | undefined)?.clientInvoice
  if (!invoice || !isConnectedProvider(invoice.provider) || (invoice.provider as string) === 'native') return undefined
  const number = String(invoice.number || '').trim()
  if (!number) return undefined
  return invoice
}

/** Where the client invoice on a job came from: read from the provider, or typed by the office. */
export function invoiceSourceLabel(invoice: Pick<JobClientInvoice, 'source' | 'provider'>): string {
  return invoice.source === 'connected' ? `From ${invoiceProviderLabel(invoice.provider)}` : 'Recorded by hand'
}

/** The client invoice step once an invoice is on the job: "In Xero as INV-0042 · From Xero". */
export function clientInvoiceStepLine(invoice: Pick<JobClientInvoice, 'source' | 'provider' | 'number'>): string {
  return `${invoiceKeptLine(invoice.provider, invoice.number)} · ${invoiceSourceLabel(invoice)}`
}

/** A store order waits for the contractor attendance report before it is billed. */
export function storeOrderWaitingForReport(input: unknown, state: unknown): boolean {
  const fields = (input || {}) as { poNumber?: string; reference?: string }
  const order = String(fields.poNumber || fields.reference || '').trim()
  if (!/^\d{6,}$/.test(order)) return false
  const report = (state as { attendanceReport?: { receivedAt?: string; waived?: boolean } } | null)?.attendanceReport
  return !report?.receivedAt && !report?.waived
}

export function jobSignedOff(state: unknown, status?: string): boolean {
  const current = (state || {}) as { workflowStage?: string; stage?: string; ack?: { status?: string } }
  const stage = String(current.workflowStage || current.stage || '').toUpperCase()
  if (['ACKNOWLEDGED', 'PAYMENT_TRIGGERED', 'RECEIPT_ISSUED', 'RECONCILED', 'COMPLETED'].includes(stage)) return true
  if (String(status || '').toLowerCase() === 'completed') return true
  return current.ack?.status === 'acknowledged'
}

/** The office may record or replace the outside invoice. The worker can open it, not change it. */
export function officeMayRecordClientInvoice(run: { status?: string; input?: unknown; output?: unknown }): boolean {
  if (!editionInvoicesKeptOutside() || invoiceProviders().length === 0) return false
  if (['cancelled', 'failed'].includes(String(run.status || '').toLowerCase())) return false
  const state = run.output || {}
  const stage = String((state as { workflowStage?: string }).workflowStage || '').toUpperCase()
  return !['CANCELLED', 'REVOKED'].includes(stage)
}

export function checkedInvoiceNumber(value: unknown): string {
  const number = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9 ./_-]{0,39}$/.test(number)) {
    throw new Error('Enter the external invoice ref (the invoice number).')
  }
  return number
}

/** The history step, once an outside invoice is recorded or this edition is waiting to record one. */
export function outsideInvoiceOnTrail<T extends { status: string; details?: string[]; at?: string; byUserId?: string }>(
  step: T,
  state: unknown,
  input: unknown,
  signedOff: boolean,
): T {
  const recorded = jobClientInvoiceOf(state)
  if (recorded) {
    return {
      ...step,
      status: 'done',
      at: recorded.recordedAt || step.at,
      byUserId: recorded.recordedBy || step.byUserId,
      details: [
        clientInvoiceStepLine(recorded),
        ...(step.details || []).filter(
          (line) => line && line !== 'Waiting for the office to set the price and how the client pays' && !/^In .+ as /.test(line),
        ),
      ],
    }
  }
  if (!editionInvoicesKeptOutside() || invoiceProviders().length === 0) return step
  if ((step.details || []).some((line) => line.startsWith('No charge'))) return step
  if (step.status === 'done') return step
  if (!signedOff) {
    return {
      ...step,
      status: 'pending',
      details: ['Client billing can be added and the invoice attached at any stage of the job.'],
    }
  }
  if (storeOrderWaitingForReport(input, state)) return { ...step, status: 'pending', details: [outsideInvoiceAfterReportWords()] }
  return { ...step, status: 'active', details: [outsideInvoiceRecordWords()] }
}

export function checkedInvoiceId(value: unknown): string | undefined {
  const id = String(value ?? '').trim()
  if (!id) return undefined
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) {
    throw new Error('The invoice id does not look right. Leave it out, or paste the id from your accounts software.')
  }
  return id
}
