import 'reflect-metadata'

import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import {
  buildJobAuditTrail,
  jobSheetEvidence,
  jobSourceWords,
  missingPurchaseOrderWords,
  stageMedia,
} from '../../../credo-ui/mobile/lib/jobAuditTrail'
import { fieldJobSourceOf } from '../../config/fieldJobSource'
import { jobSheetMissing, quoteTotal } from '../../config/jobSheet'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { jobIntakeRepository } from '../../persistence/JobIntakeRepository'
import { FieldJobSheetService } from '../FieldJobSheetService'
import { JobRegisterService, siteNameOf } from '../JobRegisterService'
import { JobStatusLinkService } from '../JobStatusLinkService'
import { OperationsRegisterService, VAN_DAILY_CHECKS } from '../OperationsRegisterService'
import { OrganizationService } from '../OrganizationService'
import { ReconciliationService } from '../ReconciliationService'

const ORG = 'org-sgk'
const FARAI = 'user-farai'
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function migration(file: string): string {
  return readFileSync(join(process.cwd(), 'migrations', file), 'utf-8')
}

function pdfWithText(lines: string[]): Buffer {
  const escape = (line: string) => line.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
  const content = [
    'BT /F1 12 Tf 72 720 Td',
    ...lines.flatMap((line, index) => [index ? '0 -18 Td' : '', `(${escape(line)}) Tj`].filter(Boolean)),
    'ET',
  ].join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ]
  let document = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(document, 'latin1'))
    document += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xrefOffset = Buffer.byteLength(document, 'latin1')
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets.slice(1)) document += `${String(offset).padStart(10, '0')} 00000 n \n`
  document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return Buffer.from(document, 'latin1')
}

