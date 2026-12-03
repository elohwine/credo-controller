import Database from 'better-sqlite3'
import { jest } from '@jest/globals'

import { matchStaffName, sameStaffName } from '../../config/staffNames'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { orgBrandService } from '../OrgBrandService'
import { payrollService } from '../PayrollService'

describe('staff names', () => {
  it('treats a shortened invite name as the imported person, and leaves two Innocents apart', () => {
    expect(sameStaffName('Alex Gotora', 'Alex Gotora')).toBe(true)
    expect(sameStaffName('Admore UK', 'Admore Mushayavanhu')).toBe(true)
    expect(sameStaffName('Daniel Lazar SGK', 'Daniel Lazar')).toBe(true)
    expect(sameStaffName('Gilson Kamal', 'Gilson Kamau')).toBe(true)
    expect(sameStaffName('Cleopas Mk', 'Cleopas M')).toBe(true)
    expect(sameStaffName('Zack SGK', 'Zack Scott')).toBe(true)
    expect(sameStaffName('Innocent MK', 'Innocent Chata')).toBe(false)
    expect(sameStaffName('Innocent MK', 'Innocent Rusike')).toBe(false)
    const people = [
      { id: 'chata', name: 'Innocent Chata' },
      { id: 'rusike', name: 'Innocent Rusike' },
    ]
    expect(matchStaffName('Innocent', people)).toBeUndefined()
    expect(matchStaffName('Admore UK', [{ id: 'admore', name: 'Admore Mushayavanhu' }])?.id).toBe('admore')
  })
})

describe('an invite joins the imported staff row', () => {
  let db: Database.Database

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(`
      CREATE TABLE employees (
        id TEXT, tenant_id TEXT, first_name TEXT, last_name TEXT, phone TEXT,
        user_id TEXT, legacy_username TEXT, status TEXT, base_salary REAL,
        currency TEXT, staff_number TEXT, updated_at TEXT
      );
      CREATE TABLE organizations (tenant_id TEXT, name TEXT);
      INSERT INTO organizations (tenant_id, name) VALUES ('org', 'SGK');
    `)
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db as never)
    jest.spyOn(orgBrandService, 'currency').mockReturnValue('GBP')
  })

  afterEach(() => jest.restoreAllMocks())

  function add(row: {
    id: string
    first: string
    last: string
    user?: string
    login?: string
    phone?: string
    status?: string
  }) {
    db.prepare(
      `INSERT INTO employees (id, tenant_id, first_name, last_name, phone, user_id, legacy_username, status, base_salary, staff_number)
       VALUES (?, 'org', ?, ?, ?, ?, ?, ?, 0, ?)`,
    ).run(row.id, row.first, row.last, row.phone || null, row.user || null, row.login || null, row.status || 'active', row.id)
  }

  it('folds the invite onto the imported person and does not fold two Innocents', () => {
    add({ id: 'mmw-alex', first: 'Alex', last: 'Gotora', login: 'alex' })
    add({ id: 'acct-alex', first: 'Alex', last: 'Gotora', user: 'user-alex', phone: '44700000001' })
    add({ id: 'mmw-gilson', first: 'Gilson', last: 'Kamau', login: 'gilson' })
    add({ id: 'acct-gilson', first: 'Gilson', last: 'Kamal', user: 'user-gilson' })
    add({ id: 'mmw-chata', first: 'Innocent', last: 'Chata', login: 'chata' })
    add({ id: 'mmw-rusike', first: 'Innocent', last: 'Rusike', login: 'rusike' })
    add({ id: 'acct-mk', first: 'Innocent', last: 'MK', user: 'user-mk' })
    add({ id: 'mmw-zack', first: 'Zack', last: 'Scott', login: 'zack' })

    payrollService.syncTeam('org', [{ userId: 'user-zack', displayName: 'Zack SGK', status: 'active' }])

    const row = (id: string) => db.prepare('SELECT user_id, status, phone FROM employees WHERE id = ?').get(id) as {
      user_id: string | null
      status: string
      phone: string | null
    }
    expect(row('mmw-alex')).toMatchObject({ user_id: 'user-alex', status: 'active', phone: '44700000001' })
    expect(row('acct-alex')).toMatchObject({ user_id: null, status: 'terminated' })
    expect(row('mmw-gilson').user_id).toBe('user-gilson')
    expect(row('acct-gilson').status).toBe('terminated')
    expect(row('mmw-chata').user_id).toBeNull()
    expect(row('mmw-rusike').user_id).toBeNull()
    expect(row('acct-mk')).toMatchObject({ user_id: 'user-mk', status: 'active' })
    expect(row('mmw-zack').user_id).toBe('user-zack')
    expect(db.prepare(`SELECT COUNT(*) AS n FROM employees WHERE first_name = 'Zack'`).get()).toEqual({ n: 1 })
  })
})
