/**
 * Xero's Accounting API as `ExternalDocument`s. The file adapter (`xeroFile`) returns the same
 * shape from a CSV, and `AccountsImportService` does not care which one it was given.
 */
import { createHmac, timingSafeEqual } from 'crypto'

import { connectedHttp } from './http'
import {
  ConnectedWriteError,
  type AccountsAdapter,
  type AccountsWriter,
  type ExternalBatch,
  type ExternalDate,
  type ExternalDocument,
  type ExternalDocumentState,
  type OutgoingDocument,
} from './types'

const AUTHORIZE = 'https://login.xero.com/identity/connect/authorize'
const TOKEN = 'https://identity.xero.com/connect/token'
const CONNECTIONS = 'https://api.xero.com/connections'
const API = 'https://api.xero.com/api.xro/2.0'
const INVOICES = `${API}/Invoices`
// Xero apps created on or after 2 March 2026 accept granular scopes only. `accounting.invoices`
// reads and writes invoices and bills, `accounting.payments` payments, `accounting.contacts` contacts.
export const XERO_SCOPES = 'offline_access accounting.invoices accounting.payments accounting.contacts'
/** Without these the link can still bring records in, but cannot send them. */
export const XERO_SEND_SCOPES = ['accounting.invoices', 'accounting.contacts']

type XeroRecord = Record<string, unknown>

export interface XeroToken {
  accessToken: string
  refreshToken: string
  expiresIn: number
  /** What the organisation approved, space separated. Empty when Xero did not say. */
  scope: string
}

export interface XeroOrganisation {
  id: string
  name: string
}

export function xeroAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: XERO_SCOPES,
    state,
  })
  return `${AUTHORIZE}?${query}`
}

function formBody(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString()
}

async function tokenRequest(clientId: string, clientSecret: string, fields: Record<string, string>): Promise<XeroToken> {
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64')
  const response = await connectedHttp(TOKEN, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: formBody(fields),
  })
  const body = (response.body || {}) as XeroRecord
  if (response.status >= 400 || typeof body.access_token !== 'string' || !body.access_token) {
    throw new Error('Xero did not return an access token')
  }
  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : '',
    expiresIn: Number(body.expires_in) || 1800,
    scope: typeof body.scope === 'string' ? body.scope : jwtScope(body.access_token),
  }
}

/** Xero's access token is a JWT whose `scope` claim lists what was approved. */
function jwtScope(token: string): string {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] || '', 'base64url').toString('utf8')) as XeroRecord
    return Array.isArray(claims.scope) ? claims.scope.join(' ') : typeof claims.scope === 'string' ? claims.scope : ''
  } catch {
    return ''
  }
}

export function xeroExchangeCode(clientId: string, clientSecret: string, redirectUri: string, code: string) {
  return tokenRequest(clientId, clientSecret, { grant_type: 'authorization_code', code, redirect_uri: redirectUri })
}

export function xeroRefresh(clientId: string, clientSecret: string, refreshToken: string) {
  return tokenRequest(clientId, clientSecret, { grant_type: 'refresh_token', refresh_token: refreshToken })
}

export async function xeroConnections(accessToken: string): Promise<XeroOrganisation[]> {
  const response = await connectedHttp(CONNECTIONS, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  })
  if (response.status >= 400 || !Array.isArray(response.body)) throw new Error('Xero did not return an organisation')
  return response.body.flatMap((entry) => {
    const row = entry as XeroRecord
    if (typeof row.tenantId !== 'string' || !row.tenantId) return []
    return [{ id: row.tenantId, name: String(row.tenantName || 'Xero') }]
  })
}

