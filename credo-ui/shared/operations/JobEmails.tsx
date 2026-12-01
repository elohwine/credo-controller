import { useCallback, useEffect, useState } from 'react'
import { Anchor, Badge, Button, Drawer, Group, Paper, Stack, Switch, Text, Textarea } from '@mantine/core'
import { IconArrowBackUp, IconMail, IconSend } from '@tabler/icons-react'

import { emailSubjectLine } from '../../../src/config/fieldJobSource'
import { formatMailTime, mailboxClock, type MailClock } from '../../../src/services/integrations/mailClock'

import type { MailMessage, OperationsApi } from './operationsApi'

/** Longer bodies fold to this many lines until "Read all" is pressed. */
const FOLDED_LINES = 8

function sentAt(value: string, clock: MailClock | null): string {
  return formatMailTime(value, clock)
}

function fromLine(message: Pick<MailMessage, 'direction' | 'sender'>): string {
  if (message.direction === 'out') return 'Sent from the jobs mailbox'
  return message.sender ? `From ${message.sender}` : 'Email'
}

function EmailBody({ text, surface }: { text?: string; surface: 'portal' | 'phone' }) {
  const [all, setAll] = useState(false)
  const body = String(text || '').trim()
  if (!body) return <Text size="sm" c="dimmed">No text in this email.</Text>
  const long = body.split('\n').length > FOLDED_LINES || body.length > 700
  return (
    <Stack gap={4}>
      <Text size="sm" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }} lineClamp={long && !all ? FOLDED_LINES : undefined}>
        {body}
      </Text>
      {long && (
        <Button
          variant="subtle"
          size={surface === 'phone' ? 'md' : 'compact-sm'}
          style={{ alignSelf: 'flex-start', minHeight: surface === 'phone' ? 48 : undefined }}
          onClick={() => setAll(!all)}
          aria-expanded={all}
        >
          {all ? 'Show less' : 'Read all'}
        </Button>
      )}
    </Stack>
  )
}

function EmailCard({ message, surface, clock }: { message: MailMessage; surface: 'portal' | 'phone'; clock: MailClock | null }) {
  return (
    <Paper withBorder radius="md" p="sm" bg={message.direction === 'out' ? 'var(--mantine-color-default-hover)' : undefined}>
      <Group justify="space-between" gap="xs" wrap="nowrap" align="flex-start">
        <Stack gap={0} style={{ minWidth: 0 }}>
          <Text size="xs" c="dimmed" truncate>
            {fromLine(message)}
          </Text>
          {message.subject && (
            <Text size="sm" fw={500} lineClamp={2}>
              {message.subject}
            </Text>
          )}
        </Stack>
        <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
          {sentAt(message.receivedAt, clock)}
        </Text>
      </Group>
      <Stack gap={4} mt={6}>
        <EmailBody text={message.bodyText} surface={surface} />
        {message.webLink && (
          <Anchor size="xs" href={message.webLink} target="_blank" rel="noreferrer">
            Open in Outlook
          </Anchor>
        )}
      </Stack>
    </Paper>
  )
}

/**
 * The emails on an emailed job, the same on both apps. `original` is the email that asked for
 * the job, shown as its description. `thread` is every email in the conversation, oldest first,
 * with a reply sent from the jobs mailbox for whoever books jobs.
 */
