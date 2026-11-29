/**
 * SenseHR's Automate endpoints (Employee Core Data and Calendar Events) as `ExternalPerson` and
 * `ExternalAbsence`. Each organisation is given its own endpoint address and API key. The file
 * adapter (`senseHrFile`) returns the same shapes from a CSV.
 *
 * Calendar events of a working kind (overtime, working from home) are left out. Sickness reasons
 * are not stored: SenseHR treats them as health information.
 */
import { connectedHttp } from './http'
import type { ExternalAbsence, ExternalBatch, ExternalDate, ExternalPerson, PeopleAdapter } from './types'

const ENDPOINT = /^https:\/\/api\.automate\.sensewp\.com\/package\/http\/endpoint\/[A-Za-z0-9-]{8,}$/

type SenseRecord = Record<string, unknown>

export function senseEndpoint(value: unknown): string {
  const url = String(value || '').trim()
  if (!ENDPOINT.test(url)) {
    throw new Error('The SenseHR address must be the endpoint SenseHR gave you, starting with https://api.automate.sensewp.com/package/http/endpoint/.')
  }
  return url
}

function isoDay(value: unknown): ExternalDate {
  if (value == null || value === '') return ''
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value))
  return match ? match[1] : null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function firstText(value: unknown): string {
  if (Array.isArray(value)) return text(value[0])
  return text(value)
}

function hoursOf(value: unknown): number | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const current = value.find((entry) => entry && typeof entry === 'object' && (entry as SenseRecord).isCurrent) || value[0]
  const hours = Number((current as SenseRecord)?.contractedHours)
  return Number.isFinite(hours) ? hours : null
}

/** One employee from the Employee Core Data API. */
export function mapSenseEmployee(raw: SenseRecord, row: number): ExternalPerson | null {
  const first = text(raw.firstName)
  const last = text(raw.lastName)
  const email = text(raw.emailAddress)
  const staffNumber = text(raw.employeeId).toUpperCase()
  const senseHrId = text(raw.senseHrId)
  if (!first && !last && !email && !staffNumber && !senseHrId) return null
  const managers = Array.isArray(raw.lineManagers) ? raw.lineManagers : []
  const manager = (managers[0] && typeof managers[0] === 'object' ? managers[0] : {}) as SenseRecord
  return {
    row,
    externalId: senseHrId || staffNumber || email.toLowerCase(),
    staffNumber,
    email,
    phone: '',
    first,
    last,
    jobTitle: firstText(raw.jobTitles),
    department: firstText(raw.departments),
    startDate: isoDay(raw.startDate),
    endDate: isoDay(raw.lastDayOfEmployment),
    contractText: text(raw.employmentType),
    hours: hoursOf(raw.workingHourPattern),
    entitlement: null,
    carried: null,
    lineManager: text(manager.name),
  }
}

function absenceState(status: string): ExternalAbsence['state'] {
  const value = status.toUpperCase()
  if (value === 'PENDING') return 'pending'
  if (value === 'DECLINED' || value === 'REJECTED') return 'declined'
  if (value === 'CANCELLED' || value === 'CANCELED') return 'cancelled'
  return 'approved'
}

/**
 * One calendar event. Working events are null. `people` supplies the staff number and email,
 * which the event itself does not carry.
 */
export function mapSenseAbsence(raw: SenseRecord, row: number, people: Map<string, ExternalPerson>): ExternalAbsence | null {
  const eventType = text(raw.eventType).toUpperCase()
  if (eventType !== 'TIME_OFF' && eventType !== 'SICKNESS') return null
  const senseHrId = text(raw.senseHrId)
  const person = people.get(senseHrId)
  const first = text(raw.firstName) || person?.first || ''
  const last = text(raw.lastName) || person?.last || ''
  const start = isoDay(raw.startDate)
  const end = isoDay(raw.endDate) || start
  const eventId = text(raw.plannerEventId)
  if (!eventId && !senseHrId) return null
  return {
    row,
    externalId: `${eventId}:${senseHrId}`,
    staffNumber: person?.staffNumber || '',
    email: person?.email || '',
    first,
    last,
    typeText: eventType === 'SICKNESS' ? 'Sickness' : text(raw.eventTitle) || 'Holiday',
    start,
    end,
    days: undefined,
    state: absenceState(text(raw.status)),
    notes: text(raw.notes),
  }
}

async function postData(url: string, apiKey: string, body: Record<string, unknown>): Promise<SenseRecord[]> {
  const response = await connectedHttp(url, {
    method: 'POST',
    headers: { Authorization: apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  })
  const data = (response.body as SenseRecord | null)?.data
  if (response.status >= 400 || !Array.isArray(data)) {
    throw new Error('SenseHR did not accept that connection. Check the key and the endpoint address.')
  }
  return data.filter((entry): entry is SenseRecord => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
}

export async function fetchSensePeople(employeesUrl: string, apiKey: string): Promise<ExternalPerson[]> {
  const rows = await postData(employeesUrl, apiKey, { listType: 'ACTIVE_AND_LEAVERS', IncludeWorkPattern: true })
  const people: ExternalPerson[] = []
  rows.forEach((row, index) => {
    const person = mapSenseEmployee(row, index + 1)
    if (person) people.push(person)
  })
  return people
}

export async function fetchSenseAbsences(
  absencesUrl: string,
  apiKey: string,
  people: ExternalPerson[],
  today = new Date().toISOString().slice(0, 10),
): Promise<ExternalAbsence[]> {
  const year = Number(today.slice(0, 4))
  const byId = new Map(people.map((person) => [person.externalId, person]))
  const rows = await postData(absencesUrl, apiKey, { startDate: `${year - 1}-01-01`, endDate: `${year + 1}-12-31` })
  const absences: ExternalAbsence[] = []
  rows.forEach((row, index) => {
    const absence = mapSenseAbsence(row, index + 1, byId)
    if (absence) absences.push(absence)
  })
  return absences
}

/** A sync adapter around records already read, so the importer stays synchronous. */
export function senseHrLiveAdapter(people: ExternalPerson[], absences: ExternalAbsence[]): PeopleAdapter {
  const staff: ExternalBatch<ExternalPerson> = { understood: [], ignored: [], missing: [], records: people }
  const spells: ExternalBatch<ExternalAbsence> = { understood: [], ignored: [], missing: [], records: absences }
  return { provider: 'sensehr', how: 'api', people: () => staff, absences: () => spells }
}
