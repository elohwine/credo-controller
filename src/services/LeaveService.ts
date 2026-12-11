import { randomUUID } from 'crypto'

import { countWorkingDays, dayWord, leaveTypeLabel, usesAllowance } from '../config/leave'
import { StatusException } from '../errors'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { rootLogger } from '../utils/pinoLogger'

const logger = rootLogger.child({ module: 'LeaveService' })

export interface LeavePolicy {
  yearStartMonth: number
  annualDays: number
  includesBankHolidays: boolean
  fullTimeHours: number
  carryOverDays: number
}

export interface BankHoliday {
  date: string
  name: string
}

export interface LeaveBookingView {
  requestId: string
  leaveType: string
  startDate: string
  endDate: string
  days: number
}

export interface LeaveBalance {
  employeeId: string
  yearStart: string
  yearEnd: string
  /** The year's allowance for this person, after pro-rating for start date and hours. */
  entitled: number
  /** Bank holidays that come out of the allowance (when the allowance includes them). */
  bankHolidayDays: number
  carried: number
  /** Annual leave approved this holiday year, taken or still to come. */
  booked: number
  remaining: number
  /** Set by hand for this year rather than worked out. */
  overridden: boolean
  bookings: LeaveBookingView[]
  holidays: BankHoliday[]
}

