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
} from '../../../src/config/jobClientInvoice'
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
  const input = job.input || {}
  const state = job.state || {}
  const invoice = jobClientInvoiceOf(state)
  const refs = jobInvoiceRefs(state)
  const clientName = String(input.clientName || input.payerName || '').trim()
  const clientPhone = String(input.customerMsisdn || input.clientPhone || input.payerPhone || '').trim()
  const amount = money(state.jobPrice?.amount ?? input.amount, state.jobPrice?.currency ?? input.currency)
  const emailing = jobInvoiceEmailReadiness(state)
  const nothing = !clientName && !clientPhone && !amount && !invoice && !refs.invoice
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
  return (
    <Stack gap="xs" data-job-billing>
      <Group justify="space-between" wrap="nowrap">
        <Text fw={600}>Client billing</Text>
        {invoice?.moneyIn && (
          <Badge size="sm" variant="light" color="teal">
            Under Money in
          </Badge>
        )}
        {!invoice?.moneyIn && jobAlreadyUnderMoneyIn(state) && (
          <Badge size="sm" variant="light" color="teal">
            Under Money in
          </Badge>
        )}
      </Group>
      {nothing && (
        <Text size="sm" c="dimmed">
          {JOB_BILLING_EMPTY_WORDS}
        </Text>
      )}
      {row('Customer', clientName)}
      {row('Client mobile number', clientPhone)}
      {row('Amount to invoice the client', amount)}
      {row(JOB_INVOICE_REF_LABELS.external, refs.external, 'external-invoice-ref')}
      {row(JOB_INVOICE_REF_LABELS.invoice, refs.invoice, 'invoice-ref')}
      {row('Invoice PDF', invoice?.filename ? `${invoice.filename}${invoice.provider ? ` · ${invoiceProviderLabel(invoice.provider)}` : ''}` : '')}
      {onEdit && (
        <Button
          variant="light"
          radius="xl"
          mih={surface === 'phone' ? 48 : undefined}
          leftSection={<IconPlus size={surface === 'phone' ? 20 : 18} />}
          onClick={onEdit}
          data-billing-add
        >
          {invoice ? JOB_CLIENT_INVOICE_EDIT_LABEL : JOB_CLIENT_INVOICE_ADD_LABEL}
        </Button>
      )}
      {onEmail && (
        <Stack gap={4} data-job-invoice-email>
          <Button
            radius="xl"
            mih={surface === 'phone' ? 48 : undefined}
            disabled={!emailing.ready}
            onClick={onEmail}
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
  )
}
