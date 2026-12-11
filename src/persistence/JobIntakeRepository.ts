import { createHash, randomUUID } from 'crypto'

import type { ImportedJobDetails } from '../config/fieldDataImport'

import { intakeDedupeKey, operationsRegisterService } from '../services/OperationsRegisterService'
import { JOB_FILE_LIMITS, jobFileType } from '../services/integrations/jobEmailContent'
import { isPdfFile, readPdfQr } from '../services/integrations/poQrReader'
import { mailSubjectBare } from '../services/integrations/jobEmailParser'
import { getFile } from '../services/storage/FileStore'

import { normalizeStoreNumber } from './ContactRepository'
import { DatabaseManager } from './DatabaseManager'

export type JobIntakeStatus = 'pending' | 'assigning' | 'assigned'

/**
 * The bytes of a job's PO or email file, wherever they are kept: in the row, or in the file store
 * once moved there (migration 184 leaves an empty `content` and the `storage_key`). Null when the
 * store does not have it.
 */
export async function intakeFileBytes(row: { content?: Buffer | Uint8Array | null; storageKey?: string | null }): Promise<Buffer | null> {
  if (row.content && row.content.length) return Buffer.from(row.content)
  if (!row.storageKey) return null
  return (await getFile(row.storageKey))?.bytes ?? null
}

export interface JobIntakeAttachmentInput {
  filename: string
  mediaType: string
  contentBase64: string
}

export interface JobIntakeInput {
  reference?: string
  /** The client's store number: the job lands in that store's file. */
  storeNumber?: string
  /** The branch (depot) that covers the job. */
  branch?: string
  poNumber?: string
  problemType?: string
  description: string
  clientName?: string
  clientPhone?: string
  location?: string
  scheduledDate?: string
  amount?: number
  payoutAmount?: number
  currency: string
  vehicleReference?: string
  /** A van from the register; its registration becomes the vehicle reference. */
  vanId?: string
  /** Unplanned work the store called in. */
  callOut?: boolean
  /** Work outside normal hours, so the office can put it first. Read from the email's own words. */
  priority?: 'urgent' | 'out_of_hours' | 'normal'
  requireConcealedWorkPhoto?: boolean
  sourceType?: 'manual' | 'email' | 'import'
  /** A practice job uses the real steps and never bills, pays or counts. */
  practice?: boolean
  /** The person this practice job belongs to. */
  practiceFor?: string
  /** Name of the worker in the old system, for a job brought in from a file. Not a team member. */
  importedWorkerName?: string
  /** What the old system said about the job, kept so nothing in the file is lost. */
  importedDetails?: ImportedJobDetails
  sourceMessageId?: string
  sourceSender?: string
  sourceSubject?: string
  /** The mail conversation: later replies in it are kept on this job instead of becoming new jobs. */
  sourceConversationId?: string
  /** Someone corrected this job by hand. The mailbox read stops rewriting its store, PO, address and description. */
  detailsEdited?: boolean
  /** The purchase order or invoice the description and site were read from. Absent when no document could be read. */
  documentSource?: { file: string; kind: 'lidl_po' | 'hss_invoice'; accountNumber?: string }
  /** The order's Type and Model ("Signage", "Informative signage (signs, vinyls etc.)"). */
  jobType?: string
  jobModel?: string
  /** What the order asks the worker to do, in full. */
  jobInstructions?: string
  /** The order's own scope line. */
  scopeNote?: string
  /** What the order says the job needs. The office corrects the list on the job's Brief. */
  requiredMaterials?: Array<{ text: string; quantity?: string }>
  /** The office confirmed every material is gathered. Not a gate: a worker can still ask for more later. */
  materialsProvided?: { at: string; by?: string } | null
  /** Someone corrected the materials list by hand; a re-read of the order leaves it alone. */
  briefEdited?: boolean
  /** The order was read for its Type, Model and materials once (even when it had none). */
  briefChecked?: boolean
  /** Files in the email that were not kept (a type we do not read, or too large). Absent when none were left out. */
  sourceAttachmentsSkipped?: number
  /** The mailbox has already been asked again for this job's files. */
  /** Which reading of the email's files this job had (`EMAIL_FILES_READING`). `true` is the first one. */
  sourceFilesChecked?: boolean | number
  attachments?: JobIntakeAttachmentInput[]
}

export interface JobMailMessage {
  id: string
  direction: 'in' | 'out'
  sender?: string
  subject?: string
  bodyText?: string
  receivedAt: string
  webLink?: string
}

export interface JobIntakeRecord {
  id: string
  tenantId: string
  createdBy: string
  status: JobIntakeStatus
  payload: Omit<JobIntakeInput, 'attachments'>
  assignedTo?: string
  workflowRunId?: string
  assignmentAttempt: number
  /** The job or intake already booked for the same store and client reference. */
  duplicateOf?: string
  createdAt: string
  updatedAt: string
  attachments: Array<{
    id: string
    filename: string
    mediaType: string
    sizeBytes: number
    sha256: string
    createdAt: string
    /** The QR code printed on a PDF, read once when it arrived. */
    qrText?: string
  }>
}

const MAX_ATTACHMENT_BYTES = JOB_FILE_LIMITS.fileBytes
const MAX_TOTAL_ATTACHMENT_BYTES = JOB_FILE_LIMITS.totalBytes

type IntakeRow = {
  id: string
  tenantId: string
  createdBy: string
  status: JobIntakeStatus
  payloadJson: string
  assignedTo?: string
  workflowRunId?: string
  assignmentAttempt: number
  duplicateOf?: string
  createdAt: string
  updatedAt: string
}

const INTAKE_COLUMNS = `id, tenant_id AS tenantId, created_by AS createdBy, status, payload_json AS payloadJson,
  assigned_to AS assignedTo, workflow_run_id AS workflowRunId,
  assignment_attempt AS assignmentAttempt, duplicate_of AS duplicateOf, created_at AS createdAt,
  updated_at AS updatedAt`

