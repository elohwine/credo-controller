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
  TextInput,
} from '@mantine/core'
import { IconAlertCircle, IconCheck, IconWallet } from '@tabler/icons-react'
import QRCode from 'react-qr-code'
import { applyPersonalLogin } from '@/lib/personalSession'
import { fetchOrganizations, switchOrganizationContext } from '@/utils/organizationContext'
import { organizationToOpenAtSignIn } from '../../../shared/organizationMemberships'
import { GUARD_REENROL_FLAG, PIN_CHANGE_FLAG } from '../../../shared/security/AccountSecurity'
import { SecretField, rememberSignInKind } from '../../../shared/security/SecretField'
import { PRODUCT_NAME } from '@/utils/orgProfile'
import { signInMissingCardMessage } from '../../../shared/guides'
import { BrandMark } from '../../../shared/BrandMark'
import { useBusyAction } from '../../../shared/state/useBusyAction'

type LoginAction = 'pin' | 'recover' | 'phone' | 'otpSend' | 'otpVerify' | 'otpResend'

/** A phone or tablet browser: the app opens on this device, so its button comes first. */
function isPhoneBrowser(): boolean {
  if (typeof window === 'undefined') return false
  if ((navigator as { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile === true) return true
  if (/android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || '')) return true
  return window.matchMedia?.('(any-pointer: coarse)').matches === true && window.innerWidth <= 900
}

/** Only a path inside this site; anything else (another site, `//host`) opens Inbox, the same first screen as the phone. */
function safeReturnUrl(value: unknown): string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\')
    ? value
    : '/inbox'
}

export default function LoginPage() {
  const router = useRouter()
  const env = useContext(EnvContext)
  const action = useBusyAction<LoginAction>()
  const [phoneBrowser, setPhoneBrowser] = useState(false)
  const [showQr, setShowQr] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  // SSI Login state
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

  useEffect(() => setPhoneBrowser(isPhoneBrowser()), [])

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

  const signInWithPin = (recovery = false) => action.run(recovery ? 'recover' : 'pin', async () => {
    setError(null)

    const identifier = form.identifier.trim()
    const email = identifier.includes('@') ? identifier : undefined
    const phone = email ? undefined : identifier
    if (!identifier) {
      setError('Please enter phone or email')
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
    }
  })

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await signInWithPin(false)
  }

  const beginSecondFactorDevice = async (factor: NonNullable<typeof pendingSecondFactor>, identifier: string) => {
    const attempt = ++walletAttempt.current
    if (pollTimer.current) clearTimeout(pollTimer.current)
    setShowQr(false)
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
            : 'Could not start phone approval. Use the phone that signs you in, or ask an owner for recovery help.'),
      )
      setSsiModalOpen(true)
    }
  }

  const sendSecondFactorOtp = (key: 'otpSend' | 'otpResend' = 'otpSend') => action.run(key, async () => {
    if (!pendingSecondFactor) return
    walletAttempt.current++
    if (pollTimer.current) clearTimeout(pollTimer.current)
    setAuthRequest(null)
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
    }
  })

  const verifySecondFactorOtp = () => action.run('otpVerify', async () => {
    if (!pendingSecondFactor) return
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
    }
  })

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
  const handleWalletLogin = () => action.run('phone', async () => {
    const attempt = ++walletAttempt.current
    if (pollTimer.current) clearTimeout(pollTimer.current)
    setShowQr(false)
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
    }
  })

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
          { headers: { 'x-login-poll-token': pollToken }, silentProgress: true } as any,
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

                <Button type="submit" fullWidth loading={action.isBusy('pin')} disabled={action.isOtherBusy('pin')} mt="md">
                  Sign In
                </Button>

                <Divider label="or" labelPosition="center" my="md" />

                <Button
                  variant="outline"
                  fullWidth
                  leftSection={<IconWallet size={18} />}
                  loading={action.isBusy('phone')}
                  disabled={action.isOtherBusy('phone')}
                  onClick={() => void handleWalletLogin()}
                >
                  Sign in with your phone
                </Button>
                <Text size="xs" c="dimmed" ta="center">
                  {phoneBrowser
                    ? `Opens the ${PRODUCT_NAME} app on this phone. Your fingerprint or face stays on the phone.`
                    : `Scan a code with the ${PRODUCT_NAME} app on your phone. Your fingerprint or face stays on the phone.`}
                </Text>

                <Button
                  variant="subtle"
                  size="sm"
                  loading={action.isBusy('recover')}
                  disabled={action.isOtherBusy('recover')}
                  onClick={() => void signInWithPin(true)}
                >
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
                  ? 'Confirm with your phone'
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
              ? 'Confirm with a one-time code. Then turn on sign-in with your phone again in Settings, Sign-in and security.'
              : pendingSecondFactor?.requireCard
                ? phoneBrowser
                  ? 'Open the app on this phone. Confirm with your fingerprint or face, then share your staff or identity card.'
                  : 'Scan with the phone that signs you in. Confirm with your fingerprint or face, then share your staff or identity card.'
                : pendingSecondFactor
                  ? phoneBrowser
                    ? 'Open the app on this phone and confirm with your fingerprint or face. It never leaves the phone.'
                    : 'Scan with the phone that signs you in, then confirm with your fingerprint or face. It never leaves the phone.'
                  : phoneBrowser
                    ? `Open the ${PRODUCT_NAME} app on this phone to sign in.`
                    : `Scan this code with the ${PRODUCT_NAME} phone app to sign in.`}
          </Text>

          {authRequest && (() => {
            const link = `credentis://device-login?request=${encodeURIComponent(authRequest)}`
            const qr = (
              <Paper withBorder p="md" radius="md" bg="white">
                <QRCode value={link} size={200} />
              </Paper>
            )
            if (!phoneBrowser) {
              return (
                <Stack w="100%" gap="sm" align="center">
                  {qr}
                  <Button variant="subtle" component="a" href={link}>
                    Open the {PRODUCT_NAME} app on this device
                  </Button>
                </Stack>
              )
            }
            return (
              <Stack w="100%" gap="sm" align="center">
                <Button fullWidth component="a" href={link}>
                  Open the {PRODUCT_NAME} app
                </Button>
                {showQr ? (
                  qr
                ) : (
                  <Button variant="subtle" onClick={() => setShowQr(true)}>
                    Show QR code instead
                  </Button>
                )}
              </Stack>
            )
          })()}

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
                <Button variant="light" loading={action.isBusy('otpSend')} disabled={action.isOtherBusy('otpSend')} onClick={() => void sendSecondFactorOtp('otpSend')}>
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
                    loading={action.isBusy('otpVerify')}
                    disabled={otpCode.length !== 6 || action.isOtherBusy('otpVerify')}
                    onClick={() => void verifySecondFactorOtp()}
                  >
                    Verify code
                  </Button>
                  <Button variant="subtle" loading={action.isBusy('otpResend')} disabled={action.isOtherBusy('otpResend')} onClick={() => void sendSecondFactorOtp('otpResend')}>
                    Send a new code
                  </Button>
                </>
              )}
            </Stack>
          ) : pendingSecondFactor ? (
            <Text size="sm" c="dimmed" ta="center">
              A text or email code is not available for this organisation. Use the phone that signs you in, or ask an
              owner for recovery help.
            </Text>
          ) : null}
        </Stack>
      </Modal>
    </Layout>
  )
}
