import { useEffect, useState, type ReactNode } from 'react'
import {
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Group,
  NumberInput,
  Paper,
  Progress,
  SegmentedControl,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  Title,
  Tooltip,
  UnstyledButton,
} from '@mantine/core'

import {
  IconAlertTriangle,
  IconBolt,
  IconBriefcase,
  IconCalendarEvent,
  IconCircleCheck,
  IconCircleX,
  IconInbox,
  IconMapPin,
  IconRosetteDiscountCheck,
  IconUserQuestion,
} from '@tabler/icons-react'

import { FIELD_ROLES } from '../guideRoles'
import { StatTile, type StatTileIcon } from '../StatTile'
import { JobMarkBadges } from './JobMarkBadges'
import { RelatedOpenLink } from './RelatedOpenLink'
import {
  ATTENTION_WORDS,
  type AttentionKind,
  JOB_CATEGORY_WORDS,
  JOB_MARK_ORDER,
  JOB_MARKS,
  storeLabel,
  type AttentionItem,
  type JobRegisterRow,
  type JobReport,
  type JobResponseTargets,
  type NamedJob,
  processReportLines,
  type OperationsApi,
  type ResponsePriority,
} from './operationsApi'
import { readClockLocation } from '../location'
import { SiteGoingThere } from './SiteGoingThere'
import { TodayJobsMap } from './TodayJobsMap'

type Period = 'today' | 'week' | 'open'

const PERIODS: Array<{ value: Period; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This week' },
  { value: 'open', label: 'All open' },
]

/** Where a dashboard click goes. Each app turns it into its own route. */
export type JobsDashboardTarget =
  | {
      kind: 'jobs'
      filter?: 'urgent' | 'pending' | 'assigned' | 'active' | 'on_hold' | 'attention' | 'completed'
      /** Inclusive calendar days for the Jobs list date filter (Done uses the day the job finished). */
      from?: string
      to?: string
    }
  | { kind: 'job'; runId: string; orgTenantId?: string }
  | { kind: 'report' }

/** Query string for a Jobs list target (`status`, optional `from` / `to`). Shared by portal and phone. */
export function jobsListQuery(target: Extract<JobsDashboardTarget, { kind: 'jobs' }>): string {
  const params = new URLSearchParams()
  const status = jobsListStatus(target.filter)
  if (status) params.set('status', status)
  if (target.from && /^\d{4}-\d{2}-\d{2}$/.test(target.from)) params.set('from', target.from)
  if (target.to && /^\d{4}-\d{2}-\d{2}$/.test(target.to)) params.set('to', target.to)
  return params.toString()
}

type JobsListFilter = NonNullable<Extract<JobsDashboardTarget, { kind: 'jobs' }>['filter']>

/**
 * The `status` value the Jobs list reads from its address, the same on both apps
 * (`/finance/job-cards?status=` on the website, `/finance?tab=field&status=` on the phone).
 */
export function jobsListStatus(filter?: JobsListFilter): string | undefined {
  if (!filter) return undefined
  // Home "Done" is completed + closed; the Jobs list reads that as status=done.
  if (filter === 'attention') return 'failed'
  if (filter === 'completed') return 'done'
  return filter
}

const STAGES: Array<{
  label: string
  color: string
  count: (counts: JobReport['counts']) => number
  filter: JobsDashboardTarget
}> = [
  {
    label: 'Unassigned',
    color: 'gray',
    count: (c) => c.pending + c.not_booked,
    filter: { kind: 'jobs', filter: 'pending' },
  },
  { label: 'Assigned', color: 'indigo', count: (c) => c.assigned, filter: { kind: 'jobs', filter: 'assigned' } },
  {
    label: 'In progress',
    color: 'blue',
    count: (c) => c.active + c.arrived,
    filter: { kind: 'jobs', filter: 'active' },
  },
  { label: 'On hold', color: 'orange', count: (c) => c.on_hold, filter: { kind: 'jobs', filter: 'on_hold' } },
  { label: 'Visit failed', color: 'red', count: (c) => c.failed, filter: { kind: 'jobs', filter: 'attention' } },
]

/** Most serious first: a missed or stopped job before one that is only drifting. */
const ATTENTION_ORDER: Record<AttentionKind, number> = {
  response_breached: 0,
  failed: 1,
  response_at_risk: 2,
  overdue: 3,
  unassigned: 4,
  stalled: 5,
  waiting: 6,
}

