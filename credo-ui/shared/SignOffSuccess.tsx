import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Box, Button, Progress, Stack, Text, Title } from '@mantine/core'
import { JOB_SIGNOFF_REDIRECT_DELAY_MS, signOffNext } from './jobActivity'

/**
 * The "saved" screen after a sign-off, the same on the website and the phone. The animation sits on
 * a tonal disc so it reads in light and dark. With `autoCloseMs` it counts down and then calls
 * `onClose`, the same call the Close button makes; once only. Without it, it waits for Close.
 */
export function SignOffSuccess({
  animation,
  title,
  detail,
  staysOnJob,
  autoCloseMs,
  closeLabel = 'Close',
  onClose,
}: {
  animation: ReactNode
  title: string
  detail?: string
  /** Picks the words under the animation: back to the job, or on to the person's own activity. */
  staysOnJob?: boolean
  /** Pass `JOB_SIGNOFF_REDIRECT_DELAY_MS` for a job sign-off. */
  autoCloseMs?: number
  closeLabel?: string
  onClose: () => void
}) {
  const total = Math.max(1, Math.round((autoCloseMs ?? JOB_SIGNOFF_REDIRECT_DELAY_MS) / 1000))
  const [left, setLeft] = useState(total)
  const closed = useRef(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const close = () => {
    if (closed.current) return
    closed.current = true
    onCloseRef.current()
  }

  useEffect(() => {
    if (!autoCloseMs) return
    setLeft(total)
    const started = Date.now()
    const tick = window.setInterval(() => {
      const remaining = Math.max(0, total - Math.floor((Date.now() - started) / 1000))
      setLeft(remaining)
      if (remaining === 0) {
        window.clearInterval(tick)
        close()
      }
    }, 250)
    return () => window.clearInterval(tick)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCloseMs, total])

  return (
    <Stack align="center" gap="sm" py="xs" role="status" aria-live="polite">
      <Box
        style={{
          width: 176,
          maxWidth: '100%',
          aspectRatio: '1',
          borderRadius: '50%',
          display: 'grid',
          placeItems: 'center',
          background: 'light-dark(var(--mantine-color-green-0), color-mix(in srgb, var(--mantine-color-green-9) 38%, var(--mantine-color-dark-7)))',
        }}
      >
        {animation}
      </Box>
      <Title order={4} ta="center" fw={500}>{title}</Title>
      {detail ? <Text size="sm" c="dimmed" ta="center">{detail}</Text> : null}
      {autoCloseMs ? (
        <Stack w="100%" gap={6} align="center">
          <Text size="sm" fw={500} ta="center">{signOffNext(Boolean(staysOnJob), left)}</Text>
          <Progress
            w="100%"
            size="xs"
            radius="xl"
            color="green"
            value={(left / total) * 100}
            aria-hidden
            styles={{ section: { transition: 'width 1s linear' } }}
          />
        </Stack>
      ) : null}
      <Button fullWidth variant="light" color="green" radius="xl" mih={48} onClick={close}>
        {closeLabel}
      </Button>
    </Stack>
  )
}
