import {
  clientInvoiceStepLine,
  invoiceProviders,
  jobClientInvoiceOf,
  jobSignedOff,
  outsideInvoiceAfterReportWords,
  outsideInvoiceAfterSignOffWords,
  outsideInvoiceRecordWords,
  storeOrderWaitingForReport,
} from '../../src/config/jobClientInvoice'
import { editionInvoicesKeptOutside } from '../../src/config/productEdition'

export type FieldStageOutcome = { status: 'done' | 'active' | 'pending' | 'skipped' | 'held'; note: string }

export function isOrganisationJobRecord(type: string, info?: { holderScope?: string }): boolean {
  return info?.holderScope === 'organization' || ['SiteInspectionVC', 'ReceiptVC', 'ExecutionAckVC'].includes(type)
}

export const CLIENT_BILLING_HELP = {
  title: 'Client billing',
  points: [
    'Money in shows client debts, payment links and jobs that still need invoicing. A job charge is not a recorded debt until billing creates its receivable.',
    'Open a row for its contact details, stages and delivery history. The related job opens separately.',
    'Edit the client contact, then create/send the invoice or resend its existing link. Sending a link does not record payment.',
    'Renew and resend refreshes the link for 14 days without creating another debt. Paid or cancelled links cannot be renewed.',
    'Provider acceptance does not confirm the client read the message. Payment remains outstanding until the collection flow records it.',
  ],
}

/**
 * A job past sign-off whose client bill is still open. The engine stage reads RECONCILED, but the
 * job is not closed until the client has paid and has their receipt, so it must not show as closed.
 */
export function jobClientWait(
  output: any,
): { waitingFor: 'payment' | 'receipt'; label: string; note: string; failed: boolean } | undefined {
  const status = output?.reconciliation?.status
  if (status === 'awaiting_payment')
    return {
      waitingFor: 'payment',
      label: 'Waiting: client payment',
      note: 'Work is finished. The job closes when the client pays the bill and gets their receipt.',
      failed: false,
    }
  if (status === 'awaiting_receipt') {
    const settlement = output?.clientBill?.settlement
    const failed = settlement?.status === 'failed'
    return {
      waitingFor: 'receipt',
      label: failed ? 'Receipt not issued' : 'Waiting: client receipt',
      note: failed
        ? `The client paid, but their receipt was not issued${settlement?.error ? ` (${settlement.error})` : ''}. Retry it from the outbox; the job closes when the receipt is issued.`
        : 'The client paid. The job closes when their receipt is issued.',
      failed,
    }
  }
  return undefined
}

export function clientInvoiceOutcome(output: any, input?: any): FieldStageOutcome {
  const recorded = jobClientInvoiceOf(output)
  const bill = output?.clientBill
  if (recorded) {
    return {
      status: 'done',
      note: bill?.status === 'paid' ? `${clientInvoiceStepLine(recorded)} · Paid` : clientInvoiceStepLine(recorded),
    }
  }
  const jobInput = { ...(output?.workflowInput || {}), ...(input || {}) }
  const noCharge = output?.jobPrice?.noCharge === true || jobInput?.noCharge === true
  if (noCharge) return { status: 'skipped', note: 'No charge on this job' }
  const collection = output?.startedWorkflows?.['tpl-payment-collection']
  const wait = jobClientWait(output)
  if (bill?.status === 'paid' && wait?.waitingFor === 'receipt')
    return { status: wait.failed ? 'held' : 'active', note: wait.note }
  if (bill?.status === 'paid')
    return bill.settlement
      ? {
          status: 'held',
          note: `Client paid, but the job has not been updated yet (${bill.settlement.status === 'failed' ? 'retries used up' : 'retrying'}${bill.settlement.error ? `: ${bill.settlement.error}` : ''}).`,
        }
      : { status: 'done', note: 'Client invoice paid' }
  if (bill?.status === 'sent')
    return bill.notification?.accepted || bill.inboxItemId || bill.notification?.inboxItemId
      ? {
          status: 'done',
          note: bill.notification?.accepted
            ? 'Receivable recorded; client payment message accepted by a delivery provider. Payment is still outstanding.'
            : 'Receivable recorded; the bill is in the client’s inbox. Payment is still outstanding.',
        }
      : {
          status: 'active',
          note: 'Billing recorded the invoice as sent, but provider acceptance was not recorded. Payment is still outstanding.',
        }
  if (bill?.status === 'queued')
    return {
      status: 'active',
      note: 'Receivable recorded; the client message is queued and will be retried until it is sent or fails.',
    }
  if (bill?.status === 'delivery_failed')
    return {
      status: 'held',
      note: 'Receivable and payment link created, but the client message was not sent. Review notification setup and share the existing link; do not create another debt.',
    }
  // For manual/external invoicing (e.g. SGK), client billing is never skipped just because no billing info
  // was provided when the job was created: the office can add billing and attach an invoice at any stage.
  if (editionInvoicesKeptOutside() && invoiceProviders().length > 0) {
    if (storeOrderWaitingForReport(jobInput, output)) return { status: 'pending', note: outsideInvoiceAfterReportWords() }
    if (jobSignedOff(output)) {
      return {
        status: 'active',
        note: 'Job closed. Add client billing details and attach the invoice when ready.',
      }
    }
    return {
      status: 'pending',
      note: 'Client billing can be added and the invoice attached at any stage of the job.',
    }
  }
  if (bill?.status === 'not_sent')
    return {
      status: bill.reason === 'Nothing to charge' ? 'skipped' : 'held',
      note: `Invoice not sent: ${bill.reason || 'billing did not apply'}`,
    }
  if (collection?.status === 'blocked') return { status: 'held', note: 'Invoice not sent: payment setup is incomplete' }
  if (collection?.status === 'failed')
    return { status: 'held', note: `Billing failed: ${collection.error || 'open the billing workflow for details'}` }
  if (collection?.status === 'not_needed') return { status: 'pending', note: 'Client billing details not added yet' }
  if (collection?.status === 'skipped')
    return { status: 'pending', note: `Invoice not sent: ${collection.reason || 'client billing still open'}` }
  if (collection?.runId)
    return { status: 'active', note: 'Billing workflow started; invoice delivery is not yet confirmed' }
  return { status: 'pending', note: 'Client invoice has not been sent' }
}