function shortDay(day: string): string {
  const date = new Date(`${day}T12:00:00Z`)
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/** UTC calendar day `days` before `day` (`YYYY-MM-DD`), for Done-in-N-days links. */
function daysBefore(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00Z`)
  if (Number.isNaN(date.getTime())) return day
  date.setUTCDate(date.getUTCDate() - days)
  return date.toISOString().slice(0, 10)
}

/**
 * The office's view of the work, the same on the portal and the phone: what is open, late or stuck,
 * how much came in and got done, and which stores, people and problems take the most jobs.
 * Everything links into the one Jobs list; there is no second list here.
 */
export function JobsDashboard({
  api,
  surface,
  onOpen,
  refreshKey,
  fallback = null,
  canManage = false,
  between,
}: {
  api: OperationsApi | null
  surface: 'portal' | 'phone'
  onOpen: (target: JobsDashboardTarget) => void
  refreshKey?: number
  /** Shown instead when the figures cannot be read (only managers can). */
  fallback?: ReactNode
  canManage?: boolean
  /** Placed after the figures that need action now and before the longer-term figures. */
  between?: ReactNode
}) {
  const [report, setReport] = useState<JobReport | null>(null)
  const [attention, setAttention] = useState<AttentionItem[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [attentionFailed, setAttentionFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [period, setPeriod] = useState<Period>('today')
  const phone = surface === 'phone'

  useEffect(() => {
    if (!api) return
    let cancelled = false
    setFailed(false)
    setAttentionFailed(false)
    void Promise.allSettled([api.jobReport(), api.attention()]).then(([reportResult, attentionResult]) => {
      if (cancelled) return
      if (reportResult.status === 'fulfilled') setReport(reportResult.value)
      else setFailed(true)
      setAttention(attentionResult.status === 'fulfilled' ? attentionResult.value : null)
      setAttentionFailed(attentionResult.status === 'rejected')
    })
    return () => {
      cancelled = true
    }
  }, [api, refreshKey, retry])

  if (!api) return <Stack gap="sm">{fallback}{between}</Stack>

  // Only managers can read the report; everyone else sees their own jobs.
  if (failed) return canManage ? (
    <Stack gap="sm">
      <Alert color="orange" title="Jobs overview unavailable">
        <Stack gap="sm">
          <Text size="sm">The latest job figures could not be loaded. Open the jobs list or try again.</Text>
          <Button size="xs" variant="light" onClick={() => setRetry((value) => value + 1)}>Try again</Button>
          {fallback}
        </Stack>
      </Alert>
      {between}
    </Stack>
  ) : (
    <Stack gap="sm">
      <MyJobs api={api} surface={surface} onOpen={onOpen} refreshKey={refreshKey} fallback={fallback} />
      {between}
    </Stack>
  )
  if (!report) {
    return (
      <Stack gap="sm">
        <SimpleGrid cols={phone ? 2 : { base: 2, sm: 3, lg: 6 }} spacing="sm">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} height={76} radius="md" />
          ))}
        </SimpleGrid>
        <Skeleton height={phone ? 140 : 180} radius="md" />
        {between}
      </Stack>
    )
  }

  const counts = report.counts
  const today = report.today
  const open = STAGES.reduce((sum, stage) => sum + stage.count(counts), 0)
  const stuck = new Set((attention || []).map((item) => item.runId || item.intakeId || item.reference)).size
  const firstTimeFix = report.firstTimeFix?.percent !== undefined ? report.firstTimeFix : undefined
  const averageDays =
    report.averageDaysToComplete !== undefined ? `avg ${report.averageDaysToComplete} days to finish` : undefined
  const unassigned = `${today?.unassigned ?? counts.pending + counts.not_booked} unassigned`
  // Older servers have no day figures: they keep the open-jobs view.
  const view: Period = report.periods ? period : 'open'
  const day = view === 'today' ? report.periods?.today : view === 'week' ? report.periods?.week : undefined
  const when = view === 'today' ? 'today' : 'this week'
  type Tile = {
    label: string
    value: number | string
    hint?: string
    color?: string
    icon: StatTileIcon
    alert?: boolean
    target: JobsDashboardTarget
  }
  // A day or a week: what came in, who is on it, what got done. Brought-in history never counts here.
  const dayTiles: Tile[] = day
    ? [
        {
          label: `Came in ${when}`,
          value: day.cameIn,
          hint: 'By email, by hand or booked',
          color: 'blue',
          icon: IconInbox,
          target: { kind: 'jobs' },
        },
        {
          label: `Booked for ${when}`,
          value: day.booked,
          hint: today?.overdue ? `${today.overdue} past their day` : 'None past their day',
          color: today?.overdue ? 'orange' : 'indigo',
          icon: IconCalendarEvent,
          target: { kind: 'jobs' },
        },
        {
          label: 'Nobody on it',
          value: day.nobodyOnIt,
          hint: 'Open, no worker yet',
          color: day.nobodyOnIt ? 'yellow' : 'gray',
          alert: day.nobodyOnIt > 0,
          icon: IconUserQuestion,
          target: { kind: 'jobs', filter: 'pending' },
        },
        {
          label: 'On site now',
          value: day.onSite,
          hint: 'Arrived or working',
          color: 'cyan',
          icon: IconMapPin,
          target: { kind: 'jobs', filter: 'active' },
        },
        {
          label: `Done ${when}`,
          value: day.done,
          color: 'teal',
          icon: IconCircleCheck,
          target: { kind: 'jobs', filter: 'completed', from: day.from, to: day.to },
        },
        {
          label: 'Failed visits',
          value: day.failed,
          hint: 'Need another visit',
          color: day.failed ? 'red' : 'gray',
          alert: day.failed > 0,
          icon: IconCircleX,
          target: { kind: 'jobs', filter: 'attention' },
        },
      ]
    : []
  // Six tiles keep the grid even; with a first-time fix figure the timing figures move into the hints.
  const openTiles: Tile[] = [
    {
      label: 'Open jobs',
      value: open,
      hint:
        firstTimeFix && today?.oldestOpenDays !== undefined
          ? `${unassigned} · oldest ${today.oldestOpenDays} days`
          : unassigned,
      color: 'blue',
      icon: IconBriefcase,
      target: { kind: 'jobs' },
    },
    {
      label: 'Needs attention',
      value: attentionFailed ? '—' : stuck || counts.failed,
      hint: 'Late, stuck or nobody on it',
      color: stuck || counts.failed ? 'red' : 'gray',
      alert: Boolean(stuck || counts.failed),
      icon: IconAlertTriangle,
      target: { kind: 'jobs', filter: 'attention' },
    },
    ...(today
      ? [
          {
            label: 'Booked for today',
            value: today.scheduled,
            hint: today.overdue ? `${today.overdue} past their day` : 'None past their day',
            color: today.overdue ? 'orange' : 'indigo',
            icon: IconCalendarEvent,
            target: { kind: 'jobs' } as JobsDashboardTarget,
          },
          {
            label: 'Urgent / out of hours',
            value: `${today.urgent} / ${today.outOfHours ?? 0}`,
            hint: 'Urgent call-outs / out-of-hours jobs',
            color: today.urgent ? 'red' : 'gray',
            alert: today.urgent > 0,
            icon: IconBolt,
            target: { kind: 'jobs', filter: 'urgent' } as JobsDashboardTarget,
          },
          {
            label: 'Done in 7 days',
            value: today.completedLast7Days,
            hint: [
              `${today.completedLast30Days} in 30 days`,
              firstTimeFix ? averageDays : `${today.receivedLast7Days} came in`,
            ]
              .filter(Boolean)
              .join(' · '),
            color: 'teal',
            icon: IconCircleCheck,
            target: {
              kind: 'jobs',
              filter: 'completed',
              from: daysBefore(today.date, 6),
              to: today.date,
            } as JobsDashboardTarget,
          },
        ]
      : []),
    firstTimeFix
      ? {
          label: 'Fixed first visit',
          value: `${firstTimeFix.percent}%`,
          hint: `${firstTimeFix.returnVisits} needed a return visit`,
          color: firstTimeFix.percent! >= 85 ? 'teal' : firstTimeFix.percent! >= 70 ? 'orange' : 'red',
          icon: IconRosetteDiscountCheck,
          target: { kind: 'report' },
        }
      : {
          label: 'Days to complete',
          value: report.averageDaysToComplete ?? '–',
          hint:
            today?.oldestOpenDays !== undefined
              ? `Oldest open job: ${today.oldestOpenDays} days`
              : 'Average, received to done',
          color: 'gray',
          icon: IconRosetteDiscountCheck,
          target: { kind: 'report' },
        },
  ]
  const tiles = day ? dayTiles : openTiles
  const marked = report.marked || []
  const markCounts = JOB_MARK_ORDER.map((mark) => ({
    mark,
    count: marked.filter((job) => job.marks.includes(mark)).length,
  })).filter((entry) => entry.count > 0)
  const todayJobs = report.todayJobs || []
  const openJob = (job: NamedJob) =>
    onOpen(job.kind === 'job' ? { kind: 'job', runId: job.id } : { kind: 'jobs', filter: 'pending' })

  const weekly = report.weekly || []
  const busiestWeek = Math.max(1, ...weekly.flatMap((week) => [week.received, week.completed]))
  const stores = report.byStore
    .filter((store) => store.open > 0 || store.completed > 0)
    .slice(0, phone ? 3 : 6)
  // People on this team. The old system's names are not workers here, so they are not listed.
  const workers = report.byWorker.filter((worker) => !worker.oldSystem).slice(0, phone ? 3 : 6)
  const workersNow = (report.workersNow || []).slice(0, phone ? 4 : 8)
  const problems = (report.byProblemType || []).filter((problem) => problem.open > 0).slice(0, phone ? 3 : 6)
  const branches = (report.byBranch || []).filter((branch) => branch.total > 0).slice(0, phone ? 3 : 6)
  const urgentFirst = [...(attention || [])]
    .sort(
      (a, b) =>
        (ATTENTION_ORDER[a.kind] ?? 9) - (ATTENTION_ORDER[b.kind] ?? 9) ||
        (b.elapsedMinutes ?? b.days * 1440) - (a.elapsedMinutes ?? a.days * 1440),
    )
    .slice(0, phone ? 4 : 6)
  const branchStages = branches.some((branch) => branch.unassigned !== undefined)
  const processLines = processReportLines(report.process)

  return (
    <Stack gap={phone ? 'sm' : 'md'}>
      {report.periods && (
        <SegmentedControl
          value={view}
          onChange={(value) => setPeriod(value as Period)}
          data={PERIODS}
          fullWidth={phone}
          radius="xl"
          styles={{ root: { alignSelf: phone ? 'stretch' : 'flex-start' }, label: { minHeight: phone ? 40 : undefined, display: 'flex', alignItems: 'center', justifyContent: 'center' } }}
        />
      )}
      <SimpleGrid cols={phone ? 2 : { base: 2, sm: 3, lg: 6 }} spacing="sm">
        {tiles.map((tile) => (
          <StatTile
            key={tile.label}
            label={tile.label}
            value={tile.value}
            hint={tile.hint}
            icon={tile.icon}
            color={tile.color}
            alert={tile.alert}
            compact={phone}
            onClick={() => onOpen(tile.target)}
          />
        ))}
      </SimpleGrid>

      {processLines.length > 0 && (
        <Stack gap={4}>
          {processLines.map((line) => (
            <Text key={line} size="sm">
              {line}
            </Text>
          ))}
        </Stack>
      )}

      {canManage && <TodayJobsMap api={api} onOpen={(runId) => onOpen({ kind: 'job', runId })} />}

      {marked.length > 0 && (
        <Section
          title="Urgent jobs"
          action={
            <Group gap={6}>
              {markCounts.map(({ mark, count }) => (
                <Badge key={mark} variant="filled" color={JOB_MARKS[mark].color} title={JOB_MARKS[mark].hint}>
                  {count} {JOB_MARKS[mark].label.toLowerCase()}
                </Badge>
              ))}
            </Group>
          }
        >
          <Stack gap={6}>
            {marked.slice(0, phone ? 5 : 8).map((job) => (
              <NamedJobRow
                key={job.id}
                job={job}
                phone={phone}
                onOpen={() => openJob(job)}
                onOpenRelated={(runId) => onOpen({ kind: 'job', runId })}
              />
            ))}
            {marked.length > (phone ? 5 : 8) && (
              <Anchor component="button" type="button" size="sm" mih={48} onClick={() => onOpen({ kind: 'jobs', filter: 'attention' })}>
                {marked.length - (phone ? 5 : 8)} more in the Jobs list
              </Anchor>
            )}
          </Stack>
        </Section>
      )}

      {view === 'today' && (
        <Section
          title="Today's jobs"
          action={
            <Anchor component="button" type="button" size="xs" mih={44} onClick={() => onOpen({ kind: 'jobs' })}>
              Jobs list
            </Anchor>
          }
        >
          {todayJobs.length === 0 ? (
            <Text size="sm" c="dimmed">
              No job came in or is booked for today.
            </Text>
          ) : (
            <Stack gap={6}>
              {              todayJobs.slice(0, phone ? 5 : 10).map((job) => (
                <NamedJobRow
                  key={job.id}
                  job={job}
                  phone={phone}
                  onOpen={() => openJob(job)}
                  onOpenRelated={(runId) => onOpen({ kind: 'job', runId })}
                />
              ))}
            </Stack>
          )}
        </Section>
      )}

      {workersNow.length > 0 && (
        <Section title="Workers">
          <Stack gap={6}>
            {workersNow.map((worker) => (
              <Group key={worker.userId} justify="space-between" wrap="nowrap" gap="xs" mih={48}>
                <Box style={{ minWidth: 0 }}>
                  <Text size="sm" fw={500} truncate>
                    {worker.name}
                  </Text>
                  <Text size="xs" c="dimmed" lineClamp={1}>
                    {[
                      `${worker.assigned} on jobs`,
                      worker.onSite ? `${worker.onSite} on site` : '',
                      `${worker.doneToday} done today`,
                      `${worker.doneThisWeek} this week`,
                      worker.stores.length ? `Stores ${worker.stores.slice(0, 4).join(', ')}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </Box>
                {worker.failed > 0 && (
                  <Badge variant="filled" color={JOB_MARKS.repeat_visit.color} style={{ flexShrink: 0 }}>
                    {worker.failed} failed
                  </Badge>
                )}
              </Group>
            ))}
          </Stack>
        </Section>
      )}

      {attentionFailed && (
        <Alert color="orange" title="Attention list unavailable">
          <Group justify="space-between">
            <Text size="sm">Job totals are available, but alerts could not be loaded.</Text>
            <Button size="xs" variant="light" onClick={() => setRetry((value) => value + 1)}>Try again</Button>
          </Group>
        </Alert>
      )}

      {urgentFirst.length > 0 && (
        <Section
          title="Needs attention now"
          action={
            <Anchor component="button" type="button" size="xs" mih={44} onClick={() => onOpen({ kind: 'jobs', filter: 'attention' })}>
              See all
            </Anchor>
          }
        >
          <Stack gap={6}>
            {urgentFirst.map((item) => {
              const words = ATTENTION_WORDS[item.kind]
              return (
                <UnstyledButton
                  key={`${item.kind}:${item.runId || item.intakeId || item.reference}`}
                  onClick={() =>
                    onOpen(item.runId ? { kind: 'job', runId: item.runId } : { kind: 'jobs', filter: 'attention' })
                  }
                  style={{
                    borderRadius: 8,
                    padding: '6px 8px',
                    border: '1px solid var(--mantine-color-default-border)',
                  }}
                >
                  <Group justify="space-between" wrap={phone ? 'wrap' : 'nowrap'} gap="xs">
                    <Box style={{ minWidth: 0 }}>
                      <Text size="sm" fw={600} lineClamp={2}>
                        {item.headline}
                      </Text>
                      <Text size="xs" c="dimmed" lineClamp={phone ? 2 : 1}>
                        {[
                          item.reference && !item.headline.includes(item.reference) ? item.reference : '',
                          item.storeNumber && !item.headline.includes(item.storeNumber) ? `Store ${item.storeNumber}` : '',
                          item.detail,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Text>
                    </Box>
                    <Badge color={words?.color || 'red'} variant="light" style={{ flexShrink: 0 }}>
                      {words?.label || item.label} ·{' '}
                      {item.elapsedMinutes !== undefined
                        ? elapsed(item.elapsedMinutes)
                        : `${item.days} ${item.days === 1 ? 'day' : 'days'}`}
                    </Badge>
                  </Group>
                </UnstyledButton>
              )
            })}
          </Stack>
        </Section>
      )}

      {branchStages && branches.some((branch) => branch.open > 0) && (
        <Section
          title="Branches"
          action={
            <Anchor component="button" type="button" size="xs" mih={44} onClick={() => onOpen({ kind: 'report' })}>
              Full report
            </Anchor>
          }
        >
          <BranchStatus branches={branches.filter((branch) => branch.open > 0)} phone={phone} />
        </Section>
      )}

      {between}
      {between && (
        <Text size="sm" fw={700} mt="xs">
          Job figures
        </Text>
      )}

      <SimpleGrid cols={phone ? 1 : { base: 1, md: 2 }} spacing="md">
        <Section
          title="Where open jobs are"
          action={
            <Anchor component="button" type="button" size="xs" mih={44} onClick={() => onOpen({ kind: 'jobs' })}>
              Jobs list
            </Anchor>
          }
        >
          <Progress.Root size={phone ? 14 : 18} radius="xl">
            {STAGES.map((stage) => {
              const value = stage.count(counts)
              return value > 0 ? (
                <Tooltip key={stage.label} label={`${stage.label}: ${value}`}>
                  <Progress.Section value={(value / Math.max(1, open)) * 100} color={stage.color} />
                </Tooltip>
              ) : null
            })}
          </Progress.Root>
          <SimpleGrid cols={phone ? 2 : 3} spacing="xs" verticalSpacing="xs" mt="md">
            {STAGES.map((stage) => {
              const value = stage.count(counts)
              return (
                <UnstyledButton
                  key={stage.label}
                  mih={44}
                  px="sm"
                  py={6}
                  onClick={() => onOpen(stage.filter)}
                  style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 8, minWidth: 0 }}
                >
                  <Group gap={8} wrap="nowrap">
                    <Box
                      w={10}
                      h={10}
                      style={{ borderRadius: 3, background: `var(--mantine-color-${stage.color}-6)`, flexShrink: 0 }}
                    />
                    <Text size="sm" truncate style={{ flex: 1, minWidth: 0 }}>
                      {stage.label}
                    </Text>
                    <Text size="sm" fw={700} c={value ? undefined : 'dimmed'}>
                      {value}
                    </Text>
                  </Group>
                </UnstyledButton>
              )
            })}
          </SimpleGrid>
        </Section>

        {view === 'open' && weekly.length > 0 && (
          <Section
            title="Last 8 weeks"
            action={
              <Group gap="xs">
                <Legend color="var(--mantine-color-blue-4)" label="Came in" />
                <Legend color="var(--mantine-color-teal-6)" label="Done" />
              </Group>
            }
          >
            <Group align="flex-end" gap={phone ? 4 : 8} wrap="nowrap" h={phone ? 96 : 120}>
              {weekly.map((week) => (
                <Tooltip
                  key={week.weekStart}
                  label={`Week of ${shortDay(week.weekStart)}: ${week.received} came in, ${week.completed} done`}
                >
                  <Stack gap={4} align="center" style={{ flex: 1, minWidth: 0 }}>
                    <Group gap={2} align="flex-end" wrap="nowrap" h={phone ? 76 : 96}>
                      <Bar value={week.received} max={busiestWeek} color="var(--mantine-color-blue-4)" />
                      <Bar value={week.completed} max={busiestWeek} color="var(--mantine-color-teal-6)" />
                    </Group>
                    <Text size="10px" c="dimmed" truncate>
                      {shortDay(week.weekStart)}
                    </Text>
                  </Stack>
                </Tooltip>
              ))}
            </Group>
          </Section>
        )}
      </SimpleGrid>

      <SimpleGrid
        cols={phone ? 1 : {
          base: 1,
          sm: 2,
          xl: (branches.length && !branchStages ? 1 : 0) + (problems.length ? 1 : 0) + 2,
        }}
        spacing="md"
      >
        <Section
          title="Busiest stores"
          action={
            <Anchor component="button" type="button" size="xs" mih={44} onClick={() => onOpen({ kind: 'report' })}>
              Full report
            </Anchor>
          }
        >
          {stores.length === 0 && (
            <Text size="sm" c="dimmed">
              No store has an open job.
            </Text>
          )}
          <RankList
            rows={stores.map((store) => ({
              key: store.storeNumber,
              label: storeLabel(store.storeNumber, store.name),
              value: store.open,
              hint: store.completedPercent !== undefined ? `${store.completed} done · ${store.completedPercent}%` : `${store.completed} done`,
            }))}
            color="indigo"
          />
        </Section>
        {workersNow.length === 0 && (
          <Section
            title="Workload"
            action={
              <Anchor component="button" type="button" size="xs" mih={44} onClick={() => onOpen({ kind: 'report' })}>
                Full report
              </Anchor>
            }
          >
            {workers.length === 0 && (
              <Text size="sm" c="dimmed">
                No jobs have a worker yet.
              </Text>
            )}
            <RankList
              rows={workers.map((worker) => ({
                key: worker.userId,
                label: worker.name,
                value: worker.open,
                unit: 'assigned',
                hint: `${worker.completed} done${worker.failed ? ` · ${worker.failed} failed` : ''}`,
              }))}
              color="blue"
            />
          </Section>
        )}
        {branches.length > 0 && !branchStages && (
          <Section
            title="Work by branch"
            action={
              <Anchor component="button" type="button" size="xs" mih={44} onClick={() => onOpen({ kind: 'report' })}>
                Full report
              </Anchor>
            }
          >
            <RankList
              rows={branches.map((branch) => ({
                key: branch.branch,
                label: branch.branch,
                value: branch.open,
                hint: `${branch.completed} done · ${branch.total} total`,
              }))}
              color="teal"
            />
          </Section>
        )}
        {problems.length > 0 && (
          <Section
            title="Common problems"
            action={
              <Anchor component="button" type="button" size="xs" mih={44} onClick={() => onOpen({ kind: 'report' })}>
                Full report
              </Anchor>
            }
          >
            <RankList
              rows={problems.map((problem) => ({
                key: problem.problemType,
                label: problem.problemType,
                value: problem.open,
                hint: `${problem.total} in all`,
              }))}
              color="grape"
            />
          </Section>
        )}
      </SimpleGrid>
      {canManage && <ResponseTargetsPanel api={api} onSaved={async () => setAttention(await api.attention())} />}
    </Stack>
  )
}

