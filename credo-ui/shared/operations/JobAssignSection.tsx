import { Alert, Button, Card, Select, Stack, Text } from '@mantine/core'
import { IconAlertCircle, IconUsers } from '@tabler/icons-react'

export const UNASSIGN_JOB_WORKER = '__unassign_job_worker__'

/**
 * "Who does this job" at the top of a job, on the website and the phone. Only shown to people the
 * server lets choose or move the worker (owner and admin, `POST /workflows/runs/{runId}/reassign`);
 * the caller decides that. Same words and place on both apps; the phone passes `phone` for 48dp targets.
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
  phone = false,
}: {
  /** The job is waiting for its first person (pause `await_assignment`). */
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
  phone?: boolean
}) {
  const target = phone ? { minHeight: 48 } : undefined
  const canUnassign = Boolean(currentName) && !firstAssignment
  const choices = canUnassign
    ? [...options, { value: UNASSIGN_JOB_WORKER, label: 'No worker — remove assignment' }]
    : options
  const removingAssignment = value === UNASSIGN_JOB_WORKER
  return (
    <Card withBorder radius="md" padding="md" data-testid="job-assign-section">
      <Stack gap="sm">
        <Stack gap={2}>
          <Text fw={500}>Who does this job</Text>
          <Text size="sm" c="dimmed">
            {currentName ? `Now: ${currentName}` : 'Nobody yet'}
          </Text>
        </Stack>
        <Select
          label={firstAssignment ? 'Choose who does this job' : 'Move this job to someone else'}
          placeholder="Choose a team member"
          description={
            removingAssignment
              ? 'The worker will lose access to this job. Any issued job assignment record will be revoked; the job stays at its current step.'
              : firstAssignment
                ? 'Only active members who completed their invitation are listed. The job card goes to them, with the van they drive unless you picked another.'
                : 'Only active members who completed their invitation are listed. The job card moves to them with the van they drive; the current step stays where it is.'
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
          leftSection={<IconUsers size={phone ? 24 : 16} />}
          loading={loading}
          disabled={!value || Boolean(loadError) || disabled}
          onClick={onSubmit}
          style={target}
        >
          {removingAssignment ? 'Remove assignment' : firstAssignment ? 'Give them the job' : 'Move job'}
        </Button>
      </Stack>
    </Card>
  )
}
