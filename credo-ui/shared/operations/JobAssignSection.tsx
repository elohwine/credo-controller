import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Card, Group, Modal, Select, Stack, Text } from '@mantine/core'
import { IconAlertCircle, IconUser, IconUsers } from '@tabler/icons-react'
import { ViewerFrame } from '../FileViewer'
import { AssigneeSuggestions } from './AssigneeSuggestions'
import type { OperationsApi } from './operationsApi'

export const UNASSIGN_JOB_WORKER = '__unassign_job_worker__'

const ASSIGN_MOVE_HELP =
  'Only active members who completed their invitation are listed, and Not assigned takes the worker off. The job card moves with the van they drive; the current step stays where it is.'

/**
 * "Who does this job" at the top of a job, on the website and the phone. Everyone who opens the job
 * sees who has it. The picker is only for people the server lets choose or move the worker (owner and
 * admin, `POST /workflows/runs/{runId}/reassign`) while the job waits on a step; the caller decides
 * that with `canChange`. "Not assigned" takes the worker off after a confirm. Same words and place on
 * both apps; the phone passes `phone` for 48dp targets.
 */
export function JobAssignSection({
  firstAssignment,
  currentName,
  options,
  value,
  onChange,
  onSubmit,
  loading,
  disabled,
  error,
  loadError,
  onRetryLoad,
  canChange = true,
  phone = false,
  suggest,
}: {
  /** Nobody has the job: it waits for someone to be chosen. */
  firstAssignment: boolean
  /** The person on the job now, or nothing when nobody has it yet. */
  currentName?: string
  options: Array<{ value: string; label: string }>
  value: string | null
  onChange: (value: string | null) => void
  onSubmit: () => void
  loading?: boolean
  disabled?: boolean
  /** Why the last try failed, in plain words. Stays until the next try. */
  error?: string | null
  /** The team could not be loaded, so nobody can be chosen. */
  loadError?: string | null
  onRetryLoad?: () => void
  /** False: only say who has the job. */
  canChange?: boolean
  phone?: boolean
  /** The site and day of the job, so the list can say who is close and free. Left out: no list. */
  suggest?: {
    api: OperationsApi | null
    storeNumber?: string
    location?: string
    date?: string
    excludeRunId?: string
    need?: string
    /** Said above the list, such as "Materials are not confirmed yet." */
    materialsNote?: string
    /** The people the picker offers, by user id. */
    allowedUserIds?: string[]
  }
}) {
  const [confirming, setConfirming] = useState(false)
  const [open, setOpen] = useState(false)
  const submitted = useRef(false)
  const surface = phone ? 'phone' : 'portal'
  // The dialog closes by itself once the move went through; a failure keeps it open with the reason.
  useEffect(() => {
    if (submitted.current && !loading) {
      submitted.current = false
      if (!error) setOpen(false)
    }
  }, [loading, error])
  const submit = () => {
    submitted.current = true
    onSubmit()
  }
  const target = phone ? { minHeight: 48 } : undefined
  const canUnassign = Boolean(currentName) && !firstAssignment
  const choices = canUnassign ? [{ value: UNASSIGN_JOB_WORKER, label: 'Not assigned' }, ...options] : options
  const removingAssignment = value === UNASSIGN_JOB_WORKER
  const who = currentName || 'The worker'

  const heading = (
    <Group gap="sm" wrap="nowrap" align="center">
      {phone ? <IconUser size={24} /> : <IconUser size={18} />}
      <Stack gap={0} style={{ minWidth: 0 }}>
        <Text fw={500}>Who does this job</Text>
        <Text size="sm" c="dimmed">
          {currentName ? `Now: ${currentName}` : 'Not assigned'}
        </Text>
      </Stack>
    </Group>
  )

  if (!canChange) {
    return (
      <Card withBorder radius="md" padding="md" data-testid="job-assign-section">
        {heading}
      </Card>
    )
  }

  return (
    <Card withBorder radius="md" padding="md" data-testid="job-assign-section">
      <Group justify="space-between" align="center" wrap="nowrap" gap="sm">
        {heading}
        <Button
          radius="xl"
          variant="light"
          leftSection={<IconUsers size={phone ? 24 : 16} />}
          onClick={() => setOpen(true)}
          style={target}
          data-testid="job-assign-open"
        >
          {firstAssignment ? 'Choose a worker' : 'Change worker'}
        </Button>
      </Group>
      <ViewerFrame opened={open} onClose={() => setOpen(false)} title="Who does this job" surface={surface}>
        <Stack gap="sm">
          <Text size="sm" c="dimmed">
            {currentName ? `Now: ${currentName}` : 'Not assigned'}
          </Text>
          <Select
            label={firstAssignment ? 'Choose who does this job' : 'Move this job to someone else'}
            placeholder="Choose a team member"
            description={
              removingAssignment
                ? `${who} loses this job and its card, and any job record they were sent is withdrawn. The job goes back to the office as not assigned.`
                : firstAssignment
                  ? 'Only active members who completed their invitation are listed. The job card goes to them, with the van they drive unless you picked another.'
                  : ASSIGN_MOVE_HELP
            }
            data={choices}
            value={value}
            onChange={onChange}
            searchable
            nothingFoundMessage="No enrolled members found"
            disabled={Boolean(loadError) || disabled}
            size={phone ? 'md' : 'sm'}
            styles={phone ? { input: { minHeight: 48 } } : undefined}
            comboboxProps={{ withinPortal: true, zIndex: 2600 }}
          />
          {suggest && !removingAssignment && (
            <AssigneeSuggestions
              api={suggest.api}
              surface={surface}
              storeNumber={suggest.storeNumber}
              location={suggest.location}
              date={suggest.date}
              excludeRunId={suggest.excludeRunId}
              need={suggest.need}
              note={suggest.materialsNote}
              allowedUserIds={suggest.allowedUserIds}
              selectedUserId={value ? value.replace(/^member:/, '') : null}
              onPick={(userId) => {
                const option = options.find((item) => item.value === userId || item.value === `member:${userId}`)
                if (option) onChange(option.value)
              }}
            />
          )}
          {loadError && (
            <Alert color="red" icon={<IconAlertCircle size={16} />}>
              <Text size="sm">{loadError}</Text>
              {onRetryLoad && (
                <Button variant="light" size="xs" mt="xs" radius="xl" style={target} onClick={onRetryLoad}>
                  Retry loading team
                </Button>
              )}
            </Alert>
          )}
          {error && (
            <Alert color="red" icon={<IconAlertCircle size={16} />} title="Could not move this job">
              <Text size="sm">{error}</Text>
            </Alert>
          )}
          <Button
            fullWidth
            radius="xl"
            variant="light"
            color={removingAssignment ? 'red' : undefined}
            leftSection={<IconUsers size={phone ? 24 : 16} />}
            loading={loading}
            disabled={!value || Boolean(loadError) || disabled}
            onClick={() => (removingAssignment ? setConfirming(true) : submit())}
            style={target}
          >
            {removingAssignment ? 'Take them off this job' : firstAssignment ? 'Give them the job' : 'Move job'}
          </Button>
        </Stack>
      </ViewerFrame>
      <Modal
        opened={confirming}
        onClose={() => setConfirming(false)}
        centered
        title={`Take ${who} off this job?`}
        zIndex={2700}
      >
        <Stack gap="md">
          <Text size="sm">
            They lose the job and its card in their Inbox, and any job record they were sent is withdrawn. The job shows
            as not assigned and goes back to the office. The next person you choose carries on from the step it is on.
          </Text>
          <Group justify="flex-end" gap="sm">
            <Button variant="default" radius="xl" style={target} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              color="red"
              radius="xl"
              style={target}
              loading={loading}
              onClick={() => {
                setConfirming(false)
                submit()
              }}
            >
              Take them off
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Card>
  )
}
