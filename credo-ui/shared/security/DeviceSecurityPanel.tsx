import React, { useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Group, Modal, Paper, Stack, Text, ThemeIcon } from '@mantine/core'
import { IconAlertCircle, IconFingerprint, IconLock } from '@tabler/icons-react'

export interface AccountDevice {
  id: string
  label?: string | null
  createdAt: string
  revokedAt?: string
  verifiedAt?: string
  usage?: string
  localLoginKey?: boolean
}

function whereItWorks(device: AccountDevice): string | null {
  if (device.usage !== 'login') return null
  if (device.localLoginKey === true) return 'Works on this phone.'
  if (device.localLoginKey === false) return 'Another phone, or the app was reinstalled here.'
  return 'Works only on the phone where it was turned on.'
}

/** "Your phones": the phones that sign this person in or confirm money, each with Remove access. */
export function DeviceSecurityPanel({ load, remove }: {
  load: () => Promise<AccountDevice[]>
  remove: (id: string) => Promise<void>
}) {
  const [devices, setDevices] = useState<AccountDevice[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [selected, setSelected] = useState<AccountDevice | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try { setDevices(await load()) }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not load your phones.') }
    finally { setLoading(false) }
  }, [load])
  useEffect(() => { void refresh() }, [refresh])

  const revoke = async () => {
    if (!selected || removing) return
    setRemoving(true)
    setError(null)
    try {
      await remove(selected.id)
      setDevices((current) => current.map((item) => item.id === selected.id ? { ...item, revokedAt: new Date().toISOString() } : item))
      setSelected(null)
    } catch (failure) {
      setSelected(null)
      setError(failure instanceof Error ? failure.message : 'The phone could not be removed.')
    } finally { setRemoving(false) }
  }

  const active = devices.filter((device) => !device.revokedAt)
  return (
    <Stack gap="sm" aria-label="Your phones">
      <Group justify="space-between" gap="sm">
        <Text fw={500} size="md">Your phones</Text>
        <Button variant="subtle" radius="xl" mih={48} loading={loading} onClick={() => void refresh()}>
          Refresh
        </Button>
      </Group>
      {error && (
        <Alert color="danger" variant="light" icon={<IconAlertCircle size={16} />}>{error}</Alert>
      )}
      {!loading && !active.length && !error && (
        <Text size="sm" c="dimmed">No phones added yet.</Text>
      )}
      {active.map((device) => {
        const login = device.usage === 'login'
        const where = whereItWorks(device)
        return (
          <Paper key={device.id} withBorder radius="md" p="md">
            <Group gap="md" wrap="nowrap" align="flex-start">
              <ThemeIcon size={40} radius="xl" variant="light" color="credentis">
                {login ? <IconLock size={22} /> : <IconFingerprint size={22} />}
              </ThemeIcon>
              <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
                <Group gap="xs" justify="space-between" wrap="nowrap">
                  <Text fw={500} size="sm" truncate>{device.label || 'Android phone'}</Text>
                  <Badge variant="light" radius="sm" color={device.verifiedAt ? 'success' : 'warning'}>
                    {device.verifiedAt ? 'Ready' : 'Turn on again'}
                  </Badge>
                </Group>
                <Text size="sm" c="dimmed">
                  {login ? 'Signs you in' : 'Confirms money'} · added {new Date(device.createdAt).toLocaleDateString()}
                </Text>
                {where && <Text size="xs" c="dimmed">{where}</Text>}
              </Stack>
            </Group>
            <Group justify="flex-end" mt="xs">
              <Button variant="subtle" color="danger" radius="xl" mih={48} onClick={() => setSelected(device)}>
                Remove access
              </Button>
            </Group>
          </Paper>
        )
      })}
      <Modal
        opened={Boolean(selected)}
        onClose={() => { if (!removing) setSelected(null) }}
        title="Remove this phone?"
        centered
      >
        <Stack gap="md">
          <Text size="sm">
            It can no longer sign you in or confirm money. You are signed out everywhere, including here. Other phones
            you added can still sign in.
          </Text>
          <Group justify="flex-end" gap="sm">
            <Button variant="default" radius="xl" mih={48} disabled={removing} onClick={() => setSelected(null)}>
              Keep it
            </Button>
            <Button color="danger" radius="xl" mih={48} loading={removing} onClick={() => void revoke()}>
              Remove and sign out
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  )
}
