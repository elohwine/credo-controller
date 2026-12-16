/**
 * IdenEx Credentis - Workflow Management Controller
 *
 * Verifiable Trust Infrastructure for Africa's Digital Economy
 *
 * API endpoints for workflow management:
 * - Register custom workflows with action sequences
 * - Execute workflows (sync or async)
 * - Track run status and history
 * - Pause/resume workflows awaiting external input
 * - List available actions for workflow building
 *
 * @module controllers/workflow/WorkflowController
 * @copyright 2024-2026 IdenEx Credentis
 */

import type { RestMultiTenantAgentModules } from '../../cliAgent'
import type { Agent } from '@credo-ts/core'
import type { Request as ExRequest } from 'express'

import { Controller, Post, Put, Get, Delete, Route, Tags, Body, Path, Query, Request, Security } from 'tsoa'

import { StatusException } from '../../errors'
import { practiceVisibleTo } from '../../services/practiceRun'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { workflowRunRepository } from '../../persistence/WorkflowRunRepository'
import { orgWorkflowActorService } from '../../services/OrgWorkflowActorService'
import { orgWorkflowActorCredentialService } from '../../services/OrgWorkflowActorCredentialService'
import { proofActionForStage, type ProofVcActionKey } from '../../services/ProofVcPolicyService'
import {
  addsFilesForOthers,
  assertRunResume,
  assignedWorker,
  canAccessRun,
  createRunAccessCache,
  managesWork,
  membershipFor,
  resumeFieldsForRun,
} from '../../services/RunAccessPolicy'
import { WORKER_FILE_STEPS, stageAttachmentsOf, seesJobOffice, workerMayAddFiles, type StageAttachmentInput, type StageAttachmentResult } from '../../config/stageAttachment'
import { type ClientBillingInput, type JobClientBillingResult } from '../../config/jobClientInvoice'
import { type InvoiceEmailDraft, type InvoiceEmailInput, type InvoiceEmailRecord } from '../../config/jobInvoiceEmail'
import {
  workflowAuditService,
  type WorkflowAuditFormat,
  type WorkflowAuditResult,
} from '../../services/WorkflowAuditService'
import {
  workflowService,
  ExecuteWorkflowOptions,
  WorkflowExecutionResult,
  type JobBillingTerms,
} from '../../services/WorkflowService'
import { stageProofService, type EmbeddedPresentationResult } from '../../services/ssi/StageProofService'
import { ActionRegistry } from '../../services/workflow/ActionRegistry'
import { stageGateOf, stageGateReason } from '../../services/workflow/stageGate'
import {
  workflowHandoffService,
  type HandoffLink,
  type RunHandoffsView,
} from '../../services/workflow/WorkflowHandoffService'
import { FieldExecutionActions } from '../../services/workflow/actions/FieldExecutionActions'
import { failedVisitReasonLabel, type FailedVisit } from '../../config/failedVisit'
import type { JobSheetAnswer, JobSheetMaterial, JobSheetRecord, StoreSignature } from '../../config/jobSheet'
import { fieldJobSheetService } from '../../services/FieldJobSheetService'
import { attendanceReportOf, withoutListFiles } from '../../config/stageAttachment'
import { jobInvoiceEmailService } from '../../services/JobInvoiceEmailService'
import { jobAuditLogService } from '../../services/JobAuditLogService'
import { jobStatusLinkService } from '../../services/JobStatusLinkService'
import { dataUrlOf, hydrateStoredFiles } from '../../services/storage/storedFiles'
import { IdempotencyGuard } from '../../utils/IdempotencyGuard'
import { requireDeviceTrust } from '../../services/deviceAssertion'

interface StartHandoffBody {
  /** Hand-off key from GET runs/{runId}/handoffs (for example `field_quote_extra_work`). */
  key: string
  /** The fields that hand-off asks for (description, amount, …). */
  input?: Record<string, unknown>
}

/**
 * A step that needs the acting person to prove themselves from their wallet first.
 *
 * A job's sign-off and payout keep their own names (`acknowledgement`, `payout`). Every other
 * workflow names the step itself (`approve_requisition`, `release_funds`, or a step a template
 * declared for itself), so a workflow onboarded later is proof-gated the same way without a new
 * endpoint. Plain `string` because the step must cross the API boundary; the run itself says
 * which step it is waiting at, and anything else is refused with a plain message.
 */
type StageProofStage = string

interface StageProofRequestBody {
  stage: StageProofStage
}

interface StageProofRequestResponse {
  runId: string
  stage: StageProofStage
  requestId: string
  presentationRequestUrl: string
  fallbackRequestId?: string
  fallbackPresentationRequestUrl?: string
  verifierDid: string
  acceptedVcTypes: string[]
}

interface StageProofCompleteBody {
  stage: StageProofStage
  requestId: string
  notes?: string
  deviceAssertion?: {
    deviceKeyId: string
    nonce: string
    purpose: string
    signedAt: string
    signature: string
  }
}

interface StageProofEmbeddedWalletBody extends StageProofCompleteBody {
  presentationRequestUrl: string
  walletId: string
}

interface StageProofConfig {
  pauseReason: string
  actionKey: ProofVcActionKey
  stageAction: string
  /** The workflow whose "Who does what" names the person for this step. */
  workflowType: string
  presentationField: string
  idPrefix: string
  descriptorName: string
  purpose: string
  notesField: string
}

/** The two steps of a field job that were proof-gated before any workflow could name its own. */
const STAGE_PROOF_CONFIG: Record<'acknowledgement' | 'payout', StageProofConfig> = {
  acknowledgement: {
    pauseReason: 'await_acknowledgement',
    actionKey: 'field_ack',
    stageAction: 'acknowledge_execution',
    workflowType: 'field_execution_fept',
    presentationField: 'acknowledgementPresentation',
    idPrefix: 'job-signoff',
    descriptorName: 'Your staff card',
    purpose: 'Confirm you are the worker on this job, to close it.',
    notesField: 'ackNotes',
  },
  payout: {
    pauseReason: 'await_payout_release',
    actionKey: 'field_payout',
    stageAction: 'trigger_payout',
    workflowType: 'field_execution_fept',
    presentationField: 'releasePresentation',
    idPrefix: 'job-payout',
    descriptorName: 'Your role credential',
    purpose: 'Confirm you are the person this organization chose to release payment for finished work.',
    notesField: 'payoutNotes',
  },
}

/** Fields only the server may set on a resume submission. */
const SERVER_ONLY_RESUME_FIELDS = [
  'actedByUserId',
  'acknowledgementPresentation',
  'releasePresentation',
  'stagePresentation',
  'workerClose',
] as const

interface RegisterWorkflowRequest {
  id: string
  name: string
  category: string
  provider: string
  description?: string
  inputSchema?: any
  actions: Array<{
    action: string
    config?: any
  }>
}

interface ExecuteWorkflowRequest {
  async?: boolean
  triggerRef?: string
  [key: string]: any // Additional input data
}

@Route('workflows')
@Tags('Workflow Engine')
export class WorkflowController extends Controller {
  /**
   * Execute a workflow by ID
   */
  @Post('{workflowId}/execute')
  @Security('jwt', ['tenant'])
  public async executeWorkflow(
    @Path() workflowId: string,
    @Body() body: ExecuteWorkflowRequest,
    @Request() request: ExRequest,
  ): Promise<WorkflowExecutionResult> {
    try {
      const tenantId = (request as any).user?.tenantId || 'default'
      const { async: isAsync, triggerRef, ...input } = body

      const options: ExecuteWorkflowOptions = {
        triggerType: 'manual',
        triggerRef,
        async: isAsync,
      }

      const result = await workflowService.executeWorkflow(workflowId, input, tenantId, options)
      return result
    } catch (error: any) {
      this.setStatus(400)
      return { runId: '', status: 'failed', error: error.message }
    }
  }

