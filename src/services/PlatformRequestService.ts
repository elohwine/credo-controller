import { type ProofVcActionKey, proofActionForStage, stepAssuranceFor } from './ProofVcPolicyService'
import type { StepAssuranceMode } from './stepAssurance'

import { createHash, randomUUID } from 'crypto'

import { JOB_FILE_LIMITS, jobFileType } from './integrations/jobEmailContent'

import { StatusException } from '../errors'
import {
  MEMBER_REQUEST_FLOWS,
  MEMBER_REQUEST_TYPE_KEYS,
  memberRequestTypesForModule,
  requestFlowFor,
} from '../config/requestFlows'
import { leaveTypeLabel } from '../config/leave'
import { isStageAction } from '../config/requestExperience'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { compactReceiptRecord, readReceiptProof } from '../utils/receiptProof'

import { authorizationService } from './AuthorizationService'
import { orgEntitlementService } from './OrgEntitlementService'
import { orgSetupProfileService } from './OrgSetupProfileService'
import { orgWorkflowActorService } from './OrgWorkflowActorService'
import { requestContextValidator } from './RequestContextValidator'
import { experienceForRequest, requestExperienceDefinition, requestExperienceEvents } from './RequestExperienceService'
import { isActiveStageDelegate } from './WorkflowStageInboxService'
import { findOrgTemplate } from './workflow/materialize'
import { stageApplies, type StageCondition } from './workflow/stageGate'
import { getTemplateById } from './workflow/templates'

/** Request kinds that need the People & payroll module switched on for the organisation. */
export const PEOPLE_PAYROLL_REQUEST_TYPES = new Set(memberRequestTypesForModule('people_payroll'))
export const MODULE_OFF_MESSAGE =
  'Your organisation has not switched on People & payroll. Ask the owner to turn it on under Organization setup.'

export type RequestStatus =
  | 'draft'
  | 'submitted'
  | 'in_review'
  | 'approved'
  | 'rejected'
  | 'in_fulfilment'
  | 'completed'
  | 'cancelled'

/**
 * A detail asked for when someone finishes an approved request. An `image` field is a live
 * photo of the paper (receipt, supplier bill); a receipt record from the person's wallet
 * (`receiptRecord`) stands in for the photo.
 */
export interface RequestNextStepField {
  name: 'receiptRef' | 'invoiceRef' | 'amountPaid' | 'receivedAmount' | 'amount' | 'receiptImage'
  label: string
  type: 'text' | 'number' | 'image'
  required?: boolean
  hint?: string
}

/** What was recorded when a purchase step was finished, as the request and the job show it. */
export interface RequestReceipt {
  receiptRef?: string
  billRef?: string
  amount?: number
  /** Photo of the receipt or bill, a data URL. */
  photoUri?: string
  sha256?: string
  /** A receipt record from the wallet that stood in for the photo. */
  record?: { id: string; type: string; label: string }
  recordedAt?: string
}

const RECEIPT_IMAGE_FIELD: RequestNextStepField = {
  name: 'receiptImage',
  label: 'Photo of the receipt',
  type: 'image',
  required: true,
  hint: 'Take a photo of the receipt, or use a receipt record from your wallet.',
}

/**
 * What an approved request still needs, as both apps show it: a purchase is marked bought
 * with its receipt, a purchase order is marked delivered with the supplier bill, a payment is
 * marked paid with its receipt. A request whose next step lives in a follow-on has none.
 */
export interface RequestNextStep {
  toStatus: 'completed'
  label: string
  hint: string
  fields: RequestNextStepField[]
}

const PURCHASE_STEP: Omit<RequestNextStep, 'toStatus'> = {
  label: 'Mark as bought',
  hint: 'Add the receipt number, what was paid, and a photo of the receipt.',
  fields: [
    { name: 'receiptRef', label: 'Receipt number', type: 'text', required: true },
    { name: 'amountPaid', label: 'Amount paid', type: 'number', required: true },
    RECEIPT_IMAGE_FIELD,
  ],
}

const NEXT_STEP_BY_TYPE: Record<string, Omit<RequestNextStep, 'toStatus'>> = {
  'procurement.requisition': PURCHASE_STEP,
  requisition: PURCHASE_STEP,
  'finance.purchase_order': {
    label: 'Mark as delivered',
    hint: 'Record what arrived, then add the supplier bill. The order, delivery and bill must agree before payment starts.',
    fields: [
      { name: 'receiptRef', label: 'Delivery or service receipt', type: 'text', required: true },
      { name: 'receivedAmount', label: 'Value received', type: 'number', required: true },
      {
        ...RECEIPT_IMAGE_FIELD,
        label: 'Photo of the delivery or service receipt',
        hint: 'Take a photo of the delivery note or completed-service record.',
      },
      { name: 'invoiceRef', label: 'Supplier bill number', type: 'text', required: true },
      { name: 'amount', label: 'Bill amount', type: 'number', required: true },
    ],
  },
  'finance.expense_claim': {
    label: 'Mark as paid back',
    hint: 'Pay the person back and add the payment reference.',
    fields: [
      { name: 'receiptRef', label: 'Payment reference', type: 'text', required: true },
      { name: 'amountPaid', label: 'Amount paid back', type: 'number', required: true },
    ],
  },
  'finance.payment_request': {
    label: 'Mark as paid',
    hint: 'Add the payment reference or the receipt the payee gave, with a photo of it.',
    fields: [
      { name: 'receiptRef', label: 'Receipt or payment reference', type: 'text', required: true },
      { name: 'amountPaid', label: 'Amount paid', type: 'number', required: true },
      {
        ...RECEIPT_IMAGE_FIELD,
        label: 'Photo of the receipt or payment confirmation',
        hint: 'Take a photo of the receipt or the payment confirmation, or use a receipt record from your wallet.',
      },
    ],
  },
}

const GENERIC_STEP: Omit<RequestNextStep, 'toStatus'> = {
  label: 'Mark as done',
  hint: 'Close this request once the work is finished.',
  fields: [],
}

/** Approval is the last step for these; nobody has to "finish" a leave request or a payout nudge. */
/**
 * Approved purchases the person who asked may finish themselves: whoever went to the shop (often
 * the field worker on the job) adds the receipt. The approval was someone else's; the receipt
 * photo or wallet receipt record is still required.
 */
const REQUESTER_FINISHES = new Set(['procurement.requisition', 'requisition'])

/**
 * Purchase and payment steps a person can confirm with their staff card, by request type and the
 * status the step moves to. Same proof keys as the older requisition screens and the job payout,
 * so one policy (Settings → proof cards) decides which cards each step accepts, and
 * `stepAssuranceFor` decides whether the card is offered or required.
 *
 * A purchase order is completed by marking it delivered, which moves no money, so it uses the
 * "confirm received" key and not `requisition_release` (always the card).
 */
const STAFF_CARD_STEPS: Record<string, Partial<Record<RequestStatus, ProofVcActionKey>>> = {
  'procurement.requisition': { approved: 'requisition_approval' },
  requisition: { approved: 'requisition_approval' },
  'finance.purchase_order': { approved: 'requisition_approval', completed: 'requisition_ack' },
  'finance.payment_request': { approved: 'requisition_approval', completed: 'payment_record' },
}

export function staffCardStepFor(requestType: unknown, toStatus: unknown): ProofVcActionKey | undefined {
  return STAFF_CARD_STEPS[String(requestType || '').toLowerCase()]?.[String(toStatus || '') as RequestStatus]
}

/**
 * Approvals that commit the organisation's money without being a purchase: the card is offered
 * and the organisation's "card above this amount" applies, as for a purchase approval. The card
 * is checked against the step itself (`stage:approve_request`), so the people approver's card
 * answers it. Leave and general requests move no money and keep the sign-in.
 */
const MONEY_APPROVALS = new Set(['hr.salary_advance', 'finance.expense_claim'])

/** What a request step needs: the proof key a share is checked against, and how sure to be. */
export interface RequestCardRule {
  actionKey?: ProofVcActionKey
  mode: StepAssuranceMode
}

/** The approval is the last step here; an approved salary advance is paid out by its own payment request. */
const DONE_WHEN_APPROVED = new Set(['hr.leave', 'hr.timesheet', 'hr.salary_advance', 'hr.details', 'platform.general', 'finance.payout_request'])

/**
 * Requests a person can raise from Home, by hand. Everything else in `requests` is started by a
 * job or by an organisation screen. The keys are request types; the Request sheet on both apps
 * prints its own plain words for them (`requestCatalog.ts`).
 */
export const MEMBER_REQUEST_TYPES: readonly string[] = MEMBER_REQUEST_TYPE_KEYS

/** Plain inbox sentence for a hand-raised request, used when the request has no job family. */
const SUBMIT_BODY_BY_TYPE: Record<string, string> = {
  'hr.leave': 'A leave request is waiting for your decision.',
  'hr.timesheet': 'A timesheet is waiting for you to check it.',
  'finance.expense_claim': 'An expense claim is waiting for your decision.',
  'hr.salary_advance': 'A salary advance is waiting for your decision.',
  'hr.details': 'A change of name or email is waiting for your decision.',
  'finance.payout_request': 'The worker asks for the payment for this job to be released.',
  'procurement.requisition': 'An item or purchase request is waiting for your decision.',
  'platform.general': 'A request is waiting for your decision.',
}

export interface RequestOptionsMembership {
  orgTenantId: string
  orgName: string
  role: string
  /** Request types this person may raise to this organisation right now. */
  kinds: string[]
  /** Name, email and staff number this organisation holds, when they have a staff record. */
  held?: { name: string; email?: string; staffNumber?: string }
}

export interface RequestOptionsPayoutJob {
  workflowRunId: string
  orgTenantId: string
  orgName: string
  reference: string
  amount?: number
  currency?: string
  /** An open payout nudge already exists for this job. */
  alreadyAsked: boolean
}

export interface RequestOptionsRecord {
  item: 'staff_card' | 'receipts' | 'payslips'
  orgTenantId?: string
  orgName?: string
}

/** Everything the Request sheet needs for one person, across every organisation they belong to. */
export interface RequestOptions {
  memberships: RequestOptionsMembership[]
  payoutJobs: RequestOptionsPayoutJob[]
  records: RequestOptionsRecord[]
}

export interface RaiseRequestInput {
  subjectRef: string
  orgTenantId: string
  requestType: string
  title: string
  description?: string
  amount?: number
  currency?: string
  context?: Record<string, unknown>
  /** Expense claims: a live photo of the receipt (data URL). Kept on an event, not in the context. */
  receiptImage?: string
  /** Expense claims: a receipt record from the person's wallet standing in for the photo. */
  receiptRecord?: { id: string; type?: string; label?: string; issuer_name?: string }
}

export interface CreatePlatformRequestInput {
  tenantId: string
  subjectRef: string
  requestType: string
  title: string
  description?: string
  amount?: number
  currency?: string
  priority?: 'low' | 'normal' | 'high' | 'urgent'
  targetModule?: string
  context?: Record<string, unknown>
  items?: Array<{
    description: string
    quantity?: number
    unitPrice?: number
    itemType?: string
    metadata?: Record<string, unknown>
  }>
}

/**
 * Generic organizational request layer.
 *
 * Identity is resolved from the authenticated tenant + opaque subject reference.
 * Lifecycle transitions are authorized through the centralized SSI-aware
 * AuthorizationService; business modules do not implement their own RBAC logic.
 */
/** Why a member cannot decide a request that is waiting for a decision. */
/** One approval a request waits for, read from the flow the request starts. */
export interface RequestDecisionStage {
  stageAction: string
  workflowType: string
  title?: string
  /** The organisation's own flow says only a staff-card share decides this step. */
  requireProof?: boolean
}

/** Where a request is in its approvals: every step that applies, and the one it waits at now. */
export interface RequestDecisionProgress {
  stages: RequestDecisionStage[]
  index: number
  current: RequestDecisionStage
  final: boolean
  /** People who approved an earlier step of this round; they do not approve the next one too. */
  earlierApproverPersonIds: string[]
}

export type RequestDecisionBlock =
  | 'own_request'
  | 'own_request_no_other_approver'
  | 'not_stage_actor'
  | 'no_authority'
  | 'approved_earlier_step'

export class PlatformRequestService {
  public resolvePrincipal(tenantId: string, subjectRef: string) {
    const db = DatabaseManager.getDatabase()
    const organization = db
      .prepare(
        `
      SELECT id
      FROM organizations
      WHERE tenant_id = ? AND status = 'active'
      LIMIT 1
    `,
      )
      .get(tenantId) as { id?: string } | undefined

    if (!organization?.id) throw new Error('Organization context not found')

    const membership = db
      .prepare(
        `
      SELECT id
      FROM org_memberships
      WHERE org_tenant_id = ? AND user_id = ? AND status = 'active'
      LIMIT 1
    `,
      )
      .get(tenantId, subjectRef) as { id?: string } | undefined

    if (!membership?.id) {
      throw new Error('Authenticated subject is not an active organization member')
    }

    const person = db
      .prepare(
        `
      SELECT p.id
      FROM people p
      WHERE p.organization_id = ? AND p.subject_ref = ? AND p.status = 'active'
      LIMIT 1
    `,
      )
      .get(organization.id, subjectRef) as { id?: string } | undefined

    if (person?.id) {
      return { organizationId: organization.id, personId: person.id }
    }

    const now = new Date().toISOString()
    const personId = randomUUID()
    db.prepare(
      `
      INSERT INTO people (id, organization_id, subject_ref, status, created_at, updated_at)
      VALUES (?, ?, ?, 'active', ?, ?)
    `,
    ).run(personId, organization.id, subjectRef, now, now)

    return { organizationId: organization.id, personId }
  }

  public create(input: CreatePlatformRequestInput) {
    const db = DatabaseManager.getDatabase()
    const principal = this.resolvePrincipal(input.tenantId, input.subjectRef)
    const requestId = randomUUID()
    orgSetupProfileService.assertOperation(input.tenantId, input.requestType)

    if (
      PEOPLE_PAYROLL_REQUEST_TYPES.has(input.requestType) &&
      !orgEntitlementService.hasModule(input.tenantId, 'people_payroll')
    ) {
      throw new Error(MODULE_OFF_MESSAGE)
    }

    // Validate context_json before persisting — prevents credential material leakage
    const context = input.context ?? {}
    const contextValidation = requestContextValidator.validate(input.requestType, context)
    if (!contextValidation.valid) {
      throw new Error(`Invalid request context: ${contextValidation.errors.join('; ')}`)
    }

    db.transaction(() => {
      db.prepare(
        `
        INSERT INTO requests (
          id, organization_id, requester_person_id, request_type,
          title, description, amount, currency, priority,
          status, target_module, context_json
        ) VALUES (
          @id, @organizationId, @requesterPersonId, @requestType,
          @title, @description, @amount, @currency, @priority,
          'draft', @targetModule, @contextJson
        )
      `,
      ).run({
        id: requestId,
        organizationId: principal.organizationId,
        requesterPersonId: principal.personId,
        requestType: input.requestType,
        title: input.title,
        description: input.description ?? null,
        amount: input.amount ?? null,
        currency: input.currency ?? null,
        priority: input.priority ?? 'normal',
        targetModule: input.targetModule ?? null,
        contextJson: JSON.stringify(context),
      })

      for (const item of input.items ?? []) {
        db.prepare(
          `
          INSERT INTO request_items (
            id, request_id, item_type, description, quantity, unit_price, metadata_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `,
        ).run(
          randomUUID(),
          requestId,
          item.itemType ?? 'line_item',
          item.description,
          item.quantity ?? 1,
          item.unitPrice ?? null,
          JSON.stringify(item.metadata ?? {}),
        )
      }

      this.recordEvent(requestId, 'request.created', principal.personId, null, 'draft', {
        requestType: input.requestType,
      })
    })()

    return this.getForSubject(requestId, input.tenantId, input.subjectRef)
  }

