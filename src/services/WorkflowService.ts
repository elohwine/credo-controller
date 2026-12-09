/**
 * IdenEx Credentis - Workflow Execution Engine
 *
 * Verifiable Trust Infrastructure for Africa's Digital Economy
 *
 * Core service for executing automated VC workflows. Handles:
 * - Sequential action execution with shared state
 * - Run tracking and step logging for audit
 * - Pause/resume for external triggers (payment confirmations)
 * - Sub-workflow triggering and chaining
 * - Provider config injection for external calls
 *
 * @module services/WorkflowService
 * @copyright 2024-2026 IdenEx Credentis
 */

import type { WorkflowRecord } from '../persistence/WorkflowRepository'
import type { WorkflowRun, TriggerType } from '../persistence/WorkflowRunRepository'
import type { WorkflowActionContext } from './workflow/ActionRegistry'

import { failedVisitsOf, openFailedVisit, rebookDateError } from '../config/failedVisit'
import { withoutListFiles } from '../config/stageAttachment'
import { StatusException } from '../errors'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { providerRepository } from '../persistence/ProviderRepository'
import { workflowRepository } from '../persistence/WorkflowRepository'
import { workflowRunRepository } from '../persistence/WorkflowRunRepository'
import { rootLogger } from '../utils/pinoLogger'

import { OrganizationService } from './OrganizationService'
import { orgSetupProfileService } from './OrgSetupProfileService'
import { workflowReadinessService } from './WorkflowReadinessService'
import { ActionRegistry } from './workflow/ActionRegistry'
import { workflowHandoffService } from './workflow/WorkflowHandoffService'
import { ArActions } from './workflow/actions/ArActions'
import { ClientPaymentActions } from './workflow/actions/ClientPaymentActions'
import { ConsentActions } from './workflow/actions/ConsentActions'
import { CredentialActions } from './workflow/actions/CredentialActions'
import { ecocashPayment, ecocashPaymentProof, ecocashTransactionLookup } from './workflow/actions/EcoCashActions'
import { ExternalActions } from './workflow/actions/ExternalActions'
import { FieldExecutionActions } from './workflow/actions/FieldExecutionActions'
import { FinanceActions } from './workflow/actions/FinanceActions'
import { RequestTaskActions } from './workflow/actions/RequestTaskActions'
import { triggerFollowOnRequest } from './workflow/actions/RequestTriggerAction'
import { StageGateActions } from './workflow/actions/StageGateActions'
import { TrustActions } from './workflow/actions/TrustActions'
import { createWorkflowStartAction } from './workflow/actions/WorkflowStartAction'
import { billDeliveryStatus } from './billDelivery'
import { AWAIT_JOB_PRICE, CLIENT_BILL_KEY, clientReachable, priceCardSourceId } from './workflow/jobPrice'
import { ensureExecutableWorkflow } from './workflow/materialize'
import { getWorkflowTypeForWorkflow } from './workflow/initiation'

// Register default actions
ActionRegistry.register('finance.calculate_invoice', FinanceActions.calculateInvoice)
ActionRegistry.register('credential.issue', CredentialActions.issueCredential)
ActionRegistry.register('external.fetch', ExternalActions.fetchExternal)
ActionRegistry.register('external.ecocash_payment', ExternalActions.initiateEcoCashPayment)
ActionRegistry.register('external.call_provider', ExternalActions.callProvider)
ActionRegistry.register('external.send_notification', ExternalActions.sendNotification)
ActionRegistry.register('notification.send', ExternalActions.sendNotification)
ActionRegistry.register('external.cash_capture', ClientPaymentActions.captureCounterPayment)
ActionRegistry.register('client.request_payment', ClientPaymentActions.requestPayment)
ActionRegistry.register('client.record_payment', ClientPaymentActions.recordPayment)
ActionRegistry.register('ar.create_plan', ArActions.createPlan)

// EcoCash provider actions
ActionRegistry.register('ecocash.payment', ecocashPayment)
ActionRegistry.register('ecocash.transaction.lookup', ecocashTransactionLookup)
ActionRegistry.register('ecocash.payment.proof', ecocashPaymentProof)

// Trust & consent actions
ActionRegistry.register('trust.update_score', TrustActions.updateScore)
ActionRegistry.register('trust.calculate_credit_score', TrustActions.calculateCreditScore)
ActionRegistry.register('trust.get_score', TrustActions.getScore)
ActionRegistry.register('consent.capture', ConsentActions.capture)
ActionRegistry.register('consent.verify', ConsentActions.verify)
ActionRegistry.register('consent.revoke', ConsentActions.revoke)
ActionRegistry.register('request.wait_for_task', RequestTaskActions.waitForTask)
ActionRegistry.register('request.complete_task', RequestTaskActions.completeTask)
ActionRegistry.register('request.trigger', triggerFollowOnRequest)

// The step any workflow waits at for a person: card to their inbox, staff card to continue.
ActionRegistry.register('stage.await_actor', StageGateActions.awaitActor)

// Field execution actions (FEPT)
ActionRegistry.register('field.transition', FieldExecutionActions.transition)
ActionRegistry.register('field.assign', FieldExecutionActions.assign)
ActionRegistry.register('field.pause', FieldExecutionActions.pause)
ActionRegistry.register('field.checkpoint', FieldExecutionActions.checkpoint)
ActionRegistry.register('field.capture_evidence', FieldExecutionActions.captureEvidence)
ActionRegistry.register('field.acknowledge', FieldExecutionActions.acknowledge)
ActionRegistry.register('field.trigger_payment', FieldExecutionActions.triggerPayment)
ActionRegistry.register('field.payment.trigger', FieldExecutionActions.triggerPayment) // legacy alias
ActionRegistry.register('field.mark_receipt_issued', FieldExecutionActions.markReceiptIssued)
ActionRegistry.register('field.reconcile', FieldExecutionActions.reconcile)
ActionRegistry.register('field.record_attendance_report', FieldExecutionActions.recordAttendanceReport)

