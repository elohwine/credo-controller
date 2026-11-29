/**
 * PaymentLinkService — one place that writes a payment link (row + short link) and settles it.
 *
 * Used by the merchant API (PaymentLinkController) and by the `client.request_payment`
 * workflow step, which bills a job's client by phone and waits for the money. When a link that
 * belongs to a waiting run is paid, the run continues; when the client declines a quote, the
 * run is cancelled so the job it came from stops waiting.
 */

import type { Database } from 'better-sqlite3'

import { randomUUID } from 'crypto'

import { StatusException } from '../errors'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { getTenantById } from '../persistence/TenantRepository'
import { workflowRunRepository } from '../persistence/WorkflowRunRepository'
import { rootLogger } from '../utils/pinoLogger'

import { businessTransactionService } from './BusinessTransactionService'
import { billDocumentClaims } from './documentFacts'
import { notificationService, type ContactNotificationResult } from './NotificationService'
import { orgBrandService } from './OrgBrandService'
import { outboxService } from './OutboxService'
import { ShortlinkService } from './ShortlinkService'
import { findWalletTenantByContact } from './ssi/walletLookup'

const logger = rootLogger.child({ module: 'PaymentLinkService' })

export const AWAIT_CLIENT_PAYMENT = 'await_client_payment'

export interface PaymentLinkDelivery extends ContactNotificationResult {
  at: string
  to: string
  renewed: boolean
  actedByUserId?: string
  /** The bill card put in an onboarded client's inbox by this send. */
  inboxItemId?: string
}

export const SETTLE_TOPIC = 'payment_link.settle'

/** The receipt number the payment webhook gives a payment (see EcoCashWebhookController). */
export function receiptNumber(providerRef: string): string {
  return `RCPT-${providerRef.replace(/[^A-Za-z0-9]/g, '').slice(0, 16).toUpperCase()}`
}

export interface NewPaymentLink {
  merchantId: string
  merchantName?: string
  description: string
  amount: number
  currency?: string
  invoiceRef?: string
  sector?: string
  payerPhone?: string
  ttlHours?: number
  metadata?: Record<string, unknown>
  /** Reuse an existing commercial centre/debt when this is another collection attempt. */
  transactionId?: string
  obligationId?: string
  obligationSourceType?: string
  obligationSourceId?: string
}

export interface CreatedPaymentLink {
  id: string
  merchantId: string
  merchantName?: string
  description: string
  amount: number
  currency: string
  invoiceRef?: string
  status: 'active'
  sector: string
  expiry: string
  shortlinkCode: string
  shortlinkUrl: string
  createdAt: string
}

