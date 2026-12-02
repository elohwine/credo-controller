import { emailSubjectLine } from '../../config/fieldJobSource'

/**
 * Read a client's job email into the fields of a job intake. Stores write in many ways, so every
 * field is optional except the description; the dispatcher checks the rest before starting the job.
 */

export interface ParsedJobEmail {
  storeNumber?: string
  poNumber?: string
  problemType?: string
  description: string
  location?: string
  clientPhone?: string
  scheduledDate?: string
  amount?: number
  currency?: string
  callOut: boolean
  /** Set when the sender wrote that the work is outside normal hours ("(OOH)", "out of hours"). */
  priority?: 'out_of_hours'
}

const OUT_OF_HOURS = /\b(?:out[\s_-]?of[\s_-]?hours|ooh)\b/i

/**
 * An email that says the work is out of hours, in its subject or in what the sender wrote
 * (not the quoted mail below it). The time the email arrived says nothing about it.
 */
export function emailIsOutOfHours(subject: string | undefined, body: string | undefined, contentType?: string): boolean {
  if (OUT_OF_HOURS.test(String(subject || ''))) return true
  const text = emailBodyText(body || '', contentType)
  return OUT_OF_HOURS.test(readRequest(text).part)
}

const PROBLEM_TYPES: Array<[RegExp, string]> = [
  [/\b(plumb|leak|pipe|drain|toilet|tap|geyser|water)/i, 'Plumbing'],
  [/\b(electric|wiring|socket|light|power|db board|breaker)/i, 'Electrical'],
  [/\b(paint)/i, 'Painting'],
  [/\b(hvac|air ?con|aircon|a\/c|fridge|refrigerat|chiller|cooling)/i, 'HVAC'],
]

/** Strip HTML to readable lines. */
export function emailBodyText(body: string, contentType?: string): string {
  const html = contentType ? contentType.toLowerCase() === 'html' : /<\w+[^>]*>/.test(body)
  const text = html
    ? body
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&quot;/gi, '"')
    : body
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line, index, lines) => line || (index > 0 && lines[index - 1]))
    .join('\n')
    .trim()
}

/** The value after the first label that appears, trying the labels in order. */
function field(text: string, ...labels: string[]): string | undefined {
  for (const label of labels) {
    const match = new RegExp(
      `(?:^|\\n|\\s)(?:${label})(?![a-z])\\s*(?:no\\.?|number|#|ref(?:erence)?)?\\s*[:#\\-]?\\s*([^\\n]+)`,
      'i',
    ).exec(text)
    if (match?.[1]?.trim()) return match[1].trim()
  }
  return undefined
}

const GREETING =
  /^(hi|hello|hey|dear|good (morning|afternoon|evening|day)|morning|afternoon|to whom it may concern|i hope (you|you're|you’re|you are|all|this)|hope (you|you're|you’re|you are|all)|trust (you|this|all))\b/i
const SIGN_OFF = /^(kind regards|best regards|warm regards|regards|many thanks|thanks|thank you|cheers|best wishes|sent from|get outlook)\b/i
/** Polite closing lines that follow the request, not the request itself. */
const COURTESY = /^(thank you|thanks) (for your (assistance|help|time)|in advance|so much)\b/i
/** Where a forwarded or quoted email starts. */
const QUOTE_START = /^(-{2,}\s*(original message|forwarded message)|_{5,}|begin forwarded message|on .{6,} wrote:)/i
const HEADER_LINE = /^(from|sent|to|cc|bcc|subject|email|e-mail|e|t|m|phone|tel|mobile|cell|fax|web|www)\s*[:.]/i
const DISCLAIMER =
  /(confidential|intended recipient|privileged|caution: this email|originated from outside|consider the environment|disclaimer|registered in england|registered office|company (no|number)\b)/i
