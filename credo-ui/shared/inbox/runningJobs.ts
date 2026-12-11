/**
 * Running field jobs summary for the pinned Inbox strip (shared between phone and portal).
 *
 * Keeps active jobs and every stage of their lifecycle visible at the top of Inbox so
 * workers and supervisors never lose a running job inside receipts, updates, or requests.
 */

export interface RunningJobStage {
  key: string
  label: string
  status: 'done' | 'active' | 'pending' | 'skipped' | 'held'
}

/** Where a job's two cards are: accepted by the worker, waiting in their inbox, or turned down. */
export interface RunningJobRecords {
  assignment?: { state: 'accepted' | 'waiting' | 'declined' }
  completion?: { state: 'accepted' | 'waiting' | 'declined' }
}

export interface RunningJobSource {
  /** The job's cards, when known. Adds "accepted" steps to the stepper. */
  records?: RunningJobRecords
  runId: string
  title: string
  subtitle?: string
  status?: string
  workflowStage?: string
  pauseReason?: string
  output?: any
  input?: any
  needsYou?: boolean
  actionLabel?: string
  updatedAt?: string
  orgTenantId?: string
  itemId?: string
}

export interface RunningJobCard {
  runId: string
  title: string
  subtitle?: string
  currentStageKey: string
  currentStageLabel: string
  stages: RunningJobStage[]
  needsYou: boolean
  actionLabel: string
  /** Where the job is, as written on it. Gives the worker Directions. */
  location?: string
  updatedAt?: string
  orgTenantId?: string
  itemId?: string
}

export const ASSIGNMENT_CARD_STAGE = 'ASSIGNMENT_ACCEPTED'
export const COMPLETION_CARD_STAGE = 'COMPLETION_ACCEPTED'

/**
 * Adds the two steps the worker does in their inbox to a job's stepper: accepting the job assignment card
 * (after "Assigned") and accepting the job completion card (after the close). They run beside the work, so
 * a card still waiting never becomes the current step; it shows as held until it is accepted.
 */
export function withCardStages(stages: RunningJobStage[], records?: RunningJobRecords): RunningJobStage[] {
  if (!records?.assignment && !records?.completion) return stages
  const out: RunningJobStage[] = []
  const reached = (key: string) => stages.find((stage) => stage.key === key)?.status === 'done'
  const statusFor = (state?: string): RunningJobStage['status'] =>
    state === 'accepted' ? 'done' : state === 'waiting' ? 'held' : state === 'declined' ? 'skipped' : 'pending'
  for (const stage of stages) {
    out.push(stage)
    if (stage.key === 'ASSIGNED' && records.assignment) {
      out.push({
        key: ASSIGNMENT_CARD_STAGE,
        label: records.assignment.state === 'waiting' ? 'Job assignment card: waiting to be accepted' : 'Job assignment card accepted',
        status: reached('ASSIGNED') ? statusFor(records.assignment.state) : 'pending',
      })
    }
    if (stage.key === 'ACKNOWLEDGED' && records.completion) {
      out.push({
        key: COMPLETION_CARD_STAGE,
        label: records.completion.state === 'waiting' ? 'Job completion card: waiting to be accepted' : 'Job completion card accepted',
        status: reached('ACKNOWLEDGED') ? statusFor(records.completion.state) : 'pending',
      })
    }
  }
  return out
}

const FINISHED_STATUSES = new Set(['completed', 'cancelled', 'canceled', 'failed', 'archived'])
const FINISHED_STAGES = new Set(['RECONCILED', 'COMPLETED', 'CANCELLED', 'CANCELED', 'CLOSED'])

const PAUSE_TO_STAGE: Record<string, string> = {
  await_arrival: 'ARRIVAL',
  await_site_inspection: 'BEFORE_EVIDENCE',
  await_risk_assessment: 'BEFORE_EVIDENCE',
  await_safety_check: 'BEFORE_EVIDENCE',
  await_evidence_before: 'BEFORE_EVIDENCE',
  await_before_evidence: 'BEFORE_EVIDENCE',
  await_on_site_check: 'BEFORE_EVIDENCE',
  await_worker_start: 'IN_PROGRESS',
  await_receipt: 'RECEIPTS',
  await_evidence_receipt: 'RECEIPTS',
  await_receipt_evidence: 'RECEIPTS',
  // The concealed-work photo is taken during the job, before the work is covered up: it belongs to
  // "Job started", not to "After photos".
  await_evidence_concealed: 'IN_PROGRESS',
  await_evidence_after: 'EVIDENCE_CAPTURED',
  await_after_evidence: 'EVIDENCE_CAPTURED',
  await_evidence: 'EVIDENCE_CAPTURED',
  await_completion_review: 'COMPLETION_REVIEW',
  await_attendance_report: 'ATTENDANCE_REPORT',
  await_acknowledgement: 'ACKNOWLEDGED',
  await_client_invoice: 'CLIENT_INVOICE',
  await_payment: 'PAYMENT_TRIGGERED',
}

