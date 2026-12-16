/**
 * One list of an organisation's field jobs: booked jobs (workflow runs) and jobs still waiting
 * in intake (from the jobs mailbox or written down by the office). The Jobs screens, the
 * calendar, the CSV export and the reports all read it, so a filter means the same everywhere.
 *
 * It only reads `OperationsRegisterService.listJobs` and `pendingIntakes`; it keeps no copy.
 */

import type { ImportedJobDetails } from '../config/fieldDataImport'
import {
  FIELD_JOB_CATEGORY_LABELS,
  fieldJobPriority,
  fieldJobUrgent,
  type FieldJobCategory,
  type FieldJobPriority,
} from '../config/fieldJobCategory'
import { fieldJobSourceLabel, isFieldJobSource, type FieldJobSource } from '../config/fieldJobSource'
import { pageLimit, pageOffset, pageRows, sortRows, type ListPage, type SortValue } from '../config/listPage'
import { countedFrom } from '../config/productEdition'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { listContacts } from '../persistence/ContactRepository'
import { csvCell } from '../utils/csv'

import { operationsRegisterService } from './OperationsRegisterService'
import { workEventService, type WorkFigures } from './WorkEventService'

export type JobRegisterCategory = FieldJobCategory | 'not_booked'

export interface JobRegisterRow {
  /** `history` is a finished job brought in from a file: shown and counted, never opened or billed. */
  kind: 'job' | 'intake' | 'history'
  /** The run id for a booked job, the intake id for one waiting to be booked. */
  id: string
  reference: string
  source: FieldJobSource
  category: JobRegisterCategory
  /** The step an open job is on, in plain words (`fieldJobStep`). Missing for jobs nobody has yet or that are finished. */
  step?: string
  storeNumber?: string
  poNumber?: string
  clientName?: string
  description: string
  location?: string
  problemType?: string
  /** `ppm` for planned preventive maintenance. Absent on a reactive job. */
  orderType?: 'ppm'
  scheduledDate?: string
  /** The booked start time, `HH:MM`. */
  scheduledTime?: string
  /** The subject of the email that asked for the job. */
  emailSubject?: string
  branch?: string
  priority?: FieldJobPriority
  assigneeId?: string
  vehicle?: string
  callOut: boolean
  amount?: number
  currency?: string
  createdAt: string
  completedAt?: string
  /** When the current worker was put on the job. */
  assignedAt?: string
  /** Office pinned this job to the top of the working list. */
  pinnedAt?: string
  /** Office flagged this job for follow-up. */
  followUpAt?: string
  possibleRepeat?: boolean
  /** The other booking this waiting intake may repeat (same store + PO). Missing when that row is gone. */
  duplicateOf?: { kind: 'job' | 'intake'; id: string; reference: string }
  /** Who did the job, as the old system named them (imported jobs only; not a team member). */
  workerName?: string
  /** The job needed another visit: a failed visit here, or the old system said so. */
  returnVisit?: boolean
  /** What the old system said about an imported job: its status, branch, times, notes and checks. */
  details?: ImportedJobDetails
  /** Why an open job is urgent beyond its priority (`jobMarks`). */
  marks?: JobMark[]
  /** For `same_store`: the other open job at that store, and who is on it. */
  sameStoreWith?: { id: string; reference: string; assigneeId?: string }
  /** Most recent failed visit on this job (open or rebooked), for Earlier visits on a redo. */
  lastFailedVisit?: { reason: string; label: string; note?: string; at: string }
}

/**
 * `same_store`: another open job at the store already has someone on it, so that person can cover
 * this one instead of a second worker going to the same site.
 * `repeat_visit`: the visit failed, the job needed another visit, or the job number carries the old
 * system's repeat suffix (`1199_1`, `Painting_2`).
 * `waiting_week`: open, nobody on it, and it came in more than a week ago.
 * `out_of_hours`: the job is out of hours (its priority, or the email said "(OOH)"), so it goes first.
 * `not_moving`: a worker has the job but has not started it for as long as the stuck-job check waits.
 * `follow_up`: the office flagged the job for follow-up.
 */
export type JobMark = 'out_of_hours' | 'same_store' | 'repeat_visit' | 'waiting_week' | 'not_moving' | 'follow_up'

/** One open job named the way the office says it: number, store, site, worker and what is wrong. */
export interface NamedJob {
  id: string
  kind: JobRegisterRow['kind']
  reference: string
  storeNumber?: string
  storeName?: string
  poNumber?: string
  location?: string
  description: string
  category: JobRegisterCategory
  /** The step an open job is on, in plain words (`fieldJobStep`). */
  step?: string
  scheduledDate?: string
  workerName?: string
  receivedAt: string
  marks: JobMark[]
  sameStoreWith?: { id: string; reference: string; workerName?: string }
}

/** One day or one week of work: what came in, what was booked, what got done. */
export interface PeriodFigures {
  from: string
  to: string
  cameIn: number
  booked: number
  nobodyOnIt: number
  onSite: number
  done: number
  failed: number
}