export function JobEmails({
  api,
  surface,
  intakeId,
  view,
  canReply,
  fallback,
  notify,
}: {
  api: OperationsApi | null
  surface: 'portal' | 'phone'
  intakeId?: string
  view: 'original' | 'thread'
  canReply: boolean
  /** What the job itself kept, for jobs saved before emails were kept on the job. */
  fallback?: { subject?: string; sender?: string; body?: string; receivedAt?: string }
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
}) {
  const [thread, setThread] = useState<MailMessage[] | null>(null)
  const [replyOpen, setReplyOpen] = useState(false)
  const [text, setText] = useState('')
  const [replyAll, setReplyAll] = useState(false)
  const [sending, setSending] = useState(false)
  const [clock, setClock] = useState<MailClock | null>(null)
  const size = surface === 'phone' ? 'md' : 'sm'

  const load = useCallback(async () => {
    if (!api || !intakeId) {
      setThread([])
      return
    }
    try {
      setThread(await api.intakeThread(intakeId))
    } catch {
      setThread([])
    }
  }, [api, intakeId])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!api) return
    api.mailStatus().then((status) => setClock(status.mailbox ? mailboxClock(status.mailbox) : null)).catch(() => undefined)
  }, [api])

  const send = async () => {
    if (!api || !intakeId) return
    if (!text.trim()) {
      notify('Write the answer first.', 'info')
      return
    }
    setSending(true)
    try {
      const sent = await api.replyToIntakeThread(intakeId, { text: text.trim(), replyAll })
      setThread((current) => [...(current || []), sent])
      setText('')
      setReplyOpen(false)
      notify('Answer sent from the jobs mailbox.', 'success')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'The answer was not sent.', 'error')
    } finally {
      setSending(false)
    }
  }

  if (thread === null) return null
  const original = thread.find((message) => message.direction === 'in') || thread[0]
  const kept: MailMessage | undefined =
    original ||
    (fallback?.subject || fallback?.body
      ? {
          id: 'kept',
          direction: 'in',
          sender: fallback.sender,
          subject: fallback.subject,
          bodyText: fallback.body,
          receivedAt: fallback.receivedAt || '',
        }
      : undefined)

  if (view === 'original') {
    if (!kept) return null
    return (
      <Paper withBorder radius="md" p="md">
        <Group gap={6} mb={4} wrap="nowrap">
          <IconMail size={18} />
          <Text fw={500}>Original email</Text>
          {thread.length > 1 && (
            <Badge variant="light" size="sm">
              {thread.length} emails
            </Badge>
          )}
        </Group>
        <Text size="sm" fw={500} lineClamp={3}>
          {emailSubjectLine(kept.subject) || 'No subject'}
        </Text>
        <Text size="xs" c="dimmed" mb="xs">
          {[fromLine(kept), sentAt(kept.receivedAt, clock)].filter(Boolean).join(' · ')}
        </Text>
        <EmailBody text={kept.bodyText} surface={surface} />
        {kept.webLink && (
          <Anchor size="xs" href={kept.webLink} target="_blank" rel="noreferrer">
            Open in Outlook
          </Anchor>
        )}
      </Paper>
    )
  }

  if (!intakeId && !kept) return null
  const replyForm = (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        Goes from the jobs mailbox to {replyAll ? 'everyone on the latest email' : 'the person who sent the latest email'}, in the
        same conversation.
      </Text>
      <Textarea
        size={size}
        label="Your answer"
        autosize
        minRows={4}
        maxRows={12}
        maxLength={8000}
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
      />
      <Switch
        size={size}
        label="Reply to everyone on the email"
        checked={replyAll}
        onChange={(event) => setReplyAll(event.currentTarget.checked)}
      />
      <Group justify="flex-end">
        <Button size={size} variant="default" radius="xl" style={{ minHeight: surface === 'phone' ? 48 : undefined }} onClick={() => setReplyOpen(false)}>
          Cancel
        </Button>
        <Button
          size={size}
          radius="xl"
          leftSection={<IconSend size={18} />}
          loading={sending}
          style={{ minHeight: surface === 'phone' ? 48 : undefined }}
          onClick={() => void send()}
        >
          Send
        </Button>
      </Group>
    </Stack>
  )

  return (
    <Paper withBorder radius="md" p="md">
      <Group justify="space-between" mb="xs" wrap="nowrap">
        <Group gap={6} wrap="nowrap">
          <IconMail size={18} />
          <Text fw={500}>Email trail</Text>
        </Group>
        {canReply && intakeId && thread.length > 0 && !(surface === 'portal' && replyOpen) && (
          <Button
            size={size}
            variant="light"
            radius="xl"
            leftSection={<IconArrowBackUp size={18} />}
            style={{ minHeight: surface === 'phone' ? 48 : undefined, flexShrink: 0 }}
            onClick={() => setReplyOpen(true)}
          >
            Reply
          </Button>
        )}
      </Group>
      <Text size="xs" c="dimmed" mb="xs">
        Replies to this job stay here, in the order they were sent.
      </Text>
      <Stack gap="xs">
        {(thread.length ? thread : kept ? [kept] : []).map((message) => (
          <EmailCard key={message.id} message={message} surface={surface} clock={clock} />
        ))}
        {thread.length === 0 && !kept && (
          <Text size="sm" c="dimmed">
            No emails are kept on this job.
          </Text>
        )}
      </Stack>
      {surface === 'portal' && replyOpen && (
        <Paper withBorder radius="md" p="sm" mt="sm">
          {replyForm}
        </Paper>
      )}
      {surface === 'phone' && (
        <Drawer
          opened={replyOpen}
          onClose={() => setReplyOpen(false)}
          position="bottom"
          size="auto"
          radius="lg"
          styles={{ content: { borderRadius: '16px 16px 0 0', maxHeight: '92dvh' } }}
          title="Reply"
        >
          {replyForm}
        </Drawer>
      )}
    </Paper>
  )
}
