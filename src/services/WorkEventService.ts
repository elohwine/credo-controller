/**
 * One record of work for an organisation. Steps, money and (when connected) the books all write
 * here. An organisation that never connects still gets a row for every step and every amount
 * owed, with source `credo`. A failure to write is swallowed: the step, the payment and the
 * send carry on.
 *
 * A replay of the same step (same organisation, activity, case and outside id) keeps the first row.
 */
import { randomUUID } from 'crypto'

import { DatabaseManager } from '../persistence/DatabaseManager'
import { rootLogger } from '../utils/pinoLogger'

const logger = rootLogger.child({ module: 'WorkEventService' })

const DAY = 86_400_000
const HOUR = 3_600_000
/** A step with no progress. The same 48 hours as `ATTENTION.stalledHours` in JobAttentionService. */
const STALLED_HOURS = 48

export interface WorkEventInput {
  orgTenantId: string
  /** The job, request, obligation or capability this belongs to. */
  caseId: string
  caseKind: string
  /** `step.waiting`, `step.finished`, `money.posted`, `books.brought_in`, `books.sent`, `books.read_back`. */
  activity: string
  actorId?: string
  at?: string
  /** `credo` when the work happened here. `xero`, `sensehr` or `zoho_books` when it came from a connection. */
  source: string
  /** Stable id for this happening, so a retry does not add a second row. */
  outsideId?: string
  detail?: string
}

export interface WorkFigures {
  /** Median days from a step being handed out to a later step on the same case being finished. */
  typicalWaitDays?: number
  /** Cases handed out and not finished since, older than the stuck-job threshold. */
  stalled: number
  /** Amounts owed that are not on a field job. */
  billsWithoutJob: number
}

export class WorkEventService {
  private db() {
    return DatabaseManager.getDatabase()
  }

  /** A practice job is a real run, and it does not count in the process report. */
  private isPracticeCase(caseId: string): boolean {
    try {
      const row = this.db()
        .prepare(`SELECT 1 AS hit FROM workflow_runs WHERE id = ? AND json_extract(input, '$.practice') = 1`)
        .get(caseId) as { hit?: number } | undefined
      return Boolean(row)
    } catch {
      return false
    }
  }

  /** Never throws. A missing table or a locked database leaves the caller's step alone. */
  public record(input: WorkEventInput): void {
    const orgTenantId = String(input.orgTenantId || '').trim()
    const caseId = String(input.caseId || '').trim()
    const activity = String(input.activity || '').trim()
    if (!orgTenantId || !caseId || !activity) return
    if (this.isPracticeCase(caseId)) return
    try {
      this.db()
        .prepare(
          `INSERT OR IGNORE INTO work_events
             (id, org_tenant_id, case_id, case_kind, activity, actor_id, at, source, outside_id, detail)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          orgTenantId,
          caseId.slice(0, 200),
          String(input.caseKind || 'record').slice(0, 80),
          activity.slice(0, 80),
          input.actorId ? String(input.actorId).slice(0, 200) : null,
          input.at || new Date().toISOString(),
          String(input.source || 'credo').slice(0, 40),
          String(input.outsideId || '').slice(0, 200),
          input.detail ? String(input.detail).slice(0, 200) : null,
        )
    } catch (error: any) {
      logger.warn({ error: error?.message, activity, caseId }, 'Work event was not written')
    }
  }

  /**
   * The three figures for the jobs report. Undefined when the table is not there yet, so an
   * older database still serves the report it already had.
   */
  public figures(orgTenantId: string, range: { from?: string; to?: string } = {}): WorkFigures | undefined {
    try {
      const from = range.from || null
      const to = range.to || null
      const waits = this.db()
        .prepare(
          `SELECT w.at AS waited,
                  (SELECT MIN(f.at) FROM work_events f
                    WHERE f.org_tenant_id = w.org_tenant_id AND f.case_id = w.case_id
                      AND f.activity = 'step.finished' AND f.at >= w.at) AS finished
             FROM work_events w
            WHERE w.org_tenant_id = ? AND w.activity = 'step.waiting'
              AND (? IS NULL OR substr(w.at, 1, 10) >= ?)
              AND (? IS NULL OR substr(w.at, 1, 10) <= ?)`,
        )
        .all(orgTenantId, from, from, to, to) as Array<{ waited: string; finished: string | null }>
      const days = waits
        .filter((row) => row.finished)
        .map((row) => (Date.parse(row.finished as string) - Date.parse(row.waited)) / DAY)
        .filter((value) => Number.isFinite(value) && value >= 0)
      const cutoff = new Date(Date.now() - STALLED_HOURS * HOUR).toISOString()
      const stalled = this.db()
        .prepare(
          `SELECT COUNT(DISTINCT w.case_id) AS n FROM work_events w
            WHERE w.org_tenant_id = ? AND w.activity = 'step.waiting' AND w.at <= ?
              AND NOT EXISTS (
                SELECT 1 FROM work_events f
                 WHERE f.org_tenant_id = w.org_tenant_id AND f.case_id = w.case_id
                   AND f.activity = 'step.finished' AND f.at >= w.at
              )`,
        )
        .get(orgTenantId, cutoff) as { n: number }
      const bills = this.db()
        .prepare(
          `SELECT COUNT(*) AS n FROM work_events e
             LEFT JOIN financial_obligations o ON o.id = e.case_id AND o.tenant_id = e.org_tenant_id
             LEFT JOIN business_transactions t ON t.id = o.business_transaction_id
            WHERE e.org_tenant_id = ? AND e.activity = 'money.posted' AND e.case_kind = 'obligation'
              AND (t.id IS NULL OR t.transaction_type != 'field_job')
              AND (? IS NULL OR substr(e.at, 1, 10) >= ?)
              AND (? IS NULL OR substr(e.at, 1, 10) <= ?)`,
        )
        .get(orgTenantId, from, from, to, to) as { n: number }
      const typicalWaitDays = median(days)
      return {
        ...(typicalWaitDays === undefined ? {} : { typicalWaitDays }),
        stalled: Number(stalled?.n || 0),
        billsWithoutJob: Number(bills?.n || 0),
      }
    } catch (error: any) {
      logger.warn({ error: error?.message, orgTenantId }, 'Work figures were not read')
      return undefined
    }
  }
}

function median(values: number[]): number | undefined {
  if (!values.length) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const value = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  return Math.round(value * 10) / 10
}

export const workEventService = new WorkEventService()