export interface JobRegisterFilter {
  source?: string
  category?: string
  storeNumber?: string
  assigneeId?: string
  branch?: string
  /** First and last day, on the date the job is booked for (or was received when it has none). */
  from?: string
  to?: string
  q?: string
}

export interface JobRegisterPaging {
  /** One of `JOB_REGISTER_SORTS`; newest received first when not given. */
  sort?: string
  dir?: string
  limit?: string | number
  offset?: string | number
}

export interface JobReport {
  from?: string
  to?: string
  total: number
  counts: Record<JobRegisterCategory, number>
  bySource: Array<{ source: FieldJobSource; label: string; count: number }>
  /** Busiest stores first: most open jobs, then most jobs overall. */
  byStore: Array<{
    storeNumber: string
    name?: string
    open: number
    completed: number
    total: number
    /** Share of the store's jobs in this period that are finished, 0 to 100. Missing when the store has no jobs counted. */
    completedPercent?: number
    /** Jobs at the store that stopped or needed another visit. Only present when more than zero. */
    failed?: number
  }>
  /** Team members, and the people the old system had on imported jobs (`userId` empty, `oldSystem` set). */
  byWorker: Array<{
    userId: string
    name: string
    open: number
    completed: number
    failed: number
    oldSystem?: boolean
    /** Open imported jobs naming this old-system worker but not yet assigned in LDK. */
    toAssign?: number
  }>
  /** Each branch's open jobs split by stage, so the office can see where a branch is stuck. */
  byBranch: Array<{
    branch: string
    open: number
    completed: number
    total: number
    unassigned: number
    assigned: number
    inProgress: number
    onHold: number
    failed: number
    urgent: number
  }>
  byProblemType: Array<{ problemType: string; open: number; total: number }>
  /** Days from receiving a job to completing it, over completed jobs. */
  averageDaysToComplete?: number
  /**
   * How long steps wait, which jobs have stopped moving, and bills that are not on a job.
   * Missing on a database that has no event record yet. It does not need a connection.
   */
  process?: WorkFigures
  /**
   * Jobs done on the first visit, out of every job that is done or had to be visited again
   * (`percent` is missing when there is nothing to count yet).
   */
  firstTimeFix: { fixed: number; returnVisits: number; percent?: number }
  /** Where the work stands today, whatever the date filter. */
  today: {
    date: string
    /** Open jobs booked for today. */
    scheduled: number
    /** Open jobs whose booked day has passed. */
    overdue: number
    /** Open jobs nobody is on yet. */
    unassigned: number
    /** Open call-outs. */
    urgent: number
    outOfHours: number
    receivedLast7Days: number
    completedLast7Days: number
    completedLast30Days: number
    /** Days since the oldest open job came in. */
    oldestOpenDays?: number
  }
  /** The last eight weeks, oldest first: jobs received and jobs completed in each week (Monday start). */
  weekly: Array<{ weekStart: string; received: number; completed: number }>
  /** Today and this week (Monday start), from jobs here only: brought-in history is not counted. */
  periods: { today: PeriodFigures; week: PeriodFigures }
  /** Open jobs with an urgent mark, worst first, named. */
  marked: NamedJob[]
  /** Every marked open job's marks, by job id, for lists that load their own rows. */
  marksById: Record<string, JobMark[]>
  /** Open jobs booked for today or that came in today, named. */
  todayJobs: NamedJob[]
  /** Each team member's work now: open, on site, done today and this week, and failed visits. */
  workersNow: Array<{
    userId: string
    name: string
    assigned: number
    onSite: number
    doneToday: number
    doneThisWeek: number
    failed: number
    stores: string[]
  }>
}

const DONE = new Set<JobRegisterCategory>(['completed', 'reconciled'])
const OPEN = new Set<JobRegisterCategory>(['pending', 'assigned', 'active', 'arrived', 'on_hold', 'failed'])

const DATE = /^\d{4}-\d{2}-\d{2}$/
const RETURN_VISIT = /return visit|revisit|access denied|no access/i
/** The old system's repeat number at the end of a job name: "1199_1", "Plymouth__Painting_2 DUPLICATE". */
const REPEAT_SUFFIX = /_(\d{1,2})(?=$|[\s)\].,])/
/** Someone is on the job: booked to a person and not finished. */
const WORKER_ON = new Set<JobRegisterCategory>(['assigned', 'active', 'arrived', 'on_hold'])
const WEEK = 7 * 86_400_000
/** Same wait as JobAttentionService stalledHours: assigned with no start. */
const ASSIGNMENT_STALL_MS = 48 * 3_600_000
const MARK_ORDER: JobMark[] = ['out_of_hours', 'follow_up', 'not_moving', 'repeat_visit', 'same_store', 'waiting_week']

