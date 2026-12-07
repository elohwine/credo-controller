import 'reflect-metadata'

import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals'

import { DatabaseManager } from '../src/persistence/DatabaseManager'
import { workflowRunRepository } from '../src/persistence/WorkflowRunRepository'
import { initTenantStore, upsertTenant } from '../src/persistence/TenantRepository'
import { JobInvoiceEmailService } from '../src/services/JobInvoiceEmailService'
import { jobAuditLogService } from '../src/services/JobAuditLogService'
import { invoiceEmailAddresses } from '../src/config/jobInvoiceEmail'

const ORG = 'org-invoice'
const RUN = 'run-invoice'
const pdf = `data:application/pdf;base64,${Buffer.from('%PDF-1.4 invoice').toString('base64')}`
const zip = `data:application/zip;base64,${Buffer.from('PK zip').toString('base64')}`

describe('invoicing email from a job', () => {
  let db: Database.Database
  const restores: Array<{ mockRestore: () => void }> = []
  const sent: any[] = []
  const mail = {
    sendProblem: jest.fn<(org: string) => string | undefined>(() => undefined),
    mailboxFor: jest.fn<(org: string) => string | undefined>(() => 'jobs@example.co.uk'),
    sendNew: jest.fn(async (_org: string, input: any) => {
      sent.push(input)
      return { sentAt: '2026-12-07T12:00:00.000Z', mailbox: 'jobs@example.co.uk' }
    }),
  }
  const service = new JobInvoiceEmailService(mail as any)

  const run = () => JSON.parse((db.prepare(`SELECT output FROM workflow_runs WHERE id = ?`).get(RUN) as any).output)

  beforeEach(() => {
    sent.length = 0
    mail.sendNew.mockClear()
    db = new Database(':memory:')
    db.exec(`CREATE TABLE workflow_runs (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT, input TEXT, output TEXT)`)
    const input = {
      poNumber: '31336455',
      description: 'Replace the canopy lights',
      location: 'Lidl Peterborough',
      sourceSender: 'Lidl Facilities <facilities@lidl.example>',
      jobIntakeId: 'intake-1',
    }
    const output = {
      workflowInput: input,
      clientInvoice: { source: 'manual', provider: 'xero', number: 'INV-0042', attachmentId: 'att-1', recordedBy: 'u', recordedAt: 'x' },
    }
    db.prepare(`INSERT INTO workflow_runs VALUES (?, ?, 'paused', ?, ?)`).run(RUN, ORG, JSON.stringify(input), JSON.stringify(output))
    restores.push(jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db as any))
    restores.push(
      jest.spyOn(workflowRunRepository, 'findRunById').mockImplementation((id: string) => {
        const row = db.prepare(`SELECT * FROM workflow_runs WHERE id = ?`).get(id) as any
        return row
          ? ({ id: row.id, tenantId: row.tenant_id, status: row.status, input: JSON.parse(row.input), output: JSON.parse(row.output) } as any)
          : undefined
      }),
    )
    initTenantStore(':memory:')
    upsertTenant({
      id: ORG,
      label: 'Invoice Check Ltd',
      status: 'active',
      createdAt: '2026-12-01T00:00:00Z',
      issuerDid: 'did:web:issuer.example',
      issuerKid: 'did:web:issuer.example#key',
      verifierDid: 'did:web:verifier.example',
      verifierKid: 'did:web:verifier.example#key',
      askarProfile: ORG,
      metadata: {},
      tenantType: 'ORG',
    } as any)
    restores.push(jest.spyOn(jobAuditLogService, 'recordAction').mockImplementation(() => undefined))
  })

  afterEach(() => {
    while (restores.length) restores.pop()!.mockRestore()
    db.close()
  })

  test('opens addressed to whoever sent the job, naming the invoice and the PO', () => {
    const draft = service.draft(ORG, RUN)
    expect(draft).toMatchObject({ ready: true, mailbox: 'jobs@example.co.uk', to: ['facilities@lidl.example'], sent: [] })
    expect(draft.subject).toBe('Invoice INV-0042 for PO 31336455 from Invoice Check Ltd')
    expect(draft.text).toContain('invoice INV-0042 for PO 31336455: Replace the canopy lights at Lidl Peterborough')
  })

  test('says why it cannot send when the jobs mailbox is not signed in', () => {
    mail.sendProblem.mockReturnValueOnce('Sign in to the jobs mailbox first.')
    expect(service.draft(ORG, RUN)).toMatchObject({ ready: false, problem: 'Sign in to the jobs mailbox first.' })
  })

  test('sends once per request, keeps the record on the job and in History, and keeps it on the job email thread', async () => {
    const body = {
      requestId: 'inv-abc12345',
      to: ['facilities@lidl.example'],
      cc: ['accounts@example.co.uk'],
      subject: 'Invoice INV-0042',
      text: 'Hello',
      files: [
        { name: 'INV-0042.pdf', dataUrl: pdf },
        { name: 'PO-31336455-evidence.zip', dataUrl: zip },
      ],
    }
    const record = await service.send(ORG, RUN, body, 'user-office')
    expect(record).toMatchObject({ to: ['facilities@lidl.example'], cc: ['accounts@example.co.uk'], by: 'user-office' })
    expect(sent[0]).toMatchObject({ intakeId: 'intake-1', subject: 'Invoice INV-0042' })
    expect(sent[0].attachments.map((file: any) => [file.name, file.contentType])).toEqual([
      ['INV-0042.pdf', 'application/pdf'],
      ['PO-31336455-evidence.zip', 'application/zip'],
    ])
    expect(run().invoiceEmails).toHaveLength(1)
    expect(jobAuditLogService.recordAction).toHaveBeenCalledWith(ORG, RUN, 'invoice_emailed', 'user-office', expect.stringContaining('facilities@lidl.example'))

    const again = await service.send(ORG, RUN, body, 'user-office')
    expect(again.alreadySent).toBe(true)
    expect(mail.sendNew).toHaveBeenCalledTimes(1)
    expect(run().invoiceEmails).toHaveLength(1)
  })

  test('refuses a wrong address, no recipient, no files and a message over the size limit', async () => {
    const base = { requestId: 'inv-xyz98765', subject: 'Invoice', text: 'Hello', files: [{ name: 'a.pdf', dataUrl: pdf }] }
    await expect(service.send(ORG, RUN, { ...base, to: ['not an address'] }, 'u')).rejects.toThrow('Check this address')
    await expect(service.send(ORG, RUN, { ...base, to: [] }, 'u')).rejects.toThrow('Add who the invoice goes to.')
    await expect(service.send(ORG, RUN, { ...base, to: ['a@b.co'], files: [] }, 'u')).rejects.toThrow('There are no files to send.')
    const big = `data:application/zip;base64,${Buffer.alloc(26 * 1024 * 1024).toString('base64')}`
    await expect(service.send(ORG, RUN, { ...base, to: ['a@b.co'], files: [{ name: 'pack.zip', dataUrl: big }] }, 'u')).rejects.toThrow(
      'an email takes at most 25 MB',
    )
    expect(mail.sendNew).not.toHaveBeenCalled()
  })

  test('reads the addresses someone typed with commas, semicolons or spaces, once each', () => {
    expect(invoiceEmailAddresses('a@b.co; A@B.co, <c@d.co>  bad')).toEqual({ addresses: ['a@b.co', 'c@d.co'], invalid: ['bad'] })
  })
})
