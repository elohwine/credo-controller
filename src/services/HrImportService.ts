/**
 * Staff details and holiday/absence brought in from the old HR system (SenseHR's employee and
 * absence reports, saved as CSV).
 *
 * Rules the rest of the platform relies on:
 *  - A person is matched to the staff list by staff number, then email, then phone, then name; no
 *    second record is made for someone already there. Anyone new is added with pay left at 0.
 *  - Only cells the file fills in are written; each change lands in the person's employment history
 *    through `PayrollService.saveEmployee`, the same save the staff form uses.
 *  - Holiday allowance and days carried over go to this holiday year (`LeaveService.setEntitlement`).
 *  - Approved holiday comes off the allowance (`LeaveService.bookImported`); other leave kinds are
 *    booked under their kind; sickness and anything else go on the absence record. Declined,
 *    cancelled and still-waiting requests are left out.
 *  - Bringing the same file in again adds nothing.
 *  - The records come from a `PeopleAdapter` (today SenseHR's report files). Each person and each
 *    absence keeps its outside id against what it became here (`ConnectedCapabilityService.link`),
 *    and each file is one sync run.
 */
import {
  HR_IMPORT_KIND_INFO,
  type HrImportKind,
  type OldSystemImportPreview,
  type OldSystemImportResult,
  type OldSystemImportRow,
} from '../config/accountsImport'
import type { ConnectedCapability } from '../config/connectedCapabilities'
import { StatusException } from '../errors'
import { senseHrFileAdapter, splitName } from '../integrations/connected/senseHrFile'
import type { ExternalBatch, PeopleAdapter } from '../integrations/connected/types'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { squash } from '../utils/importTable'
import { rootLogger } from '../utils/pinoLogger'

import { connectedCapabilityService } from './connected/ConnectedCapabilityService'
import { leaveService } from './LeaveService'
import { payrollService, type Employee, type EmploymentType } from './PayrollService'

const logger = rootLogger.child({ module: 'HrImportService' })

const DATE = /^\d{4}-\d{2}-\d{2}$/

const CAPABILITY: Record<HrImportKind, ConnectedCapability> = { sensehr_staff: 'employee_records', sensehr_absence: 'leave' }

interface StaffRow {
  id: string
  first: string
  last: string
  email: string
  phone: string
  staff: string
}

type Linked = { externalId: string; type: string; id: string }

function employmentTypeOf(text: string): EmploymentType | undefined {
  const value = text.toLowerCase()
  if (!value) return undefined
  if (/zero/.test(value)) return 'zero_hours'
  if (/part/.test(value)) return 'part_time'
  if (/fixed|temporary|temp\b/.test(value)) return 'fixed_term'
  if (/contractor|freelance|self|consult|agency/.test(value)) return 'contractor'
  if (/full|permanent/.test(value)) return 'full_time'
  return undefined
}

/** Where a row of the absence report lands. */
function absenceKind(text: string): { leaveType?: string; absenceType?: 'sickness' | 'other' } {
  const value = text.toLowerCase()
  if (/holiday|annual|vacation/.test(value)) return { leaveType: 'annual' }
  if (/sick|ill/.test(value)) return { absenceType: 'sickness' }
  if (/maternity|adoption/.test(value)) return { leaveType: 'maternity' }
  if (/paternity|shared parental|parental/.test(value)) return { leaveType: 'paternity' }
  if (/compassion|bereave|family|dependant/.test(value)) return { leaveType: 'family' }
  if (/study|training|exam/.test(value)) return { leaveType: 'study' }
  if (/unpaid/.test(value)) return { leaveType: 'unpaid' }
  return { absenceType: 'other' }
}

const lastDigits = (phone: string) => phone.replace(/\D/g, '').slice(-9)

export class HrImportService {
  private db() {
    return DatabaseManager.getDatabase()
  }

  /** The adapter for a file the office brought in. */
  public fileAdapter(content: string): PeopleAdapter {
    return senseHrFileAdapter(content)
  }

  private batch<T>(read: () => ExternalBatch<T>): ExternalBatch<T> {
    try {
      return read()
    } catch (error: any) {
      throw new StatusException(error?.message || 'The file could not be read.', 400)
    }
  }

