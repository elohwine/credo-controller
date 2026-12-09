/**
 * Which steps need a fresh staff-card share (step assurance), and that a share is bound to the
 * record and amount it was started for.
 */

import 'reflect-metadata'
import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals'
import { randomUUID } from 'crypto'

import { JOB_ASSIGNMENT_VC_TYPE } from '../src/config/credentials/JobAssignmentVC'
import { RequestController } from '../src/controllers/platform/RequestController'
import { DatabaseManager } from '../src/persistence/DatabaseManager'
import { evaluateJobAssignmentProof } from '../src/services/ActorCredentialProofService'
import { orgWorkflowActorCredentialService } from '../src/services/OrgWorkflowActorCredentialService'
import { platformRequestService } from '../src/services/PlatformRequestService'
import { getOrCreateOrgProofVcPolicy, updateOrgProofVcPolicy } from '../src/services/ProofVcPolicyService'
import { stageProofService } from '../src/services/ssi/StageProofService'
import { parseStepAssurance, resolveStepAssurance, stepAssuranceSteps } from '../src/services/stepAssurance'

import { addMember, initTestDatabases, seedOrganization, type TestDatabases } from './utils/orgReadinessFixture'

let databases: TestDatabases

beforeAll(() => {
  databases = initTestDatabases('credo-step-assurance-')
  orgWorkflowActorCredentialService.setOfferFactory(async () => ({
    offerId: `actor-${randomUUID()}`,
    offerUri: 'openid-credential-offer://?credential_offer_uri=https://issuer.example/offer/actor',
  }))
})

afterAll(() => databases.cleanup())
afterEach(() => jest.restoreAllMocks())

describe('job assignment proof for field close', () => {
  const resultFor = (jobId: string, workflowRunId: string, assigneeId: string) => ({
    presentation: {
      verifiableCredential: [
        {
          type: ['VerifiableCredential', 'JobAssignmentVC'],
          credentialSubject: {
            jobId,
            workflowRunId,
            assignment: { assigneeId },
          },
        },
      ],
    },
  })

  test('accepts the current worker assignment for the exact run only', () => {
    expect(
      evaluateJobAssignmentProof(resultFor('run-1', 'run-1', 'worker-1'), {
        workflowRunId: 'run-1',
        assigneeUserId: 'worker-1',
      }),
    ).toMatchObject({ present: true, valid: true, userId: 'worker-1' })
    expect(
      evaluateJobAssignmentProof(resultFor('run-2', 'run-2', 'worker-1'), {
        workflowRunId: 'run-1',
        assigneeUserId: 'worker-1',
      }),
    ).toMatchObject({ present: true, valid: false })
    expect(
      evaluateJobAssignmentProof(resultFor('run-1', 'run-1', 'worker-2'), {
        workflowRunId: 'run-1',
        assigneeUserId: 'worker-1',
      }),
    ).toMatchObject({ present: true, valid: false })
  })

  test('requests PEX first and scopes a JobAssignmentVC to the exact run', async () => {
    const org = purchaseOrg('Assignment PEX Ltd')
    const requests: any[] = []
    jest.spyOn(stageProofService, 'getOrCreateDidForAgent').mockResolvedValue({
      did: 'did:key:verifier',
      didUrl: 'did:key:verifier#key-1',
    })
    jest.spyOn(stageProofService, 'getOrCreateVerifierForAgent').mockResolvedValue({
      verifierId: 'verifier-1',
      signerDidUrl: 'did:key:verifier#key-1',
    })
    const createAuthorizationRequest = jest.fn(async (options: any) => {
      requests.push(options)
      return {
        authorizationRequest: 'https://verifier.example/authorize?request_uri=request-1',
        verificationSession: { id: 'request-1' },
      }
    })

    const result = await stageProofService.createStageProofRequest({
      verifierAgent: { openid4vc: { verifier: { createAuthorizationRequest } } } as any,
      orgTenantId: org.orgTenantId,
      actionKey: 'field_ack',
      reference: 'run-1',
      idPrefix: 'job-signoff',
      descriptorName: 'Your staff card',
      purpose: 'Confirm you are the worker on this job.',
      workflowType: 'field_execution_fept',
    })

    expect(result.queryLanguage).toBe('pex')
    expect(createAuthorizationRequest).toHaveBeenCalledTimes(2)
    expect(requests[0].presentationExchange).toBeDefined()
    const fields =
      requests[0].presentationExchange.definition.input_descriptors[0].constraints.fields
    expect(fields[0].filter.contains.enum).toContain(JOB_ASSIGNMENT_VC_TYPE)
    expect(fields[1]).toMatchObject({
      optional: true,
      filter: { const: 'run-1' },
    })
  })
})

function purchaseOrg(name: string) {
  const org = seedOrganization({ name })
  const clerk = `user-${randomUUID()}`
  addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, role: 'member', userId: clerk })
  return { ...org, clerk }
}

