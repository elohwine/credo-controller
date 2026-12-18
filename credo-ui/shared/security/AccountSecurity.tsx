import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Alert,
  Badge,
  Button,
  Drawer,
  Group,
  Modal,
  Paper,
  PasswordInput,
  PinInput,
  Stack,
  Switch,
  Text,
  TextInput,
  ThemeIcon,
} from '@mantine/core'
import {
  IconAlertCircle,
  IconAt,
  IconCircleCheck,
  IconCircleDashed,
  IconDeviceMobile,
  IconFingerprint,
  IconLock,
  IconShieldCheck,
  IconShieldLock,
} from '@tabler/icons-react'
import { PRODUCT_NAME } from '../../../src/config/productEdition'
import { PhoneField } from '../PhoneField'
import { SecretField, secretProblem, type SecretKind } from './SecretField'

/** What the server says the person still has to do to secure their account. */
export interface SecurityStatus {
  mustChangePin: boolean
  hasPin: boolean
  /** A PIN or a password; both work with the phone and the email. */
  secretKind?: SecretKind
  /** A phone number signs them in. Only they add or change it. */
  hasPhone?: boolean
  /** An email signs them in. Only they add or change it. */
  hasEmail?: boolean
  phoneSignIn: boolean
  moneyConfirm?: boolean
  /** They turned on "Require my phone at every sign-in". */
  deviceGuardPersonal?: boolean
  /** An organisation they are in requires their phone at sign-in; the switch is locked on. */
  deviceGuardByOrg?: boolean
  handlesMoney?: boolean
}

/** Calls for "Require my phone at every sign-in", made with the person's own session. */
export interface DeviceGuardApi {
  status: () => Promise<SecurityStatus>
  setDeviceGuard: (on: boolean) => Promise<SecurityStatus>
}

/**
 * "Require my phone at every sign-in". Off by default: the phone is then an optional, faster way in.
 * Locked on when an organisation requires it; disabled until a phone signs this person in.
 */
