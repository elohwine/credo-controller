import { randomUUID } from 'crypto'

import { StatusException } from '../errors'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { csvMoney, toCsv } from '../utils/csv'
import { rootLogger } from '../utils/pinoLogger'

import { leaveService } from './LeaveService'

const logger = rootLogger.child({ module: 'AttendanceService' })

const DATE = /^\d{4}-\d{2}-\d{2}$/
const MAX_SHIFT_MINUTES = 16 * 60

export type AttendanceSource = 'phone' | 'job_arrival' | 'manager'

export interface AttendanceEntry {
  id: string
  employeeId: string
  clockInAt: string
  clockOutAt?: string
  breakMinutes: number
  minutes: number
  source: AttendanceSource
  jobRunId?: string
  note?: string
  /** The phone shared where it was at clock-in. The point itself is not sent to the screens. */
  located: boolean
}

export interface TimesheetWeek {
  employeeId: string
  weekStart: string
  weekEnd: string
  entries: AttendanceEntry[]
  /** Worked minutes per day, Monday first. */
  days: Array<{ date: string; minutes: number }>
  minutes: number
  overtimeMinutes: number
  contractedMinutes: number
  timesheet?: { status: 'submitted' | 'approved' | 'rejected'; requestId?: string }
}

export interface ClockStatus {
  employeeId: string
  open?: AttendanceEntry
  todayMinutes: number
  week: TimesheetWeek
}

interface EntryRow {
  id: string
  employee_id: string
  clock_in_at: string
  clock_out_at?: string | null
  break_minutes: number
  source: AttendanceSource
  job_run_id?: string | null
  note?: string | null
  in_lat?: number | null
  in_lng?: number | null
}

const dayOf = (iso: string) => iso.slice(0, 10)

/** Monday of the week that contains `date` (YYYY-MM-DD). */
export function weekStartOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  const back = (d.getUTCDay() + 6) % 7
  d.setUTCDate(d.getUTCDate() - back)
  return d.toISOString().slice(0, 10)
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function minutesOf(row: EntryRow, now = Date.now()): number {
  const end = row.clock_out_at ? Date.parse(row.clock_out_at) : now
  const worked = Math.round((end - Date.parse(row.clock_in_at)) / 60_000) - (Number(row.break_minutes) || 0)
  return Math.max(0, Math.min(worked, MAX_SHIFT_MINUTES))
}

function entryView(row: EntryRow): AttendanceEntry {
  return {
    id: row.id,
    employeeId: row.employee_id,
    clockInAt: row.clock_in_at,
    ...(row.clock_out_at ? { clockOutAt: row.clock_out_at } : {}),
    breakMinutes: Number(row.break_minutes) || 0,
    minutes: minutesOf(row),
    source: row.source,
    ...(row.job_run_id ? { jobRunId: row.job_run_id } : {}),
    ...(row.note ? { note: row.note } : {}),
    located: row.in_lat != null && row.in_lng != null && Number.isFinite(Number(row.in_lat)) && Number.isFinite(Number(row.in_lng)),
  }
}

function coordinate(value: unknown, limit: number): number | null {
  const n = Number(value)
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null
}

/**
 * Clocking in and out, the week's timesheet, and the payroll inputs file. A timesheet is an
 * `hr.timesheet` request decided like leave; its row follows the request's decision.
 */
export class AttendanceService {
  private db() {
    return DatabaseManager.getDatabase()
  }

  private employeeFor(tenantId: string, userId: string): string {
    const row = this.db().prepare(`SELECT id FROM employees WHERE tenant_id = ? AND user_id = ?`).get(tenantId, userId) as { id: string } | undefined
    if (!row) throw new StatusException('You are not on this organisation’s staff list yet.', 404)
    return row.id
  }

  private openRow(tenantId: string, employeeId: string): EntryRow | undefined {
    return this.db()
      .prepare(`SELECT * FROM attendance_entries WHERE tenant_id = ? AND employee_id = ? AND clock_out_at IS NULL`)
      .get(tenantId, employeeId) as EntryRow | undefined
  }

  public status(tenantId: string, userId: string, today = new Date().toISOString().slice(0, 10)): ClockStatus {
    const employeeId = this.employeeFor(tenantId, userId)
    const open = this.openRow(tenantId, employeeId)
    const week = this.week(tenantId, employeeId, weekStartOf(today))
    return {
      employeeId,
      ...(open ? { open: entryView(open) } : {}),
      todayMinutes: week.days.find((day) => day.date === today)?.minutes || 0,
      week,
    }
  }

