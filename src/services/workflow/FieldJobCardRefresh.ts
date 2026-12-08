import { fieldJobCardBody, fieldJobInboxCopy } from '../../config/fieldJobInboxCopy'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { workflowRunRepository } from '../../persistence/WorkflowRunRepository'
import { getWorkflowTypeForWorkflow, normalizeWorkflowTypeAlias } from './initiation'

const FIELD_JOB_TEMPLATE = normalizeWorkflowTypeAlias('field_execution_fept')

export interface OpenCard {
  title: string
  body: string
  metadata: Record<string, unknown>
}

/**
 * The card as the job now words it: the title names the store and PO, the body opens with what the
 * job is, and the metadata carries the same fields so the phone and the website show the same two
 * lines. Keeps the card's own action (the part after ": " in the title, the body's instruction) and
 * is idempotent: a card already worded this way comes back unchanged.
 */
export function rewriteFieldCard(card: OpenCard, input: Record<string, unknown> | null | undefined, runId: string): OpenCard {
  const copy = fieldJobInboxCopy(input || {}, runId)
  const prefix = card.title.startsWith('Practice · ') ? 'Practice · ' : ''
  const rest = card.title.slice(prefix.length)
  const colon = rest.indexOf(': ')
  const tail = colon >= 0 ? rest.slice(colon) : ''
  const isRecord = /^Job assignment record/.test(rest)
  const head = isRecord ? `Job assignment record · ${copy.title.replace(/^Job /, '')}` : copy.title
  const title = `${prefix}${head}${tail}`
  const body =
    copy.summary && !card.body.includes(copy.summary) ? fieldJobCardBody(copy, card.body) : card.body
  return { title, body, metadata: { ...card.metadata, ...copy.metadata } }
}

/**
 * Open job cards already in inboxes were worded before the store, PO and work were on them. Rewrites
 * each open card that belongs to a field job (run input read on the job, not the card's text).
 */
export function refreshOpenFieldJobCards(): { refreshed: number } {
  const db = DatabaseManager.getDatabase()
  const rows = db
    .prepare(
      `SELECT o.id, o.title, o.body, o.metadata, r.workflow_id AS workflowId, w.category AS category,
              COALESCE(o.workflow_run_id, json_extract(o.metadata, '$.workflowRunId')) AS runId
         FROM wallet_pending_offers o
         LEFT JOIN workflow_runs r ON r.id = COALESCE(o.workflow_run_id, json_extract(o.metadata, '$.workflowRunId'))
         LEFT JOIN workflows w ON w.id = r.workflow_id
        WHERE o.resolved_at IS NULL AND r.id IS NOT NULL`,
    )
    .all() as Array<{
    id: string
    title: string
    body: string
    metadata: string | null
    workflowId: string
    category?: string
    runId: string
  }>
  let refreshed = 0
  for (const row of rows) {
    const workflowType = getWorkflowTypeForWorkflow({ id: row.workflowId, category: row.category })
    if (normalizeWorkflowTypeAlias(workflowType) !== FIELD_JOB_TEMPLATE) continue
    const run = workflowRunRepository.findRunById(row.runId)
    if (!run) continue
    let metadata: Record<string, unknown> = {}
    try {
      metadata = row.metadata ? JSON.parse(row.metadata) : {}
    } catch {
      metadata = {}
    }
    const next = rewriteFieldCard(
      { title: row.title || '', body: row.body || '', metadata },
      run.input as Record<string, unknown>,
      row.runId,
    )
    if (next.title === row.title && next.body === row.body && JSON.stringify(next.metadata) === JSON.stringify(metadata)) {
      continue
    }
    db.prepare('UPDATE wallet_pending_offers SET title = ?, body = ?, metadata = ? WHERE id = ?').run(
      next.title,
      next.body,
      JSON.stringify(next.metadata),
      row.id,
    )
    refreshed += 1
  }
  return { refreshed }
}
