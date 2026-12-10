/**
 * SGK web3 field run with two people.
 *
 * The office member opens the job and is the person who signs off.
 * The field worker is the assigned actor: the job card lands in that wallet,
 * and before / after / receipt evidence is captured as that worker.
 * Issuance and EcoCash are stubbed the same way as the FEPT engine test.
 */

import 'reflect-metadata'
import { randomUUID } from 'crypto'
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals'

import { ORG_WORKFLOW_ACTOR_VC_TYPE } from '../src/config/credentials/OrgWorkflowActorVC'
import { PLATFORM_IDENTITY_VC_TYPE } from '../src/config/credentials/PlatformIdentityVC'
import { DatabaseManager } from '../src/persistence/DatabaseManager'
import { orgWorkflowActorCredentialService } from '../src/services/OrgWorkflowActorCredentialService'
import { orgWorkflowActorService } from '../src/services/OrgWorkflowActorService'
import { resolveAcceptedProofVcTypes } from '../src/services/ProofVcPolicyService'
import { ReconciliationService } from '../src/services/ReconciliationService'
import { workflowService } from '../src/services/WorkflowService'
import { ActionRegistry } from '../src/services/workflow/ActionRegistry'
import { ensureExecutableWorkflow } from '../src/services/workflow/materialize'
import { credentialIssuanceService } from '../src/services/CredentialIssuanceService'
import { orgSetupProfileService } from '../src/services/OrgSetupProfileService'
import { OrganizationService } from '../src/services/OrganizationService'
import { container } from 'tsyringe'

import {
  addMember,
  addPaymentService,
  addRole,
  configureFeptTemplate,
  configurePaymentCollectionTemplate,
  initTestDatabases,
  seedOrganization,
  type TestDatabases,
} from './utils/orgReadinessFixture'

const issued: Array<{ type: string; recipientStage?: string; claims: Record<string, unknown> }> = []
const previousIssue = ActionRegistry.get('credential.issue')
const previousNotify = ActionRegistry.get('external.send_notification')
const previousEcoCash = ActionRegistry.get('external.ecocash_payment')
const previousTrust = ActionRegistry.get('trust.update_score')

let databases: TestDatabases

beforeAll(() => {
  databases = initTestDatabases('credo-sgk-two-player-')
  jest.spyOn(orgWorkflowActorCredentialService, 'ensureActorCredentialInBackground').mockImplementation(() => undefined)
  const resolve = container.resolve.bind(container)
  jest
    .spyOn(container, 'resolve')
    .mockImplementation((token) =>
      token === OrganizationService ? { lookupUserByPhone: () => ({ inTeam: false }) } : resolve(token),
    )
  jest.spyOn(credentialIssuanceService, 'createOffer').mockImplementation(async (input) => ({
    offerId: `assignment-${randomUUID()}`,
    preAuthorizedCode: '',
    credential_offer_uri: 'https://issuer.example/assignment',
    credential_offer_deeplink: `https://issuer.example/assignment/${randomUUID()}`,
    expiresAt: '',
    credentialType: ['VerifiableCredential', input.credentialType],
  }))
  orgWorkflowActorCredentialService.setOfferFactory(async () => ({
    offerId: `offer-${randomUUID()}`,
    offerUri: 'openid-credential-offer://?credential_offer_uri=https://issuer.example/offer/actor',
  }))
  ActionRegistry.register('credential.issue', async (context, config = {}) => {
    const claims: Record<string, unknown> = {}
    const resolveRef = (ref: unknown): unknown => {
      if (Array.isArray(ref)) return ref.map((entry) => resolveRef(entry))
      if (typeof ref !== 'string') return ref
      if (ref === 'runId') return context.runId
      if (ref.startsWith('input.') || ref.startsWith('state.')) {
        const [root, ...rest] = ref.split('.')
        let value: any = root === 'input' ? context.input : context.state
        for (const part of rest) value = value?.[part]
        return value
      }
      return ref
    }
    for (const [key, ref] of Object.entries(config.mapping || {})) claims[key] = resolveRef(ref)
    issued.push({ type: config.type, recipientStage: config.recipientStage, claims })
    context.state.issuedCredentials = {
      ...(context.state.issuedCredentials || {}),
      [config.type]: { offerId: `offer-${config.type}`, recipientStage: config.recipientStage },
    }
  })
  ActionRegistry.register('external.send_notification', async (context) => {
    context.state.notified = true
  })
  ActionRegistry.register('external.ecocash_payment', async (context) => {
    context.state.payment = { status: 'completed', providerRef: `ecocash-${context.runId}` }
  })
  ActionRegistry.register('trust.update_score', async () => undefined)
})