  /**
   * Who is clocked in (or was on this day), and where: open shifts keep their clock-in point even
   * when the shift started on an earlier UTC day (overnight / forgot to clock out). Closed shifts
   * that started or ended on `date` still count for "clocked out" on that day.
   */
  public dayClockPoints(
    tenantId: string,
    date: string,
  ): Map<string, { clockInAt: string; clockOutAt?: string; lat?: number; lng?: number }> {
    if (!DATE.test(date)) return new Map()
    const rows = this.db()
      .prepare(
        `SELECT e.user_id AS userId, a.clock_in_at AS clockInAt, a.clock_out_at AS clockOutAt,
                a.in_lat AS lat, a.in_lng AS lng
           FROM attendance_entries a JOIN employees e ON e.id = a.employee_id
          WHERE a.tenant_id = ? AND e.user_id IS NOT NULL
            AND (
              a.clock_out_at IS NULL
              OR substr(a.clock_in_at, 1, 10) = ?
              OR substr(a.clock_out_at, 1, 10) = ?
            )
          ORDER BY CASE WHEN a.clock_out_at IS NULL THEN 0 ELSE 1 END, a.clock_in_at DESC`,
      )
      .all(tenantId, date, date) as Array<{
      userId: string
      clockInAt: string
      clockOutAt?: string | null
      lat?: number | null
      lng?: number | null
    }>
    const byUser = new Map<string, { clockInAt: string; clockOutAt?: string; lat?: number; lng?: number }>()
    for (const row of rows) {
      const point = Number.isFinite(Number(row.lat)) && Number.isFinite(Number(row.lng)) && row.lat != null && row.lng != null
      const seen = byUser.get(row.userId)
      // Open shifts first; then the latest entry decides clocked in or out; a later point fills where.
      if (!seen) {
        byUser.set(row.userId, {
          clockInAt: row.clockInAt,
          ...(row.clockOutAt ? { clockOutAt: row.clockOutAt } : {}),
          ...(point ? { lat: Number(row.lat), lng: Number(row.lng) } : {}),
        })
      } else if (seen.lat === undefined && point) {
        seen.lat = Number(row.lat)
        seen.lng = Number(row.lng)
      }
    }
    return byUser
  }