  /**
   * Resume a paused workflow run
   */
  @Post('runs/{runId}/resume')
  @Security('jwt', ['tenant'])
  public async resumeWorkflow(
    @Path() runId: string,
    @Body() resumeData: any,
    @Request() request: ExRequest,
  ): Promise<WorkflowExecutionResult> {
    try {
      // The server decides who acted and whether a wallet proof was verified; a client cannot claim either.
      const submission = {
        ...((resumeData && typeof resumeData === 'object' ? resumeData : {}) as Record<string, unknown>),
      }
      for (const field of SERVER_ONLY_RESUME_FIELDS) delete submission[field]

      // Safe retry: the same step submitted twice (same x-idempotency-key) returns the first outcome
      // instead of running the next step again. Rejected submissions are not recorded, so a corrected
      // one goes through.
      const run = workflowRunRepository.findRunById(runId)
      if (!run || !canAccessRun((request as any).user, run)) throw new StatusException('Run not found', 404)
      const db = DatabaseManager.getDatabase()
      const idempotencyAction = `workflow-resume:${runId}:${(request as any).user.id}`
      const idempotency = IdempotencyGuard.guard(db, request, run.tenantId, idempotencyAction)
      if (idempotency.duplicate) return idempotency.response as WorkflowExecutionResult
      assertRunResume((request as any).user, run)
      const protectedFields = Object.keys(submission).filter((field) =>
        /^(assigneeId|assigneeUserId|receiverId|payoutUserId|requesterId|dispatcherId|jobActors|assignment|amount|currency|require[A-Z].*|_resumeData)$/.test(
          field,
        ),
      )
      if (protectedFields.length)
        throw new StatusException('Job configuration cannot be changed through a step submission.', 400)
      const allowedFields = resumeFieldsForRun(run)
      if (allowedFields && Object.keys(submission).some((field) => !allowedFields.includes(field))) {
        throw new StatusException('Submit only the fields for the current job step.', 400)
      }
      const result = await workflowService.resumeWorkflow(runId, submission, (request as any).user?.id)
      if (idempotency.key && result?.status !== 'failed') {
        IdempotencyGuard.record(db, idempotency.key, run.tenantId, idempotencyAction, result)
      }
      return result
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { runId, status: 'failed', error: error.message }
    }
  }

  /**
   * Try a failed run again from the step that failed (for example a courtesy message that
   * could not be sent). Only an owner/admin of the run's organization can do this.
   */
  @Post('runs/{runId}/retry')
  @Security('jwt', ['tenant'])
  public async retryWorkflow(@Path() runId: string, @Request() request: ExRequest): Promise<WorkflowExecutionResult> {
    try {
      const user = (request as any).user || {}
      const run = workflowRunRepository.findRunById(runId)
      if (!run || !canAccessRun(user, run)) throw new StatusException('Run not found', 404)
      if (!user.tenantId || run.tenantId !== String(user.tenantId)) {
        throw new StatusException('This job belongs to another organization.', 403)
      }
      const membership = DatabaseManager.getDatabase()
        .prepare(
          `SELECT role FROM org_memberships WHERE org_tenant_id = ? AND user_id = ? AND status = 'active' LIMIT 1`,
        )
        .get(run.tenantId, String(user.id || '')) as { role?: string } | undefined
      if (!['owner', 'admin'].includes(String(membership?.role || '').toLowerCase())) {
        throw new StatusException('Only an organization admin can retry a job.', 403)
      }
      return await workflowService.retryFailedRun(runId, String(user.id || '') || undefined)
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { runId, status: 'failed', error: error.message }
    }
  }

  // ── Wallet-proof guarded steps (sign-off, payout) ──────────────────────────────

  @Post('runs/{runId}/billing/retry')
  @Security('jwt', ['tenant'])
  public async retryClientBilling(
    @Path() runId: string,
    @Body() body: { clientName: string; clientPhone: string },
    @Request() request: ExRequest,
  ): Promise<WorkflowExecutionResult> {
    const user = (request as any).user || {}
    const run = workflowRunRepository.findRunById(runId)
    if (!run || !canAccessRun(user, run)) throw new StatusException('Run not found', 404)
    const membership = DatabaseManager.getDatabase()
      .prepare(`SELECT role FROM org_memberships WHERE org_tenant_id = ? AND user_id = ? AND status = 'active' LIMIT 1`)
      .get(run.tenantId, String(user.id || '')) as { role?: string } | undefined
    if (user.tenantId !== run.tenantId || !['owner', 'admin'].includes(String(membership?.role))) {
      throw new StatusException('Only an organization admin can retry client billing.', 403)
    }
    const db = DatabaseManager.getDatabase()
    const action = `retry-client-billing:${runId}`
    if (!IdempotencyGuard.extractKey(request)) throw new StatusException('Missing x-idempotency-key header', 400)
    const replay = IdempotencyGuard.guard(db, request, run.tenantId, action)
    if (replay.duplicate) return replay.response
    const result = await workflowService.retryClientBilling(runId, body.clientName, body.clientPhone, String(user.id))
    if (replay.key) IdempotencyGuard.record(db, replay.key, run.tenantId, action, result)
    return result
  }

  /**
   * Set or change a field job's price and how the client pays. Booked jobs arrive without a price;
   * this works at any stage until the bill is with the client. Owners and admins only.
   */
  @Put('runs/{runId}/billing')
  @Security('jwt', ['tenant'])
  public async setJobBilling(
    @Path() runId: string,
    @Body() body: JobBillingTerms,
    @Request() request: ExRequest,
  ): Promise<{ runId: string; status: string; billing: 'saved' | 'billed' | 'no_charge'; output?: any; error?: string }> {
    try {
      const user = (request as any).user || {}
      const run = workflowRunRepository.findRunById(runId)
      if (!run || !canAccessRun(user, run)) throw new StatusException('Run not found', 404)
      const membership = DatabaseManager.getDatabase()
        .prepare(`SELECT role FROM org_memberships WHERE org_tenant_id = ? AND user_id = ? AND status = 'active' LIMIT 1`)
        .get(run.tenantId, String(user.id || '')) as { role?: string } | undefined
      if (user.tenantId !== run.tenantId || !['owner', 'admin'].includes(String(membership?.role || '').toLowerCase())) {
        throw new StatusException('Only an organisation owner or admin can set the price.', 403)
      }
      const db = DatabaseManager.getDatabase()
      const action = `set-job-billing:${runId}`
      if (!IdempotencyGuard.extractKey(request)) throw new StatusException('Missing x-idempotency-key header', 400)
      const replay = IdempotencyGuard.guard(db, request, run.tenantId, action)
      if (replay.duplicate) return replay.response
      const result = await workflowService.setJobBilling(runId, body || {}, String(user.id || '') || undefined)
      if (replay.key) IdempotencyGuard.record(db, replay.key, run.tenantId, action, result)
      if (result.status !== 'failed') {
        const price = body?.noCharge
          ? 'No charge'
          : body?.amount !== undefined
            ? `${body.currency || ''} ${Number(body.amount).toFixed(2)}`.trim()
            : undefined
        jobAuditLogService.recordAction(run.tenantId, runId, 'priced', String(user.id || '') || undefined, price)
      }
      return result
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { runId, status: 'failed', billing: 'saved', error: error.message }
    }
  }

  /**
   * What this step asks for. A job's sign-off and payout keep their own settings; any other step
   * is read from the run itself, so a workflow that named its own step is gated the same way.
   */
  private stageConfig(stage: unknown, run?: { output?: unknown }): StageProofConfig {
    const named = String(stage || '').toLowerCase()
    const builtIn = STAGE_PROOF_CONFIG[named as 'acknowledgement' | 'payout']
    if (builtIn) return builtIn
    const state = (run?.output && typeof run.output === 'object' ? run.output : {}) as Record<string, unknown>
    const gate = stageGateOf(state)
    if (!gate || gate.stageAction !== named) {
      throw new StatusException(
        `This job is not waiting at a step called '${String(stage)}'. Open it again to see the step it is waiting for.`,
        400,
      )
    }
    if (gate.requestId) {
      throw new StatusException('This step is decided on its request. Open the request to decide it.', 409)
    }
    const words = gate.stageAction.replace(/_/g, ' ')
    return {
      pauseReason: stageGateReason(gate.stageAction),
      actionKey: proofActionForStage(gate.stageAction) || `stage:${gate.stageAction}`,
      stageAction: gate.stageAction,
      workflowType: gate.workflowType,
      presentationField: 'stagePresentation',
      idPrefix: `stage-${gate.stageAction.replace(/_/g, '-')}`,
      descriptorName: 'Your role credential',
      purpose: `Confirm you are the person this organization chose to ${words}.`,
      notesField: 'stageNotes',
    }
  }

