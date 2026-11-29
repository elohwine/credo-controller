/* eslint-disable @typescript-eslint/explicit-member-accessibility */
import { randomUUID } from 'crypto'

import { StatusException } from '../errors'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { getTenantById } from '../persistence/TenantRepository'
import { csvMoney, toCsv } from '../utils/csv'
import { rootLogger } from '../utils/pinoLogger'

import { credentialIssuanceService } from './CredentialIssuanceService'
import { ledgerService, type LedgerAccount, type TrialBalanceRow } from './LedgerService'

const logger = rootLogger.child({ module: 'ReportingService' })

/** One account on a statement, signed the way the statement reads it (income and liabilities positive). */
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
  otherExpenses: number
  expenses: number
  netIncome: number
  breakdown: {
    sales: number
    payroll: number
    operations: number
  }
  lines: StatementLine[]
  currency: string
  generatedAt: string
}

export interface BalanceSheet {
  statementId: string
  organizationName: string
  asOfDate: string
  // Assets
  currentAssets: number
  cash: number
  accountsReceivable: number
  inventory: number
  nonCurrentAssets: number
  propertyPlantEquipment: number
  totalAssets: number
  // Liabilities
  currentLiabilities: number
  accountsPayable: number
  shortTermDebt: number
  nonCurrentLiabilities: number
  longTermDebt: number
  totalLiabilities: number
  // Equity
  shareCapital: number
  retainedEarnings: number
  totalEquity: number
  lines: StatementLine[]
  currency: string
  generatedAt: string
}

export interface CashFlowStatement {
  statementId: string
  organizationName: string
  periodStart: string
  periodEnd: string
  // Operating Activities
  cashFromOperations: number
  netIncome: number
  depreciation: number
  changesInWorkingCapital: number
  // Investing Activities
  cashFromInvesting: number
  capitalExpenditures: number
  assetSales: number
  // Financing Activities
  cashFromFinancing: number
  debtProceeds: number
  debtRepayments: number
  dividendsPaid: number
  // Summary
  netCashFlow: number
  beginningCash: number
  endingCash: number
  currency: string
  generatedAt: string
}

/** The nine boxes of a UK VAT return, worked out from the books. Boxes 6 to 9 are whole pounds. */
export interface VatReturn {
  organizationName: string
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
  generatedAt: string
}

const round = (n: number) => Math.round(n * 100) / 100
const sum = (rows: Array<{ amount: number }>) => round(rows.reduce((total, row) => total + row.amount, 0))
const DATE = /^\d{4}-\d{2}-\d{2}$/

function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

function day(value: string): string {
  const text = String(value || '').slice(0, 10)
  if (!DATE.test(text)) throw new StatusException('Choose a start and end date.', 400)
  return text
}

/**
 * Profit and loss, balance sheet, cash flow and VAT, all read from the ledger, so every figure
 * traces to a journal line. The statement shapes and offers are the ones the portal already uses.
 */
export class ReportingService {
  private organizationName(tenantId: string): string {
    try {
      return getTenantById(tenantId)?.label || ''
    } catch {
      return ''
    }
  }

  private cashAccountIds(tenantId: string, accounts: LedgerAccount[]): Set<string> {
    const ids = new Set(accounts.filter((a) => a.systemKey === 'bank').map((a) => a.id))
    try {
      const rows = DatabaseManager.getDatabase()
        .prepare(`SELECT ledger_account_id FROM bank_accounts WHERE tenant_id = ?`)
        .all(tenantId) as Array<{ ledger_account_id: string }>
      rows.forEach((row) => ids.add(row.ledger_account_id))
    } catch {
      // no bank accounts table yet: the chart's bank account is the only cash
    }
    return ids
  }

  private profitLines(rows: TrialBalanceRow[], accounts: LedgerAccount[]) {
    const key = new Map(accounts.map((a) => [a.id, a.systemKey]))
    const line = (section: string, row: TrialBalanceRow, sign: number): StatementLine => ({
      section,
      code: row.code,
      name: row.name,
      amount: round(row.balance * sign),
    })
    const income = rows.filter((r) => r.type === 'income')
    const expense = rows.filter((r) => r.type === 'expense')
    const otherIncomeKeys = new Set(['interest_income', 'other_income'])
    const revenue = income.filter((r) => !otherIncomeKeys.has(String(key.get(r.accountId)))).map((r) => line('Sales', r, -1))
    const otherIncome = income.filter((r) => otherIncomeKeys.has(String(key.get(r.accountId)))).map((r) => line('Other income', r, -1))
    const costOfSales = expense.filter((r) => r.reportGroup === 'cost_of_sales').map((r) => line('Cost of sales', r, 1))
    const overheads = expense.filter((r) => r.reportGroup !== 'cost_of_sales').map((r) => line('Overheads', r, 1))
    const payroll = expense.filter((r) => key.get(r.accountId) === 'wages').map((r) => line('Overheads', r, 1))
    return { revenue, otherIncome, costOfSales, overheads, payroll }
  }