/** The Brief's keys on the intake payload and on the run input. */
const BRIEF_KEYS = [
  'jobType',
  'jobModel',
  'jobInstructions',
  'scopeNote',
  'requiredMaterials',
  'materialsProvided',
  'briefEdited',
  'briefChecked',
] as const

/** What a read purchase order adds to the Brief. */
export interface BriefDocument {
  jobType?: string
  jobModel?: string
  instructions?: string
  scopeNote?: string
  requiredMaterials?: Array<{ text: string; quantity?: string }>
}

function cleanMaterials(list: Array<{ text?: unknown; quantity?: unknown }>): Array<{ text: string; quantity?: string }> {
  const seen = new Set<string>()
  const clean: Array<{ text: string; quantity?: string }> = []
  for (const item of list) {
    const text = String(item?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 160)
    const quantity = String(item?.quantity ?? '').trim().slice(0, 12)
    if (!text || seen.has(text.toLowerCase())) continue
    seen.add(text.toLowerCase())
    clean.push({ text, ...(quantity ? { quantity } : {}) })
  }
  return clean.slice(0, 30)
}

/**
 * What a read order sets on the Brief. The materials list is only replaced while nobody corrected
 * it by hand; a changed list is not confirmed any more.
 */
function briefFields(current: Record<string, any>, doc: BriefDocument): Record<string, any> {
  const fields: Record<string, any> = { briefChecked: true }
  if (doc.jobType) fields.jobType = doc.jobType
  if (doc.jobModel) fields.jobModel = doc.jobModel
  if (doc.instructions) fields.jobInstructions = doc.instructions
  if (doc.scopeNote) fields.scopeNote = doc.scopeNote
  if (!current.briefEdited && doc.requiredMaterials) {
    const next = cleanMaterials(doc.requiredMaterials)
    if (JSON.stringify(next) !== JSON.stringify(cleanMaterials(current.requiredMaterials || []))) {
      fields.requiredMaterials = next
      if (current.materialsProvided) fields.materialsProvided = null
    }
  }
  return fields
}

export class JobIntakeRepository {
  public create(
    tenantId: string,
    createdBy: string,
    input: JobIntakeInput,
    idempotencyKey?: string,
  ): JobIntakeRecord {
    const db = DatabaseManager.getDatabase()
    const id = randomUUID()
    const { attachments = [], ...rest } = input
    const storeNumber = normalizeStoreNumber(rest.storeNumber)
    const payload = { ...rest, ...(storeNumber ? { storeNumber } : {}) }
    const dedupeKey = intakeDedupeKey(storeNumber, payload.poNumber)
    const seen = new Set<string>()
    const decodedAttachments = attachments
      .map((attachment) => {
        const { bytes, mediaType } = this.decodeAttachment(attachment)
        return { attachment: { ...attachment, mediaType }, bytes, sha: createHash('sha256').update(bytes).digest('hex') }
      })
      .filter((entry) => !seen.has(entry.sha) && Boolean(seen.add(entry.sha)))
      .slice(0, JOB_FILE_LIMITS.files)
    if (decodedAttachments.reduce((total, entry) => total + entry.bytes.length, 0) > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new Error(`Source attachments must total less than ${MAX_TOTAL_ATTACHMENT_BYTES / 1024 / 1024} MB`)
    }
    const insert = db.transaction(() => {
      const existing = idempotencyKey
        ? (db
            .prepare(
              'SELECT id FROM job_intakes WHERE tenant_id = ? AND idempotency_key = ?',
            )
            .get(tenantId, idempotencyKey) as { id: string } | undefined)
        : input.sourceMessageId
          ? (db
              .prepare(
                'SELECT id FROM job_intakes WHERE tenant_id = ? AND source_message_id = ?',
              )
              .get(tenantId, input.sourceMessageId) as { id: string } | undefined)
          : undefined

      if (existing) return existing.id

      const repeat = dedupeKey
        ? operationsRegisterService.findBookedRepeat(tenantId, storeNumber, String(payload.poNumber || ''))
        : undefined
      db.prepare(
        `INSERT INTO job_intakes
          (id, tenant_id, created_by, payload_json, idempotency_key, source_message_id, dedupe_key, duplicate_of,
           source_conversation_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        tenantId,
        createdBy,
        JSON.stringify(payload),
        idempotencyKey || null,
        input.sourceMessageId || null,
        dedupeKey || null,
        repeat?.id || null,
        input.sourceConversationId || null,
      )

      const insertAttachment = db.prepare(
        `INSERT INTO job_intake_attachments
          (id, intake_id, tenant_id, filename, media_type, size_bytes, sha256, content)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const { attachment, bytes, sha } of decodedAttachments) {
        insertAttachment.run(randomUUID(), id, tenantId, attachment.filename, attachment.mediaType, bytes.length, sha, bytes)
      }
      return id
    })

    const intakeId = insert()
    if (decodedAttachments.length > 0) this.queuePoCodes(tenantId, intakeId)
    return this.getForTenant(intakeId, tenantId)!
  }

  /** Reads the code on each PDF that has not been looked at, off the request path. */
  private queuePoCodes(tenantId: string, intakeId: string): void {
    setImmediate(() => {
      void this.rememberPoCodes(tenantId, intakeId).catch(() => undefined)
    })
  }