  public submit(requestId: string, tenantId: string, subjectRef: string) {
    return this.transitionBySubject(requestId, tenantId, subjectRef, 'submitted')
  }

  /**
   * A supplier invoice that has already arrived (an HSS invoice for materials on a job).
   * It is recorded as received. It is not submitted, so nobody is asked to approve it
   * and it does not sit as sent or waiting.
   */
  public markReceivedInvoice(requestId: string, tenantId: string, subjectRef: string): void {
    const principal = this.resolvePrincipal(tenantId, subjectRef)
    const db = DatabaseManager.getDatabase()
    const row = db
      .prepare(
        `SELECT r.status, json_extract(r.context_json, '$.justificationRef') AS marker
           FROM requests r
           JOIN organizations o ON o.id = r.organization_id
          WHERE r.id = ? AND o.tenant_id = ?`,
      )
      .get(requestId, tenantId) as { status?: string; marker?: string } | undefined
    if (!row || !String(row.marker || '').startsWith('hss-invoice:')) return
    if (row.status === 'completed' || row.status === 'cancelled' || row.status === 'rejected') return
    const now = new Date().toISOString()
    db.transaction(() => {
      db.prepare(
        `UPDATE requests
            SET status = 'completed', completed_at = COALESCE(completed_at, ?), updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`,
      ).run(now, requestId)
      this.recordEvent(requestId, 'request.status_changed', principal.personId, row.status || 'draft', 'completed', {
        invoiceReceived: true,
      })
      try {
        db.prepare(
          `UPDATE wallet_pending_offers SET resolved_at = ?
            WHERE source_type = 'workflow_stage_action' AND resolved_at IS NULL
              AND (source_id = ? OR source_id LIKE ?)`,
        ).run(now, requestId, `${requestId}:delegation:%`)
      } catch {
        // An organisation with no inbox table still keeps the invoice as received.
      }
    })()
    void this.stopReceivedInvoiceFlow(requestId)
  }

  /** Submit had opened an approval flow. The invoice is already in hand, so that flow stops. */
  private async stopReceivedInvoiceFlow(requestId: string): Promise<void> {
    try {
      const linked = this.requestFlowRun(requestId)
      if (!linked) return
      const { workflowService } = await import('./WorkflowService')
      const { workflowRunRepository } = await import('../persistence/WorkflowRunRepository')
      const run = workflowRunRepository.findRunById(linked.runId)
      if (!run || !['pending', 'running', 'paused'].includes(String(run.status))) return
      await workflowService.cancelRun(linked.runId, { requestOutcome: 'cancelled' })
    } catch {
      // The invoice is already recorded as received.
    }
  }

  public transitionBySubject(
    requestId: string,
    tenantId: string,
    subjectRef: string,
    toStatus: RequestStatus,
    payload: Record<string, unknown> = {},
    options: { viaStaffCard?: boolean } = {},
  ) {
    const principal = this.resolvePrincipal(tenantId, subjectRef)
    return this.transition(requestId, tenantId, toStatus, principal.personId, payload, subjectRef, options)
  }

  public transition(
    requestId: string,
    tenantId: string,
    toStatus: RequestStatus,
    actorPersonId: string,
    payload: Record<string, unknown> = {},
    actorSubjectRef?: string,
    options: { viaStaffCard?: boolean } = {},
  ) {
    const db = DatabaseManager.getDatabase()
    // Only a verified share (RequestController.finishWithStaffCard) may say it was confirmed with the card.
    if (!options.viaStaffCard && payload && 'staffCard' in payload) {
      const { staffCard: _ignored, ...rest } = payload
      payload = rest
    }
    const current = db
      .prepare(
        `
      SELECT
        r.status,
        r.organization_id AS organizationId,
        r.requester_person_id AS requesterPersonId,
        r.department_id AS departmentId,
        r.amount,
        r.currency,
        r.request_type AS requestType,
        r.title,
        r.context_json AS contextJson
      FROM requests r
      JOIN organizations o ON o.id = r.organization_id
      WHERE r.id = ? AND o.tenant_id = ? AND o.status = 'active'
    `,
      )
      .get(requestId, tenantId) as
      | {
          status?: RequestStatus
          organizationId?: string
          requesterPersonId?: string
          departmentId?: string
          amount?: number
          currency?: string
          requestType?: string
          title?: string
          contextJson?: string
        }
      | undefined

    if (!current?.organizationId || !current.requesterPersonId) {
      throw new StatusException('Request not found', 404)
    }

    const allowed: Record<RequestStatus, RequestStatus[]> = {
      draft: ['submitted', 'cancelled'],
      submitted: ['in_review', 'approved', 'rejected', 'cancelled'],
      in_review: ['approved', 'rejected', 'cancelled'],
      approved: ['in_fulfilment', 'completed', 'cancelled'],
      rejected: ['draft'],
      in_fulfilment: ['completed', 'cancelled'],
      completed: [],
      cancelled: [],
    }

    if (!allowed[current.status ?? 'draft'].includes(toStatus)) {
      throw new StatusException(`Invalid request transition: ${current.status} -> ${toStatus}`, 409)
    }

    if (!options.viaStaffCard) {
      const rule = this.cardRuleFor({
        tenantId,
        requestId,
        requestType: current.requestType,
        toStatus,
        amount: typeof current.amount === 'number' ? current.amount : undefined,
      })
      if (rule.actionKey && rule.mode === 'card_required') {
        throw new StatusException(
          toStatus === 'approved'
            ? 'This step needs your staff card. Use "Approve with staff card".'
            : 'This step needs your staff card. Finish it with your staff card.',
          403,
        )
      }
    }

    let stored: Record<string, unknown> = payload
    let completionStep: RequestNextStep | undefined
    if (toStatus === 'completed') {
      completionStep = this.nextStepFor({ id: requestId, request_type: current.requestType, status: current.status })
      stored = this.checkCompletion(completionStep?.fields || [], payload)
    }

    const permissions: Partial<Record<RequestStatus, string>> = {
      submitted: 'request.submit',
      in_review: 'request.review',
      approved: 'request.approve',
      rejected: 'request.reject',
      in_fulfilment: 'request.fulfil',
      completed: 'request.complete',
      cancelled: 'request.cancel',
    }
    const permission = permissions[toStatus]
    const actorIsRequester = actorPersonId === current.requesterPersonId
    const requesterFinishes =
      actorIsRequester &&
      toStatus === 'completed' &&
      Boolean(completionStep) &&
      REQUESTER_FINISHES.has(String(current.requestType || '').toLowerCase())

    if (actorIsRequester && ['in_review', 'approved', 'rejected'].includes(toStatus)) {
      throw new StatusException('You raised this request, so someone else has to decide it.', 403)
    }
    // The approval this request waits at now; later steps of its flow wait their turn.
    const progress = ['in_review', 'approved', 'rejected'].includes(toStatus)
      ? this.decisionProgressFor(
          requestId,
          tenantId,
          current.requestType || 'general',
          typeof current.amount === 'number' ? current.amount : undefined,
        )
      : undefined
    if (progress?.earlierApproverPersonIds.includes(actorPersonId)) {
      throw new StatusException('You approved an earlier step of this request, so someone else decides this one.', 403)
    }
    if (progress) {
      const subjectRef =
        actorSubjectRef ||
        (
          db
            .prepare('SELECT subject_ref AS subjectRef FROM people WHERE id = ? AND organization_id = ?')
            .get(actorPersonId, current.organizationId) as { subjectRef?: string } | undefined
        )?.subjectRef
      this.assertRequestStageActor({
        tenantId,
        requestType: current.requestType || 'general',
        subjectRef,
        amount: typeof current.amount === 'number' ? current.amount : undefined,
        stage: progress.current,
      })
    }

    if ((actorIsRequester && (toStatus === 'submitted' || toStatus === 'cancelled')) || requesterFinishes) {
      this.recordDecisionEvent(
        current.organizationId,
        actorPersonId,
        requestId,
        `request.${toStatus}`,
        'allow',
        requesterFinishes ? 'requester_bought' : 'requester_action',
      )
    } else {
      const context = this.parseContext(current.contextJson)
      const decisionFromStatus =
        current.status === 'submitted' && ['approved', 'rejected'].includes(toStatus) ? 'in_review' : current.status
      const separationOfDuties = this.getSeparationOfDuties(
        decisionFromStatus as RequestStatus,
        toStatus,
        current.requesterPersonId,
      )
      // Step-limited authority (Who does what access, area grants) matches on the workflow and step.
      const stage = requestExperienceDefinition(tenantId, current.requestType || 'general')
      const deciding = ['in_review', 'approved', 'rejected'].includes(toStatus)
      const decision = authorizationService.decide({
        tenantId,
        personId: actorPersonId,
        action: permission || `request.transition.${toStatus}`,
        requiredPermission: permission || `request.transition.${toStatus}`,
        resourceType: 'request',
        resourceId: requestId,
        amount: typeof current.amount === 'number' ? current.amount : undefined,
        currency: current.currency,
        departmentId: current.departmentId,
        projectRef: typeof context.projectRef === 'string' ? context.projectRef : undefined,
        costCentreRef: typeof context.costCentreRef === 'string' ? context.costCentreRef : undefined,
        workflowType: deciding && progress ? progress.current.workflowType : stage.workflowType,
        stageAction: deciding && progress ? progress.current.stageAction : stage.definition.fulfilmentAction,
        separationOfDutiesPersonIds: separationOfDuties,
      })
      if (decision.decision !== 'allow') {
        throw new StatusException(`Insufficient authority: ${decision.reasonCode}`, 403)
      }
    }

    // An approval that is not the last one moves the request to its next approver.
    if (toStatus === 'approved' && progress && !progress.final) {
      return this.approveStage({ requestId, tenantId, actorPersonId, actorSubjectRef, current, progress })
    }

    const now = new Date().toISOString()
    db.transaction(() => {
      const update = db
        .prepare(
          `
        UPDATE requests
        SET status = ?, updated_at = CURRENT_TIMESTAMP,
            submitted_at = CASE WHEN ? = 'submitted' THEN COALESCE(submitted_at, ?) ELSE submitted_at END,
            completed_at = CASE WHEN ? = 'completed' THEN ? ELSE completed_at END
        WHERE id = ? AND COALESCE(status, 'draft') = ?
      `,
        )
        .run(toStatus, toStatus, now, toStatus, now, requestId, current.status ?? 'draft')

      if (update.changes !== 1) {
        throw new StatusException('Request changed before the decision could be recorded. Reload and try again.', 409)
      }

      if (current.status === 'submitted' && toStatus === 'approved') {
        this.recordEvent(requestId, 'request.status_changed', actorPersonId, 'submitted', 'in_review', {})
      }
      this.recordEvent(
        requestId,
        'request.status_changed',
        actorPersonId,
        current.status === 'submitted' && toStatus === 'approved' ? 'in_review' : (current.status ?? null),
        toStatus,
        stored,
      )

      // Once decided, the "waiting for your decision" cards leave every inbox.
      if (['approved', 'rejected', 'cancelled', 'completed'].includes(toStatus)) {
        db.prepare(
          `UPDATE wallet_pending_offers SET resolved_at = ?
           WHERE source_type = 'workflow_stage_action' AND resolved_at IS NULL
             AND (source_id = ? OR source_id LIKE ?)`,
        ).run(now, requestId, `${requestId}:delegation:%`)
      }
    })()

    if (toStatus === 'submitted' && current.requestType) {
      // A payout nudge carries its job so the card opens the job's payout step, not an approve form.
      const submitContext = this.parseContext(current.contextJson) as Record<string, unknown>
      const jobLink =
        current.requestType === 'finance.payout_request' && typeof submitContext.workflowRunId === 'string'
          ? { workflowRunId: submitContext.workflowRunId, requestStep: 'payout_nudge' }
          : {}
      void import('./WorkflowStageInboxService')
        .then(({ routeWorkflowStageInbox }) => {
          routeWorkflowStageInbox({
            orgTenantId: tenantId,
            requestType: current.requestType || 'platform.general',
            sourceId: requestId,
            title: current.title || current.requestType || 'Organization request',
            body: [
              this.familyCard(requestId).body ||
                SUBMIT_BODY_BY_TYPE[String(current.requestType)] ||
                `A ${String(current.requestType).replace(/[._]/g, ' ')} is waiting for the stage actor.`,
              current.requestType === 'finance.expense_claim' ? this.expenseReceiptLine(submitContext) : '',
            ]
              .filter(Boolean)
              .join(' '),
            departmentId: current.departmentId,
            extraMetadata: {
              ...(this.familyCard(requestId).extraMetadata || {}),
              ...jobLink,
              ...(current.requestType === 'finance.expense_claim' && {
                receiptLine: this.expenseReceiptLine(submitContext),
              }),
            },
            amount: typeof current.amount === 'number' ? current.amount : undefined,
          })
        })
        .catch((error: any) => {
          // Inbox routing must not roll back a committed request transition.
          void error
        })
    }

    // In order: start the follow-on (purchase order, supplier payment), close parents whose
    // whole chain is now done, tell whoever finishes an approved request, then let a job that
    // raised this purchase decide whether it continues.
    const followOn = async () => {
      let payableMatch: 'matched' | 'disputed' | 'settled' | undefined
      // A delivered purchase order records the supplier's bill; a paid supplier payment records
      // the payment against it. The ledger is written before the follow-on starts.
      if (toStatus === 'completed' && current.requestType) {
        const { accountsPayableLedgerService } = await import('./AccountsPayableLedgerService')
        payableMatch = accountsPayableLedgerService.recordFromRequestCompletion({
          tenantId,
          requestId,
          requestType: current.requestType,
          title: current.title,
          amount: current.amount,
          currency: current.currency,
          context: this.parseContext(current.contextJson),
          payload: stored,
        })
      }
      // A disputed three-way match records the receipt, bill and mismatch, but does not create a
      // supplier-payment request. Finance resolves the mismatch first.
      if (current.organizationId && current.requestType && payableMatch !== 'disputed') {
        const billed = toStatus === 'completed' && Number(payload.amount) > 0 ? Number(payload.amount) : undefined
        try {
          const { requestHandoffService } = await import('./RequestHandoffService')
          requestHandoffService.continueFromPlatformRequest({
            tenantId,
            organizationId: current.organizationId,
            requestId,
            requestType: current.requestType || '',
            toStatus,
            title: current.title,
            amount: billed ?? current.amount,
            currency: current.currency,
            departmentId: current.departmentId,
            context: { ...this.parseContext(current.contextJson), ...this.completionDetails(toStatus, payload) },
          })
        } catch {
          // A follow-on that cannot start never undoes the committed transition.
        }
      }
      if (toStatus === 'completed') this.closeFinishedParents(requestId)
      if (current.requestType === 'hr.leave') {
        try {
          const { leaveService } = await import('./LeaveService')
          if (toStatus === 'approved' || toStatus === 'completed') leaveService.bookApprovedRequest(requestId)
          if (toStatus === 'cancelled' || toStatus === 'rejected') leaveService.releaseRequest(requestId)
        } catch {
          // The balance catches up from the approved request; it never undoes the decision.
        }
      }
      if (current.requestType === 'hr.timesheet') {
        try {
          const { attendanceService } = await import('./AttendanceService')
          attendanceService.onTimesheetDecision(requestId, toStatus)
        } catch {
          // The timesheet row follows its request; it never undoes the decision.
        }
      }
      if (current.requestType === 'hr.details' && (toStatus === 'approved' || toStatus === 'completed')) {
        try {
          await this.applyApprovedDetails(requestId)
        } catch {
          // The employee record follows the approved request; it never undoes the decision.
        }
      }
      if (toStatus === 'approved') {
        await this.routeNextStepCard(requestId, tenantId)
        if (current.requestType === 'hr.leave' || current.requestType === 'finance.expense_claim') {
          await this.issueApprovalRecord(requestId)
        }
      }
      const { workflowHandoffService } = await import('./workflow/WorkflowHandoffService')
      await workflowHandoffService.onRequestStatus(requestId, toStatus)
    }
    void followOn().catch(() => undefined)
    if (['submitted', 'approved', 'rejected', 'cancelled'].includes(toStatus)) {
      void this.syncRequestFlow(
        requestId,
        tenantId,
        toStatus as 'submitted' | 'approved' | 'rejected' | 'cancelled',
        actorSubjectRef,
      )
    }

    // The transition has already passed authorization and committed atomically;
    // do not require a separate read permission merely to return its new state.
    return this.getForTenant(requestId, tenantId)
  }