const RESPONSE_PRIORITY_LABELS: Record<ResponsePriority, string> = {
  urgent: 'Urgent',
  out_of_hours: 'Out of hours',
  normal: 'Normal',
}

function ResponseTargetsPanel({ api, onSaved }: { api: OperationsApi; onSaved: () => Promise<void> }) {
  const [values, setValues] = useState<Record<ResponsePriority, number | string | ''>>({
    urgent: '',
    out_of_hours: '',
    normal: '',
  })
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [retry, setRetry] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoaded(false)
    setError('')
    void api
      .responseTargets()
      .then((targets) => {
        if (cancelled) return
        setValues({
          urgent: targets.urgent ?? '',
          out_of_hours: targets.out_of_hours ?? '',
          normal: targets.normal ?? '',
        })
        setLoading(false)
        setLoaded(true)
      })
      .catch((reason) => {
        if (cancelled) return
        setError(`Response targets could not be loaded. ${reason instanceof Error ? reason.message : 'Please try again.'}`)
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [api, retry])

  const save = async () => {
    setSaving(true)
    setError('')
    setSaved(false)
    try {
      const targets: JobResponseTargets = {
        urgent: values.urgent === '' ? null : Number(values.urgent),
        out_of_hours: values.out_of_hours === '' ? null : Number(values.out_of_hours),
        normal: values.normal === '' ? null : Number(values.normal),
      }
      const savedTargets = await api.saveResponseTargets(targets)
      setValues({
        urgent: savedTargets.urgent ?? '',
        out_of_hours: savedTargets.out_of_hours ?? '',
        normal: savedTargets.normal ?? '',
      })
      setSaved(true)
      try {
        await onSaved()
      } catch {
        setError('Targets were saved, but the attention list could not be refreshed.')
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Response targets could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Section title="First-response targets">
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          Time from a job arriving to a worker being assigned, measured in elapsed minutes. Leave a target blank to keep
          alerts off for that priority.
        </Text>
        {(Object.keys(RESPONSE_PRIORITY_LABELS) as ResponsePriority[]).map((priority) => (
          <NumberInput
            key={priority}
            label={RESPONSE_PRIORITY_LABELS[priority]}
            placeholder="No target"
            min={1}
            max={10080}
            step={15}
            suffix=" min"
            value={values[priority]}
            onChange={(value) => setValues((current) => ({ ...current, [priority]: value }))}
            disabled={loading || !loaded}
          />
        ))}
        {error && (
          <Text size="sm" c="red">
            {error}
          </Text>
        )}
        {saved && (
          <Text size="sm" c="teal">
            Targets saved.
          </Text>
        )}
        {!loading && !loaded && (
          <Button variant="light" onClick={() => setRetry((value) => value + 1)}>Try again</Button>
        )}
        <Button onClick={() => void save()} loading={saving} disabled={loading || !loaded}>
          Save targets
        </Button>
      </Stack>
    </Section>
  )
}

function elapsed(minutes: number): string {
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const remaining = minutes % 60
  return `${hours}h${remaining ? ` ${remaining}m` : ''}`
}

function shortDate(value?: string): string {
  const date = new Date(String(value || ''))
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

const MY_JOBS_EMPTY = 'Nothing yet. Jobs assigned to you will show here.'

type MyRecentWorkItem = Awaited<ReturnType<OperationsApi['myRecentWork']>>[number]

const MY_OPEN: ReadonlySet<JobRegisterRow['category']> = new Set(['assigned', 'active', 'arrived', 'on_hold', 'failed'])

/**
 * A worker's own jobs on Home, counted by the same categories the Jobs list filters on.
 * The server returns only the jobs this person is on, so every tile and row stays in their scope.
 */
function MyJobs({
  api,
  surface,
  onOpen,
  refreshKey,
  fallback,
  orgTenantId,
}: {
  api: OperationsApi
  surface: 'portal' | 'phone'
  onOpen: (target: JobsDashboardTarget) => void
  refreshKey?: number
  fallback: ReactNode
  /**
   * Read from the person's own account for this organisation. Workers never get the Jobs list,
   * so a count filters the list here instead of opening it.
   */
  orgTenantId?: string
}) {
  const [rows, setRows] = useState<JobRegisterRow[] | null>(null)
  const [stuckIds, setStuckIds] = useState<Set<string>>(new Set())
  const [recent, setRecent] = useState<MyRecentWorkItem[]>([])
  const [failed, setFailed] = useState(false)
  const [picked, setPicked] = useState<JobsListFilter | null>(null)
  /** Soft device point for Today distance only: undefined while asking, null if refused. */
  const [deviceFix, setDeviceFix] = useState<{ lat: number; lng: number } | null | undefined>(undefined)
  const phone = surface === 'phone'
  const filterHere = Boolean(orgTenantId)

  useEffect(() => {
    let cancelled = false
    setFailed(false)
    void Promise.allSettled([
      api.jobs(orgTenantId ? { orgTenantId } : {}),
      api.attention(orgTenantId),
      api.myRecentWork(phone ? 5 : 8, orgTenantId),
    ]).then(
      ([jobsResult, attentionResult, recentResult]) => {
      if (cancelled) return
      if (jobsResult.status === 'fulfilled') setRows(jobsResult.value.items.filter((row) => row.kind === 'job'))
      else setFailed(true)
      setRecent(recentResult.status === 'fulfilled' ? recentResult.value : [])
      setStuckIds(
        new Set(
          attentionResult.status === 'fulfilled'
            ? attentionResult.value.map((item) => String(item.runId || '')).filter(Boolean)
            : [],
        ),
      )
      },
    )
    return () => {
      cancelled = true
    }
  }, [api, refreshKey, phone, orgTenantId])

  // Soft location for Today distance — must run before any early return (hooks order).
  const todayKey = new Date().toISOString().slice(0, 10)
  const todayIds = (() => {
    if (!rows?.length) return ''
    const hasSite = (row: JobRegisterRow) => Boolean(String(row.location || '').trim())
    const booked = rows.filter(
      (row) => MY_OPEN.has(row.category) && hasSite(row) && row.scheduledDate?.slice(0, 10) === todayKey,
    )
    const list = (
      booked.length
        ? booked
        : rows.filter(
            (row) =>
              hasSite(row) &&
              (row.category === 'assigned' || row.category === 'active' || row.category === 'arrived'),
          )
    ).slice(0, phone ? 5 : 8)
    return list.map((row) => row.id).join(',')
  })()
  useEffect(() => {
    if (!todayIds) {
      setDeviceFix(undefined)
      return
    }
    let cancelled = false
    setDeviceFix(undefined)
    void readClockLocation().then((fix) => {
      if (cancelled) return
      setDeviceFix(fix ? { lat: fix.lat, lng: fix.lng } : null)
    })
    return () => {
      cancelled = true
    }
  }, [todayIds, refreshKey])

  if (failed) return <>{fallback}</>
  if (!rows) {
    return (
      <SimpleGrid cols={phone ? 2 : { base: 2, sm: 3, lg: 5 }} spacing="sm">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} height={76} radius="md" />
        ))}
      </SimpleGrid>
    )
  }

  const count = (...categories: Array<JobRegisterRow['category']>) =>
    rows.filter((row) => categories.includes(row.category)).length
  const attentionCount = new Set([
    ...rows.filter((row) => stuckIds.has(row.id)).map((row) => row.id),
    ...rows.filter((row) => row.category === 'failed').map((row) => row.id),
  ]).size
  const tiles: Array<{
    label: string
    value: number
    color: string
    icon: StatTileIcon
    filter: JobsListFilter
    alert?: boolean
  }> = [
    { label: 'Assigned', value: count('assigned'), color: 'indigo', icon: IconUserQuestion, filter: 'assigned' },
    { label: 'In progress', value: count('active', 'arrived'), color: 'blue', icon: IconMapPin, filter: 'active' },
    { label: 'On hold', value: count('on_hold'), color: 'orange', icon: IconCalendarEvent, filter: 'on_hold' },
    {
      label: 'Needs attention',
      value: attentionCount,
      color: attentionCount ? 'red' : 'gray',
      icon: IconAlertTriangle,
      filter: 'attention',
      alert: attentionCount > 0,
    },
    { label: 'Done', value: count('completed', 'reconciled'), color: 'teal', icon: IconCircleCheck, filter: 'completed' },
  ]
  // Booked day and time first, so today's work leads; a job with no booked day goes last.
  const bookedKey = (row: JobRegisterRow) =>
    row.scheduledDate ? `${row.scheduledDate.slice(0, 10)} ${row.scheduledTime || '99:99'}` : `9999 ${row.createdAt}`
  const inPicked = (row: JobRegisterRow) => {
    if (picked === 'attention') return row.category === 'failed' || stuckIds.has(row.id)
    if (picked === 'active') return row.category === 'active' || row.category === 'arrived'
    if (picked === 'completed') return row.category === 'completed' || row.category === 'reconciled'
    return row.category === picked
  }
  const pickedTile = picked ? tiles.find((tile) => tile.filter === picked) : undefined
  const open = rows
    .filter((row) => (picked ? inPicked(row) : MY_OPEN.has(row.category)))
    .sort((a, b) => bookedKey(a).localeCompare(bookedKey(b)))
    .slice(0, picked ? undefined : phone ? 5 : 8)
  const withSite = (row: JobRegisterRow) => Boolean(String(row.location || '').trim())
  const bookedToday = rows
    .filter((row) => MY_OPEN.has(row.category) && withSite(row) && row.scheduledDate?.slice(0, 10) === todayKey)
    .sort((a, b) => bookedKey(a).localeCompare(bookedKey(b)))
  // When nothing is booked for today, still offer Directions for open jobs that have a site.
  const todaySites = (
    bookedToday.length
      ? bookedToday
      : rows.filter(
          (row) =>
            withSite(row) &&
            (row.category === 'assigned' || row.category === 'active' || row.category === 'arrived'),
        )
  ).slice(0, phone ? 5 : 8)
  const openJob = (runId: string) => onOpen({ kind: 'job', runId, ...(orgTenantId ? { orgTenantId } : {}) })
  const asNamed = (row: JobRegisterRow): NamedJob => ({
    id: row.id,
    kind: row.kind,
    reference: row.reference,
    storeNumber: row.storeNumber,
    poNumber: row.poNumber,
    location: row.location,
    description: row.description,
    category: row.category,
    step: row.step,
    scheduledDate: row.scheduledDate,
    receivedAt: row.createdAt,
    marks: [],
  })

  return (
    <Stack gap="sm">
      <SimpleGrid cols={phone ? 2 : { base: 2, sm: 3, lg: 5 }} spacing="sm">
        {tiles.map((tile) => (
          <StatTile
            key={tile.label}
            label={tile.label}
            value={tile.value}
            icon={tile.icon}
            color={tile.color}
            alert={tile.alert}
            compact={phone}
            selected={filterHere && picked === tile.filter}
            onClick={() =>
              filterHere
                ? setPicked((current) => (current === tile.filter ? null : tile.filter))
                : onOpen({ kind: 'jobs', filter: tile.filter })
            }
          />
        ))}
      </SimpleGrid>
      {todaySites.length > 0 && !picked && (
        <Section title="Today">
          <Stack gap={6} data-testid="my-jobs-today">
            {todaySites.map((row) => (
              <NamedJobRow
                key={`today-${row.id}`}
                phone={phone}
                showWorker={false}
                showDirections
                surface={surface}
                api={api}
                deviceFix={deviceFix}
                job={asNamed(row)}
                onOpen={() => openJob(row.id)}
              />
            ))}
          </Stack>
        </Section>
      )}
      <Section
        title={pickedTile ? `${pickedTile.label} (${open.length})` : 'My open jobs'}
        action={
          pickedTile ? (
            <Anchor component="button" type="button" size="xs" mih={48} onClick={() => setPicked(null)}>
              Show all
            </Anchor>
          ) : filterHere ? undefined : (
            <Anchor component="button" type="button" size="xs" mih={48} onClick={() => onOpen({ kind: 'jobs' })}>
              Jobs list
            </Anchor>
          )
        }
      >
        {open.length === 0 ? (
          <Text size="sm" c="dimmed">
            {MY_JOBS_EMPTY}
          </Text>
        ) : (
          <Stack gap={6}>
            {open.map((row) => (
              <NamedJobRow
                key={row.id}
                phone={phone}
                showWorker={false}
                job={asNamed(row)}
                onOpen={() => openJob(row.id)}
              />
            ))}
          </Stack>
        )}
      </Section>
      <Section title="Recent">
        {recent.length === 0 ? (
          <Text size="sm" c="dimmed">
            {MY_JOBS_EMPTY}
          </Text>
        ) : (
          <Stack gap={6}>
            {recent.map((item) => (
              <UnstyledButton
                key={item.id}
                onClick={() => openJob(item.jobId)}
                mih={56}
                style={{ borderRadius: 12, padding: '8px 12px', border: '1px solid var(--mantine-color-default-border)' }}
              >
                <Group justify="space-between" wrap="nowrap" gap="xs" align="flex-start">
                  <Box style={{ minWidth: 0, flex: 1 }}>
                    <Text size="sm" fw={500} lineClamp={1}>
                      {item.title}
                    </Text>
                    <Text size="xs" c="dimmed" lineClamp={phone ? 2 : 1}>
                      {[item.job, item.kind === 'note' ? '' : item.detail].filter(Boolean).join(' · ') || 'Job'}
                    </Text>
                  </Box>
                  <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                    {shortDate(item.at)}
                  </Text>
                </Group>
              </UnstyledButton>
            ))}
          </Stack>
        )}
      </Section>
    </Stack>
  )
}

