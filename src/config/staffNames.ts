/**
 * The same person written two ways. An invite often shortens the name the old system stored
 * ("Admore UK" for Admore Mushayavanhu, "Gilson Kamal" for Gilson Kamau). A first name on its
 * own matches only when the caller keeps a single candidate, so two Innocents are never one person.
 */

const SUFFIX = new Set(['uk', 'sgk'])

export function staffNameTokens(name: string): string[] {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token && !SUFFIX.has(token))
}

function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const current = row[j]
      row[j] = a[i - 1] === b[j - 1] ? previous : Math.min(previous, row[j], row[j - 1]) + 1
      previous = current
    }
  }
  return row[b.length]
}

/** Surnames that are the same word, one letter apart, or one a single character longer. */
function surnameClose(a: string, b: string): boolean {
  if (a === b) return true
  if (a.length >= 4 && b.length >= 4 && levenshtein(a, b) <= 1) return true
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a]
  return shorter.length >= 1 && longer.startsWith(shorter) && longer.length - shorter.length === 1
}

/** True when the two names are one person. A shared first name alone is included; the caller rejects it when more than one person has that first name. */
export function sameStaffName(a: string, b: string): boolean {
  const left = staffNameTokens(a)
  const right = staffNameTokens(b)
  if (!left.length || !right.length) return false
  if (left.join(' ') === right.join(' ')) return true
  if (left.length >= 2 && right.length >= 2 && left[0] === right[0] && surnameClose(left.slice(1).join(' '), right.slice(1).join(' '))) {
    return true
  }
  if (left.length === 1 && right[0] === left[0]) return true
  if (right.length === 1 && left[0] === right[0]) return true
  return false
}

/** The one person in the list with this name, or none when nobody matches or two do. */
export function matchStaffName<T extends { name: string }>(name: string, people: T[]): T | undefined {
  const hits = people.filter((person) => sameStaffName(name, person.name))
  return hits.length === 1 ? hits[0] : undefined
}
