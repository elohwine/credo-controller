/**
 * Jobs mailbox → job intake, through Microsoft Graph.
 *
 * Every message in the jobs mailbox becomes one unassigned job in intake. Nothing is missed:
 * the delta link only moves forward after every message on the page was saved, so a failed run
 * reads the same messages again. Nothing is booked twice: the email's Internet message id is
 * unique per organisation, and a job naming a store and client PO that is already booked is
 * saved as a possible repeat that the dispatcher must confirm before it starts. The job is linked
 * to the registers on the way in: its store (site, phone, usual branch), a branch or van the email
 * names, and one of the organisation's problem types. The van follows the worker it is given to.
 *
 * The mailbox signs in once (delegated `Mail.Read` and the related scopes below). The refresh
 * token stays in `mail_intake_state` and is never returned by the API. That sign-in does not need
 * a Global Administrator. When nobody has signed in, the reader falls back to the app signing in
 * on its own (client credentials, application `Mail.Read`), which does need admin consent.
 * LDK is told about new mail by Graph webhooks; here the mailbox is read on a timer with a
 * delta link, which needs no public address and gives the same guarantees.
 *
 * Like LDK's lead activity, a conversation stays on one record: a reply in the conversation that
 * started a job (from the store, or the office's answer in Sent Items) is kept on that job's mail
 * thread instead of becoming a second job. Sent Items never create jobs.
 *
 * Configuration (all required to switch it on). The names are LDK's; the older MS_GRAPH_* names still work:
 *   MICROSOFT_GRAPH_TENANT_ID, MICROSOFT_GRAPH_CLIENT_ID, MICROSOFT_GRAPH_CLIENT_SECRET  app registration
 *   MICROSOFT_GRAPH_PRIMARY_MAILBOX   the jobs mailbox, e.g. jobs@sgk.co.za
 *   MICROSOFT_GRAPH_ORG_TENANT_ID     the organisation that receives the jobs
 * Optional: MICROSOFT_GRAPH_MAIL_FOLDER (inbox), MICROSOFT_GRAPH_POLL_SECONDS (120),
 *   MICROSOFT_GRAPH_FIRST_SYNC_DAYS (14) how far back the first read goes,
 *   MICROSOFT_GRAPH_READ_SENT (true) keep the office's replies from Sent Items on the job.
 */

import { createHash, randomBytes, randomUUID } from 'crypto'

import { StatusException } from '../../errors'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { operationsRegisterService } from '../OperationsRegisterService'
import {
  intakeFileBytes,
  jobIntakeRepository,
  type JobIntakeAttachmentInput,
  type JobMailMessage,
} from '../../persistence/JobIntakeRepository'
import { decideEmailFile, EMAIL_FILES_READING, readJobEmail } from './jobEmailContent'
import { originalMailStamp } from './mailClock'
import { isAwayReply, isMailReply, labelledWorkDescription, mailSubjectBare, parseJobEmail, storeFromFileNames } from './jobEmailParser'
import { pdfText, readPoDocument, type PoDocument } from './poDocumentReader'
import { emailSubjectLine } from '../../config/fieldJobSource'

const GRAPH = 'https://graph.microsoft.com/v1.0'

/**
 * What the jobs mailbox consents to. `offline_access` is what lets the server keep reading
 * after the browser closes. The other six are the mailbox, calendar and bookings scopes.
 */
export const MAILBOX_DELEGATED_SCOPES = [
  'offline_access',
  'User.Read',
  'Mail.Read',
  'Mail.Send',
  'Calendars.ReadWrite',
  'BookingsAppointment.ReadWrite.All',
  'Bookings.ReadWrite.All',
] as const

export function mailboxRedirectUri(env: NodeJS.ProcessEnv = process.env): string {
  const base = String(env.PUBLIC_BASE_URL || 'http://localhost:3000').replace(/\/$/, '')
  return `${base}/api/platform/job-intake/mail/microsoft/callback`
}

function portalMailboxReturn(query: string, env: NodeJS.ProcessEnv = process.env): string {
  // Render sets PORTAL_UI_URL; without the fallback Microsoft would send the owner back to localhost.
  const base = String(env.PORTAL_URL || env.PORTAL_UI_URL || 'http://localhost:5000').replace(/\/$/, '')
  return `${base}/integrations?${query}`
}

/** The signed-in account must be the jobs mailbox, not some other mailbox in the tenant. */
export function sameMailbox(
  mailbox: string,
  account: { mail?: string | null; userPrincipalName?: string | null; otherMails?: string[] | null },
): boolean {
  const want = mailbox.trim().toLowerCase()
  const have = [account.mail, account.userPrincipalName, ...(account.otherMails || [])].map((value) =>
    String(value || '').trim().toLowerCase(),
  )
  return Boolean(want) && have.includes(want)
}
export interface MailIntakeConfig {
  tenantId: string
  clientId: string
  clientSecret: string
  mailbox: string
  orgTenantId: string
  folder: string
  pollSeconds: number
  firstSyncDays: number
  readSent: boolean
  /** Emails received before this instant are left unread. Empty means no extra limit. */
  notBefore?: string
}

export interface GraphMessage {
  id: string
  internetMessageId?: string
  conversationId?: string
  subject?: string
  from?: { emailAddress?: { address?: string; name?: string } }
  receivedDateTime?: string
  sentDateTime?: string
  hasAttachments?: boolean
  isDraft?: boolean
  body?: { contentType?: string; content?: string }
  webLink?: string
  '@removed'?: unknown
}

export interface MailSyncResult {
  imported: number
  repeats: number
  /** Replies kept on the mail thread of a job that is already saved. */
  replies: number
  alreadySaved: number
  /** Drafts and no-reply or bounce mail: read, but not turned into jobs. */
  skipped: number
  failed: number
  /** Store orders whose Lidl completion (attendance) email was filed or matched on this read. */
  completionEmails: number
  error?: string
}

type Fetch = typeof fetch

/** A setting copied from an example file ("your-…", "replace_…") counts as not set. */
function setting(env: NodeJS.ProcessEnv, ...keys: string[]): string {
  for (const key of keys) {
    const value = String(env[key] || '').trim()
    if (value && !/^(your-|replace[_-])/i.test(value)) return value
  }
  return ''
}

const SETTING_KEYS = {
  tenantId: ['MICROSOFT_GRAPH_TENANT_ID', 'MS_GRAPH_TENANT_ID'],
  clientId: ['MICROSOFT_GRAPH_CLIENT_ID', 'MS_GRAPH_CLIENT_ID'],
  clientSecret: ['MICROSOFT_GRAPH_CLIENT_SECRET', 'MS_GRAPH_CLIENT_SECRET'],
  mailbox: ['MICROSOFT_GRAPH_PRIMARY_MAILBOX', 'MS_GRAPH_MAILBOX'],
  orgTenantId: ['MICROSOFT_GRAPH_ORG_TENANT_ID', 'MS_GRAPH_ORG_TENANT_ID'],
  folder: ['MICROSOFT_GRAPH_MAIL_FOLDER', 'MS_GRAPH_MAIL_FOLDER'],
  pollSeconds: ['MICROSOFT_GRAPH_POLL_SECONDS', 'MS_GRAPH_POLL_SECONDS'],
  firstSyncDays: ['MICROSOFT_GRAPH_FIRST_SYNC_DAYS', 'MS_GRAPH_FIRST_SYNC_DAYS'],
  readSent: ['MICROSOFT_GRAPH_READ_SENT', 'MS_GRAPH_READ_SENT'],
  notBefore: ['MICROSOFT_GRAPH_NOT_BEFORE', 'MS_GRAPH_NOT_BEFORE'],
} as const

const REQUIRED_SETTINGS = ['tenantId', 'clientId', 'clientSecret', 'mailbox', 'orgTenantId'] as const

/** Names of the required settings that are still empty (never their values). */
export function missingMailIntakeSettings(env: NodeJS.ProcessEnv = process.env): string[] {
  return REQUIRED_SETTINGS.filter((name) => !setting(env, ...SETTING_KEYS[name])).map((name) => SETTING_KEYS[name][0])
}

export function readMailIntakeConfig(env: NodeJS.ProcessEnv = process.env): MailIntakeConfig | undefined {
  const value = (name: keyof typeof SETTING_KEYS) => setting(env, ...SETTING_KEYS[name])
  const config = {
    tenantId: value('tenantId'),
    clientId: value('clientId'),
    clientSecret: value('clientSecret'),
    mailbox: value('mailbox').toLowerCase(),
    orgTenantId: value('orgTenantId'),
    folder: value('folder') || 'inbox',
    pollSeconds: Math.max(30, Number(value('pollSeconds')) || 120),
    firstSyncDays: Math.max(1, Number(value('firstSyncDays')) || 14),
    readSent: !/^(false|0|no|off)$/i.test(value('readSent')),
    notBefore: /^\d{4}-\d{2}-\d{2}/.test(value('notBefore')) ? value('notBefore') : undefined,
  }
  return missingMailIntakeSettings(env).length === 0 ? config : undefined
}

/** Graph takes a file under 3 MB in one request; a larger one goes up in pieces. */
const SMALL_ATTACHMENT_BYTES = 3 * 1024 * 1024
/** Each upload piece must be a multiple of 320 KiB. */
const UPLOAD_PIECE_BYTES = 320 * 1024 * 12