  /** Starts the day. Clocking in twice keeps the first entry. Phone may open without a location and finish it later. */
  public clockIn(
    tenantId: string,
    userId: string,
    input: { lat?: number; lng?: number; source?: AttendanceSource; jobRunId?: string; note?: string } = {},
  ): AttendanceEntry {
    const employeeId = this.employeeFor(tenantId, userId)
    const source: AttendanceSource = input.source || 'phone'
    const lat = coordinate(input.lat, 90)
    const lng = coordinate(input.lng, 180)
    const hasPoint = lat !== null && lng !== null
    const open = this.openRow(tenantId, employeeId)
    if (open) {
      // Clocked in with no location earlier: a location shared now is where they started the day.
      if (open.in_lat == null && open.in_lng == null) {
        if (!hasPoint) return entryView(open)
        this.db()
          .prepare(`UPDATE attendance_entries SET in_lat = ?, in_lng = ?, updated_at = ? WHERE id = ?`)
          .run(lat, lng, new Date().toISOString(), open.id)
        return entryView(this.openRow(tenantId, employeeId)!)
      }
      return entryView(open)
    }
    // Phone clock-in asks for location but still opens the day when refused; the UI offers finish later.
    const now = new Date().toISOString()
    const id = randomUUID()
    this.db()
      .prepare(
        `INSERT OR IGNORE INTO attendance_entries (id, tenant_id, employee_id, clock_in_at, source, job_run_id, in_lat, in_lng, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        tenantId,
        employeeId,
        now,
        source,
        input.jobRunId || null,
        lat,
        lng,
        String(input.note || '').trim().slice(0, 300) || null,
        now,
        now,
      )
    return entryView(this.openRow(tenantId, employeeId)!)
  }

  public clockOut(tenantId: string, userId: string, input: { lat?: number; lng?: number; breakMinutes?: number } = {}): AttendanceEntry {
    const employeeId = this.employeeFor(tenantId, userId)
    const open = this.openRow(tenantId, employeeId)
    if (!open) throw new StatusException('You are not clocked in.', 409)
    const breakMinutes = Math.max(0, Math.min(Math.round(Number(input.breakMinutes) || 0), 240))
    const now = new Date().toISOString()
    this.db()
      .prepare(`UPDATE attendance_entries SET clock_out_at = ?, break_minutes = ?, out_lat = ?, out_lng = ?, updated_at = ? WHERE id = ?`)
      .run(now, breakMinutes, coordinate(input.lat, 90), coordinate(input.lng, 180), now, open.id)
    return entryView(this.db().prepare(`SELECT * FROM attendance_entries WHERE id = ?`).get(open.id) as EntryRow)
  }

  /**
   * Arriving at a job starts the day when the person has not clocked in yet. Never throws: the job
   * step it rides on must not fail because of the clock.
   */
  public startDayFromArrival(tenantId: string, userId: string, runId: string, gps?: { lat?: number; lng?: number }): void {
    try {
      const employee = this.db().prepare(`SELECT id FROM employees WHERE tenant_id = ? AND user_id = ?`).get(tenantId, userId) as { id: string } | undefined
      if (!employee || this.openRow(tenantId, employee.id)) return
      this.clockIn(tenantId, userId, { source: 'job_arrival', jobRunId: runId, lat: gps?.lat, lng: gps?.lng })
    } catch (error: any) {
      logger.warn({ tenantId, runId, error: error?.message }, 'Arrival did not start the day')
    }
  }

  public week(tenantId: string, employeeId: string, weekStart: string): TimesheetWeek {
    if (!DATE.test(weekStart)) throw new StatusException('Choose a week.', 400)
    const start = weekStartOf(weekStart)
    const end = addDays(start, 6)
    const employee = this.db().prepare(`SELECT contracted_hours FROM employees WHERE id = ? AND tenant_id = ?`).get(employeeId, tenantId) as
      | { contracted_hours?: number | null }
      | undefined
    if (!employee) throw new StatusException('That person is not on the staff list.', 404)
    const rows = this.db()
      .prepare(
        `SELECT * FROM attendance_entries WHERE tenant_id = ? AND employee_id = ? AND substr(clock_in_at, 1, 10) BETWEEN ? AND ?
         ORDER BY clock_in_at`,
      )
      .all(tenantId, employeeId, start, end) as EntryRow[]
    const entries = rows.map(entryView)
    const days = Array.from({ length: 7 }, (_, index) => {
      const date = addDays(start, index)
      return { date, minutes: entries.filter((entry) => dayOf(entry.clockInAt) === date).reduce((sum, entry) => sum + entry.minutes, 0) }
    })
    const minutes = days.reduce((sum, day) => sum + day.minutes, 0)
    const contractedMinutes = Math.round((Number(employee.contracted_hours) || leaveService.policy(tenantId).fullTimeHours) * 60)
    const sheet = this.db()
      .prepare(`SELECT status, request_id FROM timesheets WHERE tenant_id = ? AND employee_id = ? AND week_start = ?`)
      .get(tenantId, employeeId, start) as { status: 'submitted' | 'approved' | 'rejected'; request_id?: string } | undefined
    return {
      employeeId,
      weekStart: start,
      weekEnd: end,
      entries,
      days,
      minutes,
      overtimeMinutes: Math.max(0, minutes - contractedMinutes),
      contractedMinutes,
      ...(sheet ? { timesheet: { status: sheet.status, ...(sheet.request_id ? { requestId: sheet.request_id } : {}) } } : {}),
    }
  }

  /**
   * Sends the week for approval as an `hr.timesheet` request. Sending a week already waiting or
   * approved returns it as it is; a declined week can be sent again.
   */
  public async submitWeek(tenantId: string, userId: string, weekStart: string): Promise<TimesheetWeek> {
    const employeeId = this.employeeFor(tenantId, userId)
    const week = this.week(tenantId, employeeId, weekStart)
    if (week.timesheet && week.timesheet.status !== 'rejected') return week
    if (week.entries.some((entry) => !entry.clockOutAt)) throw new StatusException('Clock out first, then send the week.', 409)
    if (week.minutes <= 0) throw new StatusException('There are no hours in this week to send.', 400)
    const hours = (week.minutes / 60).toFixed(1).replace(/\.0$/, '')
    const { platformRequestService } = await import('./PlatformRequestService')
    const raised = platformRequestService.raiseForSubject({
      orgTenantId: tenantId,
      subjectRef: userId,
      requestType: 'hr.timesheet',
      title: `Timesheet · week of ${week.weekStart} · ${hours} hours`,
      context: { weekStart: week.weekStart, weekEnd: week.weekEnd, minutes: week.minutes, overtimeMinutes: week.overtimeMinutes },
    }) as { id?: string } | undefined
    const now = new Date().toISOString()
    this.db()
      .prepare(
        `INSERT INTO timesheets (id, tenant_id, employee_id, week_start, minutes, overtime_minutes, request_id, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'submitted', ?, ?)
         ON CONFLICT(tenant_id, employee_id, week_start) DO UPDATE SET minutes = excluded.minutes,
           overtime_minutes = excluded.overtime_minutes, request_id = excluded.request_id, status = 'submitted', updated_at = excluded.updated_at`,
      )
      .run(randomUUID(), tenantId, employeeId, week.weekStart, week.minutes, week.overtimeMinutes, raised?.id || null, now, now)
    return this.week(tenantId, employeeId, week.weekStart)
  }

  public onTimesheetDecision(requestId: string, toStatus: string): void {
    const status = toStatus === 'approved' || toStatus === 'completed' ? 'approved' : toStatus === 'rejected' || toStatus === 'cancelled' ? 'rejected' : null
    if (!status) return
    this.db().prepare(`UPDATE timesheets SET status = ?, updated_at = ? WHERE request_id = ?`).run(status, new Date().toISOString(), requestId)
  }

  /** HR corrects or adds an entry (a forgotten clock-out, a day on paper). */
  public saveEntry(
    tenantId: string,
    employeeId: string,
    input: { id?: string; clockInAt: string; clockOutAt?: string; breakMinutes?: number; note?: string },
  ): AttendanceEntry {
    const clockIn = Date.parse(String(input.clockInAt || ''))
    const clockOut = input.clockOutAt ? Date.parse(input.clockOutAt) : NaN
    if (!Number.isFinite(clockIn)) throw new StatusException('Enter the time they started.', 400)
    if (input.clockOutAt && !(Number.isFinite(clockOut) && clockOut > clockIn)) throw new StatusException('The finish time must be after the start.', 400)
    if (Number.isFinite(clockOut) && clockOut - clockIn > MAX_SHIFT_MINUTES * 60_000) throw new StatusException('A shift can be at most 16 hours.', 400)
    const employee = this.db().prepare(`SELECT id FROM employees WHERE id = ? AND tenant_id = ?`).get(employeeId, tenantId)
    if (!employee) throw new StatusException('That person is not on the staff list.', 404)
    const week = weekStartOf(new Date(clockIn).toISOString().slice(0, 10))
    const sheet = this.db()
      .prepare(`SELECT status FROM timesheets WHERE tenant_id = ? AND employee_id = ? AND week_start = ?`)
      .get(tenantId, employeeId, week) as { status: string } | undefined
    if (sheet?.status === 'approved') throw new StatusException('That week’s timesheet is approved, so its hours can no longer be changed.', 409)
    const now = new Date().toISOString()
    const values = [
      new Date(clockIn).toISOString(),
      Number.isFinite(clockOut) ? new Date(clockOut).toISOString() : null,
      Math.max(0, Math.min(Math.round(Number(input.breakMinutes) || 0), 240)),
      String(input.note || '').trim().slice(0, 300) || null,
      now,
    ]
    let id = input.id
    if (id) {
      const updated = this.db()
        .prepare(`UPDATE attendance_entries SET clock_in_at = ?, clock_out_at = ?, break_minutes = ?, note = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND employee_id = ?`)
        .run(...values, id, tenantId, employeeId)
      if (!updated.changes) throw new StatusException('That entry is not on this person’s file.', 404)
    } else {
      id = randomUUID()
      this.db()
        .prepare(
          `INSERT INTO attendance_entries (id, tenant_id, employee_id, clock_in_at, clock_out_at, break_minutes, note, updated_at, source, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manager', ?)`,
        )
        .run(id, tenantId, employeeId, ...values, now)
    }
    return entryView(this.db().prepare(`SELECT * FROM attendance_entries WHERE id = ?`).get(id) as EntryRow)
  }

