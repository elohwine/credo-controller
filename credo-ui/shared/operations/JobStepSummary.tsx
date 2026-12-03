import { Paper, Stack, Text } from '@mantine/core'

import { JOB_OPEN_HINT } from './orgSwitchCopy'

/**
 * The job card in an inbox: the step waiting, what it asks, and who the person acts for. The step
 * itself is done inside the job, so there are no Details or History tabs here. The phone and the
 * website show this same card above one "Open job" button.
 */
export function JobStepSummary({
  step,
  explanation,
  forOrg,
  waiting,
}: {
  step?: string
  explanation?: string
  forOrg?: string
  waiting: boolean
}) {
  if (!step && !forOrg) return null
  return (
    <Paper withBorder radius="md" p="sm">
      <Stack gap={4}>
        {step && <Text size="xs" c="dimmed" tt="uppercase" fw={600}>This step</Text>}
        {step && <Text fw={700}>{step}</Text>}
        {explanation && <Text size="sm">{explanation}</Text>}
        {forOrg && <Text size="xs" c="dimmed">You act for {forOrg} on this job.</Text>}
        {waiting && <Text size="xs" c="dimmed">{JOB_OPEN_HINT}</Text>}
      </Stack>
    </Paper>
  )
}
