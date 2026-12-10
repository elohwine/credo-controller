/**
 * Field and finance request families: readiness (not an enabled flag) decides
 * whether the related workflow may run, and a real status transition spawns the
 * declared follow-on request.
 */

import 'reflect-metadata'
import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals'
import { Agent } from '@credo-ts/core'
import { container } from 'tsyringe'

import { DatabaseManager } from '../src/persistence/DatabaseManager'
import { orgEntitlementService } from '../src/services/OrgEntitlementService'
import { orgWorkflowActorService } from '../src/services/OrgWorkflowActorService'
import { orgSetupProfileService } from '../src/services/OrgSetupProfileService'
import { platformRequestService } from '../src/services/PlatformRequestService'
import { credentialIssuanceService } from '../src/services/CredentialIssuanceService'
import { workflowReadinessService } from '../src/services/WorkflowReadinessService'

import {
  addMember,
  addRole,
  configureFeptTemplate,
  initTestDatabases,
  seedOrganization,
  type TestDatabases,
} from './utils/orgReadinessFixture'

let databases: TestDatabases

beforeAll(() => {
  databases = initTestDatabases('credo-request-family-')
})

afterAll(() => {
  databases.cleanup()
})

afterEach(() => {
  jest.restoreAllMocks()
})

function configureStaffRequests(orgTenantId: string) {
  orgEntitlementService.setPlan(orgTenantId, { grantedModules: ['people_payroll'] })
  orgSetupProfileService.save(orgTenantId, {
    operatingModel: 'internal',
    kinds: ['office'],
    modules: ['people_payroll', 'collections'],
    expectedRevision: orgSetupProfileService.get(orgTenantId).access.revision,
  })
}

function mockIssuer() {
  jest.spyOn(container, 'resolve').mockImplementation((token) => {
    expect(token).toBe(Agent)
    return { modules: {} }
  })
  return jest.spyOn(credentialIssuanceService, 'createOffer').mockImplementation(async (input) => ({
    offerId: `${input.tenantId}-${input.credentialType}`,
    preAuthorizedCode: 'test',
    credential_offer_uri: 'http://localhost/offer/test',
    credential_offer_deeplink: 'openid-credential-offer://test',
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
    credentialType: ['VerifiableCredential', input.credentialType],
  }))
}

async function waitForRecord(requestId: string) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const row = DatabaseManager.getDatabase()
      .prepare(`SELECT id FROM wallet_pending_offers WHERE source_id = ? AND source_type = 'workflow_vc_offer'`)
      .get(requestId)
    if (row) return row
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`Approval record not offered for ${requestId}`)
}

function childOf(parentId: string, requestType: string) {
  return DatabaseManager.getDatabase()
    .prepare(
      `SELECT id, request_type AS requestType, status, parent_request_id AS parentId, context_json AS contextJson
       FROM requests WHERE parent_request_id = ? AND request_type = ?`,
    )
    .get(parentId, requestType) as
    | { id: string; requestType: string; status: string; parentId: string; contextJson: string }
    | undefined
}

/** Handoff runs after the status commit via a dynamic import. */
async function waitForChild(parentId: string, requestType: string) {
  // Wait by time, not ticks: under a full parallel run the dynamic import can take a while.
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const row = childOf(parentId, requestType)
    if (row) return row
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return childOf(parentId, requestType)
}

describe('field request family — readiness plus site access follow-on', () => {
  test('a disabled template is still gated by prerequisites, and approval starts inspection then maintenance', async () => {
    const org = seedOrganization({ name: 'SGK Sites' })
    const approverUserId = 'user-office-admin-inspection'
    const approverPersonId = addMember({
      orgTenantId: org.orgTenantId,
      organizationId: org.organizationId,
      userId: approverUserId,
      role: 'admin',
    })
    // Site inspection is a field-job step (2026-12-07): no role or admin stands in for it, so the office
    // names who decides the inspection request. The site access request above it still goes to any admin.
    orgWorkflowActorService.upsertDefault({
      orgTenantId: org.orgTenantId,
      workflowType: 'field_execution_fept',
      stageAction: 'inspect_site',
      defaultUserId: approverUserId,
    })

    // enabled: false must not be what blocks or allows the workflow.
    configureFeptTemplate(org.orgTenantId, { enabled: false })
    // Starter roles come from the setup answers, so the disabled flag is the only thing left — and it does not block.
    const blocked = workflowReadinessService.evaluateTemplate(org.orgTenantId, 'field_execution_fept')
    expect(blocked.blocking.map((item) => item.key)).not.toContain('roles')
    expect(blocked.blocking.map((item) => item.key)).not.toContain('stage_actor:assign_field_worker')

    addRole(org.organizationId, 'Field Worker')
    addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, role: 'field_worker' })
    const ready = workflowReadinessService.evaluateTemplate(org.orgTenantId, 'field_execution_fept')
    expect(ready.ready).toBe(true)

    const access = platformRequestService.create({
      tenantId: org.orgTenantId,
      subjectRef: org.ownerUserId,
      requestType: 'field.site_access',
      title: 'Depot access',
      targetModule: 'field',
      context: { siteRef: 'site-depot-1', accessPurpose: 'inspection', validFrom: '2026-09-30' },
    }) as { id: string }

    platformRequestService.submit(access.id, org.orgTenantId, org.ownerUserId)
    platformRequestService.transition(access.id, org.orgTenantId, 'in_review', approverPersonId)
    platformRequestService.transition(access.id, org.orgTenantId, 'approved', approverPersonId)

    const inspection = await waitForChild(access.id, 'field.inspection')
    expect(inspection?.status).toBe('submitted')
    expect(JSON.parse(inspection?.contextJson || '{}').siteRef).toBe('site-depot-1')

    platformRequestService.transition(inspection!.id, org.orgTenantId, 'in_review', approverPersonId)
    platformRequestService.transition(inspection!.id, org.orgTenantId, 'approved', approverPersonId)
    platformRequestService.transition(inspection!.id, org.orgTenantId, 'in_fulfilment', approverPersonId)
    platformRequestService.transition(inspection!.id, org.orgTenantId, 'completed', approverPersonId)

    const maintenance = await waitForChild(inspection!.id, 'field.maintenance')
    expect(maintenance?.requestType).toBe('field.maintenance')
    expect(maintenance?.status).toBe('submitted')
    expect(JSON.parse(maintenance?.contextJson || '{}').assetRef).toBe('site-depot-1')
  })
})