describe('Jobs list, export, reports and what is filled in on site', () => {
  let db: Database.Database
  const restores: Array<{ mockRestore: () => void }> = []
  const events: string[] = []
  const register = new JobRegisterService()
  const operations = new OperationsRegisterService()
  const sheets = new FieldJobSheetService()
  const links = new JobStatusLinkService()

  function addJob(
    id: string,
    input: Record<string, unknown>,
    status = 'paused',
    output: Record<string, unknown> = {},
    completedAt?: string,
  ) {
    db.prepare(
      `INSERT INTO workflow_runs (id, workflow_id, tenant_id, status, input, output, created_at, completed_at)
       VALUES (?, 'tpl-fept-field-execution-org', ?, ?, ?, ?, '2026-11-20T08:00:00Z', ?)`,
    ).run(id, ORG, status, JSON.stringify(input), JSON.stringify(output), completedAt || null)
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
        id TEXT PRIMARY KEY, workflow_id TEXT, tenant_id TEXT, status TEXT, input TEXT, output TEXT, error TEXT,
        trigger_type TEXT, trigger_ref TEXT, actions_snapshot TEXT, current_step INTEGER, total_steps INTEGER,
        started_at TEXT, completed_at TEXT, created_at TEXT
      );
      CREATE TABLE payment_links (
        id TEXT PRIMARY KEY, merchant_id TEXT, description TEXT, amount REAL, currency TEXT, invoice_ref TEXT,
        status TEXT, metadata TEXT, created_at TEXT, shortlink_url TEXT
      );
      CREATE TABLE organizations (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT);
      CREATE TABLE organization_registry (tenant_id TEXT, display_name TEXT);
    `)
    db.exec(migration('009_create_payroll.sql'))
    db.exec(migration('129_job_intake.sql'))
    db.exec(migration('152_stores_staff_vans_mail_intake.sql'))
    db.exec(migration('153_employee_staff_link.sql'))
    db.exec(migration('155_job_mail_checks_rates_links.sql'))
    db.exec(migration('156_job_history_imports.sql'))
    db.exec(migration('157_old_system_import_details.sql'))
    db.exec(migration('158_job_history_runs.sql'))
    db.exec(migration('159_job_dashboard_settings.sql'))
    // The QR code read from a purchase order PDF: `JobIntakeRepository.toRecord` reads qr_text.
    db.exec(migration('180_po_qr_code.sql'))
    db.exec(migration('184_intake_files_in_store.sql'))
    db.prepare(
      `INSERT INTO workflows VALUES ('tpl-fept-field-execution-org', ?, 'Field job', 'field_execution_fept')`,
    ).run(ORG)
    events.length = 0
    restores.push(jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db))
    restores.push(
      jest
        .spyOn(OrganizationService.prototype, 'listOrgMembers')
        .mockReturnValue([
        { userId: FARAI, role: 'field_worker', status: 'active', displayName: 'Farai Ncube', createdAt: '' },
      ] as any),
    )
    restores.push(
      jest.spyOn(ReconciliationService.prototype, 'recordEvent').mockImplementation((_ref, type) => {
        events.push(type)
      }),
    )
  })

  afterEach(() => {
    while (restores.length) restores.pop()!.mockRestore()
    db.close()
  })

  it('names where a job came from the same way everywhere', () => {
    expect(fieldJobSourceOf({ sourceType: 'email' })).toBe('email')
    expect(fieldJobSourceOf({ sourceType: 'manual', jobIntakeId: 'i1' })).toBe('office')
    expect(fieldJobSourceOf({ bookedVia: 'app', serviceId: 's1' })).toBe('booking')
    expect(fieldJobSourceOf({ description: 'New job form' })).toBe('office')
  })

  it('filters and counts arrivals as open jobs and sorts statuses in lifecycle order', () => {
    addJob('RUN-ARRIVED', { assigneeId: FARAI }, 'paused', {
      workflowStage: 'IN_PROGRESS',
      assignment: { assigneeId: FARAI },
      checkpoints: { arrival: { status: 'completed' } },
    })
    addJob('RUN-PENDING', {}, 'paused', { workflowStage: 'REQUEST_CREATED' })
    addJob('RUN-DONE', {}, 'completed', { workflowStage: 'COMPLETED' })

    expect(register.rows(ORG, { category: 'arrived' }).map((row) => row.id)).toEqual(['RUN-ARRIVED'])
    expect(register.report(ORG).counts.arrived).toBe(1)
    expect(register.report(ORG).byWorker.find((worker) => worker.userId === FARAI)?.open).toBe(1)
    expect(register.page(ORG, {}, { sort: 'status', dir: 'asc' }).items.map((row) => row.id)).toEqual([
      'RUN-PENDING',
      'RUN-ARRIVED',
      'RUN-DONE',
    ])
  })

  it('marks an assigned job as not moving when the assignment is old, and carries assignedAt', () => {
    restores.push(jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-30T12:00:00Z')))
    addJob(
      'RUN-STALL',
      { storeNumber: '100', description: 'Stuck assign', assigneeId: FARAI },
      'paused',
      {
        workflowStage: 'ASSIGNED',
        assignment: { assigneeId: FARAI, assignedAt: '2026-11-27T12:00:00Z' },
      },
    )
    addJob(
      'RUN-FRESH',
      { storeNumber: '101', description: 'Just assigned', assigneeId: FARAI },
      'paused',
      {
        workflowStage: 'ASSIGNED',
        assignment: { assigneeId: FARAI, assignedAt: '2026-11-30T10:00:00Z' },
      },
    )
    const rows = new Map(register.rows(ORG).map((row) => [row.id, row]))
    expect(rows.get('RUN-STALL')).toMatchObject({
      assignedAt: '2026-11-27T12:00:00Z',
      marks: expect.arrayContaining(['not_moving']),
    })
    expect(rows.get('RUN-FRESH')?.marks || []).not.toContain('not_moving')
    expect(rows.get('RUN-FRESH')?.assignedAt).toBe('2026-11-30T10:00:00Z')
  })

  it('exposes duplicateOf on a waiting intake so the office can open the other booking', () => {
    addJob('RUN-PO', { storeNumber: '1042', poNumber: 'PO-77', description: 'Fix tap', reference: 'PO-77' })
    const repeat = jobIntakeRepository.create(ORG, 'mail:jobs@sgk.test', {
      storeNumber: '1042',
      poNumber: 'po-77',
      description: 'Same job, forwarded',
      amount: 0,
      currency: 'USD',
      sourceType: 'email',
    })
    const row = register.rows(ORG).find((item) => item.id === repeat.id)
    expect(row).toMatchObject({
      kind: 'intake',
      possibleRepeat: true,
      duplicateOf: { kind: 'job', id: 'RUN-PO', reference: 'PO-77' },
    })
    expect(register.rows(ORG).find((item) => item.id === 'RUN-PO')?.duplicateOf).toBeUndefined()
  })

  it('lists booked jobs and jobs waiting in intake together, and filters them by source, status, store, worker and date', () => {
    addJob(
      'RUN-MAIL',
      {
        sourceType: 'email',
        storeNumber: '1042',
        description: 'Door closer',
        assigneeId: FARAI,
        scheduledDate: '2026-11-18',
      },
      'paused',
      { workflowStage: 'ASSIGNED', assignment: { assigneeId: FARAI } },
    )
    addJob(
      'RUN-HAND',
      { description: 'Paint wall', storeNumber: '2001', scheduledDate: '2026-11-30' },
      'completed',
      {},
      '2026-11-22T08:00:00Z',
    )
    addJob('RUN-BOOK', { bookedVia: 'app', serviceId: 's1', awaitAssignment: true, description: 'Fix tap' })
    jobIntakeRepository.create(ORG, 'mail:jobs@sgk.test', {
      description: 'Fridge door',
      amount: 0,
      currency: 'USD',
      sourceType: 'email',
      storeNumber: '1042',
    })
    jobIntakeRepository.create(ORG, 'office', {
      description: '=HYPERLINK("x")',
      amount: 10,
      currency: 'USD',
      sourceType: 'manual',
    })

    const all = register.rows(ORG)
    expect(all).toHaveLength(5)
    expect(all.filter((row) => row.kind === 'intake').map((row) => row.category)).toEqual(['not_booked', 'not_booked'])
    expect(
      register
        .rows(ORG, { source: 'email' })
        .map((row) => row.description)
        .sort(),
    ).toEqual(['Door closer', 'Fridge door'])
    expect(register.rows(ORG, { source: 'booking' }).map((row) => row.id)).toEqual(['RUN-BOOK'])
    expect(register.rows(ORG, { source: 'office' })).toHaveLength(2)
    expect(register.rows(ORG, { category: 'not_booked' })).toHaveLength(2)
    expect(register.rows(ORG, { storeNumber: '1042' })).toHaveLength(2)
    expect(register.rows(ORG, { assigneeId: FARAI }).map((row) => row.id)).toEqual(['RUN-MAIL'])
    expect(register.rows(ORG, { from: '2026-11-18', to: '2026-11-18' }).map((row) => row.id)).toEqual(['RUN-MAIL'])
    expect(register.rows(ORG, { q: 'paint' }).map((row) => row.id)).toEqual(['RUN-HAND'])
    expect(() => register.rows(ORG, { from: '24/11/2026' })).toThrow('From must be a date')

    const csv = register.csv(ORG)
    const lines = csv
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n')
    expect(lines[0]).toBe(
      'Job,Source,Status,Step,Store,PO,Client,Description,Location,Problem,Booked for,Branch,Priority,Worker,Van,Call-out,Amount,Currency,Received,Completed',
    )
    expect(lines).toHaveLength(6)
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
    expect(lines.find((line) => line.includes('Door closer'))).toContain('From email,Assigned,Waiting: Worker to start,1042')
    expect(lines.find((line) => line.includes('Door closer'))).toContain('Farai Ncube')

    const report = register.report(ORG)
    expect(report.total).toBe(5)
    expect(report.counts).toMatchObject({ not_booked: 2, completed: 1 })
    expect(report.bySource.find((entry) => entry.source === 'email')).toMatchObject({ label: 'From email', count: 2 })
    expect(report.byStore.find((store) => store.storeNumber === '1042')).toMatchObject({ open: 2, total: 2 })
    expect(report.byWorker).toEqual([{ userId: FARAI, name: 'Farai Ncube', open: 1, completed: 0, failed: 0 }])
    expect(report.averageDaysToComplete).toBe(2)
  })

  it('reports where jobs stand today, the weekly trend, problems, store names and old-system workers', () => {
    restores.push(jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-25T12:00:00Z')))
    db.prepare(
      `INSERT INTO org_contacts (id, org_tenant_id, name, store_number) VALUES ('c1', ?, 'Lidl Paignton', '1958')`,
    ).run(ORG)
    addJob('RUN-TODAY', {
      storeNumber: '1958',
      problemType: 'Doors',
      scheduledDate: '2026-11-25',
      importedWorkerName: 'Gary Old',
      callOut: true,
    })
    addJob('RUN-OOH', { branch: 'Exeter', priority: 'out_of_hours', callOut: true, scheduledDate: '2026-11-25' })
    addJob(
      'RUN-LATE',
      { storeNumber: '1958', problemType: 'doors', scheduledDate: '2026-11-21', assigneeId: FARAI },
      'paused',
      {
      workflowStage: 'ASSIGNED',
      assignment: { assigneeId: FARAI },
      },
    )
    addJob('RUN-DONE', { problemType: 'Roof', scheduledDate: '2026-11-20' }, 'completed', {}, '2026-11-24T08:00:00Z')
    // Converted from the old system's history: the worker is in `workerName`, and it needed a return visit.
    addJob(
      'RUN-OLD',
      { sourceType: 'import', workerName: 'Gary Old', importedDetails: { failureType: 'Requires Return Visit' } },
      'cancelled',
      {
      workflowStage: 'CANCELLED',
      },
    )
    addJob(
      'RUN-OLD-2',
      { sourceType: 'import', workerName: 'Gary Old', importedDetails: { failureType: 'Requires Return Visit' } },
      'completed',
      {},
      '2026-11-01T08:00:00Z',
    )

    const report = register.report(ORG)
    expect(report.firstTimeFix).toEqual({ fixed: 1, returnVisits: 2, percent: 33 })
    expect(report.today).toEqual({
      date: '2026-11-25',
      scheduled: 2,
      overdue: 1,
      unassigned: 2,
      urgent: 1,
      outOfHours: 1,
      receivedLast7Days: 6,
      completedLast7Days: 1,
      completedLast30Days: 2,
      oldestOpenDays: 5,
    })
    expect(report.weekly).toHaveLength(8)
    expect(report.weekly[6]).toEqual({ weekStart: '2026-11-16', received: 6, completed: 0 })
    expect(report.weekly[7]).toEqual({ weekStart: '2026-11-23', received: 0, completed: 1 })
    expect(report.byStore[0]).toEqual({ storeNumber: '1958', name: 'Lidl Paignton', open: 2, completed: 0, total: 2, completedPercent: 0 })
    expect(report.byProblemType[0]).toEqual({ problemType: 'Doors', open: 2, total: 2 })
    expect(report.byBranch.find((branch) => branch.branch === 'Exeter')).toEqual({
      branch: 'Exeter',
      open: 1,
      completed: 0,
      total: 1,
      unassigned: 1,
      assigned: 0,
      inProgress: 0,
      onHold: 0,
      failed: 0,
      urgent: 0,
    })
    expect(report.byWorker).toEqual(
      expect.arrayContaining([
        { userId: FARAI, name: 'Farai Ncube', open: 1, completed: 0, failed: 0 },
        { userId: '', name: 'Gary Old', oldSystem: true, open: 0, completed: 1, failed: 0, toAssign: 1 },
      ]),
    )
    // The date filter narrows the lists but not "today".
    expect(register.report(ORG, { from: '2026-11-20', to: '2026-11-20' }).today.overdue).toBe(1)
  })

  it('marks a second job at a busy store, repeat visits and week-old waits, and counts today without history', () => {
    restores.push(jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-30T12:00:00Z')))
    db.prepare(
      `INSERT INTO org_contacts (id, org_tenant_id, name, store_number) VALUES ('c1', ?, 'Lidl Plymouth', '536')`,
    ).run(ORG)
    // Farai is on a job at store 536; a second job there should go to him, not to someone new.
    addJob('RUN-ON', { storeNumber: '536', scheduledDate: '2026-11-30', assigneeId: FARAI }, 'paused', {
      workflowStage: 'ASSIGNED',
      assignment: { assigneeId: FARAI },
    })
    addJob('RUN-NEW', { storeNumber: '536', poNumber: 'PO-9', description: 'Fridge seal' })
    // The old system's "_1" on the job name means the store has had this job before.
    addJob('RUN-REPEAT', { reference: '536 Plymouth__Painting_1', storeNumber: '777' })
    addJob('RUN-FAILED', { storeNumber: '888', assigneeId: FARAI }, 'failed', {
      workflowStage: 'FAILED',
      assignment: { assigneeId: FARAI },
    })
    db.prepare(`UPDATE workflow_runs SET created_at = '2026-11-30T09:00:00Z' WHERE id IN ('RUN-ON', 'RUN-NEW')`).run()
    db.prepare(`UPDATE workflow_runs SET created_at = '2026-11-28T09:00:00Z' WHERE id IN ('RUN-REPEAT', 'RUN-FAILED')`).run()
    // RUN-OLD keeps the fixture day (2026-11-20): open, nobody on it, more than a week.
    addJob('RUN-OLD', { storeNumber: '999' })
    addJob('RUN-DONE', { assigneeId: FARAI }, 'completed', { assignment: { assigneeId: FARAI } }, '2026-11-30T10:00:00Z')

    const rows = new Map(register.rows(ORG).map((row) => [row.id, row]))
    expect(rows.get('RUN-NEW')?.marks).toEqual(['same_store'])
    expect(rows.get('RUN-NEW')?.sameStoreWith).toMatchObject({ id: 'RUN-ON', assigneeId: FARAI })
    expect(rows.get('RUN-ON')?.marks).toBeUndefined()
    expect(rows.get('RUN-REPEAT')?.marks).toEqual(['repeat_visit'])
    expect(rows.get('RUN-FAILED')?.marks).toEqual(['repeat_visit'])
    expect(rows.get('RUN-OLD')?.marks).toEqual(['waiting_week'])
    expect(rows.get('RUN-DONE')?.marks).toBeUndefined()

    const report = register.report(ORG)
    expect(report.periods.today).toMatchObject({ from: '2026-11-30', cameIn: 2, booked: 1, done: 1, failed: 0 })
    expect(report.periods.week.from).toBe('2026-11-30')
    const marked = report.marked.map((job) => job.id)
    expect(marked.slice(0, 2).sort()).toEqual(['RUN-FAILED', 'RUN-REPEAT'])
    expect(marked.slice(2)).toEqual(['RUN-NEW', 'RUN-OLD'])
    expect(report.marked.find((job) => job.id === 'RUN-NEW')).toMatchObject({
      storeNumber: '536',
      storeName: 'Lidl Plymouth',
      poNumber: 'PO-9',
      sameStoreWith: { id: 'RUN-ON', workerName: 'Farai Ncube' },
    })
    expect(report.todayJobs.map((job) => job.id).sort()).toEqual(['RUN-NEW', 'RUN-ON'])
    expect(report.workersNow).toEqual([
      {
        userId: FARAI,
        name: 'Farai Ncube',
        assigned: 1,
        onSite: 0,
        doneToday: 1,
        doneThisWeek: 1,
        failed: 1,
        stores: ['536'],
      },
    ])
  })

  it('marks an open out-of-hours job and puts it first among the urgent jobs', () => {
    restores.push(jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-30T12:00:00Z')))
    addJob('RUN-NIGHT', { storeNumber: '412', priority: 'out_of_hours', scheduledDate: '2026-11-30' })
    addJob('RUN-AGAIN', { reference: '412 Exeter__Painting_1', storeNumber: '413', scheduledDate: '2026-11-30' })
    db.prepare(`UPDATE workflow_runs SET created_at = '2026-11-30T09:00:00Z' WHERE id IN ('RUN-NIGHT', 'RUN-AGAIN')`).run()
    addJob('RUN-NIGHT-DONE', { storeNumber: '414', priority: 'out_of_hours' }, 'completed', {}, '2026-11-30T10:00:00Z')

    const rows = new Map(register.rows(ORG).map((row) => [row.id, row]))
    expect(rows.get('RUN-NIGHT')?.marks).toEqual(['out_of_hours'])
    expect(rows.get('RUN-NIGHT-DONE')?.marks).toBeUndefined()
    const marked = register.report(ORG).marked.map((job) => job.id)
    expect(marked.indexOf('RUN-NIGHT')).toBeGreaterThanOrEqual(0)
    expect(marked.indexOf('RUN-NIGHT')).toBeLessThan(marked.indexOf('RUN-AGAIN'))
  })

  it('carries a PPM order type onto the job list, and leaves a reactive job without one', () => {
    addJob('RUN-PPM', { storeNumber: '512', orderType: 'ppm', problemType: 'Litter picking' })
    addJob('RUN-CALL', { storeNumber: '513' })
    const rows = new Map(register.rows(ORG).map((row) => [row.id, row]))
    expect(rows.get('RUN-PPM')).toMatchObject({ orderType: 'ppm', problemType: 'Litter picking' })
    expect(rows.get('RUN-CALL')?.orderType).toBeUndefined()
  })

  it('keeps branch and priority from finished imported job details', () => {
    db.prepare(
      `INSERT INTO job_history
         (id, org_tenant_id, external_reference, description, outcome, imported_by, details_json)
       VALUES ('HIST-1', ?, 'OLD-1', 'Repair', 'completed', 'owner', ?)`,
    ).run(ORG, JSON.stringify({ branch: 'Luton', priority: 'Out of hours' }))

    expect(register.rows(ORG)[0]).toMatchObject({
      kind: 'history',
      branch: 'Luton',
      priority: 'out_of_hours',
      details: { branch: 'Luton', priority: 'Out of hours' },
    })
    expect(register.report(ORG).byBranch.find((branch) => branch.branch === 'Luton')).toMatchObject({
      total: 1,
      completed: 1,
    })
  })

  it('pages a long imported or mailed-in list without losing jobs, with the total and the asked order', () => {
    for (let index = 0; index < 620; index += 1) {
      jobIntakeRepository.create(ORG, 'mail:jobs@sgk.test', {
        reference: `MAIL-${String(index).padStart(4, '0')}`,
        description: `Mailed job ${index}`,
        amount: 0,
        currency: 'USD',
        sourceType: 'email',
        ...(index % 2 ? { storeNumber: String(3000 + index) } : {}),
      })
    }
    addJob('RUN-A', { description: 'Booked job', storeNumber: '1001', scheduledDate: '2026-11-24' })

    expect(register.rows(ORG)).toHaveLength(621)
    const first = register.page(ORG, {}, { limit: 50 })
    expect(first.items).toHaveLength(50)
    expect(first).toMatchObject({ total: 621, offset: 0, limit: 50 })
    const last = register.page(ORG, {}, { limit: 50, offset: 600 })
    expect(last.items).toHaveLength(21)
    expect(new Set([...first.items, ...last.items].map((row) => row.id)).size).toBe(71)

    const byStore = register.page(ORG, { source: 'email' }, { sort: 'store', dir: 'asc', limit: 500 })
    expect(byStore.total).toBe(620)
    expect(byStore.items[0].storeNumber).toBe('3001')
    expect(
      register.page(ORG, { source: 'email' }, { sort: 'store', dir: 'desc', offset: 619 }).items[0].storeNumber,
    ).toBeUndefined()
    expect(register.page(ORG, {}, { sort: 'reference', dir: 'asc', limit: 1 }).items[0].reference).toBe('MAIL-0000')
    expect(register.page(ORG, { q: 'booked job' }).items.map((row) => row.id)).toEqual(['RUN-A'])

    expect(() => register.page(ORG, {}, { sort: 'password' })).toThrow('cannot be sorted')
    expect(() => register.page(ORG, {}, { limit: 0 })).toThrow('Page size')
    expect(register.page(ORG, {}, { limit: 5000 }).limit).toBe(500)
  })

  it('records a daily van check, needs a note for a defect, and keeps photos with an accident report', () => {
    const van = operations.saveVan(ORG, 'owner', { registration: 'AEB 1234' })
    const allOk = VAN_DAILY_CHECKS.map((item) => ({ item, ok: true }))
    expect(() => operations.recordDailyCheck(ORG, FARAI, van.id, { checks: allOk.slice(1) })).toThrow(
      'Say whether "Tyres and wheels" is ok',
    )
    const defect = allOk.map((check) => (check.item === 'Brakes' ? { ...check, ok: false } : check))
    expect(() => operations.recordDailyCheck(ORG, FARAI, van.id, { checks: defect })).toThrow(
      'Say what is wrong with "Brakes"',
    )
    const saved = operations.recordDailyCheck(ORG, FARAI, van.id, {
      checks: defect.map((check) => (check.item === 'Brakes' ? { ...check, note: 'Soft pedal' } : check)),
      mileage: 120400,
    })
    expect(saved).toMatchObject({ kind: 'daily_check', outcome: 'defect', mileage: 120400, userName: 'Farai Ncube' })
    expect(saved.checklist?.find((check) => check.item === 'Brakes')).toEqual({
      item: 'Brakes',
      ok: false,
      note: 'Soft pedal',
    })
    expect(() => operations.recordDailyCheck(ORG, FARAI, van.id, { checks: allOk })).toThrow(
      'already checked this van today',
    )

    expect(() =>
      operations.reportAccident(ORG, FARAI, van.id, {
        notes: 'Reversed into a pole',
        photos: [{ filename: 'a.png', mediaType: 'image/jpeg', contentBase64: TINY_PNG }],
      }),
    ).toThrow('does not match')
    const accident = operations.reportAccident(ORG, FARAI, van.id, {
      notes: 'Reversed into a pole',
      photos: [{ filename: 'bumper.png', mediaType: 'image/png', contentBase64: TINY_PNG }],
    })
    expect(accident.photos).toHaveLength(1)
    const file = operations.vanFile(ORG, van.id)!
    expect(file.dailyChecks).toHaveLength(1)
    expect(file.accidents.map((event) => event.id)).toEqual([accident.id])
    const photo = operations.vanEventPhoto(ORG, van.id, accident.id, accident.photos![0].id)
    expect(photo?.content.toString('base64')).toBe(TINY_PNG)
  })

  it('saves the job sheet for the problem type, the items used and the store signature on the job', () => {
    sheets.saveSheet(ORG, 'Plumbing', [
      { id: 'water_off', label: 'Water turned off', kind: 'check', required: true },
      { id: 'pipe_length', label: 'Pipe replaced', kind: 'measure', unit: 'm', required: true },
    ])
    addJob('RUN-1', { reference: 'FR-1', problemType: 'plumbing', assigneeId: FARAI }, 'paused', {
      workflowStage: 'IN_PROGRESS',
    })
    expect(sheets.sheetFor(ORG, 'Electrical').general).toBe(true)
    expect(() => sheets.saveJobSheet(ORG, 'RUN-1', { answers: { pipe_length: { value: 'two' } } }, FARAI)).toThrow(
      'must be a number',
    )
    const saved = sheets.saveJobSheet(
      ORG,
      'RUN-1',
      {
        answers: { water_off: { ok: true }, pipe_length: { value: '2.5' }, stray: { value: 'x' } },
        materials: [{ name: '15mm pipe', quantity: 3, unit: 'm' }],
      },
      FARAI,
    )
    expect(saved.answers).toEqual({ water_off: { ok: true }, pipe_length: { value: '2.5' } })
    expect(jobSheetMissing(saved.items, saved.answers)).toEqual([])
    expect(() =>
      sheets.saveStoreSignature(ORG, 'RUN-1', { signerName: 'Mrs Moyo', imageDataUrl: 'not an image' }, FARAI),
    ).toThrow('sign in the box')
    const signature = sheets.saveStoreSignature(
      ORG,
      'RUN-1',
      { signerName: 'Mrs Moyo', signerRole: 'Store manager', imageDataUrl: `data:image/png;base64,${TINY_PNG}` },
      FARAI,
    )
    const state = JSON.parse((db.prepare(`SELECT output FROM workflow_runs WHERE id = 'RUN-1'`).get() as any).output)
    expect(state.jobSheet.materials).toEqual([{ name: '15mm pipe', quantity: 3, unit: 'm' }])
    expect(state.storeSignature).toMatchObject({ signerName: 'Mrs Moyo', signerRole: 'Store manager', by: FARAI })
    expect(signature.signedAt).toBeTruthy()
    expect(events).toEqual(['JOB_SHEET_SAVED', 'STORE_SIGNED'])
  })

  it('lets the office add photos and a PO to a step, shows them on that step, and can finish the step it waits at', async () => {
    addJob('RUN-2', { reference: 'FR-2', assigneeId: FARAI }, 'paused', {
      workflowStage: 'RECEIPTS',
      pauseReason: 'await_evidence_receipt',
    })
    const photo = { dataUrl: `data:image/png;base64,${TINY_PNG}`, fileName: 'till-slip.png' }
    const po = { dataUrl: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 po').toString('base64')}`, fileName: 'PO-17.pdf' }
    await expect(sheets.addStageAttachments(ORG, 'RUN-2', { stage: 'RECEIPTS', files: [] }, 'user-boss')).rejects.toThrow(
      'at least one',
    )
    await expect(
      sheets.addStageAttachments(ORG, 'RUN-2', { stage: 'RECEIPTS', files: [{ dataUrl: 'data:text/plain;base64,aGk=' }] }, 'user-boss'),
    ).rejects.toThrow('photo')

    const added = await sheets.addStageAttachments(
      ORG,
      'RUN-2',
      { stage: 'receipts', files: [photo, po, photo], notes: 'Worker phone was broken' },
      'user-boss',
    )
    expect(added).toMatchObject({ added: 2, finished: false })
    expect(added.attachments.map((file) => [file.stage, file.kind, file.fileName, file.addedBy])).toEqual([
      ['RECEIPTS', 'photo', 'till-slip.png', 'user-boss'],
      ['RECEIPTS', 'document', 'PO-17.pdf', 'user-boss'],
    ])
    const again = await sheets.addStageAttachments(ORG, 'RUN-2', { stage: 'RECEIPTS', files: [photo] }, 'user-boss')
    expect(again.added).toBe(0)

    const state = JSON.parse((db.prepare(`SELECT output FROM workflow_runs WHERE id = 'RUN-2'`).get() as any).output)
    const run = { id: 'RUN-2', status: 'paused', input: { reference: 'FR-2', assigneeId: FARAI }, output: state }
    const trail = buildJobAuditTrail(run, [{ userId: 'user-boss', displayName: 'Tendai Owner' }])
    const receipts = stageMedia(trail).RECEIPTS
    expect(receipts.map((item) => item.label)).toEqual(['till-slip.png', 'PO-17.pdf'])
    expect(receipts[0].lines).toContain('Added by Tendai Owner')
    expect(receipts[1]).toMatchObject({ record: true, href: expect.stringMatching(/^data:application\/pdf/) })
    expect(jobSheetEvidence(state).receiptPhotos.some((item: any) => item.label === 'Receipt added by the office')).toBe(true)
    expect(events).toContain('STAGE_FILES_ADDED')

    const { workflowService } = await import('../WorkflowService')
    const resume = jest.spyOn(workflowService, 'resumeWorkflow').mockResolvedValue({ status: 'paused' } as any)
    restores.push(resume)
    const other = { dataUrl: `data:image/png;base64,${Buffer.from('another photo').toString('base64')}` }
    await expect(
      sheets.addStageAttachments(ORG, 'RUN-2', { stage: 'EVIDENCE_CAPTURED', files: [other], finishStep: true }, 'user-boss'),
    ).resolves.toMatchObject({ finished: false, stepError: expect.stringContaining('not waiting') })
    expect(resume).not.toHaveBeenCalled()

    const third = { dataUrl: `data:image/jpeg;base64,${Buffer.from('third photo').toString('base64')}` }
    const done = await sheets.addStageAttachments(ORG, 'RUN-2', { stage: 'RECEIPTS', files: [third], finishStep: true }, 'user-boss')
    expect(done.finished).toBe(true)
    expect(resume).toHaveBeenCalledWith(
      'RUN-2',
      expect.objectContaining({ phase: 'receipt', notes: 'Added by the office', photoUri: third.dataUrl }),
      'user-boss',
    )
    expect(done.attachments.filter((file) => file.stage === 'RECEIPTS')).toHaveLength(2)
  })

  it('marks the office-added PO, and keeps a file added without a purpose as it was', async () => {
    addJob('RUN-PO', { reference: 'FR-PO', assigneeId: FARAI })
    const po = { dataUrl: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 client po').toString('base64')}`, fileName: 'PO-9.pdf' }
    const other = { dataUrl: `data:image/png;base64,${TINY_PNG}`, fileName: 'site.png' }
    await sheets.addStageAttachments(ORG, 'RUN-PO', { stage: 'REQUEST_CREATED', files: [po], purpose: 'po' }, 'user-boss')
    await sheets.addStageAttachments(ORG, 'RUN-PO', { stage: 'BEFORE_EVIDENCE', files: [other], purpose: 'junk' as any }, 'user-boss')
    const state = JSON.parse((db.prepare(`SELECT output FROM workflow_runs WHERE id = 'RUN-PO'`).get() as any).output)
    expect(state.stageAttachments.map((file: any) => [file.fileName, file.purpose])).toEqual([
      ['PO-9.pdf', 'po'],
      ['site.png', undefined],
    ])
    const run = { id: 'RUN-PO', status: 'paused', input: { reference: 'FR-PO', assigneeId: FARAI }, output: state }
    const created = stageMedia(buildJobAuditTrail(run, [{ userId: 'user-boss', displayName: 'Tendai Owner' }])).REQUEST_CREATED
    expect(created).toHaveLength(1)
    expect(created[0].lines).toContain('Purchase order added by Tendai Owner')
  })

  it('fills missing PO fields from a manual-job PDF without overwriting typed details', async () => {
    addJob('RUN-PO-EDITED', {
      reference: 'FR-PO-EDITED',
      description: 'TEST ONLY description',
      poNumber: '',
      storeNumber: '',
      location: 'TEST ONLY site',
      detailsEdited: true,
    })
    const po = {
      dataUrl: `data:application/pdf;base64,${pdfWithText([
        'Order No.: 123456789',
        'Warehouse No. GB2007',
        'Type: Plumbing',
        'Model: Test',
        'Problem Type: Test issue',
        'Order Info: Test PO description',
        'Delivery Address: 123 Example Street, EX1 1AA',
      ]).toString('base64')}`,
      fileName: 'test-po.pdf',
    }
    await sheets.addStageAttachments(ORG, 'RUN-PO-EDITED', {
      stage: 'REQUEST_CREATED',
      files: [po],
      purpose: 'po',
    }, 'user-boss')

    const run = db.prepare(`SELECT input, output FROM workflow_runs WHERE id = 'RUN-PO-EDITED'`).get() as {
      input: string
      output: string
    }
    const input = JSON.parse(run.input)
    const state = JSON.parse(run.output)
    expect(input).toMatchObject({
      description: 'TEST ONLY description',
      poNumber: '123456789',
      storeNumber: '2007',
      location: 'TEST ONLY site',
      documentSource: { file: 'test-po.pdf', kind: 'lidl_po' },
    })
    expect(state.stageAttachments[0]).toMatchObject({
      purpose: 'po',
      qrChecked: true,
    })
  })

  it('records which provider made the invoice on the client invoice step without moving the job', () => {
    addJob('RUN-OUTSIDE-INV', { reference: 'FR-X', assigneeId: FARAI, poNumber: '2034' }, 'paused', {
      workflowStage: 'ACKNOWLEDGED',
      ack: { status: 'acknowledged' },
      attendanceReport: { receivedAt: '2026-12-05T10:00:00Z' },
      pauseReason: 'await_job_price',
    })
    const pdf = { dataUrl: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 invoice').toString('base64')}`, fileName: 'INV-0042.pdf' }
    expect(() => sheets.recordClientInvoice(ORG, 'RUN-OUTSIDE-INV', { number: '' }, 'user-boss')).toThrow('invoice number')
    expect(() =>
      sheets.recordClientInvoice(ORG, 'RUN-OUTSIDE-INV', { provider: 'native', number: 'INV-1', file: pdf }, 'user-boss'),
    ).toThrow('not set up for client invoices')
    expect(() =>
      sheets.recordClientInvoice(ORG, 'RUN-OUTSIDE-INV', { provider: 'quickbooks', number: 'INV-1', file: pdf }, 'user-boss'),
    ).toThrow('not set up for client invoices')
    const recorded = sheets.recordClientInvoice(ORG, 'RUN-OUTSIDE-INV', { provider: 'xero', number: 'INV-0042', externalId: 'a1b2c3d4-e5f6', file: pdf }, 'user-boss')
    expect(recorded).toMatchObject({ source: 'manual', provider: 'xero', number: 'INV-0042', externalId: 'a1b2c3d4-e5f6', filename: 'INV-0042.pdf' })
    const replaced = sheets.recordClientInvoice(
      ORG,
      'RUN-OUTSIDE-INV',
      { number: 'INV-0043', file: { dataUrl: pdf.dataUrl, fileName: 'INV-0043.pdf' } },
      'user-boss',
    )
    expect(replaced.number).toBe('INV-0043')
    const row = db.prepare(`SELECT status, output FROM workflow_runs WHERE id = 'RUN-OUTSIDE-INV'`).get() as { status: string; output: string }
    expect(row.status).toBe('paused')
    const state = JSON.parse(row.output)
    expect(state.pauseReason).toBe('await_job_price')
    expect(state.clientInvoice).toMatchObject({ provider: 'xero', number: 'INV-0043' })
    expect(state.stageAttachments.filter((file: { purpose?: string }) => file.purpose === 'outside_invoice')).toHaveLength(1)
    expect(state.stageAttachments.find((file: { purpose?: string }) => file.purpose === 'outside_invoice')).toMatchObject({ provider: 'xero' })
    const run = { id: 'RUN-OUTSIDE-INV', status: 'paused', input: { reference: 'FR-X', poNumber: '2034', assigneeId: FARAI }, output: state }
    const step = buildJobAuditTrail(run, [{ userId: 'user-boss', displayName: 'Tendai Owner' }]).steps.find((item) => item.id === 'client_invoice')
    expect(step?.status).toBe('done')
    expect(step?.details[0]).toBe('In Xero as INV-0043 · Recorded by hand')
    expect(stageMedia(buildJobAuditTrail(run, [])).CLIENT_INVOICE[0]).toMatchObject({ record: true, label: 'INV-0043.pdf' })
    expect(events).toContain('CLIENT_INVOICE_RECORDED')
  })

  it('shows where a job came from, puts email files on Job created, and says when an emailed job has no PO', () => {
    const emailed = {
      reference: 'EM-1',
      sourceType: 'email',
      sourceSender: 'stores@client.test',
      sourceSubject: 'Leaking tap',
      jobIntakeId: 'intake-1',
      sourceAttachments: [{ id: 'att-1', filename: 'PO-77.pdf', mediaType: 'application/pdf', sizeBytes: 2048, sha256: 'x' }],
    }
    expect(jobSourceWords(emailed)).toBe('From email · stores@client.test · Leaking tap')
    expect(jobSourceWords({ sourceType: 'import' })).toBe('Imported from a file')
    expect(jobSourceWords({ reference: 'FR-1' })).toBe('Added by office')
    expect(jobSourceWords({ bookedVia: 'link' })).toBe('Client booking')

    const trail = buildJobAuditTrail({ id: 'R1', status: 'paused', input: emailed, output: {} }, [])
    const files = stageMedia(trail).REQUEST_CREATED
    expect(files).toEqual([
      expect.objectContaining({
        label: 'PO-77.pdf',
        record: true,
        intakeFile: { intakeId: 'intake-1', attachmentId: 'att-1' },
        lines: ['Came with the email', 'From stores@client.test', '2 KB'],
      }),
    ])
    expect(trail.steps.find((step) => step.id === 'created')?.details).toContain('Source: From email · stores@client.test · Leaking tap')
    expect(missingPurchaseOrderWords(emailed)).toBe('')

    const bare = { ...emailed, sourceAttachments: [] }
    expect(missingPurchaseOrderWords(bare)).toBe('No PO or work order came with this email. Add one if you have it.')
    expect(missingPurchaseOrderWords({ ...bare, sourceAttachmentsSkipped: 2 })).toBe(
      '2 files in the email could not be kept. Add the PO or work order yourself.',
    )
    // The office adds one: the prompt goes away. Other sources never get the prompt.
    expect(missingPurchaseOrderWords(bare, { stageAttachments: [{ id: 'a', stage: 'REQUEST_CREATED', kind: 'document', fileUri: 'data:x', purpose: 'po' }] })).toBe('')
    expect(missingPurchaseOrderWords({ reference: 'FR-1', jobIntakeId: 'i' })).toBe('')
    expect(missingPurchaseOrderWords({ sourceType: 'import' })).toBe('')
  })

  it('prices a quote from the rate card', () => {
    const callOut = sheets.saveRateCard(ORG, { name: 'Call-out', unitPrice: 35 })
    sheets.saveRateCard(ORG, { name: 'Labour', unit: 'hour', unitPrice: 20 })
    expect(() => sheets.saveRateCard(ORG, { name: 'Call-out', unitPrice: 40 })).toThrow('already saved')
    sheets.saveRateCard(ORG, { id: callOut.id, active: false })
    expect(sheets.listRateCards(ORG).map((card) => card.name)).toEqual(['Labour'])
    expect(
      quoteTotal([
        { description: 'Call-out', quantity: 1, unitPrice: 35 },
        { description: 'Labour', quantity: 2.5, unitPrice: 20 },
      ]),
    ).toBe(85)
  })

  it('lets the client follow a job from a link, without ids or phone numbers, until the link is switched off', () => {
    db.prepare(`INSERT INTO organizations VALUES ('o1', ?, 'SGK Maintenance')`).run(ORG)
    addJob(
      'RUN-2',
      {
        reference: 'FR-2',
        storeNumber: '1042',
        description: 'Fix door',
        assigneeId: FARAI,
        customerMsisdn: '+263771000001',
      },
      'paused',
      {
        workflowStage: 'EVIDENCE_CAPTURED',
        checkpoints: { arrival: { status: 'completed' } },
        evidenceBefore: { evidenceHash: 'h1', photoUri: `data:image/png;base64,${TINY_PNG}` },
        evidenceAfter: { evidenceHash: 'h2', photoUri: 'https://elsewhere.example/p.png' },
        storeSignature: {
          signerName: 'Mrs Moyo',
          signerRole: 'Store manager',
          signedAt: '2026-11-21T10:00:00Z',
          imageDataUrl: 'data:image/png;base64,abc',
        },
      },
    )
    db.prepare(
      `INSERT INTO payment_links VALUES ('L1', ?, 'Invoice', 80, 'USD', 'INV-1', 'active', ?, '2026-11-21', 'https://pay.example/p/ABC')`,
    ).run(ORG, JSON.stringify({ kind: 'invoice', workflowRunId: 'RUN-2' }))
    const { code, url } = links.create(ORG, 'RUN-2', 'owner')
    expect(url).toMatch(new RegExp(`/job/${code}$`))
    const view = links.view(code)!
    expect(view).toMatchObject({
      organisation: 'SGK Maintenance',
      reference: 'FR-2',
      status: 'In progress',
      workerName: 'Farai',
    })
    expect(view.steps.find((step) => step.label === 'Signed off')?.done).toBe(false)
    expect(view.signature?.signerName).toBe('Mrs Moyo')
    expect(view.photos.before).toHaveLength(1)
    expect(view.photos.after).toHaveLength(0)
    expect(view.bills).toEqual([
      { kind: 'invoice', amount: 80, currency: 'USD', status: 'active', payUrl: 'https://pay.example/p/ABC' },
    ])
    expect(JSON.stringify(view)).not.toContain(FARAI)
    expect(JSON.stringify(view)).not.toContain('+263771000001')
    expect(links.view('not-a-real-code-at-all')).toBeUndefined()
    expect(links.revokeAll(ORG, 'RUN-2')).toBe(1)
    expect(links.view(code)).toBeUndefined()
  })
})

describe('site names on cards (2026-12-11)', () => {
  it('never uses the person or address that sent the email', () => {
    expect(siteNameOf({ kind: 'job', clientName: 'prue.nickson@lidl.co.uk', location: 'Walsall Road 146, WS9 9AJ Walsall' })).toBe('Walsall')
    expect(siteNameOf({ kind: 'job', clientName: 'Carly Upton' })).toBeUndefined()
    expect(siteNameOf({ kind: 'history', clientName: 'Lidl Walsall' })).toBe('Lidl Walsall')
    expect(siteNameOf({ kind: 'history', clientName: 'a@b.co' })).toBeUndefined()
  })
})