  /**
   * One approval of several: record it, keep the request in review, and put the next step's card
   * in its approver's inbox. Hand-offs, records and the finish step wait for the last approval.
   */
  private approveStage(input: {
    requestId: string
    tenantId: string
    actorPersonId: string
    actorSubjectRef?: string
    current: {
      status?: RequestStatus
      requestType?: string
      title?: string
      amount?: number
      departmentId?: string
    }
    progress: RequestDecisionProgress
  }) {
    const { requestId, tenantId, actorPersonId, current, progress } = input
    const db = DatabaseManager.getDatabase()
    const next = progress.stages[progress.index + 1]
    const now = new Date().toISOString()
    db.transaction(() => {
      if (this.approvedStages(requestId).has(progress.current.stageAction)) {
        throw new StatusException('This step was already approved. Reload and try again.', 409)
      }
      const update = db
        .prepare(
          `UPDATE requests SET status = 'in_review', updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND COALESCE(status, 'draft') = ?`,
        )
        .run(requestId, current.status ?? 'draft')
      if (update.changes !== 1) {
        throw new StatusException('Request changed before the decision could be recorded. Reload and try again.', 409)
      }
      if (current.status === 'submitted') {
        this.recordEvent(requestId, 'request.status_changed', actorPersonId, 'submitted', 'in_review', {})
      }
      this.recordEvent(requestId, 'request.stage_approved', actorPersonId, 'in_review', 'in_review', {
        stageAction: progress.current.stageAction,
        workflowType: progress.current.workflowType,
        stageTitle: progress.current.title,
        step: progress.index + 1,
        of: progress.stages.length,
        nextStageAction: next.stageAction,
        nextStageTitle: next.title,
      })
      db.prepare(
        `UPDATE wallet_pending_offers SET resolved_at = ?
         WHERE source_type = 'workflow_stage_action' AND resolved_at IS NULL
           AND (source_id = ? OR source_id LIKE ?)`,
      ).run(now, requestId, `${requestId}:delegation:%`)
    })()

    const requestType = current.requestType || 'platform.general'
    void import('./WorkflowStageInboxService')
      .then(({ routeWorkflowStageInbox }) => {
        routeWorkflowStageInbox({
          orgTenantId: tenantId,
          requestType,
          workflowType: next.workflowType,
          stageAction: next.stageAction,
          decisionStage: true,
          sourceId: requestId,
          title: current.title || requestType,
          body: `Step ${progress.index + 2} of ${progress.stages.length}: ${
            next.title || next.stageAction.replace(/_/g, ' ')
          }. The earlier step is approved; this one is waiting for your decision.`,
          departmentId: current.departmentId,
          extraMetadata: { ...(this.familyCard(requestId).extraMetadata || {}), stageAction: next.stageAction },
          amount: typeof current.amount === 'number' ? current.amount : undefined,
        })
      })
      .catch(() => undefined)
    void this.syncRequestFlow(requestId, tenantId, 'stage_approved', input.actorSubjectRef)
    return this.getForTenant(requestId, tenantId)
  }

