/**
 * pinHash — how a wallet PIN is stored and checked.
 *
 * A PIN is four to six digits, so there are at most a million of them. One pass of SHA-256 over a
 * shared salt (what `ssi_users.pin_hash` held before this file) means every PIN on the platform can
 * be recovered from the database in about a second: hash the million candidates once, then read the
 * answers straight off. The salt being shared made it worse, not better — one table of a million
 * hashes covers every account at once.
 *
 * So each PIN now gets its own random salt and goes through scrypt, which is deliberately slow and
 * memory-hungry. The same million candidates then cost roughly a day per account rather than a
 * second for all of them, and no work carries from one account to the next.
 *
 * Stored form: `scrypt$<N>$<r>$<p>$<salt hex>$<hash hex>`.
 *
 * PINs set before this change stay readable by `verifyPin`, which recognises the old shape, so
 * nobody is locked out. `needsRehash` says when to replace one, and `SSIAuthService` does that on
 * the next successful sign-in — the one moment the PIN itself is in hand.
 */

import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'crypto'

import { deploymentSecret } from '../../utils/deploymentSecret'

/** Work factors. N=2^15 with r=8 is about 32 MB and tens of milliseconds per check. */
const SCRYPT = { N: 32768, r: 8, p: 1, keyLength: 32, maxmem: 64 * 1024 * 1024 } as const
const SALT_BYTES = 16

/** The PIN format every screen accepts: four to six digits. */
export const PIN_PATTERN = /^\d{4,6}$/

/** Why a newly chosen PIN is refused, or undefined when it is fine: repeated or running digits are too easy. */
export function pinProblem(pin: string): string | undefined {
  if (!PIN_PATTERN.test(pin)) return 'Choose a PIN of 4 to 6 digits'
  const digits = pin.split('').map(Number)
  const same = digits.every((digit) => digit === digits[0])
  const up = digits.every((digit, index) => index === 0 || digit === (digits[index - 1] + 1) % 10)
  const down = digits.every((digit, index) => index === 0 || digit === (digits[index - 1] + 9) % 10)
  if (same || up || down) return 'That PIN is too easy to guess. Avoid repeated or running digits'
  return undefined
}

/** A password instead of a PIN: 8 to 64 characters with at least one letter and one digit. */
export const PASSWORD_PATTERN = /^(?=.*[A-Za-z])(?=.*\d)\S.{6,62}\S$/

export type SecretKind = 'pin' | 'password'

/** Which kind of secret this is: all digits is a PIN, anything else is a password. */
export function secretKind(secret: string): SecretKind {
  return /^\d+$/.test(secret) ? 'pin' : 'password'
}

/**
 * Why a newly chosen PIN or password is refused, or undefined when it is fine. Each person picks
 * one: a PIN of 4 to 6 digits, or a password of 8 or more characters with letters and digits.
 */
export function secretProblem(secret: string): string | undefined {
  if (secretKind(secret) === 'pin') {
    if (secret.length > 6) return 'Choose a PIN of 4 to 6 digits, or a password with letters and digits'
    return pinProblem(secret)
  }
  if (secret.length < 8) return 'A password needs at least 8 characters'
  if (secret.length > 64) return 'A password can have at most 64 characters'
  if (!PASSWORD_PATTERN.test(secret)) return 'Use letters and at least one digit in the password, with no spaces at the ends'
  return undefined
}

/** Only the shape: 4 to 6 digits, or a password. Sign-up keeps accepting PINs it accepted before. */
export function secretShapeProblem(secret: string): string | undefined {
  if (secretKind(secret) === 'pin') return PIN_PATTERN.test(secret) ? undefined : 'Use a PIN of 4 to 6 digits, or a password with letters and digits'
  return secretProblem(secret)
}

/** The stored form of a PIN or password. Never reversible to the PIN without the work scrypt demands. */
export function hashPin(pin: string): string {
  const salt = randomBytes(SALT_BYTES)
  const hash = scryptSync(pin, salt, SCRYPT.keyLength, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
    maxmem: SCRYPT.maxmem,
  })
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('hex')}$${hash.toString('hex')}`
}

/** The old shape: one SHA-256 pass over a salt shared by every account. */
function legacyPinHash(pin: string): string {
  const salt = deploymentSecret('PIN_SALT', 'credo-pin-salt-v1')
  return createHash('sha256')
    .update(salt + pin)
    .digest('hex')
}

const equal = (a: string, b: string): boolean => {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/**
 * Whether `pin` matches what is stored, in constant time, for both the scrypt form and the old one.
 * A comparison that stops at the first differing character tells an attacker how much of a guess
 * was right, so both branches go through `timingSafeEqual`.
 */
export function verifyPin(pin: string, stored: string | null | undefined): boolean {
  if (!stored) return false

  if (stored.startsWith('scrypt$')) {
    const [, n, r, p, saltHex, hashHex] = stored.split('$')
    const parsed = { N: Number(n), r: Number(r), p: Number(p) }
    if (!parsed.N || !parsed.r || !parsed.p || !saltHex || !hashHex) return false
    const hash = scryptSync(pin, Buffer.from(saltHex, 'hex'), hashHex.length / 2, {
      ...parsed,
      maxmem: SCRYPT.maxmem,
    })
    return equal(hash.toString('hex'), hashHex)
  }

  return equal(legacyPinHash(pin), stored)
}

/** True when the stored PIN is in the old shape and should be replaced on this sign-in. */
export function needsRehash(stored: string | null | undefined): boolean {
  return Boolean(stored) && !String(stored).startsWith('scrypt$')
}