// Note: workflow.trigger is registered after WorkflowService class definition

export interface ExecuteWorkflowOptions {
  triggerType?: TriggerType
  triggerRef?: string
  async?: boolean // If true, returns runId immediately
  /**
   * A request's own flow: the request already checked who may decide each step, so the run is
   * not held to (and does not fill in) the organisation readiness checklist.
   */
  requestFlow?: boolean
}

export interface WorkflowExecutionResult {
  runId: string
  status: 'completed' | 'running' | 'failed'
  output?: any
  error?: string
}

export class WorkflowService {
  private logger = rootLogger.child({ module: 'WorkflowService' })

  /**
   * Execute a workflow with full run tracking
   */
  public async executeWorkflow(
    workflowId: string,
    input: any,
    tenantId: string = 'default',
    options: ExecuteWorkflowOptions = {},
  ): Promise<WorkflowExecutionResult> {
    this.logger.info({ workflowId, tenantId, options }, 'Executing workflow')

    // 1. Load the executable workflow. A configured template is materialized on
    // demand; readiness (not the enabled flag) decides whether it may run.
    let workflow = workflowRepository.findById(workflowId)
    if (!workflow || workflow.tenantId !== tenantId) {
      workflow = ensureExecutableWorkflow(tenantId, workflowId)
    } else if (workflow.provider === 'workflow-template') {
      // Materialized rows cache the org template; refresh so new jobs pick up upgraded steps
      // (e.g. FEPT inspection / sign-off / payout pauses). Live runs keep their own snapshot.
      workflow = ensureExecutableWorkflow(tenantId, workflowId) || workflow
    }
    if (!workflow) {
      throw new Error(`Workflow not found: ${workflowId}`)
    }
    const missingSteps = ActionRegistry.missing(workflow.actions)
    if (missingSteps.length > 0) {
      this.logger.warn({ workflowId: workflow.id, missingSteps }, 'Workflow has steps that are not built')
      throw new StatusException(`"${workflow.name || workflow.id}" is not available yet. Some of its steps are not built.`, 409)
    }
    orgSetupProfileService.assertWorkflow(tenantId, workflow)
    if (!options.requestFlow) {
      workflowReadinessService.assertExecutable(tenantId, getWorkflowTypeForWorkflow(workflow))
    }

    // 2. Create Run Record. The run points at the executable row (a template alias such as
    // `field_execution_fept` is not a `workflows` row, and `workflow_runs.workflow_id` is a foreign key).
    const run = workflowRunRepository.createRun({
      workflowId: workflow.id,
      tenantId,
      status: 'pending',
      input,
      triggerType: options.triggerType || 'manual',
      triggerRef: options.triggerRef,
      // A run keeps the steps it started with, so changing a template never shifts a live job's checkpoints.
      actionsSnapshot: workflow.actions,
      totalSteps: workflow.actions.length,
    })

    // 3. If async, return immediately
    if (options.async) {
      // Start execution in background
      this.executeRunAsync(run.id, workflow, input, tenantId).catch((err) => {
        this.logger.error({ runId: run.id, error: err }, 'Async workflow execution failed')
      })
      return { runId: run.id, status: 'running' }
    }

    // 4. Execute synchronously
    return this.executeRun(run.id, workflow, input, tenantId)
  }

  /**
   * Resume a paused workflow run
   */
  public async resumeWorkflow(
    runId: string,
    resumeData?: any,
    actedByUserId?: string,
  ): Promise<WorkflowExecutionResult> {
    const run = workflowRunRepository.findRunById(runId)
    if (!run) {
      throw new Error(`Run not found: ${runId}`)
    }

    if (run.status !== 'paused') {
      throw new Error(`Cannot resume run with status: ${run.status}`)
    }

    // A job that handed control to another procedure waits for it before it can continue.
    const hold = workflowHandoffService.holdMessage(runId)
    if (hold) throw new Error(hold)
    if ((run.output as any)?.pauseReason === AWAIT_JOB_PRICE) {
      throw new Error('Set the price and how the client pays first.')
    }
    if (openFailedVisit(run.output as any)) {
      throw new Error('The last visit failed. The office re-books the job before work carries on.')
    }

    // Reject a bad checkpoint submission while the run is still paused (it must not fail the run).
    await FieldExecutionActions.prepareResume(runId, resumeData, actedByUserId)
    if (actedByUserId) {
      resumeData = { ...(resumeData && typeof resumeData === 'object' ? resumeData : {}), actedByUserId }
    }

    const storedWorkflow = workflowRepository.findById(run.workflowId)
    if (!storedWorkflow) {
      throw new Error(`Workflow not found: ${run.workflowId}`)
    }
    const workflow =
      Array.isArray(run.actionsSnapshot) && run.actionsSnapshot.length > 0
        ? { ...storedWorkflow, actions: run.actionsSnapshot }
        : storedWorkflow

    // Merge resume data into the top-level input so checkpoint actions (evidence
    // capture, acknowledgement, reassignment) can read the new fields directly from
    // context.input, and restore the state persisted when the run paused so
    // stage / assignment / evidence progress is not lost between checkpoints.
    const mergedInput = {
      ...(run.input || {}),
      ...(resumeData && typeof resumeData === 'object' ? resumeData : {}),
      _resumeData: resumeData,
    }
    const resumedState = (run.output && typeof run.output === 'object' ? run.output : {}) as Record<string, unknown>

    return this.executeRun(runId, workflow, mergedInput, run.tenantId, run.currentStep, resumedState)
  }

