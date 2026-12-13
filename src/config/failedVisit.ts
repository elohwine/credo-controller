/**
 * A visit the worker could not finish (no access, store closed, parts needed…) and its re-booking.
 * One list of reasons for the server, the website and the phone app.
 */
export const FAILED_VISIT_REASONS = [
  { code: 'no_access', label: 'No access to the site' },
  { code: 'store_closed', label: 'Store closed' },
  { code: 'nobody_on_site', label: 'Nobody there to let us in or sign off' },
  { code: 'parts_needed', label: 'Parts or materials needed' },
  { code: 'more_work', label: 'More work needed than booked' },
  { code: 'wrong_details', label: 'Wrong address or job details' },
  { code: 'weather', label: 'Weather' },
  { code: 'other', label: 'Other' },
] as const

export type FailedVisitReason = (typeof FAILED_VISIT_REASONS)[number]['code']

export interface FailedVisit {
  id: string
  reason: FailedVisitReason
  note?: string
  at: string
  /** Who reported it: the worker on site, or the office logging a phoned-in failure. */
  by?: string
  /** The worker on the job when the visit failed. Stays with them after a re-booking. */
  workerId?: string
  status: 'open' | 'rebooked'
  rebookedAt?: string
  rebookedBy?: string
  rebookedFor?: string
  rebookedTo?: string
  rebookNote?: string
}

export function isFailedVisitReason(value: unknown): value is FailedVisitReason {
  return FAILED_VISIT_REASONS.some((item) => item.code === value)
}

export function failedVisitReasonLabel(code: unknown): string {
  return FAILED_VISIT_REASONS.find((item) => item.code === code)?.label || 'Could not finish'
}

export function failedVisitsOf(state: Record<string, any> | null | undefined): FailedVisit[] {
  return Array.isArray(state?.failedVisits) ? (state!.failedVisits as FailedVisit[]) : []
}

/** Why a re-booking date cannot be used, or nothing when it can. `today` is YYYY-MM-DD. */
export function rebookDateError(value: unknown, today = new Date().toISOString().slice(0, 10)): string | undefined {
  const date = String(value || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T12:00:00Z`))) {
    return 'Choose the new date for the visit.'
  }
  if (date < today) return 'The new date cannot be in the past.'
  return undefined
}

/** The visit still waiting for the office to re-book it, if any. A job has at most one. */
export function openFailedVisit(state: Record<string, any> | null | undefined): FailedVisit | undefined {
  return failedVisitsOf(state).find((visit) => visit?.status === 'open')
}

/**
 * A job booked again after it failed keeps its number with `_2`, `_3` after it (the old system's notation,
 * "1199_2"). The number before the suffix ties the visits together.
 */
export function redoBaseOf(reference: unknown): string {
  return String(reference || '').trim().replace(/_\d{1,2}$/, '')
}

/** Which visit the reference is: 1 for the first booking, 2 for `_2`. */
export function redoNumberOf(reference: unknown): number {
  const match = /_(\d{1,2})$/.exec(String(reference || '').trim())
  return match ? Math.max(1, Number(match[1])) : 1
}

/** The reference for the next booking of the same job: "1199" with "1199" booked gives "1199_2". */
export function nextRedoReference(reference: string, bookedReferences: Iterable<string>): string {
  const base = redoBaseOf(reference)
  if (!base) return String(reference || '').trim()
  let highest = redoNumberOf(reference)
  for (const other of bookedReferences) {
    if (redoBaseOf(other).toUpperCase() === base.toUpperCase()) highest = Math.max(highest, redoNumberOf(other))
  }
  return `${base}_${highest + 1}`
}

/** One earlier go at this job or site, in the words the next worker reads. */
export interface EarlierVisit {
  key: string
  kind: 'failed_visit' | 'earlier_job'
  title: string
  detail?: string
  at?: string
  /** The earlier job, when it is a job of its own (open it from the Brief). */
  jobId?: string
  reference?: string
}

const EARLIER_JOB_OUTCOME: Record<string, string> = {
  failed: 'Could not be finished',
  completed: 'Finished',
  reconciled: 'Finished',
  cancelled: 'Cancelled',
}

/**
 * What went wrong before, for the worker who takes the job next: the visits that failed on this job, and
 * the earlier bookings of the same job at the same store (`1199`, then `1199_2`). Oldest first.
 */
export function earlierVisits(input: {
  runId?: string
  state?: Record<string, any> | null
  reference?: string
  storeNumber?: string
  jobs?: Array<{
    id: string
    kind?: string
    reference?: string
    storeNumber?: string
    category?: string
    createdAt?: string
    description?: string
    lastFailedVisit?: { reason?: string; label?: string; note?: string; at?: string }
  }>
}): EarlierVisit[] {
  const out: EarlierVisit[] = []
  for (const visit of failedVisitsOf(input.state)) {
    const detail = [
      visit.note,
      visit.status === 'rebooked' && visit.rebookedFor ? `Booked again for ${visit.rebookedFor}` : undefined,
      visit.rebookNote,
    ]
      .map((part) => String(part || '').trim())
      .filter(Boolean)
      .join(' · ')
    out.push({
      key: `failed:${visit.id}`,
      kind: 'failed_visit',
      title: failedVisitReasonLabel(visit.reason),
      ...(detail ? { detail } : {}),
      at: visit.at,
    })
  }
  const base = redoBaseOf(input.reference).toUpperCase()
  const mine = redoNumberOf(input.reference)
  const store = String(input.storeNumber || '').trim()
  if (base && mine > 1) {
    for (const job of input.jobs || []) {
      if (job.id === input.runId || job.kind === 'intake') continue
      if (redoBaseOf(job.reference).toUpperCase() !== base) continue
      if (store && String(job.storeNumber || '').trim() && String(job.storeNumber).trim() !== store) continue
      const number = redoNumberOf(job.reference)
      if (number >= mine) continue
      const failure = job.lastFailedVisit
      const failureWords = failure
        ? [failure.label || failedVisitReasonLabel(failure.reason), String(failure.note || '').trim()]
            .filter(Boolean)
            .join(' · ')
        : ''
      out.push({
        key: `job:${job.id}`,
        kind: 'earlier_job',
        title: `Visit ${number} · ${job.reference}`,
        detail: [
          failureWords || EARLIER_JOB_OUTCOME[String(job.category || '')] || 'Open',
          !failureWords ? String(job.description || '').trim() : '',
        ]
          .filter(Boolean)
          .join(' · '),
        at: failure?.at || job.createdAt,
        jobId: job.id,
        reference: job.reference,
      })
    }
  }
  return out.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')))
}

/** One line for Details when Earlier visits exist: "Last visit failed: Store closed · note". */
export function lastFailedVisitLine(visits: EarlierVisit[]): string | undefined {
  const prior = [...visits].reverse().find((visit) => visit.kind === 'failed_visit' || visit.kind === 'earlier_job')
  if (!prior) return undefined
  const detail = String(prior.detail || '').trim()
  const what = detail || prior.title
  if (!what) return undefined
  return `Last visit failed: ${what}`
}