/** Maps a run's pauseReason onto the exact FEPT stage key so the stepper highlights the current step. */
export function stageKeyFromPauseReason(pauseReason?: string, fallbackStage?: string): string {
  const pause = String(pauseReason || '').trim().toLowerCase()
  if (pause && PAUSE_TO_STAGE[pause]) return PAUSE_TO_STAGE[pause]
  const stage = String(fallbackStage || '').trim().toUpperCase()
  return stage || 'ASSIGNED'
}

export function isRunningJobStatus(status?: string, stage?: string): boolean {
  const s = String(status || '').trim().toLowerCase()
  if (FINISHED_STATUSES.has(s)) return false
  const st = String(stage || '').trim().toUpperCase()
  if (FINISHED_STAGES.has(st)) return false
  return true
}

function parseTime(value?: string): number {
  if (!value) return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Merges active job items and live workflow run summaries by `runId`, computes each job's
 * full stage list via `computeStages` (`feptStages`), and sorts `needsYou` first then newest.
 */
export function buildRunningJobCards(
  sources: RunningJobSource[],
  computeStages: (stage?: string, output?: any, input?: any) => RunningJobStage[],
): RunningJobCard[] {
  const byRun = new Map<string, RunningJobSource>()
  for (const src of sources) {
    const runId = String(src.runId || '').trim()
    if (!runId) continue
    const existing = byRun.get(runId)
    if (!existing) {
      byRun.set(runId, { ...src, runId })
      continue
    }
    byRun.set(runId, {
      ...existing,
      title: existing.title || src.title,
      subtitle: existing.subtitle || src.subtitle,
      status: src.status || existing.status,
      workflowStage: src.workflowStage || existing.workflowStage,
      pauseReason: src.pauseReason || existing.pauseReason,
      output: existing.output || src.output,
      input: existing.input || src.input,
      records: existing.records || src.records,
      needsYou: Boolean(existing.needsYou || src.needsYou),
      actionLabel: existing.needsYou ? existing.actionLabel || src.actionLabel : src.actionLabel || existing.actionLabel,
      updatedAt: parseTime(src.updatedAt) > parseTime(existing.updatedAt) ? src.updatedAt : existing.updatedAt,
      orgTenantId: existing.orgTenantId || src.orgTenantId,
      itemId: existing.itemId || src.itemId,
    })
  }

  const cards: RunningJobCard[] = []
  for (const src of byRun.values()) {
    const effectiveStage = stageKeyFromPauseReason(src.pauseReason, src.workflowStage)
    if (!isRunningJobStatus(src.status, src.workflowStage)) continue
    const stages = withCardStages(computeStages(effectiveStage, src.output, src.input), src.records)
    if (!stages.length) continue
    const activeStage = stages.find((s) => s.status === 'active') || stages[stages.length - 1]
    cards.push({
      runId: src.runId,
      title: src.title || 'Field job',
      subtitle: src.subtitle,
      currentStageKey: activeStage.key,
      currentStageLabel: activeStage.label,
      stages,
      needsYou: Boolean(src.needsYou),
      actionLabel: src.actionLabel || (src.needsYou ? 'Continue' : 'Open job'),
      location:
        String(src.input?.location || src.output?.workflowInput?.location || '').trim().slice(0, 300) || undefined,
      updatedAt: src.updatedAt,
      orgTenantId: src.orgTenantId,
      itemId: src.itemId,
    })
  }

  cards.sort((a, b) => {
    if (a.needsYou !== b.needsYou) return a.needsYou ? -1 : 1
    return parseTime(b.updatedAt) - parseTime(a.updatedAt)
  })
  return cards
}
