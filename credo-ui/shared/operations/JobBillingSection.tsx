import { useState } from 'react'
import { Badge, Button, Group, Stack, Text } from '@mantine/core'
import { IconPlus } from '@tabler/icons-react'

import {
  JOB_BILLING_EMPTY_WORDS,
  JOB_CLIENT_INVOICE_ADD_LABEL,
  JOB_CLIENT_INVOICE_EDIT_LABEL,
  JOB_EMAIL_INVOICE_LABEL,
  JOB_INVOICE_REF_LABELS,
  invoiceProviderLabel,
  jobClientInvoiceOf,
  jobInvoiceEmailReadiness,
  jobInvoiceRefs,
  jobSignedOff,
} from '../../../src/config/jobClientInvoice'
import { ViewerFrame } from '../FileViewer'
import { jobAlreadyUnderMoneyIn, type ClientBillingJob } from './OutsideInvoiceSheet'

function money(amount: unknown, currency: unknown): string {
  const value = Number(amount)
  if (!Number.isFinite(value) || value <= 0) return ''
  return `${String(currency || '').trim()} ${value.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.trim()
}

/**
 * Client billing on the job's own details: the client, the amount, the External invoice ref (the number on the
 * customer's or Xero invoice), the Invoice ref (the receipt raised here, kept for a later sync to the accounts
 * software) and the invoice PDF. It shows on every job, also one made with no client and no billing details,
 * and says so in plain words. The office edits it from here or from Edit on the Client invoice step; it never
 * waits for sign-off. Same section and words on both apps.
 *
 * The page shows a line and one button. With no invoice yet the button is the visible "+" that opens the form; once
 * there is billing it is Review client billing, and the rows, Edit and Email the invoice are in a dialog (a sheet on
 * the phone), so Details is not a block of fields.
 */
export function JobBillingSection({
  job,
  surface,
  onEdit,
  onEmail,
}: {
  job: ClientBillingJob
  surface: 'portal' | 'phone'
  /** Opens the client billing sheet. Absent for someone who may not change it. */
  onEdit?: () => void
  /** Opens the invoicing email sheet (the existing InvoiceEmailSheet). Absent for someone who may not send it. */
  onEmail?: () => void
}) {
  const [open, setOpen] = useState(false)
  const input = job.input || {}
  const state = job.state || {}
  const invoice = jobClientInvoiceOf(state)
  const refs = jobInvoiceRefs(state)
  const clientName = String(input.clientName || input.payerName || '').trim()
  const clientPhone = String(input.customerMsisdn || input.clientPhone || input.payerPhone || '').trim()
  const amount = money(state.jobPrice?.amount ?? input.amount, state.jobPrice?.currency ?? input.currency)
  const emailing = jobInvoiceEmailReadiness(state)
  const nothing = !clientName && !clientPhone && !amount && !invoice && !refs.invoice
  const phone = surface === 'phone'
  const summary = nothing
    ? JOB_BILLING_EMPTY_WORDS
    : [clientName, amount, refs.external ? `${JOB_INVOICE_REF_LABELS.external} ${refs.external}` : ''].filter(Boolean).join(' \u00b7 ')
  // No invoice yet: the visible + goes straight to the form. Otherwise the button reviews what is there.
  const addsFirst = Boolean(onEdit) && !invoice && !refs.external && !refs.invoice
  const row = (label: string, value: string, key?: string) => (
    <Group key={label} justify="space-between" wrap="nowrap" align="flex-start" gap="sm" data-job-field={key}>
      <Text size="sm" c="dimmed">
        {label}
      </Text>
      <Text size="sm" fw={500} ta="right" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        {value || '—'}
      </Text>
    </Group>
  )
  const paid = state.clientBill?.status === 'paid'
  const underMoneyIn = Boolean(invoice?.moneyIn || jobAlreadyUnderMoneyIn(state))
  const closed = jobSignedOff(state)
  const billingBadge = paid
    ? { label: 'Paid & reconciled', color: 'green' }
    : underMoneyIn
      ? { label: 'Billed · Under Money in', color: 'teal' }
      : invoice
        ? { label: 'Invoice attached', color: 'blue' }
        : { label: 'Not billed yet', color: closed ? 'orange' : 'gray' }
  return (
    <Stack gap="xs" data-job-billing>
      <Group justify="space-between" wrap="nowrap">
        <Text fw={600}>Client billing</Text>
        <Badge size="sm" variant="light" color={billingBadge.color}>
          {billingBadge.label}
        </Badge>
      </Group>
      <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
        {summary}
      </Text>
      {addsFirst ? (
        <Button
          variant="light"
          radius="xl"
          mih={phone ? 48 : undefined}
          leftSection={<IconPlus size={phone ? 20 : 18} />}
          onClick={onEdit}
          data-billing-add
        >
          {JOB_CLIENT_INVOICE_ADD_LABEL}
        </Button>
      ) : !nothing ? (
        <Button variant="light" radius="xl" mih={phone ? 48 : undefined} onClick={() => setOpen(true)} data-billing-review>
          Review client billing
        </Button>
      ) : null}
      <ViewerFrame opened={open} onClose={() => setOpen(false)} title="Client billing" surface={surface}>
        <Stack gap="xs">
          {row('Customer', clientName)}
          {row('Client mobile number', clientPhone)}
          {row('Amount to invoice the client', amount)}
          {row(JOB_INVOICE_REF_LABELS.external, refs.external, 'external-invoice-ref')}
          {row(JOB_INVOICE_REF_LABELS.invoice, refs.invoice, 'invoice-ref')}
          {row('Invoice PDF', invoice?.filename ? `${invoice.filename}${invoice.provider ? ` \u00b7 ${invoiceProviderLabel(invoice.provider)}` : ''}` : '')}
          {onEdit && (
            <Button
              variant="light"
              radius="xl"
              mih={phone ? 48 : undefined}
              leftSection={<IconPlus size={phone ? 20 : 18} />}
              onClick={() => {
                setOpen(false)
                onEdit()
              }}
              data-billing-add
            >
              {invoice ? JOB_CLIENT_INVOICE_EDIT_LABEL : JOB_CLIENT_INVOICE_ADD_LABEL}
            </Button>
          )}
          {onEmail && (
            <Stack gap={4} data-job-invoice-email>
              <Button
                radius="xl"
                mih={phone ? 48 : undefined}
                disabled={!emailing.ready}
                onClick={() => {
                  setOpen(false)
                  onEmail()
                }}
                data-invoice-email-button
              >
                {JOB_EMAIL_INVOICE_LABEL}
              </Button>
              <Text size="xs" c="dimmed">
                {emailing.ready
                  ? 'Sends the invoice with every photo, the job\u2019s documents and the original purchase order.'
                  : emailing.words}
              </Text>
            </Stack>
          )}
        </Stack>
      </ViewerFrame>
    </Stack>
  )
}
