import 'reflect-metadata'

import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { upsertContact } from '../../persistence/ContactRepository'
import { jobIntakeRepository } from '../../persistence/JobIntakeRepository'
import { OrganizationService } from '../OrganizationService'
import { OperationsRegisterService } from '../OperationsRegisterService'
import { emailIsOutOfHours, isAwayReply, labelledWorkDescription, parseJobEmail, storeFromFileNames } from '../integrations/jobEmailParser'
import { jobIntakeOpeningService } from '../JobIntakeOpeningService'
import { bestEmailDescription, decideEmailFile, jobFileType, readJobEmail } from '../integrations/jobEmailContent'
import { poFaultDescription, readHssInvoice, readLidlCommissionOrder, readLidlPurchaseOrder, storeNumberOf } from '../integrations/poDocumentReader'
import {
  MAILBOX_DELEGATED_SCOPES,
  MicrosoftGraphMailIntakeService,
  attendanceReportOrder,
  attendanceReportOrderFromAttachments,
  attendanceReportFieldsFromText,
  attendanceReportOrderFromPdfBytes,
  emailIsNotAJob,
  isAttendanceReport,
  assertGraphUrl,
  mailboxRedirectUri,
  missingMailIntakeSettings,
  readMailIntakeConfig,
  sameMailbox,
  type MailIntakeConfig,
} from '../integrations/MicrosoftGraphMailIntakeService'

const GRAPH_DELTA = 'https://graph.microsoft.com/v1.0/users/jobs/mailFolders/inbox/messages/delta'

const ORG = 'org-sgk'
const FARAI = 'user-farai'
const TINO = 'user-tino'

function migration(file: string): string {
  return readFileSync(join(process.cwd(), 'migrations', file), 'utf-8')
}