  /**
   * Run a failed run again from the step that failed, keeping the state it had reached.
   * Steps already done are not repeated.
   */
  public async retryFailedRun(runId: string, actedByUserId?: string): Promise<WorkflowExecutionResult> {
    const run = workflowRunRepository.findRunById(runId)
    if (!run) throw new Error(`Run not found: ${runId}`)
    if (run.status !== 'failed') throw new Error(`Only a failed job can be retried (status: ${run.status})`)

    const storedWorkflow = workflowRepository.findById(run.workflowId)
    if (!storedWorkflow) throw new Error(`Workflow not found: ${run.workflowId}`)
    orgSetupProfileService.assertWorkflow(run.tenantId, storedWorkflow)
    workflowReadinessService.assertExecutable(run.tenantId, getWorkflowTypeForWorkflow(storedWorkflow))
    const workflow =
      Array.isArray(run.actionsSnapshot) && run.actionsSnapshot.length > 0
        ? { ...storedWorkflow, actions: run.actionsSnapshot }
        : storedWorkflow

    const input = { ...(run.input || {}), ...(actedByUserId ? { actedByUserId } : {}) }
    const state = (run.output && typeof run.output === 'object' ? run.output : {}) as Record<string, unknown>
    workflowRunRepository.updateRun(runId, { status: 'running', error: null as any, completedAt: null as any })
    return this.executeRun(runId, workflow, input, run.tenantId, run.currentStep, state)
  }

  /** Reassign a paused field job. The checkpoint stays where it is. */
  /**
   * The organisation sorted out a worker's "not safe to start" hold. The hold is marked
   * resolved and the worker is told to redo the safety check; the check itself stays theirs.
   */
  public resolveSafetyHold(runId: string, holdId: string, note: string, actedByUserId?: string) {
    return FieldExecutionActions.resolveHold(runId, holdId, note, actedByUserId)
  }

  /** The worker (or the office, on their behalf) says the visit could not be finished. */
  public reportFailedVisit(runId: string, params: { reason: string; note?: string }, reportedBy?: string) {
    return FieldExecutionActions.reportFailedVisit(runId, params, reportedBy)
  }

  /**
   * Give a failed visit a new date, and optionally a van or another worker. A new worker gets
   * the job through the normal reassignment first, so their card and record move with it.
   */
  public async rebookFailedVisit(
    runId: string,
    visitId: string,
    params: { scheduledDate: string; assigneeUserId?: string; vanId?: string; note?: string },
    actedByUserId?: string,
  ) {
    const run = workflowRunRepository.findRunById(runId)
    if (!run) throw new StatusException('Run not found', 404)
    const state = (run.output && typeof run.output === 'object' ? run.output : {}) as Record<string, any>
    const visit = failedVisitsOf(state).find((item) => item.id === visitId)
    if (!visit) throw new StatusException('That failed visit is not on this job.', 404)
    const dateError = visit.status === 'open' ? rebookDateError(params.scheduledDate) : undefined
    if (dateError) throw new StatusException(dateError, 400)
    const current = String(state.assignment?.assigneeId || (run.input as any)?.assigneeId || '')
    const next = String(params.assigneeUserId || '').trim()
    const moving = visit.status === 'open' && Boolean(next) && next !== current
    if (moving) await this.reassignRun(runId, next, actedByUserId)
    return FieldExecutionActions.rebookFailedVisit(
      runId,
      visitId,
      { scheduledDate: params.scheduledDate, vanId: params.vanId, note: params.note, reassigned: moving },
      actedByUserId,
    )
  }

  public async reassignRun(
    runId: string,
    assigneeUserId: string | undefined,
    actedByUserId?: string,
  ): Promise<{
    assigneeId?: string
    workflowStage?: string
    pauseReason?: string
    assignmentRecord?: string
    unassigned?: boolean
    previousAssigneeId?: string
    /** True when the person already had the job: nothing moved. */
    unchanged?: boolean
  }> {
    const selectedAssigneeId = String(assigneeUserId || '').trim()
    if (!selectedAssigneeId) {
      const removed = FieldExecutionActions.unassignRun(runId, actedByUserId)
      if (removed.unchanged) return removed
      const { workflowVcOfferDispatcher } = await import('./workflow/WorkflowVcOfferDispatcher')
      const assignmentRecord = workflowVcOfferDispatcher.withdrawJobAssignmentRecord(
        runId,
        'the worker was removed from the job',
      )
      return { ...removed, assignmentRecord }
    }

    const before = workflowRunRepository.findRunById(runId)
    const previousAssigneeId =
      String((before?.output as any)?.assignment?.assigneeId || (before?.input as any)?.assigneeId || '').trim() || undefined
    // A booked job has nobody on it yet: choosing the worker runs the normal assign step,
    // which sends their job card and assignment record, and the job carries on from there.
    // A job whose worker was removed is moved below instead, so it keeps the step it was on.
    if (FieldExecutionActions.isAwaitingAssignment(runId)) {
      const assigned = await this.assignWaitingJob(runId, selectedAssigneeId, actedByUserId)
      await this.vanFollowsWorker(runId, before?.tenantId, selectedAssigneeId, previousAssigneeId)
      return assigned
    }
    const moved = FieldExecutionActions.reassignRun(runId, selectedAssigneeId, actedByUserId)
    if (!moved.unchanged) await this.vanFollowsWorker(runId, before?.tenantId, selectedAssigneeId, previousAssigneeId)
    // Choosing the person who already has the job still retries their record, so a transfer that
    // failed last time is finished now. When that too has nothing to do, say nothing changed.
    const { workflowVcOfferDispatcher } = await import('./workflow/WorkflowVcOfferDispatcher')
    try {
      const record = await workflowVcOfferDispatcher.transferJobAssignmentRecord(runId)
      const { unchanged: _sameWorker, ...result } = moved
      const unchanged = Boolean(_sameWorker) && record.outcome !== 'transferred'
      return { ...result, assignmentRecord: record.outcome, ...(unchanged ? { unchanged: true } : {}) }
    } catch (error) {
      this.logger.error({ err: error, runId, assigneeUserId }, 'Job reassigned but assignment record transfer failed')
      throw new StatusException(
        "The job was reassigned, but its assignment record could not be transferred. Retry the reassignment to deliver the current worker's record.",
        503,
      )
    }
  }

