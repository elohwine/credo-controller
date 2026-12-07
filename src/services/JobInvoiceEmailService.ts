import { DatabaseManager } from '../persistence/DatabaseManager'
import { getTenantById } from '../persistence/TenantRepository'
import { workflowRunRepository } from '../persistence/WorkflowRunRepository'
import { jobClientInvoiceOf } from '../config/jobClientInvoice'
import {
  INVOICE_EMAIL_MAX_BYTES,
  INVOICE_EMAIL_MAX_FILES,
  INVOICE_EMAIL_MAX_RECIPIENTS,
  invoiceEmailAddresses,
  invoiceEmailsOf,
  type InvoiceEmailDraft,
  type InvoiceEmailInput,
  type InvoiceEmailRecord,
} from '../config/jobInvoiceEmail'
import { StatusException } from '../errors'
import { microsoftGraphMailIntakeService } from './integrations/MicrosoftGraphMailIntakeService'
import { jobAuditLogService } from './JobAuditLogService'

type MailSender = Pick<typeof microsoftGraphMailIntakeService, 'sendNew' | 'sendProblem' | 'mailboxFor'>

const FILE_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  zip: 'application/zip',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  csv: 'text/csv',
}

const cleanLine = (value: unknown, max: number) =>
  String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, max)

/**
 * The invoicing email the office sends from a job: the client invoice, the purchase order and the
 * evidence pack, from the Microsoft 365 jobs mailbox. The files are put together on the device that
 * already shows the job (the same evidence pack as the download); this checks them and sends them.
 */
export class JobInvoiceEmailService {
  private readonly sending = new Set<string>()

  public constructor(private readonly mail: MailSender = microsoftGraphMailIntakeService) {}

  private openRun(orgTenantId: string, runId: string) {
    const run = workflowRunRepository.findRunById(runId)
    if (!run || run.tenantId !== orgTenantId) throw new StatusException('Job not found', 404)
    const state = (run.output && typeof run.output === 'object' ? { ...run.output } : {}) as Record<string, any>
    const input = (state.workflowInput || run.input || {}) as Record<string, any>
    return { run, state, input }
  }

  /** What the sheet opens with: who it goes to, the subject and the message, and what was sent before. */
  public draft(orgTenantId: string, runId: string): InvoiceEmailDraft {
    const { state, input } = this.openRun(orgTenantId, runId)
    const invoice = jobClientInvoiceOf(state)
    const reference = cleanLine(input.poNumber ? `PO ${input.poNumber}` : input.reference || runId, 80)
    const place = cleanLine(input.location || input.clientName, 160)
    const work = cleanLine(input.description, 160)
    const orgName = getTenantById(orgTenantId)?.label || ''
    const problem = this.mail.sendProblem(orgTenantId)
    const sender = invoiceEmailAddresses(String(input.sourceSender || '').match(/[^\s<>]+@[^\s<>]+/)?.[0] || '')
    const lines = [
      'Hello,',
      '',
      `Please find attached ${invoice ? `invoice ${invoice.number}` : 'our invoice'} for ${reference}${work ? `: ${work}` : ''}${place ? ` at ${place}` : ''}.`,
      'The evidence pack has the photos, the job documents and the original purchase order.',
      '',
      'Kind regards,',
      ...(orgName ? [orgName] : []),
    ]
    return {
      ready: !problem,
      ...(problem ? { problem } : {}),
      ...(this.mail.mailboxFor(orgTenantId) ? { mailbox: this.mail.mailboxFor(orgTenantId) } : {}),
      to: sender.addresses,
      subject: `${invoice ? `Invoice ${invoice.number}` : 'Invoice'} for ${reference}${orgName ? ` from ${orgName}` : ''}`.slice(0, 200),
      text: lines.join('\n'),
      sent: invoiceEmailsOf(state),
    }
  }

  /**
   * Send it. The same request id sends once: a second tap, or a retry after a slow answer, returns
   * the email already sent. The job keeps a record of who sent what to whom, and History says so.
   */
  public async send(
    orgTenantId: string,
    runId: string,
    body: InvoiceEmailInput,
    by: string,
  ): Promise<InvoiceEmailRecord & { alreadySent?: boolean }> {
    const requestId = cleanLine(body?.requestId, 80)
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(requestId)) throw new StatusException('Open the email again and send it.', 400)
    const { state, input } = this.openRun(orgTenantId, runId)
    const earlier = invoiceEmailsOf(state).find((item) => item.requestId === requestId)
    if (earlier) return { ...earlier, alreadySent: true }

