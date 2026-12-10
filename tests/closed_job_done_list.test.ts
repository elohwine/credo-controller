/**
 * A closed field job stays under Done whatever the Done window is: its cards are the worker's proof
 * of the work. Other finished items (a purchase, a school fee) still leave Done after the window.
 */
import 'reflect-metadata'
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals'

import { WalletCredentialsController } from '../src/controllers/wallet/WalletCredentialsController'
import { DatabaseManager } from '../src/persistence/DatabaseManager'
import { workflowRepository } from '../src/persistence/WorkflowRepository'
import { workflowRunRepository } from '../src/persistence/WorkflowRunRepository'
import { initTestDatabases, type TestDatabases } from './utils/orgReadinessFixture'

let databases: TestDatabases
const tenantId = 'wallet-closed-jobs'
const oldAt = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString()

beforeAll(() => {
  databases = initTestDatabases('credo-closed-jobs-')
})

afterAll(() => {
  databases.cleanup()
})

function addCard(id: string, runId: string | null, sourceType: string, at: string) {
  DatabaseManager.getDatabase()
    .prepare(
      `INSERT INTO wallet_pending_offers
         (id, tenant_id, source_type, source_id, credential_type, offer_uri, title, created_at, resolved_at, attempt_count, workflow_run_id)
       VALUES (?, ?, ?, ?, 'WorkflowStageAction', ?, ?, ?, ?, 0, ?)`,
    )
    .run(id, tenantId, sourceType, `${id}-source`, `openid-credential-offer://${id}`, `Card ${id}`, at, at, runId)
}

function doneIds(days: number): string[] {
  const controller = new WalletCredentialsController() as any
  return (controller.finishedOffers(tenantId, days) as Array<{ id: string }>).map((row) => row.id)
}

describe('closed field jobs stay under Done', () => {
  beforeAll(() => {
    for (const id of ['field-job', 'purchase-request']) {
      workflowRepository.save({ id, tenantId, name: id, category: id, provider: 'test', actions: [] } as any)
    }
    workflowRunRepository.createRun({
      id: 'closed-job-run',
      workflowId: 'field-job',
      tenantId,
      status: 'completed',
      output: { workflowStage: 'COMPLETED' },
    } as any)
    workflowRunRepository.createRun({
      id: 'closed-purchase-run',
      workflowId: 'purchase-request',
      tenantId,
      status: 'completed',
      output: { workflowStage: 'COMPLETED' },
    } as any)
    addCard('job-card', 'closed-job-run', 'workflow_stage_action', oldAt)
    addCard('purchase-card', 'closed-purchase-run', 'workflow_stage_action', oldAt)
  })

  test('a closed job from two months ago is still under Done on the shortest window', () => {
    expect(doneIds(7)).toContain('job-card')
    expect(doneIds(90)).toContain('job-card')
  })

  test('a purchase from two months ago leaves Done after the window, as before', () => {
    expect(doneIds(7)).not.toContain('purchase-card')
    expect(doneIds(90)).toContain('purchase-card')
  })
})
