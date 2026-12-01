/**
 * Times from the jobs mailbox.
 *
 * Graph always returns receivedDateTime in UTC. The email's own Date header, when it has one,
 * is the clock and zone the sender wrote. A .co.uk mailbox is shown in UK time, which is the
 * clock Outlook uses for that mailbox in winter (GMT) and summer (BST). The viewer's own zone
 * is not used, so a person in another country does not see the sync moved by their offset.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTH_NUMBER: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
}

export interface MailClock {
  timeZone: string
  label: string
}

/** The clock for a mailbox address. A UK address uses UK time. Anything else stays in UTC, named. */
export function mailboxClock(mailbox?: string | null): MailClock {
  const host = String(mailbox || '').split('@')[1] || ''
  if (/(^|\.)uk$/i.test(host)) return { timeZone: 'Europe/London', label: 'UK time' }
  return { timeZone: 'UTC', label: 'UTC' }
}

/**
 * The sender's Date header as an ISO time that still carries its offset, for example
 * "2026-11-29T16:29:11-08:00". Undefined when the header has no zone to keep.
 */
export function originalMailStamp(header?: string | null): string | undefined {
  const text = String(header || '').replace(/\s+/g, ' ').trim()
  const match = text.match(
    /(\d{1,2}) ([A-Za-z]{3,9}) (\d{4}) (\d{2}):(\d{2})(?::(\d{2}))? (?:GMT|UTC|Z|([+-])(\d{2}):?(\d{2}))$/,
  )
  if (!match) return undefined
  const month = MONTH_NUMBER[match[2].slice(0, 3).toLowerCase()]
  if (!month) return undefined
  const day = match[1].padStart(2, '0')
  const second = match[6] || '00'
  const offset = match[7] ? `${match[7]}${match[8]}:${match[9]}` : '+00:00'
  return `${match[3]}-${month}-${day}T${match[4]}:${match[5]}:${second}${offset}`
}

interface Wall {
  year: string
  month: string
  day: string
  hour: string
  minute: string
  offsetMinutes: number
}

function wallOf(value: string): Wall | undefined {
  const match = value.trim().match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?(?:\.\d+)?([+-])(\d{2}):?(\d{2})$/,
  )
  if (!match) return undefined
  const sign = match[6] === '-' ? -1 : 1
  return {
    year: match[1],
    month: match[2],
    day: match[3],
    hour: match[4],
    minute: match[5],
    offsetMinutes: sign * (Number(match[7]) * 60 + Number(match[8])),
  }
}

function offsetLabel(minutes: number): string {
  if (minutes === 0) return 'GMT'
  const sign = minutes > 0 ? '+' : '-'
  const abs = Math.abs(minutes)
  const hours = Math.floor(abs / 60)
  const rest = abs % 60
  return rest ? `UTC${sign}${hours}:${String(rest).padStart(2, '0')}` : `UTC${sign}${hours}`
}

function partsIn(date: Date, timeZone: string): Record<string, string> {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const read = (type: string) => parts.find((part) => part.type === type)?.value || ''
  return { year: read('year'), month: read('month'), day: read('day'), hour: read('hour'), minute: read('minute') }
}

function words(day: string, month: string, year: string, hour: string, minute: string): string {
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}, ${hour}:${minute}`
}

/** Date and time for a mailbox stamp. An offset on the value is kept; a UTC instant uses the mailbox clock. */
export function formatMailTime(value?: string | null, zone?: MailClock | null): string {
  const text = String(value || '').trim()
  if (!text) return ''
  const clock = zone || { timeZone: 'UTC', label: 'UTC' }
  const wall = wallOf(text)
  if (wall) {
    const shown = words(wall.day, wall.month, wall.year, wall.hour, wall.minute)
    const instant = new Date(text)
    const there = Number.isNaN(instant.getTime()) ? undefined : partsIn(instant, clock.timeZone)
    const same = there && there.year === wall.year && there.month === wall.month && there.day === wall.day && there.hour === wall.hour && there.minute === wall.minute
    return `${shown} (${same ? clock.label : offsetLabel(wall.offsetMinutes)})`
  }
  const date = new Date(text.length === 10 ? `${text}T12:00:00Z` : text)
  if (Number.isNaN(date.getTime())) return text
  const there = partsIn(date, clock.timeZone)
  return `${words(there.day, there.month, there.year, there.hour, there.minute)} (${clock.label})`
}

/**
 * The same instant on the UK clock. A value with no zone is the stored UTC time
 * (the form `created_at` uses). The viewer's own zone is not used.
 */
export function formatUkTime(value?: string | null): string {
  const text = String(value || '').trim()
  if (!text) return ''
  const bare = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text)
  const normalized = bare
    ? `${bare[1]}T${bare[2] || '12'}:${bare[3] || '00'}:${bare[4] || '00'}Z`
    : text
  const date = new Date(normalized)
  if (Number.isNaN(date.getTime())) return ''
  return formatMailTime(date.toISOString(), { timeZone: 'Europe/London', label: 'UK time' })
}
