/**
 * Where a job's two cards are: the assignment card the worker is offered when the job is given out, and the
 * completion card offered after the close. Read from the offers in the worker's inbox, so the Running jobs
 * strip can show "accepted" or "waiting to be accepted" next to the step it belongs to.
 */

import { DatabaseManager } from '../persistence/DatabaseManager'

export type JobRecordState = 'accepted' | 'waiting' | 'declined'

export interface JobRecordStates {
  runId: string
  /** The assignment card. Missing when the job has none (records switched off, or not given out yet). */
  assignment?: { state: JobRecordState; at?: string }
  /** The completion card. Missing until the job is closed. */
  completion?: { state: JobRecordState; at?: string }
}

const SOURCE_TYPE = 'workflow_vc_offer'
const ASSIGNMENT_TYPES = ['JobAssignmentVC', 'RequisitionVC']
const COMPLETION_TYPES = ['ExecutionAckVC']

interface OfferRow {
  credentialType: string
  acceptedAt: string | null
  resolvedAt: string | null
  lastError: string | null
  createdAt: string | null
}

function stateOf(rows: OfferRow[], types: string[]): { state: JobRecordState; at?: string } | undefined {
  // Cards that were withdrawn (the job was given to someone else) are not the current card.
  const live = rows
    .filter((row) => types.includes(row.credentialType) && !String(row.lastError || '').startsWith('withdrawn:'))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
  const latest = live[0]
  if (!latest) return undefined
  if (latest.acceptedAt) return { state: 'accepted', at: latest.acceptedAt }
  if (latest.resolvedAt) return { state: 'declined', at: latest.resolvedAt }
  return { state: 'waiting' }
}

export class JobRecordStateService {
  public forRuns(orgTenantId: string, runIds: string[], onlyAssignee?: string): JobRecordStates[] {
    const ids = [...new Set(runIds.map((id) => String(id || '').trim()).filter(Boolean))].slice(0, 60)
    const db = DatabaseManager.getDatabase()
    const out: JobRecordStates[] = []
    for (const runId of ids) {
      try {
        if (onlyAssignee) {
          const run = db.prepare(`SELECT input, output FROM workflow_runs WHERE id = ? AND tenant_id = ?`).get(runId, orgTenantId) as
            | { input?: string; output?: string }
            | undefined
          const assignee = (() => {
            try {
              const output = JSON.parse(run?.output || '{}')
              const input = JSON.parse(run?.input || '{}')
              return String(output?.assignment?.assigneeId || input?.assigneeId || '')
            } catch {
              return ''
            }
          })()
          if (!run || assignee !== onlyAssignee) continue
        }
        const rows = db
          .prepare(
            `SELECT credential_type AS credentialType, accepted_at AS acceptedAt, resolved_at AS resolvedAt,
                    last_error AS lastError, created_at AS createdAt
               FROM wallet_pending_offers
              WHERE issuer_tenant_id = ? AND workflow_run_id = ? AND source_type = ?`,
          )
          .all(orgTenantId, runId, SOURCE_TYPE) as OfferRow[]
        const assignment = stateOf(rows, ASSIGNMENT_TYPES)
        const completion = stateOf(rows, COMPLETION_TYPES)
        if (assignment || completion) out.push({ runId, ...(assignment ? { assignment } : {}), ...(completion ? { completion } : {}) })
      } catch {
        // A table that is not there yet means no cards.
      }
    }
    return out
  }
}

export const jobRecordStateService = new JobRecordStateService()