/**
 * A field worker's Home in their own space: their jobs in each organisation they work in, read
 * with their own account (they never open the organisation). Office roles see nothing here.
 */
export function MyJobsHome({
  api,
  surface,
  onOpen,
  refreshKey,
}: {
  api: OperationsApi | null
  surface: 'portal' | 'phone'
  onOpen: (target: JobsDashboardTarget) => void
  refreshKey?: number
}) {
  const [orgs, setOrgs] = useState<Array<{ orgTenantId: string; orgName: string }>>([])
  useEffect(() => {
    if (!api) return
    let cancelled = false
    api
      .memberOrgs()
      .then((memberships) => {
        if (cancelled) return
        setOrgs(memberships.filter((membership) => FIELD_ROLES.has(String(membership.role || '').toLowerCase())))
      })
      .catch(() => !cancelled && setOrgs([]))
    return () => {
      cancelled = true
    }
  }, [api, refreshKey])

  if (!api || orgs.length === 0) return null
  return (
    <Stack gap="lg">
      {orgs.map((org) => (
        <Box key={org.orgTenantId}>
          <Text fw={500} size={surface === 'phone' ? 'sm' : 'md'} mb={8}>
            My jobs · {org.orgName}
          </Text>
          <MyJobs
            api={api}
            surface={surface}
            onOpen={onOpen}
            refreshKey={refreshKey}
            orgTenantId={org.orgTenantId}
            fallback={
              <Text size="sm" c="dimmed">
                Your jobs could not be loaded right now. Try again in a moment.
              </Text>
            }
          />
        </Box>
      ))}
    </Stack>
  )
}