/** The urgent marks on every open row, worked out over the whole list so a store's other jobs are seen. */
export function markRows(rows: JobRegisterRow[], now = Date.now()): JobRegisterRow[] {
  const open = rows.filter((row) => isOpen(row.category))
  const byStore = new Map<string, JobRegisterRow[]>()
  for (const row of open) {
    const store = String(row.storeNumber || '').trim()
    if (!store) continue
    byStore.set(store, [...(byStore.get(store) || []), row])
  }
  return rows.map((row) => {
    if (!isOpen(row.category)) return row
    const marks: JobMark[] = []
    let sameStoreWith: JobRegisterRow['sameStoreWith']
    if (row.priority === 'out_of_hours') marks.push('out_of_hours')
    if (row.followUpAt) marks.push('follow_up')
    if (
      row.category === 'failed' ||
      row.returnVisit ||
      REPEAT_SUFFIX.test(String(row.reference || '')) ||
      REPEAT_SUFFIX.test(String(row.emailSubject || ''))
    )
      marks.push('repeat_visit')
    const others = (byStore.get(String(row.storeNumber || '').trim()) || []).filter((other) => other.id !== row.id)
    const covering = others.find((other) => other.assigneeId && WORKER_ON.has(other.category))
    if (covering && covering.assigneeId !== row.assigneeId) {
      marks.push('same_store')
      sameStoreWith = { id: covering.id, reference: covering.reference, assigneeId: covering.assigneeId }
    }
    const received = receivedAt(row)
    const waitingFrom = Number.isFinite(received) ? countedFrom(received, now) : received
    if (
      (row.category === 'pending' || row.category === 'not_booked') &&
      !row.assigneeId &&
      Number.isFinite(waitingFrom) &&
      now - waitingFrom > WEEK
    )
      marks.push('waiting_week')
    const assigned = Date.parse(String(row.assignedAt || ''))
    if (
      row.assigneeId &&
      row.category === 'assigned' &&
      Number.isFinite(assigned) &&
      now - assigned >= ASSIGNMENT_STALL_MS
    )
      marks.push('not_moving')
    return marks.length || sameStoreWith ? { ...row, ...(marks.length ? { marks } : {}), ...(sameStoreWith ? { sameStoreWith } : {}) } : row
  })
}

/** Status sorts in the order a job moves through, so the colours group together. */
const CATEGORY_ORDER: JobRegisterCategory[] = [
  'not_booked',
  'pending',
  'assigned',
  'active',
  'arrived',
  'on_hold',
  'failed',
  'completed',
  'reconciled',
  'cancelled',
]

function dayOf(row: Pick<JobRegisterRow, 'scheduledDate' | 'createdAt'>): string {
  const scheduled = String(row.scheduledDate || '').slice(0, 10)
  return DATE.test(scheduled) ? scheduled : String(row.createdAt || '').slice(0, 10)
}

/** The columns the Jobs list can be sorted by, the same on both apps. */
export const JOB_REGISTER_SORTS: Record<string, SortValue<JobRegisterRow>> = {
  received: (row) => row.createdAt,
  date: (row) => dayOf(row),
  reference: (row) => row.reference,
  store: (row) => row.storeNumber,
  client: (row) => row.clientName,
  status: (row) => CATEGORY_ORDER.indexOf(row.category),
  step: (row) => row.step || '',
  amount: (row) => row.amount,
}

export function jobRegisterCategoryLabel(category: JobRegisterCategory): string {
  return category === 'not_booked' ? 'Not booked yet' : FIELD_JOB_CATEGORY_LABELS[category]
}

function checkDate(value: string | undefined, field: string): string | undefined {
  const text = String(value || '').trim()
  if (!text) return undefined
  if (!DATE.test(text)) throw new Error(`${field} must be a date (YYYY-MM-DD)`)
  return text
}

function parseDetails(json: unknown): ImportedJobDetails | undefined {
  if (typeof json !== 'string' || !json) return undefined
  try {
    const parsed = JSON.parse(json)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as ImportedJobDetails) : undefined
  } catch {
    return undefined
  }
}

const UK_POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i

/**
 * What to call a site on a card. `clientName` on a job is whoever sent the email (a person or an address), so it
 * is never a site name. The town from the job's own address is: "Walsall Road 146, WS9 9AJ Walsall" is "Walsall".
 * An imported record from an old system may carry a real site name, so that one is kept unless it is an address.
 */
export function siteNameOf(row: { kind?: string; clientName?: string; location?: string }): string | undefined {
  const location = String(row.location || '').replace(/\s+/g, ' ').trim()
  if (location) {
    const afterPostcode = location.match(new RegExp(`${UK_POSTCODE.source}\\s*,?\\s*(.+)$`, 'i'))?.[1]?.trim()
    const town = afterPostcode || location.split(',').pop()?.replace(UK_POSTCODE, '').trim()
    if (town) return town.slice(0, 40)
  }
  const client = String(row.clientName || '').trim()
  if (row.kind === 'history' && client && !client.includes('@')) return client
  return undefined
}