  /** The van the new worker drives goes on the job, unless the office chose another one. */
  private async vanFollowsWorker(runId: string, tenantId: string | undefined, assigneeUserId: string, previousAssigneeId?: string) {
    if (!tenantId) return
    try {
      const { operationsRegisterService } = await import('./OperationsRegisterService')
      operationsRegisterService.linkAssigneeVan(tenantId, runId, assigneeUserId, previousAssigneeId)
    } catch (error: any) {
      this.logger.warn({ runId, error: error?.message }, 'The worker was given the job but their van was not linked to it')
    }
  }

  private async assignWaitingJob(runId: string, assigneeUserId: string, actedByUserId?: string) {
    const run = workflowRunRepository.findRunById(runId)
    if (!run) throw new StatusException('Run not found', 404)
    const stored = workflowRepository.findById(run.workflowId)
    if (!stored) throw new StatusException('Workflow not found', 404)
    const workflow =
      Array.isArray(run.actionsSnapshot) && run.actionsSnapshot.length > 0
        ? { ...stored, actions: run.actionsSnapshot }
        : stored
    const prepared = FieldExecutionActions.prepareFirstAssignment(runId, assigneeUserId, actedByUserId)
    const result = await this.executeRun(
      runId,
      workflow,
      prepared.input,
      run.tenantId,
      prepared.assignStep,
      prepared.state,
    )
    const after = workflowRunRepository.findRunById(runId)
    const output = (after?.output || result.output || {}) as Record<string, any>
    if (result.status === 'failed') {
      // A step failed, so the person did not get the job the way the screen expects. Never answer as if
      // they did: the office would see nothing happen and keep clicking.
      const reason = String(result.error || 'the job could not be given out')
      if (!output.assignment?.assigneeId) {
        // The assign step itself failed. executeRun put the run back at that step but without its
        // wait and with the chosen person already on the input; give it back the state it had, so the
        // job stays on the list as waiting for someone to be chosen and can be given out again.
        workflowRunRepository.updateRun(runId, {
          status: 'paused',
          input: run.input,
          output: run.output,
          currentStep: prepared.assignStep,
        })
        throw new StatusException(`The job could not be given out: ${reason}`, 409)
      }
      throw new StatusException(
        `The job was given out but then stopped: ${reason}. It is under Needs attention on the Jobs list.`,
        409,
      )
    }
    return {
      assigneeId: prepared.assigneeId,
      workflowStage: output.workflowStage,
      pauseReason: output.pauseReason,
    }
  }

  public async retryClientBilling(
    runId: string,
    clientName: string,
    clientPhone: string,
    actedByUserId?: string,
  ): Promise<WorkflowExecutionResult> {
    const parent = workflowRunRepository.findRunById(runId)
    if (!parent) throw new StatusException('Run not found', 404)
    const name = clientName.trim()
    const phone = clientPhone.trim()
    if (!name || !/^\+?[1-9]\d{6,14}$/.test(phone))
      throw new StatusException('Enter a client name and valid international mobile', 400)
    const childId = parent.output?.startedWorkflows?.['tpl-payment-collection']?.runId
    const child = typeof childId === 'string' ? workflowRunRepository.findRunById(childId) : undefined
    if (!child || child.tenantId !== parent.tenantId || child.input?.parentRunId !== parent.id) {
      throw new StatusException('The original billing workflow is unavailable. Review the billing handoff.', 409)
    }
    if (child.output?.clientBill?.linkId || parent.output?.clientBill?.linkId) {
      throw new StatusException('Resend or renew the existing payment link instead of creating another debt.', 409)
    }
    if (!['completed', 'failed'].includes(child.status))
      throw new StatusException('Billing is already in progress', 409)
    const stored = workflowRepository.findById(child.workflowId)
    if (!stored || stored.tenantId !== parent.tenantId) throw new StatusException('Billing workflow not found', 404)
    const actions = child.actionsSnapshot?.length ? child.actionsSnapshot : stored.actions
    const step = actions.findIndex(
      (action) => action.action === 'client.request_payment' && action.config?.kind !== 'quote',
    )
    if (step < 0) throw new StatusException('The original workflow has no invoice billing step', 409)
    orgSetupProfileService.assertModule(parent.tenantId, 'collections')
    workflowReadinessService.assertExecutable(parent.tenantId, 'tpl-payment-collection')
    const contact = { clientName: name, payerName: name, payerPhone: phone, customerMsisdn: phone }
    workflowRunRepository.updateRun(parent.id, { input: { ...parent.input, ...contact } })
    const input = { ...child.input, ...contact, ...(actedByUserId ? { actedByUserId } : {}) }
    workflowRunRepository.updateRun(child.id, { input, status: 'running', error: '' })
    DatabaseManager.getDatabase()
      .prepare(
        `UPDATE workflow_handoff_links SET status = 'running', finished_at = NULL, result_json = NULL
          WHERE child_kind = 'run' AND child_id = ? AND parent_run_id = ?`,
      )
      .run(child.id, parent.id)
    return this.executeRun(child.id, { ...stored, actions }, input, parent.tenantId, step, { ...child.output })
  }

