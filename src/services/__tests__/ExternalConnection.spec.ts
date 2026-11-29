import 'reflect-metadata'
import { createHmac } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'

import Database from 'better-sqlite3'
import { jest } from '@jest/globals'

import { setConnectedHttp, type ConnectedHttp } from '../../integrations/connected/http'
import { mapSenseAbsence, mapSenseEmployee } from '../../integrations/connected/senseHrApi'
import { mapXeroInvoice, verifyXeroSignature } from '../../integrations/connected/xeroApi'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { accountsImportService } from '../AccountsImportService'
import { hrImportService } from '../HrImportService'
import { ExternalConnectionService } from '../connected/ExternalConnectionService'

const ORG = 'org-sgk'
const EMPLOYEES = 'https://api.automate.sensewp.com/package/http/endpoint/employee-core-1'
const ABSENCES = 'https://api.automate.sensewp.com/package/http/endpoint/calendar-events'

function memoryDb() {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE org_external_connections (
      org_tenant_id TEXT NOT NULL, provider TEXT NOT NULL, external_org_id TEXT, external_org_name TEXT,
      refresh_token TEXT, access_token TEXT, access_expires_at TEXT, api_key TEXT, employees_url TEXT,
      absences_url TEXT, status TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (org_tenant_id, provider)
    );
    CREATE TABLE org_external_oauth_states (
      state TEXT PRIMARY KEY, org_tenant_id TEXT NOT NULL, provider TEXT NOT NULL, expires_at TEXT NOT NULL
    );
  `)
  db.exec(readFileSync(join(process.cwd(), 'migrations/174_connected_sending.sql'), 'utf8'))
  return db
}

describe('live Xero and SenseHR links', () => {
  const responses = new Map<string, { status: number; body: unknown }>()
  let service: ExternalConnectionService

  beforeEach(() => {
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(memoryDb() as any)
    service = new ExternalConnectionService()
    responses.clear()
    const http: ConnectedHttp = async (url) => {
      const hit = [...responses.entries()].find(([key]) => url.startsWith(key))
      if (!hit) return { status: 500, body: { missing: url } }
      return hit[1]
    }
    setConnectedHttp(http)
    process.env.XERO_CLIENT_ID = 'xero-client'
    process.env.XERO_CLIENT_SECRET = 'xero-secret'
    process.env.XERO_REDIRECT_URI = 'http://localhost:3000/api/connections/xero/callback'
  })

  afterEach(() => {
    setConnectedHttp(null)
    jest.restoreAllMocks()
    delete process.env.XERO_CLIENT_ID
    delete process.env.XERO_CLIENT_SECRET
    delete process.env.XERO_REDIRECT_URI
  })

  it('maps a Xero invoice and a SenseHR person and absence the same way a file would', () => {
    expect(
      mapXeroInvoice({
        InvoiceID: '7d1c-guid',
        InvoiceNumber: 'INV-0042',
        Type: 'ACCREC',
        Contact: { Name: 'Greendale Spar', EmailAddress: 'a@spar.example' },
        DateString: '2026-10-15T00:00:00',
        DueDate: '/Date(1763078400000)/',
        Status: 'AUTHORISED',
        Total: 1200,
        AmountDue: 1200,
        TotalTax: 200,
        CurrencyCode: 'GBP',
        Reference: 'J-1001',
        LineItems: [{ Description: 'Labour' }],
      }, 1),
    ).toMatchObject({
      externalId: '7d1c-guid',
      number: 'INV-0042',
      contact: 'Greendale Spar',
      documentType: 'sales',
      state: 'open',
      date: '2026-10-15',
      total: 1200,
      due: 1200,
    })
    expect(mapXeroInvoice({ Type: 'ACCPAY', InvoiceID: 'b1', InvoiceNumber: 'BILL-1', Status: 'PAID', AmountDue: 0, Contact: { Name: 'Timber' } }, 2)).toMatchObject({
      documentType: 'purchases',
      state: 'paid',
    })

    const person = mapSenseEmployee(
      {
        senseHrId: 'emp-1',
        firstName: 'Farai',
        lastName: 'Ncube',
        emailAddress: 'farai@sgk.example',
        employeeId: 'sgk-9',
        jobTitles: ['Site lead'],
        departments: ['Sites'],
        startDate: '2024-03-01T00:00:00.000Z',
        employmentType: 'Part time',
        workingHourPattern: [{ contractedHours: 17.5, isCurrent: true }],
        lineManagers: [{ name: 'Tatenda Moyo' }],
      },
      1,
    )
    expect(person).toMatchObject({ externalId: 'emp-1', staffNumber: 'SGK-9', hours: 17.5, lineManager: 'Tatenda Moyo', department: 'Sites' })
    const people = new Map([[person!.externalId, person!]])
    expect(
      mapSenseAbsence(
        {
          plannerEventId: 'ev-1',
          senseHrId: 'emp-1',
          firstName: 'Farai',
          lastName: 'Ncube',
          eventTitle: 'Holiday',
          eventType: 'TIME_OFF',
          status: 'AUTO_APPROVED',
          startDate: '2026-12-21T00:00:00.000Z',
          endDate: '2026-12-29T00:00:00.000Z',
        },
        1,
        people,
      ),
    ).toMatchObject({ externalId: 'ev-1:emp-1', staffNumber: 'SGK-9', typeText: 'Holiday', state: 'approved', email: 'farai@sgk.example' })
    expect(mapSenseAbsence({ plannerEventId: 'ev-2', senseHrId: 'emp-1', eventType: 'WORKING', eventTitle: 'Working from home', status: 'APPROVED' }, 2, people)).toBeNull()
    expect(
      mapSenseAbsence({ plannerEventId: 'ev-3', senseHrId: 'emp-1', eventType: 'SICKNESS', eventTitle: 'Sickness', status: 'APPROVED', sicknessReason: 'Flu', startDate: '2026-11-02T00:00:00.000Z', endDate: '2026-11-02T00:00:00.000Z' }, 3, people),
    ).toMatchObject({ typeText: 'Sickness', notes: '' })
  })

  it('connects Xero without handing the token back, then brings invoices in through the file importer', async () => {
    delete process.env.XERO_CLIENT_ID
    expect(() => service.startXero(ORG)).toThrow(/not configured/)
    process.env.XERO_CLIENT_ID = 'xero-client'

    const started = service.startXero(ORG)
    const state = new URL(started.url).searchParams.get('state')
    expect(started.url).toContain('login.xero.com')
    const scopes = new URL(started.url).searchParams.get('scope')
    expect(scopes?.split(' ')).toEqual(expect.arrayContaining(['accounting.invoices', 'accounting.payments', 'accounting.contacts']))
    expect(scopes).not.toContain('accounting.transactions')
    expect(state).toBeTruthy()

    responses.set('https://identity.xero.com/connect/token', {
      status: 200,
      body: { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 1800, scope: 'offline_access accounting.invoices accounting.payments accounting.contacts' },
    })
    responses.set('https://api.xero.com/connections', { status: 200, body: [{ tenantId: 'tenant-1', tenantName: 'SGK Construction' }] })
    const back = await service.finishXero({ state: state!, code: 'auth-code' })
    expect(back).toContain('/integrations?')
    expect(back).toContain('xero=connected')
    const status = service.xeroStatus(ORG)
    expect(status).toEqual({ provider: 'xero', configured: true, status: 'connected', organisationName: 'SGK Construction', canSend: true })
    expect(JSON.stringify(status)).not.toMatch(/refresh-1|access-1/)

    responses.set('https://api.xero.com/api.xro/2.0/Invoices', {
      status: 200,
      body: { Invoices: [{ InvoiceID: 'inv-1', InvoiceNumber: 'INV-9', Type: 'ACCREC', Status: 'AUTHORISED', AmountDue: 50, Total: 50, Contact: { Name: 'Spar' } }] },
    })
    const commit = jest.spyOn(accountsImportService, 'commit').mockReturnValue({ added: 1 } as any)
    await service.importXero(ORG, 'xero_invoices', 'user-1')
    const adapter = commit.mock.calls[0][2] as { provider: string; how: string; documents: (direction: string) => { records: Array<{ externalId: string }> } }
    expect(adapter).toMatchObject({ provider: 'xero', how: 'api' })
    expect(adapter.documents('sales').records[0].externalId).toBe('inv-1')
    expect(commit.mock.calls[0][4]).toBe('user-1')

    expect(service.disconnect(ORG, 'xero')).toEqual({ disconnected: true })
    expect(service.xeroStatus(ORG)).toMatchObject({ status: null, canSend: false })
  })

  it('accepts a Xero webhook only with the signature made from the webhook key', () => {
    const body = Buffer.from(JSON.stringify({ events: [], firstEventSequence: 0, lastEventSequence: 0, entropy: 'X' }))
    const signature = createHmac('sha256', 'hook-key').update(body).digest('base64')
    expect(verifyXeroSignature(body, signature, 'hook-key')).toBe(true)
    expect(verifyXeroSignature(body, signature, 'other-key')).toBe(false)
    expect(verifyXeroSignature(Buffer.from(`${body} `), signature, 'hook-key')).toBe(false)
    expect(verifyXeroSignature(body, undefined, 'hook-key')).toBe(false)
    expect(verifyXeroSignature(body, signature, '')).toBe(false)
  })

  it('connects SenseHR from the endpoint SenseHR issued, and refuses any other address', async () => {
    await expect(service.connectSenseHr(ORG, { apiKey: 'short', employeesUrl: EMPLOYEES, absencesUrl: ABSENCES })).rejects.toThrow(/API key/)
    await expect(service.connectSenseHr(ORG, { apiKey: 'sense-key-123', employeesUrl: 'https://evil.example/endpoint/abcdefgh', absencesUrl: ABSENCES })).rejects.toThrow(/endpoint/)

    responses.set(EMPLOYEES, { status: 200, body: { data: [{ senseHrId: 'emp-1', firstName: 'Farai', lastName: 'Ncube', employeeId: 'sgk-9' }] } })
    responses.set(ABSENCES, {
      status: 200,
      body: { data: [{ plannerEventId: 'ev-1', senseHrId: 'emp-1', firstName: 'Farai', lastName: 'Ncube', eventTitle: 'Holiday', eventType: 'TIME_OFF', status: 'APPROVED', startDate: '2026-12-21T00:00:00.000Z', endDate: '2026-12-29T00:00:00.000Z' }] },
    })
    const connected = await service.connectSenseHr(ORG, { apiKey: 'sense-key-123', employeesUrl: EMPLOYEES, absencesUrl: ABSENCES })
    expect(connected).toEqual({ provider: 'sensehr', status: 'connected', employees: true, absences: true })
    expect(JSON.stringify(connected)).not.toMatch(/sense-key-123/)

    const commit = jest.spyOn(hrImportService, 'commit').mockResolvedValue({ added: 1 } as any)
    await service.importSenseHr(ORG, 'sensehr_absence', 'user-1')
    const adapter = commit.mock.calls[0][2] as { how: string; absences: () => { records: Array<{ staffNumber: string; typeText: string }> } }
    expect(adapter.how).toBe('api')
    expect(adapter.absences().records[0]).toMatchObject({ staffNumber: 'SGK-9', typeText: 'Holiday' })
  })
})