export class JobRegisterService {
  public rows(orgTenantId: string, filter: JobRegisterFilter = {}): JobRegisterRow[] {
    const from = checkDate(filter.from, 'From')
    const to = checkDate(filter.to, 'To')
    const jobs: JobRegisterRow[] = operationsRegisterService.listJobs(orgTenantId).map((job) => ({
      kind: 'job',
      id: job.runId,
      reference: job.reference,
      source: job.source,
      category: job.category,
      ...(job.step ? { step: job.step } : {}),
      storeNumber: job.storeNumber,
      poNumber: job.poNumber,
      clientName: job.clientName,
      description: job.description,
      location: job.location,
      problemType: job.problemType,
      ...(job.orderType ? { orderType: job.orderType } : {}),
      scheduledDate: job.scheduledDate,
      scheduledTime: job.scheduledTime,
      emailSubject: job.emailSubject,
      branch: job.branch,
      priority: job.priority,
      assigneeId: job.assigneeId,
      vehicle: job.vehicle,
      callOut: job.callOut,
      amount: job.amount,
      currency: job.currency,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
      workerName: job.workerName,
      ...(job.assignedAt ? { assignedAt: job.assignedAt } : {}),
      ...(job.pinnedAt ? { pinnedAt: job.pinnedAt } : {}),
      ...(job.followUpAt ? { followUpAt: job.followUpAt } : {}),
      ...(job.returnVisit ? { returnVisit: true } : {}),
      ...(job.lastFailedVisit ? { lastFailedVisit: job.lastFailedVisit } : {}),
    }))
    const waiting: JobRegisterRow[] = operationsRegisterService.pendingIntakes(orgTenantId).map((intake) => {
      const duplicateOf = operationsRegisterService.resolveDuplicateTarget(orgTenantId, intake.duplicateOf)
      return {
        kind: 'intake' as const,
        id: intake.id,
        reference: intake.reference,
        source: (intake.source === 'email' ? 'email' : intake.source === 'import' ? 'import' : 'office') as JobRegisterRow['source'],
        category: 'not_booked' as const,
        storeNumber: intake.storeNumber,
        poNumber: intake.poNumber,
        clientName: intake.clientName,
        description: intake.description,
        location: intake.location,
        scheduledDate: intake.scheduledDate,
        scheduledTime: intake.scheduledTime,
        emailSubject: intake.emailSubject,
        callOut: fieldJobUrgent({ input: intake }),
        // An imported job sorts by when the old system received it, not when the file was brought in.
        createdAt: intake.details?.receivedAt || intake.createdAt,
        possibleRepeat: Boolean(duplicateOf),
        ...(duplicateOf ? { duplicateOf } : {}),
        workerName: intake.workerName,
        details: intake.details,
        branch: intake.branch || intake.details?.branch,
        priority: intake.priority,
      }
    })
    const q = String(filter.q || '')
      .trim()
      .toLowerCase()
    const source = isFieldJobSource(filter.source) ? filter.source : undefined
    const category = filter.category && filter.category !== 'all' ? filter.category : undefined
    return markRows([...waiting, ...jobs, ...this.history(orgTenantId)])
      .filter((row) => !source || row.source === source)
      .filter((row) => !category || row.category === category)
      .filter((row) => !filter.storeNumber || row.storeNumber === filter.storeNumber)
      .filter((row) => !filter.assigneeId || row.assigneeId === filter.assigneeId)
      .filter((row) => !filter.branch || (row.branch || 'Unassigned') === filter.branch)
      .filter((row) => !from || dayOf(row) >= from)
      .filter((row) => !to || dayOf(row) <= to)
      .filter(
        (row) =>
          !q ||
          [row.reference, row.storeNumber, row.poNumber, row.clientName, row.description, row.location]
            .filter(Boolean)
            .some((value) => String(value).toLowerCase().includes(q)),
      )
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  }

  /**
   * One page of the list in the asked order, with how many rows match in all. Without a page
   * size every matching row comes back (the calendar asks for one week at a time).
   */
  public page(
    orgTenantId: string,
    filter: JobRegisterFilter = {},
    paging: JobRegisterPaging = {},
  ): ListPage<JobRegisterRow> {
    const limit = pageLimit(paging.limit)
    const offset = pageOffset(paging.offset)
    if (paging.sort && !JOB_REGISTER_SORTS[paging.sort]) throw new Error(`Jobs cannot be sorted by "${paging.sort}"`)
    const rows = this.rows(orgTenantId, filter)
    const sorted = paging.sort
      ? sortRows(rows, JOB_REGISTER_SORTS, { key: paging.sort, dir: paging.dir === 'asc' ? 'asc' : 'desc' })
      : rows
    return pageRows(sorted, offset, limit)
  }

