/**
 * IdenEx Credentis - Field Execution Workflow Actions (FEPT)
 *
 * Reusable action blocks for field execution workflows:
 * - state transitions with guard checks
 * - assignment capture
 * - evidence capture
 * - acknowledgement capture
 * - payment trigger event logging
 * - reconciliation completion
 */

import type { WorkflowActionContext } from '../ActionRegistry'

import { createHash, randomUUID } from 'crypto'

import {
  failedVisitReasonLabel,
  failedVisitsOf,
  isFailedVisitReason,
  openFailedVisit,
  rebookDateError,
  type FailedVisit,
} from '../../../config/failedVisit'
import { ATTENDANCE_CLOSE_BLOCK, attendanceReportOf, seesJobOffice } from '../../../config/stageAttachment'
import { fieldJobCardBody, fieldJobInboxCopy, fieldJobName } from '../../../config/fieldJobInboxCopy'
import { StatusException } from '../../../errors'
import { DatabaseManager } from '../../../persistence/DatabaseManager'
import { workflowRepository } from '../../../persistence/WorkflowRepository'
import { workflowRunRepository } from '../../../persistence/WorkflowRunRepository'
import { rootLogger } from '../../../utils/pinoLogger'
import { businessTransactionService } from '../../BusinessTransactionService'
import { membershipFor, managesWork } from '../../RunAccessPolicy'
import { orgWorkflowActorService } from '../../OrgWorkflowActorService'
import { outboxService } from '../../OutboxService'
import { ReconciliationService } from '../../ReconciliationService'
import { jobEventReference } from '../../WorkflowAuditService'
import { routeWorkflowStageInbox } from '../../WorkflowStageInboxService'
import { jobClientInvoiceOf } from '../../../config/jobClientInvoice'
import { AWAIT_JOB_PRICE, needsJobBillingDetails, notifyJobNeedsPrice } from '../jobPrice'

import {
  FEPT_CHECKPOINTS,
  FEPT_CHECKPOINT_BY_PAUSE_REASON,
  flagEnabled,
  holdsOf,
  holdWaitsForOrganisation,
  isCheckpointRequired,
  isHoldLive,
  safetyHoldFixBy,
  validateCheckpointPayload,
  ON_SITE_CHECK_PAUSES,
  type FeptCheckpointDef,
  type FeptCheckpointName,
  type SafetyHold,
} from './fieldCheckpoints'

const logger = rootLogger.child({ module: 'FieldExecutionActions' })

/** Extra photos taken with the sealed one. Capped so a step cannot store an unbounded set. */
function extraEvidenceAttachments(raw: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, 6).flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const photoUri = typeof (item as any).photoUri === 'string' ? (item as any).photoUri : ''
    if (!photoUri) return []
    const lat = Number((item as any).gps?.lat)
    const lng = Number((item as any).gps?.lng)
    const taken = (item as any).deviceCapturedAt
    return [
      {
        photoUri,
        kind: 'photo',
        evidenceHash: typeof (item as any).evidenceHash === 'string' ? (item as any).evidenceHash : undefined,
        notes: typeof (item as any).notes === 'string' ? String((item as any).notes).slice(0, 500) : undefined,
        deviceCapturedAt:
          typeof taken === 'string' && !Number.isNaN(Date.parse(taken)) ? new Date(taken).toISOString() : undefined,
        gps: Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : undefined,
      },
    ]
  })
}

/** A booked job waiting for an owner or admin to choose who does it. */
export const AWAIT_ASSIGNMENT = 'await_assignment'

/** Before photos in one answer: the phase, the sealed photo and the device location. */
function beforePhotosIn(data: Record<string, any>): boolean {
  if (String(data.phase || '').toLowerCase() !== 'before') return false
  if (!(data.evidenceHash || data.performanceVc?.id)) return false
  // A replay/legacy phone payload may omit GPS; photo capture is still an evidence
  // submission, and live captureEvidence validates GPS when the template requires it.
  if (data.gps == null) return true
  if (typeof data.gps === 'string') return data.gps.trim().length > 0
  const lat = Number(data.gps?.lat)
  const lng = Number(data.gps?.lng)
  return Number.isFinite(lat) && Number.isFinite(lng)
}

function isFieldJobRun(run: { workflowId?: string }): boolean {
  const workflowId = String(run.workflowId || '')
  if (/fept|field[-_]execution/i.test(workflowId)) return true
  return workflowRepository.findById(workflowId)?.category === 'field_execution_fept'
}

const AWAIT_WORKER_START = 'await_worker_start'

/**
 * Steps the person on the job does. A job whose worker is removed while it waits at one of these goes
 * back to the office to choose someone; the step is kept and the next worker carries on from it.
 */
const WORKER_PAUSES = new Set([
  'await_worker_start',
  'await_arrival',
  'await_site_inspection',
  'await_risk_assessment',
  'await_evidence_before',
  'await_evidence_concealed',
  'await_evidence_after',
  'await_evidence_receipt',
])

function positiveAmount(value: unknown): boolean {
  const amount = Number(value)
  return Number.isFinite(amount) && amount > 0
}

/**
 * A job pays a worker or subcontractor only when the dispatcher gave a payout amount or switched
 * the payout step on. Salaried staff jobs, and jobs that only invoice the client, have no payout.
 */
export function payoutWanted(input: any): boolean {
  if (input?.practice === true || input?.practice === 1) return false
  return positiveAmount(input?.payoutAmount) || flagEnabled(input, 'requirePayoutRelease', false)
}

const DEFAULT_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['REQUEST_CREATED', 'CANCELLED'],
  REQUEST_CREATED: ['ASSIGNED', 'CANCELLED'],
  APPROVAL_PENDING: ['APPROVED', 'DISPUTED', 'CANCELLED'],
  APPROVED: ['ASSIGNED', 'CANCELLED'],
  ASSIGNED: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['EVIDENCE_CAPTURED', 'DISPUTED', 'CANCELLED'],
  EVIDENCE_CAPTURED: ['ACKNOWLEDGED', 'DISPUTED', 'CANCELLED'],
  ACKNOWLEDGED: ['PAYMENT_TRIGGERED', 'RECONCILED', 'CANCELLED'],
  PAYMENT_TRIGGERED: ['RECEIPT_ISSUED', 'DISPUTED', 'CANCELLED'],
  RECEIPT_ISSUED: ['RECONCILED', 'DISPUTED', 'REVOKED'],
  RECONCILED: ['COMPLETED', 'DISPUTED', 'REVOKED'],
  COMPLETED: [],
  DISPUTED: ['RECONCILED', 'CANCELLED'],
  REVOKED: [],
  CANCELLED: [],
}

// Linear forward path used to tolerate replayed resume steps without regressing state.
const FEPT_FORWARD_STAGE_ORDER = [
  'DRAFT',
  'REQUEST_CREATED',
  'APPROVAL_PENDING',
  'APPROVED',
  'ASSIGNED',
  'IN_PROGRESS',
  'EVIDENCE_CAPTURED',
  'ACKNOWLEDGED',
  'PAYMENT_TRIGGERED',
  'RECEIPT_ISSUED',
  'RECONCILED',
  'COMPLETED',
]

const FEPT_FORWARD_STAGE_INDEX = FEPT_FORWARD_STAGE_ORDER.reduce<Record<string, number>>((acc, stage, index) => {
  acc[stage] = index
  return acc
}, {})

function explicitAssignee(value: unknown): string | undefined {
  const raw = String(value || '').trim()
  if (!raw || raw === 'owner' || raw === 'unassigned' || raw === 'stage-actor') return undefined
  if (looksLikePhone(raw)) return undefined
  return raw
}

/** A mobile number, not a user id. User ids contain letters; a phone is digits. */
function looksLikePhone(value: unknown): boolean {
  const raw = String(value || '').trim()
  if (!raw || /[a-z]/i.test(raw)) return false
  const digits = raw.replace(/\D/g, '')
  return digits.length >= 9 && digits.length <= 15
}

type JobPhoneStep = 'assign_field_worker' | 'acknowledge_execution' | 'trigger_payout'

function stepForKnownRole(role: string): JobPhoneStep | undefined {
  const key = role.trim().toLowerCase()
  if (key === 'field_worker' || key === 'dispatcher') return 'assign_field_worker'
  if (key === 'supervisor' || key === 'manager' || key === 'admin' || key === 'owner' || key === 'member') {
    return 'acknowledge_execution'
  }
  if (key === 'finance_manager' || key === 'accountant' || key === 'approver') return 'trigger_payout'
  return undefined
}

function inviteRoleFor(step: JobPhoneStep): string {
  if (step === 'assign_field_worker') return 'field_worker'
  if (step === 'trigger_payout') return 'finance_manager'
  return 'member'
}

function jobPhoneField(step: JobPhoneStep): 'assigneeId' | 'receiverId' | 'payoutUserId' {
  if (step === 'assign_field_worker') return 'assigneeId'
  if (step === 'acknowledge_execution') return 'receiverId'
  return 'payoutUserId'
}

/**
 * A phone saved on the job becomes the actor when Who does what has not named one.
 * A known role is used for the step it fits. Someone who already has the app, but is not
 * on the team, gets this job only. A new number given as who goes out or who checks the
 * work is invited. The client billing number is never invited; it is used only when that
 * person already has the matching role.
 */
async function applyJobPhoneActors(context: WorkflowActionContext): Promise<void> {
  const input = context.input || {}
  const saved = (context.state?.jobActors || {}) as Record<string, unknown>
  context.input = { ...input }
  for (const step of ['assign_field_worker', 'acknowledge_execution', 'trigger_payout'] as JobPhoneStep[]) {
    const field = jobPhoneField(step)
    const remembered = explicitAssignee(saved[field])
    if (remembered && !explicitAssignee(context.input[field])) {
      context.input[field] = remembered
      if (step === 'assign_field_worker') context.input.assigneeUserId = remembered
    }
  }

  const named: Array<{ phone: string; step: JobPhoneStep }> = []
  if (looksLikePhone(input.assigneeId) || looksLikePhone(input.assigneeUserId)) {
    named.push({ phone: String(input.assigneeId || input.assigneeUserId), step: 'assign_field_worker' })
  }
  if (looksLikePhone(input.receiverId)) {
    named.push({ phone: String(input.receiverId), step: 'acknowledge_execution' })
  }
  // A booking customer's phone is for updates and the bill; it never puts anyone on the job.
  const clientPhone =
    looksLikePhone(input.customerMsisdn) && !flagEnabled(input, 'awaitAssignment', false)
      ? String(input.customerMsisdn)
      : ''
  if (named.length === 0 && !clientPhone) return

  let org: any
  try {
    const { container } = await import('tsyringe')
    const { OrganizationService } = await import('../../OrganizationService')
    org = container.resolve(OrganizationService)
  } catch (error: any) {
    // Matching phones to people is a convenience; the job still starts with the ids it was given.
    logger.warn({ error: error?.message, runId: context.runId }, 'field job: phone actors skipped')
    return
  }
  const invitedBy =
    explicitAssignee(input.requesterId) || explicitAssignee(input.dispatcherId) || explicitAssignee(input.actedByUserId)

  const write = (step: JobPhoneStep, userId: string) => {
    const field = jobPhoneField(step)
    if (explicitAssignee(context.input[field])) return
    context.input[field] = userId
    if (step === 'assign_field_worker') context.input.assigneeUserId = userId
    context.state = context.state || {}
    context.state.jobActors = { ...(context.state.jobActors || {}), [field]: userId }
    logger.info({ runId: context.runId, step, userId }, 'field job: actor taken from a phone on the job')
  }

  const usePhone = async (phone: string, givenStep?: JobPhoneStep) => {
    let found: { userId?: string; inTeam: boolean; role?: string }
    try {
      found = org.lookupUserByPhone(context.tenantId, phone)
    } catch (error: any) {
      logger.warn({ error: error?.message, runId: context.runId }, 'field job: phone lookup failed')
      return
    }
    if (found.inTeam && found.userId && found.role) {
      const fit = stepForKnownRole(found.role)
      if (fit) write(fit, found.userId)
      return
    }
    if (!givenStep || explicitAssignee(context.input[jobPhoneField(givenStep)])) return
    if (found.userId) {
      write(givenStep, found.userId)
      return
    }
    if (!invitedBy) return
    try {
      const invited = await org.inviteMemberByPhone(context.tenantId, phone, inviteRoleFor(givenStep), invitedBy, {
        allowUnnamed: true,
      })
      if (invited.targetUserId) write(givenStep, invited.targetUserId)
    } catch (error: any) {
      logger.warn({ error: error?.message, runId: context.runId }, 'field job: phone invite failed')
    }
  }

  for (const item of named) await usePhone(item.phone, item.step)
  if (clientPhone && !named.some((item) => item.phone.replace(/\D/g, '') === clientPhone.replace(/\D/g, ''))) {
    await usePhone(clientPhone)
  }
}

function hasReachedForwardStage(current: unknown, target: string): boolean {
  const currentStage = String(current || '').toUpperCase()
  const currentIndex = FEPT_FORWARD_STAGE_INDEX[currentStage]
  const targetIndex = FEPT_FORWARD_STAGE_INDEX[target]
  if (!Number.isInteger(currentIndex) || !Number.isInteger(targetIndex)) return false
  return currentIndex >= targetIndex
}

function hasBeforeEvidence(context: WorkflowActionContext): boolean {
  return Boolean(context.state.evidenceBefore?.evidenceHash || context.state.evidence?.before?.evidenceHash)
}

function hasAfterEvidence(context: WorkflowActionContext): boolean {
  return Boolean(context.state.evidenceAfter?.evidenceHash || context.state.evidence?.after?.evidenceHash)
}

function providerRefOf(input: Record<string, any> | undefined, runId: string | undefined): string {
  return jobEventReference(input, runId) || `fept-${Date.now()}`
}

function getProviderRef(context: WorkflowActionContext): string {
  return providerRefOf(context.input, context.runId)
}

/** A field job's client invoice is still unpaid. No invoice, a quote, or a paid bill is not open. */
function clientInvoiceOpen(context: WorkflowActionContext): boolean {
  const handoff = context.state.startedWorkflows?.['tpl-payment-collection']
  const childId = handoff?.runId ? String(handoff.runId) : ''
  if (!childId) return false
  const child = workflowRunRepository.findRunById(childId)
  if (!child || child.tenantId !== context.tenantId) return true
  const bill = child.output?.clientBill
  if (bill?.kind === 'quote') return false
  if (bill?.status === 'paid' || bill?.status === 'cancelled' || bill?.status === 'declined') return false
  if (child.status === 'completed' || child.status === 'cancelled') return false
  return true
}

/** How a job is named in an inbox message: its store and PO, so the worker knows which job it is. */
function jobRefOf(input: Record<string, any> | undefined, runId: string): string {
  return fieldJobName(input, runId)
}

/** Inbox card ids for one safety hold: the organisation's "look at this" and the worker's "resume". */
function safetyHoldCardId(runId: string, holdId: string): string {
  return `${runId}:safety-hold:${holdId}`
}
function safetyResumeCardId(runId: string, holdId: string): string {
  return `${runId}:safety-resume:${holdId}`
}
function failedVisitCardId(runId: string, visitId: string): string {
  return `${runId}:failed-visit:${visitId}`
}

/** Steps before anyone is on site, in the office, or after the work: no visit to fail. */
const NOT_ON_SITE_STEPS = new Set([
  AWAIT_ASSIGNMENT,
  'await_arrival',
  'await_job_price',
  'await_completion_review',
  'await_acknowledgement',
  'await_attendance_report',
  'await_payout_release',
])

