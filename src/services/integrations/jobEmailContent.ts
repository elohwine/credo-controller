/**
 * One reading of a job email: its subject, the email's own words about the work, and every file it
 * carried. New mail, replies on a job's thread, the description backfill and the catch-up for older
 * jobs all read an email here, so a job reads the same whichever way its email arrived.
 *
 * A file's type is read from its first bytes, not from the name or the type the mail program sent:
 * a PDF sent as application/octet-stream is still the PO, and a program renamed to .pdf is refused.
 */

import { emailSubjectLine } from '../../config/fieldJobSource'
import { emailBodyDescription, emailBodyText, parseJobEmail, type ParsedJobEmail } from './jobEmailParser'

export interface JobEmailInput {
  subject?: string | null
  body?: { content?: string | null; contentType?: string | null } | null
  from?: { emailAddress?: { address?: string | null; name?: string | null } | null } | null
}

export interface JobEmailContent {
  /** The subject as sent, kept on the job as the source subject. */
  rawSubject: string
  /** The subject without RE:/FW:, which is the job's title. */
  subject: string
  sender: string
  senderName?: string
  bodyText: string
  /** The email's own words about the work, or the subject when the email has none. */
  description: string
  /** The description came from the body (a sentence the sender wrote), not the subject. */
  describedInBody: boolean
  /** Store, PO, address, phone and the rest, read from the subject and the body. */
  fields: ParsedJobEmail
}

export function readJobEmail(message: JobEmailInput): JobEmailContent {
  const rawSubject = String(message.subject || '').slice(0, 500)
  const content = String(message.body?.content || '')
  const contentType = message.body?.contentType || undefined
  const fromBody = emailBodyDescription(content, contentType)
  const subject = emailSubjectLine(rawSubject)
  const fields = parseJobEmail(rawSubject, content, contentType)
  return {
    rawSubject,
    subject,
    sender: String(message.from?.emailAddress?.address || '').trim().toLowerCase().slice(0, 320),
    senderName: String(message.from?.emailAddress?.name || '').trim() || undefined,
    bodyText: emailBodyText(content, contentType),
    description: (fromBody || subject || 'Job from email').slice(0, 4000),
    describedInBody: Boolean(fromBody),
    fields: { ...fields, description: (fromBody || subject || 'Job from email').slice(0, 4000) },
  }
}

/**
 * The description to keep for a job from the inbound emails on its thread, oldest first. The first
 * email that says what the work is wins; a later reply ("Did this get sorted?", "I can confirm this
 * has been organised.") never replaces it. With no such email the job keeps the opening subject.
 * A PO email that says nothing in its body ("PO Operational Costs - Store: GB1514 - Order No. - …")
 * is the job as sent: the replies under it talk about the job and do not describe it.
 */
export function bestEmailDescription(messages: JobEmailInput[]): string | undefined {
  let opening: JobEmailContent | undefined
  for (const message of messages) {
    const read = readJobEmail(message)
    if (read.describedInBody) return read.description
    if (!opening && parseJobEmail(read.rawSubject, '').poNumber) return read.description
    opening = opening || read
  }
  return opening?.description
}

/**
 * The reading of an email's files the jobs currently hold. Raise it when the rules change (a format
 * that was skipped, a limit that was too small) and the next mailbox read checks every job again.
 */
export const EMAIL_FILES_READING = 8

export const JOB_FILE_LIMITS = {
  /** One file. A phone photo or a scanned PO fits; a long video does not. */
  fileBytes: 15 * 1024 * 1024,
  /** All files on one job together. */
  totalBytes: 60 * 1024 * 1024,
  /** Files on one job, from every email on its thread. */
  files: 20,
} as const

const BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  csv: 'text/csv',
  txt: 'text/plain',
  rtf: 'application/rtf',
  eml: 'message/rfc822',
  msg: 'application/vnd.ms-outlook',
  zip: 'application/zip',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  '3gp': 'video/3gpp',
}

/** Files that run or render script when opened. They are never kept, whatever they claim to be. */
const BLOCKED_EXTENSION = /\.(exe|dll|bat|cmd|com|scr|pif|js|mjs|vbs|vbe|wsf|ps1|psm1|msi|msp|jar|hta|lnk|reg|html?|xhtml|svg|svgz|php|sh|app|apk|iso|img)$/i
const BLOCKED_TYPE = /(html|javascript|ecmascript|x-msdownload|x-msdos|x-sh|svg|x-executable|vnd\.microsoft\.portable-executable)/i

const ZIP_FAMILY = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'zip'])
const OLE_FAMILY = new Set(['doc', 'xls', 'ppt', 'msg'])
const TEXT_FAMILY = new Set(['csv', 'txt', 'eml'])

function extensionOf(filename: string): string {
  const match = /\.([a-z0-9]{1,5})$/i.exec(filename.trim())
  return match ? match[1].toLowerCase() : ''
}

