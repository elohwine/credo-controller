import 'reflect-metadata'
import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { LeaveService } from '../LeaveService'
import { StaffDocumentService } from '../StaffDocumentService'

const ORG = 'org-sgk'
const migration = (file: string) => readFileSync(join(process.cwd(), 'migrations', file), 'utf-8')
const SIGNATURE = 'data:image/png;base64,iVBORw0KGgo='

describe('Absence and staff documents', () => {
  let db: Database.Database

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(migration('009_create_payroll.sql'))
    db.exec(migration('153_employee_staff_link.sql'))
    db.exec(migration('168_employment_profile.sql'))
    db.exec(migration('169_leave_balances.sql'))
    db.exec(migration('170_absence_and_documents.sql'))
    db.exec(`
      CREATE TABLE organizations (id TEXT, tenant_id TEXT, name TEXT, status TEXT);
      CREATE TABLE ssi_users (id TEXT, tenant_id TEXT);
      CREATE TABLE org_memberships (org_tenant_id TEXT, user_id TEXT, role TEXT, status TEXT);
      CREATE TABLE wallet_pending_offers (
        id TEXT PRIMARY KEY, tenant_id TEXT, issuer_tenant_id TEXT, source_type TEXT, source_id TEXT,
        credential_type TEXT, offer_uri TEXT, title TEXT, body TEXT, metadata TEXT, created_at TEXT,
        attempt_count INTEGER, last_attempt_at TEXT, workflow_run_id TEXT, resolved_at TEXT, accepted_at TEXT
      );
      INSERT INTO organizations VALUES ('o1', '${ORG}', 'SGK Ltd', 'active');
      INSERT INTO ssi_users VALUES ('user-1', 'wallet-1'), ('user-2', 'wallet-2');
      INSERT INTO org_memberships VALUES ('${ORG}', 'user-1', 'technician', 'active'), ('${ORG}', 'user-2', 'technician', 'active');
      INSERT INTO employees (id, tenant_id, first_name, last_name, base_salary, user_id)
        VALUES ('e1', '${ORG}', 'Sam', 'Gold', 0, 'user-1'), ('e2', '${ORG}', 'Ana', 'Lee', 0, 'user-2'), ('e3', '${ORG}', 'Kit', 'Ray', 0, NULL);
    `)
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db as any)
  })

  afterEach(() => jest.restoreAllMocks())

  it('records sickness in working days and adds the return-to-work note later', () => {
    const leave = new LeaveService()
    const first = leave.saveAbsence(ORG, 'e1', { startDate: '2026-04-02', endDate: '2026-04-07', evidence: 'self_certified', reason: 'Flu' }, 'user-9')
    // Thu 2, Good Friday 3 (bank holiday), weekend, Easter Monday 6 (bank holiday), Tue 7.
    expect(first).toMatchObject({ absenceType: 'sickness', days: 2, evidence: 'self_certified' })
    const back = leave.saveAbsence(ORG, 'e1', { ...first, returnToWorkNote: 'Fit to work.' })
    expect(back).toMatchObject({ id: first.id, returnToWorkNote: 'Fit to work.' })
    expect(leave.absencesForUser(ORG, 'user-1')).toHaveLength(1)
    expect(() => leave.saveAbsence(ORG, 'e1', { startDate: '2026-04-07', endDate: '2026-04-02' })).toThrow('on or after')
    leave.deleteAbsence(ORG, 'e1', first.id)
    expect(leave.absences(ORG, 'e1')).toEqual([])
  })

  it('sends a "To sign" card to each person with the app, and files it away once they sign', () => {
    const docs = new StaffDocumentService()
    const policy = docs.upload(ORG, {
      title: 'Health and safety policy',
      docType: 'policy',
      requiresSignature: true,
      filename: 'hs.txt',
      mediaType: 'text/plain',
      contentBase64: Buffer.from('Wear boots.').toString('base64'),
    })
    expect(policy).toMatchObject({ forWho: 'Everyone', requiresSignature: true })
    const cards = db.prepare(`SELECT tenant_id, title FROM wallet_pending_offers WHERE source_type = 'staff_document' ORDER BY tenant_id`).all()
    expect(cards).toEqual([
      { tenant_id: 'wallet-1', title: 'To sign: Health and safety policy' },
      { tenant_id: 'wallet-2', title: 'To sign: Health and safety policy' },
    ])
    expect(docs.list(ORG)[0]).toMatchObject({ signedCount: 0, neededCount: 3 })

    expect(() => docs.acknowledge(ORG, policy.id, 'user-1', { signerName: 'Sam Gold', imageDataUrl: 'nope' })).toThrow('sign in the box')
    const signed = docs.acknowledge(ORG, policy.id, 'user-1', { signerName: 'Sam Gold', imageDataUrl: SIGNATURE })
    expect(signed).toMatchObject({ signedName: 'Sam Gold' })
    // Signing again keeps the first signature.
    docs.acknowledge(ORG, policy.id, 'user-1', { signerName: 'Someone else', imageDataUrl: SIGNATURE })
    expect(docs.mine(ORG, 'user-1')[0].signedName).toBe('Sam Gold')
    const open = db.prepare(`SELECT tenant_id FROM wallet_pending_offers WHERE resolved_at IS NULL`).all()
    expect(open).toEqual([{ tenant_id: 'wallet-2' }])
    expect(docs.list(ORG)[0]).toMatchObject({ signedCount: 1, neededCount: 3 })
  })

  it('keeps a personal contract to its person', () => {
    const docs = new StaffDocumentService()
    const contract = docs.upload(ORG, {
      title: 'Contract',
      docType: 'contract',
      employeeId: 'e2',
      requiresSignature: true,
      filename: 'c.pdf',
      mediaType: 'application/pdf',
      contentBase64: Buffer.from('%PDF-1.4').toString('base64'),
    })
    expect(contract.forWho).toBe('Ana Lee')
    expect(docs.mine(ORG, 'user-1')).toEqual([])
    expect(() => docs.content(ORG, contract.id, 'user-1')).toThrow('not for you')
    expect(docs.content(ORG, contract.id, 'user-2').mediaType).toBe('application/pdf')
    docs.withdraw(ORG, contract.id)
    expect(db.prepare(`SELECT COUNT(*) AS n FROM wallet_pending_offers WHERE resolved_at IS NULL`).get()).toEqual({ n: 0 })
    expect(docs.mine(ORG, 'user-2')).toEqual([])
  })
})
