/**
 * What an inbox message about a field job says before it is opened: which job it is, what the work
 * is and where, when it is booked, and whether it is urgent. One wording for every card the job
 * writes (assigned, reassigned, next step, needs a worker, assignment record, attention), so a worker
 * reads "Store 2034 · PO 4500123 / PPM · Plumbing · Leaking tap in the kitchen" and not "Job 6249…".
 */

export interface FieldJobCopyInput {
  reference?: unknown
  poNumber?: unknown
  storeNumber?: unknown
  orderType?: unknown
  problemType?: unknown
  description?: unknown
  priority?: unknown
  scheduledDate?: unknown
  scheduledTime?: unknown
  location?: unknown
  clientName?: unknown
  branch?: unknown
}

export interface FieldJobInboxCopy {
  /** Which job: "Store 2034 · PO 4500123", or "Job 624976159" when there is no store. */
  title: string
  /** What the work is: "PPM · Plumbing · Leaking tap in the kitchen". */
  about: string
  /** Where and when: "12 High St, Harare · Booked 12 Dec · Urgent". */
  where: string
  /** `about` then `where`, one per line. */
  summary: string
  /** Fields a card carries so the phone and the website can show the same two lines. */
  metadata: Record<string, string>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function text(value: unknown, max = 200): string {
  const cleaned = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length > max ? `${cleaned.slice(0, max - 1).trimEnd()}…` : cleaned
}

function bookedOn(value: unknown): string {
  const raw = text(value, 40)
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw)
  if (!match) return raw
  const month = MONTHS[Number(match[2]) - 1]
  return month ? `${Number(match[3])} ${month}` : raw
}

function priorityWord(value: unknown): string {
  const key = text(value, 40).toLowerCase().replace(/[\s-]+/g, '_')
  if (key === 'urgent') return 'Urgent'
  if (key === 'out_of_hours') return 'Out of hours'
  return ''
}

function orderWord(value: unknown): string {
  const key = text(value, 20).toLowerCase()
  if (key === 'ppm') return 'PPM'
  if (key === 'reactive') return 'Reactive'
  return ''
}

/** The words a card carries for a job. `fallbackRef` is the run id, used only when the job has no number. */
export function fieldJobInboxCopy(input: FieldJobCopyInput | null | undefined, fallbackRef?: string): FieldJobInboxCopy {
  const job = input || {}
  const store = text(job.storeNumber, 40)
  const po = text(job.poNumber, 80)
  const reference = text(job.reference, 80)
  const ref = reference && !UUID.test(reference) ? reference : text(fallbackRef, 80)
  const numbered = po || (ref && !UUID.test(ref) ? ref : '')
  const client = text(job.clientName, 80)
  const title = store
    ? `Store ${store.replace(/^store\s*/i, '')}${po ? ` · PO ${po}` : ref && !UUID.test(ref) ? ` · Job ${ref}` : ''}`
    : po
      ? `PO ${po}`
      : client
        ? `${client}${numbered ? ` · Job ${numbered}` : ''}`
        : numbered
          ? `Job ${numbered}`
          : 'Field job'
  const description = text(job.description, 140)
  const problem = text(job.problemType, 60)
  const about = [orderWord(job.orderType), problem, description]
    .filter((part, index, all) => part && all.findIndex((other) => other.toLowerCase() === part.toLowerCase()) === index)
    .join(' · ')
  const when = bookedOn(job.scheduledDate)
  const time = text(job.scheduledTime, 20)
  const location = text(job.location, 90)
  const where = [location, when ? `Booked ${when}${time ? ` ${time}` : ''}` : '', priorityWord(job.priority)]
    .filter(Boolean)
    .join(' · ')
  const metadata: Record<string, string> = {}
  const put = (key: string, value: string) => {
    if (value) metadata[key] = value
  }
  put('jobTitle', title)
  put('jobAbout', about)
  put('jobWhere', where)
  put('description', text(job.description, 500))
  put('location', text(job.location, 300))
  put('scheduledDate', text(job.scheduledDate, 40))
  put('storeNumber', store)
  put('poNumber', po)
  put('orderType', orderWord(job.orderType).toLowerCase())
  put('problemType', problem)
  put('clientName', text(job.clientName, 200))
  return { title, about, where, summary: [about, where].filter(Boolean).join('\n'), metadata }
}

/**
 * The short name of a job for a sentence or a title: "Store 2034 · PO 624976159", "PO 624976159" or the
 * request reference. Use it wherever an inbox message names a job, so no card says only "job FR-…".
 */
export function fieldJobName(input: FieldJobCopyInput | null | undefined, fallbackRef?: string): string {
  return fieldJobInboxCopy(input, fallbackRef).title.replace(/^Job /, '')
}

/** The card text for a job: its summary, then what the person should do. */
export function fieldJobCardBody(copy: FieldJobInboxCopy, instruction: string): string {
  return [copy.summary, instruction].filter(Boolean).join('\n')
}
