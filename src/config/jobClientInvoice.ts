/**
 * The client invoice on a field job, when the invoice is made in the organisation's own books
 * (Xero today, another provider tomorrow) and not here.
 *
 * The office records it, or an invoice read from the provider (live link or exported file) that
 * matches the job writes it. Both fill this one record, and it says which provider made the invoice
 * and whether it was read from there (`connected`, no PDF yet) or typed here (`manual`). The timeline, the evidence pack and the job list read it.
 * It does not create a bill here. Providers come from "Who keeps what" (`connectedCapabilities`),
 * so a new provider appears here without a change to this file.
 */

import {
  CONNECTED_CAPABILITY_INFO,
  CONNECTED_PROVIDER_LABELS,
  isConnectedProvider,
  type ConnectedProvider,
} from './connectedCapabilities'
import { editionInvoicesKeptOutside } from './productEdition'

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
  /** The PDF on the job. A record written by a live link has none yet. */
  attachmentId?: string
  filename?: string
  recordedBy: string
  recordedAt: string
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

/** Providers this organisation can keep customer invoices with, other than this platform. */
export function invoiceProviders(): InvoiceProvider[] {
  const info = CONNECTED_CAPABILITY_INFO.find((entry) => entry.capability === 'customer_invoicing')
  return (info?.providers || []).filter((provider): provider is InvoiceProvider => provider !== 'native')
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
  return `The invoice is the one in ${invoiceProviderWords(provider)}. Record it once the job is signed off.`
}

export function outsideInvoiceAfterReportWords(provider?: string): string {
  return `The invoice is the one in ${invoiceProviderWords(provider)}. Record it once the attendance report is in.`
}

export function jobClientInvoiceOf(state: unknown): JobClientInvoice | undefined {
  const invoice = (state as { clientInvoice?: JobClientInvoice } | null | undefined)?.clientInvoice
  if (!invoice || !isConnectedProvider(invoice.provider) || (invoice.provider as string) === 'native') return undefined
  const number = String(invoice.number || '').trim()
  if (!number || (invoice.source !== 'connected' && !invoice.attachmentId)) return undefined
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
  if (jobClientInvoiceOf(state)) return true
  if (!jobSignedOff(state, run.status)) return false
  return !storeOrderWaitingForReport(run.input, state)
}

export function checkedInvoiceNumber(value: unknown): string {
  const number = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9 ./_-]{0,39}$/.test(number)) {
    throw new Error('Enter the invoice number.')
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
  if (!editionInvoicesKeptOutside() || invoiceProviders().length === 0 || !signedOff) return step
  if ((step.details || []).some((line) => line.startsWith('No charge') || line.startsWith('No client'))) return step
  if (step.status === 'done' || step.status === 'skipped') return step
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