export function fieldStageOutcome(key: string, output: any, input?: any): FieldStageOutcome | undefined {
  if (!output) return undefined
  if (key === 'CLIENT_INVOICE') return clientInvoiceOutcome(output, input)
  if (key === 'RECONCILED') {
    const wait = jobClientWait(output)
    if (wait) return { status: wait.failed ? 'held' : 'active', note: wait.note }
  }
  if (key === 'RECEIPTS' && output.evidenceReceipt?.skipped)
    return { status: 'skipped', note: 'No materials were bought; no material receipt was issued' }
  if (key === 'PAYMENT_TRIGGERED' && output.payment?.status === 'not_needed')
    return { status: 'skipped', note: 'No worker payout on this job' }
  if (key === 'PAYMENT_TRIGGERED' && output.payment?.status === 'triggered')
    return { status: 'done', note: 'Worker payout release recorded. This is not confirmation of a money transfer.' }
  if (key === 'RECEIPT_ISSUED' && output.receipt?.status === 'not_needed')
    return { status: 'skipped', note: 'No payout receipt: no worker payout on this job' }
  if (key === 'RECEIPT_ISSUED' && output.receipt?.status === 'issued')
    return {
      status: 'done',
      note: 'Payout receipt event recorded. Delivery of a signed payout credential is not confirmed by this event.',
    }
  const checkpoint: Record<string, string> = {
    ARRIVAL: 'arrival',
    SITE_INSPECTION: 'site_inspection',
    RISK_ASSESSMENT: 'risk_assessment',
    COMPLETION_REVIEW: 'completion_review',
  }
  if (checkpoint[key] && output.checkpoints?.[checkpoint[key]]?.status === 'waived')
    return { status: 'skipped', note: 'This checkpoint was explicitly waived for this job' }
  if (key === 'ACKNOWLEDGED' && output.ack?.status === 'not_needed')
    return { status: 'skipped', note: 'Sign-off was not required for this job' }
  return undefined
}

export function fieldJobBillingExceptions(runs: any[], links: Array<{ id: string; sourceRunId?: string }>) {
  return runs.flatMap((run) => {
    const output = run.output || {}
    const collection = output.startedWorkflows?.['tpl-payment-collection']
    const amount = Number(run.input?.amount || 0)
    if (!collection || collection.status === 'not_needed' || !Number.isFinite(amount) || amount <= 0) return []
    const bill = output.clientBill
    if (links.some((link) => link.id === bill?.linkId || link.sourceRunId === run.id)) return []
    return [
      {
        runId: String(run.id),
        reference: String(run.input?.reference || run.input?.poNumber || run.id),
        client: String(run.input?.clientName || run.input?.payerName || 'Client not named'),
        amount,
        currency: String(run.input?.currency || 'USD'),
        status:
          bill?.status === 'paid'
            ? 'PAID'
            : bill?.status === 'sent'
              ? 'AWAITING PAYMENT'
              : bill?.status === 'delivery_failed'
                ? 'MESSAGE NOT SENT'
                : collection.status === 'failed'
                  ? 'BILLING FAILED'
                  : collection.status === 'blocked'
                    ? 'BILLING BLOCKED'
                    : bill?.status === 'not_sent' || collection.status === 'skipped'
                      ? 'NOT INVOICED'
                      : 'BILLING IN PROGRESS',
        note: bill?.reason || clientInvoiceOutcome(output).note,
        debtRecorded: Boolean(bill?.linkId),
        at: bill?.sentAt || collection.startedAt || run.createdAt,
      },
    ]
  })
}

