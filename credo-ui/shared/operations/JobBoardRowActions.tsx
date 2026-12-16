import type { MouseEvent, ReactNode } from 'react'
import { ActionIcon, Group, Tooltip } from '@mantine/core'
import { IconArchive, IconFlag, IconPin, IconPinFilled } from '@tabler/icons-react'

import type { OperationsApi } from './operationsApi'

function Hint({ surface, label, children }: { surface: 'portal' | 'phone'; label: string; children: ReactNode }) {
  if (surface === 'phone') return <>{children}</>
  return (
    <Tooltip label={label} withArrow>
      {children}
    </Tooltip>
  )
}

/**
 * Outlook-style row actions for office Jobs list: follow-up, pin, archive.
 * Never hard-deletes. stopPropagation so the row still opens the job.
 */
export function JobBoardRowActions({
  runId,
  surface,
  api,
  pinned,
  followUp,
  archived,
  notify,
  onChanged,
}: {
  runId: string
  surface: 'portal' | 'phone'
  api: OperationsApi | null
  pinned?: boolean
  followUp?: boolean
  archived?: boolean
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
  onChanged?: () => void
}) {
  if (!api) return null
  const size = surface === 'phone' ? 48 : 36
  const icon = 18
  const stop = (event: MouseEvent) => {
    event.stopPropagation()
    event.preventDefault()
  }
  const flag = async () => {
    try {
      await api.setBoardFlags(runId, { followUp: !followUp })
      notify(followUp ? 'Follow-up cleared.' : 'Flagged for follow-up.', 'success')
      onChanged?.()
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not update follow-up.', 'error')
    }
  }
  const pin = async () => {
    try {
      await api.setBoardFlags(runId, { pinned: !pinned })
      notify(pinned ? 'Unpinned.' : 'Pinned to the top of the list.', 'success')
      onChanged?.()
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not update pin.', 'error')
    }
  }
  const archive = async () => {
    try {
      await api.archiveJobs([runId], !archived)
      notify(archived ? 'Job restored to the working board.' : 'Job archived from the working board.', 'success')
      onChanged?.()
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not archive that job.', 'error')
    }
  }
  return (
    <Group gap={4} wrap="nowrap" onClick={stop}>
      <Hint surface={surface} label={followUp ? 'Clear follow-up' : 'Follow up'}>
        <ActionIcon
          aria-label={followUp ? 'Clear follow-up' : 'Follow up'}
          variant={followUp ? 'filled' : 'subtle'}
          color={followUp ? 'yellow' : 'gray'}
          size={size}
          radius="xl"
          onClick={(event) => {
            stop(event)
            void flag()
          }}
        >
          <IconFlag size={icon} />
        </ActionIcon>
      </Hint>
      <Hint surface={surface} label={pinned ? 'Unpin' : 'Pin'}>
        <ActionIcon
          aria-label={pinned ? 'Unpin' : 'Pin'}
          variant={pinned ? 'filled' : 'subtle'}
          color={pinned ? 'credentis' : 'gray'}
          size={size}
          radius="xl"
          onClick={(event) => {
            stop(event)
            void pin()
          }}
        >
          {pinned ? <IconPinFilled size={icon} /> : <IconPin size={icon} />}
        </ActionIcon>
      </Hint>
      <Hint surface={surface} label={archived ? 'Restore' : 'Archive'}>
        <ActionIcon
          aria-label={archived ? 'Restore' : 'Archive'}
          variant="subtle"
          color="gray"
          size={size}
          radius="xl"
          onClick={(event) => {
            stop(event)
            void archive()
          }}
        >
          <IconArchive size={icon} />
        </ActionIcon>
      </Hint>
    </Group>
  )
}
