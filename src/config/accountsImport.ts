/**
 * Files brought in from the old accounts package (Xero) and the old HR system (SenseHR). Shared by
 * the server importers and both apps, so the Import screens use the importers' words.
 */

export const ACCOUNTS_IMPORT_KINDS = ['xero_invoices', 'xero_bills'] as const
export type AccountsImportKind = (typeof ACCOUNTS_IMPORT_KINDS)[number]

export const HR_IMPORT_KINDS = ['sensehr_staff', 'sensehr_absence'] as const
export type HrImportKind = (typeof HR_IMPORT_KINDS)[number]

export interface OldSystemImportKindInfo<K extends string> {
  kind: K
  label: string
  /** One plain sentence: what lands where. */
  summary: string
  /** Where to find the file in the old system. */
  howToExport: string
  columns: string[]
}

export const ACCOUNTS_IMPORT_KIND_INFO: Array<OldSystemImportKindInfo<AccountsImportKind>> = [
  {
    kind: 'xero_invoices',
    label: 'Customer invoices',
    summary:
      'Each unpaid invoice becomes a bill in Money in, against the client and the job it was for, ready to collect. Paid invoices are noted on their job only.',
    howToExport: 'In Xero: Business → Invoices → Export (CSV).',
    columns: ['Contact name', 'Invoice number', 'Reference', 'Invoice date', 'Due date', 'Total', 'Amount due', 'Currency', 'Status'],
  },
  {
    kind: 'xero_bills',
    label: 'Supplier bills',
    summary:
      'Each unpaid bill becomes a supplier bill in Money out, against the supplier and the job it was for, ready to pay. Paid bills are noted on their job only.',
    howToExport: 'In Xero: Business → Bills to pay → Export (CSV).',
    columns: ['Contact name', 'Invoice number', 'Reference', 'Invoice date', 'Due date', 'Total', 'Amount due', 'Currency', 'Status'],
  },
]

export const HR_IMPORT_KIND_INFO: Array<OldSystemImportKindInfo<HrImportKind>> = [
  {
    kind: 'sensehr_staff',
    label: 'Staff details',
    summary:
      'Each person is matched to the staff list by staff number, email, phone or name. Job title, department, start date, contract, hours, line manager and holiday allowance are filled in; anyone new is added.',
    howToExport: 'In SenseHR: Reports → Employee report → Export (CSV).',
    columns: ['First name', 'Last name', 'Email', 'Employee number', 'Job title', 'Department', 'Start date', 'Contract type', 'Hours per week', 'Holiday entitlement', 'Line manager', 'Leaving date'],
  },
  {
    kind: 'sensehr_absence',
    label: 'Holiday and absence',
    summary:
      'Approved holiday comes off each person’s allowance. Sickness and other absence go on their file. Requests that were declined or cancelled are left out.',
    howToExport: 'In SenseHR: Reports → Absence report → Export (CSV).',
    columns: ['Employee', 'Email', 'Employee number', 'Absence type', 'Start date', 'End date', 'Days', 'Status'],
  },
]

export type OldSystemRowStatus = 'new' | 'exists' | 'problem'

export interface OldSystemImportRow {
  /** Row number in the file, counting the header as row 1. */
  row: number
  status: OldSystemRowStatus
  /** The row in a few plain words: "INV-0042 · Greendale Spar · £1,200.00". */
  summary: string
  problem?: string
  note?: string
}

export interface OldSystemImportPreview<K extends string = string> {
  kind: K
  label: string
  understood: Array<{ column: string; meaning: string }>
  ignored: string[]
  missing: string[]
  counts: { total: number; new: number; exists: number; problem: number }
  rows: OldSystemImportRow[]
  /** Totals and checks worth reading before saving, in plain words. */
  facts: Array<{ label: string; value: string; tone?: 'ok' | 'warn' }>
}

export interface OldSystemImportResult<K extends string = string> {
  kind: K
  label: string
  added: number
  alreadyThere: number
  problems: number
  rows: OldSystemImportRow[]
  facts: Array<{ label: string; value: string; tone?: 'ok' | 'warn' }>
}

export function isAccountsImportKind(value: unknown): value is AccountsImportKind {
  return typeof value === 'string' && (ACCOUNTS_IMPORT_KINDS as readonly string[]).includes(value)
}

export function isHrImportKind(value: unknown): value is HrImportKind {
  return typeof value === 'string' && (HR_IMPORT_KINDS as readonly string[]).includes(value)
}
