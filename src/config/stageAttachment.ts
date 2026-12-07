/**
 * A file the office adds to one step of a job for someone who could not add it themselves:
 * a photo, a purchase order, a receipt. It sits on the step's timeline next to what the worker
 * added, with who added it. Read by the server, the website and the phone.
 */

export interface StageAttachment {
  id: string
  /** Timeline stage the file belongs to (`RECEIPTS`, `BEFORE_EVIDENCE`, `ASSIGNED`, …). */
  stage: string
  kind: 'photo' | 'document'
  /** `data:` URL. A photo shows inline; a PDF opens as a file. */
  fileUri: string
  /** Set on the job list when `fileUri` was left out for size; the job read on its own carries it. */
  fileOmitted?: boolean
  fileName?: string
  mimeType: string
  sha256: string
  notes?: string
  /** `po` for the purchase order. `outside_invoice` for the client invoice made in the accounts software. Absent on every older file. */
  purpose?: StageAttachmentPurpose
  /** The provider that made an `outside_invoice` (Xero, and any other later). */
  provider?: string
  /** The QR code printed on a purchase order PDF, read once when it was added. */
  qrText?: string
  /** The PDF was looked at for its code, with or without one. */
  qrChecked?: boolean
  addedBy: string
  addedAt: string
}

export type StageAttachmentPurpose = 'po' | 'outside_invoice'

export function isStageAttachmentPurpose(value: unknown): value is StageAttachmentPurpose {
  return value === 'po' || value === 'outside_invoice'
}

export interface StageAttachmentFile {
  dataUrl: string
  fileName?: string
}

export interface StageAttachmentInput {
  stage: string
  files: StageAttachmentFile[]
  notes?: string
  /** `po` marks the files as the client's purchase order or work order. */
  purpose?: StageAttachmentPurpose
  /** When the job is waiting at this very photo or receipt step, finish it with these files. */
  finishStep?: boolean
}

export interface StageAttachmentResult {
  attachments: StageAttachment[]
  added: number
  /** The waiting step was finished with these files. */
  finished: boolean
  /** Why the step could not be finished; the files were still added to the step. */
  stepError?: string
}

export const STAGE_ATTACHMENT_MAX_FILES = 6
export const STAGE_ATTACHMENT_MAX_BYTES = 8 * 1024 * 1024
export const STAGE_ATTACHMENT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'] as const
/** For a file picker's `accept`. */
export const STAGE_ATTACHMENT_ACCEPT = STAGE_ATTACHMENT_TYPES.join(',')

/** The photo and receipt steps a waiting job can take from an upload, by the stage they sit on. */
export const EVIDENCE_PHASE_FOR_STAGE: Record<string, 'before' | 'receipt' | 'after'> = {
  BEFORE_EVIDENCE: 'before',
  RECEIPTS: 'receipt',
  EVIDENCE_CAPTURED: 'after',
}

/** Steps a file can be added to, in the order they happen on a field job. */
export const STAGE_FILE_STEPS: Array<{ value: string; label: string }> = [
  { value: 'REQUEST_CREATED', label: 'Job created' },
  { value: 'ASSIGNED', label: 'Assigned' },
  { value: 'ARRIVAL', label: 'Arrived on site' },
  { value: 'SITE_INSPECTION', label: 'Site inspection' },
  { value: 'RISK_ASSESSMENT', label: 'Safety check' },
  { value: 'BEFORE_EVIDENCE', label: 'Before photos' },
  // One "Job started" step. It used to be two rows (Job started, Work in progress); the old WORK key still reads.
  { value: 'IN_PROGRESS', label: 'Job started' },
  { value: 'RECEIPTS', label: 'Receipts' },
  { value: 'EVIDENCE_CAPTURED', label: 'After photos' },
  { value: 'COMPLETION_REVIEW', label: 'Work review' },
  { value: 'ACKNOWLEDGED', label: 'Signed off' },
  { value: 'ATTENDANCE_REPORT', label: 'Contractor attendance report' },
  { value: 'CLIENT_INVOICE', label: 'Client invoice' },
  { value: 'PAYMENT_TRIGGERED', label: 'Payment' },
  { value: 'RECEIPT_ISSUED', label: 'Receipt issued' },
  { value: 'RECONCILED', label: 'Reconciled' },
]

/** Owners, admins, supervisors and the people who book jobs. The server checks this again. */
export function canAddFilesForOthers(role: unknown): boolean {
  return ['owner', 'admin', 'supervisor', 'dispatcher', 'manager'].includes(String(role || '').toLowerCase())
}