/** "Bogdana Barbulescu", "Facilities Team": a name on its own is the signature. */
const NAME_ONLY = /^[A-Z][A-Za-z'’.-]+(\s+[A-Z][A-Za-z'’.-]+){0,3}$/

/** A line that is a greeting, the sender's signature, a logo, a link or a disclaimer, not the work. */
function isSignatureLine(line: string): boolean {
  const text = line.trim()
  if (!text) return true
  if (GREETING.test(text) || SIGN_OFF.test(text) || HEADER_LINE.test(text) || DISCLAIMER.test(text)) return true
  if (/^\[(cid:|image|hss |.*logo)/i.test(text) || /^<?https?:\/\//i.test(text)) return true
  if (/^<mailto:/i.test(text)) return true
  if (/@/.test(text) && text.length < 120) return true
  if (text.length < 40 && NAME_ONLY.test(text)) return true
  return /^[\W_]+$/.test(text)
}

/**
 * A reply that only acknowledges, chases or is away: "I can confirm this has been organised.",
 * "Did this get sorted?", "I am currently on annual leave". It says nothing about the work.
 */
const NOT_THE_WORK =
  /^(i can confirm|i confirm|confirmed\b|noted\b|received\b|ok\b|okay\b|will do\b|that'?s (fine|great|perfect)|perfect\b|great\b|please see (below|attached|the attached)\.?$|see (below|attached)\.?$|i was off\b|did (this|that|it) get (sorted|done|booked)|has (this|that) been (sorted|done|booked)|any (update|news)\b|just chasing|chasing\b|following up\b|(please note )?i am (currently )?(on (annual )?leave|out of (the )?office|away)|i('m| am) (currently )?(on (annual )?leave|out of (the )?office|away))/i

/** A sentence that names no work: an acknowledgement, a chaser or an away notice. */
export function isNotTheWork(text: string | undefined): boolean {
  return !text || NOT_THE_WORK.test(text.trim())
}

/** Where a quoted Outlook email starts without a divider: "From: …" followed by "Sent: …" or "Date: …". */
function isQuotedHeader(lines: string[], index: number): boolean {
  if (!/^from\s*:\s*\S/i.test(lines[index].trim())) return false
  return lines.slice(index + 1, index + 4).some((line) => /^(sent|date)\s*:/i.test(line.trim()))
}

/** The email split into its own words first, then each quoted or forwarded email below it. */
function emailParts(text: string): string[][] {
  const lines = text.split('\n')
  const parts: string[][] = [[]]
  lines.forEach((line, index) => {
    if (QUOTE_START.test(line.trim()) || isQuotedHeader(lines, index)) parts.push([])
    else parts[parts.length - 1].push(line)
  })
  return parts
}

/** One part of an email above the sender's sign-off: where a site address or phone for the job is written. */
function aboveSignOff(lines: string[]): string {
  const kept: string[] = []
  for (const line of lines) {
    if (SIGN_OFF.test(line.trim())) break
    kept.push(line)
  }
  return kept.join('\n')
}

/** The lines about the work in one part of an email: from the first real sentence to the sign-off. */
function workLines(lines: string[]): string | undefined {
  const picked: string[] = []
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) {
      if (picked.length) break
      continue
    }
    if (SIGN_OFF.test(line) || COURTESY.test(line)) break
    if (isSignatureLine(line) && !(picked.length && /^date\s*:/i.test(line))) {
      if (picked.length) break
      continue
    }
    if (!picked.length && (line.length <= 15 || /^date\s*:/i.test(line))) continue
    // "ETA 1: scissor lift" is when someone will arrive, not what the work is.
    if (/^(eta|e\.t\.a\.?)\b/i.test(line)) continue
    picked.push(line)
    if (picked.join(' ').length >= 600) break
  }
  const text = picked.join(' ').replace(/\s+/g, ' ').trim()
  return text ? text.slice(0, 600) : undefined
}

