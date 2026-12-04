import { useEffect, useMemo, useState } from 'react'
import { Button, Card, Chip, Group, Stack, Text, Textarea, ThemeIcon } from '@mantine/core'
import {
  IconBell,
  IconBook,
  IconCash,
  IconCircleCheck,
  IconMail,
  IconNote,
  IconPencil,
  IconPhoto,
  IconPlus,
} from '@tabler/icons-react'

import type { JobAuditEntry, JobAuditKind, OperationsApi } from './operationsApi'

const KIND_LOOK: Record<JobAuditKind, { icon: typeof IconMail; color: string }> = {
  email: { icon: IconMail, color: 'credentis' },
  created: { icon: IconPlus, color: 'credentis' },
  edit: { icon: IconPencil, color: 'warning' },
  note: { icon: IconNote, color: 'credentis' },
  step: { icon: IconCircleCheck, color: 'success' },
  evidence: { icon: IconPhoto, color: 'gray' },
  money: { icon: IconCash, color: 'success' },
  books: { icon: IconBook, color: 'gray' },
  notice: { icon: IconBell, color: 'danger' },
}

const GROUPS: Array<{ value: string; label: string; kinds: JobAuditKind[] }> = [
  { value: 'all', label: 'All', kinds: [] },
  { value: 'email', label: 'Emails', kinds: ['email', 'created'] },
  { value: 'edit', label: 'Changes', kinds: ['edit'] },
  { value: 'note', label: 'Notes', kinds: ['note'] },
  { value: 'step', label: 'Steps', kinds: ['step', 'evidence'] },
  { value: 'other', label: 'Money and notices', kinds: ['money', 'books', 'notice'] },
]

const FIRST = 8

function when(at: string): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/**
 * What happened to a job, newest first: changes, notes, steps, photos, money and notices.
 * The worker on the job sees this. The email trail is left out for them. Notes are for the office.
 */
export function JobActivityLog({
  api,
  jobId,
  surface,
  refreshKey,
  canNote = true,
}: {
  api: OperationsApi | null
  jobId?: string
  surface: 'portal' | 'phone'
  /** Change it after a save on the job to read the history again. */
  refreshKey?: unknown
  /** The office writes notes. The worker on the job reads the history. */
  canNote?: boolean
}) {
  const [entries, setEntries] = useState<JobAuditEntry[] | null>(null)
  const [hidden, setHidden] = useState(false)
  const [group, setGroup] = useState('all')
  const [showAll, setShowAll] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [noteError, setNoteError] = useState('')
  const phone = surface === 'phone'

  useEffect(() => {
    if (!api || !jobId) return
    let live = true
    api
      .jobHistory(jobId)
      .then((items) => live && (setEntries(items), setHidden(false)))
      .catch((error: any) => {
        if (!live) return
        if (error?.status === 403 || error?.status === 401) setHidden(true)
        setEntries((current) => current || [])
      })
    return () => {
      live = false
    }
  }, [api, jobId, refreshKey])

  const kinds = GROUPS.find((item) => item.value === group)?.kinds || []
  const visible = useMemo(
    () => (entries || []).filter((entry) => kinds.length === 0 || kinds.includes(entry.kind)),
    [entries, kinds],
  )
  if (hidden || !api || !jobId) return null
  const shown = showAll ? visible : visible.slice(0, FIRST)
  const present = new Set((entries || []).map((entry) => entry.kind))

  const saveNote = async () => {
    const text = draft.trim()
    if (!text || saving) return
    setSaving(true)
    setNoteError('')
    try {
      await api.addJobNote(jobId, text)
      setDraft('')
      setEntries(await api.jobHistory(jobId))
      setGroup('all')
    } catch (error: any) {
      setNoteError(error?.message || 'The note was not saved.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card withBorder radius="md" padding={phone ? 'sm' : 'md'}>
      <Stack gap="sm">
        {canNote && (
          <>
            <Textarea
              label="Add a note"
              description="Kept with this job, with your name and the time."
              placeholder="For example: tiles are in the cage, collect before 10pm"
              value={draft}
              onChange={(event) => setDraft(event.currentTarget.value)}
              minRows={2}
              maxLength={1000}
              radius={phone ? 'md' : 'sm'}
            />
            {noteError && (
              <Text size="sm" c="danger">
                {noteError}
              </Text>
            )}
            <Button
              radius="xl"
              variant="light"
              mih={phone ? 48 : undefined}
              loading={saving}
              disabled={!draft.trim()}
              onClick={() => void saveNote()}
            >
              Add note
            </Button>
          </>
        )}
        <Group justify="space-between" align="center" wrap="wrap" gap="xs">
          <Text fw={500} size={phone ? 'md' : 'sm'}>
            What happened
          </Text>
          {entries && entries.length > 0 && (
            <Text size="xs" c="dimmed">
              {entries.length} {entries.length === 1 ? 'entry' : 'entries'}
            </Text>
          )}
        </Group>
        {entries && entries.length > 0 && (
          <Chip.Group value={group} onChange={(value) => (setGroup(String(value)), setShowAll(false))}>
            <Group gap={6} wrap="wrap">
              {GROUPS.filter((item) => item.value === 'all' || item.kinds.some((kind) => present.has(kind))).map((item) => (
                <Chip key={item.value} value={item.value} size={phone ? 'md' : 'xs'} radius="xl" variant="light">
                  {item.label}
                </Chip>
              ))}
            </Group>
          </Chip.Group>
        )}
        {entries === null && (
          <Text size="sm" c="dimmed">
            Reading the history…
          </Text>
        )}
        {entries && visible.length === 0 && (
          <Text size="sm" c="dimmed">
            Nothing recorded here yet.
          </Text>
        )}
        <Stack gap={0}>
          {shown.map((entry) => {
            const look = KIND_LOOK[entry.kind] || KIND_LOOK.step
            const Icon = look.icon
            return (
              <Group
                key={entry.id}
                wrap="nowrap"
                align="flex-start"
                gap="sm"
                py={phone ? 10 : 6}
                style={{ minHeight: phone ? 56 : undefined, borderBottom: '1px solid var(--mantine-color-default-border)' }}
              >
                <ThemeIcon variant="light" color={look.color} radius="xl" size={phone ? 36 : 28}>
                  <Icon size={phone ? 20 : 16} />
                </ThemeIcon>
                <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
                  <Text size="sm" fw={500}>
                    {entry.title}
                  </Text>
                  {entry.detail && (
                    <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
                      {entry.detail}
                    </Text>
                  )}
                  <Text size="xs" c="dimmed">
                    {[entry.by, when(entry.at)].filter(Boolean).join(' · ')}
                  </Text>
                </Stack>
              </Group>
            )
          })}
        </Stack>
        {visible.length > FIRST && (
          <Button
            variant="subtle"
            radius="xl"
            size={phone ? 'md' : 'xs'}
            mih={phone ? 48 : undefined}
            onClick={() => setShowAll((value) => !value)}
          >
            {showAll ? 'Show fewer' : `Show all ${visible.length}`}
          </Button>
        )}
      </Stack>
    </Card>
  )
}