  /**
   * Set or change a field job's price and how the client pays, at any stage until the bill is
   * with the client. A job waiting for its price continues and bills the client; a job that
   * already passed (or closed past) the bill step starts its bill now; an earlier job keeps the
   * price for the bill step. "No charge" lets a waiting job finish without a bill.
   */
  public async setJobBilling(
    runId: string,
    terms: JobBillingTerms,
    actedByUserId?: string,
  ): Promise<{ runId: string; status: string; billing: 'saved' | 'billed' | 'no_charge'; output?: any }> {
    const run = workflowRunRepository.findRunById(runId)
    if (!run) throw new StatusException('Run not found', 404)
    const stored = workflowRepository.findById(run.workflowId)
    if (!stored) throw new StatusException('Workflow not found', 404)
    const actions = Array.isArray(run.actionsSnapshot) && run.actionsSnapshot.length > 0 ? run.actionsSnapshot : stored.actions
    const billStep = actions.findIndex(
      (action: any) => action?.action === 'workflow.start' && action.config?.workflow === CLIENT_BILL_KEY,
    )
    if (billStep < 0) throw new StatusException('This job has no client bill step.', 409)
    if (['cancelled', 'failed'].includes(run.status)) {
      throw new StatusException('This job is not running. Retry or reopen it first.', 409)
    }
    const output = (run.output && typeof run.output === 'object' ? { ...run.output } : {}) as Record<string, any>
    const childId = output.startedWorkflows?.[CLIENT_BILL_KEY]?.runId
    const child = typeof childId === 'string' ? workflowRunRepository.findRunById(childId) : undefined
    if (child?.output?.clientBill?.linkId || output.clientBill?.linkId) {
      throw new StatusException(
        'The bill is already with the client. Change or resend it from Money in instead.',
        409,
      )
    }

    const noCharge = terms.noCharge === true
    const amount = Number(terms.amount)
    if (!noCharge && !(Number.isFinite(amount) && amount > 0)) {
      throw new StatusException('Enter the price the client pays, or choose no charge.', 400)
    }
    const paymentTerms = ['instalment', 'recurring'].includes(String(terms.paymentTerms))
      ? String(terms.paymentTerms)
      : 'one_time'
    const instalments = Number(terms.instalments)
    if (!noCharge && paymentTerms !== 'one_time' && !(Number.isInteger(instalments) && instalments >= 2 && instalments <= 60)) {
      throw new StatusException('Choose between 2 and 60 payments.', 400)
    }
    const clientName = String(terms.clientName || '').trim()
    const clientPhone = String(terms.clientPhone || '').trim()
    if (clientPhone && !/^\+?[1-9]\d{6,14}$/.test(clientPhone)) {
      throw new StatusException('Enter a valid international mobile for the client.', 400)
    }
    const clientEmail = String(terms.clientEmail || '').trim().toLowerCase()
    if (clientEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clientEmail)) {
      throw new StatusException('Enter a valid email for the client.', 400)
    }
    const firstPaymentAmount = Number(terms.firstPaymentAmount)
    const billing: Record<string, unknown> = noCharge
      ? { amount: 0, noCharge: true }
      : {
          amount,
          currency: String(terms.currency || run.input?.currency || 'USD').trim().toUpperCase() || 'USD',
          noCharge: false,
          paymentTerms,
          ...(paymentTerms !== 'one_time'
            ? {
                instalments,
                paymentCadence: ['weekly', 'monthly', 'quarterly'].includes(String(terms.paymentCadence))
                  ? terms.paymentCadence
                  : 'monthly',
                firstDueDate: terms.firstDueDate || new Date().toISOString().slice(0, 10),
                ...(Number.isFinite(firstPaymentAmount) && firstPaymentAmount > 0 ? { firstPaymentAmount } : {}),
              }
            : { instalments: undefined, paymentCadence: undefined, firstDueDate: undefined, firstPaymentAmount: undefined }),
        }
    const input = {
      ...(run.input || {}),
      ...billing,
      ...(clientName ? { clientName, payerName: clientName } : {}),
      ...(clientPhone ? { customerMsisdn: clientPhone, payerPhone: clientPhone } : {}),
      ...(clientEmail ? { clientEmail, payerEmail: clientEmail } : {}),
      ...(actedByUserId ? { actedByUserId } : {}),
    }
    if (!noCharge && !clientReachable(input)) {
      throw new StatusException('Add the client mobile or email so the bill can reach them.', 400)
    }
    const at = new Date().toISOString()
    output.jobPrice = {
      ...(noCharge ? { noCharge: true } : { amount, currency: billing.currency, paymentTerms }),
      setBy: actedByUserId,
      setAt: at,
      history: [
        ...(Array.isArray(output.jobPrice?.history) ? output.jobPrice.history : []),
        { amount: noCharge ? 0 : amount, currency: billing.currency, paymentTerms, noCharge, by: actedByUserId, at },
      ],
    }
    FieldExecutionActions.closeStageCards(runId, priceCardSourceId(runId))

    // Waiting at the bill step: run that step again with the price on the job.
    if (run.status === 'paused' && output.pauseReason === AWAIT_JOB_PRICE) {
      delete output.pauseReason
      delete output.pauseRequestedAt
      workflowRunRepository.updateRun(runId, { input })
      const result = await this.executeRun(runId, { ...stored, actions }, input, run.tenantId, billStep, output)
      return { runId, status: result.status, billing: noCharge ? 'no_charge' : 'billed', output: result.output }
    }

