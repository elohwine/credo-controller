import 'reflect-metadata'
import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { ledgerService, type JournalLineInput } from '../LedgerService'
import { ReportingService } from '../ReportingService'

const ORG = 'org-sgk'

function post(date: string, sourceId: string, lines: JournalLineInput[]) {
  ledgerService.postJournal({ tenantId: ORG, date, sourceType: 'test', sourceId, lines })
}

describe('ReportingService', () => {
  let reports: ReportingService

  beforeEach(() => {
    const db = new Database(':memory:')
    db.exec(readFileSync(join(process.cwd(), 'migrations/166_ledger.sql'), 'utf-8'))
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db as any)
    reports = new ReportingService()
    post('2026-09-30', 'opening', [
      { accountKey: 'bank', debit: 1000 },
      { accountKey: 'capital', credit: 1000 },
    ])
    post('2026-10-05', 'bill', [
      { accountKey: 'debtors', debit: 1200 },
      { accountKey: 'sales', credit: 1000, vatCode: 'STD' },
      { accountKey: 'vat_output', credit: 200, vatCode: 'STD' },
    ])
    post('2026-10-10', 'paid', [
      { accountKey: 'bank', debit: 1200 },
      { accountKey: 'debtors', credit: 1200 },
    ])
    post('2026-10-12', 'materials', [
      { accountKey: 'materials', debit: 300, vatCode: 'STD' },
      { accountKey: 'vat_input', debit: 60, vatCode: 'STD' },
      { accountKey: 'bank', credit: 360 },
    ])
    post('2026-10-20', 'wages', [
      { accountKey: 'wages', debit: 400 },
      { accountKey: 'bank', credit: 400 },
    ])
    post('2026-10-25', 'van', [
      { accountKey: 'equipment', debit: 500 },
      { accountKey: 'bank', credit: 500 },
    ])
  })

  afterEach(() => jest.restoreAllMocks())

  it('works out profit from the books, not estimates', async () => {
    const pl = await reports.generateIncomeStatement(ORG, '2026-10-01', '2026-10-31')
    expect(pl).toMatchObject({
      revenue: 1000,
      costOfGoodsSold: 300,
      grossProfit: 700,
      operatingExpenses: 400,
      netIncome: 300,
      breakdown: { sales: 1000, payroll: 400, operations: 0 },
      currency: 'GBP',
    })
    expect(pl.lines.map((l) => l.code)).toEqual(['200', '300', '477'])
  })

  it('balances the balance sheet', async () => {
    const bs = await reports.generateBalanceSheet(ORG, '2026-10-31')
    expect(bs.cash).toBe(940)
    expect(bs.accountsReceivable).toBe(0)
    expect(bs.propertyPlantEquipment).toBe(500)
    expect(bs.shareCapital).toBe(1000)
    expect(bs.retainedEarnings).toBe(300)
    expect(bs.totalAssets).toBe(round(bs.totalLiabilities + bs.totalEquity))
  })

  it('splits cash by what it was for and ties to the bank balance', async () => {
    const cf = await reports.generateCashFlowStatement(ORG, '2026-10-01', '2026-10-31')
    expect(cf).toMatchObject({
      beginningCash: 1000,
      endingCash: 940,
      cashFromOperations: 440,
      cashFromInvesting: -500,
      capitalExpenditures: 500,
      cashFromFinancing: 0,
      netCashFlow: -60,
    })
  })

  it('fills the VAT return boxes', () => {
    const vat = reports.vatReturn(ORG, '2026-10-01', '2026-12-31')
    expect(vat).toMatchObject({ box1: 200, box3: 200, box4: 60, box5: 140, box6: 1000, box7: 800 })
    const csv = reports.vatReturnCsv(ORG, '2026-10-01', '2026-12-31')
    expect(csv).toContain('VAT to pay')
    expect(reports.vatTransactionsCsv(ORG, '2026-10-01', '2026-12-31').split('\r\n').filter(Boolean)).toHaveLength(5)
  })
})

function round(n: number) {
  return Math.round(n * 100) / 100
}