afterAll(() => {
  jest.restoreAllMocks()
  if (previousIssue) ActionRegistry.register('credential.issue', previousIssue)
  if (previousNotify) ActionRegistry.register('external.send_notification', previousNotify)
  if (previousEcoCash) ActionRegistry.register('external.ecocash_payment', previousEcoCash)
  if (previousTrust) ActionRegistry.register('trust.update_score', previousTrust)
  databases.cleanup()
})

function runState(runId: string): Record<string, any> {
  const row = DatabaseManager.getDatabase()
    .prepare(`SELECT status, output FROM workflow_runs WHERE id = ?`)
    .get(runId) as { status: string; output: string | null }
  return { status: row.status, ...(row.output ? JSON.parse(row.output) : {}) }
}

/** Head out, arrive, then the site check and the safety check. Photos come after that. */
async function clearThroughSafety(runId: string, workerUserId: string) {
  await proveArrival(runId, workerUserId)
  await workflowService.resumeWorkflow(runId, {
    actedByUserId: workerUserId,
    siteInspection: { outcome: 'passed', accessConfirmed: true, findings: 'Site clear' },
  })
  await workflowService.resumeWorkflow(runId, {
    actedByUserId: workerUserId,
    riskAssessment: { hazards: [], controls: '', ppeConfirmed: true, safeToProceed: true },
  })
}

async function proveArrival(runId: string, workerUserId: string) {
  await workflowService.resumeWorkflow(runId, {
    actedByUserId: workerUserId,
    arrival: { gps: { lat: -17.82, lng: 31.05 } },
  })
}

