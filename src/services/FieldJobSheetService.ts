/**
 * What the office sets up for field jobs, and what the worker fills in on site:
 *  - rate cards: priced lines the office picks to build a client price;
 *  - job sheets: per problem type, the checks, measurements and notes a worker records;
 *  - on a job: the filled-in sheet with the items used, and the store person's signature;
 *  - files the office adds to a step for someone who could not (a photo, a PO, a receipt).
 *
 * The sheet, the signature and those files live in the job run's state (`jobSheet`,
 * `storeSignature`, `stageAttachments`), next to the photos and the failed visits, so the job card,
 * the audit trail and the client's job page read one record. None of them moves a step, except
 * that files added to the very photo or receipt step a job is waiting at can finish it, through
 * the same resume the worker's phone uses.
 */

import { createHash, randomUUID } from 'crypto'

import { jobIntakeRepository } from '../persistence/JobIntakeRepository'
import { readPoDocument } from './integrations/poDocumentReader'
import { readPdfQr } from './integrations/poQrReader'

import {
  DEFAULT_JOB_SHEET,
  jobSheetItemsError,
  type JobSheetAnswer,
  type JobSheetItem,
  type JobSheetMaterial,
  type JobSheetRecord,
  type RateCard,
  type StoreSignature,
} from '../config/jobSheet'
import { checkedSignature } from '../config/signature'
import {
  EVIDENCE_PHASE_FOR_STAGE,
  STAGE_ATTACHMENT_MAX_BYTES,
  STAGE_ATTACHMENT_MAX_FILES,
  STAGE_ATTACHMENT_TYPES,
  isStageAttachmentPurpose,
  stageAttachmentsOf,
  waitingEvidenceStage,
  type StageAttachment,
  type StageAttachmentInput,
  type StageAttachmentResult,
} from '../config/stageAttachment'
import {
  checkedInvoiceId,
  checkedInvoiceNumber,
  checkedInvoiceProvider,
  invoiceKeptLine,
  invoiceProviderLabel,
  jobClientInvoiceOf,
  officeMayRecordClientInvoice,
  type ClientBillingInput,
  type InvoiceProvider,
  type JobClientBillingResult,
  type JobClientInvoice,
  type JobInvoiceMoneyIn,
  type OutsideInvoiceInput,
} from '../config/jobClientInvoice'
import { isConnectedProvider } from '../config/connectedCapabilities'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { workflowRunRepository } from '../persistence/WorkflowRunRepository'

import { businessTransactionService } from './BusinessTransactionService'
import { paymentLinkService } from './PaymentLinkService'
import { ReconciliationService } from './ReconciliationService'
import { workEventService } from './WorkEventService'
import { jobEventReference } from './WorkflowAuditService'
import { storedFileBytes } from './storage/storedFiles'

