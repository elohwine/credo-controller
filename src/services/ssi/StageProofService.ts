/**
 * IdenEx Credentis - Stage Proof Service
 *
 * Verifiable Trust Infrastructure for Africa's Digital Economy
 *
 * One place for the OpenID4VP "prove who you are before you act" step that guards
 * workflow stages (customer sign-off, payout release, requisition approvals).
 *
 *   1. createStageProofRequest  → verifier builds a presentation request for the stage
 *   2. presentFromEmbeddedWallet → the holder wallet that runs on this server answers it
 *   3. verifyStageProof          → verifier reads the verified response and checks scope
 *
 * Job-close requests try PEX first, then an SD-bound DCQL fallback if submission is rejected.
 * Other stages use DCQL for SD-JWT cards and Presentation Exchange for whole VCs.
 *
 * The platform owns workflow state: a verified presentation is evidence that the
 * person holds the credential the organization issued for the stage. Authorization is
 * still decided by the caller (membership, stage actor, run ownership).
 *
 * @module services/ssi/StageProofService
 * @copyright 2024-2026 IdenEx Credentis
 */

import type { RestMultiTenantAgentModules } from '../../cliAgent'
import type { Agent } from '@credo-ts/core'
import type { Request as ExRequest } from 'express'

import { ClaimFormat, DcqlService, DifPresentationExchangeService, W3cCredentialService } from '@credo-ts/core'
import { randomUUID } from 'crypto'
import { container } from 'tsyringe'

import { JOB_ASSIGNMENT_VC_TYPE } from '../../config/credentials/JobAssignmentVC'
import { StatusException } from '../../errors'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { getTenantById } from '../../persistence/TenantRepository'
import { workflowRunRepository } from '../../persistence/WorkflowRunRepository'
import {
  cardCoversStep,
  evaluateJobAssignmentProof,
  evaluateOrgEvidenceProof,
  extractPresentedCredentials,
  hasVerifiedPresentation,
  presentedCredentialTypes,
  presentedHolderDid,
  type ActorCredentialProofEvaluation,
} from '../ActorCredentialProofService'
import { orgWorkflowActorService } from '../OrgWorkflowActorService'
import {
  buildVcTypeArrayFilter,
  resolveAcceptedProofVcTypes,
  stageActionForProofAction,
  workflowTypesForStageAction,
  type ProofVcActionKey,
} from '../ProofVcPolicyService'

import { workEventService } from '../WorkEventService'
import { credentialLifecycleService } from './CredentialLifecycleService'
import { claimNamesOf, holderActivityService } from './HolderActivityService'
import {
  assertProofRequestAllowed,
  missingTransactionBindingError,
  proofPolicyForFlow,
  stageProofModeFor,
  stageProofModeForAvailableCredentials,
} from './proofModeMatrix'
import { defaultVerifierOf, SITE_VERIFIER_PREFIX } from './siteVerifier'
import { withTenantHolder } from './TenantHolder'
import {
  buildStageProofDcqlQuery,
  DCQL_STAFF_CARD_QUERY_ID,
  perItemListsOf,
  purposeLineFromResolvedRequest,
  shareBindingFromResolvedRequest,
  sharePurposeFromBinding,
  splitSdJwtShare,
  transactionDataSigners,
  wantedListItems,
} from './stageProofQuery'

type AnyAgent = Agent<RestMultiTenantAgentModules>

export interface StageProofRequest {
  requestId: string
  presentationRequestUrl: string
  fallbackRequestId?: string
  fallbackPresentationRequestUrl?: string
  verifierDid: string
  acceptedVcTypes: string[]
  /** Query language the request was built with. DCQL is the default; PEX is the fallback. */
  queryLanguage: 'dcql' | 'pex'
  /** Plain line for the share screen, e.g. "Release worker payout · Job FR-1 · 95". */
  purposeLine?: string
}

export {
  buildStageProofDcqlQuery,
  DCQL_STAFF_CARD_QUERY_ID,
  purposeLineFromResolvedRequest,
  sharePurposeFromBinding,
  transactionDataSigners,
} from './stageProofQuery'

/** DCQL credential query id for cards issued before selective disclosure (whole card is shared). */
export const DCQL_LEGACY_CARD_QUERY_ID = 'staff_card_legacy'

/**
 * One record the wallet can answer a DCQL request with.
 * `disclosed` is what the request asked for and the wallet would send; `withheld` stays on the phone.
 */
export interface DcqlWalletCandidate {
  queryId: string
  claimFormat: string
  record: any
  disclosed: Record<string, unknown>
  withheld: Record<string, unknown>
  /** What Credo frames for an SD-JWT share (one-by-one list items keyed by position). */
  presentPayload?: Record<string, unknown>
  /** Credential type names, without `VerifiableCredential`. */
  types: string[]
  orgTenantId: string
}

/** Registered JWT / SD-JWT claims that are never shown as "details" of a card. */
const SD_JWT_ENVELOPE_CLAIMS = new Set([
  'iss',
  'iat',
  'exp',
  'nbf',
  'cnf',
  'vct',
  'status',
  '_sd',
  '_sd_alg',
  'sub',
  'jti',
])

/** Flat SD-JWT claims → the details shown on a card (no issuer/time/key envelope claims). */
function cardDetailsFromSdJwtClaims(claims: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(claims || {})) {
    if (SD_JWT_ENVELOPE_CLAIMS.has(key) || value === undefined) continue
    out[key] = value
  }
  return out
}

function subjectDetailsOf(credential: any): Record<string, unknown> {
  const subjectRaw = Array.isArray(credential?.credentialSubject)
    ? credential.credentialSubject[0]
    : credential?.credentialSubject
  const subject = subjectRaw && typeof subjectRaw === 'object' ? { ...subjectRaw } : {}
  if (subject.claims && typeof subject.claims === 'object') Object.assign(subject, subject.claims)
  delete subject.claims
  return subject
}

export interface StageProofVerification {
  requestId: string
  holderDid: string
  presentedTypes: string[]
  actorProof: ActorCredentialProofEvaluation
  verifiedAt: string
}

export interface EmbeddedPresentationResult {
  vpToken?: string
  idToken?: string
  presentationSubmission?: unknown
  state?: string
}

export function shouldUseUnsignedLocalOid4vpRequest(): boolean {
  const configuredBaseUrl = String(
    process.env.OID4VC_BASE_URL || process.env.PUBLIC_BASE_URL || 'http://localhost:3000',
  ).trim()
  try {
    const parsed = new URL(configuredBaseUrl)
    const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1'
    const allowUnsigned = process.env.OID4VC_ALLOW_UNSIGNED_LOCAL_REQUESTS !== 'false'
    return allowUnsigned && isLoopback && parsed.protocol === 'http:'
  } catch {
    return false
  }
}

function getAuthDidUrl(did: string, didDocument?: any): string {
  const authEntries = didDocument?.authentication
  if (Array.isArray(authEntries) && authEntries.length > 0) {
    const first = authEntries[0]
    if (typeof first === 'string') return first
    if (typeof first === 'object' && typeof first.id === 'string') return first.id
  }
  const firstVm = didDocument?.verificationMethod?.[0]
  if (firstVm?.id && typeof firstVm.id === 'string') return firstVm.id
  return `${did}#key-1`
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    return JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))
  } catch {
    return null
  }
}

/** The proof-request (verifier) module on either the new `openid4vc.verifier` or the older `modules.openId4VcVerifier` shape. */
export function verifierModuleOf(agent: AnyAgent): any {
  const verifierModule = (agent as any)?.openid4vc?.verifier || (agent.modules as any)?.openId4VcVerifier
  if (!verifierModule) {
    throw new StatusException('Proof requests are unavailable for this organization right now', 500)
  }
  return verifierModule
}

export class StageProofService {
  // ── DID / verifier bootstrap ─────────────────────────────────────────────────