  async generateIncomeStatement(tenantId: string, startDate: string, endDate: string): Promise<IncomeStatement> {
    const from = day(startDate)
    const to = day(endDate)
    const accounts = ledgerService.listAccounts(tenantId)
    const tb = ledgerService.trialBalance(tenantId, { from, to })
    const parts = this.profitLines(tb.rows, accounts)
    const revenue = sum(parts.revenue)
    const costOfGoodsSold = sum(parts.costOfSales)
    const operatingExpenses = sum(parts.overheads)
    const otherIncome = sum(parts.otherIncome)
    const grossProfit = round(revenue - costOfGoodsSold)
    const operatingIncome = round(grossProfit - operatingExpenses)
    const payroll = sum(parts.payroll)
    return {
      statementId: `IS-${from.slice(0, 7)}-${randomUUID().slice(0, 8)}`,
      organizationName: this.organizationName(tenantId),
      periodStart: from,
      periodEnd: to,
      revenue,
      costOfGoodsSold,
      grossProfit,
      operatingExpenses,
      operatingIncome,
      otherIncome,
      otherExpenses: 0,
      expenses: round(costOfGoodsSold + operatingExpenses),
      netIncome: round(operatingIncome + otherIncome),
      breakdown: { sales: revenue, payroll, operations: round(operatingExpenses - payroll) },
      lines: [...parts.revenue, ...parts.costOfSales, ...parts.overheads, ...parts.otherIncome],
      currency: tb.currency,
      generatedAt: new Date().toISOString(),
    }
  }

  async generateBalanceSheet(tenantId: string, asOfDate: string): Promise<BalanceSheet> {
    const asOf = day(asOfDate)
    const accounts = ledgerService.listAccounts(tenantId)
    const key = new Map(accounts.map((a) => [a.id, a.systemKey]))
    const cashIds = this.cashAccountIds(tenantId, accounts)
    const tb = ledgerService.trialBalance(tenantId, { to: asOf })
    const line = (section: string, row: TrialBalanceRow, sign: number): StatementLine => ({
      section,
      code: row.code,
      name: row.name,
      amount: round(row.balance * sign),
    })
    const assets = tb.rows.filter((r) => r.type === 'asset')
    const fixed = assets.filter((r) => r.reportGroup === 'fixed_asset').map((r) => line('Fixed assets', r, 1))
    const current = assets.filter((r) => r.reportGroup !== 'fixed_asset').map((r) => line('Current assets', r, 1))
    const liabilities = tb.rows.filter((r) => r.type === 'liability')
    const longTerm = liabilities.filter((r) => r.reportGroup === 'long_term_liability').map((r) => line('Long-term liabilities', r, -1))
    const shortTerm = liabilities.filter((r) => r.reportGroup !== 'long_term_liability').map((r) => line('Current liabilities', r, -1))
    const equity = tb.rows.filter((r) => r.type === 'equity')
    const capital = equity.filter((r) => key.get(r.accountId) === 'capital')
    const profitToDate = round(
      -tb.rows.filter((r) => r.type === 'income' || r.type === 'expense').reduce((total, r) => total + r.balance, 0),
    )
    const equityLines = [
      ...equity.map((r) => line('Equity', r, -1)),
      ...(profitToDate ? [{ section: 'Equity', code: '', name: 'Profit to date', amount: profitToDate }] : []),
    ]
    const amountOf = (keyName: string) =>
      round(-liabilities.filter((r) => key.get(r.accountId) === keyName).reduce((total, r) => total + r.balance, 0))
    const cash = round(assets.filter((r) => cashIds.has(r.accountId)).reduce((total, r) => total + r.balance, 0))
    const accountsReceivable = round(assets.filter((r) => key.get(r.accountId) === 'debtors').reduce((total, r) => total + r.balance, 0))
    const currentAssets = sum(current)
    const nonCurrentAssets = sum(fixed)
    const currentLiabilities = sum(shortTerm)
    const nonCurrentLiabilities = sum(longTerm)
    const shareCapital = round(-capital.reduce((total, r) => total + r.balance, 0))
    const totalEquity = sum(equityLines)
    return {
      statementId: `BS-${asOf.slice(0, 7)}-${randomUUID().slice(0, 8)}`,
      organizationName: this.organizationName(tenantId),
      asOfDate: asOf,
      currentAssets,
      cash,
      accountsReceivable,
      inventory: 0,
      nonCurrentAssets,
      propertyPlantEquipment: nonCurrentAssets,
      totalAssets: round(currentAssets + nonCurrentAssets),
      currentLiabilities,
      accountsPayable: amountOf('creditors'),
      shortTermDebt: 0,
      nonCurrentLiabilities,
      longTermDebt: nonCurrentLiabilities,
      totalLiabilities: round(currentLiabilities + nonCurrentLiabilities),
      shareCapital,
      retainedEarnings: round(totalEquity - shareCapital),
      totalEquity,
      lines: [...current, ...fixed, ...shortTerm, ...longTerm, ...equityLines],
      currency: tb.currency,
      generatedAt: new Date().toISOString(),
    }
  }

