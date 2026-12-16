import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Badge, Button, Checkbox, Group, NumberInput, Paper, Stack, Text } from '@mantine/core'
import { IconBriefcase, IconFileText, IconMail, IconRefresh } from '@tabler/icons-react'

import { AssigneePicker } from './AssigneeSuggestions'
import { materialsNotConfirmed } from './JobBrief'
import { JobScheduleFields } from './JobScheduleFields'
import { RelatedOpenLink } from './RelatedOpenLink'
import { fetchFileForOpen, reserveFileTab, showFileInTab } from '../fileData'
import { enrolledJobMembers } from '../jobPeople'
import { readableDate, readableDateTime, type IntakeItem, type MailStatus, type OperationsApi } from './operationsApi'

/** How often an open page checks the mailbox status; the server itself reads mail every two minutes. */
const MAIL_REFRESH_MS = 60_000

export interface IncomingJobsMember {
  userId: string
  role: string
  displayName?: string
  phone?: string
  status?: string
  invitePending?: boolean
}

const FIELD_ROLES = ['field_worker', 'technician', 'driver', 'inspector', 'dispatcher', 'supervisor']

/**
 * Jobs that came in by email or were saved by hand and are not booked yet. Booking one picks the
 * worker and the van, shows what else is booked for the store, and starts the job.
 */
