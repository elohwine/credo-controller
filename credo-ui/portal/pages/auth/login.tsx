import React, { useState, useContext, useEffect, useRef } from 'react'
import { useRouter } from 'next/router'
import Link from 'next/link'
import Layout from '@/components/Layout'
import { PhoneField } from '../../../shared/PhoneField'
import { EnvContext } from '@/pages/_app'
import axios from 'axios'
import {
  Container,
  Paper,
  Title,
  PasswordInput,
  Button,
  Text,
  Anchor,
  Stack,
  Alert,
  Checkbox,
  Divider,
  Group,
  Modal,
  Code,
  CopyButton,
  ActionIcon,
  Tooltip,
  TextInput,
} from '@mantine/core'
import { IconAlertCircle, IconCheck, IconWallet, IconCopy, IconQrcode } from '@tabler/icons-react'
import QRCode from 'react-qr-code'
import { applyPersonalLogin } from '@/lib/personalSession'
import { fetchOrganizations, switchOrganizationContext } from '@/utils/organizationContext'
import { organizationToOpenAtSignIn } from '../../../shared/organizationMemberships'
import { GUARD_REENROL_FLAG, PIN_CHANGE_FLAG } from '../../../shared/security/AccountSecurity'
import { SecretField, rememberSignInKind } from '../../../shared/security/SecretField'
import { PRODUCT_NAME } from '@/utils/orgProfile'
import { signInMissingCardMessage } from '../../../shared/guides'
import { BrandMark } from '../../../shared/BrandMark'

/** Only a path inside this site; anything else (another site, `//host`) opens Inbox, the same first screen as the phone. */
function safeReturnUrl(value: unknown): string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\')
    ? value
    : '/inbox'
}

