/**
 * What happened to one job, oldest last: the email it came in on and the replies, every office
 * edit (field, old value, new value, who), each step handed out and finished, photos added, money
 * posted, books sends and the notices the platform sent about it. Words are written here so the
 * website and the phone read the same lines.
 *
 * Office edits are written to `work_events` (activity `job.edited`) by comparing the job's fields
 * before and after a save. Nothing here throws into the caller's save.
 */
import { randomUUID } from 'crypto'

import { DatabaseManager } from '../persistence/DatabaseManager'
import { rootLogger } from '../utils/pinoLogger'

import { STAGE_FILE_STEPS } from '../config/stageAttachment'
import { operationsRegisterService } from './OperationsRegisterService'
import { workEventService } from './WorkEventService'

const logger = rootLogger.child({ module: 'JobAuditLogService' })

const STEP_EDIT_LABELS = [
  ...STAGE_FILE_STEPS,
  // Edits saved when the site and safety checks were steps of their own.
  { value: 'SITE_INSPECTION', label: 'On-site check' },
  { value: 'RISK_ASSESSMENT', label: 'On-site check' },
]

export type JobAuditKind = 'email' | 'created' | 'edit' | 'note' | 'step' | 'evidence' | 'money' | 'books' | 'notice'

/** A note someone typed on the job. The history shows the whole note. */
export const JOB_NOTE_MAX = 1000

export interface JobNoteInput {
  text: string
}

export interface JobAuditEntry {
  id: string
  at: string
  kind: JobAuditKind
  title: string
  detail?: string
  by?: string
}

export interface JobAuditLog {
  entries: JobAuditEntry[]
}

/** Fields the office can change on a job, in the words the screens use. */
const EDITABLE: Record<string, string> = {
  storeNumber: 'Store',
  poNumber: 'PO number',
  clientName: 'Client',
  clientPhone: 'Client phone',
  location: 'Address',
  description: 'Special instructions',
  scheduledDate: 'Booked day',
  scheduledTime: 'Booked time',
  branch: 'Branch',
  vehicleReference: 'Van',
}

const STEP_WORDS: Record<string, string> = {
  assign_field_worker: 'Who does the job',
  set_job_price: 'Price for the client',
  inspect_site: 'On-site check',
  assess_risk: 'On-site check',
  start_job: 'Job started',
  confirm_arrival: 'Arrived on site',
  capture_evidence: 'Photos',
  review_completion: 'Close the job',
  resolve_safety_hold: 'Safety hold',
  dispatch_job: 'Booking',
  acknowledge_execution: 'Close the job',
  trigger_payout: 'Worker payout',
  release_funds: 'Payment release',
  issue_receipt_vc: 'Receipt',
  record_payment: 'Payment',
  finance_approve_requisition: 'Approval',
  approve_requisition: 'Approval',
}

const NOTICE_WORDS: Record<string, string> = {
  failed: 'Told the office the job stopped',
  overdue: 'Told the office the job is late',
  unassigned: 'Told the office nobody is on the job',
  stalled: 'Told the office the job is not moving',
  waiting: 'Told the office the job is waiting to be booked',
  response_at_risk: 'Told the office the first response is nearly due',
  response_breached: 'Told the office the first response is late',
  same_store: 'Told the worker already at this store',
}

const ACTION_WORDS = {
  reassigned: 'Moved to another worker',
  unassigned: 'Worker removed from job',
  priced: 'Price set',
  failed_visit: 'Visit could not be finished',
  rebooked: 'Visit re-booked',
  hold_resolved: 'Safety hold sorted out',
  invoice_emailed: 'Invoice emailed',
  materials_confirmed: 'All materials confirmed as provided',
  materials_unconfirmed: 'Materials no longer confirmed',
  materials_listed: 'Materials list changed',
} as const

const SOURCE_WORDS: Record<string, string> = {
  email: 'Came in by email',
  manual: 'Added by the office',
  whatsapp: 'Came in on WhatsApp',
  import: 'Brought in from a file',
}

type Snapshot = Record<string, string>

/** SQLite `CURRENT_TIMESTAMP` has no zone; read it as UTC. */
function iso(value?: string | null): string {
  const text = String(value || '').trim()
  if (!text) return ''
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) return `${text.replace(' ', 'T')}Z`
  return text
}

function shorten(value: string, max = 60): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function parse(text?: string | null): Record<string, any> {
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    return {}
  }
}

export class JobAuditLogService {
  private db() {
    return DatabaseManager.getDatabase()
  }

