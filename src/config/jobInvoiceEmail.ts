/**
 * The invoicing email the office sends from a job: the client invoice, the purchase order and the
 * evidence pack (every photo, the job's documents and the emails' files), from the jobs mailbox.
 * Read by the server, the website and the phone.
 */

export interface InvoiceEmailFile {
  name?: string
  /** The same as `name`; either is read. */
  fileName?: string
  /** `data:` URL. */
  dataUrl: string
}

export interface InvoiceEmailInput {
  /** Made once when the sheet opens. Sending again with it does not send a second email. */
  requestId: string
  to: string[]
  cc?: string[]
  subject: string
  text: string
  files: InvoiceEmailFile[]
}

export interface InvoiceEmailRecord {
  requestId: string
  at: string
  by: string
  to: string[]
  cc?: string[]
  subject: string
  files: Array<{ name: string; sizeBytes: number }>
  mailbox: string
}

export interface InvoiceEmailDraft {
  /** The jobs mailbox can send now. */
  ready: boolean
  /** Why it cannot, in plain words. */
  problem?: string
  mailbox?: string
  to: string[]
  subject: string
  text: string
  /** Emails already sent from this job, newest last. */
  sent: InvoiceEmailRecord[]
}

/** All files together. Most mail servers refuse a message over about 35 MB once encoded. */
export const INVOICE_EMAIL_MAX_BYTES = 25 * 1024 * 1024
export const INVOICE_EMAIL_MAX_FILES = 20
export const INVOICE_EMAIL_MAX_RECIPIENTS = 10

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/

/** The addresses in what someone typed: commas, semicolons or spaces between them. */
export function invoiceEmailAddresses(value: string | string[] | undefined): { addresses: string[]; invalid: string[] } {
  const parts = (Array.isArray(value) ? value : String(value || '').split(/[,;\s]+/))
    .map((part) => String(part || '').trim().replace(/^<|>$/g, ''))
    .filter(Boolean)
  const seen = new Set<string>()
  const addresses: string[] = []
  const invalid: string[] = []
  for (const part of parts) {
    if (!EMAIL.test(part) || part.length > 254) {
      invalid.push(part)
      continue
    }
    const key = part.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    addresses.push(part)
  }
  return { addresses, invalid }
}

/** Invoicing emails already sent from a job. Tolerates a run saved before they existed. */
export function invoiceEmailsOf(state: unknown): InvoiceEmailRecord[] {
  const list = (state as { invoiceEmails?: unknown } | null | undefined)?.invoiceEmails
  return Array.isArray(list) ? list.filter((item): item is InvoiceEmailRecord => Boolean(item?.requestId && item?.at)) : []
}
