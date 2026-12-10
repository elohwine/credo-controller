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
  // One on-site check: the site check, the safety check and the before photos. Files saved on
  // the old SITE_INSPECTION and RISK_ASSESSMENT steps show on it (see `onSiteCheckStage`).
  { value: 'BEFORE_EVIDENCE', label: 'On-site check' },
  // One "Job started" step. It used to be two rows (Job started, Work in progress); the old WORK key still reads.
  { value: 'IN_PROGRESS', label: 'Job started' },
  { value: 'RECEIPTS', label: 'Receipts' },
  { value: 'EVIDENCE_CAPTURED', label: 'After photos' },
  { value: 'COMPLETION_REVIEW', label: 'Work review (older jobs)' },
  { value: 'ACKNOWLEDGED', label: 'Closed by the worker' },
  { value: 'ATTENDANCE_REPORT', label: 'Completion email (attendance report)' },
  { value: 'CLIENT_INVOICE', label: 'Client invoice' },
  { value: 'PAYMENT_TRIGGERED', label: 'Payment' },
  { value: 'RECEIPT_ISSUED', label: 'Receipt issued' },
  { value: 'RECONCILED', label: 'Reconciled' },
]

/** Said on the close step when the purchase order carries no attendance code. No tick is needed then. */
export const ATTENDANCE_NO_CODE_LINE =
  'The purchase order has no attendance code, so there is no attendance report to complete.'

/** The tick the worker sets themselves before they close the job. */
export const ATTENDANCE_TICK_LABEL = 'I have completed the contractor attendance report.'

/** Why the close is refused until the worker has ticked. */
export const ATTENDANCE_CLOSE_BLOCK =
  'Complete the contractor attendance report and tick that you have done it before you close the job.'

/** Set by the worker on the job (`output.attendanceReportTick`). Not the store's emailed report. */
export interface AttendanceReportDone {
  done: true
  by: string
  at: string
  /** Ticked by the office (owner, admin or supervisor) for the worker, who could not tick it. */
  office?: true
  /** The worker the office ticked for (user id). */
  forWorker?: string
}

export interface AttendanceReportView {
  /** The job has a purchase order PDF. Without one the close step says nothing about attendance. */
  hasOrder: boolean
  /** The code saved from the purchase order PDF (what the QR image shows). */
  code?: string
  /** The code is a web address the form can be opened from inside the app. */
  isWebAddress: boolean
  /** The worker must tick before the close. True only when a code is saved. */
  tickRequired: boolean
  done?: AttendanceReportDone
}

export function isWebAddress(text: string): boolean {
  return /^https?:\/\/\S+$/i.test(String(text || '').trim())
}

function isPdfFile(mime: unknown, name: unknown): boolean {
  return /pdf/i.test(String(mime || '')) || /\.pdf$/i.test(String(name || ''))
}

/**
 * What the close step shows and asks for about the contractor attendance report. The code is the
 * first one saved from a purchase order PDF: a file the office added as the order, then the PDFs
 * that came with the email (`input.sourceAttachments`). `output` is the run state, `input` its input.
 */
export function attendanceReportOf(output: unknown, input: unknown): AttendanceReportView {
  const state = (output && typeof output === 'object' ? output : {}) as Record<string, any>
  const added = stageAttachmentsOf(state).filter((file) => file.purpose === 'po' && isPdfFile(file.mimeType, file.fileName))
  const source = (input as { sourceAttachments?: unknown } | null | undefined)?.sourceAttachments
  // The store's attendance report comes back by email too. Its code is not the order's code.
  const reportFileId = String(state.attendanceReport?.attachmentId || '')
  const emailed = (Array.isArray(source) ? source : []).filter(
    (file: any) =>
      file &&
      !(reportFileId && String(file.id || '') === reportFileId) &&
      isPdfFile(file.mediaType || file.mimeType, file.filename || file.fileName),
  ) as Array<{ qrText?: string }>
  const files: Array<{ qrText?: string }> = [...added, ...emailed]
  const code = files.map((file) => String(file.qrText || '').trim()).find(Boolean)
  const tick = state.attendanceReportTick
  const done =
    tick && tick.done === true
      ? ({
          done: true,
          by: String(tick.by || ''),
          at: String(tick.at || ''),
          ...(tick.office === true ? { office: true, forWorker: String(tick.forWorker || '') } : {}),
        } as AttendanceReportDone)
      : undefined
  return {
    hasOrder: files.length > 0,
    ...(code ? { code } : {}),
    isWebAddress: code ? isWebAddress(code) : false,
    tickRequired: Boolean(code),
    ...(done ? { done } : {}),
  }
}