/**
 * The email's own words about the work. A labelled line ("Description: fix the door") wins.
 * Otherwise the lines from the first real sentence to the sign-off, above any forwarded email.
 * When the sender wrote nothing above the forward, the forwarded email's words are used.
 * Undefined when the email is only a greeting and a signature.
 */
const LABELLED_WORK =
  /(?:^|\n)\s*(?:description|fault|problem|work required|details|scope|special instructions)\s*[:\-]\s*([^\n]+)/i

/** A "Description:" or "Fault:" line the sender wrote. A sentence with no label is not this. */
export function labelledWorkDescription(body: string, contentType?: string): string | undefined {
  const labelled = LABELLED_WORK.exec(emailBodyText(body || '', contentType))?.[1]?.trim()
  if (!labelled || isSignatureLine(labelled)) return undefined
  return labelled.slice(0, 4000)
}

export function emailBodyDescription(body: string, contentType?: string): string | undefined {
  return readRequest(emailBodyText(body || '', contentType)).description
}

/**
 * The request in an email and the part it was written in. A reply that only acknowledges or chases
 * ("I can confirm this has been organised.") is not the request: the quoted email below it is.
 */
function readRequest(text: string): { description?: string; part: string } {
  const parts = emailParts(text)
  const labelled = LABELLED_WORK.exec(text)?.[1]?.trim()
  if (labelled && !isSignatureLine(labelled)) {
    const part = parts.find((lines) => lines.some((line) => line.includes(labelled))) || parts[0]
    return { description: labelled.slice(0, 4000), part: aboveSignOff(part) }
  }
  for (const part of parts) {
    const found = workLines(part)
    if (found && !isNotTheWork(found)) return { description: found, part: aboveSignOff(part) }
  }
  return { part: aboveSignOff(parts[0]) }
}

