import { useCallback, useEffect, useState } from 'react'
import { Button, Drawer, Stack, Text } from '@mantine/core'

import {
  allowInstalls,
  downloadAndInstall,
  installsAllowed,
  listenForUpdateNudge,
  newerInstall,
  type MobileNativeRelease,
} from '@/lib/appUpdate'

/**
 * A newer install file is on the server. Android still asks the person to confirm.
 * Closing the sheet leaves the current version running until the next open.
 */
export function AppUpdateSheet() {
  const [release, setRelease] = useState<MobileNativeRelease | null>(null)
  const [allowed, setAllowed] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [opened, setOpened] = useState(false)

  const look = useCallback(async () => {
    try {
      const next = await newerInstall()
      if (!next) return
      setRelease(next)
      setAllowed(await installsAllowed().catch(() => false))
      setOpened(true)
    } catch {
      // A failed check leaves the installed version running.
    }
  }, [])

  useEffect(() => {
    void look()
    const nudge = listenForUpdateNudge(() => {
      void look()
    })
    return () => {
      void nudge?.remove()
    }
  }, [look])

  const install = async () => {
    if (!release) return
    setBusy(true)
    setError(null)
    try {
      if (!allowed) {
        await allowInstalls()
        setAllowed(await installsAllowed().catch(() => false))
        return
      }
      await downloadAndInstall(release)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The update did not install')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Drawer
      opened={opened && Boolean(release)}
      onClose={() => setOpened(false)}
      position="bottom"
      size="auto"
      title="Update the app"
      styles={{ content: { borderRadius: '16px 16px 0 0' } }}
    >
      <div className="sheet-handle" aria-hidden />
      <Stack gap="sm" p="md" pb="calc(16px + var(--app-safe-bottom, 0px))">
        <Text size="sm">
          {allowed
            ? 'This installs the new version. Android will ask you to confirm.'
            : 'Allow this app to install updates, then come back and try again.'}
        </Text>
        {release?.versionName ? (
          <Text size="sm" c="dimmed">
            Version {release.versionName}
          </Text>
        ) : null}
        {error ? (
          <Text size="sm" c="red">
            {error}
          </Text>
        ) : null}
        <Button radius="xl" mih={48} loading={busy} onClick={() => void install()}>
          {allowed ? 'Update the app' : 'Allow installs'}
        </Button>
      </Stack>
    </Drawer>
  )
}
