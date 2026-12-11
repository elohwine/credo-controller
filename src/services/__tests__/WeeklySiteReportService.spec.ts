import 'reflect-metadata'

import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { localClock, mondayOfDate, siteReportDue, siteReportText, WeeklySiteReportService } from '../WeeklySiteReportService'

const ORG = 'org-sgk'
const migration = (file: string) => readFileSync(join(process.cwd(), 'migrations', file), 'utf-8')

describe('Friday site report', () => {
  it('is due from Friday 14:00 local, with the weekend as catch-up', () => {
    // 2026-11-27 is a Friday. In November UK time is UTC.
    expect(siteReportDue(localClock(new Date('2026-11-27T13:59:00Z'), 'Europe/London'))).toBe(false)
    expect(siteReportDue(localClock(new Date('2026-11-27T14:00:00Z'), 'Europe/London'))).toBe(true)
    expect(siteReportDue(localClock(new Date('2026-11-28T09:00:00Z'), 'Europe/London'))).toBe(true)
    expect(siteReportDue(localClock(new Date('2026-11-30T15:00:00Z'), 'Europe/London'))).toBe(false)
    // In summer 14:00 UK is 13:00 UTC.
    expect(siteReportDue(localClock(new Date('2026-07-10T12:59:00Z'), 'Europe/London'))).toBe(false)
    expect(siteReportDue(localClock(new Date('2026-07-10T13:00:00Z'), 'Europe/London'))).toBe(true)
    expect(mondayOfDate('2026-11-27')).toBe('2026-11-23')
    expect(mondayOfDate('2026-11-29')).toBe('2026-11-23')
  })

  it('writes the report by site, furthest behind first', () => {
    const text = siteReportText(
      {
        firstTimeFix: { fixed: 8, returnVisits: 2, percent: 80 },
        byStore: [
          { storeNumber: '12', name: 'Lidl Leeds', open: 0, completed: 4, total: 4, completedPercent: 100 },
          { storeNumber: '7', open: 3, completed: 1, total: 4, completedPercent: 25, failed: 1 },
        ],
      } as any,
      '2026-11-23',
      '2026-11-27',
    )!
    expect(text.title).toBe('Weekly site report: 63% of jobs done')
    expect(text.card).toContain('5 of 8')
    expect(text.card).toContain('store 7 25%')
    const lines = text.email.text.split('\n')
    expect(lines.findIndex((line) => line.includes('Store 7'))).toBeLessThan(lines.findIndex((line) => line.includes('Store 12 (Lidl Leeds)')))
    expect(text.email.text).toContain('1 failed visit')
    expect(text.email.text).toContain('Fixed on the first visit: 80%.')
  })

  describe('sending', () => {
    let db: Database.Database
    const restores: Array<{ mockRestore: () => void }> = []

    beforeEach(() => {
      db = new Database(':memory:')
      db.exec(`
        CREATE TABLE ssi_users (id TEXT, tenant_id TEXT, phone_hash TEXT, email_hash TEXT);
        CREATE TABLE org_memberships (org_tenant_id TEXT, user_id TEXT, role TEXT, status TEXT);
        CREATE TABLE org_contacts (
          id TEXT PRIMARY KEY, org_tenant_id TEXT NOT NULL, name TEXT NOT NULL, phone TEXT, email TEXT, did TEXT,
          notes TEXT, created_at TEXT, updated_at TEXT, wallet_tenant_id TEXT, linked_at TEXT, link_token TEXT,
          link_token_expires_at TEXT, contact_scope TEXT
        );
        CREATE TABLE workflows (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT, category TEXT);
        CREATE TABLE workflow_runs (
          id TEXT PRIMARY KEY, workflow_id TEXT, tenant_id TEXT, status TEXT, input TEXT, output TEXT, created_at TEXT, completed_at TEXT
        );
        CREATE TABLE workflow_steps (id TEXT PRIMARY KEY, run_id TEXT, started_at TEXT, completed_at TEXT, created_at TEXT);
        CREATE TABLE payment_links (
          id TEXT PRIMARY KEY, merchant_id TEXT, description TEXT, amount REAL, currency TEXT, invoice_ref TEXT,
          status TEXT, metadata TEXT, created_at TEXT, shortlink_url TEXT
        );
        CREATE TABLE organizations (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT);
        CREATE TABLE wallet_pending_offers (
          id TEXT PRIMARY KEY, tenant_id TEXT, issuer_tenant_id TEXT, source_type TEXT, source_id TEXT,
          credential_type TEXT, offer_uri TEXT, title TEXT, body TEXT, metadata TEXT, workflow_run_id TEXT,
          created_at TEXT, resolved_at TEXT
        );
      `)
      for (const file of [
        '009_create_payroll.sql',
        '129_job_intake.sql',
        '180_po_qr_code.sql',
        '184_intake_files_in_store.sql',
        '152_stores_staff_vans_mail_intake.sql',
        '153_employee_staff_link.sql',
        '155_job_mail_checks_rates_links.sql',
        '154_job_attention_log.sql',
        '156_job_history_imports.sql',
        '157_old_system_import_details.sql',
        '158_job_history_runs.sql',
        '159_job_dashboard_settings.sql',
      ])
        db.exec(migration(file))
      db.prepare(`INSERT INTO organizations (id, tenant_id, name) VALUES ('o1', ?, 'SGK')`).run(ORG)
      db.prepare(
        `INSERT INTO workflows (id, tenant_id, name, category) VALUES ('tpl-fept-field-execution-org', ?, 'Field job', 'field_execution_fept')`,
      ).run(ORG)
      for (const [userId, wallet, role] of [
        ['u-owner', 'wallet-owner', 'owner'],
        ['u-worker', 'wallet-worker', 'field_worker'],
      ]) {
        db.prepare(`INSERT INTO ssi_users (id, tenant_id) VALUES (?, ?)`).run(userId, wallet)
        db.prepare(`INSERT INTO org_memberships (org_tenant_id, user_id, role, status) VALUES (?, ?, ?, 'active')`).run(ORG, userId, role)
      }
      db.prepare(
        `INSERT INTO org_contacts (id, org_tenant_id, name, email) VALUES (?, ?, 'Owner', 'owner@sgk.co.uk')`,
      ).run(`${ORG}:owner:u-owner`, ORG)
      const job = (id: string, store: string, status: string) =>
        db
          .prepare(
            `INSERT INTO workflow_runs (id, workflow_id, tenant_id, status, input, output, created_at, completed_at) VALUES (?, 'tpl-fept-field-execution-org', ?, ?, ?, '{}', '2026-11-24T09:00:00Z', ?)`,
          )
          .run(
            id,
            ORG,
            status,
            JSON.stringify({ storeNumber: store, poNumber: `PO-${id}`, description: 'Fit sign', scheduledDate: '2026-11-25' }),
            status === 'completed' ? '2026-11-26T10:00:00Z' : null,
          )
      job('a1', '12', 'completed')
      job('a2', '12', 'completed')
      job('a3', '7', 'running')
      restores.push(jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db))
    })

    afterEach(() => {
      while (restores.length) restores.pop()!.mockRestore()
      db.close()
    })

    const mail = (problem?: string) => ({
      mailboxFor: jest.fn(() => 'jobs@sgk.co.uk'),
      sendProblem: jest.fn(() => problem),
      sendNew: jest.fn(async () => ({ sentAt: new Date().toISOString(), mailbox: 'jobs@sgk.co.uk' })),
    })
    const FRIDAY = new Date('2026-11-27T14:30:00Z')

    it('emails the owner and leaves an inbox card, once for the week', async () => {
      const sender = mail()
      const service = new WeeklySiteReportService(sender as any)
      const first = await service.reportOrganisation(ORG, FRIDAY)
      expect(first).toEqual({ card: true, email: true })
      expect(sender.sendNew).toHaveBeenCalledTimes(1)
      const sent = (sender.sendNew.mock.calls[0] as any[])[1]
      expect(sent.to).toEqual(['owner@sgk.co.uk'])
      expect(sent.text).toContain('Store 7')
      const cards = db.prepare(`SELECT title, tenant_id AS wallet FROM wallet_pending_offers`).all() as any[]
      expect(cards).toHaveLength(1)
      expect(cards[0].wallet).toBe('wallet-owner')
      expect(cards[0].title).toMatch(/^Weekly site report: \d+% of jobs done$/)

      const again = await service.reportOrganisation(ORG, new Date('2026-11-28T10:00:00Z'))
      expect(again).toEqual({ card: false, email: false })
      expect(sender.sendNew).toHaveBeenCalledTimes(1)
    })

    it('sends nothing before Friday 14:00', async () => {
      const sender = mail()
      const result = await new WeeklySiteReportService(sender as any).reportOrganisation(ORG, new Date('2026-11-27T12:00:00Z'))
      expect(result).toEqual({ card: false, email: false })
      expect(sender.sendNew).not.toHaveBeenCalled()
    })

    it('keeps the card when the mailbox is not signed in, and tries the email again once it is', async () => {
      const closed = mail('Sign in to the jobs mailbox first.')
      expect(await new WeeklySiteReportService(closed as any).reportOrganisation(ORG, FRIDAY)).toEqual({ card: true, email: false })
      expect(closed.sendNew).not.toHaveBeenCalled()

      const open = mail()
      expect(await new WeeklySiteReportService(open as any).reportOrganisation(ORG, new Date('2026-11-27T16:00:00Z'))).toEqual({
        card: false,
        email: true,
      })
    })

    it('tries a failed email again on the next check', async () => {
      const sender = mail()
      sender.sendNew.mockRejectedValueOnce(new Error('Graph is down') as never)
      const service = new WeeklySiteReportService(sender as any)
      expect((await service.reportOrganisation(ORG, FRIDAY)).email).toBe(false)
      expect((await service.reportOrganisation(ORG, new Date('2026-11-27T15:30:00Z'))).email).toBe(true)
      expect(sender.sendNew).toHaveBeenCalledTimes(2)
    })
  })
})