/** An email that is a reply saying the sender is away, not a job: "Annual Leave Re: Store 1090 …", "Automatic reply: …". */
export function isAwayReply(subject: string, body: string, contentType?: string): boolean {
  if (/^\s*(automatic reply|auto[- ]?reply|autoreply|out of (the )?office|annual leave|on leave|away from the office)\b/i.test(subject || '')) return true
  const first = emailBodyText(body || '', contentType)
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line && !GREETING.test(line))
  return Boolean(first && /^(please note )?i('m| am) (currently )?(on (annual )?leave|out of (the )?office|away from)/i.test(first))
}

export function emailWorkDescription(subject: string, body: string, contentType?: string): string {
  const fromBody = emailBodyDescription(body, contentType)
  if (fromBody) return fromBody
  return (emailSubjectLine(subject) || 'Job from email').slice(0, 4000)
}

/**
 * A store, PO or job number. It must contain a digit: "Job: Replace door closer" names the work, not a
 * number, and must not become job "REPLACE".
 */
function token(value: string | undefined): string | undefined {
  const match = value ? /^[#:\s]*([A-Z0-9][A-Z0-9\-\/]{1,39})/i.exec(value) : null
  const found = match?.[1].replace(/[-\/]+$/, '')
  return found && /\d/.test(found) ? found.toUpperCase() : undefined
}

function isoDate(value: string | undefined): string | undefined {
  if (!value) return undefined
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(value)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  const dmy = /(\d{1,2})[\/.](\d{1,2})[\/.](\d{2,4})/.exec(value)
  if (!dmy) return undefined
  const year = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3]
  const result = `${year}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`
  return Number.isFinite(Date.parse(result)) ? result : undefined
}

/** The first label whose value is a number ("PO Operational Costs" names no PO; "Order No. - 624960234" does). */
function numberField(text: string, ...labels: string[]): string | undefined {
  for (const label of labels) {
    const found = token(field(text, label))
    if (found) return found
  }
  return undefined
}

/** "Re:", "Fw:" and "Fwd:" are answers on a job that already exists, not a new job. */
export function isMailReply(subject: string): boolean {
  return /^(re|fw|fwd)\s*:/i.test(String(subject || '').trim())
}

/** The subject with every leading "Re:" / "Fw:" / "Fwd:" taken off, so a reply can be matched to the email it answers. */
export function mailSubjectBare(subject: string): string {
  return String(subject || '')
    .trim()
    .replace(/^(\s*(re|fw|fwd)\s*:\s*)+/i, '')
    .trim()
}

/** Lidl writes its stores as "GB1032" and "GB0690"; the store is 1032 and 690, as the office knows it. */
function storeOf(value: string | undefined): string | undefined {
  const country = value ? /^GB0*(\d{1,5})$/i.exec(value) : null
  return country ? country[1] : value
}

/** Lidl names its PO file "{order}_GB1250.pdf". The store is in the name; the file is not opened. */
export function storeFromFileNames(names: Array<string | undefined>): string | undefined {
  for (const name of names) {
    const match = /(?:^|[_\s-])GB0*(\d{1,5})(?:[_\s.-]|$)/i.exec(String(name || ''))
    if (match) return match[1]
  }
  return undefined
}

/** "1173 - External Decoration", "2153 Ashby": a subject that starts with the store number and a place or the work. */
function subjectStore(subject: string): string | undefined {
  const line = emailSubjectLine(subject)
  // "1173 - External Decoration" and "1456 - additional PPM visit" name the store. "2026 price list" does not.
  const match = /^\s*(\d{3,4})\s*(?:[-_–]\s*|\s+)[A-Za-z]/.exec(line)
  if (!match || /^\s*\d{3,4}\s*[-_–]?\s*(price|budget|calendar|report|annual|holiday|update|plan)\b/i.test(line)) return undefined
  return match[1]
}

export function parseJobEmail(subject: string, body: string, contentType?: string): ParsedJobEmail {
  const text = emailBodyText(body || '', contentType)
  const all = `${subject || ''}\n${text}`
  const storeNumber = storeOf(numberField(all, 'store', 'shop', 'site', 'branch')) || subjectStore(subject || '')
  const poNumber = numberField(all, 'p\\.?\\s?o\\.?', 'purchase order', 'order', 'work order|wo|job')
  const description = emailWorkDescription(subject, body, contentType)
  // A site address or phone is one the sender wrote for the job. "Phone: 0121 502 7009" next to
  // "Email:" is the signature, as is anything below the sign-off or in a quoted email.
  const request = readRequest(text).part
  const spoken = request
    .split('\n')
    .filter((line) => !isSignatureLine(line))
    .join('\n')
  const location = field(spoken, 'address|location|site address')
  const phoneMatch = /(?:tel|phone|cell|mobile|contact)[^\n\d+]*(\+?\d[\d\s\-]{7,16}\d)/i.exec(spoken)
  const amountMatch = /(?:amount|value|price|total|budget)\s*[:\-]?\s*(USD|ZAR|ZWG|R|\$)?\s*([\d,]+(?:\.\d{1,2})?)/i.exec(text)
  const currencyCode = amountMatch?.[1]?.toUpperCase()
  const problemType = PROBLEM_TYPES.find(([pattern]) => pattern.test(all))?.[1]
  return {
    storeNumber,
    poNumber,
    problemType,
    description: description.slice(0, 4000),
    location: location?.slice(0, 500),
    clientPhone: phoneMatch?.[1]?.replace(/[\s\-]/g, ''),
    scheduledDate: isoDate(field(text, 'date required|required by|scheduled|due|date')),
    amount: amountMatch ? Number(amountMatch[2].replace(/,/g, '')) || undefined : undefined,
    currency: currencyCode === 'R' ? 'ZAR' : currencyCode === '$' ? 'USD' : currencyCode,
    callOut: /\b(call[\s-]?out|urgent|emergency|asap)\b/i.test(all),
    ...(emailIsOutOfHours(subject, body, contentType) ? { priority: 'out_of_hours' as const } : {}),
  }
}
