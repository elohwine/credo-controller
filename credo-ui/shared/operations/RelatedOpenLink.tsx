import { Button } from '@mantine/core'
import { IconExternalLink } from '@tabler/icons-react'

/** Compact control that opens another job/intake without opening the current row. */
export function RelatedOpenLink({
  label,
  surface,
  onOpen,
}: {
  label: string
  surface: 'portal' | 'phone'
  onOpen: () => void
}) {
  return (
    <Button
      type="button"
      size={surface === 'phone' ? 'sm' : 'compact-sm'}
      variant="subtle"
      radius="xl"
      leftSection={<IconExternalLink size={16} />}
      style={surface === 'phone' ? { minHeight: 48 } : undefined}
      onClick={(event) => {
        event.stopPropagation()
        event.preventDefault()
        onOpen()
      }}
    >
      {label}
    </Button>
  )
}
