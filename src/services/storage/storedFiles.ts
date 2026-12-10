/**
 * A job keeps a short reference in place of each large inline file:
 * `stored:<content type>,<key>`, for example `stored:image/jpeg,credo/runs/t1/r1/3f9a….jpg`.
 * The list and the open job treat a reference like a file left out (`omittedFiles`); the job's
 * file route and the readers that need the bytes (evidence pack, invoice email) turn it back
 * into a data URL with `resolveStoredFile` / `hydrateStoredFiles`.
 */
import crypto from 'crypto'

import { isStoredFileRef, STORED_FILE_PREFIX } from '../../config/stageAttachment'

import { fileStoreEnabled, fileStorePrefix, getFile, putFile } from './FileStore'

export { isStoredFileRef, STORED_FILE_PREFIX }

/** Inline files shorter than this stay inline: a signature or an icon costs less than a round trip. */
export const STORE_INLINE_MIN_CHARS = 16 * 1024

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/heic': 'heic',
  'application/pdf': 'pdf',
  'text/csv': 'csv',
  'application/zip': 'zip',
}

function parseRef(ref: string): { mediaType: string; key: string } | null {
  if (!isStoredFileRef(ref)) return null
  const body = ref.slice(STORED_FILE_PREFIX.length)
  const comma = body.lastIndexOf(',')
  const mediaType = body.slice(0, comma)
  const key = body.slice(comma + 1)
  return key ? { mediaType: mediaType || 'application/octet-stream', key } : null
}

/** `data:image/jpeg;name=a.jpg;base64,...` → media type with its parameters, and the bytes. */
export function parseDataUrl(value: string): { mediaType: string; contentType: string; bytes: Buffer } | null {
  const match = /^data:([^,]*?)(;base64)?,/.exec(value)
  if (!match || !match[2]) return null
  const mediaType = match[1] || 'application/octet-stream'
  const contentType = mediaType.split(';')[0].trim().toLowerCase() || 'application/octet-stream'
  return { mediaType, contentType, bytes: Buffer.from(value.slice(match[0].length), 'base64') }
}

function cleanScope(scope: string): string {
  return scope
    .split('/')
    .map((part) => part.replace(/[^A-Za-z0-9_.-]/g, '_'))
    .filter((part) => part && part !== '.' && part !== '..')
    .join('/')
}

/** Puts bytes in the file store under `scope` and returns their key. Same bytes, same key. */
export async function storeBytes(bytes: Buffer, contentType: string, scope: string): Promise<string> {
  const hash = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 40)
  const extension = EXTENSIONS[contentType] || 'bin'
  const key = `${fileStorePrefix()}${cleanScope(scope)}/${hash}.${extension}`
  await putFile(key, bytes, contentType, { once: true })
  return key
}

/** Puts one data URL in the file store and returns its reference. Same bytes, same key. */
export async function storeDataUrl(dataUrl: string, scope: string): Promise<string> {
  const parsed = parseDataUrl(dataUrl)
  if (!parsed) throw new Error('Not a base64 data URL')
  const key = await storeBytes(parsed.bytes, parsed.contentType, scope)
  return `${STORED_FILE_PREFIX}${parsed.mediaType},${key}`
}

/** The data URL behind a reference, or null when the file store does not have it. */
export async function resolveStoredFile(ref: string): Promise<string | null> {
  const parsed = parseRef(ref)
  if (!parsed) return null
  const file = await getFile(parsed.key)
  if (!file) return null
  return `data:${parsed.mediaType};base64,${file.bytes.toString('base64')}`
}

/** The bytes of an inline file or of a reference, for a reader such as the PO code scan. */
export async function storedFileBytes(value: unknown): Promise<Buffer | null> {
  if (typeof value !== 'string') return null
  if (isStoredFileRef(value)) {
    const parsed = parseRef(value)
    return parsed ? ((await getFile(parsed.key))?.bytes ?? null) : null
  }
  return parseDataUrl(value)?.bytes ?? null
}

/** A data URL as it is, a reference as its data URL, anything else as null. */
export async function dataUrlOf(value: unknown): Promise<string | null> {
  if (typeof value !== 'string') return null
  if (value.startsWith('data:')) return value
  return isStoredFileRef(value) ? resolveStoredFile(value) : null
}

async function walk(value: unknown, visit: (text: string) => Promise<string | undefined>): Promise<unknown> {
  if (typeof value === 'string') {
    const next = await visit(value)
    return next === undefined ? value : next
  }
  if (!value || typeof value !== 'object') return value
  let changed = false
  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (const item of value) {
      const next = await walk(item, visit)
      if (next !== item) changed = true
      out.push(next)
    }
    return changed ? out : value
  }
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    const next = await walk(item, visit)
    if (next !== item) changed = true
    out[key] = next
  }
  return changed ? out : value
}

/**
 * Moves every inline file of `value` longer than `minChars` to the file store and leaves its
 * reference. Without a file store the value comes back unchanged.
 */
export async function offloadInlineFiles<T>(
  value: T,
  scope: string,
  minChars: number = STORE_INLINE_MIN_CHARS,
): Promise<{ value: T; stored: number; bytes: number }> {
  if (!fileStoreEnabled()) return { value, stored: 0, bytes: 0 }
  const done = new Map<string, string>()
  let stored = 0
  let bytes = 0
  const next = await walk(value, async (text) => {
    if (text.length <= minChars || !text.startsWith('data:')) return undefined
    const known = done.get(text)
    if (known) return known
    const ref = await storeDataUrl(text, scope).catch(() => undefined)
    if (!ref) return undefined
    done.set(text, ref)
    stored += 1
    bytes += text.length
    return ref
  })
  return { value: next as T, stored, bytes }
}

function refsIn(value: unknown, found: Set<string>): Set<string> {
  if (isStoredFileRef(value)) found.add(value)
  else if (value && typeof value === 'object') for (const item of Object.values(value)) refsIn(item, found)
  return found
}

/**
 * Every reference in `value` back to its data URL, for a reader that needs the bytes. Files are
 * fetched a few at a time; one the store cannot find stays a reference and the screen skips it.
 */
export async function hydrateStoredFiles<T>(value: T): Promise<T> {
  const refs = Array.from(refsIn(value, new Set()))
  if (!refs.length) return value
  const resolved = new Map<string, string>()
  for (let at = 0; at < refs.length; at += 6) {
    await Promise.all(
      refs.slice(at, at + 6).map(async (ref) => {
        const url = await resolveStoredFile(ref).catch(() => null)
        if (url) resolved.set(ref, url)
      }),
    )
  }
  return (await walk(value, async (text) => resolved.get(text))) as T
}