  async getOrCreateDidForAgent(agent: AnyAgent): Promise<{ did: string; didUrl: string }> {
    const createdDids = await agent.dids.getCreatedDids({ method: 'key' })
    if (createdDids.length > 0) {
      const did = createdDids[0].did
      const resolved = await agent.dids.resolve(did)
      return { did, didUrl: getAuthDidUrl(did, resolved.didDocument) }
    }
    const result = await agent.dids.create({
      method: 'key',
      options: { createKey: { type: { kty: 'OKP', crv: 'Ed25519' } } },
    })
    const did = result.didState.did
    if (result.didState.state !== 'finished' || !did) {
      throw new StatusException('Unable to create verifier DID', 500)
    }
    return { did, didUrl: getAuthDidUrl(did, result.didState.didDocument) }
  }

  /**
   * The verifier a request is made from. Without `site`, the organisation's own verifier (the one
   * every workflow step uses). With `site`, a separate verifier whose `client_name` the wallet
   * shows as "Who is asking"; its id starts with SITE_VERIFIER_PREFIX so the default never picks it.
   */
  async getOrCreateVerifierForAgent(
    agent: AnyAgent,
    signerDidUrl?: string,
    site?: { verifierId: string; clientName: string },
  ): Promise<{ verifierId: string; signerDidUrl: string }> {
    const verifierModule = verifierModuleOf(agent)
    const existingVerifiers = await verifierModule.getAllVerifiers?.()
    if (site) {
      const named =
        existingVerifiers?.find((verifier: any) => verifier.verifierId === site.verifierId)?.verifierId ||
        (await verifierModule.createVerifier?.({ verifierId: site.verifierId, clientMetadata: { client_name: site.clientName } }))
          ?.verifierId
      if (!named) throw new StatusException('Unable to initialize a verifier for this site', 500)
      return { verifierId: named, signerDidUrl: signerDidUrl || (await this.getOrCreateDidForAgent(agent)).didUrl }
    }
    const verifierId = defaultVerifierOf(existingVerifiers)?.verifierId
    if (verifierId) {
      return { verifierId, signerDidUrl: signerDidUrl || (await this.getOrCreateDidForAgent(agent)).didUrl }
    }
    const createdVerifier = await verifierModule.createVerifier?.({})
    const finalVerifierId = createdVerifier?.verifierId
    if (!finalVerifierId) {
      throw new StatusException('Unable to initialize a verifier for this organization', 500)
    }
    return {
      verifierId: finalVerifierId,
      signerDidUrl: signerDidUrl || (await this.getOrCreateDidForAgent(agent)).didUrl,
    }
  }

  /** The org tenant whose proof policy applies to a request, if the token is an org token. */
  resolvePolicyOrgTenantId(request: ExRequest): string | undefined {
    const tenantId = String((request as any)?.user?.tenantId || '').trim()
    if (!tenantId) return undefined
    return getTenantById(tenantId)?.tenantType === 'ORG' ? tenantId : undefined
  }

  // ── 1. Verifier side: build the request ─────────────────────────────────────

  async createStageProofRequest(params: {
    verifierAgent: AnyAgent
    orgTenantId: string | undefined
    actionKey: ProofVcActionKey
    reference: string
    idPrefix: string
    descriptorName: string
    purpose: string
    /** The flow this step belongs to, when the caller knows it (a request's decision stage). */
    workflowType?: string
    /** Holder whose wallet will answer the request, when the caller is acting for a named person. */
    holderUserId?: string
  }): Promise<StageProofRequest> {
    const signerIdentity = await this.getOrCreateDidForAgent(params.verifierAgent)
    const verifierRegistration = await this.getOrCreateVerifierForAgent(params.verifierAgent, signerIdentity.didUrl)
    const acceptedVcTypes = resolveAcceptedProofVcTypes(
      params.orgTenantId,
      params.actionKey,
      params.workflowType ? [params.workflowType] : [],
    )
    if (params.actionKey === 'field_ack' && !acceptedVcTypes.includes(JOB_ASSIGNMENT_VC_TYPE)) {
      acceptedVcTypes.push(JOB_ASSIGNMENT_VC_TYPE)
    }
    const verifierModule = verifierModuleOf(params.verifierAgent)
    const baseOptions = {
      verifierId: verifierRegistration.verifierId,
      version: 'v1.draft24',
      requestSigner: shouldUseUnsignedLocalOid4vpRequest()
        ? { method: 'none' }
        : { method: 'did', didUrl: verifierRegistration.signerDidUrl },
    }

    // Choose based on the credential this holder actually has, not only the accepted VC type:
    // issuers may have stored the same VC type as either SD-JWT or a whole JWT VC.
    const stageAction = stageActionForProofAction(params.actionKey)
    const flowPolicy = proofPolicyForFlow('workflow_stage')
    const proofMode = await this.stageProofModeForHolder(params.holderUserId, acceptedVcTypes)
    const facts = this.shareFacts(params.reference, stageAction)
    const purposeLine = sharePurposeFromBinding({
      step: stageAction,
      job: facts.job,
      amount: facts.amount && facts.currency ? `${facts.currency} ${facts.amount}` : facts.amount,
    })
    const dcqlQuery =
      proofMode === 'sd_bound'
        ? buildStageProofDcqlQuery({
            acceptedVcTypes,
            orgTenantId: params.orgTenantId,
            stageAction,
            namedUserId: this.stageActorIds(params.reference, stageAction, params.orgTenantId),
          })
        : undefined
    const guardRequest = (language: 'dcql' | 'pex', mode = proofMode) => {
      try {
        assertProofRequestAllowed('workflow_stage', {
          mode,
          queryLanguage: language,
          transactionDataTypes: language === 'dcql' ? ['workflow_stage'] : [],
        })
      } catch (error: any) {
        throw new StatusException(error.message, 400)
      }
    }
    const createDcqlRequest = () => {
      if (!dcqlQuery) throw new StatusException('No DCQL query is available for this step.', 400)
      guardRequest('dcql')
      return verifierModule.createAuthorizationRequest({
        ...baseOptions,
        dcql: { query: dcqlQuery },
        transactionData: [
          {
            type: 'workflow_stage',
            credential_ids: [DCQL_STAFF_CARD_QUERY_ID],
            step: stageAction,
            ...(facts.job ? { job: facts.job } : {}),
            ...(facts.request ? { request: facts.request } : {}),
            ...(facts.amount ? { amount: facts.amount } : {}),
            ...(facts.currency ? { currency: facts.currency } : {}),
          },
        ],
      })
    }
    const createPexRequest = () => {
      guardRequest('pex', 'whole_card_identity')
      const presentationDefinition = {
        id: `${params.idPrefix}-${params.reference}-${Date.now()}`,
        input_descriptors: [
          {
            id: 'platform-identity',
            name: params.descriptorName,
            purpose: params.purpose,
            constraints: {
              fields: [
                { path: ['$.type', '$.vc.type'], filter: buildVcTypeArrayFilter(acceptedVcTypes) },
                ...(params.actionKey === 'field_ack'
                  ? [
                      {
                        path: ['$.credentialSubject.jobId', '$.vc.credentialSubject.jobId'],
                        filter: { const: params.reference },
                        optional: true,
                      },
                    ]
                  : []),
              ],
            },
          },
        ],
      }
      return verifierModule.createAuthorizationRequest({
        ...baseOptions,
        presentationExchange: { definition: presentationDefinition },
      })
    }

    let result: any
    let fallbackResult: any
    let queryLanguage: 'dcql' | 'pex'
    if (params.actionKey === 'field_ack') {
      try {
        result = await createPexRequest()
        queryLanguage = 'pex'
      } catch (pexError: any) {
        if (!dcqlQuery) {
          throw new StatusException(
            `Could not create a PEX proof request for this step: ${pexError?.message || 'unknown error'}`,
            500,
          )
        }
        console.warn('[StageProofService] PEX request failed, using DCQL:', pexError?.message)
        result = await createDcqlRequest()
        queryLanguage = 'dcql'
      }

      if (queryLanguage === 'pex' && dcqlQuery) {
        try {
          fallbackResult = await createDcqlRequest()
        } catch (error: any) {
          console.warn('[StageProofService] Could not prepare DCQL fallback for job close:', error?.message)
        }
      }
    } else {
      if (!dcqlQuery && proofMode === 'sd_bound' && flowPolicy.requiresSelectiveDisclosure) {
        throw new StatusException(
          'No selective-disclosure credential type is configured for this step. Add an SD-JWT actor credential to the proof policy.',
          400,
        )
      }
      queryLanguage = dcqlQuery ? 'dcql' : 'pex'
      if (queryLanguage === 'dcql') {
        result = await createDcqlRequest()
      } else {
        result = await createPexRequest()
      }
    }
    const requestUrl = result.authorizationRequest
    if (typeof requestUrl !== 'string' || !requestUrl) {
      throw new Error('Verifier did not return a wallet authorization request')
    }
    const requestId = result.verificationSession?.id || randomUUID()
    this.rememberBinding(requestId, { orgTenantId: params.orgTenantId, actionKey: params.actionKey, reference: params.reference }, facts)
    const presentationRequestUrl = requestUrl.includes('?')
      ? `${requestUrl}&verification_session_id=${encodeURIComponent(requestId)}`
      : `${requestUrl}?verification_session_id=${encodeURIComponent(requestId)}`
    const fallbackRequestUrl = fallbackResult?.authorizationRequest
    const fallbackRequestId = fallbackResult?.verificationSession?.id
    const fallbackPresentationRequestUrl =
      typeof fallbackRequestUrl === 'string' && fallbackRequestUrl && typeof fallbackRequestId === 'string'
        ? fallbackRequestUrl.includes('?')
          ? `${fallbackRequestUrl}&verification_session_id=${encodeURIComponent(fallbackRequestId)}`
          : `${fallbackRequestUrl}?verification_session_id=${encodeURIComponent(fallbackRequestId)}`
        : undefined
    if (fallbackRequestId && fallbackPresentationRequestUrl) {
      this.rememberBinding(
        fallbackRequestId,
        { orgTenantId: params.orgTenantId, actionKey: params.actionKey, reference: params.reference },
        facts,
      )
    }
    return {
      requestId,
      presentationRequestUrl,
      ...(fallbackRequestId && fallbackPresentationRequestUrl
        ? { fallbackRequestId, fallbackPresentationRequestUrl }
        : {}),
      verifierDid: signerIdentity.did,
      acceptedVcTypes,
      queryLanguage,
      purposeLine,
    }
  }