/** One job as the office names it: store, order number, site, worker, status and its urgent marks. */
function NamedJobRow({
  job,
  phone,
  onOpen,
  onOpenRelated,
  showWorker = true,
  showDirections = false,
  surface = 'portal',
  api = null,
  deviceFix,
}: {
  job: NamedJob
  phone: boolean
  onOpen: () => void
  /** Opens the other job at this store without opening this row. */
  onOpenRelated?: (runId: string) => void
  showWorker?: boolean
  /** Worker Home Today: distance + maps from here to the site. */
  showDirections?: boolean
  surface?: 'portal' | 'phone'
  api?: OperationsApi | null
  deviceFix?: { lat: number; lng: number } | null
}) {
  const status = JOB_CATEGORY_WORDS[job.category]
  // A job with no reference falls back to its record id on the server; never show that.
  const reference = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(job.reference || '')) ? '' : job.reference
  const title = [
    job.storeNumber ? storeLabel(job.storeNumber, job.storeName) : job.storeName,
    job.poNumber ? `PO ${job.poNumber}` : reference,
  ]
    .filter(Boolean)
    .join(' · ')
  const where = [
    job.location,
    !showWorker ? '' : job.workerName ? `Worker: ${job.workerName}` : 'No worker yet',
    job.scheduledDate ? `Booked ${shortDate(job.scheduledDate)}` : `Came in ${shortDate(job.receivedAt)}`,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <Stack gap={6}>
      <UnstyledButton
        onClick={onOpen}
        mih={56}
        style={{ borderRadius: 12, padding: '8px 12px', border: '1px solid var(--mantine-color-default-border)' }}
      >
        <Group justify="space-between" wrap={phone ? 'wrap' : 'nowrap'} gap="xs" align="flex-start">
          <Box style={{ minWidth: 0, flex: 1 }}>
            <Text size="sm" fw={500} lineClamp={1}>
              {title || 'Job'}
            </Text>
            {job.description && (
              <Text size="sm" lineClamp={phone ? 2 : 1}>
                {job.description}
              </Text>
            )}
            <Text size="xs" c="dimmed" lineClamp={phone ? 2 : 1}>
              {where}
            </Text>
            {job.sameStoreWith && (
              <Text size="xs" c={`${JOB_MARKS.same_store.color}.7`} lineClamp={2}>
                {job.sameStoreWith.workerName || 'Someone'} is already on {job.sameStoreWith.reference} at this store.
                Ask them to cover this one.
              </Text>
            )}
          </Box>
          <Stack gap={4} align={phone ? 'flex-start' : 'flex-end'} style={{ flexShrink: 0 }}>
            {status && (
              <Badge variant="light" color={status.color}>
                {status.label}
              </Badge>
            )}
            {job.step && (
              <Text size="xs" fw={500}>
                {job.step}
              </Text>
            )}
            <JobMarkBadges marks={job.marks} />
          </Stack>
        </Group>
      </UnstyledButton>
      {job.sameStoreWith && onOpenRelated && (
        <RelatedOpenLink
          label={`Open ${job.sameStoreWith.reference}`}
          surface={phone ? 'phone' : surface}
          onOpen={() => onOpenRelated(job.sameStoreWith!.id)}
        />
      )}
      {showDirections && (
        <SiteGoingThere
          api={api}
          site={{ address: job.location }}
          surface={surface}
          deviceFix={deviceFix}
          fullWidth={phone}
          variant="default"
        />
      )}
    </Stack>
  )
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Paper withBorder radius="md" p="md" style={{ minWidth: 0 }}>
      <Group justify="space-between" mb="sm" wrap="wrap" gap="xs">
        <Title order={5}>{title}</Title>
        {action}
      </Group>
      {children}
    </Paper>
  )
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <Group gap={4} wrap="nowrap">
      <Box w={8} h={8} style={{ borderRadius: 2, background: color }} />
      <Text size="xs" c="dimmed">
        {label}
      </Text>
    </Group>
  )
}

