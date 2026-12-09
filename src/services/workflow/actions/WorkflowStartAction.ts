/**
 * `workflow.start` — start another workflow from a stage of the current one.
 *
 * This is how a field job hands off to payment collection, a material request
 * opens supplier procurement, or an approval kicks off fulfilment. It is gated on
 * the TARGET template's organizational readiness: if the target organization has
 * not configured what that workflow needs, the parent records the missing setup,
 * opens a setup task on its request (when one exists) and pauses with a reason,
 * instead of failing or silently skipping.
 *
 * Config:
 *   workflow            template id, workflow type or alias to start (or `input.<path>` / `state.<path>`)
 *   targetOrgTenantId   optional; defaults to the current tenant (or `input.<path>`)
 *   inputMapping        { childInputKey: 'input.x' | 'state.y.z' | literal }
 *   forwardInput        when true, the parent input is copied into the child input first (default true)
 *   onNotReady          'pause' (default) | 'skip' | 'fail'
 *   async               start the child asynchronously (default true)
 *   key                 idempotency key inside the parent state (defaults to the workflow ref)
 *   when                platform condition (see HandoffConditions); the child is not started
 *                       when it does not apply, e.g. `has_customer_charge`
 *   waitForCompletion   when true, the parent pauses (`await_handoff:<key>`) and continues by
 *                       itself when the child run finishes; the child's summary arrives as
 *                       `input.handoffResult` (see WorkflowHandoffService)
 */

import type { WorkflowExecutionResult } from '../../WorkflowService'
import type { WorkflowActionContext } from '../ActionRegistry'

import { randomUUID } from 'crypto'

import { DatabaseManager } from '../../../persistence/DatabaseManager'
import { workflowRunRepository } from '../../../persistence/WorkflowRunRepository'
import { rootLogger } from '../../../utils/pinoLogger'
import { platformRequestService } from '../../PlatformRequestService'
import { workflowReadinessService } from '../../WorkflowReadinessService'
import { collectHandoffFacts, handoffConditionLabel, handoffConditionMet, type HandoffConditionId } from '../HandoffConditions'
import { AWAIT_JOB_PRICE, CLIENT_BILL_KEY, needsJobBillingDetails, notifyJobNeedsPrice } from '../jobPrice'
import { ensureExecutableWorkflow } from '../materialize'

const logger = rootLogger.child({ module: 'WorkflowStartAction' })

type Executor = (
  workflowId: string,
  input: any,
  tenantId: string,
  options: { triggerType: 'workflow'; triggerRef?: string; async?: boolean },
) => Promise<WorkflowExecutionResult>

function resolveValue(context: WorkflowActionContext, ref: unknown): unknown {
  if (typeof ref !== 'string') return ref
  if (ref.startsWith('input.') || ref.startsWith('state.')) {
    const [root, ...rest] = ref.split('.')
    let value: any = root === 'input' ? context.input : context.state
    for (const part of rest) {
      value = value?.[part]
    }
    return value
  }
  return ref
}

function invoiceUnderMoneyIn(context: WorkflowActionContext): string | undefined {
  const inState = context.state?.clientInvoice
  if (inState?.moneyIn?.added && inState.number) return String(inState.number)
  const row = DatabaseManager.getDatabase()
    .prepare(
      `SELECT json_extract(metadata, '$.externalInvoiceRef') AS ref FROM financial_obligations
        WHERE tenant_id = ? AND direction = 'receivable' AND source_type = 'job_bill' AND source_id = ?
          AND status != 'cancelled' AND json_extract(metadata, '$.recordedOnJob') = 1
        LIMIT 1`,
    )
    .get(context.tenantId, context.runId) as { ref?: string } | undefined
  return row?.ref ? String(row.ref) : undefined
}