  private staffList(tenantId: string): StaffRow[] {
    return (
      this.db()
        .prepare(`SELECT id, first_name, last_name, email, phone, staff_number FROM employees WHERE tenant_id = ?`)
        .all(tenantId) as Array<Record<string, string | null>>
    ).map((row) => ({
      id: String(row.id),
      first: String(row.first_name || ''),
      last: String(row.last_name || ''),
      email: String(row.email || '').toLowerCase(),
      phone: lastDigits(String(row.phone || '')),
      staff: String(row.staff_number || '').toUpperCase(),
    }))
  }

  private find(staff: StaffRow[], who: { staffNumber?: string; email?: string; phone?: string; first: string; last: string }): StaffRow | undefined {
    const number = String(who.staffNumber || '').toUpperCase()
    if (number) {
      const byNumber = staff.find((row) => row.staff === number)
      if (byNumber) return byNumber
    }
    const email = String(who.email || '').toLowerCase()
    if (email) {
      const byEmail = staff.find((row) => row.email === email)
      if (byEmail) return byEmail
    }
    const phone = lastDigits(String(who.phone || ''))
    if (phone.length >= 9) {
      const byPhone = staff.find((row) => row.phone === phone)
      if (byPhone) return byPhone
    }
    const name = squash(`${who.first}${who.last}`)
    if (!name) return undefined
    const byName = staff.filter((row) => squash(`${row.first}${row.last}`) === name)
    return byName.length === 1 ? byName[0] : undefined
  }

  private info(kind: HrImportKind) {
    const info = HR_IMPORT_KIND_INFO.find((entry) => entry.kind === kind)
    if (!info) throw new StatusException('Choose staff details or holiday and absence.', 400)
    return info
  }

  // ─── Staff details ──────────────────────────────────────────────────────

