import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import { countWorkingDays } from '../../config/leave'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { LeaveService } from '../LeaveService'

const ORG = 'org-sgk'
const migration = (file: string) => readFileSync(join(process.cwd(), 'migrations', file), 'utf-8')

describe('LeaveService', () => {
  let db: Database.Database
  let leave: LeaveService

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(migration('009_create_payroll.sql'))
    db.exec(migration('153_employee_staff_link.sql'))
    db.exec(migration('168_employment_profile.sql'))
    db.exec(migration('169_leave_balances.sql'))
    db.exec(`
      CREATE TABLE organizations (id TEXT, tenant_id TEXT);
      CREATE TABLE people (id TEXT, subject_ref TEXT);
      CREATE TABLE requests (id TEXT, request_type TEXT, organization_id TEXT, requester_person_id TEXT, context_json TEXT);
      INSERT INTO organizations VALUES ('o1', '${ORG}');
      INSERT INTO people VALUES ('p1', 'user-1');
      INSERT INTO employees (id, tenant_id, first_name, last_name, base_salary, user_id, start_date, contracted_hours)
        VALUES ('e-full', '${ORG}', 'Sam', 'Gold', 0, 'user-1', '2020-01-06', 37.5),
               ('e-part', '${ORG}', 'Ana', 'Lee', 0, NULL, '2026-07-01', 22.5);
    `)
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db as any)
    leave = new LeaveService()
  })

  afterEach(() => jest.restoreAllMocks())

  it('counts working days without weekends and bank holidays, with half days', () => {
    const easter = ['2026-04-03', '2026-04-06']
    expect(countWorkingDays('2026-03-30', '2026-04-10', { holidays: easter })).toBe(8)
    expect(countWorkingDays('2026-03-30', '2026-04-10', { holidays: easter, halfDayStart: true, halfDayEnd: true })).toBe(7)
    expect(countWorkingDays('2026-04-04', '2026-04-05')).toBe(0)
    expect(countWorkingDays('2026-04-10', '2026-04-09')).toBe(0)
  })

  it('gives a full-time person 28 days including the 8 bank holidays', () => {
    const balance = leave.balance(ORG, 'e-full', '2026-11-25')
    expect(balance).toMatchObject({ yearStart: '2026-01-01', yearEnd: '2026-12-31', entitled: 28, bankHolidayDays: 8, remaining: 20 })
  })

  it('pro-rates for a mid-year start and part-time hours, rounding up to half days', () => {
    const balance = leave.balance(ORG, 'e-part', '2026-11-25')
    // 28 × 22.5/37.5 × 184/365 = 8.47 → 8.5; bank holidays after 1 July: 3 × 0.6 = 1.8 → 2
    expect(balance).toMatchObject({ entitled: 8.5, bankHolidayDays: 2, remaining: 6.5 })
  })

  it('takes an approved request off once, counted on the server, and gives it back when cancelled', () => {
    db.prepare(`INSERT INTO requests VALUES ('r1', 'hr.leave', 'o1', 'p1', ?)`).run(
      JSON.stringify({ leaveType: 'annual', startDate: '2026-12-21', endDate: '2026-12-31', days: 99, halfDayEnd: true }),
    )
    const first = leave.bookApprovedRequest('r1')
    leave.bookApprovedRequest('r1')
    // 21–24, 29–31 Dec (25 and 28 are bank holidays) = 7 days, less half of the 31st
    expect(first?.days).toBe(6.5)
    expect(JSON.parse((db.prepare(`SELECT context_json FROM requests WHERE id = 'r1'`).get() as { context_json: string }).context_json).days).toBe(6.5)
    expect(leave.balance(ORG, 'e-full', '2026-11-25')).toMatchObject({ booked: 6.5, remaining: 13.5 })
    leave.releaseRequest('r1')
    expect(leave.balance(ORG, 'e-full', '2026-11-25').remaining).toBe(20)
  })

  it('follows the holiday year and carry-over rules the organisation sets', () => {
    leave.savePolicy(ORG, { yearStartMonth: 4, carryOverDays: 5 })
    const balance = leave.setEntitlement(ORG, 'e-full', { carriedDays: 3 })
    expect(balance.yearStart).toBe(leave.yearFor(leave.policy(ORG), new Date().toISOString().slice(0, 10)).start)
    expect(balance.carried).toBe(3)
    expect(() => leave.setEntitlement(ORG, 'e-full', { carriedDays: 6 })).toThrow(/Up to 5 days/)
    expect(leave.yearFor(leave.policy(ORG), '2027-02-10')).toEqual({ start: '2026-04-01', end: '2027-03-31' })
  })
})
