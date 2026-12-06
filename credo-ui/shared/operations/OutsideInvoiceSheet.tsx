import { useEffect, useState } from 'react'
import { Button, FileButton, Group, Select, Stack, Text, TextInput } from '@mantine/core'

import { invoiceProviderLabel, invoiceProviders } from '../../../src/config/jobClientInvoice'
import { STAGE_ATTACHMENT_MAX_BYTES } from '../../../src/config/stageAttachment'
import { BooksSheet } from '../books/BooksSheet'
import type { OperationsApi } from './operationsApi'

/**
 * The office records an invoice made in the accounts software on the client invoice step: which provider
 * made it, its number and the PDF. It does not send a bill from here. Same sheet on both apps.
 * "Made in" lists the accounts systems this edition offers for client invoices. Xero is one of them.
 */
export function OutsideInvoiceSheet({
  opened,
  onClose,
  surface,
  runId,
  api,
  notify,
  onSaved,
}: {
  opened: boolean
  onClose: () => void
  surface: 'portal' | 'phone'
  runId: string
  api: OperationsApi
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
  onSaved: () => void
}) {
  const phone = surface === 'phone'
  const providers = invoiceProviders()
  const [provider, setProvider] = useState('')
  const label = provider ? invoiceProviderLabel(provider) : 'your accounts software'
  const [number, setNumber] = useState('')
  const [externalId, setExternalId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!opened) return
    setProvider('')
    setNumber('')
    setExternalId('')
    setFile(null)
    setError(null)
  }, [opened])

  const save = async () => {
    if (!provider) {
      setError('Choose which provider made the invoice.')
      return
    }
    if (!number.trim()) {
      setError('Enter the invoice number.')
      return
    }
    if (!file || (file.type && file.type !== 'application/pdf')) {
      setError(`Choose the invoice PDF from ${label}.`)
      return
    }
    if (file.size > STAGE_ATTACHMENT_MAX_BYTES) {
      setError('The invoice PDF must be 8 MB or smaller.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result || ''))
        reader.onerror = () => reject(new Error('The invoice PDF could not be read. Choose it again.'))
        reader.readAsDataURL(file)
      })
      await api.recordClientInvoice(runId, {
        provider,
        number: number.trim(),
        ...(externalId.trim() ? { externalId: externalId.trim() } : {}),
        file: { dataUrl, fileName: file.name },
      })
      notify(`Invoice from ${label} recorded.`, 'success')
      onSaved()
      onClose()
    } catch (err: any) {
      setError(err?.message || 'The invoice could not be saved. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <BooksSheet opened={opened} onClose={onClose} title="Invoice from outside" surface={surface}>
      <Stack gap="sm" p="md">
        <Text size="sm" c="dimmed">
          {label === 'your accounts software' ? 'Your accounts software' : label} keeps the invoice. Record which one made it, its number and the PDF on this job. This does not send a bill from here, and it does not move the job.
        </Text>
        {providers.length === 0 ? (
          <Text size="sm">No accounts software is set up for client invoices here.</Text>
        ) : (
          <Select
            label="Made in"
            description="The accounts software that issued this invoice."
            placeholder="Choose the accounts software"
            data={providers.map((value) => ({ value, label: invoiceProviderLabel(value) }))}
            value={provider || null}
            onChange={(value) => setProvider(value || '')}
            allowDeselect={false}
            comboboxProps={{ withinPortal: false }}
            styles={phone ? { input: { minHeight: 48 } } : undefined}
            required
          />
        )}
        <TextInput
          label="Invoice number"
          description={`The number in ${label}, such as INV-0042.`}
          value={number}
          onChange={(event) => setNumber(event.currentTarget.value)}
          maxLength={40}
          required
        />
        <TextInput
          label="Invoice id"
          description={`Optional. The id ${label} shows for this invoice.`}
          value={externalId}
          onChange={(event) => setExternalId(event.currentTarget.value)}
          maxLength={64}
        />
        <FileButton onChange={setFile} accept="application/pdf">
          {(props) => (
            <Button {...props} variant="default" radius="xl" mih={phone ? 48 : undefined}>
              {file ? file.name : 'Choose the invoice PDF'}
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
            Save invoice
          </Button>
        </Group>
      </Stack>
    </BooksSheet>
  )
}
