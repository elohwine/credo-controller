/**
 * Where a field job stands, from its run status and state. One answer for the job board,
 * the store file, the attendant file and the schedule check.
 */
import { failedVisitsOf, openFailedVisit } from './failedVisit'
import { invoiceKeptLine, jobClientInvoiceOf, pausedOutsideInvoiceLabel } from './jobClientInvoice'

export type FieldJobCategory =
  | 'pending'
  | 'assigned'
  | 'active'
  | 'arrived'
  | 'on_hold'
  | 'failed'
  | 'completed'
  | 'reconciled'
  | 'cancelled'

/** The words the Jobs board, the export and the reports use for each category. */
export const FIELD_JOB_CATEGORY_LABELS: Record<FieldJobCategory, string> = {
  pending: 'Pending / unassigned',
  assigned: 'Assigned',
  active: 'In progress',
  arrived: 'Arrived',
  on_hold: 'On hold',
  failed: 'Needs attention',
  completed: 'Completed',
  reconciled: 'Closed',
  cancelled: 'Cancelled',
}

export interface FieldJobRunLike {
  status?: string
  input?: any
  output?: any
}

/** True when the office archived this job to clear the working board. Never deletes the record. */
export function fieldJobArchived(job: FieldJobRunLike): boolean {
  return Boolean(job?.output?.archivedAt)
}

/** The ordinary Jobs list is open work. Cancelled and archived jobs are shown only when that filter is chosen. */
export function fieldJobOnWorkingList(job: FieldJobRunLike): boolean {
  return fieldJobCategory(job) !== 'cancelled' && !fieldJobArchived(job)
}

/** Finished work: completed or closed (reconciled). Home "Done" and Team workload Completed use this. */
export function fieldJobIsDone(job: FieldJobRunLike): boolean {
  const category = fieldJobCategory(job)
  return category === 'completed' || category === 'reconciled'
}

/**
 * Status query values that mean "show finished work" (`done` from Home; `completed` kept for old links
 * and the board tile that used to say Completed).
 */
export function fieldJobStatusIsDoneFilter(status: string | null | undefined): boolean {
  return status === 'done' || status === 'completed'
}

/** UTC calendar day the job finished (`YYYY-MM-DD`), or '' when unknown. */
export function fieldJobFinishedDay(
  job: FieldJobRunLike & { completedAt?: unknown; completed_at?: unknown },
): string {
  const raw = job.completedAt ?? job.completed_at
  if (raw == null || raw === '') return ''
  if (typeof raw === 'string') {
    const isoDay = raw.slice(0, 10)
    if (/^\d{4}-\d{2}-\d{2}$/.test(isoDay)) return isoDay
    const parsed = new Date(raw)
    return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 10)
  }
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) return raw.toISOString().slice(0, 10)
  const parsed = new Date(raw as string | number)
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 10)
}

export const OPEN_FIELD_JOB_CATEGORIES: ReadonlySet<FieldJobCategory> = new Set([
  'pending',
  'assigned',
  'active',
  'arrived',
  'on_hold',
])

export function fieldJobInput(job: FieldJobRunLike): Record<string, any> {
  return job.output?.workflowInput || job.input || {}
}

export type FieldJobPriority = 'urgent' | 'out_of_hours' | 'normal'

/** Normalize current job priority and values imported from MyMobileWorkers. */
export function fieldJobPriority(job: FieldJobRunLike): FieldJobPriority | undefined {
  const input = fieldJobInput(job)
  const value = String(input.priority || input.importedDetails?.priority || '')
    .trim()
    .toLowerCase()
  if (!value) return undefined
  if (/\b(out[_\s-]?of[_\s-]?hours|ooh)\b/.test(value)) return 'out_of_hours'
  if (/\b(urgent|emergency|high|p1)\b/.test(value)) return 'urgent'
  if (/\b(normal|standard|routine|low|medium)\b/.test(value)) return 'normal'
  return undefined
}

export function fieldJobAssigneeId(job: FieldJobRunLike): string {
  const state = job.output || {}
  const input = fieldJobInput(job)
  return String(state.assignment?.assigneeId || state.assigneeId || input.assigneeId || '').trim()
}

function holdIsLive(status: unknown): boolean {
  return status === 'open' || status === 'resolved'
}