  /** Finished jobs brought in from a file. Read-only: nothing here has a workflow, a bill or a payout. */
  private history(orgTenantId: string): JobRegisterRow[] {
    try {
      const rows = DatabaseManager.getDatabase()
        .prepare(
          `SELECT id, external_reference AS reference, store_number AS storeNumber, client_name AS clientName,
                  description, location, problem_type AS problemType, po_number AS poNumber,
                  scheduled_date AS scheduledDate, completed_date AS completedDate, outcome,
                  worker_name AS workerName, amount, currency, created_at AS createdAt, details_json AS detailsJson
             FROM job_history WHERE org_tenant_id = ? AND workflow_run_id IS NULL ORDER BY COALESCE(completed_date, scheduled_date, created_at) DESC`,
        )
        .all(orgTenantId) as Array<Record<string, any>>
      return rows
        .map((row) => {
          const details = parseDetails(row.detailsJson)
          return {
        kind: 'history' as const,
        id: String(row.id),
        reference: String(row.reference),
        source: 'import' as const,
        category:
          row.outcome === 'cancelled'
            ? ('cancelled' as const)
            : row.outcome === 'failed'
              ? ('failed' as const)
              : ('completed' as const),
        storeNumber: row.storeNumber || undefined,
        poNumber: row.poNumber || undefined,
        clientName: row.clientName || undefined,
        description: String(row.description || ''),
        location: row.location || undefined,
        problemType: row.problemType || undefined,
        scheduledDate: row.scheduledDate || undefined,
            branch: details?.branch || undefined,
            priority: fieldJobPriority({ input: { priority: details?.priority } }),
        callOut: false,
        amount: row.amount === null || row.amount === undefined ? undefined : Number(row.amount),
        currency: row.currency || undefined,
        // Sorted by the day the job was done, not the day it was imported.
        createdAt: String(row.completedDate || row.scheduledDate || row.createdAt),
        completedAt: row.completedDate || undefined,
        workerName: row.workerName || undefined,
            details,
          }
        })
        .map((row) => (RETURN_VISIT.test(String(row.details?.failureType || '')) ? { ...row, returnVisit: true } : row))
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String((error as { message?: unknown } | null)?.message ?? error)
      if (/no such table/i.test(message)) return []
      throw error
    }
  }

  public csv(orgTenantId: string, filter: JobRegisterFilter = {}): string {
    const names = operationsRegisterService.memberNamesSafe(orgTenantId)
    const header = [
      'Job',
      'Source',
      'Status',
      'Step',
      'Store',
      'PO',
      'Client',
      'Description',
      'Location',
      'Problem',
      'Booked for',
      'Branch',
      'Priority',
      'Worker',
      'Van',
      'Call-out',
      'Amount',
      'Currency',
      'Received',
      'Completed',
    ]
    const lines = this.rows(orgTenantId, filter).map((row) =>
      [
        row.reference,
        fieldJobSourceLabel(row.source),
        jobRegisterCategoryLabel(row.category),
        row.step,
        row.storeNumber,
        row.poNumber,
        row.clientName,
        row.description,
        row.location,
        row.problemType,
        row.scheduledDate,
        row.branch,
        row.priority === 'out_of_hours' ? 'Out of hours' : row.priority,
        row.assigneeId ? names.get(row.assigneeId) || 'Team member' : row.workerName,
        row.vehicle,
        row.callOut ? 'Yes' : 'No',
        row.amount,
        row.currency,
        String(row.createdAt || '').slice(0, 10),
        String(row.completedAt || '').slice(0, 10),
      ]
        .map(csvCell)
        .join(','),
    )
    return `\uFEFF${[header.join(','), ...lines].join('\r\n')}\r\n`
  }

