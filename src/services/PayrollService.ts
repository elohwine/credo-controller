/* eslint-disable @typescript-eslint/explicit-member-accessibility */
/**
 * Payroll Service
 * Handles employee management, payroll calculation, and payslip generation.
 * Supports plugin architecture for statutory deductions (NSSA, PAYE).
 */

import { randomUUID } from 'crypto'

import { DatabaseManager } from '../persistence/DatabaseManager'
import { rootLogger } from '../utils/pinoLogger'

import { businessTransactionService } from './BusinessTransactionService'
import { credentialIssuanceService } from './CredentialIssuanceService'
import { orgBrandService } from './OrgBrandService'
import { matchStaffName } from '../config/staffNames'
import { normalizeContactPhone } from './ssi/contactHash'
import { NSSACalculator, PAYECalculator } from './payroll/plugins/StatutoryPlugins'

const logger = rootLogger.child({ module: 'PayrollService' })

/** The organisation's name for its payslips. */
function employerName(orgTenantId: string): string {
  const db = DatabaseManager.getDatabase()
  for (const sql of [
    'SELECT name FROM organizations WHERE tenant_id = ? LIMIT 1',
    'SELECT label AS name FROM tenants WHERE id = ? LIMIT 1',
  ]) {
    try {
      const name = String((db.prepare(sql).get(orgTenantId) as { name?: string } | undefined)?.name || '').trim()
      if (name) return name
    } catch {
      // Older databases may not have this table.
    }
  }
  return ''
}

/** "SGK Construction" gives SGK, "Acme Facilities Ltd" gives AF. */
function staffNumberPrefix(orgTenantId: string): string {
  const db = DatabaseManager.getDatabase()
  let name = ''
  for (const sql of [
    'SELECT name FROM organizations WHERE tenant_id = ? LIMIT 1',
    'SELECT label AS name FROM tenants WHERE id = ? LIMIT 1',
  ]) {
    try {
      name = String((db.prepare(sql).get(orgTenantId) as { name?: string } | undefined)?.name || '').trim()
      if (name) break
    } catch {
      continue
    }
  }
  const words = name.split(/[^A-Za-z0-9]+/).filter(Boolean)
  const first = words[0] || ''
  if (/^[A-Z][A-Z0-9]{1,4}$/.test(first)) return first
  const initials = words
    .filter((word) => !/^(ltd|limited|plc|llc|inc|co|the|and|of)$/i.test(word))
    .map((word) => word[0].toUpperCase())
    .join('')
    .slice(0, 4)
  return initials.length >= 2 ? initials : 'EMP'
}

/**
 * The next free staff number for an organisation, continuing its numbering (SGK001, SGK002...).
 * Given to anyone added without one.
 */
export function nextStaffNumber(orgTenantId: string): string {
  const db = DatabaseManager.getDatabase()
  const prefix = staffNumberPrefix(orgTenantId)
  const numbers = (
    db
      .prepare('SELECT staff_number AS n FROM employees WHERE tenant_id = ? AND staff_number IS NOT NULL')
      .all(orgTenantId) as Array<{ n: string }>
  ).map((row) => String(row.n).toUpperCase())
  const taken = new Set(numbers)
  const pattern = new RegExp(`^${prefix}-?(\\d+)$`)
  let highest = 0
  let width = 3
  for (const number of numbers) {
    const match = pattern.exec(number)
    if (!match) continue
    highest = Math.max(highest, Number(match[1]))
    width = Math.max(width, match[1].length)
  }
  let next = highest + 1
  while (taken.has(`${prefix}${String(next).padStart(width, '0')}`)) next += 1
  return `${prefix}${String(next).padStart(width, '0')}`
}

function employeeFromRow(row: any): Employee {
  let skills: string[] = []
  try {
    const parsed = JSON.parse(row.skills_json || '[]')
    skills = Array.isArray(parsed) ? parsed.map((skill) => String(skill)) : []
  } catch {
    skills = []
  }
  let qualifications: EmployeeQualification[] = []
  try {
    const parsed = JSON.parse(row.qualifications_json || '[]')
    qualifications = Array.isArray(parsed)
      ? parsed
          .filter((item) => item && typeof item.name === 'string')
          .map((item) => ({
            name: item.name,
            ...(item.expiresAt ? { expiresAt: String(item.expiresAt) } : {}),
            ...(item.issuer ? { issuer: String(item.issuer) } : {}),
          }))
      : []
  } catch {
    qualifications = []
  }
  return {
    id: row.id,
    tenantId: row.tenant_id,
    did: row.did,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    phone: row.phone,
    baseSalary: row.base_salary,
    currency: row.currency,
    nssaNumber: row.nssa_number,
    tin: row.tin,
    staffNumber: row.staff_number || undefined,
    skills,
    qualifications,
    userId: row.user_id || undefined,
    branch: row.branch || undefined,
    legacyUsername: row.legacy_username || undefined,
    intendedRole: row.intended_role || undefined,
    startDate: row.start_date || undefined,
    jobTitle: row.job_title || undefined,
    department: row.department || undefined,
    employmentType: row.employment_type || undefined,
    lineManagerId: row.line_manager_id || undefined,
    emergencyContactName: row.emergency_contact_name || undefined,
    emergencyContactPhone: row.emergency_contact_phone || undefined,
    contractedHours: row.contracted_hours ?? undefined,
    status: row.status,
    createdAt: row.created_at,
  }
}