function hasCurrentArrival(state: Record<string, any>): boolean {
  const checkpoint = state.checkpoints?.arrival
  const before = [state.evidenceBefore, state.evidence?.before].filter((evidence) => evidence?.evidenceHash)
  const arrivalTimes = [
    checkpoint?.status === 'completed' ? checkpoint.completedAt : undefined,
    ...before.map((evidence) => evidence.capturedAt),
  ]
  const arrived = checkpoint?.status === 'completed' || before.length > 0
  const finished = Boolean(state.evidenceAfter?.evidenceHash || state.evidence?.after?.evidenceHash)
  if (!arrived || finished) return false

  const rebookings = failedVisitsOf(state).filter((visit) => visit.status === 'rebooked')
  if (!rebookings.length) return true
  const rebookedAt = rebookings.map((visit) => Date.parse(visit.rebookedAt || ''))
  if (rebookedAt.some((time) => !Number.isFinite(time))) return false
  const latestRebooking = Math.max(...rebookedAt)
  return arrivalTimes.some((time) => typeof time === 'string' && Date.parse(time) > latestRebooking)
}

export function fieldJobCategory(job: FieldJobRunLike): FieldJobCategory {
  const state = job.output || {}
  const status = String(job.status || '').toLowerCase()
  const stage = String(state.workflowStage || state.stage || '').toUpperCase()
  const pauseReason = String(state.pauseReason || '').toLowerCase()

  if (status === 'failed' || stage === 'DISPUTED') return 'failed'
  if (status === 'cancelled' || ['CANCELLED', 'REVOKED'].includes(stage)) return 'cancelled'
  if (stage === 'RECONCILED') return 'reconciled'
  if (status === 'completed' || ['ACKNOWLEDGED', 'PAYMENT_TRIGGERED', 'RECEIPT_ISSUED', 'COMPLETED'].includes(stage))
    return 'completed'
  if (openFailedVisit(state)) return 'failed'
  if (
    pauseReason.startsWith('await_handoff:') ||
    (Array.isArray(state.checkpointBlocks) &&
      state.checkpointBlocks.some((hold: any) => hold?.checkpoint === 'risk_assessment' && holdIsLive(hold?.status)))
  )
    return 'on_hold'
  if (!fieldJobAssigneeId(job)) return 'pending'
  if (['running', 'paused'].includes(status) && hasCurrentArrival(state)) return 'arrived'
  if (stage === 'ASSIGNED') return 'assigned'
  if (
    ['running', 'paused'].includes(status) ||
    ['IN_PROGRESS', 'EVIDENCE_CAPTURED'].includes(stage)
  ) {
    return 'active'
  }
  return 'pending'
}

/**
 * What a paused field job is waiting for, in a few words (keyed by the run's pauseReason).
 * The job board, the job drawer and the phone lists all read this one map.
 */
export const FIELD_JOB_WAITING_LABEL: Record<string, string> = {
  // One on-site check: the site check, the safety check and the before photos.
  await_site_inspection: 'On-site check',
  await_risk_assessment: 'On-site check',
  await_assignment: 'Someone to be chosen for the job',
  await_worker_start: 'Worker to start',
  await_arrival: 'Worker arrival',
  await_evidence_before: 'On-site check',
  await_evidence_concealed: 'Photo the hidden work',
  await_evidence_after: 'After photos',
  await_evidence_receipt: 'Receipts for materials',
  await_completion_review: 'Worker to close the job',
  await_attendance_report: 'Completion email (attendance report)',
  await_acknowledgement: 'Worker to close the job',
  await_job_price: 'The price for the client',
  await_payout_release: 'Worker payout',
}

/**
 * The step an open job is on, in plain words, for the Step column and the line under the status
 * badge ("In progress" says where the job is in the list; this says what it is doing). Nothing for a
 * job nobody has been given, one that needs attention, or one that is finished: their badge says it all.
 */
