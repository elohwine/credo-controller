import { useEffect, useMemo, useState } from 'react'
import { Badge, Group, Paper, Stack, Text } from '@mantine/core'
import { IconAlertTriangle, IconBuildingStore, IconCopy, IconHistory } from '@tabler/icons-react'

import { useEarlierVisits } from './EarlierVisits'
import { JOB_MARKS, type OperationsApi, type ScheduleCheck } from './operationsApi'
import { RelatedOpenLink } from './RelatedOpenLink'

export type DuplicateTarget = { kind: 'job' | 'intake'; id: string; reference: string }

type RelatedRow = {
  key: string
  kind: 'possible_repeat' | 'same_store' | 'store_job' | 'earlier'
  title: string
  detail?: string
  openLabel?: string
  onOpen?: () => void
}

/**
 * Office-only: possible repeat, also-at-this-store, other open jobs at the store, and failed/earlier
 * visits — each with an Open link when the other booking exists. Workers do not see this panel.
 */
export function JobRelatedPanel({
  api,
  surface,
  job,
  sameStoreWith,
  duplicateOf,
  onOpenJob,
  onOpenIntake,
}: {
  api: OperationsApi | null
  surface: 'portal' | 'phone'
  job: { id: string; output?: any; input?: any }
  sameStoreWith?: { id: string; reference: string; workerName?: string; assigneeId?: string }
  duplicateOf?: DuplicateTarget
  onOpenJob?: (runId: string) => void
  onOpenIntake?: (intakeId: string) => void
}) {
  const input = (job.output || {}).workflowInput || job.input || {}
  const storeNumber = String(input.storeNumber || '').trim()
  const phone = surface === 'phone'
  const [check, setCheck] = useState<ScheduleCheck | null>(null)
  const visits = useEarlierVisits(api, job)

  useEffect(() => {
    if (!api || !storeNumber) {
      setCheck(null)
      return
    }
    let cancelled = false
    api
      .scheduleCheck({ storeNumber, excludeRunId: job.id })
      .then((value) => !cancelled && setCheck(value))
      .catch(() => !cancelled && setCheck(null))
    return () => {
      cancelled = true
    }
  }, [api, storeNumber, job.id])

  const rows = useMemo(() => {
    const out: RelatedRow[] = []
    const seen = new Set<string>()
    const markSeen = (id?: string) => {
      if (!id || seen.has(id)) return false
      seen.add(id)
      return true
    }

    if (duplicateOf && markSeen(duplicateOf.id)) {
      out.push({
        key: `dup:${duplicateOf.id}`,
        kind: 'possible_repeat',
        title: `Possible repeat · ${duplicateOf.reference}`,
        detail: 'Same store and order number as another booking. Check it is not the same job.',
        openLabel: `Open ${duplicateOf.reference}`,
        onOpen:
          duplicateOf.kind === 'job'
            ? onOpenJob
              ? () => onOpenJob(duplicateOf.id)
              : undefined
            : onOpenIntake
              ? () => onOpenIntake(duplicateOf.id)
              : undefined,
      })
    }

    if (sameStoreWith && markSeen(sameStoreWith.id)) {
      out.push({
        key: `same:${sameStoreWith.id}`,
        kind: 'same_store',
        title: `${sameStoreWith.workerName || 'Someone'} is already on ${sameStoreWith.reference}`,
        detail: JOB_MARKS.same_store.hint,
        openLabel: `Open ${sameStoreWith.reference}`,
        onOpen: onOpenJob ? () => onOpenJob(sameStoreWith.id) : undefined,
      })
    }

    for (const open of check?.storeOpenJobs || []) {
      if (!markSeen(open.runId)) continue
      out.push({
        key: `store:${open.runId}`,
        kind: 'store_job',
        title: `Also open · ${open.reference}`,
        detail: [open.step, open.scheduledDate ? `booked ${open.scheduledDate}` : ''].filter(Boolean).join(' · ') || undefined,
        openLabel: `Open ${open.reference}`,
        onOpen: onOpenJob ? () => onOpenJob(open.runId) : undefined,
      })
    }

    for (const waiting of check?.storeWaiting || []) {
      if (!markSeen(waiting.id)) continue
      out.push({
        key: `wait:${waiting.id}`,
        kind: 'store_job',
        title: `Waiting to book · ${waiting.reference}`,
        detail: 'Not booked yet for this store.',
        openLabel: `Open ${waiting.reference}`,
        onOpen: onOpenIntake ? () => onOpenIntake(waiting.id) : undefined,
      })
    }

    for (const visit of visits) {
      if (visit.kind === 'earlier_job' && visit.jobId) {
        if (!markSeen(visit.jobId)) continue
        out.push({
          key: visit.key,
          kind: 'earlier',
          title: visit.title,
          detail: visit.detail,
          openLabel: visit.reference ? `Open ${visit.reference}` : 'Open job',
          onOpen: onOpenJob ? () => onOpenJob(visit.jobId!) : undefined,
        })
        continue
      }
      out.push({
        key: visit.key,
        kind: 'earlier',
        title: visit.title,
        detail: visit.detail,
      })
    }

    return out
  }, [check, duplicateOf, sameStoreWith, visits, onOpenJob, onOpenIntake])

  if (!rows.length) return null

  return (
    <Stack gap="xs" data-testid="job-related-panel">
      <Text fw={500}>Related at this store</Text>
      <Text size="sm" c="dimmed">
        Possible repeats, other jobs at this store, and earlier failed visits. Open one to compare or ask the person already on site to cover both.
      </Text>
      {rows.map((row) => (
        <Paper key={row.key} withBorder radius="md" p="sm" style={phone ? { minHeight: 56 } : undefined}>
          <Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
            <Stack gap={4} style={{ minWidth: 0, flex: 1 }}>
              <Group gap={6} wrap="wrap">
                <RelatedKindBadge kind={row.kind} />
                <Text size="sm" fw={500} lineClamp={2}>
                  {row.kind === 'earlier' ? (
                    <>
                      <IconHistory size={14} aria-hidden style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />
                      {row.title}
                    </>
                  ) : (
                    row.title
                  )}
                </Text>
              </Group>
              {row.detail && (
                <Text size="sm" c="dimmed" lineClamp={2}>
                  {row.detail}
                </Text>
              )}
            </Stack>
            {row.onOpen && row.openLabel && (
              <RelatedOpenLink label={row.openLabel} surface={surface} onOpen={row.onOpen} />
            )}
          </Group>
        </Paper>
      ))}
    </Stack>
  )
}

function RelatedKindBadge({ kind }: { kind: RelatedRow['kind'] }) {
  if (kind === 'possible_repeat') {
    return (
      <Badge size="sm" variant="light" color="red" leftSection={<IconCopy size={12} />}>
        Possible repeat
      </Badge>
    )
  }
  if (kind === 'same_store') {
    return (
      <Badge size="sm" variant="filled" color={JOB_MARKS.same_store.color} leftSection={<IconBuildingStore size={12} />}>
        {JOB_MARKS.same_store.label}
      </Badge>
    )
  }
  if (kind === 'earlier') {
    return (
      <Badge size="sm" variant="filled" color={JOB_MARKS.repeat_visit.color} leftSection={<IconAlertTriangle size={12} />}>
        {JOB_MARKS.repeat_visit.label}
      </Badge>
    )
  }
  return (
    <Badge size="sm" variant="light" color="orange" leftSection={<IconBuildingStore size={12} />}>
      Same store
    </Badge>
  )
}