describe('finance expense family — approval starts a payment request', () => {
  test('an approved expense claim spawns finance.payment_request', async () => {
    mockIssuer()
    const org = seedOrganization({ name: 'Expense Co' })
    // Expense claims belong to People & payroll: chosen in setup and covered by the plan.
    configureStaffRequests(org.orgTenantId)
    const approverPersonId = addMember({
      orgTenantId: org.orgTenantId,
      organizationId: org.organizationId,
      role: 'admin',
    })

    const claim = platformRequestService.create({
      tenantId: org.orgTenantId,
      subjectRef: org.ownerUserId,
      requestType: 'finance.expense_claim',
      title: 'Site travel',
      amount: 80,
      currency: 'USD',
      targetModule: 'finance',
      context: { receiptRef: 'rcpt-1', categoryCode: 'TRAVEL' },
    }) as { id: string }

    platformRequestService.submit(claim.id, org.orgTenantId, org.ownerUserId)
    platformRequestService.transition(claim.id, org.orgTenantId, 'in_review', approverPersonId)
    platformRequestService.transition(claim.id, org.orgTenantId, 'approved', approverPersonId)

    const payment = await waitForChild(claim.id, 'finance.payment_request')
    expect(payment?.status).toBe('submitted')
    const context = JSON.parse(payment?.contextJson || '{}')
    expect(context.paymentReference).toMatch(/^PAY-/)
    expect(context.payeeRef).toBe('unassigned')
    await waitForRecord(claim.id)
  })
})

describe('canonical leave requests replace the legacy operations service', () => {
  test('tenant-scoped approval issues one employee record without writing the legacy table', async () => {
    const issue = mockIssuer()
    const org = seedOrganization()
    configureStaffRequests(org.orgTenantId)
    const employeeUserId = `employee-${org.orgTenantId}`
    const employeePersonId = addMember({ ...org, userId: employeeUserId, role: 'member' })
    const approverPersonId = addMember({ ...org, role: 'admin' })
    const otherOrg = seedOrganization()
    const leave = platformRequestService.create({
      tenantId: org.orgTenantId,
      subjectRef: employeeUserId,
      requestType: 'hr.leave',
      title: 'Annual leave',
      context: { leaveType: 'annual', startDate: '2026-11-02', endDate: '2026-11-04', days: 3 },
    }) as { id: string }
    platformRequestService.submit(leave.id, org.orgTenantId, employeeUserId)
    expect(() =>
      platformRequestService.transition(leave.id, otherOrg.orgTenantId, 'in_review', otherOrg.ownerPersonId),
    ).toThrow('Request not found')
    expect(() => platformRequestService.transition(leave.id, org.orgTenantId, 'in_review', employeePersonId)).toThrow()
    platformRequestService.transition(leave.id, org.orgTenantId, 'in_review', approverPersonId)
    platformRequestService.transition(leave.id, org.orgTenantId, 'approved', approverPersonId)

    const db = DatabaseManager.getDatabase()
    const offered = () =>
      db
        .prepare(
          `SELECT tenant_id, issuer_tenant_id, workflow_run_id, metadata FROM wallet_pending_offers
           WHERE source_id = ? AND credential_type = 'LeaveApprovalVC'`,
        )
        .all(leave.id) as Array<{
        tenant_id: string
        issuer_tenant_id: string
        workflow_run_id: string | null
        metadata: string
      }>
    await waitForRecord(leave.id)
    expect(offered()).toEqual([
      expect.objectContaining({
        tenant_id: `wallet-${employeeUserId}`,
        issuer_tenant_id: org.orgTenantId,
        workflow_run_id: null,
      }),
    ])
    expect(JSON.parse(offered()[0].metadata).requestType).toBe('hr.leave')
    expect(issue).toHaveBeenCalledWith(
      expect.objectContaining({
        credentialType: 'LeaveApprovalVC',
        tenantId: org.orgTenantId,
        subjectDid: `did:key:${employeeUserId}`,
        claims: expect.objectContaining({ employeeId: employeeUserId, daysCount: 3 }),
      }),
    )
    await platformRequestService.issueApprovalRecord(leave.id)
    expect(offered()).toHaveLength(1)
    expect(issue).toHaveBeenCalledTimes(1)
    expect(db.prepare('SELECT COUNT(*) AS n FROM leave_requests WHERE tenant_id = ?').get(org.orgTenantId)).toEqual({
      n: 0,
    })
  })
})