  /**
   * Reads the QR code printed on each PDF of an intake that has not been looked at yet, saves it on
   * the file, and on the job's file list. A file is looked at once; the screens show what was saved.
   */
  public async rememberPoCodes(tenantId: string, intakeId: string): Promise<number> {
    const db = DatabaseManager.getDatabase()
    const rows = db
      .prepare(
        `SELECT id, filename, media_type AS mediaType FROM job_intake_attachments
         WHERE intake_id = ? AND tenant_id = ? AND qr_checked = 0`,
      )
      .all(intakeId, tenantId) as Array<{ id: string; filename: string; mediaType: string }>
    const found: Record<string, string> = {}
    for (const row of rows) {
      if (!isPdfFile(row.mediaType, row.filename)) {
        db.prepare(`UPDATE job_intake_attachments SET qr_checked = 1 WHERE id = ?`).run(row.id)
        continue
      }
      const file = db.prepare(`SELECT content, storage_key AS storageKey FROM job_intake_attachments WHERE id = ?`).get(row.id) as
        | { content: Buffer; storageKey: string | null }
        | undefined
      const bytes = file ? await intakeFileBytes(file).catch(() => null) : null
      // A stored file the store cannot give back right now is looked at on the next pass.
      if (!bytes && file?.storageKey) continue
      const text = bytes ? await readPdfQr(bytes) : undefined
      if (text === null) continue
      db.prepare(`UPDATE job_intake_attachments SET qr_text = ?, qr_checked = 1 WHERE id = ?`).run(text || null, row.id)
      if (text) found[row.id] = text
    }
    if (Object.keys(found).length === 0) return 0
    const intake = this.getForTenant(intakeId, tenantId)
    if (intake?.workflowRunId) this.syncPoCodesToRun(tenantId, intakeId, intake.workflowRunId)
    return Object.keys(found).length
  }

  /**
   * Copies any saved `qr_text` from `job_intake_attachments` onto `workflow_runs.input.sourceAttachments`
   * and triggers `rememberPoCodes` if any PDF attachment has not yet been checked. Safe to call after
   * `markAssigned` so an async `openQuietly` never races with `queuePoCodes`.
   */
  public syncPoCodesToRun(tenantId: string, intakeId: string, runId: string): boolean {
    if (!runId) return false
    const db = DatabaseManager.getDatabase()
    const rows = db
      .prepare(
        `SELECT id, qr_text AS qrText, qr_checked AS qrChecked, filename, media_type AS mediaType
           FROM job_intake_attachments
          WHERE intake_id = ? AND tenant_id = ?`,
      )
      .all(intakeId, tenantId) as Array<{
      id: string
      qrText?: string | null
      qrChecked?: number
      filename: string
      mediaType: string
    }>
    const found: Record<string, string> = {}
    let hasUncheckedPdf = false
    for (const row of rows) {
      if (row.qrText && String(row.qrText).trim()) found[row.id] = String(row.qrText).trim()
      if (!row.qrChecked && isPdfFile(row.mediaType, row.filename)) hasUncheckedPdf = true
    }
    if (Object.keys(found).length > 0) {
      const intake = this.getForTenant(intakeId, tenantId)
      this.patchRunInput(runId, (input) => {
        const files = Array.isArray(input.sourceAttachments) ? input.sourceAttachments : intake?.attachments || []
        input.sourceAttachments = files.map((file: Record<string, any>) =>
          file && found[file.id] ? { ...file, qrText: found[file.id] } : file,
        )
      })
    }
    if (hasUncheckedPdf) this.queuePoCodes(tenantId, intakeId)
    return Object.keys(found).length > 0
  }

  /** Intakes with a file not yet looked at for its code, oldest first. For the sweep after an update. */
  public intakesWithUncheckedFiles(limit = 200): Array<{ tenantId: string; intakeId: string }> {
    return DatabaseManager.getDatabase()
      .prepare(
        `SELECT DISTINCT tenant_id AS tenantId, intake_id AS intakeId FROM job_intake_attachments
         WHERE qr_checked = 0 ORDER BY created_at LIMIT ?`,
      )
      .all(limit) as Array<{ tenantId: string; intakeId: string }>
  }