function emitFeptOutboxEvent(params: {
  context: WorkflowActionContext
  topic: string
  dedupeKey: string
  payload: Record<string, unknown>
}): void {
  outboxService.enqueue({
    topic: params.topic,
    aggregateKey: params.context.tenantId,
    dedupeKey: params.dedupeKey,
    payload: {
      runId: params.context.runId,
      tenantId: params.context.tenantId,
      providerRef: getProviderRef(params.context),
      emittedAt: new Date().toISOString(),
      ...params.payload,
    },
  })
}

function resolveValue(context: WorkflowActionContext, value: any): any {
  if (typeof value !== 'string') return value
  if (!(value.startsWith('input.') || value.startsWith('state.'))) return value

  const pathParts = value.split('.')
  let resolved: any = context
  for (const p of pathParts) {
    resolved = resolved?.[p]
  }
  return resolved
}

export class FieldExecutionActions {
  private static hasApprovalProof(context: WorkflowActionContext): boolean {
    const approvalPresentation = context.input?.approvalPresentation || context.state?.approvalPresentation
    const approvalSignature = context.input?.approvalSignature || context.state?.approvalSignature
    return Boolean(approvalPresentation || approvalSignature)
  }

  public static async transition(context: WorkflowActionContext, config: any = {}) {
    if (config?.checksBeforeStart) context.state.checksBeforeStart = true
    const target = config?.to as string
    if (!target) throw new Error('field.transition requires config.to')

    const current = String(context.state.workflowStage || config.from || 'DRAFT')

    if (current === target) {
      logger.debug({ current, target }, 'Idempotent transition (already at target stage)')
      return
    }

    const allowedTransitions = config.allowedTransitions || DEFAULT_TRANSITIONS
    const allowed = allowedTransitions[current] || []

    if (!allowed.includes(target)) {
      const currentIndex = FEPT_FORWARD_STAGE_INDEX[current]
      const targetIndex = FEPT_FORWARD_STAGE_INDEX[target]

      // Resume retries can re-enter an already progressed run at an earlier transition step.
      // Treat backward transitions on the canonical forward path as idempotent no-ops.
      if (Number.isInteger(currentIndex) && Number.isInteger(targetIndex) && currentIndex > targetIndex) {
        logger.warn(
          { from: current, to: target },
          'Ignoring replayed backward FEPT transition (state already advanced)',
        )
        return
      }

      throw new Error(`Invalid FEPT transition: ${current} -> ${target}`)
    }

    if (current === 'APPROVAL_PENDING' && target === 'APPROVED' && !FieldExecutionActions.hasApprovalProof(context)) {
      throw new Error('Approval proof required: provide approvalPresentation or approvalSignature before approving')
    }

    context.state.workflowStage = target
    context.state.lastTransitionAt = new Date().toISOString()

    // Audit trail: who moved the job to each stage and when. Read by the "full history"
    // view on the portal and the app; capped so a long-running job cannot grow unbounded.
    const history = Array.isArray(context.state.stageHistory) ? [...context.state.stageHistory] : []
    history.push({
      stage: target,
      from: current || undefined,
      at: context.state.lastTransitionAt,
      by: context.input?.actedByUserId || undefined,
    })
    context.state.stageHistory = history.slice(-40)

    if (target === 'ASSIGNED') {
      const providerRef = getProviderRef(context)
      new ReconciliationService().recordEvent(providerRef, 'AGENT_ASSIGNED', 'workflow', {
        tenantId: context.tenantId,
        assigneeId: context.state.assignment?.assigneeId,
        assignedAt: context.state.assignment?.assignedAt,
      })
    }

    emitFeptOutboxEvent({
      context,
      topic: 'field.stage.changed',
      dedupeKey: `fept-stage:${context.runId}:${target}`,
      payload: {
        workflowStage: target,
        previousStage: current,
      },
    })

    if (target === 'IN_PROGRESS') {
      const providerRef = getProviderRef(context)
      new ReconciliationService().recordEvent(providerRef, 'JOB_STARTED', 'workflow', {
        tenantId: context.tenantId,
        startedAt: context.state.lastTransitionAt,
      })
    }

    logger.info({ from: current, to: target }, 'FEPT transition applied')
  }

  public static async assign(context: WorkflowActionContext, config: any = {}) {
    await applyJobPhoneActors(context)
    let assigneeId = explicitAssignee(context.input?.assigneeId || resolveValue(context, config.assigneeId))
    let assigneeUserId = explicitAssignee(context.input?.assigneeUserId || resolveValue(context, config.assigneeUserId))
    let assigneeWalletTenantId =
      context.input?.assigneeWalletTenantId || resolveValue(context, config.assigneeWalletTenantId)

    // A job a customer booked is never given to anyone automatically. It waits in Jobs until an
    // owner or admin chooses who does it, with the same "Move job" control used for any job.
    if (!assigneeId && flagEnabled(context.input, 'awaitAssignment', false)) {
      context.state.pauseReason = AWAIT_ASSIGNMENT
      context.state.pauseRequestedAt = new Date().toISOString()
      FieldExecutionActions.notifyJobNeedsAssignee(context)
      throw new Error('WORKFLOW_PAUSE')
    }

    // "owner" and a blank selection mean "use the person the org configured".
    // Owner fallback is a setup gap, not an assignment.
    if (!assigneeId) {
      const configured = orgWorkflowActorService.resolveActor({
        orgTenantId: context.tenantId,
        workflowType: 'field_execution_fept',
        stageAction: 'assign_field_worker',
      })
      if (
        configured.mode !== 'owner_fallback' &&
        configured.mode !== 'unassigned' &&
        (configured.userId || configured.walletTenantId)
      ) {
        assigneeId = configured.userId || configured.walletTenantId
        assigneeUserId = assigneeUserId || configured.userId
        assigneeWalletTenantId = assigneeWalletTenantId || configured.walletTenantId
        context.input = { ...(context.input || {}), assigneeId, assigneeUserId, assigneeWalletTenantId }
        logger.info(
          { runId: context.runId, assigneeId, mode: configured.mode },
          'field.assign: assignee resolved from org stage actor',
        )
      }
    }

    // Nobody named on the job and nobody saved for this step: it waits on the Jobs list as
    // unassigned, like a booked job, until someone is chosen. Never the first field worker.
    if (!assigneeId) {
      context.state.pauseReason = AWAIT_ASSIGNMENT
      context.state.pauseRequestedAt = new Date().toISOString()
      FieldExecutionActions.notifyJobNeedsAssignee(context)
      throw new Error('WORKFLOW_PAUSE')
    }

    if (context.state.assignment?.assigneeId === assigneeId && context.state.assignment?.status === 'assigned') {
      logger.debug({ assigneeId }, 'Idempotent assignment')
      return
    }

    context.state.assignment = {
      assigneeId,
      dispatcherId: context.input?.dispatcherId || config.dispatcherId,
      assignedAt: new Date().toISOString(),
      status: 'assigned',
    }

    await FieldExecutionActions.transition(context, { to: 'ASSIGNED' })

    // Durable record of the assignment. The worker's inbox card is routed just below;
    // this topic is not a second card.
    outboxService.enqueue({
      topic: 'field.task.assigned',
      aggregateKey: context.tenantId,
      dedupeKey: `field-assign:${context.runId}:${assigneeId}`,
      payload: {
        orgTenantId: context.tenantId,
        runId: context.runId,
        assigneeId,
        assigneeUserId,
        assigneeWalletTenantId,
        assigneeRole: context.input?.assigneeRole || resolveValue(context, config.assigneeRole) || 'Field worker',
        dispatcherId: context.input?.dispatcherId || config.dispatcherId,
        poNumber: context.input?.poNumber || context.input?.reference || context.runId,
        clientName: context.input?.clientName || '',
        location: context.input?.location || '',
        description: context.input?.description || '',
        scheduledDate: context.input?.scheduledDate || '',
        assignedAt: context.state.assignment.assignedAt,
      },
    })

    logger.info({ runId: context.runId, assigneeId }, 'field.assign: task.assigned outbox event enqueued')

    // What the card says before it is opened: the store and PO, the work, where and when.
    const jobCard = fieldJobInboxCopy(context.input, context.runId)
    // The worker's inbox is the job card. Routing uses the configured field actor,
    // which is the same person assignment just resolved when the dispatcher did not name someone else.
    if (context.runId && context.tenantId) {
      try {
        routeWorkflowStageInbox({
          orgTenantId: context.tenantId,
          requestType: 'field.site_access',
          workflowType: 'field_execution_fept',
          sourceId: context.runId,
          assigneeUserId: assigneeUserId || assigneeId,
          title: jobCard.title,
          body: fieldJobCardBody(jobCard, 'A field job is assigned to you. Open it and confirm you are on site.'),
          extraMetadata: { workflowRunId: context.runId, ...jobCard.metadata },
          amount: typeof context.input?.amount === 'number' ? context.input.amount : undefined,
        })
      } catch (error: any) {
        logger.warn({ error: error?.message, runId: context.runId }, 'field.assign: worker inbox card was not written')
      }
    }
  }

  public static async pause(context: WorkflowActionContext, config: any = {}) {
    await applyJobPhoneActors(context)
    // A pause tied to a checkpoint (or to an optional sign-off) is skipped when the
    // dispatcher waived it for this job, so a waived checkpoint never leaves the run waiting.
    const checkpointName = config?.checkpoint as FeptCheckpointName | undefined
    if (checkpointName && FEPT_CHECKPOINTS[checkpointName]) {
      const def = FEPT_CHECKPOINTS[checkpointName]
      if (!isCheckpointRequired(context.input, def)) return
      if (context.state.checkpoints?.[checkpointName]?.status === 'completed') return
    }
    // The site check, the safety check and the before photos are one on-site check. One answer
    // carries all three, so the parts it already holds do not stop the job again.
    if (
      config?.reason === 'await_evidence_before' &&
      (context.state.evidenceBefore?.evidenceHash || context.state.evidence?.before?.evidenceHash)
    ) {
      FieldExecutionActions.markStageDone(context, 'await_evidence_before')
      if (context.runId) FieldExecutionActions.closeOnSiteCheckCards(context.runId)
      return
    }
    if (FieldExecutionActions.onSiteCheckCarries(context, String(config?.reason || ''))) {
      FieldExecutionActions.markStageDone(context, String(config.reason))
      return
    }
    // The work review and the sign-off are one step: the worker closes the job. Runs already saved
    // keep this pause in their step list, so it is passed over here rather than removed.
    if (config?.reason === 'await_completion_review') return
    // A pause behind a flag is skipped when the flag is off. `requireAmount` names an input
    // (for example payoutAmount) that turns the step on by itself when it is above zero.
    if (config?.requireFlag) {
      const amountWanted = config.requireAmount ? positiveAmount(context.input?.[String(config.requireAmount)]) : false
      if (
        !amountWanted &&
        !flagEnabled(context.input, String(config.requireFlag), config.requiredByDefault !== false)
      ) {
        return
      }
    }
    // A booked job waits here until an owner or admin picks the worker with "Move job".
    if (config?.reason === AWAIT_ASSIGNMENT) {
      if (explicitAssignee(context.input?.assigneeId)) return
      context.state.pauseReason = AWAIT_ASSIGNMENT
      context.state.pauseRequestedAt = new Date().toISOString()
      FieldExecutionActions.notifyJobNeedsAssignee(context)
      throw new Error('WORKFLOW_PAUSE')
    }
    // The job starts by itself once arrival and the on-site check (site, safety, before photos) are
    // done. Those steps come before this one, so this passes straight on. A run that is still
    // missing one of them holds here, so nothing starts without its checks.
    if (config?.reason === AWAIT_WORKER_START && !FieldExecutionActions.unfinishedBeforeStart(context)) {
      FieldExecutionActions.markStageDone(context, AWAIT_WORKER_START)
      return
    }
    if (config?.reason === 'await_attendance_report') {
      const order = String(context.input?.poNumber || context.input?.reference || '').trim()
      if (!/^\d{6,}$/.test(order)) {
        context.state.attendanceReport = {
          waived: true,
          reason: 'No store order on this job',
          at: new Date().toISOString(),
        }
        return
      }
      if (context.state.attendanceReport?.receivedAt || context.state.attendanceReport?.waived) return
    }
    if (config?.reason) {
      context.state.pauseReason = config.reason
      context.state.pauseRequestedAt = new Date().toISOString()
      FieldExecutionActions.notifyStagePerson(context, String(config.reason))
    }
    throw new Error('WORKFLOW_PAUSE')
  }

  /** Notes a pause as passed, so a hand-off that waits for it can be offered. */
  private static markStageDone(context: WorkflowActionContext, stage: string): void {
    const done = new Set<string>(Array.isArray(context.state.completedStages) ? context.state.completedStages : [])
    done.add(stage)
    context.state.completedStages = [...done]
  }

  /**
   * The checks a job must have before it starts: arrival, the site check and the safety check (when
   * the job requires them). The before photos come from the on-site check pause just before the start.
   */
  private static unfinishedBeforeStart(context: WorkflowActionContext): boolean {
    const names: FeptCheckpointName[] = ['arrival', 'site_inspection', 'risk_assessment']
    return names.some((name) => {
      const def = FEPT_CHECKPOINTS[name]
      if (!isCheckpointRequired(context.input, def)) return false
      return context.state.checkpoints?.[name]?.status !== 'completed'
    })
  }