export function IncomingJobs({
  api,
  surface,
  members,
  notify,
  onStarted,
  onOpenJob,
  onMailRead,
  refreshKey,
  /** Mailbox status only: the jobs themselves are listed with the other jobs. */
  mailboxOnly,
  /** Open the booking form for this one waiting job. */
  focusId,
}: {
  api: OperationsApi | null
  surface: 'portal' | 'phone'
  members: IncomingJobsMember[]
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
  onStarted?: (runId: string) => void
  /** Open a related booked job (possible repeat) without booking this one. */
  onOpenJob?: (runId: string) => void
  /** Called when the server has read new mail, so the jobs list can reload. */
  onMailRead?: () => void
  refreshKey?: number
  mailboxOnly?: boolean
  focusId?: string | null
}) {
  const [items, setItems] = useState<IntakeItem[]>([])
  const [mail, setMail] = useState<MailStatus | null>(null)
  const [mailUnknown, setMailUnknown] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [draft, setDraft] = useState<{ assigneeId: string | null; vanId: string | null; amount: number | string; confirmRepeat: boolean }>({
    assigneeId: null,
    vanId: null,
    amount: '',
    confirmRepeat: false,
  })
  const [starting, setStarting] = useState(false)
  const size = surface === 'phone' ? 'md' : 'sm'

  const names = useMemo(
    () =>
      Object.fromEntries(
        members.map((member) => [
          member.userId,
          member.displayName && !/^(organization owner|team member)$/i.test(member.displayName)
            ? member.displayName
            : member.phone || 'Team member',
        ]),
      ),
    [members],
  )
  const workers = useMemo(
    () =>
      enrolledJobMembers(members)
        .filter((member) => FIELD_ROLES.includes(member.role.toLowerCase()))
        .map((member) => ({ value: member.userId, label: `${names[member.userId]} (${member.role.replace(/_/g, ' ')})` })),
    [members, names],
  )

  const lastReadAt = useRef<string | null | undefined>(undefined)
  const onMailReadRef = useRef(onMailRead)
  onMailReadRef.current = onMailRead

  const load = useCallback(
    async (quiet = false) => {
      if (!api) return
      if (!quiet) setLoading(true)
      try {
        const [rows, checked] = await Promise.all([
          api.intakes(),
          api.mailStatus().then(
            (value) => ({ value }),
            () => null,
          ),
        ])
        setItems(rows.filter((item) => item.status !== 'assigned'))
        // A status check that failed says nothing about the mailbox: keep what was known, never "not connected".
        if (checked) setMail(checked.value)
        setMailUnknown(!checked)
        const status = checked ? checked.value : null
        setLoaded(true)
        // The server reads the mailbox on its own timer; when it has read again, the jobs list may have new jobs.
        const readAt = status?.connected ? status.lastReadAt || null : null
        if (lastReadAt.current !== undefined && readAt && readAt !== lastReadAt.current) onMailReadRef.current?.()
        lastReadAt.current = readAt
      } catch (error) {
        if (!quiet) notify(error instanceof Error ? error.message : 'Could not load incoming jobs', 'error')
      } finally {
        if (!quiet) setLoading(false)
      }
    },
    [api, notify],
  )

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') void load(true)
    }
    const timer = window.setInterval(refresh, MAIL_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [load])

  useEffect(() => {
    if (focusId) setOpen(focusId)
  }, [focusId])

  const needsMailboxSignIn = Boolean(mail?.connected && mail.signedIn === false)

  const signInToMailbox = async () => {
    if (!api) return
    setSyncing(true)
    try {
      window.location.assign((await api.mailSignIn()).url)
    } catch (error) {
      notify(error instanceof Error ? error.message : 'The mailbox sign-in could not be opened.', 'error')
      setSyncing(false)
    }
  }

  const syncJobsMail = async () => {
    if (!api) return
    if (needsMailboxSignIn) {
      await signInToMailbox()
      return
    }
    setSyncing(true)
    try {
      const result = await api.mailSync()
      if (result.error) {
        notify(result.error, 'error')
      } else {
        const parts: string[] = []
        const newJobs = (result.imported || 0) + (result.repeats || 0)
        if (newJobs) parts.push(`${newJobs} new job email(s)`)
        if (result.completionEmails) {
          parts.push(
            result.completionEmails === 1
              ? '1 completion email matched to a job'
              : `${result.completionEmails} completion emails matched to jobs`,
          )
        }
        notify(parts.length ? `${parts.join('; ')}. Jobs list refreshed.` : 'Mailbox read. No new jobs or completion emails.', 'success')
      }
      await load()
      // Always refresh the board: catch-up may have cleared a pause with no new intake rows.
      onMailRead?.()
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not sync jobs mail', 'error')
    } finally {
      setSyncing(false)
    }
  }

  const openAttachment = async (item: IntakeItem, attachmentId: string) => {
    if (!api) return
    const tab = reserveFileTab()
    try {
      showFileInTab(tab, await fetchFileForOpen(api.intakeAttachment(item.id, attachmentId)))
    } catch (error) {
      try {
        tab?.close()
      } catch {
        /* a blocked tab cannot be closed */
      }
      notify(error instanceof Error ? error.message : 'Could not open the document', 'error')
    }
  }

  const startJob = async (item: IntakeItem) => {
    if (!api || !draft.assigneeId) {
      notify('Choose who goes out first.', 'info')
      return
    }
    setStarting(true)
    try {
      const amount = Number(draft.amount)
      const result = await api.assignIntake(item.id, {
        assigneeId: draft.assigneeId,
        ...(draft.vanId ? { vanId: draft.vanId } : {}),
        ...(Number.isFinite(amount) && amount > 0 ? { amount } : {}),
        ...(item.duplicateOf ? { confirmRepeat: draft.confirmRepeat } : {}),
      })
      notify('Job booked. The worker has it in their inbox.', 'success')
      setOpen(null)
      await load()
      if (result.runId) onStarted?.(result.runId)
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not book the job', 'error')
    } finally {
      setStarting(false)
    }
  }

  return (
    <Stack gap="sm">
      {!focusId && <Group justify="space-between" wrap="wrap" align="center">
        <Stack gap={2} style={{ flex: '1 1 220px', minWidth: 0 }}>
          <Text size="sm" c="dimmed">
            {needsMailboxSignIn
              ? `Sign in as ${mail?.mailbox || 'the jobs mailbox'} so jobs sent by email come in.`
              : mail?.connected
                ? `Jobs mailbox ${mail.mailbox}. Sync jobs reads new emails and matches completion reports to open jobs.`
                : mailUnknown
                  ? 'Could not check the jobs mailbox just now. Tap Refresh to try again.'
                  : 'The jobs mailbox is not connected yet. Jobs added by hand go straight onto the Jobs list.'}
          </Text>
          {mail?.connected && !needsMailboxSignIn && (
            <Text size="sm">Last sync {readableDateTime(mail.lastReadAt, mail.mailbox)}</Text>
          )}
        </Stack>
        <Group gap="xs" wrap="wrap">
          {mail?.connected && (
            <Button size={size} variant={needsMailboxSignIn ? 'filled' : 'light'} leftSection={<IconMail size={18} />} loading={syncing} onClick={() => void (needsMailboxSignIn ? signInToMailbox() : syncJobsMail())}>
              {needsMailboxSignIn ? 'Sign in' : 'Sync jobs'}
            </Button>
          )}
          <Button size={size} variant="subtle" leftSection={<IconRefresh size={18} />} loading={loading} onClick={() => void load()}>
            Refresh
          </Button>
        </Group>
      </Group>}
      {!focusId && mail?.lastError && !needsMailboxSignIn && (
        <Alert color="orange" variant="light" title="The mailbox could not be read">
          {mail.lastError}
        </Alert>
      )}
      {(mailboxOnly ? [] : items.filter((item) => !focusId || item.id === focusId)).map((item) => {
        const payload = item.payload
        const needsAmount = !(Number(payload.amount) > 0)
        const isOpen = open === item.id
        return (
          <Paper key={item.id} withBorder radius="md" p="md">
            <Group gap={6} mb={6}>
              <Badge variant="light" color={payload.sourceType === 'email' ? 'blue' : payload.sourceType === 'import' ? 'cyan' : 'gray'} leftSection={payload.sourceType === 'email' ? <IconMail size={12} /> : undefined}>
                {payload.sourceType === 'email' ? 'From email' : payload.sourceType === 'import' ? 'From the old system' : 'Added by hand'}
              </Badge>
              {item.duplicateOf && (
                <Badge variant="light" color="red">
                  Possible repeat
                </Badge>
              )}
              {payload.callOut && (
                <Badge variant="filled" color="red">
                  Urgent
                </Badge>
              )}
              {item.status === 'assigning' && (
                <Badge variant="light" color="yellow">
                  Being booked
                </Badge>
              )}
              <Text size="xs" c="dimmed">
                {readableDate(item.createdAt)}
              </Text>
            </Group>
            <Text fw={500}>{[payload.storeNumber ? `Store ${payload.storeNumber}` : 'No store number', payload.poNumber ? `PO ${payload.poNumber}` : ''].filter(Boolean).join(' · ')}</Text>
            <Text size="sm" lineClamp={3}>
              {payload.description}
            </Text>
            <Text size="xs" c="dimmed">
              {[payload.clientName, payload.location, payload.scheduledDate ? `wanted ${readableDate(payload.scheduledDate)}` : ''].filter(Boolean).join(' · ')}
            </Text>
            {payload.sourceType === 'import' && (payload.importedWorkerName || payload.importedDetails?.oldStatus) && (
              <Text size="xs" c="dimmed">
                {[payload.importedDetails?.oldStatus ? `Old system: ${payload.importedDetails.oldStatus}` : '', payload.importedWorkerName ? `worker ${payload.importedWorkerName}` : ''].filter(Boolean).join(' · ')}
              </Text>
            )}
            {payload.sourceSubject && (
              <Text size="xs" c="dimmed" lineClamp={1}>
                Email: {payload.sourceSubject}
                {payload.sourceSender ? ` (${payload.sourceSender})` : ''}
              </Text>
            )}
            {item.attachments.length > 0 && (
              <Group gap={4} mt={6}>
                {item.attachments.map((attachment) => (
                  <Button
                    key={attachment.id}
                    size={surface === 'phone' ? 'sm' : 'compact-sm'}
                    variant="subtle"
                    leftSection={<IconFileText size={16} />}
                    onClick={() => void openAttachment(item, attachment.id)}
                  >
                    {attachment.filename}
                  </Button>
                ))}
              </Group>
            )}
            {item.status === 'pending' && !isOpen && (
              <Group justify="flex-end" mt="sm">
                <Button
                  size={size}
                  radius="xl"
                  leftSection={<IconBriefcase size={18} />}
                  onClick={() => {
                    setOpen(item.id)
                    setDraft({ assigneeId: null, vanId: payload.vanId || null, amount: needsAmount ? '' : payload.amount, confirmRepeat: false })
                  }}
                >
                  Book this job
                </Button>
              </Group>
            )}
            {isOpen && (
              <Stack gap="sm" mt="sm">
                {item.duplicateOf && (
                  <Alert color="red" variant="light" title="This may already be booked">
                    <Stack gap="xs">
                      <Text size="sm">
                        Store {payload.storeNumber} already has job {payload.poNumber}. Open the other booking to compare before booking it again.
                      </Text>
                      {item.duplicateTarget && (
                        <RelatedOpenLink
                          label={`Open ${item.duplicateTarget.reference}`}
                          surface={surface}
                          onOpen={() => {
                            const target = item.duplicateTarget!
                            if (target.kind === 'job') {
                              if (onOpenJob) onOpenJob(target.id)
                              else onStarted?.(target.id)
                              return
                            }
                            setOpen(target.id)
                          }}
                        />
                      )}
                      <Checkbox
                        size={size}
                        label="I checked: this is a separate job"
                        checked={draft.confirmRepeat}
                        onChange={(event) => setDraft({ ...draft, confirmRepeat: event.currentTarget.checked })}
                      />
                    </Stack>
                  </Alert>
                )}
                <AssigneePicker
                  api={api}
                  surface={surface}
                  label="Who goes out"
                  placeholder={workers.length ? 'Choose a worker' : 'No field workers on the team yet'}
                  options={workers}
                  value={draft.assigneeId}
                  onChange={(value) => setDraft({ ...draft, assigneeId: value })}
                  storeNumber={payload.storeNumber || ''}
                  location={payload.location || ''}
                  date={payload.scheduledDate}
                  allowedUserIds={workers.map((worker) => worker.value)}
                  note={materialsNotConfirmed(payload) ? 'Materials are not confirmed yet.' : undefined}
                />
                <JobScheduleFields
                  api={api}
                  surface={surface}
                  storeNumber={payload.storeNumber || ''}
                  showStore={false}
                  showCallOut={false}
                  vanId={draft.vanId}
                  onVan={(van) => setDraft({ ...draft, vanId: van?.id || null })}
                  date={payload.scheduledDate}
                  assigneeId={draft.assigneeId}
                  names={names}
                  excludeIntakeId={item.id}
                />
                {needsAmount && (
                  <NumberInput
                    size={size}
                    label={`Amount to invoice the client (${payload.currency})`}
                    description="The email did not say. The client is billed this after sign-off."
                    min={0}
                    value={draft.amount}
                    onChange={(value) => setDraft({ ...draft, amount: value })}
                  />
                )}
                <Group justify="flex-end">
                  <Button size={size} variant="default" radius="xl" onClick={() => setOpen(null)}>
                    Cancel
                  </Button>
                  <Button
                    size={size}
                    radius="xl"
                    loading={starting}
                    disabled={!draft.assigneeId || (Boolean(item.duplicateOf) && !draft.confirmRepeat)}
                    onClick={() => void startJob(item)}
                  >
                    Start job
                  </Button>
                </Group>
              </Stack>
            )}
          </Paper>
        )
      })}
    </Stack>
  )
}