/** The progress step of the on-site check. Jobs keep their photos and files on this key. */
export const ON_SITE_CHECK_STAGE = 'BEFORE_EVIDENCE'

/** The site check and the safety check were their own steps; they are part of the on-site check now. */
const MERGED_INTO_ON_SITE_CHECK = new Set(['SITE_INSPECTION', 'RISK_ASSESSMENT'])

/** The progress step a saved stage key shows on: the old site and safety checks land on the on-site check. */
export function onSiteCheckStage(stageKey: string): string {
  return MERGED_INTO_ON_SITE_CHECK.has(String(stageKey || '').toUpperCase()) ? ON_SITE_CHECK_STAGE : stageKey
}

/** Owners, admins, supervisors and the people who book jobs. The server checks this again. */
export function canAddFilesForOthers(role: unknown): boolean {
  return ['owner', 'admin', 'supervisor', 'dispatcher', 'manager'].includes(String(role || '').toLowerCase())
}

/** The on-site check (before photos) and after photos. The only steps that take another photo. */
export const PHOTO_FILE_STEPS = STAGE_FILE_STEPS.filter((step) =>
  ['BEFORE_EVIDENCE', 'EVIDENCE_CAPTURED'].includes(step.value),
)

/** The steps the worker on a job can add photos to, before they close the job. */
export const WORKER_FILE_STEPS = PHOTO_FILE_STEPS

const SIGNED_OFF_STAGES = ['ACKNOWLEDGED', 'PAYMENT_TRIGGERED', 'RECEIPT_ISSUED', 'RECONCILED', 'COMPLETED']

/**
 * The worker on a job can add more photos and receipts to its steps until they close it.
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

/**
 * Longest inline file (photo, signature, PDF) a job list row carries. Every before and after photo
 * rode along in the list, so a page of jobs weighed tens of megabytes on a phone.
 */
export const LIST_INLINE_FILE_MAX = 2 * 1024

/** What a job keeps in place of a file moved to the file store: `stored:<content type>,<key>`. */
export const STORED_FILE_PREFIX = 'stored:'

export function isStoredFileRef(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(STORED_FILE_PREFIX) && value.includes(',')
}

function isListInlineFile(value: unknown): value is string {
  return (typeof value === 'string' && value.length > LIST_INLINE_FILE_MAX && value.startsWith('data:')) || isStoredFileRef(value)
}

/**
 * The job's state for a job list: every inline file is left out. Added files keep their details
 * with `fileOmitted`; every other file is blanked and its place listed in `omittedFiles`, so the
 * open job reads itself once and `keepLoadedStageFiles` keeps what it read.
 */
export function withoutListFiles<T>(state: T): T {
  const marked = withoutLargeStageFiles(state) as any
  if (!marked || typeof marked !== 'object' || Array.isArray(marked)) return state
  const omitted: string[] = []
  const walk = (value: unknown, path: string): unknown => {
    if (isListInlineFile(value)) {
      omitted.push(path)
      return ''
    }
    if (!value || typeof value !== 'object') return value
    let changed = false
    const entries = Array.isArray(value) ? value.map((item, index) => [String(index), item] as const) : Object.entries(value)
    const next: any = Array.isArray(value) ? [] : {}
    for (const [key, item] of entries) {
      const out = walk(item, path ? `${path}.${key}` : key)
      if (out !== item) changed = true
      next[key] = out
    }
    return changed ? next : value
  }
  const result: any = {}
  for (const [key, value] of Object.entries(marked)) {
    if (key === 'stageAttachments' && Array.isArray(value)) {
      result[key] = value.map((item: any) => (isListInlineFile(item?.fileUri) ? { ...item, fileUri: '', fileOmitted: true } : item))
    } else {
      result[key] = walk(value, key)
    }
  }
  if (omitted.length) result.omittedFiles = omitted
  return result as T
}

