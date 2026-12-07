/**
 * Organization-configurable stage-actor fallbacks.
 *
 * Stage defaults say WHO acts at a stage. The per-org policy says what happens when no
 * default matches: the org's own user/role/wallet chains, then the platform's built-in
 * role order, then (optionally) the owner. Readiness reads the same resolver, so an
 * org that explicitly routes a stage to its owner is "ready" instead of "owner fallback".
 */

import 'reflect-metadata'
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals'

import {
  mainPeopleForAnswers,
  orgWorkflowActorService,
  requisitionApprovalSignMode,
} from '../src/services/OrgWorkflowActorService'
import { workflowReadinessService } from '../src/services/WorkflowReadinessService'

import {
  addMember,
  addRole,
  configureFeptTemplate,
  initTestDatabases,
  seedOrganization,
  type SeededOrganization,
  type TestDatabases,
} from './utils/orgReadinessFixture'

let databases: TestDatabases

beforeAll(() => {
  databases = initTestDatabases('credo-actor-policy-')
})

afterAll(() => {
  databases.cleanup()
})

const WORKFLOW = 'field_execution_fept'
const STAGE = 'assign_field_worker'

function resolve(orgTenantId: string, stageAction = STAGE) {
  return orgWorkflowActorService.resolveActor({ orgTenantId, workflowType: WORKFLOW, stageAction })
}

function stageItem(orgTenantId: string) {
  const report = workflowReadinessService.evaluateTemplate(orgTenantId, WORKFLOW)
  return report.items.find((item) => item.key === `stage_actor:${STAGE}`)
}

