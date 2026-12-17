import React, { useEffect, useRef, useState } from 'react'
import { WelcomeScreen } from '../../shared/Guides'
import { GUIDE_PATHS, signInMissingCardMessage } from '../../shared/guides'
import { guideClient } from '@/lib/guides'
import { tick } from '@/lib/feedback'
import { WalletOnboarding } from '../../shared/WalletOnboarding'
import { PhoneField } from '../../shared/PhoneField'
import { BrandMark } from '../../shared/BrandMark'
import { PRODUCT_NAME } from '@/lib/orgProfile'
import { useRouter } from 'next/router'
import { Alert, Box, Stack, Title, Text, TextInput, PasswordInput, Button, Divider } from '@mantine/core'
import { useForm } from '@mantine/form'
import { IconLock, IconFingerprint } from '@tabler/icons-react'
import api from '@/lib/api'
import { applyPersonalWalletContext, getPersonalWalletTenantId, openOrganizationAfterSignIn, syncOrgContextFromServer } from '@/lib/auth'
import { GUARD_REENROL_FLAG, PIN_CHANGE_FLAG } from '../../shared/security/AccountSecurity'
import { SecretField, rememberSignInKind, secretProblem } from '../../shared/security/SecretField'
import {
  authorizeDevice,
  deviceLoginWalletId,
  loginDevices,
  loginDeviceAvailable,
  rememberPhoneWallet,
  supportsDeviceLogin,
} from '@/lib/deviceTrust'
import { friendlyRequestError } from '@/lib/requestError'
import ErrorAlert from '@/components/shared/ErrorAlert'

interface LoginValues {
  identifier: string
  pin: string
}

interface RegisterValues {
  username: string
  phone: string
  pin: string
  confirmPin: string
}

