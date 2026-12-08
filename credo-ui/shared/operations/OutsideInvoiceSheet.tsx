import { useEffect, useState } from 'react'
import { Button, FileButton, Group, Select, Stack, Text, TextInput } from '@mantine/core'

import {
  JOB_INVOICE_REF_LABELS,
  invoiceProviderLabel,
  invoiceProviders,
  jobClientInvoiceOf,
  jobInvoiceRefs,
} from '../../../src/config/jobClientInvoice'
import { EDITION_DEFAULT_CURRENCY } from '../../../src/config/productEdition'
import { STAGE_ATTACHMENT_MAX_BYTES } from '../../../src/config/stageAttachment'
import { BooksSheet } from '../books/BooksSheet'
import { PhoneField } from '../PhoneField'
import type { OperationsApi } from './operationsApi'
import { useConfiguredInvoiceProvider } from './useConfiguredInvoiceProvider'

/** What the sheet starts from: the job's own fields, read the same way on both apps. */
export interface ClientBillingJob {
  input?: Record<string, any> | null
  state?: Record<string, any> | null
}

/** Whether the job is already owed something under Money in, so its amount is read, not changed, here. */
export function jobAlreadyUnderMoneyIn(state?: Record<string, any> | null): boolean {
  return Boolean(state?.clientInvoice?.moneyIn || state?.clientBill?.linkId)
}

/**
 * Client billing on a job, on the job itself and behind Edit on its Client invoice step. A subset of the new job
 * form (client, mobile number, amount and currency) and the invoice made outside: which software made it, the
 * External invoice ref and, if wanted, the PDF. The PDF is optional and nothing waits for sign-off. With an
 * amount the invoice is listed under Money in with the job and the external ref. It never sends a bill, never
 * moves the job and does not touch the worker's steps. Same sheet on both apps.
 */