    // A bill that was started but never reached the client (no phone, nothing to charge): price it again.
    if (child && !noCharge && ['completed', 'failed'].includes(child.status)) {
      // A finished job that is billed again is not settled until the client pays.
      if (run.status === 'completed' && output.reconciliation?.status !== 'awaiting_payment') {
        output.reconciliation = { ...(output.reconciliation || {}), status: 'awaiting_payment' }
      }
      workflowRunRepository.updateRun(runId, { input, output })
      const childStored = workflowRepository.findById(child.workflowId)
      if (!childStored || childStored.tenantId !== run.tenantId) throw new StatusException('Billing workflow not found', 404)
      const childActions = child.actionsSnapshot?.length ? child.actionsSnapshot : childStored.actions
      const childInput = {
        ...(child.input || {}),
        ...billing,
        payerName: input.clientName || child.input?.payerName,
        payerPhone: input.customerMsisdn || child.input?.payerPhone,
        ...(input.clientEmail ? { clientEmail: input.clientEmail, payerEmail: input.clientEmail } : {}),
        ...(actedByUserId ? { actedByUserId } : {}),
      }
      const childState = { ...(child.output || {}) } as Record<string, any>
      delete childState.finance
      delete childState.clientBill
      workflowRunRepository.updateRun(child.id, { input: childInput, status: 'running', error: '' })
      DatabaseManager.getDatabase()
        .prepare(
          `UPDATE workflow_handoff_links SET status = 'running', finished_at = NULL, result_json = NULL
            WHERE child_kind = 'run' AND child_id = ? AND parent_run_id = ?`,
        )
        .run(child.id, runId)
      await this.executeRun(child.id, { ...childStored, actions: childActions }, childInput, run.tenantId, 0, childState)
      return { runId, status: run.status, billing: 'billed', output: this.withCurrentBilling(workflowRunRepository.findRunById(runId)!).output }
    }

    const passedBillStep = run.status === 'completed' || Number(run.currentStep) > billStep
    if (noCharge || !passedBillStep || child) {
      workflowRunRepository.updateRun(runId, { input, output })
      return { runId, status: run.status, billing: noCharge ? 'no_charge' : 'saved', output }
    }

