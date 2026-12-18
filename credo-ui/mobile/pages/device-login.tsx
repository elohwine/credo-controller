import { PRODUCT_NAME, editionStaffCardSignsIn } from '@/lib/orgProfile'
import React, { useEffect, useState } from 'react'
import { useRouter } from 'next/router'
import { Button, List, Paper, Select, Stack, Text, Title } from '@mantine/core'
import { completeDeviceAuthorization, loginDevices, prepareDeviceAuthorization, type PreparedDeviceAuthorization } from '@/lib/deviceTrust'
import ErrorAlert from '@/components/shared/ErrorAlert'
import { friendlyRequestError } from '@/lib/requestError'

/** Hand the screen back to the browser tab that opened this request (Android only). */
async function backToBrowser(): Promise<void> {
  try {
    const { App } = await import('@capacitor/app')
    await App.minimizeApp()
  } catch {
    /* Not on Android: the person switches back themselves. */
  }
}

export default function DeviceLoginApproval() {
  const router = useRouter()
  const [walletId, setWalletId] = useState<string | null>(null)
  const [accounts, setAccounts] = useState<Array<{ value: string; label: string }>>([])
  const [challenge, setChallenge] = useState<PreparedDeviceAuthorization | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const request = typeof router.query.request === 'string' ? router.query.request : ''
  useEffect(() => {
    try {
      const devices = loginDevices()
      setAccounts(devices.map((item, index) => ({ value: item.walletId, label: `${item.label} · account ${index + 1}` })))
      if (devices.length === 1) setWalletId(devices[0].walletId)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Your device registration could not be read.')
    }
  }, [])
  useEffect(() => {
    setChallenge(null)
    if (!request || !walletId) return
    let active = true
    setBusy(true)
    prepareDeviceAuthorization({ purpose: 'web_login', walletId, authorizationRequest: request })
      .then((result) => { if (active) setChallenge(result) })
      .catch((error) => { if (active) setError(friendlyRequestError(error, 'Could not open this sign-in request')) })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [request, walletId])
  const approve = async () => {
    if (!challenge || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await completeDeviceAuthorization(challenge)
      if (!result.presented) throw new Error('The wallet did not confirm this request.')
      setDone(true)
      window.setTimeout(() => void backToBrowser(), 800)
    } catch (error) {
      setChallenge(null)
      setError(friendlyRequestError(error, 'Sign-in was not approved. Open a new request to try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="login-screen">
      <Paper className="login-content" p="lg">
        <Stack gap="lg">
          <Title order={1} size="h2">{done ? 'Sign-in approved' : 'Approve a website sign-in'}</Title>
          {done ? <>
            <Text>Return to the browser where you started. The website continues by itself.</Text>
            <Button size="lg" radius="xl" fullWidth onClick={() => void backToBrowser()}>Back to the website</Button>
          </> : <>
            <Text>Only approve a request you started yourself. Your device screen lock protects access to your {PRODUCT_NAME} account.</Text>
            {accounts.length > 1 && <Select<string> label="Your enrolled account" data={accounts} value={walletId} onChange={setWalletId} allowDeselect={false} />}
            {!accounts.length && <Text>First sign in with your PIN in the Android app, accept your {editionStaffCardSignsIn() ? 'staff card' : 'identity card'}, then turn on sign-in with this phone in Settings, Sign-in and security.</Text>}
            {challenge && <>
              <Text fw={700}>Who is asking: {challenge.requester}</Text>
              <Text size="sm">The website will receive:</Text>
              <List>{challenge.requestedClaims.map((claim) => <List.Item key={claim}>{claim}</List.Item>)}</List>
              <Button size="lg" loading={busy} onClick={() => void approve()}>Approve with this device</Button>
            </>}
            <Button variant="default" disabled={busy} onClick={() => router.replace('/login')}>Cancel</Button>
          </>}
          {error && <ErrorAlert message={error} />}
        </Stack>
      </Paper>
    </main>
  )
}