  /**
   * The run must belong to the caller's organization, be waiting at the step, and the
   * caller must be the person chosen for it (or an owner/admin standing in).
   */
  private assertStageActor(request: ExRequest, runId: string, stage: StageProofStage) {
    const user = (request as any).user || {}
    const callerTenantId = String(user.tenantId || '')
    const callerUserId = String(user.id || '')
    const run = workflowRunRepository.findRunById(runId)
    if (!run || !canAccessRun(user, run)) throw new StatusException('Run not found', 404)
    if (!callerTenantId || run.tenantId !== callerTenantId) {
      throw new StatusException('This job belongs to another organization.', 403)
    }
    if (run.status !== 'paused') throw new StatusException('This job is not waiting for this step right now.', 409)
    const config = this.stageConfig(stage, run)
    const state = (run.output && typeof run.output === 'object' ? run.output : {}) as Record<string, any>
    if (String(state.pauseReason || '').toLowerCase() !== config.pauseReason) {
      throw new StatusException(
        stage === 'acknowledgement'
          ? 'The job is not ready to close yet. Take the after photos first.'
          : stage === 'payout'
            ? 'The job is not ready for payout yet. It must be signed off first.'
            : `This is not the step the work is waiting for right now.`,
        409,
      )
    }

    // Same answer the inbox and the wallet-proof check use: the person this job names, the
    // configured person, anyone holding the step's role, or an owner/admin standing in.
    const verdict = orgWorkflowActorService.mayAct({
      orgTenantId: run.tenantId,
      workflowType: config.workflowType,
      stageAction: config.stageAction,
      userId: callerUserId,
      namedUserId: stageProofService.namedPersonOnRun(run.id, config.stageAction),
    })
    if (!verdict.allowed) {
      throw new StatusException(
        stage === 'acknowledgement'
          ? 'Only the worker on this job, or an owner or admin when the worker cannot, closes it with a staff card.'
          : stage === 'payout'
            ? 'Only the person chosen to release payment (or an organization admin) can do this.'
            : 'Only the person this organization chose for this step (or an organization admin) can do this.',
        403,
      )
    }
    // The staff-card close waits for the worker's tick that the contractor attendance report is done.
    if (stage === 'acknowledgement') FieldExecutionActions.assertAttendanceReportDone(run)
    return { run, config, orgTenantId: run.tenantId, callerUserId }
  }

  private statusOf(error: any): number {
    return error instanceof StatusException ? (error as any).status || 400 : 400
  }