  /** The job's run and intake ids, whichever one the screen passed. */
  private ids(orgTenantId: string, jobId: string): { runId?: string; intakeId?: string } {
    const intake = this.db()
      .prepare(`SELECT id, workflow_run_id AS runId FROM job_intakes WHERE tenant_id = ? AND (id = ? OR workflow_run_id = ?)`)
      .get(orgTenantId, jobId, jobId) as { id: string; runId?: string } | undefined
    if (intake) return { intakeId: intake.id, runId: intake.runId || undefined }
    const run = this.db().prepare(`SELECT id FROM workflow_runs WHERE id = ? AND tenant_id = ?`).get(jobId, orgTenantId) as
      | { id: string }
      | undefined
    return run ? { runId: run.id } : {}
  }

  /** The office fields as they stand: the run's when there is one, else the waiting job's. */
  public snapshot(orgTenantId: string, jobId: string): Snapshot | undefined {
    try {
      const { runId, intakeId } = this.ids(orgTenantId, jobId)
      if (!runId && !intakeId) return undefined
      const payload = intakeId
        ? parse(
            (this.db().prepare(`SELECT payload_json AS p FROM job_intakes WHERE id = ?`).get(intakeId) as { p?: string })?.p,
          )
        : {}
      const input = runId
        ? parse((this.db().prepare(`SELECT input AS i FROM workflow_runs WHERE id = ?`).get(runId) as { i?: string })?.i)
        : {}
      const out: Snapshot = {}
      for (const key of Object.keys(EDITABLE)) {
        const value = runId && key in input ? input[key] : payload[key]
        out[key] = value === undefined || value === null ? '' : String(value)
      }
      return out
    } catch (error: any) {
      logger.warn({ error: error?.message, jobId }, 'Job fields were not read for the history')
      return undefined
    }
  }

  /** One `job.edited` row per field that changed. */
  public recordEdits(orgTenantId: string, jobId: string, before: Snapshot | undefined, actorId?: string): number {
    if (!before) return 0
    const after = this.snapshot(orgTenantId, jobId)
    if (!after) return 0
    const { runId, intakeId } = this.ids(orgTenantId, jobId)
    const caseId = runId || intakeId
    if (!caseId) return 0
    const at = new Date().toISOString()
    let written = 0
    for (const [key, label] of Object.entries(EDITABLE)) {
      if ((before[key] || '') === (after[key] || '')) continue
      const was = before[key] ? shorten(before[key]) : 'empty'
      const now = after[key] ? shorten(after[key]) : 'empty'
      workEventService.record({
        orgTenantId,
        caseId,
        caseKind: 'field_job',
        activity: 'job.edited',
        actorId,
        at,
        source: 'credo',
        outsideId: `${key}:${randomUUID()}`,
        detail: `${label}: ${was} → ${now}`,
      })
      written += 1
    }
    return written
  }

  /**
   * A correction on one step that is not a photo step. The change and the reason are both required.
   * It does not move the job. History shows it under Changes.
   */
  public recordStepEdit(
    orgTenantId: string,
    jobId: string,
    stage: unknown,
    change: unknown,
    reason: unknown,
    actorId?: string,
  ): void {
    const key = String(stage || '').toUpperCase()
    const label = STEP_EDIT_LABELS.find((step) => step.value === key)?.label
    if (!label || key === 'BEFORE_EVIDENCE' || key === 'EVIDENCE_CAPTURED') {
      throw new Error('Add a photo on the before or after step. Other steps are corrected here.')
    }
    const what = String(change ?? '').replace(/\s+/g, ' ').trim()
    const why = String(reason ?? '').replace(/\s+/g, ' ').trim()
    if (!what) throw new Error('Say what changed.')
    if (!why) throw new Error('A reason is required.')
    if (what.length > 500 || why.length > 500) throw new Error('Keep the change and the reason to 500 characters.')
    const { runId, intakeId } = this.ids(orgTenantId, jobId)
    const caseId = runId || intakeId
    if (!caseId) throw new Error('Job not found')
    workEventService.record({
      orgTenantId,
      caseId,
      caseKind: 'field_job',
      activity: 'job.step_edited',
      actorId,
      at: new Date().toISOString(),
      source: 'credo',
      outsideId: `${key}:${randomUUID()}`,
      detail: `${what} Reason: ${why}`,
    })
  }

  /**
   * A note someone typed about this job. It is one work record, the same list as the other
   * history, with who wrote it and when. The words are kept in full, up to JOB_NOTE_MAX.
   */
  public addNote(orgTenantId: string, jobId: string, text: unknown, actorId?: string): void {
    const note = String(text ?? '').replace(/\s+/g, ' ').trim()
    if (!note) throw new Error('Write the note first.')
    if (note.length > JOB_NOTE_MAX) throw new Error(`A note can be ${JOB_NOTE_MAX} characters at most.`)
    const { runId, intakeId } = this.ids(orgTenantId, jobId)
    const caseId = runId || intakeId
    if (!caseId) throw new Error('Job not found')
    this.db()
      .prepare(
        `INSERT INTO work_events
           (id, org_tenant_id, case_id, case_kind, activity, actor_id, at, source, outside_id, detail)
         VALUES (?, ?, ?, 'field_job', 'job.note', ?, ?, 'credo', ?, ?)`,
      )
      .run(randomUUID(), orgTenantId, caseId, actorId || null, new Date().toISOString(), randomUUID(), note)
  }

