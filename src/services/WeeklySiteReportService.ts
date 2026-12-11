/**
 * The Friday site report: how much of the week's work is finished at each site.
 *
 * From Friday 14:00 (the organisation's local time, taken from the jobs mailbox address; UK time when
 * there is no mailbox) one report goes out per organisation per week:
 *   - an email from the jobs mailbox to the owners and admins (when the mailbox is signed in), and
 *   - an inbox card to the same people, which is also the record when the mail cannot be sent.
 * A server that was down on Friday catches up on Saturday or Sunday. `job_attention_log` (the table the
 * stuck-job alerts already use) remembers what was sent, so a week is never reported twice and a failed
 * email is tried again on the next hourly check.
 *
 * The figures are `JobRegisterService.report` for Monday to today: nothing is counted a second time here.
 */

import { getContactById } from '../persistence/ContactRepository'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { rootLogger } from '../utils/pinoLogger'
import { jobAttentionService, weekKey, type Recipient } from './JobAttentionService'
import { jobRegisterService, type JobReport } from './JobRegisterService'
import { mailboxClock } from './integrations/mailClock'
import { microsoftGraphMailIntakeService } from './integrations/MicrosoftGraphMailIntakeService'

const logger = rootLogger.child({ module: 'WeeklySiteReportService' })

export const SITE_REPORT = {
  /** Friday: 5 (0 is Sunday). */
  day: 5,
  hour: 14,
} as const

const DEFAULT_ZONE = 'Europe/London'
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

type MailSender = Pick<typeof microsoftGraphMailIntakeService, 'sendNew' | 'sendProblem' | 'mailboxFor'>

/** The date, weekday and hour on a clock in `timeZone`. */
export function localClock(now: Date, timeZone: string): { date: string; weekday: number; hour: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  ) as Record<string, string>
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: WEEKDAYS.indexOf(parts.weekday),
    hour: Number(parts.hour) % 24,
  }
}

/** The Monday of the week a local date falls in, as YYYY-MM-DD. */
export function mondayOfDate(date: string): string {
  const day = new Date(`${date}T12:00:00Z`)
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7))
  return day.toISOString().slice(0, 10)
}

/** Whether the Friday report is due on this clock: Friday from 14:00, then the weekend as catch-up. */
export function siteReportDue(clock: { weekday: number; hour: number }): boolean {
  if (clock.weekday === SITE_REPORT.day) return clock.hour >= SITE_REPORT.hour
  return clock.weekday === 6 || clock.weekday === 0
}

export interface SiteReportText {
  title: string
  card: string
  email: { subject: string; text: string }
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`
const dayWords = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

/** The words of the report, from the week's figures. Undefined when the week had no jobs at a site. */
export function siteReportText(report: JobReport, monday: string, today: string): SiteReportText | undefined {
  const sites = report.byStore.filter((site) => site.total > 0)
  if (sites.length === 0) return undefined
  const total = sites.reduce((sum, site) => sum + site.total, 0)
  const done = sites.reduce((sum, site) => sum + site.completed, 0)
  const open = sites.reduce((sum, site) => sum + site.open, 0)
  const percent = total ? Math.round((done / total) * 100) : 0
  const name = (site: JobReport['byStore'][number]) => `Store ${site.storeNumber}${site.name ? ` (${site.name})` : ''}`
  const line = (site: JobReport['byStore'][number]) =>
    `${name(site)}: ${site.completedPercent ?? 0}% done (${site.completed} of ${site.total})` +
    `${site.open ? `, ${site.open} still open` : ''}${site.failed ? `, ${plural(site.failed, 'failed visit')}` : ''}`

  const byPercent = [...sites].sort(
    (a, b) => (a.completedPercent ?? 0) - (b.completedPercent ?? 0) || b.open - a.open || a.storeNumber.localeCompare(b.storeNumber),
  )
  const behind = byPercent.filter((site) => site.open > 0)
  const first = report.firstTimeFix.percent
  const headline = `${percent}% of this week's jobs are done: ${done} of ${total} across ${plural(sites.length, 'site')}.`
  const cardLines = [
    headline,
    behind.length
      ? `Furthest behind: ${behind
          .slice(0, 4)
          .map((site) => `store ${site.storeNumber} ${site.completedPercent ?? 0}%`)
          .join(', ')}.`
      : 'Every site is finished.',
    'The full list by site is in your email and under Reports.',
  ]
  const emailLines = [
    `Weekly site report, ${dayWords(monday)} to ${dayWords(today)}`,
    '',
    headline,
    open ? `${plural(open, 'job')} still open.` : 'Nothing is left open.',
    first !== undefined ? `Fixed on the first visit: ${first}%.` : '',
    '',
    'By site, furthest behind first:',
    ...byPercent.map((site) => `- ${line(site)}`),
    '',
    'Sent from Credentis every Friday afternoon.',
  ].filter((entry, index, all) => entry !== '' || all[index - 1] !== '')
  return {
    title: `Weekly site report: ${percent}% of jobs done`,
    card: cardLines.join(' '),
    email: { subject: `Weekly site report, week of ${dayWords(monday)}: ${percent}% done`, text: emailLines.join('\n') },
  }
}