export function OutsideInvoiceSheet({
  opened,
  onClose,
  surface,
  runId,
  api,
  notify,
  onSaved,
  job,
}: {
  opened: boolean
  onClose: () => void
  surface: 'portal' | 'phone'
  runId: string
  api: OperationsApi
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
  onSaved: () => void
  job?: ClientBillingJob
}) {
  const phone = surface === 'phone'
  const providers = invoiceProviders()
  const [picked, setPicked] = useState('')
  const { provider: configured } = useConfiguredInvoiceProvider(api, opened)
  // What the organisation set under Who keeps what (Xero for now) is the starting choice; the person can change it.
  const provider = picked || configured || (providers.length === 1 ? providers[0] : '')
  const label = provider ? invoiceProviderLabel(provider) : 'your accounts software'
  const [clientName, setClientName] = useState('')
  const [clientPhone, setClientPhone] = useState('')
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState(EDITION_DEFAULT_CURRENCY as string)
  const [number, setNumber] = useState('')
  const [externalId, setExternalId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const input = job?.input || {}
  const state = job?.state || {}
  const recorded = jobClientInvoiceOf(state)
  const refs = jobInvoiceRefs(state)
  const fixedAmount = jobAlreadyUnderMoneyIn(state)

  useEffect(() => {
    if (!opened) return
    const current = Number(state.jobPrice?.amount ?? input.amount)
    setPicked(recorded?.provider || '')
    setClientName(String(input.clientName || input.payerName || ''))
    setClientPhone(String(input.customerMsisdn || input.clientPhone || input.payerPhone || ''))
    setAmount(Number.isFinite(current) && current > 0 ? String(current) : '')
    setCurrency(String(input.currency || state.jobPrice?.currency || EDITION_DEFAULT_CURRENCY))
    setNumber(recorded?.number || '')
    setExternalId(recorded?.externalId || '')
    setFile(null)
    setError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, runId])

  const save = async () => {
    const wantsInvoice = Boolean(number.trim() || file)
    if (wantsInvoice && !provider) {
      setError('Choose which provider made the invoice.')
      return
    }
    if (wantsInvoice && !number.trim()) {
      setError(`Enter the ${JOB_INVOICE_REF_LABELS.external.toLowerCase()} (the invoice number).`)
      return
    }
    if (file && file.type && file.type !== 'application/pdf') {
      setError(`Choose the invoice PDF from ${label}.`)
      return
    }
    if (file && file.size > STAGE_ATTACHMENT_MAX_BYTES) {
      setError('The invoice PDF must be 8 MB or smaller.')
      return
    }
    if (amount.trim() && !(Number(amount) >= 0)) {
      setError('The amount must be zero or more.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const dataUrl = file
        ? await new Promise<string>((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(String(reader.result || ''))
            reader.onerror = () => reject(new Error('The invoice PDF could not be read. Choose it again.'))
            reader.readAsDataURL(file)
          })
        : ''
      const result = await api.recordClientInvoice(runId, {
        clientName: clientName.trim(),
        clientPhone: clientPhone.trim(),
        ...(!fixedAmount && amount.trim() ? { amount: Number(amount), currency } : {}),
        ...(wantsInvoice
          ? {
              provider: provider || undefined,
              number: number.trim(),
              ...(externalId.trim() ? { externalId: externalId.trim() } : {}),
              ...(file ? { file: { dataUrl, fileName: file.name } } : {}),
            }
          : {}),
      })
      notify(result?.message || 'Client billing saved.', 'success')
      onSaved()
      onClose()
    } catch (err: any) {
      setError(err?.message || 'The billing could not be saved. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const fieldStyles = phone ? { input: { minHeight: 48 } } : undefined
  const currencies = Array.from(new Set([currency, EDITION_DEFAULT_CURRENCY, 'USD', 'ZWG', 'ZAR'].filter(Boolean)))

  return (
    <BooksSheet opened={opened} onClose={onClose} title="Client billing" surface={surface}>
      <Stack gap="sm" p="md">
        <Text size="sm" c="dimmed">
          Who the job is billed to and the invoice made in {label === 'your accounts software' ? 'your accounts software' : label}. Add it at any time, also before sign-off.
          With an amount, the invoice is listed under Money in with this job. This does not send a bill from here, and it does not move the job.
        </Text>
        <TextInput
          label="Customer"
          value={clientName}
          onChange={(event) => setClientName(event.currentTarget.value)}
          maxLength={200}
          styles={fieldStyles}
        />
        <PhoneField
          surface={surface}
          label="Client mobile number"
          description="Optional. Used if the client is ever sent a bill from here."
          value={clientPhone}
          onChange={setClientPhone}
        />
        <Group grow align="flex-start" wrap={phone ? 'nowrap' : undefined}>
          <TextInput
            label="Amount to invoice the client"
            description={fixedAmount ? 'Already under Money in. Change it from the job price.' : undefined}
            type="number"
            min={0}
            placeholder="0.00"
            value={amount}
            disabled={fixedAmount}
            onChange={(event) => setAmount(event.currentTarget.value)}
            styles={fieldStyles}
          />
          <Select
            label="Currency"
            data={currencies}
            value={currency}
            disabled={fixedAmount}
            onChange={(value) => setCurrency(value || EDITION_DEFAULT_CURRENCY)}
            allowDeselect={false}
            comboboxProps={{ withinPortal: false }}
            styles={fieldStyles}
          />
        </Group>
        {providers.length === 0 ? (
          <Text size="sm">No accounts software is set up for client invoices here.</Text>
        ) : (
          <Select
            label="Made in"
            description="The accounts software that issued this invoice."
            placeholder={providers.length === 1 ? invoiceProviderLabel(providers[0]) : 'Choose the accounts software'}
            data={providers.map((value) => ({ value, label: invoiceProviderLabel(value) }))}
            value={provider || null}
            onChange={(value) => setPicked(value || '')}
            allowDeselect={false}
            comboboxProps={{ withinPortal: false }}
            styles={fieldStyles}
          />
        )}
        <TextInput
          label={JOB_INVOICE_REF_LABELS.external}
          description={`The number on the customer's or ${label} invoice, such as INV-0042.`}
          value={number}
          onChange={(event) => setNumber(event.currentTarget.value)}
          maxLength={40}
          styles={fieldStyles}
        />
        <TextInput
          label="Invoice id"
          description={`Optional. The id ${label} shows for this invoice.`}
          value={externalId}
          onChange={(event) => setExternalId(event.currentTarget.value)}
          maxLength={64}
          styles={fieldStyles}
        />
        <TextInput
          label={JOB_INVOICE_REF_LABELS.invoice}
          description="The receipt raised here for this job. It is kept for a later sync to your accounts software."
          value={refs.invoice}
          placeholder="Empty until a receipt is raised"
          readOnly
          styles={fieldStyles}
        />
        <FileButton onChange={setFile} accept="application/pdf">
          {(props) => (
            <Button {...props} variant="default" radius="xl" mih={phone ? 48 : undefined}>
              {file ? file.name : recorded?.filename ? `Replace ${recorded.filename}` : 'Upload the invoice PDF (optional)'}
            </Button>
          )}
        </FileButton>
        {error && (
          <Text size="sm" c="red">
            {error}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" radius="xl" mih={phone ? 48 : undefined} onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button radius="xl" mih={phone ? 48 : undefined} loading={busy} onClick={() => void save()}>
            Save billing
          </Button>
        </Group>
      </Stack>
    </BooksSheet>
  )
}