describe('OrgWorkflowActorService — fallback policy', () => {
  let org: SeededOrganization

  beforeAll(() => {
    org = seedOrganization({ name: 'Policy Ltd' })
    addRole(org.organizationId, 'Field Worker')
    configureFeptTemplate(org.orgTenantId)
  })

  test('default policy: owner-only org falls to owner_fallback and readiness flags the stage', () => {
    const policy = orgWorkflowActorService.getPolicy(org.orgTenantId)
    expect(policy.ownerFallbackEnabled).toBe(true)
    expect(policy.useBuiltInRoleFallbacks).toBe(true)
    expect(policy.defaultChain).toEqual([])

    // The close of a field job is the worker's: no owner fallback. An office step keeps it.
    const close = resolve(org.orgTenantId, 'review_completion')
    expect(close.mode).toBe('unassigned')
    expect(close.userId).toBeUndefined()
    expect(resolve(org.orgTenantId, 'acknowledge_execution').mode).toBe('unassigned')
    const actor = resolve(org.orgTenantId, 'trigger_payout')
    expect(actor.mode).toBe('owner_fallback')
    expect(actor.userId).toBe(org.ownerUserId)
    // Who goes out is chosen on the job. The owner is not filled in, and setup is not blocked.
    const worker = resolve(org.orgTenantId)
    expect(worker.mode).toBe('unassigned')
    expect(worker.userId).toBeUndefined()
    expect(stageItem(org.orgTenantId)?.status).toBe('optional')
    expect(stageItem(org.orgTenantId)?.askedOnFirstUse).toBe(true)
    expect(stageItem(org.orgTenantId)?.actionPath).toBe('/organization/actors')
  })

  test('an org-wide chain that names the owner role makes the stage explicitly configured', () => {
    orgWorkflowActorService.savePolicy(org.orgTenantId, { defaultChain: [{ type: 'role', value: 'owner' }] })

    const actor = resolve(org.orgTenantId)
    expect(actor.mode).toBe('policy_fallback')
    expect(actor.userId).toBe(org.ownerUserId)
    expect(actor.via).toEqual({ type: 'role', value: 'owner' })
    expect(stageItem(org.orgTenantId)?.status).toBe('ready')
  })

  test('a per-stage chain naming a member wins over the org-wide chain', () => {
    const clerkPerson = addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, role: 'clerk' })
    expect(clerkPerson).toBeTruthy()
    const clerk = orgWorkflowActorService.listOrgMembers(org.orgTenantId).find((m) => m.role === 'clerk')
    expect(clerk).toBeDefined()

    orgWorkflowActorService.savePolicy(org.orgTenantId, {
      stageChains: { [STAGE]: [{ type: 'user', value: clerk!.userId, label: 'Clerk' }] },
    })

    const actor = resolve(org.orgTenantId)
    expect(actor.mode).toBe('policy_fallback')
    expect(actor.userId).toBe(clerk!.userId)
    expect(actor.via?.type).toBe('user')

    // Other stages still use the org-wide chain.
    expect(resolve(org.orgTenantId, 'trigger_payout').userId).toBe(org.ownerUserId)
  })

  test('chain entries that do not resolve are skipped in order', () => {
    orgWorkflowActorService.savePolicy(org.orgTenantId, {
      stageChains: {
        [STAGE]: [
          { type: 'user', value: 'user-does-not-exist' },
          { type: 'role', value: 'nobody_has_this_role' },
          { type: 'role', value: 'clerk' },
        ],
      },
    })
    const actor = resolve(org.orgTenantId)
    expect(actor.mode).toBe('policy_fallback')
    expect(actor.role).toBe('clerk')
  })

  test('a saved stage default beats every fallback chain; clearing it restores the chain', () => {
    orgWorkflowActorService.upsertDefault({
      orgTenantId: org.orgTenantId,
      workflowType: WORKFLOW,
      stageAction: STAGE,
      defaultRole: 'owner',
    })
    expect(resolve(org.orgTenantId).mode).toBe('configured_role')

    expect(orgWorkflowActorService.deleteDefault(org.orgTenantId, 'field_execution', STAGE)).toBe(true)
    expect(resolve(org.orgTenantId).mode).toBe('policy_fallback')
  })

  test('built-in role order can be switched off; owner fallback can be disabled', () => {
    const strict = seedOrganization({ name: 'Strict Ltd' })
    addRole(strict.organizationId, 'Field Worker')
    addRole(strict.organizationId, 'Supervisor')
    configureFeptTemplate(strict.orgTenantId)
    addMember({ orgTenantId: strict.orgTenantId, organizationId: strict.organizationId, role: 'field_worker' })
    addMember({ orgTenantId: strict.orgTenantId, organizationId: strict.organizationId, role: 'supervisor' })
    addMember({ orgTenantId: strict.orgTenantId, organizationId: strict.organizationId, role: 'finance_manager' })

    // Who goes out is chosen on the job. A field worker on the team is not a default.
    const worker = resolve(strict.orgTenantId, 'assign_field_worker')
    expect(worker.mode).toBe('unassigned')
    expect(worker.userId).toBeUndefined()

    // The payout release is an office step and keeps the fallbacks; the close never has them.
    const review = () => resolve(strict.orgTenantId, 'trigger_payout')
    expect(review().mode).toBe('role_fallback')

    orgWorkflowActorService.savePolicy(strict.orgTenantId, { useBuiltInRoleFallbacks: false })
    expect(review().mode).toBe('owner_fallback')
    expect(resolve(strict.orgTenantId).mode).toBe('unassigned')

    orgWorkflowActorService.savePolicy(strict.orgTenantId, { ownerFallbackEnabled: false })
    const actor = resolve(strict.orgTenantId, 'trigger_payout')
    expect(actor.mode).toBe('unassigned')
    expect(actor.userId).toBeUndefined()

    const item = stageItem(strict.orgTenantId)
    expect(item?.status).toBe('optional')
    expect(item?.askedOnFirstUse).toBe(true)

    // Re-enabling built-in order resolves the review again. Who goes out stays unset.
    orgWorkflowActorService.savePolicy(strict.orgTenantId, { useBuiltInRoleFallbacks: true })
    expect(review().mode).toBe('role_fallback')
    expect(resolve(strict.orgTenantId).mode).toBe('unassigned')
    expect(orgWorkflowActorService.getPolicy(strict.orgTenantId).ownerFallbackEnabled).toBe(false)
  })

  test('savePolicy sanitises chains and role options include org roles and membership roles', () => {
    const saved = orgWorkflowActorService.savePolicy(org.orgTenantId, {
      defaultChain: [
        { type: 'role', value: ' Owner ' },
        { type: 'role', value: 'owner' }, // duplicate
        { type: 'bogus' as any, value: 'x' },
        { type: 'user', value: '' },
      ],
    })
    expect(saved.defaultChain).toEqual([{ type: 'role', value: 'owner' }])

    const roles = orgWorkflowActorService.listRoleOptions(org.orgTenantId)
    expect(roles).toContain('owner')
    expect(roles).toContain('clerk')
    expect(roles).toContain('field_worker')
  })

  test('a purchase-request setup chooses one confirmation or two, and names the roles', () => {
    expect(requisitionApprovalSignMode(orgWorkflowActorService.getPolicy(org.orgTenantId))).toBe('both')

    orgWorkflowActorService.applyPreset(org.orgTenantId, 'director_signs_once')
    expect(requisitionApprovalSignMode(orgWorkflowActorService.getPolicy(org.orgTenantId))).toBe('one')
    const once = orgWorkflowActorService.listDefaults(org.orgTenantId, 'internal_requisitions')
    expect(once.find((row) => row.stageAction === 'approve_requisition')?.defaultRole).toBe('director')
    expect(once.find((row) => row.stageAction === 'release_funds')?.defaultRole).toBe('finance_manager')

    orgWorkflowActorService.applyPreset(org.orgTenantId, 'finance_team')
    expect(requisitionApprovalSignMode(orgWorkflowActorService.getPolicy(org.orgTenantId))).toBe('both')
    const team = orgWorkflowActorService.listDefaults(org.orgTenantId, 'internal_requisition_approval')
    expect(team.find((row) => row.stageAction === 'approve_requisition')?.defaultRole).toBe('manager')
    expect(team.find((row) => row.stageAction === 'finance_approve_requisition')?.defaultRole).toBe('finance_manager')
    expect(team.find((row) => row.stageAction === 'release_funds')?.defaultRole).toBe('director')
  })

  test('a role with no person does not override who releases a job payment', () => {
    const payoutOrg = seedOrganization({ name: 'Payout Ltd' })
    addRole(payoutOrg.organizationId, 'Field Worker')
    configureFeptTemplate(payoutOrg.orgTenantId)
    const workerUserId = 'user-payout-worker'
    addMember({
      orgTenantId: payoutOrg.orgTenantId,
      organizationId: payoutOrg.organizationId,
      userId: workerUserId,
      role: 'field_worker',
    })

    orgWorkflowActorService.applyPreset(payoutOrg.orgTenantId, 'owner_handles_money')
    orgWorkflowActorService.upsertDefault({
      orgTenantId: payoutOrg.orgTenantId,
      workflowType: 'tpl-fept-field-execution',
      stageAction: 'trigger_payout',
      defaultRole: 'field_worker',
    })

    const inherited = orgWorkflowActorService.resolveActor({
      orgTenantId: payoutOrg.orgTenantId,
      workflowType: 'field_execution_fept',
      stageAction: 'trigger_payout',
    })
    expect(inherited.mode).toBe('main_person')
    expect(inherited.mainRole).toBe('finance')
    expect(inherited.userId).toBe(payoutOrg.ownerUserId)
    expect(inherited.userId).not.toBe(workerUserId)

    orgWorkflowActorService.upsertDefault({
      orgTenantId: payoutOrg.orgTenantId,
      workflowType: 'field_execution_fept',
      stageAction: 'trigger_payout',
      defaultUserId: workerUserId,
      defaultRole: 'field_worker',
    })
    const named = orgWorkflowActorService.resolveActor({
      orgTenantId: payoutOrg.orgTenantId,
      workflowType: 'field_execution_fept',
      stageAction: 'trigger_payout',
    })
    expect(named.mode).toBe('configured_user')
    expect(named.userId).toBe(workerUserId)
  })

  test('finance main person covers money stages across request families', () => {
    const financeOrg = seedOrganization({ name: 'Finance main person Ltd' })
    const financeUserId = `finance-${Date.now()}`
    addMember({ orgTenantId: financeOrg.orgTenantId, organizationId: financeOrg.organizationId, userId: financeUserId, role: 'finance_manager' })
    orgWorkflowActorService.savePolicy(financeOrg.orgTenantId, {
      mainPeople: { finance: { type: 'user', value: financeUserId } },
    })

    const stages: Array<{ workflowType: string; stageAction: string }> = [
      { workflowType: 'internal_requisitions', stageAction: 'finance_approve_requisition' },
      { workflowType: 'field_execution_fept', stageAction: 'trigger_payout' },
      { workflowType: 'accounts_receivable', stageAction: 'record_payment' },
      { workflowType: 'accounts_payable', stageAction: 'acknowledge_remittance' },
    ]
    for (const stage of stages) {
      const actor = orgWorkflowActorService.resolveActor({ orgTenantId: financeOrg.orgTenantId, ...stage })
      expect(actor.mode).toBe('main_person')
      expect(actor.mainRole).toBe('finance')
      expect(actor.userId).toBe(financeUserId)
    }
  })

  test('staff request aliases resolve through the hr_requests setup', () => {
    const requestOrg = seedOrganization({ name: 'Request aliases Ltd' })
    const approverUserId = `approver-${Date.now()}`
    addMember({ orgTenantId: requestOrg.orgTenantId, organizationId: requestOrg.organizationId, userId: approverUserId, role: 'manager' })

    orgWorkflowActorService.upsertDefault({
      orgTenantId: requestOrg.orgTenantId,
      workflowType: 'hr_requests',
      stageAction: 'approve_request',
      defaultUserId: approverUserId,
      enabled: true,
    })

    const generalActor = orgWorkflowActorService.resolveActor({
      orgTenantId: requestOrg.orgTenantId,
      workflowType: 'general',
      stageAction: 'approve_request',
    })
    expect(generalActor.mode).toBe('configured_user')
    expect(generalActor.userId).toBe(approverUserId)

    orgWorkflowActorService.upsertDefault({
      orgTenantId: requestOrg.orgTenantId,
      workflowType: 'tpl-request-expense',
      stageAction: 'approve_request',
      defaultUserId: approverUserId,
      enabled: true,
    })
    const familyActor = orgWorkflowActorService.resolveActor({
      orgTenantId: requestOrg.orgTenantId,
      workflowType: 'hr_requests',
      stageAction: 'approve_request',
    })
    expect(familyActor.mode).toBe('configured_user')
    expect(familyActor.userId).toBe(approverUserId)
  })

  test('main people come from the setup answers for the chosen use case', () => {
    expect(mainPeopleForAnswers({ kinds: ['office'], modules: ['purchases'] })).toEqual({
      approver: 'owner',
      finance: 'owner',
    })
    expect(
      mainPeopleForAnswers({ kinds: ['field'], modules: ['people_payroll'], approvalPresetId: 'finance_team' }),
    ).toEqual({ approver: 'manager', finance: 'finance_manager', hr: 'manager', operations: 'supervisor' })
    // The director signs once; the finance officer handles the money day to day.
    expect(mainPeopleForAnswers({ kinds: [], modules: ['field_jobs'], approvalPresetId: 'director_signs_once' })).toEqual(
      { approver: 'director', finance: 'finance_manager', operations: 'supervisor' },
    )
  })
})
