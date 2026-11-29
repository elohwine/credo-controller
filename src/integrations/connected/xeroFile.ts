/**
 * Xero's Invoices and Bills to pay exports (CSV, one row per line item) as `ExternalDocument`s.
 * A live Xero link returns the same shape from the Accounting API, so `AccountsImportService`
 * does not change when an organisation connects.
 */
import { cleanText, importAmount, importDate, mapColumns, readFile, squash, type ColumnSpec } from '../../utils/importTable'

import type { AccountsAdapter, ExternalBatch, ExternalDocument } from './types'

const COLUMNS: ColumnSpec[] = [
  { key: 'number', meaning: 'Invoice number', aliases: ['invoicenumber', 'invoiceno', 'billnumber', 'billno', 'number', 'invoice', 'documentnumber'], required: true },
  { key: 'contact', meaning: 'Contact name', aliases: ['contactname', 'contact', 'customer', 'customername', 'supplier', 'suppliername', 'client', 'name'], required: true },
  { key: 'email', meaning: 'Email', aliases: ['emailaddress', 'email'] },
  { key: 'reference', meaning: 'Reference', aliases: ['reference', 'ref', 'yourreference', 'ponumber', 'jobnumber', 'jobno', 'jobreference'] },
  { key: 'date', meaning: 'Invoice date', aliases: ['invoicedate', 'date', 'issuedate', 'billdate'] },
  { key: 'dueDate', meaning: 'Due date', aliases: ['duedate', 'due'] },
  { key: 'total', meaning: 'Total', aliases: ['total', 'invoicetotal', 'totalamount', 'gross', 'amount'] },
  { key: 'amountDue', meaning: 'Amount due', aliases: ['invoiceamountdue', 'amountdue', 'balancedue', 'outstanding', 'balance'] },
  { key: 'paid', meaning: 'Amount paid', aliases: ['invoiceamountpaid', 'amountpaid', 'paid'] },
  { key: 'tax', meaning: 'VAT', aliases: ['taxtotal', 'totaltax', 'vat', 'vatamount', 'totalvat'] },
  { key: 'lineAmount', meaning: 'Line amount', aliases: ['lineamount'] },
  { key: 'currency', meaning: 'Currency', aliases: ['currency', 'currencycode'] },
  { key: 'status', meaning: 'Status', aliases: ['status', 'invoicestatus'] },
  { key: 'type', meaning: 'Type', aliases: ['type', 'invoicetype'] },
  { key: 'description', meaning: 'Description', aliases: ['description', 'details', 'itemdescription'] },
]

const round = (n: number) => Math.round(n * 100) / 100

function documentTypeOf(type: string): ExternalDocument['documentType'] {
  if (/credit/.test(type)) return 'credit'
  if (/accpay|bill|purchase/.test(type)) return 'purchases'
  if (/accrec|salesinvoice/.test(type)) return 'sales'
  return 'unknown'
}

function stateOf(status: string, due: number): ExternalDocument['state'] {
  if (['DRAFT', 'SUBMITTED'].includes(status)) return 'draft'
  if (['VOIDED', 'DELETED'].includes(status)) return 'voided'
  return due > 0 ? 'open' : 'paid'
}

/** Throws with a plain message when the file cannot be read at all. */
export function xeroFileAdapter(content: string): AccountsAdapter {
  const table = readFile(content, 'csv')
  const { mapped, ignored } = mapColumns(table.headers, COLUMNS)
  const understood = Object.entries(mapped).flatMap(([key, headers]) =>
    headers.map((column) => ({ column, meaning: COLUMNS.find((spec) => spec.key === key)!.meaning })),
  )
  const missing = COLUMNS.filter((spec) => spec.required && !mapped[spec.key]).map((spec) => spec.meaning.toLowerCase())
  if (!mapped.total && !mapped.amountDue && !mapped.lineAmount) missing.push('total')
  const cell = (record: Record<string, string>, key: string) => (mapped[key] ? cleanText(record[mapped[key][0]], 200) : '')

  const read = (): ExternalBatch<ExternalDocument> => {
    if (missing.length) return { understood, ignored, missing, records: [] }
    // One row per line item; the invoice-level cells repeat on each.
    const groups = new Map<string, { row: number; records: Array<Record<string, string>> }>()
    table.records.forEach((record, index) => {
      const number = cell(record, 'number')
      const contact = cell(record, 'contact')
      if (!number && !contact) return
      const key = `${squash(contact)}|${number}`
      const group = groups.get(key)
      if (group) group.records.push(record)
      else groups.set(key, { row: index + 2, records: [record] })
    })
    const records: ExternalDocument[] = []
    for (const { row, records: lines } of groups.values()) {
      const first = lines[0]
      const status = cell(first, 'status').toUpperCase()
      const lineSum = round(lines.reduce((sum, line) => sum + Number(importAmount(cell(line, 'lineAmount')) || 0), 0))
      const total = round(Number(importAmount(cell(first, 'total')) ?? 0) || lineSum)
      const dueCell = importAmount(cell(first, 'amountDue'))
      const paidCell = importAmount(cell(first, 'paid'))
      const due = round(
        typeof dueCell === 'number' ? dueCell : typeof paidCell === 'number' ? Math.max(0, total - paidCell) : status === 'PAID' ? 0 : total,
      )
      const number = cell(first, 'number')
      records.push({
        row,
        externalId: number,
        number,
        contact: cell(first, 'contact'),
        email: cell(first, 'email') || undefined,
        reference: cell(first, 'reference') || undefined,
        description: cell(first, 'description') || undefined,
        date: importDate(cell(first, 'date')),
        dueDate: importDate(cell(first, 'dueDate')),
        total,
        due,
        tax: round(Number(importAmount(cell(first, 'tax')) || 0)),
        currency: cell(first, 'currency').toUpperCase(),
        state: stateOf(status, due),
        documentType: documentTypeOf(squash(cell(first, 'type'))),
      })
    }
    return { understood, ignored, missing, records }
  }

  return { provider: 'xero', how: 'file', documents: () => read() }
}