export function clientBillingStages(run?: any, link?: any) {
  const bill = run?.output?.clientBill
  const notification = link?.notification || bill?.notification
  const recorded = Boolean(link?.obligationId || bill?.planId || bill?.linkId)
  const paid = link?.status === 'paid' || bill?.status === 'paid'
  const outcome = clientInvoiceOutcome(run?.output)
  return [
    {
      key: 'INVOICE',
      label: 'Receivable and payment link',
      proof: 'Record',
      status: recorded ? ('done' as const) : outcome.status === 'held' ? ('held' as const) : ('pending' as const),
      at: link?.createdAt,
      note: recorded ? 'Recorded' : bill?.reason || outcome.note,
    },
    {
      key: 'NOTIFIED',
      label: 'Client payment message',
      proof: 'Record',
      status:
        notification?.accepted || bill?.status === 'sent' || bill?.status === 'paid'
          ? ('done' as const)
          : bill?.status === 'queued'
            ? ('active' as const)
            : recorded
              ? ('held' as const)
              : ('pending' as const),
      at: notification?.at || bill?.sentAt,
      note: notification?.accepted
        ? 'Provider accepted'
        : bill?.inboxItemId || notification?.inboxItemId
          ? 'In the client’s inbox'
          : bill?.status === 'queued'
            ? 'Queued for delivery'
            : 'Not sent / unconfirmed',
    },
    {
      key: 'PAID',
      label: 'Client payment received',
      proof: 'Record',
      status: paid
        ? run?.output?.reconciliation?.status !== 'awaiting_receipt' && bill?.settlement
          ? ('held' as const)
          : ('done' as const)
        : ('pending' as const),
      at: link?.paidAt || bill?.paidAt,
      note: paid
        ? run?.output?.reconciliation?.status === 'awaiting_receipt'
          ? jobClientWait(run.output)!.note
          : bill?.settlement
          ? `Paid; updating the job ${bill.settlement.status === 'failed' ? 'failed' : 'is being retried'}`
          : 'Payment recorded'
        : recorded
          ? 'Outstanding'
          : 'Not invoiced',
    },
    // A job's bill is matched on the job itself; only a standalone payment carries its own trail.
    ...(link?.reconciliation
      ? [
          {
            key: 'RECEIPT',
            label: 'Receipt issued',
            proof: 'Record',
            status: link.reconciliation.receiptIssuedAt ? ('done' as const) : ('pending' as const),
            at: link.reconciliation.receiptIssuedAt,
            note: link.reconciliation.receiptIssuedAt ? 'Receipt ready in the client’s inbox' : 'Waiting for payment',
          },
          {
            key: 'MATCHED',
            label: 'Matched to the bill',
            proof: 'Record',
            status:
              link.reconciliation.settledAt || link.reconciliation.reconciledAt
                ? ('done' as const)
                : paid
                  ? ('held' as const)
                  : ('pending' as const),
            at: link.reconciliation.settledAt || link.reconciliation.reconciledAt,
            note:
              link.reconciliation.settledAt || link.reconciliation.reconciledAt
                ? 'Matched automatically. Nothing to check.'
                : paid
                  ? 'Paid but not matched yet'
                  : 'Waiting for payment',
          },
          // A sale with nothing to deliver is already reconciled and has no handover step.
          // A shop that still owes a handover stays at receipt issued until delivery is confirmed.
          ...(link.reconciliation.deliveredAt ||
          link.reconciliation.status === 'RECEIPT_ISSUED' ||
          link.reconciliation.status === 'DELIVERED'
            ? [
                {
                  key: 'HANDOVER',
                  label: 'Handed over',
                  proof: 'Record',
                  status: link.reconciliation.deliveredAt ? ('done' as const) : ('held' as const),
                  at: link.reconciliation.deliveredAt,
                  note: link.reconciliation.deliveredAt ? 'Delivery confirmed' : 'Waiting for handover',
                },
              ]
            : []),
        ]
      : []),
  ].map((stage) => ({ ...stage, vcType: 'BillingRecord' }))
}
