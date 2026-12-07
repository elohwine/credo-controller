import { useState } from 'react'
import { Alert, Button, Card, Group, Modal, Select, Stack, Text } from '@mantine/core'
import { IconAlertCircle, IconUser, IconUsers } from '@tabler/icons-react'

export const UNASSIGN_JOB_WORKER = '__unassign_job_worker__'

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
}) {
  const [confirming, setConfirming] = useState(false)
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
      <Stack gap="sm">
        {heading}
        <Select
          label={firstAssignment ? 'Choose who does this job' : 'Move this job to someone else'}
          placeholder="Choose a team member"
          description={
            removingAssignment
              ? `${who} loses this job and its card, and any job record they were sent is withdrawn. The job goes back to the office as not assigned.`
              : firstAssignment
                ? 'Only active members who completed their invitation are listed. The job card goes to them, with the van they drive unless you picked another.'
                : 'Only active members who completed their invitation are listed, and Not assigned takes the worker off. The job card moves with the van they drive; the current step stays where it is.'
          }
          data={choices}
          value={value}
          onChange={onChange}
          searchable
          nothingFoundMessage="No enrolled members found"
          disabled={Boolean(loadError) || disabled}
          size={phone ? 'md' : 'sm'}
          styles={phone ? { input: { minHeight: 48 } } : undefined}
          comboboxProps={{ withinPortal: true }}
        />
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
          onClick={() => (removingAssignment ? setConfirming(true) : onSubmit())}
          style={target}
        >
          {removingAssignment ? 'Take them off this job' : firstAssignment ? 'Give them the job' : 'Move job'}
        </Button>
      </Stack>
      <Modal
        opened={confirming}
        onClose={() => setConfirming(false)}
        centered
        title={`Take ${who} off this job?`}
        zIndex={1000}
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
                onSubmit()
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