export interface EmployeeQualification {
  name: string
  expiresAt?: string
  issuer?: string
}

export interface Employee {
  id: string
  tenantId: string
  did?: string
  firstName: string
  lastName: string
  email?: string
  phone?: string
  baseSalary: number
  currency: string
  nssaNumber?: string
  tin?: string
  /** The attendant's number. Unique in the organisation. */
  staffNumber?: string
  skills?: string[]
  qualifications?: EmployeeQualification[]
  /** The team account this employee uses, so their jobs, leave and van can be listed. */
  userId?: string
  branch?: string
  /** Login name in the office's old job system, so imported jobs show who did them. */
  legacyUsername?: string
  /** The app role they start on when invited, e.g. manager for office users. */
  intendedRole?: string
  /** YYYY-MM-DD */
  startDate?: string
  jobTitle?: string
  department?: string
  employmentType?: EmploymentType
  /** Another employee's id. */
  lineManagerId?: string
  emergencyContactName?: string
  emergencyContactPhone?: string
  /** Hours a week in the contract; holiday is pro-rated from it. */
  contractedHours?: number
  status: 'active' | 'terminated' | 'on_leave'
  createdAt: string
}

export type EmploymentType = 'full_time' | 'part_time' | 'zero_hours' | 'fixed_term' | 'contractor'
export const EMPLOYMENT_TYPES: EmploymentType[] = ['full_time', 'part_time', 'zero_hours', 'fixed_term', 'contractor']

export interface EmployeeHistoryEntry {
  field: string
  oldValue?: string
  newValue?: string
  changedBy?: string
  changedAt: string
}

/** Fields whose every change is kept, with who changed them. */
const HISTORY_FIELDS: Array<[column: string, label: string]> = [
  ['job_title', 'Job title'],
  ['department', 'Department'],
  ['employment_type', 'Employment type'],
  ['start_date', 'Start date'],
  ['line_manager_id', 'Line manager'],
  ['contracted_hours', 'Contracted hours'],
  ['base_salary', 'Salary'],
  ['status', 'Status'],
  ['emergency_contact_name', 'Emergency contact'],
  ['emergency_contact_phone', 'Emergency contact phone'],
]

export interface PayrollRun {
  id: string
  tenantId: string
  period: string
  status: 'draft' | 'processing' | 'completed' | 'paid'
  totalGross: number
  totalNet: number
  totalNssa?: number
  totalPaye?: number
  totalAidsLevy?: number
  runVcId?: string
  createdAt: string
}

export interface Payslip {
  id: string
  runId: string
  employeeId: string
  period: string
  grossAmount: number
  deductions: {
    nssa: number
    paye: number
    aids_levy: number
    other: number
  }
  netAmount: number
  currency: string
  payslipVcId?: string
  status: string
  createdAt: string
}

export interface TaxCompliance {
  id: string
  tenantId: string
  taxType: 'NSSA' | 'PAYE' | 'AIDS_LEVY' | 'ZIMRA'
  period: string
  amount: number
  currency: string
  filingDate?: string
  referenceNumber?: string
  status: 'pending' | 'filed' | 'confirmed' | 'rejected'
  relatedPayrollRunId?: string
  complianceVcId?: string
  createdAt: string
}

