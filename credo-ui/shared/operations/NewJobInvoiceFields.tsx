import { useState } from 'react'
import { Button, FileButton, Group, Stack, Text, TextInput } from '@mantine/core'
import { IconPlus } from '@tabler/icons-react'

import {
  JOB_INVOICE_REF_LABELS,
  invoiceProviderLabel,
  invoiceProviders,
} from '../../../src/config/jobClientInvoice'
import { STAGE_ATTACHMENT_MAX_BYTES } from '../../../src/config/stageAttachment'
import { ViewerFrame } from '../FileViewer'
import type { OperationsApi } from './operationsApi'
import { useConfiguredInvoiceProvider } from './useConfiguredInvoiceProvider'

/** The invoice made outside, typed while the job is made. Every field is optional: it can all be added later. */
export interface NewJobInvoiceValue {
  number: string
  file: File | null
}

export const EMPTY_NEW_JOB_INVOICE: NewJobInvoiceValue = { number: '', file: null }

export function newJobInvoiceProblem(value: NewJobInvoiceValue): string | null {
  if (value.file && !value.number.trim()) return `Enter the ${JOB_INVOICE_REF_LABELS.external.toLowerCase()} before attaching the invoice PDF.`
  if (value.file?.type && value.file.type !== 'application/pdf') return 'Choose the invoice as a PDF.'
  if (value.file && value.file.size > STAGE_ATTACHMENT_MAX_BYTES) return 'The invoice PDF must be 8 MB or smaller.'
  return null
}

/**
 * "Client invoice (optional)" on New job: the External invoice ref and the PDF from the configured accounts software
 * (Xero for now). It is saved on the job just made with the same call as Add client invoice on the job, so nothing
 * is typed twice later. Same block and words on both apps.
 */
export function NewJobInvoiceFields({
  value,
  onChange,
  surface,
  api,
}: {
  value: NewJobInvoiceValue
  onChange: (value: NewJobInvoiceValue) => void
  surface: 'portal' | 'phone'
  api: Pick<OperationsApi, 'moneyConnected'> | null | undefined
}) {
  const [open, setOpen] = useState(false)
  const providers = invoiceProviders()
  const { provider: configured } = useConfiguredInvoiceProvider(api, providers.length > 0)
  if (providers.length === 0) return null
  const provider = configured || (providers.length === 1 ? providers[0] : null)
  const label = provider ? invoiceProviderLabel(provider) : 'your accounts software'
  const phone = surface === 'phone'
  const summary = value.number.trim()
    ? `${JOB_INVOICE_REF_LABELS.external}: ${value.number.trim()}${value.file ? ` \u00b7 ${value.file.name}` : ''}`
    : ''
  // One button on the form; the fields are in a dialog (a sheet on the phone) and stay filled when it is closed.
  return (
    <Stack gap="xs" data-new-job-invoice>
      <Text fw={500}>Client invoice (optional)</Text>
      {summary && <Text size="sm">{summary}</Text>}
      <Button
        variant="light"
        radius="xl"
        mih={phone ? 48 : undefined}
        leftSection={<IconPlus size={phone ? 20 : 18} />}
        onClick={() => setOpen(true)}
      >
        {summary ? 'Edit client invoice' : 'Add client invoice'}
      </Button>
      <ViewerFrame opened={open} onClose={() => setOpen(false)} title="Client invoice (optional)" surface={surface}>
        <Stack gap="xs">
          <Text size="sm" c="dimmed">
            Already invoiced in {label}? Add its number and PDF now, or later with Add client invoice on the job. The invoice, job photos,
            purchase order and completion record can then be emailed together.
          </Text>
          <TextInput
            label={JOB_INVOICE_REF_LABELS.external}
            description={`The number in ${label}, such as INV-0042.`}
            value={value.number}
            maxLength={40}
            onChange={(event) => onChange({ ...value, number: event.currentTarget.value })}
            styles={phone ? { input: { minHeight: 48 } } : undefined}
          />
          <Group gap="xs">
            <FileButton onChange={(file) => onChange({ ...value, file })} accept="application/pdf">
              {(props) => (
                <Button {...props} variant="default" radius="xl" mih={phone ? 48 : undefined}>
                  {value.file ? value.file.name : 'Upload the invoice PDF'}
                </Button>
              )}
            </FileButton>
            {value.file && (
              <Button variant="subtle" radius="xl" mih={phone ? 48 : undefined} onClick={() => onChange({ ...value, file: null })}>
                Remove
              </Button>
            )}
          </Group>
          <Button radius="xl" mih={phone ? 48 : undefined} onClick={() => setOpen(false)}>
            Done
          </Button>
        </Stack>
      </ViewerFrame>
    </Stack>
  )
}

/**
 * Save the typed invoice on the job just made. A failure does not undo the job: it returns why, so the screen can
 * say "add it from the job".
 */
export async function recordNewJobInvoice(
  api: Pick<OperationsApi, 'recordClientInvoice' | 'moneyConnected'>,
  runId: string,
  value: NewJobInvoiceValue,
): Promise<{ saved: boolean; error?: string }> {
  const number = value.number.trim()
  if (!runId || !number) return { saved: false }
  try {
    const providers = invoiceProviders()
    const routes = await api.moneyConnected().catch(() => [])
    const held = routes.find((route) => route.capability === 'customer_invoicing')?.provider
    const provider = (providers as string[]).includes(String(held)) ? String(held) : providers.length === 1 ? providers[0] : undefined
    const dataUrl = value.file
      ? await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result || ''))
          reader.onerror = () => reject(new Error('The invoice PDF could not be read. Choose it again.'))
          reader.readAsDataURL(value.file as File)
        })
      : ''
    await api.recordClientInvoice(runId, {
      number,
      ...(provider ? { provider } : {}),
      ...(value.file ? { file: { dataUrl, fileName: value.file.name } } : {}),
    })
    return { saved: true }
  } catch (err: any) {
    return { saved: false, error: err?.message || 'The invoice could not be saved' }
  }
}