  public listForTenant(tenantId: string, status?: JobIntakeStatus): JobIntakeRecord[] {
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT ${INTAKE_COLUMNS}
         FROM job_intakes WHERE tenant_id = ? ${status ? 'AND status = ?' : ''}
         ORDER BY created_at DESC LIMIT 200`,
      )
      .all(...(status ? [tenantId, status] : [tenantId])) as IntakeRow[]
    return rows.map((row) => this.toRecord(row))
  }

  public getForTenant(id: string, tenantId: string): JobIntakeRecord | undefined {
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT ${INTAKE_COLUMNS}
         FROM job_intakes WHERE id = ? AND tenant_id = ?`,
      )
      .get(id, tenantId) as IntakeRow | undefined
    return row ? this.toRecord(row) : undefined
  }

  public getAttachmentForTenant(id: string, attachmentId: string, tenantId: string) {
    return DatabaseManager.getDatabase()
      .prepare(
        `SELECT filename, media_type AS mediaType, size_bytes AS sizeBytes, sha256,
                content, storage_key AS storageKey, created_at AS createdAt
         FROM job_intake_attachments
         WHERE id = ? AND intake_id = ? AND tenant_id = ?`,
      )
      .get(attachmentId, id, tenantId) as
      | {
          filename: string
          mediaType: string
          sizeBytes: number
          sha256: string
          content: Buffer
          storageKey: string | null
          createdAt: string
        }
      | undefined
  }

  public resetStaleAssignment(id: string, tenantId: string): boolean {
    const result = DatabaseManager.getDatabase()
      .prepare(
        `UPDATE job_intakes
         SET status = 'pending', assigned_to = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND tenant_id = ? AND status = 'assigning'
           AND datetime(updated_at) < datetime('now', '-10 minutes')`,
      )
      .run(id, tenantId)
    return result.changes === 1
  }

  /** A null assignee opens the job with nobody on it yet; it waits on the Jobs list to be given out. */
  public beginAssignment(id: string, tenantId: string, assigneeId: string | null): number | undefined {
    const db = DatabaseManager.getDatabase()
    const begin = db.transaction(() => {
      const result = db
        .prepare(
          `UPDATE job_intakes
           SET status = 'assigning', assigned_to = ?, assignment_attempt = assignment_attempt + 1,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND tenant_id = ? AND status = 'pending'`,
        )
        .run(assigneeId, id, tenantId)
      if (result.changes !== 1) return undefined
      const row = db
        .prepare('SELECT assignment_attempt AS attempt FROM job_intakes WHERE id = ? AND tenant_id = ?')
        .get(id, tenantId) as { attempt: number }
      return row.attempt
    })
    return begin()
  }

  public markAssigned(id: string, tenantId: string, workflowRunId: string): boolean {
    const result = DatabaseManager.getDatabase()
      .prepare(
        `UPDATE job_intakes
         SET status = 'assigned', workflow_run_id = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND tenant_id = ? AND status = 'assigning'`,
      )
      .run(workflowRunId, id, tenantId)
    return result.changes === 1
  }

  /** Save details the dispatcher filled in before starting the job (price, van, store). */
  public updatePayload(id: string, tenantId: string, changes: Partial<Omit<JobIntakeInput, 'attachments'>>): void {
    const current = this.getForTenant(id, tenantId)
    if (!current || current.status !== 'pending') return
    const payload = { ...current.payload, ...changes }
    DatabaseManager.getDatabase()
      .prepare(
        `UPDATE job_intakes SET payload_json = ?, dedupe_key = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND tenant_id = ? AND status = 'pending'`,
      )
      .run(JSON.stringify(payload), intakeDedupeKey(payload.storeNumber, payload.poNumber) || null, id, tenantId)
  }

  /** The job that started a mail conversation, so replies in it stay on that job. */
  /**
   * The emailed job a new message belongs to, so a reply is not opened as a second job.
   * The same Outlook conversation matches first. Otherwise a reply matches the job with the same
   * order number or the same subject, and a purchase-order email matches a job that already has that order.
   */
  public findJobForIncomingMail(
    tenantId: string,
    mail: { conversationId?: string; poNumber?: string; replySubject?: string },
  ): { id: string } | undefined {
    const conversationId = String(mail.conversationId || '')
    if (conversationId) {
      const byConversation = this.findByConversation(tenantId, conversationId)
      if (byConversation) return byConversation
    }
    const poNumber = String(mail.poNumber || '').trim()
    const replySubject = String(mail.replySubject || '').trim().toLowerCase()
    if (!poNumber && !replySubject) return undefined
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT id,
                json_extract(payload_json, '$.poNumber') AS poNumber,
                json_extract(payload_json, '$.sourceSubject') AS sourceSubject
           FROM job_intakes
          WHERE tenant_id = ? AND json_extract(payload_json, '$.sourceType') = 'email'
          ORDER BY created_at ASC`,
      )
      .all(tenantId) as Array<{ id: string; poNumber?: string; sourceSubject?: string }>
    return rows.find((row) => {
      if (poNumber && String(row.poNumber || '') === poNumber) return true
      return Boolean(replySubject) && mailSubjectBare(String(row.sourceSubject || '')).toLowerCase() === replySubject
    })
  }

  public findByConversation(tenantId: string, conversationId: string): { id: string } | undefined {
    if (!conversationId) return undefined
    return DatabaseManager.getDatabase()
      .prepare(
        `SELECT id FROM job_intakes WHERE tenant_id = ? AND source_conversation_id = ?
          ORDER BY created_at ASC LIMIT 1`,
      )
      .get(tenantId, conversationId) as { id: string } | undefined
  }

  /** Keeps one email on a job's thread. False when that email is already there. */
  public addMailMessage(
    tenantId: string,
    intakeId: string,
    message: Omit<JobMailMessage, 'id'> & { internetMessageId: string; conversationId?: string },
  ): boolean {
    const result = DatabaseManager.getDatabase()
      .prepare(
        `INSERT INTO job_mail_messages
           (id, org_tenant_id, intake_id, conversation_id, internet_message_id, direction, sender, subject, body_text,
            received_at, web_link)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (org_tenant_id, internet_message_id) DO NOTHING`,
      )
      .run(
        randomUUID(),
        tenantId,
        intakeId,
        message.conversationId || null,
        message.internetMessageId.slice(0, 500),
        message.direction,
        message.sender?.slice(0, 320) || null,
        message.subject?.slice(0, 500) || null,
        message.bodyText?.slice(0, 8000) || null,
        message.receivedAt,
        message.webLink || null,
      )
    return result.changes === 1
  }

  /** Outlook ids of the emails already kept on a job, so a later read can fetch the files search left out. */
  public mailInternetIds(tenantId: string, intakeId: string): string[] {
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT internet_message_id AS internetMessageId FROM job_mail_messages
          WHERE org_tenant_id = ? AND intake_id = ? ORDER BY datetime(received_at) ASC LIMIT 40`,
      )
      .all(tenantId, intakeId) as Array<{ internetMessageId?: string }>
    return rows.map((row) => String(row.internetMessageId || '')).filter(Boolean)
  }

  public mailThread(tenantId: string, intakeId: string): JobMailMessage[] {
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT id, direction, sender, subject, body_text AS bodyText, received_at AS receivedAt, web_link AS webLink
           FROM job_mail_messages WHERE org_tenant_id = ? AND intake_id = ?
          ORDER BY datetime(received_at) ASC, received_at ASC LIMIT 200`,
      )
      .all(tenantId, intakeId) as Array<Record<string, string | null>>
    return rows.map((row) => ({
      id: String(row.id),
      direction: row.direction === 'out' ? 'out' : 'in',
      sender: row.sender || undefined,
      subject: row.subject || undefined,
      bodyText: row.bodyText || undefined,
      receivedAt: String(row.receivedAt),
      webLink: row.webLink || undefined,
    }))
  }

  /** The Outlook ids of one kept email, to answer it in the same conversation. */
  public mailMessageRef(
    tenantId: string,
    messageId: string,
  ): { internetMessageId: string; conversationId?: string } | undefined {
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT internet_message_id AS internetMessageId, conversation_id AS conversationId
           FROM job_mail_messages WHERE org_tenant_id = ? AND id = ?`,
      )
      .get(tenantId, messageId) as { internetMessageId?: string; conversationId?: string | null } | undefined
    if (!row?.internetMessageId) return undefined
    return { internetMessageId: row.internetMessageId, conversationId: row.conversationId || undefined }
  }

  /** The saved file with these exact contents on this job's intake, if there is one. */
  public attachmentIdBySha(tenantId: string, intakeId: string, sha256: string): string | undefined {
    const row = DatabaseManager.getDatabase()
      .prepare(`SELECT id FROM job_intake_attachments WHERE tenant_id = ? AND intake_id = ? AND sha256 = ? LIMIT 1`)
      .get(tenantId, intakeId, sha256) as { id?: string } | undefined
    return row?.id
  }

  /**
   * Files found on an email after the job was opened. The same file (same contents) is not added twice.
   * The open job's copy of the file list is updated, so Documents and Photos see it.
   */
  public addAttachments(tenantId: string, intakeId: string, attachments: JobIntakeAttachmentInput[]): number {
    const current = this.getForTenant(intakeId, tenantId)
    if (!current || attachments.length === 0) return 0
    const known = new Set(current.attachments.map((file) => file.sha256))
    let total = current.attachments.reduce((sum, file) => sum + Number(file.sizeBytes || 0), 0)
    const fresh: Array<{ attachment: JobIntakeAttachmentInput; bytes: Buffer; sha: string; id: string }> = []
    for (const attachment of attachments) {
      if (current.attachments.length + fresh.length >= JOB_FILE_LIMITS.files) break
      let decoded: { bytes: Buffer; mediaType: string }
      try {
        decoded = this.decodeAttachment(attachment)
      } catch {
        continue
      }
      const sha = createHash('sha256').update(decoded.bytes).digest('hex')
      if (known.has(sha) || total + decoded.bytes.length > MAX_TOTAL_ATTACHMENT_BYTES) continue
      known.add(sha)
      total += decoded.bytes.length
      fresh.push({ attachment: { ...attachment, mediaType: decoded.mediaType }, bytes: decoded.bytes, sha, id: randomUUID() })
    }
    if (fresh.length === 0) return 0
    const db = DatabaseManager.getDatabase()
    const insert = db.prepare(
      `INSERT INTO job_intake_attachments
        (id, intake_id, tenant_id, filename, media_type, size_bytes, sha256, content)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    const added = fresh.map((item) => {
      insert.run(item.id, intakeId, tenantId, item.attachment.filename, item.attachment.mediaType, item.bytes.length, item.sha, item.bytes)
      return {
        id: item.id,
        filename: item.attachment.filename,
        mediaType: item.attachment.mediaType,
        sizeBytes: item.bytes.length,
        sha256: item.sha,
        createdAt: new Date().toISOString(),
      }
    })
    this.patchRunInput(current.workflowRunId, (input) => {
      const files = Array.isArray(input.sourceAttachments) ? input.sourceAttachments : current.attachments
      input.sourceAttachments = [...files, ...added]
    })
    this.queuePoCodes(tenantId, intakeId)
    return added.length
  }

  /**
   * What a purchase order or HSS invoice on the job said. A job the office has corrected by hand
   * is left as they corrected it. The job list reads the same fields off the run.
   */
  public applyDocument(
    tenantId: string,
    intakeId: string,
    doc: {
      description: string
      poNumber?: string
      storeNumber?: string
      siteAddress?: string
      siteContactPhone?: string
      customerName?: string
      source: string
      kind: 'lidl_po' | 'hss_invoice'
      accountNumber?: string
    } & BriefDocument,
  ): boolean {
    const current = this.getForTenant(intakeId, tenantId)
    if (!current || current.payload.detailsEdited) return false
    const payload: Record<string, any> = {
      ...current.payload,
      ...briefFields(current.payload, doc),
      description: doc.description.slice(0, 4000),
      documentSource: {
        file: doc.source,
        kind: doc.kind,
        ...(doc.accountNumber ? { accountNumber: doc.accountNumber } : {}),
      },
    }
    if (doc.poNumber) payload.poNumber = doc.poNumber
    if (doc.storeNumber) payload.storeNumber = doc.storeNumber
    if (doc.siteAddress) payload.location = doc.siteAddress
    if (doc.siteContactPhone) payload.clientPhone = doc.siteContactPhone
    if (doc.customerName) payload.clientName = doc.customerName
    DatabaseManager.getDatabase()
      .prepare(`UPDATE job_intakes SET payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?`)
      .run(JSON.stringify(payload), intakeId, tenantId)
    this.patchRunInput(
      current.workflowRunId,
      (input) => {
        input.description = payload.description
        input.documentSource = payload.documentSource
        for (const key of ['poNumber', 'storeNumber', 'location', 'clientPhone', 'clientName', ...BRIEF_KEYS] as const) {
          if (payload[key] !== undefined) input[key] = payload[key]
        }
        if (payload.clientPhone) input.customerMsisdn = payload.clientPhone
      },
      ['documentSource', 'poNumber', 'storeNumber', 'location', 'clientPhone', 'clientName', 'customerMsisdn', ...BRIEF_KEYS],
    )
    return true
  }

  /**
   * The order's Type, Model, instructions and materials, put on a job that was read before they were
   * kept. Nothing else on the job changes, so a description or address the office corrected stays.
   * The job is marked as read even when the order named no materials, so it is not read again.
   */
  public applyBrief(tenantId: string, intakeId: string, doc: BriefDocument): boolean {
    const current = this.getForTenant(intakeId, tenantId)
    if (!current) return false
    const payload: Record<string, any> = { ...current.payload, ...briefFields(current.payload, doc) }
    DatabaseManager.getDatabase()
      .prepare(`UPDATE job_intakes SET payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?`)
      .run(JSON.stringify(payload), intakeId, tenantId)
    this.patchRunInput(
      current.workflowRunId,
      (input) => {
        for (const key of BRIEF_KEYS) if (payload[key] !== undefined) input[key] = payload[key]
      },
      [...BRIEF_KEYS],
    )
    return true
  }

  /**
   * The office corrects what a job needs (the list) or confirms it is all gathered. Works on a job
   * from an email or one made by hand. The list is kept as typed from then on.
   */
  public saveJobBrief(
    tenantId: string,
    jobId: string,
    change: { requiredMaterials?: Array<{ text?: unknown; quantity?: unknown }>; materialsProvided?: boolean },
    by?: string,
  ): { requiredMaterials: Array<{ text: string; quantity?: string }>; materialsProvided: { at: string; by?: string } | null } {
    const db = DatabaseManager.getDatabase()
    const intakeRow = db
      .prepare(
        `SELECT id, workflow_run_id AS workflowRunId, payload_json AS payload
           FROM job_intakes WHERE tenant_id = ? AND (id = ? OR workflow_run_id = ?)`,
      )
      .get(tenantId, jobId, jobId) as { id: string; workflowRunId?: string; payload: string } | undefined
    const runId = intakeRow?.workflowRunId || jobId
    const run = db
      .prepare(`SELECT id, status, input FROM workflow_runs WHERE id = ? AND tenant_id = ?`)
      .get(runId, tenantId) as { id: string; status?: string; input?: string } | undefined
    if (!intakeRow && !run) throw new Error('Job not found')
    if (run && ['completed', 'cancelled', 'reconciled', 'failed'].includes(String(run.status || '').toLowerCase())) {
      throw new Error('A finished job keeps the materials it was done with.')
    }
    const payload = intakeRow ? (JSON.parse(intakeRow.payload || '{}') as Record<string, any>) : {}
    const before = run?.input ? (JSON.parse(run.input) as Record<string, any>) : payload
    const next: Record<string, any> = {}
    if (change.requiredMaterials !== undefined) {
      if (!Array.isArray(change.requiredMaterials)) throw new Error('The materials must be a list.')
      next.requiredMaterials = cleanMaterials(change.requiredMaterials)
      next.briefEdited = true
    }
    if (change.materialsProvided !== undefined) {
      next.materialsProvided = change.materialsProvided
        ? { at: new Date().toISOString(), ...(by ? { by } : {}) }
        : null
    }
    // A changed list is no longer confirmed: someone has to look at it again.
    if (next.requiredMaterials && change.materialsProvided === undefined) {
      const was = JSON.stringify(cleanMaterials(before.requiredMaterials || []))
      if (was !== JSON.stringify(next.requiredMaterials)) next.materialsProvided = null
    }
    Object.assign(payload, next)
    for (const key of Object.keys(next)) if (payload[key] === null) delete payload[key]
    if (intakeRow) {
      db.prepare(`UPDATE job_intakes SET payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?`).run(
        JSON.stringify(payload),
        intakeRow.id,
        tenantId,
      )
    }
    this.patchRunInput(
      run?.id,
      (input) => {
        for (const key of Object.keys(next)) {
          if (next[key] === null) delete input[key]
          else input[key] = next[key]
        }
      },
      [...BRIEF_KEYS],
    )
    const after = run?.id
      ? (JSON.parse((db.prepare(`SELECT input FROM workflow_runs WHERE id = ?`).get(run.id) as { input?: string }).input || '{}') as Record<string, any>)
      : payload
    return {
      requiredMaterials: cleanMaterials(after.requiredMaterials || []),
      materialsProvided: after.materialsProvided || null,
    }
  }

  /** The email's own description, on the intake and on the job the list reads. */
  public replaceEmailDescription(tenantId: string, intakeId: string, description: string): boolean {
    const current = this.getForTenant(intakeId, tenantId)
    const next = description.trim().slice(0, 4000)
    if (!current || !next || current.payload.description === next) return false
    const payload = { ...current.payload, description: next }
    DatabaseManager.getDatabase()
      .prepare(`UPDATE job_intakes SET payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?`)
      .run(JSON.stringify(payload), intakeId, tenantId)
    this.patchRunInput(current.workflowRunId, (input) => {
      input.description = next
    })
    return true
  }

  /** The email said the work is out of hours. A priority already on the job (urgent, normal) is left alone. */
  public markOutOfHours(tenantId: string, intakeId: string): boolean {
    const current = this.getForTenant(intakeId, tenantId)
    if (!current || current.payload.priority || (current.payload as Record<string, any>).detailsEdited) return false
    const payload = { ...current.payload, priority: 'out_of_hours' as const }
    DatabaseManager.getDatabase()
      .prepare(`UPDATE job_intakes SET payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?`)
      .run(JSON.stringify(payload), intakeId, tenantId)
    this.patchRunInput(current.workflowRunId, (input) => {
      if (!input.priority) input.priority = 'out_of_hours'
    })
    return true
  }

  /**
   * Store, PO and site read again from the job's email under a corrected rule. `location: null`
   * removes an address that was the sender's signature, not the site.
   */
  public replaceEmailFields(
    tenantId: string,
    intakeId: string,
    fields: { storeNumber?: string; poNumber?: string; location?: string | null; clientPhone?: string | null },
  ): boolean {
    const current = this.getForTenant(intakeId, tenantId)
    if (!current) return false
    const payload: Record<string, any> = { ...current.payload }
    let changed = false
    for (const key of ['storeNumber', 'poNumber', 'location', 'clientPhone'] as const) {
      if (!(key in fields)) continue
      const next = fields[key] ?? undefined
      if ((payload[key] ?? undefined) === next) continue
      if (next === undefined) delete payload[key]
      else payload[key] = next
      changed = true
    }
    if (!changed) return false
    DatabaseManager.getDatabase()
      .prepare(`UPDATE job_intakes SET payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?`)
      .run(JSON.stringify(payload), intakeId, tenantId)
    this.patchRunInput(current.workflowRunId, (input) => {
      for (const key of ['storeNumber', 'poNumber', 'location', 'clientPhone'] as const) {
        if (payload[key] === undefined) delete input[key]
        else input[key] = payload[key]
      }
      if ('clientPhone' in fields) {
        if (payload.clientPhone) input.customerMsisdn = payload.clientPhone
        else delete input.customerMsisdn
      }
    }, ['storeNumber', 'poNumber', 'location', 'clientPhone', 'customerMsisdn'])
    return true
  }

  /**
   * What the office typed onto a job after the email was read. Empty clears a value. A finished job is left
   * as it was done, except the client and billing fields the client billing section saves (`billing`).
   * Sets `detailsEdited`, so the next mailbox read does not put the email's reading back.
   */
  public saveJobDetails(
    tenantId: string,
    jobId: string,
    fields: {
      storeNumber?: string | null
      poNumber?: string | null
      clientName?: string | null
      clientPhone?: string | null
      location?: string | null
      description?: string | null
      scheduledDate?: string | null
      amount?: number | null
      currency?: string | null
    },
    options: { billing?: boolean } = {},
  ): void {
    const keys = ['storeNumber', 'poNumber', 'clientName', 'clientPhone', 'location', 'description', 'scheduledDate'] as const
    const money = ['amount', 'currency'] as const
    if (![...keys, ...money].some((key) => key in fields)) return
    if (options.billing && keys.some((key) => key in fields && !['clientName', 'clientPhone'].includes(key))) {
      throw new Error('Client billing saves only the client and billing fields.')
    }
    const db = DatabaseManager.getDatabase()
    const intakeRow = db
      .prepare(
        `SELECT id, workflow_run_id AS workflowRunId, payload_json AS payload
           FROM job_intakes WHERE tenant_id = ? AND (id = ? OR workflow_run_id = ?)`,
      )
      .get(tenantId, jobId, jobId) as { id: string; workflowRunId?: string; payload: string } | undefined
    const runId = intakeRow?.workflowRunId || jobId
    const run = db
      .prepare(`SELECT id, status, input FROM workflow_runs WHERE id = ? AND tenant_id = ?`)
      .get(runId, tenantId) as { id: string; status?: string; input?: string } | undefined
    if (!intakeRow && !run) throw new Error('Job not found')
    const status = String(run?.status || '').toLowerCase()
    if (run && (options.billing ? status === 'cancelled' : ['completed', 'cancelled', 'reconciled', 'failed'].includes(status))) {
      throw new Error(options.billing ? 'This job was cancelled' : 'A finished job keeps the details it was done with.')
    }
    if ('amount' in fields && fields.amount !== null && fields.amount !== undefined) {
      const amount = Number(fields.amount)
      if (!Number.isFinite(amount) || amount < 0) throw new Error('The amount must be zero or more.')
    }
    if (fields.currency && !/^[A-Z]{3}$/.test(String(fields.currency).trim().toUpperCase())) {
      throw new Error('Currency must be a three-letter code.')
    }
    if (fields.scheduledDate) {
      const day = String(fields.scheduledDate).trim()
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T12:00:00Z`))) {
        throw new Error('Choose the day of the visit.')
      }
    }
    const payload = intakeRow ? (JSON.parse(intakeRow.payload || '{}') as Record<string, any>) : {}
    const limits: Record<(typeof keys)[number], number> = {
      storeNumber: 40,
      poNumber: 40,
      clientName: 200,
      clientPhone: 40,
      location: 500,
      description: 4000,
      scheduledDate: 20,
    }
    for (const key of keys) {
      if (!(key in fields)) continue
      const raw = fields[key]
      if (raw === undefined) continue
      const next = String(raw ?? '').trim()
      if (next.length > limits[key]) throw new Error(`${key} is too long.`)
      if (key === 'poNumber' && next && !/\d/.test(next)) throw new Error('A PO number needs a digit.')
      if (!next) delete payload[key]
      else if (key === 'storeNumber') payload[key] = normalizeStoreNumber(next).replace(/[-\/]+$/, '').replace(/^GB0*(\d{1,5})$/i, '$1')
      else payload[key] = next
    }
    if ('poNumber' in fields && payload.poNumber && payload.reference && payload.reference !== payload.poNumber) {
      const previous = String(JSON.parse(intakeRow?.payload || '{}').poNumber || '')
      if (previous && payload.reference === previous) payload.reference = payload.poNumber
    }
    if ('clientPhone' in fields) {
      if (payload.clientPhone) payload.customerMsisdn = payload.clientPhone
      else delete payload.customerMsisdn
    }
    if ('amount' in fields && fields.amount !== undefined) {
      const amount = Math.round(Number(fields.amount) * 100) / 100
      if (fields.amount === null || !(amount > 0)) delete payload.amount
      else payload.amount = amount
    }
    if (fields.currency) payload.currency = String(fields.currency).trim().toUpperCase()
    payload.detailsEdited = true
    if (intakeRow) {
      db.prepare(`UPDATE job_intakes SET payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?`).run(
        JSON.stringify(payload),
        intakeRow.id,
        tenantId,
      )
    }
    const carried = [...keys, ...money.filter((key) => fields[key] !== undefined && fields[key] !== ''), 'customerMsisdn', 'reference']
    this.patchRunInput(run?.id, (input) => {
      for (const key of keys) {
        if (!(key in fields)) continue
        if (payload[key] === undefined) delete input[key]
        else input[key] = payload[key]
      }
      if ('amount' in fields && fields.amount !== undefined) {
        if (payload.amount === undefined) delete input.amount
        else input.amount = payload.amount
      }
      if (fields.currency) input.currency = payload.currency
      if ('clientPhone' in fields) {
        if (payload.clientPhone) input.customerMsisdn = payload.clientPhone
        else delete input.customerMsisdn
      }
      if ('poNumber' in fields && payload.reference) input.reference = payload.reference
    }, carried)
  }

  /**
   * The office changed the store, site or day on the job. Copy what the run now says onto the intake
   * and stop the mailbox read putting the email's reading back.
   */
  public keepOfficeEditsFromRun(tenantId: string, runId: string): void {
    const run = DatabaseManager.getDatabase()
      .prepare(`SELECT input FROM workflow_runs WHERE id = ? AND tenant_id = ?`)
      .get(runId, tenantId) as { input?: string } | undefined
    if (!run?.input) return
    const input = JSON.parse(run.input) as Record<string, string | undefined>
    this.keepOfficeEdits(tenantId, runId, {
      storeNumber: input.storeNumber ?? null,
      location: input.location ?? null,
      scheduledDate: input.scheduledDate ?? null,
    })
  }

  /** The office changed this job. Copy those values onto the intake and stop the mailbox read rewriting them. */
  public keepOfficeEdits(tenantId: string, runId: string, fields: Record<string, string | null | undefined>): void {
    const row = DatabaseManager.getDatabase()
      .prepare(`SELECT id, payload_json AS payload FROM job_intakes WHERE tenant_id = ? AND workflow_run_id = ?`)
      .get(tenantId, runId) as { id: string; payload: string } | undefined
    if (!row) return
    const payload = JSON.parse(row.payload || '{}') as Record<string, any>
    for (const [key, value] of Object.entries(fields)) {
      const next = String(value ?? '').trim()
      if (!next) delete payload[key]
      else payload[key] = next
    }
    payload.detailsEdited = true
    DatabaseManager.getDatabase()
      .prepare(`UPDATE job_intakes SET payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?`)
      .run(JSON.stringify(payload), row.id, tenantId)
  }

  /** So a mailbox read does not ask Graph again for a job whose files were already checked. */
  public markEmailFilesChecked(tenantId: string, intakeId: string, reading: number): void {
    const current = this.getForTenant(intakeId, tenantId)
    if (!current || Number(current.payload.sourceFilesChecked || 0) >= reading) return
    const payload = { ...current.payload, sourceFilesChecked: reading }
    DatabaseManager.getDatabase()
      .prepare(`UPDATE job_intakes SET payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?`)
      .run(JSON.stringify(payload), intakeId, tenantId)
  }

  private patchRunInput(runId: string | undefined, change: (input: Record<string, any>) => void, alsoKeys: string[] = []): void {
    if (!runId) return
    const db = DatabaseManager.getDatabase()
    const row = db.prepare(`SELECT input, output FROM workflow_runs WHERE id = ?`).get(runId) as
      | { input?: string; output?: string }
      | undefined
    if (!row) return
    const input = row.input ? (JSON.parse(row.input) as Record<string, any>) : {}
    change(input)
    let output = row.output
    if (output) {
      const state = JSON.parse(output) as Record<string, any>
      if (state.workflowInput && typeof state.workflowInput === 'object') {
        state.workflowInput = { ...state.workflowInput, description: input.description, sourceAttachments: input.sourceAttachments }
        for (const key of alsoKeys) {
          if (input[key] === undefined) delete state.workflowInput[key]
          else state.workflowInput[key] = input[key]
        }
        output = JSON.stringify(state)
      }
    }
    db.prepare(`UPDATE workflow_runs SET input = ?, output = ? WHERE id = ?`).run(JSON.stringify(input), output ?? null, runId)
  }

  public resetAssignment(id: string, tenantId: string): void {
    DatabaseManager.getDatabase()
      .prepare(
        `UPDATE job_intakes
         SET status = 'pending', assigned_to = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND tenant_id = ? AND status = 'assigning'`,
      )
      .run(id, tenantId)
  }

  private toRecord(row: IntakeRow): JobIntakeRecord {
    const attachments = DatabaseManager.getDatabase()
      .prepare(
        `SELECT id, filename, media_type AS mediaType, size_bytes AS sizeBytes, sha256,
                created_at AS createdAt, qr_text AS qrText
         FROM job_intake_attachments WHERE intake_id = ? AND tenant_id = ? ORDER BY created_at`,
      )
      .all(row.id, row.tenantId) as Array<JobIntakeRecord['attachments'][number] & { qrText?: string | null }>
    for (const file of attachments) if (!file.qrText) delete file.qrText
    return {
      id: row.id,
      tenantId: row.tenantId,
      createdBy: row.createdBy,
      status: row.status,
      payload: JSON.parse(row.payloadJson),
      assignedTo: row.assignedTo,
      workflowRunId: row.workflowRunId,
      assignmentAttempt: row.assignmentAttempt,
      duplicateOf: row.duplicateOf || undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      attachments,
    }
  }

  /** The file's bytes and the type they really are (see `jobFileType`). */
  private decodeAttachment(attachment: JobIntakeAttachmentInput): { bytes: Buffer; mediaType: string } {
    if (!attachment.filename.trim() || attachment.filename.length > 255) {
      throw new Error('Attachment filename must be between 1 and 255 characters')
    }
    // A regex over a whole file overflows the stack on a large attachment. Check the alphabet in a loop.
    const compact = attachment.contentBase64.replace(/\s+/g, '')
    if (!compact || compact.length % 4 !== 0) throw new Error('Attachment data is not valid base64')
    for (let i = 0; i < compact.length; i += 1) {
      const code = compact.charCodeAt(i)
      const alphabet =
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        (code >= 48 && code <= 57) ||
        code === 43 ||
        code === 47
      const padding = code === 61 && i >= compact.length - 2
      if (!alphabet && !padding) throw new Error('Attachment data is not valid base64')
    }
    const bytes = Buffer.from(compact, 'base64')
    if (!bytes.length || bytes.length > MAX_ATTACHMENT_BYTES) {
      throw new Error(`Each attachment must be smaller than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`)
    }
    const mediaType = jobFileType(attachment.filename, attachment.mediaType, bytes)
    if (!mediaType) throw new Error('Attachment file type is not supported')
    return { bytes, mediaType }
  }
}

export const jobIntakeRepository = new JobIntakeRepository()
