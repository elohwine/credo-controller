import React, { useState } from 'react'
import { Badge, Box, Button, Group, Paper, Progress, ScrollArea, Stack, Text } from '@mantine/core'
import { IconCheck, IconChevronRight, IconPlayerPlay } from '@tabler/icons-react'
import { SiteDirections } from '../operations/SiteDirections'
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
    <Paper
      withBorder
      radius="md"
      p={compact ? 'xs' : 'sm'}
      data-testid="running-jobs-strip"
      style={{
        background: 'light-dark(var(--mantine-color-credentis-0), rgba(29, 107, 114, 0.08))',
        borderColor: 'light-dark(var(--mantine-color-credentis-2), rgba(29, 107, 114, 0.35))',
      }}
    >
      <Stack gap="xs">
        <Group justify="space-between" align="center" gap="xs" px={2}>
          <Group gap={8} align="center">
            <Text size="sm" fw={600}>
              Running jobs
            </Text>
            <Badge size="sm" variant="filled" color="credentis" radius="xl">
              {jobs.length}
            </Badge>
          </Group>
          {jobs.length > DEFAULT_VISIBLE && (
            <Button
              size="compact-xs"
              variant="subtle"
              color="credentis"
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
            const totalCount = Math.max(1, job.stages.length)
            const pct = Math.round((doneCount / totalCount) * 100)
            return (
              <Paper
                key={job.runId}
                withBorder
                radius="md"
                p={compact ? 'sm' : 'sm'}
                style={{
                  background: 'light-dark(var(--mantine-color-white), var(--mantine-color-dark-6))',
                  borderColor: job.needsYou
                    ? 'light-dark(var(--mantine-color-credentis-4), var(--mantine-color-credentis-7))'
                    : 'light-dark(var(--mantine-color-gray-3), var(--mantine-color-dark-4))',
                  borderLeft: job.needsYou
                    ? '3px solid var(--mantine-color-credentis-filled)'
                    : undefined,
                }}
              >
                <Stack gap={8}>
                  <Group justify="space-between" align="center" wrap="nowrap" gap="sm">
                    <Box style={{ minWidth: 0, flex: 1 }}>
                      <Group gap={6} wrap="nowrap" align="center">
                        <Text size="sm" fw={600} lineClamp={1}>
                          {job.title}
                        </Text>
                        <Badge
                          size="xs"
                          variant={job.needsYou ? 'filled' : 'light'}
                          color={job.needsYou ? 'credentis' : 'gray'}
                          radius="xl"
                          style={{ flexShrink: 0 }}
                        >
                          {job.needsYou ? 'Needs you' : `Step ${Math.min(doneCount + 1, totalCount)}/${totalCount}`}
                        </Badge>
                      </Group>
                      <Text size="xs" c="dimmed" lineClamp={1} mt={2}>
                        {job.subtitle ? `${job.subtitle} · ` : ''}Next: {job.currentStageLabel}
                      </Text>
                    </Box>

                    {!compact && job.location && (
                      <SiteDirections site={{ address: job.location }} surface="portal" compact variant="default" />
                    )}
                    {!compact && (
                      <Button
                        size="xs"
                        radius="xl"
                        variant={job.needsYou ? 'filled' : 'light'}
                        color="credentis"
                        leftSection={<IconPlayerPlay size={13} />}
                        style={{ flexShrink: 0 }}
                        onClick={() => onOpenJob(job)}
                      >
                        {job.actionLabel}
                      </Button>
                    )}
                  </Group>

                  <Progress value={Math.max(pct, 6)} size={4} radius="xl" color="credentis" />

                  <ScrollArea type="never" offsetScrollbars={false}>
                    <Group gap={4} wrap="nowrap" py={1}>
                      {job.stages.map((stage, index) => {
                        const isDone = stage.status === 'done'
                        const isActive = stage.status === 'active'
                        const isHeld = stage.status === 'held'
                        return (
                          <React.Fragment key={stage.key}>
                            <Badge
                              size="xs"
                              radius="xl"
                              variant={isActive ? 'filled' : isDone || isHeld ? 'light' : 'transparent'}
                              color={isActive ? 'credentis' : isDone ? 'success' : isHeld ? 'warning' : 'gray'}
                              leftSection={isDone ? <IconCheck size={11} /> : undefined}
                              style={{
                                flexShrink: 0,
                                textTransform: 'none',
                                fontWeight: isActive ? 600 : 500,
                                opacity: isActive || isDone || isHeld ? 1 : 0.65,
                              }}
                            >
                              {stage.label}
                            </Badge>
                            {index < job.stages.length - 1 && (
                              <IconChevronRight
                                size={11}
                                color="var(--mantine-color-dimmed)"
                                style={{ flexShrink: 0, opacity: 0.5 }}
                              />
                            )}
                          </React.Fragment>
                        )
                      })}
                    </Group>
                  </ScrollArea>

                  {compact && job.location && (
                    <SiteDirections site={{ address: job.location }} surface="phone" fullWidth variant="default" />
                  )}
                  {compact && (
                    <Group justify="flex-end" mt={2}>
                      <Button
                        fullWidth
                        size="sm"
                        radius="xl"
                        variant={job.needsYou ? 'filled' : 'light'}
                        color="credentis"
                        leftSection={<IconPlayerPlay size={15} />}
                        styles={{ root: { minHeight: 48 } }}
                        onClick={() => onOpenJob(job)}
                      >
                        {job.actionLabel}
                      </Button>
                    </Group>
                  )}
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
    </Paper>
  )
}