function raisePurchase(orgTenantId: string, requesterUserId: string, amount: number) {
  const created = platformRequestService.create({
    tenantId: orgTenantId,
    subjectRef: requesterUserId,
    requestType: 'procurement.requisition',
    title: 'Laptop bag',
    amount,
    currency: 'USD',
    targetModule: 'finance',
    context: { supplierRef: 'bags' },
    items: [{ description: 'Laptop bag', quantity: 1, unitPrice: amount }],
  }) as { id: string }
  platformRequestService.submit(created.id, orgTenantId, requesterUserId)
  return created.id
}

function decisionOf(orgTenantId: string, userId: string, requestId: string): any {
  const listed: any = platformRequestService.list(orgTenantId, userId)
  const items: any[] = Array.isArray(listed) ? listed : listed?.items || listed?.data || []
  return items.find((item) => item.id === requestId)?.decision
}

function asUser(tenantId: string, userId: string, orgRole = 'owner') {
  return { user: { tenantId, sub: userId, id: userId, orgRole }, headers: {}, agent: {} } as any
}

describe('step assurance policy', () => {
  test('defaults: approvals offer the card, job sign-off and payout always need it', () => {
    const policy = parseStepAssurance({})
    expect(policy.cardRequiredAbove).toBeNull()
    expect(resolveStepAssurance(policy, 'requisition_approval', 5000).mode).toBe('card_optional')
    expect(resolveStepAssurance(policy, 'field_ack').mode).toBe('card_required')
    expect(resolveStepAssurance(policy, 'field_payout').mode).toBe('card_required')
    expect(resolveStepAssurance(policy, 'hr_onboarding').mode).toBe('session')
    expect(resolveStepAssurance(policy, undefined).mode).toBe('session')
    expect(stepAssuranceSteps(policy).find((step) => step.actionKey === 'field_ack')?.locked).toBe(true)
  })

  test('a limit makes card-optional steps need the card above it; unknown or locked keys cannot be changed', () => {
    const policy = parseStepAssurance({
      cardRequiredAbove: 100,
      steps: { requisition_approval: 'card_optional', field_ack: 'session', bogus: 'session' },
    })
    expect(policy.steps).toEqual({ requisition_approval: 'card_optional' })
    expect(resolveStepAssurance(policy, 'requisition_approval', 100).mode).toBe('card_optional')
    expect(resolveStepAssurance(policy, 'requisition_approval', 120)).toEqual({ mode: 'card_required', reason: 'over_limit' })
    expect(resolveStepAssurance(policy, 'field_ack').mode).toBe('card_required')
    expect(resolveStepAssurance(parseStepAssurance({ steps: { requisition_approval: 'session' } }), 'requisition_approval', 9999).mode).toBe('session')
  })

  test('the setting is saved with the proof policy', () => {
    const org = seedOrganization({ name: 'Assurance Save Ltd' })
    expect(getOrCreateOrgProofVcPolicy(org.orgTenantId).stepAssurance).toEqual({ cardRequiredAbove: null, steps: {} })
    updateOrgProofVcPolicy(org.orgTenantId, { stepAssurance: { cardRequiredAbove: 100, steps: { requisition_approval: 'card_required' } } })
    expect(getOrCreateOrgProofVcPolicy(org.orgTenantId).stepAssurance).toEqual({
      cardRequiredAbove: 100,
      steps: { requisition_approval: 'card_required' },
    })
  })
})

describe('enforcing the card on request approvals', () => {
  test('over the limit, plain approve is refused and only the staff card approves', async () => {
    const org = purchaseOrg('Card Limit Ltd')
    updateOrgProofVcPolicy(org.orgTenantId, { stepAssurance: { cardRequiredAbove: 100, steps: {} } })
    const small = raisePurchase(org.orgTenantId, org.clerk, 80)
    const large = raisePurchase(org.orgTenantId, org.clerk, 120)

    expect(decisionOf(org.orgTenantId, org.ownerUserId, small)).toMatchObject({ staffCard: true, cardRequired: false })
    expect(decisionOf(org.orgTenantId, org.ownerUserId, large)).toMatchObject({ staffCard: true, cardRequired: true })

    expect(platformRequestService.decideBySubject(small, org.orgTenantId, org.ownerUserId, 'approve')).toMatchObject({
      status: 'approved',
    })
    expect(() => platformRequestService.decideBySubject(large, org.orgTenantId, org.ownerUserId, 'approve')).toThrow(
      expect.objectContaining({ status: 403 }) as any,
    )
    const declined = raisePurchase(org.orgTenantId, org.clerk, 300)
    expect(
      platformRequestService.decideBySubject(declined, org.orgTenantId, org.ownerUserId, 'reject', 'Not in budget'),
    ).toMatchObject({ status: 'rejected' })

    jest.spyOn(stageProofService, 'verifyStageProof').mockImplementation(async (params) => ({
      requestId: params.requestId,
      holderDid: 'did:key:approver',
      presentedTypes: ['OrgMembershipVC'],
      actorProof: { present: true, valid: true } as any,
      verifiedAt: new Date().toISOString(),
    }))
    const approved = await new RequestController().staffCardComplete(asUser(org.orgTenantId, org.ownerUserId), large, {
      toStatus: 'approved',
      requestId: `proof-${randomUUID()}`,
    })
    expect(approved.status).toBe('approved')
  })

  test('session mode hides the card; a forged staffCard payload is not stored', () => {
    const org = purchaseOrg('Card Session Ltd')
    updateOrgProofVcPolicy(org.orgTenantId, { stepAssurance: { cardRequiredAbove: null, steps: { requisition_approval: 'session' } } })
    const requestId = raisePurchase(org.orgTenantId, org.clerk, 500)
    expect(decisionOf(org.orgTenantId, org.ownerUserId, requestId)).toMatchObject({ staffCard: false, cardRequired: false })

    platformRequestService.transitionBySubject(requestId, org.orgTenantId, org.ownerUserId, 'approved', {
      staffCard: { requestId: 'forged', actorCredential: true },
    })
    const event = DatabaseManager.getDatabase()
      .prepare(`SELECT payload_json FROM request_events WHERE request_id = ? AND to_status = 'approved' ORDER BY rowid DESC LIMIT 1`)
      .get(requestId) as { payload_json?: string }
    expect(JSON.parse(event?.payload_json || '{}').staffCard).toBeUndefined()
  })
})

