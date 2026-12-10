import { DatabaseManager } from '../persistence/DatabaseManager'
import { jobIntakeRepository, type JobIntakeRecord } from '../persistence/JobIntakeRepository'
import { rootLogger } from '../utils/pinoLogger'

import { bestEmailDescription } from './integrations/jobEmailContent'
import { emailIsOutOfHours, isAwayReply, labelledWorkDescription, parseJobEmail, storeFromFileNames } from './integrations/jobEmailParser'
import { emailIsNotAJob } from './integrations/MicrosoftGraphMailIntakeService'
import { poFaultDescription } from './integrations/poDocumentReader'
import { sqliteTime } from './JobHistoryPromotionService'
import { operationsRegisterService } from './OperationsRegisterService'
import { workflowService } from './WorkflowService'

const logger = rootLogger.child({ module: 'JobIntakeOpeningService' })

const FIELD_JOB_WORKFLOW = 'field_execution_fept'
const FIELD_ROLES = new Set(['field_worker', 'technician', 'driver', 'inspector', 'dispatcher', 'supervisor'])

export interface IntakeOpenResult {
  opened: number
  assigned: number
  /** Possible repeats of a job already booked: they wait for someone to check them. */
  skipped: number
  failed: number
}

const nameKey = (name: string) => name.toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * A job that came in from the old system, from the jobs mailbox or was typed in becomes an ordinary
 * field job straight away: the same run, stages and job view as one made with "New job". When the
 * old system already had a worker on it who is on the team, it goes to them; otherwise it waits on
 * the Jobs list as unassigned until an owner or admin gives it out from the job view.
 */
export class JobIntakeOpeningService {
  public async open(intake: JobIntakeRecord): Promise<'opened' | 'assigned' | 'skipped'> {
    if (intake.status !== 'pending' || intake.duplicateOf) return 'skipped'
    const payload = intake.payload
    const assigneeId = this.teamMemberNamed(intake.tenantId, payload.importedWorkerName)
    const attempt = jobIntakeRepository.beginAssignment(intake.id, intake.tenantId, assigneeId || null)
    if (!attempt) return 'skipped'
    const freshIntake = jobIntakeRepository.getForTenant(intake.id, intake.tenantId) || intake
    try {
      const result = await workflowService.executeWorkflow(
        FIELD_JOB_WORKFLOW,
        {
          ...payload,
          reference: payload.reference || intake.id,
          requestId: intake.id,
          jobIntakeId: intake.id,
          sourceAttachments: freshIntake.attachments,
          ...(payload.clientPhone ? { customerMsisdn: payload.clientPhone } : {}),
          ...(assigneeId ? { assigneeId, assigneeUserId: assigneeId } : { awaitAssignment: true }),
        },
        intake.tenantId,
        { triggerType: 'manual', triggerRef: `job-intake:${intake.id}:attempt:${attempt}` },
      )
      if (result.status === 'failed' || !result.runId) throw new Error(result.error || 'The field job could not be started')
      if (!jobIntakeRepository.markAssigned(intake.id, intake.tenantId, result.runId)) {
        throw new Error('The job started but its intake record could not be updated')
      }
      // Re-sync any PO QR codes read before workflowRunId was linked, and queue unchecked PDFs.
      jobIntakeRepository.syncPoCodesToRun(intake.tenantId, intake.id, result.runId)
      this.keepOriginalDate(result.runId, intake)
      return assigneeId ? 'assigned' : 'opened'
    } catch (error) {
      jobIntakeRepository.resetAssignment(intake.id, intake.tenantId)
      throw error
    }
  }

  /** Every job still waiting in intake for this organisation. Safe to run again. */
  public async openPending(orgTenantId: string): Promise<IntakeOpenResult> {
    const result: IntakeOpenResult = { opened: 0, assigned: 0, skipped: 0, failed: 0 }
    const ids = DatabaseManager.getDatabase()
      .prepare(`SELECT id FROM job_intakes WHERE tenant_id = ? AND status = 'pending' ORDER BY created_at ASC`)
      .all(orgTenantId) as Array<{ id: string }>
    for (const { id } of ids) {
      const intake = jobIntakeRepository.getForTenant(id, orgTenantId)
      if (!intake) continue
      try {
        result[await this.open(intake)] += 1
      } catch (error: any) {
        result.failed += 1
        logger.warn({ orgTenantId, intakeId: id, error: error?.message }, 'Job intake could not be opened as a job')
      }
    }
    return result
  }