const DEFAULT_POLICY: LeavePolicy = {
  yearStartMonth: 1,
  annualDays: 28,
  includesBankHolidays: true,
  fullTimeHours: 37.5,
  carryOverDays: 0,
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const halfUp = (n: number) => Math.ceil(n * 2) / 2
const today = () => new Date().toISOString().slice(0, 10)

/**
 * Holiday allowance and balances. The allowance follows the organisation's rule, pro-rated for a
 * mid-year start and part-time hours; approved annual leave comes off it once per request.
 */
export class LeaveService {
  private db() {
    return DatabaseManager.getDatabase()
  }

  public policy(tenantId: string): LeavePolicy {
    const row = this.db().prepare(`SELECT * FROM leave_policies WHERE tenant_id = ?`).get(tenantId) as Record<string, any> | undefined
    if (!row) return { ...DEFAULT_POLICY }
    return {
      yearStartMonth: Number(row.year_start_month) || 1,
      annualDays: Number(row.annual_days),
      includesBankHolidays: Boolean(row.includes_bank_holidays),
      fullTimeHours: Number(row.full_time_hours) || 37.5,
      carryOverDays: Number(row.carry_over_days) || 0,
    }
  }

  public savePolicy(tenantId: string, input: Partial<LeavePolicy>): LeavePolicy {
    const next = { ...this.policy(tenantId), ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) } as LeavePolicy
    if (!Number.isInteger(next.yearStartMonth) || next.yearStartMonth < 1 || next.yearStartMonth > 12) {
      throw new StatusException('Choose the month the holiday year starts.', 400)
    }
    if (!(next.annualDays >= 0 && next.annualDays <= 60)) throw new StatusException('Holiday days must be between 0 and 60.', 400)
    if (!(next.fullTimeHours > 0 && next.fullTimeHours <= 60)) throw new StatusException('Full-time hours must be between 1 and 60.', 400)
    if (!(next.carryOverDays >= 0 && next.carryOverDays <= 30)) throw new StatusException('Days carried over must be between 0 and 30.', 400)
    this.db()
      .prepare(
        `INSERT INTO leave_policies (tenant_id, year_start_month, annual_days, includes_bank_holidays, full_time_hours, carry_over_days, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id) DO UPDATE SET year_start_month = excluded.year_start_month, annual_days = excluded.annual_days,
           includes_bank_holidays = excluded.includes_bank_holidays, full_time_hours = excluded.full_time_hours,
           carry_over_days = excluded.carry_over_days, updated_at = excluded.updated_at`,
      )
      .run(tenantId, next.yearStartMonth, next.annualDays, next.includesBankHolidays ? 1 : 0, next.fullTimeHours, next.carryOverDays, new Date().toISOString())
    return this.policy(tenantId)
  }

  /** The holiday year that contains `date`. */
  public yearFor(policy: LeavePolicy, date: string): { start: string; end: string } {
    const [y, m] = date.split('-').map(Number)
    const startYear = m >= policy.yearStartMonth ? y : y - 1
    const start = new Date(Date.UTC(startYear, policy.yearStartMonth - 1, 1))
    const end = new Date(Date.UTC(startYear + 1, policy.yearStartMonth - 1, 0))
    return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) }
  }

  public holidays(tenantId: string, from: string, to: string): BankHoliday[] {
    if (!DATE.test(from) || !DATE.test(to)) return []
    return this.db()
      .prepare(
        `SELECT holiday_date AS date, name FROM bank_holidays
         WHERE region = 'england-and-wales' AND (tenant_id IS NULL OR tenant_id = ?) AND holiday_date BETWEEN ? AND ?
         ORDER BY holiday_date`,
      )
      .all(tenantId, from, to) as BankHoliday[]
  }

  /** Working days a request covers, counted the same way the request sheet counts them. */
  public daysFor(tenantId: string, input: { startDate: string; endDate: string; halfDayStart?: boolean; halfDayEnd?: boolean }): number {
    const holidays = this.holidays(tenantId, input.startDate, input.endDate).map((h) => h.date)
    return countWorkingDays(input.startDate, input.endDate, { holidays, halfDayStart: input.halfDayStart, halfDayEnd: input.halfDayEnd })
  }

  public balance(tenantId: string, employeeId: string, on = today()): LeaveBalance {
    const employee = this.db()
      .prepare(`SELECT id, start_date, contracted_hours, status FROM employees WHERE id = ? AND tenant_id = ?`)
      .get(employeeId, tenantId) as { id: string; start_date?: string; contracted_hours?: number } | undefined
    if (!employee) throw new StatusException('That person is not on the staff list.', 404)
    const policy = this.policy(tenantId)
    const year = this.yearFor(policy, on)
    const hoursFactor = employee.contracted_hours && employee.contracted_hours > 0 ? Math.min(1, employee.contracted_hours / policy.fullTimeHours) : 1
    const from = employee.start_date && employee.start_date > year.start ? employee.start_date : year.start
    const yearDays = (Date.parse(year.end) - Date.parse(year.start)) / 86_400_000 + 1
    const employedDays = from > year.end ? 0 : (Date.parse(year.end) - Date.parse(from)) / 86_400_000 + 1
    const holidays = this.holidays(tenantId, year.start, year.end)
    const weekdayHolidays = holidays.filter((h) => h.date >= from && ![0, 6].includes(new Date(`${h.date}T00:00:00Z`).getUTCDay()))
    const override = this.db()
      .prepare(`SELECT entitled_days, carried_days FROM leave_entitlements WHERE tenant_id = ? AND employee_id = ? AND year_start = ?`)
      .get(tenantId, employeeId, year.start) as { entitled_days?: number | null; carried_days?: number } | undefined
    const worked = halfUp(policy.annualDays * hoursFactor * (employedDays / yearDays))
    const entitled = override?.entitled_days ?? worked
    const bankHolidayDays = policy.includesBankHolidays ? halfUp(weekdayHolidays.length * hoursFactor) : 0
    const carried = Number(override?.carried_days || 0)
    const bookings = (
      this.db()
        .prepare(
          `SELECT request_id, leave_type, start_date, end_date, days FROM leave_bookings
           WHERE tenant_id = ? AND employee_id = ? AND status = 'booked' AND start_date BETWEEN ? AND ?
           ORDER BY start_date`,
        )
        .all(tenantId, employeeId, year.start, year.end) as Array<Record<string, any>>
    ).map((row) => ({ requestId: row.request_id, leaveType: row.leave_type, startDate: row.start_date, endDate: row.end_date, days: Number(row.days) }))
    const booked = bookings.filter((b) => usesAllowance(b.leaveType)).reduce((sum, b) => sum + b.days, 0)
    return {
      employeeId,
      yearStart: year.start,
      yearEnd: year.end,
      entitled,
      bankHolidayDays,
      carried,
      booked,
      remaining: Math.round((entitled - bankHolidayDays + carried - booked) * 2) / 2,
      overridden: override?.entitled_days !== null && override?.entitled_days !== undefined,
      bookings,
      holidays,
    }
  }

  /** The signed-in person's own balance, through their staff record. */
  public balanceForUser(tenantId: string, userId: string): LeaveBalance | null {
    const employee = this.db().prepare(`SELECT id FROM employees WHERE tenant_id = ? AND user_id = ?`).get(tenantId, userId) as { id: string } | undefined
    return employee ? this.balance(tenantId, employee.id) : null
  }

  /** A different allowance or days carried over for one person this holiday year. */
  public setEntitlement(tenantId: string, employeeId: string, input: { entitledDays?: number | null; carriedDays?: number; note?: string }): LeaveBalance {
    const current = this.balance(tenantId, employeeId)
    if (input.entitledDays !== undefined && input.entitledDays !== null && !(input.entitledDays >= 0 && input.entitledDays <= 60)) {
      throw new StatusException('Holiday days must be between 0 and 60.', 400)
    }
    const cap = this.policy(tenantId).carryOverDays
    if (input.carriedDays !== undefined && !(input.carriedDays >= 0 && input.carriedDays <= cap)) {
      throw new StatusException(
        cap > 0 ? `Up to ${cap} days can be carried over. Change the holiday rules to allow more.` : 'Your holiday rules do not carry days over.',
        400,
      )
    }
    this.db()
      .prepare(
        `INSERT INTO leave_entitlements (id, tenant_id, employee_id, year_start, entitled_days, carried_days, note, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, employee_id, year_start) DO UPDATE SET
           entitled_days = CASE WHEN ? THEN excluded.entitled_days ELSE leave_entitlements.entitled_days END,
           carried_days = CASE WHEN ? THEN excluded.carried_days ELSE leave_entitlements.carried_days END,
           note = COALESCE(excluded.note, leave_entitlements.note), updated_at = excluded.updated_at`,
      )
      .run(
        randomUUID(),
        tenantId,
        employeeId,
        current.yearStart,
        input.entitledDays ?? null,
        input.carriedDays ?? 0,
        input.note || null,
        new Date().toISOString(),
        input.entitledDays !== undefined ? 1 : 0,
        input.carriedDays !== undefined ? 1 : 0,
      )
    return this.balance(tenantId, employeeId)
  }

  /**
   * An approved leave request takes its days off the balance, once. The days are counted again
   * here (working days less bank holidays), not taken from what the phone sent.
   */
  public bookApprovedRequest(requestId: string): LeaveBookingView | null {
    const db = this.db()
    const row = db
      .prepare(
        `SELECT r.id, r.context_json AS context, o.tenant_id AS tenantId, p.subject_ref AS userId
         FROM requests r
         JOIN organizations o ON o.id = r.organization_id
         JOIN people p ON p.id = r.requester_person_id
         WHERE r.id = ? AND r.request_type = 'hr.leave'`,
      )
      .get(requestId) as { id: string; context?: string; tenantId: string; userId: string } | undefined
    if (!row) return null
    let context: Record<string, any> = {}
    try {
      context = JSON.parse(row.context || '{}')
    } catch {
      context = {}
    }
    const startDate = String(context.startDate || '')
    const endDate = String(context.endDate || '')
    if (!DATE.test(startDate) || !DATE.test(endDate)) return null
    const employee = db.prepare(`SELECT id FROM employees WHERE tenant_id = ? AND user_id = ?`).get(row.tenantId, row.userId) as { id: string } | undefined
    if (!employee) {
      logger.info({ requestId }, 'Leave approved for someone with no staff record; no balance to take it from')
      return null
    }
    const days = this.daysFor(row.tenantId, { startDate, endDate, halfDayStart: Boolean(context.halfDayStart), halfDayEnd: Boolean(context.halfDayEnd) })
    const now = new Date().toISOString()
    db.prepare(
      `INSERT INTO leave_bookings (id, tenant_id, employee_id, request_id, leave_type, start_date, end_date, days, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?)
       ON CONFLICT(request_id) DO UPDATE SET days = excluded.days, status = 'booked', updated_at = excluded.updated_at`,
    ).run(randomUUID(), row.tenantId, employee.id, requestId, String(context.leaveType || 'other'), startDate, endDate, days, now, now)
    // The number the form saved can disagree with the working-day count. The booking is what both
    // apps show, so the request is brought into line with it.
    if (Number(context.days) !== days) {
      context.days = days
      db.prepare(`UPDATE requests SET context_json = ? WHERE id = ?`).run(JSON.stringify(context), requestId)
      const hasTitle = (db.prepare(`PRAGMA table_info(requests)`).all() as Array<{ name: string }>).some((column) => column.name === 'title')
      if (hasTitle) {
        db.prepare(`UPDATE requests SET title = ? WHERE id = ?`).run(`${leaveTypeLabel(context.leaveType)} · ${dayWord(days)}`, requestId)
      }
    }
    return { requestId, leaveType: String(context.leaveType || 'other'), startDate, endDate, days }
  }

  /**
   * Leave approved in the old HR system, brought in from its export. `key` stands in for the request
   * id, so the same row brought in again books nothing twice. Days come from the file when it has
   * them (the old system may count part days), otherwise they are counted like a request.
   */
  public bookImported(
    tenantId: string,
    employeeId: string,
    input: { key: string; leaveType: string; startDate: string; endDate: string; days?: number },
  ): { booked: boolean; days: number } {
    if (!DATE.test(input.startDate) || !DATE.test(input.endDate) || input.endDate < input.startDate) {
      throw new StatusException('Choose the first and last day off.', 400)
    }
    const days =
      input.days !== undefined && input.days >= 0 && input.days <= 366
        ? input.days
        : this.daysFor(tenantId, { startDate: input.startDate, endDate: input.endDate })
    const now = new Date().toISOString()
    const result = this.db()
      .prepare(
        `INSERT INTO leave_bookings (id, tenant_id, employee_id, request_id, leave_type, start_date, end_date, days, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?) ON CONFLICT(request_id) DO NOTHING`,
      )
      .run(randomUUID(), tenantId, employeeId, input.key, input.leaveType, input.startDate, input.endDate, days, now, now)
    return { booked: result.changes > 0, days }
  }

  public hasBooking(key: string): boolean {
    return Boolean(this.db().prepare(`SELECT 1 FROM leave_bookings WHERE request_id = ? LIMIT 1`).get(key))
  }

  /** A cancelled leave request gives its days back. */
  public releaseRequest(requestId: string): void {
    this.db()
      .prepare(`UPDATE leave_bookings SET status = 'cancelled', updated_at = ? WHERE request_id = ? AND status = 'booked'`)
      .run(new Date().toISOString(), requestId)
  }

  public absences(tenantId: string, employeeId: string): AbsenceRecord[] {
    return (
      this.db()
        .prepare(`SELECT * FROM absence_records WHERE tenant_id = ? AND employee_id = ? ORDER BY start_date DESC`)
        .all(tenantId, employeeId) as Array<Record<string, any>>
    ).map(absenceView)
  }

  /** Who is away on a date: booked leave or recorded sickness, by their user id. */
  public awayOn(tenantId: string, date: string): Map<string, 'leave' | 'sick'> {
    const away = new Map<string, 'leave' | 'sick'>()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return away
    const leave = this.db()
      .prepare(
        `SELECT e.user_id AS userId, b.leave_type AS leaveType
           FROM leave_bookings b JOIN employees e ON e.id = b.employee_id
          WHERE b.tenant_id = ? AND b.status = 'booked' AND b.start_date <= ? AND b.end_date >= ?
            AND e.user_id IS NOT NULL`,
      )
      .all(tenantId, date, date) as Array<{ userId: string; leaveType: string }>
    for (const row of leave) away.set(row.userId, row.leaveType === 'sick' ? 'sick' : 'leave')
    const sick = this.db()
      .prepare(
        `SELECT e.user_id AS userId
           FROM absence_records a JOIN employees e ON e.id = a.employee_id
          WHERE a.tenant_id = ? AND a.absence_type = 'sickness' AND a.start_date <= ? AND a.end_date >= ?
            AND e.user_id IS NOT NULL`,
      )
      .all(tenantId, date, date) as Array<{ userId: string }>
    for (const row of sick) away.set(row.userId, 'sick')
    return away
  }

  /** Absence the person's staff record has, for their work file ("Off sick"). */
  public absencesForUser(tenantId: string, userId: string): AbsenceRecord[] {
    const employee = this.db().prepare(`SELECT id FROM employees WHERE tenant_id = ? AND user_id = ?`).get(tenantId, userId) as { id: string } | undefined
    return employee ? this.absences(tenantId, employee.id) : []
  }

  /**
   * The manager records sickness or other absence from the person file. Days are working days,
   * counted like leave. Saving again with the id adds the return-to-work note or corrects dates.
   */
  public saveAbsence(tenantId: string, employeeId: string, input: AbsenceInput, by?: string): AbsenceRecord {
    const db = this.db()
    const employee = db.prepare(`SELECT id FROM employees WHERE id = ? AND tenant_id = ?`).get(employeeId, tenantId)
    if (!employee) throw new StatusException('That person is not on the staff list.', 404)
    const type = input.absenceType || 'sickness'
    if (!ABSENCE_TYPES.includes(type)) throw new StatusException('Choose sickness or other absence.', 400)
    const evidence = input.evidence || 'none'
    if (!ABSENCE_EVIDENCE.includes(evidence)) throw new StatusException('Choose self-certified, fit note or none.', 400)
    const startDate = String(input.startDate || '')
    const endDate = String(input.endDate || startDate)
    if (!DATE.test(startDate) || !DATE.test(endDate)) throw new StatusException('Choose the first and last day off.', 400)
    if (endDate < startDate) throw new StatusException('The last day must be on or after the first day.', 400)
    const days = this.daysFor(tenantId, { startDate, endDate })
    const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max) || null
    const now = new Date().toISOString()
    const id = input.id || randomUUID()
    if (input.id) {
      const updated = db
        .prepare(
          `UPDATE absence_records SET absence_type = ?, start_date = ?, end_date = ?, days = ?, evidence = ?, reason = ?,
             return_to_work_note = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND employee_id = ?`,
        )
        .run(type, startDate, endDate, days, evidence, clean(input.reason, 500), clean(input.returnToWorkNote, 2000), now, id, tenantId, employeeId)
      if (!updated.changes) throw new StatusException('That absence is not on this person’s file.', 404)
    } else {
      db.prepare(
        `INSERT INTO absence_records (id, tenant_id, employee_id, absence_type, start_date, end_date, days, evidence, reason,
           return_to_work_note, recorded_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, tenantId, employeeId, type, startDate, endDate, days, evidence, clean(input.reason, 500), clean(input.returnToWorkNote, 2000), by || null, now, now)
    }
    return absenceView(db.prepare(`SELECT * FROM absence_records WHERE id = ?`).get(id) as Record<string, any>)
  }

  public deleteAbsence(tenantId: string, employeeId: string, absenceId: string): void {
    const removed = this.db().prepare(`DELETE FROM absence_records WHERE id = ? AND tenant_id = ? AND employee_id = ?`).run(absenceId, tenantId, employeeId)
    if (!removed.changes) throw new StatusException('That absence is not on this person’s file.', 404)
  }
}

export type AbsenceType = 'sickness' | 'other'
export type AbsenceEvidence = 'self_certified' | 'fit_note' | 'none'
const ABSENCE_TYPES: AbsenceType[] = ['sickness', 'other']
const ABSENCE_EVIDENCE: AbsenceEvidence[] = ['self_certified', 'fit_note', 'none']

export interface AbsenceInput {
  id?: string
  absenceType?: AbsenceType
  startDate: string
  endDate?: string
  evidence?: AbsenceEvidence
  reason?: string
  returnToWorkNote?: string
}

export interface AbsenceRecord {
  id: string
  employeeId: string
  absenceType: AbsenceType
  startDate: string
  endDate: string
  days: number
  evidence: AbsenceEvidence
  reason?: string
  returnToWorkNote?: string
  createdAt: string
}

function absenceView(row: Record<string, any>): AbsenceRecord {
  return {
    id: row.id,
    employeeId: row.employee_id,
    absenceType: row.absence_type,
    startDate: row.start_date,
    endDate: row.end_date,
    days: Number(row.days) || 0,
    evidence: row.evidence,
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.return_to_work_note ? { returnToWorkNote: row.return_to_work_note } : {}),
    createdAt: row.created_at,
  }
}

export const leaveService = new LeaveService()
