import { Badge, Group } from '@mantine/core'

import { JOB_MARK_ORDER, JOB_MARKS, type JobMark } from './operationsApi'

/** The urgent marks on a job, filled so they stand apart from its status badge. */
export function JobMarkBadges({ marks, size = 'sm' }: { marks?: JobMark[]; size?: 'xs' | 'sm' | 'md' }) {
  if (!marks?.length) return null
  return (
    <Group gap={4} wrap="wrap">
      {JOB_MARK_ORDER.filter((mark) => marks.includes(mark)).map((mark) => (
        <Badge key={mark} size={size} variant="filled" color={JOB_MARKS[mark].color} title={JOB_MARKS[mark].hint}>
          {JOB_MARKS[mark].label}
        </Badge>
      ))}
    </Group>
  )
}