  /** Opens one intake and never throws: a job that cannot start yet stays in intake to be booked by hand. */
  public async openQuietly(intake: JobIntakeRecord | undefined): Promise<void> {
    if (!intake) return
    try {
      await this.open(intake)
    } catch (error: any) {
      logger.warn({ intakeId: intake.id, error: error?.message }, 'Job intake stays waiting to be booked')
    }
  }

  private teamMemberNamed(orgTenantId: string, workerName?: string): string | undefined {
    if (!workerName?.trim()) return undefined
    const wanted = nameKey(workerName)
    const db = DatabaseManager.getDatabase()
    for (const [userId, name] of operationsRegisterService.memberNamesSafe(orgTenantId)) {
      if (nameKey(name) !== wanted) continue
      const member = db
        .prepare(`SELECT role FROM org_memberships WHERE org_tenant_id = ? AND user_id = ? AND status = 'active'`)
        .get(orgTenantId, userId) as { role?: string } | undefined
      if (member && FIELD_ROLES.has(String(member.role || '').toLowerCase())) return userId
    }
    return undefined
  }

  /**
   * Emailed jobs read before the email time was kept carry the time the mailbox was read.
   * Gives each one the time its first email arrived. Safe to run on every mailbox read.
   */
  public keepEmailDates(orgTenantId: string): number {
    try {
      return DatabaseManager.getDatabase()
        .prepare(
          `UPDATE workflow_runs
              SET created_at = (
                SELECT datetime(MIN(m.received_at)) FROM job_intakes i
                  JOIN job_mail_messages m ON m.intake_id = i.id AND m.org_tenant_id = i.tenant_id AND m.direction = 'in'
                 WHERE i.workflow_run_id = workflow_runs.id)
            WHERE id IN (
              SELECT i.workflow_run_id FROM job_intakes i
               WHERE i.tenant_id = ? AND i.workflow_run_id IS NOT NULL AND i.source_message_id IS NOT NULL)
              AND EXISTS (
                SELECT 1 FROM job_intakes i
                  JOIN job_mail_messages m ON m.intake_id = i.id AND m.org_tenant_id = i.tenant_id AND m.direction = 'in'
                 WHERE i.workflow_run_id = workflow_runs.id)`,
        )
        .run(orgTenantId).changes
    } catch (error: any) {
      logger.warn({ orgTenantId, error: error?.message }, 'Emailed jobs keep the read time as their date')
      return 0
    }
  }

  /**
   * The description on the job is the sentence in the email about the work, not a signature line
   * and not a word picked out of the middle of a sentence. Safe to run on every mailbox read.
   */
  public keepEmailDescriptions(orgTenantId: string): number {
    let changed = 0
    try {
      const rows = DatabaseManager.getDatabase()
        .prepare(
          `SELECT i.id, m.subject, m.body_text AS body
             FROM job_intakes i
             JOIN job_mail_messages m ON m.intake_id = i.id AND m.org_tenant_id = i.tenant_id AND m.direction = 'in'
            WHERE i.tenant_id = ? AND json_extract(i.payload_json, '$.sourceType') = 'email'
            ORDER BY datetime(m.received_at) ASC, m.received_at ASC`,
        )
        .all(orgTenantId) as Array<{ id: string; subject?: string; body?: string }>
      const byJob = new Map<string, Array<{ subject?: string; body?: string }>>()
      for (const row of rows) {
        const list = byJob.get(row.id) || []
        list.push(row)
        byJob.set(row.id, list)
      }
      for (const [id, messages] of byJob) {
        const saved = jobIntakeRepository.getForTenant(id, orgTenantId)
        // A description the office typed stays. A "Description:" line in the email replaces a category headline.
        if (saved?.payload.detailsEdited) continue
        const labelled = messages.map((row) => labelledWorkDescription(String(row.body || ''))).find((line) => line)
        const fromOrder = saved?.payload.documentSource ? poFaultDescription(String(saved.payload.description || '')) : undefined
        const description =
          labelled ||
          (saved?.payload.documentSource
            ? fromOrder
            : bestEmailDescription(messages.map((row) => ({ subject: row.subject, body: { content: row.body } }))))
        if (description && jobIntakeRepository.replaceEmailDescription(orgTenantId, id, description)) changed += 1
      }
    } catch (error: any) {
      logger.warn({ orgTenantId, error: error?.message }, 'Emailed jobs keep the description they were opened with')
    }
    return changed
  }