  private async staffPlan(tenantId: string, adapter: PeopleAdapter, apply: boolean) {
    const info = this.info('sensehr_staff')
    const { understood, ignored, missing, records } = this.batch(() => adapter.people())
    const staff = this.staffList(tenantId)
    const rows: OldSystemImportRow[] = []
    const linked: Linked[] = []
    const failed: Array<{ externalId: string; error: string }> = []
    const managers: Array<{ employeeId: string; manager: string; row: number }> = []
    const cap = leaveService.policy(tenantId).carryOverDays
    const today = new Date().toISOString().slice(0, 10)
    const seen = new Set<string>()
    let added = 0
    for (const person of records) {
      const { row, first, last, email, phone, staffNumber } = person
      const summary = [`${first} ${last}`.trim() || email || staffNumber, person.jobTitle].filter(Boolean).join(' · ')
      const problem = (text: string) => rows.push({ row, status: 'problem', summary, problem: text })
      const key = squash(`${staffNumber}|${email}|${first}${last}`)
      if (seen.has(key)) {
        problem('In the file twice.')
        continue
      }
      seen.add(key)
      if (!first || !last) {
        problem('Needs a first and last name.')
        continue
      }
      const { startDate, endDate, hours: hoursCell, entitlement: entitlementCell, carried: carriedCell } = person
      if (startDate === null || endDate === null) {
        problem('A date we could not read.')
        continue
      }
      const typeText = person.contractText
      const employmentType = employmentTypeOf(typeText)
      if (hoursCell === null || entitlementCell === null || carriedCell === null) {
        problem('A number we could not read.')
        continue
      }
      if (typeof hoursCell === 'number' && hoursCell > 80) {
        problem('More than 80 hours a week.')
        continue
      }
      const notes: string[] = []
      if (typeText && !employmentType) notes.push(`Contract "${typeText}" left for you to set.`)
      let entitled = typeof entitlementCell === 'number' ? entitlementCell : undefined
      if (entitled !== undefined && entitled > 60) {
        notes.push('Holiday allowance looks like hours, so it was left for you to set.')
        entitled = undefined
      }
      let carried = typeof carriedCell === 'number' ? carriedCell : undefined
      if (carried !== undefined && carried > cap) {
        notes.push(cap > 0 ? `Carried over ${carried} days; your rules allow ${cap}.` : `Carried over ${carried} days; your holiday rules do not carry days over.`)
        carried = undefined
      }
      const leaving = Boolean(endDate && endDate <= today)
      const updates: Partial<Employee> = {
        ...(email ? { email } : {}),
        ...(phone ? { phone } : {}),
        ...(person.jobTitle ? { jobTitle: person.jobTitle } : {}),
        ...(person.department ? { department: person.department } : {}),
        ...(startDate ? { startDate } : {}),
        ...(employmentType ? { employmentType } : {}),
        ...(typeof hoursCell === 'number' ? { contractedHours: hoursCell } : {}),
        ...(leaving ? { status: 'terminated' as const } : {}),
      }
      const match = this.find(staff, { staffNumber, email, phone, first, last })
      const existing = match ? await payrollService.getEmployee(match.id) : null
      const changed = existing
        ? (Object.entries(updates) as Array<[keyof Employee, unknown]>).filter(([field, value]) => String(existing[field] ?? '') !== String(value ?? ''))
        : []
      const balance = existing ? leaveService.balance(tenantId, existing.id) : undefined
      const allowanceChanges =
        (entitled !== undefined && (!balance?.overridden || balance.entitled !== entitled)) || (carried !== undefined && balance?.carried !== carried)
      const manager = person.lineManager
      const managerNames = manager ? splitName(manager) : undefined
      const bossNow = managerNames ? this.find(staff, managerNames) : undefined
      const managerChanges = Boolean(manager) && (!existing || !bossNow || existing.lineManagerId !== bossNow.id)
      if (existing && !changed.length && !allowanceChanges && !managerChanges) {
        if (apply) linked.push({ externalId: person.externalId, type: 'employee', id: existing.id })
        rows.push({ row, status: 'exists', summary, note: notes.join(' ') || undefined })
        continue
      }
      notes.unshift(
        existing
          ? changed.length || allowanceChanges
            ? `Updates ${[...changed.map(([field]) => FIELD_WORDS[field] || String(field)), ...(allowanceChanges ? ['holiday allowance'] : [])].join(', ')}.`
            : 'Sets the line manager.'
          : 'New to the staff list; pay left at 0 for you to set.',
      )
      if (leaving) notes.push(`Left on ${endDate}.`)
      const result: OldSystemImportRow = { row, status: 'new', summary, note: notes.join(' ') }
      if (apply) {
        try {
          const saved = await payrollService.saveEmployee({
            ...(existing || { firstName: first, lastName: last, baseSalary: 0, staffNumber: staffNumber || undefined }),
            ...updates,
            id: existing?.id,
            tenantId,
            firstName: existing?.firstName || first,
            lastName: existing?.lastName || last,
            baseSalary: existing?.baseSalary ?? 0,
          })
          if (!existing) staff.push({ id: saved.id, first, last, email: email.toLowerCase(), phone: lastDigits(phone), staff: String(saved.staffNumber || '').toUpperCase() })
          if (entitled !== undefined || carried !== undefined) {
            leaveService.setEntitlement(tenantId, saved.id, {
              ...(entitled !== undefined ? { entitledDays: entitled } : {}),
              ...(carried !== undefined ? { carriedDays: carried } : {}),
              note: 'Brought in from SenseHR',
            })
          }
          if (managerChanges) managers.push({ employeeId: saved.id, manager, row })
          linked.push({ externalId: person.externalId, type: 'employee', id: saved.id })
          added += 1
        } catch (error: any) {
          logger.warn({ tenantId, row, error: error?.message }, 'SenseHR staff row skipped')
          failed.push({ externalId: person.externalId, error: error?.message || 'Could not be saved.' })
          rows.push({ row, status: 'problem', summary, problem: error?.message || 'Could not be saved.' })
          continue
        }
      } else {
        if (!existing) staff.push({ id: `new:${row}`, first, last, email: email.toLowerCase(), phone: lastDigits(phone), staff: staffNumber })
        if (managerChanges) managers.push({ employeeId: existing?.id || '', manager, row })
      }
      rows.push(result)
    }
    // Line managers are matched once everyone in the file is on the staff list.
    for (const link of managers) {
      const { first, last } = splitName(link.manager)
      const boss = this.find(staff, { first, last })
      const target = rows.find((entry) => entry.row === link.row)
      if (!boss) {
        if (target && target.status !== 'problem') target.note = `${target.note || ''} Line manager "${link.manager}" is not on the staff list.`.trim()
        continue
      }
      if (!apply || !link.employeeId || boss.id === link.employeeId) continue
      const person = await payrollService.getEmployee(link.employeeId)
      if (person && person.lineManagerId !== boss.id) {
        await payrollService.saveEmployee({ ...person, lineManagerId: boss.id, tenantId })
      }
    }
    return { info, understood, ignored, missing, rows, added, linked, failed }
  }

