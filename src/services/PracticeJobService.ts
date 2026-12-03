import { randomUUID } from 'crypto'

import { DatabaseManager } from '../persistence/DatabaseManager'
import { jobIntakeRepository, type JobIntakeInput } from '../persistence/JobIntakeRepository'
import { workflowService } from './WorkflowService'

const FIELD_JOB = 'field_execution_fept'
const SELF_ASSIGN_ROLES = new Set(['field_worker', 'worker', 'technician', 'driver', 'inspector', 'member'])

const PRACTICE_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

/** A one-page PDF the file check accepts as a document. */
const PRACTICE_PDF = Buffer.from(
  '%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
).toString('base64')

export interface PracticeJobResult {
  runId: string
  reference: string
  reused: boolean
}

export class PracticeJobService {
  /**
   * Starts one practice field job for this person in this organisation, or returns the one already open.
   * It uses the real field-job steps. The practice flag keeps it out of bills, payouts and reports.
   */
  public async start(personalTenantId: string, orgTenantId: string): Promise<PracticeJobResult> {
    const member = this.member(personalTenantId, orgTenantId)
    if (!member) throw new Error('You are not on this organisation')
    const open = this.openRun(member.userId, orgTenantId)
    if (open) return { ...open, reused: true }

    const reference = `PRACTICE-${randomUUID().slice(0, 8).toUpperCase()}`
    const intakeKey = `practice:${member.userId}:${orgTenantId}`
    let intake = jobIntakeRepository.create(orgTenantId, member.userId, this.intakeInput(member.userId, reference), intakeKey)
    if (intake.workflowRunId && !this.openRun(member.userId, orgTenantId)) {
      intake = jobIntakeRepository.create(
        orgTenantId,
        member.userId,
        this.intakeInput(member.userId, reference),
        `${intakeKey}:${randomUUID()}`,
      )
    }
    const alreadyOpen = this.openRun(member.userId, orgTenantId)
    if (alreadyOpen) return { ...alreadyOpen, reused: true }

    const assignToSelf = SELF_ASSIGN_ROLES.has(member.role)
    const attempt = jobIntakeRepository.beginAssignment(intake.id, orgTenantId, assignToSelf ? member.userId : null)
    if (!attempt) {
      const existing = this.openRun(member.userId, orgTenantId)
      if (existing) return { ...existing, reused: true }
      throw new Error('The practice job is already being started')
    }
    try {
      const result = await workflowService.executeWorkflow(
        FIELD_JOB,
        {
          ...intake.payload,
          reference: intake.payload.reference || reference,
          requestId: intake.id,
          jobIntakeId: intake.id,
          sourceAttachments: intake.attachments,
          practice: true,
          practiceFor: member.userId,
          amount: 0,
          ...(assignToSelf
            ? { assigneeId: member.userId, assigneeUserId: member.userId }
            : { awaitAssignment: true }),
        },
        orgTenantId,
        { triggerType: 'manual', triggerRef: `practice:${member.userId}:${intake.id}` },
      )
      if (result.status === 'failed' || !result.runId) throw new Error(result.error || 'The practice job could not be started')
      if (!jobIntakeRepository.markAssigned(intake.id, orgTenantId, result.runId)) {
        throw new Error('The practice job started but could not be saved')
      }
      return { runId: result.runId, reference: String(intake.payload.reference || reference), reused: false }
    } catch (error) {
      jobIntakeRepository.resetAssignment(intake.id, orgTenantId)
      throw error
    }
  }

  /** Cancels this person's open practice job. A real job is never touched. */
  public cancel(personalTenantId: string, orgTenantId: string): { cancelled: boolean } {
    const member = this.member(personalTenantId, orgTenantId)
    if (!member) throw new Error('You are not on this organisation')
    const result = DatabaseManager.getDatabase()
      .prepare(
        `UPDATE workflow_runs
            SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP
          WHERE tenant_id = ?
            AND json_extract(input, '$.practice') = 1
            AND json_extract(input, '$.practiceFor') = ?
            AND status NOT IN ('completed', 'cancelled', 'failed')`,
      )
      .run(orgTenantId, member.userId)
    return { cancelled: result.changes > 0 }
  }

  private intakeInput(userId: string, reference: string): JobIntakeInput {
    return {
      reference,
      description: 'Practice job. Walk the steps. Nothing is billed or paid.',
      location: 'Practice store',
      amount: 0,
      currency: 'GBP',
      practice: true,
      practiceFor: userId,
      sourceType: 'manual',
      attachments: [
        { filename: 'practice-photo.png', mediaType: 'image/png', contentBase64: PRACTICE_PNG },
        { filename: 'practice-note.pdf', mediaType: 'application/pdf', contentBase64: PRACTICE_PDF },
      ],
    }
  }

  private member(personalTenantId: string, orgTenantId: string): { userId: string; role: string } | undefined {
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT u.id AS userId, om.role
           FROM ssi_users u
           JOIN org_memberships om ON om.user_id = u.id
          WHERE u.tenant_id = ? AND om.org_tenant_id = ? AND om.status = 'active'`,
      )
      .get(personalTenantId, orgTenantId) as { userId?: string; role?: string } | undefined
    if (!row?.userId) return undefined
    return { userId: row.userId, role: String(row.role || '').toLowerCase() }
  }

  private openRun(userId: string, orgTenantId: string): { runId: string; reference: string } | undefined {
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT id, json_extract(input, '$.reference') AS reference
           FROM workflow_runs
          WHERE tenant_id = ?
            AND json_extract(input, '$.practice') = 1
            AND json_extract(input, '$.practiceFor') = ?
            AND status NOT IN ('completed', 'cancelled', 'failed')
          ORDER BY created_at DESC LIMIT 1`,
      )
      .get(orgTenantId, userId) as { id: string; reference?: string } | undefined
    if (!row) return undefined
    return { runId: row.id, reference: String(row.reference || 'PRACTICE') }
  }
}

export const practiceJobService = new PracticeJobService()