function Bar({ value, max, color }: { value: number; max: number; color: string }) {
  return (
    <Box
      w={8}
      style={{ height: `${Math.max(value ? 4 : 1, (value / max) * 100)}%`, background: color, borderRadius: 2 }}
    />
  )
}

/** Name, open count with a bar scaled to the busiest row, and a short note. */
function RankList({
  rows,
  color,
}: {
  rows: Array<{ key: string; label: string; value: number; hint: string; unit?: string }>
  color: string
}) {
  const top = Math.max(1, ...rows.map((row) => row.value))
  return (
    <Stack gap={8}>
      {rows.map((row) => (
        <Box key={row.key}>
          <Group justify="space-between" wrap="nowrap" gap="xs">
            <Text size="sm" truncate style={{ minWidth: 0 }}>
              {row.label}
            </Text>
            <Text size="sm" fw={700} style={{ flexShrink: 0 }}>
              {row.value} {row.unit || 'open'}
            </Text>
          </Group>
          <Progress value={(row.value / top) * 100} color={color} size="sm" radius="xl" mt={2} />
          <Text size="xs" c="dimmed">
            {row.hint}
          </Text>
        </Box>
      ))}
    </Stack>
  )
}

const BRANCH_STAGES = [
  { key: 'unassigned', label: 'Unassigned', color: 'gray' },
  { key: 'assigned', label: 'Assigned', color: 'indigo' },
  { key: 'inProgress', label: 'In progress', color: 'blue' },
  { key: 'onHold', label: 'On hold', color: 'orange' },
  { key: 'failed', label: 'Visit failed', color: 'red' },
] as const