  /**
   * Start a wallet proof for a guarded step. Returns the request the wallet must answer.
   */
  @Post('runs/{runId}/proof/request')
  @Security('jwt', ['tenant'])
  public async createStageProofRequest(
    @Path() runId: string,
    @Body() body: StageProofRequestBody,
    @Request() request: ExRequest,
  ): Promise<StageProofRequestResponse | { error: string }> {
    try {
      const { config, orgTenantId, callerUserId } = this.assertStageActor(request, runId, body?.stage)
      // Closing a job needs the worker's staff card. A worker who never got one is sent it now,
      // so the share screen can tell them to accept it in Inbox instead of handing the job on.
      if (body?.stage === 'acknowledgement') {
        orgWorkflowActorCredentialService.ensureForOrganizationInBackground(orgTenantId, {
          userId: callerUserId,
          reason: 'staff_card_step',
        })
      }
      const verifierAgent = (request as any).agent as Agent<RestMultiTenantAgentModules>
      const proofRequest = await stageProofService.createStageProofRequest({
        verifierAgent,
        orgTenantId,
        actionKey: config.actionKey,
        reference: runId,
        idPrefix: config.idPrefix,
        descriptorName: config.descriptorName,
        purpose: config.purpose,
        workflowType: config.workflowType,
        holderUserId: callerUserId,
      })
      return { runId, stage: body.stage, ...proofRequest }
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /** Verify the answered proof, stamp it on the run, and move the job forward. */
  private async completeStageWithProof(
    request: ExRequest,
    runId: string,
    body: StageProofCompleteBody,
    submitted?: EmbeddedPresentationResult,
  ): Promise<WorkflowExecutionResult> {
    const { config, orgTenantId, callerUserId } = this.assertStageActor(request, runId, body?.stage)
    if (!body?.requestId) throw new StatusException('requestId is required', 400)
    // Whether this step needs the enrolled phone is the organization's own device-trust policy,
    // so a money step in any workflow is held to it, not only a job payout.
    requireDeviceTrust({
      request,
      orgTenantId,
      stageAction: config.stageAction,
      body,
      transaction: { runId, requestId: body.requestId },
    })

    // Idempotency: a retried completion (same proof request) returns the first outcome
    // instead of trying to move the job twice.
    const db = DatabaseManager.getDatabase()
    const idempotencyAction = `stage-proof:${body.stage}:${runId}`
    const idempotencyCheck = IdempotencyGuard.guard(db, request, orgTenantId, idempotencyAction)
    if (idempotencyCheck.duplicate) return idempotencyCheck.response as WorkflowExecutionResult
    const naturalReplayKey = `natural:stage-proof:${orgTenantId}:${runId}:${body.stage}:${body.requestId}`
    const naturalReplay = IdempotencyGuard.checkAndReturn(db, naturalReplayKey, orgTenantId, idempotencyAction)
    if (naturalReplay) return naturalReplay.response as WorkflowExecutionResult

    const verifierAgent = (request as any).agent as Agent<RestMultiTenantAgentModules>
    const verified = await stageProofService.verifyStageProof({
      verifierAgent,
      requestId: body.requestId,
      orgTenantId,
      actionKey: config.actionKey,
      submitted,
      workflowRunId: runId,
    })
    const submission: Record<string, unknown> = {
      [config.presentationField]: {
        id: verified.requestId,
        type: 'OpenID4VP',
        holderDid: verified.holderDid,
        presentedTypes: verified.presentedTypes,
        actorCredential: verified.actorProof.present && verified.actorProof.valid,
        verifiedAt: verified.verifiedAt,
        verifiedBy: 'server',
      },
    }
    if (body.notes) submission[config.notesField] = body.notes
    if (body.stage === 'acknowledgement') submission.receiverId = callerUserId
    const result = await workflowService.resumeWorkflow(runId, submission, callerUserId)
    if (idempotencyCheck.key) IdempotencyGuard.record(db, idempotencyCheck.key, orgTenantId, idempotencyAction, result)
    IdempotencyGuard.record(db, naturalReplayKey, orgTenantId, idempotencyAction, result)
    return result
  }

  /**
   * Finish a guarded step after the wallet answered the proof request (scan / open-in-app path).
   */
  @Post('runs/{runId}/proof/complete')
  @Security('jwt', ['tenant'])
  public async completeStageProof(
    @Path() runId: string,
    @Body() body: StageProofCompleteBody,
    @Request() request: ExRequest,
  ): Promise<WorkflowExecutionResult> {
    try {
      return await this.completeStageWithProof(request, runId, body)
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { runId, status: 'failed', error: error.message }
    }
  }

  /**
   * Answer the proof request from the caller's own wallet on this server, then finish the step.
   */
  @Post('runs/{runId}/proof/embedded-wallet')
  @Security('jwt', ['tenant'])
  public async completeStageProofWithEmbeddedWallet(
    @Path() runId: string,
    @Body() body: StageProofEmbeddedWalletBody,
    @Request() request: ExRequest,
  ): Promise<WorkflowExecutionResult> {
    try {
      if (!body?.requestId || !body?.presentationRequestUrl || !body?.walletId) {
        throw new StatusException('requestId, presentationRequestUrl and walletId are required', 400)
      }
      // Check the step and the actor before touching the wallet.
      const { config, orgTenantId, callerUserId } = this.assertStageActor(request, runId, body.stage)
      const submitted = await stageProofService
        .presentFromEmbeddedWallet({
          request,
          walletId: body.walletId,
          presentationRequestUrl: body.presentationRequestUrl,
          stageAction: config.stageAction,
          workflowRunId: runId,
        })
        .catch(async (error: any) => {
          if (!/does not hold a credential/.test(String(error?.message))) throw error
          // No staff card that fits: send it, and say what to do. The step stays with this person.
          const sent = await orgWorkflowActorCredentialService.ensureForOrganization(orgTenantId, {
            userId: callerUserId,
            reason: 'staff_card_step',
          })
          const inInbox =
            sent.offered.length > 0 || sent.alreadyCovered.some((item) => item.outcome === 'already_offered')
          throw new StatusException(
            inInbox
              ? body.stage === 'acknowledgement'
                ? 'Your staff card is in your Inbox. Accept it, then close the job with it.'
                : 'Your staff card is in your Inbox. Accept it, then share it here to finish this step.'
              : 'Your staff card cannot be used: it may have been withdrawn or have run out. Ask the office to send it again from People, then accept it in your Inbox.',
            409,
          )
        })
      return await this.completeStageWithProof(request, runId, body, submitted)
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { runId, status: 'failed', error: error.message }
    }
  }

  /**
   * Move a waiting job to another available member without advancing the stage.
   * A job nobody has yet is given to them through its assign step instead.
   * `unchanged` is true when the person already had the job, so the screen can say so.
   */
  @Post('runs/{runId}/reassign')
  @Security('jwt', ['tenant'])
  public async reassignRun(
    @Path() runId: string,
    @Body() body: { assigneeUserId: string },
    @Request() request: ExRequest,
  ): Promise<
    | {
        assigneeId?: string
        workflowStage?: string
        pauseReason?: string
        assignmentRecord?: string
        unassigned?: boolean
        unchanged?: boolean
      }
    | { error: string }
  > {
    try {
      const actedByUserId = (request as any).user?.id
      const callerTenantId = (request as any).user?.tenantId
      const run = workflowRunRepository.findRunById(runId)
      if (!run) throw new Error(`Run not found: ${runId}`)
      if (!callerTenantId || run.tenantId !== callerTenantId) {
        this.setStatus(403)
        return { error: 'This job belongs to another organization.' }
      }
      // Moving a job is an organization-admin decision. Workers and other members never reassign.
      const membership = DatabaseManager.getDatabase()
        .prepare(
          `SELECT role FROM org_memberships WHERE org_tenant_id = ? AND user_id = ? AND status = 'active' LIMIT 1`,
        )
        .get(run.tenantId, actedByUserId) as { role?: string } | undefined
      const role = String(membership?.role || '').toLowerCase()
      if (!['owner', 'admin'].includes(role)) {
        this.setStatus(403)
        return { error: 'Only an owner or admin can give out or move a job.' }
      }
      const moved = await workflowService.reassignRun(runId, body?.assigneeUserId, actedByUserId)
      if (!moved.unchanged) {
        if (moved.unassigned) {
          const previous = jobAuditLogService.memberName(run.tenantId, moved.previousAssigneeId)
          jobAuditLogService.recordAction(
            run.tenantId,
            runId,
            'unassigned',
            actedByUserId,
            previous ? `Removed ${previous}` : undefined,
          )
        } else {
          const to = jobAuditLogService.memberName(run.tenantId, body?.assigneeUserId)
          jobAuditLogService.recordAction(run.tenantId, runId, 'reassigned', actedByUserId, to ? `To ${to}` : undefined)
        }
      }
      return moved
    } catch (error: any) {
      this.setStatus(error instanceof StatusException ? error.status : 400)
      return { error: error.message }
    }
  }

  @Post('runs/{runId}/assignment-record/replace')
  @Security('jwt', ['tenant'])
  public async replaceAssignmentRecord(
    @Path() runId: string,
    @Request() request: ExRequest,
  ): Promise<{ offerId: string }> {
    const user = (request as any).user || {}
    const run = workflowRunRepository.findRunById(runId)
    if (!run || run.tenantId !== user.tenantId) throw new StatusException('Run not found', 404)
    const membership = DatabaseManager.getDatabase()
      .prepare(`SELECT role FROM org_memberships WHERE org_tenant_id = ? AND user_id = ? AND status = 'active' LIMIT 1`)
      .get(run.tenantId, String(user.id || '')) as { role?: string } | undefined
    if (!['owner', 'admin'].includes(String(membership?.role)))
      throw new StatusException('Only an organization owner or admin can replace an assignment record.', 403)
    return FieldExecutionActions.replaceLegacyAssignmentRecord(runId, String(user.id))
  }

  /**
   * The organisation sorted out a safety hold the worker raised. Marks the hold resolved and
   * tells the worker to redo the safety check. Owner/admin or the person chosen for
   * "sorting out safety holds" (Who does what) may do this; the worker who raised it may not.
   */
  @Post('runs/{runId}/holds/{holdId}/resolve')
  @Security('jwt', ['tenant'])
  public async resolveSafetyHold(
    @Path() runId: string,
    @Path() holdId: string,
    @Body() body: { note: string },
    @Request() request: ExRequest,
  ): Promise<
    | { holdId: string; status: string; resolvedAt?: string; resolvedBy?: string; resolutionNote?: string }
    | { error: string }
  > {
    try {
      const user = (request as any).user || {}
      const callerUserId = String(user.id || '')
      const callerTenantId = String(user.tenantId || '')
      const run = workflowRunRepository.findRunById(runId)
      if (!run) throw new StatusException(`Run not found: ${runId}`, 404)
      if (!callerTenantId || run.tenantId !== callerTenantId) {
        throw new StatusException('This job belongs to another organization.', 403)
      }
      const verdict = orgWorkflowActorService.mayAct({
        orgTenantId: run.tenantId,
        workflowType: 'field_execution_fept',
        stageAction: 'resolve_safety_hold',
        userId: callerUserId,
      })
      if (!verdict.allowed) {
        throw new StatusException(
          'Only an organization admin or the person chosen to sort out safety holds can do this.',
          403,
        )
      }
      // An owner/admin may resolve a hold they raised themselves; anyone else may not.
      const membership = DatabaseManager.getDatabase()
        .prepare(
          `SELECT role FROM org_memberships WHERE org_tenant_id = ? AND user_id = ? AND status = 'active' LIMIT 1`,
        )
        .get(run.tenantId, callerUserId) as { role?: string } | undefined
      const isAdmin = ['owner', 'admin'].includes(String(membership?.role || '').toLowerCase())
      const state = (run.output && typeof run.output === 'object' ? run.output : {}) as Record<string, any>
      const raisedBy = String(
        (Array.isArray(state.checkpointBlocks) ? state.checkpointBlocks : []).find(
          (h: any) => String(h?.id || '') === holdId,
        )?.by || '',
      )
      if (raisedBy && raisedBy === callerUserId && !isAdmin) {
        throw new StatusException('The person who raised a safety hold cannot mark it resolved.', 403)
      }

      // Safe retry: the same resolution twice returns the first outcome.
      const db = DatabaseManager.getDatabase()
      const action = `safety-hold-resolve:${runId}`
      const idempotency = IdempotencyGuard.guard(db, request, run.tenantId, action)
      if (idempotency.duplicate) return idempotency.response
      const naturalKey = `natural:safety-hold-resolve:${run.tenantId}:${runId}:${holdId}`
      const replay = IdempotencyGuard.checkAndReturn(db, naturalKey, run.tenantId, action)
      if (replay) return replay.response

      const result = workflowService.resolveSafetyHold(
        runId,
        holdId,
        String(body?.note || ''),
        callerUserId || undefined,
      )
      if (idempotency.key) IdempotencyGuard.record(db, idempotency.key, run.tenantId, action, result)
      IdempotencyGuard.record(db, naturalKey, run.tenantId, action, result)
      jobAuditLogService.recordAction(run.tenantId, runId, 'hold_resolved', callerUserId || undefined, body?.note)
      return result
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /** The job's worker, or whoever books jobs (dispatcher, manager, owner, admin). */
  private mayBookJob(run: { tenantId: string }, userId: string): boolean {
    return orgWorkflowActorService.mayAct({
      orgTenantId: run.tenantId,
      workflowType: 'field_execution_fept',
      stageAction: 'dispatch_job',
      userId,
    }).allowed
  }

  /**
   * The visit could not be finished (no access, store closed, parts needed…). The job's worker
   * reports it from site, or the office logs it for them. The job waits for a re-booking.
   */
  @Post('runs/{runId}/failed-visit')
  @Security('jwt', ['tenant'])
  public async reportFailedVisit(
    @Path() runId: string,
    @Body() body: { reason: string; note?: string },
    @Request() request: ExRequest,
  ): Promise<{ visit: FailedVisit; created: boolean } | { error: string }> {
    try {
      const user = (request as any).user || {}
      const callerUserId = String(user.id || '')
      const run = workflowRunRepository.findRunById(runId)
      if (!run || !canAccessRun(user, run)) throw new StatusException(`Run not found: ${runId}`, 404)
      const state = (run.output && typeof run.output === 'object' ? run.output : {}) as Record<string, any>
      const assigneeId = String(state.assignment?.assigneeId || (run.input as any)?.assigneeId || '')
      if (!callerUserId || (assigneeId !== callerUserId && !this.mayBookJob(run, callerUserId))) {
        throw new StatusException('Only the worker on this job or the person who books jobs can report a failed visit.', 403)
      }
      const reported = workflowService.reportFailedVisit(
        runId,
        { reason: String(body?.reason || ''), note: body?.note },
        callerUserId,
      )
      if (reported.created) {
        const why = [failedVisitReasonLabel(reported.visit?.reason), body?.note].filter(Boolean).join(' — ')
        jobAuditLogService.recordAction(run.tenantId, runId, 'failed_visit', callerUserId, why)
      }
      return reported
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /** Give a failed visit a new date, and optionally another worker or van. */
  @Post('runs/{runId}/failed-visits/{visitId}/rebook')
  @Security('jwt', ['tenant'])
  public async rebookFailedVisit(
    @Path() runId: string,
    @Path() visitId: string,
    @Body() body: { scheduledDate: string; assigneeUserId?: string; vanId?: string; note?: string },
    @Request() request: ExRequest,
  ): Promise<{ visit: FailedVisit; scheduledDate: string } | { error: string }> {
    try {
      const user = (request as any).user || {}
      const callerUserId = String(user.id || '')
      const run = workflowRunRepository.findRunById(runId)
      if (!run) throw new StatusException(`Run not found: ${runId}`, 404)
      if (!user.tenantId || run.tenantId !== user.tenantId) {
        throw new StatusException('This job belongs to another organization.', 403)
      }
      if (!callerUserId || !this.mayBookJob(run, callerUserId)) {
        throw new StatusException('Only the person who books jobs, or an organization admin, can re-book a job.', 403)
      }
      const rebooked = await workflowService.rebookFailedVisit(
        runId,
        visitId,
        {
          scheduledDate: String(body?.scheduledDate || ''),
          assigneeUserId: body?.assigneeUserId,
          vanId: body?.vanId,
          note: body?.note,
        },
        callerUserId,
      )
      const worker = jobAuditLogService.memberName(run.tenantId, body?.assigneeUserId)
      jobAuditLogService.recordAction(
        run.tenantId,
        runId,
        'rebooked',
        callerUserId,
        [`For ${rebooked.scheduledDate}`, worker && `with ${worker}`].filter(Boolean).join(' '),
      )
      return rebooked
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /** The worker on the job, or whoever books jobs; the run must be in the caller's organisation. */
  private onJobOrBooks(request: ExRequest, runId: string, what: string) {
    const user = (request as any).user || {}
    const callerUserId = String(user.id || '')
    const run = workflowRunRepository.findRunById(runId)
    if (!run || !canAccessRun(user, run)) throw new StatusException(`Run not found: ${runId}`, 404)
    const state = (run.output && typeof run.output === 'object' ? run.output : {}) as Record<string, any>
    const assigneeId = String(state.assignment?.assigneeId || (run.input as any)?.assigneeId || '')
    if (!callerUserId || (assigneeId !== callerUserId && !this.mayBookJob(run, callerUserId))) {
      throw new StatusException(`Only the worker on this job or the person who books jobs can ${what}.`, 403)
    }
    return { run, callerUserId }
  }

  /** The sheet for this job's problem type: checks, measurements and notes, plus what is saved. */
  @Get('runs/{runId}/job-sheet')
  @Security('jwt', ['tenant'])
  public async getJobSheet(@Path() runId: string, @Request() request: ExRequest) {
    try {
      const { run } = this.onJobOrBooks(request, runId, 'open the job sheet')
      const state = (run.output && typeof run.output === 'object' ? run.output : {}) as Record<string, any>
      const input = (state.workflowInput || run.input || {}) as Record<string, any>
      return { sheet: fieldJobSheetService.sheetFor(run.tenantId, input.problemType), saved: state.jobSheet || null }
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  @Post('runs/{runId}/job-sheet')
  @Security('jwt', ['tenant'])
  public async saveJobSheet(
    @Path() runId: string,
    @Body() body: { answers?: Record<string, JobSheetAnswer>; materials?: JobSheetMaterial[] },
    @Request() request: ExRequest,
  ): Promise<JobSheetRecord | { error: string }> {
    try {
      const { run, callerUserId } = this.onJobOrBooks(request, runId, 'fill in the job sheet')
      return fieldJobSheetService.saveJobSheet(run.tenantId, runId, body || {}, callerUserId)
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /** The store person signs on the worker's phone to say the work was done. */
  @Post('runs/{runId}/store-signature')
  @Security('jwt', ['tenant'])
  public async saveStoreSignature(
    @Path() runId: string,
    @Body() body: { signerName: string; signerRole?: string; imageDataUrl: string },
    @Request() request: ExRequest,
  ): Promise<StoreSignature | { error: string }> {
    try {
      const { run, callerUserId } = this.onJobOrBooks(request, runId, 'take the store signature')
      return fieldJobSheetService.saveStoreSignature(run.tenantId, runId, body || ({} as any), callerUserId)
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /**
   * Only the worker on the job closes it, after the after photos, with their staff card. This
   * moves a job still at the old work review on to that close; `needsStaffCard` says the staff
   * card share (`proof/request` with `stage: acknowledgement`) is next. An owner or admin may close it
   * with their own staff card when the worker cannot; anyone else is refused.
   * A store order then waits for the completion email (the attendance report), which marks it done.
   */
  @Post('runs/{runId}/close')
  @Security('jwt', ['tenant'])
  public async closeJob(
    @Path() runId: string,
    @Request() request: ExRequest,
  ): Promise<{ status: string; pauseReason?: string; needsStaffCard: boolean } | { error: string }> {
    try {
      const user = (request as any).user || {}
      const run = workflowRunRepository.findRunById(runId)
      if (!run || !user.tenantId || run.tenantId !== user.tenantId || !canAccessRun(user, run)) {
        throw new StatusException('Run not found', 404)
      }
      const role = membershipFor(run.tenantId, String(user.id || ''))?.role
      return await FieldExecutionActions.closeByWorker(runId, String(user.id || ''), {
        officeClose: role === 'owner' || role === 'admin',
      })
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /**
   * The worker on the job ticks (or unticks) "I have completed the contractor attendance report."
   * It is kept on the job with who and when, so the office can see it. Closing the job with the
   * staff card is refused until it is ticked, when the purchase order carries an attendance code.
   * The worker ticks their own report. An owner, admin or manager may tick it for a worker who
   * cannot; the tick is then recorded as the office's (`office`, `forWorker`).
   */
  @Post('runs/{runId}/attendance-report')
  @Security('jwt', ['tenant'])
  public async setAttendanceReport(
    @Path() runId: string,
    @Body() body: { done: boolean },
    @Request() request: ExRequest,
  ): Promise<{ tickRequired: boolean; done?: { done: true; by: string; at: string } } | { error: string }> {
    try {
      const user = (request as any).user || {}
      const run = workflowRunRepository.findRunById(runId)
      if (!run || !user.tenantId || run.tenantId !== user.tenantId || !canAccessRun(user, run)) {
        throw new StatusException('Run not found', 404)
      }
      // An owner, admin or supervisor may tick for a worker who cannot (recorded as the office's tick).
      const officeTick = managesWork(membershipFor(run.tenantId, String(user.id || '')))
      return FieldExecutionActions.tickAttendanceReport(runId, String(user.id || ''), body?.done === true, { officeTick })
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /**
   * While a store order waits for the Lidl completion email, an owner or admin can mark that email
   * as received (or say it is not needed with a reason) so the job does not stay stuck.
   */
  @Post('runs/{runId}/completion-email')
  @Security('jwt', ['tenant'])
  public async setCompletionEmail(
    @Path() runId: string,
    @Body() body: { filename?: string; waived?: boolean; reason?: string },
    @Request() request: ExRequest,
  ): Promise<{ status: string; pauseReason?: string } | { error: string }> {
    try {
      const user = (request as any).user || {}
      const run = workflowRunRepository.findRunById(runId)
      if (!run || !user.tenantId || run.tenantId !== user.tenantId || !canAccessRun(user, run)) {
        throw new StatusException('Run not found', 404)
      }
      const role = String(membershipFor(run.tenantId, String(user.id || ''))?.role || '').toLowerCase()
      if (role !== 'owner' && role !== 'admin') {
        throw new StatusException('Only an owner or admin can clear the completion email wait.', 403)
      }
      return await FieldExecutionActions.officeCompletionEmail(runId, {
        filename: body?.filename,
        waived: body?.waived === true,
        reason: body?.reason,
        byUserId: String(user.id || ''),
      })
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /**
   * Add a photo, PO or receipt to one step of a job for someone who could not add it. Owners,
   * admins, supervisors and whoever books jobs. Set `finishStep` to finish the photo or receipt
   * step the job is waiting at with these files.
   */
  @Post('runs/{runId}/attachments')
  @Security('jwt', ['tenant'])
  public async addStageAttachments(
    @Path() runId: string,
    @Body() body: StageAttachmentInput,
    @Request() request: ExRequest,
  ): Promise<StageAttachmentResult | { error: string }> {
    try {
      const user = (request as any).user || {}
      const callerUserId = String(user.id || '')
      const run = workflowRunRepository.findRunById(runId)
      if (!run || !user.tenantId || run.tenantId !== user.tenantId || !canAccessRun(user, run)) {
        throw new StatusException('Run not found', 404)
      }
      const office =
        callerUserId === run.tenantId ||
        addsFilesForOthers(membershipFor(run.tenantId, callerUserId)) ||
        this.mayBookJob(run, callerUserId)
      // The worker on the job can add more photos and receipts to its steps until it is signed off.
      const ownJob = !office && Boolean(callerUserId) && assignedWorker(run) === callerUserId
      if (!office && !ownJob) {
        throw new StatusException(
          'Only an owner, an admin, a supervisor, the person who books jobs or the worker on the job can add files.',
          403,
        )
      }
      if (ownJob && !workerMayAddFiles(run.output, run.status)) {
        throw new StatusException('This job is signed off, so photos can no longer be added. Ask the office.', 403)
      }
      if (ownJob && !WORKER_FILE_STEPS.some((step) => step.value === String(body?.stage || '').toUpperCase())) {
        throw new StatusException('Add photos to the before photos or after photos step.', 403)
      }
      // The worker adds to the step as evidence only; the client's purchase order stays with the office.
      // Files from the office never finish the worker's step for them: the worker is there.
      const input = ownJob
        ? { ...(body || ({} as StageAttachmentInput)), finishStep: false, purpose: undefined }
        : {
            ...(body || ({} as StageAttachmentInput)),
            finishStep: Boolean(body?.finishStep) && assignedWorker(run) === callerUserId,
          }
      const result = await fieldJobSheetService.addStageAttachments(run.tenantId, runId, input, callerUserId)
      // The phone that sent the files does not need them back: an 8 MB file would download again on a slow link.
      return {
        ...result,
        attachments: result.attachments.map((file) => (String(file.fileUri).startsWith('data:') ? { ...file, fileUri: '' } : file)),
      }
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /**
   * Archive or restore one or more field jobs to clean up the working board. Office roles only.
   * Never deletes a job or its audit trail.
   */
  @Post('runs/archive')
  @Security('jwt', ['tenant'])
  public archiveRuns(
    @Body() body: { runIds: string[]; archived: boolean },
    @Request() request: ExRequest,
  ): { updated: number; archived: boolean; runIds: string[] } | { error: string } {
    try {
      const user = (request as any).user || {}
      const tenantId = String(user.tenantId || '').trim()
      const callerUserId = String(user.id || '').trim()
      if (!tenantId) throw new StatusException('Select an organization first.', 400)
      const membership = membershipFor(tenantId, callerUserId)
      if (callerUserId !== tenantId && !seesJobOffice(membership?.role)) {
        throw new StatusException('Only the office can archive or restore jobs.', 403)
      }
      const runIds = Array.isArray(body?.runIds) ? body.runIds.map((id) => String(id || '').trim()).filter(Boolean) : []
      if (runIds.length === 0) throw new StatusException('Choose at least one job.', 400)
      return fieldJobSheetService.archiveJobs(tenantId, runIds, body?.archived !== false, callerUserId)
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /**
   * Pin or flag a field job on the working board. Office roles only. Never deletes the job.
   */
  @Post('runs/{runId}/board-flags')
  @Security('jwt', ['tenant'])
  public setBoardFlags(
    @Path() runId: string,
    @Body() body: { pinned?: boolean; followUp?: boolean },
    @Request() request: ExRequest,
  ): { runId: string; pinnedAt?: string; followUpAt?: string } | { error: string } {
    try {
      const user = (request as any).user || {}
      const tenantId = String(user.tenantId || '').trim()
      const callerUserId = String(user.id || '').trim()
      if (!tenantId) throw new StatusException('Select an organization first.', 400)
      const membership = membershipFor(tenantId, callerUserId)
      if (callerUserId !== tenantId && !seesJobOffice(membership?.role)) {
        throw new StatusException('Only the office can pin or flag a job.', 403)
      }
      if (body?.pinned === undefined && body?.followUp === undefined) {
        throw new StatusException('Choose pin or follow-up.', 400)
      }
      return fieldJobSheetService.setBoardFlags(tenantId, runId, body || {}, callerUserId)
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /**
   * The client billing section of this job: the client, the amount, and the invoice made outside (the provider,
   * the external invoice ref and, when chosen, the PDF). The office only, at any time before the job is cancelled.
   * With an amount, the job invoice is a client receivable under Money in; it does not move the job.
   */
  @Post('runs/{runId}/client-invoice')
  @Security('jwt', ['tenant'])
  public recordClientInvoice(
    @Path() runId: string,
    @Body() body: ClientBillingInput,
    @Request() request: ExRequest,
  ): JobClientBillingResult | { error: string } {
    try {
      const user = (request as any).user || {}
      const callerUserId = String(user.id || '')
      const run = workflowRunRepository.findRunById(runId)
      if (!run || !user.tenantId || run.tenantId !== user.tenantId || !canAccessRun(user, run)) {
        throw new StatusException('Run not found', 404)
      }
      const membership = membershipFor(run.tenantId, callerUserId)
      if (callerUserId !== run.tenantId && !seesJobOffice(membership?.role)) {
        throw new StatusException('Only the office can record the invoice.', 403)
      }
      return fieldJobSheetService.saveClientBilling(run.tenantId, runId, body || {}, callerUserId)
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /** The office's run, or why not. The invoicing email is the office's, like the invoice itself. */
  private officeRun(runId: string, request: ExRequest, words: string) {
    const user = (request as any).user || {}
    const callerUserId = String(user.id || '')
    const run = workflowRunRepository.findRunById(runId)
    if (!run || !user.tenantId || run.tenantId !== user.tenantId || !canAccessRun(user, run)) {
      throw new StatusException('Run not found', 404)
    }
    const membership = membershipFor(run.tenantId, callerUserId)
    if (callerUserId !== run.tenantId && !seesJobOffice(membership?.role)) throw new StatusException(words, 403)
    return { run, callerUserId }
  }

  /** Who the invoicing email goes to, its subject and message, whether the jobs mailbox can send, and what was sent. */
  @Get('runs/{runId}/invoice-email')
  @Security('jwt', ['tenant'])
  public invoiceEmailDraft(@Path() runId: string, @Request() request: ExRequest): InvoiceEmailDraft | { error: string } {
    try {
      const { run } = this.officeRun(runId, request, 'Only the office can email the invoice.')
      return jobInvoiceEmailService.draft(run.tenantId, runId)
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /**
   * Email the invoice, the purchase order and the evidence pack from the jobs mailbox. The office only.
   * The same `requestId` sends once.
   */
  @Post('runs/{runId}/invoice-email')
  @Security('jwt', ['tenant'])
  public async sendInvoiceEmail(
    @Path() runId: string,
    @Body() body: InvoiceEmailInput,
    @Request() request: ExRequest,
  ): Promise<(InvoiceEmailRecord & { alreadySent?: boolean }) | { error: string }> {
    try {
      const { run, callerUserId } = this.officeRun(runId, request, 'Only the office can email the invoice.')
      return await jobInvoiceEmailService.send(run.tenantId, runId, body, callerUserId)
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /** A link the client opens to follow this job without an account. */
  @Post('runs/{runId}/status-link')
  @Security('jwt', ['tenant'])
  public async createStatusLink(@Path() runId: string, @Request() request: ExRequest) {
    try {
      const user = (request as any).user || {}
      const run = workflowRunRepository.findRunById(runId)
      if (!run || !user.tenantId || run.tenantId !== user.tenantId) throw new StatusException(`Run not found: ${runId}`, 404)
      if (!this.mayBookJob(run, String(user.id || ''))) {
        throw new StatusException('Only the person who books jobs, or an organization admin, can share a job.', 403)
      }
      return jobStatusLinkService.create(run.tenantId, runId, String(user.id))
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /** Switch off every link sent for this job. */
  @Delete('runs/{runId}/status-link')
  @Security('jwt', ['tenant'])
  public async revokeStatusLinks(@Path() runId: string, @Request() request: ExRequest) {
    try {
      const user = (request as any).user || {}
      const run = workflowRunRepository.findRunById(runId)
      if (!run || !user.tenantId || run.tenantId !== user.tenantId) throw new StatusException(`Run not found: ${runId}`, 404)
      if (!this.mayBookJob(run, String(user.id || ''))) {
        throw new StatusException('Only the person who books jobs, or an organization admin, can switch off a link.', 403)
      }
      return { revoked: jobStatusLinkService.revokeAll(run.tenantId, runId) }
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  // ── Hand-offs: a job starts another procedure and waits for it ─────────────────

  /** The run must belong to the caller's organization; returns it with the caller's role. */
  private runForCaller(request: ExRequest, runId: string) {
    const user = (request as any).user || {}
    const run = workflowRunRepository.findRunById(runId)
    if (!run || !canAccessRun(user, run)) throw new StatusException('Run not found', 404)
    const membership = DatabaseManager.getDatabase()
      .prepare(
        `SELECT m.role, r.permissions
           FROM org_memberships m
           LEFT JOIN organizations o ON o.tenant_id = m.org_tenant_id
           LEFT JOIN roles r ON r.organization_id = o.id AND r.membership_role = m.role
          WHERE m.org_tenant_id = ? AND m.user_id = ? AND m.status = 'active'
          LIMIT 1`,
      )
      .get(run.tenantId, String(user.id || '')) as { role?: string; permissions?: string } | undefined
    let permissions: string[] = []
    try {
      permissions = membership?.permissions ? JSON.parse(membership.permissions) : []
    } catch {
      permissions = []
    }
    return {
      run,
      userId: String(user.id || ''),
      role: String(membership?.role || '').toLowerCase(),
      permissions,
    }
  }

  /**
   * What this job can start right now (per the organization's choices), what it already
   * started, and whether it is waiting for any of them.
   */
  @Get('runs/{runId}/handoffs')
  @Security('jwt', ['tenant'])
  public async getRunHandoffs(
    @Path() runId: string,
    @Request() request: ExRequest,
  ): Promise<RunHandoffsView | { error: string }> {
    try {
      const { run } = this.runForCaller(request, runId)
      return workflowHandoffService.viewFor(run)
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /**
   * A tenant-scoped, read-only audit projection. Timeline, table and report exports use
   * these same normalized rows so their dates, actors and evidence cannot drift.
   */
  @Get('runs/{runId}/audit')
  @Security('jwt', ['tenant'])
  public async getRunAudit(
    @Path() runId: string,
    @Request() request: ExRequest,
    @Query() status?: string,
    @Query() event?: string,
    @Query() from?: string,
    @Query() to?: string,
    @Query() format: WorkflowAuditFormat = 'json',
  ): Promise<WorkflowAuditResult | { error: string }> {
    try {
      const { run, userId, role, permissions } = this.runForCaller(request, runId)
      const input = (run.input && typeof run.input === 'object' ? run.input : {}) as Record<string, any>
      const state = (run.output && typeof run.output === 'object' ? run.output : {}) as Record<string, any>
      const isInvolved = [
        String(state.assignment?.assigneeId || input.assigneeId || ''),
        String(input.receiverId || ''),
        String(input.requesterId || ''),
      ].includes(userId)
      const canAudit = ['owner', 'admin'].includes(role) || permissions.includes('audit.read') || isInvolved
      if (!canAudit) throw new StatusException('You do not have permission to view this audit trail.', 403)
      if (format === 'csv' && !['owner', 'admin'].includes(role) && !permissions.includes('report.read')) {
        throw new StatusException('You do not have permission to export reports.', 403)
      }
      const result = workflowAuditService.readRun(runId, run.tenantId, { status, event, from, to, format })!
      if (format === 'csv' && request.res) {
        const filename = `job-audit-${runId.slice(0, 8)}.csv`
        request.res.status(200)
        request.res.setHeader('Content-Type', 'text/csv; charset=utf-8')
        request.res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
        request.res.send(result.csv || '')
      }
      return result
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /**
   * Start a hand-off from this job (for example a quote for extra work). Allowed for the
   * assigned worker, the people chosen for its steps, and organization owners/admins.
   */
  @Post('runs/{runId}/handoffs')
  @Security('jwt', ['tenant'])
  public async startRunHandoff(
    @Path() runId: string,
    @Body() body: StartHandoffBody,
    @Request() request: ExRequest,
  ): Promise<HandoffLink | { error: string }> {
    try {
      const { run, userId, role } = this.runForCaller(request, runId)
      if (!body?.key) throw new StatusException('key is required', 400)
      const input = (run.input && typeof run.input === 'object' ? run.input : {}) as Record<string, any>
      const state = (run.output && typeof run.output === 'object' ? run.output : {}) as Record<string, any>
      const assignee = String(state.assignment?.assigneeId || input.assigneeId || '')
      const isInvolved = [assignee, String(input.receiverId || ''), String(input.requesterId || '')].includes(userId)
      if (!['owner', 'admin'].includes(role) && !isInvolved) {
        throw new StatusException('Only people working on this job or an organization admin can start this.', 403)
      }

      const db = DatabaseManager.getDatabase()
      const action = `workflow-handoff:${runId}:${body.key}`
      const idempotency = IdempotencyGuard.guard(db, request, run.tenantId, action)
      if (idempotency.duplicate) return idempotency.response as HandoffLink

      const link = await workflowHandoffService.start({
        runId,
        key: body.key,
        provided: body.input && typeof body.input === 'object' ? body.input : {},
        actedByUserId: userId,
        mode: 'manual',
      })
      if (idempotency.key) IdempotencyGuard.record(db, idempotency.key, run.tenantId, action, link)
      return link
    } catch (error: any) {
      this.setStatus(this.statusOf(error))
      return { error: error.message }
    }
  }

  /**
   * One photo, signature or file of a job, for a screen that shows thumbnails as they arrive. `fileKey`
   * is the id of a file added to a step, or a path the job list gave under `omittedFiles`
   * (for example `evidenceBefore.photoUri`). Same access as the job itself.
   */
  @Get('runs/{runId}/files/{fileKey}')
  @Security('jwt', ['tenant'])
  public async getRunFile(
    @Path() runId: string,
    @Path() fileKey: string,
    @Request() request: ExRequest,
  ): Promise<{ fileKey: string; fileUri: string } | { error: string }> {
    try {
      const { run } = this.runForCaller(request, runId)
      const key = decodeURIComponent(fileKey)
      const output = (run.output || {}) as Record<string, any>
      const added = stageAttachmentsOf(output).find((file) => file.id === key)
      const value = added
        ? added.fileUri
        : /^[A-Za-z0-9_.-]{1,120}$/.test(key)
          ? key.split('.').reduce<any>((at, part) => (at && typeof at === 'object' ? at[part] : undefined), output)
          : undefined
      const fileUri = await dataUrlOf(value)
      if (!fileUri) {
        this.setStatus(404)
        return { error: 'That file is not on this job.' }
      }
      return { fileKey: key, fileUri }
    } catch (error: any) {
      this.setStatus(this.statusOf(error) || 404)
      return { error: error.message }
    }
  }

  /**
   * A job with a purchase order PDF whose code was never saved reads it again. At the close step the
   * code and the tick are needed now, so the open waits a few seconds for it; anywhere else it is read
   * in the background and the next open shows it.
   */
  private async withPoCodeRecovered<T extends { id: string; tenantId: string; input?: any; output?: any }>(run: T): Promise<T> {
    const state = (run.output || {}) as Record<string, any>
    const report = attendanceReportOf(state, state.workflowInput || run.input || {})
    if (!report.hasOrder || report.code) return run
    const recover = fieldJobSheetService.ensureRunPoCodes(run.tenantId, run.id).catch(() => false)
    const pause = String(state.pauseReason || '').toLowerCase()
    if (pause !== 'await_completion_review' && pause !== 'await_acknowledgement') return run
    const changed = await Promise.race([recover, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000))])
    if (!changed) return run
    return (workflowRunRepository.findRunById(run.id) as unknown as T) || run
  }

  /**
   * Where several jobs stand, in one request: the inbox asks for every job card it shows at once
   * instead of one request per card. Jobs the caller may not see are left out. Declared before
   * `runs/{runId}` so `summaries` is not read as a job id.
   */
  @Get('runs/summaries')
  @Security('jwt', ['tenant'])
  public async getRunSummaries(
    @Request() request: ExRequest,
    @Query() ids: string,
  ): Promise<{ runs: Array<{ id: string; status: string; workflowStage?: string; pauseReason?: string }> }> {
    const user = (request as any).user || {}
    const access = createRunAccessCache()
    const wanted = Array.from(new Set(String(ids || '').split(',').map((id) => id.trim()).filter(Boolean))).slice(0, 100)
    const runs: Array<{ id: string; status: string; workflowStage?: string; pauseReason?: string }> = []
    for (const id of wanted) {
      const run = workflowRunRepository.findRunById(id)
      if (!run || !canAccessRun(user, run, access)) continue
      const output = (run.output || {}) as Record<string, any>
      runs.push({
        id: run.id,
        status: String(run.status || ''),
        workflowStage: output.workflowStage ? String(output.workflowStage) : undefined,
        pauseReason: output.pauseReason ? String(output.pauseReason) : undefined,
      })
    }
    return { runs }
  }

  /**
   * Get workflow run status and steps
   */
  @Get('runs/{runId}')
  @Security('jwt', ['tenant'])
  public async getRunStatus(
    @Path() runId: string,
    @Request() request: ExRequest,
    @Query() view?: 'summary' | 'light',
    @Query() includeStepState?: boolean,
  ): Promise<any> {
    try {
      const { run: found } = this.runForCaller(request, runId)
      if (view === 'light') {
        // The job as the list shows it: every photo and file left out (`omittedFiles`), so the
        // screen opens at once and reads the full job, with its files, straight after.
        const runFound = await this.withPoCodeRecovered(found)
        const run = await workflowService.getRunStatus(runId, { run: runFound, withStepState: false })
        const output = withoutListFiles(run.output || {}) as Record<string, any>
        const input = withoutListFiles(run.input || {}) as Record<string, any>
        const inputOmitted: string[] = Array.isArray(input?.omittedFiles) ? input.omittedFiles : []
        if (input && typeof input === 'object') delete input.omittedFiles
        // A file kept only in the input still sends the screen for the full job.
        if (inputOmitted.length) output.omittedFiles = [...(output.omittedFiles || []), ...inputOmitted.map((path) => `input.${path}`)]
        return { ...run, input, output }
      }
      if (view === 'summary') {
        const output = (found.output || {}) as Record<string, any>
        return {
          id: found.id,
          workflowId: found.workflowId,
          tenantId: found.tenantId,
          status: found.status,
          output: { workflowStage: output.workflowStage, pauseReason: output.pauseReason },
        }
      }
      const runFound = await this.withPoCodeRecovered(found)
      // Each step keeps whole before/after snapshots (with photos): read only when asked for.
      const run = await workflowService.getRunStatus(runId, { run: runFound, withStepState: Boolean(includeStepState) })
      const [input, output] = await Promise.all([hydrateStoredFiles(run.input), hydrateStoredFiles(run.output)])
      return { ...run, input, output }
    } catch (error: any) {
      this.setStatus(404)
      return { error: error.message }
    }
  }

  /**
   * List workflow runs
   */
  @Get('runs')
  @Security('jwt', ['tenant'])
  public async listRuns(
    @Request() request: ExRequest,
    @Query() workflowId?: string,
    @Query() status?: string,
    @Query() limit?: number,
  ): Promise<any[]> {
    const tenantId = (request as any).user?.tenantId || 'default'
    const userId = (request as any).user?.id
    const access = createRunAccessCache()
    return workflowService.listRuns(
      tenantId,
      workflowId,
      status as any,
      limit,
      (run) => canAccessRun((request as any).user, run, access) && practiceVisibleTo(run, userId),
    )
  }

  /**
   * List available workflows
   */
  @Get('')
  @Security('jwt', ['tenant'])
  public async listWorkflows(@Request() request: ExRequest, @Query() category?: string): Promise<any[]> {
    const tenantId = (request as any).user?.tenantId || 'default'
    return workflowService.listWorkflows(tenantId, category)
  }

  /**
   * Get a specific workflow definition
   */
  @Get('{workflowId}')
  @Security('jwt', ['tenant'])
  public async getWorkflow(@Path() workflowId: string): Promise<any> {
    const workflow = await workflowService.getWorkflow(workflowId)
    if (!workflow) {
      this.setStatus(404)
      return { error: 'Workflow not found' }
    }
    return workflow
  }

  /**
   * Register a new workflow definition
   */
  @Post('')
  @Security('jwt', ['tenant'])
  public async registerWorkflow(
    @Body() definition: RegisterWorkflowRequest,
    @Request() request: ExRequest,
  ): Promise<any> {
    try {
      const tenantId = (request as any).user?.tenantId || 'default'

      // Validate actions exist
      for (const action of definition.actions) {
        if (!ActionRegistry.has(action.action)) {
          this.setStatus(400)
          return { error: `Unknown action: ${action.action}` }
        }
      }

      await workflowService.registerWorkflow({
        ...definition,
        tenantId,
      })

      this.setStatus(201)
      return { message: 'Workflow registered', id: definition.id }
    } catch (error: any) {
      this.setStatus(400)
      return { error: error.message }
    }
  }

  /**
   * Delete a workflow
   */
  @Delete('{workflowId}')
  @Security('jwt', ['tenant'])
  public async deleteWorkflow(
    @Path() workflowId: string,
    @Request() request: ExRequest,
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const deleted = await workflowService.deleteWorkflow(workflowId)
      if (!deleted) {
        this.setStatus(404)
        return { success: false, error: 'Workflow not found' }
      }
      return { success: true }
    } catch (error: any) {
      this.setStatus(400)
      return { success: false, error: error.message }
    }
  }

  /**
   * List available actions
   */
  @Get('actions/available')
  public async listActions(): Promise<string[]> {
    return ActionRegistry.list()
  }
}
