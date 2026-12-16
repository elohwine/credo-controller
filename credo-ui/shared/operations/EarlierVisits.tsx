import { useEffect, useMemo, useState } from 'react'
import { Group, Paper, Stack, Text } from '@mantine/core'
import { IconHistory } from '@tabler/icons-react'

import {
  earlierVisits,
  lastFailedVisitLine,
  redoBaseOf,
  redoNumberOf,
  type EarlierVisit,
} from '../../../src/config/failedVisit'
import type { JobRegisterRow, OperationsApi } from './operationsApi'
import { RelatedOpenLink } from './RelatedOpenLink'

export { lastFailedVisitLine }

const dayWord = (iso?: string) =>
  iso && !Number.isNaN(new Date(iso).getTime())
    ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
    : ''

export function useEarlierVisits(
  api: OperationsApi | null,
  job: { id: string; output?: any; input?: any },
): EarlierVisit[] {
  const state = job.output || {}
  const input = state.workflowInput || job.input || {}
  const reference = String(input.reference || input.poNumber || '')
  const storeNumber = String(input.storeNumber || '')
  const [siblings, setSiblings] = useState<JobRegisterRow[]>([])

  useEffect(() => {
    if (!api || redoNumberOf(reference) < 2) return
    let cancelled = false
    api
      .jobs({ q: redoBaseOf(reference), storeNumber: storeNumber || undefined })
      .then((page) => !cancelled && setSiblings(page.items || []))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [api, reference, storeNumber])

  return useMemo(
    () => earlierVisits({ runId: job.id, state, reference, storeNumber, jobs: siblings }),
    [job.id, state, reference, storeNumber, siblings],
  )
}

/**
 * Earlier visits for the next worker: the visits that failed on this job and, for a job booked again
 * (1199_2), the earlier bookings of the same job at the same store, with what went wrong. Shown under the
 * Brief on the website and the phone. Nothing is shown for a job that has no history.
 */
export function EarlierVisits({
  api,
  job,
  surface,
  onOpenJob,
}: {
  api: OperationsApi | null
  job: { id: string; output?: any; input?: any }
  surface: 'portal' | 'phone'
  /** Office (and Brief): open an earlier booking of the same job. */
  onOpenJob?: (runId: string) => void
}) {
  const visits = useEarlierVisits(api, job)
  if (!visits.length) return null
  const phone = surface === 'phone'

  return (
    <Stack gap="xs" data-testid="earlier-visits">
      <Text fw={500}>Earlier visits</Text>
      <Text size="sm" c="dimmed">
        What went wrong before, so this visit starts with it in mind.
      </Text>
      {visits.map((visit) => (
        <Paper key={visit.key} withBorder radius="md" p="sm" style={phone ? { minHeight: 56 } : undefined}>
          <Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
            <Stack gap={2} style={{ minWidth: 0, flex: 1 }}>
              <Text size="sm" fw={500}>
                <IconHistory size={14} aria-hidden style={{ verticalAlign: 'text-bottom', marginRight: 6 }} />
                {visit.title}
                {dayWord(visit.at) ? ` · ${dayWord(visit.at)}` : ''}
              </Text>
              {visit.detail && (
                <Text size="sm" c="dimmed">
                  {visit.detail}
                </Text>
              )}
            </Stack>
            {visit.jobId && onOpenJob && (
              <RelatedOpenLink
                label={visit.reference ? `Open ${visit.reference}` : 'Open job'}
                surface={surface}
                onOpen={() => onOpenJob(visit.jobId!)}
              />
            )}
          </Group>
        </Paper>
      ))}
    </Stack>
  )
}

/**
 * One line on Details when there is prior failure history, so workers who skip Brief still see it.
 */
export function LastFailedVisitHint({
  api,
  job,
}: {
  api: OperationsApi | null
  job: { id: string; output?: any; input?: any }
}) {
  const visits = useEarlierVisits(api, job)
  const line = lastFailedVisitLine(visits)
  if (!line) return null
  return (
    <Text size="sm" c="dimmed" data-testid="last-failed-visit-hint">
      {line}
    </Text>
  )
}