describe('a share is bound to its record and amount', () => {
  function bind(sessionId: string, reference: string, amount: string) {
    DatabaseManager.getDatabase()
      .prepare(
        `INSERT INTO stage_proof_bindings (session_id, org_tenant_id, action_key, reference, amount, currency, created_at)
         VALUES (?, NULL, 'requisition_approval', ?, ?, 'USD', ?)`,
      )
      .run(sessionId, reference, amount, new Date().toISOString())
  }
  const check = (sessionId: string, reference: string, actionKey = 'requisition_approval') =>
    (stageProofService as any).assertStoredBinding(sessionId, actionKey, reference, 'approve_requisition')

  test('a share started for one request cannot finish another, or after the amount changed', () => {
    const org = purchaseOrg('Share Binding Ltd')
    const first = raisePurchase(org.orgTenantId, org.clerk, 120)
    const second = raisePurchase(org.orgTenantId, org.clerk, 120)
    bind('share-a', first, '120')

    expect(() => check('share-a', first)).not.toThrow()
    expect(() => check('share-a', second)).toThrow('This share was started for a different record.')
    expect(() => check('share-a', first, 'payment_record')).toThrow('This share was for a different step.')

    DatabaseManager.getDatabase().prepare(`UPDATE requests SET amount = 900 WHERE id = ?`).run(first)
    expect(() => check('share-a', first)).toThrow(expect.objectContaining({ status: 409 }) as any)
    // A share with no stored binding (started before this check existed) is judged by its signed data alone.
    expect(() => check('unknown-share', first)).not.toThrow()
  })

  test('a protocol fallback must be bound to the same organization, action and record', () => {
    const org = purchaseOrg('Fallback Binding Ltd')
    const reference = raisePurchase(org.orgTenantId, org.clerk, 80)
    const db = DatabaseManager.getDatabase()
    const bindRequest = (sessionId: string, tenantId: string, actionKey: string, boundReference: string) =>
      db
        .prepare(
          `INSERT INTO stage_proof_bindings (session_id, org_tenant_id, action_key, reference, amount, currency, created_at)
           VALUES (?, ?, ?, ?, '80', 'USD', ?)`,
        )
        .run(sessionId, tenantId, actionKey, boundReference, new Date().toISOString())

    bindRequest('pex-request', org.orgTenantId, 'field_ack', reference)
    bindRequest('dcql-request', org.orgTenantId, 'field_ack', reference)
    bindRequest('other-org-request', 'other-org', 'field_ack', reference)
    bindRequest('other-action-request', org.orgTenantId, 'field_payout', reference)

    expect(() => stageProofService.assertSameStageProofBinding('pex-request', 'dcql-request')).not.toThrow()
    expect(() => stageProofService.assertSameStageProofBinding('pex-request', 'other-org-request')).toThrow(
      'The fallback proof request is not for the same organization and job.',
    )
    expect(() => stageProofService.assertSameStageProofBinding('pex-request', 'other-action-request')).toThrow(
      'The fallback proof request is not for the same organization and job.',
    )
    expect(() => stageProofService.assertSameStageProofBinding('pex-request', 'missing-request')).toThrow(
      'The fallback proof request is not for the same organization and job.',
    )
  })

  test('the request, amount and currency go into what the wallet signs', () => {
    const org = purchaseOrg('Share Facts Ltd')
    const requestId = raisePurchase(org.orgTenantId, org.clerk, 75)
    expect((stageProofService as any).shareFacts(requestId, 'approve_requisition')).toEqual({
      request: requestId,
      amount: '75',
      currency: 'USD',
    })
  })
})
