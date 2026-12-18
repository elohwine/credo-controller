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
import {
  ChangePinForm,
  PhoneProtections,
  SignInMethods,
  type DeviceGuardApi,
  type SignInMethodsApi,
} from '../../shared/security/AccountSecurity'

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
  const signInApi = useMemo<SignInMethodsApi & DeviceGuardApi>(
    () => ({
      status: async () => (await axios.get(`${backend}/api/wallet/auth/security-status`, { headers: headers() })).data,
      start: async (body) =>
        (await axios.post(`${backend}/api/wallet/auth/contact/start`, body, { headers: headers() })).data,
      finish: async (body) =>
        (await axios.post(`${backend}/api/wallet/auth/contact/finish`, body, { headers: headers() })).data,
      setDeviceGuard: async (on) =>
        (await axios.put(`${backend}/api/wallet/auth/device-guard`, { on }, { headers: headers() })).data,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [backend],
  )
  return (
    <Layout>
      <Container size="sm" py="xl">
        <Stack gap="lg">
          <Anchor component={Link} href="/settings" size="sm" display="inline-block">
            ← Settings
          </Anchor>
          <Stack gap={4}>
            <Title order={3} fw={500}>
              Sign-in and security
            </Title>
            <Text size="sm" c="dimmed">
              Only you can change these. Your organisation cannot.
            </Text>
          </Stack>
          <Paper withBorder radius="md" p="lg">
            <SignInMethods
              api={signInApi}
              surface="web"
              onSignInAgain={() => {
                clearCurrentSession()
                void router.replace('/auth/login')
              }}
            />
          </Paper>
          <Paper withBorder radius="md" p="lg">
            <Stack gap="sm">
              <Stack gap={2}>
                <Text fw={500} size="md">
                  Your PIN or password
                </Text>
                <Text size="sm" c="dimmed">
                  Changing it signs you out on your other phones and browsers.
                </Text>
              </Stack>
              <ChangePinForm submit={changePin} />
            </Stack>
          </Paper>
          <Paper withBorder radius="md" p="lg">
            <PhoneProtections api={signInApi} />
          </Paper>
          <DeviceSecurityPanel load={load} remove={remove} />
        </Stack>
      </Container>
    </Layout>
  )
}