  public report(
    orgTenantId: string,
    filter: Pick<JobRegisterFilter, 'from' | 'to' | 'source'> = {},
    options: { siteLimit?: number } = {},
  ): JobReport {
    const rows = this.rows(orgTenantId, filter)
    const names = operationsRegisterService.memberNamesSafe(orgTenantId)
    const counts = {
      not_booked: 0,
      pending: 0,
      assigned: 0,
      active: 0,
      arrived: 0,
      on_hold: 0,
      failed: 0,
      completed: 0,
      reconciled: 0,
      cancelled: 0,
    } as Record<JobRegisterCategory, number>
    const sources = new Map<FieldJobSource, number>()
    const stores = new Map<string, { name?: string; open: number; completed: number; total: number; failed: number }>()
    const workers = new Map<
      string,
      {
        userId: string
        name: string
        oldSystem?: boolean
        open: number
        completed: number
        failed: number
        toAssign?: number
      }
    >()
    const branches = new Map<string, Omit<JobReport['byBranch'][number], 'branch'>>()
    const problems = new Map<string, { problemType: string; open: number; total: number }>()
    const durations: number[] = []
    let fixed = 0
    let returnVisits = 0
    for (const row of rows) {
      // A visit that failed and needed another one counts against the first-time fix rate, even if the old system closed it as cancelled.
      if (row.returnVisit) returnVisits += 1
      else if (DONE.has(row.category)) fixed += 1
      counts[row.category] += 1
      sources.set(row.source, (sources.get(row.source) || 0) + 1)
      const open = isOpen(row.category)
      const branchName = String(row.branch || '').trim() || 'Unassigned'
      const branch = branches.get(branchName) || {
        open: 0,
        completed: 0,
        total: 0,
        unassigned: 0,
        assigned: 0,
        inProgress: 0,
        onHold: 0,
        failed: 0,
        urgent: 0,
      }
      branch.total += 1
      if (open) {
        branch.open += 1
        if (row.category === 'pending' || row.category === 'not_booked') branch.unassigned += 1
        else if (row.category === 'assigned') branch.assigned += 1
        else if (row.category === 'active' || row.category === 'arrived') branch.inProgress += 1
        else if (row.category === 'on_hold') branch.onHold += 1
        else if (row.category === 'failed') branch.failed += 1
        if (row.priority === 'urgent' || (!row.priority && row.callOut)) branch.urgent += 1
      }
      if (DONE.has(row.category)) branch.completed += 1
      branches.set(branchName, branch)
      if (row.storeNumber) {
        const store = stores.get(row.storeNumber) || { open: 0, completed: 0, total: 0, failed: 0 }
        store.total += 1
        if (row.category === 'failed' || row.returnVisit) store.failed += 1
        if (open) store.open += 1
        if (DONE.has(row.category)) store.completed += 1
        const site = siteNameOf(row)
        if (!store.name && site) store.name = site
        stores.set(row.storeNumber, store)
      }
      const workerName = row.workerName?.trim()
      const workerKey = row.assigneeId || (workerName ? `old:${workerName.toLowerCase()}` : '')
      if (workerKey) {
        const worker =
          workers.get(workerKey) ||
          (row.assigneeId
            ? {
                userId: row.assigneeId,
                name: names.get(row.assigneeId) || 'Team member',
                open: 0,
                completed: 0,
                failed: 0,
              }
            : { userId: '', name: workerName!, oldSystem: true, open: 0, completed: 0, failed: 0, toAssign: 0 })
        if (OPEN.has(row.category)) {
          if (row.assigneeId) worker.open += 1
          else worker.toAssign = (worker.toAssign || 0) + 1
        }
        if (DONE.has(row.category)) worker.completed += 1
        if (row.category === 'failed') worker.failed += 1
        workers.set(workerKey, worker)
      }
      const problemType = row.problemType?.trim()
      if (problemType) {
        const key = problemType.toLowerCase()
        const problem = problems.get(key) || { problemType, open: 0, total: 0 }
        problem.total += 1
        if (open) problem.open += 1
        problems.set(key, problem)
      }
      // An imported job has no "received" day, so it would only pull the average to zero.
      if (DONE.has(row.category) && row.completedAt && row.kind !== 'history') {
        const days = (Date.parse(row.completedAt) - Date.parse(row.createdAt)) / 86_400_000
        if (Number.isFinite(days) && days >= 0) durations.push(days)
      }
    }
    const storeNames = new Map(
      listContacts(orgTenantId)
        .filter((contact) => contact.storeNumber)
        .map((contact) => [String(contact.storeNumber), contact.name]),
    )
    const filtered = Boolean(filter.from || filter.to)
    const everything = filtered ? this.rows(orgTenantId, { source: filter.source }) : rows
    return {
      from: filter.from || undefined,
      to: filter.to || undefined,
      total: rows.length,
      counts,
      bySource: [...sources.entries()]
        .map(([source, count]) => ({ source, label: fieldJobSourceLabel(source), count }))
        .sort((a, b) => b.count - a.count),
      byStore: [...stores.entries()]
        .map(([storeNumber, { name, open, completed, total, failed }]) => {
          const storeName = storeNames.get(storeNumber) || name
          return {
            storeNumber,
            ...(storeName ? { name: storeName } : {}),
            open,
            completed,
            total,
            ...(total > 0 ? { completedPercent: Math.round((completed / total) * 100) } : {}),
            ...(failed > 0 ? { failed } : {}),
          }
        })
        .sort((a, b) => b.open - a.open || b.total - a.total)
        .slice(0, options.siteLimit ?? 20),
      byWorker: [...workers.values()].sort(
        (a, b) =>
          b.open - a.open || (b.toAssign || 0) - (a.toAssign || 0) || b.completed - a.completed,
      ),
      byBranch: [...branches.entries()]
        .map(([branch, values]) => ({ branch, ...values }))
        .sort((a, b) => b.open - a.open || b.total - a.total || a.branch.localeCompare(b.branch)),
      byProblemType: [...problems.values()].sort((a, b) => b.open - a.open || b.total - a.total).slice(0, 10),
      ...(durations.length
        ? { averageDaysToComplete: Math.round((durations.reduce((a, b) => a + b, 0) / durations.length) * 10) / 10 }
        : {}),
      firstTimeFix: {
        fixed,
        returnVisits,
        ...(fixed + returnVisits ? { percent: Math.round((fixed / (fixed + returnVisits)) * 100) } : {}),
      },
      ...nowFigures(everything),
      ...dayFigures(everything, names, storeNames),
      ...processFigures(orgTenantId, filter),
    }
  }
}

