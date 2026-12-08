import { useEffect, useState } from 'react'
import { Button, FileButton, Group, Stack, Text, TextInput } from '@mantine/core'

import { invoiceProviderLabel, type JobClientInvoice } from '../../../src/config/jobClientInvoice'
import { STAGE_ATTACHMENT_MAX_BYTES } from '../../../src/config/stageAttachment'
import type { BooksApi } from '../books/booksApi'
import { BooksSheet } from '../books/BooksSheet'
import { useConfiguredInvoiceProvider } from './useConfiguredInvoiceProvider'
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
  books,
  invoice,
  notify,
  onSaved,
}: {
  opened: boolean
  onClose: () => void
  surface: 'portal' | 'phone'
  runId: string
  api: OperationsApi
  books: BooksApi | null
  invoice?: JobClientInvoice
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
  onSaved: () => void
}) {
  const phone = surface === 'phone'
  const configured = useConfiguredInvoiceProvider(books, opened)
  const provider = configured.provider
  const label = provider ? invoiceProviderLabel(provider) : 'your accounts software'
  const [number, setNumber] = useState('')
  const [externalId, setExternalId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!opened) return
    setNumber(invoice?.number || '')
    setExternalId(invoice?.externalId || '')
    setFile(null)
    setError(null)
  }, [opened, invoice?.number, invoice?.externalId])

  const save = async () => {
    if (!provider) {
      setError('Configure the customer-invoice provider under Money → Connected.')
      return
    }
    if (!number.trim()) {
      setError('Enter the invoice number.')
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
        : undefined
      await api.recordClientInvoice(runId, {
        provider,
        number: number.trim(),
        ...(externalId.trim() ? { externalId: externalId.trim() } : {}),
        ...(dataUrl && file ? { file: { dataUrl, fileName: file.name } } : {}),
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
          Link the invoice already made in {label} to this job. Its PDF, job photos, purchase order and completion record can be emailed together from the job.
        </Text>
        {configured.loading ? (
          <Text size="sm" c="dimmed">Loading the organisation’s customer-invoice setup…</Text>
        ) : configured.error ? (
          <Text size="sm" c="red">{configured.error}</Text>
        ) : !provider ? (
          <Text size="sm">Configure a customer-invoice provider under Money → Connected before linking an outside invoice.</Text>
        ) : (
          <Text size="sm">Configured provider: {invoiceProviderLabel(provider)}</Text>
        )}
        <TextInput
          label="External invoice ref"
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
              {file ? file.name : invoice?.filename ? `Replace ${invoice.filename}` : 'Attach invoice PDF (optional)'}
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
          <Button radius="xl" mih={phone ? 48 : undefined} loading={busy} disabled={configured.loading || !provider} onClick={() => void save()}>
            Save client invoice
          </Button>
        </Group>
      </Stack>
    </BooksSheet>
  )
}