export function fieldJobStep(job: FieldJobRunLike): string | undefined {
  const category = fieldJobCategory(job)
  if (category === 'pending' || !OPEN_FIELD_JOB_CATEGORIES.has(category)) return undefined
  const state = job.output || {}
  const status = String(job.status || '').toLowerCase()
  const stage = String(state.workflowStage || state.stage || '').toUpperCase()
  const pause = String(state.pauseReason || '').toLowerCase()
  const outside = status === 'paused' ? pausedOutsideInvoiceLabel(pause) : undefined
  if (outside) {
    const invoice = jobClientInvoiceOf(state)
    return invoice ? invoiceKeptLine(invoice.provider, invoice.number) : outside
  }
  if (status === 'paused' && FIELD_JOB_WAITING_LABEL[pause]) return `Waiting: ${FIELD_JOB_WAITING_LABEL[pause]}`
  if (
    category === 'on_hold' &&
    Array.isArray(state.checkpointBlocks) &&
    state.checkpointBlocks.some((hold: any) => hold?.checkpoint === 'risk_assessment' && holdIsLive(hold?.status))
  ) {
    return 'Waiting: Worker safety check'
  }
  // Running between two waits: say how far the work has got.
  if (state.evidenceAfter?.evidenceHash || state.evidence?.after?.evidenceHash) return 'After photos taken'
  if (state.evidenceBefore?.evidenceHash || state.evidence?.before?.evidenceHash) return 'Work in progress'
  if (state.checkpoints?.arrival?.status === 'completed') return 'On site'
  if (stage === 'IN_PROGRESS') return 'Job started'
  if (stage === 'ASSIGNED') return `Waiting: ${FIELD_JOB_WAITING_LABEL.await_worker_start}`
  return undefined
}

const FIELD_JOB_STAGES = new Set([
  'ASSIGNED',
  'IN_PROGRESS',
  'EVIDENCE_CAPTURED',
  'ACKNOWLEDGED',
  'PAYMENT_TRIGGERED',
  'RECEIPT_ISSUED',
  'RECONCILED',
  'COMPLETED',
  'DISPUTED',
  'CANCELLED',
  'REVOKED',
])

/** A workflow run the Jobs board lists: a field job, whether booked here, imported or taken from email. */
export function isFieldJobRun(job: FieldJobRunLike & { workflowId?: string; workflow_id?: string }): boolean {
  const workflowId = String(job.workflowId || job.workflow_id || '').toLowerCase()
  const state = job.output || {}
  const stage = String(state.workflowStage || state.stage || '').toUpperCase()
  return workflowId.includes('field') || workflowId.includes('fept') || FIELD_JOB_STAGES.has(stage)
}

/**
 * Needs attention on the Jobs list: on the attention register, category failed, or disputed/failed stage.
 * Portal Status "Needs attention", the phone chip, and Home `?status=failed` all use this.
 */
export function jobNeedsAttention(
  job: FieldJobRunLike & { id?: string; status?: string },
  attentionIds?: ReadonlySet<string> | ReadonlyMap<string, unknown> | null,
): boolean {
  const id = String(job?.id || '').trim()
  if (id && attentionIds) {
    if (attentionIds instanceof Map ? attentionIds.has(id) : attentionIds.has(id)) return true
  }
  if (fieldJobCategory(job) === 'failed') return true
  const stage = String(job?.output?.workflowStage || job?.status || '').toLowerCase()
  return stage === 'failed' || stage === 'disputed'
}

/** Text haystack for the Jobs list search box (portal and phone). */
export function jobsListSearchHaystack(job: FieldJobRunLike, assigneeName?: string | null): string {
  const input = fieldJobInput(job)
  const jobNumber = String(input.reference || input.poNumber || '')
    .trim()
    .toUpperCase()
  return [
    jobNumber,
    input.storeNumber,
    input.clientName,
    input.location,
    input.description,
    input.poNumber,
    input.reference,
    assigneeName,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

/** True when the Jobs search box matches this job. */
export function jobsListMatchesSearch(
  job: FieldJobRunLike,
  query: string,
  assigneeName?: string | null,
): boolean {
  const words = String(query || '')
    .trim()
    .toLowerCase()
  if (!words) return true
  return jobsListSearchHaystack(job, assigneeName).includes(words)
}

/** Explicit priority takes precedence over the legacy call-out flag. */
export function fieldJobUrgent(job: FieldJobRunLike): boolean {
  const input = fieldJobInput(job)
  const priority = fieldJobPriority(job)
  return priority ? priority === 'urgent' : input.callOut === true
}
