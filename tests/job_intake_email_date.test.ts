/**
 * An emailed job is dated when its email arrived, not when the mailbox was read.
 */

import 'reflect-metadata'
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals'

import { DatabaseManager } from '../src/persistence/DatabaseManager'
import { jobIntakeOpeningService } from '../src/services/JobIntakeOpeningService'

import { initTestDatabases, type TestDatabases } from './utils/orgReadinessFixture'

let databases: TestDatabases

beforeAll(() => {
  databases = initTestDatabases('credo-intake-email-date-')
})

afterAll(() => {
  databases.cleanup()
})

describe('emailed jobs keep the time the email arrived', () => {
  test('a job read later is dated by its first incoming email; a typed-in job is left alone', () => {
    const db = DatabaseManager.getDatabase()
    db.pragma('foreign_keys = OFF')
    const org = 'org-email-date'
    db.prepare(
      `INSERT INTO workflow_runs (id, workflow_id, tenant_id, status, created_at) VALUES
        ('run-mail', 'wf', ?, 'paused', '2026-11-29 17:07:55'),
        ('run-hand', 'wf', ?, 'paused', '2026-11-29 17:07:55')`,
    ).run(org, org)
    db.prepare(
      `INSERT INTO job_intakes (id, tenant_id, created_by, status, payload_json, workflow_run_id, source_message_id) VALUES
        ('in-mail', ?, 'mail:info@x', 'assigned', '{}', 'run-mail', '<a@x>'),
        ('in-hand', ?, 'user', 'assigned', '{}', 'run-hand', NULL)`,
    ).run(org, org)
    db.prepare(
      `INSERT INTO job_mail_messages (id, org_tenant_id, intake_id, internet_message_id, direction, received_at) VALUES
        ('m1', ?, 'in-mail', '<a@x>', 'in', '2026-11-20T08:15:00Z'),
        ('m2', ?, 'in-mail', '<b@x>', 'out', '2026-11-19T07:00:00Z'),
        ('m3', ?, 'in-mail', '<c@x>', 'in', '2026-11-21T09:00:00Z')`,
    ).run(org, org, org)

    jobIntakeOpeningService.keepEmailDates(org)
    jobIntakeOpeningService.keepEmailDates(org)

    const dateOf = (id: string) =>
      (db.prepare('SELECT created_at AS at FROM workflow_runs WHERE id = ?').get(id) as { at: string }).at
    expect(dateOf('run-mail')).toBe('2026-11-20 08:15:00')
    expect(dateOf('run-hand')).toBe('2026-11-29 17:07:55')
  })
})