export default function LoginPage() {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<'login' | 'register'>('login')
  const [setupStep, setSetupStep] = useState(1)
  const [layoutHeight, setLayoutHeight] = useState<number>()
  const [canUsePhone, setCanUsePhone] = useState(false)
  const [welcomeName, setWelcomeName] = useState<string | null>(null)
  const [pendingSecondFactor, setPendingSecondFactor] = useState<{
    challengeId: string
    challengeToken: string
    expiresAt: string
    tenantId: string
    identifier: string
    mustChangePin: boolean
    mode?: 'step_up' | 'recovery'
    requiredLevel?: string
    requireDevice?: boolean
    requireCard?: boolean
    allowOtp?: boolean
  } | null>(null)
  const [needsGuardCard, setNeedsGuardCard] = useState(false)
  const [otpPhone, setOtpPhone] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [otpSentTo, setOtpSentTo] = useState('')
  const submitting = useRef(false)

  useEffect(() => {
    let width = window.innerWidth
    setLayoutHeight(window.innerHeight)
    const refreshPhoneLogin = () => {
      try {
        setCanUsePhone(supportsDeviceLogin() || loginDevices().length > 0)
      } catch (error) {
        setError(error instanceof Error ? error.message : 'Use your PIN or password to sign in.')
      }
    }
    refreshPhoneLogin()
    const resize = () => {
      // Keyboard height changes must not recenter the form underneath a submit tap.
      if (window.innerWidth === width) return
      width = window.innerWidth
      setLayoutHeight(window.innerHeight)
    }
    window.addEventListener('resize', resize)
    window.addEventListener('focus', refreshPhoneLogin)
    window.addEventListener('storage', refreshPhoneLogin)
    document.addEventListener('deviceready', refreshPhoneLogin)
    document.addEventListener('visibilitychange', refreshPhoneLogin)
    return () => {
      window.removeEventListener('resize', resize)
      window.removeEventListener('focus', refreshPhoneLogin)
      window.removeEventListener('storage', refreshPhoneLogin)
      document.removeEventListener('deviceready', refreshPhoneLogin)
      document.removeEventListener('visibilitychange', refreshPhoneLogin)
    }
  }, [])

  const loginForm = useForm<LoginValues>({
    initialValues: { identifier: '', pin: '' },
    validate: {
      identifier: (v) =>
        v.includes('@')
          ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())
            ? null
            : 'Enter a valid email address'
          : v.trim().length < 9
            ? 'Enter a valid phone number'
            : null,
      pin: (v) => (v.length < 4 ? 'Enter your PIN or password' : null),
    },
  })

  const registerForm = useForm<RegisterValues>({
    initialValues: { username: '', phone: '', pin: '', confirmPin: '' },
    validate: {
      username: (v) => (v.trim().length < 2 ? 'Username too short' : null),
      phone: (v) => (v.trim().length < 9 ? 'Enter a valid phone number' : null),
      pin: (v) => secretProblem(v) ?? null,
      confirmPin: (v, vals) => (v !== vals.pin ? 'They do not match' : null),
    },
  })

  useEffect(() => {
    const phone = typeof router.query.phone === 'string' ? router.query.phone : ''
    if (phone && !loginForm.values.identifier) loginForm.setFieldValue('identifier', phone)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.query.phone])

  /** Signs in and restores this account's context. Shared by the sign-in form and new accounts. */
  const signIn = async (identifier: string, pin: string, recovery = false) => {
    const email = identifier.includes('@') ? identifier : undefined
    const phone = email ? undefined : identifier
    const res = await api.post('/api/wallet/auth/login', { phone, email, pin, recovery: recovery || undefined })
    rememberSignInKind(pin)
    if (res.data?.secondFactor) {
      return {
        secondFactor: res.data.secondFactor,
        tenantId: String(res.data.tenantId || ''),
        mustChangePin: res.data.mustChangePin === true,
      }
    }
    const { token } = res.data
    if (!token) throw new Error('Sign-in did not return a session. Please try again.')
    const mustChangePin = res.data?.mustChangePin === true

    applyPersonalWalletContext(token)
    const tenantId = getPersonalWalletTenantId()
    if (!tenantId) throw new Error('The sign-in did not return a wallet identity.')
    rememberPhoneWallet(tenantId)
    if (phone) localStorage.setItem('credoUserPhone', phone)
    const { rememberCurrentAccount } = await import('@/lib/savedAccounts')
    rememberCurrentAccount(identifier)
    // A temporary PIN from an organisation opens only the change-PIN screen until replaced.
    if (mustChangePin) {
      localStorage.setItem(PIN_CHANGE_FLAG, '1')
      return { mustChangePin }
    }
    localStorage.removeItem(PIN_CHANGE_FLAG)
    await syncOrgContextFromServer()
    // An owner or admin lands in the organisation. A field worker stays in their own inbox.
    await openOrganizationAfterSignIn()
    // Read this person's name from their identity card now, so the account switcher shows it.
    void import('@/lib/offline/walletSnapshotSync')
      .then(({ syncWalletSnapshot }) => syncWalletSnapshot())
      .catch(() => undefined)
    return { mustChangePin }
  }

  const handleLogin = async (values: typeof loginForm.values, recovery = false) => {
    // One tap signs in once, even if the keyboard closing fires a second submit.
    if (submitting.current) return
    submitting.current = true
    setLoading(true)
    setError(null)
    setNeedsGuardCard(false)
    try {
      const identifier = values.identifier.trim()
      const result = await signIn(identifier, values.pin, recovery)
      const mustChangePin = result.mustChangePin
      if (result.secondFactor) {
        setPendingSecondFactor({
          ...result.secondFactor,
          tenantId: result.tenantId,
          identifier,
          mustChangePin: result.mustChangePin,
        })
        setOtpPhone(identifier)
        setOtpCode('')
        setOtpSentTo('')
        return
      }
      const returnTo = router.query.returnTo as string | undefined
      if (mustChangePin) {
        router.replace(`/login/change-pin?returnTo=${encodeURIComponent(returnTo ?? '/inbox')}`)
        return
      }
      router.replace(returnTo ?? '/inbox')
    } catch (err: any) {
      setError(signInMissingCardMessage(friendlyRequestError(err, 'Could not sign in')))
    } finally {
      submitting.current = false
      setLoading(false)
    }
  }

  const finishSecondFactor = async (session: {
    token?: string
    tenantId?: string
    mustChangePin?: boolean
    mustReenrolDevice?: boolean
  }) => {
    if (!session.token || !session.tenantId) throw new Error('The sign-in confirmation did not return a session.')
    applyPersonalWalletContext(session.token, session.tenantId)
    rememberPhoneWallet(session.tenantId)
    const { rememberCurrentAccount } = await import('@/lib/savedAccounts')
    rememberCurrentAccount(pendingSecondFactor?.identifier)
    setPendingSecondFactor(null)
    if (session.mustChangePin) {
      localStorage.setItem(PIN_CHANGE_FLAG, '1')
      router.replace(`/login/change-pin?returnTo=${encodeURIComponent(String(router.query.returnTo || '/inbox'))}`)
      return
    }
    localStorage.removeItem(PIN_CHANGE_FLAG)
    if (session.mustReenrolDevice) {
      localStorage.setItem(GUARD_REENROL_FLAG, '1')
      router.replace('/settings/security/')
      return
    }
    localStorage.removeItem(GUARD_REENROL_FLAG)
    await syncOrgContextFromServer()
    await openOrganizationAfterSignIn()
    void import('@/lib/offline/walletSnapshotSync')
      .then(({ syncWalletSnapshot }) => syncWalletSnapshot())
      .catch(() => undefined)
    router.replace(String(router.query.returnTo || '/inbox'))
  }

  const handleSecondFactorDevice = async () => {
    if (!pendingSecondFactor || submitting.current) return
    submitting.current = true
    setLoading(true)
    setError(null)
    try {
      const result = await authorizeDevice({
        purpose: 'pin_second_factor',
        walletId: pendingSecondFactor.tenantId,
        secondFactorChallengeId: pendingSecondFactor.challengeId,
        secondFactorChallengeToken: pendingSecondFactor.challengeToken,
      })
      if (result.needsCard) {
        setNeedsGuardCard(true)
        return
      }
      await finishSecondFactor(result)
    } catch (err: any) {
      setError(
        friendlyRequestError(
          err,
          pendingSecondFactor.allowOtp
            ? 'Could not confirm with this phone. You can use a one-time code instead.'
            : 'Could not confirm with this phone. Turn on device Guard in Settings, or ask an owner for recovery help.',
        ),
      )
    } finally {
      submitting.current = false
      setLoading(false)
    }
  }

  const handleSecondFactorCard = async () => {
    if (!pendingSecondFactor || submitting.current) return
    submitting.current = true
    setLoading(true)
    setError(null)
    try {
      const result = await authorizeDevice({
        purpose: 'pin_second_factor_card',
        walletId: pendingSecondFactor.tenantId,
        secondFactorChallengeId: pendingSecondFactor.challengeId,
        secondFactorChallengeToken: pendingSecondFactor.challengeToken,
      })
      await finishSecondFactor(result)
    } catch (err: any) {
      setError(
        friendlyRequestError(
          err,
          'Could not confirm with your staff or identity card. Accept the card in Inbox, then try again.',
        ),
      )
    } finally {
      submitting.current = false
      setLoading(false)
    }
  }

  const sendSecondFactorOtp = async () => {
    if (!pendingSecondFactor) return
    setLoading(true)
    setError(null)
    try {
      const response = await api.post('/api/wallet/auth/login/second-factor/otp/send', {
        challengeId: pendingSecondFactor.challengeId,
        challengeToken: pendingSecondFactor.challengeToken,
        phone: otpPhone,
      })
      setOtpSentTo(response.data.sentTo)
    } catch (err: any) {
      setError(friendlyRequestError(err, 'Could not send a sign-in code.'))
    } finally {
      setLoading(false)
    }
  }

  const verifySecondFactorOtp = async () => {
    if (!pendingSecondFactor) return
    setLoading(true)
    setError(null)
    try {
      const response = await api.post('/api/wallet/auth/login/second-factor/otp/verify', {
        challengeId: pendingSecondFactor.challengeId,
        challengeToken: pendingSecondFactor.challengeToken,
        code: otpCode,
      })
      await finishSecondFactor(response.data)
    } catch (err: any) {
      setError(friendlyRequestError(err, 'That code could not be verified.'))
    } finally {
      setLoading(false)
    }
  }

  const handlePhoneLogin = async () => {
    if (submitting.current) return
    submitting.current = true
    setLoading(true)
    setError(null)
    try {
      const walletId = deviceLoginWalletId()
      const verified = await authorizeDevice({ purpose: 'device_login', walletId })
      if (!verified.token || !verified.tenantId) throw new Error('The device sign-in was not completed.')
      applyPersonalWalletContext(verified.token, verified.tenantId)
      rememberPhoneWallet(verified.tenantId)
      await syncOrgContextFromServer()
      await openOrganizationAfterSignIn()
      const { rememberCurrentAccount } = await import('@/lib/savedAccounts')
      rememberCurrentAccount()
      const returnTo = router.query.returnTo as string | undefined
      router.replace(returnTo ?? '/inbox')
    } catch (err: any) {
      setError(signInMissingCardMessage(friendlyRequestError(err, 'Could not sign in with this phone')))
    } finally {
      submitting.current = false
      setLoading(false)
    }
  }

  const handleRegister = async (values: typeof registerForm.values) => {
    if (submitting.current) return
    submitting.current = true
    setLoading(true)
    setError(null)
    try {
      await api.post('/api/wallet/auth/register', {
        username: values.username,
        phone: values.phone,
        pin: values.pin,
      })
    } catch (err: any) {
      setError(friendlyRequestError(err, 'Could not create your account'))
      submitting.current = false
      setLoading(false)
      return
    }
    try {
      // The account exists: sign straight in rather than asking for the same PIN again.
      await signIn(values.phone.trim(), values.pin)
      setWelcomeName(values.username.trim())
    } catch {
      setTab('login')
      loginForm.setValues({ identifier: values.phone, pin: '' })
      setError('Your account is ready. Sign in with your phone number and your PIN or password.')
    } finally {
      submitting.current = false
      setLoading(false)
    }
  }

  const finishWelcome = () => {
    void guideClient.put(`${GUIDE_PATHS.guides}/welcome`, { status: 'done' }).catch(() => undefined)
    router.replace('/inbox')
  }

  const guiding = tab === 'register' && setupStep < 3
  let hasSecondFactorDevice = false
  if (pendingSecondFactor) {
    try {
      hasSecondFactorDevice = loginDeviceAvailable(pendingSecondFactor.tenantId)
    } catch {
      hasSecondFactorDevice = false
    }
  }

  if (welcomeName !== null) {
    return <WelcomeScreen name={welcomeName} onContinue={finishWelcome} onCardLanded={tick} surface="phone" />
  }

  return (
    <Box
      className={`login-screen${guiding ? ' login-screen-guide' : ''}`}
      style={{ minHeight: guiding ? '100svh' : (layoutHeight ?? '100svh') }}
    >
      <Stack className="login-content" gap="xl">
        <Box className="login-branding">
          <Box className="login-brand" aria-hidden="true">
            <BrandMark size={52} />
          </Box>
          <Text fw={800} size="xl" className="login-brand-name">
            {PRODUCT_NAME}
          </Text>
        </Box>
        <Stack gap="lg" className="login-main">
          {!guiding && (
            <Stack gap={6} ta="center">
              <Title order={1} size="h2">
                {tab === 'login' ? 'Welcome back' : 'Create your account'}
              </Title>
              {tab === 'login' && (
                <Text c="dimmed" size="sm">
                  Sign in to see your jobs.
                </Text>
              )}
            </Stack>
          )}
          {error && <ErrorAlert message={error} />}

          {pendingSecondFactor ? (
            <Stack gap="md">
              <Alert color="blue" title={pendingSecondFactor.mode === 'recovery' ? 'Recover access' : 'Credentis Guard'}>
                {needsGuardCard
                  ? 'Your phone is confirmed. Share your staff or identity card to finish Card Guard.'
                  : pendingSecondFactor.mode === 'recovery'
                    ? 'Confirm with a one-time code. Then enrol this phone under Settings → Sign-in and security.'
                    : pendingSecondFactor.requireCard
                      ? 'Confirm with this phone (device Guard), then your staff card (Card Guard). Biometrics stay on the phone.'
                      : 'Confirm with this phone. Fingerprint or face unlocks the device key — it is never sent to the server.'}
              </Alert>
              {hasSecondFactorDevice && pendingSecondFactor.requireDevice !== false && !needsGuardCard && (
                <Button
                  size="lg"
                  fullWidth
                  leftSection={<IconFingerprint size={22} />}
                  loading={loading}
                  onClick={() => void handleSecondFactorDevice()}
                >
                  Confirm with this phone
                </Button>
              )}
              {(needsGuardCard ||
                (pendingSecondFactor.requireCard && pendingSecondFactor.requireDevice === false)) && (
                <Button size="lg" fullWidth loading={loading} onClick={() => void handleSecondFactorCard()}>
                  Confirm with staff card
                </Button>
              )}
              {pendingSecondFactor.allowOtp ? (
                <>
                  {hasSecondFactorDevice && pendingSecondFactor.mode !== 'recovery' ? (
                    <Divider label="or recover with a one-time code" />
                  ) : null}
                  {!otpSentTo ? (
                    <Button variant="light" h={48} loading={loading} onClick={() => void sendSecondFactorOtp()}>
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
                        loading={loading}
                        disabled={otpCode.length !== 6}
                        onClick={() => void verifySecondFactorOtp()}
                      >
                        Verify code
                      </Button>
                      <Button variant="subtle" loading={loading} onClick={() => void sendSecondFactorOtp()}>
                        Send a new code
                      </Button>
                    </>
                  )}
                </>
              ) : (
                <Text size="sm" c="dimmed">
                  A text or email code is not available for this organisation. Use your enrolled phone, or ask an owner
                  for Credentis Guard recovery help.
                </Text>
              )}
              <Button
                variant="subtle"
                disabled={loading}
                onClick={() => {
                  setPendingSecondFactor(null)
                  setNeedsGuardCard(false)
                }}
              >
                Cancel sign-in
              </Button>
            </Stack>
          ) : tab === 'login' ? (
            <form onSubmit={loginForm.onSubmit((values) => void handleLogin(values, false))}>
              <Stack gap="md">
                <PhoneField
                  surface="phone"
                  label="Phone or email"
                  allowEmail
                  placeholder="77 123 4567"
                  size="md"
                  value={loginForm.values.identifier}
                  onChange={(identifier) => loginForm.setFieldValue('identifier', identifier)}
                  error={loginForm.errors.identifier}
                />
                <SecretField
                  size="md"
                  value={loginForm.values.pin}
                  onChange={(pin) => loginForm.setFieldValue('pin', pin)}
                  error={loginForm.errors.pin}
                />
                <Button type="submit" size="lg" fullWidth loading={loading} mt="xs">
                  Sign in
                </Button>
                {canUsePhone && (
                  <>
                    <Divider label="or" />
                    <Button
                      variant="light"
                      size="lg"
                      fullWidth
                      leftSection={<IconFingerprint size={22} />}
                      loading={loading}
                      onClick={() => void handlePhoneLogin()}
                    >
                      Sign in with this phone
                    </Button>
                    <Text size="xs" c="dimmed" ta="center">
                      Device Guard: fingerprint or face unlocks this phone&apos;s sign-in key.
                    </Text>
                  </>
                )}
                <Button
                  variant="subtle"
                  size="sm"
                  disabled={loading}
                  onClick={() => void handleLogin(loginForm.values, true)}
                >
                  I lost my phone — recover access
                </Button>
              </Stack>
            </form>
          ) : setupStep < 3 ? (
            <WalletOnboarding
              key={setupStep}
              step={setupStep === 1 ? 1 : 2}
              onSkip={() => setSetupStep(3)}
              onNext={() => setSetupStep(setupStep + 1)}
              onBack={() => (setupStep === 1 ? setTab('login') : setSetupStep(1))}
            />
          ) : (
            <form onSubmit={registerForm.onSubmit(handleRegister)}>
              <Stack gap="sm">
                <TextInput
                  label="Your name"
                  placeholder="e.g. Tendai"
                  size="md"
                  autoComplete="name"
                  {...registerForm.getInputProps('username')}
                />
                <PhoneField
                  surface="phone"
                  label="Phone number"
                  size="md"
                  required
                  value={registerForm.values.phone}
                  onChange={(phone) => registerForm.setFieldValue('phone', phone)}
                  error={registerForm.errors.phone}
                />
                <SecretField
                  choosing
                  size="md"
                  label="Choose a PIN or password"
                  description="4 to 6 digits, or 8 or more characters with letters and a digit"
                  value={registerForm.values.pin}
                  onChange={(pin) => {
                    registerForm.setFieldValue('pin', pin)
                    registerForm.setFieldValue('confirmPin', '')
                  }}
                  error={registerForm.errors.pin}
                />
                <PasswordInput
                  label="The same again"
                  leftSection={<IconLock size={16} />}
                  size="md"
                  inputMode={/^\d*$/.test(registerForm.values.pin) ? 'numeric' : 'text'}
                  autoComplete="new-password"
                  visibilityToggleButtonProps={{ 'aria-label': 'Show or hide the repeated one' }}
                  {...registerForm.getInputProps('confirmPin')}
                />
                <Button type="submit" size="lg" fullWidth loading={loading} mt="xs">
                  Create account
                </Button>
                <Button variant="subtle" disabled={loading} onClick={() => setSetupStep(2)}>
                  Back to guide
                </Button>
              </Stack>
            </form>
          )}
        </Stack>
        {!guiding && (
          <Stack gap={4} align="center">
            <Text size="sm" c="dimmed">
              {tab === 'login' ? `New to ${PRODUCT_NAME}?` : 'Already have an account?'}
            </Text>
            <Button
              variant="subtle"
              fullWidth
              disabled={loading}
              onClick={() => {
                setTab(tab === 'login' ? 'register' : 'login')
                setSetupStep(1)
                setError(null)
              }}
            >
              {tab === 'login' ? 'Create account' : 'Back to sign in'}
            </Button>
          </Stack>
        )}
      </Stack>
    </Box>
  )
}
