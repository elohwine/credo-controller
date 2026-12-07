import React from 'react'
import { useRouter } from 'next/router'
import { Button, Stack, Switch, Text, Title } from '@mantine/core'
import { IconArrowLeft } from '@tabler/icons-react'
import AppShellMobile from '@/components/layout/AppShellMobile'
import { APP_UPDATE_EVENT, autoScreenUpdates, setAutoScreenUpdates } from '@/lib/appUpdate'

/** Phone only. The website has no screen updater. On until the person turns it off. */
export default function UpdateSettingsPage() {
  const router = useRouter()
  const [on, setOn] = React.useState(true)
  React.useEffect(() => {
    const read = () => setOn(autoScreenUpdates())
    read()
    window.addEventListener(APP_UPDATE_EVENT, read)
    return () => window.removeEventListener(APP_UPDATE_EVENT, read)
  }, [])

  return (
    <AppShellMobile>
      <Stack p="md" gap="md">
        <Button variant="subtle" color="gray" leftSection={<IconArrowLeft size={16} />} w="fit-content" onClick={() => void router.push('/settings/')}>
          Settings
        </Button>
        <div>
          <Title order={3}>Automatic updates</Title>
          <Text size="sm" c="dimmed">
            {on
              ? 'New screens install themselves, including while the app is open. You will see Updated when one finishes.'
              : 'New screens wait until the next time you open the app.'}
          </Text>
        </div>
        <Switch
          checked={on}
          onChange={(event) => setAutoScreenUpdates(event.currentTarget.checked)}
          label="Automatic updates"
          size="md"
          styles={{ body: { minHeight: 48, alignItems: 'center' }, label: { fontSize: 16 } }}
        />
      </Stack>
    </AppShellMobile>
  )
}
