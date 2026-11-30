/**
 * What an organisation's other software does for it, one job at a time: customer invoices may stay
 * in Xero while supplier bills move here, staff records may stay in SenseHR while holiday moves here.
 * Shared by the server (`ConnectedCapabilityService`) and both apps, so "Who keeps what" reads the same.
 */

import { editionAllowsProvider } from './productEdition'

export const CONNECTED_CAPABILITIES = [
  'customer_invoicing',
  'supplier_bills',
  'bank_reconciliation',
  'financial_reporting',
  'employee_records',
  'leave',
  'attendance',
  'payroll',
] as const
export type ConnectedCapability = (typeof CONNECTED_CAPABILITIES)[number]

/** `native` is this platform. */
export const CONNECTED_PROVIDERS = ['native', 'xero', 'sensehr', 'zoho_books'] as const
export type ConnectedProvider = (typeof CONNECTED_PROVIDERS)[number]

/** How the outside records arrive: a file someone brings in, or a live link. */
export type ConnectionKind = 'here' | 'file' | 'api'

export interface ConnectedCapabilityInfo {
  capability: ConnectedCapability
  label: string
  area: 'money' | 'people'
  providers: ConnectedProvider[]
  /** Shown when the job is kept here, when that needs saying. */
  hereNote?: string
}

const CAPABILITY_INFO: ConnectedCapabilityInfo[] = [
  { capability: 'customer_invoicing', label: 'Customer invoices', area: 'money', providers: ['native', 'xero', 'zoho_books'] },
  { capability: 'supplier_bills', label: 'Supplier bills', area: 'money', providers: ['native', 'xero'] },
  { capability: 'bank_reconciliation', label: 'Bank matching', area: 'money', providers: ['native', 'xero'] },
  { capability: 'financial_reporting', label: 'Statements and VAT', area: 'money', providers: ['native', 'xero'] },
  { capability: 'employee_records', label: 'Staff records', area: 'people', providers: ['native', 'sensehr'] },
  { capability: 'leave', label: 'Holiday and absence', area: 'people', providers: ['native', 'sensehr'] },
  { capability: 'attendance', label: 'Hours worked', area: 'people', providers: ['native', 'sensehr'] },
  {
    capability: 'payroll',
    label: 'Payroll',
    area: 'people',
    providers: ['native', 'xero'],
    hereNote: 'Pay runs here do not file with HMRC. Keep a recognised payroll product for that.',
  },
]

/** Only the providers this edition offers (SGK: no Zoho Books). */
export const CONNECTED_CAPABILITY_INFO: ConnectedCapabilityInfo[] = CAPABILITY_INFO.map((info) => ({
  ...info,
  providers: info.providers.filter((provider) => editionAllowsProvider(provider)),
}))

export const CONNECTED_PROVIDER_LABELS: Record<ConnectedProvider, string> = {
  native: 'Kept here',
  xero: 'Xero',
  sensehr: 'SenseHR',
  zoho_books: 'Zoho Books',
}

export const CONNECTION_KIND_LABELS: Record<ConnectionKind, string> = {
  here: 'Kept here',
  file: 'Brought in from a file',
  api: 'Connected',
}

export interface CapabilityRoute {
  capability: ConnectedCapability
  label: string
  area: 'money' | 'people'
  provider: ConnectedProvider
  providerLabel: string
  how: ConnectionKind
  howLabel: string
  /** Outside records linked to records here. */
  linked: number
  /** Outside records that could not be brought in last time. */
  failed: number
  lastBroughtIn?: string
  /** Who may hold it, for the picker. */
  choices: Array<{ provider: ConnectedProvider; label: string }>
  note?: string
  /** Records made here and sent to the holder; present once sending was ever turned on. */
  sent?: number
  /** Queued, or being tried again. */
  waiting?: number
  /** Gave up: the reason is on the sending list, with Try again. */
  sendFailed?: number
  /** Records of this job made here. Shown with or without a connection. */
  startedHere?: number
  /** Records brought in from the holder. Absent when nothing has been brought in. */
  broughtIn?: number
}

export function isConnectedCapability(value: unknown): value is ConnectedCapability {
  return typeof value === 'string' && (CONNECTED_CAPABILITIES as readonly string[]).includes(value)
}

export function isConnectedProvider(value: unknown): value is ConnectedProvider {
  return typeof value === 'string' && (CONNECTED_PROVIDERS as readonly string[]).includes(value)
}

export function connectedCapabilityInfo(capability: ConnectedCapability): ConnectedCapabilityInfo {
  return CONNECTED_CAPABILITY_INFO.find((entry) => entry.capability === capability)!
}