/** Today and this week, named. Brought-in history never counts here: it is not work done on the platform. */
function dayFigures(
  all: JobRegisterRow[],
  names: Map<string, string>,
  storeNames: Map<string, string>,
  now = Date.now(),
): Pick<JobReport, 'periods' | 'marked' | 'marksById' | 'todayJobs' | 'workersNow'> {
  const rows = all.filter((row) => row.kind !== 'history')
  const today = new Date(now).toISOString().slice(0, 10)
  const monday = new Date(mondayOf(now)).toISOString().slice(0, 10)
  const dayOfTime = (time: number) => (Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : '')
  const period = (from: string): PeriodFigures => {
    const figures: PeriodFigures = { from, to: today, cameIn: 0, booked: 0, nobodyOnIt: 0, onSite: 0, done: 0, failed: 0 }
    const inPeriod = (day: string) => Boolean(day) && day >= from && day <= today
    for (const row of rows) {
      const received = dayOfTime(receivedAt(row))
      const done = DONE.has(row.category) ? dayOfTime(timeOf(row.completedAt)) : ''
      const booked = String(row.scheduledDate || '').slice(0, 10)
      if (inPeriod(received)) figures.cameIn += 1
      if (inPeriod(done)) figures.done += 1
      if (!isOpen(row.category)) continue
      if (inPeriod(booked)) figures.booked += 1
      // A job from an earlier day stays on the urgent list. It does not count as today's or this week's arrival.
      const arrivedInPeriod = inPeriod(received) || inPeriod(booked)
      if (arrivedInPeriod && (row.category === 'pending' || row.category === 'not_booked') && !row.assigneeId)
        figures.nobodyOnIt += 1
      if (row.category === 'active' || row.category === 'arrived') figures.onSite += 1
      if (arrivedInPeriod && row.category === 'failed') figures.failed += 1
    }
    return figures
  }
  const workerOf = (row: JobRegisterRow) =>
    row.assigneeId ? names.get(row.assigneeId) || 'Team member' : row.workerName || undefined
  const named = (row: JobRegisterRow): NamedJob => {
    const other = row.sameStoreWith ? all.find((candidate) => candidate.id === row.sameStoreWith!.id) : undefined
    const storeName = (row.storeNumber ? storeNames.get(String(row.storeNumber)) : undefined) || siteNameOf(row)
    return {
      id: row.id,
      kind: row.kind,
      reference: row.reference,
      ...(row.storeNumber ? { storeNumber: row.storeNumber } : {}),
      ...(storeName ? { storeName } : {}),
      ...(row.poNumber ? { poNumber: row.poNumber } : {}),
      ...(row.location ? { location: row.location } : {}),
      description: String(row.description || '').replace(/\s+/g, ' ').slice(0, 140),
      category: row.category,
      ...(row.step ? { step: row.step } : {}),
      ...(row.scheduledDate ? { scheduledDate: row.scheduledDate } : {}),
      ...(workerOf(row) ? { workerName: workerOf(row) } : {}),
      receivedAt: Number.isFinite(receivedAt(row)) ? new Date(receivedAt(row)).toISOString() : row.createdAt,
      marks: row.marks || [],
      ...(row.sameStoreWith
        ? {
            sameStoreWith: {
              id: row.sameStoreWith.id,
              reference: row.sameStoreWith.reference,
              ...(other && workerOf(other) ? { workerName: workerOf(other) } : {}),
            },
          }
        : {}),
    }
  }
  const worst = (row: JobRegisterRow) => Math.min(...(row.marks || []).map((mark) => MARK_ORDER.indexOf(mark)))
  const marked = rows
    .filter((row) => row.marks?.length)
    .sort((a, b) => worst(a) - worst(b) || receivedAt(a) - receivedAt(b))
    .slice(0, 40)
    .map(named)
  const todayJobs = rows
    .filter(
      (row) =>
        isOpen(row.category) &&
        (String(row.scheduledDate || '').slice(0, 10) === today || dayOfTime(receivedAt(row)) === today),
    )
    .sort((a, b) => String(a.scheduledTime || '99').localeCompare(String(b.scheduledTime || '99')))
    .slice(0, 40)
    .map(named)
  const workers = new Map<string, JobReport['workersNow'][number]>()
  for (const row of rows) {
    if (!row.assigneeId) continue
    const worker = workers.get(row.assigneeId) || {
      userId: row.assigneeId,
      name: names.get(row.assigneeId) || 'Team member',
      assigned: 0,
      onSite: 0,
      doneToday: 0,
      doneThisWeek: 0,
      failed: 0,
      stores: [],
    }
    if (WORKER_ON.has(row.category)) {
      worker.assigned += 1
      if (row.storeNumber && !worker.stores.includes(String(row.storeNumber))) worker.stores.push(String(row.storeNumber))
    }
    if (row.category === 'active' || row.category === 'arrived') worker.onSite += 1
    if (row.category === 'failed' || row.returnVisit) worker.failed += 1
    const done = DONE.has(row.category) ? dayOfTime(timeOf(row.completedAt)) : ''
    if (done === today) worker.doneToday += 1
    if (done && done >= monday) worker.doneThisWeek += 1
    workers.set(row.assigneeId, worker)
  }
  return {
    periods: { today: period(today), week: period(monday) },
    marked,
    marksById: Object.fromEntries(rows.filter((row) => row.marks?.length).map((row) => [row.id, row.marks!])),
    todayJobs,
    workersNow: [...workers.values()]
      .filter((worker) => worker.assigned || worker.doneThisWeek || worker.failed)
      .sort((a, b) => b.failed - a.failed || b.assigned - a.assigned || b.doneThisWeek - a.doneThisWeek),
  }
}

