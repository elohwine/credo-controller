/**
 * Moves inline files out of saved jobs and steps into the file store. Migration 182 queues any
 * job or step saved with a large body, whichever service wrote it; this drains the queue a few
 * rows at a time. The row is written back only if nobody saved it meanwhile; a newer save queues
 * it again, so the newest state always wins.
 */
import { createHash } from 'crypto'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { rootLogger } from '../../utils/pinoLogger'

import { fileStoreEnabled, fileStoreName } from './FileStore'
import { offloadInlineFiles, STORE_INLINE_MIN_CHARS, storeBytes } from './storedFiles'

const logger = rootLogger.child({ module: 'RunFileOffloader' })

const MAX_ATTEMPTS = 5

type QueueRow = { kind: 'run' | 'step'; rowId: string; attempts: number }

interface Target {
  table: 'workflow_runs' | 'workflow_steps'
  columns: string[]
  scope: string
  values: Record<string, string | null>
}

function targetOf(row: QueueRow): Target | null {
  const db = DatabaseManager.getDatabase()
  if (row.kind === 'run') {
    const run = db.prepare('SELECT tenant_id AS tenantId, input, output FROM workflow_runs WHERE id = ?').get(row.rowId) as
      | { tenantId: string; input: string | null; output: string | null }
      | undefined
    if (!run) return null
    return {
      table: 'workflow_runs',
      columns: ['output', 'input'],
      scope: `runs/${run.tenantId}/${row.rowId}`,
      values: { output: run.output, input: run.input },
    }
  }
  const step = db
    .prepare(
      `SELECT s.run_id AS runId, r.tenant_id AS tenantId, s.input_state AS inputState, s.output_state AS outputState
         FROM workflow_steps s LEFT JOIN workflow_runs r ON r.id = s.run_id
        WHERE s.id = ?`,
    )
    .get(row.rowId) as { runId: string; tenantId: string | null; inputState: string | null; outputState: string | null } | undefined
  if (!step) return null
  return {
    table: 'workflow_steps',
    columns: ['output_state', 'input_state'],
    scope: `runs/${step.tenantId || 'unknown'}/${step.runId}`,
    values: { output_state: step.outputState, input_state: step.inputState },
  }
}

/** Moves one queued row's files. Returns how many files left the database. */
async function offloadRow(row: QueueRow): Promise<number> {
  const target = targetOf(row)
  if (!target) return 0
  const db = DatabaseManager.getDatabase()
  let moved = 0
  for (const column of target.columns) {
    const text = target.values[column]
    if (!text || !text.includes(';base64,')) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      continue
    }
    const { value, stored } = await offloadInlineFiles(parsed, target.scope)
    if (!stored) continue
    const result = db
      .prepare(`UPDATE ${target.table} SET ${column} = ? WHERE id = ? AND ${column} = ?`)
      .run(JSON.stringify(value), row.rowId, text)
    if (result.changes) moved += stored
  }
  return moved
}

let draining = false

/** Drains up to `limit` queued rows. Safe to call from several places; one drain runs at a time. */
export async function drainFileOffloadQueue(limit = 10): Promise<{ rows: number; files: number }> {
  if (draining || !fileStoreEnabled()) return { rows: 0, files: 0 }
  draining = true
  const db = DatabaseManager.getDatabase()
  let rows = 0
  let files = 0
  try {
    const queued = db
      .prepare(
        `SELECT kind, row_id AS rowId, attempts FROM file_offload_queue
          WHERE attempts < ? ORDER BY queued_at ASC LIMIT ?`,
      )
      .all(MAX_ATTEMPTS, limit) as QueueRow[]
    for (const row of queued) {
      db.prepare('DELETE FROM file_offload_queue WHERE kind = ? AND row_id = ?').run(row.kind, row.rowId)
      try {
        files += await offloadRow(row)
        rows += 1
      } catch (error: any) {
        const reason = String(error?.response?.status ? `HTTP ${error.response.status}` : error?.message || error).slice(0, 300)
        db.prepare(
          `INSERT INTO file_offload_queue (kind, row_id, attempts, last_error) VALUES (?, ?, ?, ?)
           ON CONFLICT (kind, row_id) DO UPDATE SET attempts = excluded.attempts, last_error = excluded.last_error`,
        ).run(row.kind, row.rowId, row.attempts + 1, reason)
        logger.warn({ kind: row.kind, rowId: row.rowId, attempts: row.attempts + 1, reason }, 'Files not moved to the file store yet')
      }
    }
  } finally {
    draining = false
  }
  if (files) logger.info({ rows, files, store: fileStoreName() }, 'Moved job files to the file store')
  return { rows, files }
}

let drainingIntake = false

/**
 * Moves a job's PO and email files out of `job_intake_attachments`, oldest first, once their PO
 * code has been read (the read needs the bytes at hand). The row keeps an empty content and the
 * key; it is written only while it still holds the bytes, so a second drain cannot clear a file.
 */
export async function drainIntakeFiles(limit = 10): Promise<number> {
  if (drainingIntake || !fileStoreEnabled()) return 0
  drainingIntake = true
  const db = DatabaseManager.getDatabase()
  let moved = 0
  try {
    const rows = db
      .prepare(
        `SELECT id, tenant_id AS tenantId, intake_id AS intakeId, media_type AS mediaType, sha256, content
           FROM job_intake_attachments
          WHERE storage_key IS NULL AND qr_checked = 1 AND length(content) > ?
          ORDER BY created_at ASC LIMIT ?`,
      )
      .all(STORE_INLINE_MIN_CHARS, limit) as Array<{
      id: string
      tenantId: string
      intakeId: string
      mediaType: string
      sha256: string
      content: Buffer
    }>
    for (const row of rows) {
      try {
        const bytes = Buffer.from(row.content)
        if (createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
          logger.warn({ attachmentId: row.id }, 'Job file does not match its saved fingerprint; left in the database')
          continue
        }
        const key = await storeBytes(bytes, String(row.mediaType || 'application/octet-stream').toLowerCase(), `intake/${row.tenantId}/${row.intakeId}`)
        const result = db
          .prepare(`UPDATE job_intake_attachments SET content = x'', storage_key = ? WHERE id = ? AND storage_key IS NULL`)
          .run(key, row.id)
        if (result.changes) moved += 1
      } catch (error: any) {
        const reason = String(error?.response?.status ? `HTTP ${error.response.status}` : error?.message || error).slice(0, 300)
        logger.warn({ attachmentId: row.id, reason }, 'Job file not moved to the file store yet')
        break
      }
    }
  } finally {
    drainingIntake = false
  }
  if (moved) logger.info({ files: moved, store: fileStoreName() }, 'Moved PO and email files to the file store')
  return moved
}

let timer: NodeJS.Timeout | null = null

/** Starts draining every few seconds when a file store is configured. Returns false when there is none. */
export function startRunFileOffloader(intervalMs = Number(process.env.FILE_OFFLOAD_INTERVAL_MS) || 5000): boolean {
  if (timer || !fileStoreEnabled()) return Boolean(timer)
  const tick = () => {
    const batch = Number(process.env.FILE_OFFLOAD_BATCH) || 10
    drainFileOffloadQueue(batch)
      .then(() => drainIntakeFiles(batch))
      .catch((error) => logger.warn({ error: error?.message }, 'File store drain failed'))
  }
  timer = setInterval(tick, intervalMs)
  timer.unref()
  tick()
  return true
}

export function stopRunFileOffloader(): void {
  if (timer) clearInterval(timer)
  timer = null
}