  // ─── Holiday and absence ────────────────────────────────────────────────

  private absencePlan(tenantId: string, adapter: PeopleAdapter, apply: boolean) {
    const info = this.info('sensehr_absence')
    const { understood, ignored, missing, records } = this.batch(() => adapter.absences())
    const system = adapter.provider === 'sensehr' ? 'SenseHR' : 'the HR system'
    const staff = this.staffList(tenantId)
    const rows: OldSystemImportRow[] = []
    const linked: Linked[] = []
    const failed: Array<{ externalId: string; error: string }> = []
    let added = 0
    let holidayDays = 0
    for (const spell of records) {
      const { row, first, last, typeText, start, end } = spell
      const name = `${first} ${last}`.trim() || spell.email || spell.staffNumber
      const summary = [name, typeText, start && end ? (start === end ? start : `${start} to ${end}`) : ''].filter(Boolean).join(' · ')
      const problem = (text: string) => rows.push({ row, status: 'problem', summary, problem: text })
      if (spell.state === 'declined') {
        problem(`Declined in ${system}.`)
        continue
      }
      if (spell.state === 'cancelled') {
        problem(`Cancelled in ${system}.`)
        continue
      }
      if (spell.state === 'pending') {
        problem(`Still waiting for approval in ${system}. Ask them to request it here.`)
        continue
      }
      if (!start || !end || !DATE.test(start) || !DATE.test(end) || end < start) {
        problem('Needs a first and last day we can read.')
        continue
      }
      const person = this.find(staff, { staffNumber: spell.staffNumber, email: spell.email, first, last })
      if (!person) {
        problem('Not on the staff list. Bring in staff details first.')
        continue
      }
      const days = typeof spell.days === 'number' ? spell.days : undefined
      const kind = absenceKind(typeText)
      if (kind.leaveType) {
        const key = `sensehr:${person.id}:${kind.leaveType}:${start}:${end}`
        if (leaveService.hasBooking(key)) {
          if (apply) linked.push({ externalId: spell.externalId, type: 'leave_booking', id: key })
          rows.push({ row, status: 'exists', summary })
          continue
        }
        const counted = days ?? leaveService.daysFor(tenantId, { startDate: start, endDate: end })
        if (kind.leaveType === 'annual') holidayDays += counted
        if (apply) {
          try {
            leaveService.bookImported(tenantId, person.id, { key, leaveType: kind.leaveType, startDate: start, endDate: end, days })
            linked.push({ externalId: spell.externalId, type: 'leave_booking', id: key })
            added += 1
          } catch (error: any) {
            failed.push({ externalId: spell.externalId, error: error?.message || 'Could not be booked.' })
            problem(error?.message || 'Could not be booked.')
            continue
          }
        }
        rows.push({
          row,
          status: 'new',
          summary,
          note: kind.leaveType === 'annual' ? `${counted} day${counted === 1 ? '' : 's'} off their holiday allowance.` : 'Booked as leave; does not use the holiday allowance.',
        })
        continue
      }
      const already = this.db()
        .prepare(`SELECT id FROM absence_records WHERE tenant_id = ? AND employee_id = ? AND start_date = ? AND end_date = ? AND absence_type = ? LIMIT 1`)
        .get(tenantId, person.id, start, end, kind.absenceType) as { id: string } | undefined
      if (already) {
        if (apply) linked.push({ externalId: spell.externalId, type: 'absence_record', id: already.id })
        rows.push({ row, status: 'exists', summary })
        continue
      }
      if (apply) {
        try {
          const saved = leaveService.saveAbsence(tenantId, person.id, {
            absenceType: kind.absenceType,
            startDate: start,
            endDate: end,
            evidence: 'none',
            reason: [kind.absenceType === 'other' ? typeText : '', spell.notes, `Brought in from ${system}`].filter(Boolean).join(' · '),
          })
          linked.push({ externalId: spell.externalId, type: 'absence_record', id: saved.id })
          added += 1
        } catch (error: any) {
          failed.push({ externalId: spell.externalId, error: error?.message || 'Could not be saved.' })
          problem(error?.message || 'Could not be saved.')
          continue
        }
      }
      rows.push({ row, status: 'new', summary, note: kind.absenceType === 'sickness' ? 'Goes on their file as sickness.' : 'Goes on their file as other absence.' })
    }
    return { info, understood, ignored, missing, rows, added, holidayDays, linked, failed }
  }