    // Already past the bill step with no bill (an unpriced booking that closed): bill now, and
    // the job is not settled until the client pays.
    const start = ActionRegistry.get('workflow.start')
    if (!start) throw new StatusException('Billing is not available on this server.', 500)
    const state = { ...output, startedWorkflows: { ...(output.startedWorkflows || {}) } }
    delete state.startedWorkflows[CLIENT_BILL_KEY]
    const context: WorkflowActionContext = { input, workflowId: run.workflowId, tenantId: run.tenantId, state, runId }
    await start(context, actions[billStep].config)
    const started = context.state.startedWorkflows?.[CLIENT_BILL_KEY]
    if (!started?.runId) {
      throw new StatusException(
        started?.status === 'blocked'
          ? 'Client billing is not set up yet. Finish Payments under Organisation settings.'
          : 'The client bill could not be started.',
        409,
      )
    }
    if (run.status === 'completed' && context.state.reconciliation?.status !== 'awaiting_payment') {
      context.state.reconciliation = { ...(context.state.reconciliation || {}), status: 'awaiting_payment' }
    }
    workflowRunRepository.updateRun(runId, { input, output: context.state })
    return { runId, status: run.status, billing: 'billed', output: context.state }
  }

  private withCurrentBilling(run: WorkflowRun): WorkflowRun {
    const snapshot = run.output?.startedWorkflows?.['tpl-payment-collection']
    // Only the child's status, error, parent and bill are used here: read those, not its whole output.
    const candidate = snapshot?.runId ? workflowRunRepository.findBillingChildRun(String(snapshot.runId)) : undefined
    const child =
      candidate?.tenantId === run.tenantId && candidate?.input?.parentRunId === run.id ? candidate : undefined
    const bill = child?.output?.clientBill || run.output?.clientBill
    let currentBill = bill
    if (bill?.linkId) {
      const link = DatabaseManager.getDatabase()
        .prepare(
          `SELECT status, metadata, shortlink_url AS url, shortlink_code AS code, paid_at AS paidAt FROM payment_links WHERE id = ? AND merchant_id = ?`,
        )
        .get(bill.linkId, run.tenantId) as
        | { status: string; metadata: string | null; url: string; code: string; paidAt?: string }
        | undefined
      if (link) {
        const metadata = link.metadata ? JSON.parse(link.metadata) : {}
        // A paid link whose job has not moved on yet: the outbox is retrying it.
        const settlement = metadata.settlement?.outboxId
          ? (DatabaseManager.getDatabase()
              .prepare(`SELECT status, attempts, error_message AS error FROM integration_outbox WHERE id = ?`)
              .get(metadata.settlement.outboxId) as { status: string; attempts: number; error: string | null } | undefined)
          : undefined
        currentBill = {
          ...bill,
          url: link.url,
          code: link.code,
          ...(metadata.notification
            ? {
                notification: metadata.notification,
                status: billDeliveryStatus(metadata.notification, bill.inboxItemId),
              }
            : {}),
          ...(link.status === 'paid' ? { status: 'paid', paidAt: link.paidAt } : {}),
          ...(settlement && settlement.status !== 'processed'
            ? {
                settlement: {
                  status: settlement.status,
                  attempts: settlement.attempts,
                  error: settlement.error || metadata.settlement.error,
                },
              }
            : {}),
        }
      }
    }
    if (!child && !currentBill) return run
    return {
      ...run,
      output: {
        ...run.output,
        ...(currentBill ? { clientBill: currentBill } : {}),
        ...(child
          ? {
              startedWorkflows: {
                ...run.output.startedWorkflows,
                'tpl-payment-collection': {
                  ...snapshot,
                  status: child.status,
                  ...(child.error ? { error: child.error } : {}),
                },
              },
            }
          : {}),
      },
    }
  }

  /**
   * Get run status and details
   */
  public async getRunStatus(
    runId: string,
    options: { run?: WorkflowRun; withStepState?: boolean } = {},
  ): Promise<WorkflowRun & { steps?: any[]; people: ReturnType<typeof teamNames> }> {
    const run = options.run?.id === runId ? options.run : workflowRunRepository.findRunById(runId)
    if (!run) {
      throw new Error(`Run not found: ${runId}`)
    }

    const steps = workflowRunRepository.listSteps(runId, { withState: options.withStepState })
    const current = this.withCurrentBilling(run)
    return { ...current, steps, people: teamNames(current.tenantId) }
  }

  /**
   * List workflow runs
   */
  public async listRuns(
    tenantId: string,
    workflowId?: string,
    status?: any,
    limit?: number,
    visible?: (run: WorkflowRun) => boolean,
  ) {
    const people = teamNames(tenantId)
    return workflowRunRepository
      .listRuns(tenantId, workflowId, status, limit)
      .filter((run) => !visible || visible(run))
      .map((run) => {
        const current = this.withCurrentBilling(run)
        const output = withoutListFiles(current.output)
        // The whole team on every row made a 50-job list several hundred KB: keep the people this job names.
        const named = JSON.stringify([current.input, output])
        return {
          ...current,
          output,
          actionsSnapshot: listActionsSnapshot(current.actionsSnapshot),
          people: people.filter((person) => named.includes(person.userId)),
        }
      })
  }

  /**
   * Internal: Execute workflow run with step tracking
   */
  private async executeRun(
    runId: string,
    workflow: WorkflowRecord,
    input: any,
    tenantId: string,
    startFromStep: number = 0,
    initialState: Record<string, unknown> = {},
  ): Promise<WorkflowExecutionResult> {
    // Update run to running
    workflowRunRepository.updateRun(runId, {
      status: 'running',
      startedAt: new Date(),
    })

    // Initialize Context
    const context: WorkflowActionContext = {
      input,
      workflowId: workflow.id,
      tenantId,
      state: { ...initialState },
      runId,
      // Helper to get provider config
      getProviderConfig: async (providerId: string) => {
        const config = providerRepository.findDefaultConfig(tenantId, providerId)
        if (!config) {
          throw new Error(`No config found for provider: ${providerId}`)
        }
        return config
      },
    }

    // The stage this resume completes (hand-offs become available after certain stages).
    const resumedPause = startFromStep > 0 ? String(initialState.pauseReason || '') : ''

    // Execute Actions
    for (let i = startFromStep; i < workflow.actions.length; i++) {
      const actionConfig = workflow.actions[i]
      const actionName = actionConfig.action
      const actionFn = ActionRegistry.get(actionName)

      if (!actionFn) {
        const error = `Unknown action: ${actionName}`
        workflowRunRepository.updateRun(runId, {
          status: 'failed',
          error,
          completedAt: new Date(),
        })
        await this.announceStoppedJob(runId)
        return { runId, status: 'failed', error }
      }

      // Create step record
      const step = workflowRunRepository.createStep({
        runId,
        stepIndex: i,
        actionName,
        config: actionConfig.config,
        inputState: { ...context.state },
      })

      // Update run current step
      workflowRunRepository.updateRun(runId, { currentStep: i })

      const stepStartTime = Date.now()

      try {
        // Mark step as running
        workflowRunRepository.updateStep(step.id, {
          status: 'running',
          startedAt: new Date(),
        })

        this.logger.debug({ action: actionName, step: i }, 'Running action')
        // Annotate context with current step identity so actions (e.g. CredentialActions)
        // can pass stageAction/workflowType to WorkflowVcOfferDispatcher.
        context.stageAction = actionName
        context.workflowType = (workflow as any).workflowType ?? workflow.category ?? workflow.id
        await actionFn(context, actionConfig.config)

        if (resumedPause && i === startFromStep) {
          const done = new Set<string>(
            Array.isArray(context.state.completedStages) ? (context.state.completedStages as string[]) : [],
          )
          done.add(resumedPause)
          context.state.completedStages = [...done]
        }

        // Mark step as completed
        workflowRunRepository.updateStep(step.id, {
          status: 'completed',
          outputState: { ...context.state },
          durationMs: Date.now() - stepStartTime,
          completedAt: new Date(),
        })
      } catch (error: any) {
        // Check if action requested pause (for async operations like webhooks)
        if (error.message === 'WORKFLOW_PAUSE') {
          workflowRunRepository.updateStep(step.id, {
            status: 'completed',
            outputState: { ...context.state },
            durationMs: Date.now() - stepStartTime,
            completedAt: new Date(),
          })
          workflowRunRepository.updateRun(runId, {
            status: 'paused',
            output: context.state,
            currentStep: i + 1, // Resume from next step
          })
          // Hand-offs the organization set to start by themselves at this stage.
          try {
            await workflowHandoffService.autoStartFor(runId)
          } catch (handoffError: any) {
            this.logger.warn({ runId, error: handoffError?.message }, 'Automatic hand-off check failed')
          }
          return { runId, status: 'running', output: context.state }
        }

        this.logger.error({ error, action: actionName }, 'Action failed')

        // Mark step as failed
        workflowRunRepository.updateStep(step.id, {
          status: 'failed',
          error: error.message,
          durationMs: Date.now() - stepStartTime,
          completedAt: new Date(),
        })

        // A rejected submission at a checkpoint (wrong photo phase, missing wallet proof, bad
        // payload) must not kill the job: put the run back where it was paused so the person
        // can fix their input and try again. Later steps failing still fail the run.
        if (startFromStep > 0 && i === startFromStep) {
          workflowRunRepository.updateRun(runId, {
            status: 'paused',
            error: error.message,
            output: initialState,
            currentStep: startFromStep,
          })
          return { runId, status: 'failed', error: error.message, output: initialState }
        }

        // Mark run as failed
        workflowRunRepository.updateRun(runId, {
          status: 'failed',
          error: error.message,
          output: context.state,
          completedAt: new Date(),
        })
        await this.notifyParentOfFinish(runId, 'failed', context.state)
        await this.announceStoppedJob(runId)

        return { runId, status: 'failed', error: error.message, output: context.state }
      }
    }

    // Mark run as completed
    workflowRunRepository.updateRun(runId, {
      status: 'completed',
      output: context.state,
      completedAt: new Date(),
    })

    this.logger.info({ workflowId: workflow.id, runId }, 'Workflow execution completed')
    await this.notifyParentOfFinish(runId, 'completed', context.state)
    return { runId, status: 'completed', output: context.state }
  }

  /** Stop a paused run for good (for example the client declined a quote) and release any job waiting on it. */
  public async cancelRun(runId: string, statePatch: Record<string, unknown> = {}): Promise<void> {
    const run = workflowRunRepository.findRunById(runId)
    if (!run || run.status !== 'paused') return
    const state = {
      ...((run.output && typeof run.output === 'object' ? run.output : {}) as Record<string, unknown>),
      ...statePatch,
    }
    delete state.pauseReason
    workflowRunRepository.updateRun(runId, { status: 'cancelled', output: state, completedAt: new Date() })
    await this.notifyParentOfFinish(runId, 'cancelled', state)
  }

  /**
   * A stopped job must not sit quietly: tell the office now (field jobs only; the hourly check
   * covers any run this misses). Never lets a notification problem change the run's result.
   */
  private async announceStoppedJob(runId: string): Promise<void> {
    try {
      const { jobAttentionService } = await import('./JobAttentionService')
      jobAttentionService.onRunFailed(runId)
    } catch (error: any) {
      this.logger.warn({ runId, error: error?.message }, 'The office was not told this job stopped')
    }
  }

  /** If this run was started as a hand-off from another job, hand control back. */
  private async notifyParentOfFinish(
    runId: string,
    status: 'completed' | 'failed' | 'cancelled',
    state: Record<string, unknown>,
  ) {
    try {
      await workflowHandoffService.onRunFinished(runId, status, state)
    } catch (error: any) {
      this.logger.warn({ runId, error: error?.message }, 'Parent job was not told the hand-off finished')
    }
  }

  /**
   * Internal: Execute run asynchronously
   */
  private async executeRunAsync(runId: string, workflow: WorkflowRecord, input: any, tenantId: string): Promise<void> {
    await this.executeRun(runId, workflow, input, tenantId)
  }

  /**
   * Static action: Trigger a sub-workflow
   */
  public static async triggerSubWorkflow(context: WorkflowActionContext, config: any = {}): Promise<void> {
    const { workflowId, inputMapping = {} } = config

    if (!workflowId) {
      context.state.subWorkflow = {
        status: 'skipped',
        reason: 'workflow.trigger config missing workflowId',
      }
      return
    }

    // Map input from parent context
    const subInput: any = {}
    for (const [key, path] of Object.entries(inputMapping)) {
      const pathParts = (path as string).split('.')
      let value: any = context
      for (const p of pathParts) {
        value = value?.[p]
      }
      subInput[key] = value
    }

    // Execute sub-workflow via a local instance to avoid use-before-define
    const result = await new WorkflowService().executeWorkflow(workflowId, subInput, context.tenantId, {
      triggerType: 'workflow',
      triggerRef: context.runId,
    })

    // Store result in parent state
    context.state.subWorkflow = {
      workflowId,
      runId: result.runId,
      status: result.status,
      output: result.output,
    }
  }

  public async listWorkflows(tenantId?: string, category?: string) {
    return workflowRepository.list(tenantId, category)
  }

  public async registerWorkflow(def: any) {
    workflowRepository.save(def)
  }

  public async deleteWorkflow(id: string): Promise<boolean> {
    return workflowRepository.deleteById(id)
  }

  public async getWorkflow(id: string): Promise<WorkflowRecord | undefined> {
    return workflowRepository.findById(id)
  }
}

