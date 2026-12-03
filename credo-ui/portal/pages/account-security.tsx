import React, { useCallback, useContext, useMemo } from 'react'
import { useRouter } from 'next/router'
import axios from 'axios'
import { Anchor, Container, Paper, Stack, Text, Title } from '@mantine/core'
import Layout from '@/components/Layout'
import { EnvContext } from '@/pages/_app'
import { getPersonalWalletToken } from '@/utils/portalTenant'
import { clearCurrentSession } from '@/lib/savedAccounts'
import { DeviceSecurityPanel, type AccountDevice } from '../../shared/security/DeviceSecurityPanel'
import Link from 'next/link'
import { applyPersonalLogin } from '@/lib/personalSession'
import { ChangePinForm, SignInMethods, type SignInMethodsApi } from '../../shared/security/AccountSecurity'

export default function AccountSecurity() {
  const env = useContext(EnvContext)
  const router = useRouter()
  const backend = env?.NEXT_PUBLIC_VC_REPO || 'http://localhost:3000'
  const headers = () => ({ Authorization: `Bearer ${getPersonalWalletToken() || ''}` })
  const load = useCallback(async (): Promise<AccountDevice[]> => {
    const result = (await axios.get(`${backend}/api/wallet/device-keys`, { headers: headers() })).data
    return Array.isArray(result) ? result : result?.devices || []
  }, [backend])
  const remove = async (id: string) => {
    await axios.delete(`${backend}/api/wallet/device-keys/${encodeURIComponent(id)}`, { headers: headers() })
    clearCurrentSession()
    await router.replace('/auth/login')
  }
  const changePin = async (body: { currentPin: string; newPin: string }) => {
    const res = await axios.post(`${backend}/api/wallet/auth/pin/change`, body, { headers: headers() })
    applyPersonalLogin({ token: res.data.token, tenantId: res.data.tenantId })
  }
  const signInApi = useMemo<SignInMethodsApi>(
    () => ({
      status: async () => (await axios.get(`${backend}/api/wallet/auth/security-status`, { headers: headers() })).data,
      start: async (body) =>
        (await axios.post(`${backend}/api/wallet/auth/contact/start`, body, { headers: headers() })).data,
      finish: async (body) =>
        (await axios.post(`${backend}/api/wallet/auth/contact/finish`, body, { headers: headers() })).data,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [backend],
  )
  return (
    <Layout>
      <Container size="sm" py="xl">
        <Anchor component={Link} href="/settings" size="sm" mb="md" display="inline-block">
          ← Settings
        </Anchor>
        <Paper withBorder radius="md" p="lg" mb="lg">
          <SignInMethods
            api={signInApi}
            surface="web"
            onSignInAgain={() => {
              clearCurrentSession()
              void router.replace('/auth/login')
            }}
          />
        </Paper>
        <Paper withBorder radius="md" p="lg" mb="lg">
          <Stack gap="sm">
            <Stack gap={2}>
              <Title order={4}>PIN or password</Title>
              <Text size="sm" c="dimmed">
                Choose a PIN or a password. Changing it signs you out everywhere else.
              </Text>
            </Stack>
            <ChangePinForm submit={changePin} />
          </Stack>
        </Paper>
        <DeviceSecurityPanel load={load} remove={remove}>
          <Text size="sm">
            Device enrollment and screen-lock confirmation are available in the Android app. This page lists and removes
            your personal device keys; it does not enroll this browser or change organisation payment controls.
          </Text>
        </DeviceSecurityPanel>
      </Container>
    </Layout>
  )
}
