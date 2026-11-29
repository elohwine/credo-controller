import 'reflect-metadata'

import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { connectedCapabilityService } from '../connected/ConnectedCapabilityService'
import { WorkEventService } from '../WorkEventService'

const ORG = 'org-sgk'

function open(): Database.Database {
  const db = new Database(':memory:')
  db.exec(readFileSync(join(process.cwd(), 'migrations/172_connected_capabilities.sql'), 'utf-8'))
  db.exec(readFileSync(join(process.cwd(), 'migrations/175_work_events.sql'), 'utf-8'))
  db.exec(`
    CREATE TABLE business_transactions (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, transaction_type TEXT NOT NULL,
      source_type TEXT NOT NULL, source_id TEXT NOT NULL
    );
    CREATE TABLE financial_obligations (
      id TEXT PRIMARY KEY, business_transaction_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
      direction TEXT NOT NULL, source_type TEXT NOT NULL, source_id TEXT NOT NULL
    );
  `)
  return db
}

describe('Work events, with or without a connection', () => {
  let db: Database.Database
  let events: WorkEventService

  beforeEach(() => {
    db = open()
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db as any)
    events = new WorkEventService()
  })

  afterEach(() => jest.restoreAllMocks())

  const posted = {
    orgTenantId: ORG,
    caseId: 'REC-1',
    caseKind: 'obligation',
    activity: 'money.posted',
    source: 'credo',
    outsideId: 'obligation',
  }

  it('keeps one row when the same step is written again', () => {
    events.record(posted)
    events.record({ ...posted, detail: 'again' })
    events.record({ ...posted, caseId: 'REC-2' })
    const rows = db.prepare(`SELECT case_id FROM work_events ORDER BY case_id`).all() as Array<{ case_id: string }>
    expect(rows.map((row) => row.case_id)).toEqual(['REC-1', 'REC-2'])
  })

  it('does not fail the caller when the record cannot be written', () => {
    jest.spyOn(DatabaseManager, 'getDatabase').mockImplementation(() => {
      throw new Error('database is down')
    })
    expect(() => events.record(posted)).not.toThrow()
  })

  it('times steps, finds a stall, and counts a bill that is not on a job, with nothing connected', () => {
    events.record({
      orgTenantId: ORG,
      caseId: 'run-1',
      caseKind: 'field.site_access',
      activity: 'step.waiting',
      source: 'credo',
      outsideId: 'assign',
      at: '2026-11-01T00:00:00.000Z',
    })
    events.record({
      orgTenantId: ORG,
      caseId: 'run-1',
      caseKind: 'complete',
      activity: 'step.finished',
      source: 'credo',
      outsideId: 'complete',
      at: '2026-11-03T00:00:00.000Z',
    })
    events.record({
      orgTenantId: ORG,
      caseId: 'run-2',
      caseKind: 'field.site_access',
      activity: 'step.waiting',
      source: 'credo',
      outsideId: 'assign',
      at: '2026-11-01T00:00:00.000Z',
    })
    events.record({
      orgTenantId: ORG,
      caseId: 'run-2',
      caseKind: 'complete',
      activity: 'step.finished',
      source: 'credo',
      outsideId: 'complete',
      at: '2026-11-05T00:00:00.000Z',
    })
    events.record({
      orgTenantId: ORG,
      caseId: 'run-stuck',
      caseKind: 'field.site_access',
      activity: 'step.waiting',
      source: 'credo',
      outsideId: 'assign',
      at: '2026-01-01T00:00:00.000Z',
    })
    events.record({
      orgTenantId: ORG,
      caseId: 'run-new',
      caseKind: 'field.site_access',
      activity: 'step.waiting',
      source: 'credo',
      outsideId: 'assign',
      at: new Date().toISOString(),
    })
    db.prepare(`INSERT INTO business_transactions (id, tenant_id, transaction_type, source_type, source_id) VALUES (?, ?, ?, ?, ?)`).run(
      'tx-bill',
      ORG,
      'purchase',
      'manual_ap_invoice',
      'AP-1',
    )
    db.prepare(`INSERT INTO business_transactions (id, tenant_id, transaction_type, source_type, source_id) VALUES (?, ?, ?, ?, ?)`).run(
      'tx-job',
      ORG,
      'field_job',
      'workflow_run',
      'run-1',
    )
    db.prepare(
      `INSERT INTO financial_obligations (id, business_transaction_id, tenant_id, direction, source_type, source_id) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run('PAY-1', 'tx-bill', ORG, 'payable', 'ap_invoice', 'AP-1')
    db.prepare(
      `INSERT INTO financial_obligations (id, business_transaction_id, tenant_id, direction, source_type, source_id) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run('REC-JOB', 'tx-job', ORG, 'receivable', 'job_bill', 'run-1')
    events.record({ ...posted, caseId: 'PAY-1', at: '2026-11-04T00:00:00.000Z' })
    events.record({ ...posted, caseId: 'REC-JOB', at: '2026-11-04T00:00:00.000Z' })

    expect(events.figures(ORG)).toEqual({ typicalWaitDays: 3, stalled: 1, billsWithoutJob: 1 })

    const invoices = connectedCapabilityService.routes(ORG).find((route) => route.capability === 'customer_invoicing')
    const bills = connectedCapabilityService.routes(ORG).find((route) => route.capability === 'supplier_bills')
    expect(invoices).toMatchObject({ provider: 'native', startedHere: 1 })
    expect(invoices?.broughtIn).toBeUndefined()
    expect(bills).toMatchObject({ provider: 'native', startedHere: 1 })
  })
})