/** What the office sets for a field job's client bill. Same fields as the new-job form. */
export interface JobBillingTerms {
  amount?: number
  currency?: string
  paymentTerms?: 'one_time' | 'instalment' | 'recurring'
  instalments?: number
  paymentCadence?: 'weekly' | 'monthly' | 'quarterly'
  firstDueDate?: string
  firstPaymentAmount?: number
  noCharge?: boolean
  clientName?: string
  clientPhone?: string
  clientEmail?: string
}

/** Names already stored on the organisation, so a job screen can say who did a step without a second directory call. */
/**
 * The template copy kept on each run was 85% of a job list (about 12 KB a row). A list row keeps
 * only what the screens read from it: the steps that name a transaction type (`isSchoolFeeRun`).
 * The job read on its own carries the whole copy.
 */
function listActionsSnapshot(snapshot: unknown): any[] | undefined {
  if (!Array.isArray(snapshot)) return undefined
  return snapshot
    .filter((step: any) => step?.config?.transactionType)
    .map((step: any) => ({ action: step.action, config: { transactionType: step.config.transactionType } }))
}

function teamNames(orgTenantId: string): Array<{ userId: string; role?: string; displayName?: string; phone?: string }> {
  try {
    return new OrganizationService(undefined as any).listOrgMembers(orgTenantId).map((member) => ({
      userId: member.userId,
      role: member.role,
      displayName: member.displayName,
      phone: member.phone,
    }))
  } catch {
    return []
  }
}

export const workflowService = new WorkflowService()

// Register workflow.trigger action after class is defined
ActionRegistry.register('workflow.trigger', WorkflowService.triggerSubWorkflow)

// workflow.start: readiness-gated hand-off to another template (org setup model).
ActionRegistry.register(
  'workflow.start',
  createWorkflowStartAction(
    () => (workflowId, input, tenantId, options) =>
      workflowService.executeWorkflow(workflowId, input, tenantId, options),
  ),
)
