import 'reflect-metadata'
import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { AttendanceService, weekStartOf } from '../AttendanceService'

const ORG = 'org-sgk'
const migration = (file: string) => readFileSync(join(process.cwd(), 'migrations', file), 'utf-8')

describe('AttendanceService', () => {
  let db: Database.Database
  let time: AttendanceService

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(migration('009_create_payroll.sql'))
    db.exec(migration('153_employee_staff_link.sql'))
    db.exec(migration('168_employment_profile.sql'))
    db.exec(migration('169_leave_balances.sql'))
    db.exec(migration('170_absence_and_documents.sql'))
    db.exec(migration('171_attendance.sql'))
    db.exec(`
      CREATE TABLE organizations (id TEXT, tenant_id TEXT);
      CREATE TABLE people (id TEXT, subject_ref TEXT);
      CREATE TABLE requests (id TEXT, request_type TEXT, organization_id TEXT, requester_person_id TEXT, status TEXT, amount NUMERIC);
      INSERT INTO organizations VALUES ('o1', '${ORG}');
      INSERT INTO people VALUES ('p1', 'user-1');
      INSERT INTO employees (id, tenant_id, first_name, last_name, base_salary, currency, user_id, staff_number, contracted_hours)
        VALUES ('e1', '${ORG}', 'Sam', 'Gold', 2400, 'GBP', 'user-1', '007', 20);
    `)
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db as any)
    time = new AttendanceService()
  })

  afterEach(() => jest.restoreAllMocks())

  it('finds the Monday of a week', () => {
    expect(weekStartOf('2026-11-25')).toBe('2026-11-23')
    expect(weekStartOf('2026-11-23')).toBe('2026-11-23')
    expect(weekStartOf('2026-11-29')).toBe('2026-11-23')
  })

  it('keeps one open entry: clocking in twice returns the first, clocking out closes it', () => {
    const first = time.clockIn(ORG, 'user-1', { lat: 51.5, lng: -0.1 })
    expect(time.clockIn(ORG, 'user-1').id).toBe(first.id)
    const closed = time.clockOut(ORG, 'user-1', { breakMinutes: 30 })
    expect(closed).toMatchObject({ id: first.id, breakMinutes: 30 })
    expect(() => time.clockOut(ORG, 'user-1')).toThrow('not clocked in')
  })

  it('allows phone clock-in without a location, then keeps the first point once set', () => {
    const soft = time.clockIn(ORG, 'user-1', { source: 'phone' })
    expect(soft.located).toBe(false)
    const filled = time.clockIn(ORG, 'user-1', { lat: 51.5, lng: -0.1 })
    expect(filled).toMatchObject({ id: soft.id, located: true })
    // Already clocked in: a second call without a point still returns the open entry.
    expect(time.clockIn(ORG, 'user-1').id).toBe(soft.id)
    // The first point stays: a second share does not move where the day started.
    time.clockIn(ORG, 'user-1', { lat: 10, lng: 10 })
    expect(db.prepare(`SELECT in_lat, in_lng FROM attendance_entries`).get()).toEqual({ in_lat: 51.5, in_lng: -0.1 })
    expect(time.dayClockPoints(ORG, new Date().toISOString().slice(0, 10)).get('user-1')).toMatchObject({ lat: 51.5, lng: -0.1 })
  })

  it('keeps an open overnight clock-in (and its point) for proximity on a later UTC day', () => {
    db.prepare(`DELETE FROM attendance_entries`).run()
    db.prepare(
      `INSERT INTO attendance_entries
        (id, tenant_id, employee_id, clock_in_at, in_lat, in_lng, source, created_at, updated_at)
       VALUES ('open-prior', ?, 'e1', '2026-12-12T07:34:20.002Z', -17.8292, 31.0522, 'phone', '2026-12-12T07:34:20.002Z', '2026-12-12T07:34:20.002Z')`,
    ).run(ORG)
    expect(time.dayClockPoints(ORG, '2026-12-16').get('user-1')).toMatchObject({
      clockInAt: '2026-12-12T07:34:20.002Z',
      lat: -17.8292,
      lng: 31.0522,
    })
    expect(time.dayClockPoints(ORG, '2026-12-16').get('user-1')?.clockOutAt).toBeUndefined()
  })

  it('lets a job arrival start the day without GPS, then a phone call can finish the location', () => {
    time.startDayFromArrival(ORG, 'user-1', 'RUN-LOC')
    const open = time.status(ORG, 'user-1').open
    expect(open?.located).toBe(false)
    const filled = time.clockIn(ORG, 'user-1', { lat: 51.5, lng: -0.1 })
    expect(filled).toMatchObject({ id: open!.id, located: true })
  })

  it('a job arrival starts the day only when not clocked in, and never throws', () => {
    time.startDayFromArrival(ORG, 'user-1', 'RUN-1', { lat: 51.5, lng: -0.1 })
    const open = db.prepare(`SELECT source, job_run_id FROM attendance_entries WHERE clock_out_at IS NULL`).get()
    expect(open).toEqual({ source: 'job_arrival', job_run_id: 'RUN-1' })
    time.startDayFromArrival(ORG, 'user-1', 'RUN-2')
    expect(db.prepare(`SELECT COUNT(*) AS n FROM attendance_entries`).get()).toEqual({ n: 1 })
    expect(() => time.startDayFromArrival(ORG, 'nobody', 'RUN-3')).not.toThrow()
  })

  it('sends a closed week once as an hr.timesheet request and again after a decline', async () => {
    const { platformRequestService } = await import('../PlatformRequestService')
    const raise = jest.spyOn(platformRequestService, 'raiseForSubject').mockReturnValueOnce({ id: 'REQ-1' } as any).mockReturnValueOnce({ id: 'REQ-2' } as any)
    time.saveEntry(ORG, 'e1', { clockInAt: '2026-11-16T08:00:00Z', clockOutAt: '2026-11-16T12:00:00Z' })
    const sent = await time.submitWeek(ORG, 'user-1', '2026-11-16')
    expect(sent.timesheet).toEqual({ status: 'submitted', requestId: 'REQ-1' })
    expect(raise.mock.calls[0][0]).toMatchObject({
      requestType: 'hr.timesheet',
      orgTenantId: ORG,
      subjectRef: 'user-1',
      context: { weekStart: '2026-11-16', weekEnd: '2026-11-22', minutes: 240, overtimeMinutes: 0 },
    })
    await time.submitWeek(ORG, 'user-1', '2026-11-18')
    expect(raise).toHaveBeenCalledTimes(1)
    time.onTimesheetDecision('REQ-1', 'rejected')
    expect((await time.submitWeek(ORG, 'user-1', '2026-11-16')).timesheet).toEqual({ status: 'submitted', requestId: 'REQ-2' })
    time.clockIn(ORG, 'user-1', { lat: 51.5, lng: -0.1 })
    await expect(time.submitWeek(ORG, 'user-1', weekStartOf(new Date().toISOString().slice(0, 10)))).rejects.toThrow('Clock out first')
  })

  it('totals a week with overtime over contracted hours, and puts approved hours, leave, sickness and expenses in the payroll file', () => {
    // Three 8-hour days with 30-minute breaks in the week of 16 November: 22.5 hours, 2.5 over 20.
    for (const day of ['2026-11-16', '2026-11-17', '2026-11-18']) {
      time.saveEntry(ORG, 'e1', { clockInAt: `${day}T08:00:00Z`, clockOutAt: `${day}T16:00:00Z`, breakMinutes: 30 })
    }
    const week = time.week(ORG, 'e1', '2026-11-19')
    expect(week).toMatchObject({ weekStart: '2026-11-16', minutes: 1350, overtimeMinutes: 150, contractedMinutes: 1200 })
    expect(week.days[0]).toEqual({ date: '2026-11-16', minutes: 450 })
    expect(() =>
      time.saveEntry(ORG, 'e1', { clockInAt: '2026-11-19T10:00:00Z', clockOutAt: '2026-11-19T09:00:00Z' }),
    ).toThrow('after the start')

    db.prepare(
      `INSERT INTO timesheets (id, tenant_id, employee_id, week_start, minutes, overtime_minutes, request_id, status, created_at, updated_at)
       VALUES ('t1', '${ORG}', 'e1', '2026-11-16', 1350, 150, 'REQ-T', 'submitted', '', '')`,
    ).run()
    time.onTimesheetDecision('REQ-T', 'approved')
    expect(() => time.saveEntry(ORG, 'e1', { clockInAt: '2026-11-19T08:00:00Z' })).toThrow('approved')
    db.exec(`
      INSERT INTO leave_bookings (id, tenant_id, employee_id, request_id, leave_type, start_date, end_date, days, status, created_at, updated_at)
        VALUES ('b1', '${ORG}', 'e1', 'L1', 'annual', '2026-11-02', '2026-11-03', 2, 'booked', '', ''),
               ('b2', '${ORG}', 'e1', 'L2', 'unpaid', '2026-11-09', '2026-11-09', 1, 'booked', '', '');
      INSERT INTO absence_records (id, tenant_id, employee_id, absence_type, start_date, end_date, days, created_at, updated_at)
        VALUES ('a1', '${ORG}', 'e1', 'sickness', '2026-11-24', '2026-11-24', 1, '', '');
      INSERT INTO requests VALUES ('X1', 'finance.expense_claim', 'o1', 'p1', 'approved', 42.5), ('X2', 'finance.expense_claim', 'o1', 'p1', 'completed', 10);
    `)
    const [row] = time.payrollInputs(ORG, '2026-11-01', '2026-11-30')
    expect(row).toMatchObject({
      staffNumber: '007',
      approvedHours: 22.5,
      overtimeHours: 2.5,
      holidayDays: 2,
      unpaidDays: 1,
      sickDays: 1,
      expensesToRepay: 42.5,
      salary: 2400,
      currency: 'GBP',
    })
    const csv = time.payrollInputsCsv(ORG, '2026-11-01', '2026-11-30')
    expect(csv).toContain('007,Sam Gold,22.5,2.5,2,1,1,0,42.50,2400.00,GBP,2026-11-01,2026-11-30')
  })
})