function omittedFilesOf(state: unknown): string[] {
  const list = (state as { omittedFiles?: unknown } | null | undefined)?.omittedFiles
  return Array.isArray(list) ? list.filter((path): path is string => typeof path === 'string') : []
}

function valueAt(state: unknown, path: string): unknown {
  return path.split('.').reduce<any>((value, key) => (value && typeof value === 'object' ? value[key] : undefined), state)
}

/** True when a job came from the list with a file left out, so the screen should read the job on its own. */
export function hasOmittedStageFiles(state: unknown): boolean {
  return stageAttachmentsOf(state).some((file) => file.fileOmitted) || omittedFilesOf(state).length > 0
}

/** Prefix of an `omittedFiles` path that points into the job's input, not its output (`view=light`). */
const INPUT_PATH_PREFIX = 'input.'

function setValueAt(root: any, path: string, value: unknown): void {
  const keys = path.split('.')
  const target = keys.length > 1 ? valueAt(root, keys.slice(0, -1).join('.')) : root
  if (target && typeof target === 'object') (target as any)[keys[keys.length - 1]] = value
}

/** A refreshed list row for the open job, keeping the files already read for it. */
export function keepLoadedStageFiles<T extends { output?: unknown; input?: unknown }>(
  fresh: T,
  current: { output?: unknown; input?: unknown } | null | undefined,
): T {
  if (!hasOmittedStageFiles(fresh.output)) return fresh
  const loaded = new Map(
    stageAttachmentsOf(current?.output)
      .filter((file) => !file.fileOmitted && file.fileUri)
      .map((file) => [file.id, file.fileUri]),
  )
  const omittedPaths = omittedFilesOf(fresh.output)
  const filled = omittedPaths.filter(
    (path) => !path.startsWith(INPUT_PATH_PREFIX) && isListInlineFile(valueAt(current?.output, path)),
  )
  const filledInput = omittedPaths.filter(
    (path) => path.startsWith(INPUT_PATH_PREFIX) && isListInlineFile(valueAt(current?.input, path.slice(INPUT_PATH_PREFIX.length))),
  )
  const output = fresh.output as { stageAttachments?: StageAttachment[]; omittedFiles?: string[] }
  const attachments = Array.isArray(output.stageAttachments) ? output.stageAttachments : []
  if (!attachments.some((file) => file?.fileOmitted && loaded.has(file.id)) && !filled.length && !filledInput.length) return fresh
  const next: any = JSON.parse(JSON.stringify(output))
  if (attachments.length) {
    next.stageAttachments = attachments.map((file) =>
      file?.fileOmitted && loaded.has(file.id) ? { ...file, fileUri: loaded.get(file.id)!, fileOmitted: undefined } : file,
    )
  }
  for (const path of filled) setValueAt(next, path, valueAt(current?.output, path))
  let input = fresh.input
  if (filledInput.length && input && typeof input === 'object') {
    input = JSON.parse(JSON.stringify(input))
    for (const path of filledInput) {
      const at = path.slice(INPUT_PATH_PREFIX.length)
      setValueAt(input, at, valueAt(current?.input, at))
    }
  }
  const left = omittedPaths.filter((path) => !filled.includes(path) && !filledInput.includes(path))
  if (left.length) next.omittedFiles = left
  else delete next.omittedFiles
  return { ...fresh, input, output: next }
}