  private async stageProofModeForHolder(
    holderUserId: string | undefined,
    acceptedVcTypes: string[],
  ): Promise<'sd_bound' | 'whole_card_identity'> {
    const walletId = holderActivityService.walletOfUser(holderUserId)
    if (!walletId) return stageProofModeFor(acceptedVcTypes)

    return withTenantHolder(walletId, async (holderAgent) => {
      const records = await holderAgent.sdJwtVc.getAll()
      const availableCredentials = records.map((record: any) => ({
        type: String(record.firstCredential?.payload?.vct || record.getTags?.()?.vct || ''),
        format: 'dc+sd-jwt',
      }))
      const w3cCredentialService = holderAgent.dependencyManager.resolve(W3cCredentialService)
      const w3cRecords = await w3cCredentialService.getAllCredentialRecords(holderAgent.context)
      for (const record of w3cRecords) {
        const credential: any = record.firstCredential
        if (credential?.claimFormat !== ClaimFormat.SdJwtW3cVc) continue
        const typeValues = credential.resolvedCredential?.type
        const types = Array.isArray(typeValues) ? typeValues : typeValues ? [typeValues] : record.getTags().types
        availableCredentials.push(
          ...types.map((type: unknown) => ({
            type: String(type),
            format: String(credential.claimFormat),
          })),
        )
      }
      return stageProofModeForAvailableCredentials(acceptedVcTypes, availableCredentials)
    })
  }

  /**
   * The wallet signed the step and the job. A share for a different step or a different job
   * is refused, and so is an unsigned answer to a request that asked for a signature. A request
   * that did not ask for one (identity-only steps) has nothing to check.
   */
  private assertShareBinding(
    verificationResult: any,
    stageAction: string,
    workflowRunId?: string,
    expectedReference?: string,
  ): void {
    const missing = missingTransactionBindingError(verificationResult, 'workflow_stage')
    if (missing) throw new StatusException(missing, 403)
    const entries = Array.isArray(verificationResult?.transactionData) ? verificationResult.transactionData : []
    const facts = workflowRunId ? this.shareFacts(workflowRunId, stageAction) : {}
    for (const entry of entries) {
      const decoded = entry?.decoded && typeof entry.decoded === 'object' ? entry.decoded : {}
      if (decoded.type && decoded.type !== 'workflow_stage') continue
      const step = String(decoded.step || '')
        .trim()
        .toLowerCase()
      if (step && step !== stageAction) {
        throw new StatusException('This share was for a different step.', 403)
      }
      const signedRequest = String(decoded.request || '').trim()
      if (signedRequest && expectedReference && signedRequest !== expectedReference) {
        throw new StatusException('This share was for a different request.', 403)
      }
      const job = String(decoded.job || '').trim()
      if (!job) continue
      const expected = [facts.job, workflowRunId].map((value) => String(value || '').trim()).filter(Boolean)
      if (expected.length > 0 && !expected.includes(job)) {
        throw new StatusException('This share was for a different job.', 403)
      }
    }
  }

  /**
   * What the share is about: the job reference and amount on the run, or the request and its
   * amount and currency. The payout names what the worker is paid.
   */
  private shareFacts(
    reference: string,
    stageAction = '',
  ): { job?: string; amount?: string; request?: string; currency?: string } {
    const id = String(reference || '').trim()
    const run = workflowRunRepository.findRunById(id)
    if (!run) {
      const db = DatabaseManager.getDatabase()
      const row = db
        .prepare(`SELECT id, amount, currency FROM requests WHERE id = ?`)
        .get(id) as { id: string; amount?: number | null; currency?: string | null } | undefined
      if (row) {
        return {
          request: row.id,
          amount: row.amount == null ? undefined : String(row.amount),
          currency: row.currency ? String(row.currency) : undefined,
        }
      }
      // Older purchases (requisitions) keep their amount on the "raised" ledger event, so the
      // approve and release shares name the amount just like a request or a job payout does.
      const created = db
        .prepare(
          `SELECT amount, currency, metadata FROM reconciliation_events
           WHERE provider_ref = ? AND event_type = 'REQUISITION_CREATED'
           ORDER BY occurred_at ASC LIMIT 1`,
        )
        .get(id) as { amount?: number | null; currency?: string | null; metadata?: string | null } | undefined
      if (!created) return {}
      let meta: Record<string, unknown> = {}
      try {
        meta = created.metadata ? (JSON.parse(created.metadata) as Record<string, unknown>) : {}
      } catch {
        meta = {}
      }
      const amount = created.amount ?? meta.amount
      const currency = created.currency ?? meta.currency
      return {
        request: id,
        amount: amount == null || amount === '' ? undefined : String(amount),
        currency: currency ? String(currency) : undefined,
      }
    }
    const input = (run?.input && typeof run.input === 'object' ? run.input : {}) as Record<string, unknown>
    const job = String(input.reference || '').trim()
    const raw = stageAction === 'trigger_payout' ? (input.payoutAmount ?? input.amount) : input.amount
    const amount = raw == null || raw === '' ? '' : String(raw)
    return { job: job || undefined, amount: amount || undefined }
  }