  /**
   * Jobs already waiting at "Worker to start" (saved before the job started itself) start now, when
   * their checks are done. Safe to run on every start: a run that is still missing a check holds.
   */
  public static async startJobsPastChecks(): Promise<{ started: number }> {
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT id FROM workflow_runs
          WHERE status = 'paused' AND json_extract(output, '$.pauseReason') = ?`,
      )
      .all(AWAIT_WORKER_START) as Array<{ id: string }>
    const { workflowService } = await import('../../WorkflowService')
    let started = 0
    for (const row of rows) {
      try {
        const run = workflowRunRepository.findRunById(row.id)
        if (!run || !isFieldJobRun(run)) continue
        const context = { runId: run.id, tenantId: run.tenantId, input: run.input || {}, state: run.output || {} } as unknown as WorkflowActionContext
        if (FieldExecutionActions.unfinishedBeforeStart(context)) continue
        await workflowService.resumeWorkflow(run.id, {})
        started += 1
      } catch (error: any) {
        logger.warn({ runId: row.id, error: error?.message }, 'A job at its start step was not started')
      }
    }
    return { started }
  }

  /**
   * Only the worker on the job closes it, after the after photos, with their staff card. This gets
   * the job to that step: a job still waiting at the old work review is moved on to it. The close
   * itself is the staff-card share (`POST /workflows/runs/{runId}/proof/request` with
   * `stage: acknowledgement`, then `proof/complete`). A store order then waits for the
   * completion email (the contractor attendance report), and that email closes it.
   */
  public static async closeByWorker(
    runId: string,
    userId: string,
    options: { officeClose?: boolean } = {},
  ): Promise<{ status: string; pauseReason?: string; needsStaffCard: boolean }> {
    const load = () => workflowRunRepository.findRunById(runId)
    const run = load()
    if (!run) throw new StatusException('Job not found', 404)
    const output = (run.output || {}) as Record<string, any>
    const input = (run.input || {}) as Record<string, any>
    const assignee = String(
      output.assignment?.assigneeId || output.jobActors?.assigneeId || input.assigneeUserId || input.assigneeId || '',
    )
    // The worker closes it. An owner or admin may close it with their own staff card when the
    // worker cannot, so no job stays stuck; nobody else.
    if (!userId || (userId !== assignee && !options.officeClose)) {
      throw new StatusException(
        'Only the worker on this job, or an owner or admin when the worker cannot, closes it with a staff card.',
        403,
      )
    }
    const stage = String(output.workflowStage || output.stage || '').toUpperCase()
    if (
      ['COMPLETED', 'CANCELLED', 'REVOKED', 'FAILED'].includes(stage) ||
      ['completed', 'cancelled', 'failed'].includes(String(run.status || '').toLowerCase())
    ) {
      throw new StatusException('This job is already closed.', 409)
    }
    if (!(output.evidenceAfter?.evidenceHash || output.evidence?.after?.evidenceHash)) {
      throw new StatusException('Take the after photos before closing the job.', 409)
    }
    if (run.status === 'paused' && String(output.pauseReason || '') === 'await_completion_review') {
      const { workflowService } = await import('../../WorkflowService')
      FieldExecutionActions.closeStageCards(runId, `${runId}:review`)
      await workflowService.resumeWorkflow(runId, {}, userId)
    }
    const done = load()
    const pauseReason = done?.output?.pauseReason ? String(done.output.pauseReason) : undefined
    if (done?.status === 'paused' && pauseReason && pauseReason !== 'await_acknowledgement' && !done.output?.ack) {
      throw new StatusException('This job is still on an earlier step. Finish that step, then close it.', 409)
    }
    return {
      status: String(done?.status || ''),
      pauseReason,
      needsStaffCard: done?.status === 'paused' && pauseReason === 'await_acknowledgement',
    }
  }

  /** The attendance view of a run: the saved code from the purchase order and the worker's tick. */
  private static attendanceOf(run: { input?: any; output?: any }) {
    const output = (run.output || {}) as Record<string, any>
    return attendanceReportOf(output, { ...(run.input || {}), ...(output.workflowInput || {}) })
  }

  /**
   * The worker on the job ticks that they have completed the contractor attendance report, or
   * takes the tick back. Kept on the job with who and when. A purchase order with no saved code
   * needs no tick. An owner or admin cannot tick for the worker.
   */
  public static tickAttendanceReport(
    runId: string,
    userId: string,
    done: boolean,
    options: { officeTick?: boolean } = {},
  ): { tickRequired: boolean; done?: { done: true; by: string; at: string; office?: true; forWorker?: string } } {
    const run = workflowRunRepository.findRunById(runId)
    if (!run) throw new StatusException('Job not found', 404)
    const output = (run.output || {}) as Record<string, any>
    const input = (run.input || {}) as Record<string, any>
    const assignee = String(
      output.assignment?.assigneeId || output.jobActors?.assigneeId || input.assigneeUserId || input.assigneeId || '',
    )
    const byWorker = Boolean(userId) && userId === assignee
    // The worker ticks their own report. When they cannot, an owner, admin or supervisor may tick it
    // for them (options.officeTick, decided by the controller); the tick is then recorded as the office's.
    if (!userId || (!byWorker && !options.officeTick)) {
      throw new StatusException(
        'Only the worker on this job, or an owner or admin when the worker cannot, ticks the contractor attendance report.',
        403,
      )
    }
    if (output.ack?.status === 'acknowledged' || ['completed', 'cancelled', 'failed'].includes(String(run.status || ''))) {
      throw new StatusException('This job is already closed.', 409)
    }
    const view = FieldExecutionActions.attendanceOf(run)
    if (!view.tickRequired) return { tickRequired: false }
    const next = { ...output }
    if (done) {
      next.attendanceReportTick = byWorker
        ? { done: true, by: userId, at: new Date().toISOString() }
        : { done: true, by: userId, at: new Date().toISOString(), office: true, forWorker: assignee }
    } else delete next.attendanceReportTick
    workflowRunRepository.updateRun(run.id, { output: next })
    return {
      tickRequired: true,
      ...(done
        ? { done: next.attendanceReportTick as { done: true; by: string; at: string; office?: true; forWorker?: string } }
        : {}),
    }
  }

  /** Refuses the staff-card close until the worker has ticked the attendance report, when one is needed. */
  public static assertAttendanceReportDone(run: { input?: any; output?: any }): void {
    const view = FieldExecutionActions.attendanceOf(run)
    if (view.tickRequired && !view.done) throw new StatusException(ATTENDANCE_CLOSE_BLOCK, 409)
  }

  /**
   * Jobs that were waiting on someone else's review or sign-off become the worker's close step:
   * a job at the old work review moves on to the close, and the close card goes to the worker on
   * the job instead of an owner, an admin or a sign-off person. A site check card sent to someone
   * other than the worker goes back to the worker as the on-site check. Safe to run on every start.
   */
  public static async moveCloseStepsToWorker(): Promise<{ moved: number; rerouted: number }> {
    const db = DatabaseManager.getDatabase()
    const rows = db
      .prepare(
        `SELECT id FROM workflow_runs
          WHERE status = 'paused'
            AND json_extract(output, '$.pauseReason') IN ('await_completion_review', 'await_acknowledgement', 'await_site_inspection')`,
      )
      .all() as Array<{ id: string }>
    let moved = 0
    let rerouted = 0
    const { workflowService } = await import('../../WorkflowService')
    for (const row of rows) {
      try {
        const run = workflowRunRepository.findRunById(row.id)
        if (!run || !isFieldJobRun(run)) continue
        const state = (run.output || {}) as Record<string, any>
        const input = (run.input || {}) as Record<string, any>
        const worker = explicitAssignee(state.assignment?.assigneeId || input.assigneeUserId || input.assigneeId)
        if (!worker) continue
        if (state.pauseReason === 'await_completion_review') {
          FieldExecutionActions.closeStageCards(run.id, `${run.id}:review`)
          await workflowService.resumeWorkflow(run.id, {})
          moved += 1
          continue
        }
        const reason = String(state.pauseReason)
        const openCard = (sourceId: string) =>
          db
            .prepare(
              `SELECT 1 FROM wallet_pending_offers
                WHERE source_type = 'workflow_stage_action' AND source_id = ? AND resolved_at IS NULL LIMIT 1`,
            )
            .get(sourceId)
        if (openCard(`${run.id}:stage:${reason}`)) continue
        if (reason === 'await_site_inspection' && !openCard(`${run.id}:inspection`)) continue
        FieldExecutionActions.closeStageCards(
          run.id,
          reason === 'await_site_inspection' ? `${run.id}:inspection` : `${run.id}:signoff`,
        )
        FieldExecutionActions.notifyStagePerson(
          { runId: run.id, tenantId: run.tenantId, input, state } as WorkflowActionContext,
          reason,
        )
        rerouted += 1
      } catch (error: any) {
        logger.warn({ runId: row.id, error: error?.message }, 'A job waiting on a sign-off was not moved to its worker')
      }
    }
    return { moved, rerouted }
  }

  /**
   * The attendance-report email has been filed on the job. Remember it, and move a job that is
   * already signed off and waiting for it on to billing and close.
   */
  public static async noteAttendanceReport(
    orgTenantId: string,
    intakeId: string,
    file: { filename?: string; attachmentId?: string },
  ): Promise<void> {
    const row = DatabaseManager.getDatabase()
      .prepare(`SELECT workflow_run_id AS runId FROM job_intakes WHERE id = ? AND tenant_id = ?`)
      .get(intakeId, orgTenantId) as { runId?: string } | undefined
    if (!row?.runId) return
    await FieldExecutionActions.applyCompletionEmail(row.runId, {
      filename: file.filename,
      attachmentId: file.attachmentId,
      intakeId: file.attachmentId ? intakeId : undefined,
    })
  }

  /**
   * A store order waiting for its completion email, matched by the order digits on the subject
   * (manual New job or emailed job whose intake link is missing).
   */
  public static findPausedStoreOrderByPo(orgTenantId: string, poNumber: string): string | undefined {
    const order = String(poNumber || '').trim()
    if (!/^\d{6,}$/.test(order)) return undefined
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT id FROM workflow_runs
          WHERE tenant_id = ?
            AND status = 'paused'
            AND json_extract(output, '$.pauseReason') = 'await_attendance_report'
            AND COALESCE(json_extract(output, '$.attendanceReport.receivedAt'), '') = ''
            AND COALESCE(json_extract(output, '$.attendanceReport.waived'), 0) = 0
            AND (
              json_extract(input, '$.poNumber') = ?
              OR json_extract(input, '$.reference') = ?
              OR json_extract(output, '$.workflowInput.poNumber') = ?
              OR json_extract(output, '$.workflowInput.reference') = ?
            )
          ORDER BY created_at DESC
          LIMIT 1`,
      )
      .get(orgTenantId, order, order, order, order) as { id?: string } | undefined
    return row?.id
  }

  /**
   * Office control while a store order waits for the completion email: mark it received, or say
   * it is not needed. Owners and admins only (controller). Resumes the run the same way the
   * mailbox path does.
   */
  public static async officeCompletionEmail(
    runId: string,
    body: { filename?: string; waived?: boolean; reason?: string; byUserId?: string },
  ): Promise<{ status: string; pauseReason?: string }> {
    const run = workflowRunRepository.findRunById(runId)
    if (!run) throw new Error('Job not found')
    if (run.status !== 'paused' || String(run.output?.pauseReason || '') !== 'await_attendance_report') {
      throw new Error('This job is not waiting for the completion email.')
    }
    if (run.output?.attendanceReport?.receivedAt || run.output?.attendanceReport?.waived) {
      return { status: run.status, pauseReason: run.output?.pauseReason }
    }
    if (body.waived) {
      const reason = String(body.reason || '').trim()
      if (!reason) throw new Error('Say why the completion email is not needed.')
      const attendanceReport = {
        waived: true,
        reason,
        at: new Date().toISOString(),
        byUserId: body.byUserId || undefined,
      }
      workflowRunRepository.updateRun(run.id, { output: { ...(run.output || {}), attendanceReport } })
      const { workflowService } = await import('../../WorkflowService')
      const done = await workflowService.resumeWorkflow(run.id, { attendanceReport })
      return { status: done.status, pauseReason: done.output?.pauseReason }
    }
    const filename = String(body.filename || '').trim() || 'Completion email (marked by the office)'
    await FieldExecutionActions.applyCompletionEmail(run.id, {
      filename,
      byUserId: body.byUserId,
    })
    const refreshed = workflowRunRepository.findRunById(runId)
    return { status: String(refreshed?.status || 'running'), pauseReason: refreshed?.output?.pauseReason }
  }

  /** Writes the completion email onto the run and resumes when paused for it. */
  public static async applyCompletionEmail(
    runId: string,
    file: { filename?: string; attachmentId?: string; intakeId?: string; byUserId?: string },
  ): Promise<void> {
    const run = workflowRunRepository.findRunById(runId)
    if (!run) return
    if (run.output?.attendanceReport?.receivedAt) {
      const filed = run.output.attendanceReport as Record<string, unknown>
      if (file.attachmentId && !filed.attachmentId) {
        workflowRunRepository.updateRun(run.id, {
          output: {
            ...run.output,
            attendanceReport: {
              ...filed,
              attachmentId: file.attachmentId,
              ...(file.intakeId ? { intakeId: file.intakeId } : {}),
            },
          },
        })
      }
      return
    }
    if (run.output?.attendanceReport?.waived) return
    const input = (run.input && typeof run.input === 'object' ? run.input : {}) as Record<string, any>
    const state = (run.output && typeof run.output === 'object' ? run.output : {}) as Record<string, any>
    const workflowInput = (state.workflowInput && typeof state.workflowInput === 'object' ? state.workflowInput : {}) as Record<string, any>
    const attendanceReport = {
      receivedAt: new Date().toISOString(),
      filename: file.filename || undefined,
      attachmentId: file.attachmentId || undefined,
      intakeId: file.intakeId || undefined,
      jobRunId: run.id,
      storeNumber: String(workflowInput.storeNumber || input.storeNumber || '').trim() || undefined,
      poNumber: String(workflowInput.poNumber || workflowInput.reference || input.poNumber || input.reference || '').trim() || undefined,
      ...(file.byUserId ? { byUserId: file.byUserId } : {}),
    }
    workflowRunRepository.updateRun(run.id, { output: { ...(run.output || {}), attendanceReport } })
    if (run.status === 'paused' && String(run.output?.pauseReason || '') === 'await_attendance_report') {
      const { workflowService } = await import('../../WorkflowService')
      await workflowService.resumeWorkflow(run.id, { attendanceReport })
    }
  }

  /** The store's contractor attendance report, kept on the job after sign-off and before it closes. */
  public static async recordAttendanceReport(context: WorkflowActionContext) {
    const existing = context.state.attendanceReport
    if (context.runId) FieldExecutionActions.closeStageCards(context.runId, `${context.runId}:attendance-report`)
    if (existing?.receivedAt || existing?.waived) return
    const incoming = context.input?.attendanceReport
    if (incoming?.waived) {
      const reason = String(incoming.reason || '').trim()
      if (!reason) throw new Error('Say why the attendance report is not needed.')
      context.state.attendanceReport = { waived: true, reason, at: new Date().toISOString() }
      return
    }
    const filename = String(incoming?.filename || '').trim()
    const attachmentId = String(incoming?.attachmentId || '').trim()
    if (!filename && !attachmentId) throw new Error('The contractor attendance report is not on the job yet.')
    context.state.attendanceReport = {
      receivedAt: new Date().toISOString(),
      filename: filename || undefined,
      attachmentId: attachmentId || undefined,
      orderNumber: String(context.input?.poNumber || context.input?.reference || '').trim() || undefined,
      jobRunId: context.runId || undefined,
      storeNumber: String(context.input?.storeNumber || '').trim() || undefined,
      poNumber: String(context.input?.poNumber || context.input?.reference || '').trim() || undefined,
    }
  }

  /**
   * Sign-off and payout are done by their own people. When the run stops at one of those
   * steps, put a card in that person's inbox so they know the job is waiting for them.
   */
  private static notifyStagePerson(context: WorkflowActionContext, reason: string): void {
    if (!context.runId || !context.tenantId) return
    const jobRef = jobRefOf(context.input, context.runId)
    const jobCard = fieldJobInboxCopy(context.input, context.runId)
    try {
      const workerStages: Record<string, { action: string; label: string }> = {
        await_worker_start: { action: 'start_job', label: 'Start the job' },
        await_arrival: { action: 'confirm_arrival', label: 'Confirm arrival' },
        // One on-site check: the site, the safety check and the before photos.
        await_site_inspection: { action: 'inspect_site', label: 'Do the on-site check' },
        await_risk_assessment: { action: 'assess_risk', label: 'Do the on-site check' },
        await_evidence_before: { action: 'capture_evidence', label: 'Do the on-site check' },
        await_evidence_concealed: { action: 'capture_evidence', label: 'Photo the hidden work' },
        await_evidence_receipt: { action: 'capture_evidence', label: 'Record materials or skip' },
        await_evidence_after: { action: 'capture_evidence', label: 'Finish work and add after photos' },
        // The worker closes the job with their staff card; the completion email then marks it done.
        await_acknowledgement: { action: 'acknowledge_execution', label: 'Close the job' },
      }
      const workerStage = workerStages[reason]
      const sourceId = `${context.runId}:stage:${reason}`
      DatabaseManager.getDatabase()
        .prepare(
          `UPDATE wallet_pending_offers SET resolved_at = ?
         WHERE issuer_tenant_id = ? AND source_type = 'workflow_stage_action'
           AND source_id = ? AND resolved_at IS NULL`,
        )
        .run(new Date().toISOString(), context.tenantId, context.runId)
      DatabaseManager.getDatabase()
        .prepare(
          `UPDATE wallet_pending_offers SET resolved_at = ?
         WHERE issuer_tenant_id = ? AND workflow_run_id = ? AND source_type = 'workflow_stage_action'
           AND json_extract(metadata, '$.continuation') = 1
           AND (COALESCE(json_extract(metadata, '$.pauseReason'), '') <> ? OR ? = 0)
           AND resolved_at IS NULL`,
        )
        .run(new Date().toISOString(), context.tenantId, context.runId, reason, workerStage ? 1 : 0)
      if (workerStage) {
        const worker = String(context.state.assignment?.assigneeId || context.input?.assigneeId || '')
        // Nobody stands in for the worker: without one the card is not written rather than sent to an owner.
        if (reason === 'await_acknowledgement') {
          FieldExecutionActions.closeStageCards(context.runId, `${context.runId}:signoff`)
          if (!worker) return
        }
        routeWorkflowStageInbox({
          orgTenantId: context.tenantId,
          requestType: 'field.site_access',
          workflowType: 'field_execution_fept',
          stageAction: workerStage.action,
          sourceId,
          assigneeUserId: worker,
          title: `${context.input?.practice ? 'Practice · ' : ''}${jobCard.title}: ${workerStage.label}`,
          body: fieldJobCardBody(jobCard, context.input?.practice
            ? 'This is a practice job. Nothing is billed or paid. Open it and do this step.'
            : reason === 'await_acknowledgement'
              ? /^\d{6,}$/.test(String(context.input?.poNumber || context.input?.reference || '').trim())
                ? 'Your after photos are in. Close the job with your staff card. The store then emails the completion report, and that marks the job done.'
                : 'Your after photos are in. Close the job with your staff card.'
              : 'This is the next step of your current job, not a new request. Open it to continue.'),
          extraMetadata: { workflowRunId: context.runId, pauseReason: reason, continuation: true, ...jobCard.metadata },
        })
        return
      }
      if (reason === 'await_attendance_report') {
        routeWorkflowStageInbox({
          orgTenantId: context.tenantId,
          requestType: 'field.review',
          workflowType: 'field_execution_fept',
          sourceId: `${context.runId}:attendance-report`,
          title: `Attendance report for job ${jobRef}`,
          body: 'The worker closed the job. The store emails the contractor attendance report (the completion report). It is filed on the job, and that marks the job done: the client is billed and the job closes.',
          extraMetadata: { workflowRunId: context.runId, pauseReason: reason },
        })
      } else if (reason === 'await_payout_release') {
        FieldExecutionActions.closeStageCards(context.runId, `${context.runId}:signoff`)
        routeWorkflowStageInbox({
          orgTenantId: context.tenantId,
          requestType: 'field.payout',
          workflowType: 'field_execution_fept',
          sourceId: `${context.runId}:payout`,
          assigneeUserId: explicitAssignee(context.input?.payoutUserId),
          title: `Release payment for job ${jobRef}`,
          body: 'The job is signed off. Release the payment from your wallet.',
          amount: typeof context.input?.amount === 'number' ? context.input.amount : undefined,
          extraMetadata: { workflowRunId: context.runId, workflowStage: 'ACKNOWLEDGED', pauseReason: reason },
        })
      }
    } catch (error: any) {
      logger.warn({ error: error?.message, runId: context.runId, reason }, 'Stage person inbox card was not written')
    }
  }

  /** Close any open inbox stage cards for the combined on-site check (site, safety, before photos). */
  private static closeOnSiteCheckCards(runId: string): void {
    for (const sourceId of [
      `${runId}:inspection`,
      `${runId}:stage:await_site_inspection`,
      `${runId}:stage:await_risk_assessment`,
      `${runId}:stage:await_evidence_before`,
    ]) {
      FieldExecutionActions.closeStageCards(runId, sourceId)
    }
  }

  /** Close open stage cards for a run (optionally one specific card source). */
  public static closeStageCards(runId: string, sourceId?: string): void {
    try {
      DatabaseManager.getDatabase()
        .prepare(
          `UPDATE wallet_pending_offers SET resolved_at = ?
           WHERE source_type = 'workflow_stage_action'
             AND (source_id = ? OR (? IS NULL AND workflow_run_id = ?)) AND resolved_at IS NULL`,
        )
        .run(new Date().toISOString(), sourceId || runId, sourceId || null, runId)
    } catch (error: any) {
      logger.warn({ error: error?.message, runId }, 'Could not close stage cards')
    }
  }

  /**
   * Adds how far the phone was from the site. A slow or unreachable map does not stop the arrival.
   * A site the map placed, with the phone clearly too far away, is refused unless the office accepts it.
   */
  private static async measureArrival(tenantId: string | undefined, value: any) {
    if (!tenantId || !value?.site?.address || !value.gps) return
    try {
      const { jobDashboardSettingsService } = await import('../../JobDashboardSettingsService')
      const result = await Promise.race([
        jobDashboardSettingsService.checkSite(tenantId, {
          address: value.site.address,
          latitude: value.gps.lat,
          longitude: value.gps.lng,
          accuracy: value.gps.accuracy,
        }),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 15_000)),
      ])
      if (result?.found) {
        value.site = {
          ...value.site,
          distanceMeters: result.distanceMeters,
          atSite: result.atSite,
          ...(result.approximate ? { approximate: true } : {}),
        }
      }
    } catch (error) {
      logger.debug({ err: error }, 'Arrival site check skipped')
    }
  }

  /**
   * Record a pre-work checkpoint (site inspection, risk assessment, arrival proof).
   * Runs after the matching `field.pause`; the resume API has already validated the payload.
   */
  public static async checkpoint(context: WorkflowActionContext, config: any = {}) {
    const name = config?.checkpoint as FeptCheckpointName
    const def = FEPT_CHECKPOINTS[name]
    if (!def) throw new Error(`field.checkpoint requires a known checkpoint (got ${String(config?.checkpoint)})`)

    const checkpoints = (context.state.checkpoints = { ...(context.state.checkpoints || {}) })

    if (!isCheckpointRequired(context.input, def)) {
      checkpoints[name] = { status: 'waived', waivedAt: new Date().toISOString() }
      return
    }
    if (checkpoints[name]?.status === 'completed') {
      logger.debug({ checkpoint: name }, 'Idempotent checkpoint')
      return
    }

    const check = validateCheckpointPayload(name, context.input?.[def.inputKey], {
      riskAssessment: FieldExecutionActions.riskAssessmentOptions(context.state),
    })
    if (!check.ok) throw new Error(check.error)
    if (name === 'arrival') await FieldExecutionActions.measureArrival(context.tenantId, check.value)

    const completedBy =
      context.input?.actedByUserId || context.state.assignment?.assigneeId || context.input?.assigneeId
    const completedAt = new Date().toISOString()
    checkpoints[name] = { status: 'completed', completedAt, completedBy, data: check.value }
    context.state[def.inputKey] = { ...check.value, completedAt, completedBy }
    delete context.state.pauseReason
    if (context.runId && name === 'completion_review')
      FieldExecutionActions.closeStageCards(context.runId, `${context.runId}:review`)
    if (context.runId && name === 'site_inspection')
      FieldExecutionActions.closeStageCards(context.runId, `${context.runId}:inspection`)

    // Combined on-site check: if the worker already submitted the before photos alongside the
    // site/safety answers, persist them durably right now so they can never be lost if a legacy
    // snapshot pauses or stops before the later `field.capture_evidence` step.
    if (
      (name === 'site_inspection' || name === 'risk_assessment') &&
      !(context.state.evidenceBefore?.evidenceHash || context.state.evidence?.before?.evidenceHash) &&
      context.input?._resumeData &&
      typeof context.input._resumeData === 'object' &&
      beforePhotosIn(context.input._resumeData)
    ) {
      await FieldExecutionActions.captureEvidence(context, {
        phase: 'before',
        requireGps: Boolean(context.input._resumeData.gps),
      })
    }

    // A passing check clears every hold still gating it. The worker's "what changed" stays on the hold.
    const holdsCleared = FieldExecutionActions.clearHolds(context.state, name, {
      clearedBy: completedBy,
      clearedAt: completedAt,
      whatChanged: typeof (check.value as any).whatChanged === 'string' ? (check.value as any).whatChanged : undefined,
      runId: context.runId,
    })

    new ReconciliationService().recordEvent(getProviderRef(context), def.reconciliationEvent, 'workflow', {
      tenantId: context.tenantId,
      checkpoint: name,
      completedBy,
      completedAt,
      holdsCleared: holdsCleared.length || undefined,
    })

    if (name === 'arrival' && completedBy && context.tenantId && context.runId) {
      const gps = (check.value as { gps?: { lat?: number; lng?: number } }).gps
      const { tenantId, runId } = context
      void import('../../AttendanceService')
        .then(({ attendanceService }) => attendanceService.startDayFromArrival(tenantId, String(completedBy), runId, gps))
        .catch(() => undefined)
    }

    emitFeptOutboxEvent({
      context,
      topic: 'field.checkpoint.completed',
      dedupeKey: `fept-checkpoint:${context.runId}:${name}`,
      payload: {
        checkpoint: name,
        completedBy,
        workflowStage: context.state.workflowStage,
        holdsCleared: holdsCleared.length,
        clearedHoldIds: holdsCleared.map((hold) => hold.id).filter(Boolean),
      },
    })
  }

  // ── Safety holds (stop-work calls) ────────────────────────────────────────────

  /** True while a hold on this checkpoint has not been cleared by a passing check. */
  private static hasLiveHold(state: Record<string, any> | undefined, checkpoint: FeptCheckpointName): boolean {
    return holdsOf(state).some((hold) => String(hold?.checkpoint || '') === checkpoint && isHoldLive(hold))
  }

  /** What the safety check has to respect: any live hold, and holds still waiting for the organisation. */
  private static riskAssessmentOptions(state: Record<string, any> | undefined) {
    return {
      openHold: FieldExecutionActions.hasLiveHold(state, 'risk_assessment'),
      waitingForOrganisation: holdsOf(state).some(
        (hold) => String(hold?.checkpoint || '') === 'risk_assessment' && holdWaitsForOrganisation(hold),
      ),
    }
  }

  /** Mark every live hold on a checkpoint cleared and close its inbox cards. Returns the holds touched. */
  private static clearHolds(
    state: Record<string, any>,
    checkpoint: FeptCheckpointName,
    params: { clearedBy?: string; clearedAt: string; whatChanged?: string; runId?: string },
  ): SafetyHold[] {
    const cleared: SafetyHold[] = []
    for (const hold of holdsOf(state)) {
      if (String(hold?.checkpoint || '') !== checkpoint || !isHoldLive(hold)) continue
      hold.status = 'cleared'
      hold.clearedAt = params.clearedAt
      hold.clearedBy = params.clearedBy
      if (params.whatChanged) hold.whatChanged = params.whatChanged
      cleared.push(hold)
      if (params.runId && hold.id) {
        FieldExecutionActions.closeStageCards(params.runId, safetyHoldCardId(params.runId, hold.id))
        FieldExecutionActions.closeStageCards(params.runId, safetyResumeCardId(params.runId, hold.id))
      }
    }
    return cleared
  }

  /**
   * The worker said the job is not safe. Record the hold once (a retry of the same call adds
   * nothing), tell the organisation, and leave the run paused on the same check.
   */
  private static raiseHold(params: {
    runId: string
    run: { tenantId: string; input?: Record<string, any> | null }
    state: Record<string, any>
    checkpoint: FeptCheckpointName
    reason: string
    attempt?: Record<string, unknown>
    by?: string
  }): { hold: SafetyHold; created: boolean } {
    const { runId, run, state, checkpoint, reason, attempt, by } = params
    const holds = holdsOf(state)
    const photo =
      attempt && typeof (attempt as any).holdPhoto === 'object' && (attempt as any).holdPhoto
        ? {
            photoUri: String((attempt as any).holdPhoto.photoUri || ''),
            evidenceHash: String((attempt as any).holdPhoto.evidenceHash || ''),
          }
        : undefined
    const holdReason = String((attempt as any)?.holdReason || reason)
    const hazards = Array.isArray((attempt as any)?.hazards) ? ((attempt as any).hazards as string[]) : undefined
    const fixBy = safetyHoldFixBy((attempt as any)?.fixBy)

    // Natural replay key: the newest open hold on this check with the same reason and photo.
    // A replay never changes who fixes it, so resending cannot unlock a hold waiting for the organisation.
    const newest = [...holds].reverse().find((hold) => String(hold?.checkpoint || '') === checkpoint)
    if (
      newest &&
      String(newest.status || 'open') === 'open' &&
      String(newest.reason || '') === holdReason &&
      String(newest.photo?.evidenceHash || '') === String(photo?.evidenceHash || '')
    ) {
      return { hold: newest, created: false }
    }

    const hold: SafetyHold = {
      id: randomUUID(),
      checkpoint,
      status: 'open',
      at: new Date().toISOString(),
      by,
      reason: holdReason,
      attempt,
      photo,
      hazards,
      fixBy,
    }
    state.checkpointBlocks = [...holds, hold]
    DatabaseManager.getDatabase()
      .prepare(`UPDATE workflow_runs SET output = ? WHERE id = ?`)
      .run(JSON.stringify(state), runId)

    if (checkpoint !== 'risk_assessment') return { hold, created: true }

    const input = (run.input && typeof run.input === 'object' ? run.input : {}) as Record<string, any>
    const jobRef = jobRefOf(input, runId)
    const holdNumber = holds.filter((item) => String(item?.checkpoint || '') === checkpoint).length + 1
    try {
      routeWorkflowStageInbox({
        orgTenantId: run.tenantId,
        requestType: 'field.safety_hold',
        workflowType: 'field_execution_fept',
        sourceId: safetyHoldCardId(runId, hold.id),
        title: `Safety hold on job ${jobRef}`,
        body:
          fixBy === 'worker'
            ? `The worker says it is not safe to start: ${holdReason}. They will fix it on site and redo the safety check. If you sort it out first, mark it resolved.`
            : `The worker says it is not safe to start: ${holdReason}. They are waiting for you. Sort the issue out, then mark it resolved so the worker can redo the safety check.`,
        amount: typeof input.amount === 'number' ? input.amount : undefined,
        extraMetadata: {
          workflowRunId: runId,
          workflowStage: state.workflowStage,
          pauseReason: state.pauseReason,
          holdId: hold.id,
          holdNumber,
          holdFixBy: fixBy,
          raisedBy: by,
        },
      })
    } catch (error: any) {
      logger.warn({ error: error?.message, runId }, 'Safety hold inbox card was not written')
    }

    new ReconciliationService().recordEvent(providerRefOf(input, runId), 'RISK_ASSESSMENT_HOLD_RAISED', 'workflow', {
      tenantId: run.tenantId,
      checkpoint,
      holdId: hold.id,
      holdNumber,
      raisedBy: by,
      raisedAt: hold.at,
      reason: holdReason,
      fixBy,
      evidenceHash: photo?.evidenceHash,
    })

    outboxService.enqueue({
      topic: 'field.checkpoint.held',
      aggregateKey: run.tenantId,
      dedupeKey: `fept-hold:${runId}:${hold.id}`,
      payload: {
        runId,
        tenantId: run.tenantId,
        providerRef: providerRefOf(input, runId),
        emittedAt: hold.at,
        checkpoint,
        holdId: hold.id,
        holdNumber,
        raisedBy: by,
        reason: holdReason,
        fixBy,
        evidenceHash: photo?.evidenceHash,
      },
    })

    return { hold, created: true }
  }

  /**
   * Tell the worker to redo the safety check. Goes to the job's worker; when the job names no
   * member (a phone contact, or nobody yet), to the person who raised the hold; failing that, to
   * whoever "Who does what" chose for the safety check. Never silently dropped.
   */
  private static sendSafetyResumeCard(params: {
    runId: string
    run: { tenantId: string; input?: Record<string, any> | null }
    state: Record<string, any>
    hold: SafetyHold
    title: string
    body: string
    resolvedBy?: string
  }): number {
    const { runId, run, state, hold } = params
    const input = (run.input && typeof run.input === 'object' ? run.input : {}) as Record<string, any>
    const recipient =
      explicitAssignee(state.assignment?.assigneeId || input.assigneeId) ||
      (hold.carriedOver?.length ? undefined : explicitAssignee(hold.by))
    try {
      const { routed } = routeWorkflowStageInbox({
        orgTenantId: run.tenantId,
        requestType: 'field.safety_resume',
        workflowType: 'field_execution_fept',
        sourceId: safetyResumeCardId(runId, hold.id),
        assigneeUserId: recipient,
        title: `Job ${jobRefOf(input, runId)}: ${params.title}`,
        body: params.body,
        amount: typeof input.amount === 'number' ? input.amount : undefined,
        extraMetadata: {
          workflowRunId: runId,
          workflowStage: state.workflowStage,
          pauseReason: state.pauseReason,
          holdId: hold.id,
          resolvedBy: params.resolvedBy,
        },
      })
      if (!routed) logger.warn({ runId, holdId: hold.id }, 'Nobody could be told to redo the safety check')
      return routed
    } catch (error: any) {
      logger.warn({ error: error?.message, runId }, 'Safety resume inbox card was not written')
      return 0
    }
  }

  /**
   * The organisation sorted the issue out (or decided it was never one). Mark the hold
   * resolved and send the worker back to redo the same safety check. The organisation does
   * not pass the check itself: only the worker on site does.
   */
  public static resolveHold(
    runId: string,
    holdId: string,
    note: string,
    actedByUserId?: string,
  ): {
    holdId: string
    status: SafetyHold['status']
    resolvedAt?: string
    resolvedBy?: string
    resolutionNote?: string
  } {
    const run = workflowRunRepository.findRunById(runId)
    if (!run) throw new Error(`Run not found: ${runId}`)
    const state = (run.output && typeof run.output === 'object' ? { ...run.output } : {}) as Record<string, any>
    const holds = holdsOf(state)
    const hold = holds.find((item) => String(item?.id || '') === String(holdId || ''))
    if (!hold) throw new Error('That hold is not on this job.')

    const status = String(hold.status || 'open') as SafetyHold['status']
    if (status === 'resolved') {
      return {
        holdId: hold.id,
        status,
        resolvedAt: hold.resolvedAt,
        resolvedBy: hold.resolvedBy,
        resolutionNote: hold.resolutionNote,
      }
    }
    if (status !== 'open') {
      throw new Error(
        status === 'cleared' ? 'This hold is already cleared.' : 'This hold ended when the job was reassigned.',
      )
    }
    const resolutionNote = String(note || '')
      .trim()
      .slice(0, 1000)
    if (!resolutionNote) throw new Error('Say what was done about the issue before you mark it resolved.')

    const now = new Date().toISOString()
    hold.status = 'resolved'
    hold.resolvedAt = now
    hold.resolvedBy = actedByUserId
    hold.resolutionNote = resolutionNote
    state.checkpointBlocks = holds
    DatabaseManager.getDatabase()
      .prepare(`UPDATE workflow_runs SET output = ? WHERE id = ?`)
      .run(JSON.stringify(state), runId)

    FieldExecutionActions.closeStageCards(runId, safetyHoldCardId(runId, hold.id))

    const input = (run.input && typeof run.input === 'object' ? run.input : {}) as Record<string, any>
    const assigneeId = explicitAssignee(state.assignment?.assigneeId || input.assigneeId)
    if (hold.checkpoint === 'risk_assessment') {
      FieldExecutionActions.sendSafetyResumeCard({
        runId,
        run,
        state,
        hold,
        title: 'safety issue resolved',
        body: `Your organisation says the issue is sorted: ${resolutionNote}. Open the job and redo the safety check before any work.`,
        resolvedBy: actedByUserId,
      })
    }

    new ReconciliationService().recordEvent(providerRefOf(input, runId), 'RISK_ASSESSMENT_HOLD_RESOLVED', 'workflow', {
      tenantId: run.tenantId,
      checkpoint: hold.checkpoint,
      holdId: hold.id,
      resolvedBy: actedByUserId,
      resolvedAt: now,
      note: resolutionNote,
    })

    outboxService.enqueue({
      topic: 'field.checkpoint.hold_resolved',
      aggregateKey: run.tenantId,
      dedupeKey: `fept-hold-resolved:${runId}:${hold.id}`,
      payload: {
        runId,
        tenantId: run.tenantId,
        providerRef: providerRefOf(input, runId),
        emittedAt: now,
        checkpoint: hold.checkpoint,
        holdId: hold.id,
        resolvedBy: actedByUserId,
        assigneeId,
        note: resolutionNote,
      },
    })

    return { holdId: hold.id, status: 'resolved', resolvedAt: now, resolvedBy: actedByUserId, resolutionNote }
  }

  /**
   * The worker went out and could not finish (no access, store closed, parts needed…). The job
   * stays on the step it reached and waits for the office to re-book it; the office is told.
   * A job holds one open failed visit, so sending the same report again records nothing new.
   */
  public static reportFailedVisit(
    runId: string,
    params: { reason: string; note?: string },
    reportedBy?: string,
  ): { visit: FailedVisit; created: boolean } {
    const run = workflowRunRepository.findRunById(runId)
    if (!run) throw new Error(`Run not found: ${runId}`)
    const state = (run.output && typeof run.output === 'object' ? { ...run.output } : {}) as Record<string, any>
    const open = openFailedVisit(state)
    if (open) return { visit: open, created: false }

    const stage = String(state.workflowStage || '').toUpperCase()
    const pauseReason = String(state.pauseReason || '').toLowerCase()
    if (run.status !== 'paused' || ['COMPLETED', 'CANCELLED', 'REVOKED'].includes(stage)) {
      throw new Error('Only a job that is still under way can have a failed visit.')
    }
    if (!pauseReason.startsWith('await_') || NOT_ON_SITE_STEPS.has(pauseReason)) {
      throw new Error('A failed visit is reported while the job is out on site, before the work is finished.')
    }
    if (!isFailedVisitReason(params.reason)) throw new Error('Choose why the visit could not be finished.')
    const note = String(params.note || '')
      .trim()
      .slice(0, 1000)
    if (params.reason === 'other' && !note) throw new Error('Say what stopped the visit.')

    const input = (run.input && typeof run.input === 'object' ? run.input : {}) as Record<string, any>
    const visit: FailedVisit = {
      id: randomUUID(),
      reason: params.reason,
      ...(note ? { note } : {}),
      at: new Date().toISOString(),
      by: reportedBy,
      workerId: explicitAssignee(state.assignment?.assigneeId || input.assigneeId),
      status: 'open',
    }
    state.failedVisits = [...failedVisitsOf(state), visit]
    DatabaseManager.getDatabase().prepare(`UPDATE workflow_runs SET output = ? WHERE id = ?`).run(JSON.stringify(state), runId)

    const jobRef = jobRefOf(input, runId)
    const why = `${failedVisitReasonLabel(visit.reason)}${note ? `: ${note}` : ''}`
    try {
      routeWorkflowStageInbox({
        orgTenantId: run.tenantId,
        requestType: 'field.failed_visit',
        workflowType: 'field_execution_fept',
        sourceId: failedVisitCardId(runId, visit.id),
        title: `Visit failed on job ${jobRef}`,
        body: `The visit could not be finished. ${why}. Re-book the job with a new date.`,
        amount: typeof input.amount === 'number' ? input.amount : undefined,
        extraMetadata: {
          workflowRunId: runId,
          workflowStage: state.workflowStage,
          pauseReason: state.pauseReason,
          failedVisitId: visit.id,
          reportedBy,
        },
      })
    } catch (error: any) {
      logger.warn({ error: error?.message, runId }, 'Failed visit inbox card was not written')
    }

    new ReconciliationService().recordEvent(providerRefOf(input, runId), 'FAILED_VISIT_REPORTED', 'workflow', {
      tenantId: run.tenantId,
      failedVisitId: visit.id,
      reason: visit.reason,
      note,
      reportedBy,
      workerId: visit.workerId,
      reportedAt: visit.at,
    })
    return { visit, created: true }
  }

  /**
   * The office gave a failed visit a new date (and, if it chose, a van). The job carries on from
   * the step it reached. Moving it to another worker is done first by `reassignRun`.
   */
  public static rebookFailedVisit(
    runId: string,
    visitId: string,
    params: { scheduledDate: string; vanId?: string; note?: string; reassigned?: boolean },
    actedByUserId?: string,
  ): { visit: FailedVisit; scheduledDate: string } {
    const run = workflowRunRepository.findRunById(runId)
    if (!run) throw new Error(`Run not found: ${runId}`)
    const state = (run.output && typeof run.output === 'object' ? { ...run.output } : {}) as Record<string, any>
    const visits = failedVisitsOf(state)
    const visit = visits.find((item) => String(item?.id || '') === String(visitId || ''))
    if (!visit) throw new Error('That failed visit is not on this job.')
    if (visit.status === 'rebooked') return { visit, scheduledDate: String(visit.rebookedFor || '') }

    const scheduledDate = String(params.scheduledDate || '').trim()
    const dateError = rebookDateError(scheduledDate)
    if (dateError) throw new Error(dateError)

    const db = DatabaseManager.getDatabase()
    const input = { ...((run.input && typeof run.input === 'object' ? run.input : {}) as Record<string, any>) }
    const vanId = String(params.vanId || '').trim()
    if (vanId) {
      const van = db
        .prepare(`SELECT registration, status FROM org_vans WHERE id = ? AND org_tenant_id = ? LIMIT 1`)
        .get(vanId, run.tenantId) as { registration?: string; status?: string } | undefined
      if (!van?.registration) throw new Error('That van is not on the register.')
      if (van.status !== 'active') throw new Error(`Van ${van.registration} is not on the road.`)
      input.vanId = vanId
      input.vehicleReference = van.registration
    }
    input.scheduledDate = scheduledDate

    const now = new Date().toISOString()
    const note = String(params.note || '')
      .trim()
      .slice(0, 1000)
    const assigneeId = explicitAssignee(state.assignment?.assigneeId || input.assigneeId)
    visit.status = 'rebooked'
    visit.rebookedAt = now
    visit.rebookedBy = actedByUserId
    visit.rebookedFor = scheduledDate
    visit.rebookedTo = assigneeId
    if (note) visit.rebookNote = note
    state.failedVisits = visits
    if (state.workflowInput && typeof state.workflowInput === 'object') {
      state.workflowInput = {
        ...state.workflowInput,
        scheduledDate,
        ...(vanId ? { vanId, vehicleReference: input.vehicleReference } : {}),
      }
    }
    db.prepare(`UPDATE workflow_runs SET input = ?, output = ? WHERE id = ?`).run(JSON.stringify(input), JSON.stringify(state), runId)

    FieldExecutionActions.closeStageCards(runId, failedVisitCardId(runId, visit.id))
    const jobRef = jobRefOf(input, runId)
    // A job moved to someone else already sent them its card; the same worker is told the new date.
    if (!params.reassigned && assigneeId) {
      try {
        routeWorkflowStageInbox({
          orgTenantId: run.tenantId,
          requestType: 'field.site_access',
          workflowType: 'field_execution_fept',
          sourceId: `${runId}:rebooked:${visit.id}`,
          assigneeUserId: assigneeId,
          title: `Job ${jobRef} re-booked for ${scheduledDate}`,
          body: `Go back on ${scheduledDate}${input.vehicleReference ? ` with van ${input.vehicleReference}` : ''}.${note ? ` ${note}` : ''} The job carries on from where it stopped.`,
          amount: typeof input.amount === 'number' ? input.amount : undefined,
          extraMetadata: { workflowRunId: runId, failedVisitId: visit.id, rebookedBy: actedByUserId },
        })
      } catch (error: any) {
        logger.warn({ error: error?.message, runId }, 'Re-booked job inbox card was not written')
      }
    }

    new ReconciliationService().recordEvent(providerRefOf(input, runId), 'FAILED_VISIT_REBOOKED', 'workflow', {
      tenantId: run.tenantId,
      failedVisitId: visit.id,
      rebookedBy: actedByUserId,
      rebookedFor: scheduledDate,
      rebookedTo: assigneeId,
      vanId: vanId || undefined,
      note,
    })
    return { visit, scheduledDate }
  }

  /**
   * Validate a resume submission before the engine runs the next step. A bad or blocking
   * checkpoint submission is rejected here so the run stays paused instead of failing.
   */
  /**
   * A mapped site with the phone clearly too far away stays paused. No site, a map that did not
   * answer, or an approximate place does not block the worker. The office can accept it with a reason.
   */
  private static async refuseOffSiteArrival(run: { tenantId?: string; input?: any }, arrival: any, actedByUserId?: string) {
    if (run.input?.practice === true || run.input?.practice === 1) return
    const reason = String(arrival?.offSiteReason || '').trim()
    if (arrival?.acceptedOffSite === true && reason) {
      const role = actedByUserId
        ? (
            DatabaseManager.getDatabase()
              .prepare(`SELECT role FROM org_memberships WHERE user_id = ? AND org_tenant_id = ? AND status = 'active'`)
              .get(actedByUserId, run.tenantId) as { role?: string } | undefined
          )?.role
        : undefined
      if (!seesJobOffice(role)) {
        throw new Error('Only the office can accept an arrival away from the site.')
      }
      return
    }
    const address = String(arrival?.site?.address || '').trim()
    const lat = Number(arrival?.gps?.lat)
    const lng = Number(arrival?.gps?.lng)
    if (!address || !Number.isFinite(lat) || !Number.isFinite(lng)) return
    const value = { site: { address }, gps: { lat, lng, accuracy: arrival?.gps?.accuracy } }
    await FieldExecutionActions.measureArrival(run.tenantId, value)
    if (value.site && (value.site as { approximate?: boolean }).approximate) return
    if (value.site && (value.site as { atSite?: boolean }).atSite === false) {
      const meters = Number((value.site as { distanceMeters?: number }).distanceMeters)
      const away = Number.isFinite(meters)
        ? ` This phone is ${meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`} from ${address}.`
        : ''
      throw new Error(
        `This arrival is not at the site.${away} Share a location at the site, enter the site code, or ask the office to accept it with a reason.`,
      )
    }
  }

  /**
   * True when this resume already carries the part of the on-site check this pause waits for:
   * the site check, a passing safety check, or the before photos with their location.
   */
  private static onSiteCheckCarries(context: WorkflowActionContext, reason: string): boolean {
    if (!ON_SITE_CHECK_PAUSES.has(reason)) return false
    const fresh = context.input?._resumeData
    if (!fresh || typeof fresh !== 'object') return false
    if (reason === 'await_site_inspection') return validateCheckpointPayload('site_inspection', fresh.siteInspection).ok
    if (reason === 'await_risk_assessment') {
      return validateCheckpointPayload('risk_assessment', fresh.riskAssessment, {
        riskAssessment: FieldExecutionActions.riskAssessmentOptions(context.state),
      }).ok
    }
    return beforePhotosIn(fresh)
  }

  public static async prepareResume(runId: string, resumeData: any, actedByUserId?: string): Promise<void> {
    const run = workflowRunRepository.findRunById(runId)
    if (!run || run.status !== 'paused') return
    const state = (run.output && typeof run.output === 'object' ? run.output : {}) as Record<string, any>
    if (String(state.pauseReason || '') === 'await_attendance_report') {
      const report = resumeData?.attendanceReport
      if (state.attendanceReport?.receivedAt || state.attendanceReport?.waived) return
      if (report?.waived && String(report.reason || '').trim()) return
      if (String(report?.filename || '').trim() || String(report?.attachmentId || '').trim()) return
      throw new Error('The contractor attendance report is not on the job yet.')
    }
    const pause = String(state.pauseReason || '').toLowerCase()
    if (ON_SITE_CHECK_PAUSES.has(pause)) {
      await FieldExecutionActions.prepareOnSiteCheck(run, state, pause, resumeData, actedByUserId)
      return
    }
    const def = FEPT_CHECKPOINT_BY_PAUSE_REASON[pause]
    if (!def) return
    if (state.checkpoints?.[def.name]?.status === 'completed') return
    if (!isCheckpointRequired(run.input as Record<string, any>, def)) return

    const check = validateCheckpointPayload(def.name, resumeData?.[def.inputKey], {
      riskAssessment: FieldExecutionActions.riskAssessmentOptions(state),
    })
    if (check.ok) {
      if (def.name === 'arrival') await FieldExecutionActions.refuseOffSiteArrival(run, resumeData?.arrival, actedByUserId)
      return
    }

    if (check.blocked) {
      // Durable hold row first, then the organisation's card and the events (see raiseHold).
      FieldExecutionActions.raiseHold({
        runId,
        run,
        state,
        checkpoint: def.name,
        reason: check.error,
        attempt: check.attempt,
        by: actedByUserId,
      })
    }
    throw new Error(check.error)
  }

  /**
   * The on-site check: the site check, the safety check and the before photos, in one answer.
   * Every unfinished site/safety part is checked before the job moves. "Not safe" holds the
   * job whatever else came with it. A legacy run at the photo pause keeps its saved checks.
   */
  private static async prepareOnSiteCheck(
    run: { id: string; tenantId: string; input?: Record<string, any> | null },
    state: Record<string, any>,
    pause: string,
    resumeData: any,
    actedByUserId?: string,
  ): Promise<void> {
    const input = (run.input || {}) as Record<string, any>
    const data = resumeData && typeof resumeData === 'object' ? resumeData : {}
    const parts: Array<{ def: FeptCheckpointDef; current: boolean }> = [
      { def: FEPT_CHECKPOINTS.site_inspection, current: pause === 'await_site_inspection' },
      { def: FEPT_CHECKPOINTS.risk_assessment, current: pause === 'await_risk_assessment' },
    ]
    for (const { def, current } of parts) {
      if (state.checkpoints?.[def.name]?.status === 'completed') continue
      if (!isCheckpointRequired(input, def)) continue
      const raw = data[def.inputKey]
      // Older runs can still submit one part per pause; the combined form sends both parts together.
      if (raw === undefined && !current) continue
      const check = validateCheckpointPayload(def.name, raw, {
        riskAssessment: FieldExecutionActions.riskAssessmentOptions(state),
      })
      if (check.ok) continue
      if (check.blocked) {
        FieldExecutionActions.raiseHold({
          runId: run.id,
          run,
          state,
          checkpoint: def.name,
          reason: check.error,
          attempt: check.attempt,
          by: actedByUserId,
        })
      }
      throw new Error(check.error)
    }
    // At the before-photo pause the evidence step checks the photos itself (and its order).
    if (pause === 'await_evidence_before') return
    const sentPhotos = String(data.phase || '').toLowerCase() === 'before'
    if (sentPhotos && !beforePhotosIn(data)) {
      throw new Error("Take the before photos with this device's location on, then save the on-site check.")
    }
  }

  public static async captureEvidence(context: WorkflowActionContext, config: any = {}) {
    if (
      config.requireFlag &&
      !flagEnabled(context.input, String(config.requireFlag), config.requiredByDefault !== false)
    ) {
      return
    }
    const requireGps = Boolean(config.requireGps)
    const requirePhoto = Boolean(config.requirePhoto)
    const requireSignature = Boolean(config.requireAcknowledgementSignature)

    // Revolutionary: VC-First Evidence
    const performanceVc = context.input?.performanceVc
    const receiptVc = context.input?.receiptVc
    const isVcEvidence = !!(performanceVc || receiptVc)

    const workerId = context.input?.assigneeId || context.state.assignment?.assigneeId
    const actedBy = typeof context.input?.actedByUserId === 'string' ? context.input.actedByUserId : undefined
    const evidence = {
      // Someone other than the worker sent these for them (an owner, admin or supervisor).
      addedBy: actedBy && workerId && actedBy !== workerId ? actedBy : undefined,
      evidenceHash: context.input?.evidenceHash || performanceVc?.id || receiptVc?.id,
      gps: context.input?.gps || performanceVc?.credentialSubject?.location || receiptVc?.credentialSubject?.location,
      photoUri:
        context.input?.photoUri || performanceVc?.credentialSubject?.photo || receiptVc?.credentialSubject?.photo,
      signature: context.input?.signature,
      capturedBy: context.input?.assigneeId || context.state.assignment?.assigneeId,
      // Server-sealed time: set here, never trusted from the client.
      capturedAt: new Date().toISOString(),
      // Device time when the live photo was taken (informational; shown next to the sealed time).
      deviceCapturedAt:
        typeof context.input?.deviceCapturedAt === 'string' && !Number.isNaN(Date.parse(context.input.deviceCapturedAt))
          ? new Date(context.input.deviceCapturedAt).toISOString()
          : undefined,
      notes:
        context.input?.notes ||
        performanceVc?.credentialSubject?.description ||
        receiptVc?.credentialSubject?.description,
      vcId: performanceVc?.id || receiptVc?.id,
      vcType: performanceVc ? 'PerformanceVC' : receiptVc ? 'ReceiptVC' : undefined,
      // Extra photos taken in the same step. The first photo stays the sealed one.
      attachments: extraEvidenceAttachments(context.input?.attachments),
      purchases: undefined as unknown[] | undefined,
    }

    const phaseRaw = String(
      context.input?.phase || config.phase || (context.state.workflowStage === 'IN_PROGRESS' ? 'before' : 'after'),
    ).toLowerCase()
    const phase =
      phaseRaw === 'receipt'
        ? 'receipt'
        : phaseRaw === 'concealed'
          ? 'concealed'
          : phaseRaw === 'after'
            ? 'after'
            : 'before'
    // A step waits for one kind of evidence. Photos for another step cannot be saved into it.
    const stepPhase = String(config.phase || '').toLowerCase()
    const sentPhase = String(context.input?.phase || '').toLowerCase()
    if (stepPhase && sentPhase && stepPhase !== sentPhase) {
      throw new Error(`This step is waiting for ${stepPhase} evidence, not ${sentPhase}`)
    }

    const existingBeforeHash =
      context.state.evidenceBefore?.evidenceHash || context.state.evidence?.before?.evidenceHash
    const existingConcealedHash =
      context.state.evidenceConcealed?.evidenceHash || context.state.evidence?.concealed?.evidenceHash
    const existingAfterHash = context.state.evidenceAfter?.evidenceHash || context.state.evidence?.after?.evidenceHash
    const existingReceiptHash =
      context.state.evidenceReceipt?.evidenceHash || context.state.evidence?.receipt?.evidenceHash

    // Receipts are only there when materials were bought for the job. The worker can say
    // "no materials bought" and the job carries on to the work; the receipt record is then skipped.
    if (phase === 'receipt' && !evidence.evidenceHash && context.input?.noReceipt === true) {
      if (!existingBeforeHash) throw new Error('Before evidence must be uploaded before receipt evidence')
      if (existingReceiptHash) {
        throw new Error('Receipts are already on this job. They cannot be removed by saying no materials were bought.')
      }
      if (context.state.evidenceReceipt?.skipped) {
        logger.debug({ runId: context.runId }, 'Idempotent receipt skip')
        return
      }
      const skipped = {
        skipped: true,
        capturedBy: context.input?.actedByUserId || context.input?.assigneeId || context.state.assignment?.assigneeId,
        capturedAt: new Date().toISOString(),
        notes: context.input?.notes,
      }
      context.state.evidenceReceipt = skipped
      context.state.evidence = { ...(context.state.evidence || {}), receipt: skipped }
      new ReconciliationService().recordEvent(getProviderRef(context), 'WORK_EVIDENCE_RECEIPT', 'workflow', {
        tenantId: context.tenantId,
        phase,
        skipped: true,
        notes: skipped.notes,
        capturedBy: skipped.capturedBy,
      })
      return
    }

    // Materials bought through "Buy materials": the receipt and supplier bill numbers recorded
    // on that purchase become this job's receipt record, sealed the same way as a photo.
    if (phase === 'receipt' && !evidence.evidenceHash && context.input?.usePurchaseReceipts === true) {
      const { workflowHandoffService } = await import('../WorkflowHandoffService')
      const purchases = context.runId ? workflowHandoffService.purchaseReceipts(context.runId) : []
      if (purchases.length === 0) throw new Error('No purchase receipts have come back to this job yet')
      // The photos taken when each purchase was marked bought, delivered or paid are this
      // step's photos; the first is the sealed one. A wallet record stands in where no photo
      // was taken.
      const photos = purchases.filter((receipt) => receipt.photoUri)
      const records = purchases.filter((receipt) => !receipt.photoUri && receipt.record)
      if (photos.length === 0 && records.length === 0) {
        throw new Error('The purchase receipts have no photo or wallet record yet')
      }
      const [first, ...rest] = photos
      evidence.evidenceHash =
        first?.sha256 ||
        createHash('sha256')
          .update(JSON.stringify(purchases.map((p) => p.sha256 || p.record?.id)))
          .digest('hex')
      evidence.photoUri = first?.photoUri
      evidence.attachments = rest.map((receipt) => ({
        photoUri: receipt.photoUri,
        kind: 'photo',
        evidenceHash: receipt.sha256,
        notes: [receipt.step, receipt.receiptRef || receipt.billRef].filter(Boolean).join(' '),
      }))
      if (!first && records[0]?.record) {
        evidence.vcId = records[0].record.id
        evidence.vcType = 'ReceiptVC'
      }
      evidence.purchases = purchases.map(({ photoUri, ...receipt }) => ({ ...receipt, hasPhoto: Boolean(photoUri) }))
      evidence.notes =
        evidence.notes ||
        purchases
          .map((receipt) => [receipt.step, receipt.receiptRef || receipt.billRef].filter(Boolean).join(' '))
          .join(', ')
    }

    if (!evidence.evidenceHash) {
      if (
        (phase === 'before' && existingBeforeHash) ||
        (phase === 'after' && existingAfterHash) ||
        (phase === 'concealed' && existingConcealedHash) ||
        (phase === 'receipt' && (existingReceiptHash || context.state.evidenceReceipt?.skipped))
      ) {
        logger.debug({ runId: context.runId, phase }, 'Idempotent evidence capture: phase already recorded')
        return
      }
      // FEPT: pause the run so the field worker can submit photo evidence from the mobile app
      logger.info({ runId: context.runId }, 'Pausing workflow � awaiting field evidence upload')
      throw new Error('WORKFLOW_PAUSE')
    }
    // Template-wide `requireGps` / `requirePhoto` are about live site photos (before / after).
    // Receipts come from the purchase that was marked bought, delivered or paid, or from a
    // wallet record, so a location is never asked for and a wallet record stands in for a photo.
    if (requireGps && phase !== 'receipt' && !evidence.gps) throw new Error('GPS evidence is required')
    if (requirePhoto && !evidence.photoUri && !(phase === 'receipt' && evidence.vcId)) {
      throw new Error('Photo evidence is required')
    }
    if (requireSignature && !evidence.signature) throw new Error('Signature evidence is required')

    if (phase === 'before') {
      if (existingBeforeHash && !existingAfterHash && existingBeforeHash !== evidence.evidenceHash) {
        throw new Error('Before evidence is already captured. Upload after-work evidence with phase=after.')
      }

      if (existingBeforeHash && existingBeforeHash === evidence.evidenceHash) {
        logger.debug({ evidenceHash: evidence.evidenceHash }, 'Idempotent before-evidence capture')
        return
      }

      context.state.evidenceBefore = evidence
      context.state.evidence = {
        ...(context.state.evidence || {}),
        before: evidence,
        latest: evidence,
        phase: 'before',
        evidenceHash: evidence.evidenceHash,
        photoUri: evidence.photoUri,
      }
      if (context.runId) FieldExecutionActions.closeOnSiteCheckCards(context.runId)
    } else if (phase === 'after') {
      if (!existingBeforeHash) {
        throw new Error('Before evidence must be uploaded before after evidence')
      }

      if (existingAfterHash && existingAfterHash === evidence.evidenceHash) {
        logger.debug({ evidenceHash: evidence.evidenceHash }, 'Idempotent after-evidence capture')
        return
      }

      context.state.evidenceAfter = evidence
      context.state.evidence = {
        ...(context.state.evidence || {}),
        after: evidence,
        latest: evidence,
        phase: 'after',
        evidenceHash: evidence.evidenceHash,
        photoUri: evidence.photoUri,
      }

      await FieldExecutionActions.transition(context, { to: 'EVIDENCE_CAPTURED' })
    } else if (phase === 'concealed') {
      if (!existingBeforeHash) {
        throw new Error('Before evidence must be uploaded before concealed-work evidence')
      }
      if (existingAfterHash) {
        throw new Error('Concealed-work evidence must be captured before after-work evidence')
      }
      if (existingConcealedHash) {
        if (existingConcealedHash === evidence.evidenceHash) {
          logger.debug({ evidenceHash: evidence.evidenceHash }, 'Idempotent concealed-work evidence capture')
          return
        }
        throw new Error('Concealed-work evidence is already captured for this job')
      }

      context.state.evidenceConcealed = evidence
      context.state.evidence = {
        ...(context.state.evidence || {}),
        concealed: evidence,
        latest: evidence,
        phase: 'concealed',
        evidenceHash: evidence.evidenceHash,
        photoUri: evidence.photoUri,
      }
    } else if (phase === 'receipt') {
      // Materials are bought during the job, so receipts come after the before photos.
      if (!existingBeforeHash) {
        throw new Error('Before evidence must be uploaded before receipt evidence')
      }

      if (existingReceiptHash && existingReceiptHash === evidence.evidenceHash) {
        logger.debug({ evidenceHash: evidence.evidenceHash }, 'Idempotent receipt-evidence capture')
        return
      }

      context.state.evidenceReceipt = evidence
      context.state.evidence = {
        ...(context.state.evidence || {}),
        receipt: evidence,
        latest: evidence,
        phase: 'receipt',
        evidenceHash: evidence.evidenceHash,
        photoUri: evidence.photoUri,
      }
    }

    const providerRef = getProviderRef(context)
    const eventType =
      phase === 'before'
        ? 'WORK_EVIDENCE_BEFORE'
        : phase === 'concealed'
          ? 'WORK_EVIDENCE_CONCEALED'
          : phase === 'after'
            ? 'WORK_EVIDENCE_AFTER'
            : 'WORK_EVIDENCE_RECEIPT'
    new ReconciliationService().recordEvent(providerRef, eventType, 'workflow', {
      tenantId: context.tenantId,
      phase,
      evidenceHash: evidence.evidenceHash,
      photoUri: evidence.photoUri,
      vcId: evidence.vcId,
      vcType: evidence.vcType,
      isVerifiable: isVcEvidence,
    })

    emitFeptOutboxEvent({
      context,
      topic: 'field.evidence.captured',
      dedupeKey: `fept-evidence:${context.runId}:${phase}:${evidence.evidenceHash}`,
      payload: {
        phase,
        evidenceHash: evidence.evidenceHash,
        workflowStage: context.state.workflowStage,
        vcType: evidence.vcType,
      },
    })
  }

  public static async acknowledge(context: WorkflowActionContext, config: any = {}) {
    await applyJobPhoneActors(context)
    // The worker on the job closes it, proven with their staff card (server-verified). The work
    // review and the sign-off are this one step; nobody stands in for the worker. Only a job that
    // turned `requireCustomerSignoff` off passes without the share, still recorded as the worker's.
    const signoffRequired = flagEnabled(context.input, 'requireCustomerSignoff', true)
    const receiverId = explicitAssignee(
      context.state.assignment?.assigneeId || context.input?.assigneeUserId || context.input?.assigneeId,
    )
    const actedBy = typeof context.input?.actedByUserId === 'string' ? context.input.actedByUserId : ''

    if (!receiverId) {
      throw new Error('Assign a worker to this job. The worker on the job closes it with their staff card.')
    }
    // A stand-in closes only when the worker cannot: an owner or admin (the same people
    // `OrgWorkflowActorService.mayAct` lets through on the close), proven with their own staff card.
    // Supervisors and other roles still wait. The job still names the worker; the close records who did it.
    const standIn = Boolean(actedBy) && actedBy !== receiverId
    if (context.input?.acknowledgementPresentation && standIn) {
      const role = membershipFor(context.tenantId, actedBy)?.role || ''
      if (!['owner', 'admin'].includes(role)) {
        throw new Error('Only the worker on this job, or an owner or admin when the worker cannot, closes it with a staff card.')
      }
    }
    if (context.input?.receiverId !== receiverId) {
      context.input = { ...(context.input || {}), receiverId }
    }

    if (!hasAfterEvidence(context)) {
      throw new Error('After evidence must be uploaded before acknowledgement')
    }

    const currentStage = String(context.state.workflowStage || '').toUpperCase()
    const alreadyAcknowledged =
      context.state.ack?.receiverId === receiverId && context.state.ack?.status === 'acknowledged'

    if (alreadyAcknowledged) {
      if (!hasReachedForwardStage(currentStage, 'ACKNOWLEDGED')) {
        // Recover legacy/partial runs where ack payload was written but stage transition failed.
        if (currentStage === 'IN_PROGRESS' && hasAfterEvidence(context)) {
          await FieldExecutionActions.transition(context, { to: 'EVIDENCE_CAPTURED' })
        }
        await FieldExecutionActions.transition(context, { to: 'ACKNOWLEDGED' })
      }
      logger.debug({ receiverId }, 'Idempotent acknowledgement')
      return
    }

    const ackPresentation = context.input?.acknowledgementPresentation
    const isVcAck = !!ackPresentation

    // Backstop for the staff-card close: the worker ticks the attendance report first.
    if (signoffRequired) {
      FieldExecutionActions.assertAttendanceReportDone({
        input: { ...(context.input || {}), ...(context.state?.workflowInput || {}) },
        output: context.state,
      })
    }

    if (config.requireProof && signoffRequired && !isVcAck) {
      throw new Error('The worker on the job closes it with their staff card. Use Close job, not a plain resume.')
    }

    context.state.ack = {
      receiverId,
      // Set only when someone other than the worker closed it (an owner or admin standing in).
      ...(standIn && ackPresentation ? { closedBy: actedBy } : {}),
      notes: context.input?.ackNotes || config.notes,
      acknowledgedAt: new Date().toISOString(),
      status: 'acknowledged',
      // Set only when an owner, admin or manager closed the job for the worker.
      ...(isVcAck && standIn ? { closedBy: actedBy, closedFor: receiverId } : {}),
      isVerifiable: isVcAck,
      presentationId: ackPresentation?.id,
      holderDid: ackPresentation?.holderDid,
      presentedTypes: ackPresentation?.presentedTypes,
    }
    delete context.state.pauseReason

    const providerRef = getProviderRef(context)
    new ReconciliationService().recordEvent(providerRef, 'EXECUTION_ACKNOWLEDGED', 'workflow', {
      tenantId: context.tenantId,
      amount: context.input?.amount,
      currency: context.input?.currency,
      isVerifiable: isVcAck,
      presentationId: ackPresentation?.id,
    })

    await FieldExecutionActions.transition(context, { to: 'ACKNOWLEDGED' })
    // Closed by the worker. A store order still waits for its completion email before it is done.
    if (context.runId) {
      FieldExecutionActions.closeStageCards(context.runId, `${context.runId}:signoff`)
      FieldExecutionActions.closeStageCards(context.runId, `${context.runId}:stage:await_acknowledgement`)
    }
    if (payoutWanted(context.input)) FieldExecutionActions.recordPayoutOwed(context)
  }

  private static payoutAmountOf(context: WorkflowActionContext, config: any = {}): number {
    return positiveAmount(context.input?.payoutAmount)
      ? Number(context.input.payoutAmount)
      : Number(context.input?.amount || config.amount || 0)
  }

  /**
   * The worker is owed the payout once the job is signed off: a payable on the job's money record,
   * beside the client's bill. Releasing the payout settles it. Safe to call again.
   */
  private static recordPayoutOwed(
    context: WorkflowActionContext,
    config: any = {},
    settledBy?: string,
  ): string | undefined {
    const runId = context.runId
    const amount = FieldExecutionActions.payoutAmountOf(context, config)
    if (!runId || !(amount > 0)) return undefined
    try {
      const reference = String(context.input?.reference || '').trim()
      const currency = String(context.input?.currency || config.currency || 'USD')
      const workerId = String(context.state.assignment?.assigneeId || context.input?.assigneeId || '')
      const transactionId = businessTransactionService.ensureTransaction({
        tenantId: context.tenantId,
        transactionType: 'field_job',
        sourceType: 'workflow_run',
        sourceId: runId,
        title: reference ? `Job ${reference}` : 'Field job',
        reference: reference || undefined,
      })
      const obligationId = businessTransactionService.ensureObligation({
        transactionId,
        tenantId: context.tenantId,
        direction: 'payable',
        sourceType: 'worker_payout',
        sourceId: runId,
        description: reference ? `Worker payout for job ${reference}` : 'Worker payout',
        amount,
        currency,
        counterpartyRef: workerId || undefined,
        metadata: { workflowRunId: runId },
      })
      if (settledBy) {
        businessTransactionService.allocateSettlement({
          obligationId,
          settlementType: 'worker_payout',
          settlementId: settledBy,
          amount,
          currency,
          metadata: { workflowRunId: runId, releasedBy: context.input?.actedByUserId },
        })
      }
      context.state.payout = { ...(context.state.payout || {}), transactionId, obligationId }
      return obligationId
    } catch (error: any) {
      logger.warn({ runId, error: error?.message }, 'Worker payout was not recorded as an amount owed')
      return undefined
    }
  }

  public static async triggerPayment(context: WorkflowActionContext, config: any = {}) {
    const providerRef = getProviderRef(context)
    const currentStage = String(context.state.workflowStage || '').toUpperCase()

    // The client is invoiced by the collection workflow. This step is the worker or subcontractor
    // payout, which only exists when the dispatcher gave a payout amount (or switched it on).
    if (
      !payoutWanted(context.input) &&
      !context.input?.releasePresentation &&
      context.state.payment?.status !== 'triggered'
    ) {
      context.state.payment = { providerRef, status: 'not_needed', reason: 'no_payout' }
      delete context.state.pauseReason
      if (context.runId) FieldExecutionActions.closeStageCards(context.runId, `${context.runId}:payout`)
      return
    }

    if (!hasAfterEvidence(context)) {
      throw new Error('After evidence is required before payment can be triggered')
    }

    if (context.state.ack?.status !== 'acknowledged' && !hasReachedForwardStage(currentStage, 'ACKNOWLEDGED')) {
      throw new Error('Acknowledgement is required before payment can be triggered')
    }

    if (context.state.payment?.providerRef === providerRef && context.state.payment?.status === 'triggered') {
      if (!hasReachedForwardStage(currentStage, 'PAYMENT_TRIGGERED')) {
        if (context.state.ack?.status === 'acknowledged' && !hasReachedForwardStage(currentStage, 'ACKNOWLEDGED')) {
          if (currentStage === 'IN_PROGRESS' && hasAfterEvidence(context)) {
            await FieldExecutionActions.transition(context, { to: 'EVIDENCE_CAPTURED' })
          }
          await FieldExecutionActions.transition(context, { to: 'ACKNOWLEDGED' })
        }
        await FieldExecutionActions.transition(context, { to: 'PAYMENT_TRIGGERED' })
      }
      logger.debug({ providerRef }, 'Idempotent payment trigger')
      return
    }

    const releasePresentation = context.input?.releasePresentation
    if (config.requireProof && !releasePresentation) {
      throw new Error(
        'Releasing payment needs a wallet proof from the payout person. Use the payout action, not a plain resume.',
      )
    }

    const amount = FieldExecutionActions.payoutAmountOf(context, config)
    const currency = context.input?.currency || config.currency || 'USD'

    context.state.payment = {
      providerRef,
      status: 'triggered',
      amount,
      currency,
      triggeredAt: new Date().toISOString(),
      releasedBy: context.input?.actedByUserId,
      notes: context.input?.payoutNotes,
      isVerifiable: Boolean(releasePresentation),
      presentationId: releasePresentation?.id,
      holderDid: releasePresentation?.holderDid,
    }
    delete context.state.pauseReason
    FieldExecutionActions.recordPayoutOwed(context, config, providerRef)
    if (context.runId) {
      const runId = context.runId
      FieldExecutionActions.closeStageCards(runId, `${runId}:payout`)
      // The worker's "please release my payment" nudge, if they raised one, is done now.
      void import('../../PlatformRequestService')
        .then(({ platformRequestService }) => platformRequestService.closePayoutNudges(context.tenantId, runId))
        .catch(() => undefined)
    }

    new ReconciliationService().recordEvent(providerRef, 'PAYMENT_SUCCESS', 'workflow', {
      tenantId: context.tenantId,
      amount,
      currency,
      releasedBy: context.input?.actedByUserId,
      isVerifiable: Boolean(releasePresentation),
      presentationId: releasePresentation?.id,
    })

    await FieldExecutionActions.transition(context, { to: 'PAYMENT_TRIGGERED' })
  }

  public static async markReceiptIssued(context: WorkflowActionContext) {
    const providerRef = getProviderRef(context)
    const currentStage = String(context.state.workflowStage || '').toUpperCase()

    if (context.state.receipt?.status === 'issued' && context.state.receipt?.providerRef === providerRef) {
      if (!hasReachedForwardStage(currentStage, 'RECEIPT_ISSUED')) {
        await FieldExecutionActions.transition(context, { to: 'RECEIPT_ISSUED' })
      }
      logger.debug({ providerRef }, 'Idempotent receipt mark')
      return
    }

    // No payout on this job: there is no payout receipt. The client's payment receipt comes
    // from the collection workflow.
    if (context.state.payment?.status !== 'triggered') {
      context.state.receipt = { providerRef, status: 'not_needed', reason: 'no_payout' }
      return
    }

    context.state.receipt = {
      providerRef,
      status: 'issued',
      issuedAt: new Date().toISOString(),
    }

    new ReconciliationService().recordEvent(providerRef, 'RECEIPT_ISSUED', 'workflow', {
      tenantId: context.tenantId,
      amount: context.state.payment?.amount ?? context.input?.amount,
      currency: context.state.payment?.currency ?? context.input?.currency,
    })

    await FieldExecutionActions.transition(context, { to: 'RECEIPT_ISSUED' })
  }

  public static async reconcile(context: WorkflowActionContext, config: any = {}) {
    const providerRef = getProviderRef(context)
    const currentStage = String(context.state.workflowStage || '').toUpperCase()

    if (
      context.state.reconciliation?.status === 'reconciled' ||
      context.state.reconciliation?.status === 'awaiting_payment' ||
      context.state.reconciliation?.status === 'awaiting_receipt'
    ) {
      if (!hasReachedForwardStage(currentStage, 'RECONCILED')) {
        await FieldExecutionActions.transition(context, { to: 'RECONCILED' })
      }
      logger.debug({ providerRef }, 'Idempotent reconciliation')
      return
    }

    const mode = config.mode || context.input?.reconciliationMode || 'automatic'
    const invoiceOpen = clientInvoiceOpen(context)
    const outsideInvoice = Boolean(jobClientInvoiceOf(context.state))

    // Sign-off is Done, but it is not job closure/reconciliation when billing details are still missing.
    if (!invoiceOpen && !outsideInvoice && !context.input?.noCharge && needsJobBillingDetails(context.input)) {
      context.state.reconciliation = {
        status: 'awaiting_billing',
        mode,
        reconciledAt: null,
      }
      context.state.pauseReason = AWAIT_JOB_PRICE
      context.state.pauseRequestedAt = new Date().toISOString()
      notifyJobNeedsPrice(context)
      throw new Error('WORKFLOW_PAUSE')
    }

    const closedAt = new Date().toISOString()

    context.state.reconciliation = {
      status: invoiceOpen ? 'awaiting_payment' : 'reconciled',
      mode,
      reconciledAt: closedAt,
    }
    // The job is closed: the worker's "open job" card has nothing left to do.
    if (context.runId) FieldExecutionActions.closeStageCards(context.runId)

    // An open client invoice is not settled until the client pays. Jobs with no invoice
    // (or one already paid) keep today's settlement at close.
    if (!invoiceOpen) {
      new ReconciliationService().recordEvent(providerRef, 'SETTLEMENT_CONFIRMED', 'workflow', {
        tenantId: context.tenantId,
        amount: context.input?.amount,
        currency: context.input?.currency,
        evidenceHash: context.state.evidence?.evidenceHash,
      })
    }

    new ReconciliationService().recordEvent(providerRef, 'JOB_CLOSED', 'workflow', {
      tenantId: context.tenantId,
      closedAt,
    })

    await FieldExecutionActions.transition(context, { to: 'RECONCILED' })
  }

  /**
   * Move a waiting job to another available worker without advancing the checkpoint.
   * The previous worker's inbox card is closed and the new worker receives the job.
   */
  /**
   * A booked job is waiting for someone to be chosen. Every owner and admin gets a job card;
   * it opens the job in Operations → Jobs, where "Move job" picks the worker.
   * The cards go through the wallet inbox, so WhatsApp follows the person's notification choices.
   */
  private static notifyJobNeedsAssignee(context: WorkflowActionContext, removed?: { workerName?: string }): void {
    if (!context.runId || !context.tenantId) return
    const input = context.input || {}
    // Jobs brought in from the old system arrive in bulk; they wait on the Jobs list as unassigned.
    if (input.sourceType === 'import' && !removed) return
    const ref = input.reference || input.poNumber || context.runId
    const practice = input.practice === true || input.practice === 1
    const who = String(input.clientName || '').trim() || 'A customer'
    const where = String(input.location || '').trim()
    const when = String(input.scheduledDate || '').trim()
    const how =
      input.sourceType === 'email' ? 'sent this job by email' : input.sourceType === 'manual' ? 'has a new job' : 'booked this job'
    const jobCard = fieldJobInboxCopy(input, context.runId)
    const body = fieldJobCardBody(
      jobCard,
      removed
        ? `${removed.workerName || 'The worker'} was taken off this job${where ? ` at ${where}` : ''}. Open it and choose who does it. It carries on from the step it was waiting at.`
        : practice
          ? 'This is a practice job. Nothing is billed or paid. Open it and choose who does it.'
          : `${who} ${how}${where ? ` at ${where}` : ''}${when ? ` for ${when}` : ''}. Open it and choose who does it.`,
    )
    const admins = orgWorkflowActorService
      .listOrgMembers(context.tenantId)
      .filter((member) => ['owner', 'admin'].includes(String(member.role || '').toLowerCase()) && member.walletTenantId)
    for (const admin of admins) {
      try {
        routeWorkflowStageInbox({
          orgTenantId: context.tenantId,
          requestType: 'field.site_access',
          workflowType: 'field_execution_fept',
          stageAction: 'assign_field_worker',
          sourceId: context.runId,
          assigneeUserId: admin.userId,
          title: `${practice ? 'Practice · ' : ''}${jobCard.title}: choose who does it`,
          body,
          amount: typeof input.amount === 'number' && input.amount > 0 ? input.amount : undefined,
          extraMetadata: {
            workflowRunId: context.runId,
            workflowStage: context.state.workflowStage || 'REQUEST_CREATED',
            pauseReason: AWAIT_ASSIGNMENT,
            description: input.description || '',
            location: where,
            scheduledDate: when,
            clientName: input.clientName || '',
            workflowRequestId: input.workflowRequestId || undefined,
            ...jobCard.metadata,
          },
        })
      } catch (error: any) {
        logger.warn({ runId: context.runId, userId: admin.userId, error: error?.message }, 'Booked job card not sent')
      }
    }
    if (admins.length === 0) {
      logger.warn({ runId: context.runId, orgTenantId: context.tenantId }, 'Booked job has no owner or admin to tell')
    }
  }

  /**
   * True when the run is a booked job still waiting for its first worker. A job whose worker was
   * removed also waits for someone, but it keeps its step: `Move job` hands it on from there.
   */
  public static isAwaitingAssignment(runId: string): boolean {
    const run = workflowRunRepository.findRunById(runId)
    const state = (run?.output || {}) as Record<string, any>
    return Boolean(run && run.status === 'paused' && state.pauseReason === AWAIT_ASSIGNMENT && !state.unassigned?.pauseReason)
  }

  /**
   * First assignment of a booked job. Checks the person, writes them onto the job and returns
   * the step to run again, so the normal assign step sends their job card and assignment record.
   */
  public static prepareFirstAssignment(
    runId: string,
    assigneeUserId: string,
    actedByUserId?: string,
  ): { assigneeId: string; assignStep: number; input: Record<string, any>; state: Record<string, any> } {
    const run = workflowRunRepository.findRunById(runId)
    if (!run) throw new Error(`Run not found: ${runId}`)
    const state = (run.output && typeof run.output === 'object' ? { ...run.output } : {}) as Record<string, any>
    if (run.status !== 'paused' || state.pauseReason !== AWAIT_ASSIGNMENT) {
      throw new Error('This job already has someone on it. Use Move job to hand it over.')
    }
    const nextAssignee = explicitAssignee(assigneeUserId)
    if (!nextAssignee) throw new Error('Choose an available organization member.')

    const member = DatabaseManager.getDatabase()
      .prepare(
        `SELECT m.user_id AS userId, u.tenant_id AS walletTenantId
         FROM org_memberships m
         LEFT JOIN ssi_users u ON u.id = m.user_id
         WHERE m.org_tenant_id = ? AND m.user_id = ? AND m.status = 'active'
         LIMIT 1`,
      )
      .get(run.tenantId, nextAssignee) as { userId?: string; walletTenantId?: string } | undefined
    if (!member?.userId || !member.walletTenantId) {
      throw new Error('That person is not an active member with a wallet in this organization')
    }

    const actions = Array.isArray(run.actionsSnapshot) ? run.actionsSnapshot : []
    const assignStep = actions.findIndex((action: any) => action?.action === 'field.assign')
    if (assignStep < 0) throw new Error('This job has no assignment step')

    const now = new Date().toISOString()
    delete state.pauseReason
    delete state.pauseRequestedAt
    state.reassignments = [
      ...(Array.isArray(state.reassignments) ? state.reassignments : []),
      { from: undefined, to: member.userId, by: actedByUserId, at: now, stage: state.workflowStage },
    ]
    const input = {
      ...(run.input || {}),
      assigneeId: member.userId,
      assigneeUserId: member.userId,
      assigneeWalletTenantId: member.walletTenantId,
      ...(actedByUserId ? { actedByUserId, dispatcherId: actedByUserId } : {}),
    }

    const db = DatabaseManager.getDatabase()
    // Claim the job before running on, so a second admin choosing at the same time is refused.
    const claimed = db
      .prepare(`UPDATE workflow_runs SET status = 'running', input = ?, output = ? WHERE id = ? AND status = 'paused'`)
      .run(JSON.stringify(input), JSON.stringify(state), runId)
    if ((claimed.changes || 0) === 0) throw new Error('Someone else is choosing who does this job. Refresh and check.')

    // The "choose who does it" cards are done for every owner and admin.
    db.prepare(
      `UPDATE wallet_pending_offers SET resolved_at = ?
       WHERE source_type = 'workflow_stage_action' AND (source_id = ? OR source_id LIKE ?) AND resolved_at IS NULL`,
    ).run(now, runId, `${runId}:delegation:%`)

    return { assigneeId: member.userId, assignStep, input, state }
  }

  public static reassignRun(
    runId: string,
    assigneeUserId: string,
    actedByUserId?: string,
  ): { assigneeId: string; workflowStage?: string; pauseReason?: string; unchanged?: boolean } {
    const run = workflowRunRepository.findRunById(runId)
    if (!run) throw new Error(`Run not found: ${runId}`)
    // Every FEPT checkpoint (inspection, risk assessment, start, arrival, before/after/receipt,
    // sign-off) is a paused run, so "paused" covers any step of a live job. A failed or finished run
    // has no next step to hand over.
    if (run.status !== 'paused') {
      throw new Error(
        run.status === 'failed'
          ? 'This job failed and has no next step to hand over. Restart it from the request.'
          : `A job can be reassigned while it is waiting for its next step (status: ${run.status})`,
      )
    }

    const state = (run.output && typeof run.output === 'object' ? { ...run.output } : {}) as Record<string, any>
    const stage = String(state.workflowStage || '').toUpperCase()
    if (['COMPLETED', 'CANCELLED', 'REVOKED'].includes(stage)) {
      throw new Error(`A ${stage.toLowerCase()} job cannot be reassigned`)
    }

    const nextAssignee = explicitAssignee(assigneeUserId)
    if (!nextAssignee) {
      throw new Error('Choose an available organization member. The owner is not a reassignment target.')
    }

    const member = DatabaseManager.getDatabase()
      .prepare(
        `SELECT m.user_id AS userId, u.tenant_id AS walletTenantId
         FROM org_memberships m
         LEFT JOIN ssi_users u ON u.id = m.user_id
         WHERE m.org_tenant_id = ? AND m.user_id = ? AND m.status = 'active'
         LIMIT 1`,
      )
      .get(run.tenantId, nextAssignee) as { userId?: string; walletTenantId?: string } | undefined
    if (!member?.userId || !member.walletTenantId) {
      throw new Error('That person is not an active member with a wallet in this organization')
    }

    // A job whose worker was removed waits for someone at the step it was on; the next worker carries on from it.
    if (state.pauseReason === AWAIT_ASSIGNMENT && state.unassigned?.pauseReason) {
      state.pauseReason = state.unassigned.pauseReason
      delete state.unassigned
    }
    const previous = state.assignment?.assigneeId
    if (previous === member.userId) {
      // The job already belongs to this person. Say so, so the screen can tell the office instead of
      // looking as if nothing happened.
      return {
        assigneeId: member.userId,
        workflowStage: state.workflowStage,
        pauseReason: state.pauseReason,
        unchanged: true,
      }
    }
    const now = new Date().toISOString()
    state.assignment = {
      ...(state.assignment || {}),
      assigneeId: member.userId,
      reassignedFrom: previous,
      reassignedBy: actedByUserId,
      assignedAt: now,
      status: 'assigned',
    }
    state.reassignments = [
      ...(Array.isArray(state.reassignments) ? state.reassignments : []),
      { from: previous, to: member.userId, by: actedByUserId, at: now, stage },
    ]
    // A hold belongs to the site, not to the worker who called it: the problem is still there when
    // the job moves. Live holds stay with the job, so the new worker sees them, the organisation's
    // card stays open, and the new worker's check still has to say what changed.
    const carried: SafetyHold[] = []
    for (const hold of holdsOf(state)) {
      if (!isHoldLive(hold)) continue
      hold.carriedOver = [
        ...(Array.isArray(hold.carriedOver) ? hold.carriedOver : []),
        { from: previous, to: member.userId, at: now },
      ]
      carried.push(hold)
    }

    const input = {
      ...(run.input || {}),
      assigneeId: member.userId,
      assigneeUserId: member.userId,
    }
    DatabaseManager.getDatabase()
      .prepare(`UPDATE workflow_runs SET input = ?, output = ? WHERE id = ?`)
      .run(JSON.stringify(input), JSON.stringify(state), runId)

    // Close every open card for the previous worker: the routed stage card, the assignment card,
    // and their "redo the safety check" cards. The organisation's safety-hold cards stay open:
    // the problem is not fixed just because the job moved.
    DatabaseManager.getDatabase()
      .prepare(
        `UPDATE wallet_pending_offers SET resolved_at = ?
         WHERE source_type IN ('workflow_stage_action', 'workflow_assignment')
           AND (source_id = ? OR workflow_run_id = ? OR source_id LIKE ?)
           AND resolved_at IS NULL`,
      )
      .run(now, runId, runId, `${runId}:safety-resume:%`)

    // Durable record of the move. The new worker's inbox card is routed just below.
    outboxService.enqueue({
      topic: 'field.task.assigned',
      aggregateKey: run.tenantId,
      dedupeKey: `field-assign:${runId}:${member.userId}:${now}`,
      payload: {
        orgTenantId: run.tenantId,
        runId,
        assigneeId: member.userId,
        assigneeUserId: member.userId,
        assigneeWalletTenantId: member.walletTenantId,
        assigneeRole: 'Field worker',
        poNumber: input.poNumber || input.reference || runId,
        clientName: input.clientName || '',
        location: input.location || '',
        description: input.description || '',
        scheduledDate: input.scheduledDate || '',
        assignedAt: now,
        reassigned: true,
      },
    })

    const jobCard = fieldJobInboxCopy(input, runId)
    routeWorkflowStageInbox({
      orgTenantId: run.tenantId,
      requestType: 'field.site_access',
      workflowType: 'field_execution_fept',
      sourceId: runId,
      assigneeUserId: member.userId,
      title: jobCard.title,
      body: fieldJobCardBody(jobCard, 'This field job was reassigned to you.'),
      amount: typeof input.amount === 'number' ? input.amount : undefined,
      extraMetadata: {
        workflowRunId: runId,
        workflowStage: state.workflowStage || '',
        pauseReason: state.pauseReason || '',
        ...jobCard.metadata,
      },
    })

    // A hold the organisation already sorted out: the new worker is told to redo the check now.
    for (const hold of carried) {
      if (hold.checkpoint !== 'risk_assessment' || String(hold.status) !== 'resolved') continue
      FieldExecutionActions.sendSafetyResumeCard({
        runId,
        run: { tenantId: run.tenantId, input },
        state,
        hold,
        title: 'redo the safety check',
        body: `This job was on a safety hold before it came to you: ${hold.reason}. Your organisation says it is sorted${hold.resolutionNote ? `: ${hold.resolutionNote}` : ''}. Do the safety check before any work.`,
        resolvedBy: hold.resolvedBy,
      })
    }

    return { assigneeId: member.userId, workflowStage: state.workflowStage, pauseReason: state.pauseReason }
  }

  public static unassignRun(
    runId: string,
    actedByUserId?: string,
  ): {
    workflowStage?: string
    pauseReason?: string
    unassigned?: boolean
    previousAssigneeId?: string
    unchanged?: boolean
  } {
    const run = workflowRunRepository.findRunById(runId)
    if (!run) throw new Error(`Run not found: ${runId}`)
    if (run.status !== 'paused') {
      throw new Error(`A job can be unassigned while it is waiting for its next step (status: ${run.status})`)
    }

    const state = (run.output && typeof run.output === 'object' ? { ...run.output } : {}) as Record<string, any>
    const stage = String(state.workflowStage || '').toUpperCase()
    if (['COMPLETED', 'CANCELLED', 'REVOKED'].includes(stage)) {
      throw new Error(`A ${stage.toLowerCase()} job cannot be unassigned`)
    }
    const workflowInput = (state.workflowInput && typeof state.workflowInput === 'object' ? state.workflowInput : {}) as Record<string, any>
    const previousAssigneeId = explicitAssignee(
      state.assignment?.assigneeId ||
        state.jobActors?.assigneeId ||
        state.assigneeId ||
        workflowInput.assigneeId ||
        run.input?.assigneeUserId ||
        run.input?.assigneeId,
    )
    if (!previousAssigneeId) {
      return { workflowStage: state.workflowStage, pauseReason: state.pauseReason, unchanged: true }
    }

    const now = new Date().toISOString()
    state.assignment = {
      ...(state.assignment || {}),
      assigneeId: undefined,
      status: 'unassigned',
      unassignedAt: now,
      unassignedBy: actedByUserId,
      reassignedFrom: previousAssigneeId,
    }
    if (state.jobActors && typeof state.jobActors === 'object') {
      const { assigneeId: _removed, ...jobActors } = state.jobActors
      state.jobActors = jobActors
    }
    // Every copy of the worker on the job goes: the screens and the job list read the first one they find.
    delete state.assigneeId
    if (state.workflowInput && typeof state.workflowInput === 'object') {
      const { assigneeId: _a, assigneeUserId: _u, assigneeWalletTenantId: _w, ...rest } = state.workflowInput
      state.workflowInput = rest
    }
    state.reassignments = [
      ...(Array.isArray(state.reassignments) ? state.reassignments : []),
      { from: previousAssigneeId, by: actedByUserId, at: now, stage, action: 'unassigned' },
    ]
    // Waiting on the worker's own step: the job goes back to the office to choose someone, and keeps that step.
    const backToOffice = WORKER_PAUSES.has(String(state.pauseReason || ''))
    if (backToOffice) {
      state.unassigned = { pauseReason: state.pauseReason, at: now, by: actedByUserId, from: previousAssigneeId }
      state.pauseReason = AWAIT_ASSIGNMENT
    }

    const input = { ...(run.input || {}) }
    delete input.assigneeId
    delete input.assigneeUserId
    delete input.assigneeWalletTenantId
    DatabaseManager.getDatabase()
      .prepare(`UPDATE workflow_runs SET input = ?, output = ? WHERE id = ?`)
      .run(JSON.stringify(input), JSON.stringify(state), runId)

    DatabaseManager.getDatabase()
      .prepare(
        `UPDATE wallet_pending_offers SET resolved_at = COALESCE(resolved_at, ?)
         WHERE source_type IN ('workflow_stage_action', 'workflow_assignment')
           AND (source_id = ? OR workflow_run_id = ? OR source_id LIKE ?) AND resolved_at IS NULL`,
      )
      .run(now, runId, runId, `${runId}:safety-resume:%`)

    if (backToOffice) {
      const worker = orgWorkflowActorService
        .listOrgMembers(run.tenantId)
        .find((member) => member.userId === previousAssigneeId)
      FieldExecutionActions.notifyJobNeedsAssignee(
        { runId, tenantId: run.tenantId, input: { ...input, ...(state.workflowInput || {}) }, state } as WorkflowActionContext,
        { workerName: String(worker?.displayName || '').trim() || undefined },
      )
    }

    return {
      workflowStage: state.workflowStage,
      pauseReason: state.pauseReason,
      unassigned: true,
      previousAssigneeId,
    }
  }

  public static async replaceLegacyAssignmentRecord(runId: string, _actedByUserId?: string) {
    const { workflowVcOfferDispatcher } = await import('../WorkflowVcOfferDispatcher')
    return workflowVcOfferDispatcher.replaceLegacyAssignmentRecord(runId)
  }
}