/** What the first bytes of a file say it is. Undefined when the bytes name no known format. */
function sniff(bytes: Uint8Array): string | undefined {
  const at = (offset: number, ...values: number[]) => values.every((value, index) => bytes[offset + index] === value)
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length))
  if (at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf'
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (ascii(0, 4) === 'GIF8') return 'image/gif'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'image/webp'
  if (at(0, 0x42, 0x4d) && bytes.length > 26) return 'image/bmp'
  if (at(0, 0x49, 0x49, 0x2a, 0x00) || at(0, 0x4d, 0x4d, 0x00, 0x2a)) return 'image/tiff'
  if (ascii(4, 4) === 'ftyp') {
    const brand = ascii(8, 4).toLowerCase()
    if (['heic', 'heix', 'hevc', 'heim', 'heis', 'hevm', 'hevs'].includes(brand)) return 'image/heic'
    if (['mif1', 'msf1'].includes(brand)) return 'image/heif'
    if (brand === 'qt  ') return 'video/quicktime'
    if (brand.startsWith('3gp')) return 'video/3gpp'
    return 'video/mp4'
  }
  if (at(0, 0x50, 0x4b, 0x03, 0x04)) return 'zip'
  if (at(0, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) return 'ole'
  if (ascii(0, 5) === '{\\rtf') return 'application/rtf'
  if (bytes.length > 0 && !bytes.subarray(0, 4096).includes(0)) return 'text'
  return undefined
}

/**
 * The type a job keeps a file as, read from its bytes, or undefined when the file must not be kept.
 * Office files, Outlook messages, zip and video are kept as they are; anything else that is not a
 * program is kept as a plain file to download.
 */
export function jobFileType(filename: string, declaredType: string | undefined, bytes: Uint8Array): string | undefined {
  const name = String(filename || '').trim()
  const declared = String(declaredType || '').toLowerCase().split(';')[0].trim()
  if (!name || !bytes.length || BLOCKED_EXTENSION.test(name) || BLOCKED_TYPE.test(declared)) return undefined
  const extension = extensionOf(name)
  const sniffed = sniff(bytes)
  if (sniffed === 'zip') return ZIP_FAMILY.has(extension) ? BY_EXTENSION[extension] : 'application/zip'
  if (sniffed === 'ole') return OLE_FAMILY.has(extension) ? BY_EXTENSION[extension] : 'application/vnd.ms-office'
  if (sniffed === 'text') {
    const head = Buffer.from(bytes.subarray(0, 512)).toString('utf8').trimStart().toLowerCase()
    if (/^<(!doctype html|html|svg|script|\?xml[^>]*>\s*<svg)/.test(head)) return undefined
    if (TEXT_FAMILY.has(extension)) return BY_EXTENSION[extension]
    return declared === 'message/rfc822' ? declared : 'text/plain'
  }
  if (sniffed) return sniffed
  return 'application/octet-stream'
}

/** A picture both browsers show. HEIC and TIFF are photos too, but they open as files. */
export function isViewablePhoto(mediaType: string): boolean {
  return ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp'].includes(String(mediaType).toLowerCase())
}

export interface EmailFileCandidate {
  filename?: string | null
  contentType?: string | null
  isInline?: boolean | null
  /** The file as base64, the way Microsoft Graph sends it. */
  contentBase64?: string | null
}

export interface EmailFileDecision {
  keep?: { filename: string; mediaType: string; contentBase64: string; sizeBytes: number }
  /** Why the file was not kept. Undefined for a signature logo, which is not a file of the job. */
  skipped?: 'type' | 'size' | 'limit' | 'empty'
}

/**
 * Whether one file in an email belongs on the job. A photo pasted into the email is kept; the tiny
 * logo in the signature is not. `kept` is what the job already holds, so one job stays within limits.
 */
export function decideEmailFile(file: EmailFileCandidate, kept: { files: number; bytes: number }): EmailFileDecision {
  const base64 = String(file.contentBase64 || '').replace(/\s+/g, '')
  if (!base64) return { skipped: 'empty' }
  const bytes = Buffer.from(base64, 'base64')
  const filename = (String(file.filename || '').trim() || 'attachment').slice(0, 255)
  const mediaType = jobFileType(filename, file.contentType || undefined, bytes)
  if (!mediaType) return { skipped: 'type' }
  // A signature is named like a logo, or is only a few kilobytes. A photo pasted into the mail is larger and is kept.
  if (file.isInline && mediaType.startsWith('image/') && (/logo|signature|icon|banner|exclaimer/i.test(filename) || bytes.length < 8_000)) {
    return {}
  }
  if (bytes.length > JOB_FILE_LIMITS.fileBytes) return { skipped: 'size' }
  if (kept.files >= JOB_FILE_LIMITS.files || kept.bytes + bytes.length > JOB_FILE_LIMITS.totalBytes) return { skipped: 'limit' }
  const named = extensionOf(filename) ? filename : `${filename}.${extensionFor(mediaType)}`.slice(0, 255)
  return { keep: { filename: named, mediaType, contentBase64: base64, sizeBytes: bytes.length } }
}

function extensionFor(mediaType: string): string {
  return Object.entries(BY_EXTENSION).find(([, type]) => type === mediaType)?.[0] || 'bin'
}