export function DeviceGuardSwitch({
  api,
  surface,
  reloadKey,
}: {
  api: DeviceGuardApi
  surface: 'phone' | 'web'
  /** Change it to read the status again (for example after turning on sign-in with this phone). */
  reloadKey?: unknown
}) {
  const [status, setStatus] = useState<SecurityStatus | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    api
      .status()
      .then((value) => {
        if (live) setStatus(value)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [api, reloadKey])

  const byOrg = Boolean(status?.deviceGuardByOrg)
  const hasPhone = Boolean(status?.phoneSignIn)
  const checked = byOrg || Boolean(status?.deviceGuardPersonal)
  const description = byOrg
    ? 'Your organisation requires it.'
    : !hasPhone
      ? surface === 'phone'
        ? 'Turn on Sign in with this phone first.'
        : `Turn on Sign in with this phone in the ${PRODUCT_NAME} Android app first.`
      : 'When off, your phone is an optional way to sign in.'

  const change = async (on: boolean) => {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      setStatus(await api.setDeviceGuard(on))
    } catch (err) {
      setError(errorText(err, 'Could not change it'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Stack gap="xs">
      <Switch
        size="md"
        label="Require my phone at every sign-in"
        description={description}
        checked={checked}
        disabled={!status || byOrg || !hasPhone || saving}
        onChange={(event) => void change(event.currentTarget.checked)}
        styles={{ body: { minHeight: 48, alignItems: 'center' } }}
      />
      {error && (
        <Alert color="danger" variant="light" icon={<IconAlertCircle size={16} />}>
          {error}
        </Alert>
      )}
    </Stack>
  )
}

/**
 * The website's view of the phone protections: read-only status and the switch. Phones turn them
 * on in the Android app; a browser has no device key.
 */
export function PhoneProtections({ api }: { api: DeviceGuardApi }) {
  const [status, setStatus] = useState<SecurityStatus | null>(null)
  useEffect(() => {
    api.status().then(setStatus).catch(() => undefined)
  }, [api])
  const rows = [
    { title: 'Sign in with your phone', on: Boolean(status?.phoneSignIn), icon: <IconLock size={22} /> },
    ...(status?.handlesMoney || status?.moneyConfirm
      ? [{ title: 'Confirm money with your fingerprint', on: Boolean(status?.moneyConfirm), icon: <IconFingerprint size={22} /> }]
      : []),
  ]
  return (
    <Stack gap="sm" aria-label="Your phone">
      <Stack gap={2}>
        <Text fw={500} size="md">
          Your phone
        </Text>
        <Text size="sm" c="dimmed">
          Turn these on in the {PRODUCT_NAME} Android app, in Settings, Sign-in and security. On this website you sign in
          with your phone by scanning the code.
        </Text>
      </Stack>
      {rows.map((row) => (
        <Group key={row.title} gap="md" wrap="nowrap" mih={56}>
          <ThemeIcon size={40} radius="xl" variant="light" color={row.on ? 'success' : 'gray'}>
            {row.icon}
          </ThemeIcon>
          <Text fw={500} size="sm" style={{ flex: 1 }}>
            {row.title}
          </Text>
          {status && (
            <Badge variant="light" color={row.on ? 'success' : 'gray'} radius="sm">
              {row.on ? 'On' : 'Off'}
            </Badge>
          )}
        </Group>
      ))}
      <DeviceGuardSwitch api={api} surface="web" />
    </Stack>
  )
}

export type SecurityStep = 'pin' | 'phoneSignIn' | 'moneyConfirm'

/** The protections this person should have, in order. Fingerprint for money only for people who handle money. */
export function securityChecklist(status: SecurityStatus): Array<{ step: SecurityStep; done: boolean }> {
  const rows: Array<{ step: SecurityStep; done: boolean }> = [
    { step: 'pin', done: status.hasPin && !status.mustChangePin },
    { step: 'phoneSignIn', done: status.phoneSignIn },
  ]
  if (status.handlesMoney) rows.push({ step: 'moneyConfirm', done: Boolean(status.moneyConfirm) })
  return rows
}

const SNOOZE_KEY = 'ldkSecurityReminderSnoozedUntil'
const SNOOZE_DAYS = 7

function snoozeKey(accountKey?: string | null) {
  return accountKey ? `${SNOOZE_KEY}:${accountKey}` : SNOOZE_KEY
}

const REMINDER_COPY: Record<SecurityStep, { done: string; open: string; phone: string; web: string; action: string }> = {
  pin: {
    done: 'Your own PIN or password',
    open: 'Choose your own PIN or password',
    phone: 'Only you should know it. Change it in Security.',
    web: 'Only you should know it. Change it in Security.',
    action: 'Change PIN',
  },
  phoneSignIn: {
    done: 'Sign in with your phone',
    open: 'Sign in with your phone',
    phone:
      'Optional: use your fingerprint, face or screen lock instead of typing your PIN. The fingerprint never leaves the phone.',
    web: `Optional: turn it on in the ${PRODUCT_NAME} Android app, in Settings, Sign-in and security. Then scan the code here to sign in without your PIN.`,
    action: 'Turn on',
  },
  moneyConfirm: {
    done: 'Fingerprint for money',
    open: 'Confirm money with your fingerprint',
    phone: 'Someone who only knows your PIN cannot release, pay out or record money.',
    web: `Someone who only knows your PIN cannot release, pay out or record money. Turn it on in the ${PRODUCT_NAME} Android app.`,
    action: 'Turn on',
  },
}

/**
 * A short card on Home while the person has not set their own PIN or turned on Device Guard
 * (and fingerprint for money, when they handle money). Hidden once everything is on; "Not now"
 * hides it for a week on this device.
 */
export function SecurityReminder({
  load,
  surface,
  onOpen,
  accountKey,
}: {
  load: () => Promise<SecurityStatus>
  /** `phone` when this device can turn the steps on itself; `web` sends people to the Android app. */
  surface: 'phone' | 'web'
  onOpen: (step: SecurityStep) => void
  /** Keeps "Not now" separate for each account signed in on this device. */
  accountKey?: string | null
}) {
  const [status, setStatus] = useState<SecurityStatus | null>(null)
  const [snoozed, setSnoozed] = useState(true)

  useEffect(() => {
    let live = true
    setSnoozed(Number(localStorage.getItem(snoozeKey(accountKey)) || 0) > Date.now())
    load()
      .then((value) => {
        if (live && value && typeof value === 'object') setStatus(value)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [load, accountKey])

  if (!status || snoozed || status.mustChangePin) return null
  const rows = securityChecklist(status)
  const open = rows.filter((row) => !row.done)
  if (!open.length) return null
  const next = open[0].step
  const webOnly = surface === 'web' && next !== 'pin'

  const snooze = () => {
    localStorage.setItem(snoozeKey(accountKey), String(Date.now() + SNOOZE_DAYS * 24 * 60 * 60 * 1000))
    setSnoozed(true)
  }

  return (
    <Paper withBorder radius="md" p="md" aria-label="Secure your account">
      <Stack gap="sm">
        <Group gap="sm" wrap="nowrap" align="flex-start">
          <ThemeIcon size={36} radius="md" variant="light" color="gray">
            <IconShieldLock size={20} />
          </ThemeIcon>
          <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
            <Group justify="space-between" gap="xs" wrap="nowrap">
              <Text fw={600}>Secure your account</Text>
              <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
                {rows.length - open.length} of {rows.length} on
              </Text>
            </Group>
            <Text size="sm" c="dimmed">
              {REMINDER_COPY[next][surface]}
            </Text>
          </Stack>
        </Group>
        <Stack gap={6}>
          {rows.map((row) => (
            <Group key={row.step} gap={8} wrap="nowrap">
              {row.done ? (
                <IconCircleCheck size={18} color="var(--mantine-color-teal-6)" role="img" aria-label="On" />
              ) : (
                <IconCircleDashed size={18} color="var(--mantine-color-dimmed)" role="img" aria-label="Not on yet" />
              )}
              <Text size="sm" c={row.done ? 'dimmed' : undefined} fw={row.step === next ? 600 : undefined}>
                {row.done ? REMINDER_COPY[row.step].done : REMINDER_COPY[row.step].open}
              </Text>
            </Group>
          ))}
        </Stack>
        <Group gap="xs" justify="flex-end">
          <Button variant="subtle" color="gray" size="xs" onClick={snooze}>
            Not now
          </Button>
          <Button size="xs" variant={webOnly ? 'light' : 'filled'} onClick={() => onOpen(next)}>
            {webOnly ? 'How it works' : REMINDER_COPY[next].action}
          </Button>
        </Group>
      </Stack>
    </Paper>
  )
}

/** Set while a temporary PIN from an organisation has not been replaced. Both apps read it. */
export const PIN_CHANGE_FLAG = 'credoPinChangeRequired'

/** Set after Credentis Guard lost-phone recovery until Device Guard is enrolled again. */
export const GUARD_REENROL_FLAG = 'credoGuardReenrolRequired'

export { pinProblem, secretProblem } from './SecretField'

/**
 * Current PIN or password, the new one, repeat. The person picks a PIN or a password for the new
 * one. `submit` sends it to `/api/wallet/auth/pin/change` and returns the fresh session; the caller
 * stores it. With `temporary` the first field asks for the PIN the organisation gave.
 */
export function ChangePinForm({
  temporary = false,
  submit,
  onChanged,
  submitLabel = 'Save',
}: {
  temporary?: boolean
  submit: (body: { currentPin: string; newPin: string }) => Promise<void>
  onChanged?: () => void
  submitLabel?: string
}) {
  const [currentPin, setCurrentPin] = useState('')
  const [newPin, setNewPin] = useState('')
  const [repeatPin, setRepeatPin] = useState('')
  const [newKind, setNewKind] = useState<SecretKind>('pin')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [saving, setSaving] = useState(false)
  const sending = useRef(false)

  const word = newKind === 'pin' ? 'PIN' : 'password'
  const newError = newPin
    ? (secretProblem(newPin) ?? (newPin === currentPin ? `Choose a different ${word}` : undefined))
    : undefined
  const repeatError = repeatPin && repeatPin !== newPin ? `The ${word}s do not match` : undefined
  const ready = currentPin.length >= 4 && Boolean(newPin) && !newError && repeatPin === newPin

  const save = async () => {
    if (!ready || sending.current) return
    sending.current = true
    setSaving(true)
    setError(null)
    try {
      await submit({ currentPin, newPin })
      setDone(true)
      setCurrentPin('')
      setNewPin('')
      setRepeatPin('')
      onChanged?.()
    } catch (err: any) {
      setError(err?.response?.data?.message ?? err?.message ?? 'Could not change it')
    } finally {
      sending.current = false
      setSaving(false)
    }
  }

  return (
    <Stack gap="sm">
      {temporary ? (
        <PasswordInput
          label="Temporary PIN"
          description="The PIN your organisation gave you"
          inputMode="numeric"
          autoComplete="current-password"
          maxLength={6}
          value={currentPin}
          onChange={(event) => {
            setCurrentPin(event.currentTarget.value.replace(/\D/g, ''))
            setDone(false)
          }}
        />
      ) : (
        <SecretField
          label="Current PIN or password"
          value={currentPin}
          onChange={(value) => {
            setCurrentPin(value)
            setDone(false)
          }}
        />
      )}
      <SecretField
        choosing
        label={newKind === 'pin' ? 'New PIN' : 'New password'}
        description={
          newKind === 'pin'
            ? '4 to 6 digits only you know'
            : '8 or more characters with letters and at least one digit'
        }
        value={newPin}
        error={newError}
        onKindChange={(kind) => {
          setNewKind(kind)
          setRepeatPin('')
        }}
        onChange={setNewPin}
      />
      <PasswordInput
        label={newKind === 'pin' ? 'Repeat new PIN' : 'Repeat new password'}
        inputMode={newKind === 'pin' ? 'numeric' : 'text'}
        autoComplete="new-password"
        maxLength={newKind === 'pin' ? 6 : 64}
        value={repeatPin}
        error={repeatError}
        onChange={(event) =>
          setRepeatPin(newKind === 'pin' ? event.currentTarget.value.replace(/\D/g, '') : event.currentTarget.value)
        }
      />
      <Text size="xs" c="dimmed">
        It works with your phone number and your email, and with sign-in on your phone.
      </Text>
      {error && (
        <Alert color="red" variant="light" icon={<IconAlertCircle size={16} />}>
          {error}
        </Alert>
      )}
      {done && !temporary && (
        <Alert color="teal" variant="light" icon={<IconShieldCheck size={16} />}>
          Changed. Other devices signed in before have been signed out.
        </Alert>
      )}
      <Button onClick={() => void save()} loading={saving} disabled={!ready}>
        {submitLabel}
      </Button>
    </Stack>
  )
}

type ContactKind = 'phone' | 'email'

/** Calls to the server for "How you sign in", made with the person's own session. */
export interface SignInMethodsApi {
  status: () => Promise<SecurityStatus>
  /** `joins` is set when that phone or email already opens another account of this person. */
  start: (body: { kind: ContactKind; value: string }) => Promise<{ changeId: string; sentTo: string; joins?: { needsSecret: boolean } }>
  finish: (body: { changeId: string; code: string; pin: string; otherPin?: string }) => Promise<{ joined?: boolean; signInAgain?: boolean } | unknown>
}

const errorText = (err: any, fallback: string) => err?.response?.data?.message ?? err?.message ?? fallback

/**
 * How you sign in: the phone number and the email on this account, and whether a PIN or a password
 * goes with them. Only the person adds or changes them, here: a code goes to the new phone or email
 * and their PIN or password confirms it. An organisation cannot change them.
 */
export function SignInMethods({
  api,
  surface,
  onSignInAgain,
}: {
  api: SignInMethodsApi
  surface: 'phone' | 'web'
  /** Two accounts were joined and the other one was kept: this session ends and they sign in again. */
  onSignInAgain?: () => void
}) {
  const [signInAgain, setSignInAgain] = useState(false)
  const [status, setStatus] = useState<SecurityStatus | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [editing, setEditing] = useState<ContactKind | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const reload = useCallback(() => {
    api
      .status()
      .then((value) => {
        setStatus(value)
        setLoadError(null)
      })
      .catch((err) => setLoadError(errorText(err, 'Could not read how you sign in. Refresh to try again.')))
  }, [api])
  useEffect(() => reload(), [reload])

  const phone = surface === 'phone'
  const secretWord = status?.secretKind === 'password' ? 'password' : 'PIN'
  const rows: Array<{ kind: ContactKind; title: string; on: boolean; icon: ReactNode }> = [
    { kind: 'phone', title: 'Phone number', on: Boolean(status?.hasPhone), icon: <IconDeviceMobile size={22} /> },
    { kind: 'email', title: 'Email', on: Boolean(status?.hasEmail), icon: <IconAt size={22} /> },
  ]

  return (
    <Stack gap="sm" aria-label="How you sign in">
      <Stack gap={2}>
        <Text fw={500} size="md">
          How you sign in
        </Text>
        <Text size="sm" c="dimmed">
          Your phone number or your email, with your {secretWord}.
        </Text>
      </Stack>
      {loadError && (
        <Alert color="red" variant="light" icon={<IconAlertCircle size={16} />}>
          {loadError}
        </Alert>
      )}
      {rows.map((row) => (
        <Group key={row.kind} gap="md" wrap="nowrap" mih={phone ? 72 : 56}>
          <ThemeIcon size={40} radius="xl" variant="light" color={row.on ? 'success' : 'gray'}>
            {row.icon}
          </ThemeIcon>
          <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
            <Text fw={500} size="sm">
              {row.title}
            </Text>
            <Text size="sm" c="dimmed">
              {row.on ? `Signs you in with your ${secretWord}` : 'Not added'}
            </Text>
          </Stack>
          {status && (
            <Badge variant="light" color={row.on ? 'success' : 'gray'} radius="sm">
              {row.on ? 'Added' : 'Not added'}
            </Badge>
          )}
          <Button
            variant="light"
            radius="xl"
            h={phone ? 48 : undefined}
            disabled={!status}
            onClick={() => {
              setMessage(null)
              setEditing(row.kind)
            }}
          >
            {row.on ? 'Change' : 'Add'}
          </Button>
        </Group>
      ))}
      {message && (
        <Alert color="teal" variant="light" icon={<IconShieldCheck size={16} />} role="status">
          {message}
        </Alert>
      )}
      {signInAgain && onSignInAgain && (
        <Button radius="xl" h={phone ? 48 : undefined} onClick={onSignInAgain}>
          Sign in again
        </Button>
      )}
      <ContactChangeSheet
        kind={editing}
        replacing={editing ? Boolean(editing === 'phone' ? status?.hasPhone : status?.hasEmail) : false}
        surface={surface}
        api={api}
        onClose={() => setEditing(null)}
        onDone={(kind, result) => {
          setEditing(null)
          if (result?.joined) {
            setMessage('Joined. Your phone number and your email now open the same account, with every team you are on.')
            if (result.signInAgain) setSignInAgain(true)
            else reload()
            return
          }
          setMessage(
            kind === 'phone'
              ? 'Saved. You sign in with your new phone number from now on.'
              : 'Saved. You sign in with your new email from now on.',
          )
          reload()
        }}
      />
    </Stack>
  )
}

/** Step one: the new phone or email, then a code. Step two: the code and the PIN or password. */
function ContactChangeSheet({
  kind,
  replacing,
  surface,
  api,
  onClose,
  onDone,
}: {
  kind: ContactKind | null
  replacing: boolean
  surface: 'phone' | 'web'
  api: SignInMethodsApi
  onClose: () => void
  onDone: (kind: ContactKind, result?: { joined?: boolean; signInAgain?: boolean }) => void
}) {
  const [value, setValue] = useState('')
  const [sent, setSent] = useState<{ changeId: string; sentTo: string; joins?: { needsSecret: boolean } } | null>(null)
  const [code, setCode] = useState('')
  const [secret, setSecret] = useState('')
  const [otherSecret, setOtherSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setValue('')
    setSent(null)
    setCode('')
    setSecret('')
    setOtherSecret('')
    setError(null)
  }, [kind])

  const phone = surface === 'phone'
  const title = kind === 'phone' ? (replacing ? 'Change your phone number' : 'Add a phone number') : replacing ? 'Change your email' : 'Add an email'
  const valueOk =
    kind === 'email' ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) : value.replace(/\D/g, '').length >= 9

  const send = async () => {
    if (!kind || busy) return
    setBusy(true)
    setError(null)
    try {
      setSent(await api.start({ kind, value: value.trim() }))
    } catch (err) {
      setError(errorText(err, 'Could not send the code'))
    } finally {
      setBusy(false)
    }
  }
  const confirm = async () => {
    if (!kind || !sent || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = (await api.finish({
        changeId: sent.changeId,
        code,
        pin: secret,
        ...(sent.joins?.needsSecret ? { otherPin: otherSecret } : {}),
      })) as { joined?: boolean; signInAgain?: boolean } | undefined
      onDone(kind, result)
    } catch (err) {
      setError(errorText(err, 'Could not save it'))
    } finally {
      setBusy(false)
    }
  }

  const body = (
    <Stack gap="md">
      {!sent ? (
        <>
          {kind === 'phone' ? (
            <PhoneField
              surface={phone ? 'phone' : 'portal'}
              label="New phone number"
              description="We text a code to this number."
              value={value}
              onChange={setValue}
            />
          ) : (
            <TextInput
              type="email"
              inputMode="email"
              autoCapitalize="none"
              label="New email"
              description="We email a code to this address."
              placeholder="name@email.com"
              leftSection={<IconAt size={18} />}
              value={value}
              onChange={(event) => setValue(event.currentTarget.value)}
            />
          )}
          <Button radius="xl" h={phone ? 48 : undefined} loading={busy} disabled={!valueOk} onClick={() => void send()}>
            Send code
          </Button>
        </>
      ) : (
        <>
          <Text size="sm">Enter the 6-digit code sent to {sent.sentTo}.</Text>
          {sent.joins && (
            <Alert color="blue" variant="light" icon={<IconAlertCircle size={16} />}>
              {kind === 'phone' ? 'That number' : 'That email'} already opens another account. If it is yours too, we
              join the two: one sign-in, and every team you are on.
            </Alert>
          )}
          <PinInput
            length={6}
            type="number"
            oneTimeCode
            size={phone ? 'lg' : 'md'}
            value={code}
            onChange={setCode}
            aria-label="Code"
          />
          <SecretField label="Your PIN or password, to confirm it is you" value={secret} onChange={setSecret} />
          {sent.joins?.needsSecret && (
            <SecretField
              label={kind === 'phone' ? 'The PIN or password you use with that number' : 'The PIN or password you use with that email'}
              value={otherSecret}
              onChange={setOtherSecret}
            />
          )}
          <Button
            radius="xl"
            h={phone ? 48 : undefined}
            loading={busy}
            disabled={code.length !== 6 || secret.length < 4 || Boolean(sent.joins?.needsSecret && otherSecret.length < 4)}
            onClick={() => void confirm()}
          >
            {sent.joins ? 'Join my accounts' : 'Save'}
          </Button>
          <Button variant="subtle" radius="xl" h={phone ? 48 : undefined} onClick={() => setSent(null)}>
            Send a new code
          </Button>
        </>
      )}
      {error && (
        <Alert color="red" variant="light" icon={<IconAlertCircle size={16} />}>
          {error}
        </Alert>
      )}
    </Stack>
  )

  return phone ? (
    <Drawer
      opened={Boolean(kind)}
      onClose={onClose}
      position="bottom"
      size="auto"
      radius="lg"
      title={title}
      styles={{
        content: { borderRadius: '16px 16px 0 0', maxHeight: '92dvh', paddingBottom: 'var(--app-safe-bottom, 0px)' },
      }}
    >
      {body}
    </Drawer>
  ) : (
    <Modal opened={Boolean(kind)} onClose={onClose} title={title} centered>
      {body}
    </Modal>
  )
}
