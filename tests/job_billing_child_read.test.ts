/**
 * A job list reads the payment child run of each billed job. That read takes only the fields the
 * list uses (status, error, parent, bill), so a child with a large output does not slow the list,
 * and the list still shows the bill's current payment state.
 */
import 'reflect-metadata'
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals'

import { workflowRepository } from '../src/persistence/WorkflowRepository'
import { workflowRunRepository } from '../src/persistence/WorkflowRunRepository'
import { workflowService } from '../src/services/WorkflowService'
import { initTestDatabases, type TestDatabases } from './utils/orgReadinessFixture'

let databases: TestDatabases

beforeAll(() => {
  databases = initTestDatabases('credo-billing-child-')
  workflowRepository.save({
    id: 'field-job',
    tenantId: 'org-bill-child',
    name: 'Field',
    category: 'field_execution_fept',
    provider: 'test',
    actions: [],
  } as any)
})

afterAll(() => {
  databases.cleanup()
})

describe('payment child run read for job lists', () => {
  test('returns status, error, parent and bill without the rest of the output', () => {
    const child = workflowRunRepository.createRun({
      workflowId: 'field-job',
      tenantId: 'org-bill-child',
      status: 'failed',
      input: { parentRunId: 'parent-1' },
      output: {
        clientBill: { amount: 120, linkId: 'missing-link' },
        photos: ['data:image/jpeg;base64,AAAA'],
      },
    } as any)
    workflowRunRepository.updateRun(child.id, { error: 'Payment link could not be sent' })

    const read = workflowRunRepository.findBillingChildRun(child.id)
    expect(read).toBeDefined()
    expect(read!.tenantId).toBe('org-bill-child')
    expect(read!.status).toBe('failed')
    expect(read!.error).toBe('Payment link could not be sent')
    expect(read!.input.parentRunId).toBe('parent-1')
    expect(read!.output.clientBill).toEqual({ amount: 120, linkId: 'missing-link' })
    expect(read).not.toHaveProperty('output.photos')
  })

  test('an unknown child run reads as not found', () => {
    expect(workflowRunRepository.findBillingChildRun('no-such-run')).toBeUndefined()
  })

  test('a job list shows the bill of a billed job from its child run', async () => {
    const child = workflowRunRepository.createRun({
      workflowId: 'field-job',
      tenantId: 'org-bill-child',
      status: 'completed',
      input: { parentRunId: 'job-with-child' },
      output: { clientBill: { amount: 55 } },
    } as any)
    workflowRunRepository.createRun({
      id: 'job-with-child',
      workflowId: 'field-job',
      tenantId: 'org-bill-child',
      status: 'paused',
      input: {},
      output: { startedWorkflows: { 'tpl-payment-collection': { runId: child.id, status: 'running' } } },
    } as any)

    const rows = await workflowService.listRuns('org-bill-child', 'field-job', undefined, 50)
    const job = rows.find((row: any) => row.id === 'job-with-child') as any
    expect(job).toBeDefined()
    expect(job.output.startedWorkflows['tpl-payment-collection'].status).toBe('completed')
    expect(job.output.clientBill).toEqual({ amount: 55 })
  })
})
