import type { JwtPayload } from 'jsonwebtoken'

import { createHash } from 'crypto'

import { StatusException } from '../errors'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { PRODUCT_NAME } from '../config/productEdition'

export function personalSessionVersion(userId: string): number {
  const row = DatabaseManager.getDatabase()
    .prepare('SELECT session_version FROM ssi_users WHERE id = ?')
    .get(userId) as { session_version: number } | undefined
  if (!row) throw new StatusException('This account is unavailable.', 401)
  return row.session_version
}

export function assertPersonalSessionActive(claims: JwtPayload): void {
  const id = typeof claims.id === 'string' ? claims.id : undefined
  if (!id) return
  const db = DatabaseManager.getDatabase()
  const account = db.prepare('SELECT session_version, merged_into FROM ssi_users WHERE id = ?').get(id) as
    | { session_version: number; merged_into?: string | null }
    | undefined
  if (!account) return
  if (account.merged_into) {
    throw new StatusException('This account was joined to your other one. Sign in with your phone number or email.', 401)
  }
  if (Number(claims.sessionVersion || 0) !== account.session_version) {
    throw new StatusException('Your account security changed. Sign in again.', 401)
  }
  if (typeof claims.deviceKeyId === 'string') {
    const key = db
      .prepare('SELECT id FROM device_keys WHERE id = ? AND revoked_at IS NULL AND verified_at IS NOT NULL')
      .get(claims.deviceKeyId)
    if (!key) throw new StatusException('This device was removed. Sign in again.', 401)
  }
}

export const PIN_CHANGE_REQUIRED = 'pin_change_required'
export const GUARD_REENROL_REQUIRED = 'guard_reenrol_required'

/** The only routes a session may use while its temporary PIN still has to be replaced. */
const PIN_CHANGE_ROUTES = ['/api/wallet/auth/pin/change', '/api/wallet/auth/security-status']

/**
 * After Credentis Guard lost-phone OTP: enrol Device Guard before the rest of the app opens.
 * Cleared automatically once a login device is enrolled again.
 */
const GUARD_REENROL_ROUTES = [
  '/api/wallet/auth/pin/change',
  '/api/wallet/auth/security-status',
  '/api/wallet/auth/device-enrollment',
  '/api/wallet/device-keys',
  '/api/wallet/device-keys/challenge',
  '/api/ssi/auth/session',
  '/api/wallet/auth/session',
]

/**
 * Someone else chose this account's PIN (a temporary PIN from an owner or admin). Until the
 * person picks their own, every route except changing it answers 403 `pin_change_required`.
 */
export function assertPinChangeNotPending(claims: JwtPayload, path: string): void {
  const id = typeof claims.id === 'string' ? claims.id : undefined
  if (!id) return
  const row = DatabaseManager.getDatabase()
    .prepare('SELECT pin_change_required FROM ssi_users WHERE id = ?')
    .get(id) as { pin_change_required?: number } | undefined
  if (Number(row?.pin_change_required || 0) !== 1) return
  const route = String(path || '')
    .split('?')[0]
    .replace(/\/+$/, '')
  if (PIN_CHANGE_ROUTES.includes(route)) return
  throw new StatusException('Choose your own PIN to continue.', 403, PIN_CHANGE_REQUIRED)
}

/**
 * Lost-phone recovery session: only Sign-in and security (and device enrol) until Device Guard
 * is on again. Matches the Credentis Guard recover-access playbook.
 */
export function assertGuardReenrolNotPending(claims: JwtPayload, path: string): void {
  if (claims.guardReenrol !== true) return
  const tenantId = typeof claims.tenantId === 'string' ? claims.tenantId : undefined
  if (!tenantId) return
  const enrolled = DatabaseManager.getDatabase()
    .prepare(
      `SELECT 1 AS ok FROM device_keys
        WHERE wallet_tenant_id = ? AND key_usage = 'login' AND revoked_at IS NULL AND verified_at IS NOT NULL
        LIMIT 1`,
    )
    .get(tenantId) as { ok: number } | undefined
  if (enrolled) return
  const route = String(path || '')
    .split('?')[0]
    .replace(/\/+$/, '')
  if (GUARD_REENROL_ROUTES.includes(route) || route.startsWith('/api/wallet/device-keys/')) return
  throw new StatusException(
    'Turn on Device Guard in Sign-in and security before continuing.',
    403,
    GUARD_REENROL_REQUIRED,
  )
}

export function devicePolicyHash(policy: { releaseClaims: string[]; audience: string }): string {
  return createHash('sha256')
    .update(JSON.stringify({ releaseClaims: policy.releaseClaims, audience: policy.audience }))
    .digest('hex')
}

export function requireDeviceLoginApproval(
  verificationId: string,
  walletTenantId: string,
  policyHash?: string,
): { deviceKeyId: string } {
  const row = DatabaseManager.getDatabase()
    .prepare(
      `SELECT a.device_key_id, a.policy_hash FROM device_login_approvals a
     JOIN device_keys d ON d.id = a.device_key_id
     WHERE a.verification_id = ? AND a.wallet_tenant_id = ? AND d.wallet_tenant_id = ?
       AND d.revoked_at IS NULL AND d.verified_at IS NOT NULL AND d.key_usage = 'login'
       AND d.auth_policy = 'strong_or_device_credential'`,
    )
    .get(verificationId, walletTenantId, walletTenantId) as
    | { device_key_id: string; policy_hash: string | null }
    | undefined
  if (!row || (policyHash && row.policy_hash !== policyHash)) {
    throw new StatusException(`Approve this sign-in on your enrolled ${PRODUCT_NAME} device.`, 401)
  }
  return { deviceKeyId: row.device_key_id }
}