export function createWorkflowStartAction(getExecutor: () => Executor) {
  return async function workflowStart(context: WorkflowActionContext, config: any = {}): Promise<void> {
    const workflowRef = String(
      resolveValue(context, config.workflow || config.workflowType || config.templateId) || '',
    ).trim()
    if (!workflowRef) {
      context.state.startedWorkflows = {
        ...(context.state.startedWorkflows || {}),
        _invalid: { status: 'skipped', reason: 'workflow.start config missing workflow reference' },
      }
      logger.warn({ runId: context.runId }, 'workflow.start: no workflow reference configured; skipping')
      return
    }

    const key = String(config.key || workflowRef)
    const targetOrgTenantId = String(resolveValue(context, config.targetOrgTenantId) || context.tenantId)
    const onNotReady: 'pause' | 'skip' | 'fail' = config.onNotReady || 'pause'

    context.state.startedWorkflows = context.state.startedWorkflows || {}

    // The office already put the job's outside invoice under Money in (client billing): no second amount owed.
    if (key === CLIENT_BILL_KEY && !context.state.startedWorkflows[key]?.runId) {
      const kept = invoiceUnderMoneyIn(context)
      if (kept) {
        context.state.startedWorkflows[key] = { workflow: workflowRef, status: 'not_needed', reason: `Invoice ${kept} is already under Money in` }
        return
      }
    }

    // `when`: only start the next procedure when this job actually needs it.
    if (config.when) {
      const facts = collectHandoffFacts({ amount: context.input?.amount, context: { ...(context.input || {}), ...(context.state || {}) } })
      if (!handoffConditionMet(config.when as HandoffConditionId, facts)) {
        // Missing billing details are an unfinished step, never a reason to skip invoicing.
        if (key === CLIENT_BILL_KEY && needsJobBillingDetails(context.input)) {
          context.state.startedWorkflows[key] = { workflow: workflowRef, status: 'awaiting_price' }
          context.state.pauseReason = AWAIT_JOB_PRICE
          context.state.pauseRequestedAt = new Date().toISOString()
          context.state.reconciliation = { status: 'awaiting_billing', mode: 'automatic', reconciledAt: null }
          notifyJobNeedsPrice(context)
          throw new Error('WORKFLOW_PAUSE')
        }
        context.state.startedWorkflows[key] = { workflow: workflowRef, status: 'not_needed', reason: handoffConditionLabel(config.when) }
        return
      }
    }

    const previous = context.state.startedWorkflows[key]
    if (previous?.runId) {
      logger.debug(
        { runId: context.runId, key, childRunId: previous.runId },
        'workflow.start: idempotent, child already started',
      )
      return
    }

    // Readiness gate on the target organization + template.
    const report = workflowReadinessService.evaluateTemplate(targetOrgTenantId, workflowRef)
    if (!report.ready) {
      const missing = report.blocking.map((item) => ({
        key: item.key,
        title: item.title,
        reason: item.reason,
        actionPath: item.actionPath,
        requiredFor: [report.workflowType],
      }))

      context.state.startedWorkflows[key] = {
        workflow: workflowRef,
        targetOrgTenantId,
        status: 'blocked',
        missing: missing.map((item) => item.key),
      }

      const requestId = context.input?.requestId
      if (requestId) {
        try {
          platformRequestService.openSetupTask(String(requestId), targetOrgTenantId, missing)
        } catch (error) {
          logger.warn({ error, requestId }, 'workflow.start: failed to open setup task')
        }
      }

      logger.warn(
        { runId: context.runId, workflowRef, targetOrgTenantId, missing: missing.map((item) => item.key), onNotReady },
        'workflow.start: target workflow prerequisites missing',
      )

      if (onNotReady === 'fail') {
        throw new Error(
          `Cannot start workflow ${report.workflowType}: missing setup ${missing.map((item) => item.title).join(', ')}`,
        )
      }
      if (onNotReady === 'pause') {
        context.state.pauseReason = `await_setup:${report.workflowType}`
        context.state.pauseRequestedAt = new Date().toISOString()
        throw new Error('WORKFLOW_PAUSE')
      }
      return
    }

    const workflow = ensureExecutableWorkflow(targetOrgTenantId, workflowRef)
    if (!workflow) {
      context.state.startedWorkflows[key] = {
        workflow: workflowRef,
        targetOrgTenantId,
        status: 'skipped',
        reason: 'target workflow not found',
      }
      logger.warn({ runId: context.runId, workflowRef, targetOrgTenantId }, 'workflow.start: target workflow not found')
      if (onNotReady === 'fail') {
        throw new Error(`Cannot start workflow ${workflowRef}: not found for organization ${targetOrgTenantId}`)
      }
      return
    }

    const childInput: Record<string, unknown> = config.forwardInput === false ? {} : { ...(context.input || {}) }
    for (const [childKey, ref] of Object.entries(config.inputMapping || {})) {
      childInput[childKey] = resolveValue(context, ref)
    }
    childInput.parentRunId = context.runId
    childInput.parentWorkflowId = context.workflowId

    const result = await getExecutor()(workflow.id, childInput, targetOrgTenantId, {
      triggerType: 'workflow',
      triggerRef: context.runId,
      async: config.async !== false,
    })

    context.state.startedWorkflows[key] = {
      workflow: workflowRef,
      workflowId: workflow.id,
      targetOrgTenantId,
      runId: result.runId,
      status: result.status,
      startedAt: new Date().toISOString(),
    }

    logger.info(
      { runId: context.runId, childRunId: result.runId, workflowId: workflow.id, targetOrgTenantId },
      'workflow.start: child workflow started',
    )

    // Every child is linked to the parent so it shows under the job's related work. Only
    // waitForCompletion holds the parent: it pauses here and continues when the child ends.
    const holdParent = config.waitForCompletion === true && result.status === 'running'
    if (result.runId && context.runId) {
      const childStatus = String(workflowRunRepository.findRunById(result.runId)?.status || result.status)
      const linkStatus = ['completed', 'failed', 'cancelled'].includes(childStatus) ? childStatus : 'running'
      DatabaseManager.getDatabase()
        .prepare(
          `INSERT OR IGNORE INTO workflow_handoff_links
             (id, org_tenant_id, parent_run_id, handoff_key, child_kind, child_id, hold_parent, status)
           VALUES (?, ?, ?, ?, 'run', ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          context.tenantId,
          context.runId,
          key,
          result.runId,
          holdParent ? 1 : 0,
          holdParent ? 'running' : linkStatus,
        )
    }
    if (holdParent) {
      context.state.pauseReason = `await_handoff:${key}`
      context.state.pauseRequestedAt = new Date().toISOString()
      throw new Error('WORKFLOW_PAUSE')
    }
  }
}
