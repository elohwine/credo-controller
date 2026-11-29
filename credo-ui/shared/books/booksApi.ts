/**
 * The organisation's books for both apps: bank statements and matching, the chart of accounts,
 * month locks, opening balances, statements and VAT. Mirrors `BankController`, `LedgerController`
 * and `ReportingController`; the words people read live in the shared books screens.
 */

import type { AccountsImportKind, OldSystemImportPreview, OldSystemImportResult } from '../../../src/config/accountsImport'
import type { CapabilityRoute, ConnectedCapability, ConnectedProvider } from '../../../src/config/connectedCapabilities'

export class BooksApiError extends Error {
  constructor(message: string, public status: number) {
    super(message)
  }
}

export type LedgerAccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense'

export interface LedgerAccount {
  id: string
  code: string
  name: string
  type: LedgerAccountType
  systemKey?: string
  reportGroup?: string
  active: boolean
}

export interface TrialBalance {
  currency: string
  rows: Array<{ accountId: string; code: string; name: string; type: LedgerAccountType; debit: number; credit: number; balance: number }>
  totalDebit: number
  totalCredit: number
}

export interface PeriodView {
  period: string
  status: 'open' | 'locked'
  lockedBy?: string
  lockedAt?: string
}

export interface OpeningBalancePreview {
  asOf: string
  rows: Array<{ line: number; account: string; code?: string; accountId?: string; debit: number; credit: number; problem?: string }>
  totalDebit: number
  totalCredit: number
  difference: number
  ready: boolean
}

export interface BankAccountView {
  id: string
  name: string
  sortCode?: string
  accountLast4?: string
  currency: string
  ledgerCode: string
  lines: number
  matched: number
  unmatched: number
  reconciledTo?: string
  statementBalance?: number
  booksBalance: number
}

export interface StatementLineView {
  id: string
  bankAccountId: string
  date: string
  description: string
  reference?: string
  amount: number
  balance?: number
  status: 'unmatched' | 'matched'
  match?: { type: 'allocation' | 'journal'; targetId: string; journalId?: string; label: string; matchedAt: string }
}

export interface MatchSuggestion {
  targetId: string
  label: string
  date: string
  amount: number
  why: string
}

export interface StatementPreview {
  rows: Array<{ line: number; date?: string; description: string; reference?: string; amount?: number; balance?: number; duplicate?: boolean; problem?: string }>
  newLines: number
  duplicates: number
  problems: number
  columns: Record<string, string[]>
}

export type LineJournalKind = 'bank_charges' | 'interest' | 'transfer' | 'other'

export interface StatementLine {
  section: string
  code: string
  name: string
  amount: number
}

export interface IncomeStatement {
  statementId: string
  organizationName: string
  periodStart: string
  periodEnd: string
  revenue: number
  costOfGoodsSold: number
  grossProfit: number
  operatingExpenses: number
  operatingIncome: number
  otherIncome: number
  netIncome: number
  lines: StatementLine[]
  currency: string
}

export interface BalanceSheet {
  statementId: string
  organizationName: string
  asOfDate: string
  currentAssets: number
  nonCurrentAssets: number
  totalAssets: number
  currentLiabilities: number
  nonCurrentLiabilities: number
  totalLiabilities: number
  totalEquity: number
  lines: StatementLine[]
  currency: string
}

export interface CashFlowStatement {
  statementId: string
  organizationName: string
  periodStart: string
  periodEnd: string
  cashFromOperations: number
  cashFromInvesting: number
  capitalExpenditures: number
  assetSales: number
  cashFromFinancing: number
  debtProceeds: number
  debtRepayments: number
  dividendsPaid: number
  netCashFlow: number
  beginningCash: number
  endingCash: number
  currency: string
}

export interface XeroLinkStatus {
  provider: 'xero'
  configured: boolean
  status: string | null
  organisationName: string | null
  /** False on a connection made before sending existed: connect again. */
  canSend?: boolean
}

export interface XeroSendingSettings {
  salesAccount?: string
  purchaseAccount?: string
  salesTaxType?: string
  purchaseTaxType?: string
  paymentAccount?: string
  sendFrom?: string
}

export interface XeroSending {
  on: boolean
  connected: boolean
  reconnectNeeded: boolean
  settings: XeroSendingSettings
  sent: number
  waiting: number
  failed: number
  failedItems: Array<{ id: string; what: string; description: string; error?: string; at: string }>
  lastChecked?: string
}