  /** Remember what a share was started for, so finishing it can be checked against the record. */
  private rememberBinding(
    sessionId: string,
    params: { orgTenantId?: string; actionKey: string; reference: string },
    facts: { amount?: string; currency?: string },
  ): void {
    try {
      DatabaseManager.getDatabase()
        .prepare(
          `INSERT OR REPLACE INTO stage_proof_bindings
             (session_id, org_tenant_id, action_key, reference, amount, currency, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          sessionId,
          params.orgTenantId || null,
          params.actionKey,
          params.reference,
          facts.amount ?? null,
          facts.currency ?? null,
          new Date().toISOString(),
        )
    } catch (error: any) {
      console.warn('[StageProofService] could not store share binding:', error?.message)
    }
  }

  /**
   * The share was started for this record, this step and this amount. A share started on one
   * request cannot finish another, and a changed amount needs a new share.
   */
  private assertStoredBinding(sessionId: string, actionKey: string, reference: string, stageAction: string): void {
    const binding = DatabaseManager.getDatabase()
      .prepare(`SELECT action_key AS actionKey, reference, amount, currency FROM stage_proof_bindings WHERE session_id = ?`)
      .get(sessionId) as { actionKey: string; reference: string; amount?: string | null; currency?: string | null } | undefined
    if (!binding) return
    if (binding.reference !== reference) throw new StatusException('This share was started for a different record.', 403)
    if (binding.actionKey !== actionKey) throw new StatusException('This share was for a different step.', 403)
    const now = this.shareFacts(reference, stageAction)
    if ((binding.amount ?? undefined) !== now.amount || (binding.currency ?? undefined) !== now.currency) {
      throw new StatusException('The amount changed after this share was started. Share your staff card again.', 409)
    }
  }

  public assertSameStageProofBinding(
    primaryRequestId: string | undefined,
    fallbackRequestId: string | undefined,
  ): void {
    if (!primaryRequestId || !fallbackRequestId) {
      throw new StatusException('The fallback proof request is incomplete.', 400)
    }
    const db = DatabaseManager.getDatabase()
    const primary = db
      .prepare(
        `SELECT org_tenant_id AS orgTenantId, action_key AS actionKey, reference FROM stage_proof_bindings WHERE session_id = ?`,
      )
      .get(primaryRequestId) as { orgTenantId?: string | null; actionKey: string; reference: string } | undefined
    const fallback = db
      .prepare(
        `SELECT org_tenant_id AS orgTenantId, action_key AS actionKey, reference FROM stage_proof_bindings WHERE session_id = ?`,
      )
      .get(fallbackRequestId) as { orgTenantId?: string | null; actionKey: string; reference: string } | undefined
    if (
      !primary ||
      !fallback ||
      primary.orgTenantId !== fallback.orgTenantId ||
      primary.actionKey !== fallback.actionKey ||
      primary.reference !== fallback.reference
    ) {
      throw new StatusException('The fallback proof request is not for the same organization and job.', 403)
    }
  }

  // ── 2. Holder side: answer from the wallet that runs on this server ─────────

  /** The verifier's session id a share answers (`verification_session_id` on the request URL, else the request state). */
  requestIdOf(presentationRequestUrl: string | undefined, resolved: any): string | undefined {
    try {
      const fromUrl = new URL(String(presentationRequestUrl || '')).searchParams.get('verification_session_id')
      if (fromUrl) return fromUrl
    } catch {
      // not a URL
    }
    const state = resolved?.authorizationRequestPayload?.state
    return typeof state === 'string' && state ? state : undefined
  }

  /**
   * Write the person's own record of a share: which organisation, which step and job, which card
   * types were asked for, which claim names left the phone and which stayed. Names only, never
   * values. Called from both the embedded share and the phone's review-and-send path, so every
   * workflow that shares through this service lands in the person's activity log.
   */
  recordShareFromWallet(params: {
    walletTenantId: string
    presentationRequestUrl?: string
    resolved: any
    orgTenantId?: string
    stageAction?: string
    workflowRunId?: string
    /** Job or request reference the person recognises; read from the signed binding when absent. */
    reference?: string
    /** DCQL candidates the wallet had, and the ones it sent (by query id). */
    candidates?: DcqlWalletCandidate[]
    dcqlCredentials?: Record<string, any[]>
    /** Presentation Exchange: whole cards, by descriptor id. */
    pexCredentials?: Record<string, any[]>
  }): void {
    try {
      const requestId = this.requestIdOf(params.presentationRequestUrl, params.resolved)
      const dcqlQuery = this.dcqlQueryOf(params.resolved)
      const definition = this.presentationDefinitionOf(params.resolved)
      const requestedTypes: string[] = []
      const requestedClaims: string[] = []
      for (const credential of dcqlQuery?.credentials || []) {
        for (const vct of credential?.meta?.vct_values || []) requestedTypes.push(String(vct))
        for (const list of credential?.meta?.type_values || [])
          for (const type of list || []) requestedTypes.push(String(type))
        for (const claim of credential?.claims || []) {
          const head = Array.isArray(claim?.path) ? claim.path[0] : undefined
          if (typeof head === 'string') requestedClaims.push(head)
        }
      }
      for (const descriptor of definition?.input_descriptors || []) {
        for (const field of descriptor?.constraints?.fields || []) {
          const filter = field?.filter
          for (const type of filter?.contains?.enum || filter?.enum || []) requestedTypes.push(String(type))
        }
      }
      const sharedClaims: string[] = []
      const withheldClaims: string[] = []
      const sentTypes: string[] = []
      for (const list of Object.values(params.dcqlCredentials || {})) {
        for (const sent of list || []) {
          const recordId = String(sent?.credentialRecord?.id || '')
          const candidate = (params.candidates || []).find((item) => String(item.record?.id || '') === recordId)
          if (candidate) {
            sharedClaims.push(...claimNamesOf(candidate.disclosed))
            withheldClaims.push(...claimNamesOf(candidate.withheld))
            sentTypes.push(...candidate.types)
          } else {
            sharedClaims.push(...claimNamesOf(sent?.disclosedPayload))
          }
        }
      }
      for (const list of Object.values(params.pexCredentials || {})) {
        for (const sent of list || []) {
          const record = sent?.credentialRecord
          const credential = record?.firstCredential ?? record?.credential ?? sent?.disclosedPayload
          sharedClaims.push(...claimNamesOf(credential?.credentialSubject ?? credential))
          const types = Array.isArray(credential?.type) ? credential.type : []
          sentTypes.push(...types.map(String).filter((type: string) => type !== 'VerifiableCredential'))
        }
      }
      const binding = shareBindingFromResolvedRequest(params.resolved)
      const purposeLine = purposeLineFromResolvedRequest(params.resolved)
      const orgTenantId =
        String(params.orgTenantId || '').trim() ||
        String(
          (dcqlQuery?.credentials || [])
            .flatMap((credential: any) => credential?.claims || [])
            .find((claim: any) => Array.isArray(claim?.path) && claim.path[0] === 'orgTenantId')?.values?.[0] || '',
        ).trim()
      holderActivityService.record({
        walletTenantId: params.walletTenantId,
        kind: 'shared',
        outcome: 'shared',
        orgTenantId: orgTenantId || undefined,
        purposeLabel: purposeLine || undefined,
        stageAction: params.stageAction || binding.step,
        workflowRunId: params.workflowRunId,
        reference: params.reference || binding.job,
        requestId,
        requestedTypes: sentTypes.length ? sentTypes : requestedTypes,
        requestedClaims,
        sharedClaims,
        withheldClaims: withheldClaims.filter((name) => !sharedClaims.includes(name)),
        signedLine: purposeLine || undefined,
        sourceId: requestId,
      })
    } catch (error: any) {
      console.warn('[StageProofService] Could not record the share in the personal activity log:', error?.message)
    }
  }

  assertWalletOwnershipForActingUser(request: ExRequest, walletId: string): void {
    const tokenTenantId = (request as any).user?.tenantId as string | undefined
    if (tokenTenantId === walletId) return
    const actorUserId = (request as any).user?.id as string | undefined
    if (!actorUserId) throw new StatusException('Wallet access denied', 403)
    const owner = DatabaseManager.getDatabase()
      .prepare('SELECT tenant_id FROM ssi_users WHERE id = ? LIMIT 1')
      .get(actorUserId) as { tenant_id?: string } | undefined
    if (owner?.tenant_id !== walletId) throw new StatusException('Wallet access denied', 403)
  }

  private async resolveHolderAuthorizationRequest(holderAgent: AnyAgent, presentationRequestUrl: string): Promise<any> {
    const holderModule = (holderAgent as any).openid4vc?.holder
    // Credo 0.7 name first, 0.5 name as fallback.
    if (typeof holderModule?.resolveOpenId4VpAuthorizationRequest === 'function') {
      return holderModule.resolveOpenId4VpAuthorizationRequest(presentationRequestUrl)
    }
    if (typeof holderModule?.resolveSiopAuthorizationRequest === 'function') {
      return holderModule.resolveSiopAuthorizationRequest(presentationRequestUrl)
    }
    const resolved: any = { authorizationRequest: presentationRequestUrl }
    try {
      const raw = new URL(presentationRequestUrl).searchParams.get('presentation_definition')
      if (raw) {
        const definition = JSON.parse(raw)
        resolved.presentationExchange = { definition }
        resolved.authorizationRequestPayload = { presentation_definition: definition }
      }
    } catch {
      // keep the raw request URL
    }
    return resolved
  }

  private presentationDefinitionOf(resolved: any): any | undefined {
    return (
      resolved?.presentationExchange?.definition ||
      resolved?.authorizationRequest?.presentationExchange?.definition ||
      resolved?.authorizationRequest?.presentation_definition ||
      resolved?.authorizationRequestObjectPayload?.presentation_definition ||
      resolved?.authorizationRequestPayload?.presentation_definition
    )
  }

  /**
   * Find credentials matching the definition. Credentials accepted through the inbox are stored in
   * the user's TENANT wallet, so query that context first and fall back to the base agent context.
   */
  private async credentialsForRequestInWallet(
    holderAgent: AnyAgent,
    walletId: string | undefined,
    presentationDefinition: any,
  ): Promise<any> {
    const difPexService = holderAgent.dependencyManager.resolve(DifPresentationExchangeService)
    const tenants = (holderAgent as any).modules?.tenants
    if (walletId && tenants?.getTenantAgent) {
      let tenantAgent: any
      try {
        tenantAgent = await tenants.getTenantAgent({ tenantId: walletId })
        const inTenant = await difPexService.getCredentialsForRequest(tenantAgent.context, presentationDefinition)
        if ((inTenant as any)?.areRequirementsSatisfied) return inTenant
      } catch {
        // fall through to base context
      } finally {
        await tenantAgent?.endSession?.()
      }
    }
    return difPexService.getCredentialsForRequest(holderAgent.context, presentationDefinition)
  }

  /** The DCQL query carried by a resolved authorization request, if the verifier used DCQL. */
  dcqlQueryOf(resolved: any): any | undefined {
    const fromPayload = resolved?.authorizationRequestPayload?.dcql_query
    if (fromPayload && typeof fromPayload === 'object') return fromPayload
    if (typeof fromPayload === 'string') {
      try {
        return JSON.parse(fromPayload)
      } catch {
        // fall through to the query result
      }
    }
    const queryResult = resolved?.dcql?.queryResult
    if (queryResult && Array.isArray(queryResult.credentials)) {
      return {
        credentials: queryResult.credentials,
        ...(Array.isArray(queryResult.credential_sets)
          ? {
              credential_sets: queryResult.credential_sets.map((set: any) => {
                const { matching_options: _ignored, ...rest } = set || {}
                return rest
              }),
            }
          : {}),
      }
    }
    return undefined
  }

  /**
   * Records in the wallet that answer a DCQL query, with the claims the request would reveal
   * (`disclosed`) and the ones that stay on the phone (`withheld`). Credentials accepted through
   * the inbox live in the person's TENANT wallet, so that context is read first.
   */
  async dcqlCandidatesInWallet(
    holderAgent: AnyAgent,
    walletId: string | undefined,
    dcqlQuery: any,
  ): Promise<DcqlWalletCandidate[]> {
    const dcqlService = holderAgent.dependencyManager.resolve(DcqlService)
    const tenants = (holderAgent as any).modules?.tenants
    if (walletId && tenants?.getTenantAgent) {
      let tenantAgent: any
      try {
        tenantAgent = await tenants.getTenantAgent({ tenantId: walletId })
        const inTenant = await dcqlService.getCredentialsForRequest(tenantAgent.context, dcqlQuery)
        const candidates = this.dcqlCandidatesFromQueryResult(inTenant, dcqlQuery)
        if (candidates.length > 0) return candidates
      } catch (error: any) {
        console.warn('[StageProofService] DCQL match in tenant wallet failed:', error?.message)
      } finally {
        await tenantAgent?.endSession?.()
      }
    }
    return this.dcqlCandidatesFromQueryResult(
      await dcqlService.getCredentialsForRequest(holderAgent.context, dcqlQuery),
      dcqlQuery,
    )
  }

  dcqlCandidatesFromQueryResult(queryResult: any, dcqlQuery?: any): DcqlWalletCandidate[] {
    const out: DcqlWalletCandidate[] = []
    const seen = new Set<string>()
    for (const [queryId, match] of Object.entries((queryResult?.credential_matches || {}) as Record<string, any>)) {
      if (!match?.success) continue
      for (const valid of match.valid_credentials || []) {
        const record = valid?.record
        if (!record?.id) continue
        const key = `${queryId}:${record.id}`
        if (seen.has(key)) continue
        seen.add(key)
        const output = valid?.claims?.valid_claim_sets?.[0]?.output
        if (record.type === 'SdJwtVcRecord') {
          const all = cardDetailsFromSdJwtClaims(record.firstCredential?.prettyClaims)
          const { disclosed, withheld, presentPayload } = splitSdJwtShare(
            all,
            cardDetailsFromSdJwtClaims(output),
            perItemListsOf(record.firstCredential?.payload),
            wantedListItems(dcqlQuery, queryId),
          )
          const vct = String(record.firstCredential?.payload?.vct || record.getTags?.()?.vct || '')
          out.push({
            queryId,
            claimFormat: 'dc+sd-jwt',
            record,
            disclosed,
            withheld,
            presentPayload,
            types: vct ? [vct] : [],
            orgTenantId: String(all.orgTenantId || ''),
          })
          continue
        }
        const credential = record.firstCredential ?? record.credential ?? record
        const all = subjectDetailsOf(credential)
        const types = (Array.isArray(credential?.type) ? credential.type : [])
          .map(String)
          .filter((t: string) => t !== 'VerifiableCredential')
        out.push({
          queryId,
          claimFormat: String(credential?.claimFormat || 'jwt_vc'),
          record,
          disclosed: all,
          withheld: {},
          types,
          orgTenantId: String(all.orgTenantId || all.targetOrgTenantId || ''),
        })
      }
    }
    return out
  }

  /**
   * Drop cards that cannot complete this step: withdrawn, expired, no longer employed,
   * or a step list that does not include this step. An older card with no step list stays.
   */
  presentableCandidates(
    candidates: DcqlWalletCandidate[],
    stageAction = '',
    namedUserId?: string | string[],
  ): { kept: DcqlWalletCandidate[]; dropped: { stage: number; expired: number; revoked: number; inactive: number } } {
    const dropped = { stage: 0, expired: 0, revoked: 0, inactive: 0 }
    const kept = candidates.filter((candidate) => {
      const reason = this.candidateBlockReason(candidate, stageAction, namedUserId)
      if (!reason) return true
      dropped[reason] += 1
      return false
    })
    return { kept, dropped }
  }

  /**
   * The person one job names for a step, when it names one: the worker it was assigned to (who
   * also closes a field job), the payee, or the person named to confirm a delivery. Their staff
   * card does not have to list that step; being named on the job is what gives it to them.
   */
  namedPersonOnRun(runId: unknown, stageAction: string): string | undefined {
    const id = String(runId || '').trim()
    const stage = String(stageAction || '')
      .trim()
      .toLowerCase()
    if (!id || !stage) return undefined
    const run = workflowRunRepository.findRunById(id)
    const input = (run?.input && typeof run.input === 'object' ? run.input : {}) as Record<string, any>
    // People chosen while the job runs (phone on the job, reassignment) live in its state, not
    // in the original request; the state wins, the same as job access does.
    const state = (run?.output && typeof run.output === 'object' ? run.output : {}) as Record<string, any>
    const saved = (state.jobActors && typeof state.jobActors === 'object' ? state.jobActors : {}) as Record<string, any>
    const pick = (...values: unknown[]) => {
      for (const value of values) {
        const raw = String(value || '').trim()
        if (raw && raw !== 'owner' && raw !== 'unassigned' && raw !== 'stage-actor') return raw
      }
      return undefined
    }
    const fieldJob = /fept|field[-_]execution/i.test(String(run?.workflowId || ''))
    // A field job is closed by the worker on it, with their staff card. The work review and the
    // sign-off are that one step; a sign-off person named on the job does not take it over.
    if (fieldJob && (stage === 'acknowledge_execution' || stage === 'review_completion')) {
      return pick(state.assignment?.assigneeId, saved.assigneeId, input.assigneeUserId, input.assigneeId)
    }
    if (stage === 'acknowledge_execution') return pick(saved.receiverId, input.receiverId)
    if (stage === 'trigger_payout') return pick(saved.payoutUserId, input.payoutUserId)
    if (['assign_field_worker', 'start_job', 'confirm_arrival', 'capture_evidence', 'assess_risk'].includes(stage)) {
      return pick(state.assignment?.assigneeId, saved.assigneeId, input.assigneeUserId, input.assigneeId)
    }
    return undefined
  }

  /**
   * Everyone the organisation lets do this step on this job, by the same rule that decides
   * whether they may finish it (`mayAct`): the person the job names, the person chosen for the
   * step, holders of the step's role, and owners/admins standing in. Their staff card does not
   * have to list the step; being allowed to do it is what counts. Without this, an owner or a
   * chosen approver passes the permission check but finds "no card for this step".
   */
  stageActorIds(reference: unknown, stageAction: string, orgTenantId?: string): string[] {
    const stage = String(stageAction || '')
      .trim()
      .toLowerCase()
    if (!stage) return []
    const id = String(reference || '').trim()
    const named = this.namedPersonOnRun(id, stage)
    const out = new Set<string>(named ? [named] : [])
    const run = id ? workflowRunRepository.findRunById(id) : undefined
    const org = String(run?.tenantId || orgTenantId || '').trim()
    if (!org) return [...out]
    const workflowTypes = /fept|field[-_]execution/i.test(String(run?.workflowId || ''))
      ? ['field_execution_fept']
      : workflowTypesForStageAction(org, stage)
    if (workflowTypes.length === 0) return [...out]
    try {
      for (const member of orgWorkflowActorService.listOrgMembers(org)) {
        const userId = String(member.userId || '').trim()
        if (!userId || out.has(userId)) continue
        const allowed = workflowTypes.some((workflowType) => {
          try {
            return orgWorkflowActorService.mayAct({
              orgTenantId: org,
              workflowType,
              stageAction: stage,
              userId,
              namedUserId: named,
            }).allowed
          } catch {
            return false
          }
        })
        if (allowed) out.add(userId)
      }
    } catch (error: any) {
      console.warn('[StageProofService] could not list who may do this step:', error?.message)
    }
    return [...out]
  }

  private candidateBlockReason(
    candidate: DcqlWalletCandidate,
    stageAction: string,
    namedUserId?: string | string[],
  ): 'stage' | 'expired' | 'revoked' | 'inactive' | null {
    const details = { ...candidate.withheld, ...candidate.disclosed }
    const payload = candidate.record?.firstCredential?.payload || candidate.record?.credential || {}
    const now = Date.now()
    const exp = Number(payload?.exp)
    if (Number.isFinite(exp) && exp > 0 && exp * 1000 <= now) return 'expired'
    for (const key of ['validUntil', 'expirationDate', 'expiry']) {
      const raw = details[key]
      if (typeof raw !== 'string' || !raw.trim()) continue
      const when = Date.parse(raw)
      if (Number.isFinite(when) && when <= now) return 'expired'
    }
    const employment = String(details.employmentStatus || '')
      .trim()
      .toLowerCase()
    if (employment && employment !== 'active') return 'inactive'
    if (this.candidateRevoked(candidate, details, payload)) return 'revoked'
    if (stageAction && !cardCoversStep(details, stageAction, namedUserId)) return 'stage'
    return null
  }

  private candidateRevoked(candidate: DcqlWalletCandidate, details: Record<string, unknown>, payload: any): boolean {
    const ids = [payload?.jti, payload?.id, candidate.record?.id, details.jti]
      .map((value) => (typeof value === 'string' ? value.trim() : ''))
      .filter(Boolean)
    if (ids.some((id) => credentialLifecycleService.isRevoked(id))) return true
    const status = payload?.status && typeof payload.status === 'object' ? payload.status : details.status
    if (!status || typeof status !== 'object') return false
    const listUrl = String((status as any).statusListCredential || '')
    const index = Number((status as any).statusListIndex)
    const listId = listUrl.split('/').filter(Boolean).pop()?.split('#')[0] || ''
    if (!listId || !Number.isInteger(index) || index < 0) return false
    try {
      const row = DatabaseManager.getDatabase()
        .prepare(
          `SELECT current_status FROM credential_status_allocations WHERE status_list_id = ? AND status_index = ? LIMIT 1`,
        )
        .get(listId, index) as { current_status?: string } | undefined
      return Boolean(row?.current_status && row.current_status !== 'valid')
    } catch {
      return false
    }
  }

  /**
   * Pick the record that answers the DCQL request: a ticked record first, then this organisation's
   * records, then records with no organisation (a personal identity card). Selective-disclosure
   * cards win over whole cards; newer wins over older. Withdrawn, expired, and wrong-step cards
   * are not picked.
   */
  selectDcqlCredentials(
    candidates: DcqlWalletCandidate[],
    options: {
      preferIds?: Set<string>
      orgTenantId?: string
      stageAction?: string
      namedUserId?: string | string[]
    } = {},
  ): Record<string, any[]> {
    const presentable = this.presentableCandidates(candidates, options.stageAction || '', options.namedUserId).kept
    const wanted = String(options.orgTenantId || '').trim()
    const ticked = options.preferIds?.size
      ? presentable.filter((c) => options.preferIds!.has(String(c.record?.id || '')))
      : []
    const own = wanted ? presentable.filter((c) => c.orgTenantId === wanted) : []
    const personal = wanted ? presentable.filter((c) => !c.orgTenantId) : []
    const pool = ticked.length ? ticked : own.length ? own : personal.length ? personal : presentable
    const createdAt = (c: DcqlWalletCandidate): number => {
      const value = c.record?.createdAt
      const time = value instanceof Date ? value.getTime() : Date.parse(String(value || ''))
      return Number.isFinite(time) ? time : 0
    }
    const sorted = [...pool].sort(
      (a, b) =>
        Number(b.claimFormat.includes('sd-jwt')) - Number(a.claimFormat.includes('sd-jwt')) ||
        createdAt(b) - createdAt(a),
    )
    const pick = sorted[0]
    if (!pick) return {}
    return { [pick.queryId]: [this.dcqlCredentialFor(pick)] }
  }

  private dcqlCredentialFor(candidate: DcqlWalletCandidate): any {
    if (candidate.record?.type === 'SdJwtVcRecord') {
      // `disclosed` carries only the claims the request named; Credo turns it into the
      // presentation frame, so everything else stays undisclosed.
      return {
        claimFormat: ClaimFormat.SdJwtDc,
        credentialRecord: candidate.record,
        disclosedPayload: candidate.presentPayload ?? candidate.disclosed,
      }
    }
    const credential = candidate.record?.firstCredential ?? candidate.record?.credential
    return {
      claimFormat: credential?.claimFormat || ClaimFormat.JwtVc,
      credentialRecord: candidate.record,
      disclosedPayload: credential?.jsonCredential ?? credential,
    }
  }

  private async buildPresentationExchangeCredentials(
    holderAgent: AnyAgent,
    walletId: string | undefined,
    presentationDefinition: any,
  ): Promise<Record<string, any[]>> {
    const inputDescriptors = Array.isArray(presentationDefinition?.input_descriptors)
      ? presentationDefinition.input_descriptors
      : []
    if (inputDescriptors.length === 0) return {}

    const credentialsForRequest = await this.credentialsForRequestInWallet(
      holderAgent,
      walletId,
      presentationDefinition,
    )
    const requirements = Array.isArray((credentialsForRequest as any)?.requirements)
      ? (credentialsForRequest as any).requirements
      : []

    // The presentation is signed by the credential's subject key, which must live in this
    // wallet. Prefer candidates bound to one of our DIDs, newest first, so a stale or
    // mis-bound duplicate never blocks the person who holds a good credential.
    const ownDids = new Set<string>()
    try {
      for (const record of await holderAgent.dids.getCreatedDids()) ownDids.add(record.did)
    } catch {
      // ranking falls back to recency only
    }
    const subjectDidOf = (candidate: any): string => {
      const record = candidate?.credentialRecord || candidate?.record || candidate
      const credential = record?.firstCredential ?? record?.credential ?? record
      const subject = credential?.credentialSubject ?? credential?.credentialSubjectIds?.[0]
      const id = Array.isArray(subject) ? subject[0]?.id : typeof subject === 'string' ? subject : subject?.id
      return typeof id === 'string' ? id.split('#')[0] : ''
    }
    const createdAtOf = (candidate: any): number => {
      const record = candidate?.credentialRecord || candidate?.record || candidate
      const value = record?.createdAt
      const time = value instanceof Date ? value.getTime() : Date.parse(String(value || ''))
      return Number.isFinite(time) ? time : 0
    }
    const rank = (candidate: any): number => {
      const subject = subjectDidOf(candidate)
      if (subject && ownDids.has(subject)) return 0
      if (subject.startsWith('did:example:')) return 2
      return 1
    }
    // Credo 0.7 expects the submission entry (`{ claimFormat, credentialRecord, ... }`), older
    // versions the bare record. Entries carrying `credentialRecord` are passed through unchanged.
    const normalizeCandidate = (candidate: any): any | undefined =>
      candidate?.credentialRecord ? candidate : candidate?.record || candidate || undefined
    const candidatesOf = (entry: any): any[] =>
      (Array.isArray(entry?.verifiableCredentials) ? entry.verifiableCredentials : []).filter(Boolean)
    const pickBest = (candidates: any[]): any | undefined => {
      const sorted = [...candidates].sort((a, b) => rank(a) - rank(b) || createdAtOf(b) - createdAtOf(a))
      return sorted.length > 0 ? normalizeCandidate(sorted[0]) : undefined
    }

    const out: Record<string, any[]> = {}
    for (const descriptor of inputDescriptors) {
      const descriptorId = String(descriptor?.id || '').trim()
      if (!descriptorId) continue
      const matching: any[] = []
      const fallback: any[] = []
      for (const requirement of requirements) {
        for (const entry of Array.isArray(requirement?.submissionEntry) ? requirement.submissionEntry : []) {
          const entryId = String(entry?.inputDescriptorId || entry?.inputDescriptor?.id || '').trim()
          const bucket = !entryId || entryId === descriptorId ? matching : fallback
          bucket.push(...candidatesOf(entry))
        }
      }
      const selected = pickBest(matching) ?? pickBest(fallback)
      if (!selected) {
        throw new StatusException(
          'Your wallet does not hold a credential this organization accepts for this step. Ask the organization to send your role credential, then accept it in your inbox.',
          400,
        )
      }
      out[descriptorId] = [selected]
    }
    return out
  }

  async presentFromEmbeddedWallet(params: {
    request: ExRequest
    walletId: string
    presentationRequestUrl: string
    /** Organisation the step belongs to; its records are preferred when several match. */
    orgTenantId?: string
    /** Step this share must cover. Cards for other steps are not offered. */
    stageAction?: string
    /** Everyone allowed to do the step on this job; their card need not list it. */
    namedUserId?: string | string[]
    /** Job this share is for, so the person's activity log names it. */
    workflowRunId?: string
    /** Request reference (purchase request id) when the step is not on a job run. */
    reference?: string
    /** Same-device sign-in has no session yet. The wallet id is the one already on the phone. */
    allowUnsignedWallet?: boolean
  }): Promise<EmbeddedPresentationResult> {
    if (!params.allowUnsignedWallet) this.assertWalletOwnershipForActingUser(params.request, params.walletId)
    // The share is signed by the person's own wallet key, so it runs on their tenant agent.
    return withTenantHolder(params.walletId, (holderAgent) => this.presentFromHolder(holderAgent, params))
  }

  private async presentFromHolder(
    holderAgent: AnyAgent,
    params: Parameters<StageProofService['presentFromEmbeddedWallet']>[0],
  ): Promise<EmbeddedPresentationResult> {
    const resolved = await this.resolveHolderAuthorizationRequest(holderAgent, params.presentationRequestUrl)
    const holderModule = (holderAgent as any).openid4vc.holder
    const presentationDefinition = this.presentationDefinitionOf(resolved)
    const dcqlQuery = presentationDefinition ? undefined : this.dcqlQueryOf(resolved)
    const hasInputDescriptors =
      Array.isArray(presentationDefinition?.input_descriptors) && presentationDefinition.input_descriptors.length > 0

    let response: any
    // What this wallet sent, for the person's own activity log (names only).
    let sentCandidates: DcqlWalletCandidate[] | undefined
    let sentDcql: Record<string, any[]> | undefined
    let sentPex: Record<string, any[]> | undefined
    if (typeof holderModule.acceptOpenId4VpAuthorizationRequest === 'function') {
      // Credo 0.7: the holder submits the response straight to the verifier (direct_post).
      if (!hasInputDescriptors && !dcqlQuery) {
        throw new StatusException('This step did not ask for any record from your wallet.', 400)
      }
      if (dcqlQuery) {
        const candidates = await this.dcqlCandidatesInWallet(holderAgent, undefined, dcqlQuery)
        sentCandidates = candidates
        if (candidates.length === 0) {
          throw new StatusException(
            'Your wallet does not hold a credential this organization accepts for this step. Ask the organization to send your role credential, then accept it in your inbox.',
            400,
          )
        }
        const credentials = this.selectDcqlCredentials(candidates, {
          orgTenantId: params.orgTenantId,
          stageAction: params.stageAction,
          namedUserId: params.namedUserId,
        })
        sentDcql = credentials
        response = await holderModule.acceptOpenId4VpAuthorizationRequest({
          authorizationRequestPayload: resolved.authorizationRequestPayload,
          dcql: { credentials },
          transactionData: transactionDataSigners(resolved, credentials),
        })
      } else {
        sentPex = await this.buildPresentationExchangeCredentials(holderAgent, undefined, presentationDefinition)
        response = await holderModule.acceptOpenId4VpAuthorizationRequest({
          authorizationRequestPayload: resolved.authorizationRequestPayload,
          presentationExchange: { credentials: sentPex },
        })
      }
      if (response?.ok === false) {
        const detail = response?.serverResponse?.body
        const message =
          (typeof detail === 'object' && detail && (detail.error_description || detail.message || detail.error)) ||
          (typeof detail === 'string' ? detail : '') ||
          `status ${response?.serverResponse?.status ?? 'unknown'}`
        throw new StatusException(`Your wallet proof was not accepted: ${message}`, 400)
      }
    } else {
      // Credo 0.5 fallback.
      const holderIdentity = await this.getOrCreateDidForAgent(holderAgent)
      const acceptOptions: any = { authorizationRequest: resolved.authorizationRequest }
      if (hasInputDescriptors) {
        acceptOptions.presentationExchange = {
          credentials: await this.buildPresentationExchangeCredentials(holderAgent, undefined, presentationDefinition),
          definition: presentationDefinition,
        }
      } else {
        acceptOptions.openIdTokenIssuer = { method: 'did', didUrl: holderIdentity.didUrl }
      }
      response = await holderModule.acceptSiopAuthorizationRequest(acceptOptions)
      sentPex = acceptOptions.presentationExchange?.credentials
    }

    this.recordShareFromWallet({
      walletTenantId: params.walletId,
      presentationRequestUrl: params.presentationRequestUrl,
      resolved,
      orgTenantId: params.orgTenantId,
      stageAction: params.stageAction,
      workflowRunId: params.workflowRunId,
      reference: params.reference,
      candidates: sentCandidates,
      dcqlCredentials: sentDcql,
      pexCredentials: sentPex,
    })

    const submitted = (response as any)?.authorizationResponsePayload ?? (response as any)?.submittedResponse
    if (!submitted || typeof submitted !== 'object') return {}
    const vpToken = submitted.vp_token
    return {
      vpToken: typeof vpToken === 'string' ? vpToken : vpToken ? JSON.stringify(vpToken) : undefined,
      idToken: typeof submitted.id_token === 'string' ? submitted.id_token : undefined,
      presentationSubmission: submitted.presentation_submission,
      state: typeof submitted.state === 'string' ? submitted.state : undefined,
    }
  }

  // ── 3. Verifier side: read and scope-check the response ────────────────────

  /** Shared with the requisition flows: PEX, DCQL and id_token responses all count. */
  hasVerifiedPresentationOrIdToken(verificationResult: any): boolean {
    return hasVerifiedPresentation(verificationResult)
  }

  extractHolderDid(verificationResult: any): string {
    const idTokenSubject = verificationResult?.idToken?.payload?.sub
    if (typeof idTokenSubject === 'string' && idTokenSubject) return idTokenSubject
    const firstPresentation = Array.isArray(verificationResult?.presentationExchange?.presentations)
      ? verificationResult.presentationExchange.presentations[0]
      : undefined
    const presentationHolder = firstPresentation?.holder ?? firstPresentation?.holderId
    if (typeof presentationHolder === 'string' && presentationHolder) return presentationHolder
    const holderDid = verificationResult?.presentation?.holder
    if (typeof holderDid === 'string' && holderDid) return holderDid
    const vcs = verificationResult?.presentation?.verifiableCredential
    const first = Array.isArray(vcs) ? vcs[0] : vcs
    if (typeof first === 'object' && first?.credentialSubject?.id) return String(first.credentialSubject.id)
    if (typeof first === 'string') {
      const sub = decodeJwtPayload(first)?.sub
      if (typeof sub === 'string' && sub) return sub
    }
    // DCQL / SD-JWT: the subject id or the key the card is bound to.
    return presentedHolderDid(verificationResult) || 'did:unknown:holder'
  }

  presentedTypes(verificationResult: any): string[] {
    return presentedCredentialTypes(verificationResult)
  }

  async verifyStageProof(params: {
    verifierAgent: AnyAgent
    requestId: string
    orgTenantId: string
    actionKey: ProofVcActionKey
    /** Response captured from the embedded wallet, used when the session has not been finalized yet. */
    submitted?: EmbeddedPresentationResult
    /** Job this step belongs to; the person it names for the step may share a card that does not list it. */
    workflowRunId?: string
    /** The record being moved (platform request id). The share must have been started for it. */
    reference?: string
  }): Promise<StageProofVerification> {
    const verifierModule = verifierModuleOf(params.verifierAgent)
    let verificationResult: any
    try {
      verificationResult = await verifierModule.getVerifiedAuthorizationResponse(params.requestId)
    } catch (error: any) {
      if (!params.submitted?.vpToken && !params.submitted?.idToken) {
        throw new StatusException(
          `We could not confirm your proof yet. Try again in a moment. (${error?.message || 'no response'})`,
          400,
        )
      }
      verificationResult = await verifierModule.verifyAuthorizationResponse({
        verificationSessionId: params.requestId,
        authorizationResponse: {
          vp_token: params.submitted.vpToken,
          id_token: params.submitted.idToken,
          presentation_submission: params.submitted.presentationSubmission,
          state: params.submitted.state || params.requestId,
        },
      })
    }

    if (!this.hasVerifiedPresentationOrIdToken(verificationResult)) {
      throw new StatusException('No proof was shared from the wallet for this step.', 400)
    }

    const stageAction = stageActionForProofAction(params.actionKey)
    // The person's own log gets the outcome too, pass or fail (DASH_02: failed shares are logged).
    const outcomeOf = (outcome: 'verified' | 'refused', reason?: string) =>
      holderActivityService.recordShareOutcome({
        requestId: params.requestId,
        orgTenantId: params.orgTenantId,
        stageAction,
        workflowRunId: params.workflowRunId,
        holderDid: this.extractHolderDid(verificationResult),
        presentedTypes: this.presentedTypes(verificationResult),
        outcome,
        reason,
      })
    const refuse = (message: string, status: number): never => {
      outcomeOf('refused', message)
      throw new StatusException(message, status)
    }

    // A card the organisation withdrew (role changed, person left, card sent again) is refused
    // even though its signature still checks out.
    const withdrawn = extractPresentedCredentials(verificationResult).find((credential) =>
      credentialLifecycleService.isRevoked(credential.id),
    )
    if (withdrawn) {
      refuse('The card you shared is no longer valid. Accept the newer card in your inbox, then try again.', 403)
    }

    try {
      const reference = params.reference || params.workflowRunId
      if (reference) this.assertStoredBinding(params.requestId, params.actionKey, reference, stageAction)
      this.assertShareBinding(verificationResult, stageAction, params.workflowRunId, params.reference)
    } catch (error: any) {
      refuse(error?.message || 'This share was for a different step.', error?.status || 403)
    }
    let actorProof = evaluateOrgEvidenceProof(verificationResult, {
      orgTenantId: params.orgTenantId,
      stageAction,
      namedUserId: this.stageActorIds(params.workflowRunId, stageAction, params.orgTenantId),
    })
    if (!actorProof.present && params.actionKey === 'field_ack' && params.workflowRunId) {
      actorProof = evaluateJobAssignmentProof(verificationResult, {
        workflowRunId: params.workflowRunId,
        assigneeUserId: this.namedPersonOnRun(params.workflowRunId, stageAction),
      })
    }
    if (actorProof.present && !actorProof.valid) {
      refuse(
        `The credential you shared is not for this organization or this step (${actorProof.reason || 'scope mismatch'}).`,
        403,
      )
    }

    outcomeOf('verified')
    // The person who shared the card finished this step. Works with no outside system connected.
    workEventService.record({
      orgTenantId: params.orgTenantId,
      caseId: params.workflowRunId || params.reference || params.requestId,
      caseKind: stageAction,
      activity: 'step.finished',
      actorId: actorProof.userId,
      source: 'credo',
      outsideId: stageAction,
    })
    return {
      requestId: params.requestId,
      holderDid: this.extractHolderDid(verificationResult),
      presentedTypes: this.presentedTypes(verificationResult),
      actorProof,
      verifiedAt: new Date().toISOString(),
    }
  }
}

export const stageProofService = new StageProofService()
