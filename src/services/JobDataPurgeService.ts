/**
 * Removes one organisation's jobs from before a given day, and everything that hangs off them.
 *
 * It never touches another organisation, and it never touches people, stores, vans, settings or the
 * mailbox sign-in. A dry run counts the rows and deletes nothing. Applying it records a marker, so
 * the same day is never cleared twice. Callers take a copy of the database before they apply it.
 */
import type Database from 'better-sqlite3'

export interface PurgeJobsRequest {
  orgTenantId: string
  /** Jobs created before this day (YYYY-MM-DD) are removed. That day itself is kept. */
  before: string
  apply: boolean
}

export interface PurgeJobsResult {
  before: string
  orgTenantId: string
  apply: boolean
  alreadyDone: boolean
  counts: Record<string, number>
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

function tableExists(db: Database.Database, name: string): boolean {
  const row = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name)
  return Boolean(row)
}

function count(db: Database.Database, sql: string, params: unknown[]): number {
  const row = db.prepare(sql).get(...params) as { n: number }
  return Number(row?.n || 0)
}

export function purgeJobsBefore(db: Database.Database, request: PurgeJobsRequest): PurgeJobsResult {
  const org = String(request.orgTenantId || '').trim()
  const before = String(request.before || '').trim()
  if (!org) throw new Error('Name the organisation whose old jobs should be removed.')
  if (!DAY.test(before)) throw new Error('Give the first day to keep as YYYY-MM-DD.')
  db.exec(
    `CREATE TABLE IF NOT EXISTS data_purge_markers (
      marker TEXT PRIMARY KEY,
      ran_at TEXT NOT NULL,
      detail TEXT
    )`,
  )
  const marker = `jobs-before:${org}:${before}`
  const done = db.prepare(`SELECT 1 FROM data_purge_markers WHERE marker = ?`).get(marker)
  if (done) return { before, orgTenantId: org, apply: request.apply, alreadyDone: true, counts: {} }

  const runIds = `(SELECT id FROM workflow_runs WHERE tenant_id = ? AND datetime(created_at) < datetime(?))`
  const intakeIds = `(SELECT id FROM job_intakes WHERE tenant_id = ?
      AND datetime(created_at) < datetime(?)
      AND (workflow_run_id IS NULL OR workflow_run_id IN ${runIds}))`
  const jobIds = `(SELECT id FROM business_transactions WHERE tenant_id = ?
      AND transaction_type = 'field_job' AND datetime(created_at) < datetime(?))`

  const counts: Record<string, number> = {}
  const plan: Array<{ name: string; sql: string; params: unknown[] }> = [
    {
      name: 'workflow_steps',
      sql: `SELECT count(*) AS n FROM workflow_steps WHERE run_id IN ${runIds}`,
      params: [org, before],
    },
    {
      name: 'workflow_step_nonces',
      sql: `SELECT count(*) AS n FROM workflow_step_nonces WHERE run_id IN ${runIds}`,
      params: [org, before],
    },
    {
      name: 'workflow_resume_tokens',
      sql: `SELECT count(*) AS n FROM workflow_resume_tokens WHERE workflow_run_id IN ${runIds}`,
      params: [org, before],
    },
    {
      name: 'work_events',
      sql: `SELECT count(*) AS n FROM work_events WHERE org_tenant_id = ? AND case_id IN ${runIds}`,
      params: [org, org, before],
    },
    {
      name: 'holder_activity',
      sql: `SELECT count(*) AS n FROM holder_activity WHERE org_tenant_id = ? AND workflow_run_id IN ${runIds}`,
      params: [org, org, before],
    },
    {
      name: 'attendance_entries',
      sql: `SELECT count(*) AS n FROM attendance_entries WHERE tenant_id = ? AND job_run_id IN ${runIds}`,
      params: [org, org, before],
    },
    {
      name: 'job_status_links',
      sql: `SELECT count(*) AS n FROM job_status_links WHERE org_tenant_id = ? AND run_id IN ${runIds}`,
      params: [org, org, before],
    },
    {
      name: 'job_intake_attachments',
      sql: `SELECT count(*) AS n FROM job_intake_attachments WHERE tenant_id = ? AND intake_id IN ${intakeIds}`,
      params: [org, org, before, org, before],
    },
    {
      name: 'job_mail_messages',
      sql: `SELECT count(*) AS n FROM job_mail_messages WHERE org_tenant_id = ? AND intake_id IN ${intakeIds}`,
      params: [org, org, before, org, before],
    },
    {
      name: 'job_intakes',
      sql: `SELECT count(*) AS n FROM job_intakes WHERE id IN ${intakeIds}`,
      params: [org, before, org, before],
    },
    {
      name: 'financial_obligations',
      sql: `SELECT count(*) AS n FROM financial_obligations WHERE tenant_id = ? AND business_transaction_id IN ${jobIds}`,
      params: [org, org, before],
    },
    {
      name: 'business_transactions',
      sql: `SELECT count(*) AS n FROM business_transactions WHERE id IN ${jobIds}`,
      params: [org, before],
    },
    {
      name: 'job_history',
      sql: `SELECT count(*) AS n FROM job_history WHERE org_tenant_id = ? AND datetime(created_at) < datetime(?)`,
      params: [org, before],
    },
    {
      name: 'job_attention_log',
      sql: `SELECT count(*) AS n FROM job_attention_log WHERE org_tenant_id = ? AND datetime(notified_at) < datetime(?)`,
      params: [org, before],
    },
    {
      name: 'job_map_geocodes',
      sql: `SELECT count(*) AS n FROM job_map_geocodes WHERE org_tenant_id = ? AND datetime(updated_at) < datetime(?)`,
      params: [org, before],
    },
    {
      name: 'workflow_runs',
      sql: `SELECT count(*) AS n FROM workflow_runs WHERE tenant_id = ? AND datetime(created_at) < datetime(?)`,
      params: [org, before],
    },
  ]

  for (const step of plan) {
    counts[step.name] = tableExists(db, step.name) ? count(db, step.sql, step.params) : 0
  }
  if (!request.apply) return { before, orgTenantId: org, apply: false, alreadyDone: false, counts }

  const remove = db.transaction(() => {
    const run = (name: string, sql: string, params: unknown[]) => {
      if (tableExists(db, name)) db.prepare(sql).run(...params)
    }
    run('workflow_steps', `DELETE FROM workflow_steps WHERE run_id IN ${runIds}`, [org, before])
    run('workflow_step_nonces', `DELETE FROM workflow_step_nonces WHERE run_id IN ${runIds}`, [org, before])
    run('workflow_resume_tokens', `DELETE FROM workflow_resume_tokens WHERE workflow_run_id IN ${runIds}`, [org, before])
    run('work_events', `DELETE FROM work_events WHERE org_tenant_id = ? AND case_id IN ${runIds}`, [org, org, before])
    run('holder_activity', `DELETE FROM holder_activity WHERE org_tenant_id = ? AND workflow_run_id IN ${runIds}`, [org, org, before])
    run('attendance_entries', `DELETE FROM attendance_entries WHERE tenant_id = ? AND job_run_id IN ${runIds}`, [org, org, before])
    run('job_status_links', `DELETE FROM job_status_links WHERE org_tenant_id = ? AND run_id IN ${runIds}`, [org, org, before])
    run('job_intake_attachments', `DELETE FROM job_intake_attachments WHERE tenant_id = ? AND intake_id IN ${intakeIds}`, [
      org, org, before, org, before,
    ])
    run('job_mail_messages', `DELETE FROM job_mail_messages WHERE org_tenant_id = ? AND intake_id IN ${intakeIds}`, [
      org, org, before, org, before,
    ])
    run('job_intakes', `DELETE FROM job_intakes WHERE id IN ${intakeIds}`, [org, before, org, before])
    run('financial_obligations', `DELETE FROM financial_obligations WHERE tenant_id = ? AND business_transaction_id IN ${jobIds}`, [
      org, org, before,
    ])
    // A later record can point at one of these jobs. Drop that link, then the job itself can go.
    const hasParent = tableExists(db, 'business_transactions') &&
      (db.prepare(`PRAGMA table_info(business_transactions)`).all() as Array<{ name: string }>).some((column) => column.name === 'parent_transaction_id')
    if (hasParent) {
      db.prepare(`UPDATE business_transactions SET parent_transaction_id = NULL WHERE parent_transaction_id IN ${jobIds}`).run(org, before)
    }
    run('business_transactions', `DELETE FROM business_transactions WHERE id IN ${jobIds}`, [org, before])
    run('job_history', `DELETE FROM job_history WHERE org_tenant_id = ? AND datetime(created_at) < datetime(?)`, [org, before])
    run('job_attention_log', `DELETE FROM job_attention_log WHERE org_tenant_id = ? AND datetime(notified_at) < datetime(?)`, [org, before])
    run('job_map_geocodes', `DELETE FROM job_map_geocodes WHERE org_tenant_id = ? AND datetime(updated_at) < datetime(?)`, [org, before])
    run('workflow_runs', `DELETE FROM workflow_runs WHERE tenant_id = ? AND datetime(created_at) < datetime(?)`, [org, before])
    db.prepare(`INSERT INTO data_purge_markers (marker, ran_at, detail) VALUES (?, ?, ?)`).run(
      marker,
      new Date().toISOString(),
      JSON.stringify(counts),
    )
  })
  remove()
  return { before, orgTenantId: org, apply: true, alreadyDone: false, counts }
}
