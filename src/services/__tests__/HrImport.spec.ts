import 'reflect-metadata'
import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { connectedCapabilityService } from '../connected/ConnectedCapabilityService'
import { HrImportService } from '../HrImportService'
import { leaveService } from '../LeaveService'
import { orgBrandService } from '../OrgBrandService'

const ORG = 'org-sgk'
const migration = (file: string) => readFileSync(join(process.cwd(), 'migrations', file), 'utf-8')

const STAFF = [
  'First Name,Last Name,Email,Employee Number,Job Title,Department,Start Date,Contract Type,Hours Per Week,Holiday Entitlement,Line Manager,Leaving Date',
  'Sam,Gold,sam@sgk.example,,Site manager,Field,06/01/2020,Full time,37.5,25,,',
  'Tariro,Moyo,tariro@sgk.example,EMP-900,Electrician,Field,01/03/2026,Part time,22.5,,Sam Gold,',
  'Ana,Lee,,,,,,,,,,30/09/2026',
  'Sam,,,,,,,,,,,',
].join('\n')

const ABSENCE = [
  'Employee,Absence Type,Start Date,End Date,Days,Status',
  'Sam Gold,Holiday,03/08/2026,07/08/2026,5,Approved',
  'Sam Gold,Sickness,01/09/2026,02/09/2026,2,Approved',
  'Sam Gold,Holiday,01/12/2026,02/12/2026,2,Pending',
  'Nobody Here,Holiday,01/10/2026,01/10/2026,1,Approved',
  'Sam Gold,Compassionate leave,05/10/2026,05/10/2026,1,Approved',
].join('\n')