/** The address Graph gives for uploading a large file. Only Microsoft's mail hosts, over HTTPS. */
export function assertUploadUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Outlook returned an invalid upload address.')
  }
  const host = url.hostname.toLowerCase()
  const microsoft = ['outlook.office.com', 'outlook.office365.com', 'graph.microsoft.com'].some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`),
  )
  if (url.protocol !== 'https:' || !microsoft) throw new Error('Outlook returned an unexpected upload address.')
  return url.toString()
}

/**
 * Graph hands back page and delta links, and every request to them carries our token.
 * Only an address on Graph itself may be followed.
 */
export function assertGraphUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Microsoft Graph returned an invalid page address.')
  }
  if (url.origin !== 'https://graph.microsoft.com' || !url.pathname.startsWith('/v1.0/')) {
    throw new Error('Microsoft Graph returned an unexpected page address.')
  }
  return url.toString()
}

/**
 * Drafts and mail sent by a machine are not jobs. The machine address is often
 * `mssecurity-noreply@…` rather than `noreply@…`, so the word is matched anywhere in the name.
 */
/** Hire-desk notices, security mail and promotions. A store writing about a job is not in this list. */
const NOT_A_JOB_HOST = /(^|\.)(hss\.com|microsoft\.com|netgiant\.com|thehireservicecompany\.com)$/i
/** Remittances, invoice queries and paperwork notices: money mail about work already done, not a new job. */
const NOT_A_JOB_SENDER = /^(payment-?advice|paymentadvice|remittance|accounting|accounts|accounts-?payable|financial\.documents|invoices?)$/i
const NOT_A_JOB_SUBJECT =
  /^(payment advice|remittance|invoice returned|rejected invoice|copy of invoice|statement\b|nationwide documents|action required: you have contracts ending|quote\b|quotation\b|ppm$)|\boverages\b|security alert|unusual sign-in|sign-in activity/i

/** A Lidl contractor attendance report. It closes the visit and is kept, even though it is sent from a no-reply address. */
export function isAttendanceReport(message: Pick<GraphMessage, 'subject'>): boolean {
  return /contractor attendance report/i.test(emailSubjectLine(String(message.subject || '')))
}

/** First 6+ digit order number in free text (subject or PDF filename like `624941922_GB.pdf`). */
export function orderDigitsInText(text: string): string | undefined {
  // Underscore is a "word" char, so \b fails on `624941922_GB.pdf`; use digit edges instead.
  const match = String(text || '').match(/(?<!\d)(\d{6,})(?!\d)/)
  return match?.[1]
}

/** Order digits on an attendance-report subject (`Contractor Attendance Report 624962772`). */
export function attendanceReportOrder(subject: string): string | undefined {
  if (!/contractor attendance report/i.test(emailSubjectLine(subject))) return undefined
  return orderDigitsInText(emailSubjectLine(subject))
}

/** Order digits from an attachment name when the subject has none (`624941922_GB….pdf`). */
export function attendanceReportOrderFromAttachments(
  files: Array<{ filename?: string; name?: string; mediaType?: string; contentType?: string }>,
): string | undefined {
  for (const file of files) {
    const label = String(file.filename || file.name || '')
    const type = String(file.mediaType || file.contentType || '')
    if (type && !/pdf/i.test(`${type} ${label}`) && !/\.pdf$/i.test(label)) continue
    const order = orderDigitsInText(label)
    if (order) return order
  }
  for (const file of files) {
    const order = orderDigitsInText(String(file.filename || file.name || ''))
    if (order) return order
  }
  return undefined
}

/**
 * Fields printed on a Lidl contractor attendance (rapport) PDF. Layout puts the order next to
 * "Order No." and the store as `Store: GBnnnn` — used when subject and filename have no digits.
 * Empty / unreadable PDFs return nothing; never throws.
 */
export function attendanceReportFieldsFromText(text: string): { order?: string; store?: string; fault?: string } {
  const body = String(text || '')
  if (!body.trim()) return {}
  const order =
    body.match(/Order\s*No\.?\s*[:\s]*(\d{6,})/i)?.[1] ||
    body.match(/(\d{6,})\s*Order\s*No\.?/i)?.[1] ||
    undefined
  const store = body.match(/Store:\s*(GB\d{3,5})\b/i)?.[1]
  const fault =
    body.match(/Rapport\s*Sheet\s*Fault\s*\(?\s*(\d{5,})\s*\)?/i)?.[1] ||
    body.match(/\((\d{6,})\)/)?.[1] ||
    undefined
  return { ...(order ? { order } : {}), ...(store ? { store } : {}), ...(fault ? { fault } : {}) }
}

/** Read Order No. from attendance PDF bytes when subject and filename failed. Never throws. */
export async function attendanceReportOrderFromPdfBytes(
  files: Array<{ filename?: string; mediaType?: string; contentBase64?: string }>,
): Promise<string | undefined> {
  for (const file of files) {
    const label = String(file.filename || '')
    if (!/pdf/i.test(`${file.mediaType || ''} ${label}`) && !/\.pdf$/i.test(label)) continue
    const raw = String(file.contentBase64 || '').replace(/\s+/g, '')
    if (!raw) continue
    try {
      const text = await pdfText(Buffer.from(raw, 'base64'))
      const order = attendanceReportFieldsFromText(text).order
      if (order) return order
    } catch {
      /* scan or bad PDF: try the next file */
    }
  }
  return undefined
}

export function isAutomatedMessage(message: Pick<GraphMessage, 'isDraft' | 'from' | 'subject'>): boolean {
  const sender = String(message.from?.emailAddress?.address || '').trim().toLowerCase()
  const name = sender.split('@')[0] || ''
  const host = sender.split('@')[1] || ''
  const display = String(message.from?.emailAddress?.name || '')
  const subject = String(message.subject || '')
  return (
    Boolean(message.isDraft) ||
    /(^|[._+-])(no-?reply|do-?not-?reply|postmaster|mailer-daemon)([._+-]|$)/.test(name) ||
    NOT_A_JOB_HOST.test(host) ||
    NOT_A_JOB_SENDER.test(name) ||
    /hss proservice|microsoft security|microsoft account team/i.test(display) ||
    NOT_A_JOB_SUBJECT.test(emailSubjectLine(subject)) ||
    /^\[do not reply\]/i.test(subject) ||
    /\b(up to \d+% off|price adjustment)\b/i.test(subject)
  )
}

/**
 * Mail that is not a job to book: the machine mail above, a quote sent for review, a PPM
 * "completed tasks / not executed" report, or an office note asking someone to check invoices.
 * A store email that names an order number is still a job.
 */
/** Hire-desk mail. An invoice from here is a materials purchase, never a field job. */
export function isHssSender(message: Pick<GraphMessage, 'from'>): boolean {
  const sender = String(message.from?.emailAddress?.address || '').trim().toLowerCase()
  const host = sender.split('@')[1] || ''
  const display = String(message.from?.emailAddress?.name || '')
  return /(^|\.)(hss\.com|thehireservicecompany\.com)$/i.test(host) || /hss proservice/i.test(display)
}

export function emailIsNotAJob(message: Pick<GraphMessage, 'isDraft' | 'from' | 'subject' | 'body'>): boolean {
  if (isAutomatedMessage(message)) return true
  const subject = emailSubjectLine(String(message.subject || ''))
  const body = String(message.body?.content || '')
  if (/please find attached (your latest statement|quote\b)/i.test(body) && !/\d{6,}/.test(subject)) return true
  if (/completed tasks/i.test(body) && /not executed/i.test(body) && !/\d{6,}/.test(subject)) return true
  // "Could you please review the below queries" about invoices is paperwork, not a job to book.
  if (/review the below queries/i.test(body) && /\binvoices?\b/i.test(body) && !/\d{6,}/.test(subject)) return true
  return false
}

/** Only a link that opens the email in Outlook on the web is kept (LDK's rule). */
export function safeOutlookMessageUrl(value: unknown): string | undefined {
  try {
    const url = new URL(String(value || ''))
    return url.protocol === 'https:' && ['outlook.office.com', 'outlook.office365.com', 'outlook.live.com'].includes(url.hostname)
      ? url.toString()
      : undefined
  } catch {
    return undefined
  }
}

const SELECT = 'id,internetMessageId,conversationId,subject,from,receivedDateTime,sentDateTime,hasAttachments,isDraft,body,webLink'

export class MicrosoftGraphMailIntakeService {
  private token?: { value: string; expiresAt: number; delegated: boolean }
  private lastFailure?: string
  private running?: Promise<MailSyncResult>
  private timer?: NodeJS.Timeout

  public constructor(
    private readonly configOf: () => MailIntakeConfig | undefined = () => readMailIntakeConfig(),
    private readonly http: Fetch = (...args) => fetch(...args),
  ) {}

  public isConfiguredFor(orgTenantId: string): boolean {
    return this.configOf()?.orgTenantId === orgTenantId
  }

  public start(): boolean {
    const config = this.configOf()
    if (!config || this.timer) return false
    this.timer = setInterval(() => void this.syncNow(), config.pollSeconds * 1000)
    this.timer.unref()
    setTimeout(() => void this.syncNow(), 5_000).unref()
    return true
  }

  public status(orgTenantId: string) {
    const config = this.configOf()
    if (!config || config.orgTenantId !== orgTenantId) {
      // Names only, so an admin can see what is still to be filled in; never a value.
      return { connected: false as const, missing: missingMailIntakeSettings() }
    }
    const state = this.state(config)
    return {
      connected: true as const,
      mailbox: config.mailbox,
      signedIn: Boolean(this.signInRow(config)?.refreshToken),
      lastReadAt: state?.lastPolledAt,
      lastError: state?.lastError || undefined,
      imported: state?.importedCount ?? 0,
      repeats: state?.repeatCount ?? 0,
    }
  }

  /** The address the mailbox opens to sign in. The secret is not in the address. */
  public startSignIn(orgTenantId: string): { url: string } {
    const config = this.configOf()
    if (!config || config.orgTenantId !== orgTenantId) {
      throw new StatusException('The jobs mailbox is not connected for this organisation.', 400)
    }
    if (!this.hasSignInColumns()) {
      throw new StatusException('The jobs mailbox sign-in is not ready on this server yet.', 503)
    }
    const state = randomBytes(16).toString('hex')
    const expires = new Date(Date.now() + 10 * 60_000).toISOString()
    DatabaseManager.getDatabase()
      .prepare(`INSERT INTO mail_intake_oauth_states (state, org_tenant_id, expires_at) VALUES (?, ?, ?)`)
      .run(state, orgTenantId, expires)
    const url = new URL(`https://login.microsoftonline.com/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/authorize`)
    url.searchParams.set('client_id', config.clientId)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('redirect_uri', mailboxRedirectUri())
    url.searchParams.set('response_mode', 'query')
    url.searchParams.set('scope', MAILBOX_DELEGATED_SCOPES.join(' '))
    url.searchParams.set('state', state)
    url.searchParams.set('login_hint', config.mailbox)
    return { url: url.toString() }
  }

  /** Microsoft redirects the browser here. Returns the website address to send the person back to. */
  public async finishSignIn(input: { state?: string; code?: string; error?: string }): Promise<string> {
    const back = (reason: string) => portalMailboxReturn(`mailbox=error&reason=${encodeURIComponent(reason)}`)
    if (input.error) return back(input.error === 'access_denied' ? 'Microsoft access was not granted.' : input.error)
    const state = String(input.state || '')
    const db = DatabaseManager.getDatabase()
    const pending = db
      .prepare(`SELECT org_tenant_id, expires_at FROM mail_intake_oauth_states WHERE state = ?`)
      .get(state) as { org_tenant_id: string; expires_at: string } | undefined
    db.prepare(`DELETE FROM mail_intake_oauth_states WHERE state = ?`).run(state)
    if (!pending || pending.expires_at < new Date().toISOString()) return back('The Microsoft sign-in session expired. Try again.')
    const config = this.configOf()
    if (!config || config.orgTenantId !== pending.org_tenant_id) {
      return back('The jobs mailbox is not connected for this organisation.')
    }
    if (!input.code) return back('Microsoft did not return a sign-in code.')
    try {
      const token = await this.requestToken(config, {
        grant_type: 'authorization_code',
        code: input.code,
        redirect_uri: mailboxRedirectUri(),
        scope: MAILBOX_DELEGATED_SCOPES.join(' '),
      })
      const meResponse = await this.http(`${GRAPH}/me?$select=mail,userPrincipalName,otherMails`, {
        headers: { Authorization: `Bearer ${token.accessToken}` },
      })
      if (!meResponse.ok) return back('Microsoft did not confirm which mailbox signed in.')
      const me = (await meResponse.json()) as { mail?: string; userPrincipalName?: string; otherMails?: string[] }
      if (!sameMailbox(config.mailbox, me)) {
        return back(`Sign in as ${config.mailbox}. This account is a different mailbox.`)
      }
      this.rememberSignIn(config, token, String(me.userPrincipalName || me.mail || config.mailbox))
      return portalMailboxReturn('mailbox=connected')
    } catch (error) {
      return back(error instanceof Error ? error.message : 'Microsoft sign-in failed.')
    }
  }

  /** One read at a time; a second call waits for the read in progress. */
  public syncNow(): Promise<MailSyncResult> {
    if (!this.running) {
      this.running = this.sync().finally(() => {
        this.running = undefined
      })
    }
    return this.running
  }

  private async sync(): Promise<MailSyncResult> {
    const config = this.configOf()
    const result: MailSyncResult = {
      imported: 0,
      repeats: 0,
      replies: 0,
      alreadySaved: 0,
      skipped: 0,
      failed: 0,
      completionEmails: 0,
    }
    if (!config) return { ...result, error: 'The jobs mailbox is not connected.' }
    // No saved sign-in: do not call Graph as the app. That answer is a 403, and the mailbox
    // has to open Microsoft itself the first time.
    if (this.hasSignInColumns() && !this.signInRow(config)?.refreshToken) {
      this.saveState(config, { error: null })
      return { ...result, error: 'Sign in to the jobs mailbox.' }
    }
    try {
      const { jobIntakeOpeningService } = await import('../JobIntakeOpeningService')
      jobIntakeOpeningService.keepEmailDescriptions(config.orgTenantId)
      jobIntakeOpeningService.keepEmailFields(config.orgTenantId)
      jobIntakeOpeningService.keepEmailPriorities(config.orgTenantId)
      await jobIntakeOpeningService.closeMailThatIsNotAJob(config.orgTenantId)
      await this.readFolder(config, config.folder, config.mailbox, result, (message) => this.importMessage(config, message))
      if (config.readSent) {
        // The office's own answers: kept on the job they reply to, never turned into jobs.
        await this.readFolder(config, 'sentitems', `${config.mailbox}#sent`, result, (message) =>
          this.keepReply(config, message, 'out'),
        )
      }
      this.saveState(config, { error: null, imported: result.imported, repeats: result.repeats })
      jobIntakeOpeningService.keepEmailDates(config.orgTenantId)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.saveState(config, { error: message, imported: result.imported, repeats: result.repeats })
      result.error = message
    }
    // Files are checked even when the inbox read failed, so a photo is not stuck behind a bad page.
    try {
      // Purchases recorded before their job existed go under it now; then new invoices are read.
      const { workflowHandoffService } = await import('../workflow/WorkflowHandoffService')
      workflowHandoffService.linkMaterialsInvoices(config.orgTenantId)
      await this.catchUpHssInvoices(config)
    } catch {
      /* an invoice already in the mailbox is tried again on the next read */
    }
    try {
      await this.catchUpFiles(config)
    } catch {
      /* the token or Graph was unreachable; the jobs stay unchecked for the next read */
    }
    try {
      result.completionEmails += await this.catchUpAttendanceReports(config)
    } catch {
      /* a store order waiting on its completion email is tried again on the next read */
    }
    try {
      await this.fillFromStoredDocuments(config.orgTenantId)
    } catch {
      /* a document that cannot be read is left as it was; the next read tries the rest */
    }
    try {
      await this.fillBriefsFromStoredDocuments(config.orgTenantId)
    } catch {
      /* the next read tries the rest */
    }
    return result
  }

  /**
   * Jobs saved before their purchase order was read. A few per mailbox read, so a large backlog
   * does not stall the read. A job the office has corrected is left as they corrected it.
   */
  public async fillFromStoredDocuments(orgTenantId: string, limit = 5): Promise<number> {
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT a.intake_id AS intakeId, a.filename, a.media_type AS mediaType, a.content, a.storage_key AS storageKey
           FROM job_intake_attachments a
           JOIN job_intakes i ON i.id = a.intake_id AND i.tenant_id = a.tenant_id
          WHERE a.tenant_id = ?
            AND json_extract(i.payload_json, '$.sourceType') = 'email'
            AND IFNULL(json_extract(i.payload_json, '$.detailsEdited'), 0) = 0
            AND (
              json_extract(i.payload_json, '$.documentSource') IS NULL
              OR json_extract(i.payload_json, '$.description') = json_extract(i.payload_json, '$.sourceSubject')
              OR instr(json_extract(i.payload_json, '$.description'), 'Lidl hereby order') > 0
            )
            AND (a.media_type = 'application/pdf' OR a.filename LIKE '%.pdf')
          ORDER BY datetime(i.created_at) DESC
          LIMIT 40`,
      )
      .all(orgTenantId) as Array<{ intakeId: string; filename: string; mediaType: string; content: Buffer; storageKey: string | null }>
    const byIntake = new Map<string, typeof rows>()
    for (const row of rows) {
      const list = byIntake.get(row.intakeId) || []
      list.push(row)
      byIntake.set(row.intakeId, list)
    }
    let filled = 0
    for (const [intakeId, files] of byIntake) {
      if (filled >= limit) break
      let invoice: PoDocument | undefined
      let chosen: PoDocument | undefined
      for (const file of files) {
        const bytes = await intakeFileBytes(file).catch(() => null)
        if (!bytes) continue
        const read = await readPoDocument(bytes, file.filename, file.mediaType).catch(() => undefined)
        if (!read) continue
        if (read.kind === 'lidl_po') {
          chosen = read
          break
        }
        invoice ||= read
      }
      chosen ||= invoice
      if (chosen && jobIntakeRepository.applyDocument(orgTenantId, intakeId, chosen)) filled += 1
    }
    return filled
  }

  /**
   * Jobs whose purchase order was read before the Brief existed get its Type, Model, instructions and
   * materials. Only those fields change: a description or address the office corrected stays. Each job
   * is read once, even when its order names no materials.
   */
  public async fillBriefsFromStoredDocuments(orgTenantId: string, limit = 5): Promise<number> {
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT a.intake_id AS intakeId, a.filename, a.media_type AS mediaType, a.content, a.storage_key AS storageKey
           FROM job_intake_attachments a
           JOIN job_intakes i ON i.id = a.intake_id AND i.tenant_id = a.tenant_id
          WHERE a.tenant_id = ?
            AND json_extract(i.payload_json, '$.documentSource.kind') = 'lidl_po'
            AND json_extract(i.payload_json, '$.briefChecked') IS NULL
            AND (a.media_type = 'application/pdf' OR a.filename LIKE '%.pdf')
          ORDER BY datetime(i.created_at) DESC
          LIMIT 40`,
      )
      .all(orgTenantId) as Array<{ intakeId: string; filename: string; mediaType: string; content: Buffer; storageKey: string | null }>
    const byIntake = new Map<string, typeof rows>()
    for (const row of rows) byIntake.set(row.intakeId, [...(byIntake.get(row.intakeId) || []), row])
    let filled = 0
    for (const [intakeId, files] of byIntake) {
      if (filled >= limit) break
      let chosen: PoDocument | undefined
      let opened = 0
      for (const file of files) {
        const bytes = await intakeFileBytes(file).catch(() => null)
        if (!bytes) continue
        opened += 1
        const read = await readPoDocument(bytes, file.filename, file.mediaType).catch(() => undefined)
        if (read?.kind === 'lidl_po') {
          chosen = read
          break
        }
      }
      if (chosen && jobIntakeRepository.applyBrief(orgTenantId, intakeId, chosen)) filled += 1
      // Every file opened and none was a Lidl order: mark it read so the next mailbox read skips it.
      else if (!chosen && opened === files.length) jobIntakeRepository.applyBrief(orgTenantId, intakeId, {})
    }
    return filled
  }

  private async readFolder(
    config: MailIntakeConfig,
    folder: string,
    stateKey: string,
    result: MailSyncResult,
    handle: (message: GraphMessage) => Promise<keyof Omit<MailSyncResult, 'error'>>,
  ): Promise<void> {
    const since = new Date(Date.now() - config.firstSyncDays * 86_400_000).toISOString()
    const token = await this.accessToken(config)
    let url: string | undefined =
      this.state(config, stateKey)?.deltaLink ||
      `${GRAPH}/${this.userPath(config, token.delegated)}/mailFolders/${encodeURIComponent(folder)}/messages/delta` +
        `?$select=${SELECT}` +
        `&$filter=${encodeURIComponent(`receivedDateTime ge ${since}`)}`
    while (url) {
      const page = (await this.graph(config, url, stateKey)) as {
        value?: GraphMessage[]
        '@odata.nextLink'?: string
        '@odata.deltaLink'?: string
      }
      for (const message of page.value || []) {
        if (message['@removed']) continue
        const received = message.receivedDateTime || message.sentDateTime || ''
        if (config.notBefore && received && received < config.notBefore) {
          result.skipped += 1
          continue
        }
        result[await handle(message)] += 1
      }
      if (result.failed > 0) {
        const reason = this.lastFailure ? ` ${this.lastFailure}` : ''
        throw new Error(`${result.failed} email(s) could not be saved; they will be read again.${reason}`)
      }
      url = page['@odata.nextLink']
      if (!url && page['@odata.deltaLink']) this.saveState(config, { deltaLink: page['@odata.deltaLink'] }, stateKey)
    }
  }

  /** A message in a conversation that already has a job goes on that job's thread. */
  private async keepReply(
    config: MailIntakeConfig,
    message: GraphMessage,
    direction: 'in' | 'out',
  ): Promise<'replies' | 'alreadySaved' | 'skipped'> {
    if (message.isDraft) return 'skipped'
    const intake = jobIntakeRepository.findByConversation(config.orgTenantId, String(message.conversationId || ''))
    if (!intake) return 'skipped'
    const added = jobIntakeRepository.addMailMessage(config.orgTenantId, intake.id, {
      ...(await this.threadEntry(config, message, direction)),
    })
    return added ? 'replies' : 'alreadySaved'
  }

  /** The sender's Date header when it carries a zone; otherwise the UTC time Graph returned. */
  private async receivedStamp(config: MailIntakeConfig, message: GraphMessage): Promise<string> {
    const fallback = message.receivedDateTime || message.sentDateTime || new Date().toISOString()
    if (!message.id) return fallback
    try {
      const token = await this.accessToken(config)
      const detail = (await this.graph(
        config,
        `${GRAPH}/${this.userPath(config, token.delegated)}/messages/${encodeURIComponent(message.id)}?$select=internetMessageHeaders`,
      )) as { internetMessageHeaders?: Array<{ name?: string; value?: string }> }
      const date = (detail.internetMessageHeaders || []).find((header) => String(header.name || '').toLowerCase() === 'date')?.value
      return originalMailStamp(date) || fallback
    } catch {
      return fallback
    }
  }

  private async threadEntry(config: MailIntakeConfig, message: GraphMessage, direction: 'in' | 'out') {
    const read = readJobEmail(message)
    return {
      internetMessageId: String(message.internetMessageId || message.id),
      conversationId: message.conversationId || undefined,
      direction,
      sender: read.sender || undefined,
      subject: read.rawSubject || undefined,
      bodyText: read.bodyText || undefined,
      receivedAt: await this.receivedStamp(config, message),
      webLink: safeOutlookMessageUrl(message.webLink),
    }
  }

  public async importMessage(
    config: MailIntakeConfig,
    message: GraphMessage,
  ): Promise<'imported' | 'repeats' | 'replies' | 'alreadySaved' | 'skipped' | 'failed' | 'completionEmails'> {
    // An HSS invoice is a purchase of materials for the job at that store, not a job of its own.
    if (isHssSender(message)) {
      await this.recordHssMaterials(config, message).catch(() => undefined)
      return 'skipped'
    }
    // Store completion emails arrive from noreply after the worker closes. They are not new jobs;
    // file them on the open order so the pause at await_attendance_report can clear.
    if (isAttendanceReport(message)) {
      return this.fileAttendanceReport(config, message)
    }
    if (emailIsNotAJob(message)) return 'skipped'
    const sourceMessageId = String(message.internetMessageId || message.id).slice(0, 500)
    const db = DatabaseManager.getDatabase()
    const known = db
      .prepare('SELECT id FROM job_intakes WHERE tenant_id = ? AND source_message_id = ?')
      .get(config.orgTenantId, sourceMessageId)
    if (known) return 'alreadySaved'
    // A reply, a forward, or the same purchase order again belongs on the job already opened from that
    // email. It is kept on the job's email trail and is not opened as a second job.
    const subject = String(message.subject || '')
    const reply = isMailReply(subject)
    const preview = parseJobEmail(subject, String(message.body?.content || ''), message.body?.contentType || undefined)
    const subjectOrder = parseJobEmail(subject, '').poNumber
    const existing = jobIntakeRepository.findJobForIncomingMail(config.orgTenantId, {
      conversationId: message.conversationId,
      poNumber: reply ? preview.poNumber || subjectOrder : subjectOrder,
      replySubject: reply ? mailSubjectBare(subject) : undefined,
    })
    if (existing) return this.keepOnExisting(config, existing.id, message)
    // "I am on annual leave" in reply to a store's email is not a job; on a job's thread it was kept above.
    if (isAwayReply(String(message.subject || ''), String(message.body?.content || ''), message.body?.contentType || undefined)) return 'skipped'
    try {
      const read = readJobEmail(message)
      const parsed = read.fields
      const { attachments, left } = await this.attachments(config, message.id)
      // A purchase order or an HSS invoice in the email says the job more precisely than the email does.
      const fromDocument = await this.documentDetails(attachments)
      const links = operationsRegisterService.linkIntake(
        config.orgTenantId,
        {
          storeNumber: fromDocument?.storeNumber || parsed.storeNumber || storeFromFileNames(attachments.map((file) => file.filename)),
          clientPhone: fromDocument?.siteContactPhone || parsed.clientPhone,
          location: fromDocument?.siteAddress || parsed.location,
        },
        {
          subject: read.rawSubject,
          text: read.bodyText,
          senderEmail: read.sender,
          problemTypeGuess: parsed.problemType,
        },
      )
      const input = {
        // The PO or work order number is the job's number, as the job number is for an MMW upload.
        // An email that names none gets an EM- reference.
        reference: fromDocument?.poNumber || parsed.poNumber || `EM-${Date.now()}-${randomUUID().slice(0, 6)}`,
        ...links,
        poNumber: fromDocument?.poNumber || parsed.poNumber,
        // A "Description:" line the sender wrote wins. Otherwise the purchase order's fault, then the email's own words.
        description: labelledWorkDescription(read.bodyText) || fromDocument?.description || read.description,
        clientName: fromDocument?.customerName || links.clientName || message.from?.emailAddress?.name || undefined,
        // The file the description, store and address were read from, so the job can say so.
        ...(fromDocument
          ? { documentSource: { file: fromDocument.source, kind: fromDocument.kind, ...(fromDocument.accountNumber ? { accountNumber: fromDocument.accountNumber } : {}) } }
          : {}),
        scheduledDate: parsed.scheduledDate,
        amount: parsed.amount || 0,
        currency: parsed.currency || 'USD',
        callOut: parsed.callOut,
        ...(parsed.priority ? { priority: parsed.priority } : {}),
        sourceType: 'email' as const,
        sourceMessageId,
        sourceSender: read.sender || undefined,
        sourceSubject: read.rawSubject || undefined,
        sourceConversationId: message.conversationId ? String(message.conversationId).slice(0, 500) : undefined,
        sourceAttachmentsSkipped: left > 0 ? left : undefined,
        sourceFilesChecked: EMAIL_FILES_READING,
      }
      let saved
      try {
        saved = jobIntakeRepository.create(config.orgTenantId, `mail:${config.mailbox}`, { ...input, attachments })
      } catch (error) {
        // A file whose contents do not match its type must not cost us the job itself.
        if (!(error instanceof Error && /attachment/i.test(error.message)) || attachments.length === 0) throw error
        saved = jobIntakeRepository.create(config.orgTenantId, `mail:${config.mailbox}`, {
          ...input,
          description: `${input.description}\n\n(The email's attachments could not be kept.)`.slice(0, 4000),
        })
      }
      jobIntakeRepository.addMailMessage(config.orgTenantId, saved.id, await this.threadEntry(config, message, 'in'))
      if (saved.duplicateOf) return 'repeats'
      // An emailed job goes straight onto the Jobs list as unassigned, like any other new job.
      const { jobIntakeOpeningService } = await import('../JobIntakeOpeningService')
      await jobIntakeOpeningService.openQuietly(saved)
      await this.keepJobMail(config, saved.id, { conversationId: message.conversationId, poNumber: parsed.poNumber })
      return 'imported'
    } catch (error) {
      // The reason is kept so the mailbox card can say why. It is not the email body.
      this.lastFailure = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim().slice(0, 180)
      return 'failed'
    }
  }

  /**
   * Jobs whose files were read under an older rule: ask Graph once more and add what was missing.
   * A Graph failure leaves the job unchecked, so the next mailbox read tries it again.
   */
  private async catchUpFiles(config: MailIntakeConfig): Promise<void> {
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT id, source_message_id AS sourceMessageId, source_conversation_id AS conversationId,
                json_extract(payload_json, '$.poNumber') AS poNumber
           FROM job_intakes
          WHERE tenant_id = ? AND json_extract(payload_json, '$.sourceType') = 'email'
            AND COALESCE(json_extract(payload_json, '$.sourceFilesChecked'), 0) < ?
          ORDER BY created_at DESC LIMIT 40`,
      )
      .all(config.orgTenantId, EMAIL_FILES_READING) as Array<{ id: string; sourceMessageId?: string; conversationId?: string; poNumber?: string }>
    const token = await this.accessToken(config)
    for (const row of rows) {
      const messageId = String(row.sourceMessageId || '')
      try {
        if (row.conversationId || row.poNumber) {
          await this.keepJobMail(config, row.id, { conversationId: row.conversationId, poNumber: row.poNumber }, true)
        } else if (messageId) {
          const filter = `internetMessageId eq '${messageId.replace(/'/g, "''")}'`
          const found = (await this.graph(
            config,
            `${GRAPH}/${this.userPath(config, token.delegated)}/messages?$filter=${encodeURIComponent(filter)}&$select=id&$top=1`,
          )) as { value?: Array<{ id?: string }> }
          const graphId = found.value?.[0]?.id
          if (graphId) {
            const { attachments } = await this.attachments(config, graphId)
            if (attachments.length > 0) jobIntakeRepository.addAttachments(config.orgTenantId, row.id, attachments)
          }
        }
        jobIntakeRepository.markEmailFilesChecked(config.orgTenantId, row.id, EMAIL_FILES_READING)
      } catch {
        // Leave it unchecked. The next mailbox read tries again.
      }
    }
  }

  /**
   * A contractor attendance report (noreply) lands after the worker closes. Match it to the store
   * order by conversation or the digits in the subject, file it, and never open a second job.
   */
  private async fileAttendanceReport(
    config: MailIntakeConfig,
    message: GraphMessage,
  ): Promise<'completionEmails' | 'alreadySaved' | 'skipped'> {
    let order = attendanceReportOrder(String(message.subject || ''))
    let attachments: JobIntakeAttachmentInput[] = []
    if (message.id) {
      try {
        const got = await this.attachments(config, message.id)
        attachments = got.attachments
      } catch {
        /* subject/conversation match can still work without files */
      }
    }
    if (!order) order = attendanceReportOrderFromAttachments(attachments)
    // Last: Order No. / Store printed inside the rapport PDF (subject often has none).
    if (!order) order = await attendanceReportOrderFromPdfBytes(attachments)
    const existing = jobIntakeRepository.findJobForIncomingMail(config.orgTenantId, {
      conversationId: message.conversationId,
      poNumber: order,
    })
    if (existing) {
      const outcome = await this.keepOnExisting(config, existing.id, message)
      if (outcome === 'alreadySaved') return 'alreadySaved'
      return 'completionEmails'
    }
    // Manual New job (no intake) or a store order whose intake link is missing: still clear the pause.
    if (!order) return 'skipped'
    const { FieldExecutionActions } = await import('../workflow/actions/FieldExecutionActions')
    const runId = FieldExecutionActions.findPausedStoreOrderByPo(config.orgTenantId, order)
    if (!runId) return 'skipped'
    const report = attachments.find((file) => /pdf/i.test(`${file.mediaType} ${file.filename}`)) || attachments[0]
    const filename = report?.filename || emailSubjectLine(String(message.subject || ''))
    await FieldExecutionActions.applyCompletionEmail(runId, { filename })
    return 'completionEmails'
  }

  /**
   * Store orders paused for the completion email: search again even after the first file pass.
   * Late noreply reports are skipped by the inbox filter unless filed above; this catch-up covers
   * reports already in the mailbox that keepJobMail missed at create time.
   * Returns how many paused store orders had their completion email filed on this pass.
   */
  private async catchUpAttendanceReports(config: MailIntakeConfig): Promise<number> {
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT i.id AS id,
                i.source_conversation_id AS conversationId,
                json_extract(i.payload_json, '$.poNumber') AS poNumber,
                r.id AS runId
           FROM workflow_runs r
           JOIN job_intakes i
             ON i.tenant_id = r.tenant_id AND i.workflow_run_id = r.id
          WHERE r.tenant_id = ?
            AND r.status = 'paused'
            AND json_extract(r.output, '$.pauseReason') = 'await_attendance_report'
            AND json_extract(i.payload_json, '$.sourceType') = 'email'
            AND COALESCE(json_extract(r.output, '$.attendanceReport.receivedAt'), '') = ''
          ORDER BY r.created_at DESC
          LIMIT 20`,
      )
      .all(config.orgTenantId) as Array<{ id: string; conversationId?: string; poNumber?: string; runId: string }>
    let cleared = 0
    for (const row of rows) {
      if (!row.conversationId && !row.poNumber) continue
      try {
        const before = DatabaseManager.getDatabase()
          .prepare(
            `SELECT json_extract(output, '$.attendanceReport.receivedAt') AS receivedAt
               FROM workflow_runs WHERE id = ?`,
          )
          .get(row.runId) as { receivedAt?: string } | undefined
        await this.keepJobMail(config, row.id, { conversationId: row.conversationId, poNumber: row.poNumber }, true)
        const after = DatabaseManager.getDatabase()
          .prepare(
            `SELECT json_extract(output, '$.attendanceReport.receivedAt') AS receivedAt
               FROM workflow_runs WHERE id = ?`,
          )
          .get(row.runId) as { receivedAt?: string } | undefined
        if (!before?.receivedAt && after?.receivedAt) cleared += 1
      } catch {
        // Leave it waiting. The next mailbox read tries again.
      }
    }
    return cleared
  }

  /** A reply or the same order again: the email and its files go on the job, and no new job is opened. */
  private async keepOnExisting(
    config: MailIntakeConfig,
    intakeId: string,
    message: GraphMessage,
  ): Promise<'replies' | 'alreadySaved' | 'completionEmails'> {
    const sender = String(message.from?.emailAddress?.address || '').trim().toLowerCase()
    const direction = sender === config.mailbox.toLowerCase() ? 'out' : 'in'
    const added = jobIntakeRepository.addMailMessage(config.orgTenantId, intakeId, await this.threadEntry(config, message, direction))
    let attachments: JobIntakeAttachmentInput[] = []
    if (message.id) {
      try {
        // Inline photos do not set "has attachments", so the files are always asked for.
        const got = await this.attachments(config, message.id)
        attachments = got.attachments
        if (attachments.length > 0) jobIntakeRepository.addAttachments(config.orgTenantId, intakeId, attachments)
      } catch {
        // The email is on the trail. Its files are picked up by the file check.
      }
    }
    if (isAttendanceReport(message)) {
      try {
        const { FieldExecutionActions } = await import('../workflow/actions/FieldExecutionActions')
        const report = attachments.find((file) => /pdf/i.test(`${file.mediaType} ${file.filename}`)) || attachments[0]
        const sha = report ? createHash('sha256').update(Buffer.from(report.contentBase64, 'base64')).digest('hex') : undefined
        await FieldExecutionActions.noteAttendanceReport(config.orgTenantId, intakeId, {
          filename: report?.filename || emailSubjectLine(String(message.subject || '')),
          attachmentId: sha ? jobIntakeRepository.attachmentIdBySha(config.orgTenantId, intakeId, sha) : undefined,
        })
        return 'completionEmails'
      } catch {
        // Thread + files are kept; the attendance catch-up tries again on the next read.
      }
    }
    return added ? 'replies' : 'alreadySaved'
  }

  /** Files on a reply go on the job the reply belongs to, the same way the first email's files do. */
  private async keepMessageFiles(config: MailIntakeConfig, message: GraphMessage): Promise<void> {
    if (!message.conversationId) return
    const intake = jobIntakeRepository.findByConversation(config.orgTenantId, message.conversationId)
    if (!intake) return
    try {
      const { attachments } = await this.attachments(config, message.id)
      if (attachments.length > 0) jobIntakeRepository.addAttachments(config.orgTenantId, intake.id, attachments)
    } catch {
      // The reply is already on the job. Its files are picked up by the file check.
    }
  }

  /** One Graph list, following the next page until `cap` messages or the list ends. */
  private async listMessages(config: MailIntakeConfig, url: string, cap: number): Promise<GraphMessage[]> {
    const found: GraphMessage[] = []
    let next: string | undefined = url
    while (next && found.length < cap) {
      const page = (await this.graph(config, next)) as { value?: GraphMessage[]; '@odata.nextLink'?: string }
      found.push(...(page.value || []))
      next = page['@odata.nextLink']
    }
    return found.slice(0, cap)
  }

  /**
   * Every email about a job, in whatever folder it was filed, goes on the job's thread with its files:
   * its Outlook conversation, and any email whose subject carries the job's order number. The office
   * files the store's PO email in "Purchase Orders" and answers from Sent Items, and a store often
   * writes about the same order in a new email, so a job opened from a reply still gets the PO and the photos.
   * Machine mail is left out even when it names the order. A contractor attendance report is the
   * exception: its PDF is the store's record that the visit is finished, and it is kept on the job.
   * `strict` lets a Graph failure through, so the file check tries the job again on the next read.
   */
  private async keepJobMail(
    config: MailIntakeConfig,
    intakeId: string,
    about: { conversationId?: string; poNumber?: string },
    strict = false,
  ): Promise<void> {
    const order = /^\d{6,}$/.test(String(about.poNumber || '')) ? String(about.poNumber) : undefined
    if (!about.conversationId && !order) return
    try {
      const token = await this.accessToken(config)
      const me = this.userPath(config, token.delegated)
      const found: GraphMessage[] = []
      // A search answers with a different Graph id for the same email than a filter does, so one
      // email is counted once by its mail id and its files are downloaded once.
      const seen = new Set<string>()
      const take = (messages: GraphMessage[]) => {
        for (const message of messages) {
          const key = String(message.internetMessageId || message.id || '')
          if (!message.id || !key || seen.has(key)) continue
          seen.add(key)
          found.push(message)
        }
      }
      if (about.conversationId) {
        const filter = `conversationId eq '${about.conversationId.replace(/'/g, "''")}'`
        take(await this.listMessages(config, `${GRAPH}/${me}/messages?$filter=${encodeURIComponent(filter)}&$select=${SELECT}&$top=50`, 50))
      }
      if (order) {
        const page = await this.listMessages(
          config,
          `${GRAPH}/${me}/messages?$search=${encodeURIComponent(`"${order}"`)}&$select=${SELECT}&$top=25`,
          50,
        )
        // Graph $search already matched the order (subject, body, or attachment name).
        // Attendance reports often put the PO only on the PDF name, so do not require it in the subject.
        take(
          page.filter((message) => {
            if (isAttendanceReport(message)) return true
            if (isAutomatedMessage(message)) return false
            return String(message.subject || '').includes(order)
          }),
        )
      }
      // A search page drops older mail. The email is already on the job; ask for it by its id and take its files.
      for (const internetMessageId of jobIntakeRepository.mailInternetIds(config.orgTenantId, intakeId)) {
        if (seen.has(internetMessageId)) continue
        const filter = `internetMessageId eq '${internetMessageId.replace(/'/g, "''")}'`
        const page = (await this.graph(
          config,
          `${GRAPH}/${me}/messages?$filter=${encodeURIComponent(filter)}&$select=${SELECT}&$top=1`,
        )) as { value?: GraphMessage[] }
        take(page.value || [])
      }
      const mailbox = config.mailbox.toLowerCase()
      for (const message of found) {
        if (message.isDraft || !message.id) continue
        const sender = String(message.from?.emailAddress?.address || '').trim().toLowerCase()
        const direction = sender === mailbox ? 'out' : 'in'
        jobIntakeRepository.addMailMessage(config.orgTenantId, intakeId, await this.threadEntry(config, message, direction))
        // A photo pasted into the mail does not set "has attachments". The files are always asked for.
        const attachments = (await this.attachments(config, message.id)).attachments
        if (attachments.length > 0) jobIntakeRepository.addAttachments(config.orgTenantId, intakeId, attachments)
        if (isAttendanceReport(message)) {
          const { FieldExecutionActions } = await import('../workflow/actions/FieldExecutionActions')
          // The report is the PDF of the email. Which saved file it is travels with the job, so
          // Documents and the evidence pack can name it.
          const report = attachments.find((file) => /pdf/i.test(`${file.mediaType} ${file.filename}`)) || attachments[0]
          const sha = report ? createHash('sha256').update(Buffer.from(report.contentBase64, 'base64')).digest('hex') : undefined
          await FieldExecutionActions.noteAttendanceReport(config.orgTenantId, intakeId, {
            filename: report?.filename || emailSubjectLine(String(message.subject || '')),
            attachmentId: sha ? jobIntakeRepository.attachmentIdBySha(config.orgTenantId, intakeId, sha) : undefined,
          })
        }
      }
    } catch (error) {
      if (strict) throw error
    }
  }

  private async attachments(
    config: MailIntakeConfig,
    messageId: string,
  ): Promise<{ attachments: JobIntakeAttachmentInput[]; left: number }> {
    const token = await this.accessToken(config)
    type ListedFile = { id?: string; '@odata.type'?: string; name?: string; contentType?: string; size?: number; isInline?: boolean; contentBytes?: string }
    const listedFiles: ListedFile[] = []
    let next: string | undefined = `${GRAPH}/${this.userPath(config, token.delegated)}/messages/${encodeURIComponent(messageId)}/attachments`
    for (let page = 0; next && page < 10; page += 1) {
      const listed = (await this.graph(config, next)) as { value?: ListedFile[]; '@odata.nextLink'?: string }
      listedFiles.push(...(listed.value || []))
      next = listed['@odata.nextLink']
    }
    const kept: JobIntakeAttachmentInput[] = []
    let total = 0
    let left = 0
    for (const listed of listedFiles) {
      let item = listed
      const isFile = item['@odata.type'] === '#microsoft.graph.fileAttachment'
      const isItem = item['@odata.type'] === '#microsoft.graph.itemAttachment'
      if (isFile && item.id) {
        const fileUrl = `${GRAPH}/${this.userPath(config, token.delegated)}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(item.id)}`
        // The message's attachment list stops a file at 128KB. The file's own address has the rest,
        // and a file over 3 MB is only available as the raw bytes.
        const held = (value?: string) => {
          if (!value) return 0
          try {
            return Buffer.from(value, 'base64').length
          } catch {
            return 0
          }
        }
        const short = (value?: string, size?: number) => {
          const have = held(value)
          const full = Number(size || 0)
          // The list also reports 128KB for a longer file, so that exact length is read again in full.
          return !have || full > have || have === 131072
        }
        if (short(item.contentBytes, item.size)) {
          try {
            const full = (await this.graph(config, fileUrl)) as typeof item
            if (held(full.contentBytes) > held(item.contentBytes)) item = { ...item, ...full }
          } catch {
            item = listed
          }
        }
        if (short(item.contentBytes, item.size)) {
          const bytes = await this.graphBytes(config, `${fileUrl}/$value`)
          if (!bytes?.length && !item.contentBytes) throw new Error(`The file ${String(item.name || 'attachment')} could not be read.`)
          if (bytes && bytes.length > held(item.contentBytes)) {
            item = { ...item, contentBytes: bytes.toString('base64'), isInline: false }
          }
        }
      }
      if (isItem && item.id) {
        // An email attached to the email. Graph gives it as the original message, which is kept as a file.
        const bytes = await this.graphBytes(
          config,
          `${GRAPH}/${this.userPath(config, token.delegated)}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(item.id)}/$value`,
        )
        if (bytes?.length) {
          const name = String(item.name || 'attached email')
          item = {
            ...item,
            name: /\.eml$/i.test(name) ? name : `${name}.eml`,
            contentType: 'message/rfc822',
            contentBytes: bytes.toString('base64'),
            isInline: false,
          }
        }
      }
      if (!isFile && !item.contentBytes) {
        if (isItem) left += 1
        continue
      }
      const decision = decideEmailFile(
        { filename: item.name, contentType: item.contentType, isInline: item.isInline, contentBase64: item.contentBytes },
        { files: kept.length, bytes: total },
      )
      if (decision.skipped) left += 1
      if (!decision.keep) continue
      total += decision.keep.sizeBytes
      kept.push({ filename: decision.keep.filename, mediaType: decision.keep.mediaType, contentBase64: decision.keep.contentBase64 })
    }
    return { attachments: kept, left }
  }

  /**
   * Invoices the mailbox already passed are not in the next delta. A short search picks them up.
   * Each invoice is recorded once, so running this on every read does not raise a second purchase.
   */
  private async catchUpHssInvoices(config: MailIntakeConfig): Promise<void> {
    const token = await this.accessToken(config)
    const me = this.userPath(config, token.delegated)
    const page = (await this.graph(
      config,
      `${GRAPH}/${me}/messages?$search=${encodeURIComponent('"from:hss.com"')}&$select=${SELECT}&$top=25`,
    )) as { value?: GraphMessage[] }
    for (const message of page.value || []) {
      if (!message.id || !isHssSender(message)) continue
      await this.recordHssMaterials(config, message)
    }
  }

  /**
   * Read HSS paper from the hire desk. An invoice is recorded as materials for the job at that store, with
   * the invoice kept among the job's files. A delivery or collection note has no price: it is kept among the
   * files of the job at the store whose postcode is the site's. Never opens a job.
   */
  private async recordHssMaterials(config: MailIntakeConfig, message: GraphMessage): Promise<void> {
    const { attachments } = await this.attachments(config, message.id)
    const { workflowHandoffService } = await import('../workflow/WorkflowHandoffService')
    const invoice = await this.documentDetails(attachments)
    if (invoice?.kind === 'hss_invoice' && invoice.amount) {
      const result = workflowHandoffService.recordMaterialsInvoice({
        orgTenantId: config.orgTenantId,
        invoiceNumber: invoice.invoiceNumber,
        storeNumber: invoice.storeNumber,
        customerOrder: invoice.poNumber,
        customerName: invoice.customerName,
        accountNumber: invoice.accountNumber,
        description: invoice.description,
        amount: invoice.amount,
        currency: 'GBP',
        supplier: 'HSS',
        siteAddress: invoice.siteAddress,
        lines: invoice.lines,
        files: attachments.map((item) => ({
          filename: item.filename,
          mediaType: item.mediaType,
          contentBase64: item.contentBase64,
        })),
      })
      if (result.intakeId && attachments.length) {
        jobIntakeRepository.addAttachments(config.orgTenantId, result.intakeId, attachments)
      }
      return
    }
    for (const file of attachments.filter((item) => item.mediaType === 'application/pdf' || /\.pdf$/i.test(item.filename))) {
      const text = await pdfText(Buffer.from(file.contentBase64, 'base64')).catch(() => '')
      if (!/\b(collection|delivery) note\b/i.test(text)) continue
      const store = operationsRegisterService.matchStore(config.orgTenantId, { text })
      const job = store ? workflowHandoffService.jobAtStore(config.orgTenantId, store.storeNumber) : undefined
      if (job?.intakeId) jobIntakeRepository.addAttachments(config.orgTenantId, job.intakeId, [file])
    }
  }

  /**
   * The purchase order or HSS invoice among a job's files. A Lidl purchase order is the job itself,
   * so it wins over an invoice attached to the same email. A file that cannot be read is skipped.
   */
  private async documentDetails(attachments: JobIntakeAttachmentInput[]): Promise<PoDocument | undefined> {
    const pdfs = attachments.filter((file) => file.mediaType === 'application/pdf' || /\.pdf$/i.test(file.filename))
    let invoice: PoDocument | undefined
    for (const file of pdfs) {
      let bytes: Buffer
      try {
        bytes = Buffer.from(file.contentBase64, 'base64')
      } catch {
        continue
      }
      const read = await readPoDocument(bytes, file.filename, file.mediaType).catch(() => undefined)
      if (!read) continue
      if (read.kind === 'lidl_po') return read
      invoice ||= read
    }
    return invoice
  }

  /**
   * Answer the latest email on a job from the jobs mailbox, in the same Outlook conversation.
   * The answer is kept on the job's thread at once; the sent-items read finds the same message
   * id later and does not add it twice.
   */
  public async reply(
    orgTenantId: string,
    intakeId: string,
    input: { text: string; replyAll?: boolean },
  ): Promise<JobMailMessage> {
    const config = this.configOf()
    if (!config || config.orgTenantId !== orgTenantId) {
      throw new StatusException('The jobs mailbox is not connected for this organisation.', 400)
    }
    if (this.hasSignInColumns() && !this.signInRow(config)?.refreshToken) {
      throw new StatusException('Sign in to the jobs mailbox before answering emails.', 409)
    }
    const text = String(input.text || '').trim()
    if (!text) throw new StatusException('Write the answer first.', 400)
    if (text.length > 8000) throw new StatusException('The answer is too long. Keep it under 8,000 characters.', 400)
    const thread = jobIntakeRepository.mailThread(orgTenantId, intakeId)
    const latest = [...thread].reverse().find((message) => message.direction === 'in') || thread[thread.length - 1]
    const ref = latest ? jobIntakeRepository.mailMessageRef(orgTenantId, latest.id) : undefined
    const messageId = ref?.internetMessageId
    if (!latest || !messageId) throw new StatusException('This job has no email to answer.', 400)

    const token = await this.accessToken(config)
    const me = this.userPath(config, token.delegated)
    const found = (await this.graph(
      config,
      `${GRAPH}/${me}/messages?$select=id&$top=1&$filter=${encodeURIComponent(`internetMessageId eq '${messageId.replace(/'/g, "''")}'`)}`,
    )) as { value?: Array<{ id: string }> }
    const graphId = found.value?.[0]?.id
    if (!graphId) throw new StatusException('The email was not found in the jobs mailbox. It may have been deleted.', 404)

    const draft = (await this.graphSend(
      config,
      `${GRAPH}/${me}/messages/${encodeURIComponent(graphId)}/${input.replyAll ? 'createReplyAll' : 'createReply'}`,
      { comment: text },
    )) as GraphMessage | undefined
    if (!draft?.id) throw new StatusException('Outlook did not prepare the answer. Try again.', 502)
    await this.graphSend(config, `${GRAPH}/${me}/messages/${encodeURIComponent(draft.id)}/send`)

    const entry = {
      internetMessageId: String(draft.internetMessageId || `sent:${draft.id}`),
      conversationId: draft.conversationId || ref?.conversationId,
      direction: 'out' as const,
      sender: config.mailbox.toLowerCase(),
      subject: draft.subject || (latest.subject ? `RE: ${latest.subject.replace(/^(re|fw|fwd):\s*/i, '')}` : undefined),
      bodyText: text,
      receivedAt: new Date().toISOString(),
      webLink: safeOutlookMessageUrl(draft.webLink),
    }
    jobIntakeRepository.addMailMessage(orgTenantId, intakeId, entry)
    const saved = jobIntakeRepository
      .mailThread(orgTenantId, intakeId)
      .reverse()
      .find((message) => message.direction === 'out' && message.bodyText === text)
    return saved || { id: entry.internetMessageId, ...entry }
  }

  /**
   * Whether the jobs mailbox can send for this organisation now, and why not. Plain words for the office.
   */
  public sendProblem(orgTenantId: string): string | undefined {
    const config = this.configOf()
    if (!config || config.orgTenantId !== orgTenantId) return 'The jobs mailbox is not connected for this organisation.'
    if (this.hasSignInColumns() && !this.signInRow(config)?.refreshToken) return 'Sign in to the jobs mailbox first.'
    return undefined
  }

  /** The jobs mailbox address for this organisation, when it is connected. */
  public mailboxFor(orgTenantId: string): string | undefined {
    const config = this.configOf()
    return config && config.orgTenantId === orgTenantId ? config.mailbox : undefined
  }

  /**
   * A new email from the jobs mailbox with files, such as the invoice and the job's evidence pack.
   * Files over 3 MB go up in pieces (Graph's upload session). When the job came in by email, the sent
   * message is kept on the job's thread too. A draft that could not be finished is deleted.
   */
  public async sendNew(
    orgTenantId: string,
    input: {
      to: string[]
      cc?: string[]
      subject: string
      text: string
      attachments: Array<{ name: string; contentType: string; bytes: Buffer }>
      intakeId?: string
    },
  ): Promise<{ sentAt: string; mailbox: string }> {
    const problem = this.sendProblem(orgTenantId)
    if (problem) throw new StatusException(problem, problem.startsWith('Sign in') ? 409 : 400)
    const config = this.configOf() as MailIntakeConfig
    const token = await this.accessToken(config)
    const me = this.userPath(config, token.delegated)
    const recipients = (list: string[] = []) => list.map((address) => ({ emailAddress: { address } }))
    const draft = (await this.graphSend(config, `${GRAPH}/${me}/messages`, {
      subject: input.subject,
      body: { contentType: 'Text', content: input.text },
      toRecipients: recipients(input.to),
      ...(input.cc?.length ? { ccRecipients: recipients(input.cc) } : {}),
    })) as GraphMessage | undefined
    if (!draft?.id) throw new StatusException('Outlook did not prepare the email. Try again.', 502)
    const messageUrl = `${GRAPH}/${me}/messages/${encodeURIComponent(draft.id)}`
    try {
      for (const file of input.attachments) {
        if (file.bytes.length < SMALL_ATTACHMENT_BYTES) {
          await this.graphSend(config, `${messageUrl}/attachments`, {
            '@odata.type': '#microsoft.graph.fileAttachment',
            name: file.name,
            contentType: file.contentType,
            contentBytes: file.bytes.toString('base64'),
          })
          continue
        }
        const session = (await this.graphSend(config, `${messageUrl}/attachments/createUploadSession`, {
          AttachmentItem: { attachmentType: 'file', name: file.name, size: file.bytes.length, contentType: file.contentType },
        })) as { uploadUrl?: string } | undefined
        if (!session?.uploadUrl) throw new StatusException(`Outlook did not take ${file.name}. Try again.`, 502)
        const uploadUrl = assertUploadUrl(session.uploadUrl)
        for (let start = 0; start < file.bytes.length; start += UPLOAD_PIECE_BYTES) {
          const piece = file.bytes.subarray(start, Math.min(start + UPLOAD_PIECE_BYTES, file.bytes.length))
          // The upload address carries its own permission; Graph refuses a second one.
          const response = await this.http(uploadUrl, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/octet-stream',
              'Content-Length': String(piece.length),
              'Content-Range': `bytes ${start}-${start + piece.length - 1}/${file.bytes.length}`,
            },
            body: piece,
            signal: AbortSignal.timeout(120_000),
          })
          if (!response.ok) throw new StatusException(`Outlook did not take ${file.name} (${response.status}). Try again.`, 502)
        }
      }
      await this.graphSend(config, `${messageUrl}/send`)
    } catch (error) {
      await this.http(assertGraphUrl(messageUrl), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${(await this.accessToken(config)).value}` },
      }).catch(() => undefined)
      throw error
    }
    const sentAt = new Date().toISOString()
    if (input.intakeId) {
      jobIntakeRepository.addMailMessage(orgTenantId, input.intakeId, {
        internetMessageId: String(draft.internetMessageId || `sent:${draft.id}`),
        conversationId: draft.conversationId,
        direction: 'out',
        sender: config.mailbox.toLowerCase(),
        subject: input.subject,
        bodyText: input.text,
        receivedAt: sentAt,
        webLink: safeOutlookMessageUrl(draft.webLink),
      })
    }
    return { sentAt, mailbox: config.mailbox }
  }

  private async graphSend(config: MailIntakeConfig, url: string, body?: unknown): Promise<unknown> {
    const token = await this.accessToken(config)
    const response = await this.http(assertGraphUrl(url), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token.value}`,
        'Content-Type': 'application/json',
        Prefer: 'outlook.body-content-type="text", IdType="ImmutableId"',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (response.status === 403) throw new StatusException('The jobs mailbox may not send mail. Sign in to it again.', 403)
    if (!response.ok) throw new StatusException(`Outlook did not send the answer (${response.status}). Try again.`, 502)
    if (response.status === 202 || response.status === 204) return undefined
    return response.json().catch(() => undefined)
  }

  /** A signed-in mailbox is read as itself. App-only sign-in names the mailbox. */
  private userPath(config: MailIntakeConfig, delegated: boolean): string {
    return delegated ? 'me' : `users/${encodeURIComponent(config.mailbox)}`
  }

  private async graph(config: MailIntakeConfig, url: string, stateKey = config.mailbox): Promise<unknown> {
    const token = await this.accessToken(config)
    const response = await this.http(assertGraphUrl(url), {
      headers: {
        Authorization: `Bearer ${token.value}`,
        // Text body, and ids that stay the same when someone moves the email to another folder.
        Prefer: 'outlook.body-content-type="text", IdType="ImmutableId"',
      },
      signal: AbortSignal.timeout(30_000),
    })
    if (response.status === 410) {
      // The delta link expired: start again from the first-sync window; message ids stop repeats.
      this.saveState(config, { deltaLink: null }, stateKey)
      throw new Error('The mailbox position expired and was reset; the next read starts again.')
    }
    if (!response.ok) throw new Error(`Microsoft Graph answered ${response.status}`)
    return response.json()
  }

  /** The raw bytes of one Graph address, for a file Graph does not return as JSON. */
  private async graphBytes(config: MailIntakeConfig, url: string): Promise<Buffer | undefined> {
    const token = await this.accessToken(config)
    const response = await this.http(assertGraphUrl(url), {
      headers: { Authorization: `Bearer ${token.value}` },
      signal: AbortSignal.timeout(120_000),
    })
    if (!response.ok) return undefined
    return Buffer.from(await response.arrayBuffer())
  }

  private async accessToken(config: MailIntakeConfig): Promise<{ value: string; delegated: boolean }> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token
    const saved = this.signInRow(config)
    if (saved?.refreshToken) {
      if (saved.accessToken && saved.accessExpiresAt && Date.parse(saved.accessExpiresAt) > Date.now() + 60_000) {
        this.token = { value: saved.accessToken, expiresAt: Date.parse(saved.accessExpiresAt), delegated: true }
        return this.token
      }
      const fresh = await this.requestToken(config, {
        grant_type: 'refresh_token',
        refresh_token: saved.refreshToken,
        scope: MAILBOX_DELEGATED_SCOPES.join(' '),
      })
      this.rememberSignIn(config, fresh, saved.signedInUpn)
      return this.token!
    }
    const fresh = await this.requestToken(config, {
      grant_type: 'client_credentials',
      scope: 'https://graph.microsoft.com/.default',
    })
    this.token = { value: fresh.accessToken, expiresAt: Date.now() + fresh.expiresIn * 1000, delegated: false }
    return this.token
  }

  private async requestToken(
    config: MailIntakeConfig,
    fields: Record<string, string>,
  ): Promise<{ accessToken: string; refreshToken?: string; expiresIn: number }> {
    const response = await this.http(`https://login.microsoftonline.com/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        ...fields,
      }).toString(),
    })
    const body = (await response.json().catch(() => ({}))) as {
      access_token?: string
      refresh_token?: string
      expires_in?: number
      error_description?: string
    }
    if (!response.ok || !body.access_token) {
      const detail = String(body.error_description || '').replace(/\s+/g, ' ').trim().slice(0, 240)
      throw new Error(detail || `Microsoft sign-in for the jobs mailbox failed (${response.status})`)
    }
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token || undefined,
      expiresIn: Number(body.expires_in || 3600),
    }
  }

  private hasSignInColumns(): boolean {
    const columns = DatabaseManager.getDatabase().prepare(`PRAGMA table_info(mail_intake_state)`).all() as Array<{ name: string }>
    return columns.some((column) => column.name === 'refresh_token')
  }

  private signInRow(config: MailIntakeConfig) {
    if (!this.hasSignInColumns()) return undefined
    return DatabaseManager.getDatabase()
      .prepare(
        `SELECT refresh_token AS refreshToken, access_token AS accessToken,
                access_expires_at AS accessExpiresAt, signed_in_upn AS signedInUpn
           FROM mail_intake_state WHERE org_tenant_id = ? AND mailbox = ?`,
      )
      .get(config.orgTenantId, config.mailbox) as
      | { refreshToken?: string | null; accessToken?: string | null; accessExpiresAt?: string | null; signedInUpn?: string | null }
      | undefined
  }

  private rememberSignIn(
    config: MailIntakeConfig,
    token: { accessToken: string; refreshToken?: string; expiresIn: number },
    upn?: string | null,
  ): void {
    const db = DatabaseManager.getDatabase()
    db.prepare(
      `INSERT INTO mail_intake_state (org_tenant_id, mailbox) VALUES (?, ?)
       ON CONFLICT (org_tenant_id, mailbox) DO NOTHING`,
    ).run(config.orgTenantId, config.mailbox)
    const expires = new Date(Date.now() + Math.max(60, token.expiresIn - 60) * 1000).toISOString()
    db.prepare(
      `UPDATE mail_intake_state
          SET refresh_token = COALESCE(?, refresh_token),
              access_token = ?,
              access_expires_at = ?,
              signed_in_upn = COALESCE(?, signed_in_upn)
        WHERE org_tenant_id = ? AND mailbox = ?`,
    ).run(token.refreshToken || null, token.accessToken, expires, upn || null, config.orgTenantId, config.mailbox)
    this.token = { value: token.accessToken, expiresAt: Date.parse(expires), delegated: true }
  }

  private state(config: MailIntakeConfig, key = config.mailbox) {
    return DatabaseManager.getDatabase()
      .prepare(
        `SELECT delta_link AS deltaLink, last_polled_at AS lastPolledAt, last_error AS lastError,
                imported_count AS importedCount, repeat_count AS repeatCount
           FROM mail_intake_state WHERE org_tenant_id = ? AND mailbox = ?`,
      )
      .get(config.orgTenantId, key) as
      | { deltaLink?: string; lastPolledAt?: string; lastError?: string; importedCount: number; repeatCount: number }
      | undefined
  }

  private saveState(
    config: MailIntakeConfig,
    changes: { deltaLink?: string | null; error?: string | null; imported?: number; repeats?: number },
    key = config.mailbox,
  ): void {
    const db = DatabaseManager.getDatabase()
    db.prepare(
      `INSERT INTO mail_intake_state (org_tenant_id, mailbox) VALUES (?, ?)
       ON CONFLICT (org_tenant_id, mailbox) DO NOTHING`,
    ).run(config.orgTenantId, key)
    if (changes.deltaLink !== undefined) {
      db.prepare('UPDATE mail_intake_state SET delta_link = ? WHERE org_tenant_id = ? AND mailbox = ?').run(
        changes.deltaLink,
        config.orgTenantId,
        key,
      )
    }
    if (changes.error !== undefined) {
      db.prepare(
        `UPDATE mail_intake_state
            SET last_error = ?, last_polled_at = ?, imported_count = imported_count + ?, repeat_count = repeat_count + ?
          WHERE org_tenant_id = ? AND mailbox = ?`,
      ).run(
        changes.error,
        new Date().toISOString(),
        changes.imported || 0,
        changes.repeats || 0,
        config.orgTenantId,
        key,
      )
    }
  }
}

export const microsoftGraphMailIntakeService = new MicrosoftGraphMailIntakeService()