  /** An office or worker action on the job (moved, priced, failed visit, re-booked, hold sorted). */
  public recordAction(
    orgTenantId: string,
    runId: string,
    action: keyof typeof ACTION_WORDS,
    actorId?: string,
    detail?: string,
  ): void {
    workEventService.record({
      orgTenantId,
      caseId: runId,
      caseKind: 'field_job',
      activity: `job.${action}`,
      actorId,
      source: 'credo',
      outsideId: randomUUID(),
      detail: detail ? shorten(detail, 200) : undefined,
    })
  }

  public memberName(orgTenantId: string, userId?: string): string | undefined {
    return userId ? operationsRegisterService.memberNamesSafe(orgTenantId).get(String(userId)) : undefined
  }

  public log(orgTenantId: string, jobId: string): JobAuditLog | undefined {
    const { runId, intakeId } = this.ids(orgTenantId, jobId)
    if (!runId && !intakeId) return undefined
    const names = operationsRegisterService.memberNamesSafe(orgTenantId)
    const nameOf = (id?: string | null) => (id ? names.get(String(id)) || undefined : undefined)
    const entries: JobAuditEntry[] = []
    const db = this.db()

    if (intakeId) {
      const intake = db
        .prepare(`SELECT created_at AS at, created_by AS by, payload_json AS p FROM job_intakes WHERE id = ?`)
        .get(intakeId) as { at: string; by?: string; p?: string } | undefined
      if (intake) {
        const payload = parse(intake.p)
        const source = String(payload.sourceType || payload.source || '').toLowerCase()
        entries.push({
          id: `created:${intakeId}`,
          at: iso(intake.at),
          kind: 'created',
          title: SOURCE_WORDS[source] || 'Job added',
          detail: [payload.poNumber && `PO ${payload.poNumber}`, payload.storeNumber && `store ${payload.storeNumber}`]
            .filter(Boolean)
            .join(' · ') || undefined,
          by: source === 'email' ? undefined : nameOf(intake.by),
        })
      }
      try {
        const mail = db
          .prepare(
            `SELECT id, direction, sender, subject, received_at AS at FROM job_mail_messages
              WHERE org_tenant_id = ? AND intake_id = ? ORDER BY received_at`,
          )
          .all(orgTenantId, intakeId) as Array<{ id: string; direction: string; sender?: string; subject?: string; at: string }>
        for (const message of mail) {
          entries.push({
            id: `mail:${message.id}`,
            at: iso(message.at),
            kind: 'email',
            title: message.direction === 'out' ? 'Email sent' : 'Email received',
            detail: message.subject ? shorten(message.subject, 120) : undefined,
            by: message.sender || undefined,
          })
        }
      } catch {
        // Older databases have no mail table; the rest of the history still shows.
      }
    } else if (runId) {
      const run = db.prepare(`SELECT created_at AS at, actor_id AS by FROM workflow_runs WHERE id = ?`).get(runId) as
        | { at: string; by?: string }
        | undefined
      if (run) entries.push({ id: `created:${runId}`, at: iso(run.at), kind: 'created', title: 'Job added', by: nameOf(run.by) })
    }

    const cases = [runId, intakeId].filter(Boolean) as string[]
    try {
      const events = db
        .prepare(
          `SELECT id, activity, actor_id AS actorId, at, source, outside_id AS outsideId, detail FROM work_events
            WHERE org_tenant_id = ? AND case_id IN (${cases.map(() => '?').join(',')})`,
        )
        .all(orgTenantId, ...cases) as Array<{
        id: string
        activity: string
        actorId?: string
        at: string
        source: string
        outsideId?: string
        detail?: string
      }>
      for (const event of events) {
        const entry = this.entryOf(event, nameOf)
        if (entry) entries.push(entry)
      }
    } catch {
      // No event table yet on an older database.
    }

    try {
      const notices = db
        .prepare(
          `SELECT kind, notified_at AS at FROM job_attention_log
            WHERE org_tenant_id = ? AND scope IN ('run', 'intake') AND subject IN (${cases.map(() => '?').join(',')})`,
        )
        .all(orgTenantId, ...cases) as Array<{ kind: string; at: string }>
      for (const notice of notices) {
        entries.push({
          id: `notice:${notice.kind}:${notice.at}`,
          at: iso(notice.at),
          kind: 'notice',
          title: NOTICE_WORDS[notice.kind] || 'Notice sent about this job',
        })
      }
    } catch {
      // No notice log yet.
    }

    entries.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    return { entries }
  }