describe('Stores, attendants and vans', () => {
  let db: Database.Database
  const restores: Array<{ mockRestore: () => void }> = []
  const service = new OperationsRegisterService()

  function addJob(id: string, input: Record<string, unknown>, status = 'paused', output: Record<string, unknown> = {}) {
    db.prepare(
      `INSERT INTO workflow_runs (id, workflow_id, tenant_id, status, input, output, created_at)
       VALUES (?, 'tpl-fept-field-execution-org', ?, ?, ?, ?, ?)`,
    ).run(id, ORG, status, JSON.stringify(input), JSON.stringify(output), '2026-11-20T08:00:00Z')
  }

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(`
      CREATE TABLE ssi_users (id TEXT, phone_hash TEXT, email_hash TEXT);
      CREATE TABLE org_contacts (
        id TEXT PRIMARY KEY, org_tenant_id TEXT NOT NULL, name TEXT NOT NULL, phone TEXT, email TEXT, did TEXT,
        notes TEXT, created_at TEXT, updated_at TEXT, wallet_tenant_id TEXT, linked_at TEXT, link_token TEXT,
        link_token_expires_at TEXT, contact_scope TEXT
      );
      CREATE TABLE workflows (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT, category TEXT);
      CREATE TABLE workflow_runs (
        id TEXT PRIMARY KEY, workflow_id TEXT, tenant_id TEXT, status TEXT, input TEXT, output TEXT, created_at TEXT, completed_at TEXT
      );
      CREATE TABLE payment_links (
        id TEXT PRIMARY KEY, merchant_id TEXT, description TEXT, amount REAL, currency TEXT, invoice_ref TEXT,
        status TEXT, metadata TEXT, created_at TEXT, shortlink_url TEXT
      );
      CREATE TABLE organizations (id TEXT PRIMARY KEY, tenant_id TEXT);
      CREATE TABLE people (id TEXT PRIMARY KEY, organization_id TEXT, subject_ref TEXT);
      CREATE TABLE requests (
        id TEXT PRIMARY KEY, organization_id TEXT, requester_person_id TEXT, request_type TEXT, status TEXT,
        context_json TEXT, created_at TEXT
      );
    `)
    db.exec(migration('009_create_payroll.sql'))
    db.exec(migration('129_job_intake.sql'))
    db.exec(migration('180_po_qr_code.sql'))
    db.exec(migration('184_intake_files_in_store.sql'))
    db.exec(migration('152_stores_staff_vans_mail_intake.sql'))
    db.exec(migration('153_employee_staff_link.sql'))
    db.exec(migration('155_job_mail_checks_rates_links.sql'))
    db.exec(migration('156_job_history_imports.sql'))
    db.exec(migration('157_old_system_import_details.sql'))
    db.exec(migration('158_job_history_runs.sql'))
    db.exec(migration('170_absence_and_documents.sql'))
    db.prepare(`INSERT INTO workflows (id, tenant_id, name, category) VALUES ('tpl-fept-field-execution-org', ?, 'Field job', 'field_execution_fept')`).run(ORG)
    restores.push(jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db))
    restores.push(
      jest.spyOn(OrganizationService.prototype, 'listOrgMembers').mockReturnValue([
        { userId: FARAI, role: 'field_worker', status: 'active', displayName: 'Farai', createdAt: '' },
        { userId: TINO, role: 'field_worker', status: 'active', displayName: 'Tino', createdAt: '' },
      ] as any),
    )
  })

  afterEach(() => {
    while (restores.length) restores.pop()!.mockRestore()
    db.close()
  })

  it('files every job, quote, invoice and call-out under the store number', () => {
    upsertContact({ orgTenantId: ORG, name: 'Spar Borrowdale', phone: '+263771000001', storeNumber: 'Store #1042' })
    addJob('RUN-OPEN', { storeNumber: '1042', poNumber: 'PO-77', description: 'Leaking tap', scheduledDate: '2026-11-24', assigneeId: FARAI })
    addJob('RUN-CALLOUT', { storeNumber: '1042', description: 'Burst pipe', callOut: true }, 'completed')
    addJob('RUN-LEGACY', { poNumber: '1042', description: 'Old job with the store in the PO box' }, 'cancelled')
    addJob('RUN-OTHER', { storeNumber: '2001', description: 'Another store' })
    db.prepare(`INSERT INTO workflow_runs (id, workflow_id, tenant_id, status, input, created_at) VALUES ('BILL-RUN', 'tpl-payment-collection-org', ?, 'completed', ?, '2026-11-21')`).run(
      ORG,
      JSON.stringify({ parentRunId: 'RUN-CALLOUT' }),
    )
    db.prepare(`INSERT INTO payment_links VALUES ('L1', ?, 'Invoice for burst pipe', 120, 'USD', 'INV-1', 'paid', ?, '2026-11-21', NULL)`).run(
      ORG,
      JSON.stringify({ kind: 'invoice', workflowRunId: 'BILL-RUN' }),
    )
    db.prepare(`INSERT INTO payment_links VALUES ('L2', ?, 'Extra work quote', 40, 'USD', 'Q-1', 'active', ?, '2026-11-21', NULL)`).run(
      ORG,
      JSON.stringify({ kind: 'quote', workflowRunId: 'RUN-OPEN' }),
    )

    const file = service.storeFile(ORG, '1042')!
    expect(file.store).toMatchObject({ storeNumber: '1042', name: 'Spar Borrowdale', totalJobs: 3, openJobs: 1 })
    expect(file.jobCards.map((job) => job.runId).sort()).toEqual(['RUN-CALLOUT', 'RUN-LEGACY', 'RUN-OPEN'])
    expect(file.outstanding.map((job) => job.runId)).toEqual(['RUN-OPEN'])
    expect(file.callOuts.map((job) => job.runId)).toEqual(['RUN-CALLOUT'])
    expect(file.cancelled.map((job) => job.runId)).toEqual(['RUN-LEGACY'])
    expect(file.invoices.map((bill) => bill.id)).toEqual(['L1'])
    expect(file.quotes.map((bill) => bill.id)).toEqual(['L2'])
    expect(service.listStores(ORG).map((store) => store.storeNumber)).toEqual(['1042', '2001'])
  })

  it('refuses a second contact with the same store number', () => {
    upsertContact({ orgTenantId: ORG, name: 'Spar Borrowdale', storeNumber: '1042' })
    expect(() => upsertContact({ orgTenantId: ORG, name: 'Someone else', storeNumber: ' store 1042' })).toThrow(
      'Store 1042 is already saved for Spar Borrowdale',
    )
  })

  it("builds an attendant's file: jobs, failed, leave, sick days, van and accidents", () => {
    db.prepare(
      `INSERT INTO employees (id, tenant_id, first_name, last_name, base_salary, user_id) VALUES ('E1', ?, 'Farai', 'Ncube', 0, ?), ('E2', ?, 'Tino', 'Dube', 0, ?)`,
    ).run(ORG, FARAI, ORG, TINO)
    service.saveAttendantProfile(ORG, FARAI, { staffNumber: 'sgk-007', skills: ['Plumbing', 'Electrical', 'plumbing'] })
    expect(() => service.saveAttendantProfile(ORG, TINO, { staffNumber: 'SGK-007' })).toThrow('already in use')
    addJob('RUN-A', { description: 'Fix tap', assigneeId: FARAI })
    addJob('RUN-B', { description: 'Fix door', assigneeId: FARAI }, 'failed')
    addJob('RUN-C', { description: 'Paint wall', assigneeId: FARAI }, 'completed')
    db.exec(`INSERT INTO organizations VALUES ('o1', '${ORG}'); INSERT INTO people VALUES ('p1', 'o1', '${FARAI}');`)
    db.prepare(`INSERT INTO requests VALUES ('LV1', 'o1', 'p1', 'hr.leave', 'approved', ?, '2026-11-01')`).run(
      JSON.stringify({ leaveType: 'annual', startDate: '2026-12-20', endDate: '2026-12-31' }),
    )
    db.prepare(`INSERT INTO requests VALUES ('LV2', 'o1', 'p1', 'hr.leave', 'approved', ?, '2026-11-02')`).run(
      JSON.stringify({ leaveType: 'sick', startDate: '2026-11-10', endDate: '2026-11-11' }),
    )
    const van = service.saveVan(ORG, 'owner', { registration: 'aeb 1234', serviceDay: 'Friday', driverUserId: FARAI })
    service.addVanEvent(ORG, 'owner', van.id, { kind: 'accident', eventDate: '2026-11-15', notes: 'Reversed into a bollard' })

    const file = service.attendantFile(ORG, FARAI)!
    expect(file.attendant).toMatchObject({ staffNumber: 'SGK-007', skills: ['Plumbing', 'Electrical'], van: { registration: 'AEB 1234' } })
    expect(file.jobCards).toHaveLength(3)
    expect(file.failed.map((job) => job.runId)).toEqual(['RUN-B'])
    expect(file.completed.map((job) => job.runId)).toEqual(['RUN-C'])
    expect(file.holidays.map((item) => item.requestId)).toEqual(['LV1'])
    expect(file.offSick.map((item) => item.requestId)).toEqual(['LV2'])
    expect(file.accidents).toEqual([expect.objectContaining({ notes: 'Reversed into a bollard', userId: FARAI })])
  })

  it('keeps a failed visit on the file of the worker who had it, after the job moved on', () => {
    addJob('RUN-OPEN-FAIL', { description: 'Fix shutter', assigneeId: FARAI }, 'paused', {
      pauseReason: 'await_arrival',
      failedVisits: [{ id: 'V1', reason: 'store_closed', at: '2026-11-20T09:00:00Z', workerId: FARAI, status: 'open' }],
    })
    addJob('RUN-MOVED', { description: 'Fix sink', assigneeId: TINO }, 'paused', {
      pauseReason: 'await_arrival',
      assignment: { assigneeId: TINO },
      failedVisits: [{ id: 'V2', reason: 'parts_needed', at: '2026-11-19T09:00:00Z', workerId: FARAI, status: 'rebooked' }],
    })
    const jobs = service.listJobs(ORG)
    expect(jobs.find((job) => job.runId === 'RUN-OPEN-FAIL')).toMatchObject({
      category: 'failed',
      failedVisit: { reason: 'store_closed', label: 'Store closed', workerId: FARAI },
    })
    expect(jobs.find((job) => job.runId === 'RUN-MOVED')?.failedVisit).toBeUndefined()
    expect(service.attendantFile(ORG, FARAI)!.failed.map((job) => job.runId).sort()).toEqual(['RUN-MOVED', 'RUN-OPEN-FAIL'])
    expect(service.attendantFile(ORG, TINO)!.failed).toEqual([])
  })

  it('keeps one list of people: every team member has an employee record, none twice', () => {
    // Tino was typed into Payroll by hand with his phone number, before he joined the team.
    db.prepare(
      `INSERT INTO employees (id, tenant_id, first_name, last_name, phone, base_salary) VALUES ('E-TINO', ?, 'Tino', 'Dube', '0771000002', 450)`,
    ).run(ORG)
    restores.push(
      jest.spyOn(OrganizationService.prototype, 'listOrgMembers').mockReturnValue([
        { userId: FARAI, role: 'field_worker', status: 'active', displayName: 'Farai Ncube', phone: '+263771000001', createdAt: '' },
        { userId: TINO, role: 'field_worker', status: 'invited', displayName: 'Tino', phone: '+263771000002', createdAt: '' },
      ] as any),
    )
    const attendants = service.listAttendants(ORG)
    expect(attendants.map((item) => item.userId)).toEqual([FARAI, TINO])
    const rows = db.prepare('SELECT id, first_name, last_name, base_salary, user_id FROM employees ORDER BY id').all() as any[]
    // Farai gets a record with no salary yet; Tino's own record is linked, not copied.
    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.user_id === TINO)).toMatchObject({ id: 'E-TINO', base_salary: 450 })
    expect(rows.find((row) => row.user_id === FARAI)).toMatchObject({ first_name: 'Farai', last_name: 'Ncube', base_salary: 0 })
    // Asking again changes nothing, and a staff number can now be saved for someone who never had a record.
    service.listAttendants(ORG)
    expect(db.prepare('SELECT COUNT(*) AS n FROM employees').get()).toEqual({ n: 2 })
    expect(service.saveAttendantProfile(ORG, FARAI, { staffNumber: 'sgk-001' }).staffNumber).toBe('SGK-001')
  })

  it('keeps a van file: service day, MOT, drivers, accidents and the jobs it went to', () => {
    const van = service.saveVan(ORG, 'owner', { registration: 'AEB 1234', serviceDay: 'friday', motDue: '2026-12-01', driverUserId: FARAI })
    service.saveVan(ORG, 'owner', { id: van.id, driverUserId: TINO })
    service.addVanEvent(ORG, 'owner', van.id, { kind: 'mot', eventDate: '2026-11-20', notes: 'Passed', nextDue: '2027-11-20' })
    service.addVanEvent(ORG, 'owner', van.id, { kind: 'service', eventDate: '2026-11-14' })
    addJob('RUN-VAN', { description: 'Job with the van', vanId: van.id, vehicleReference: 'AEB 1234' })
    expect(() => service.saveVan(ORG, 'owner', { registration: 'aeb  1234' })).toThrow('already on the register')

    const file = service.vanFile(ORG, van.id)!
    expect(file.van).toMatchObject({ motDue: '2027-11-20', serviceDay: 'friday', driverUserId: TINO, driverName: 'Tino' })
    expect(file.drivers.map((event) => event.userName).sort()).toEqual(['Farai', 'Tino'])
    expect(file.mots).toHaveLength(1)
    expect(file.services).toHaveLength(1)
    expect(file.jobs.map((job) => job.vehicle)).toEqual(['AEB 1234'])
  })

  it('warns before a store, a worker or a van is booked twice', () => {
    const van = service.saveVan(ORG, 'owner', { registration: 'AEB 1234', serviceDay: 'tuesday' })
    addJob('RUN-1', { storeNumber: '1042', description: 'Fix tap', scheduledDate: '2026-11-24', assigneeId: FARAI, vanId: van.id })
    addJob('RUN-DONE', { storeNumber: '1042', description: 'Old job', scheduledDate: '2026-11-24' }, 'completed')
    jobIntakeRepository.create(ORG, 'mail:jobs', { storeNumber: '1042', description: 'From email', amount: 0, currency: 'USD' })

    const check = service.scheduleCheck(ORG, { storeNumber: 'store 1042', date: '2026-11-24', assigneeId: FARAI, vanId: van.id })
    expect(check.storeOpenJobs.map((job) => job.runId)).toEqual(['RUN-1'])
    expect(check.storeWaiting).toHaveLength(1)
    expect(check.workerSameDay.map((job) => job.runId)).toEqual(['RUN-1'])
    expect(check.vanSameDay.map((job) => job.runId)).toEqual(['RUN-1'])
    // 2026-11-24 is a Tuesday: the van's service day.
    expect(check.vanWarning).toBe('AEB 1234 goes in for its service on Tuesdays.')
    expect(service.scheduleCheck(ORG, { storeNumber: '1042', date: '2026-11-25', assigneeId: TINO }).workerSameDay).toEqual([])
  })

  it('flags an intake for a store and PO that is already booked', () => {
    addJob('RUN-PO', { storeNumber: '1042', poNumber: 'PO-77', description: 'Fix tap', reference: 'PO-77' })
    const repeat = jobIntakeRepository.create(ORG, 'mail:jobs', {
      storeNumber: '1042',
      poNumber: 'po-77',
      description: 'Same job, forwarded',
      amount: 0,
      currency: 'USD',
    })
    expect(repeat.duplicateOf).toBe('RUN-PO')
    expect(service.resolveDuplicateTarget(ORG, repeat.duplicateOf)).toEqual({
      kind: 'job',
      id: 'RUN-PO',
      reference: 'PO-77',
    })
    expect(service.pendingIntakes(ORG).find((item) => item.id === repeat.id)?.duplicateTarget).toEqual({
      kind: 'job',
      id: 'RUN-PO',
      reference: 'PO-77',
    })
    expect(service.storeFile(ORG, '1042')?.waitingToBook.find((item) => item.id === repeat.id)?.duplicateTarget).toEqual({
      kind: 'job',
      id: 'RUN-PO',
      reference: 'PO-77',
    })
    expect(service.resolveDuplicateTarget(ORG, 'gone-id')).toBeUndefined()
    const fresh = jobIntakeRepository.create(ORG, 'mail:jobs', {
      storeNumber: '1042',
      poNumber: 'PO-78',
      description: 'New job',
      amount: 0,
      currency: 'USD',
      reference: 'PO-78-new',
    })
    expect(fresh.duplicateOf).toBeUndefined()
    const second = jobIntakeRepository.create(ORG, 'mail:jobs', { storeNumber: '1042', poNumber: 'PO-78', description: 'Again', amount: 0, currency: 'USD' })
    expect(second.duplicateOf).toBe(fresh.id)
    expect(service.resolveDuplicateTarget(ORG, second.duplicateOf)).toEqual({
      kind: 'intake',
      id: fresh.id,
      reference: 'PO-78-new',
    })
  })

  it("matches an emailed job to a known store by subject number or postcode, with the store's address and usual branch", () => {
    upsertContact({ orgTenantId: ORG, name: '1535 - Swadlincote', notes: 'Address: 1535 - Swadlincote, Belmont Street\nContact: Unknown', storeNumber: '1535' })
    db.prepare(`UPDATE org_contacts SET postcode = 'DE11 8JU' WHERE store_number = '1535'`).run()
    addJob('RUN-L1', { storeNumber: '1535', description: 'Signage', branch: 'Luton' })
    addJob('RUN-L2', { storeNumber: '1535', description: 'Doors', branch: 'Luton' }, 'completed')
    addJob('RUN-P1', { storeNumber: '1535', description: 'Lights', branch: 'Peterborough' })

    const bySubject = service.matchStore(ORG, { subject: '1535 Swadlincote_Signage - EARLY START' })
    expect(bySubject).toMatchObject({ storeNumber: '1535', branch: 'Luton', postcode: 'DE11 8JU', address: '1535 - Swadlincote, Belmont Street' })
    expect(service.matchStore(ORG, { subject: 'Urgent leak', text: 'Site: Belmont St, de11 8ju' })?.storeNumber).toBe('1535')
    expect(service.matchStore(ORG, { subject: 'PO 99999 leak' })).toBeUndefined()
  })

  it('offers the branches and problem types already in use, most used first', () => {
    service.saveVan(ORG, 'owner', { registration: 'KN69 SYY', branch: 'Peterborough' })
    addJob('RUN-B1', { description: 'a', branch: 'Luton', problemType: 'Signage' })
    addJob('RUN-B2', { description: 'b', branch: 'Luton' })
    const choices = service.jobChoices(ORG)
    expect(choices.branches).toEqual(['Luton', 'Peterborough'])
    expect(choices.problemTypes[0]).toBe('Signage')
    expect(choices.problemTypes).toContain('Plumbing')
  })

  it('offers the cleaning types, matches the longest one in an email, and lists a PPM job as PPM', () => {
    const choices = service.jobChoices(ORG)
    expect(choices.problemTypes).toEqual(expect.arrayContaining(['Cleaning', 'High level cleaning', 'Litter picking']))
    expect(service.matchProblemType(ORG, 'Please book high level cleaning of the canopy')).toBe('High level cleaning')
    expect(service.matchProblemType(ORG, 'Litter picking around the car park')).toBe('Litter picking')
    expect(service.matchProblemType(ORG, 'Cleaning after the shopfitters')).toBe('Cleaning')

    addJob('RUN-PPM', { description: 'Quarterly gutter clean', orderType: 'ppm', problemType: 'High level cleaning' })
    addJob('RUN-REACTIVE', { description: 'Leak under the sink' })
    const jobs = service.listJobs(ORG)
    expect(jobs.find((job) => job.runId === 'RUN-PPM')).toMatchObject({ orderType: 'ppm', problemType: 'High level cleaning' })
    expect(jobs.find((job) => job.runId === 'RUN-REACTIVE')?.orderType).toBeUndefined()
  })

  it('links an open job or waiting intake to a store, branch, van and site, and clears a link', () => {
    upsertContact({ orgTenantId: ORG, name: 'Spar Borrowdale', storeNumber: '1042' })
    const van = service.saveVan(ORG, 'owner', { registration: 'AEB 1234' })
    addJob('RUN-LINK', { description: 'From email' }, 'paused', { workflowInput: { description: 'From email' } })

    const linked = service.linkJob(ORG, 'RUN-LINK', { storeNumber: '1042', branch: 'Luton', vanId: van.id, location: 'Borrowdale' })
    expect(linked).toMatchObject({ storeNumber: '1042', branch: 'Luton', vehicle: 'AEB 1234', location: 'Borrowdale', clientName: 'Spar Borrowdale' })
    const stored = db.prepare(`SELECT input, output FROM workflow_runs WHERE id = 'RUN-LINK'`).get() as { input: string; output: string }
    expect(JSON.parse(stored.output).workflowInput).toMatchObject({ vanId: van.id, branch: 'Luton' })
    expect((service.linkJob(ORG, 'RUN-LINK', { vanId: null }) as { vehicle?: string }).vehicle).toBeUndefined()

    const intake = jobIntakeRepository.create(ORG, 'mail:jobs', { description: 'Waiting', amount: 0, currency: 'USD' })
    expect(service.linkJob(ORG, intake.id, { storeNumber: '1042', branch: 'Luton' })).toMatchObject({ branch: 'Luton' })
    expect(jobIntakeRepository.getForTenant(intake.id, ORG)!.payload.storeNumber).toBe('1042')

    addJob('RUN-FINISHED', { description: 'Done' }, 'completed')
    expect(() => service.linkJob(ORG, 'RUN-FINISHED', { branch: 'Luton' })).toThrow('finished or cancelled')
    service.saveVan(ORG, 'owner', { id: van.id, status: 'off_road' })
    expect(() => service.linkJob(ORG, 'RUN-LINK', { vanId: van.id })).toThrow('off the road')
  })

  it('books a job for a day and a start time, and takes it off the calendar again', () => {
    const emailed = { description: 'Leak', sourceType: 'email', sourceSubject: 'RE: FW: Leak at store 1042' }
    addJob('RUN-BOOK', emailed, 'paused', { workflowInput: emailed })
    expect(service.listJobs(ORG).find((job) => job.runId === 'RUN-BOOK')?.emailSubject).toBe('Leak at store 1042')

    const booked = service.linkJob(ORG, 'RUN-BOOK', { scheduledDate: '2026-12-02', scheduledTime: '9:30' })
    expect(booked).toMatchObject({ scheduledDate: '2026-12-02', scheduledTime: '09:30' })
    const stored = db.prepare(`SELECT input, output FROM workflow_runs WHERE id = 'RUN-BOOK'`).get() as { input: string; output: string }
    expect(JSON.parse(stored.output).workflowInput).toMatchObject({ scheduledDate: '2026-12-02', scheduledTime: '09:30' })

    expect(() => service.linkJob(ORG, 'RUN-BOOK', { scheduledTime: '25:00' })).toThrow('hours and minutes')
    expect(() => service.linkJob(ORG, 'RUN-BOOK', { scheduledDate: '02/12/2026' })).toThrow('day of the visit')

    const cleared = service.linkJob(ORG, 'RUN-BOOK', { scheduledDate: '' }) as { scheduledDate?: string; scheduledTime?: string }
    expect(cleared.scheduledDate).toBeUndefined()
    expect(cleared.scheduledTime).toBeUndefined()

    const intake = jobIntakeRepository.create(ORG, 'mail:jobs', { description: 'Waiting', amount: 0, currency: 'USD' })
    expect(service.linkJob(ORG, intake.id, { scheduledDate: '2026-12-03', scheduledTime: '14:00' })).toMatchObject({
      scheduledDate: '2026-12-03',
      scheduledTime: '14:00',
    })
  })

  it("links an emailed job request to the store, a named branch and van, and the organisation's own problem type", () => {
    upsertContact({ orgTenantId: ORG, name: '1535 - Swadlincote', notes: 'Address: Belmont Street', storeNumber: '1535' })
    addJob('RUN-HIST', { storeNumber: '1535', description: 'Old', branch: 'Luton', problemType: 'Fire alarm' })
    addJob('RUN-WED', { description: 'Other', branch: 'Wednesbury' })
    const van = service.saveVan(ORG, 'owner', { registration: 'KN69 SYY', branch: 'Wednesbury' })

    const emailed = service.linkIntake(
      ORG,
      { storeNumber: '1535' },
      { subject: 'PO 4411', text: 'Fire alarm beeping in the stock room\nDepot: Wednesbury\nVan kn69syy please', problemTypeGuess: 'Electrical' },
    )
    expect(emailed).toMatchObject({
      storeNumber: '1535',
      clientName: '1535 - Swadlincote',
      location: 'Belmont Street',
      branch: 'Wednesbury',
      vanId: van.id,
      vehicleReference: 'KN69 SYY',
      problemType: 'Fire alarm',
    })
    // A town in an address is not a branch; the store's usual branch is used instead.
    expect(service.linkIntake(ORG, { storeNumber: '1535' }, { text: 'Site: 4 Wednesbury Road' })).toMatchObject({ branch: 'Luton' })
    // What the office typed stays.
    expect(service.linkIntake(ORG, { storeNumber: '1535', problemType: 'plumbing', branch: 'Peterborough' }, { text: 'Fire alarm' }))
      .toMatchObject({ problemType: 'Plumbing', branch: 'Peterborough' })
  })

  it("puts the new worker's van on the job, unless the office chose another van", () => {
    const farai = service.saveVan(ORG, 'owner', { registration: 'AEB 1234', driverUserId: FARAI })
    const tino = service.saveVan(ORG, 'owner', { registration: 'KN69 SYY', driverUserId: TINO })
    const spare = service.saveVan(ORG, 'owner', { registration: 'SP4 RE11' })
    addJob('RUN-VAN', { description: 'Leak' })

    expect(service.linkAssigneeVan(ORG, 'RUN-VAN', FARAI)?.id).toBe(farai.id)
    // Moved to Tino: Farai's van goes back with Farai, Tino's comes on.
    expect(service.linkAssigneeVan(ORG, 'RUN-VAN', TINO, FARAI)?.id).toBe(tino.id)
    expect(service.listJobs(ORG).find((job) => job.runId === 'RUN-VAN')?.vehicle).toBe('KN69 SYY')

    service.linkJob(ORG, 'RUN-VAN', { vanId: spare.id })
    expect(service.linkAssigneeVan(ORG, 'RUN-VAN', FARAI, TINO)).toBeUndefined()
    expect(service.listJobs(ORG).find((job) => job.runId === 'RUN-VAN')?.vehicle).toBe('SP4 RE11')
  })

  describe('jobs mailbox', () => {
    const config: MailIntakeConfig = {
      tenantId: 't',
      clientId: 'c',
      clientSecret: 's',
      mailbox: 'jobs@sgk.test',
      orgTenantId: ORG,
      folder: 'inbox',
      pollSeconds: 120,
      firstSyncDays: 14,
      readSent: false,
    }
    const message = (id: string, subject: string, content: string) => ({
      id,
      internetMessageId: `<${id}@mail>`,
      subject,
      from: { emailAddress: { address: 'maintenance@spar.test', name: 'Spar Maintenance' } },
      body: { contentType: 'text', content },
    })

    function graphFetch(pages: Array<Record<string, unknown>>, calls: string[]) {
      return (async (url: string) => {
        calls.push(String(url))
        if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 'x', expires_in: 3600 }))
        if (String(url).includes('internetMessageHeaders')) return new Response(JSON.stringify({ internetMessageHeaders: [] }))
        const plain = decodeURIComponent(String(url))
        if (
          String(url).includes('/attachments') ||
          plain.includes('internetMessageId eq') ||
          plain.includes('conversationId eq') ||
          plain.includes('$search=')
        ) {
          return new Response(JSON.stringify({ value: [] }))
        }
        return new Response(JSON.stringify(pages.shift() || { value: [] }))
      }) as unknown as typeof fetch
    }

    it('takes the PO email and its file from another folder when the job opens from a reply', async () => {
      const pdf = Buffer.from('%PDF-1.4 order').toString('base64')
      const reply = {
        ...message('c2', 'Re: PO Operational Costs - Store: GB1514 - Order No. - 624962772', 'Again the information came from SGK.'),
        conversationId: 'conv-po',
        receivedDateTime: '2026-11-30T15:51:00Z',
      }
      const original = {
        ...message('c1', 'PO Operational Costs - Store: GB1514 - Order No. - 624962772', 'Melanie Tamburino\nPhone: 01392 449715\nEmail: fm.exe@lidl.test'),
        conversationId: 'conv-po',
        receivedDateTime: '2026-11-30T13:22:00Z',
        hasAttachments: true,
      }
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40_000, 1)]).toString('base64')
      const firstPo = {
        ...message('p0', 'PO Operational Costs - Store: GB1514 - Order No. - 624962772', 'Tiles in the warehouse are broken'),
        conversationId: 'conv-first',
        receivedDateTime: '2026-11-23T16:36:00Z',
      }
      const report = {
        ...message('n0', 'Contractor Attendance Report 624962772', 'See attached'),
        from: { emailAddress: { address: 'noreply@lidl.test' } },
        conversationId: 'conv-report',
        hasAttachments: true,
      }
      const fetcher = (async (url: string) => {
        const address = String(url)
        const plain = decodeURIComponent(address)
        if (address.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'x', expires_in: 3600 }))
        if (address.includes('internetMessageHeaders')) return new Response(JSON.stringify({ internetMessageHeaders: [] }))
        if (plain.includes('conversationId eq')) return new Response(JSON.stringify({ value: [original, reply] }))
        if (plain.includes('$search="624962772"')) return new Response(JSON.stringify({ value: [reply, firstPo, report] }))
        if (address.includes('/messages/c1/attachments')) {
          return new Response(
            JSON.stringify({
              value: [{ '@odata.type': '#microsoft.graph.fileAttachment', name: '31336455_GB1514.pdf', contentType: 'application/pdf', contentBytes: pdf }],
            }),
          )
        }
        if (address.includes('/messages/p0/attachments')) {
          return new Response(
            JSON.stringify({
              value: [{ '@odata.type': '#microsoft.graph.fileAttachment', name: 'Screenshot_2026-11-23_163541.png', contentType: 'image/png', contentBytes: png }],
            }),
          )
        }
        if (address.includes('/messages/n0/attachments')) {
          return new Response(
            JSON.stringify({
              value: [{ '@odata.type': '#microsoft.graph.fileAttachment', name: 'Attendance-624962772.pdf', contentType: 'application/pdf', contentBytes: Buffer.from('%PDF-1.4 attendance report').toString('base64') }],
            }),
          )
        }
        if (address.includes('/attachments')) return new Response(JSON.stringify({ value: [] }))
        if (address.includes('/mailFolders/inbox/')) {
          return new Response(JSON.stringify({ value: [reply], '@odata.deltaLink': `${GRAPH_DELTA}?token=po` }))
        }
        return new Response(JSON.stringify({ value: [] }))
      }) as unknown as typeof fetch
      const service = new MicrosoftGraphMailIntakeService(() => config, fetcher)
      expect(await service.syncNow()).toMatchObject({ imported: 1, failed: 0 })
      const [intake] = jobIntakeRepository.listForTenant(ORG)
      expect(intake.attachments.map((file) => file.filename).sort()).toEqual([
        '31336455_GB1514.pdf',
        'Attendance-624962772.pdf',
        'Screenshot_2026-11-23_163541.png',
      ])
      expect(jobIntakeRepository.mailThread(ORG, intake.id)).toHaveLength(4)
      expect(jobIntakeRepository.mailThread(ORG, intake.id).some((mail) => /contractor attendance report/i.test(mail.subject))).toBe(true)
      jobIntakeOpeningService.keepEmailDescriptions(ORG)
      expect(jobIntakeRepository.getForTenant(intake.id, ORG)?.payload.description).toBe('Tiles in the warehouse are broken')
    })

    it('files a late noreply contractor attendance report on the open store order (after worker close)', async () => {
      const orderMail = {
        ...message('late-po', 'PO Operational Costs - Store: GB1514 - Order No. - 624962772', 'Tiles in the warehouse are broken'),
        conversationId: 'conv-late-po',
      }
      const report = {
        ...message('late-rep', 'Contractor Attendance Report 624962772', 'See attached'),
        from: { emailAddress: { address: 'noreply@lidl.test' } },
        conversationId: 'conv-late-report',
        hasAttachments: true,
      }
      expect(isAttendanceReport(report)).toBe(true)
      expect(attendanceReportOrder(String(report.subject))).toBe('624962772')
      expect(attendanceReportOrder('Contractor Attendance Report')).toBeUndefined()
      expect(
        attendanceReportOrderFromAttachments([
          { filename: '624941922_GB.pdf', mediaType: 'application/pdf' },
        ]),
      ).toBe('624941922')
      // Real Lidl rapport layout (PO 625008815): Order No. + Store sit in the PDF body.
      expect(
        attendanceReportFieldsFromText(
          'Rapport Sheet Fault (32689199)\n625008815Order No. Store: GB1516\nStreet: Mackadown Lane\nPostcode/City: B33 0NG',
        ),
      ).toEqual({ order: '625008815', store: 'GB1516', fault: '32689199' })
      expect(attendanceReportFieldsFromText('')).toEqual({})
      expect(await attendanceReportOrderFromPdfBytes([{ filename: 'scan.pdf', mediaType: 'application/pdf', contentBase64: '' }])).toBeUndefined()
      expect(emailIsNotAJob(report)).toBe(true)

      let inbox: unknown[] = [orderMail]
      const fetcher = (async (url: string) => {
        const address = String(url)
        if (address.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'x', expires_in: 3600 }))
        if (address.includes('internetMessageHeaders')) return new Response(JSON.stringify({ internetMessageHeaders: [] }))
        if (address.includes('/messages/late-rep/attachments')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  '@odata.type': '#microsoft.graph.fileAttachment',
                  name: 'Attendance-624962772.pdf',
                  contentType: 'application/pdf',
                  contentBytes: Buffer.from('%PDF-1.4 late attendance').toString('base64'),
                },
              ],
            }),
          )
        }
        if (address.includes('/attachments')) return new Response(JSON.stringify({ value: [] }))
        if (address.includes('/mailFolders/inbox/')) {
          return new Response(JSON.stringify({ value: inbox, '@odata.deltaLink': `${GRAPH_DELTA}?token=late-att` }))
        }
        return new Response(JSON.stringify({ value: [] }))
      }) as unknown as typeof fetch

      const service = new MicrosoftGraphMailIntakeService(() => config, fetcher)
      expect(await service.syncNow()).toMatchObject({ imported: 1, failed: 0 })
      const [intake] = jobIntakeRepository.listForTenant(ORG)
      expect(intake?.payload?.poNumber).toBe('624962772')

      inbox = [report]
      expect(await service.syncNow()).toMatchObject({ completionEmails: 1, skipped: 0, failed: 0 })
      expect(jobIntakeRepository.mailThread(ORG, intake.id).some((mail) => /contractor attendance report/i.test(String(mail.subject)))).toBe(true)
      expect(jobIntakeRepository.getForTenant(intake.id, ORG)?.attachments.some((file) => /Attendance-624962772\.pdf/i.test(file.filename))).toBe(true)
    })

    it('keeps a reply about an order already opened on that job, and a hand edit of the description', async () => {
      const order = (id: string, subject: string, content: string, conversationId: string) => ({
        ...message(id, subject, content),
        conversationId,
        receivedDateTime: id === 'a1' ? '2026-11-30T13:22:00Z' : '2026-11-30T15:51:00Z',
      })
      const calls: string[] = []
      const service = new MicrosoftGraphMailIntakeService(
        () => config,
        graphFetch(
          [
            {
              value: [
                order('a1', 'PO Operational Costs - Store: GB1514 - Order No. - 624962772', 'Melanie Tamburino\nEmail: fm.exe@lidl.test', 'conv-po'),
                order('a2', 'Re: PO Operational Costs - Store: GB1514 - Order No. - 624962772', 'The replacement tiles are in the warehouse.', 'conv-other'),
              ],
              '@odata.deltaLink': `${GRAPH_DELTA}?token=replyjob`,
            },
          ],
          calls,
        ),
      )
      expect(await service.syncNow()).toMatchObject({ imported: 1, replies: 1, failed: 0 })
      const intakes = jobIntakeRepository.listForTenant(ORG)
      expect(intakes).toHaveLength(1)
      expect(jobIntakeRepository.mailThread(ORG, intakes[0].id).map((entry) => entry.bodyText)).toEqual([
        'Melanie Tamburino\nEmail: fm.exe@lidl.test',
        'The replacement tiles are in the warehouse.',
      ])
      jobIntakeRepository.saveJobDetails(ORG, intakes[0].id, { description: 'Office note: tiles in the warehouse' })
      jobIntakeOpeningService.keepEmailDescriptions(ORG)
      expect(jobIntakeRepository.getForTenant(intakes[0].id, ORG)?.payload.description).toBe('Office note: tiles in the warehouse')
    })

    it('keeps a large PO file Graph leaves out of the JSON, including when search no longer lists that email', async () => {
      const bytes = Buffer.from('%PDF-1.4 large order')
      const old = {
        ...message('old', 'PO Operational Costs - Store: GB1250 - Order No. - 624822417', ''),
        conversationId: 'conv-old',
      }
      let listed = true
      const fetcher = (async (url: string) => {
        const address = String(url)
        const plain = decodeURIComponent(address)
        if (address.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'x', expires_in: 3600 }))
        if (address.includes('internetMessageHeaders')) return new Response(JSON.stringify({ internetMessageHeaders: [] }))
        if (address.endsWith('/$value')) return new Response(bytes)
        if (address.includes('/attachments/file1')) {
          return new Response(JSON.stringify({ id: 'file1', '@odata.type': '#microsoft.graph.fileAttachment', name: '31041642_GB1250.pdf' }))
        }
        if (address.includes('/attachments')) {
          return new Response(
            JSON.stringify({
              value: [{ id: 'file1', '@odata.type': '#microsoft.graph.fileAttachment', name: '31041642_GB1250.pdf', size: 4_000_000 }],
            }),
          )
        }
        if (plain.includes('$search=')) return new Response(JSON.stringify({ value: listed ? [old] : [] }))
        if (plain.includes("internetMessageId eq '<old@mail>'")) return new Response(JSON.stringify({ value: [{ ...old, hasAttachments: true }] }))
        if (plain.includes('conversationId eq') || plain.includes('internetMessageId eq')) return new Response(JSON.stringify({ value: [] }))
        if (address.includes('token=large')) return new Response(JSON.stringify({ value: [], '@odata.deltaLink': `${GRAPH_DELTA}?token=large` }))
        if (address.includes('/mailFolders/inbox/')) {
          return new Response(
            JSON.stringify({
              value: [{ ...message('new', 'Re: PO 624822417', 'Please see the attached order.'), conversationId: 'conv-new', hasAttachments: false }],
              '@odata.deltaLink': `${GRAPH_DELTA}?token=large`,
            }),
          )
        }
        return new Response(JSON.stringify({ value: [] }))
      }) as unknown as typeof fetch
      const service = new MicrosoftGraphMailIntakeService(() => config, fetcher)
      expect(await service.syncNow()).toMatchObject({ imported: 1, failed: 0 })
      const [intake] = jobIntakeRepository.listForTenant(ORG)
      expect(intake.attachments.map((file) => file.filename)).toEqual(['31041642_GB1250.pdf'])

      DatabaseManager.getDatabase().prepare(`DELETE FROM job_intake_attachments WHERE intake_id = ?`).run(intake.id)
      DatabaseManager.getDatabase()
        .prepare(`UPDATE job_intakes SET payload_json = json_set(payload_json, '$.sourceFilesChecked', 0) WHERE id = ?`)
        .run(intake.id)
      listed = false
      await service.syncNow()
      expect(jobIntakeRepository.getForTenant(intake.id, ORG)?.attachments.map((file) => file.filename)).toEqual(['31041642_GB1250.pdf'])
    })

    it('downloads one email once when Graph returns it under two ids', async () => {
      const pdf = Buffer.from('%PDF-1.4 same order').toString('base64')
      const attachmentCalls: string[] = []
      const sameEmail = {
        internetMessageId: '<po@mail>',
        subject: 'PO Operational Costs - Store: GB1250 - Order No. - 624822417',
        from: { emailAddress: { address: 'maintenance@spar.test', name: 'Spar Maintenance' } },
        body: { contentType: 'text', content: '' },
        hasAttachments: true,
        conversationId: 'conv-po',
      }
      const fetcher = (async (url: string) => {
        const address = String(url)
        const plain = decodeURIComponent(address)
        if (address.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'x', expires_in: 3600 }))
        if (address.includes('internetMessageHeaders')) return new Response(JSON.stringify({ internetMessageHeaders: [] }))
        if (address.includes('/attachments')) {
          attachmentCalls.push(address)
          return new Response(
            JSON.stringify({
              value: [{ '@odata.type': '#microsoft.graph.fileAttachment', name: '624822417_GB1250.pdf', contentType: 'application/pdf', contentBytes: pdf }],
            }),
          )
        }
        if (plain.includes('conversationId eq')) return new Response(JSON.stringify({ value: [{ ...sameEmail, id: 'from-filter' }] }))
        if (plain.includes('$search=')) return new Response(JSON.stringify({ value: [{ ...sameEmail, id: 'from-search' }] }))
        if (plain.includes('internetMessageId eq')) return new Response(JSON.stringify({ value: [] }))
        if (address.includes('/mailFolders/inbox/')) {
          return new Response(
            JSON.stringify({
              value: [{ ...message('reply', 'Re: PO 624822417', 'See the order.'), conversationId: 'conv-reply', hasAttachments: false }],
              '@odata.deltaLink': `${GRAPH_DELTA}?token=once`,
            }),
          )
        }
        return new Response(JSON.stringify({ value: [] }))
      }) as unknown as typeof fetch
      const service = new MicrosoftGraphMailIntakeService(() => config, fetcher)
      expect(await service.syncNow()).toMatchObject({ imported: 1, failed: 0 })
      const poFetches = attachmentCalls.filter((url) => url.includes('/from-filter/') || url.includes('/from-search/'))
      expect(poFetches.map((url) => url.includes('/from-search/'))).toEqual([false])
      const [intake] = jobIntakeRepository.listForTenant(ORG)
      expect(intake.attachments.map((file) => file.filename)).toEqual(['624822417_GB1250.pdf'])
    })

    it('keeps a pasted photo and the purchase order when Outlook says there are no attachments', async () => {
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20_000, 7)]).toString('base64')
      const pdf = Buffer.from('%PDF-1.4 order').toString('base64')
      const photo = {
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: 'image001.png',
        contentType: 'image/png',
        isInline: true,
        contentBytes: png,
      }
      const order = {
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: '624900001_GB1042.pdf',
        contentType: 'application/pdf',
        contentBytes: pdf,
      }
      const fetcher = (async (url: string) => {
        const address = String(url)
        if (address.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'x', expires_in: 3600 }))
        if (address.includes('internetMessageHeaders')) return new Response(JSON.stringify({ internetMessageHeaders: [] }))
        if (address.includes('/attachments') && address.includes('page=2')) return new Response(JSON.stringify({ value: [order] }))
        if (address.includes('/attachments')) {
          return new Response(JSON.stringify({ value: [photo], '@odata.nextLink': `${address}${address.includes('?') ? '&' : '?'}page=2` }))
        }
        if (address.includes('conversationId eq') || address.includes('$search=') || address.includes('internetMessageId eq')) {
          return new Response(JSON.stringify({ value: [] }))
        }
        if (address.includes('/mailFolders/inbox/')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  ...message(
                    'inline',
                    'PO Operational Costs - Store: GB1042 - Order No. - 624900001',
                    'Hi\nETA 1: tomorrow 09:00\nDescription: fix the lobby door\nThanks',
                  ),
                  hasAttachments: false,
                  conversationId: 'conv-inline',
                },
              ],
              '@odata.deltaLink': `${GRAPH_DELTA}?token=inline`,
            }),
          )
        }
        return new Response(JSON.stringify({ value: [] }))
      }) as unknown as typeof fetch
      const service = new MicrosoftGraphMailIntakeService(() => config, fetcher)
      expect(await service.syncNow()).toMatchObject({ imported: 1, failed: 0 })
      const [intake] = jobIntakeRepository.listForTenant(ORG)
      expect(intake.payload.description).toBe('fix the lobby door')
      expect(intake.attachments.map((file) => file.filename).sort()).toEqual(['624900001_GB1042.pdf', 'image001.png'])
      expect(intake.attachments.find((file) => file.filename === 'image001.png')?.mediaType).toBe('image/png')
    })

    it('reads the store from the PO file name and drops a dash after the number', () => {
      expect(storeFromFileNames(['image.png', '624822417_GB1250.pdf'])).toBe('1250')
      expect(storeFromFileNames(['31329821_GB01032.pdf'])).toBe('1032')
      expect(storeFromFileNames(['quote.pdf'])).toBeUndefined()
      expect(parseJobEmail('Re: PO 624530195 / 42160005 Store 1743- Job Not Completed', '').storeNumber).toBe('1743')
    })

    it('turns each email into one intake, once, and picks up the store from the sender', async () => {
      upsertContact({ orgTenantId: ORG, name: 'Spar Borrowdale', email: 'maintenance@spar.test', phone: '+263771000001', storeNumber: '1042' })
      const calls: string[] = []
      const service = new MicrosoftGraphMailIntakeService(
        () => config,
        graphFetch(
          [
            {
              value: [message('m1', 'New job PO 5531', 'Description: Replace broken door closer\nRequired by 25/11/2026')],
              '@odata.deltaLink': `${GRAPH_DELTA}?token=1`,
            },
            { value: [message('m1', 'New job PO 5531', 'repeat delivery')], '@odata.deltaLink': `${GRAPH_DELTA}?token=2` },
          ],
          calls,
        ),
      )
      const first = await service.syncNow()
      expect(first).toMatchObject({ imported: 1, failed: 0 })
      const second = await service.syncNow()
      expect(second).toMatchObject({ imported: 0, alreadySaved: 1 })
      expect(calls.filter((url) => url.startsWith(GRAPH_DELTA))).toEqual([`${GRAPH_DELTA}?token=1`])

      const [intake] = jobIntakeRepository.listForTenant(ORG)
      expect(intake.payload).toMatchObject({
        storeNumber: '1042',
        poNumber: '5531',
        reference: '5531',
        clientName: 'Spar Borrowdale',
        clientPhone: '+263771000001',
        description: 'Replace broken door closer',
        scheduledDate: '2026-11-25',
        sourceType: 'email',
      })
      expect(service.status(ORG)).toMatchObject({ connected: true, imported: 1, lastError: undefined })
    })

    it('names the job by its PO number, and never reads a word as a number', async () => {
      const calls: string[] = []
      const service = new MicrosoftGraphMailIntakeService(
        () => config,
        graphFetch(
          [
            {
              value: [
                message('n1', 'Chiller down', 'Job: Replace door closer\nStore 1042'),
                message('n2', 'Leak', 'PO number: 7788-A\nDescription: Burst pipe in the kitchen'),
              ],
              '@odata.deltaLink': `${GRAPH_DELTA}?token=11`,
            },
          ],
          calls,
        ),
      )
      expect(await service.syncNow()).toMatchObject({ imported: 2, failed: 0 })
      const intakes = jobIntakeRepository.listForTenant(ORG)
      const noNumber = intakes.find((item) => item.payload.sourceSubject === 'Chiller down')!
      const withPo = intakes.find((item) => item.payload.sourceSubject === 'Leak')!
      expect(noNumber.payload.poNumber).toBeUndefined()
      expect(noNumber.payload.reference).toMatch(/^EM-/)
      expect(noNumber.payload.description).toContain('Replace door closer')
      expect(withPo.payload).toMatchObject({ poNumber: '7788-A', reference: '7788-A', description: 'Burst pipe in the kitchen' })
    })

    it('keeps a reply in the same conversation, and the office answer from Sent Items, on the job instead of a new job', async () => {
      const calls: string[] = []
      const inThread = (id: string, subject: string, content: string, from = 'maintenance@spar.test') => ({
        ...message(id, subject, content),
        conversationId: 'conv-1',
        from: { emailAddress: { address: from } },
        receivedDateTime: `2026-11-2${id.slice(-1)}T08:00:00Z`,
        webLink: id === 'r1' ? 'https://outlook.office.com/mail/r1' : 'https://evil.example/r1',
      })
      const service = new MicrosoftGraphMailIntakeService(
        () => ({ ...config, readSent: true }),
        graphFetch(
          [
            {
              value: [inThread('r1', 'Job PO 9001', 'Description: Fix the fridge door'), inThread('r2', 'RE: Job PO 9001', 'Also the light is out')],
              '@odata.deltaLink': `${GRAPH_DELTA}?token=5`,
            },
            { value: [inThread('r3', 'RE: Job PO 9001', 'We will come on Tuesday', 'jobs@sgk.test'), { ...message('x9', 'Other', 'not ours'), conversationId: 'conv-other' }], '@odata.deltaLink': `${GRAPH_DELTA}?sent=1` },
          ],
          calls,
        ),
      )
      const result = await service.syncNow()
      expect(result).toMatchObject({ imported: 1, replies: 2, failed: 0 })
      expect(calls.some((url) => url.includes('/mailFolders/sentitems/'))).toBe(true)
      const intakes = jobIntakeRepository.listForTenant(ORG)
      expect(intakes).toHaveLength(1)
      const thread = jobIntakeRepository.mailThread(ORG, intakes[0].id)
      expect(thread.map((entry) => [entry.direction, entry.bodyText])).toEqual([
        ['in', 'Description: Fix the fridge door'],
        ['in', 'Also the light is out'],
        ['out', 'We will come on Tuesday'],
      ])
      expect(thread[0].webLink).toBe('https://outlook.office.com/mail/r1')
      expect(thread[1].webLink).toBeUndefined()
      expect(db.prepare('SELECT COUNT(*) AS n FROM mail_intake_state').get()).toEqual({ n: 2 })
    })

    it('answers the latest email on a job from the jobs mailbox and keeps the answer on the thread once', async () => {
      const posts: Array<{ url: string; body?: unknown }> = []
      const pages: Array<Record<string, unknown>> = [
        {
          value: [
            {
              ...message('q1', 'FW: Job PO 9100', 'Description: Leaking tap'),
              conversationId: 'conv-q',
              receivedDateTime: '2026-11-27T09:00:00Z',
            },
          ],
          '@odata.deltaLink': `${GRAPH_DELTA}?token=q`,
        },
      ]
      const fetcher = (async (url: string, init?: { method?: string; body?: string }) => {
        const address = String(url)
        if (address.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'x', expires_in: 3600 }))
        if (address.includes('internetMessageHeaders')) return new Response(JSON.stringify({ internetMessageHeaders: [] }))
        if (address.includes('/attachments') || /conversationId eq|\$search=/.test(decodeURIComponent(address))) {
          return new Response(JSON.stringify({ value: [] }))
        }
        if (init?.method === 'POST') {
          posts.push({ url: address, body: init.body ? JSON.parse(init.body) : undefined })
          if (address.endsWith('/send')) return new Response(null, { status: 202 })
          return new Response(
            JSON.stringify({ id: 'draft-1', internetMessageId: '<draft-1@mail>', conversationId: 'conv-q', subject: 'RE: FW: Job PO 9100' }),
          )
        }
        if (address.includes('/messages?')) {
          const plain = decodeURIComponent(address)
          expect(plain).toContain("internetMessageId eq '<q1@mail>'")
          // The answer looks the message up by a short select. The file check uses the full select and finds nothing new here.
          if (plain.includes('$select=id&')) return new Response(JSON.stringify({ value: [{ id: 'graph-q1' }] }))
          return new Response(JSON.stringify({ value: [] }))
        }
        return new Response(JSON.stringify(pages.shift() || { value: [] }))
      }) as unknown as typeof fetch
      const mail = new MicrosoftGraphMailIntakeService(() => config, fetcher)
      expect(await mail.syncNow()).toMatchObject({ imported: 1 })
      const [intake] = jobIntakeRepository.listForTenant(ORG)

      await expect(mail.reply(ORG, intake.id, { text: '   ' })).rejects.toThrow('Write the answer first.')
      const sent = await mail.reply(ORG, intake.id, { text: 'We will be there on Tuesday at 9.' })
      expect(sent).toMatchObject({ direction: 'out', bodyText: 'We will be there on Tuesday at 9.', sender: 'jobs@sgk.test' })
      expect(posts.map((post) => post.url.replace(/^.*\/messages\//, ''))).toEqual(['graph-q1/createReply', 'draft-1/send'])
      expect(posts[0].body).toEqual({ comment: 'We will be there on Tuesday at 9.' })

      await mail.reply(ORG, intake.id, { text: 'Copy to all.', replyAll: true })
      expect(posts[2].url).toContain('/createReplyAll')

      // The same message read back from Sent Items is not added a second time.
      jobIntakeRepository.addMailMessage(ORG, intake.id, {
        internetMessageId: '<draft-1@mail>',
        direction: 'out',
        bodyText: 'We will be there on Tuesday at 9.',
        receivedAt: new Date().toISOString(),
      })
      const thread = jobIntakeRepository.mailThread(ORG, intake.id)
      expect(thread.map((entry) => entry.direction)).toEqual(['in', 'out'])
    })

    it('does not move past a page it could not save, so the email is read again', async () => {
      const calls: string[] = []
      const service = new MicrosoftGraphMailIntakeService(
        () => config,
        graphFetch([{ value: [message('m2', 'Job', 'Fix it')], '@odata.deltaLink': `${GRAPH_DELTA}?token=9` }], calls),
      )
      const spy = jest.spyOn(jobIntakeRepository, 'create').mockImplementation(() => {
        throw new Error('disk full')
      })
      const result = await service.syncNow()
      spy.mockRestore()
      expect(result.failed).toBe(1)
      expect(db.prepare('SELECT delta_link AS d FROM mail_intake_state').get()).toEqual({ d: null })
    })

    it('reads drafts and no-reply or bounce mail without turning them into jobs', async () => {
      const calls: string[] = []
      const bounce = { ...message('m3', 'Undeliverable: job', 'Your message could not be delivered'), from: { emailAddress: { address: 'Postmaster@spar.test' } } }
      const draft = { ...message('m4', 'Half written', 'x'), isDraft: true }
      const security = {
        ...message('m6', 'New recommendation available', 'Review this security recommendation'),
        from: { emailAddress: { address: 'mssecurity-noreply@microsoft.com', name: 'Microsoft Security' } },
      }
      const hire = {
        ...message('m7', '[DO NOT REPLY] ETA Provided', 'ETA 1: scissor lift'),
        from: { emailAddress: { address: 'onecall@hss.com', name: 'HSS ProService' } },
      }
      const remittance = {
        ...message('m8', 'Payment Advice Note from 01.12.2026', 'Please find attached'),
        from: { emailAddress: { address: 'paymentadvice@lidl.co.uk' } },
      }
      const away = message('m9', 'Annual Leave Re: Store 1090 Till Gate Report', 'Please note I am currently on annual leave')
      const statement = {
        ...message('m10', 'Statement As of 30/11/2026', 'Please find attached your latest statement.'),
        from: { emailAddress: { address: 'accounts@meonuk.com' } },
      }
      const overages = {
        ...message('m11', 'SGK Construction - Overages', 'You went 2 users over your contracted amount.'),
        from: { emailAddress: { address: 'billy.jones@asolvi.com' } },
      }
      const service = new MicrosoftGraphMailIntakeService(
        () => config,
        graphFetch(
          [{ value: [bounce, draft, security, hire, remittance, away, statement, overages, message('m5', 'Job PO 7', 'Description: Fix the door')], '@odata.deltaLink': `${GRAPH_DELTA}?token=3` }],
          calls,
        ),
      )
      const result = await service.syncNow()
      expect(result).toMatchObject({ imported: 1, skipped: 8, failed: 0 })
    })

    it('keeps the zone written on the email, instead of the UTC time alone', async () => {
      const calls: string[] = []
      const service = new MicrosoftGraphMailIntakeService(
        () => config,
        (async (url: string) => {
          calls.push(String(url))
          if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 'x', expires_in: 3600 }))
          if (String(url).includes('internetMessageHeaders')) {
            return new Response(JSON.stringify({ internetMessageHeaders: [{ name: 'Date', value: 'Sun, 29 Nov 2026 16:29:11 -0800' }] }))
          }
          return new Response(
            JSON.stringify({
              value: [{ ...message('z1', 'Job PO 4400', 'Description: Night call'), receivedDateTime: '2026-11-30T00:29:20Z' }],
              '@odata.deltaLink': `${GRAPH_DELTA}?token=z`,
            }),
          )
        }) as unknown as typeof fetch,
      )
      expect(await service.syncNow()).toMatchObject({ imported: 1, failed: 0 })
      const [intake] = jobIntakeRepository.listForTenant(ORG)
      expect(jobIntakeRepository.mailThread(ORG, intake.id)[0].receivedAt).toBe('2026-11-29T16:29:11-08:00')
      expect(calls.some((url) => url.includes('internetMessageHeaders'))).toBe(true)
    })

    it('asks for text bodies and ids that survive a move to another folder', async () => {
      const seen: Array<Record<string, string> | undefined> = []
      const fetcher = (async (url: string, init?: { headers?: Record<string, string> }) => {
        if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 'x', expires_in: 3600 }))
        seen.push(init?.headers)
        return new Response(JSON.stringify({ value: [], '@odata.deltaLink': `${GRAPH_DELTA}?token=4` }))
      }) as unknown as typeof fetch
      await new MicrosoftGraphMailIntakeService(() => config, fetcher).syncNow()
      expect(seen[0]?.Prefer).toBe('outlook.body-content-type="text", IdType="ImmutableId"')
    })

    it('refuses a page or delta link that does not point at Graph, so the token is never sent elsewhere', async () => {
      const calls: string[] = []
      const service = new MicrosoftGraphMailIntakeService(
        () => config,
        graphFetch([{ value: [], '@odata.nextLink': 'https://evil.example/v1.0/steal' }], calls),
      )
      const result = await service.syncNow()
      expect(result.error).toMatch(/unexpected page address/i)
      expect(calls.some((url) => url.includes('evil.example'))).toBe(false)
      expect(() => assertGraphUrl('http://graph.microsoft.com/v1.0/x')).toThrow()
      expect(() => assertGraphUrl('https://graph.microsoft.com/beta/x')).toThrow()
      expect(assertGraphUrl('https://graph.microsoft.com/v1.0/users/a/messages')).toContain('/v1.0/users/a/messages')
    })

    it('takes LDK-style setting names, still reads the old ones, and ignores example values', () => {
      const ldk = {
        MICROSOFT_GRAPH_TENANT_ID: 'tenant',
        MICROSOFT_GRAPH_CLIENT_ID: 'client',
        MICROSOFT_GRAPH_CLIENT_SECRET: 'secret',
        MICROSOFT_GRAPH_PRIMARY_MAILBOX: 'Jobs@SGK.test',
        MICROSOFT_GRAPH_ORG_TENANT_ID: ORG,
      } as unknown as NodeJS.ProcessEnv
      expect(readMailIntakeConfig(ldk)).toMatchObject({ mailbox: 'jobs@sgk.test', folder: 'inbox', pollSeconds: 120 })
      const old = { MS_GRAPH_TENANT_ID: 't', MS_GRAPH_CLIENT_ID: 'c', MS_GRAPH_CLIENT_SECRET: 's', MS_GRAPH_MAILBOX: 'j@x.test', MS_GRAPH_ORG_TENANT_ID: ORG } as unknown as NodeJS.ProcessEnv
      expect(readMailIntakeConfig(old)?.mailbox).toBe('j@x.test')
      const example = { ...ldk, MICROSOFT_GRAPH_CLIENT_SECRET: 'REPLACE_WITH_SECRET_VALUE' } as unknown as NodeJS.ProcessEnv
      expect(readMailIntakeConfig(example)).toBeUndefined()
      expect(missingMailIntakeSettings(example)).toEqual(['MICROSOFT_GRAPH_CLIENT_SECRET'])
      expect(missingMailIntakeSettings({} as NodeJS.ProcessEnv)).toHaveLength(5)
    })

    it('reads the mailbox as itself once that mailbox has signed in', async () => {
      db.exec(migration('176_mail_intake_sign_in.sql'))
      db.prepare(`INSERT INTO mail_intake_state (org_tenant_id, mailbox, refresh_token) VALUES (?, ?, ?)`).run(ORG, config.mailbox, 'refresh-1')
      const bodies: string[] = []
      const calls: string[] = []
      const fetcher = (async (url: string, init?: { body?: string }) => {
        calls.push(String(url))
        if (init?.body) bodies.push(String(init.body))
        if (String(url).includes('oauth2')) {
          return new Response(JSON.stringify({ access_token: 'delegated', refresh_token: 'refresh-2', expires_in: 3600 }))
        }
        return new Response(JSON.stringify({ value: [], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?token=1' }))
      }) as unknown as typeof fetch
      const result = await new MicrosoftGraphMailIntakeService(() => config, fetcher).syncNow()
      expect(result.failed).toBe(0)
      expect(result.error).toBeUndefined()
      expect(bodies[0]).toContain('grant_type=refresh_token')
      expect(bodies[0]).toContain('refresh_token=refresh-1')
      expect(bodies[0]).not.toContain('client_credentials')
      expect(calls.some((url) => url.includes('/me/mailFolders/inbox/'))).toBe(true)
      expect(calls.some((url) => url.includes('/users/'))).toBe(false)
      const saved = db.prepare(`SELECT refresh_token AS refreshToken FROM mail_intake_state WHERE mailbox = ?`).get(config.mailbox) as { refreshToken: string }
      expect(saved.refreshToken).toBe('refresh-2')
    })

    it('sends the mailbox to sign in for its own mail, calendar and bookings, and keeps the secret off the address', () => {
      db.exec(migration('176_mail_intake_sign_in.sql'))
      const { url } = new MicrosoftGraphMailIntakeService(() => config).startSignIn(ORG)
      const parsed = new URL(url)
      expect(parsed.origin).toBe('https://login.microsoftonline.com')
      expect(parsed.searchParams.get('client_id')).toBe('c')
      expect(parsed.searchParams.get('login_hint')).toBe(config.mailbox)
      expect(parsed.searchParams.get('redirect_uri')).toBe(mailboxRedirectUri())
      expect(url).not.toContain('client_secret')
      for (const scope of MAILBOX_DELEGATED_SCOPES) expect(parsed.searchParams.get('scope')).toContain(scope)
      expect(db.prepare(`SELECT COUNT(*) AS n FROM mail_intake_oauth_states`).get()).toEqual({ n: 1 })
    })

    it('keeps the sign-in only when the account is the jobs mailbox', async () => {
      db.exec(migration('176_mail_intake_sign_in.sql'))
      const { url } = new MicrosoftGraphMailIntakeService(() => config).startSignIn(ORG)
      const state = new URL(url).searchParams.get('state')
      const fetcher = (async (urlString: string) => {
        if (String(urlString).includes('oauth2')) {
          return new Response(JSON.stringify({ access_token: 'delegated', refresh_token: 'refresh-9', expires_in: 3600 }))
        }
        return new Response(JSON.stringify({ mail: 'other@sgk.test', userPrincipalName: 'other@sgk.test' }))
      }) as unknown as typeof fetch
      const service = new MicrosoftGraphMailIntakeService(() => config, fetcher)
      const rejected = await service.finishSignIn({ state: state || '', code: 'auth-code' })
      expect(rejected).toContain('mailbox=error')
      expect(rejected).not.toContain('refresh-9')
      expect(db.prepare(`SELECT refresh_token AS refreshToken FROM mail_intake_state WHERE refresh_token IS NOT NULL`).get()).toBeUndefined()

      const again = new MicrosoftGraphMailIntakeService(() => config).startSignIn(ORG)
      const matching = (async (urlString: string) => {
        if (String(urlString).includes('oauth2')) {
          return new Response(JSON.stringify({ access_token: 'delegated', refresh_token: 'refresh-ok', expires_in: 3600 }))
        }
        return new Response(JSON.stringify({ userPrincipalName: 'jobs@sgk.test' }))
      }) as unknown as typeof fetch
      const accepted = await new MicrosoftGraphMailIntakeService(() => config, matching).finishSignIn({
        state: new URL(again.url).searchParams.get('state') || '',
        code: 'auth-code',
      })
      expect(accepted).toContain('mailbox=connected')
      expect(accepted).not.toContain('refresh-ok')
      const saved = db.prepare(`SELECT refresh_token AS refreshToken, signed_in_upn AS upn FROM mail_intake_state`).get() as {
        refreshToken: string
        upn: string
      }
      expect(saved).toEqual({ refreshToken: 'refresh-ok', upn: 'jobs@sgk.test' })
      expect(sameMailbox('jobs@sgk.test', { mail: null, userPrincipalName: 'Jobs@SGK.test' })).toBe(true)
      expect(sameMailbox('jobs@sgk.test', { userPrincipalName: 'other@sgk.test' })).toBe(false)
    })
  })
})

