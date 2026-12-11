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

export interface RunningJobSource {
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
    const stages = computeStages(effectiveStage, src.output, src.input)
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