describe('SGK web3 — office member and field worker', () => {
  test('the office opens the job, the worker executes it, and the worker closes it with their staff card', async () => {
    issued.length = 0
    const org = seedOrganization({ name: 'SGK Construction' })
    orgSetupProfileService.save(org.orgTenantId, {
      operatingModel: 'internal',
      kinds: ['field'],
      modules: ['field_jobs', 'collections'],
      expectedRevision: 0,
    })
    addRole(org.organizationId, 'Field Worker')
    addRole(org.organizationId, 'Dispatcher')

    const workerUserId = `farai-${randomUUID()}`
    const officeUserId = `office-${randomUUID()}`
    addMember({
      orgTenantId: org.orgTenantId,
      organizationId: org.organizationId,
      userId: workerUserId,
      role: 'field_worker',
    })
    addMember({
      orgTenantId: org.orgTenantId,
      organizationId: org.organizationId,
      userId: officeUserId,
      role: 'dispatcher',
    })
    addPaymentService(org.orgTenantId, 'EcoCash')
    // Payouts are configured, so a finance actor must exist before the org can run field jobs.
    addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, role: 'finance_manager' })

    orgWorkflowActorService.upsertDefault({
      orgTenantId: org.orgTenantId,
      workflowType: 'field_execution_fept',
      stageAction: 'assign_field_worker',
      defaultUserId: workerUserId,
    })
    orgWorkflowActorService.upsertDefault({
      orgTenantId: org.orgTenantId,
      workflowType: 'field_execution_fept',
      stageAction: 'acknowledge_execution',
      defaultUserId: officeUserId,
    })

    const worker = orgWorkflowActorService.resolveActor({
      orgTenantId: org.orgTenantId,
      workflowType: 'field_execution_fept',
      stageAction: 'assign_field_worker',
    })
    const office = orgWorkflowActorService.resolveActor({
      orgTenantId: org.orgTenantId,
      workflowType: 'field_execution_fept',
      stageAction: 'acknowledge_execution',
    })
    expect(worker.mode).toBe('configured_user')
    expect(worker.userId).toBe(workerUserId)
    // The close is the worker's on the job: no office person, owner or admin is named for it.
    expect(office.mode).toBe('unassigned')
    expect(office.userId).toBeUndefined()

    const accepted = resolveAcceptedProofVcTypes(org.orgTenantId, 'field_assignment')
    expect(accepted).toContain(PLATFORM_IDENTITY_VC_TYPE)
    expect(accepted).toContain(ORG_WORKFLOW_ACTOR_VC_TYPE)

    const fept = configureFeptTemplate(org.orgTenantId, { paymentModes: ['ecocash'] })
    configurePaymentCollectionTemplate(org.orgTenantId)
    const workflow = ensureExecutableWorkflow(org.orgTenantId, fept.id)
    if (!workflow) throw new Error('FEPT workflow could not be materialized')

    const reference = 'PO-SGK-441'
    // Office member creates the job and names themselves as the closer.
    // The worker is not passed in; assignment comes from the stage actor.
    const start = await workflowService.executeWorkflow(
      workflow.id,
      {
        reference,
        poNumber: reference,
        requestId: 'JOB-441',
        requesterId: officeUserId,
        receiverId: officeUserId,
        dispatcherId: officeUserId,
        amount: 180,
        // The worker is a subcontractor paid 60 after sign-off; the client is invoiced 180.
        payoutAmount: 60,
        currency: 'USD',
        customerMsisdn: '263771000441',
        clientName: 'Eton block B',
        location: 'Block B',
        description: 'Window leak',
      },
      org.orgTenantId,
    )

    if (start.status === 'failed') throw new Error(start.error)
    let state = runState(start.runId)
    expect(state.status).toBe('paused')
    expect(state.pauseReason).toBe('await_arrival')
    expect(state.assignment?.assigneeId).toBe(workerUserId)
    expect(state.assignment?.dispatcherId).toBe(officeUserId)
    expect(state.assignment?.assigneeId).not.toBe(org.ownerUserId)

    const offers = DatabaseManager.getDatabase()
      .prepare(
        `SELECT tenant_id AS tenantId FROM wallet_pending_offers
         WHERE source_type = 'workflow_stage_action' AND workflow_run_id = ? AND resolved_at IS NULL`,
      )
      .all(start.runId) as Array<{ tenantId: string }>
    expect(offers.map((row) => row.tenantId)).toEqual([`wallet-${workerUserId}`])

    const jobCard = issued.find((vc) => vc.type === 'JobAssignmentVC')
    expect(jobCard?.recipientStage).toBe('assign_field_worker')
    expect((jobCard?.claims.assignment as { assigneeId?: string })?.assigneeId).toBe(workerUserId)

    // Head out, arrive, then the site check and the safety check, before any photos.
    await clearThroughSafety(start.runId, workerUserId)

    // Then the three evidence checkpoints. Resume payloads do not restate the assignee.
    await workflowService.resumeWorkflow(start.runId, {
      actedByUserId: workerUserId,
      evidenceHash: 'before-441',
      phase: 'before',
      photoUri: 'before.jpg',
      gps: '-17.82,31.05',
    })
    // The job starts by itself once the checks and the before photos are in: no start click.
    expect(runState(start.runId).workflowStage).toBe('IN_PROGRESS')
    // Materials bought for the job come before the work: receipts sit between the before and after photos.
    await workflowService.resumeWorkflow(start.runId, {
      actedByUserId: workerUserId,
      evidenceHash: 'receipt-441',
      phase: 'receipt',
      photoUri: 'receipt.jpg',
      notes: 'sealant',
    })
    await workflowService.resumeWorkflow(start.runId, {
      actedByUserId: workerUserId,
      evidenceHash: 'after-441',
      phase: 'after',
      photoUri: 'after.jpg',
      gps: '-17.82,31.05',
    })
    // The review does not hold the job. The worker on the job closes it.
    expect(runState(start.runId).pauseReason).toBe('await_acknowledgement')
    expect(runState(start.runId).checkpoints?.completion_review?.status).toBe('waived')

    // The worker got the card to close the job; the office member and the owner did not.
    const signoffCards = DatabaseManager.getDatabase()
      .prepare(
        `SELECT tenant_id AS tenantId, metadata FROM wallet_pending_offers
         WHERE source_type = 'workflow_stage_action' AND workflow_run_id = ? AND resolved_at IS NULL
           AND json_extract(metadata, '$.stageAction') = 'acknowledge_execution'`,
      )
      .all(start.runId) as Array<{ tenantId: string; metadata: string }>
    expect(signoffCards.map((row) => row.tenantId)).toEqual([`wallet-${workerUserId}`])

    // Closing without a staff card is refused; the plain resume path cannot complete it.
    const noProof = await workflowService.resumeWorkflow(start.runId, { actedByUserId: workerUserId })
    expect(noProof.status).toBe('failed')
    expect(noProof.error).toMatch(/staff card/)
    DatabaseManager.getDatabase()
      .prepare(`UPDATE workflow_runs SET status = 'paused', error = NULL WHERE id = ?`)
      .run(start.runId)

    // Sign-off with the server-verified proof → ExecutionAckVC → wait for the payout person.
    const signedOff = await workflowService.resumeWorkflow(start.runId, {
      actedByUserId: workerUserId,
      acknowledgementPresentation: {
        id: 'vp-ack-441',
        type: 'OpenID4VP',
        holderDid: 'did:key:office',
        verifiedBy: 'server',
      },
    })
    expect(signedOff.status).toBe('running')
    // The attendance report comes after sign-off, and only for a store order; this order has none.
    expect(runState(start.runId).attendanceReport).toMatchObject({ waived: true })
    state = runState(start.runId)
    expect(state.pauseReason).toBe('await_payout_release')
    expect(state.ack?.isVerifiable).toBe(true)
    expect(state.payment).toBeUndefined()
    const payoutCards = DatabaseManager.getDatabase()
      .prepare(
        `SELECT metadata FROM wallet_pending_offers
         WHERE source_type = 'workflow_stage_action' AND source_id = ? AND resolved_at IS NULL`,
      )
      .all(`${start.runId}:payout`) as Array<{ metadata: string }>
    expect(payoutCards).toHaveLength(1)
    expect(JSON.parse(payoutCards[0].metadata).stageAction).toBe('trigger_payout')

    // Payout release with the payout person's proof → payment → receipt → reconcile.
    const finished = await workflowService.resumeWorkflow(start.runId, {
      actedByUserId: org.ownerUserId,
      releasePresentation: {
        id: 'vp-payout-441',
        type: 'OpenID4VP',
        holderDid: 'did:key:finance',
        verifiedBy: 'server',
      },
    })

    expect(finished.status).toBe('completed')
    state = runState(start.runId)
    expect(state.payment?.isVerifiable).toBe(true)
    expect(state.payment?.releasedBy).toBe(org.ownerUserId)
    expect(state.evidenceBefore?.capturedBy).toBe(workerUserId)
    expect(state.evidenceAfter?.capturedBy).toBe(workerUserId)
    expect(state.evidenceReceipt?.capturedBy).toBe(workerUserId)
    expect(state.ack?.receiverId).toBe(workerUserId)
    expect(state.ack?.status).toBe('acknowledged')
    expect(state.workflowStage).toBe('RECONCILED')

    const ack = issued.find((vc) => vc.type === 'ExecutionAckVC')
    expect(ack?.recipientStage).toBe('acknowledge_execution')
    expect(ack?.claims.receiverId).toBe(workerUserId)
    expect(ack?.claims.evidenceRefs).toEqual(['before-441', 'after-441', 'receipt-441'])
    // The client's invoice and receipt come from the pay link, not from staff records.
    expect(issued.map((vc) => vc.type)).toEqual(['JobAssignmentVC', 'SiteInspectionVC', 'ReceiptVC', 'ExecutionAckVC'])

    const events = new ReconciliationService().getEvents(reference).map((event) => event.eventType)
    expect(events).toEqual(
      expect.arrayContaining([
        'AGENT_ASSIGNED',
        'JOB_STARTED',
        'WORK_EVIDENCE_BEFORE',
        'WORK_EVIDENCE_AFTER',
        'EXECUTION_ACKNOWLEDGED',
        'JOB_CLOSED',
      ]),
    )
  })

  test('owner is not the assignee, and the job can move to another available worker without changing stage', async () => {
    const org = seedOrganization({ name: 'SGK Availability' })
    orgSetupProfileService.save(org.orgTenantId, {
      operatingModel: 'internal',
      kinds: ['field'],
      modules: ['field_jobs'],
      expectedRevision: 0,
    })
    addRole(org.organizationId, 'Field Worker')
    const firstWorker = `worker-a-${randomUUID()}`
    const reliefWorker = `worker-b-${randomUUID()}`
    addMember({
      orgTenantId: org.orgTenantId,
      organizationId: org.organizationId,
      userId: firstWorker,
      role: 'field_worker',
    })
    addMember({
      orgTenantId: org.orgTenantId,
      organizationId: org.organizationId,
      userId: reliefWorker,
      role: 'field_worker',
    })
    orgWorkflowActorService.upsertDefault({
      orgTenantId: org.orgTenantId,
      workflowType: 'field_execution_fept',
      stageAction: 'assign_field_worker',
      defaultUserId: firstWorker,
    })
    const fept = configureFeptTemplate(org.orgTenantId)
    const workflow = ensureExecutableWorkflow(org.orgTenantId, fept.id)!

    const start = await workflowService.executeWorkflow(
      workflow.id,
      {
        reference: 'PO-SGK-442',
        requestId: 'JOB-442',
        requesterId: org.ownerUserId,
        assigneeId: 'owner',
        amount: 40,
      },
      org.orgTenantId,
    )

    let state = runState(start.runId)
    expect(state.assignment?.assigneeId).toBe(firstWorker)
    expect(state.assignment?.assigneeId).not.toBe(org.ownerUserId)

    // The worker can be changed at the first step, before anyone heads out.
    expect(state.pauseReason).toBe('await_arrival')
    const early = await workflowService.reassignRun(start.runId, reliefWorker, org.ownerUserId)
    expect(early.pauseReason).toBe('await_arrival')
    expect(runState(start.runId).assignment?.assigneeId).toBe(reliefWorker)
    const back = await workflowService.reassignRun(start.runId, firstWorker, org.ownerUserId)
    expect(back.assigneeId).toBe(firstWorker)

    await clearThroughSafety(start.runId, firstWorker)
    state = runState(start.runId)
    expect(state.pauseReason).toBe('await_evidence_before')
    const stepBefore = DatabaseManager.getDatabase()
      .prepare(`SELECT current_step AS currentStep, status FROM workflow_runs WHERE id = ?`)
      .get(start.runId) as { currentStep: number; status: string }

    const moved = await workflowService.reassignRun(start.runId, reliefWorker, org.ownerUserId)
    expect(moved.assigneeId).toBe(reliefWorker)
    expect(moved.pauseReason).toBe('await_evidence_before')

    state = runState(start.runId)
    expect(state.status).toBe('paused')
    expect(state.pauseReason).toBe('await_evidence_before')
    expect(state.assignment?.assigneeId).toBe(reliefWorker)
    expect(state.assignment?.reassignedFrom).toBe(firstWorker)
    const stepAfter = DatabaseManager.getDatabase()
      .prepare(`SELECT current_step AS currentStep, status FROM workflow_runs WHERE id = ?`)
      .get(start.runId) as { currentStep: number; status: string }
    expect(stepAfter.status).toBe('paused')
    expect(stepAfter.currentStep).toBe(stepBefore.currentStep)

    const offers = DatabaseManager.getDatabase()
      .prepare(
        `SELECT tenant_id AS tenantId FROM wallet_pending_offers
         WHERE source_type = 'workflow_stage_action' AND source_id = ? AND resolved_at IS NULL`,
      )
      .all(start.runId) as Array<{ tenantId: string }>
    expect(offers.map((row) => row.tenantId)).toEqual([`wallet-${reliefWorker}`])

    await workflowService.resumeWorkflow(start.runId, {
      evidenceHash: 'before-442',
      phase: 'before',
      photoUri: 'before.jpg',
      gps: '-17.82,31.05',
    })
    state = runState(start.runId)
    expect(state.evidenceBefore?.capturedBy).toBe(reliefWorker)
    // The relief worker's before photos start the job; the next pause is the receipts.
    expect(state.workflowStage).toBe('IN_PROGRESS')
    expect(state.pauseReason).toBe('await_evidence_receipt')
  })
})