  /**
   * Money through the bank in the period, sorted by what was on the other side of each journal:
   * fixed assets are investing, loans and capital are financing, everything else is operating.
   */
  async generateCashFlowStatement(tenantId: string, startDate: string, endDate: string): Promise<CashFlowStatement> {
    const from = day(startDate)
    const to = day(endDate)
    const accounts = ledgerService.listAccounts(tenantId)
    const byId = new Map(accounts.map((a) => [a.id, a]))
    const cashIds = this.cashAccountIds(tenantId, accounts)
    const income = await this.generateIncomeStatement(tenantId, from, to)
    const cashBalance = (asOf?: string) => {
      if (!asOf) return 0
      const tb = ledgerService.trialBalance(tenantId, { to: asOf })
      return round(tb.rows.filter((r) => cashIds.has(r.accountId)).reduce((total, r) => total + r.balance, 0))
    }
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT l.journal_id, l.account_id, l.debit_minor, l.credit_minor
         FROM ledger_lines l JOIN ledger_journals j ON j.id = l.journal_id
         WHERE j.tenant_id = ? AND j.journal_date >= ? AND j.journal_date <= ?`,
      )
      .all(tenantId, from, to) as Array<{ journal_id: string; account_id: string; debit_minor: number; credit_minor: number }>
    const journals = new Map<string, typeof rows>()
    rows.forEach((row) => journals.set(row.journal_id, [...(journals.get(row.journal_id) || []), row]))
    let operating = 0
    let capex = 0
    let assetSales = 0
    let debtIn = 0
    let debtOut = 0
    let equityFlow = 0
    for (const lines of journals.values()) {
      const cashMinor = lines.filter((l) => cashIds.has(l.account_id)).reduce((t, l) => t + l.debit_minor - l.credit_minor, 0)
      if (!cashMinor) continue
      const contra = lines
        .filter((l) => !cashIds.has(l.account_id))
        .sort((a, b) => Math.abs(b.debit_minor - b.credit_minor) - Math.abs(a.debit_minor - a.credit_minor))[0]
      const account = contra ? byId.get(contra.account_id) : undefined
      const amount = cashMinor / 100
      if (account?.reportGroup === 'fixed_asset') {
        if (amount < 0) capex += -amount
        else assetSales += amount
      } else if (account?.reportGroup === 'long_term_liability') {
        if (amount > 0) debtIn += amount
        else debtOut += -amount
      } else if (account?.type === 'equity' && account.systemKey !== 'opening_balances') {
        equityFlow += amount
      } else {
        operating += amount
      }
    }
    const cashFromOperations = round(operating)
    const cashFromInvesting = round(assetSales - capex)
    const dividendsPaid = round(equityFlow < 0 ? -equityFlow : 0)
    const cashFromFinancing = round(debtIn - debtOut + equityFlow)
    const beginningCash = cashBalance(dayBefore(from))
    const endingCash = cashBalance(to)
    return {
      statementId: `CF-${from.slice(0, 7)}-${randomUUID().slice(0, 8)}`,
      organizationName: income.organizationName,
      periodStart: from,
      periodEnd: to,
      cashFromOperations,
      netIncome: income.netIncome,
      depreciation: 0,
      changesInWorkingCapital: round(cashFromOperations - income.netIncome),
      cashFromInvesting,
      capitalExpenditures: round(capex),
      assetSales: round(assetSales),
      cashFromFinancing,
      debtProceeds: round(debtIn),
      debtRepayments: round(debtOut),
      dividendsPaid,
      netCashFlow: round(endingCash - beginningCash),
      beginningCash,
      endingCash,
      currency: income.currency,
      generatedAt: new Date().toISOString(),
    }
  }

  /**
   * The VAT return figures for a period. VAT on sales and purchases comes from the VAT accounts;
   * box 6 is sales before VAT, box 7 is costs before VAT without wages. Nothing is sent to HMRC.
   */
  vatReturn(tenantId: string, startDate: string, endDate: string): VatReturn {
    const from = day(startDate)
    const to = day(endDate)
    const accounts = ledgerService.listAccounts(tenantId)
    const key = new Map(accounts.map((a) => [a.id, a.systemKey]))
    const tb = ledgerService.trialBalance(tenantId, { from, to })
    const total = (filter: (r: TrialBalanceRow) => boolean) => tb.rows.filter(filter).reduce((t, r) => t + r.balance, 0)
    const box1 = round(-total((r) => key.get(r.accountId) === 'vat_output'))
    const box4 = round(total((r) => key.get(r.accountId) === 'vat_input'))
    const noVatSales = new Set(['interest_income'])
    const noVatCosts = new Set(['wages', 'bank_charges'])
    const box6 = Math.floor(-total((r) => r.type === 'income' && !noVatSales.has(String(key.get(r.accountId)))))
    const box7 = Math.floor(
      total((r) => (r.type === 'expense' || r.reportGroup === 'fixed_asset') && !noVatCosts.has(String(key.get(r.accountId)))),
    )
    return {
      organizationName: this.organizationName(tenantId),
      periodStart: from,
      periodEnd: to,
      box1,
      box2: 0,
      box3: box1,
      box4,
      box5: round(box1 - box4),
      box6,
      box7,
      box8: 0,
      box9: 0,
      currency: tb.currency,
      generatedAt: new Date().toISOString(),
    }
  }

  vatReturnCsv(tenantId: string, startDate: string, endDate: string): string {
    const vat = this.vatReturn(tenantId, startDate, endDate)
    return toCsv(
      ['Box', 'What it is', 'Amount'],
      [
        [1, 'VAT due on sales', csvMoney(vat.box1)],
        [2, 'VAT due on goods from the EU (Northern Ireland only)', csvMoney(vat.box2)],
        [3, 'Total VAT due', csvMoney(vat.box3)],
        [4, 'VAT reclaimed on purchases', csvMoney(vat.box4)],
        [5, vat.box5 >= 0 ? 'VAT to pay' : 'VAT to reclaim', csvMoney(Math.abs(vat.box5))],
        [6, 'Sales before VAT', vat.box6],
        [7, 'Purchases before VAT', vat.box7],
        [8, 'Goods sent to the EU (Northern Ireland only)', vat.box8],
        [9, 'Goods from the EU (Northern Ireland only)', vat.box9],
      ],
    )
  }

  /** Every journal line that carries a VAT code or sits on a VAT account, for the accountant to check. */
  vatTransactionsCsv(tenantId: string, startDate: string, endDate: string): string {
    const from = day(startDate)
    const to = day(endDate)
    ledgerService.seedChart(tenantId)
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT j.journal_date, j.id, j.memo, j.source_type, a.code, a.name, l.debit_minor, l.credit_minor, l.vat_code, l.description
         FROM ledger_lines l
         JOIN ledger_journals j ON j.id = l.journal_id
         JOIN ledger_accounts a ON a.id = l.account_id
         WHERE j.tenant_id = ? AND j.journal_date >= ? AND j.journal_date <= ?
           AND (l.vat_code IS NOT NULL OR a.system_key IN ('vat_output', 'vat_input'))
         ORDER BY j.journal_date, j.created_at`,
      )
      .all(tenantId, from, to) as Array<Record<string, any>>
    return toCsv(
      ['Date', 'Journal', 'Narration', 'Source', 'Account code', 'Account', 'Description', 'Debit', 'Credit', 'VAT'],
      rows.map((row) => [
        row.journal_date,
        String(row.id).slice(0, 8),
        row.memo || '',
        row.source_type,
        row.code,
        row.name,
        row.description || '',
        row.debit_minor ? csvMoney(row.debit_minor / 100) : '',
        row.credit_minor ? csvMoney(row.credit_minor / 100) : '',
        row.vat_code || '',
      ]),
    )
  }

  private async offer(tenantId: string, credentialType: string, statement: { statementId: string; lines?: StatementLine[] }) {
    const { lines: _lines, ...claims } = statement
    const result = await credentialIssuanceService.createOffer({ tenantId, credentialType, claims })
    logger.info({ tenantId, statementId: statement.statementId }, `Created ${credentialType} offer`)
    return result.credential_offer_uri
  }

  /** A statement the accountant or bank can keep in their wallet. */
  async createIncomeStatementOffer(tenantId: string, startDate: string, endDate: string): Promise<string> {
    return this.offer(tenantId, 'IncomeStatementVC', await this.generateIncomeStatement(tenantId, startDate, endDate))
  }

  async createBalanceSheetOffer(tenantId: string, asOfDate: string): Promise<string> {
    return this.offer(tenantId, 'BalanceSheetVC', await this.generateBalanceSheet(tenantId, asOfDate))
  }

  async createCashFlowOffer(tenantId: string, startDate: string, endDate: string): Promise<string> {
    return this.offer(tenantId, 'CashFlowVC', await this.generateCashFlowStatement(tenantId, startDate, endDate))
  }
}

export const reportingService = new ReportingService()
