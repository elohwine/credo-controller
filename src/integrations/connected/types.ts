/**
 * What the platform needs from an organisation's other software, in business terms. Each adapter
 * (a Xero export, a SenseHR export, or a live Xero or SenseHR link) turns that system's records
 * into these shapes; the importers decide what they become here. An importer never knows which
 * adapter it was given.
 */
import type { ConnectedProvider, ConnectionKind } from '../../config/connectedCapabilities'

/** Records read from one file or one sync, with the columns understood (empty for a live link). */
export interface ExternalBatch<T> {
  understood: Array<{ column: string; meaning: string }>
  ignored: string[]
  /** Needed columns the file does not have, in plain words. */
  missing: string[]
  records: T[]
}

/** A dated value: "" when the record has none, null when it has one we could not read. */
export type ExternalDate = string | null

/** A sales invoice or supplier bill. */
export interface ExternalDocument {
  /** Row in the file (header is row 1), or position in the sync. */
  row: number
  /** The other system's own id: the invoice number in a file, its record id over a live link. */
  externalId: string
  number: string
  contact: string
  email?: string
  reference?: string
  description?: string
  date: ExternalDate
  dueDate: ExternalDate
  total: number
  /** Still owed. */
  due: number
  tax: number
  /** Empty when the record does not say. */
  currency: string
  state: 'open' | 'paid' | 'draft' | 'voided'
  documentType: 'sales' | 'purchases' | 'credit' | 'unknown'
}

export interface AccountsAdapter {
  provider: ConnectedProvider
  how: ConnectionKind
  /** Sales invoices (`sales`) or supplier bills (`purchases`), one per document. */
  documents(direction: 'sales' | 'purchases'): ExternalBatch<ExternalDocument>
}

/** A customer or supplier on the other system. */
export interface ExternalContact {
  externalId: string
  name: string
  email?: string
}

/** An invoice or bill raised here, sent to the system that keeps the books. Amounts include tax. */
export interface OutgoingDocument {
  direction: 'sales' | 'purchases'
  contactId: string
  /** The supplier's own number on a bill; the other system numbers sales invoices itself. */
  number?: string
  reference?: string
  description: string
  date: string
  dueDate?: string
  total: number
  currency: string
  accountCode?: string
  taxType?: string
}

export interface OutgoingPayment {
  documentId: string
  amount: number
  date: string
  accountCode: string
  reference?: string
}

/** A document as the other system now has it, with the payments made on it. */
export interface ExternalDocumentState {
  externalId: string
  number: string
  direction: 'sales' | 'purchases'
  state: ExternalDocument['state']
  total: number
  due: number
  payments: Array<{ externalId: string; amount: number; date: string }>
  /** The whole record, so one not linked here yet can be brought in like an import. */
  document?: ExternalDocument
}

/**
 * Writing to the system that keeps the books. Every create carries the caller's idempotency key,
 * so a retry after a timeout returns the first result instead of a second invoice.
 */
export interface AccountsWriter {
  provider: ConnectedProvider
  supports: Array<'contacts' | 'invoices' | 'bills' | 'payments' | 'void' | 'changes'>
  ensureContact(input: { name: string; email?: string; direction: 'sales' | 'purchases' }, idempotencyKey: string): Promise<ExternalContact>
  createInvoice(document: OutgoingDocument, idempotencyKey: string): Promise<{ externalId: string; number: string }>
  createBill(document: OutgoingDocument, idempotencyKey: string): Promise<{ externalId: string; number: string }>
  recordPayment(payment: OutgoingPayment, idempotencyKey: string): Promise<{ externalId: string }>
  void(documentId: string, idempotencyKey: string): Promise<void>
  /** Documents changed since `since` (ISO), or exactly these ids. */
  changedSince(since: string | undefined, ids?: string[]): Promise<ExternalDocumentState[]>
}

/** Why a write did not land: `retry` (busy, down, timed out) or `permanent` (refused as sent). */
export class ConnectedWriteError extends Error {
  public constructor(
    message: string,
    public readonly disposition: 'retry' | 'permanent',
    public readonly retryAfterSeconds?: number,
  ) {
    super(message)
  }
}

/** A person on the other system's staff list. Number cells are null when unreadable. */
export interface ExternalPerson {
  row: number
  externalId: string
  staffNumber: string
  email: string
  phone: string
  first: string
  last: string
  jobTitle: string
  department: string
  startDate: ExternalDate
  endDate: ExternalDate
  contractText: string
  hours: number | null | undefined
  entitlement: number | null | undefined
  carried: number | null | undefined
  lineManager: string
}

/** One spell of holiday or absence. */
export interface ExternalAbsence {
  row: number
  externalId: string
  staffNumber: string
  email: string
  first: string
  last: string
  typeText: string
  start: ExternalDate
  end: ExternalDate
  days: number | null | undefined
  state: 'approved' | 'declined' | 'cancelled' | 'pending'
  notes: string
}

export interface PeopleAdapter {
  provider: ConnectedProvider
  how: ConnectionKind
  people(): ExternalBatch<ExternalPerson>
  absences(): ExternalBatch<ExternalAbsence>
}