describe('parseJobEmail', () => {
  it('reads store, PO, problem, date, phone and call-out from a store email', () => {
    const parsed = parseJobEmail(
      'URGENT call out - Store 1042 - PO: 88231',
      '<p>Hi team</p><p>Description: Geyser leaking in the staff toilet</p><p>Address: 12 Main Rd, Borrowdale</p><p>Contact: 0772 123 456</p><p>Date required: 2026-11-26</p>',
    )
    expect(parsed).toMatchObject({
      storeNumber: '1042',
      poNumber: '88231',
      problemType: 'Plumbing',
      description: 'Geyser leaking in the staff toilet',
      location: '12 Main Rd, Borrowdale',
      clientPhone: '0772123456',
      scheduledDate: '2026-11-26',
      callOut: true,
    })
  })

  it('falls back to the first real sentence when there is no description label', () => {
    const parsed = parseJobEmail('Lights out', 'Hello,\nThe lights in aisle 4 have stopped working since this morning.\nRegards')
    expect(parsed.description).toBe('The lights in aisle 4 have stopped working since this morning.')
    expect(parsed.problemType).toBe('Electrical')
    expect(parsed.callOut).toBe(false)
  })

  it('keeps the sentence about the work, and does not use the signature or the word issue', () => {
    const parsed = parseJobEmail(
      'Fwd: PO Operational Costs - Store: GB1606 - Order No. - 624955399',
      'Hi Kuda\nplease see loaction of the issue below\n[image.png]\nKind regards,\nEmail: agnieszka.beedles@lidl.co.uk',
    )
    expect(parsed.description).toBe('please see loaction of the issue below')
  })

  it('keeps every line of the work up to the sign-off', () => {
    const parsed = parseJobEmail(
      'Fwd: floor',
      'Hi Kuda\nplease see the loose floor strip by the entrance\nthe piece needs fixing before Friday\nKind regards\nAgnieszka Beedles\nFacilities Consultant',
    )
    expect(parsed.description).toBe('please see the loose floor strip by the entrance the piece needs fixing before Friday')
  })

  it('reads the subject, the body sentence and the sender in one place', () => {
    const read = readJobEmail({
      subject: 'Fwd: PO Operational Costs - Store: GB1606 - Order No. - 624955399',
      body: { contentType: 'text', content: 'Hi Kuda\nplease see loaction of the issue below\nKind regards\nEmail: a@lidl.co.uk' },
      from: { emailAddress: { address: 'Agnieszka.Beedles@lidl.co.uk', name: 'Agnieszka' } },
    })
    expect(read.subject).toBe('PO Operational Costs - Store: GB1606 - Order No. - 624955399')
    expect(read.description).toBe('please see loaction of the issue below')
    expect(read.describedInBody).toBe(true)
    expect(read.sender).toBe('agnieszka.beedles@lidl.co.uk')
    expect(read.fields.storeNumber).toBe('1606')
    expect(read.fields.poNumber).toBe('624955399')
  })

  it('reads a Lidl PO email: store without GB, the order number as the PO, and no address from the signature', () => {
    const parsed = parseJobEmail(
      'PO Operational Costs - Store: GB0690 - Order No. - 624960234',
      [
        'Kind regards,',
        'Tekeshe',
        'SGK Construction',
        'Address: 179 Queensway, Milton Keynes ,MK2 2DZ',
        'Tel: 01908 025004',
      ].join('\n'),
    )
    expect(parsed).toMatchObject({ storeNumber: '690', poNumber: '624960234' })
    expect(parsed.location).toBeUndefined()
    expect(parsed.clientPhone).toBeUndefined()
    expect(parsed.description).toBe('PO Operational Costs - Store: GB0690 - Order No. - 624960234')
  })

  it('uses the description line, and does not use an ETA line as the work', () => {
    expect(parseJobEmail('Store 1090', 'Hi\nETA 1: tomorrow 09:00\nDescription: fix the lobby door\nThanks').description).toBe('fix the lobby door')
    expect(
      parseJobEmail('Store 1090', 'Hi\nETA: the engineer is due at 2pm\nThe lobby door will not lock.\nKind regards').description,
    ).toBe('The lobby door will not lock.')
  })

  it('reads the store from a subject that starts with it, as MMW names jobs', () => {
    expect(parseJobEmail('Fwd: 2153 Ashby', 'Hi\nThe drain by the loading bay is blocked again.\nThanks').storeNumber).toBe('2153')
    expect(parseJobEmail('1456 - additional PPM visit', 'Please send a team tomorrow to clear the list.').storeNumber).toBe('1456')
    expect(parseJobEmail('1173 - External Decoration', 'Please quote for repainting the front.').storeNumber).toBe('1173')
    expect(parseJobEmail('2026 price list', 'Attached.').storeNumber).toBeUndefined()
  })

  it('a reply that only acknowledges is not the request; the quoted email below it is', () => {
    const read = readJobEmail({
      subject: 'Re: Request for security cover',
      body: {
        contentType: 'text',
        content: [
          'Good afternoon,',
          'I can confirm this has been organised.',
          'Regards,',
          'Facilities Team',
          'From: Tsitsi <office@sgk.example>',
          'Sent: 27 November 2026 10:02',
          'Subject: Request for security cover',
          'Good morning',
          'Please arrange security cover for store 1514 Exeter on 1 and 2 December while the tiling is done.',
          'Kind regards',
        ].join('\n'),
      },
    })
    expect(read.description).toBe('Please arrange security cover for store 1514 Exeter on 1 and 2 December while the tiling is done.')
    expect(readJobEmail({ subject: 'Re: Store 1090', body: { content: 'Hi\nDid this get sorted?\nThanks' } }).describedInBody).toBe(false)
  })

  it('uses a Description line, and does not treat a cover note as one', () => {
    expect(labelledWorkDescription('Hi\nDescription: fix the lobby door\nKind regards')).toBe('fix the lobby door')
    expect(labelledWorkDescription('please see photos for reference, could you please let me know when this can be attended?')).toBeUndefined()
    expect(labelledWorkDescription('ETA 1: tomorrow\nDescription: the till gate will not close')).toBe('the till gate will not close')
  })

  it('reads "(OOH)" and "out of hours" as an out-of-hours job, but not a quoted mail or the word inside another word', () => {
    expect(emailIsOutOfHours('Store 1514 Exeter_ Tiling_1 (OOH)', 'Please attend')).toBe(true)
    expect(emailIsOutOfHours('Store 1514 Exeter', 'This is an out of hours call-out, till 4 is broken')).toBe(true)
    expect(emailIsOutOfHours('Store 1514 Exeter', 'Till gate broken\n\nOn Mon, Bob wrote:\n> this was OOH last time')).toBe(false)
    expect(emailIsOutOfHours('Store 1514 Exeter', 'The boohoo van is parked outside')).toBe(false)
    expect(parseJobEmail('Store 1514 Exeter (OOH)', 'Till gate broken').priority).toBe('out_of_hours')
    expect(parseJobEmail('Store 1514 Exeter', 'Till gate broken').priority).toBeUndefined()
  })

  it('leaves out a quote, a completed-task report and a security notice, and keeps a store order', () => {
    expect(emailIsNotAJob({ subject: 'Re: Quote QU-0392 for review', body: { content: 'Please find attached quote for review.' } })).toBe(true)
    expect(
      emailIsNotAJob({
        subject: 'Re: Store 523 Blue concept and ERP works',
        body: { content: 'Could you please review the below queries:\n- 2 invoices include repeat works' },
      }),
    ).toBe(true)
    expect(
      emailIsNotAJob({
        subject: 'PO Operational Costs - Store: GB1514 - Order No. - 624962772',
        body: { content: 'Could you please review the below queries about the 2 invoices for this order' },
      }),
    ).toBe(false)
    expect(
      emailIsNotAJob({
        subject: 'Ppm',
        body: { content: 'Completed tasks\nNot executed\nStore GB 1795' },
      }),
    ).toBe(true)
    expect(
      emailIsNotAJob({
        subject: 'Please review',
        from: { emailAddress: { address: 'desk@hire.example', name: 'HSS ProService' } },
        body: { content: 'ETA 1: tomorrow' },
      }),
    ).toBe(true)
    expect(
      emailIsNotAJob({
        subject: 'PO Operational Costs - Store: GB1514 - Order No. - 624962772',
        body: { content: 'Description: Tiles in the warehouse are broken' },
      }),
    ).toBe(false)
  })

  it('knows an away reply is not a job', () => {
    expect(isAwayReply('Annual Leave Re: Store 1090 Till Gate Report', 'Please note I am currently on annual leave')).toBe(true)
    expect(isAwayReply('Re: Store 1090', 'Hello,\nI am currently out of the office until Monday.')).toBe(true)
    expect(isAwayReply('Store 1090 till gate', 'The till gate at store 1090 will not close.')).toBe(false)
  })

  it('keeps a file by what it is, including a PO named as a plain file, and leaves out a program and a signature logo', () => {
    const room = { files: 0, bytes: 0 }
    const pdf = Buffer.from('%PDF-1.4\npo').toString('base64')
    expect(decideEmailFile({ filename: 'order.bin', contentType: 'application/octet-stream', contentBase64: pdf }, room).keep).toMatchObject({
      mediaType: 'application/pdf',
      filename: 'order.bin',
    })
    const sheet = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('sheet')]).toString('base64')
    expect(decideEmailFile({ filename: 'quote.docx', contentType: 'application/octet-stream', contentBase64: sheet }, room).keep?.mediaType).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    )
    const program = Buffer.from([0x4d, 0x5a, 0x00]).toString('base64')
    expect(decideEmailFile({ filename: 'setup.exe', contentBase64: program }, room).skipped).toBe('type')
    const logo = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).toString('base64')
    expect(decideEmailFile({ filename: 'logo.png', contentType: 'image/png', isInline: true, contentBase64: logo }, room).keep).toBeUndefined()
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(40_000, 1)]).toString('base64')
    expect(decideEmailFile({ filename: 'image.png', contentType: 'application/octet-stream', isInline: true, contentBase64: photo }, room).keep?.mediaType).toBe(
      'image/jpeg',
    )
  })

  it('uses the subject when the email is only a signature', () => {
    const parsed = parseJobEmail(
      'PO Operational Costs - Store: GB1752 - Order No. - 624957433',
      'Pav Tanday\nPhone:\nEmail: pav.tanday@lidl.co.uk',
    )
    expect(parsed.description).toBe('PO Operational Costs - Store: GB1752 - Order No. - 624957433')
    expect(parsed.clientPhone).toBeUndefined()
    const signatureOnly = parseJobEmail(
      'PO Operational Costs - Store: GB1032 - Order No. - 624960234',
      'Carly Upton\nPhone: 0121 502 7009\nEmail: carly.upton@lidl.co.uk',
    )
    expect(signatureOnly.clientPhone).toBeUndefined()
    expect(signatureOnly.location).toBeUndefined()
  })

  it('reads the whole request, and not the greeting, the sign-off or the quoted email', () => {
    const read = readJobEmail({
      subject: 'Re: Store 1514 Request for Security',
      body: {
        contentType: 'text',
        content: [
          'Good morning',
          'I hope you are well.',
          'I am writing to request security for:',
          'Store 1514 Exeter_ Tiling_1 (OOH)',
          'Date: 1 and 2 December 2026',
          'Kindly advise if this can be arranged',
          'Thank you for your assistance.',
          'Kind regards,',
          'Tsitsi',
          '-----Original Message-----',
          'From: someone@example.com',
          'This quoted part is an older email and is not the request.',
        ].join('\n'),
      },
    })
    expect(read.subject).toBe('Store 1514 Request for Security')
    expect(read.description).toBe(
      'I am writing to request security for: Store 1514 Exeter_ Tiling_1 (OOH) Date: 1 and 2 December 2026 Kindly advise if this can be arranged',
    )
    expect(read.describedInBody).toBe(true)
  })

  it('keeps the first email that says what the work is; a later reply never replaces it', () => {
    expect(
      bestEmailDescription([
        { subject: 'Store 1514', body: { content: 'Good morning\nThe entrance mat is torn and lifting.\nKind regards' } },
        { subject: 'Re: Store 1514', body: { content: 'Hi\nThe mat has been ordered and will be fitted on Thursday evening after close.\nThanks' } },
      ]),
    ).toBe('The entrance mat is torn and lifting.')
    expect(
      bestEmailDescription([
        { subject: 'PO Operational Costs - Store: GB1032 - Order No. - 624960234', body: { content: 'Kind regards\nPav Tanday' } },
        { subject: 'Re: PO Operational Costs - Store: GB1032 - Order No. - 624960234', body: { content: 'I was off Friday, did this get sorted?' } },
        { subject: 'Re: PO Operational Costs - Store: GB1032 - Order No. - 624960234', body: { content: 'I can confirm this has been organised.' } },
      ]),
    ).toBe('PO Operational Costs - Store: GB1032 - Order No. - 624960234')
  })
})