/** "2026-10-15T00:00:00" or Xero's "/Date(ms)/". Empty when absent, null when unreadable. */
export function xeroDate(value: unknown): ExternalDate {
  if (value == null || value === '') return ''
  const text = String(value)
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(text)
  if (iso) return iso[1]
  const millis = /\/Date\((\d+)/.exec(text)
  if (millis) return new Date(Number(millis[1])).toISOString().slice(0, 10)
  return null
}

function documentTypeOf(type: string): ExternalDocument['documentType'] {
  if (type === 'ACCRECCREDIT' || type === 'ACCPAYCREDIT') return 'credit'
  if (type === 'ACCPAY') return 'purchases'
  if (type === 'ACCREC') return 'sales'
  return 'unknown'
}

function stateOf(status: string, due: number): ExternalDocument['state'] {
  if (status === 'DRAFT' || status === 'SUBMITTED') return 'draft'
  if (status === 'VOIDED' || status === 'DELETED') return 'voided'
  return due > 0 ? 'open' : 'paid'
}

/** One Xero invoice or bill. Null when it is not a document this platform reads. */
export function mapXeroInvoice(raw: XeroRecord, row: number): ExternalDocument | null {
  const documentType = documentTypeOf(String(raw.Type || ''))
  if (documentType === 'unknown') return null
  const contact = (raw.Contact && typeof raw.Contact === 'object' ? raw.Contact : {}) as XeroRecord
  const due = Number(raw.AmountDue ?? raw.Total ?? 0)
  const lines = Array.isArray(raw.LineItems) ? raw.LineItems : []
  const firstLine = (lines[0] && typeof lines[0] === 'object' ? lines[0] : {}) as XeroRecord
  return {
    row,
    externalId: String(raw.InvoiceID || ''),
    number: String(raw.InvoiceNumber || ''),
    contact: String(contact.Name || ''),
    email: typeof contact.EmailAddress === 'string' ? contact.EmailAddress : undefined,
    reference: typeof raw.Reference === 'string' ? raw.Reference : undefined,
    description: typeof firstLine.Description === 'string' ? firstLine.Description : undefined,
    date: xeroDate(raw.DateString || raw.Date),
    dueDate: xeroDate(raw.DueDateString || raw.DueDate),
    total: Number(raw.Total) || 0,
    due: Number.isFinite(due) ? due : 0,
    tax: Number(raw.TotalTax) || 0,
    currency: typeof raw.CurrencyCode === 'string' ? raw.CurrencyCode : '',
    state: stateOf(String(raw.Status || '').toUpperCase(), Number.isFinite(due) ? due : 0),
    documentType,
  }
}

const TYPE_FILTER: Record<'sales' | 'purchases', string> = {
  sales: 'Type=="ACCREC" OR Type=="ACCRECCREDIT"',
  purchases: 'Type=="ACCPAY" OR Type=="ACCPAYCREDIT"',
}

/** Every invoice or bill of one direction, already mapped. Pages of 100, at most 20. */
export async function fetchXeroDocuments(
  accessToken: string,
  tenantId: string,
  direction: 'sales' | 'purchases',
): Promise<ExternalDocument[]> {
  const records: ExternalDocument[] = []
  for (let page = 1; page <= 20; page++) {
    const query = new URLSearchParams({ where: TYPE_FILTER[direction], page: String(page) })
    const response = await connectedHttp(`${INVOICES}?${query}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        'Xero-tenant-id': tenantId,
      },
    })
    if (response.status === 401) {
      const error = new Error('The Xero connection has expired. Connect again.')
      ;(error as Error & { status?: number }).status = 401
      throw error
    }
    if (response.status >= 400) throw new Error('Xero did not return the invoices.')
    const invoices = Array.isArray((response.body as XeroRecord | null)?.Invoices)
      ? ((response.body as XeroRecord).Invoices as XeroRecord[])
      : []
    for (const invoice of invoices) {
      const document = mapXeroInvoice(invoice, records.length + 1)
      if (document) records.push(document)
    }
    if (invoices.length < 100) break
  }
  return records
}

/** A sync adapter around documents already read, so the importer stays synchronous. */
export function xeroLiveAdapter(records: ExternalDocument[]): AccountsAdapter {
  const batch: ExternalBatch<ExternalDocument> = { understood: [], ignored: [], missing: [], records }
  return { provider: 'xero', how: 'api', documents: () => batch }
}

export interface XeroAccess {
  token: string
  tenantId: string
}

/** Xero's own words for a refused write, or a plain fallback. */
function xeroRefusal(body: unknown): string {
  const record = (body && typeof body === 'object' ? body : {}) as XeroRecord
  const elements = Array.isArray(record.Elements) ? (record.Elements as XeroRecord[]) : []
  const messages = elements.flatMap((element) =>
    Array.isArray(element.ValidationErrors) ? (element.ValidationErrors as XeroRecord[]).map((entry) => String(entry.Message || '')) : [],
  )
  const text = messages.filter(Boolean).join(' ') || (typeof record.Message === 'string' ? record.Message : '') || (typeof record.Detail === 'string' ? record.Detail : '')
  return (text || 'Xero refused the record.').slice(0, 300)
}

async function xeroCall(
  access: XeroAccess,
  method: 'GET' | 'PUT' | 'POST',
  path: string,
  options: { body?: unknown; idempotencyKey?: string; modifiedSince?: string } = {},
): Promise<XeroRecord> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${access.token}`,
    Accept: 'application/json',
    'Xero-tenant-id': access.tenantId,
  }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey.slice(0, 128)
  if (options.modifiedSince) headers['If-Modified-Since'] = options.modifiedSince.slice(0, 19)
  let response
  try {
    response = await connectedHttp(`${API}/${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
  } catch {
    throw new ConnectedWriteError('Xero did not answer. It will be tried again.', 'retry')
  }
  if (response.status === 401) throw new ConnectedWriteError('The Xero connection has expired. Connect Xero again.', 'permanent')
  if (response.status === 403) throw new ConnectedWriteError('Xero has not allowed sending. Reconnect Xero to allow it.', 'permanent')
  if (response.status === 429) throw new ConnectedWriteError('Xero is busy. It will be tried again.', 'retry', response.retryAfter)
  if (response.status === 404) throw new ConnectedWriteError('Xero does not have that record.', 'permanent')
  if (response.status >= 500) throw new ConnectedWriteError('Xero is not available. It will be tried again.', 'retry')
  if (response.status >= 400) throw new ConnectedWriteError(xeroRefusal(response.body), 'permanent')
  return (response.body && typeof response.body === 'object' ? response.body : {}) as XeroRecord
}

function first(body: XeroRecord, key: string): XeroRecord {
  const list = Array.isArray(body[key]) ? (body[key] as XeroRecord[]) : []
  const entry = list[0] || {}
  if (entry.HasErrors || (Array.isArray(entry.ValidationErrors) && entry.ValidationErrors.length > 0)) {
    throw new ConnectedWriteError(xeroRefusal({ Elements: [entry] }), 'permanent')
  }
  return entry
}

function invoiceBody(document: OutgoingDocument): XeroRecord {
  return {
    Invoices: [
      {
        Type: document.direction === 'sales' ? 'ACCREC' : 'ACCPAY',
        Contact: { ContactID: document.contactId },
        ...(document.number ? { InvoiceNumber: document.number } : {}),
        ...(document.reference ? { Reference: document.reference.slice(0, 255) } : {}),
        Date: document.date,
        ...(document.dueDate ? { DueDate: document.dueDate } : { DueDate: document.date }),
        CurrencyCode: document.currency || undefined,
        LineAmountTypes: 'Inclusive',
        Status: 'AUTHORISED',
        LineItems: [
          {
            Description: document.description.slice(0, 4000),
            Quantity: 1,
            UnitAmount: document.total,
            ...(document.accountCode ? { AccountCode: document.accountCode } : {}),
            ...(document.taxType ? { TaxType: document.taxType } : {}),
          },
        ],
      },
    ],
  }
}

export function mapXeroDocumentState(raw: XeroRecord): ExternalDocumentState | null {
  const mapped = mapXeroInvoice(raw, 0)
  if (!mapped || (mapped.documentType !== 'sales' && mapped.documentType !== 'purchases')) return null
  const payments = (Array.isArray(raw.Payments) ? (raw.Payments as XeroRecord[]) : []).flatMap((payment) => {
    const id = String(payment.PaymentID || '')
    const amount = Number(payment.Amount)
    if (!id || !(amount > 0)) return []
    return [{ externalId: id, amount, date: xeroDate(payment.Date) || new Date().toISOString().slice(0, 10) }]
  })
  return {
    externalId: mapped.externalId,
    number: mapped.number,
    direction: mapped.documentType,
    state: mapped.state,
    total: mapped.total,
    due: mapped.due,
    payments,
    document: mapped,
  }
}

/** Writing to one organisation's Xero. */
export function xeroWriter(access: XeroAccess): AccountsWriter {
  const create = async (document: OutgoingDocument, key: string) => {
    const created = first(await xeroCall(access, 'PUT', 'Invoices?unitdp=2', { body: invoiceBody(document), idempotencyKey: key }), 'Invoices')
    const externalId = String(created.InvoiceID || '')
    if (!externalId) throw new ConnectedWriteError('Xero did not return the invoice.', 'retry')
    return { externalId, number: String(created.InvoiceNumber || '') }
  }
  return {
    provider: 'xero',
    supports: ['contacts', 'invoices', 'bills', 'payments', 'void', 'changes'],
    async ensureContact(input, key) {
      const name = input.name.trim() || (input.direction === 'sales' ? 'Customer' : 'Supplier')
      const email = input.email?.trim().toLowerCase()
      const search = new URLSearchParams({ searchTerm: email || name, summaryOnly: 'true' })
      const found = await xeroCall(access, 'GET', `Contacts?${search}`)
      const contacts = Array.isArray(found.Contacts) ? (found.Contacts as XeroRecord[]) : []
      const match =
        (email && contacts.find((entry) => String(entry.EmailAddress || '').toLowerCase() === email)) ||
        contacts.find((entry) => String(entry.Name || '').trim().toLowerCase() === name.toLowerCase())
      if (match?.ContactID) return { externalId: String(match.ContactID), name: String(match.Name || name), email }
      const made = first(
        await xeroCall(access, 'PUT', 'Contacts', { body: { Contacts: [{ Name: name, ...(email ? { EmailAddress: email } : {}) }] }, idempotencyKey: key }),
        'Contacts',
      )
      if (!made.ContactID) throw new ConnectedWriteError('Xero did not return the contact.', 'retry')
      return { externalId: String(made.ContactID), name, email }
    },
    createInvoice: (document, key) => create({ ...document, direction: 'sales' }, key),
    createBill: (document, key) => create({ ...document, direction: 'purchases' }, key),
    async recordPayment(payment, key) {
      const body = {
        Payments: [
          {
            Invoice: { InvoiceID: payment.documentId },
            Account: { Code: payment.accountCode },
            Amount: payment.amount,
            Date: payment.date,
            ...(payment.reference ? { Reference: payment.reference.slice(0, 255) } : {}),
          },
        ],
      }
      const made = first(await xeroCall(access, 'PUT', 'Payments', { body, idempotencyKey: key }), 'Payments')
      if (!made.PaymentID) throw new ConnectedWriteError('Xero did not return the payment.', 'retry')
      return { externalId: String(made.PaymentID) }
    },
    async void(documentId, key) {
      first(
        await xeroCall(access, 'POST', `Invoices/${encodeURIComponent(documentId)}`, {
          body: { Invoices: [{ InvoiceID: documentId, Status: 'VOIDED' }] },
          idempotencyKey: key,
        }),
        'Invoices',
      )
    },
    async changedSince(since, ids) {
      const states: ExternalDocumentState[] = []
      for (let page = 1; page <= 20; page++) {
        const query = new URLSearchParams({ page: String(page) })
        if (ids?.length) query.set('IDs', ids.join(','))
        const body = await xeroCall(access, 'GET', `Invoices?${query}`, { modifiedSince: ids?.length ? undefined : since })
        const invoices = Array.isArray(body.Invoices) ? (body.Invoices as XeroRecord[]) : []
        for (const invoice of invoices) {
          const state = mapXeroDocumentState(invoice)
          if (state) states.push(state)
        }
        if (invoices.length < 100) break
      }
      return states
    },
  }
}

/** Xero signs each webhook body with the webhook key: base64 HMAC-SHA256 in `x-xero-signature`. */
export function verifyXeroSignature(rawBody: Buffer, signature: string | undefined, webhookKey: string): boolean {
  if (!signature || !webhookKey) return false
  const expected = createHmac('sha256', webhookKey).update(rawBody).digest('base64')
  const a = Buffer.from(expected)
  const b = Buffer.from(signature)
  return a.length === b.length && timingSafeEqual(a, b)
}
