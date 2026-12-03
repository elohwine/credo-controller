import { useEffect, useState, type ReactNode } from 'react'
import { Button, PasswordInput, Stack } from '@mantine/core'

export type SecretKind = 'pin' | 'password'

/** This device remembers whether the person signs in with a PIN or a password, so the right keyboard opens. */
const SIGN_IN_KIND_KEY = 'credoSignInSecretKind'

/** Remember the kind that just signed someone in on this device. */
export function rememberSignInKind(secret: string): void {
  try {
    localStorage.setItem(SIGN_IN_KIND_KEY, secretKindOf(secret))
  } catch {
    // Private mode: the switch still works.
  }
}

/** Which kind a typed secret is: all digits is a PIN, anything else is a password. Same rule as the server. */
export function secretKindOf(secret: string): SecretKind {
  return /^\d+$/.test(secret) ? 'pin' : 'password'
}

/** The rule the server applies to a newly chosen PIN, so people see it before sending. */
export function pinProblem(pin: string): string | undefined {
  if (!/^\d{4,6}$/.test(pin)) return 'Use 4 to 6 digits'
  const digits = pin.split('').map(Number)
  const same = digits.every((digit) => digit === digits[0])
  const up = digits.every((digit, index) => index === 0 || digit === (digits[index - 1] + 1) % 10)
  const down = digits.every((digit, index) => index === 0 || digit === (digits[index - 1] + 9) % 10)
  return same || up || down ? 'Too easy to guess. Avoid repeated or running digits' : undefined
}

/** The rule the server applies to a newly chosen PIN or password (`secretProblem` in pinHash.ts). */
export function secretProblem(secret: string): string | undefined {
  if (secretKindOf(secret) === 'pin') {
    if (secret.length > 6) return 'Use 4 to 6 digits, or a password with letters and digits'
    return pinProblem(secret)
  }
  if (secret.length < 8) return 'A password needs at least 8 characters'
  if (secret.length > 64) return 'A password can have at most 64 characters'
  if (!/[A-Za-z]/.test(secret) || !/\d/.test(secret)) return 'Use letters and at least one digit'
  if (/^\s|\s$/.test(secret)) return 'No spaces at the start or end'
  return undefined
}

/**
 * The PIN or password box. Opens the number pad for a PIN; "Use a password instead" opens the
 * full keyboard. Either works with the phone number and the email on the same account.
 */
export function SecretField({
  label,
  description,
  value,
  onChange,
  error,
  choosing = false,
  initialKind = 'pin',
  autoFocus,
  required,
  size,
  onKindChange,
}: {
  /** Defaults to "PIN" or "Password" for the kind showing. */
  label?: string
  description?: ReactNode
  value: string
  onChange: (value: string) => void
  error?: ReactNode
  /** A new secret is being chosen: the autofill hint is a new password. */
  choosing?: boolean
  initialKind?: SecretKind
  autoFocus?: boolean
  required?: boolean
  size?: string
  onKindChange?: (kind: SecretKind) => void
}) {
  const [kind, setKind] = useState<SecretKind>(initialKind)
  useEffect(() => {
    if (choosing) return
    const remembered = localStorage.getItem(SIGN_IN_KIND_KEY)
    if (remembered === 'password' || remembered === 'pin') {
      setKind(remembered)
      onKindChange?.(remembered)
    }
    // Only on first show: the switch takes over after that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choosing])
  const pin = kind === 'pin'
  const toggle = () => {
    const next: SecretKind = pin ? 'password' : 'pin'
    setKind(next)
    if (!choosing) localStorage.setItem(SIGN_IN_KIND_KEY, next)
    onKindChange?.(next)
    onChange('')
  }
  return (
    <Stack gap={4}>
      <PasswordInput
        size={size}
        label={label ?? (pin ? 'PIN' : 'Password')}
        description={description}
        value={value}
        error={error}
        required={required}
        autoFocus={autoFocus}
        autoComplete={choosing ? 'new-password' : 'current-password'}
        inputMode={pin ? 'numeric' : 'text'}
        maxLength={pin ? 6 : 64}
        onChange={(event) => {
          const next = event.currentTarget.value
          onChange(pin ? next.replace(/\D/g, '') : next)
        }}
      />
      <Button variant="subtle" size="sm" h={48} px={4} style={{ alignSelf: 'flex-start' }} onClick={toggle}>
        {pin ? 'Use a password instead' : 'Use a PIN instead'}
      </Button>
    </Stack>
  )
}
