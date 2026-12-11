import React, { useState } from 'react'
import { Badge, Box, Button, Group, Paper, ScrollArea, Stack, Text } from '@mantine/core'
import { IconCheck, IconChevronRight, IconPlayerPlay } from '@tabler/icons-react'
import type { RunningJobCard } from './runningJobs'

interface RunningJobsStripProps {
  jobs: RunningJobCard[]
  onOpenJob: (job: RunningJobCard) => void
  compact?: boolean
}

const DEFAULT_VISIBLE = 3

/**
 * Pinned Inbox strip for active field jobs (shared between phone and portal).
 * Every stage of each running job is visible as a compact pill stepper so no stage
 * gets buried behind updates, receipts, or generic notifications.
 */
export default function RunningJobsStrip({ jobs, onOpenJob, compact = false }: RunningJobsStripProps) {
  const [expanded, setExpanded] = useState(false)

  if (!jobs.length) return null

  const visible = expanded ? jobs : jobs.slice(0, DEFAULT_VISIBLE)
  const hiddenCount = Math.max(0, jobs.length - visible.length)

  return (
    <Stack gap="xs" data-testid="running-jobs-strip">
      <Group justify="space-between" align="center" gap="xs">
        <Group gap={8} align="center">
          <Text size="sm" fw={600}>
            Running jobs
          </Text>
          <Badge size="sm" variant="light" color="credentis" radius="xl">
            {jobs.length}
          </Badge>
        </Group>
        {jobs.length > DEFAULT_VISIBLE && (
          <Button
            size="compact-xs"
            variant="subtle"
            color="gray"
            radius="xl"
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? 'Show fewer' : `Show all ${jobs.length}`}
          </Button>
        )}
      </Group>

      <Stack gap="xs">
        {visible.map((job) => {
          const doneCount = job.stages.filter((stage) => stage.status === 'done').length
          const totalCount = job.stages.length
          return (
            <Paper
              key={job.runId}
              withBorder
              radius="md"
              p={compact ? 'sm' : 'md'}
              style={{
                borderColor: job.needsYou ? 'var(--mantine-color-credentis-outline)' : undefined,
              }}
            >
              <Stack gap="xs">
                <Group justify="space-between" align="flex-start" wrap="nowrap" gap="xs">
                  <Box style={{ minWidth: 0, flex: 1 }}>
                    <Text size="sm" fw={500} lineClamp={1}>
                      {job.title}
                    </Text>
                    {job.subtitle && (
                      <Text size="xs" c="dimmed" lineClamp={1} mt={2}>
                        {job.subtitle}
                      </Text>
                    )}
                  </Box>
                  <Badge
                    size="sm"
                    variant={job.needsYou ? 'filled' : 'light'}
                    color={job.needsYou ? 'credentis' : 'gray'}
                    radius="xl"
                    style={{ flexShrink: 0 }}
                  >
                    {job.needsYou ? 'Needs you' : `Step ${Math.min(doneCount + 1, totalCount)} of ${totalCount}`}
                  </Badge>
                </Group>

                <ScrollArea type="auto" offsetScrollbars={false} scrollbarSize={4}>
                  <Group gap={6} wrap="nowrap" py={2}>
                    {job.stages.map((stage, index) => {
                      const isDone = stage.status === 'done'
                      const isActive = stage.status === 'active'
                      return (
                        <React.Fragment key={stage.key}>
                          <Badge
                            size="sm"
                            radius="xl"
                            variant={isActive ? 'filled' : isDone ? 'light' : 'outline'}
                            color={isActive ? 'credentis' : isDone ? 'success' : 'gray'}
                            leftSection={isDone ? <IconCheck size={12} /> : undefined}
                            style={{ flexShrink: 0, textTransform: 'none', fontWeight: isActive ? 600 : 500 }}
                          >
                            {isActive ? `Now: ${stage.label}` : stage.label}
                          </Badge>
                          {index < job.stages.length - 1 && (
                            <IconChevronRight
                              size={12}
                              color="var(--mantine-color-dimmed)"
                              style={{ flexShrink: 0 }}
                            />
                          )}
                        </React.Fragment>
                      )
                    })}
                  </Group>
                </ScrollArea>

                <Group justify="space-between" align="center" gap="xs" wrap="nowrap">
                  <Text size="xs" c="dimmed" lineClamp={1}>
                    Next: {job.currentStageLabel}
                  </Text>
                  <Button
                    size={compact ? 'sm' : 'xs'}
                    radius="xl"
                    variant={job.needsYou ? 'filled' : 'light'}
                    color="credentis"
                    leftSection={<IconPlayerPlay size={14} />}
                    styles={compact ? { root: { minHeight: 48, paddingInline: 18 } } : undefined}
                    onClick={() => onOpenJob(job)}
                  >
                    {job.actionLabel}
                  </Button>
                </Group>
              </Stack>
            </Paper>
          )
        })}
        {hiddenCount > 0 && !expanded && (
          <Text size="xs" c="dimmed" ta="center">
            +{hiddenCount} more running {hiddenCount === 1 ? 'job' : 'jobs'}
          </Text>
        )}
      </Stack>
    </Stack>
  )
}