export class PayrollService {
  /**
   * Create or update an employee record
   */
  async saveEmployee(
    employee: Partial<Employee> & { firstName: string; lastName: string; baseSalary: number },
    changedBy?: string,
  ): Promise<Employee> {
    const db = DatabaseManager.getDatabase()
    const id = employee.id || this.importedStaffId(employee) || `EMP-${randomUUID()}`
    const now = new Date().toISOString()
    const tenantId = employee.tenantId || 'default'
    // Editing a record keeps the date it was first added.
    const existing = db.prepare('SELECT * FROM employees WHERE id = ? AND tenant_id = ?').get(id, tenantId) as
      | Record<string, any>
      | undefined
    if (employee.id && !existing) {
      const other = db.prepare('SELECT tenant_id FROM employees WHERE id = ?').get(id) as
        | { tenant_id: string }
        | undefined
      if (other && other.tenant_id !== tenantId) throw new Error('That employee belongs to another organisation')
    }

    // Left blank, they keep the number they have or are given the next one.
    const staffNumber =
      String(employee.staffNumber || '')
        .trim()
        .toUpperCase() ||
      existing?.staff_number ||
      nextStaffNumber(tenantId)
    const userId = String(employee.userId || '').trim() || null
    if (staffNumber) {
      const taken = db
        .prepare('SELECT id FROM employees WHERE tenant_id = ? AND staff_number = ? AND id <> ?')
        .get(tenantId, staffNumber, id) as { id: string } | undefined
      if (taken) throw new Error(`Staff number ${staffNumber} is already in use`)
    }
    if (userId) {
      const member = db
        .prepare(`SELECT user_id FROM org_memberships WHERE org_tenant_id = ? AND user_id = ? AND status != 'inactive'`)
        .get(tenantId, userId) as { user_id: string } | undefined
      if (!member) throw new Error('Link a person who is already on the team')
      const linked = db
        .prepare('SELECT id FROM employees WHERE tenant_id = ? AND user_id = ? AND id <> ?')
        .get(tenantId, userId, id) as { id: string } | undefined
      if (linked) throw new Error('That team account is already linked to an employee')
    }
    const skillsByKey = new Map<string, string>()
    for (const skill of employee.skills || []) {
      const name = String(skill || '')
        .trim()
        .slice(0, 60)
      if (name && !skillsByKey.has(name.toLowerCase())) skillsByKey.set(name.toLowerCase(), name)
    }
    const skills = Array.from(skillsByKey.values()).slice(0, 20)
    const previousQualifications = (() => {
      try {
        const parsed = JSON.parse(existing?.qualifications_json || '[]')
        return Array.isArray(parsed) ? parsed : []
      } catch {
        return []
      }
    })()
    const qualifications = this.normalizeQualifications(employee.qualifications ?? previousQualifications)
    const profile = this.normalizeProfile(tenantId, id, employee, existing)

    const record = {
      id,
      tenant_id: tenantId,
      did: employee.did || null,
      first_name: employee.firstName,
      last_name: employee.lastName,
      email: employee.email || null,
      phone: employee.phone || null,
      base_salary: employee.baseSalary,
      currency: employee.currency || orgBrandService.currency(tenantId),
      nssa_number: employee.nssaNumber || null,
      tin: employee.tin || null,
      staff_number: staffNumber,
      skills_json: JSON.stringify(skills),
      qualifications_json: JSON.stringify(qualifications),
      user_id: userId,
      // Not edited from the staff form, so a save keeps what the import set.
      branch: (employee.branch ?? existing?.branch) || null,
      legacy_username: (employee.legacyUsername ?? existing?.legacy_username) || null,
      intended_role: (employee.intendedRole ?? existing?.intended_role) || null,
      ...profile,
      status: employee.status || 'active',
      created_at: existing?.created_at || now,
      updated_at: now,
    }

    db.transaction(() => {
      db.prepare(
        `
            INSERT OR REPLACE INTO employees 
            (id, tenant_id, did, first_name, last_name, email, phone, base_salary, currency, nssa_number, tin, staff_number, skills_json, qualifications_json, user_id, branch, legacy_username, intended_role,
             start_date, job_title, department, employment_type, line_manager_id, emergency_contact_name, emergency_contact_phone, contracted_hours, status, created_at, updated_at)
            VALUES (@id, @tenant_id, @did, @first_name, @last_name, @email, @phone, @base_salary, @currency, @nssa_number, @tin, @staff_number, @skills_json, @qualifications_json, @user_id, @branch, @legacy_username, @intended_role,
             @start_date, @job_title, @department, @employment_type, @line_manager_id, @emergency_contact_name, @emergency_contact_phone, @contracted_hours, @status, @created_at, @updated_at)
        `,
      ).run(record)
      if (existing) {
        const insert = db.prepare(
          `INSERT INTO employee_history (id, tenant_id, employee_id, field, old_value, new_value, changed_by, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        for (const [column, label] of HISTORY_FIELDS) {
          const before = existing[column] ?? null
          const after = (record as Record<string, unknown>)[column] ?? null
          if (String(before ?? '') !== String(after ?? '')) {
            insert.run(randomUUID(), tenantId, id, label, before === null ? null : String(before), after === null ? null : String(after), changedBy || null, now)
          }
        }
      }
    })()

    const saved = await this.getEmployee(id)
    if (!saved) throw new Error('Failed to save employee')
    return saved
  }

  /** Employment details: a field left out keeps what is saved, an empty one clears it. */
  private normalizeProfile(tenantId: string, id: string, input: Partial<Employee>, existing?: Record<string, any>) {
    const pick = (value: unknown, column: string, max = 100): string | null => {
      if (value === undefined) return existing?.[column] ?? null
      const text = String(value ?? '').trim().slice(0, max)
      return text || null
    }
    const startDate = pick(input.startDate, 'start_date', 10)
    if (startDate && (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || Number.isNaN(new Date(`${startDate}T00:00:00Z`).getTime()))) {
      throw new Error('The start date must be a valid YYYY-MM-DD date')
    }
    const employmentType = pick(input.employmentType, 'employment_type', 20)
    if (employmentType && !EMPLOYMENT_TYPES.includes(employmentType as EmploymentType)) {
      throw new Error('Choose full time, part time, zero hours, fixed term or contractor')
    }
    const lineManagerId = pick(input.lineManagerId, 'line_manager_id', 80)
    if (lineManagerId) {
      if (lineManagerId === id) throw new Error('Someone cannot be their own line manager')
      const manager = DatabaseManager.getDatabase()
        .prepare('SELECT id FROM employees WHERE id = ? AND tenant_id = ?')
        .get(lineManagerId, tenantId)
      if (!manager) throw new Error('Choose a line manager from this organisation')
    }
    let contractedHours: number | null = existing?.contracted_hours ?? null
    if (input.contractedHours !== undefined) {
      const raw = input.contractedHours as unknown
      contractedHours = raw === null || raw === '' ? null : Number(raw)
      if (contractedHours !== null && (!Number.isFinite(contractedHours) || contractedHours < 0 || contractedHours > 80)) {
        throw new Error('Contracted hours must be between 0 and 80 a week')
      }
    }
    return {
      start_date: startDate,
      job_title: pick(input.jobTitle, 'job_title'),
      department: pick(input.department, 'department'),
      employment_type: employmentType,
      line_manager_id: lineManagerId,
      emergency_contact_name: pick(input.emergencyContactName, 'emergency_contact_name'),
      emergency_contact_phone: pick(input.emergencyContactPhone, 'emergency_contact_phone', 40),
      contracted_hours: contractedHours,
    }
  }

  /** Every change to someone's employment details, newest first. */
  employeeHistory(tenantId: string, employeeId: string): EmployeeHistoryEntry[] {
    const db = DatabaseManager.getDatabase()
    const names = new Map(
      (db.prepare('SELECT id, first_name, last_name FROM employees WHERE tenant_id = ?').all(tenantId) as Array<Record<string, string>>).map(
        (row) => [row.id, `${row.first_name} ${row.last_name}`.trim()],
      ),
    )
    const rows = db
      .prepare(
        `SELECT h.*, TRIM(e.first_name || ' ' || e.last_name) AS changed_by_name FROM employee_history h
         LEFT JOIN employees e ON e.tenant_id = h.tenant_id AND e.user_id = h.changed_by
         WHERE h.tenant_id = ? AND h.employee_id = ? ORDER BY h.changed_at DESC LIMIT 200`,
      )
      .all(tenantId, employeeId) as Array<Record<string, any>>
    const show = (field: string, value: unknown) =>
      value === null || value === undefined ? undefined : field === 'Line manager' ? names.get(String(value)) || 'Someone who has left' : String(value)
    return rows.map((row) => ({
      field: row.field,
      oldValue: show(row.field, row.old_value),
      newValue: show(row.field, row.new_value),
      changedBy: row.changed_by_name || undefined,
      changedAt: row.changed_at,
    }))
  }

  private normalizeQualifications(input: unknown): EmployeeQualification[] {
    if (!Array.isArray(input)) throw new Error('Qualifications must be a list')
    if (input.length > 20) throw new Error('Add no more than 20 qualifications')
    const qualifications = new Map<string, EmployeeQualification>()
    for (const value of input) {
      if (!value || typeof value !== 'object') throw new Error('Each qualification needs a name')
      const item = value as Record<string, unknown>
      const name = String(item.name || '')
        .trim()
        .slice(0, 100)
      if (!name) throw new Error('Each qualification needs a name')
      const expiresAt = String(item.expiresAt || '').trim()
      if (expiresAt) {
        const parsed = new Date(`${expiresAt}T00:00:00.000Z`)
        if (
          !/^\d{4}-\d{2}-\d{2}$/.test(expiresAt) ||
          Number.isNaN(parsed.getTime()) ||
          parsed.toISOString().slice(0, 10) !== expiresAt
        ) {
          throw new Error(`The expiry date for ${name} must be a valid YYYY-MM-DD date`)
        }
      }
      const issuer = String(item.issuer || '')
        .trim()
        .slice(0, 100)
      const qualification = {
        name,
        ...(expiresAt ? { expiresAt } : {}),
        ...(issuer ? { issuer } : {}),
      }
      qualifications.set(`${name.toLowerCase()}:${expiresAt}`, qualification)
    }
    return [...qualifications.values()]
  }

  async getEmployee(id: string): Promise<Employee | null> {
    const db = DatabaseManager.getDatabase()
    const row = db.prepare('SELECT * FROM employees WHERE id = ?').get(id) as any
    if (!row) return null

    return employeeFromRow(row)
  }

  /**
   * Get employee by email
   */
  async getEmployeeByEmail(email: string): Promise<Employee | null> {
    const db = DatabaseManager.getDatabase()
    const emp = db.prepare('SELECT * FROM employees WHERE email = ?').get(email) as any
    if (!emp) return null

    return employeeFromRow(emp)
  }

  /**
   * A new employee record for someone already imported from the old system uses that row.
   * The imported name is kept: "Admore UK" does not replace Admore Mushayavanhu.
   */
  private importedStaffId(employee: Partial<Employee> & { firstName?: string; lastName?: string }): string | undefined {
    const tenantId = employee.tenantId
    const name = `${employee.firstName || ''} ${employee.lastName || ''}`.trim()
    if (!tenantId || !name || employee.userId === undefined) return undefined
    const db = DatabaseManager.getDatabase()
    const rows = db
      .prepare(
        `SELECT id, first_name, last_name, legacy_username FROM employees
          WHERE tenant_id = ? AND user_id IS NULL AND status != 'terminated' AND legacy_username IS NOT NULL`,
      )
      .all(tenantId) as Array<{ id: string; first_name?: string; last_name?: string; legacy_username?: string }>
    const match = matchStaffName(
      name,
      rows.map((row) => ({ id: row.id, name: `${row.first_name || ''} ${row.last_name || ''}`.trim() })),
    )
    if (!match) return undefined
    const kept = rows.find((row) => row.id === match.id)
    if (kept) {
      employee.firstName = kept.first_name || employee.firstName
      employee.lastName = kept.last_name || employee.lastName || ''
    }
    return match.id
  }

  /**
   * An account opened from an invite, and the imported staff row of the same person, become one
   * row: the imported name, login and staff number, with the account's sign-in. The spare row
   * is closed and no longer linked, so People shows the person once.
   */
  private foldImportedTwins(
    rows: Array<{
      id: string
      first_name?: string | null
      last_name?: string | null
      phone?: string | null
      user_id?: string | null
      legacy_username?: string | null
      status?: string | null
    }>,
  ): void {
    const db = DatabaseManager.getDatabase()
    const accounts = rows.filter((row) => row.user_id && !row.legacy_username && row.status !== 'terminated')
    const imported = rows.filter((row) => !row.user_id && row.legacy_username && row.status !== 'terminated')
    for (const account of accounts) {
      const match = matchStaffName(
        `${account.first_name || ''} ${account.last_name || ''}`.trim(),
        imported.map((row) => ({ id: row.id, name: `${row.first_name || ''} ${row.last_name || ''}`.trim() })),
      )
      if (!match) continue
      const keep = imported.find((row) => row.id === match.id)
      if (!keep) continue
      const phone = keep.phone || account.phone || null
      db.prepare('UPDATE employees SET user_id = ?, phone = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(
        account.user_id,
        phone,
        keep.id,
      )
      db.prepare(
        `UPDATE employees SET user_id = NULL, status = 'terminated', updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      ).run(account.id)
      keep.user_id = account.user_id
      keep.phone = phone
      account.user_id = null
      account.status = 'terminated'
      imported.splice(imported.indexOf(keep), 1)
    }
  }

  /**
   * One list of people. Everyone on the team has an employee record, so People & payroll is
   * the only place a person is added, linked to their app account, given a staff number and
   * skills, and paid. Safe to call again and again.
   *
   * - A team member with no record gets one (no salary yet, so payroll skips them until a
   *   salary is set).
   * - An employee already imported, with the same phone or the same name, is linked, not duplicated.
   * - An account opened under a shorter name is folded back onto the imported person.
   */
  syncTeam(
    tenantId: string,
    members: Array<{ userId: string; displayName?: string; phone?: string; status?: string }>,
  ): number {
    const db = DatabaseManager.getDatabase()
    const rows = db
      .prepare(
        'SELECT id, first_name, last_name, phone, user_id, legacy_username, status FROM employees WHERE tenant_id = ?',
      )
      .all(tenantId) as Array<{
      id: string
      first_name?: string | null
      last_name?: string | null
      phone?: string | null
      user_id?: string | null
      legacy_username?: string | null
      status?: string | null
    }>
    this.foldImportedTwins(rows)
    const linked = new Set(rows.filter((row) => row.user_id).map((row) => String(row.user_id)))
    const loose = rows.filter((row) => !row.user_id && row.status !== 'terminated')
    let added = 0
    for (const member of members) {
      if (!member?.userId || member.status === 'inactive' || linked.has(member.userId)) continue
      const phoneKey = normalizeContactPhone(member.phone || '')
      const byPhone = phoneKey ? loose.find((row) => normalizeContactPhone(row.phone || '') === phoneKey) : undefined
      const byName = matchStaffName(
        String(member.displayName || ''),
        loose
          .filter((row) => row.legacy_username)
          .map((row) => ({ id: row.id, name: `${row.first_name || ''} ${row.last_name || ''}`.trim() })),
      )
      const match = byPhone || (byName ? loose.find((row) => row.id === byName.id) : undefined)
      if (match) {
        db.prepare('UPDATE employees SET user_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(
          member.userId,
          match.id,
        )
        match.user_id = member.userId
        loose.splice(loose.indexOf(match), 1)
      } else {
        const name = String(member.displayName || member.phone || 'Team member')
          .replace(/\s+/g, ' ')
          .trim()
        const [first, ...rest] = name.split(' ')
        db.prepare(
          `INSERT INTO employees (id, tenant_id, first_name, last_name, phone, base_salary, currency, status, user_id, staff_number)
           VALUES (?, ?, ?, ?, ?, 0, ?, 'active', ?, ?)`,
        ).run(
          `EMP-${randomUUID()}`,
          tenantId,
          first || 'Team member',
          rest.join(' '),
          member.phone || null,
          orgBrandService.currency(tenantId),
          member.userId,
          nextStaffNumber(tenantId),
        )
        added += 1
      }
      linked.add(member.userId)
    }
    return added
  }

  /** Gives a staff number to everyone added before numbers were given automatically, oldest first. */
  assignMissingStaffNumbers(tenantId: string): number {
    const db = DatabaseManager.getDatabase()
    const missing = db
      .prepare(
        `SELECT id FROM employees WHERE tenant_id = ? AND (staff_number IS NULL OR TRIM(staff_number) = '')
          ORDER BY created_at, rowid`,
      )
      .all(tenantId) as Array<{ id: string }>
    if (!missing.length) return 0
    const update = db.prepare('UPDATE employees SET staff_number = ? WHERE id = ? AND tenant_id = ?')
    db.transaction(() => {
      for (const row of missing) update.run(nextStaffNumber(tenantId), row.id, tenantId)
    })()
    return missing.length
  }

  async listEmployees(tenantId: string = 'default'): Promise<Employee[]> {
    const db = DatabaseManager.getDatabase()
    if (tenantId !== 'default') this.assignMissingStaffNumbers(tenantId)
    const rows = db.prepare('SELECT * FROM employees WHERE tenant_id = ?').all(tenantId) as any[]
    return rows.map((row) => employeeFromRow(row))
  }

  /**
   * Run payroll calculation for a period
   * This applies NSSA (4.5% up to max) and PAYE tables
   */
  async calculatePayrollRun(tenantId: string, period: string): Promise<PayrollRun> {
    const db = DatabaseManager.getDatabase()
    const runId = `RUN-${period}-${randomUUID().substring(0, 6)}`
    const employees = await this.listEmployees(tenantId)
    // People with no salary yet (team members just added) are not paid or issued a payslip.
    const activeEmployees = employees.filter((e) => e.status === 'active' && e.baseSalary > 0)

    let totalGross = 0
    let totalNet = 0
    const payslips: any[] = []

    // Statutory Constants (Zimbabwe 2024 Estimates for MVP)
    const NSSA_RATE = 0.045 // 4.5%
    const NSSA_CEILING_USD = 700 // Max insurable earnings
    const AIDS_LEVY_RATE = 0.03 // 3% of PAYE

    // Transaction within database transaction
    const insertTx = db.transaction(() => {
      // Create Run
      db.prepare(
        `
                INSERT INTO payroll_runs (id, tenant_id, period, status, total_gross, total_net)
                VALUES (?, ?, ?, ?, ?, ?)
            `,
      ).run(runId, tenantId, period, 'draft', 0, 0)

      for (const emp of activeEmployees) {
        const gross = emp.baseSalary

        // 1. Calculate NSSA
        const nssaCalc = new NSSACalculator()
        const nssa = nssaCalc.calculate(gross)

        // 2. Calculate Taxable Income (Gross - NSSA)
        const taxableIncome = gross - nssa

        // 3. Calculate PAYE & AIDS Levy
        const payeCalc = new PAYECalculator()
        const paye = payeCalc.calculate(taxableIncome)
        const aidsLevy = payeCalc.calculateAidsLevy(paye)

        const totalDeductions = nssa + paye + aidsLevy
        const net = gross - totalDeductions

        totalGross += gross
        totalNet += net

        const payslipId = `SLIP-${randomUUID()}`
        const deductions = { nssa, paye, aids_levy: aidsLevy, other: 0 }

        db.prepare(
          `
                    INSERT INTO payslips (id, run_id, employee_id, period, gross_amount, deductions, net_amount, currency, status)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                `,
        ).run(payslipId, runId, emp.id, period, gross, JSON.stringify(deductions), net, emp.currency, 'pending')
      }

      // Update Run Totals
      db.prepare(
        `
                UPDATE payroll_runs SET total_gross = ?, total_net = ? WHERE id = ?
            `,
      ).run(totalGross, totalNet, runId)
    })

    insertTx()

    return {
      id: runId,
      tenantId,
      period,
      status: 'draft',
      totalGross,
      totalNet,
      createdAt: new Date().toISOString(),
    }
  }

  /**
   * Issue Payslip Verifiable Credentials for a completed run
   * Also issues a PayrollRunVC as a batch summary
   */
  async issuePayslips(runId: string): Promise<{ issuedCount: number; runVcId?: string }> {
    const db = DatabaseManager.getDatabase()
    const runRow = db.prepare('SELECT * FROM payroll_runs WHERE id = ?').get(runId) as any
    if (!runRow) throw new Error('Run not found')

    const tenantId = runRow.tenant_id || 'default'
    const employer = employerName(tenantId)
    const slips = db
      .prepare(
        `
            SELECT p.*, e.did, e.first_name, e.last_name, e.nssa_number 
            FROM payslips p 
            JOIN employees e ON p.employee_id = e.id 
            WHERE p.run_id = ? AND p.status = 'pending'
        `,
      )
      .all(runId) as any[]

    let issuedCount = 0
    const issuedVcIds: string[] = []

    // Aggregate totals for PayrollRunVC
    let totalNssa = 0
    let totalPaye = 0
    let totalAidsLevy = 0

    for (const slip of slips) {
      try {
        const deductions = JSON.parse(slip.deductions)
        totalNssa += deductions.nssa || 0
        totalPaye += deductions.paye || 0
        totalAidsLevy += deductions.aids_levy || 0

        // Prepare VC Claims
        const claims = {
          payslipId: slip.id,
          employeeName: `${slip.first_name} ${slip.last_name}`,
          nssaNumber: slip.nssa_number,
          period: slip.period,
          grossAmount: slip.gross_amount,
          netAmount: slip.net_amount,
          currency: slip.currency,
          deductions: deductions,
          employer,
        }

        // Issue Credential Offer
        const offer = await credentialIssuanceService.createOffer({
          credentialType: 'PayslipVC',
          claims: claims,
          tenantId: tenantId,
          subjectDid: slip.did,
        })

        issuedVcIds.push(offer.offerId)

        // Update payslip record
        db.prepare(
          `
                    UPDATE payslips SET payslip_vc_id = ?, status = 'issued' WHERE id = ?
                `,
        ).run(offer.offerId, slip.id)

        issuedCount++
      } catch (err) {
        logger.error({ payslipId: slip.id, error: err }, 'Failed to issue Payslip VC')
      }
    }

    // Issue PayrollRunVC (batch summary)
    let runVcId: string | undefined
    try {
      const runVcClaims = {
        runId: runId,
        period: runRow.period,
        totalGross: runRow.total_gross,
        totalNet: runRow.total_net,
        totalDeductions: runRow.total_gross - runRow.total_net,
        totalNssa,
        totalPaye,
        totalAidsLevy,
        employeeCount: slips.length,
        currency: slips[0]?.currency || 'USD',
        employer,
        processedAt: new Date().toISOString(),
        payslipVcIds: issuedVcIds,
      }

      const runVcOffer = await credentialIssuanceService.createOffer({
        credentialType: 'PayrollRunVC',
        claims: runVcClaims,
        tenantId: tenantId,
      })

      runVcId = runVcOffer.offerId
      logger.info({ runId, runVcId }, 'PayrollRunVC issued')

      // Update run with VC reference, offer URI, and statutory totals
      db.prepare(
        `
                UPDATE payroll_runs 
                SET status = 'completed', run_vc_id = ?, run_vc_offer_uri = ?, total_nssa = ?, total_paye = ?, total_aids_levy = ?
                WHERE id = ?
            `,
      ).run(runVcId, runVcOffer.credential_offer_deeplink, totalNssa, totalPaye, totalAidsLevy, runId)
    } catch (err) {
      logger.error({ runId, error: err }, 'Failed to issue PayrollRunVC')
      db.prepare('UPDATE payroll_runs SET status = ? WHERE id = ?').run('completed', runId)
    }
    this.recordWagesOwed(runId)

    return { issuedCount, runVcId }
  }

  /**
   * Issued payslips mean the organisation owes its staff their net pay (and HMRC the deductions).
   * Recorded once per run; paying the run settles it (`PayoutService`).
   */
  recordWagesOwed(runId: string): string | undefined {
    const db = DatabaseManager.getDatabase()
    const run = db.prepare('SELECT * FROM payroll_runs WHERE id = ?').get(runId) as any
    if (!run || !(Number(run.total_net) > 0)) return undefined
    try {
      const currency =
        (db.prepare('SELECT currency FROM payslips WHERE run_id = ? LIMIT 1').get(runId) as { currency?: string } | undefined)
          ?.currency || undefined
      const transactionId = businessTransactionService.ensureTransaction({
        tenantId: run.tenant_id,
        transactionType: 'payroll',
        sourceType: 'payroll_run',
        sourceId: runId,
        title: `Payroll ${run.period}`,
        reference: run.period,
      })
      return businessTransactionService.ensureObligation({
        transactionId,
        tenantId: run.tenant_id,
        direction: 'payable',
        sourceType: 'payroll_run',
        sourceId: runId,
        description: `Wages for ${run.period}`,
        amount: Number(run.total_net),
        currency,
        metadata: { gross: Number(run.total_gross), period: run.period },
      })
    } catch (error: any) {
      logger.warn({ runId, error: error?.message }, 'Wages owed not recorded')
      return undefined
    }
  }

  /**
   * Get PayrollRunVC credential offer for reoffer
   */
  async getPayrollRunVCOffer(
    runId: string,
  ): Promise<{ credential_offer_uri: string; credential_offer_deeplink: string }> {
    const db = DatabaseManager.getDatabase()
    const row = db.prepare('SELECT run_vc_offer_uri FROM payroll_runs WHERE id = ?').get(runId) as any
    if (!row || !row.run_vc_offer_uri) {
      throw new Error(`No PayrollRunVC credential offer found for run ${runId}`)
    }

    const deeplink = row.run_vc_offer_uri
    // Extract HTTP URI from deeplink
    let uri = deeplink
    if (deeplink.includes('credential_offer_uri=')) {
      const encodedUri = deeplink.split('credential_offer_uri=')[1]
      uri = decodeURIComponent(encodedUri)
    }

    return {
      credential_offer_uri: uri,
      credential_offer_deeplink: deeplink,
    }
  }

  /**
   * Create and issue TaxComplianceVC for statutory filing
   */
  async issueTaxComplianceVC(
    runId: string,
    taxType: 'NSSA' | 'PAYE' | 'AIDS_LEVY',
    referenceNumber?: string,
  ): Promise<TaxCompliance> {
    const db = DatabaseManager.getDatabase()
    const runRow = db.prepare('SELECT * FROM payroll_runs WHERE id = ?').get(runId) as any
    if (!runRow) throw new Error('Run not found')

    const tenantId = runRow.tenant_id || 'default'
    const complianceId = `TAX-${runRow.period}-${taxType}-${randomUUID().substring(0, 6)}`
    const now = new Date()

    // Get statutory amount based on type
    let amount = 0
    if (taxType === 'NSSA') amount = runRow.total_nssa || 0
    else if (taxType === 'PAYE') amount = runRow.total_paye || 0
    else if (taxType === 'AIDS_LEVY') amount = runRow.total_aids_levy || 0

    // Insert tax compliance record
    db.prepare(
      `
            INSERT INTO tax_compliance 
            (id, tenant_id, tax_type, period, amount, currency, status, related_payroll_run_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
    ).run(complianceId, tenantId, taxType, runRow.period, amount, 'USD', 'pending', runId, now.toISOString())

    // Issue TaxComplianceVC
    const claims = {
      complianceId,
      taxType,
      period: runRow.period,
      amount,
      currency: 'USD',
      filingDate: now.toISOString().slice(0, 10),
      referenceNumber: referenceNumber || `${taxType}-${now.getTime()}`,
      status: 'pending',
      employeeCount: await this.getEmployeeCountForRun(runId),
      relatedPayrollRunId: runId,
    }

    try {
      const offer = await credentialIssuanceService.createOffer({
        credentialType: 'TaxComplianceVC',
        claims,
        tenantId,
      })

      // Update with VC reference
      db.prepare(
        `
                UPDATE tax_compliance SET compliance_vc_id = ?, reference_number = ? WHERE id = ?
            `,
      ).run(offer.offerId, claims.referenceNumber, complianceId)

      logger.info({ complianceId, taxType, vcId: offer.offerId }, 'TaxComplianceVC issued')

      return {
        id: complianceId,
        tenantId,
        taxType,
        period: runRow.period,
        amount,
        currency: 'USD',
        filingDate: claims.filingDate,
        referenceNumber: claims.referenceNumber,
        status: 'pending',
        relatedPayrollRunId: runId,
        complianceVcId: offer.offerId,
        createdAt: now.toISOString(),
      }
    } catch (err) {
      logger.error({ complianceId, error: err }, 'Failed to issue TaxComplianceVC')
      throw err
    }
  }

  /**
   * Get employee count for a payroll run
   */
  private async getEmployeeCountForRun(runId: string): Promise<number> {
    const db = DatabaseManager.getDatabase()
    const result = db.prepare('SELECT COUNT(*) as count FROM payslips WHERE run_id = ?').get(runId) as any
    return result?.count || 0
  }

  /**
   * List tax compliance records for a tenant
   */
  async listTaxCompliance(tenantId: string = 'default'): Promise<TaxCompliance[]> {
    const db = DatabaseManager.getDatabase()
    const rows = db
      .prepare(
        `
            SELECT * FROM tax_compliance WHERE tenant_id = ? ORDER BY created_at DESC
        `,
      )
      .all(tenantId) as any[]

    return rows.map((r) => ({
      id: r.id,
      tenantId: r.tenant_id,
      taxType: r.tax_type,
      period: r.period,
      amount: r.amount,
      currency: r.currency,
      filingDate: r.filing_date,
      referenceNumber: r.reference_number,
      status: r.status,
      relatedPayrollRunId: r.related_payroll_run_id,
      complianceVcId: r.compliance_vc_id,
      createdAt: r.created_at,
    }))
  }

  /**
   * Update tax compliance status (after filing with authority)
   */
  async updateTaxComplianceStatus(
    complianceId: string,
    status: 'filed' | 'confirmed' | 'rejected',
    proofOfPaymentRef?: string,
  ): Promise<void> {
    const db = DatabaseManager.getDatabase()
    db.prepare(
      `
            UPDATE tax_compliance 
            SET status = ?, filing_date = ?, proof_of_payment_ref = ?
            WHERE id = ?
        `,
    ).run(status, new Date().toISOString().slice(0, 10), proofOfPaymentRef || null, complianceId)
  }

  async listRuns(tenantId: string = 'default'): Promise<PayrollRun[]> {
    const db = DatabaseManager.getDatabase()
    const rows = db
      .prepare('SELECT * FROM payroll_runs WHERE tenant_id = ? ORDER BY period DESC')
      .all(tenantId) as any[]
    return rows.map((r) => ({
      id: r.id,
      tenantId: r.tenant_id,
      period: r.period,
      status: r.status as any,
      totalGross: r.total_gross,
      totalNet: r.total_net,
      totalNssa: r.total_nssa,
      totalPaye: r.total_paye,
      totalAidsLevy: r.total_aids_levy,
      runVcId: r.run_vc_id,
      createdAt: r.created_at,
    }))
  }

  async getRunDetails(runId: string): Promise<{ run: PayrollRun; payslips: Payslip[] }> {
    const db = DatabaseManager.getDatabase()
    const runRow = db.prepare('SELECT * FROM payroll_runs WHERE id = ?').get(runId) as any
    if (!runRow) throw new Error('Run not found')

    const slipRows = db.prepare('SELECT * FROM payslips WHERE run_id = ?').all(runId) as any[]

    return {
      run: {
        id: runRow.id,
        tenantId: runRow.tenant_id,
        period: runRow.period,
        status: runRow.status as any,
        totalGross: runRow.total_gross,
        totalNet: runRow.total_net,
        totalNssa: runRow.total_nssa,
        totalPaye: runRow.total_paye,
        totalAidsLevy: runRow.total_aids_levy,
        runVcId: runRow.run_vc_id,
        createdAt: runRow.created_at,
      },
      payslips: slipRows.map((s) => ({
        id: s.id,
        runId: s.run_id,
        employeeId: s.employee_id,
        period: s.period,
        grossAmount: s.gross_amount,
        deductions: JSON.parse(s.deductions),
        netAmount: s.net_amount,
        currency: s.currency,
        payslipVcId: s.payslip_vc_id,
        status: s.status,
        createdAt: s.created_at,
      })),
    }
  }
}

export const payrollService = new PayrollService()