  /** The run this request started, when it started one. */
  private requestFlowRun(requestId: string): { runId: string; templateId: string } | undefined {
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT payload_json AS payloadJson FROM request_events
         WHERE request_id = ? AND event_type = 'request.flow_started' ORDER BY rowid DESC LIMIT 1`,
      )
      .get(requestId) as { payloadJson?: string } | undefined
    const payload = this.parseContext(row?.payloadJson)
    return typeof payload.runId === 'string' ? { runId: payload.runId, templateId: String(payload.templateId || '') } : undefined
  }

  /**
   * Keep the request's flow in step with the request: start it when the request is sent, move it
   * past each approval, stop it when the request is declined or withdrawn. The request record is
   * what people act on; a flow that cannot start or move never blocks the request.
   */
  private async syncRequestFlow(
    requestId: string,
    tenantId: string,
    event: 'submitted' | 'stage_approved' | 'approved' | 'rejected' | 'cancelled',
    actedByUserId?: string,
  ): Promise<void> {
    try {
      const { workflowService } = await import('./WorkflowService')
      const { workflowRunRepository } = await import('../persistence/WorkflowRunRepository')
      const linked = this.requestFlowRun(requestId)
      const run = linked ? workflowRunRepository.findRunById(linked.runId) : undefined
      const open = run && ['pending', 'running', 'paused'].includes(String(run.status))

      if (event === 'submitted') {
        if (open) return
        const row = DatabaseManager.getDatabase()
          .prepare(
            `SELECT request_type AS requestType, amount, currency, title FROM requests WHERE id = ?`,
          )
          .get(requestId) as { requestType?: string; amount?: number; currency?: string; title?: string } | undefined
        const templateId = requestFlowFor(row?.requestType)?.templateId
        if (!row?.requestType || !templateId) return
        const stages = this.decisionStagesFor(tenantId, row.requestType, row.amount)
        const result = await workflowService.executeWorkflow(
          templateId,
          {
            requestId,
            requestFlow: true,
            requestType: row.requestType,
            amount: typeof row.amount === 'number' ? row.amount : undefined,
            currency: row.currency,
            reference: row.title,
          },
          tenantId,
          { triggerType: 'manual', triggerRef: requestId, async: true, requestFlow: true },
        )
        this.recordEvent(requestId, 'request.flow_started', undefined, null, null, {
          runId: result.runId,
          templateId,
          stages: stages.map((stage) => stage.title || stage.stageAction.replace(/_/g, ' ')),
        })
        // Someone may have decided the request while its flow was starting; catch the flow up.
        const settled = DatabaseManager.getDatabase()
          .prepare('SELECT status FROM requests WHERE id = ?')
          .get(requestId) as { status?: string } | undefined
        const approvals = this.approvedStages(requestId).size
        for (let step = 0; step < approvals; step += 1) {
          await this.syncRequestFlow(requestId, tenantId, 'stage_approved', actedByUserId)
        }
        if (['approved', 'in_fulfilment', 'completed'].includes(String(settled?.status))) {
          await this.syncRequestFlow(requestId, tenantId, 'approved', actedByUserId)
        } else if (['rejected', 'cancelled'].includes(String(settled?.status))) {
          await this.syncRequestFlow(requestId, tenantId, 'cancelled', actedByUserId)
        }
        return
      }

      if (!linked || !run) return
      // The run starts in the background; give it a moment to reach its first step.
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const latest = workflowRunRepository.findRunById(linked.runId)
        if (!latest || latest.status !== 'pending' && latest.status !== 'running') break
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      const latest = workflowRunRepository.findRunById(linked.runId)
      if (!latest || latest.status !== 'paused') return
      if (event === 'rejected' || event === 'cancelled') {
        await workflowService.cancelRun(linked.runId, { requestOutcome: event })
        return
      }
      await workflowService.resumeWorkflow(linked.runId, { requestDecision: 'approved' }, actedByUserId)
    } catch {
      // The request already moved; its flow catching up is best-effort.
    }
  }

  public decideBySubject(
    requestId: string,
    tenantId: string,
    subjectRef: string,
    decision: 'approve' | 'reject',
    reason?: string,
  ) {
    if (decision === 'reject' && !String(reason || '').trim()) {
      throw new StatusException('Please provide a reason before rejecting this request', 400)
    }
    return this.transitionBySubject(
      requestId,
      tenantId,
      subjectRef,
      decision === 'approve' ? 'approved' : 'rejected',
      decision === 'reject' ? { reason: String(reason).trim() } : {},
    )
  }

  /**
   * The approvals this request waits for, in order. They come from the flow the request starts
   * (the organisation's own copy first, then the built-in one). A step with a `when` applies only
   * when the request meets it. No flow or no decision step: the request family's review step.
   */
  public decisionStagesFor(tenantId: string, requestType: string, amount?: number | null): RequestDecisionStage[] {
    const { stages } = this.configuredStagesFor(tenantId, requestType)
    const applying = stages.filter((stage) => stageApplies(stage.when, { amount }))
    if (applying.length === 0) {
      const { when: _when, ...first } = stages[0]
      return [first]
    }
    return applying.map(({ when: _when, ...stage }) => stage)
  }

  /**
   * Every approval step configured for this kind of request, with its condition, before any
   * request is looked at. Settings show these; `decisionStagesFor` keeps the ones that apply.
   * `own` is set when the organisation saved its own copy of the flow.
   */
  public configuredStagesFor(
    tenantId: string,
    requestType: string,
  ): { stages: Array<RequestDecisionStage & { when?: StageCondition }>; own: boolean } {
    const resolved = requestExperienceDefinition(tenantId, requestType)
    const review: RequestDecisionStage = {
      stageAction: resolved.definition.reviewAction,
      workflowType: resolved.workflowType,
    }
    const templateId = requestFlowFor(requestType)?.templateId
    if (!templateId) return { stages: [review], own: false }
    let own: { steps?: Array<{ action: string; config?: Record<string, unknown> }> } | undefined
    try {
      own = findOrgTemplate(tenantId, templateId)
    } catch {
      own = undefined
    }
    const steps = (own?.steps || getTemplateById(templateId)?.steps || []) as Array<{
      action: string
      config?: Record<string, unknown>
    }>
    const word = (value: unknown) =>
      String(value || '')
        .trim()
        .toLowerCase()
    const declared: Array<RequestDecisionStage & { when?: StageCondition }> = []
    for (const step of steps) {
      const config = step?.config || {}
      if (step?.action !== 'stage.await_actor' || !config.requestDecision) continue
      const stageAction = word(config.stageAction)
      if (!isStageAction(stageAction) || declared.some((stage) => stage.stageAction === stageAction)) continue
      declared.push({
        stageAction,
        workflowType: word(config.workflowType) || review.workflowType,
        title: config.title ? String(config.title) : undefined,
        ...(config.requireProof === true ? { requireProof: true } : {}),
        ...(config.when && typeof config.when === 'object' ? { when: config.when as StageCondition } : {}),
      })
    }
    if (declared.length === 0) return { stages: [review], own: Boolean(own) }
    // The built-in flow's first step is the family's review step, which setup may have renamed.
    if (!own) {
      declared[0] = { ...declared[0], stageAction: review.stageAction, workflowType: review.workflowType }
      return {
        stages: declared.filter((stage, index) => index === 0 || stage.stageAction !== review.stageAction),
        own: false,
      }
    }
    return { stages: declared, own: true }
  }

  /**
   * Whether this step of the request needs a staff-card share, offers one, or neither, and the
   * proof key the share is checked against. Every step of a request reads it here: the transition
   * guard, the decision the apps show, and the share the wallet answers.
   *
   * - An approval the organisation marked "staff card needed" in its own flow needs the card.
   * - Otherwise the request type decides: purchase, payment, expense and advance approvals offer
   *   the card and need it above the organisation's amount; leave and general requests do not ask.
   * - The usual approver of a purchase or payment keeps its key (`requisition_approval`); a later
   *   step, or a request type that had no card before, is checked against its own step.
   */
  public cardRuleFor(input: {
    tenantId: string
    requestId?: string
    requestType?: string
    toStatus: RequestStatus
    amount?: number
    progress?: RequestDecisionProgress
  }): RequestCardRule {
    const requestType = String(input.requestType || '').toLowerCase()
    const familyKey = staffCardStepFor(requestType, input.toStatus)
    if (input.toStatus !== 'approved') {
      return familyKey ? { actionKey: familyKey, mode: stepAssuranceFor(input.tenantId, familyKey, input.amount) } : { mode: 'session' }
    }
    const progress =
      input.progress ||
      (input.requestId
        ? this.decisionProgressFor(input.requestId, input.tenantId, requestType || 'general', input.amount)
        : undefined)
    const stage = progress?.current
    const assuranceKey: ProofVcActionKey | undefined =
      familyKey || (MONEY_APPROVALS.has(requestType) ? 'requisition_approval' : undefined)
    const actionKey =
      familyKey && (!progress || progress.index === 0)
        ? familyKey
        : proofActionForStage(stage?.stageAction, familyKey) || familyKey
    if (!actionKey) return { mode: 'session' }
    if (stage?.requireProof) return { actionKey, mode: 'card_required' }
    return { actionKey, mode: assuranceKey ? stepAssuranceFor(input.tenantId, assuranceKey, input.amount) : 'session' }
  }

  /** What an approval of this kind needs when the flow does not say "staff card needed" (amount not counted). */
  public defaultApprovalCardMode(tenantId: string, requestType: string): StepAssuranceMode {
    const type = String(requestType || '').toLowerCase()
    const key: ProofVcActionKey | undefined =
      staffCardStepFor(type, 'approved') || (MONEY_APPROVALS.has(type) ? 'requisition_approval' : undefined)
    return key ? stepAssuranceFor(tenantId, key) : 'session'
  }

  /** Steps approved since the request was last sent, with who approved each. */
  private approvedStages(requestId: string): Map<string, string> {
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT event_type AS eventType, to_status AS toStatus, actor_person_id AS actorPersonId, payload_json AS payloadJson
         FROM request_events WHERE request_id = ? ORDER BY rowid ASC`,
      )
      .all(requestId) as Array<{ eventType: string; toStatus?: string; actorPersonId?: string; payloadJson?: string }>
    const approved = new Map<string, string>()
    for (const row of rows) {
      // Sending the request again (after a rejection) starts its approvals over.
      if (row.eventType === 'request.status_changed' && row.toStatus === 'submitted') approved.clear()
      if (row.eventType !== 'request.stage_approved') continue
      const stageAction = String(this.parseContext(row.payloadJson).stageAction || '')
      if (stageAction) approved.set(stageAction, String(row.actorPersonId || ''))
    }
    return approved
  }

  public decisionProgressFor(
    requestId: string,
    tenantId: string,
    requestType: string,
    amount?: number | null,
  ): RequestDecisionProgress {
    const stages = this.decisionStagesFor(tenantId, requestType, amount)
    const approved = this.approvedStages(requestId)
    const waiting = stages.findIndex((stage) => !approved.has(stage.stageAction))
    const index = waiting === -1 ? stages.length - 1 : waiting
    return {
      stages,
      index,
      current: stages[index],
      final: index === stages.length - 1,
      earlierApproverPersonIds: stages
        .slice(0, index)
        .map((stage) => approved.get(stage.stageAction) || '')
        .filter(Boolean),
    }
  }

  private assertRequestStageActor(input: {
    tenantId: string
    requestType: string
    subjectRef?: string
    amount?: number
    stage: RequestDecisionStage
  }): void {
    if (!input.subjectRef) {
      throw new StatusException('A signed-in organization member is required to decide this request', 403)
    }
    const directActor = orgWorkflowActorService.mayAct({
      orgTenantId: input.tenantId,
      workflowType: input.stage.workflowType,
      stageAction: input.stage.stageAction,
      userId: input.subjectRef,
    }).allowed
    const assignedActor = orgWorkflowActorService.resolveActor({
      orgTenantId: input.tenantId,
      workflowType: input.stage.workflowType,
      stageAction: input.stage.stageAction,
    })
    const delegate = Boolean(
      assignedActor.userId &&
        isActiveStageDelegate({
          orgTenantId: input.tenantId,
          delegatorUserId: assignedActor.userId,
          delegateUserId: input.subjectRef,
          stageAction: input.stage.stageAction,
          requestType: input.requestType,
          amount: input.amount,
        }),
    )
    if (!directActor && !delegate) {
      throw new StatusException('This request is waiting for its assigned stage actor', 403)
    }
  }

  private decisionContextFor(
    tenantId: string,
    subjectRef: string,
    personId: string,
    request: {
      id: string
      status?: string
      request_type?: string
      requester_person_id?: string
      amount?: number | null
      currency?: string | null
      department_id?: string | null
      context_json?: string
      updated_at?: string
    },
  ) {
    const status = String(request.status || '')
    const requestType = String(request.request_type || 'general')
    const lastEvent = DatabaseManager.getDatabase()
      .prepare('SELECT id FROM request_events WHERE request_id = ? ORDER BY rowid DESC LIMIT 1')
      .get(request.id) as { id?: string } | undefined
    // The approval the request waits at now: for most requests the one review step, for a flow
    // with several approvals the next one not yet given.
    const progress = this.decisionProgressFor(
      request.id,
      tenantId,
      requestType,
      typeof request.amount === 'number' ? request.amount : undefined,
    )
    const stage = progress.current
    const stageActor = orgWorkflowActorService.resolveActor({
      orgTenantId: tenantId,
      workflowType: stage.workflowType,
      stageAction: stage.stageAction,
    })
    const members = orgWorkflowActorService.listOrgMembers(tenantId)
    const actorMember = stageActor.userId ? members.find((member) => member.userId === stageActor.userId) : undefined
    const activeDecisionStage = status === 'submitted' || status === 'in_review'
    const assigned = activeDecisionStage
      ? orgWorkflowActorService.mayAct({
          orgTenantId: tenantId,
          workflowType: stage.workflowType,
          stageAction: stage.stageAction,
          userId: subjectRef,
        }).allowed
      : false
    const delegated =
      activeDecisionStage &&
      Boolean(
        stageActor.userId &&
          isActiveStageDelegate({
            orgTenantId: tenantId,
            delegatorUserId: stageActor.userId,
            delegateUserId: subjectRef,
            stageAction: stage.stageAction,
            requestType,
            amount: typeof request.amount === 'number' ? request.amount : undefined,
          }),
      )
    const approvedEarlier = progress.earlierApproverPersonIds.includes(personId)
    const authorizedActor = assigned || delegated
    const requester = Boolean(request.requester_person_id && request.requester_person_id === personId)
    const context = this.parseContext(request.context_json)
    const decisionResult = (action: 'request.approve' | 'request.reject') => {
      const separationOfDuties = this.getSeparationOfDuties(
        'in_review',
        action === 'request.approve' ? 'approved' : 'rejected',
        request.requester_person_id || '',
      )
      const result = authorizationService.decide({
        tenantId,
        personId,
        action,
        requiredPermission: action,
        resourceType: 'request',
        resourceId: request.id,
        amount: typeof request.amount === 'number' ? request.amount : undefined,
        currency: request.currency || undefined,
        departmentId: request.department_id || undefined,
        projectRef: typeof context.projectRef === 'string' ? context.projectRef : undefined,
        costCentreRef: typeof context.costCentreRef === 'string' ? context.costCentreRef : undefined,
        workflowType: stage.workflowType,
        stageAction: stage.stageAction,
        separationOfDutiesPersonIds: separationOfDuties,
        skipAudit: true,
      })
      return result.decision === 'allow'
    }
    const canDecide = (action: 'request.approve' | 'request.reject') =>
      activeDecisionStage && authorizedActor && !requester && !approvedEarlier ? decisionResult(action) : false
    const canApprove = canDecide('request.approve')
    const canReject = canDecide('request.reject')
    const othersCanDecide = () =>
      orgWorkflowActorService.listOrgMembers(tenantId).some(
        (member) =>
          member.userId !== subjectRef &&
          orgWorkflowActorService.mayAct({
            orgTenantId: tenantId,
            workflowType: stage.workflowType,
            stageAction: stage.stageAction,
            userId: member.userId,
          }).allowed,
      )
    // Why this person cannot decide, so the app can say it plainly instead of a generic wait.
    const blockedReason: RequestDecisionBlock | undefined =
      !activeDecisionStage || canApprove || canReject
        ? undefined
        : approvedEarlier
          ? 'approved_earlier_step'
          : requester && authorizedActor
          ? othersCanDecide()
            ? 'own_request'
            : 'own_request_no_other_approver'
          : !authorizedActor
            ? 'not_stage_actor'
            : 'no_authority'

    const cardRule = this.cardRuleFor({
      tenantId,
      requestType,
      toStatus: 'approved',
      amount: typeof request.amount === 'number' ? request.amount : undefined,
      progress,
    })
    const cardMode = cardRule.actionKey ? cardRule.mode : 'session'
    return {
      version: lastEvent?.id || String(request.updated_at || status),
      stageAction: stage.stageAction,
      stageLabel:
        progress.stages.length > 1
          ? `Step ${progress.index + 1} of ${progress.stages.length}: ${stage.title || stage.stageAction.replace(/_/g, ' ')}`
          : status === 'submitted'
            ? 'Review and decide'
            : 'Decision pending',
      stageNumber: progress.index + 1,
      stageCount: progress.stages.length,
      actorLabel: delegated
        ? 'your delegated request authority'
        : actorMember?.displayName || actorMember?.role || stageActor.role || 'Organization approver',
      actorMode: stageActor.mode,
      canAct: activeDecisionStage && authorizedActor && !requester && !approvedEarlier,
      canApprove,
      canReject,
      blockedReason,
      isRequester: requester,
      /** The approval can be confirmed with the person's staff card (purchase and payment steps). */
      staffCard: cardMode !== 'session',
      /** Only the staff card moves this step (org setting, or the amount is over the org's limit). */
      cardRequired: cardMode === 'card_required',
    }
  }

  /**
   * Before a staff-card request is sent: the step takes a card, the request can move there now,
   * and a decision is the caller's to make. The move itself still runs every check in `transition`.
   */
  public staffCardStep(
    requestId: string,
    tenantId: string,
    subjectRef: string,
    toStatus: RequestStatus,
  ): { actionKey: ProofVcActionKey; requestType: string; title?: string; workflowType?: string } {
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT r.status, r.request_type AS requestType, r.title, r.amount, r.requester_person_id AS requesterPersonId
           FROM requests r JOIN organizations o ON o.id = r.organization_id
          WHERE r.id = ? AND o.tenant_id = ? AND o.status = 'active'`,
      )
      .get(requestId, tenantId) as
      | { status?: string; requestType?: string; title?: string; amount?: number; requesterPersonId?: string }
      | undefined
    if (!row) throw new StatusException('Request not found', 404)
    const rule = this.cardRuleFor({
      tenantId,
      requestId,
      requestType: row.requestType,
      toStatus,
      amount: typeof row.amount === 'number' ? row.amount : undefined,
    })
    const actionKey = rule.actionKey
    if (!actionKey || (toStatus === 'approved' && rule.mode === 'session')) {
      throw new StatusException('This step does not ask for a staff card.', 400)
    }
    const waiting =
      toStatus === 'approved'
        ? ['submitted', 'in_review'].includes(String(row.status))
        : ['approved', 'in_fulfilment'].includes(String(row.status))
    if (!waiting) throw new StatusException('This request is not waiting for this step right now.', 409)
    let workflowType = requestExperienceDefinition(tenantId, String(row.requestType || 'general')).workflowType
    if (toStatus === 'approved') {
      const principal = this.resolvePrincipal(tenantId, subjectRef)
      if (principal.personId === row.requesterPersonId) {
        throw new StatusException('You raised this request, so someone else has to decide it.', 403)
      }
      const stage = this.decisionProgressFor(
        requestId,
        tenantId,
        row.requestType || 'general',
        typeof row.amount === 'number' ? row.amount : undefined,
      ).current
      this.assertRequestStageActor({
        tenantId,
        requestType: row.requestType || 'general',
        subjectRef,
        amount: typeof row.amount === 'number' ? row.amount : undefined,
        stage,
      })
      workflowType = stage?.workflowType || workflowType
    }
    return { actionKey, requestType: String(row.requestType || ''), title: row.title, workflowType }
  }

  /**
   * What an approved request still needs, or undefined. A request that already started a
   * follow-on (purchase order, supplier payment) waits for that instead.
   */
  public nextStepFor(request: {
    id: string
    request_type?: string
    requestType?: string
    status?: string
  }): RequestNextStep | undefined {
    if (!['approved', 'in_fulfilment'].includes(String(request.status || ''))) return undefined
    if (DONE_WHEN_APPROVED.has(String(request.request_type || request.requestType || '').toLowerCase()))
      return undefined
    const liveChild = DatabaseManager.getDatabase()
      .prepare(`SELECT 1 FROM requests WHERE parent_request_id = ? AND status NOT IN ('rejected', 'cancelled') LIMIT 1`)
      .get(request.id)
    if (liveChild) return undefined
    const type = String(request.request_type || request.requestType || '').toLowerCase()
    const organization = DatabaseManager.getDatabase()
      .prepare(`SELECT o.tenant_id FROM requests r JOIN organizations o ON o.id = r.organization_id WHERE r.id = ?`)
      .get(request.id) as { tenant_id: string } | undefined
    if (organization && requestExperienceDefinition(organization.tenant_id, type).definition.decisionOnly)
      return undefined
    if (type === 'finance.purchase_order') {
      const row = DatabaseManager.getDatabase()
        .prepare(`SELECT context_json AS contextJson FROM requests WHERE id = ?`)
        .get(request.id) as { contextJson?: string } | undefined
      const context = this.parseContext(row?.contextJson)
      const receivingRequired =
        context.receivingRequired !== false && String(context.receivingRequired ?? 'yes') !== 'no'
      const service = String(context.itemType || context.purchaseKind || '').toLowerCase() === 'service'
      const receiptFields: RequestNextStepField[] = receivingRequired
        ? [
            {
              name: 'receiptRef',
              label: service ? 'Service completion reference' : 'Delivery receipt number',
              type: 'text',
              required: true,
            },
            {
              name: 'receivedAmount',
              label: service ? 'Value of service completed' : 'Value delivered',
              type: 'number',
              required: true,
            },
            {
              ...RECEIPT_IMAGE_FIELD,
              label: service ? 'Photo of the completed-service record' : 'Photo of the delivery receipt',
              hint: service
                ? 'Take a photo of the signed service completion record.'
                : 'Take a photo of the delivery note.',
            },
          ]
        : []
      return {
        toStatus: 'completed',
        label: receivingRequired
          ? service
            ? 'Confirm service and bill'
            : 'Confirm delivery and bill'
          : 'Record supplier bill',
        hint: receivingRequired
          ? `Record the ${service ? 'completed service' : 'delivery'} and supplier bill before payment starts.`
          : 'No separate receipt is required. The order and supplier bill must agree before payment starts.',
        fields: [
          ...receiptFields,
          { name: 'invoiceRef', label: 'Supplier bill number', type: 'text', required: true },
          { name: 'amount', label: 'Bill amount', type: 'number', required: true },
        ],
      }
    }
    return { toStatus: 'completed', ...(NEXT_STEP_BY_TYPE[type] || GENERIC_STEP) }
  }

  /**
   * Check what a finishing step asked for and return what is stored. Text and numbers must be
   * there; an image field needs a live photo (`receiptImage`, a data URL) or a receipt record
   * from the wallet (`receiptRecord`). The photo is sealed with its own fingerprint; the record
   * is kept as id, type and label only.
   */
  private checkCompletion(fields: RequestNextStepField[], payload: Record<string, unknown>): Record<string, unknown> {
    const stored: Record<string, unknown> = { ...payload }
    delete stored.receiptImage
    delete stored.receiptRecord
    for (const field of fields) {
      const value = payload[field.name]
      if (field.type === 'image') {
        const proof = readReceiptProof({ receiptImage: value, receiptRecord: payload.receiptRecord }, field.label)
        if (proof.image) {
          stored.receiptImage = proof.image
          stored.receiptImageSha256 = proof.imageSha256
        } else if (proof.record) {
          stored.receiptRecord = proof.record
        } else if (field.required) {
          throw new Error(`${field.label} is needed, or a receipt record from your wallet.`)
        }
        continue
      }
      const missing = field.type === 'number' ? !(Number(value) > 0) : !String(value ?? '').trim()
      if (field.required && missing) throw new Error(`${field.label} is required.`)
    }
    return stored
  }

  private compactRecord(raw: unknown): { id: string; type: string; label: string } | undefined {
    return compactReceiptRecord(raw)
  }

  /**
   * The receipt the person attached when they raised the request (an expense claim): the wallet
   * record and photo fingerprint sit on the request; the photo itself on the attach event.
   */
  public raisedReceipt(requestId: string, withPhoto = true): RequestReceipt | undefined {
    const db = DatabaseManager.getDatabase()
    const row = db
      .prepare(`SELECT context_json AS contextJson, created_at AS createdAt FROM requests WHERE id = ?`)
      .get(requestId) as { contextJson?: string; createdAt?: string } | undefined
    if (!row) return undefined
    const context = this.parseContext(row.contextJson)
    const record = compactReceiptRecord(context.receiptRecord)
    const sha256 = typeof context.receiptImageSha256 === 'string' ? context.receiptImageSha256 : undefined
    const receiptRef = String(context.receiptRef ?? '').trim() || undefined
    if (!record && !sha256 && !receiptRef) return undefined
    let photoUri: string | undefined
    if (withPhoto && sha256) {
      const event = db
        .prepare(
          `SELECT payload_json AS payloadJson FROM request_events
           WHERE request_id = ? AND event_type = 'request.receipt_attached' ORDER BY created_at DESC LIMIT 1`,
        )
        .get(requestId) as { payloadJson?: string } | undefined
      try {
        const payload = event?.payloadJson ? (JSON.parse(event.payloadJson) as Record<string, unknown>) : {}
        if (typeof payload.receiptImage === 'string' && payload.receiptImageSha256 === sha256) {
          photoUri = payload.receiptImage
        }
      } catch {
        photoUri = undefined
      }
    }
    return { receiptRef, photoUri, sha256, record, recordedAt: row.createdAt }
  }

  /** What the approver is told about the receipt behind an expense claim. */
  private expenseReceiptLine(context: Record<string, unknown>): string {
    const record = compactReceiptRecord(context.receiptRecord)
    const receiptRef = String(context.receiptRef ?? '').trim()
    const number = receiptRef ? ` (no. ${receiptRef})` : ''
    if (record) return `Receipt: ${record.label}${number}, from their wallet.`
    if (typeof context.receiptImageSha256 === 'string' && context.receiptImageSha256)
      return `Receipt photo attached${number}.`
    if (receiptRef) return `Receipt no. ${receiptRef}; no photo attached.`
    return 'No receipt attached.'
  }

  /** The receipt an approved expense record points at (only the claims that are present). */
  private expenseReceiptLink(context: Record<string, unknown>): Record<string, string> {
    const link: Record<string, string> = {}
    const merchant = String(context.merchantRef ?? '').trim()
    const receiptRef = String(context.receiptRef ?? '').trim()
    const record = compactReceiptRecord(context.receiptRecord)
    const sha = typeof context.receiptImageSha256 === 'string' ? context.receiptImageSha256 : ''
    if (merchant) link.merchant = merchant
    if (receiptRef) link.receiptRef = receiptRef
    if (record) {
      link.receiptCredentialId = record.id
      link.receiptCredentialType = record.type
    }
    if (sha) link.receiptImageSha256 = sha
    return link
  }

  /** What was recorded when this request was marked bought, delivered or paid. */
  public completionReceipt(requestId: string): RequestReceipt | undefined {
    const event = DatabaseManager.getDatabase()
      .prepare(
        `SELECT payload_json AS payloadJson, created_at AS createdAt FROM request_events
         WHERE request_id = ? AND event_type = 'request.status_changed' AND to_status = 'completed'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(requestId) as { payloadJson?: string; createdAt?: string } | undefined
    if (!event?.payloadJson) return undefined
    let payload: Record<string, unknown>
    try {
      payload = JSON.parse(event.payloadJson) as Record<string, unknown>
    } catch {
      return undefined
    }
    const receiptRef = String(payload.receiptRef ?? '').trim() || undefined
    const billRef = String(payload.invoiceRef ?? '').trim() || undefined
    const photoUri = typeof payload.receiptImage === 'string' ? payload.receiptImage : undefined
    const record = this.compactRecord(payload.receiptRecord)
    if (!receiptRef && !billRef && !photoUri && !record) return undefined
    const amountRaw = Number(payload.amountPaid ?? payload.amount)
    return {
      receiptRef,
      billRef,
      amount: Number.isFinite(amountRaw) && amountRaw > 0 ? amountRaw : undefined,
      photoUri,
      sha256: typeof payload.receiptImageSha256 === 'string' ? payload.receiptImageSha256 : undefined,
      record,
      recordedAt: event.createdAt,
    }
  }

  /** The same, without the photo bytes, for lists. */
  private receiptSummary(
    requestId: string,
    status?: string,
  ): (Omit<RequestReceipt, 'photoUri'> & { hasPhoto: boolean }) | undefined {
    const receipt =
      (status === 'completed' ? this.completionReceipt(requestId) : undefined) || this.raisedReceipt(requestId, false)
    if (!receipt) return undefined
    const { photoUri, ...rest } = receipt
    return { ...rest, hasPhoto: Boolean(photoUri || rest.sha256) }
  }

  /** Receipt and bill numbers a follow-on inherits (the supplier payment carries the bill number). */
  private completionDetails(toStatus: RequestStatus, payload: Record<string, unknown>): Record<string, unknown> {
    if (toStatus !== 'completed') return {}
    const details: Record<string, unknown> = {}
    for (const key of ['invoiceRef', 'receiptRef'] as const) {
      const value = String(payload[key] ?? '').trim()
      if (value) details[key] = value
    }
    return details
  }

  /**
   * A purchase that went on to a purchase order and a supplier payment is finished when the
   * last of them is. Close each parent still waiting once everything below it is done.
   */
  private closeFinishedParents(requestId: string) {
    const db = DatabaseManager.getDatabase()
    let child = db.prepare(`SELECT parent_request_id AS parentId FROM requests WHERE id = ?`).get(requestId) as
      | { parentId?: string | null }
      | undefined
    for (let depth = 0; child?.parentId && depth < 6; depth += 1) {
      const parentId = child.parentId
      const parent = db.prepare(`SELECT status FROM requests WHERE id = ?`).get(parentId) as
        | { status?: string }
        | undefined
      if (!parent) return
      // A purchase order finished by hand (delivered) is already closed; keep walking up past it.
      if (['approved', 'in_fulfilment'].includes(String(parent.status))) {
        const unfinished = db
          .prepare(
            `WITH RECURSIVE below(id, depth) AS (
               SELECT id, 0 FROM requests WHERE parent_request_id = ?
               UNION ALL
               SELECT r.id, below.depth + 1 FROM requests r JOIN below ON r.parent_request_id = below.id WHERE below.depth < 6
             )
             SELECT 1 FROM below JOIN requests r ON r.id = below.id WHERE r.status != 'completed' LIMIT 1`,
          )
          .get(parentId)
        if (unfinished) return
        const now = new Date().toISOString()
        db.transaction(() => {
          db.prepare(
            `UPDATE requests SET status = 'completed', completed_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
          ).run(now, parentId)
          this.recordEvent(parentId, 'request.status_changed', undefined, parent.status ?? null, 'completed', {
            closedBy: 'follow_on_finished',
          })
          db.prepare(
            `UPDATE wallet_pending_offers SET resolved_at = ?
             WHERE source_type = 'workflow_stage_action' AND resolved_at IS NULL
               AND (source_id = ? OR source_id LIKE ?)`,
          ).run(now, parentId, `${parentId}:delegation:%`)
        })()
      } else if (parent.status !== 'completed') {
        return
      }
      child = db.prepare(`SELECT parent_request_id AS parentId FROM requests WHERE id = ?`).get(parentId) as
        | { parentId?: string | null }
        | undefined
    }
  }

  /** An approved purchase, purchase order or payment lands in the inbox of whoever finishes it. */
  private async routeNextStepCard(requestId: string, tenantId: string) {
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT id, request_type, status, title, amount, department_id AS departmentId FROM requests WHERE id = ?`,
      )
      .get(requestId) as
      | { id: string; request_type: string; status: string; title?: string; amount?: number; departmentId?: string }
      | undefined
    if (!row) return
    const type = String(row.request_type || '').toLowerCase()
    const experience = requestExperienceDefinition(tenantId, row.request_type)
    const step = NEXT_STEP_BY_TYPE[type] || experience.definition.fulfilmentAction ? this.nextStepFor(row) : undefined
    if (!step) return
    const { routeWorkflowStageInbox } = await import('./WorkflowStageInboxService')
    routeWorkflowStageInbox({
      orgTenantId: tenantId,
      requestType: row.request_type,
      stageAction:
        experience.definition.fulfilmentAction ||
        (type === 'finance.payment_request' ? 'record_payment' : 'release_funds'),
      sourceId: requestId,
      title: `${step.label}: ${row.title || 'Request'}`.slice(0, 180),
      body: this.familyCard(requestId).body || step.hint,
      departmentId: row.departmentId,
      amount: typeof row.amount === 'number' ? row.amount : undefined,
      extraMetadata: {
        requestStep: 'follow_up',
        nextStepLabel: step.label,
        nextStepHint: step.hint,
        nextStepFields: step.fields,
        ...(this.familyCard(requestId).extraMetadata || {}),
      },
    })
  }

  private getSeparationOfDuties(
    fromStatus: RequestStatus,
    toStatus: RequestStatus,
    requesterPersonId: string,
  ): string[] {
    if (fromStatus === 'in_review' && ['approved', 'rejected'].includes(toStatus)) return [requesterPersonId]
    return []
  }

  private parseContext(value?: string): Record<string, unknown> {
    try {
      const parsed = JSON.parse(value || '{}')
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  private recordDecisionEvent(
    organizationId: string,
    actorPersonId: string,
    requestId: string,
    action: string,
    decision: 'allow' | 'deny',
    reasonCode: string,
  ) {
    DatabaseManager.getDatabase()
      .prepare(
        `
      INSERT INTO policy_decisions (
        id, organization_id, principal_person_id, action,
        resource_type, resource_id, decision, reason_code, policy_version
      ) VALUES (?, ?, ?, ?, 'request', ?, ?, ?, ?)
    `,
      )
      .run(randomUUID(), organizationId, actorPersonId, action, requestId, decision, reasonCode, 'platform-v1')
  }

  public getForSubject(requestId: string, tenantId: string, subjectRef: string) {
    const db = DatabaseManager.getDatabase()
    const principal = this.resolvePrincipal(tenantId, subjectRef)
    const request = db
      .prepare(
        `
      SELECT r.*
      FROM requests r
      JOIN organizations o ON o.id = r.organization_id
      WHERE r.id = ? AND o.tenant_id = ? AND o.status = 'active'
    `,
      )
      .get(requestId, tenantId) as any
    if (!request) return undefined

    const decisionContext = this.decisionContextFor(tenantId, subjectRef, principal.personId, request)
    if (request.requester_person_id !== principal.personId && !decisionContext.canAct) {
      const decision = authorizationService.decide({
        tenantId,
        personId: principal.personId,
        action: 'request.read',
        requiredPermission: 'request.read',
        resourceType: 'request',
        resourceId: requestId,
      })
      if (decision.decision !== 'allow') {
        throw new StatusException(`Insufficient authority: ${decision.reasonCode}`, 403)
      }
    }

    const detail = this.hydrateRequest(requestId, request)
    return {
      ...detail,
      decision: decisionContext,
      ...this.castFor(tenantId, request, detail.events),
    }
  }

  /**
   * Compatibility method for internal callers that already operate on a
   * tenant-scoped request. New HTTP callers should use getForSubject().
   */
  public getForTenant(requestId: string, tenantId: string) {
    const db = DatabaseManager.getDatabase()
    const request = db
      .prepare(
        `
      SELECT r.*
      FROM requests r
      JOIN organizations o ON o.id = r.organization_id
      WHERE r.id = ? AND o.tenant_id = ?
    `,
      )
      .get(requestId, tenantId) as any
    if (!request) return undefined
    return this.hydrateRequest(requestId, request)
  }

  public list(
    tenantId: string,
    subjectRef: string,
    status?: RequestStatus,
    requestType?: string,
    limit = 20,
    cursor?: string,
  ): { items: unknown[]; nextCursor: string | null } {
    const db = DatabaseManager.getDatabase()
    const principal = this.resolvePrincipal(tenantId, subjectRef)
    const readDecision = authorizationService.decide({
      tenantId,
      personId: principal.personId,
      action: 'request.read',
      requiredPermission: 'request.read',
      resourceType: 'request',
    })
    const canReadAll = readDecision.decision === 'allow'
    const wallet = db
      .prepare('SELECT tenant_id AS walletTenantId FROM ssi_users WHERE id = ? LIMIT 1')
      .get(subjectRef) as { walletTenantId?: string } | undefined
    const pageSize = Math.min(Math.max(limit, 1), 100)

    let sql = `
      SELECT r.*
      FROM requests r
      JOIN organizations o ON o.id = r.organization_id
      WHERE o.tenant_id = ?
        AND (
          ? = 1
          OR r.requester_person_id = ?
          OR EXISTS (
            SELECT 1
            FROM wallet_pending_offers wpo
            WHERE wpo.tenant_id = ?
              AND wpo.source_type = 'workflow_stage_action'
              AND wpo.resolved_at IS NULL
              AND (wpo.source_id = r.id OR wpo.source_id LIKE r.id || ':delegation:%')
          )
        )
    `
    const params: unknown[] = [tenantId, canReadAll ? 1 : 0, principal.personId, wallet?.walletTenantId || '']

    if (cursor) {
      if (cursor.startsWith('[')) {
        let position: unknown
        try {
          position = JSON.parse(cursor)
        } catch {
          throw new StatusException('Invalid request history cursor', 400)
        }
        if (!Array.isArray(position) || position.length !== 2 || position.some((value) => typeof value !== 'string')) {
          throw new StatusException('Invalid request history cursor', 400)
        }
        sql += ' AND (r.created_at < ? OR (r.created_at = ? AND r.id < ?))'
        params.push(position[0], position[0], position[1])
      } else {
        // Continue accepting timestamp-only cursors issued by earlier versions.
        sql += ' AND r.created_at < ?'
        params.push(cursor)
      }
    }
    if (status) {
      sql += ' AND r.status = ?'
      params.push(status)
    }
    if (requestType) {
      sql += ' AND r.request_type = ?'
      params.push(requestType)
    }

    sql += ' ORDER BY r.created_at DESC, r.id DESC LIMIT ?'
    params.push(pageSize + 1)

    const rows = db.prepare(sql).all(...params) as Array<{
      id: string
      created_at?: string
      request_type?: string
      status?: string
    }>
    const hasMore = rows.length > pageSize
    const items = (hasMore ? rows.slice(0, pageSize) : rows).map((row) => ({
      ...row,
      nextStep: this.nextStepFor(row),
      receipt: this.receiptSummary(row.id, row.status),
      family: this.familyOf(row.id),
      ledger: this.ledgerOf(row.id),
      experience: experienceForRequest(tenantId, row),
      decision: this.decisionContextFor(tenantId, subjectRef, principal.personId, row),
    }))
    const lastItem = items[items.length - 1]
    const nextCursor = hasMore && lastItem ? JSON.stringify([lastItem.created_at, lastItem.id]) : null

    return { items, nextCursor }
  }

  /**
   * What one person may ask for from Home, across every organisation they belong to. Read with
   * the person's own wallet token: no organisation context is needed to see the menu.
   */
  public optionsForSubject(subjectRef: string): RequestOptions {
    const db = DatabaseManager.getDatabase()
    const memberships = db
      .prepare(
        `SELECT om.org_tenant_id AS orgTenantId, om.role AS role, o.name AS orgName
           FROM org_memberships om
           JOIN organizations o ON o.tenant_id = om.org_tenant_id AND o.status = 'active'
          WHERE om.user_id = ? AND om.status = 'active'
          ORDER BY o.name`,
      )
      .all(subjectRef) as Array<{ orgTenantId: string; role: string; orgName: string }>

    const payoutJobs = this.payoutJobsFor(subjectRef, memberships)
    const records: RequestOptionsRecord[] = []
    const result: RequestOptionsMembership[] = memberships.map((membership) => {
      // Leave, expense claims and payslips belong to the People & payroll module; an
      // organisation that has not switched it on offers none of them.
      // Every kind comes from the request flow registry, in its order; its work area decides.
      const peoplePayroll = orgEntitlementService.hasModule(membership.orgTenantId, 'people_payroll')
      const purchases = orgSetupProfileService.get(membership.orgTenantId).requestTypes.includes('internal_requisitions')
      const hasPayoutJob = payoutJobs.some((job) => job.orgTenantId === membership.orgTenantId)
      const held = this.heldStaffRecord(membership.orgTenantId, subjectRef)
      const kinds = MEMBER_REQUEST_FLOWS.filter((flow) => {
        if (flow.requestType === 'finance.payout_request') return hasPayoutJob
        if (flow.requestType === 'hr.details') return peoplePayroll && Boolean(held)
        if (flow.module === 'people_payroll') return peoplePayroll
        if (flow.module === 'purchases') return purchases
        return flow.module === null
      }).map((flow) => flow.requestType)
      records.push({ item: 'staff_card', orgTenantId: membership.orgTenantId, orgName: membership.orgName })
      if (peoplePayroll)
        records.push({ item: 'payslips', orgTenantId: membership.orgTenantId, orgName: membership.orgName })
      return {
        orgTenantId: membership.orgTenantId,
        orgName: membership.orgName,
        role: String(membership.role || 'member'),
        kinds,
        ...(held ? { held } : {}),
      }
    })
    // Payment receipts come from the payment ledger, not from a membership: anyone who paid
    // an organisation through the platform can ask for them again on a new phone.
    records.push({ item: 'receipts' })

    return { memberships: result, payoutJobs, records }
  }

  /**
   * Field jobs assigned to this person that are signed off and waiting for the payout, so the
   * worker can nudge the payout person from Home.
   */
  private payoutJobsFor(
    subjectRef: string,
    memberships: Array<{ orgTenantId: string; orgName: string }>,
  ): RequestOptionsPayoutJob[] {
    if (memberships.length === 0) return []
    const db = DatabaseManager.getDatabase()
    const placeholders = memberships.map(() => '?').join(', ')
    const rows = db
      .prepare(
        `SELECT id, tenant_id AS tenantId, input, output
           FROM workflow_runs
          WHERE tenant_id IN (${placeholders})
            AND status IN ('running', 'paused', 'pending')
            AND output LIKE '%await_payout_release%'
          ORDER BY started_at DESC
          LIMIT 50`,
      )
      .all(...memberships.map((membership) => membership.orgTenantId)) as Array<{
      id: string
      tenantId: string
      input?: string
      output?: string
    }>

    const open = db
      .prepare(
        `SELECT r.context_json AS contextJson
           FROM requests r
           JOIN people p ON p.id = r.requester_person_id
          WHERE p.subject_ref = ? AND r.request_type = 'finance.payout_request'
            AND r.status IN ('draft', 'submitted', 'in_review', 'approved', 'in_fulfilment')`,
      )
      .all(subjectRef) as Array<{ contextJson?: string }>
    const askedRunIds = new Set(
      open.map((row) => String(this.parseContext(row.contextJson).workflowRunId || '')).filter(Boolean),
    )

    const jobs: RequestOptionsPayoutJob[] = []
    for (const row of rows) {
      const state = this.parseContext(row.output) as Record<string, any>
      const input = this.parseContext(row.input) as Record<string, any>
      if (String(state.pauseReason || '') !== 'await_payout_release') continue
      const assignee = String(state.assignment?.assigneeId || input.assigneeId || '')
      if (assignee !== subjectRef) continue
      const amountRaw = input.payoutAmount ?? input.amount
      const amount = Number(amountRaw)
      jobs.push({
        workflowRunId: row.id,
        orgTenantId: row.tenantId,
        orgName: memberships.find((membership) => membership.orgTenantId === row.tenantId)?.orgName || '',
        reference: String(input.reference || input.poNumber || row.id),
        amount: Number.isFinite(amount) && amount > 0 ? amount : undefined,
        currency: input.currency ? String(input.currency) : undefined,
        alreadyAsked: askedRunIds.has(row.id),
      })
    }
    return jobs
  }

  /** Name, email and staff number on the employee row linked to this member, if they have one. */
  private heldStaffRecord(
    orgTenantId: string,
    userId: string,
  ): { name: string; email?: string; staffNumber?: string } | undefined {
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT first_name, last_name, email, staff_number FROM employees
         WHERE tenant_id = ? AND user_id = ? ORDER BY datetime(updated_at) DESC LIMIT 1`,
      )
      .get(orgTenantId, userId) as
      | { first_name?: string; last_name?: string; email?: string; staff_number?: string }
      | undefined
    if (!row) return undefined
    const name = `${row.first_name || ''} ${row.last_name || ''}`.replace(/\s+/g, ' ').trim()
    const email = String(row.email || '').trim().toLowerCase()
    const staffNumber = String(row.staff_number || '').trim().toUpperCase()
    return {
      name,
      ...(email ? { email } : {}),
      ...(staffNumber ? { staffNumber } : {}),
    }
  }

  private readDetailChange(context: Record<string, unknown>): { displayName: string; email: string } {
    return {
      displayName: String(context.displayName || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      email: String(context.email || '').trim().toLowerCase().slice(0, 120),
    }
  }

  private openDetailChange(orgTenantId: string, subjectRef: string): boolean {
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT r.id FROM requests r
           JOIN people p ON p.id = r.requester_person_id
           JOIN organizations o ON o.id = r.organization_id
          WHERE p.subject_ref = ? AND o.tenant_id = ? AND r.request_type = 'hr.details'
            AND r.status IN ('draft', 'submitted', 'in_review')
          LIMIT 1`,
      )
      .get(subjectRef, orgTenantId) as { id?: string } | undefined
    return Boolean(row?.id)
  }

  /**
   * An approved change of details updates the employee row the staff card is read from,
   * then queues a replacement card. A second call with the same details does nothing.
   */
  public async applyApprovedDetails(requestId: string): Promise<void> {
    const db = DatabaseManager.getDatabase()
    const row = db
      .prepare(
        `SELECT r.status, r.context_json AS contextJson, o.tenant_id AS orgTenantId, p.subject_ref AS subjectRef
           FROM requests r
           JOIN organizations o ON o.id = r.organization_id
           JOIN people p ON p.id = r.requester_person_id
          WHERE r.id = ?`,
      )
      .get(requestId) as
      | { status?: string; contextJson?: string; orgTenantId: string; subjectRef: string }
      | undefined
    if (!row || !['approved', 'completed'].includes(String(row.status || ''))) return
    const proposed = this.readDetailChange(this.parseContext(row.contextJson))
    if (proposed.displayName.length < 2) return
    const existing = db
      .prepare(
        `SELECT id FROM employees WHERE tenant_id = ? AND user_id = ? ORDER BY datetime(updated_at) DESC LIMIT 1`,
      )
      .get(row.orgTenantId, row.subjectRef) as { id: string } | undefined
    if (!existing) return
    const { payrollService } = await import('./PayrollService')
    const employee = await payrollService.getEmployee(existing.id)
    if (!employee) return
    const sameName =
      `${employee.firstName || ''} ${employee.lastName || ''}`.replace(/\s+/g, ' ').trim().toLowerCase() ===
      proposed.displayName.toLowerCase()
    const sameEmail = String(employee.email || '').trim().toLowerCase() === proposed.email
    if (sameName && sameEmail) return
    const [firstName, ...rest] = proposed.displayName.split(' ')
    await payrollService.saveEmployee(
      {
        ...employee,
        firstName,
        lastName: rest.join(' '),
        email: proposed.email || undefined,
        phone: employee.phone,
        userId: employee.userId || row.subjectRef,
      },
      row.subjectRef,
    )
    const role = db
      .prepare(
        `SELECT role FROM org_memberships WHERE org_tenant_id = ? AND user_id = ? AND status != 'inactive'`,
      )
      .get(row.orgTenantId, row.subjectRef) as { role?: string } | undefined
    if (!role?.role) return
    const { orgMembershipCredentialService } = await import('./OrgMembershipCredentialService')
    orgMembershipCredentialService.ensureEmployeeCredentialInBackground({
      orgTenantId: row.orgTenantId,
      userId: row.subjectRef,
      role: role.role,
      source: 'membership',
      reason: 'details_changed',
    })
  }

  /**
   * Raise and submit a request to one of the person's organisations in one step, from the
   * person's own wallet token. The membership check is the same as any other create.
   */
  public raiseForSubject(input: RaiseRequestInput) {
    const requestType = String(input.requestType || '').trim()
    if (!(MEMBER_REQUEST_TYPES as readonly string[]).includes(requestType)) {
      throw new Error('This kind of request cannot be raised from here')
    }
    const context = { ...(input.context || {}) }
    delete context.receiptRecord
    delete context.receiptImageSha256
    let receipt: ReturnType<typeof readReceiptProof> = {}
    if (requestType === 'finance.expense_claim') {
      try {
        receipt = readReceiptProof({ receiptImage: input.receiptImage, receiptRecord: input.receiptRecord })
      } catch (error: any) {
        throw new StatusException(error?.message || 'The receipt photo is not valid', 400)
      }
    }
    if (receipt.record) context.receiptRecord = receipt.record
    if (receipt.imageSha256) context.receiptImageSha256 = receipt.imageSha256
    if (requestType === 'procurement.requisition') {
      if (!input.title?.trim() || !Number.isFinite(input.amount) || Number(input.amount) <= 0) {
        throw new StatusException('Describe the item and enter a positive estimated amount.', 400)
      }
      if (!input.currency?.trim()) throw new StatusException('Choose a currency for the item request.', 400)
    }
    if (requestType === 'finance.payout_request') {
      const runId = String(context.workflowRunId || '')
      const eligible = this.payoutJobsFor(input.subjectRef, [{ orgTenantId: input.orgTenantId, orgName: '' }]).find(
        (job) => job.workflowRunId === runId,
      )
      if (!eligible) throw new Error('This job is not waiting for a payout to you')
      if (eligible.alreadyAsked)
        throw new Error('You already asked for this payout. The payout person has your request.')
      context.jobReference = eligible.reference
    }
    if (requestType === 'hr.details') {
      const proposed = this.readDetailChange(context)
      const current = this.heldStaffRecord(input.orgTenantId, input.subjectRef)
      if (!current) throw new StatusException('This organisation does not hold a staff record for you yet.', 400)
      if (proposed.displayName.length < 2) throw new StatusException('Enter your full name.', 400)
      if (proposed.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(proposed.email)) {
        throw new StatusException('Enter a valid email, or leave it blank.', 400)
      }
      const sameName = proposed.displayName.toLowerCase() === current.name.toLowerCase()
      const sameEmail = proposed.email === (current.email || '')
      if (sameName && sameEmail) throw new StatusException('Change your name or email before sending.', 400)
      if (this.openDetailChange(input.orgTenantId, input.subjectRef)) {
        throw new StatusException('You already asked to change these details. Wait for a decision.', 400)
      }
      context.displayName = proposed.displayName
      context.email = proposed.email
      input.title = `Change of details · ${proposed.displayName}`.slice(0, 120)
    }
    const created = this.create({
      tenantId: input.orgTenantId,
      subjectRef: input.subjectRef,
      requestType,
      title: input.title,
      description: input.description,
      amount: input.amount,
      currency: input.currency,
      context,
    }) as { id?: string } | undefined
    if (!created?.id) throw new Error('The request could not be saved')
    if (receipt.image) {
      this.recordEvent(created.id, 'request.receipt_attached', undefined, null, null, {
        receiptImage: receipt.image,
        receiptImageSha256: receipt.imageSha256,
      })
    }
    return this.submit(created.id, input.orgTenantId, input.subjectRef)
  }

  /** Every request this person raised, across their organisations, newest first. */
  public listMine(subjectRef: string, limit = 50) {
    const db = DatabaseManager.getDatabase()
    const rows = db
      .prepare(
        `SELECT r.*, o.name AS org_name, o.tenant_id AS org_tenant_id
           FROM requests r
           JOIN people p ON p.id = r.requester_person_id
           JOIN organizations o ON o.id = r.organization_id
          WHERE p.subject_ref = ?
            AND r.parent_request_id IS NULL
          ORDER BY r.created_at DESC, r.id DESC
          LIMIT ?`,
      )
      .all(subjectRef, Math.min(Math.max(limit, 1), 200)) as Array<{
      id: string
      status?: string
      request_type?: string
    }>
    return rows.map((row) => ({
      ...row,
      nextStep: this.nextStepFor(row),
      receipt: this.receiptSummary(row.id, row.status),
      family: this.familyOf(row.id),
      experience: experienceForRequest(String((row as { org_tenant_id?: string }).org_tenant_id || ''), row),
    }))
  }

  /** One of the person's own requests with its history, or undefined when it is not theirs. */
  /** "Mark as bought" on the person's own approved purchase, when that is theirs to do. */
  public requesterStepFor(request: {
    id: string
    request_type?: string
    status?: string
  }): RequestNextStep | undefined {
    if (!REQUESTER_FINISHES.has(String(request.request_type || '').toLowerCase())) return undefined
    return this.nextStepFor(request)
  }

  /** The person who asked finishes their approved purchase with the receipt (personal wallet). */
  public finishMine(requestId: string, subjectRef: string, payload: Record<string, unknown> = {}) {
    const request = DatabaseManager.getDatabase()
      .prepare(
        `SELECT r.id, r.request_type, r.status, o.tenant_id AS orgTenantId
           FROM requests r
           JOIN people p ON p.id = r.requester_person_id
           JOIN organizations o ON o.id = r.organization_id
          WHERE r.id = ? AND p.subject_ref = ?`,
      )
      .get(requestId, subjectRef) as
      | { id: string; request_type?: string; status?: string; orgTenantId: string }
      | undefined
    if (!request) throw new StatusException('Request not found', 404)
    if (!this.requesterStepFor(request)) {
      throw new StatusException('This request is not waiting for you to add the receipt.', 409)
    }
    return this.transitionBySubject(requestId, request.orgTenantId, subjectRef, 'completed', payload)
  }

  /** The person withdraws a request they raised, from their own wallet. Same rule as the organisation's cancel. */
  public cancelMine(requestId: string, subjectRef: string, payload: Record<string, unknown> = {}) {
    const request = DatabaseManager.getDatabase()
      .prepare(
        `SELECT r.id, o.tenant_id AS orgTenantId
           FROM requests r
           JOIN people p ON p.id = r.requester_person_id
           JOIN organizations o ON o.id = r.organization_id
          WHERE r.id = ? AND p.subject_ref = ?`,
      )
      .get(requestId, subjectRef) as { id: string; orgTenantId: string } | undefined
    if (!request) throw new StatusException('Only the person who raised this request can withdraw it here.', 403)
    this.transitionBySubject(requestId, request.orgTenantId, subjectRef, 'cancelled', payload)
    return request.orgTenantId
  }

  public getMine(requestId: string, subjectRef: string) {
    const db = DatabaseManager.getDatabase()
    const request = db
      .prepare(
        `SELECT r.*, o.name AS org_name, o.tenant_id AS org_tenant_id
           FROM requests r
           JOIN people p ON p.id = r.requester_person_id
           JOIN organizations o ON o.id = r.organization_id
          WHERE r.id = ? AND p.subject_ref = ?`,
      )
      .get(requestId, subjectRef) as any
    if (!request) return undefined
    const detail = this.hydrateRequest(requestId, request)
    // Name who asked, who decides and who already acted, so History reads a name, not an id.
    const cast = request.org_tenant_id ? this.castFor(String(request.org_tenant_id), request, detail.events) : {}
    return { ...detail, ...cast, requesterStep: this.requesterStepFor(request) }
  }

  /**
   * One request for the signed-in person, from their own wallet. They must have raised it
   * or belong to the organisation. Same steps and names as the organisation view.
   */
  public previewForHolder(requestId: string, subjectRef: string) {
    const db = DatabaseManager.getDatabase()
    const request = db
      .prepare(
        `SELECT r.*, o.name AS org_name, o.tenant_id AS org_tenant_id
           FROM requests r
           JOIN organizations o ON o.id = r.organization_id
          WHERE r.id = ? AND o.status = 'active'`,
      )
      .get(requestId) as any
    if (!request) return undefined
    const member = db
      .prepare(
        `SELECT 1 AS ok FROM org_memberships
          WHERE org_tenant_id = ? AND user_id = ? AND status = 'active'`,
      )
      .get(request.org_tenant_id, subjectRef) as { ok?: number } | undefined
    const requester = db
      .prepare('SELECT subject_ref AS subjectRef FROM people WHERE id = ?')
      .get(request.requester_person_id) as { subjectRef?: string } | undefined
    if (!member && requester?.subjectRef !== subjectRef) return undefined
    const detail = this.hydrateRequest(requestId, request)
    return {
      ...detail,
      org_name: request.org_name,
      ...this.castFor(String(request.org_tenant_id), request, detail.events),
    }
  }

  /**
   * The payout for a job was released: close the worker's open payout nudges for it. Called by
   * the field job's payout step; the nudge never gates the payout.
   */
  public closePayoutNudges(tenantId: string, workflowRunId: string): number {
    const db = DatabaseManager.getDatabase()
    const rows = db
      .prepare(
        `SELECT r.id, r.status, r.context_json AS contextJson
           FROM requests r
           JOIN organizations o ON o.id = r.organization_id
          WHERE o.tenant_id = ? AND r.request_type = 'finance.payout_request'
            AND r.status IN ('draft', 'submitted', 'in_review', 'approved', 'in_fulfilment')`,
      )
      .all(tenantId) as Array<{ id: string; status: string; contextJson?: string }>
    const now = new Date().toISOString()
    let closed = 0
    for (const row of rows) {
      if (String(this.parseContext(row.contextJson).workflowRunId || '') !== workflowRunId) continue
      db.transaction(() => {
        db.prepare(
          `UPDATE requests SET status = 'completed', completed_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        ).run(now, row.id)
        this.recordEvent(row.id, 'request.status_changed', undefined, row.status, 'completed', {
          reason: 'payout_released',
          workflowRunId,
        })
        db.prepare(
          `UPDATE wallet_pending_offers SET resolved_at = ?
            WHERE source_type = 'workflow_stage_action' AND resolved_at IS NULL
              AND (source_id = ? OR source_id LIKE ?)`,
        ).run(now, row.id, `${row.id}:delegation:%`)
      })()
      closed += 1
    }
    return closed
  }

  /**
   * Open an organization setup task on a request when its workflow cannot start
   * because organizational prerequisites are missing.
   *
   * Onboarding uses the same inbox / task primitives as business work: the task
   * shows the administrator exactly which setup items block the workflow. It is
   * idempotent per request while a pending setup task exists.
   */
  public openSetupTask(
    requestId: string,
    tenantId: string,
    missing: Array<{ key: string; title: string; reason?: string; actionPath?: string; requiredFor?: string[] }>,
    actorPersonId?: string,
  ): { taskId: string; created: boolean } {
    const db = DatabaseManager.getDatabase()

    const existing = db
      .prepare(
        `SELECT id FROM request_tasks
         WHERE request_id = ? AND task_type = 'organization.setup' AND status = 'pending'
         LIMIT 1`,
      )
      .get(requestId) as { id?: string } | undefined
    if (existing?.id) {
      return { taskId: existing.id, created: false }
    }

    // Assign to an owner/admin person when one is mapped; otherwise leave unassigned.
    const admin = db
      .prepare(
        `SELECT p.id AS personId
         FROM org_memberships m
         JOIN organizations o ON o.tenant_id = m.org_tenant_id
         JOIN people p ON p.organization_id = o.id AND p.subject_ref = m.user_id
         WHERE m.org_tenant_id = ? AND m.status = 'active' AND m.role IN ('owner', 'admin')
         ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END
         LIMIT 1`,
      )
      .get(tenantId) as { personId?: string } | undefined

    const taskId = randomUUID()
    db.prepare(
      `INSERT INTO request_tasks (id, request_id, task_type, assignee_person_id, delegation_allowed, status, outcome_ref)
       VALUES (?, ?, 'organization.setup', ?, 1, 'pending', ?)`,
    ).run(taskId, requestId, admin?.personId ?? null, JSON.stringify({ missing }))

    this.recordEvent(requestId, 'workflow.prerequisites_missing', actorPersonId, null, null, {
      taskId,
      missing: missing.map((item) => item.key),
    })

    return { taskId, created: true }
  }

  /**
   * Who asked, who is set to decide, and who is set to finish it, plus the members those
   * steps name. A step with nobody chosen stays unnamed so the screen can say so.
   */
  private castFor(
    orgTenantId: string,
    request: { requester_person_id?: string; request_type?: string },
    events: Array<{ actor_user_id?: string | null }> = [],
  ): {
    parties: { requesterName?: string; reviewName?: string; fulfilmentName?: string }
    people: Array<{ userId: string; role?: string; displayName?: string; phone?: string }>
  } {
    const empty = { parties: {}, people: [] as Array<{ userId: string; role?: string; displayName?: string; phone?: string }> }
    try {
      const members = orgWorkflowActorService.listOrgMembers(orgTenantId)
      const nameOf = (userId?: string) => {
        const member = userId ? members.find((item) => item.userId === userId) : undefined
        const name = String(member?.displayName || '').trim()
        if (!name || /^(organization owner|team member)$/i.test(name)) return undefined
        return name
      }
      const roleWords = (role?: string) => {
        const key = String(role || '').toLowerCase()
        const words: Record<string, string> = {
          owner: 'Owner',
          admin: 'Admin',
          manager: 'Manager',
          approver: 'Approver',
          hr_manager: 'HR manager',
          director: 'Director',
          finance_manager: 'Finance officer',
          field_worker: 'Field worker',
        }
        return words[key] || key.replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()) || 'Team member'
      }
      const labelFor = (userId: string | undefined, role: string | undefined, mode: string) => {
        if (mode === 'unassigned' || !userId) return undefined
        const name = nameOf(userId)
        const roleName = roleWords(role)
        const base = name ? (name.toLowerCase() === roleName.toLowerCase() ? name : `${name} · ${roleName}`) : roleName
        return mode === 'owner_fallback' ? `${base} · standing in until someone is chosen` : base
      }
      const requesterUser = request.requester_person_id
        ? (DatabaseManager.getDatabase()
            .prepare('SELECT subject_ref AS subjectRef FROM people WHERE id = ?')
            .get(request.requester_person_id) as { subjectRef?: string } | undefined)
        : undefined
      const definition = requestExperienceDefinition(orgTenantId, String(request.request_type || 'general'))
      const review = orgWorkflowActorService.resolveActor({
        orgTenantId,
        workflowType: definition.workflowType,
        stageAction: definition.definition.reviewAction,
      })
      const fulfilmentAction = definition.definition.fulfilmentAction
      const fulfilment = fulfilmentAction
        ? orgWorkflowActorService.resolveActor({
            orgTenantId,
            workflowType: definition.workflowType,
            stageAction: fulfilmentAction,
          })
        : undefined
      const ids = new Set<string>()
      for (const event of events) {
        const id = String(event.actor_user_id || '')
        if (id) ids.add(id)
      }
      if (requesterUser?.subjectRef) ids.add(requesterUser.subjectRef)
      if (review.userId) ids.add(review.userId)
      if (fulfilment?.userId) ids.add(fulfilment.userId)
      return {
        parties: {
          requesterName: nameOf(requesterUser?.subjectRef),
          reviewName: labelFor(review.userId, review.role, review.mode),
          fulfilmentName: fulfilment ? labelFor(fulfilment.userId, fulfilment.role, fulfilment.mode) : undefined,
        },
        people: members
          .filter((member) => ids.has(member.userId))
          .map((member) => ({
            userId: member.userId,
            role: member.role,
            displayName: member.displayName || undefined,
            phone: member.phone || undefined,
          })),
      }
    } catch {
      return empty
    }
  }

  private hydrateRequest(requestId: string, request: any) {
    const db = DatabaseManager.getDatabase()
    const items = db.prepare('SELECT * FROM request_items WHERE request_id = ? ORDER BY rowid').all(requestId)
    const approvals = db
      .prepare('SELECT * FROM request_approvals WHERE request_id = ? ORDER BY created_at')
      .all(requestId)
    const tasks = db.prepare('SELECT * FROM request_tasks WHERE request_id = ? ORDER BY created_at').all(requestId)
    // The attached receipt photo is returned once, as `receipt.photoUri`, not again in the history.
    const events = requestExperienceEvents(requestId).map((event: any) =>
      event?.event_type === 'request.receipt_attached' ? { ...event, payload_json: null } : event,
    )

    const organization = db.prepare('SELECT tenant_id FROM organizations WHERE id = ?').get(request.organization_id) as
      | { tenant_id: string }
      | undefined
    if (!organization) throw new Error('Request organization not found')
    return {
      ...request,
      context: this.parseContext(request.context_json),
      items,
      approvals,
      tasks,
      events,
      experience: experienceForRequest(organization.tenant_id, { ...request, id: requestId }, events),
      nextStep: this.nextStepFor({ ...request, id: requestId }),
      receipt: this.completionReceipt(requestId) || this.raisedReceipt(requestId),
      family: this.familyOf(requestId),
      ledger: this.ledgerOf(requestId),
      files: this.listRequestFiles(organization.tenant_id, requestId),
    }
  }

  /**
   * Files that came with this purchase (the supplier invoice and the other files on that email).
   * Names only: the bytes are fetched when someone opens one.
   */
  public listRequestFiles(
    tenantId: string,
    requestId: string,
  ): Array<{ id: string; filename: string; mediaType: string; sizeBytes: number }> {
    try {
      return DatabaseManager.getDatabase()
        .prepare(
          `SELECT id, filename, media_type AS mediaType, size_bytes AS sizeBytes
             FROM request_files WHERE tenant_id = ? AND request_id = ? ORDER BY created_at, id`,
        )
        .all(tenantId, requestId) as Array<{ id: string; filename: string; mediaType: string; sizeBytes: number }>
    } catch (error) {
      if (!/no such table/i.test(String((error as Error)?.message || error))) throw error
      return []
    }
  }

  /** One file on a purchase, including its bytes. */
  public readRequestFile(tenantId: string, requestId: string, fileId: string) {
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT filename, media_type AS mediaType, size_bytes AS sizeBytes, sha256, content
           FROM request_files WHERE id = ? AND request_id = ? AND tenant_id = ?`,
      )
      .get(fileId, requestId, tenantId) as
      | { filename: string; mediaType: string; sizeBytes: number; sha256: string; content: Buffer }
      | undefined
    return row
  }

  /**
   * Keep the files from a supplier email on the purchase. The same file (same contents) is not
   * stored twice. A file that is not a document or a photo is skipped.
   */
  public keepRequestFiles(
    tenantId: string,
    requestId: string,
    files: Array<{ filename: string; mediaType?: string; contentBase64: string }>,
  ): number {
    const db = DatabaseManager.getDatabase()
    const owned = db
      .prepare(
        `SELECT r.id FROM requests r JOIN organizations o ON o.id = r.organization_id
          WHERE r.id = ? AND o.tenant_id = ?`,
      )
      .get(requestId, tenantId) as { id?: string } | undefined
    if (!owned?.id || files.length === 0) return 0
    const current = this.listRequestFiles(tenantId, requestId)
    const known = new Set(
      (
        db.prepare(`SELECT sha256 FROM request_files WHERE tenant_id = ? AND request_id = ?`).all(tenantId, requestId) as Array<{
          sha256?: string
        }>
      ).map((row) => String(row.sha256 || '')),
    )
    let total = current.reduce((sum, file) => sum + Number(file.sizeBytes || 0), 0)
    const fresh: Array<{ filename: string; mediaType: string; bytes: Buffer; sha: string }> = []
    for (const file of files) {
      if (current.length + fresh.length >= JOB_FILE_LIMITS.files) break
      const compact = String(file.contentBase64 || '').replace(/\s+/g, '')
      if (!compact || compact.length % 4 !== 0) continue
      let bytes: Buffer
      try {
        bytes = Buffer.from(compact, 'base64')
      } catch {
        continue
      }
      if (!bytes.length || bytes.length > JOB_FILE_LIMITS.fileBytes) continue
      if (total + bytes.length > JOB_FILE_LIMITS.totalBytes) continue
      const mediaType = jobFileType(file.filename, file.mediaType, bytes)
      if (!mediaType) continue
      const sha = createHash('sha256').update(bytes).digest('hex')
      if (known.has(sha)) continue
      const filename = String(file.filename || 'invoice').slice(0, 255)
      // A file the mail list cut off at 128KB is replaced when the whole file arrives.
      const stored = db
        .prepare(`SELECT id, content FROM request_files WHERE tenant_id = ? AND request_id = ? AND filename = ?`)
        .all(tenantId, requestId, filename) as Array<{ id: string; content: Buffer }>
      const cutOff = stored.find((row) => {
        let end = row.content.length
        while (end > 0 && row.content[end - 1] === 0) end -= 1
        return end > 0 && end < bytes.length && bytes.subarray(0, end).equals(row.content.subarray(0, end))
      })
      if (cutOff) {
        db.prepare(`UPDATE request_files SET media_type = ?, size_bytes = ?, sha256 = ?, content = ? WHERE id = ?`).run(
          mediaType,
          bytes.length,
          sha,
          bytes,
          cutOff.id,
        )
        known.add(sha)
        total += bytes.length - cutOff.content.length
        continue
      }
      known.add(sha)
      total += bytes.length
      fresh.push({ filename, mediaType, bytes, sha })
    }
    if (fresh.length === 0) return 0
    const insert = db.prepare(
      `INSERT INTO request_files (id, request_id, tenant_id, filename, media_type, size_bytes, sha256, content)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    const write = db.transaction(() => {
      for (const file of fresh) {
        insert.run(randomUUID(), requestId, tenantId, file.filename, file.mediaType, file.bytes.length, file.sha, file.bytes)
      }
    })
    write()
    return fresh.length
  }

  /** The supplier bill this purchase chain recorded in the payables ledger, when there is one. */
  private ledgerOf(requestId: string) {
    try {
      const { accountsPayableLedgerService } =
        require('./AccountsPayableLedgerService') as typeof import('./AccountsPayableLedgerService')
      return accountsPayableLedgerService.ledgerForRequest(requestId)
    } catch {
      return undefined
    }
  }

  /** The job or request this one belongs to. Missing when the request stands alone. */
  private familyOf(requestId: string) {
    try {
      const { workflowHandoffService } =
        require('./workflow/WorkflowHandoffService') as typeof import('./workflow/WorkflowHandoffService')
      return workflowHandoffService.familyOf(requestId)
    } catch {
      return undefined
    }
  }

  /** Inbox sentence and parent fields, when this request belongs to a job or another request. */
  private familyCard(requestId: string): { body?: string; extraMetadata?: Record<string, unknown> } {
    const family = this.familyOf(requestId)
    if (!family) return {}
    const root = family.root?.kind === 'job' ? family.root : undefined
    return {
      body: family.inboxLine,
      extraMetadata: {
        parentRunId: root?.id,
        parentReference: root?.reference,
        parentTitle: root?.title,
        holdsParent: Boolean(family.holdLine && /waits/i.test(family.holdLine)),
        partOfLine: family.partOfLine,
        holdLine: family.holdLine,
        fromLabel: family.fromLabel,
      },
    }
  }

  private recordEvent(
    requestId: string,
    eventType: string,
    actorPersonId: string | undefined,
    fromStatus: string | null,
    toStatus: string | null,
    payload: Record<string, unknown>,
  ) {
    DatabaseManager.getDatabase()
      .prepare(
        `
      INSERT INTO request_events (
        id, request_id, event_type, actor_person_id, from_status, to_status, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(randomUUID(), requestId, eventType, actorPersonId ?? null, fromStatus, toStatus, JSON.stringify(payload))
  }

  /**
   * An approved leave or expense is also a record the person can keep and show.
   * Leave: proof they are on leave. Expense: proof the claim was accepted.
   * Sent to the requester's own wallet. Safe to call again; a second copy is not sent.
   */
  public async issueApprovalRecord(requestId: string): Promise<void> {
    const db = DatabaseManager.getDatabase()
    const row = db
      .prepare(
        `SELECT r.id, r.request_type AS requestType, r.title, r.context_json AS contextJson,
                r.amount, r.currency, r.description, o.tenant_id AS orgTenantId, o.name AS orgName,
                p.subject_ref AS subjectRef
           FROM requests r
           JOIN organizations o ON o.id = r.organization_id
           JOIN people p ON p.id = r.requester_person_id
          WHERE r.id = ? AND r.status IN ('approved', 'in_fulfilment', 'completed')`,
      )
      .get(requestId) as
      | {
          id: string
          requestType: string
          title?: string
          contextJson?: string
          amount?: number
          currency?: string
          description?: string
          orgTenantId: string
          orgName?: string
          subjectRef: string
        }
      | undefined
    if (!row) return
    const type = String(row.requestType || '')
    if (type !== 'hr.leave' && type !== 'finance.expense_claim') return

    const holder = db
      .prepare('SELECT tenant_id AS walletTenantId, did FROM ssi_users WHERE id = ? LIMIT 1')
      .get(row.subjectRef) as { walletTenantId?: string; did?: string } | undefined
    if (!holder?.walletTenantId) return

    const { getTenantById } = await import('../persistence/TenantRepository')
    const issuerDid = getTenantById(row.orgTenantId)?.issuerDid
    if (!issuerDid) return
    const { ensureRequestRecordModels } = await import('./modelRegistry')
    await ensureRequestRecordModels(row.orgTenantId, issuerDid)

    const context = this.parseContext(row.contextJson)
    // The same leave window (or the same expense) already has a record in this wallet.
    // A second approved copy must not become a second card.
    if (this.approvalRecordAlreadyOffered(holder.walletTenantId, row.orgTenantId, type, context, row)) return
    const approver = db
      .prepare(
        `SELECT p.subject_ref AS subjectRef, e.created_at AS at
           FROM request_events e
           LEFT JOIN people p ON p.id = e.actor_person_id
          WHERE e.request_id = ? AND e.to_status = 'approved'
          ORDER BY e.created_at DESC LIMIT 1`,
      )
      .get(requestId) as { subjectRef?: string; at?: string } | undefined
    const nameOf = (userId?: string) => {
      if (!userId) return undefined
      const contact = db
        .prepare(
          `SELECT c.name FROM org_contacts c
             JOIN ssi_users u ON u.tenant_id = c.wallet_tenant_id
            WHERE u.id = ? AND c.org_tenant_id = ? AND c.name IS NOT NULL AND c.name != ''
            LIMIT 1`,
        )
        .get(userId, row.orgTenantId) as { name?: string } | undefined
      return contact?.name || undefined
    }
    const employeeName = nameOf(row.subjectRef)
    const approvedBy = nameOf(approver?.subjectRef) || 'A manager'
    const approvedAt = approver?.at || new Date().toISOString()
    const orgName = row.orgName || 'Your organisation'

    const credentialType = type === 'hr.leave' ? 'LeaveApprovalVC' : 'ExpenseApprovalVC'
    const claims =
      type === 'hr.leave'
        ? {
            leaveRequestId: row.id,
            employeeId: row.subjectRef,
            employeeName,
            orgName,
            leaveType: leaveTypeLabel(context.leaveType),
            startDate: context.startDate,
            endDate: context.endDate,
            daysCount: context.days,
            cover: context.coverRef || undefined,
            note: context.reasonCode || row.description || undefined,
            approvedBy,
            approvedAt,
          }
        : {
            expenseClaimId: row.id,
            employeeId: row.subjectRef,
            employeeName,
            orgName,
            description: row.description || row.title,
            amount: row.amount,
            currency: row.currency || 'USD',
            category:
              ({ travel: 'Travel', meals: 'Meals', equipment: 'Equipment', other: 'Other' } as Record<string, string>)[
                String(context.categoryCode || context.category || '')
              ] || undefined,
            ...this.expenseReceiptLink(context),
            approvedBy,
            approvedAt,
          }

    const { workflowVcOfferDispatcher } = await import('./workflow/WorkflowVcOfferDispatcher')
    const sent = await workflowVcOfferDispatcher.issueToHolder({
      orgTenantId: row.orgTenantId,
      walletTenantId: holder.walletTenantId,
      credentialType,
      claims,
      contextRef: row.id,
      subjectDid: holder.did,
      requestType: type,
    })
    if (!sent.alreadySent) {
      this.recordEvent(row.id, 'request.record_issued', undefined, null, null, {
        credentialType,
        offerId: sent.offerId,
        recordLabel: type === 'hr.leave' ? 'Leave record sent to your records' : 'Expense record sent to your records',
      })
    }
  }

  /**
   * Whether this wallet already has a record for the same leave window or the same expense.
   * Keyed on the dates and the person, not the request id, so raising the same leave twice
   * does not queue two cards.
   */
  private approvalRecordAlreadyOffered(
    walletTenantId: string,
    orgTenantId: string,
    requestType: string,
    context: Record<string, any>,
    row: { amount?: number; description?: string; title?: string },
  ): boolean {
    const db = DatabaseManager.getDatabase()
    if (requestType === 'hr.leave') {
      const start = String(context.startDate || '')
      const end = String(context.endDate || '')
      if (!start || !end) return false
      const hit = db
        .prepare(
          `SELECT o.id FROM wallet_pending_offers o
             JOIN requests r ON r.id = o.source_id
            WHERE o.tenant_id = ? AND o.issuer_tenant_id = ? AND o.credential_type = 'LeaveApprovalVC'
              AND json_extract(r.context_json, '$.startDate') = ?
              AND json_extract(r.context_json, '$.endDate') = ?
              AND COALESCE(json_extract(r.context_json, '$.leaveType'), '') = ?
            LIMIT 1`,
        )
        .get(walletTenantId, orgTenantId, start, end, String(context.leaveType || '')) as { id?: string } | undefined
      return Boolean(hit?.id)
    }
    const description = String(row.description || row.title || '').trim()
    if (row.amount == null || !description) return false
    const hit = db
      .prepare(
        `SELECT o.id FROM wallet_pending_offers o
           JOIN requests r ON r.id = o.source_id
          WHERE o.tenant_id = ? AND o.issuer_tenant_id = ? AND o.credential_type = 'ExpenseApprovalVC'
            AND r.amount = ? AND TRIM(COALESCE(r.description, r.title, '')) = ?
          LIMIT 1`,
      )
      .get(walletTenantId, orgTenantId, row.amount, description) as { id?: string } | undefined
    return Boolean(hit?.id)
  }

  /**
   * Close the extra cards where the same leave window, or the same expense, was offered more
   * than once. Keeps the accepted card when there is one, otherwise the newest. The earlier
   * requests stay; only the spare inbox cards are closed.
   */
  public collapseDuplicateApprovalOffers(): number {
    const db = DatabaseManager.getDatabase()
    const rows = db
      .prepare(
        `SELECT o.id, o.tenant_id AS walletTenantId, o.issuer_tenant_id AS orgTenantId,
                o.credential_type AS credentialType, o.created_at AS createdAt, o.accepted_at AS acceptedAt,
                r.requester_person_id AS personId,
                json_extract(r.context_json, '$.startDate') AS startDate,
                json_extract(r.context_json, '$.endDate') AS endDate,
                COALESCE(json_extract(r.context_json, '$.leaveType'), '') AS leaveType,
                r.amount AS amount,
                TRIM(COALESCE(r.description, r.title, '')) AS description
           FROM wallet_pending_offers o
           JOIN requests r ON r.id = o.source_id
          WHERE o.source_type = 'workflow_vc_offer'
            AND o.credential_type IN ('LeaveApprovalVC', 'ExpenseApprovalVC')
            AND o.resolved_at IS NULL`,
      )
      .all() as Array<{
      id: string
      walletTenantId: string
      orgTenantId: string
      credentialType: string
      createdAt: string
      acceptedAt: string | null
      personId: string
      startDate: string | null
      endDate: string | null
      leaveType: string
      amount: number | null
      description: string
    }>

    const groups = new Map<string, typeof rows>()
    for (const row of rows) {
      const key =
        row.credentialType === 'LeaveApprovalVC'
          ? row.startDate && row.endDate
            ? [
                'leave',
                row.walletTenantId,
                row.orgTenantId,
                row.personId,
                row.leaveType,
                row.startDate,
                row.endDate,
              ].join('|')
            : ''
          : row.amount != null && row.description
            ? ['expense', row.walletTenantId, row.orgTenantId, row.personId, String(row.amount), row.description].join(
                '|',
              )
            : ''
      if (!key) continue
      const list = groups.get(key) || []
      list.push(row)
      groups.set(key, list)
    }

    const now = new Date().toISOString()
    const reason = 'superseded: same approval already offered'
    let closed = 0
    for (const list of groups.values()) {
      if (list.length < 2) continue
      const ranked = [...list].sort((a, b) => {
        if (a.acceptedAt && !b.acceptedAt) return -1
        if (!a.acceptedAt && b.acceptedAt) return 1
        return String(b.createdAt).localeCompare(String(a.createdAt))
      })
      for (const extra of ranked.slice(1)) {
        if (extra.acceptedAt) {
          db.prepare(
            `UPDATE wallet_pending_offers
                SET resolved_at = COALESCE(resolved_at, @now), last_attempt_at = @now,
                    last_error = CASE WHEN last_error IS NULL OR last_error = '' THEN @reason ELSE last_error END
              WHERE id = @id AND resolved_at IS NULL`,
          ).run({ id: extra.id, now, reason })
        } else {
          // Never accepted: a spare card with nothing behind it, so the row goes.
          db.prepare('DELETE FROM wallet_pending_offers WHERE id = ? AND accepted_at IS NULL').run(extra.id)
        }
        closed += 1
      }
    }
    // Spare rows closed by an earlier pass are removed too.
    const swept = db
      .prepare(`DELETE FROM wallet_pending_offers WHERE last_error = ? AND accepted_at IS NULL`)
      .run(reason).changes
    closed += swept
    return closed
  }

  /** Approved leave and expenses that never received their record, sent once after startup. */
  public async issueMissingApprovalRecords(): Promise<number> {
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT id FROM requests
          WHERE request_type IN ('hr.leave', 'finance.expense_claim')
            AND status IN ('approved', 'in_fulfilment', 'completed')`,
      )
      .all() as Array<{ id: string }>
    let sent = 0
    for (const row of rows) {
      try {
        await this.issueApprovalRecord(row.id)
        sent += 1
      } catch (error: any) {
        const { rootLogger } = await import('../utils/pinoLogger')
        rootLogger
          .child({ module: 'PlatformRequestService' })
          .warn({ requestId: row.id, error: error?.message }, 'Could not send the approval record')
      }
    }
    return sent
  }
}

export const platformRequestService = new PlatformRequestService()

// Leave and expenses approved before records were issued still get their record.
setTimeout(() => {
  void platformRequestService.issueMissingApprovalRecords().catch(() => undefined)
}, 20000)
