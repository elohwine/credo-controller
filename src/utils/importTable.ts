import { parseCsv } from './parseCsv'

/** Spreadsheet imports (jobs, staff, bank statements, opening balances) share these readers. */
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

export interface ColumnSpec {
  key: string
  meaning: string
  /** Header names (letters and digits only, lower case) in order of preference. */
  aliases: string[]
  required?: boolean
  /** Join every matching column (for example address lines). */
  multi?: boolean
  /** Also match a header that starts with one of these ("Invoice sent to Lidl?"). */
  prefixes?: string[]
}

export const squash = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')
export const cleanText = (value: unknown, max = 400): string =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)

/** A date in any of the shapes a spreadsheet exports, as YYYY-MM-DD. `''` for blank, `null` if not understood. */
export function importDate(raw: unknown): string | null {
  const text = cleanText(raw, 60)
  if (!text) return ''
  const make = (year: number, month: number, day: number): string | null => {
    const date = new Date(Date.UTC(year, month - 1, day))
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
    return date.toISOString().slice(0, 10)
  }
  let match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/)
  if (match) return make(Number(match[1]), Number(match[2]), Number(match[3]))
  // Day first, as the office writes it: 21/11/2026 or 21-11-2026.
  match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[T\s].*)?$/)
  if (match) return make(Number(match[3]), Number(match[2]), Number(match[1]))
  // Two-digit years are this century: 15/10/26 is 15 October 2026.
  match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})(?:[T\s].*)?$/)
  if (match) return make(2000 + Number(match[3]), Number(match[2]), Number(match[1]))
  match = text.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s,-]+(\d{4})(?:[T\s].*)?$/)
  if (match) {
    const month = MONTHS.indexOf(match[2].slice(0, 3).toLowerCase()) + 1
    return month ? make(Number(match[3]), month, Number(match[1])) : null
  }
  return null
}

/** A money cell as a number. Bank statements pass `signed` so withdrawals ("-12.50", "(12.50)") stay negative. */
export function importAmount(raw: unknown, signed = false): number | null | undefined {
  const text = cleanText(raw, 40)
  if (!text) return undefined
  if (!/\d/.test(text)) return null
  const minus = /^\s*[^\d(]*-|-\s*$/.test(text)
  if (!signed && minus) return null
  const negative = signed && (minus || /^\(.*\)$/.test(text) || /\bDR\b/i.test(text))
  const stripped = text.replace(/[^0-9.,]/g, '')
  const normalised =
    /,\d{1,2}$/.test(stripped) && !stripped.includes('.') ? stripped.replace(',', '.') : stripped.replace(/,/g, '')
  const value = Number(normalised)
  if (!Number.isFinite(value)) return null
  const rounded = Math.round(value * 100) / 100
  return negative ? -rounded : rounded
}

export type ImportTable = { headers: string[]; records: Array<Record<string, string>> }

/** A CSV or JSON file as a header list and one record per row. */
export function readFile(content: string, format?: string): ImportTable {
  const text = String(content ?? '')
  if (!text.trim()) throw new Error('The file is empty')
  if (Buffer.byteLength(text, 'utf8') > MAX_IMPORT_BYTES)
    throw new Error('The file is larger than 2 MB. Split it and import in parts.')
  const asJson = format === 'json' || (format !== 'csv' && /^\s*[[{]/.test(text))
  if (asJson) {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error('The file is not a valid list. Save it as CSV from your spreadsheet and try again.')
    }
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object'
        ? (Object.values(parsed as Record<string, unknown>).find(Array.isArray) as unknown[] | undefined)
        : undefined
    if (!list?.length || list.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
      throw new Error('Expected a list of records, one per row')
    }
    const headers: string[] = []
    const records = (list as Array<Record<string, unknown>>).map((item) => {
      const record: Record<string, string> = {}
      for (const [key, value] of Object.entries(item)) {
        if (value && typeof value === 'object') continue
        if (!headers.includes(key)) headers.push(key)
        record[key] = String(value ?? '')
      }
      return record
    })
    return { headers, records }
  }
  const grid = parseCsv(text)
  if (grid.length < 2) throw new Error('The file needs a header row and at least one row of data')
  const headers = grid[0].map((header, index) => cleanText(header, 80) || `Column ${index + 1}`)
  const records = grid.slice(1).map((cells) => {
    const record: Record<string, string> = {}
    headers.forEach((header, index) => {
      // A repeated header keeps both values, joined, so address lines are not lost.
      record[header] = record[header] ? `${record[header]}, ${cells[index] ?? ''}` : String(cells[index] ?? '')
    })
    return record
  })
  return { headers: [...new Set(headers)], records }
}

function rank(spec: ColumnSpec, header: string): number {
  const index = spec.aliases.indexOf(squash(header))
  return index < 0 ? spec.aliases.length : index
}

/** Which file headers feed which field, by alias; each header feeds one field at most. */
export function mapColumns(headers: string[], specs: ColumnSpec[]) {
  const claimed = new Set<string>()
  const mapped: Record<string, string[]> = {}
  for (const spec of specs) {
    const candidates = headers
      .filter(
        (header) =>
          !claimed.has(header) &&
          (spec.aliases.includes(squash(header)) ||
            (spec.prefixes || []).some((prefix) => squash(header).startsWith(prefix))),
      )
      .sort((a, b) => rank(spec, a) - rank(spec, b))
    const chosen = spec.multi ? candidates : candidates.slice(0, 1)
    if (chosen.length) {
      mapped[spec.key] = chosen
      chosen.forEach((header) => claimed.add(header))
    }
  }
  return { mapped, ignored: headers.filter((header) => !claimed.has(header)) }
}