    const to = invoiceEmailAddresses(body?.to)
    const cc = invoiceEmailAddresses(body?.cc)
    if (to.invalid.length || cc.invalid.length) {
      throw new StatusException(`Check this address: ${[...to.invalid, ...cc.invalid][0]}`, 400)
    }
    if (to.addresses.length === 0) throw new StatusException('Add who the invoice goes to.', 400)
    if (to.addresses.length + cc.addresses.length > INVOICE_EMAIL_MAX_RECIPIENTS) {
      throw new StatusException(`Send to at most ${INVOICE_EMAIL_MAX_RECIPIENTS} addresses.`, 400)
    }
    const subject = cleanLine(body?.subject, 200)
    if (!subject) throw new StatusException('Add a subject.', 400)
    const text = String(body?.text || '').trim()
    if (!text) throw new StatusException('Write the message.', 400)
    if (text.length > 8000) throw new StatusException('The message is too long. Keep it under 8,000 characters.', 400)

    const files = Array.isArray(body?.files) ? body.files : []
    if (files.length === 0) throw new StatusException('There are no files to send.', 400)
    if (files.length > INVOICE_EMAIL_MAX_FILES) throw new StatusException(`Send at most ${INVOICE_EMAIL_MAX_FILES} files.`, 400)
    const attachments = files.map((file, index) => {
      const match = /^data:([^;,]+)?(?:;[^;,]+)*;base64,([A-Za-z0-9+/=\s]+)$/.exec(String(file?.dataUrl || ''))
      if (!match) throw new StatusException(`A file could not be read (${cleanLine(file?.name || file?.fileName, 80) || index + 1}).`, 400)
      const bytes = Buffer.from(match[2].replace(/\s/g, ''), 'base64')
      if (bytes.length === 0) throw new StatusException(`${cleanLine(file?.name || file?.fileName, 80) || 'A file'} is empty.`, 400)
      const name = cleanLine(file?.name || file?.fileName, 160).replace(/[\\/:*?"<>|]+/g, '-') || `file-${index + 1}`
      const extension = name.split('.').pop()?.toLowerCase() || ''
      const contentType = FILE_TYPES[extension] || cleanLine(match[1], 100) || 'application/octet-stream'
      return { name, contentType, bytes }
    })
    const total = attachments.reduce((sum, file) => sum + file.bytes.length, 0)
    if (total > INVOICE_EMAIL_MAX_BYTES) {
      throw new StatusException(
        `The files come to ${Math.ceil(total / (1024 * 1024))} MB; an email takes at most ${INVOICE_EMAIL_MAX_BYTES / (1024 * 1024)} MB. Leave the evidence pack out and send it as a download link instead.`,
        413,
      )
    }

    const lock = `${runId}:${requestId}`
    if (this.sending.has(lock)) throw new StatusException('This email is already being sent.', 409)
    this.sending.add(lock)
    try {
      const sent = await this.mail.sendNew(orgTenantId, {
        to: to.addresses,
        cc: cc.addresses,
        subject,
        text,
        attachments,
        ...(input.jobIntakeId ? { intakeId: String(input.jobIntakeId) } : {}),
      })
      const record: InvoiceEmailRecord = {
        requestId,
        at: sent.sentAt,
        by,
        to: to.addresses,
        ...(cc.addresses.length ? { cc: cc.addresses } : {}),
        subject,
        files: attachments.map((file) => ({ name: file.name, sizeBytes: file.bytes.length })),
        mailbox: sent.mailbox,
      }
      // Read the job again: it may have moved on while the files were going up.
      const latest = this.openRun(orgTenantId, runId).state
      latest.invoiceEmails = [...invoiceEmailsOf(latest), record]
      DatabaseManager.getDatabase()
        .prepare(`UPDATE workflow_runs SET output = ? WHERE id = ?`)
        .run(JSON.stringify(latest), runId)
      jobAuditLogService.recordAction(
        orgTenantId,
        runId,
        'invoice_emailed',
        by,
        `To ${to.addresses.join(', ')} · ${attachments.length} file${attachments.length === 1 ? '' : 's'}`,
      )
      return record
    } finally {
      this.sending.delete(lock)
    }
  }
}

export const jobInvoiceEmailService = new JobInvoiceEmailService()