type BranchRow = NonNullable<JobReport['byBranch']>[number]

/** Each branch's open jobs as one bar split by stage, with its urgent and finished counts beside it. */
function BranchStatus({ branches, phone }: { branches: BranchRow[]; phone: boolean }) {
  return (
    <Stack gap="sm">
      <SimpleGrid cols={phone ? 1 : { base: 1, sm: 2, xl: 3 }} spacing="md" verticalSpacing="sm">
        {branches.map((branch) => (
          <Box key={branch.branch} style={{ minWidth: 0 }}>
            <Group justify="space-between" wrap="nowrap" gap="xs" mb={4}>
              <Text size="sm" fw={600} truncate style={{ minWidth: 0 }}>
                {branch.branch}
              </Text>
              <Group gap={6} wrap="nowrap" style={{ flexShrink: 0 }}>
                {Boolean(branch.urgent) && (
                  <Badge size="sm" color="red" variant="light">
                    {branch.urgent} urgent
                  </Badge>
                )}
                <Text size="sm" fw={700}>
                  {branch.open} open
                </Text>
              </Group>
            </Group>
            <Progress.Root size="md" radius="xl">
              {BRANCH_STAGES.map((stage) => {
                const value = branch[stage.key] || 0
                return value > 0 ? (
                  <Tooltip key={stage.key} label={`${stage.label}: ${value}`}>
                    <Progress.Section value={(value / Math.max(1, branch.open)) * 100} color={stage.color} />
                  </Tooltip>
                ) : null
              })}
            </Progress.Root>
            <Text size="xs" c="dimmed" mt={4} lineClamp={2}>
              {[
                ...BRANCH_STAGES.filter((stage) => branch[stage.key]).map(
                  (stage) => `${branch[stage.key]} ${stage.label.toLowerCase()}`,
                ),
                `${branch.completed} done`,
              ].join(' · ')}
            </Text>
          </Box>
        ))}
      </SimpleGrid>
      <Group gap="sm">
        {BRANCH_STAGES.map((stage) => (
          <Legend key={stage.key} color={`var(--mantine-color-${stage.color}-6)`} label={stage.label} />
        ))}
      </Group>
    </Stack>
  )
}
