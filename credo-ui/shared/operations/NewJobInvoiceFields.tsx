import { Button, FileButton, Group, Stack, Text, TextInput } from '@mantine/core'

import type { OutsideInvoiceInput, InvoiceProvider } from '../../../src/config/jobClientInvoice'
import { invoiceProviderLabel } from '../../../src/config/jobClientInvoice'
import { STAGE_ATTACHMENT_MAX_BYTES } from '../../../src/config/stageAttachment'

export interface NewJobInvoiceDraft {
  number: string
  externalId: string
  file: File | null
}

export const EMPTY_NEW_JOB_INVOICE_DRAFT: NewJobInvoiceDraft = {
  number: '',
  externalId: '',
  file: null,
}

export function NewJobInvoiceFields({
  draft,
  onChange,
  provider,
  loading,
  setupError,
  surface,
}: {
  draft: NewJobInvoiceDraft
  onChange: (draft: NewJobInvoiceDraft) => void
  provider: InvoiceProvider | null
  loading: boolean
  setupError: string | null
  surface: 'portal' | 'phone'
}) {
  const phone = surface === 'phone'
  const fieldStyles = phone ? { input: { minHeight: 48 } } : undefined

  return (
    <Stack gap="xs">
      <Text fw={600}>Client invoice from your accounts software (optional)</Text>
      <Text size="sm" c="dimmed">
        Link an invoice already made in {provider ? invoiceProviderLabel(provider) : 'your accounts software'} to this job.
        Add its PDF now or later. The invoice, job photos, purchase order and completion record can be emailed together.
      </Text>
      {loading ? (
        <Text size="sm" c="dimmed">Loading the organisation’s customer-invoice setup…</Text>
      ) : setupError ? (
        <Text size="sm" c="red">{setupError}</Text>
      ) : !provider ? (
        <Text size="sm" c="dimmed">
          Configure a customer-invoice provider under Money → Connected to link an outside invoice.
        </Text>
      ) : (
        <>
          <Text size="sm" c="dimmed">Configured provider: {invoiceProviderLabel(provider)}</Text>
          <TextInput
            label="External invoice ref"
            description={`The number on the ${invoiceProviderLabel(provider)} invoice.`}
            value={draft.number}
            maxLength={40}
            onChange={(event) => onChange({ ...draft, number: event.currentTarget.value })}
            styles={fieldStyles}
          />
          <TextInput
            label="Invoice id (optional)"
            description={`The id ${invoiceProviderLabel(provider)} shows for this invoice.`}
            value={draft.externalId}
            maxLength={64}
            onChange={(event) => onChange({ ...draft, externalId: event.currentTarget.value })}
            styles={fieldStyles}
          />
          <Group>
            <FileButton onChange={(file) => onChange({ ...draft, file })} accept="application/pdf">
              {(props) => (
                <Button {...props} variant="default" radius="xl" mih={phone ? 48 : undefined}>
                  {draft.file ? draft.file.name : 'Attach invoice PDF (optional)'}
                </Button>
              )}
            </FileButton>
            {draft.file && (
              <Button variant="subtle" radius="xl" onClick={() => onChange({ ...draft, file: null })}>
                Remove PDF
              </Button>
            )}
          </Group>
        </>
      )}
    </Stack>
  )
}

export async function newJobClientInvoiceInput(
  provider: InvoiceProvider | null,
  draft: NewJobInvoiceDraft,
): Promise<(OutsideInvoiceInput & { provider: InvoiceProvider; number: string }) | undefined> {
  const number = draft.number.trim()
  if (!number && !draft.file) return undefined
  if (!provider) throw new Error('Configure the customer-invoice provider before linking an outside invoice.')
  if (!number) throw new Error('Enter the External invoice ref before attaching the invoice PDF.')
  if (draft.file?.type && draft.file.type !== 'application/pdf') throw new Error('Choose an invoice PDF.')
  if (draft.file && draft.file.size > STAGE_ATTACHMENT_MAX_BYTES) throw new Error('The invoice PDF must be 8 MB or smaller.')

  const file = draft.file
  const dataUrl = file
    ? await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result || ''))
        reader.onerror = () => reject(new Error('The invoice PDF could not be read. Choose it again.'))
        reader.readAsDataURL(file)
      })
    : undefined

  return {
    provider,
    number,
    ...(draft.externalId.trim() ? { externalId: draft.externalId.trim() } : {}),
    ...(dataUrl && file ? { file: { dataUrl, fileName: file.name } } : {}),
  }
}