export interface XeroRecordStatus {
  obligationId: string
  provider: string
  number?: string
  state: string
  error?: string
}

export interface VatReturn {
  periodStart: string
  periodEnd: string
  box1: number
  box2: number
  box3: number
  box4: number
  box5: number
  box6: number
  box7: number
  box8: number
  box9: number
  currency: string
}

export function booksApi(backend: string, token: string | null | undefined) {
  const url = (path: string) => `${backend.replace(/\/$/, '')}${path}`
  const call = async <T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> => {
    if (!token) throw new BooksApiError('Sign in to the organisation first.', 401)
    const response = await fetch(url(path), {
      method: init?.method || 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new BooksApiError(String(data?.message || data?.error || 'Something went wrong. Try again.'), response.status)
    }
    return data as T
  }
  const text = async (path: string): Promise<string> => {
    if (!token) throw new BooksApiError('Sign in to the organisation first.', 401)
    const response = await fetch(url(path), { headers: { Authorization: `Bearer ${token}` } })
    if (!response.ok) {
      const data = await response.json().catch(() => ({}))
      throw new BooksApiError(String(data?.message || 'The file could not be made. Try again.'), response.status)
    }
    return response.text()
  }
  const query = (params: Record<string, string | number | undefined>) => {
    const search = new URLSearchParams()
    Object.entries(params).forEach(([key, value]) => value !== undefined && value !== '' && search.set(key, String(value)))
    const out = search.toString()
    return out ? `?${out}` : ''
  }
  const bank = '/api/finance/bank'
  const ledger = '/api/finance/ledger'
  const id = encodeURIComponent
  return {
    bankAccounts: () => call<{ accounts: BankAccountView[] }>(`${bank}/accounts`).then((d) => d.accounts),
    addBankAccount: (input: { name: string; sortCode?: string; accountNumber?: string }) =>
      call<BankAccountView>(`${bank}/accounts`, { method: 'POST', body: input }),
    previewStatement: (accountId: string, content: string) =>
      call<StatementPreview>(`${bank}/accounts/${id(accountId)}/statements/preview`, { method: 'POST', body: { content } }),
    importStatement: (accountId: string, content: string) =>
      call<{ added: number; duplicates: number; skipped: number }>(`${bank}/accounts/${id(accountId)}/statements`, {
        method: 'POST',
        body: { content },
      }),
    statementLines: (accountId: string, status?: 'unmatched' | 'matched') =>
      call<{ items: StatementLineView[]; total: number }>(`${bank}/accounts/${id(accountId)}/lines${query({ status, limit: 500 })}`),
    suggestions: (lineId: string) =>
      call<{ suggestions: MatchSuggestion[] }>(`${bank}/lines/${id(lineId)}/suggestions`).then((d) => d.suggestions),
    matchLine: (lineId: string, allocationId: string) =>
      call<StatementLineView>(`${bank}/lines/${id(lineId)}/match`, { method: 'POST', body: { allocationId } }),
    postLine: (lineId: string, input: { kind: LineJournalKind; accountId?: string; toBankAccountId?: string; memo?: string }) =>
      call<StatementLineView>(`${bank}/lines/${id(lineId)}/journal`, { method: 'POST', body: input }),
    unmatchLine: (lineId: string) => call<StatementLineView>(`${bank}/lines/${id(lineId)}/match`, { method: 'DELETE' }),

    accounts: () => call<{ accounts: LedgerAccount[] }>(`${ledger}/accounts`).then((d) => d.accounts),
    addAccount: (input: { code: string; name: string; type: LedgerAccountType }) =>
      call<LedgerAccount>(`${ledger}/accounts`, { method: 'POST', body: input }),
    trialBalance: (to?: string) => call<TrialBalance>(`${ledger}/trial-balance${query({ to })}`),
    periods: () => call<{ lockedThrough?: string; periods: PeriodView[] }>(`${ledger}/periods`),
    lockPeriod: (period: string) => call<PeriodView>(`${ledger}/periods/${id(period)}/lock`, { method: 'POST' }),
    unlockPeriod: (period: string) => call<PeriodView>(`${ledger}/periods/${id(period)}/unlock`, { method: 'POST' }),
    previewOpening: (content: string, asOf: string) =>
      call<OpeningBalancePreview>(`${ledger}/opening-balances/preview`, { method: 'POST', body: { content, asOf } }),
    importOpening: (content: string, asOf: string) =>
      call<{ journalId: string }>(`${ledger}/opening-balances`, { method: 'POST', body: { content, asOf } }),
    previewImport: (kind: AccountsImportKind, content: string, asOf?: string) =>
      call<OldSystemImportPreview<AccountsImportKind>>(`${ledger}/imports/preview`, { method: 'POST', body: { kind, content, asOf: asOf || undefined } }),
    runImport: (kind: AccountsImportKind, content: string, asOf?: string) =>
      call<OldSystemImportResult<AccountsImportKind>>(`${ledger}/imports`, { method: 'POST', body: { kind, content, asOf: asOf || undefined } }),
    /** Who keeps each money job, and the live Xero link. The status never includes a token. */
    connected: () => call<{ routes: CapabilityRoute[] }>(`${ledger}/connected`).then((data) => data.routes),
    setConnected: (capability: ConnectedCapability, provider: ConnectedProvider) =>
      call<CapabilityRoute>(`${ledger}/connected/${encodeURIComponent(capability)}`, { method: 'PUT', body: { provider } }),
    xeroStatus: () => call<XeroLinkStatus>('/api/connections/xero'),
    startXero: () => call<{ url: string }>('/api/connections/xero/start', { method: 'POST' }),
    disconnectXero: () => call<{ disconnected: true }>('/api/connections/xero', { method: 'DELETE' }),
    previewXero: (kind: AccountsImportKind) =>
      call<OldSystemImportPreview<AccountsImportKind>>('/api/connections/xero/import', { method: 'POST', body: { kind, preview: true } }),
    runXero: (kind: AccountsImportKind) =>
      call<OldSystemImportResult<AccountsImportKind>>('/api/connections/xero/import', { method: 'POST', body: { kind } }),
    xeroSending: () => call<XeroSending>('/api/connections/xero/sending'),
    setXeroSending: (input: XeroSendingSettings & { on?: boolean }) =>
      call<XeroSending>('/api/connections/xero/sending', { method: 'PUT', body: input }),
    retryXeroSend: (itemId: string) =>
      call<{ id: string; status: string }>(`/api/connections/xero/sending/${encodeURIComponent(itemId)}/retry`, { method: 'POST' }),
    xeroRecords: (obligationIds: string[]) =>
      call<{ records: XeroRecordStatus[] }>(`/api/connections/xero/records${query({ obligationIds: obligationIds.join(',') })}`).then((data) => data.records),

    incomeStatement: (startDate: string, endDate: string) =>
      call<IncomeStatement>(`/api/finance/income-statement${query({ startDate, endDate })}`),
    balanceSheet: (asOfDate: string) => call<BalanceSheet>(`/api/finance/balance-sheet${query({ asOfDate })}`),
    cashFlow: (startDate: string, endDate: string) =>
      call<CashFlowStatement>(`/api/finance/cash-flow${query({ startDate, endDate })}`),
    vatReturn: (startDate: string, endDate: string) =>
      call<VatReturn>(`/api/finance/vat-return${query({ startDate, endDate })}`),

    /** CSV text for the accountant: journals, trial balance, VAT return or VAT lines. */
    csv: (kind: 'journals' | 'trial-balance' | 'vat-return' | 'vat-transactions', range: { from?: string; to?: string }) => {
      if (kind === 'journals') return text(`${ledger}/journals${query({ from: range.from, to: range.to, format: 'csv' })}`)
      if (kind === 'trial-balance') return text(`${ledger}/trial-balance${query({ from: range.from, to: range.to, format: 'csv' })}`)
      if (kind === 'vat-return')
        return text(`/api/finance/vat-return${query({ startDate: range.from, endDate: range.to, format: 'csv' })}`)
      return text(`/api/finance/vat-transactions${query({ startDate: range.from, endDate: range.to })}`)
    },
  }
}

export type BooksApi = ReturnType<typeof booksApi>

/** "£1,234.50" in the organisation's currency, negatives as "−£12.00". */
export function money(amount: number | undefined, currency = 'GBP'): string {
  const value = Number(amount || 0)
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(value)
  } catch {
    return `${currency} ${value.toFixed(2)}`
  }
}

/** "3 Nov 2026" from "2026-11-03". */
export function bookDate(date?: string): string {
  if (!date) return ''
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/** "November 2026" from "2026-11". */
export function monthName(period: string): string {
  const d = new Date(`${period}-01T00:00:00Z`)
  return Number.isNaN(d.getTime()) ? period : d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}
