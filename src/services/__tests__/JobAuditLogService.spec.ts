import 'reflect-metadata'

import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { JobAuditLogService } from '../JobAuditLogService'
import { operationsRegisterService } from '../OperationsRegisterService'

const ORG = 'org-sgk'

describe('Job history', () => {
  let db: Database.Database
  const restores: Array<{ mockRestore: () => void }> = []
  const service = new JobAuditLogService()

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(`
      CREATE TABLE workflow_runs (id TEXT PRIMARY KEY, tenant_id TEXT, input TEXT, created_at TEXT, actor_id TEXT);
      CREATE TABLE job_intakes (
        id TEXT PRIMARY KEY, tenant_id TEXT, created_by TEXT, payload_json TEXT, workflow_run_id TEXT, created_at TEXT
      );
      CREATE TABLE job_mail_messages (
        id TEXT PRIMARY KEY, org_tenant_id TEXT, intake_id TEXT, direction TEXT, sender TEXT, subject TEXT, received_at TEXT
      );
      CREATE TABLE job_attention_log (org_tenant_id TEXT, scope TEXT, subject TEXT, kind TEXT, notified_at TEXT);
    `)
    db.exec(readFileSync(join(process.cwd(), 'migrations', '175_work_events.sql'), 'utf-8'))
    db.prepare(`INSERT INTO workflow_runs VALUES ('run-1', ?, ?, '2026-12-01 09:00:00', 'u-office')`).run(
      ORG,
      JSON.stringify({ storeNumber: '1246', poNumber: '624966102', location: 'Car park' }),
    )
    db.prepare(`INSERT INTO job_intakes VALUES ('in-1', ?, 'mailbox', ?, 'run-1', '2026-12-01 08:00:00')`).run(
      ORG,
      JSON.stringify({ storeNumber: '1246', poNumber: '624966102', sourceType: 'email' }),
    )
    db.prepare(
      `INSERT INTO job_mail_messages VALUES ('m-1', ?, 'in-1', 'in', 'carly@lidl.co.uk', 'Drainage grid cover broken', '2026-12-01T07:59:00Z')`,
    ).run(ORG)
    db.prepare(`INSERT INTO job_attention_log VALUES (?, 'run', 'run-1', 'unassigned', '2026-12-02 06:00:00')`).run(ORG)
    restores.push(jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db))
    restores.push(
      jest
        .spyOn(operationsRegisterService, 'memberNamesSafe')
        .mockReturnValue(new Map([['u-office', 'Jane Office'], ['u-farai', 'Farai']])),
    )
  })

  afterEach(() => {
    while (restores.length) restores.pop()!.mockRestore()
    db.close()
  })

  it('records each office edit with the old value, the new value and who changed it', () => {
    const before = service.snapshot(ORG, 'in-1')
    db.prepare(`UPDATE workflow_runs SET input = ? WHERE id = 'run-1'`).run(
      JSON.stringify({ storeNumber: '1250', poNumber: '624966102', location: '' }),
    )
    expect(service.recordEdits(ORG, 'run-1', before, 'u-office')).toBe(2)
    // Saving again with nothing changed writes nothing.
    expect(service.recordEdits(ORG, 'run-1', service.snapshot(ORG, 'run-1'), 'u-office')).toBe(0)

    const edits = service.log(ORG, 'run-1')!.entries.filter((entry) => entry.kind === 'edit')
    expect(edits.map((entry) => entry.detail).sort()).toEqual(['Address: Car park → empty', 'Store: 1246 → 1250'])
    expect(edits.every((entry) => entry.by === 'Jane Office' && entry.title === 'Details changed')).toBe(true)
  })

  it('reads the email, steps, actions and notices as one list, newest first, in plain words', () => {
    db.prepare(
      `INSERT INTO work_events (id, org_tenant_id, case_id, case_kind, activity, actor_id, at, source, outside_id)
       VALUES ('e-1', ?, 'in-1', 'field.site_access', 'step.waiting', 'u-farai', '2026-12-01T10:00:00Z', 'credo', 'assign_field_worker'),
              ('e-2', ?, 'run-1', 'confirm_arrival', 'step.finished', 'u-farai', '2026-12-02T08:00:00Z', 'credo', 'confirm_arrival')`,
    ).run(ORG, ORG)
    service.recordAction(ORG, 'run-1', 'reassigned', 'u-office', 'To Farai')

    const { entries } = service.log(ORG, 'in-1')!
    const titles = entries.map((entry) => entry.title)
    expect(entries.every((entry, i) => i === 0 || entries[i - 1].at >= entry.at)).toBe(true)
    expect(entries.find((entry) => entry.title === 'Moved to another worker')).toMatchObject({
      detail: 'To Farai',
      by: 'Jane Office',
    })
    expect(titles).toEqual(
      expect.arrayContaining([
        'Came in by email',
        'Email received',
        'Who does the job: handed out',
        'Arrived on site: done',
        'Told the office nobody is on the job',
      ]),
    )
    expect(titles.slice(-2)).toEqual(['Came in by email', 'Email received'])
    expect(entries.find((entry) => entry.kind === 'email')?.detail).toBe('Drainage grid cover broken')
    expect(entries.find((entry) => entry.title === 'Arrived on site: done')?.by).toBe('Farai')
    expect(JSON.stringify(entries)).not.toMatch(/assign_field_worker|confirm_arrival|step\.(waiting|finished)/)
  })

  it('keeps a note on the job, in the same history, with who wrote it', () => {
    service.addNote(ORG, 'run-1', '  Tiles are in the cage.   Collect before 10pm.  ', 'u-office')
    const note = service.log(ORG, 'in-1')!.entries.find((entry) => entry.kind === 'note')
    expect(note).toMatchObject({
      title: 'Note',
      detail: 'Tiles are in the cage. Collect before 10pm.',
      by: 'Jane Office',
    })
    expect(() => service.addNote(ORG, 'run-1', '   ', 'u-office')).toThrow(/Write the note first/)
    expect(() => service.addNote(ORG, 'missing', 'A note', 'u-office')).toThrow(/not found/)
  })

  it('has no history for a job in another organisation', () => {
    expect(service.log('org-other', 'run-1')).toBeUndefined()
  })
})
