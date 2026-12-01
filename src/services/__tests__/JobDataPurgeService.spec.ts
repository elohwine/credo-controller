import Database from 'better-sqlite3'

import { purgeJobsBefore } from '../JobDataPurgeService'

const ORG = 'org-sgk'
const OTHER = 'org-other'

function seed(): Database.Database {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE workflow_runs (id TEXT, tenant_id TEXT, created_at TEXT, status TEXT);
    CREATE TABLE workflow_steps (id TEXT, run_id TEXT);
    CREATE TABLE job_intakes (id TEXT, tenant_id TEXT, created_at TEXT, workflow_run_id TEXT);
    CREATE TABLE job_mail_messages (id TEXT, org_tenant_id TEXT, intake_id TEXT);
    CREATE TABLE job_intake_attachments (id TEXT, tenant_id TEXT, intake_id TEXT);
    CREATE TABLE business_transactions (id TEXT, tenant_id TEXT, transaction_type TEXT, created_at TEXT);
    CREATE TABLE job_history (id TEXT, org_tenant_id TEXT, created_at TEXT);
    INSERT INTO workflow_runs VALUES ('old', '${ORG}', '2026-11-30 09:00:00', 'paused'),
      ('kept', '${ORG}', '2026-12-01 08:00:00', 'paused'),
      ('other', '${OTHER}', '2026-11-01 08:00:00', 'paused');
    INSERT INTO workflow_steps VALUES ('s-old', 'old'), ('s-kept', 'kept'), ('s-other', 'other');
    INSERT INTO job_intakes VALUES ('i-old', '${ORG}', '2026-11-30 09:00:00', 'old'),
      ('i-kept', '${ORG}', '2026-12-01 08:00:00', 'kept'),
      ('i-other', '${OTHER}', '2026-11-01 08:00:00', NULL);
    INSERT INTO job_mail_messages VALUES ('m-old', '${ORG}', 'i-old'), ('m-kept', '${ORG}', 'i-kept');
    INSERT INTO job_intake_attachments VALUES ('a-old', '${ORG}', 'i-old'), ('a-kept', '${ORG}', 'i-kept');
    INSERT INTO business_transactions VALUES ('bt-old', '${ORG}', 'field_job', '2026-11-25T11:00:00Z'),
      ('bt-buy', '${ORG}', 'purchase', '2026-11-25T11:00:00Z'),
      ('bt-new', '${ORG}', 'field_job', '2026-12-01T09:00:00Z');
    INSERT INTO job_history VALUES ('h-old', '${ORG}', '2026-11-25 11:44:30'), ('h-other', '${OTHER}', '2026-11-01 00:00:00');
  `)
  return db
}

describe('purgeJobsBefore', () => {
  it('counts the old jobs and leaves every row in place', () => {
    const db = seed()
    const result = purgeJobsBefore(db, { orgTenantId: ORG, before: '2026-12-01', apply: false })
    expect(result.counts.workflow_runs).toBe(1)
    expect(result.counts.workflow_steps).toBe(1)
    expect(result.counts.job_intakes).toBe(1)
    expect(result.counts.job_mail_messages).toBe(1)
    expect(result.counts.business_transactions).toBe(1)
    expect(result.counts.job_history).toBe(1)
    expect(db.prepare('SELECT count(*) AS n FROM workflow_runs').get()).toEqual({ n: 3 })
  })

  it('removes only that organisation’s jobs from before the day, and refuses to run again', () => {
    const db = seed()
    purgeJobsBefore(db, { orgTenantId: ORG, before: '2026-12-01', apply: true })
    const ids = (table: string) =>
      (db.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as Array<{ id: string }>).map((row) => row.id)
    expect(ids('workflow_runs')).toEqual(['kept', 'other'])
    expect(ids('workflow_steps')).toEqual(['s-kept', 's-other'])
    expect(ids('job_intakes')).toEqual(['i-kept', 'i-other'])
    expect(ids('job_mail_messages')).toEqual(['m-kept'])
    expect(ids('job_intake_attachments')).toEqual(['a-kept'])
    expect(ids('business_transactions')).toEqual(['bt-buy', 'bt-new'])
    expect(ids('job_history')).toEqual(['h-other'])
    const again = purgeJobsBefore(db, { orgTenantId: ORG, before: '2026-12-01', apply: true })
    expect(again.alreadyDone).toBe(true)
    expect(ids('workflow_runs')).toEqual(['kept', 'other'])
  })

  it('refuses a day that is not a date', () => {
    const db = seed()
    expect(() => purgeJobsBefore(db, { orgTenantId: ORG, before: 'yesterday', apply: false })).toThrow(/YYYY-MM-DD/)
  })
})
