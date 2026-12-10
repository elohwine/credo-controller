/**
 * A job saved with a large photo is queued (migration 182), its photo moves to the file store, and
 * the saved job keeps a short reference. The open job still shows the photo; the job list leaves
 * it out as before. Steps are moved the same way.
 */
import 'reflect-metadata'
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals'
import { createHash } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { withoutListFiles } from '../src/config/stageAttachment'
import { DatabaseManager } from '../src/persistence/DatabaseManager'
import { intakeFileBytes, jobIntakeRepository } from '../src/persistence/JobIntakeRepository'
import { workflowRepository } from '../src/persistence/WorkflowRepository'
import { workflowRunRepository } from '../src/persistence/WorkflowRunRepository'
import { resetFileStore } from '../src/services/storage/FileStore'
import { drainFileOffloadQueue, drainIntakeFiles } from '../src/services/storage/RunFileOffloader'
import { hydrateStoredFiles, isStoredFileRef } from '../src/services/storage/storedFiles'
import { initTestDatabases, type TestDatabases } from './utils/orgReadinessFixture'

const photo = `data:image/jpeg;base64,${Buffer.alloc(80 * 1024, 9).toString('base64')}`
const signature = 'data:image/png;base64,iVBORw0KGgo='

let databases: TestDatabases
let dir: string
const saved = { ...process.env }

beforeAll(() => {
  databases = initTestDatabases('credo-file-offload-')
  workflowRepository.save({
    id: 'field-job',
    tenantId: 'org-offload',
    name: 'Field',
    category: 'field_execution_fept',
    provider: 'test',
    actions: [],
  } as any)
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-offload-'))
  process.env.FILE_STORE = 'local'
  process.env.FILE_STORE_DIR = dir
  resetFileStore()
})

afterAll(() => {
  process.env = { ...saved }
  resetFileStore()
  fs.rmSync(dir, { recursive: true, force: true })
  databases.cleanup()
})

const queued = (kind: string, id: string) =>
  DatabaseManager.getDatabase().prepare('SELECT 1 FROM file_offload_queue WHERE kind = ? AND row_id = ?').get(kind, id)

describe('job files move to the file store', () => {
  test('a saved job with a photo is queued, moved, and still shows the photo', async () => {
    const run = workflowRunRepository.createRun({
      workflowId: 'field-job',
      tenantId: 'org-offload',
      status: 'paused',
      output: { workflowStage: 'EVIDENCE_CAPTURED', evidenceBefore: { photoUri: photo, evidenceHash: 'h1' }, storeSignature: { imageDataUrl: signature } },
    })
    const step = workflowRunRepository.createStep({
      runId: run.id,
      stepIndex: 0,
      actionName: 'field.evidence',
      status: 'running',
      inputState: { photoUri: photo },
    })
    workflowRunRepository.updateStep(step.id, { status: 'completed', outputState: { photoUri: photo } })

    expect(queued('run', run.id)).toBeTruthy()
    expect(queued('step', step.id)).toBeTruthy()

    const result = await drainFileOffloadQueue(50)
    expect(result.files).toBeGreaterThanOrEqual(3)
    expect(queued('run', run.id)).toBeFalsy()

    const row = DatabaseManager.getDatabase().prepare('SELECT output FROM workflow_runs WHERE id = ?').get(run.id) as { output: string }
    expect(row.output.length).toBeLessThan(2000)
    const stored = workflowRunRepository.findRunById(run.id)!
    expect(isStoredFileRef(stored.output.evidenceBefore.photoUri)).toBe(true)
    expect(stored.output.storeSignature.imageDataUrl).toBe(signature)

    expect((await hydrateStoredFiles(stored.output)).evidenceBefore.photoUri).toBe(photo)
    const listed = withoutListFiles(stored.output) as any
    expect(listed.evidenceBefore.photoUri).toBe('')
    expect(listed.omittedFiles).toContain('evidenceBefore.photoUri')

    const stepRow = DatabaseManager.getDatabase()
      .prepare('SELECT input_state AS input, output_state AS output FROM workflow_steps WHERE id = ?')
      .get(step.id) as { input: string; output: string }
    expect(stepRow.input.length + stepRow.output.length).toBeLessThan(2000)
  })

  test('a job saved again with the photo inline is moved again, without a second upload', async () => {
    const run = workflowRunRepository.createRun({ workflowId: 'field-job', tenantId: 'org-offload', status: 'paused', output: { photo } })
    await drainFileOffloadQueue(50)
    const first = workflowRunRepository.findRunById(run.id)!.output.photo
    workflowRunRepository.updateRun(run.id, { output: { photo, note: 'saved again' } })
    expect(queued('run', run.id)).toBeTruthy()
    await drainFileOffloadQueue(50)
    const again = workflowRunRepository.findRunById(run.id)!.output
    expect(again.photo).toBe(first)
    expect(again.note).toBe('saved again')
  })

  test('small jobs are not queued', () => {
    const run = workflowRunRepository.createRun({ workflowId: 'field-job', tenantId: 'org-offload', output: { signature } })
    expect(queued('run', run.id)).toBeFalsy()
  })
})

describe('PO and email files move to the file store', () => {
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(40 * 1024, 7)])
  const sha = createHash('sha256').update(pdf).digest('hex')
  const db = () => DatabaseManager.getDatabase()
  const addFile = (id: string, qrChecked: number) => {
    db()
      .prepare(`INSERT OR IGNORE INTO job_intakes (id, tenant_id, created_by, payload_json) VALUES ('intake-1', 'org-offload', 'u1', '{}')`)
      .run()
    db()
      .prepare(
        `INSERT INTO job_intake_attachments (id, intake_id, tenant_id, filename, media_type, size_bytes, sha256, content, qr_checked)
         VALUES (?, 'intake-1', 'org-offload', 'po.pdf', 'application/pdf', ?, ?, ?, ?)`,
      )
      .run(id, pdf.length, sha, pdf, qrChecked)
  }
  const rowOf = (id: string) =>
    db().prepare('SELECT length(content) AS size, storage_key AS storageKey FROM job_intake_attachments WHERE id = ?').get(id) as {
      size: number
      storageKey: string | null
    }

  test('a read PO leaves the database and still opens with the same bytes', async () => {
    addFile('file-read', 1)
    expect(await drainIntakeFiles(10)).toBe(1)
    const row = rowOf('file-read')
    expect(row.size).toBe(0)
    expect(row.storageKey).toMatch(/intake\/org-offload\/intake-1\/[0-9a-f]+\.pdf$/)
    const opened = jobIntakeRepository.getAttachmentForTenant('intake-1', 'file-read', 'org-offload')!
    expect((await intakeFileBytes(opened))!.equals(pdf)).toBe(true)
    expect(await drainIntakeFiles(10)).toBe(0)
  })

  test('a PO whose code has not been read stays in the database', async () => {
    addFile('file-unread', 0)
    await drainIntakeFiles(10)
    expect(rowOf('file-unread').storageKey).toBeNull()
    expect(rowOf('file-unread').size).toBe(pdf.length)
  })
})