export default function LoginPage() {
  const router = useRouter()
  const env = useContext(EnvContext)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  // SSI Login state
  const [ssiLoading, setSsiLoading] = useState(false)
  const [ssiModalOpen, setSsiModalOpen] = useState(false)
  const [authRequest, setAuthRequest] = useState<string | null>(null)
  const [pendingSecondFactor, setPendingSecondFactor] = useState<{
    challengeId: string
    challengeToken: string
    expiresAt: string
    identifier: string
    mode?: 'step_up' | 'recovery'
    requiredLevel?: string
    requireDevice?: boolean
    requireCard?: boolean
    allowOtp?: boolean
  } | null>(null)
  const [otpPhone, setOtpPhone] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [otpSentTo, setOtpSentTo] = useState('')
  const [otpLoading, setOtpLoading] = useState(false)
  const walletAttempt = useRef(0)
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pollNow = useRef<(() => void) | null>(null)
  const [authChecked, setAuthChecked] = useState(false)

  useEffect(
    () => () => {
      walletAttempt.current++
      if (pollTimer.current) clearTimeout(pollTimer.current)
    },
    [],
  )

  // On a phone the browser tab is frozen while the wallet app approves; check at once on return.
  useEffect(() => {
    const resume = () => {
      if (document.visibilityState === 'visible') pollNow.current?.()
    }
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('focus', resume)
    return () => {
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', resume)
    }
  }, [])

  const [form, setForm] = useState({
    identifier: '',
    pin: '',
    rememberMe: false,
  })

  const holderBackend = env.NEXT_PUBLIC_VC_REPO || 'http://localhost:3000'

  /** An owner or admin lands in the organisation they used last. A field worker stays in their own space. */
  const landInOrganization = async (token: string) => {
    try {
      const memberships = await fetchOrganizations(holderBackend, token)
      const target = organizationToOpenAtSignIn(
        window.localStorage,
        token,
        memberships.map((org) => ({ ...org, role: org.role || 'member' })),
      )
      if (!target) return
      await switchOrganizationContext({
        backendUrl: holderBackend,
        orgTenantId: target.orgTenantId,
        orgName: target.name,
        personalToken: token,
      })
    } catch {
      /* Their own space stays open, and the account menu can switch. */
    }
  }

  useEffect(() => {
    if (!router.isReady || typeof window === 'undefined') return

    const hasPersonalSession = Boolean(localStorage.getItem('authToken') || localStorage.getItem('walletToken'))

    if (hasPersonalSession) {
      router.replace('/')
      return
    }

    setAuthChecked(true)
  }, [router])

  if (!authChecked) {
    return null
  }

  const signInWithPin = async (recovery = false) => {
    setError(null)
    setLoading(true)

    const identifier = form.identifier.trim()
    const email = identifier.includes('@') ? identifier : undefined
    const phone = email ? undefined : identifier
    if (!identifier) {
      setError('Please enter phone or email')
      setLoading(false)
      return
    }

    try {
      const response = await axios.post(`${holderBackend}/api/wallet/auth/login`, {
        phone,
        email,
        pin: form.pin,
        recovery: recovery || undefined,
      })
      rememberSignInKind(form.pin)

      if (response.data?.secondFactor) {
        const secondFactor = { ...response.data.secondFactor, identifier }
        setPendingSecondFactor(secondFactor)
        setOtpPhone(identifier)
        setOtpCode('')
        setOtpSentTo('')
        if (secondFactor.mode !== 'recovery' && secondFactor.requireDevice !== false) {
          await beginSecondFactorDevice(secondFactor, identifier)
        } else {
          setSsiModalOpen(true)
        }
        return
      }

      setSuccess(true)
      applyPersonalLogin(response.data, identifier)
      if (!response.data?.mustChangePin) await landInOrganization(response.data.token)

      const returnUrl = safeReturnUrl(router.query.returnUrl)
      if (response.data?.mustChangePin) {
        localStorage.setItem(PIN_CHANGE_FLAG, '1')
        router.replace(`/auth/change-pin?returnUrl=${encodeURIComponent(returnUrl)}`)
        return
      }
      localStorage.removeItem(PIN_CHANGE_FLAG)
      setTimeout(() => {
        router.push(returnUrl)
      }, 1000)
    } catch (err: any) {
      setError(signInMissingCardMessage(err.response?.data?.message || err.message || 'Login failed'))
    } finally {
      setLoading(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await signInWithPin(false)
  }

  const beginSecondFactorDevice = async (factor: NonNullable<typeof pendingSecondFactor>, identifier: string) => {
    const attempt = ++walletAttempt.current
    if (pollTimer.current) clearTimeout(pollTimer.current)
    setSsiLoading(true)
    setError(null)
    try {
      const start = await axios.post(`${holderBackend}/api/wallet/auth/login/second-factor/device/start`, {
        challengeId: factor.challengeId,
        challengeToken: factor.challengeToken,
      })
      if (attempt !== walletAttempt.current) return
      setAuthRequest(start.data.authorizationRequest)
      setSsiModalOpen(true)
      pollForVerification(start.data.loginId, start.data.pollToken, attempt, identifier)
    } catch (err: any) {
      if (attempt !== walletAttempt.current) return
      setError(
        err.response?.data?.message ||
          (pendingSecondFactor?.allowOtp || factor.allowOtp
            ? 'Could not start phone approval. You can use a one-time code instead.'
            : 'Could not start phone approval. Turn on Device Guard in the phone app, or ask an owner for recovery help.'),
      )
      setSsiModalOpen(true)
    } finally {
      setSsiLoading(false)
    }
  }

  const sendSecondFactorOtp = async () => {
    if (!pendingSecondFactor) return
    walletAttempt.current++
    if (pollTimer.current) clearTimeout(pollTimer.current)
    setAuthRequest(null)
    setOtpLoading(true)
    setError(null)
    try {
      const response = await axios.post(`${holderBackend}/api/wallet/auth/login/second-factor/otp/send`, {
        challengeId: pendingSecondFactor.challengeId,
        challengeToken: pendingSecondFactor.challengeToken,
        phone: otpPhone,
      })
      setOtpSentTo(response.data.sentTo)
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not send a sign-in code.')
    } finally {
      setOtpLoading(false)
    }
  }

  const verifySecondFactorOtp = async () => {
    if (!pendingSecondFactor) return
    setOtpLoading(true)
    setError(null)
    try {
      const response = await axios.post(`${holderBackend}/api/wallet/auth/login/second-factor/otp/verify`, {
        challengeId: pendingSecondFactor.challengeId,
        challengeToken: pendingSecondFactor.challengeToken,
        code: otpCode,
      })
      completeLogin(response.data, pendingSecondFactor.identifier)
    } catch (err: any) {
      setError(err.response?.data?.message || 'That code could not be verified.')
    } finally {
      setOtpLoading(false)
    }
  }

  const completeLogin = async (data: any, identifier?: string) => {
    walletAttempt.current++
    if (pollTimer.current) clearTimeout(pollTimer.current)
    applyPersonalLogin(data, identifier)
    if (!data?.mustChangePin && !data?.mustReenrolDevice && data?.token) await landInOrganization(data.token)
    setPendingSecondFactor(null)
    setSsiModalOpen(false)
    setSuccess(true)
    const returnUrl = safeReturnUrl(router.query.returnUrl)
    if (data?.mustChangePin) {
      localStorage.setItem(PIN_CHANGE_FLAG, '1')
      router.replace(`/auth/change-pin?returnUrl=${encodeURIComponent(returnUrl)}`)
      return
    }
    localStorage.removeItem(PIN_CHANGE_FLAG)
    if (data?.mustReenrolDevice) {
      localStorage.setItem(GUARD_REENROL_FLAG, '1')
      router.replace('/account-security')
      return
    }
    localStorage.removeItem(GUARD_REENROL_FLAG)
    setTimeout(() => router.push(returnUrl), 1000)
  }

  // SSI Login - Step 1: Get authorization request
  const handleWalletLogin = async () => {
    const attempt = ++walletAttempt.current
    if (pollTimer.current) clearTimeout(pollTimer.current)
    setSsiLoading(true)
    setError(null)
    try {
      const response = await axios.post(`${holderBackend}/api/wallet/auth/login-wallet`)
      if (attempt !== walletAttempt.current) return
      setAuthRequest(response.data.authorizationRequest)
      setSsiModalOpen(true)

      // The poll token never leaves this page; it is the only way to collect the session.
      pollForVerification(response.data.loginId, response.data.pollToken, attempt)
    } catch (err: any) {
      if (attempt !== walletAttempt.current) return
      console.error('[SSI Login] Error:', err)
      setError(err.response?.data?.message || 'Could not start phone sign-in. Please try again.')
    } finally {
      setSsiLoading(false)
    }
  }

  // Poll for SSI login verification
  const pollForVerification = async (loginId: string, pollToken: string, attempt: number, identifier?: string) => {
    const deadline = Date.now() + 5 * 60 * 1000 // the sign-in lifetime
    let inFlight = false

    const poll = async () => {
      if (attempt !== walletAttempt.current || inFlight) return
      if (pollTimer.current) clearTimeout(pollTimer.current)
      if (Date.now() > deadline) {
        pollNow.current = null
        setError('Login timed out. Please try again.')
        setSsiModalOpen(false)
        return
      }

      inFlight = true
      try {
        const response = await axios.get(
          `${holderBackend}/api/wallet/auth/login-wallet/${encodeURIComponent(loginId)}`,
          { headers: { 'x-login-poll-token': pollToken } },
        )
        if (attempt !== walletAttempt.current) return

        if (response.data.status === 'verified') {
          pollNow.current = null
          completeLogin(response.data, identifier || pendingSecondFactor?.identifier)
          return
        }
      } catch (err: any) {
        if (attempt !== walletAttempt.current) return
        const status = Number(err.response?.status || 0)
        // A rejected, used or expired sign-in will not recover by polling; a dropped connection will.
        if (status && status < 500 && status !== 429) {
          pollNow.current = null
          setError(
            signInMissingCardMessage(
              err.response?.data?.details || err.response?.data?.message || 'Phone sign-in failed. Please try again.',
            ),
          )
          return
        }
      } finally {
        inFlight = false
      }

      pollTimer.current = setTimeout(poll, 2000)
    }

    pollNow.current = () => void poll()
    poll()
  }

  return (
    <Layout title="Login">
      <Container size="xs" py="xl">
        <Paper shadow="md" p="xl" radius="md" withBorder>
          <Stack align="center" gap={4} mb="lg">
            <span style={{ color: '#2188CA', display: 'flex' }}>
              <BrandMark size={48} />
            </span>
            <Title order={2} ta="center">
              Sign in to {PRODUCT_NAME}
            </Title>
            <Text size="sm" c="dimmed" ta="center">
              Jobs, your team and client payments in one place.
            </Text>
          </Stack>

          {success ? (
            <Alert icon={<IconCheck size={16} />} title="Login Successful!" color="green">
              Redirecting...
            </Alert>
          ) : (
            <form onSubmit={handleSubmit}>
              <Stack gap="md">
                {router.query.sessionExpired === '1' && (
                  <Alert icon={<IconAlertCircle size={16} />} title="Please sign in again" color="yellow">
                    Your previous session has ended. Sign in again to continue.
                  </Alert>
                )}
                {error && (
                  <Alert icon={<IconAlertCircle size={16} />} title="Error" color="red">
                    {error}
                  </Alert>
                )}

                <PhoneField
                  surface="portal"
                  label="Phone or email"
                  allowEmail
                  placeholder="77 123 4567"
                  required
                  value={form.identifier}
                  onChange={(identifier) => setForm({ ...form, identifier })}
                />

                <SecretField required value={form.pin} onChange={(pin) => setForm({ ...form, pin })} />

                <Checkbox
                  label="Remember me"
                  checked={form.rememberMe}
                  onChange={(e) => setForm({ ...form, rememberMe: e.currentTarget.checked })}
                />

                <Button type="submit" fullWidth loading={loading} mt="md">
                  Sign In
                </Button>

                <Divider label="or" labelPosition="center" my="md" />

                <Button
                  variant="outline"
                  fullWidth
                  leftSection={<IconWallet size={18} />}
                  loading={ssiLoading}
                  onClick={handleWalletLogin}
                >
                  Sign in with your phone
                </Button>
                <Text size="xs" c="dimmed" ta="center">
                  Device Guard: fingerprint or face unlocks this phone&apos;s sign-in key.
                </Text>

                <Button variant="subtle" size="sm" disabled={loading} onClick={() => void signInWithPin(true)}>
                  I lost my phone — recover access
                </Button>

                <Text ta="center" size="sm" c="dimmed">
                  New here?{' '}
                  <Anchor component={Link} href="/auth/register">
                    Create an account
                  </Anchor>
                </Text>
                <Text ta="center" size="xs" c="dimmed">
                  Joining a team? Open the invite link your manager sent you.
                </Text>
              </Stack>
            </form>
          )}
        </Paper>
      </Container>

      {/* SSI Login Modal - Show QR code for wallet scan */}
      <Modal
        opened={ssiModalOpen}
        onClose={() => {
          walletAttempt.current++
          if (pollTimer.current) clearTimeout(pollTimer.current)
          setSsiModalOpen(false)
          setPendingSecondFactor(null)
          setAuthRequest(null)
        }}
        title={
          <Group gap="xs">
            <IconWallet size={24} />
            <Text fw={600}>
              {pendingSecondFactor?.mode === 'recovery'
                ? 'Recover access'
                : pendingSecondFactor
                  ? 'Credentis Guard'
                  : 'Sign in with your phone'}
            </Text>
          </Group>
        }
        centered
        size="md"
      >
        <Stack align="center" gap="lg">
          {error && (
            <Alert color="red" title="Sign-in confirmation">
              {error}
            </Alert>
          )}
          <Text ta="center" size="sm" c="dimmed">
            {pendingSecondFactor?.mode === 'recovery'
              ? 'Confirm with a one-time code. Then enrol this phone under Settings → Sign-in and security.'
              : pendingSecondFactor?.requireCard
                ? 'Scan with your enrolled phone. Confirm Device Guard, then your staff or identity card (Card Guard). Biometrics stay on the phone.'
                : pendingSecondFactor
                  ? 'Scan with your enrolled phone. Fingerprint or face unlocks the device key — it is never sent to the server.'
                  : `Scan this code with the ${PRODUCT_NAME} phone app to sign in.`}
          </Text>

          {authRequest && (
            <>
              <Paper withBorder p="md" radius="md" bg="white">
                <QRCode value={`credentis://device-login?request=${encodeURIComponent(authRequest)}`} size={200} />
              </Paper>
              <Button component="a" href={`credentis://device-login?request=${encodeURIComponent(authRequest)}`}>
                Open {PRODUCT_NAME} on this device
              </Button>

              <Text ta="center" size="xs" c="dimmed">
                Or copy the link and open it on your phone
              </Text>

              <Group gap="xs" wrap="nowrap" style={{ maxWidth: '100%' }}>
                <Code
                  block
                  style={{
                    fontSize: '10px',
                    maxWidth: '280px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {authRequest.slice(0, 60)}...
                </Code>
                <CopyButton value={`credentis://device-login?request=${encodeURIComponent(authRequest)}`}>
                  {({ copied, copy }) => (
                    <Tooltip label={copied ? 'Copied!' : 'Copy'}>
                      <ActionIcon color={copied ? 'teal' : 'gray'} onClick={copy}>
                        <IconCopy size={16} />
                      </ActionIcon>
                    </Tooltip>
                  )}
                </CopyButton>
              </Group>
            </>
          )}

          {authRequest && (
            <Text ta="center" size="sm" c="blue">
              Waiting for your phone...
            </Text>
          )}
          {pendingSecondFactor?.allowOtp ? (
            <Stack w="100%" gap="sm">
              <Divider
                label={
                  pendingSecondFactor.mode === 'recovery'
                    ? 'Recover with a one-time code'
                    : 'or recover with a one-time code'
                }
                labelPosition="center"
              />
              {!otpSentTo ? (
                <Button variant="light" loading={otpLoading} onClick={() => void sendSecondFactorOtp()}>
                  {otpPhone.includes('@') ? 'Send a code by email' : 'Send a code by text'}
                </Button>
              ) : (
                <>
                  <Text size="sm" c="dimmed">
                    Code sent to {otpSentTo}.
                  </Text>
                  <TextInput
                    label="6-digit code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={otpCode}
                    onChange={(event) => setOtpCode(event.currentTarget.value.replace(/\D/g, '').slice(0, 6))}
                  />
                  <Button
                    loading={otpLoading}
                    disabled={otpCode.length !== 6}
                    onClick={() => void verifySecondFactorOtp()}
                  >
                    Verify code
                  </Button>
                  <Button variant="subtle" loading={otpLoading} onClick={() => void sendSecondFactorOtp()}>
                    Send a new code
                  </Button>
                </>
              )}
            </Stack>
          ) : pendingSecondFactor ? (
            <Text size="sm" c="dimmed" ta="center">
              A text or email code is not available for this organisation. Use your enrolled phone, or ask an owner for
              Credentis Guard recovery help.
            </Text>
          ) : null}
        </Stack>
      </Modal>
    </Layout>
  )
}