function metadataOf(raw: unknown): Record<string, any> {
  if (!raw) return {}
  if (typeof raw === 'object') return raw as Record<string, any>
  try {
    const parsed = JSON.parse(String(raw))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function assertPayer(payerName: string, payerPhone: string): void {
  if (!/^\+?[1-9]\d{6,14}$/.test(payerPhone))
    throw new StatusException('Enter a valid client mobile in international format', 400)
  if (!payerName) throw new StatusException('Enter the client name', 400)
}

export class PaymentLinkService {
  /**
   * Correct who a bill is for without sending it. A card already in someone else's inbox is withdrawn;
   * the new client gets theirs with the next send. Tells the caller whether that send needs a renewal.
   */
  public updatePayer(
    linkId: string,
    merchantId: string,
    contact: { payerName?: string; payerPhone?: string },
  ): { linkId: string; payerName: string; payerPhone: string; changed: boolean; needsRenewal: boolean } {
    const db = DatabaseManager.getDatabase()
    const link = db
      .prepare('SELECT status, expiry, payer_phone, metadata FROM payment_links WHERE id = ? AND merchant_id = ?')
      .get(linkId, merchantId) as { status: string; expiry: string; payer_phone?: string | null; metadata: string } | undefined
    if (!link) throw new StatusException('Payment link not found', 404)
    if (['paid', 'cancelled'].includes(link.status))
      throw new StatusException('Paid or cancelled bills cannot be changed', 409)
    const metadata = metadataOf(link.metadata)
    const payerPhone = String(contact.payerPhone ?? link.payer_phone ?? '').trim()
    const payerName = String(contact.payerName ?? metadata.payerName ?? '').trim()
    assertPayer(payerName, payerPhone)
    const changed = payerPhone !== (link.payer_phone || '') || payerName !== (metadata.payerName || '')
    const now = new Date().toISOString()
    if (changed) {
      db.transaction(() => {
        db.prepare(
          `UPDATE payment_links SET payer_phone = ?, metadata = ?, updated_at = ? WHERE id = ? AND merchant_id = ?`,
        ).run(payerPhone, JSON.stringify({ ...metadata, payerName, payerPhone }), now, linkId, merchantId)
        const wallet = findWalletTenantByContact(payerPhone) || ''
        db.prepare(
          `UPDATE wallet_pending_offers SET resolved_at = ?, last_error = 'Sent to another client'
            WHERE source_type = 'payment_link' AND source_id = ? AND tenant_id <> ? AND resolved_at IS NULL`,
        ).run(now, linkId, wallet)
      })()
    }
    const needsRenewal = link.status === 'expired' || new Date(link.expiry).getTime() <= Date.now()
    return { linkId, payerName, payerPhone, changed, needsRenewal }
  }

  public async resend(
    linkId: string,
    merchantId: string,
    contact: { payerName?: string; payerPhone?: string },
    renew = false,
    actedByUserId?: string,
  ): Promise<{ linkId: string; url: string; notification: PaymentLinkDelivery }> {
    const db = DatabaseManager.getDatabase()
    const link = db.prepare('SELECT * FROM payment_links WHERE id = ? AND merchant_id = ?').get(linkId, merchantId) as
      | {
          status: string
          expiry: string
          payer_phone?: string
          metadata: string
          shortlink_url: string
          amount: number
          currency: string
          description: string
          merchant_name?: string
          sector?: string
        }
      | undefined
    if (!link) throw new StatusException('Payment link not found', 404)
    if (['paid', 'cancelled'].includes(link.status))
      throw new StatusException('Paid or cancelled links cannot be sent again', 409)
    if (!renew && (link.status === 'expired' || new Date(link.expiry).getTime() <= Date.now())) {
      throw new StatusException('This payment link has expired. Renew it before sending.', 409)
    }
    const metadata = metadataOf(link.metadata)
    const payerPhone = (contact.payerPhone ?? link.payer_phone ?? '').trim()
    const payerName = (contact.payerName ?? (typeof metadata.payerName === 'string' ? metadata.payerName : '')).trim()
    // A bill that went out by email alone is sent again to that email.
    const payerEmail = !payerPhone && typeof metadata.payerEmail === 'string' ? metadata.payerEmail.trim() : ''
    if (payerEmail) {
      if (!payerName) throw new StatusException('Enter the client name', 400)
    } else {
      assertPayer(payerName, payerPhone)
    }
    let url = link.shortlink_url
    db.transaction(() => {
      if (renew) {
        const next = ShortlinkService.createPaymentLink(
          linkId,
          {
            amount: link.amount,
            currency: link.currency,
            description: link.description,
            merchantName: link.merchant_name,
            sector: link.sector,
          },
          336,
        )
        db.prepare(`DELETE FROM shortlinks WHERE type = 'payment' AND target_id = ? AND code <> ?`).run(
          linkId,
          next.code,
        )
        db.prepare(
          `UPDATE payment_links SET status = 'active', expiry = ?, shortlink_code = ?, shortlink_url = ? WHERE id = ? AND merchant_id = ?`,
        ).run(next.expiresAt, next.code, next.url, linkId, merchantId)
        url = next.url
      }
      db.prepare(
        `UPDATE payment_links SET payer_phone = ?, metadata = ?, updated_at = ? WHERE id = ? AND merchant_id = ?`,
      ).run(payerPhone || null, JSON.stringify({ ...metadata, payerName }), new Date().toISOString(), linkId, merchantId)
    })()
    // Every send is a new message: a key shared with an earlier send would quietly reuse that send's outcome.
    const sends = Array.isArray(metadata.deliveryHistory) ? metadata.deliveryHistory.length : 0
    const sendKey = sends === 0 ? `payment_link:${linkId}` : `payment_link:${linkId}:send-${sends + 1}`
    let inboxItemId: string | undefined
    try {
      inboxItemId = this.offerToPayerInbox(linkId, { contactId: metadata.contactId, announceKey: sendKey })
    } catch (error) {
      logger.warn({ err: error, linkId }, 'Could not put the bill in the payer inbox')
    }
    let result: ContactNotificationResult
    try {
      result = await notificationService.dispatchContactNotification({
        tenantId: merchantId,
        inboxItemId,
        dedupeKey: sendKey,
        contact: { name: payerName, ...(payerPhone ? { phone: payerPhone } : {}), ...(payerEmail ? { email: payerEmail } : {}) },
        type: 'payment_link',
        url,
        issuerName: link.merchant_name || getTenantById(merchantId)?.label,
        amount: link.amount,
        currency: link.currency,
      })
    } catch (error) {
      logger.error({ err: error, linkId, merchantId }, 'Payment link notification failed')
      const failed: PaymentLinkDelivery = {
        accepted: false,
        channels: [],
        at: new Date().toISOString(),
        to: payerPhone || payerEmail,
        renewed: renew,
        actedByUserId,
        ...(inboxItemId ? { inboxItemId } : {}),
      }
      this.recordDelivery(linkId, merchantId, failed)
      throw error
    }
    const notification: PaymentLinkDelivery = {
      ...result,
      at: new Date().toISOString(),
      to: payerPhone || payerEmail,
      renewed: renew,
      actedByUserId,
      ...(inboxItemId ? { inboxItemId } : {}),
    }
    this.recordDelivery(linkId, merchantId, notification)
    return { linkId, url, notification }
  }

  /**
   * First delivery of a bill created outside `create`/`resend` (contact and receivables screens):
   * the payer's inbox card, then WhatsApp/SMS/email pointing at it, recorded in the bill's history.
   */
  public async deliverNewBill(input: {
    linkId: string
    merchantId: string
    payer: { name: string; phone?: string; email?: string }
    dedupeKey: string
    walletTenantId?: string
    contactId?: string
  }): Promise<PaymentLinkDelivery | undefined> {
    const db = DatabaseManager.getDatabase()
    const link = db
      .prepare('SELECT shortlink_url, amount, currency, merchant_name FROM payment_links WHERE id = ? AND merchant_id = ?')
      .get(input.linkId, input.merchantId) as
      | { shortlink_url: string; amount: number; currency: string; merchant_name?: string | null }
      | undefined
    if (!link) return undefined
    let inboxItemId: string | undefined
    try {
      inboxItemId = this.offerToPayerInbox(input.linkId, {
        walletTenantId: input.walletTenantId,
        contactId: input.contactId,
        announceKey: input.dedupeKey,
      })
    } catch (error) {
      logger.warn({ err: error, linkId: input.linkId }, 'Could not put the bill in the payer inbox')
    }
    if (!input.payer.phone && !input.payer.email) return undefined
    const at = new Date().toISOString()
    let notification: PaymentLinkDelivery
    try {
      const result = await notificationService.dispatchContactNotification({
        tenantId: input.merchantId,
        inboxItemId,
        dedupeKey: input.dedupeKey,
        contact: input.payer,
        type: 'payment_link',
        url: link.shortlink_url,
        issuerName: link.merchant_name || getTenantById(input.merchantId)?.label,
        amount: link.amount,
        currency: link.currency,
      })
      notification = {
        ...result,
        at,
        to: input.payer.phone || input.payer.email || '',
        renewed: false,
        ...(inboxItemId ? { inboxItemId } : {}),
      }
    } catch (error) {
      logger.warn({ err: error, linkId: input.linkId }, 'Bill notification failed')
      notification = { accepted: false, channels: [], at, to: input.payer.phone || input.payer.email || '', renewed: false }
    }
    this.recordDelivery(input.linkId, input.merchantId, notification)
    return notification
  }

  public recordDelivery(linkId: string, merchantId: string, notification: PaymentLinkDelivery): void {
    const db = DatabaseManager.getDatabase()
    const row = db
      .prepare('SELECT metadata FROM payment_links WHERE id = ? AND merchant_id = ?')
      .get(linkId, merchantId) as { metadata: string } | undefined
    if (!row) throw new StatusException('Payment link not found', 404)
    const metadata = metadataOf(row.metadata)
    const history = Array.isArray(metadata.deliveryHistory) ? metadata.deliveryHistory : []
    db.prepare('UPDATE payment_links SET metadata = ?, updated_at = ? WHERE id = ? AND merchant_id = ?').run(
      JSON.stringify({ ...metadata, notification, deliveryHistory: [...history, notification] }),
      notification.at,
      linkId,
      merchantId,
    )
  }

  /** Insert the link row and its short link. Callers that need a transaction pass their db and wrap the call. */
  public create(input: NewPaymentLink, db: Database = DatabaseManager.getDatabase()): CreatedPaymentLink {
    const id = randomUUID()
    const ttlHours = input.ttlHours ?? 336
    const currency = input.currency || orgBrandService.currency(input.merchantId)
    const sector = input.sector || 'general'
    const { code, url } = ShortlinkService.createPaymentLink(
      id,
      { amount: input.amount, currency, description: input.description, merchantName: input.merchantName, sector },
      ttlHours,
    )
    const now = new Date().toISOString()
    const expiry = new Date(Date.now() + ttlHours * 3600_000).toISOString()
    db.prepare(
      `INSERT INTO payment_links
         (id, merchant_id, merchant_name, description, amount, currency, invoice_ref,
          sector, status, expiry, payer_phone, shortlink_code, shortlink_url, metadata, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.merchantId,
      input.merchantName ?? null,
      input.description,
      input.amount,
      currency,
      input.invoiceRef ?? null,
      sector,
      expiry,
      input.payerPhone ?? null,
      code,
      url,
      JSON.stringify(input.metadata ?? {}),
      now,
      now,
    )
    const metadata = input.metadata ?? {}
    const runId = typeof metadata.workflowRunId === 'string' ? metadata.workflowRunId : undefined
    const run = runId ? workflowRunRepository.findRunById(runId) : undefined
    const parentRunId = typeof run?.input?.parentRunId === 'string' ? run.input.parentRunId : undefined
    const reference = input.invoiceRef || (typeof metadata.reference === 'string' ? metadata.reference : undefined)
    let transactionId: string
    if (input.transactionId) {
      transactionId = input.transactionId
    } else if (parentRunId && metadata.kind !== 'quote') {
      transactionId = businessTransactionService.ensureTransaction({
        tenantId: input.merchantId,
        transactionType: 'field_job',
        sourceType: 'workflow_run',
        sourceId: parentRunId,
        title: reference ? `Job ${reference}` : 'Field job',
        reference,
      })
      businessTransactionService.link(transactionId, 'workflow_run', runId!, 'billing')
    } else {
      let parentTransactionId: string | undefined
      if (parentRunId) {
        parentTransactionId = businessTransactionService.ensureTransaction({
          tenantId: input.merchantId,
          transactionType: 'field_job',
          sourceType: 'workflow_run',
          sourceId: parentRunId,
          title: reference ? `Job ${reference}` : 'Field job',
          reference,
        })
      }
      transactionId = businessTransactionService.ensureTransaction({
        tenantId: input.merchantId,
        transactionType: 'sale',
        sourceType: runId ? 'workflow_run' : 'payment_link',
        sourceId: runId || id,
        title: input.description,
        reference,
        parentTransactionId,
        metadata: { kind: metadata.kind || 'invoice' },
      })
    }
    const obligationId =
      input.obligationId ||
      businessTransactionService.ensureObligation({
        transactionId,
        tenantId: input.merchantId,
        direction: 'receivable',
        sourceType:
          input.obligationSourceType || (parentRunId && metadata.kind !== 'quote' ? 'job_bill' : 'payment_link'),
        sourceId: input.obligationSourceId || (parentRunId && metadata.kind !== 'quote' ? parentRunId : id),
        description: input.description,
        amount: input.amount,
        currency,
        dueDate: expiry,
        counterpartyName: typeof metadata.payerName === 'string' ? metadata.payerName : undefined,
        metadata: { invoiceRef: input.invoiceRef, workflowRunId: runId },
      })
    db.prepare(`UPDATE payment_links SET business_transaction_id = ?, obligation_id = ? WHERE id = ?`).run(
      transactionId,
      obligationId,
      id,
    )
    businessTransactionService.link(transactionId, 'payment_link', id, 'collection_attempt')
    return {
      id,
      merchantId: input.merchantId,
      merchantName: input.merchantName,
      description: input.description,
      amount: input.amount,
      currency,
      invoiceRef: input.invoiceRef,
      status: 'active',
      sector,
      expiry,
      shortlinkCode: code,
      shortlinkUrl: url,
      createdAt: now,
    }
  }

  public find(linkId: string): { id: string; status: string; metadata: Record<string, any> } | undefined {
    const row = DatabaseManager.getDatabase()
      .prepare(`SELECT id, status, metadata FROM payment_links WHERE id = ?`)
      .get(linkId) as { id: string; status: string; metadata: string | null } | undefined
    return row ? { id: row.id, status: row.status, metadata: metadataOf(row.metadata) } : undefined
  }

  /** The run that waits on this link, if it is still waiting for the client. */
  private waitingRun(linkId: string) {
    const link = this.find(linkId)
    const runId = typeof link?.metadata.workflowRunId === 'string' ? link.metadata.workflowRunId : undefined
    if (!link || !runId) return undefined
    const run = workflowRunRepository.findRunById(runId)
    const state = (run?.output && typeof run.output === 'object' ? run.output : {}) as Record<string, any>
    if (run?.status !== 'paused' || state.pauseReason !== AWAIT_CLIENT_PAYMENT || state.clientBill?.linkId !== linkId)
      return undefined
    return { link, run }
  }

  /**
   * A paid shop basket has no payment link of its own. Record one, already paid, so it shows
   * in Money in and matches the bill. Safe to call twice for the same basket.
   */
  public async recordPaidCart(input: {
    merchantId: string
    merchantName?: string
    cartId: string
    amount: number
    currency?: string
    payerPhone?: string
    providerRef?: string
    description: string
  }): Promise<string | undefined> {
    if (!input.merchantId || !input.cartId || !(input.amount > 0)) return undefined
    const existing = DatabaseManager.getDatabase()
      .prepare(`SELECT id, status FROM payment_links WHERE merchant_id = ? AND invoice_ref = ? LIMIT 1`)
      .get(input.merchantId, input.cartId) as { id: string; status: string } | undefined
    const linkId =
      existing?.id ||
      this.create({
        merchantId: input.merchantId,
        merchantName: input.merchantName,
        description: input.description,
        amount: input.amount,
        currency: input.currency,
        invoiceRef: input.cartId,
        payerPhone: input.payerPhone,
        metadata: { cartId: input.cartId, kind: 'shop' },
      }).id
    if (!existing || existing.status !== 'paid') {
      await this.settlePaid(linkId, { reference: input.providerRef, payerPhone: input.payerPhone })
    }
    return linkId
  }

  /**
   * Settle a link the provider reports paid. The money and its receipt are already recorded, so a
   * failure to move the job on is not dropped: the outbox retries it and keeps its status and error.
   */
  public async settlePaidOrQueue(
    linkId: string,
    payment: { reference?: string; payerPhone?: string; paidAt?: string; receiptId?: string },
  ): Promise<'settled' | 'queued'> {
    try {
      await this.settlePaid(linkId, payment)
      return 'settled'
    } catch (error: any) {
      const db = DatabaseManager.getDatabase()
      const link = db.prepare('SELECT merchant_id, metadata FROM payment_links WHERE id = ?').get(linkId) as
        | { merchant_id: string; metadata: string | null }
        | undefined
      const message = String(error?.message || 'Settlement failed').slice(0, 300)
      const outboxId = outboxService.enqueue({
        topic: SETTLE_TOPIC,
        aggregateKey: link?.merchant_id,
        dedupeKey: `${SETTLE_TOPIC}:${linkId}`,
        payload: { linkId, payment },
      })
      this.noteSettlement(linkId, outboxId, message)
      logger.warn({ linkId, outboxId, error: message }, 'Paid link did not settle; queued for retry')
      return 'queued'
    }
  }

  /** Money is in: mark the link paid and let the waiting run continue. Safe to call twice. */
  public async settlePaid(
    linkId: string,
    payment: { reference?: string; payerPhone?: string; paidAt?: string; receiptId?: string },
  ): Promise<void> {
    const paidAt = payment.paidAt || new Date().toISOString()
    DatabaseManager.getDatabase()
      .prepare(
        `UPDATE payment_links SET status = 'paid', paid_at = COALESCE(paid_at, ?), provider_ref = COALESCE(provider_ref, ?),
           payer_phone = COALESCE(payer_phone, ?), updated_at = ? WHERE id = ?`,
      )
      .run(paidAt, payment.reference ?? null, payment.payerPhone ?? null, new Date().toISOString(), linkId)
    this.closePayerInbox(linkId, 'paid')
    const obligation = DatabaseManager.getDatabase()
      .prepare(`SELECT obligation_id AS obligationId, amount, currency FROM payment_links WHERE id = ?`)
      .get(linkId) as { obligationId?: string | null; amount: number; currency: string } | undefined
    if (obligation?.obligationId) {
      businessTransactionService.allocateSettlement({
        obligationId: obligation.obligationId,
        settlementType: 'payment_link',
        settlementId: linkId,
        amount: Number(obligation.amount || 0),
        currency: obligation.currency,
        metadata: { linkId, paidAt },
      })
    }
    // The plan history reads the instalment, so it is marked paid here, not when a finance screen opens.
    const { receivablePlanService } = await import('./ReceivablePlanService')
    receivablePlanService.recordLinkPaid(linkId, paidAt)
    let receiptId = payment.receiptId
    const waiting = this.waitingRun(linkId)
    if (waiting) {
      receiptId = receiptId || this.receiptIdFor(linkId)
      const { workflowService } = await import('./WorkflowService')
      await workflowService.resumeWorkflow(waiting.run.id, {
        clientPayment: {
          status: 'paid',
          linkId,
          reference: payment.reference,
          paidAt,
          ...(receiptId ? { receiptId } : {}),
        },
      })
    }
    await this.followReceipt(linkId, receiptId, paidAt)
  }

  /** The receipt already issued for this link's payment, if any. */
  public receiptIdFor(linkId: string): string | undefined {
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT ap.provider_ref AS ref, r.id AS rowId
           FROM ack_payments ap JOIN ack_payment_receipts r ON r.payment_id = ap.id
          WHERE ap.state IN ('paid', 'delivered')
            AND (ap.idempotency_key LIKE ? OR ap.idempotency_key LIKE ?
                 OR (json_valid(ap.metadata) AND json_extract(ap.metadata, '$.paymentLinkId') = ?))
          ORDER BY r.rowid DESC LIMIT 1`,
      )
      .get(`paylink-${linkId}-%`, `paylink:${linkId}:%`, linkId) as { ref?: string | null; rowId: string } | undefined
    if (!row) return undefined
    return row.ref ? receiptNumber(row.ref) : row.rowId
  }

  /**
   * A job closes only when its client has paid and has a receipt. A receipt that came late closes
   * the job now; one still missing is followed in the outbox, so the wait and any failure show.
   * Returns true while the job is still waiting for the receipt.
   */
  public async followReceipt(linkId: string, receiptId?: string, paidAt?: string): Promise<boolean> {
    const runId = this.find(linkId)?.metadata.workflowRunId
    if (typeof runId !== 'string') return false
    const { closeJobOnReceipt, jobWaitingForReceipt } = await import('./workflow/actions/ClientPaymentActions')
    const id = receiptId || this.receiptIdFor(linkId)
    if (id) closeJobOnReceipt(runId, id, paidAt)
    const waiting = jobWaitingForReceipt(runId)
    if (waiting) {
      this.noteSettlement(
        linkId,
        outboxService.enqueue({
          topic: SETTLE_TOPIC,
          aggregateKey: (
            DatabaseManager.getDatabase().prepare('SELECT merchant_id FROM payment_links WHERE id = ?').get(linkId) as
              | { merchant_id: string }
              | undefined
          )?.merchant_id,
          dedupeKey: `${SETTLE_TOPIC}:${linkId}:receipt`,
          payload: { linkId, needsReceipt: true, paidAt },
        }),
        'Waiting for the payment receipt',
      )
    } else {
      this.noteSettlement(linkId)
    }
    return waiting
  }

  /** Point the link at the outbox row following its settlement, or clear it once settled. */
  private noteSettlement(linkId: string, outboxId?: string, error?: string): void {
    const db = DatabaseManager.getDatabase()
    const link = db.prepare('SELECT metadata FROM payment_links WHERE id = ?').get(linkId) as
      | { metadata: string | null }
      | undefined
    if (!link) return
    const metadata = metadataOf(link.metadata)
    if (!outboxId && !metadata.settlement) return
    if (outboxId && metadata.settlement?.outboxId === outboxId) return
    const { settlement: _cleared, ...rest } = metadata
    db.prepare('UPDATE payment_links SET metadata = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(
        outboxId ? { ...rest, settlement: { outboxId, error, at: new Date().toISOString() } } : rest,
      ),
      new Date().toISOString(),
      linkId,
    )
  }

  /** The client said no to a quote: close the link and end the run that waited on it. */
  public async decline(linkId: string, reason?: string): Promise<boolean> {
    const link = this.find(linkId)
    if (!link || link.status === 'paid') return false
    DatabaseManager.getDatabase()
      .prepare(`UPDATE payment_links SET status = 'cancelled', updated_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), linkId)
    // A declined quote never became a debt. An invoice keeps what is owed; only its link closes.
    if (link.metadata.kind === 'quote') {
      const owed = DatabaseManager.getDatabase()
        .prepare(`SELECT obligation_id AS obligationId FROM payment_links WHERE id = ?`)
        .get(linkId) as { obligationId?: string | null } | undefined
      if (owed?.obligationId) businessTransactionService.setObligationStatus(owed.obligationId, 'cancelled')
    }
    this.closePayerInbox(linkId, 'declined')
    const waiting = this.waitingRun(linkId)
    if (waiting) {
      const { workflowService } = await import('./WorkflowService')
      await workflowService.cancelRun(waiting.run.id, {
        clientDecision: 'declined',
        reason: reason || 'The client declined',
      })
    }
    logger.info({ linkId, runId: waiting?.run.id }, 'Client declined the payment link')
    return true
  }

  /** Cancel one attempt. The debt survives unless the caller explicitly cancels the bill/plan. */
  public cancelAttempt(linkId: string, cancelDebt = false): boolean {
    const db = DatabaseManager.getDatabase()
    const row = db.prepare(`SELECT obligation_id AS obligationId FROM payment_links WHERE id = ?`).get(linkId) as
      | { obligationId?: string | null }
      | undefined
    const result = db
      .prepare(`UPDATE payment_links SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'active'`)
      .run(new Date().toISOString(), linkId)
    if (cancelDebt && row?.obligationId) businessTransactionService.setObligationStatus(row.obligationId, 'cancelled')
    if (result.changes > 0) this.closePayerInbox(linkId, 'cancelled')
    return result.changes > 0
  }

  /**
   * A bill sent to a phone that has a Credentis account also lands in that person's inbox as a
   * "Pay now" card that opens the in-app checkout. Sending again refreshes the same card.
   * Returns the inbox item id, or undefined when the phone has no account.
   */
  public offerToPayerInbox(
    linkId: string,
    opts: {
      /** The payer's wallet when it is already known (a contact linked to an account). */
      walletTenantId?: string
      contactId?: string
      /** Set when this is a send: the card moves to the top as new and the phone gets a popup. */
      announceKey?: string
    } = {},
  ): string | undefined {
    const db = DatabaseManager.getDatabase()
    const link = db
      .prepare(
        `SELECT id, merchant_id, merchant_name, description, amount, currency, invoice_ref, status, expiry,
                payer_phone, shortlink_code, shortlink_url, sector, metadata, created_at
           FROM payment_links WHERE id = ?`,
      )
      .get(linkId) as
      | {
          id: string
          merchant_id: string
          merchant_name?: string | null
          description: string
          amount: number
          currency: string
          invoice_ref?: string | null
          status: string
          expiry: string
          payer_phone?: string | null
          shortlink_code: string
          shortlink_url: string
          sector?: string | null
          metadata?: string | null
          created_at?: string | null
        }
      | undefined
    if (!link || link.status !== 'active') return undefined
    const walletTenantId =
      (link.payer_phone ? findWalletTenantByContact(link.payer_phone) : undefined) || opts.walletTenantId
    if (!walletTenantId) return undefined
    const merchantName = link.merchant_name || getTenantById(link.merchant_id)?.label || null

    const metadata = metadataOf(link.metadata)
    const typeLabel =
      metadata.kind === 'quote'
        ? 'Quote'
        : metadata.centre === 'school_fees' || link.sector === 'education'
          ? 'School fees'
          : 'Invoice'
    const amount = Number(link.amount || 0)
    const claims = billDocumentClaims(metadata.kind === 'quote' ? 'QuoteVC' : 'InvoiceVC', link, {
      paymentLinkId: link.id,
      shortlinkCode: link.shortlink_code,
      shortlinkUrl: link.shortlink_url,
      amount,
      currency: link.currency,
      invoiceRef: link.invoice_ref || null,
      merchantTenantId: link.merchant_id,
      merchantName,
      orgName: merchantName,
      kind: metadata.kind || 'invoice',
      expiresAt: link.expiry,
      description: link.description || null,
      payerName: typeof metadata.payerName === 'string' ? metadata.payerName : null,
      dueDate: typeof metadata.dueDate === 'string' ? metadata.dueDate : null,
      instalment: Number(metadata.instalment) || null,
      totalInstalments: Number(metadata.totalInstalments) || null,
      fromJob: Boolean(metadata.workflowRunId || metadata.parentRunId),
      issuedAt: link.created_at || null,
      sentAt: opts.announceKey
        ? new Date().toISOString()
        : (typeof metadata.notification?.at === 'string' ? metadata.notification.at : null),
      metadata: { type: typeLabel },
    })
    const title = `${typeLabel}${link.invoice_ref ? ` ${link.invoice_ref}` : ''}`
    const body = `${link.currency} ${amount.toFixed(2)} · ${link.description}`
    const now = new Date().toISOString()
    // The bill now belongs to this payer only: a card left with an earlier payer is withdrawn.
    db.prepare(
      `UPDATE wallet_pending_offers SET resolved_at = ?, last_error = 'Sent to another client'
        WHERE source_type = 'payment_link' AND source_id = ? AND tenant_id <> ? AND resolved_at IS NULL`,
    ).run(now, link.id, walletTenantId)
    const existing = db
      .prepare(
        `SELECT id FROM wallet_pending_offers
          WHERE tenant_id = ? AND source_type = 'payment_link' AND source_id = ? AND resolved_at IS NULL
          ORDER BY created_at DESC LIMIT 1`,
      )
      .get(walletTenantId, link.id) as { id: string } | undefined
    let id: string
    if (existing) {
      id = existing.id
      db.prepare(
        `UPDATE wallet_pending_offers
            SET offer_uri = ?, title = ?, body = ?, metadata = ?, contact_id = COALESCE(?, contact_id),
                created_at = CASE WHEN ? = 1 THEN ? ELSE created_at END
          WHERE id = ?`,
      ).run(
        link.shortlink_url,
        title,
        body,
        JSON.stringify(claims),
        opts.contactId || null,
        opts.announceKey ? 1 : 0,
        now,
        id,
      )
    } else {
      id = `plk-${randomUUID()}`
      db.prepare(
        `INSERT INTO wallet_pending_offers (
           id, tenant_id, issuer_tenant_id, contact_id, source_type, source_id, credential_type, offer_uri,
           title, body, metadata, created_at
         ) VALUES (?, ?, ?, ?, 'payment_link', ?, 'PaymentLink', ?, ?, ?, ?, ?)`,
      ).run(
        id,
        walletTenantId,
        link.merchant_id,
        opts.contactId || null,
        link.id,
        link.shortlink_url,
        title,
        body,
        JSON.stringify(claims),
        now,
      )
    }
    if (opts.announceKey || !existing) {
      outboxService.enqueue({
        topic: 'wallet.vc.offered',
        aggregateKey: walletTenantId,
        dedupeKey: `wpo:${walletTenantId}:payment_link:${link.id}:PaymentLink${opts.announceKey ? `:${opts.announceKey}` : ''}`,
        payload: {
          tenantId: walletTenantId,
          issuerTenantId: link.merchant_id,
          inboxItemId: id,
          sourceType: 'payment_link',
          sourceId: link.id,
          credentialType: 'PaymentLink',
          offerUri: link.shortlink_url.slice(0, 300),
          queuedAt: now,
        },
      })
    }
    return id
  }

  /** The bill is paid, declined or stopped: take its card out of the payer's open inbox. */
  public closePayerInbox(linkId: string, outcome: 'paid' | 'declined' | 'cancelled'): void {
    DatabaseManager.getDatabase()
      .prepare(
        `UPDATE wallet_pending_offers SET resolved_at = ?, last_error = NULL
          WHERE source_type = 'payment_link' AND source_id = ? AND resolved_at IS NULL`,
      )
      .run(new Date().toISOString(), linkId)
    logger.debug({ linkId, outcome }, 'Payer inbox card closed')
  }
}

export const paymentLinkService = new PaymentLinkService()