export class WeeklySiteReportService {
  public constructor(private readonly mail: MailSender = microsoftGraphMailIntakeService) {}

  private get db() {
    return DatabaseManager.getDatabase()
  }

  /** Every organisation with jobs. Run hourly; does nothing outside the Friday window. */
  public async sweep(now = new Date()): Promise<{ organisations: number; reported: number }> {
    const rows = this.db
      .prepare(`SELECT DISTINCT tenant_id AS tenantId FROM workflow_runs UNION SELECT DISTINCT tenant_id FROM job_intakes`)
      .all() as Array<{ tenantId: string }>
    const totals = { organisations: 0, reported: 0 }
    for (const row of rows) {
      try {
        totals.organisations += 1
        const result = await this.reportOrganisation(row.tenantId, now)
        if (result.card || result.email) totals.reported += 1
      } catch (error: any) {
        logger.warn({ orgTenantId: row.tenantId, error: error?.message }, 'Weekly site report failed for an organisation')
      }
    }
    return totals
  }

  public async reportOrganisation(orgTenantId: string, now = new Date()): Promise<{ card: boolean; email: boolean }> {
    const result = { card: false, email: false }
    const mailbox = this.mail.mailboxFor(orgTenantId)
    const clock = localClock(now, mailbox ? mailboxClock(mailbox).timeZone : DEFAULT_ZONE)
    if (!siteReportDue(clock)) return result

    const managers = jobAttentionService.managers(orgTenantId)
    if (managers.length === 0) return result
    const monday = mondayOfDate(clock.date)
    const text = siteReportText(
      jobRegisterService.report(orgTenantId, { from: monday, to: clock.date }, { siteLimit: 500 }),
      monday,
      clock.date,
    )
    if (!text) return result

    const week = weekKey(new Date(`${monday}T12:00:00Z`))
    const remember = (kind: string) =>
      this.db
        .prepare(
          `INSERT OR IGNORE INTO job_attention_log (org_tenant_id, scope, subject, kind, notified_at) VALUES (?, 'week', ?, ?, ?)`,
        )
        .run(orgTenantId, week, kind, now.toISOString()).changes > 0

    if (remember('site_report')) {
      const sent = jobAttentionService.send(orgTenantId, managers, {
        sourceId: `org:${orgTenantId}:site-report:${week}`,
        title: text.title,
        body: text.card,
        metadata: { outcome: 'site_report', week },
      })
      result.card = sent > 0
    }

    if (!this.mail.sendProblem(orgTenantId)) {
      const to = this.emailsOf(orgTenantId, managers)
      if (to.length > 0 && remember('site_report_email')) {
        try {
          await this.mail.sendNew(orgTenantId, { to, subject: text.email.subject, text: text.email.text, attachments: [] })
          result.email = true
        } catch (error: any) {
          // Not sent: forget it so the next hourly check tries again.
          this.db
            .prepare(`DELETE FROM job_attention_log WHERE org_tenant_id = ? AND scope = 'week' AND subject = ? AND kind = 'site_report_email'`)
            .run(orgTenantId, week)
          logger.warn({ orgTenantId, error: error?.message }, 'Weekly site report email was not sent')
        }
      }
    }
    return result
  }

  /** The email addresses saved for these people: their People record first, then the team contact. */
  private emailsOf(orgTenantId: string, people: Recipient[]): string[] {
    const found = new Set<string>()
    for (const person of people) {
      let email: string | undefined
      try {
        email = (
          this.db
            .prepare(`SELECT email FROM employees WHERE tenant_id = ? AND user_id = ? AND status != 'terminated' LIMIT 1`)
            .get(orgTenantId, person.userId) as { email?: string | null } | undefined
        )?.email?.trim()
      } catch {
        // People & payroll is not set up here.
      }
      email =
        email ||
        getContactById(`${orgTenantId}:member:${person.userId}`, orgTenantId)?.email?.trim() ||
        getContactById(`${orgTenantId}:owner:${person.userId}`, orgTenantId)?.email?.trim() ||
        undefined
      if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) found.add(email.toLowerCase())
    }
    return [...found]
  }
}

export const weeklySiteReportService = new WeeklySiteReportService()
