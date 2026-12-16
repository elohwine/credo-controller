import { useEffect, useState } from 'react'
import { Button, Loader, Stack, Text, useComputedColorScheme } from '@mantine/core'
import { selectBlockingTask, useTaskStore, type Task } from '../state/taskStore'

/** If whatever was opening never reports back, give the screen back after this long. */
const BLOCKING_TIMEOUT_MS = 60_000
/** After this long the screen says it is still working, so a slow wait never looks like a freeze. */
const STILL_WORKING_MS = 8_000

/**
 * The single full-screen wait, used only when the next screen cannot show anything until
 * it has loaded (opening a job from the inbox, switching organisation).
 * Driven by blocking tasks in the shared task store.
 */
export function BlockingOverlay() {
  const blocking = useTaskStore((state) => selectBlockingTask(state.tasks))
  const endTask = useTaskStore((state) => state.endTask)
  const [slow, setSlow] = useState(false)
  const colorScheme = useComputedColorScheme('light')

  useEffect(() => {
    setSlow(false)
    if (!blocking) return
    const timer = window.setTimeout(() => endTask(blocking.id), BLOCKING_TIMEOUT_MS)
    const slowTimer = window.setTimeout(() => setSlow(true), STILL_WORKING_MS)
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(slowTimer)
    }
  }, [blocking, endTask])

  if (!blocking) return null
  return (
    <BlockingOverlayBody
      task={blocking}
      slow={slow}
      onHide={() => endTask(blocking.id)}
      dark={colorScheme === 'dark'}
    />
  )
}

function BlockingOverlayBody({
  task,
  slow,
  onHide,
  dark,
}: {
  task: Task
  slow: boolean
  onHide: () => void
  dark: boolean
}) {
  return (
    <div
      role="alertdialog"
      aria-busy="true"
      aria-label={task.title}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 3000,
        background: dark ? 'rgba(15, 23, 42, 0.92)' : 'rgba(248, 250, 252, 0.94)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <Stack align="center" gap="sm" maw={320}>
        <Loader size="md" />
        <Text fw={500} ta="center">
          {task.title}
        </Text>
        {task.detail ? (
          <Text size="sm" c="dimmed" ta="center">
            {task.detail}
          </Text>
        ) : null}
        {slow ? (
          <Text size="sm" c="dimmed" ta="center" data-testid="blocking-still-working">
            Still working. This is taking longer than usual; please keep the app open.
          </Text>
        ) : null}
        <Button variant="subtle" size="xs" onClick={onHide}>
          Hide
        </Button>
      </Stack>
    </div>
  )
}
