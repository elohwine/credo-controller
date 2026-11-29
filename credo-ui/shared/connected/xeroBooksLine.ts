import type { XeroRecordStatus } from '../books/booksApi'

/** One line for a job, a sale, a fee or a purchase: "In Xero as INV-0042 · Paid". Empty when nothing was sent. */
export function xeroBooksLine(record?: Pick<XeroRecordStatus, 'number' | 'state'> | null): string | undefined {
  if (!record) return undefined
  const state =
    record.state === 'paid'
      ? 'Paid'
      : record.state === 'voided'
        ? 'Voided'
        : record.state === 'waiting'
          ? 'Waiting to send'
          : record.state === 'failed'
            ? 'Could not be sent'
            : record.state === 'sent'
              ? 'Sent'
              : ''
  if (!state) return undefined
  return record.number ? `In Xero as ${record.number} · ${state}` : `In Xero · ${state}`
}
