import 'reflect-metadata'
import { readFileSync } from 'fs'
import { join } from 'path'

import Database from 'better-sqlite3'
import { jest } from '@jest/globals'

import { setConnectedHttp } from '../../integrations/connected/http'
import { ConnectedWriteError, type AccountsWriter, type ExternalDocumentState } from '../../integrations/connected/types'
import { xeroWriter } from '../../integrations/connected/xeroApi'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { businessTransactionService } from '../BusinessTransactionService'
import { connectedPullService } from '../connected/ConnectedPullService'
import { connectedPushService } from '../connected/ConnectedPushService'
import { connectedSendingRules } from '../connected/ConnectedSendingRules'
import { connectedCapabilityService } from '../connected/ConnectedCapabilityService'
import { DispatchError, outboxService } from '../OutboxService'

const ORG = 'org-sgk'
const migration = (file: string) => readFileSync(join(process.cwd(), 'migrations', file), 'utf8')

function memoryDb() {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE business_transactions (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, transaction_type TEXT NOT NULL, reference TEXT, title TEXT NOT NULL,
      status TEXT NOT NULL, parent_transaction_id TEXT, source_type TEXT NOT NULL, source_id TEXT NOT NULL, metadata TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(tenant_id, source_type, source_id)
    );
    CREATE TABLE business_transaction_links (
      id TEXT PRIMARY KEY, business_transaction_id TEXT NOT NULL, link_type TEXT NOT NULL, link_id TEXT NOT NULL,
      relation TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(link_type, link_id, relation)
    );
    CREATE TABLE financial_obligations (
      id TEXT PRIMARY KEY, business_transaction_id TEXT NOT NULL, tenant_id TEXT NOT NULL, direction TEXT NOT NULL,
      counterparty_ref TEXT, counterparty_name TEXT, description TEXT NOT NULL, original_amount REAL NOT NULL, currency TEXT NOT NULL,
      due_date TEXT, balance_due REAL NOT NULL, status TEXT NOT NULL, source_type TEXT NOT NULL, source_id TEXT NOT NULL,
      metadata TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(tenant_id, direction, source_type, source_id)
    );
    CREATE TABLE settlement_allocations (
      id TEXT PRIMARY KEY, obligation_id TEXT NOT NULL, settlement_type TEXT NOT NULL, settlement_id TEXT NOT NULL,
      amount REAL NOT NULL, currency TEXT NOT NULL, status TEXT NOT NULL, applied_at TEXT NOT NULL, metadata TEXT NOT NULL,
      unapplied_amount REAL NOT NULL DEFAULT 0, UNIQUE(obligation_id, settlement_type, settlement_id)
    );
    CREATE TABLE payment_links (id TEXT PRIMARY KEY, obligation_id TEXT, metadata TEXT, created_at TEXT);
    CREATE TABLE ap_suppliers (id TEXT PRIMARY KEY, buyer_tenant_id TEXT, supplier_name TEXT, supplier_email TEXT);
    CREATE TABLE ap_invoices (id TEXT PRIMARY KEY, buyer_tenant_id TEXT, supplier_id TEXT, invoice_ref TEXT);
    CREATE TABLE integration_outbox (
      id TEXT PRIMARY KEY, topic TEXT NOT NULL, aggregate_key TEXT, dedupe_key TEXT UNIQUE, payload TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', error_message TEXT, created_at TEXT, dispatched_at TEXT,
      attempts INTEGER NOT NULL DEFAULT 0, available_at INTEGER NOT NULL DEFAULT 0, lease_until INTEGER, lease_token TEXT
    );
  `)
  db.exec(migration('172_connected_capabilities.sql'))
  db.exec(migration('173_external_connections.sql'))
  db.exec(migration('174_connected_sending.sql'))
  return db
}

/** A Xero that remembers idempotency keys, as the real one does. */
function fakeXero() {
  const byKey = new Map<string, unknown>()
  const calls: Array<{ op: string; key: string; body?: unknown }> = []
  const state = new Map<string, ExternalDocumentState>()
  let failNext: ConnectedWriteError | undefined
  const once = <T>(op: string, key: string, body: unknown, make: () => T): T => {
    calls.push({ op, key, body })
    if (failNext) {
      const error = failNext
      failNext = undefined
      throw error
    }
    if (!byKey.has(key)) byKey.set(key, make())
    return byKey.get(key) as T
  }
  let seq = 0
  const writer: AccountsWriter = {
    provider: 'xero',
    supports: ['contacts', 'invoices', 'bills', 'payments', 'void', 'changes'],
    ensureContact: async (input, key) => once('contact', key, input, () => ({ externalId: 'c0000000-0000-4000-8000-000000000001', name: input.name })),
    createInvoice: async (document, key) =>
      once('invoice', key, document, () => {
        seq += 1
        const externalId = `a000000${seq}-0000-4000-8000-000000000000`
        state.set(externalId, { externalId, number: `INV-00${seq}`, direction: 'sales', state: 'open', total: document.total, due: document.total, payments: [] })
        return { externalId, number: `INV-00${seq}` }
      }),
    createBill: async (document, key) => once('bill', key, document, () => ({ externalId: 'b0000000-0000-4000-8000-000000000001', number: 'BILL-1' })),
    recordPayment: async (payment, key) => once('payment', key, payment, () => ({ externalId: `p-${key}` })),
    void: async (documentId, key) => once('void', key, documentId, () => undefined),
    changedSince: async (_since, ids) => [...state.values()].filter((doc) => !ids || ids.includes(doc.externalId)),
  }
  return {
    writer,
    calls,
    state,
    failWith: (error: ConnectedWriteError) => {
      failNext = error
    },
  }
}

describe('sending records to the books (Xero)', () => {
  let db: Database.Database
  let queued: Array<{ topic: string; dedupeKey?: string; payload: Record<string, any> }>
  let xero: ReturnType<typeof fakeXero>

  const turnOn = (patch: Record<string, unknown> = {}) => {
    db.prepare(`INSERT INTO org_external_connections (org_tenant_id, provider, external_org_id, external_org_name, access_token, access_expires_at, status, updated_at)
      VALUES (?, 'xero', 'xt-1', 'SGK Construction', 'access', '2099-01-01T00:00:00Z', 'connected', '2026-11-01')`).run(ORG)
    connectedSendingRules.saveLinkState(ORG, 'xero', { scopes: 'offline_access accounting.invoices accounting.payments accounting.contacts' })
    connectedSendingRules.saveSettings(ORG, { sendFrom: '2026-01-01', salesAccount: '200', paymentAccount: '090', ...patch })
    connectedCapabilityService.setHolder(ORG, 'customer_invoicing', 'xero')
  }

  const jobBill = (source = 'J-1', amount = 120, metadata: Record<string, unknown> = {}) => {
    const transactionId = businessTransactionService.ensureTransaction({
      tenantId: ORG,
      transactionType: 'field_job',
      sourceType: 'job',
      sourceId: source,
      title: 'Boiler repair',
      reference: `${source}-REF`,
    })
    return businessTransactionService.ensureObligation({
      transactionId,
      tenantId: ORG,
      direction: 'receivable',
      sourceType: 'job_bill',
      sourceId: source,
      description: 'Boiler repair',
      amount,
      currency: 'GBP',
      counterpartyName: 'Greendale Spar',
      counterpartyRef: 'a@spar.example',
      metadata,
    })
  }

  const pushes = () => queued.filter((entry) => entry.topic === 'connected.push')
  const sendAll = async () => {
    for (const entry of pushes()) await connectedPushService.send(entry.payload as any).catch(() => undefined)
  }

  beforeEach(() => {
    db = memoryDb()
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db as any)
    queued = []
    jest.spyOn(outboxService, 'enqueue').mockImplementation((input: any) => {
      queued.push(input)
      return `ob-${queued.length}`
    })
    xero = fakeXero()
    connectedPushService.writerFor = async () => xero.writer
  })

  afterEach(() => {
    jest.restoreAllMocks()
    setConnectedHttp(null)
  })

  it('sends nothing while the job is kept here or sending is off', () => {
    jobBill('J-0')
    expect(pushes()).toHaveLength(0)
    turnOn({ on: false, sendFrom: undefined })
    jobBill('J-00')
    expect(pushes()).toHaveLength(0)
    connectedSendingRules.saveSettings(ORG, { sendFrom: '2026-01-01' })
    connectedCapabilityService.setHolder(ORG, 'customer_invoicing', 'native')
    jobBill('J-000')
    expect(pushes()).toHaveLength(0)
  })

  it('sends a job bill once as a Xero invoice, even when the send is replayed', async () => {
    turnOn()
    const obligationId = jobBill()
    expect(pushes()).toEqual([expect.objectContaining({ dedupeKey: `push:obligation:${obligationId}` })])
    await sendAll()
    await sendAll()
    const invoices = xero.calls.filter((call) => call.op === 'invoice')
    expect(invoices).toHaveLength(1)
    expect(invoices[0]).toMatchObject({ key: `push:obligation:${obligationId}`, body: { total: 120, accountCode: '200', reference: 'J-1-REF', currency: 'GBP' } })
    expect(connectedSendingRules.statusFor(ORG, [obligationId])).toEqual([
      expect.objectContaining({ obligationId, number: 'INV-001', state: 'sent' }),
    ])
    const route = connectedCapabilityService.routes(ORG, 'money').find((entry) => entry.capability === 'customer_invoicing')!
    expect(route).toMatchObject({ provider: 'xero', how: 'api', sent: 1, waiting: 0, sendFailed: 0 })
    // A later live import finds the pushed invoice already linked.
    const link = connectedCapabilityService.find({ orgTenantId: ORG, provider: 'xero', capability: 'customer_invoicing', externalType: 'invoice', externalId: 'a0000001-0000-4000-8000-000000000000' })
    expect(link).toMatchObject({ localType: 'obligation', localId: obligationId, syncStatus: 'linked' })
  })

  it('never sends back what came from Xero, payroll, or records from before sending started', () => {
    turnOn()
    jobBill('J-imported', 50, { importedFrom: 'xero' })
    const old = jobBill('J-old')
    queued.length = 0
    db.prepare(`UPDATE financial_obligations SET created_at = '2025-12-31T10:00:00Z' WHERE id = ?`).run(old)
    expect(connectedSendingRules.queue('obligation', old, ORG)).toBe(false)
    const payroll = businessTransactionService.ensureTransaction({ tenantId: ORG, transactionType: 'payroll' as any, sourceType: 'payroll', sourceId: 'P-1', title: 'November pay' })
    businessTransactionService.ensureObligation({ transactionId: payroll, tenantId: ORG, direction: 'payable', sourceType: 'payroll_run', sourceId: 'P-1', description: 'Pay', amount: 900, currency: 'GBP' })
    expect(pushes()).toHaveLength(0)
  })

  it('sends a payment taken here against the invoice, and reads a Xero payment back once', async () => {
    turnOn()
    const obligationId = jobBill()
    await sendAll()
    queued.length = 0
    const paidHere = businessTransactionService.allocateSettlement({ obligationId, settlementType: 'payment_link', settlementId: 'PL-1', amount: 20, currency: 'GBP' })!
    expect(pushes()).toEqual([expect.objectContaining({ dedupeKey: `push:allocation:${paidHere}` })])
    await sendAll()
    const payment = xero.calls.find((call) => call.op === 'payment')!
    expect(payment.body).toMatchObject({ documentId: 'a0000001-0000-4000-8000-000000000000', amount: 20, accountCode: '090' })

    // Xero now shows that payment and one made in Xero for the rest.
    const doc = xero.state.get('a0000001-0000-4000-8000-000000000000')!
    doc.payments = [
      { externalId: `p-push:allocation:${paidHere}`, amount: 20, date: '2026-11-20' },
      { externalId: 'xero-pay-2', amount: 100, date: '2026-11-21' },
    ]
    doc.due = 0
    doc.state = 'paid'
    queued.length = 0
    const first = await connectedPullService.pull(ORG)
    const again = await connectedPullService.pull(ORG)
    expect(first.payments).toBe(1)
    expect(again.payments).toBe(0)
    expect(connectedSendingRules.obligation(obligationId)).toMatchObject({ balance_due: 0, status: 'settled' })
    // The payment read back is not sent to Xero again.
    expect(pushes()).toHaveLength(0)
    expect(connectedSendingRules.statusFor(ORG, [obligationId])[0].state).toBe('paid')
  })

  it('voids in Xero when cancelled here, and does not send back a void that came from Xero', async () => {
    turnOn()
    const cancelledHere = jobBill('J-2')
    const voidedThere = jobBill('J-3')
    await sendAll()
    queued.length = 0
    businessTransactionService.setObligationStatus(cancelledHere, 'cancelled')
    await sendAll()
    expect(xero.calls.filter((call) => call.op === 'void')).toHaveLength(1)

    const there = [...xero.state.values()].find((doc) => doc.number === 'INV-002')!
    there.state = 'voided'
    queued.length = 0
    const result = await connectedPullService.pull(ORG, { ids: [there.externalId] })
    expect(result.voided).toBe(1)
    expect(connectedSendingRules.obligation(voidedThere)?.status).toBe('cancelled')
    await sendAll()
    expect(xero.calls.filter((call) => call.op === 'void')).toHaveLength(1)
  })

  it('keeps a busy Xero waiting, gives up after five tries, and a refusal at once; Try again reopens it', async () => {
    turnOn()
    const obligationId = jobBill()
    const payload = pushes()[0].payload as any
    for (let attempt = 1; attempt <= 4; attempt++) {
      xero.failWith(new ConnectedWriteError('Xero is busy. It will be tried again.', 'retry', 30))
      await expect(connectedPushService.send(payload)).rejects.toMatchObject({ disposition: 'retry' })
      expect(connectedSendingRules.item(ORG, 'xero', 'obligation', obligationId)?.status).toBe('waiting')
    }
    xero.failWith(new ConnectedWriteError('Xero is busy. It will be tried again.', 'retry', 30))
    await expect(connectedPushService.send(payload)).rejects.toBeInstanceOf(DispatchError)
    const item = connectedSendingRules.item(ORG, 'xero', 'obligation', obligationId)!
    expect(item).toMatchObject({ status: 'failed', attempts: 5 })

    expect(connectedSendingRules.retry(ORG, item.id)?.status).toBe('waiting')
    await connectedPushService.send(payload)
    expect(connectedSendingRules.item(ORG, 'xero', 'obligation', obligationId)?.status).toBe('sent')

    const second = jobBill('J-9')
    xero.failWith(new ConnectedWriteError('Account code 999 is not a valid code.', 'permanent'))
    await expect(connectedPushService.send(pushes().at(-1)!.payload as any)).rejects.toMatchObject({ disposition: 'permanent' })
    expect(connectedSendingRules.item(ORG, 'xero', 'obligation', second)).toMatchObject({ status: 'failed', lastError: 'Account code 999 is not a valid code.' })
    expect(connectedSendingRules.failedItems(ORG)).toHaveLength(1)
  })

  it('talks to Xero with the idempotency key and maps busy and refused answers', async () => {
    const seen: Array<{ url: string; headers: Record<string, string>; body?: string }> = []
    let answer: { status: number; body: unknown; retryAfter?: number } = {
      status: 200,
      body: { Invoices: [{ InvoiceID: 'a0000009-0000-4000-8000-000000000000', InvoiceNumber: 'INV-0099' }] },
    }
    setConnectedHttp(async (url, init) => {
      seen.push({ url, headers: init.headers, body: init.body })
      return answer
    })
    const writer = xeroWriter({ token: 'access', tenantId: 'xt-1' })
    const made = await writer.createInvoice(
      { direction: 'sales', contactId: 'c1', description: 'Boiler repair', date: '2026-11-20', total: 120, currency: 'GBP', accountCode: '200' },
      'push:obligation:REC-1',
    )
    expect(made).toEqual({ externalId: 'a0000009-0000-4000-8000-000000000000', number: 'INV-0099' })
    expect(seen[0].headers).toMatchObject({ 'Idempotency-Key': 'push:obligation:REC-1', 'Xero-tenant-id': 'xt-1' })
    expect(JSON.parse(seen[0].body!).Invoices[0]).toMatchObject({ Type: 'ACCREC', Status: 'AUTHORISED', LineAmountTypes: 'Inclusive' })

    answer = { status: 429, body: {}, retryAfter: 42 }
    await expect(writer.recordPayment({ documentId: 'x', amount: 1, date: '2026-11-20', accountCode: '090' }, 'k')).rejects.toMatchObject({
      disposition: 'retry',
      retryAfterSeconds: 42,
    })
    answer = { status: 400, body: { Elements: [{ ValidationErrors: [{ Message: 'Account code 999 is not a valid code.' }] }] } }
    await expect(writer.void('x', 'k2')).rejects.toMatchObject({ disposition: 'permanent', message: 'Account code 999 is not a valid code.' })
    answer = { status: 403, body: {} }
    await expect(writer.void('x', 'k3')).rejects.toThrow(/Reconnect Xero/)
  })
})
