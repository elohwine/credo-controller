import Database from 'better-sqlite3'

import { DatabaseManager } from '../src/persistence/DatabaseManager'
import { payoutWanted } from '../src/services/workflow/actions/FieldExecutionActions'
import { practiceVisibleTo } from '../src/services/practiceRun'
import { WorkEventService } from '../src/services/WorkEventService'

describe('a practice job stays out of money and lists', () => {
  test('a practice job is not paid out, and a real job still is', () => {
    expect(payoutWanted({ practice: true, payoutAmount: 80 })).toBe(false)
    expect(payoutWanted({ payoutAmount: 80 })).toBe(true)
    expect(payoutWanted({ practice: true })).toBe(false)
  })

  test('only the person it was made for can see it', () => {
    const run = { input: { practice: true, practiceFor: 'worker-1', assigneeId: 'worker-1' } }
    expect(practiceVisibleTo(run, 'worker-1')).toBe(true)
    expect(practiceVisibleTo(run, 'someone-else')).toBe(false)
    expect(practiceVisibleTo({ input: { reference: '624968911' } }, 'someone-else')).toBe(true)
  })

  test('a practice job writes no work event, and a real job still does', () => {
    const db = new Database(':memory:')
    db.exec(`CREATE TABLE workflow_runs (id TEXT, input TEXT);
      CREATE TABLE work_events (
        id TEXT PRIMARY KEY, org_tenant_id TEXT, case_id TEXT, case_kind TEXT, activity TEXT,
        actor_id TEXT, at TEXT, source TEXT, outside_id TEXT, detail TEXT,
        UNIQUE (org_tenant_id, case_id, activity, at)
      );
      INSERT INTO workflow_runs VALUES ('practice-1', '{"practice":1}');`)
    DatabaseManager.setDatabase(db)
    const service = new WorkEventService()
    service.record({ orgTenantId: 'org-1', caseId: 'practice-1', caseKind: 'job', activity: 'started', source: 'credo', at: '2026-12-03T00:00:00Z' })
    service.record({ orgTenantId: 'org-1', caseId: 'real-1', caseKind: 'job', activity: 'started', source: 'credo', at: '2026-12-03T00:00:00Z' })
    const rows = db.prepare('SELECT case_id FROM work_events').all() as Array<{ case_id: string }>
    expect(rows.map((row) => row.case_id)).toEqual(['real-1'])
  })
})