  /**
   * A job whose email says "(OOH)" or "out of hours" is marked out of hours, so the office can put it
   * first. Jobs read before this rule get it on the next mailbox read. Safe to run every time.
   */
  public keepEmailPriorities(orgTenantId: string): number {
    let changed = 0
    try {
      const rows = DatabaseManager.getDatabase()
        .prepare(
          `SELECT i.id, m.subject, m.body_text AS body
             FROM job_intakes i
             JOIN job_mail_messages m ON m.intake_id = i.id AND m.org_tenant_id = i.tenant_id AND m.direction = 'in'
            WHERE i.tenant_id = ? AND json_extract(i.payload_json, '$.sourceType') = 'email'
              AND json_extract(i.payload_json, '$.priority') IS NULL
            ORDER BY datetime(m.received_at) ASC`,
        )
        .all(orgTenantId) as Array<{ id: string; subject?: string; body?: string }>
      const done = new Set<string>()
      for (const row of rows) {
        if (done.has(row.id) || emailIsNotAJob({ subject: row.subject, body: { content: row.body } }) || !emailIsOutOfHours(row.subject, row.body)) continue
        done.add(row.id)
        if (jobIntakeRepository.markOutOfHours(orgTenantId, row.id)) changed += 1
      }
    } catch (error: any) {
      logger.warn({ orgTenantId, error: error?.message }, 'Emailed jobs keep the priority they were opened with')
    }
    return changed
  }

  /**
   * Store, PO and site as the opening email gives them: "GB1032" is store 1032, "Order No. - 624960234"
   * is the PO, and an address or phone in the sender's signature is not the site. Only values the email itself
   * produced are changed; an address the office typed is left alone. Safe to run on every mailbox read.
   */
  public keepEmailFields(orgTenantId: string): number {
    let changed = 0
    try {
      const rows = DatabaseManager.getDatabase()
        .prepare(
          `SELECT i.id, i.payload_json AS payload, m.subject, m.body_text AS body
             FROM job_intakes i
             JOIN job_mail_messages m ON m.intake_id = i.id AND m.org_tenant_id = i.tenant_id AND m.direction = 'in'
            WHERE i.tenant_id = ? AND json_extract(i.payload_json, '$.sourceType') = 'email'
            ORDER BY datetime(m.received_at) ASC, m.received_at ASC`,
        )
        .all(orgTenantId) as Array<{ id: string; payload: string; subject?: string; body?: string }>
      const fileNames = DatabaseManager.getDatabase().prepare(
        `SELECT filename FROM job_intake_attachments WHERE tenant_id = ? AND intake_id = ? ORDER BY created_at ASC`,
      )
      const seen = new Set<string>()
      for (const row of rows) {
        if (seen.has(row.id)) continue
        seen.add(row.id)
        const payload = JSON.parse(row.payload || '{}') as Record<string, any>
        if (payload.detailsEdited) continue
        const parsed = parseJobEmail(String(row.subject || ''), String(row.body || ''), 'text')
        const fields: { storeNumber?: string; poNumber?: string; location?: string | null; clientPhone?: string | null } = {}
        const store = String(payload.storeNumber || '')
        const storeRead =
          parsed.storeNumber ||
          storeFromFileNames((fileNames.all(orgTenantId, row.id) as Array<{ filename: string }>).map((file) => file.filename))
        // "GB1032" and "1743-" were read under older rules; the store is 1032 and 1743.
        if (storeRead && storeRead !== store && (!store || /^GB\d+$|[-\/]$/i.test(store))) fields.storeNumber = storeRead
        if (parsed.poNumber && !payload.poNumber) fields.poNumber = parsed.poNumber
        const phone = String(payload.clientPhone || '').replace(/\D/g, '')
        const bodyDigits = String(row.body || '').replace(/\D/g, '')
        if (phone && parsed.clientPhone !== payload.clientPhone && bodyDigits.includes(phone)) {
          fields.clientPhone = parsed.clientPhone || null
        }
        const location = String(payload.location || '').trim()
        // "179 Queensway, Milton Keynes" is Lidl's own office, written under the sign-off. It is not the store.
        const lidlOffice = /179\s+queensway|lidl house|mk2\s*2dz/i.test(location)
        if (location && parsed.location !== location && (String(row.body || '').includes(location) || lidlOffice)) {
          fields.location = parsed.location || null
        }
        if (Object.keys(fields).length && jobIntakeRepository.replaceEmailFields(orgTenantId, row.id, fields)) changed += 1
      }
    } catch (error: any) {
      logger.warn({ orgTenantId, error: error?.message }, 'Emailed jobs keep the store and PO they were read with')
    }
    return changed
  }