describe('HrImportService (SenseHR staff and absence)', () => {
  let db: Database.Database
  const service = new HrImportService()

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(migration('009_create_payroll.sql'))
    db.exec(migration('153_employee_staff_link.sql'))
    db.exec(`ALTER TABLE employees ADD COLUMN branch TEXT; ALTER TABLE employees ADD COLUMN legacy_username TEXT;`)
    db.exec(migration('160_employee_qualifications.sql'))
    db.exec(migration('164_employee_intended_role.sql'))
    db.exec(migration('168_employment_profile.sql'))
    db.exec(migration('169_leave_balances.sql'))
    db.exec(migration('170_absence_and_documents.sql'))
    db.exec(migration('172_connected_capabilities.sql'))
    db.exec(`
      CREATE TABLE org_memberships (user_id TEXT, org_tenant_id TEXT, status TEXT);
      INSERT INTO employees (id, tenant_id, first_name, last_name, base_salary, currency, staff_number, start_date, status)
        VALUES ('e-sam', '${ORG}', 'Sam', 'Gold', 1800, 'GBP', 'EMP-001', '2020-01-06', 'active'),
               ('e-ana', '${ORG}', 'Ana', 'Lee', 0, 'GBP', 'EMP-002', '2026-07-01', 'active');
    `)
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db as any)
    jest.spyOn(orgBrandService, 'currency').mockReturnValue('GBP')
  })

  afterEach(() => jest.restoreAllMocks())

  it('previews who is updated, who is new and who cannot be matched', async () => {
    const preview = await service.preview(ORG, 'sensehr_staff', STAFF)
    expect(preview.counts).toEqual({ total: 4, new: 3, exists: 0, problem: 1 })
    expect(preview.rows[0].note).toBe('Updates email, job title, department, contract, hours, holiday allowance.')
    expect(preview.rows[1].note).toBe('New to the staff list; pay left at 0 for you to set.')
    expect(preview.rows[2].note).toContain('Left on 2026-09-30.')
    expect(preview.rows[3].problem).toBe('Needs a first and last name.')
  })

  it('fills in the staff list, keeps pay, records the history and sets allowance and line manager', async () => {
    const result = await service.commit(ORG, 'sensehr_staff', STAFF)
    expect(result.rows.map((row) => row.problem)).toEqual([undefined, undefined, undefined, 'Needs a first and last name.'])
    expect(result).toMatchObject({ added: 3, problems: 1 })
    const sam = db.prepare(`SELECT * FROM employees WHERE id = 'e-sam'`).get() as any
    expect(sam).toMatchObject({ job_title: 'Site manager', department: 'Field', employment_type: 'full_time', base_salary: 1800, staff_number: 'EMP-001' })
    const history = db.prepare(`SELECT field FROM employee_history WHERE employee_id = 'e-sam'`).all().map((row: any) => row.field)
    expect(history).toEqual(expect.arrayContaining(['Job title', 'Department']))
    expect(leaveService.balance(ORG, 'e-sam', '2026-11-25')).toMatchObject({ entitled: 25, overridden: true })
    const tariro = db.prepare(`SELECT * FROM employees WHERE first_name = 'Tariro'`).get() as any
    expect(tariro).toMatchObject({ staff_number: 'EMP-900', base_salary: 0, contracted_hours: 22.5, line_manager_id: 'e-sam' })
    expect(db.prepare(`SELECT status FROM employees WHERE id = 'e-ana'`).get()).toEqual({ status: 'terminated' })

    const again = await service.commit(ORG, 'sensehr_staff', STAFF)
    expect(again).toMatchObject({ added: 0, alreadyThere: 3 })
    expect(db.prepare(`SELECT COUNT(*) AS n FROM employees`).get()).toEqual({ n: 3 })
  })

  it('takes approved holiday off the allowance, files sickness, and leaves out what was not approved', async () => {
    const preview = await service.preview(ORG, 'sensehr_absence', ABSENCE)
    expect(preview.counts).toEqual({ total: 5, new: 3, exists: 0, problem: 2 })
    expect(preview.rows[2].problem).toBe('Still waiting for approval in SenseHR. Ask them to request it here.')
    expect(preview.rows[3].problem).toBe('Not on the staff list. Bring in staff details first.')

    await service.commit(ORG, 'sensehr_absence', ABSENCE)
    const balance = leaveService.balance(ORG, 'e-sam', '2026-11-25')
    expect(balance.booked).toBe(5)
    expect(balance.bookings.map((b) => b.leaveType).sort()).toEqual(['annual', 'family'])
    expect(leaveService.absences(ORG, 'e-sam')).toEqual([expect.objectContaining({ absenceType: 'sickness', days: 2 })])

    const again = await service.commit(ORG, 'sensehr_absence', ABSENCE)
    expect(again).toMatchObject({ added: 0, alreadyThere: 3 })
    expect(leaveService.balance(ORG, 'e-sam', '2026-11-25').booked).toBe(5)
    const holiday = connectedCapabilityService.find({
      orgTenantId: ORG,
      provider: 'sensehr',
      capability: 'leave',
      externalType: 'absence',
      externalId: 'samgold:holiday:2026-08-03:2026-08-07',
    })
    expect(holiday).toMatchObject({ localType: 'leave_booking', syncStatus: 'linked' })
    expect(connectedCapabilityService.holder(ORG, 'leave')).toEqual({ provider: 'sensehr', how: 'file' })
  })

  it('keeps each SenseHR person against their staff record and says SenseHR holds staff records', async () => {
    await service.commit(ORG, 'sensehr_staff', STAFF, 'user-1')
    const tariro = db.prepare(`SELECT id FROM employees WHERE first_name = 'Tariro'`).get() as any
    expect(connectedCapabilityService.linksFor(ORG, 'employee', tariro.id)).toEqual([
      expect.objectContaining({ provider: 'sensehr', externalType: 'employee', externalId: 'EMP-900' }),
    ])
    expect(connectedCapabilityService.find({ orgTenantId: ORG, provider: 'sensehr', capability: 'employee_records', externalType: 'employee', externalId: 'sam@sgk.example' })).toMatchObject({
      localId: 'e-sam',
    })
    const route = connectedCapabilityService.routes(ORG, 'people').find((entry) => entry.capability === 'employee_records')!
    expect(route).toMatchObject({ provider: 'sensehr', how: 'file', linked: 3 })
    expect(connectedCapabilityService.routes(ORG, 'people').find((entry) => entry.capability === 'payroll')).toMatchObject({
      provider: 'native',
      note: expect.stringContaining('HMRC'),
    })
  })
})
