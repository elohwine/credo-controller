import { useEffect, useState } from 'react'
import { Button, Loader, Stack, Text } from '@mantine/core'
import { useUiStore } from '@/lib/state/ui'

/** If whatever was opening never reports back, give the screen back after this long. */
const BLOCKING_TIMEOUT_MS = 60_000
/** After this long the screen says it is still working, so a slow wait never looks like a freeze. */
const STILL_WORKING_MS = 8_000

/**
 * The single full-screen wait, used only when the next screen cannot show anything until
 * it has loaded (opening a job from the inbox, switching organisation).
 */
export function BlockingOverlay() {
  const blocking = useUiStore((state) => state.blocking)
  const unblock = useUiStore((state) => state.unblock)

  const [slow, setSlow] = useState(false)

  useEffect(() => {
    setSlow(false)
    if (!blocking) return
    const timer = window.setTimeout(() => unblock(blocking.key), BLOCKING_TIMEOUT_MS)
    const slowTimer = window.setTimeout(() => setSlow(true), STILL_WORKING_MS)
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(slowTimer)
    }
  }, [blocking, unblock])

  if (!blocking) return null
  return (
    <div
      role="alertdialog"
      aria-busy="true"
      aria-label={blocking.title}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 3000,
        background: 'rgba(248, 250, 252, 0.94)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <Stack align="center" gap="sm" maw={320}>
        <Loader size="md" />
        <Text fw={700} ta="center">
          {blocking.title}
        </Text>
        {blocking.detail ? (
          <Text size="sm" c="dimmed" ta="center">
            {blocking.detail}
          </Text>
        ) : null}
        {slow ? (
          <Text size="sm" c="dimmed" ta="center" data-testid="blocking-still-working">
            Still working. This is taking longer than usual; please keep the app open.
          </Text>
        ) : null}
        <Button variant="subtle" size="xs" onClick={() => unblock(blocking.key)}>
          Hide
        </Button>
      </Stack>
    </div>
  )
}