function parseJson(value: unknown): Record<string, any> {
  if (!value || typeof value !== 'string') return {}
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function clean(value: unknown, max = 200): string {
  return String(value ?? '')
    .trim()
    .slice(0, max)
}

const CLOSED_STAGES = new Set(['CANCELLED', 'REVOKED'])
/** How long adding a PO waits for its code to be read before it answers and reads on. */
const PO_READ_IN_REQUEST_MS = 8000

export class FieldJobSheetService {
  private get db() {
    return DatabaseManager.getDatabase()
  }

  // ─── Rate cards ────────────────────────────────────────────────────────

  public listRateCards(orgTenantId: string, includeArchived = false): RateCard[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, unit, unit_price AS unitPrice, currency, problem_type AS problemType, active
           FROM org_rate_cards WHERE org_tenant_id = ? ${includeArchived ? '' : 'AND active = 1'}
          ORDER BY name`,
      )
      .all(orgTenantId) as Array<Omit<RateCard, 'active'> & { active: number; problemType?: string | null }>
    return rows.map((row) => ({ ...row, problemType: row.problemType || undefined, active: row.active === 1 }))
  }

  public saveRateCard(
    orgTenantId: string,
    input: { id?: string; name?: string; unit?: string; unitPrice?: number; currency?: string; problemType?: string; active?: boolean },
  ): RateCard {
    const existing = input.id ? this.listRateCards(orgTenantId, true).find((card) => card.id === input.id) : undefined
    if (input.id && !existing) throw new Error('Rate not found')
    const name = clean(input.name ?? existing?.name, 160)
    if (!name) throw new Error('Name the rate (for example "Call-out" or "Labour per hour")')
    const unitPrice = Number(input.unitPrice ?? existing?.unitPrice)
    if (!Number.isFinite(unitPrice) || unitPrice < 0) throw new Error('The price must be zero or more')
    const currency = clean(input.currency ?? existing?.currency ?? 'USD', 3).toUpperCase()
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Currency must be a three-letter code')
    const unit = clean(input.unit ?? existing?.unit ?? 'each', 40) || 'each'
    const problemType = clean(input.problemType ?? existing?.problemType, 120)
    const active = input.active ?? existing?.active ?? true
    const id = existing?.id || randomUUID()
    const taken = this.listRateCards(orgTenantId, true).some(
      (card) => card.id !== id && card.name.toLowerCase() === name.toLowerCase(),
    )
    if (taken) throw new Error(`"${name}" is already saved`)
    try {
      this.db
        .prepare(
          `INSERT INTO org_rate_cards (id, org_tenant_id, name, unit, unit_price, currency, problem_type, active)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET name = excluded.name, unit = excluded.unit, unit_price = excluded.unit_price,
             currency = excluded.currency, problem_type = excluded.problem_type, active = excluded.active,
             updated_at = CURRENT_TIMESTAMP`,
        )
        .run(id, orgTenantId, name, unit, unitPrice, currency, problemType || null, active ? 1 : 0)
    } catch (error) {
      const message = error instanceof Error ? error.message : String((error as { message?: unknown } | null)?.message ?? error)
      if (/UNIQUE/i.test(message)) throw new Error(`"${name}" is already saved`)
      throw error
    }
    return this.listRateCards(orgTenantId, true).find((card) => card.id === id)!
  }

  // ─── Job sheets per problem type ───────────────────────────────────────

  public listSheets(orgTenantId: string): Array<{ problemType: string; items: JobSheetItem[] }> {
    const rows = this.db
      .prepare(`SELECT problem_type AS problemType, items_json AS itemsJson FROM org_job_sheets WHERE org_tenant_id = ? ORDER BY problem_type`)
      .all(orgTenantId) as Array<{ problemType: string; itemsJson: string }>
    return rows.map((row) => ({ problemType: row.problemType, items: JSON.parse(row.itemsJson) }))
  }

  /** The sheet for a problem type, or the general one when the office has not set one. */
  public sheetFor(orgTenantId: string, problemType?: string): { problemType?: string; items: JobSheetItem[]; general: boolean } {
    const key = clean(problemType, 120).toLowerCase()
    const match = key ? this.listSheets(orgTenantId).find((sheet) => sheet.problemType.toLowerCase() === key) : undefined
    return match ? { problemType: match.problemType, items: match.items, general: false } : { items: DEFAULT_JOB_SHEET, general: true }
  }

  public saveSheet(orgTenantId: string, problemType: string, items: JobSheetItem[]): { problemType: string; items: JobSheetItem[] } {
    const type = clean(problemType, 120)
    if (!type) throw new Error('Say which problem type this sheet is for')
    const error = jobSheetItemsError(items)
    if (error) throw new Error(error)
    const tidy = items.map((item) => ({
      id: item.id,
      label: clean(item.label, 160),
      kind: item.kind,
      ...(item.kind === 'measure' && clean(item.unit, 20) ? { unit: clean(item.unit, 20) } : {}),
      ...(item.required ? { required: true } : {}),
    }))
    this.db
      .prepare(
        `INSERT INTO org_job_sheets (id, org_tenant_id, problem_type, items_json) VALUES (?, ?, ?, ?)
         ON CONFLICT (org_tenant_id, problem_type) DO UPDATE SET items_json = excluded.items_json, updated_at = CURRENT_TIMESTAMP`,
      )
      .run(randomUUID(), orgTenantId, type, JSON.stringify(tidy))
    return { problemType: type, items: tidy }
  }

  /**
   * Purchase orders that arrived before their code was read on arrival: the emailed PDFs and the
   * ones the office added to a step. Each file is looked at once and the code saved with it.
   */
  /**
   * Reads the office-added PO PDFs: the QR code onto each file, and the order's details onto a job made by hand
   * (only the fields still empty). The input is read again just before it is written.
   */
  private async readAddedPo(orgTenantId: string, runId: string, fresh: StageAttachment[]): Promise<void> {
    const pdfs = fresh.filter((file) => file.mimeType === 'application/pdf')
    for (const file of pdfs) {
      const text = await readPdfQr(Buffer.from(String(file.fileUri).split(',')[1] || '', 'base64'))
      if (text === null) continue
      file.qrChecked = true
      if (text) file.qrText = text
    }
    for (const file of pdfs) {
      const input = this.openRun(runId, orgTenantId).input
      if (input.jobIntakeId && input.detailsEdited) continue
      const read = await readPoDocument(
        Buffer.from(String(file.fileUri).split(',')[1] || '', 'base64'),
        file.fileName || 'purchase-order.pdf',
        file.mimeType,
      ).catch(() => undefined)
      if (!read) continue
      if (input.jobIntakeId) {
        jobIntakeRepository.applyDocument(orgTenantId, String(input.jobIntakeId), read)
      } else {
        const latest = this.openRun(runId, orgTenantId).input
        const next = {
          ...latest,
          ...(!clean(latest.description, 4000) ? { description: read.description } : {}),
          ...(!clean(latest.poNumber, 100) && read.poNumber ? { poNumber: read.poNumber } : {}),
          ...(!clean(latest.storeNumber, 60) && read.storeNumber ? { storeNumber: read.storeNumber } : {}),
          ...(!clean(latest.location, 500) && read.siteAddress ? { location: read.siteAddress } : {}),
          ...(!latest.briefEdited && !clean(latest.jobType, 300) && read.jobType ? { jobType: read.jobType } : {}),
          ...(!latest.briefEdited && !clean(latest.jobModel, 300) && read.jobModel ? { jobModel: read.jobModel } : {}),
          ...(!latest.briefEdited && !clean(latest.jobInstructions, 4000) && read.instructions ? { jobInstructions: read.instructions } : {}),
          ...(!latest.briefEdited && !clean(latest.scopeNote, 300) && read.scopeNote ? { scopeNote: read.scopeNote } : {}),
          ...(!latest.briefEdited && !(Array.isArray(latest.requiredMaterials) && latest.requiredMaterials.length) && read.requiredMaterials?.length
            ? { requiredMaterials: read.requiredMaterials }
            : {}),
          documentSource: { file: read.source, kind: read.kind, ...(read.accountNumber ? { accountNumber: read.accountNumber } : {}) },
        }
        this.db.prepare(`UPDATE workflow_runs SET input = ? WHERE id = ?`).run(JSON.stringify(next), runId)
      }
      break
    }
  }

  /** The QR codes a slow read found after the files were already saved. */
  private saveLatePoCodes(orgTenantId: string, runId: string, read: StageAttachment[]): void {
    const found = new Map(read.filter((file) => file.qrChecked).map((file) => [file.id, file]))
    if (found.size === 0) return
    const { state } = this.openRun(runId, orgTenantId)
    state.stageAttachments = stageAttachmentsOf(state).map((file) => {
      const done = found.get(file.id)
      return done ? { ...file, qrChecked: true, ...(done.qrText ? { qrText: done.qrText } : {}) } : file
    })
    this.saveState(runId, state)
  }

  public async rememberPoCodes(): Promise<{ emailed: number; added: number }> {
    let emailed = 0
    for (const { tenantId, intakeId } of jobIntakeRepository.intakesWithUncheckedFiles()) {
      emailed += await jobIntakeRepository.rememberPoCodes(tenantId, intakeId).catch(() => 0)
    }
    let added = 0
    const runs = this.db
      .prepare(`SELECT id FROM workflow_runs WHERE output LIKE '%"purpose":"po"%' AND output LIKE '%application/pdf%'`)
      .all() as Array<{ id: string }>
    for (const { id } of runs) {
      const before = workflowRunRepository.findRunById(id)
      const waiting = stageAttachmentsOf(before?.output).filter(
        (file) => file.purpose === 'po' && file.mimeType === 'application/pdf' && !file.qrChecked,
      )
      if (waiting.length === 0) continue
      const read: Record<string, string> = {}
      for (const file of waiting) {
        const bytes = await storedFileBytes(file.fileUri).catch(() => null)
        if (!bytes) continue
        const text = await readPdfQr(bytes)
        if (text !== null) read[file.id] = text || ''
      }
      if (Object.keys(read).length === 0) continue
      const run = workflowRunRepository.findRunById(id)
      if (!run?.output || typeof run.output !== 'object') continue
      const state = { ...(run.output as Record<string, any>) }
      state.stageAttachments = stageAttachmentsOf(state).map((file) => {
        if (!(file.id in read)) return file
        if (read[file.id]) added += 1
        return { ...file, qrChecked: true, ...(read[file.id] ? { qrText: read[file.id] } : {}) }
      })
      this.saveState(id, state)
    }
    return { emailed, added }
  }

  /**
   * Recovers any missing PO QR code on a single run (for example if an intake PDF was scanned before
   * `workflowRunId` was linked, or a stage PO PDF was not yet scanned). Returns true when the run changed.
   */
  public async ensureRunPoCodes(orgTenantId: string, runId: string): Promise<boolean> {
    const before = workflowRunRepository.findRunById(runId)
    if (!before || before.tenantId !== orgTenantId) return false
    const input = ((before.output as Record<string, any> | undefined)?.workflowInput || before.input || {}) as Record<string, any>
    let changed = false

    const intakeId = typeof input.jobIntakeId === 'string' ? input.jobIntakeId.trim() : ''
    if (intakeId) {
      if (jobIntakeRepository.syncPoCodesToRun(orgTenantId, intakeId, runId)) changed = true
      const newlyRead = await jobIntakeRepository.rememberPoCodes(orgTenantId, intakeId).catch(() => 0)
      if (newlyRead > 0) changed = true
    }

    const waiting = stageAttachmentsOf(before.output).filter(
      (file) => file.purpose === 'po' && file.mimeType === 'application/pdf' && !file.qrChecked,
    )
    if (waiting.length > 0) {
      const read: Record<string, string> = {}
      for (const file of waiting) {
        const bytes = await storedFileBytes(file.fileUri).catch(() => null)
        if (!bytes) continue
        const text = await readPdfQr(bytes)
        if (text !== null) read[file.id] = text || ''
      }
      if (Object.keys(read).length > 0) {
        const latest = workflowRunRepository.findRunById(runId)
        if (latest?.output && typeof latest.output === 'object') {
          const state = { ...(latest.output as Record<string, any>) }
          state.stageAttachments = stageAttachmentsOf(state).map((file) =>
            file.id in read
              ? { ...file, qrChecked: true, ...(read[file.id] ? { qrText: read[file.id] } : {}) }
              : file,
          )
          this.saveState(runId, state)
          changed = true
        }
      }
    }

    return changed
  }

  // ─── On a job ──────────────────────────────────────────────────────────

  private openRun(runId: string, orgTenantId: string) {
    const run = workflowRunRepository.findRunById(runId)
    if (!run || run.tenantId !== orgTenantId) throw new Error('Job not found')
    const state = (run.output && typeof run.output === 'object' ? { ...run.output } : {}) as Record<string, any>
    if (CLOSED_STAGES.has(String(state.workflowStage || '').toUpperCase()) || run.status === 'cancelled') {
      throw new Error('This job was cancelled')
    }
    const input = (state.workflowInput || run.input || {}) as Record<string, any>
    return { run, state, input }
  }

  private saveState(runId: string, state: Record<string, any>): void {
    this.db.prepare(`UPDATE workflow_runs SET output = ? WHERE id = ?`).run(JSON.stringify(state), runId)
  }

  public saveJobSheet(
    orgTenantId: string,
    runId: string,
    body: { answers?: Record<string, JobSheetAnswer>; materials?: JobSheetMaterial[] },
    savedBy: string,
  ): JobSheetRecord {
    const { state, input } = this.openRun(runId, orgTenantId)
    const sheet = this.sheetFor(orgTenantId, input.problemType)
    const answers: Record<string, JobSheetAnswer> = {}
    for (const item of sheet.items) {
      const answer = body.answers?.[item.id]
      if (!answer) continue
      if (item.kind === 'check') {
        if (typeof answer.ok === 'boolean') answers[item.id] = { ok: answer.ok, ...(clean(answer.value, 500) ? { value: clean(answer.value, 500) } : {}) }
      } else {
        const value = clean(answer.value, item.kind === 'measure' ? 60 : 2000)
        if (item.kind === 'measure' && value && !/^-?\d+(\.\d+)?$/.test(value)) throw new Error(`"${item.label}" must be a number`)
        if (value) answers[item.id] = { value }
      }
    }
    const materials = (Array.isArray(body.materials) ? body.materials : []).slice(0, 60).map((material) => {
      const name = clean(material?.name, 160)
      const quantity = Number(material?.quantity)
      if (!name) throw new Error('Name each item used')
      if (!Number.isFinite(quantity) || quantity <= 0) throw new Error(`Say how many "${name}" were used`)
      return { name, quantity, ...(clean(material.unit, 20) ? { unit: clean(material.unit, 20) } : {}) }
    })
    const record: JobSheetRecord = {
      ...(sheet.problemType ? { problemType: sheet.problemType } : {}),
      items: sheet.items,
      answers,
      materials,
      savedAt: new Date().toISOString(),
      savedBy,
    }
    state.jobSheet = record
    this.saveState(runId, state)
    new ReconciliationService().recordEvent(jobEventReference(input, runId), 'JOB_SHEET_SAVED', 'workflow', {
      tenantId: orgTenantId,
      runId,
      savedBy,
      materials: materials.length,
    })
    return record
  }

  public saveStoreSignature(
    orgTenantId: string,
    runId: string,
    body: { signerName?: string; signerRole?: string; imageDataUrl?: string },
    by: string,
  ): StoreSignature {
    const { state, input } = this.openRun(runId, orgTenantId)
    const { signerName, imageDataUrl: image } = checkedSignature(body)
    const signature: StoreSignature = {
      signerName,
      ...(clean(body.signerRole, 120) ? { signerRole: clean(body.signerRole, 120) } : {}),
      imageDataUrl: image,
      signedAt: new Date().toISOString(),
      by,
    }
    state.storeSignature = signature
    this.saveState(runId, state)
    new ReconciliationService().recordEvent(jobEventReference(input, runId), 'STORE_SIGNED', 'workflow', {
      tenantId: orgTenantId,
      runId,
      signerName,
      by,
    })
    return signature
  }

  /**
   * Files the office adds to one step of a job: a photo, a PO, a receipt the person on that step
   * could not add. They show on that step's timeline with who added them. When the job is waiting
   * at that very photo or receipt step and `finishStep` is set, the photos become the step's own
   * evidence and the job moves on, exactly as if the worker had sent them.
   */
  public async addStageAttachments(
    orgTenantId: string,
    runId: string,
    body: StageAttachmentInput,
    by: string,
  ): Promise<StageAttachmentResult> {
    const { run, state, input } = this.openRun(runId, orgTenantId)
    const stage = clean(body?.stage, 60).toUpperCase()
    if (!/^[A-Z][A-Z0-9_]{1,59}$/.test(stage)) throw new Error('Choose the step these files belong to')
    const files = Array.isArray(body?.files) ? body.files : []
    if (files.length === 0) throw new Error('Choose at least one photo or file')
    if (files.length > STAGE_ATTACHMENT_MAX_FILES) throw new Error(`Add up to ${STAGE_ATTACHMENT_MAX_FILES} files at a time`)
    const notes = clean(body?.notes, 500) || undefined
    const purpose = isStageAttachmentPurpose(body?.purpose) ? body.purpose : undefined
    const existing = stageAttachmentsOf(state)
    const addedAt = new Date().toISOString()
    const fresh: StageAttachment[] = []
    for (const file of files) {
      const match = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(file?.dataUrl || ''))
      if (!match) throw new Error('A file could not be read. Choose it again.')
      const mimeType = match[1].toLowerCase()
      if (!(STAGE_ATTACHMENT_TYPES as readonly string[]).includes(mimeType)) {
        throw new Error('Add a photo (JPEG, PNG, WebP or HEIC) or a PDF')
      }
      const bytes = Buffer.from(match[2].replace(/\s/g, ''), 'base64')
      if (bytes.length === 0) throw new Error('A file is empty. Choose it again.')
      if (bytes.length > STAGE_ATTACHMENT_MAX_BYTES) throw new Error('Each file must be 8 MB or smaller')
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      if (existing.some((item) => item.stage === stage && item.sha256 === sha256)) continue
      if (fresh.some((item) => item.sha256 === sha256)) continue
      fresh.push({
        id: randomUUID(),
        stage,
        kind: mimeType.startsWith('image/') ? 'photo' : 'document',
        fileUri: `data:${mimeType};base64,${bytes.toString('base64')}`,
        ...(clean(file?.fileName, 160) ? { fileName: clean(file.fileName, 160) } : {}),
        mimeType,
        sha256,
        ...(notes ? { notes } : {}),
        ...(purpose ? { purpose } : {}),
        addedBy: by,
        addedAt,
      })
    }

    if (purpose === 'po' && fresh.some((file) => file.mimeType === 'application/pdf')) {
      // A large scanned PO can take long to read on a small server. The request waits a short while;
      // past that the files are saved now and the code and details are written when the read ends.
      const reading = this.readAddedPo(orgTenantId, runId, fresh)
      const inTime = await Promise.race([
        reading.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), PO_READ_IN_REQUEST_MS).unref?.()),
      ])
      if (!inTime) {
        void reading
          .then(() => this.saveLatePoCodes(orgTenantId, runId, fresh))
          .catch(() => undefined)
      }
    }

    let finished = false
    let stepError: string | undefined
    let kept = fresh
    if (body?.finishStep && fresh.length > 0) {
      const waiting = run.status === 'paused' ? waitingEvidenceStage(state.pauseReason) : undefined
      const photos = fresh.filter((item) => item.kind === 'photo')
      if (waiting !== stage) {
        stepError = 'The job is not waiting at this step, so the files were added to it without finishing it.'
      } else if (photos.length === 0) {
        stepError = 'This step needs a photo to finish. The files were added to it.'
      } else {
        const [first, ...rest] = photos
        try {
          const { workflowService } = await import('./WorkflowService')
          const result = await workflowService.resumeWorkflow(
            runId,
            {
              phase: EVIDENCE_PHASE_FOR_STAGE[stage],
              evidenceHash: first.sha256,
              photoUri: first.fileUri,
              notes: notes || 'Added by the office',
              attachments: rest.map((item) => ({ photoUri: item.fileUri, evidenceHash: item.sha256, notes: item.fileName })),
            },
            by,
          )
          if (result?.status === 'failed') stepError = result.error || 'The step could not be finished.'
          else {
            finished = true
            kept = fresh.filter((item) => item.kind !== 'photo')
          }
        } catch (error: any) {
          stepError = String(error?.message || 'The step could not be finished.')
        }
      }
    }

    if (kept.length > 0) {
      // A finished step rewrote the run, so read it again before adding the rest.
      const current = finished ? this.openRun(runId, orgTenantId).state : state
      current.stageAttachments = [...stageAttachmentsOf(current), ...kept]
      this.saveState(runId, current)
    }
    for (const item of fresh) {
      workEventService.record({
        orgTenantId,
        caseId: runId,
        caseKind: 'field_job',
        activity: 'evidence.added',
        actorId: by,
        source: 'credo',
        outsideId: `${stage}:${item.sha256}`,
        detail: stage,
      })
    }
    if (fresh.length > 0) {
      new ReconciliationService().recordEvent(jobEventReference(input, runId), 'STAGE_FILES_ADDED', 'workflow', {
        tenantId: orgTenantId,
        runId,
        stage,
        files: fresh.length,
        finishedStep: finished,
        by,
      })
    }
    const after = finished ? this.openRun(runId, orgTenantId).state : state
    return { attachments: stageAttachmentsOf(after), added: fresh.length, finished, ...(stepError ? { stepError } : {}) }
  }

  /**
   * Record the client invoice made outside on the client invoice step. The office keeps invoicing in its
   * accounts software (Xero, or another provider set up for client invoices). This stores which provider made
   * it, the number and, when chosen, the PDF (a PDF already on the job stays when none is chosen). It does not
   * move the job and may be recorded before sign-off. Money in is `saveClientBilling`.
   * An invoice read from the provider writes the same record with source `connected` (`linkConnectedClientInvoice`).
   */
  public recordClientInvoice(orgTenantId: string, runId: string, body: OutsideInvoiceInput, by: string): JobClientInvoice {
    const { state, input } = this.openRun(runId, orgTenantId)
    const provider = checkedInvoiceProvider(body?.provider)
    const label = invoiceProviderLabel(provider)
    const number = checkedInvoiceNumber(body?.number)
    const externalId = checkedInvoiceId(body?.externalId)
    const previous = jobClientInvoiceOf(state)
    const recordedAt = new Date().toISOString()
    let attachment: StageAttachment | undefined
    if (body?.file?.dataUrl) {
      const match = /^data:(application\/pdf);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(body.file.dataUrl))
      if (!match) throw new Error(`Choose the invoice PDF from ${label}.`)
      const bytes = Buffer.from(match[2].replace(/\s/g, ''), 'base64')
      if (bytes.length === 0) throw new Error('The invoice PDF is empty. Choose it again.')
      if (bytes.length > STAGE_ATTACHMENT_MAX_BYTES) throw new Error('The invoice PDF must be 8 MB or smaller.')
      attachment = {
        id: randomUUID(),
        stage: 'CLIENT_INVOICE',
        kind: 'document',
        fileUri: `data:application/pdf;base64,${bytes.toString('base64')}`,
        fileName: clean(body.file.fileName, 160) || `${number}.pdf`,
        mimeType: 'application/pdf',
        sha256: createHash('sha256').update(bytes).digest('hex'),
        notes: invoiceKeptLine(provider, number),
        purpose: 'outside_invoice',
        provider,
        addedBy: by,
        addedAt: recordedAt,
      }
    }
    const keptFile = !attachment && previous?.attachmentId ? { attachmentId: previous.attachmentId, filename: previous.filename } : undefined
    const invoice: JobClientInvoice = {
      source: 'manual',
      provider,
      number,
      ...(externalId ? { externalId } : {}),
      ...(attachment ? { attachmentId: attachment.id, filename: attachment.fileName } : keptFile || {}),
      recordedBy: by,
      recordedAt,
      ...(previous?.moneyIn ? { moneyIn: previous.moneyIn } : {}),
    }
    if (attachment) {
      state.stageAttachments = [
        ...stageAttachmentsOf(state).filter((file) => file.purpose !== 'outside_invoice'),
        attachment,
      ]
    }
    const was = previous?.number
    this.saveClientInvoice(orgTenantId, runId, { state, input }, invoice, {
      by,
      at: recordedAt,
      source: 'credo',
      detail: was && was !== number ? `${label} invoice ${was} → ${number}` : `${label} invoice ${number} recorded`,
    })
    return invoice
  }

  /**
   * The client invoice read from a live link or a file the provider exported, for a job it matched.
   * Same record as `recordClientInvoice`, with source `connected` and no PDF (fetching the PDF is later).
   *  - No invoice on the job yet: this one is written.
   *  - The office already recorded the same number: that record is linked (source `connected`, the
   *    provider's id), not written twice.
   *  - The office recorded a different number: theirs is kept, and the history says the provider has another.
   */
  public linkConnectedClientInvoice(
    orgTenantId: string,
    runId: string,
    found: { provider: string; number: string; externalId?: string },
    by?: string,
  ): 'written' | 'linked' | 'kept' | 'unchanged' {
    const { state, input } = this.openRun(runId, orgTenantId)
    if (!isConnectedProvider(found.provider) || found.provider === 'native') throw new Error('That provider does not make client invoices.')
    const provider = found.provider as InvoiceProvider
    const label = invoiceProviderLabel(provider)
    const number = checkedInvoiceNumber(found.number)
    let externalId: string | undefined
    try {
      externalId = checkedInvoiceId(found.externalId)
    } catch {
      externalId = undefined
    }
    const previous = jobClientInvoiceOf(state)
    const at = new Date().toISOString()
    if (!previous) {
      const invoice: JobClientInvoice = {
        source: 'connected',
        provider,
        number,
        ...(externalId ? { externalId } : {}),
        recordedBy: by || '',
        recordedAt: at,
      }
      this.saveClientInvoice(orgTenantId, runId, { state, input }, invoice, {
        by,
        at,
        source: provider,
        detail: `${label} invoice ${number} read from ${label}`,
      })
      return 'written'
    }
    if (previous.number.toLowerCase() === number.toLowerCase()) {
      if (previous.source === 'connected' && (!externalId || previous.externalId === externalId)) return 'unchanged'
      const invoice: JobClientInvoice = { ...previous, source: 'connected', ...(externalId ? { externalId } : {}) }
      this.saveClientInvoice(orgTenantId, runId, { state, input }, invoice, {
        by,
        at,
        source: provider,
        detail: `${label} invoice ${number} linked to ${label}`,
      })
      return 'linked'
    }
    // One note per other number: the outside id keeps a re-read from adding it again.
    workEventService.record({
      orgTenantId,
      caseId: runId,
      caseKind: 'field_job',
      activity: 'job.step_edited',
      actorId: by,
      at,
      source: provider,
      outsideId: `CLIENT_INVOICE:${provider}-other:${number.toLowerCase()}`,
      detail: `${label} has invoice ${number} for this job. Invoice ${previous.number} recorded here is kept.`,
    })
    return 'kept'
  }

  /**
   * The client billing section of a job, on the job and behind Edit on its Client invoice step: the client and the
   * amount (the same fields as the new job form), and the invoice made outside. Allowed at any time before the job
   * is cancelled, also before sign-off. Fields left out are kept as they are.
   *
   * With an external invoice ref and an amount, the job invoice is a client receivable under Money in, on the job's
   * own money record, as an invoice brought in from the accounts software is (`AccountsImportService.addInvoice`):
   *  - The job is not owed anything yet: one amount owed and a pay link that is never sent, named with the job and
   *    the invoice number. It is marked as coming from the accounts software, so it is not sent back there.
   *  - The job already has its bill here, or its invoice was already put there: that one carries the ref; no
   *    second amount owed is added. A supplier bill for the job's materials stays under Money out.
   */
  public saveClientBilling(orgTenantId: string, runId: string, body: ClientBillingInput, by: string): JobClientBillingResult {
    const { run } = this.openRun(runId, orgTenantId)
    const wantsInvoice = Boolean(String(body?.number ?? '').trim() || body?.file?.dataUrl)
    const amountGiven = body?.amount !== undefined && body?.amount !== null && String(body.amount).trim() !== ''
    const clientGiven = body?.clientName !== undefined || body?.clientPhone !== undefined
    if (!wantsInvoice && !clientGiven && !amountGiven) checkedInvoiceNumber(body?.number)
    if (wantsInvoice && !officeMayRecordClientInvoice(run)) {
      throw new Error('This organisation sends its own bill from here, so there is no outside invoice to record.')
    }
    if (wantsInvoice) {
      checkedInvoiceNumber(body?.number)
      checkedInvoiceProvider(body?.provider)
    }
    const owed = businessTransactionService.jobReceivableIds(orgTenantId, runId)
    const amount = amountGiven ? Number(body.amount) : undefined
    if (amount !== undefined && (!Number.isFinite(amount) || amount < 0)) throw new Error('The amount must be zero or more.')
    const details: Parameters<typeof jobIntakeRepository.saveJobDetails>[2] = {}
    if (body?.clientName !== undefined) details.clientName = body.clientName
    if (body?.clientPhone !== undefined) details.clientPhone = body.clientPhone
    if (amount !== undefined && owed.length === 0) details.amount = amount
    if (body?.currency && owed.length === 0) details.currency = String(body.currency)
    if (Object.keys(details).length) jobIntakeRepository.saveJobDetails(orgTenantId, runId, details, { billing: true })

    let invoice: JobClientInvoice | undefined
    if (wantsInvoice) invoice = this.recordClientInvoice(orgTenantId, runId, body, by)
    else invoice = jobClientInvoiceOf(this.openRun(runId, orgTenantId).state)
    if (!invoice) return { moneyIn: 'none', message: clientGiven || amountGiven ? 'Saved on this job.' : 'Nothing to save.' }
    return this.putInvoiceUnderMoneyIn(orgTenantId, runId, invoice, by, details.amount ?? undefined)
  }

  private putInvoiceUnderMoneyIn(
    orgTenantId: string,
    runId: string,
    invoice: JobClientInvoice,
    by: string,
    typedAmount?: number,
  ): JobClientBillingResult {
    const { state, input } = this.openRun(runId, orgTenantId)
    const reference = String(input.reference || input.poNumber || runId)
    const db = this.db
    const tag = (obligationIds: string[]) => {
      for (const obligationId of obligationIds) {
        const ob = db.prepare(`SELECT metadata FROM financial_obligations WHERE id = ?`).get(obligationId) as { metadata?: string } | undefined
        const meta = { ...parseJson(ob?.metadata), externalInvoiceRef: invoice.number, jobReference: reference }
        db.prepare(`UPDATE financial_obligations SET metadata = ?, updated_at = ? WHERE id = ?`).run(JSON.stringify(meta), new Date().toISOString(), obligationId)
        const links = db.prepare(`SELECT id, metadata FROM payment_links WHERE obligation_id = ?`).all(obligationId) as Array<{ id: string; metadata?: string }>
        for (const link of links) {
          const linkMeta = { ...parseJson(link.metadata), externalInvoiceRef: invoice.number, jobReference: reference }
          db.prepare(`UPDATE payment_links SET metadata = ? WHERE id = ?`).run(JSON.stringify(linkMeta), link.id)
        }
      }
    }
    const kept = invoice.moneyIn
    if (kept?.added) {
      db.transaction(() => {
        tag([kept.obligationId])
        if (kept.linkId) {
          db.prepare(`UPDATE payment_links SET invoice_ref = ?, description = ? WHERE id = ? AND status != 'paid'`).run(
            invoice.number,
            `Invoice ${invoice.number} for job ${reference}`,
            kept.linkId,
          )
        }
        db.prepare(`UPDATE financial_obligations SET description = ? WHERE id = ? AND status = 'open'`).run(
          `Invoice ${invoice.number} for job ${reference}`,
          kept.obligationId,
        )
      })()
      return { invoice, moneyIn: 'kept', message: `Under Money in for job ${reference} as invoice ${invoice.number}.` }
    }
    const owed = businessTransactionService.jobReceivableIds(orgTenantId, runId)
    if (owed.length > 0) {
      db.transaction(() => tag(owed))()
      return {
        invoice,
        moneyIn: 'linked',
        message: `The job is already under Money in. Invoice ${invoice.number} is noted on it; no second amount is added.`,
      }
    }
    const priced = Number(typedAmount ?? state.jobPrice?.amount ?? input.amount)
    if (!Number.isFinite(priced) || priced <= 0) {
      return { invoice, moneyIn: 'needs_amount', message: 'Saved. Add the amount to invoice the client to list it under Money in.' }
    }
    const amount = Math.round(priced * 100) / 100
    const currency = String((typedAmount !== undefined && input.currency) || state.jobPrice?.currency || input.currency || '').trim().toUpperCase() || undefined
    const description = `Invoice ${invoice.number} for job ${reference}`
    const clientName = String(input.clientName || '').trim() || undefined
    const phone = String(input.customerMsisdn || input.clientPhone || '').trim() || undefined
    const merchantName = (db.prepare(`SELECT name FROM organizations WHERE tenant_id = ? LIMIT 1`).get(orgTenantId) as { name?: string } | undefined)?.name
    const moneyIn = db.transaction(() => {
      const transactionId = businessTransactionService.ensureTransaction({
        tenantId: orgTenantId,
        transactionType: 'field_job',
        sourceType: 'workflow_run',
        sourceId: runId,
        title: `Job ${reference}`,
        reference,
      })
      const obligationId = businessTransactionService.ensureObligation({
        transactionId,
        tenantId: orgTenantId,
        direction: 'receivable',
        sourceType: 'job_bill',
        sourceId: runId,
        description,
        amount,
        currency,
        counterpartyName: clientName,
        // `importedFrom` keeps ConnectedSendingRules from sending an invoice that is already in the accounts software.
        metadata: { invoiceRef: invoice.number, externalInvoiceRef: invoice.number, jobReference: reference, importedFrom: invoice.provider, recordedOnJob: true },
      })
      const link = paymentLinkService.create({
        merchantId: orgTenantId,
        merchantName,
        description,
        amount,
        currency,
        invoiceRef: invoice.number,
        payerPhone: phone,
        ttlHours: 24 * 120,
        metadata: { kind: 'invoice', payerName: clientName, reference, jobReference: reference, externalInvoiceRef: invoice.number, parentRunId: runId, keptIn: invoice.provider },
        transactionId,
        obligationId,
      })
      const record: JobInvoiceMoneyIn = { obligationId, linkId: link.id, amount, currency: link.currency || currency, added: true }
      const fresh = this.openRun(runId, orgTenantId).state
      fresh.clientInvoice = { ...(fresh.clientInvoice || invoice), moneyIn: record }
      this.saveState(runId, fresh)
      return record
    })()
    workEventService.record({
      orgTenantId,
      caseId: runId,
      caseKind: 'field_job',
      activity: 'job.step_edited',
      actorId: by,
      source: 'credo',
      outsideId: `CLIENT_INVOICE:money-in:${moneyIn.obligationId}`,
      detail: `Invoice ${invoice.number} under Money in`,
    })
    return {
      invoice: { ...invoice, moneyIn },
      moneyIn: 'added',
      message: `Under Money in for job ${reference} as invoice ${invoice.number}. Nothing is sent to the client.`,
    }
  }

  /**
   * Archive or restore one or more field jobs to clean up the working board. Never deletes records or
   * touches billing, audit trails or worker payouts.
   */
  public archiveJobs(
    orgTenantId: string,
    runIds: string[],
    archived: boolean,
    by: string,
  ): { updated: number; archived: boolean; runIds: string[] } {
    const clean = Array.from(new Set((Array.isArray(runIds) ? runIds : []).map((id) => String(id || '').trim()).filter(Boolean))).slice(
      0,
      500,
    )
    if (clean.length === 0) return { updated: 0, archived, runIds: [] }
    const at = new Date().toISOString()
    const updatedIds: string[] = []
    this.db.transaction(() => {
      for (const runId of clean) {
        const row = this.db
          .prepare(`SELECT output FROM workflow_runs WHERE id = ? AND tenant_id = ? LIMIT 1`)
          .get(runId, orgTenantId) as { output?: string } | undefined
        if (!row) continue
        const state = parseJson(row.output)
        if (archived) {
          state.archivedAt = at
          state.archivedBy = by
        } else {
          delete state.archivedAt
          delete state.archivedBy
        }
        this.db.prepare(`UPDATE workflow_runs SET output = ? WHERE id = ? AND tenant_id = ?`).run(
          JSON.stringify(state),
          runId,
          orgTenantId,
        )
        updatedIds.push(runId)
      }
    })()
    for (const runId of updatedIds) {
      workEventService.record({
        orgTenantId,
        caseId: runId,
        caseKind: 'field_job',
        activity: archived ? 'job.archived' : 'job.restored',
        actorId: by,
        at,
        source: 'credo',
        outsideId: `${archived ? 'ARCHIVE' : 'RESTORE'}:${runId}:${at}`,
        detail: archived ? 'Archived from the Jobs board' : 'Restored to the Jobs board',
      })
    }
    return { updated: updatedIds.length, archived, runIds: updatedIds }
  }

  /**
   * Pin or flag one job on the working board (office only). Never deletes or changes the step.
   */
  public setBoardFlags(
    orgTenantId: string,
    runId: string,
    flags: { pinned?: boolean; followUp?: boolean },
    by: string,
  ): { runId: string; pinnedAt?: string; followUpAt?: string } {
    const id = String(runId || '').trim()
    if (!id) throw Object.assign(new Error('Choose a job.'), { status: 400 })
    const row = this.db
      .prepare(`SELECT output FROM workflow_runs WHERE id = ? AND tenant_id = ? LIMIT 1`)
      .get(id, orgTenantId) as { output?: string } | undefined
    if (!row) throw Object.assign(new Error('That job was not found.'), { status: 404 })
    const state = parseJson(row.output)
    const at = new Date().toISOString()
    if (flags.pinned === true) {
      state.pinnedAt = at
      state.pinnedBy = by
    } else if (flags.pinned === false) {
      delete state.pinnedAt
      delete state.pinnedBy
    }
    if (flags.followUp === true) {
      state.followUpAt = at
      state.followUpBy = by
    } else if (flags.followUp === false) {
      delete state.followUpAt
      delete state.followUpBy
    }
    this.db.prepare(`UPDATE workflow_runs SET output = ? WHERE id = ? AND tenant_id = ?`).run(JSON.stringify(state), id, orgTenantId)
    return {
      runId: id,
      ...(state.pinnedAt ? { pinnedAt: String(state.pinnedAt) } : {}),
      ...(state.followUpAt ? { followUpAt: String(state.followUpAt) } : {}),
    }
  }

  private saveClientInvoice(
    orgTenantId: string,
    runId: string,
    run: { state: Record<string, any>; input: Record<string, any> },
    invoice: JobClientInvoice,
    event: { by?: string; at: string; source: string; detail: string },
  ): void {
    run.state.clientInvoice = invoice
    this.saveState(runId, run.state)
    workEventService.record({
      orgTenantId,
      caseId: runId,
      caseKind: 'field_job',
      activity: 'job.step_edited',
      actorId: event.by,
      at: event.at,
      source: event.source,
      outsideId: `CLIENT_INVOICE:${randomUUID()}`,
      detail: event.detail,
    })
    new ReconciliationService().recordEvent(jobEventReference(run.input, runId), 'CLIENT_INVOICE_RECORDED', 'workflow', {
      tenantId: orgTenantId,
      runId,
      provider: invoice.provider,
      number: invoice.number,
      source: invoice.source,
      by: event.by,
    })
  }
}

export const fieldJobSheetService = new FieldJobSheetService()