  /**
   * One row per person for a pay period, for the payroll provider or the accountant: approved
   * hours and overtime, leave and sick days, expenses still to pay back, and salary.
   */
  public payrollInputs(tenantId: string, from: string, to: string): Array<Record<string, string | number>> {
    if (!DATE.test(from) || !DATE.test(to) || to < from) throw new StatusException('Choose the first and last day of the pay period.', 400)
    const db = this.db()
    const people = db
      .prepare(
        `SELECT id, user_id, staff_number, first_name, last_name, base_salary, currency FROM employees
         WHERE tenant_id = ? AND COALESCE(status, 'active') = 'active' ORDER BY last_name, first_name`,
      )
      .all(tenantId) as Array<Record<string, any>>
    return people.map((person) => {
      const sheets = db
        .prepare(`SELECT COALESCE(SUM(minutes), 0) AS minutes, COALESCE(SUM(overtime_minutes), 0) AS overtime FROM timesheets
                  WHERE tenant_id = ? AND employee_id = ? AND status = 'approved' AND week_start BETWEEN ? AND ?`)
        .get(tenantId, person.id, from, to) as { minutes: number; overtime: number }
      const bookings = db
        .prepare(`SELECT leave_type, COALESCE(SUM(days), 0) AS days FROM leave_bookings
                  WHERE tenant_id = ? AND employee_id = ? AND status = 'booked' AND start_date BETWEEN ? AND ? GROUP BY leave_type`)
        .all(tenantId, person.id, from, to) as Array<{ leave_type: string; days: number }>
      const daysOf = (types: string[]) => bookings.filter((b) => types.includes(b.leave_type)).reduce((sum, b) => sum + Number(b.days), 0)
      const absence = (
        db
          .prepare(`SELECT COALESCE(SUM(days), 0) AS days FROM absence_records
                    WHERE tenant_id = ? AND employee_id = ? AND absence_type = 'sickness' AND start_date BETWEEN ? AND ?`)
          .get(tenantId, person.id, from, to) as { days: number }
      ).days
      const expenses = person.user_id
        ? (
            db
              .prepare(
                `SELECT COALESCE(SUM(r.amount), 0) AS total FROM requests r
                 JOIN organizations o ON o.id = r.organization_id
                 JOIN people p ON p.id = r.requester_person_id
                 WHERE o.tenant_id = ? AND p.subject_ref = ? AND r.request_type = 'finance.expense_claim'
                   AND r.status IN ('approved', 'in_fulfilment')`,
              )
              .get(tenantId, person.user_id) as { total: number }
          ).total
        : 0
      return {
        staffNumber: person.staff_number || '',
        name: `${person.first_name || ''} ${person.last_name || ''}`.trim(),
        approvedHours: Math.round((Number(sheets.minutes) / 60) * 100) / 100,
        overtimeHours: Math.round((Number(sheets.overtime) / 60) * 100) / 100,
        holidayDays: daysOf(['annual']),
        unpaidDays: daysOf(['unpaid']),
        sickDays: daysOf(['sick']) + Number(absence),
        otherLeaveDays: daysOf(['maternity', 'paternity', 'family', 'study', 'other']),
        expensesToRepay: Number(expenses) || 0,
        salary: Number(person.base_salary) || 0,
        currency: person.currency || 'GBP',
      }
    })
  }

  public payrollInputsCsv(tenantId: string, from: string, to: string): string {
    const rows = this.payrollInputs(tenantId, from, to)
    return toCsv(
      ['Staff number', 'Name', 'Approved hours', 'Overtime hours', 'Holiday days', 'Unpaid days', 'Sick days', 'Other leave days', 'Expenses to repay', 'Salary', 'Currency', 'Period start', 'Period end'],
      rows.map((row) => [
        row.staffNumber,
        row.name,
        row.approvedHours,
        row.overtimeHours,
        row.holidayDays,
        row.unpaidDays,
        row.sickDays,
        row.otherLeaveDays,
        csvMoney(Number(row.expensesToRepay)),
        csvMoney(Number(row.salary)),
        row.currency,
        from,
        to,
      ]),
    )
  }
}

export const attendanceService = new AttendanceService()