function processFigures(orgTenantId: string, filter: { from?: string; to?: string }): { process: WorkFigures } | Record<string, never> {
  const process = workEventService.figures(orgTenantId, filter)
  return process ? { process } : {}
}

function isOpen(category: JobRegisterCategory): boolean {
  return OPEN.has(category) || category === 'not_booked'
}

function timeOf(value: string | undefined): number {
  const text = String(value || '').trim()
  if (!text) return NaN
  return Date.parse(/^\d{4}-\d{2}-\d{2} \d/.test(text) ? `${text.replace(' ', 'T')}Z` : text)
}

/** When a job came in: the old system's received time for an imported one, otherwise when it was made. */
function receivedAt(row: JobRegisterRow): number {
  const received = timeOf(row.details?.receivedAt)
  return Number.isFinite(received) ? received : row.kind === 'history' ? NaN : timeOf(row.createdAt)
}

function mondayOf(time: number): number {
  const day = new Date(time)
  day.setUTCHours(0, 0, 0, 0)
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7))
  return day.getTime()
}

/** Today, overdue and the weekly trend, from every row (the date filter does not apply to "now"). */
function nowFigures(rows: JobRegisterRow[], now = Date.now()): Pick<JobReport, 'today' | 'weekly'> {
  const DAY = 86_400_000
  const today = new Date(now).toISOString().slice(0, 10)
  const thisWeek = mondayOf(now)
  const weekly = Array.from({ length: 8 }, (_, index) => ({
    weekStart: new Date(thisWeek - (7 - index) * 7 * DAY).toISOString().slice(0, 10),
    received: 0,
    completed: 0,
  }))
  const firstWeek = thisWeek - 7 * 7 * DAY
  const figures = {
    date: today,
    scheduled: 0,
    overdue: 0,
    unassigned: 0,
    urgent: 0,
    outOfHours: 0,
    receivedLast7Days: 0,
    completedLast7Days: 0,
    completedLast30Days: 0,
  }
  let oldest = NaN
  for (const row of rows) {
    const received = receivedAt(row)
    const completed = DONE.has(row.category) ? timeOf(row.completedAt) : NaN
    if (Number.isFinite(received)) {
      if (now - received <= 7 * DAY) figures.receivedLast7Days += 1
      if (received >= firstWeek) weekly[Math.min(7, Math.floor((received - firstWeek) / (7 * DAY)))].received += 1
    }
    if (Number.isFinite(completed)) {
      if (now - completed <= 7 * DAY) figures.completedLast7Days += 1
      if (now - completed <= 30 * DAY) figures.completedLast30Days += 1
      if (completed >= firstWeek) weekly[Math.min(7, Math.floor((completed - firstWeek) / (7 * DAY)))].completed += 1
    }
    if (!isOpen(row.category)) continue
    if (row.category === 'pending' || row.category === 'not_booked') figures.unassigned += 1
    if (row.priority === 'urgent' || (!row.priority && row.callOut)) figures.urgent += 1
    if (row.priority === 'out_of_hours') figures.outOfHours += 1
    const booked = String(row.scheduledDate || '').slice(0, 10)
    if (DATE.test(booked)) {
      if (booked === today) figures.scheduled += 1
      else if (booked < today && row.category !== 'failed') figures.overdue += 1
    }
    const waitingFrom = Number.isFinite(received) ? countedFrom(received, now) : received
    if (Number.isFinite(waitingFrom) && !(waitingFrom >= oldest)) oldest = waitingFrom
  }
  return {
    today: {
      ...figures,
      ...(Number.isFinite(oldest) ? { oldestOpenDays: Math.max(0, Math.floor((now - oldest) / DAY)) } : {}),
    },
    weekly,
  }
}

export const jobRegisterService = new JobRegisterService()