  private counts(rows: OldSystemImportRow[]) {
    return {
      total: rows.length,
      new: rows.filter((row) => row.status === 'new').length,
      exists: rows.filter((row) => row.status === 'exists').length,
      problem: rows.filter((row) => row.status === 'problem').length,
    }
  }

  public async preview(tenantId: string, kind: HrImportKind, source: string | PeopleAdapter): Promise<OldSystemImportPreview<HrImportKind>> {
    const adapter = typeof source === 'string' ? this.fileAdapter(source) : source
    if (kind === 'sensehr_staff') {
      const plan = await this.staffPlan(tenantId, adapter, false)
      const counts = this.counts(plan.rows)
      return {
        kind,
        label: plan.info.label,
        understood: plan.understood,
        ignored: plan.ignored,
        missing: plan.missing,
        counts,
        rows: plan.rows.sort((a, b) => a.row - b.row),
        facts: [{ label: 'People to add or update', value: String(counts.new) }],
      }
    }
    this.info(kind)
    const plan = this.absencePlan(tenantId, adapter, false)
    return {
      kind,
      label: plan.info.label,
      understood: plan.understood,
      ignored: plan.ignored,
      missing: plan.missing,
      counts: this.counts(plan.rows),
      rows: plan.rows,
      facts: [{ label: 'Holiday days to take off allowances', value: String(plan.holidayDays) }],
    }
  }

  public async commit(tenantId: string, kind: HrImportKind, source: string | PeopleAdapter, userId?: string): Promise<OldSystemImportResult<HrImportKind>> {
    const adapter = typeof source === 'string' ? this.fileAdapter(source) : source
    this.info(kind)
    const plan = kind === 'sensehr_staff' ? await this.staffPlan(tenantId, adapter, true) : this.absencePlan(tenantId, adapter, true)
    if (plan.missing.length) throw new StatusException(`The file needs a ${plan.missing.join(' and a ')} column.`, 400)
    const ref = (externalId: string) => ({
      orgTenantId: tenantId,
      provider: adapter.provider,
      capability: CAPABILITY[kind],
      externalType: kind === 'sensehr_staff' ? 'employee' : 'absence',
      externalId,
    })
    for (const link of plan.linked) connectedCapabilityService.link(ref(link.externalId), { type: link.type, id: link.id })
    for (const miss of plan.failed) connectedCapabilityService.failed(ref(miss.externalId), miss.error)
    const rows = plan.rows.sort((a, b) => a.row - b.row)
    const result = {
      kind,
      label: plan.info.label,
      added: plan.added,
      alreadyThere: rows.filter((row) => row.status === 'exists').length,
      problems: rows.filter((row) => row.status === 'problem').length,
      rows,
      facts: [],
    }
    connectedCapabilityService.recordRun({
      orgTenantId: tenantId,
      provider: adapter.provider,
      capability: CAPABILITY[kind],
      how: adapter.how,
      kind,
      added: result.added,
      alreadyThere: result.alreadyThere,
      problems: result.problems,
      userId,
    })
    return result
  }
}

const FIELD_WORDS: Partial<Record<keyof Employee, string>> = {
  email: 'email',
  phone: 'phone',
  jobTitle: 'job title',
  department: 'department',
  startDate: 'start date',
  employmentType: 'contract',
  contractedHours: 'hours',
  status: 'leaving date',
}

export const hrImportService = new HrImportService()