  /**
   * What one person did on field jobs, newest first: steps finished, photos and files added, notes,
   * failed visits and re-bookings. The same words as each job's history; only their own rows.
   */
  public recentForActor(orgTenantId: string, actorId: string, limit = 8): MyRecentWork {
    const cap = Math.min(20, Math.max(1, Math.floor(Number(limit) || 8)))
    const db = this.db()
    let events: WorkEventRow[] = []
    try {
      events = db
        .prepare(
          `SELECT e.id, e.activity, e.actor_id AS actorId, e.at, e.source, e.outside_id AS outsideId, e.detail,
                  e.case_id AS caseId, r.input AS input
             FROM work_events e
             JOIN workflow_runs r ON r.id = e.case_id AND r.tenant_id = e.org_tenant_id
            WHERE e.org_tenant_id = ? AND e.actor_id = ? AND e.activity IN (${MY_WORK_ACTIVITIES.map(() => '?').join(',')})
            ORDER BY e.at DESC
            LIMIT ?`,
        )
        .all(orgTenantId, actorId, ...MY_WORK_ACTIVITIES, cap) as WorkEventRow[]
    } catch {
      return { items: [] }
    }
    const items: MyRecentWorkItem[] = []
    for (const event of events) {
      const entry = this.entryOf(event, () => undefined)
      if (!entry) continue
      const input = parse(event.input)
      const job = [
        input.storeNumber ? `Store ${input.storeNumber}` : '',
        input.poNumber ? `PO ${input.poNumber}` : String(input.reference || ''),
      ]
        .filter(Boolean)
        .join(' · ')
      items.push({ ...entry, jobId: String(event.caseId), job: job || undefined })
    }
    return { items }
  }

  /** One `work_events` row in the words the job history uses, or nothing for rows it does not show. */
  private entryOf(event: WorkEventRow, nameOf: (id?: string | null) => string | undefined): JobAuditEntry | undefined {
    const step = STEP_WORDS[String(event.outsideId || '').toLowerCase()]
    const by = nameOf(event.actorId)
    const at = iso(event.at)
    const action = event.activity.startsWith('job.') ? event.activity.slice(4) : ''
    if (event.activity === 'job.step_edited') {
      const label = STEP_EDIT_LABELS.find(
        (item) => item.value === String(event.outsideId || '').split(':')[0].toUpperCase(),
      )?.label
      return { id: event.id, at, kind: 'edit', title: label ? `${label} changed` : 'Step changed', detail: event.detail, by }
    }
    if (event.activity === 'job.edited') return { id: event.id, at, kind: 'edit', title: 'Details changed', detail: event.detail, by }
    if (event.activity === 'job.note') return { id: event.id, at, kind: 'note', title: 'Note', detail: event.detail, by }
    if (action in ACTION_WORDS) {
      return {
        id: event.id,
        at,
        kind: 'edit',
        title: ACTION_WORDS[action as keyof typeof ACTION_WORDS],
        detail: event.detail || undefined,
        by,
      }
    }
    if (event.activity === 'step.waiting') {
      return {
        id: event.id,
        at,
        kind: 'step',
        title: step ? `${step}: handed out` : 'Step handed out',
        detail: by ? `To ${by}` : undefined,
      }
    }
    if (event.activity === 'step.finished') return { id: event.id, at, kind: 'step', title: step ? `${step}: done` : 'Step done', by }
    if (event.activity === 'evidence.added') {
      const where = STEP_WORDS[String(event.detail || '').toLowerCase()]
      return { id: event.id, at, kind: 'evidence', title: 'Photo or file added', detail: where ? `On ${where}` : undefined, by }
    }
    if (event.activity === 'money.posted') return { id: event.id, at, kind: 'money', title: 'Amount recorded in the books' }
    if (event.activity.startsWith('books.')) {
      return { id: event.id, at, kind: 'books', title: event.activity === 'books.sent' ? 'Sent to the books' : 'Updated from the books' }
    }
    return undefined
  }
}

interface WorkEventRow {
  id: string
  activity: string
  actorId?: string
  at: string
  source: string
  outsideId?: string
  detail?: string
  caseId?: string
  input?: string
}

/** The rows a worker's own Recent list shows. Office edits and books sends are not theirs. */
const MY_WORK_ACTIVITIES = ['step.finished', 'evidence.added', 'job.note', 'job.failed_visit', 'job.rebooked', 'job.hold_resolved']

export interface MyRecentWorkItem extends JobAuditEntry {
  /** The job's run id; opens the job. */
  jobId: string
  /** Store and PO (or reference), when the job has them. */
  job?: string
}

export interface MyRecentWork {
  items: MyRecentWorkItem[]
}

export const jobAuditLogService = new JobAuditLogService()