/** Before photos and after photos. The only steps that take another photo. */
export const PHOTO_FILE_STEPS = STAGE_FILE_STEPS.filter((step) =>
  ['BEFORE_EVIDENCE', 'EVIDENCE_CAPTURED'].includes(step.value),
)

/** The steps the worker on a job can add photos to, before the job is signed off. */
export const WORKER_FILE_STEPS = PHOTO_FILE_STEPS

const SIGNED_OFF_STAGES = ['ACKNOWLEDGED', 'PAYMENT_TRIGGERED', 'RECEIPT_ISSUED', 'RECONCILED', 'COMPLETED']

/**
 * The worker on a job can add more photos and receipts to its steps until it is signed off.
 * `output` is the run's state; `status` is the run status. The server checks this again.
 */
export function workerMayAddFiles(output: unknown, status: unknown): boolean {
  const state = (output && typeof output === 'object' ? output : {}) as Record<string, any>
  const stage = String(state.workflowStage || state.stage || '').toUpperCase()
  if (state.ack?.status === 'acknowledged' || SIGNED_OFF_STAGES.includes(stage)) return false
  if (['CANCELLED', 'REVOKED', 'DISPUTED'].includes(stage)) return false
  return !['cancelled', 'failed', 'completed'].includes(String(status || '').toLowerCase())
}

/**
 * Who may see the whole job: the other jobs, the price, photos, receipts, documents and history.
 * A worker sees the details of the one job they are doing, so they can carry out the step.
 */
export function seesJobOffice(role: unknown): boolean {
  return ['owner', 'admin', 'supervisor', 'dispatcher', 'manager', 'finance_manager', 'accountant', 'approver'].includes(
    String(role || '').toLowerCase(),
  )
}

/** The stage of the photo or receipt step a paused job is waiting at, if any. */
export function waitingEvidenceStage(pauseReason: unknown): string | undefined {
  const reason = String(pauseReason || '').toLowerCase()
  return Object.entries(EVIDENCE_PHASE_FOR_STAGE).find(([, phase]) => reason === `await_evidence_${phase}`)?.[0]
}

/** Files the office added to a job, oldest first. Tolerates a run saved before they existed. */
export function stageAttachmentsOf(state: unknown): StageAttachment[] {
  const list = (state as { stageAttachments?: unknown } | null | undefined)?.stageAttachments
  if (!Array.isArray(list)) return []
  return list.filter(
    (item): item is StageAttachment =>
      Boolean(item) && typeof item.stage === 'string' && typeof item.fileUri === 'string' && typeof item.id === 'string',
  )
}

/**
 * Largest file the job list carries inline. One 4.5 MB photo made a 50-job list 3.6 MB and the
 * Jobs screen never finished loading; bigger files come with the job when it is opened.
 */
export const STAGE_ATTACHMENT_LIST_INLINE_MAX = 256 * 1024

/** The job's state for the job list: files over the limit keep their details but not their body. */
export function withoutLargeStageFiles<T>(state: T): T {
  const list = (state as { stageAttachments?: unknown } | null | undefined)?.stageAttachments
  if (!Array.isArray(list) || !list.some(isLargeInlineFile)) return state
  return {
    ...state,
    stageAttachments: list.map((item) => (isLargeInlineFile(item) ? { ...item, fileUri: '', fileOmitted: true } : item)),
  }
}

function isLargeInlineFile(item: unknown): boolean {
  const uri = (item as { fileUri?: unknown } | null)?.fileUri
  return typeof uri === 'string' && uri.length > STAGE_ATTACHMENT_LIST_INLINE_MAX
}

/** True when a job came from the list with a file left out, so the screen should read the job on its own. */
export function hasOmittedStageFiles(state: unknown): boolean {
  return stageAttachmentsOf(state).some((file) => file.fileOmitted)
}

/** A refreshed list row for the open job, keeping the files already read for it. */
export function keepLoadedStageFiles<T extends { output?: unknown }>(fresh: T, current: { output?: unknown } | null | undefined): T {
  if (!hasOmittedStageFiles(fresh.output)) return fresh
  const loaded = new Map(
    stageAttachmentsOf(current?.output)
      .filter((file) => !file.fileOmitted && file.fileUri)
      .map((file) => [file.id, file.fileUri]),
  )
  const output = fresh.output as { stageAttachments: StageAttachment[] }
  if (!output.stageAttachments.some((file) => file?.fileOmitted && loaded.has(file.id))) return fresh
  return {
    ...fresh,
    output: {
      ...output,
      stageAttachments: output.stageAttachments.map((file) =>
        file?.fileOmitted && loaded.has(file.id) ? { ...file, fileUri: loaded.get(file.id)!, fileOmitted: undefined } : file,
      ),
    },
  }
}
