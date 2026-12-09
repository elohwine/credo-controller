/**
 * Who may close a field job when the worker cannot: the close guard in `FieldExecutionActions.acknowledge`.
 *
 * An owner or admin may close it with their own staff card; the job still names the worker. A plain
 * field member or a supervisor standing in is refused (the same rule as `OrgWorkflowActorService.mayAct`). The check runs before the
 * evidence rules, so each case stops at the guard, not later in the flow.
 */
import 'reflect-metadata'
import { randomUUID } from 'crypto'
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals'

import { FieldExecutionActions } from '../src/services/workflow/actions/FieldExecutionActions'
import { addMember, initTestDatabases, seedOrganization, type TestDatabases } from './utils/orgReadinessFixture'

let databases: TestDatabases

beforeAll(() => {
  databases = initTestDatabases('credo-ack-stand-in-')
})

afterAll(() => {
  databases?.cleanup?.()
})

function closeContext(orgTenantId: string, workerId: string, actedBy: string) {
  return {
    tenantId: orgTenantId,
    runId: undefined,
    input: {
      actedByUserId: actedBy,
      acknowledgementPresentation: { id: `vp-${randomUUID()}`, holderDid: `did:key:${actedBy}`, presentedTypes: [] },
    },
    state: { assignment: { assigneeId: workerId }, workflowStage: 'IN_PROGRESS' },
  } as any
}

describe('closing a field job when the worker cannot', () => {
  test('a plain field member standing in is refused', async () => {
    const org = seedOrganization({ name: 'Stand-in org' })
    const workerId = `worker-${randomUUID()}`
    const fieldId = `field-${randomUUID()}`
    addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, userId: workerId, role: 'field' })
    addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, userId: fieldId, role: 'field' })

    await expect(
      FieldExecutionActions.acknowledge(closeContext(org.orgTenantId, workerId, fieldId), { requireProof: true }),
    ).rejects.toThrow(/Only the worker on this job, or an owner or admin/)
  })

  test('a supervisor standing in is refused: only an owner or admin stands in on the close', async () => {
    const org = seedOrganization({ name: 'Supervisor stand-in org' })
    const workerId = `worker-${randomUUID()}`
    const supervisorId = `supervisor-${randomUUID()}`
    addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, userId: workerId, role: 'field' })
    addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, userId: supervisorId, role: 'supervisor' })

    await expect(
      FieldExecutionActions.acknowledge(closeContext(org.orgTenantId, workerId, supervisorId), { requireProof: true }),
    ).rejects.toThrow(/Only the worker on this job, or an owner or admin/)
  })

  test('an admin standing in passes the guard and is then held to the evidence rule', async () => {
    const org = seedOrganization({ name: 'Admin stand-in org' })
    const workerId = `worker-${randomUUID()}`
    const adminId = `admin-${randomUUID()}`
    addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, userId: workerId, role: 'field' })
    addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, userId: adminId, role: 'admin' })

    await expect(
      FieldExecutionActions.acknowledge(closeContext(org.orgTenantId, workerId, adminId), { requireProof: true }),
    ).rejects.toThrow('After evidence must be uploaded before acknowledgement')
  })

  test('an owner standing in passes the guard and is then held to the evidence rule', async () => {
    const org = seedOrganization({ name: 'Owner stand-in org' })
    const workerId = `worker-${randomUUID()}`
    addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, userId: workerId, role: 'field' })

    // The owner is the seeded owner of the organisation (role `owner`).
    await expect(
      FieldExecutionActions.acknowledge(closeContext(org.orgTenantId, workerId, org.ownerUserId), { requireProof: true }),
    ).rejects.toThrow('After evidence must be uploaded before acknowledgement')
  })
})