describe('job email files', () => {
  const base64 = (bytes: number[]) => Buffer.from(bytes).toString('base64')
  const pdf = base64([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34])
  const png = base64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(30_000).fill(0)])

  it('reads the type from the bytes, so a PDF sent as a plain file is still the PO', () => {
    expect(jobFileType('scan.bin', 'application/octet-stream', Buffer.from(pdf, 'base64'))).toBe('application/pdf')
    expect(jobFileType('photo.dat', undefined, Buffer.from(png, 'base64'))).toBe('image/png')
  })

  it('keeps a Word document, a spreadsheet and a video, and refuses a program', () => {
    const zip = base64([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])
    const ole = base64([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
    expect(decideEmailFile({ filename: 'quote.docx', contentBase64: zip }, { files: 0, bytes: 0 }).keep?.mediaType).toMatch(/wordprocessingml/)
    expect(decideEmailFile({ filename: 'costs.xlsx', contentBase64: zip }, { files: 0, bytes: 0 }).keep?.mediaType).toMatch(/spreadsheetml/)
    expect(decideEmailFile({ filename: 'old-quote.doc', contentBase64: ole }, { files: 0, bytes: 0 }).keep?.mediaType).toBe('application/msword')
    const mp4 = base64([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32])
    expect(decideEmailFile({ filename: 'walkthrough.mp4', contentBase64: mp4 }, { files: 0, bytes: 0 }).keep?.mediaType).toBe('video/mp4')
    expect(decideEmailFile({ filename: 'invoice.exe', contentType: 'application/pdf', contentBase64: pdf }, { files: 0, bytes: 0 }).skipped).toBe('type')
    expect(decideEmailFile({ filename: 'page.html', contentBase64: base64([0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e]) }, { files: 0, bytes: 0 }).skipped).toBe('type')
  })

  it('keeps a photo pasted into the email and skips the signature logo', () => {
    const photo = decideEmailFile({ filename: 'image.png', contentType: 'image/png', isInline: true, contentBase64: png }, { files: 0, bytes: 0 })
    expect(photo.keep?.mediaType).toBe('image/png')
    const logo = base64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const skipped = decideEmailFile({ filename: 'logo.png', contentType: 'image/png', isInline: true, contentBase64: logo }, { files: 0, bytes: 0 })
    expect(skipped.keep).toBeUndefined()
    const smallPhoto = base64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(12_000).fill(1)])
    expect(decideEmailFile({ filename: 'image001.png', contentType: 'image/png', isInline: true, contentBase64: smallPhoto }, { files: 0, bytes: 0 }).keep?.mediaType).toBe(
      'image/png',
    )
    const signature = base64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(2_000).fill(1)])
    expect(decideEmailFile({ filename: 'image001.png', contentType: 'image/png', isInline: true, contentBase64: signature }, { files: 0, bytes: 0 }).keep).toBeUndefined()
    expect(skipped.skipped).toBeUndefined()
  })

  it('reads a Lidl purchase order into the job description and the site', () => {
    // The text of a real Lidl PO, one field a line, as the file carries it.
    const text = [
      'Order No.:',
      '624966223 / 42570008',
      'Date: 01/12/2026',
      'Contact: Carly Upton',
      'Phone: 0121 502 7009',
      'Mail address: carly.upton@lidl.co.uk',
      'Delivery Address Lidl Store',
      'Uttoxeter New Rd, DE22 3NL Derby',
      'Warehouse No. GB2007',
      'Fault No. 132808064',
      'Type Entrance lobby mat',
      'Model OTHER - Entrance Lobby Mat',
      'Manufacturer',
      'Problem Type Damaged',
      'Order Info section of mat not going down and trip hazard',
      'Operational Costs - Entrance Mat Repair Only',
    ].join('\n')
    const read = readLidlPurchaseOrder(text, '31341490_GB2007.pdf')
    expect(read?.kind).toBe('lidl_po')
    expect(read?.description).toBe('section of mat not going down and trip hazard')
    expect(read?.poNumber).toBe('624966223')
    expect(read?.storeNumber).toBe('2007')
    expect(read?.siteAddress).toBe('Uttoxeter New Rd, DE22 3NL Derby')
    expect(read?.siteContactName).toBe('Carly Upton')
    expect(read?.siteContactPhone).toBe('01215027009')
    // A placeholder problem type and an empty model add nothing.
    const bare = readLidlPurchaseOrder(
      'Order No.: 624957433\nWarehouse No. GB0690\nType Furniture\nModel\nProblem Type Description in BO required\nOrder Info tap is dripping',
      'po.pdf',
    )
    expect(bare?.description).toBe('tap is dripping')
    expect(bare?.storeNumber).toBe('690')
    // The standard terms after the fault are not part of the work.
    const terms = readLidlPurchaseOrder(
      [
        'Order No.: 624913807 / 42575016',
        'Warehouse No. GB0407',
        'Type Checkout',
        'Model itab/Harr Tandem (belt >3.3m & >2.4m)',
        'Problem Type Description in BO required',
        'Order Info Please attend the store and completely replace the RH till gate post on till 4.',
        'Criminal Damage & Vandalism',
        'Lidl hereby order your services at the below detailed store as per our agreed contracted rate.',
      ].join('\n'),
      '31232138_GB0407.pdf',
    )
    expect(terms?.description).toBe(
      'Please attend the store and completely replace the RH till gate post on till 4. Criminal Damage & Vandalism',
    )
    expect(poFaultDescription(terms?.description)).toBeUndefined()
    expect(
      poFaultDescription(
        'Checkout - itab/Harr Tandem (belt >3.3m & >2.4m) - 624913807. Please attend the store and completely replace the RH till gate post on till 4.',
      ),
    ).toBe('Please attend the store and completely replace the RH till gate post on till 4.')
    expect(terms?.storeNumber).toBe('407')
    // A one-word Order Info that only repeats the problem type gives way to that longer line.
    const cupboards = readLidlPurchaseOrder(
      [
        'Order No.: 624968356',
        'Warehouse No. GB1146',
        'Type Kitchen',
        'Problem Type Kitchen cupboards damaged',
        'Order Info damage',
        'Operational Costs - Kitchen drawer',
      ].join('\n'),
      '31345685_GB1146.pdf',
    )
    expect(cupboards?.description).toBe('Kitchen cupboards damaged')
    const blocked = readLidlPurchaseOrder(
      'Order No.: 624969236\nWarehouse No. GB1000\nProblem Type Damaged\nOrder Info drains blocked',
      'drains.pdf',
    )
    expect(blocked?.description).toBe('drains blocked')
  })

  it('reads Lidl\'s later purchase order: the Description lines, the store and the site', () => {
    const text = [
      'PURCHASE ORDER',
      'Order 2002839641 from 02.12.2026 QR code scanning by Lidl',
      'We hereby commission you to carry out the repair.',
      'Problem type',
      'Mechanical damage',
      'Model: Furniture - Various',
      'Serialnu',
      'GB1357',
      "Queen's Road",
      'CV11 5LD Nuneaton',
      'United Kingdom',
      '01.01.2027',
      'Description To remove x2 boxes of drop poles from top of chillers - remove from site and scrap',
      'To fix the damaged bakery side panel',
      'email sent to the office',
      'Photos',
    ].join('\n')
    const read = readLidlCommissionOrder(text, 'PO2002839641.PDF')
    expect(read?.kind).toBe('lidl_po')
    expect(read?.poNumber).toBe('2002839641')
    expect(read?.storeNumber).toBe('1357')
    expect(read?.siteAddress).toBe("Queen's Road, CV11 5LD Nuneaton")
    expect(read?.description).toBe(
      'To remove x2 boxes of drop poles from top of chillers - remove from site and scrap. To fix the damaged bakery side panel',
    )
    expect(readLidlCommissionOrder('Order No.: 624966223\nWarehouse No. GB2007\nOrder Info tiles are broken', 'old.pdf')).toBeUndefined()
  })

  it('reads an HSS invoice: the store from the customer order, the account and the goods', () => {
    const text = [
      '19086 SKIP 6 YARD CHARGE (MAX 2 WEEKS) 1 500.00 500.00 20.00',
      'INVOICE NUMBER 64109025',
      'CUSTOMER O/N ST00-1577',
      'CUSTOMER REF SGK CONSTRUCTION SERVICES LTD',
      'SITE ADDRESS',
      'Lidl Great Britain',
      'Axletree Way',
      'INVOICE DATE 25/11/26',
      'HSS ACCOUNT NUMBER SG0163',
      'TOTAL AMOUNT DUE £ 616.80',
    ].join('\n')
    const read = readHssInvoice(text, 'invoice_64109025.pdf')
    expect(read?.kind).toBe('hss_invoice')
    expect(read?.poNumber).toBe('ST00-1577')
    expect(read?.storeNumber).toBe('1577')
    expect(read?.customerName).toBe('SGK CONSTRUCTION SERVICES LTD')
    expect(read?.accountNumber).toBe('SG0163')
    expect(read?.siteAddress).toBe('Lidl Great Britain Axletree Way')
    expect(read?.lines).toEqual([{ description: 'SKIP 6 YARD CHARGE (MAX 2 WEEKS)', quantity: '1', amount: '500.00' }])
    expect(read?.description).toBe('HSS invoice 64109025. for store 1577. Supplying SKIP 6 YARD CHARGE (MAX 2 WEEKS)')
    expect(read?.invoiceNumber).toBe('64109025')
    expect(read?.amount).toBe(616.8)
    const hired = readHssInvoice(
      '85330 TREBLE LADDER 3.5-9.1M / T12 1 1 134.82 Week S 89.62 120.82 14.00 20.00\nCUSTOMER O/N ST00-1679\nHSS ACCOUNT NUMBER SG0163\nTOTAL AMOUNT DUE £ 19.49',
      'invoice_64125250.pdf',
    )
    expect(hired?.lines).toEqual([{ description: 'TREBLE LADDER 3.5-9.1M / T12', quantity: '1', amount: '134.82' }])
  })

  it('reads nothing from a document it does not recognise', () => {
    expect(readLidlPurchaseOrder('TAX INVOICE\nInvoice Number INV-9543\nTo Attend Store 1929', 'inv.pdf')).toBeUndefined()
    expect(readHssInvoice('Collection Note: TO02030703\nSite Contact: Luckson', 'note.pdf')).toBeUndefined()
    expect(storeNumberOf('ST00-1084')).toBe('1084')
    expect(storeNumberOf('no store here')).toBeUndefined()
  })

  it('keeps a file whose name has no extension, and stops at the job limit', () => {
    const kept = decideEmailFile({ filename: 'scan', contentBase64: pdf }, { files: 0, bytes: 0 })
    expect(kept.keep).toMatchObject({ filename: 'scan.pdf', mediaType: 'application/pdf' })
    expect(decideEmailFile({ filename: 'another.pdf', contentBase64: pdf }, { files: 20, bytes: 0 }).skipped).toBe('limit')
  })
})