  /**
   * Mail the jobs mailbox now leaves out (a remittance, an invoice query, an away reply) that was
   * already opened as a job. Only a job nobody has been given, still waiting to be booked, is closed.
   */
  public async closeMailThatIsNotAJob(orgTenantId: string): Promise<number> {
    let closed = 0
    try {
      const rows = DatabaseManager.getDatabase()
        .prepare(
          `SELECT i.workflow_run_id AS runId, r.output AS output,
                  json_extract(i.payload_json, '$.sourceSender') AS sender,
                  json_extract(i.payload_json, '$.sourceSubject') AS subject,
                  m.body_text AS body
             FROM job_intakes i
             JOIN workflow_runs r ON r.id = i.workflow_run_id
             JOIN job_mail_messages m ON m.intake_id = i.id AND m.org_tenant_id = i.tenant_id AND m.direction = 'in'
            WHERE i.tenant_id = ? AND json_extract(i.payload_json, '$.sourceType') = 'email' AND r.status = 'paused'
            ORDER BY datetime(m.received_at) ASC, m.received_at ASC`,
        )
        .all(orgTenantId) as Array<{ runId: string; output?: string; sender?: string; subject?: string; body?: string }>
      const seen = new Set<string>()
      for (const row of rows) {
        if (!row.runId || seen.has(row.runId)) continue
        seen.add(row.runId)
        const state = JSON.parse(row.output || '{}') as Record<string, any>
        const input = (state.workflowInput && typeof state.workflowInput === 'object' ? state.workflowInput : {}) as Record<string, any>
        const stage = String(state.workflowStage || 'REQUEST_CREATED')
        if (stage !== 'REQUEST_CREATED') continue
        if (input.assigneeId || input.assigneeUserId || state.assignment?.assigneeId) continue
        const message = { from: { emailAddress: { address: row.sender } }, subject: row.subject, body: { content: row.body } }
        if (!emailIsNotAJob(message) && !isAwayReply(String(row.subject || ''), String(row.body || ''), 'text')) continue
        await workflowService.cancelRun(row.runId, { workflowStage: 'CANCELLED' })
        closed += 1
      }
    } catch (error: any) {
      logger.warn({ orgTenantId, error: error?.message }, 'Mail that is not a job stays on the list')
    }
    return closed
  }

  /** The time the email that made this job arrived, in the same form as `created_at`. */
  private emailReceivedAt(intake: JobIntakeRecord): string | undefined {
    const first = jobIntakeRepository.mailThread(intake.tenantId, intake.id).find((entry) => entry.direction === 'in')
    return sqliteTime(first?.receivedAt)
  }

  /** An old-system or emailed job keeps the date it came in, so the Jobs list reads in the order it happened. */
  private keepOriginalDate(runId: string, intake: JobIntakeRecord): void {
    const received =
      intake.payload.sourceType === 'import'
        ? sqliteTime((intake.payload.importedDetails as any)?.receivedAt) || sqliteTime(intake.payload.scheduledDate)
        : intake.payload.sourceType === 'email'
          ? this.emailReceivedAt(intake)
          : undefined
    if (!received) return
    try {
      DatabaseManager.getDatabase().prepare('UPDATE workflow_runs SET created_at = ? WHERE id = ?').run(received, runId)
    } catch (error: any) {
      logger.warn({ runId, error: error?.message }, 'Imported job keeps today as its date')
    }
  }
}

export const jobIntakeOpeningService = new JobIntakeOpeningService()
