import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Group, Loader, Stack, Text, TextInput, Textarea } from '@mantine/core'
import { IconFile, IconFileZip } from '@tabler/icons-react'

import {
  INVOICE_EMAIL_MAX_BYTES,
  invoiceEmailAddresses,
  type InvoiceEmailDraft,
} from '../../../src/config/jobInvoiceEmail'
import { BooksSheet } from '../books/BooksSheet'
import type { OperationsApi } from './operationsApi'

/** One file of the email, put together on the device from the job's evidence pack. */
export interface InvoiceEmailSheetFile {
  fileName: string
  dataUrl: string
  sizeBytes: number
}

const megabytes = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.ceil(bytes / 1024))} KB`

const newRequestId = () => `inv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

const sentWhen = (at: string) => {
  const date = new Date(at)
  return Number.isNaN(date.getTime())
    ? at
    : date.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/**
 * "Email the invoice" from a job: the invoice and the purchase order on their own, and the evidence
 * pack (every photo, document and the audit table) as one .zip, sent from the Microsoft 365 jobs
 * mailbox. The office only. Same sheet on the website and the phone.
 */
export function InvoiceEmailSheet({
  opened,
  onClose,
  surface,
  runId,
  api,
  makeFiles,
  notify,
  onSent,
}: {
  opened: boolean
  onClose: () => void
  surface: 'portal' | 'phone'
  runId: string
  api: Pick<OperationsApi, 'invoiceEmailDraft' | 'sendInvoiceEmail'>
  /** Builds the files from the job the person already has open. */
  makeFiles: () => Promise<{ files: InvoiceEmailSheetFile[]; missing: string[] }>
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
  onSent?: () => void
}) {
  const phone = surface === 'phone'
  const [draft, setDraft] = useState<InvoiceEmailDraft | null>(null)
  const [to, setTo] = useState('')
  const [cc, setCc] = useState('')
  const [subject, setSubject] = useState('')
  const [text, setText] = useState('')
  const [files, setFiles] = useState<InvoiceEmailSheetFile[] | null>(null)
  const [missing, setMissing] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestId = useRef(newRequestId())

  useEffect(() => {
    if (!opened || !runId) return
    let active = true
    requestId.current = newRequestId()
    setDraft(null)
    setFiles(null)
    setMissing([])
    setError(null)
    setLoading(true)
    api
      .invoiceEmailDraft(runId)
      .then((value) => {
        if (!active) return
        setDraft(value)
        setTo(value.to.join(', '))
        setCc('')
        setSubject(value.subject)
        setText(value.text)
      })
      .catch((err: any) => active && setError(err?.message || 'The email could not be prepared. Try again.'))
      .finally(() => active && setLoading(false))
    makeFiles()
      .then((made) => {
        if (!active) return
        setFiles(made.files)
        setMissing(made.missing)
      })
      .catch((err: any) => {
        if (!active) return
        setFiles([])
        setError(err?.message || 'The evidence pack could not be made.')
      })
    return () => {
      active = false
    }
    // makeFiles changes on every render of the job sheet; the files are made once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, runId, api])

  const total = (files || []).reduce((sum, file) => sum + file.sizeBytes, 0)
  const tooBig = total > INVOICE_EMAIL_MAX_BYTES

  const send = async () => {
    const toList = invoiceEmailAddresses(to)
    const ccList = invoiceEmailAddresses(cc)
    const wrong = [...toList.invalid, ...ccList.invalid][0]
    if (wrong) return setError(`Check this address: ${wrong}`)
    if (toList.addresses.length === 0) return setError('Add who the invoice goes to.')
    if (!files?.length) return setError('There are no files to send.')
    setSending(true)
    setError(null)
    try {
      const sent = await api.sendInvoiceEmail(runId, {
        requestId: requestId.current,
        to: toList.addresses,
        ...(ccList.addresses.length ? { cc: ccList.addresses } : {}),
        subject: subject.trim(),
        text: text.trim(),
        files: files.map((file) => ({ name: file.fileName, dataUrl: file.dataUrl })),
      })
      notify(
        sent.alreadySent ? 'This email was already sent.' : `Invoice emailed to ${sent.to.join(', ')}.`,
        sent.alreadySent ? 'info' : 'success',
      )
      onSent?.()
      onClose()
    } catch (err: any) {
      setError(err?.message || 'The email was not sent. Try again.')
    } finally {
      setSending(false)
    }
  }

  const control = phone ? 'md' : 'sm'

  return (
    <BooksSheet opened={opened} onClose={() => !sending && onClose()} title="Email the invoice" surface={surface}>
      <Stack gap="sm" p="md">
        <Text size="sm" c="dimmed">
          The invoice and the purchase order go on their own, with the evidence pack: every photo, the job&apos;s
          documents and the history table, as one .zip.
        </Text>
        {loading && (
          <Group gap="xs">
            <Loader size="sm" />
            <Text size="sm">Getting the email ready…</Text>
          </Group>
        )}
        {draft && !draft.ready && (
          <Alert color="orange" variant="light">
            {draft.problem || 'The jobs mailbox cannot send yet.'} Use Integrations to connect or sign in to it.
          </Alert>
        )}
        {draft?.mailbox && (
          <Text size="sm">
            From <b>{draft.mailbox}</b>
          </Text>
        )}
        {draft && (
          <>
            <TextInput
              label="To"
              description="Separate addresses with commas."
              value={to}
              onChange={(event) => setTo(event.currentTarget.value)}
              size={control}
              required
            />
            <TextInput label="Cc" value={cc} onChange={(event) => setCc(event.currentTarget.value)} size={control} />
            <TextInput
              label="Subject"
              value={subject}
              onChange={(event) => setSubject(event.currentTarget.value)}
              maxLength={200}
              size={control}
            />
            <Textarea
              label="Message"
              value={text}
              onChange={(event) => setText(event.currentTarget.value)}
              autosize
              minRows={5}
              maxLength={8000}
              size={control}
            />
          </>
        )}
        <Stack gap={4}>
          <Text size="sm" fw={500}>
            Files
          </Text>
          {files === null ? (
            <Group gap="xs">
              <Loader size="sm" />
              <Text size="sm">Putting the evidence pack together…</Text>
            </Group>
          ) : (
            files.map((file) => (
              <Group key={file.fileName} gap="xs" wrap="nowrap" mih={phone ? 48 : undefined}>
                {/\.zip$/i.test(file.fileName) ? <IconFileZip size={phone ? 24 : 18} /> : <IconFile size={phone ? 24 : 18} />}
                <Text size="sm" style={{ flex: 1, minWidth: 0 }} truncate>
                  {file.fileName}
                </Text>
                <Text size="xs" c="dimmed">
                  {megabytes(file.sizeBytes)}
                </Text>
              </Group>
            ))
          )}
          {files && files.length > 0 && (
            <Text size="xs" c={tooBig ? 'red' : 'dimmed'}>
              {tooBig
                ? `The files come to ${megabytes(total)}; an email takes at most ${megabytes(INVOICE_EMAIL_MAX_BYTES)}. Download the evidence pack from History and share it another way.`
                : `${megabytes(total)} in all`}
            </Text>
          )}
          {missing.length > 0 && (
            <Text size="xs" c="orange">
              Could not be added: {missing.join(', ')}.
            </Text>
          )}
        </Stack>
        {(draft?.sent || []).length > 0 && (
          <Stack gap={2}>
            <Text size="sm" fw={500}>
              Sent before
            </Text>
            {draft!.sent
              .slice()
              .reverse()
              .map((item) => (
                <Text key={item.requestId} size="xs" c="dimmed">
                  {sentWhen(item.at)} to {item.to.join(', ')} · {item.files.length} file{item.files.length === 1 ? '' : 's'}
                </Text>
              ))}
          </Stack>
        )}
        {error && (
          <Text size="sm" c="red">
            {error}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" radius="xl" mih={phone ? 48 : undefined} onClick={onClose} disabled={sending}>
            Cancel
          </Button>
          <Button
            radius="xl"
            mih={phone ? 48 : undefined}
            loading={sending}
            disabled={!draft?.ready || !files?.length || tooBig || loading}
            onClick={() => void send()}
          >
            Send
          </Button>
        </Group>
      </Stack>
    </BooksSheet>
  )
}
