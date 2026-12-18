/**
 * Credentis Guard — org policy, challenge factor tracking, recovery, assurance receipts.
 */
import { createHash, randomBytes } from 'crypto'

import {
  type GuardAssurance,
  type GuardFactor,
  type GuardLevel,
  type OrgGuardPolicy,
  defaultOrgGuardPolicy,
  factorsForLevel,
  maxGuardLevel,
  parseGuardLevel,
} from '../config/credentisGuard'
import { StatusException } from '../errors'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { auditService } from './AuditService'

const RECOVERY_TTL_MS = 30 * 60 * 1000

export interface GuardChallengeSpec {
  mode: 'step_up' | 'recovery'
  requiredLevel: GuardLevel
  requireDevice: boolean
  requireCard: boolean
  allowOtp: boolean
}

export class CredentisGuardService {
  public getOrgPolicy(orgTenantId: string): OrgGuardPolicy {
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT org_tenant_id, min_level, allow_otp_recovery, dual_admin_recovery, updated_at
           FROM org_guard_policies WHERE org_tenant_id = ?`,
      )
      .get(orgTenantId) as
      | {
          org_tenant_id: string
          min_level: string
          allow_otp_recovery: number
          dual_admin_recovery: number
          updated_at: string
        }
      | undefined
    if (!row) return defaultOrgGuardPolicy(orgTenantId)
    return {
      orgTenantId: row.org_tenant_id,
      minLevel: parseGuardLevel(row.min_level),
      allowOtpRecovery: Number(row.allow_otp_recovery) === 1,
      dualAdminRecovery: Number(row.dual_admin_recovery) === 1,
      updatedAt: row.updated_at,
    }
  }

  public setOrgPolicy(
    orgTenantId: string,
    update: Partial<Pick<OrgGuardPolicy, 'minLevel' | 'allowOtpRecovery' | 'dualAdminRecovery'>>,
  ): OrgGuardPolicy {
    const current = this.getOrgPolicy(orgTenantId)
    const next: OrgGuardPolicy = {
      orgTenantId,
      minLevel: update.minLevel ? parseGuardLevel(update.minLevel, current.minLevel) : current.minLevel,
      allowOtpRecovery:
        typeof update.allowOtpRecovery === 'boolean' ? update.allowOtpRecovery : current.allowOtpRecovery,
      dualAdminRecovery:
        typeof update.dualAdminRecovery === 'boolean' ? update.dualAdminRecovery : current.dualAdminRecovery,
      updatedAt: new Date().toISOString(),
    }
    DatabaseManager.getDatabase()
      .prepare(
        `INSERT INTO org_guard_policies (org_tenant_id, min_level, allow_otp_recovery, dual_admin_recovery, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(org_tenant_id) DO UPDATE SET
           min_level = excluded.min_level,
           allow_otp_recovery = excluded.allow_otp_recovery,
           dual_admin_recovery = excluded.dual_admin_recovery,
           updated_at = excluded.updated_at`,
      )
      .run(
        orgTenantId,
        next.minLevel,
        next.allowOtpRecovery ? 1 : 0,
        next.dualAdminRecovery ? 1 : 0,
        next.updatedAt,
      )
    void auditService.logAction({
      tenantId: orgTenantId,
      actionType: 'credentis_guard_policy',
      resourceId: orgTenantId,
      details: {
        minLevel: next.minLevel,
        allowOtpRecovery: next.allowOtpRecovery,
        dualAdminRecovery: next.dualAdminRecovery,
      },
    })
    return next
  }

  /** Highest Guard level required by any active org membership for this account. */
  public requiredLevelForUser(userId: string): GuardLevel {
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT p.min_level AS min_level
           FROM org_memberships m
           LEFT JOIN org_guard_policies p ON p.org_tenant_id = m.org_tenant_id
          WHERE m.user_id = ? AND m.status = 'active'`,
      )
      .all(userId) as Array<{ min_level: string | null }>
    if (!rows.length) return 'G1'
    return maxGuardLevel(rows.map((row) => parseGuardLevel(row.min_level || 'G1')))
  }

  /** Whether any active org of this user allows OTP recovery. */
  public otpRecoveryAllowedForUser(userId: string): boolean {
    const rows = DatabaseManager.getDatabase()
      .prepare(
        `SELECT COALESCE(p.allow_otp_recovery, 1) AS allow_otp
           FROM org_memberships m
           LEFT JOIN org_guard_policies p ON p.org_tenant_id = m.org_tenant_id
          WHERE m.user_id = ? AND m.status = 'active'`,
      )
      .all(userId) as Array<{ allow_otp: number }>
    if (!rows.length) return true
    return rows.some((row) => Number(row.allow_otp) === 1)
  }

  public hasLoginDevice(walletTenantId: string): boolean {
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT 1 AS ok FROM device_keys
          WHERE wallet_tenant_id = ? AND key_usage = 'login' AND revoked_at IS NULL AND verified_at IS NOT NULL
          LIMIT 1`,
      )
      .get(walletTenantId) as { ok: number } | undefined
    return Boolean(row)
  }

  /** The person's own "Require my phone at every sign-in" switch. Only meaningful with an enrolled login phone. */
  public personalDeviceGuard(walletTenantId: string): boolean {
    const row = DatabaseManager.getDatabase()
      .prepare('SELECT require_device_signin AS on_ FROM ssi_users WHERE tenant_id = ?')
      .get(walletTenantId) as { on_: number } | undefined
    return Number(row?.on_ || 0) === 1 && this.hasLoginDevice(walletTenantId)
  }

  public setPersonalDeviceGuard(walletTenantId: string, on: boolean): boolean {
    if (on && !this.hasLoginDevice(walletTenantId)) {
      throw new StatusException('Turn on Sign in with this phone first, in the Android app.', 400)
    }
    DatabaseManager.getDatabase()
      .prepare('UPDATE ssi_users SET require_device_signin = ?, updated_at = ? WHERE tenant_id = ?')
      .run(on ? 1 : 0, new Date().toISOString(), walletTenantId)
    void auditService.logAction({
      tenantId: walletTenantId,
      actionType: 'credentis_guard_personal',
      resourceId: walletTenantId,
      details: { requireDeviceSignIn: on },
    })
    return on
  }

  /** Device Guard is enforced when an organisation asks for G2/G3 or the person switched it on. */
  public deviceGuardRequired(userId: string, walletTenantId: string): boolean {
    return this.requiredLevelForUser(userId) !== 'G1' || this.personalDeviceGuard(walletTenantId)
  }

  /** Same rule when only the wallet is known (card sign-in). */
  public deviceGuardRequiredForWallet(walletTenantId: string): boolean {
    const row = DatabaseManager.getDatabase()
      .prepare('SELECT id FROM ssi_users WHERE tenant_id = ? LIMIT 1')
      .get(walletTenantId) as { id: string } | undefined
    if (!row) return this.personalDeviceGuard(walletTenantId)
    return this.deviceGuardRequired(row.id, walletTenantId)
  }

  /**
   * Build the second-factor challenge after PIN. G2/G3 always step up; G1 steps up only when the
   * person turned on "Require my phone at every sign-in". An enrolled phone alone is optional.
   * Recovery mode enables OTP when policy allows.
   */
  public challengeAfterPin(input: {
    userId: string
    walletTenantId: string
    recovery?: boolean
  }): GuardChallengeSpec | null {
    const requiredLevel = this.requiredLevelForUser(input.userId)
    const enrolled = this.hasLoginDevice(input.walletTenantId)
    const recovery = input.recovery === true

    if (recovery) {
      // Lost-phone recovery is OTP-only here. If the org refuses OTP, dual-admin wipe is the path.
      if (!this.otpRecoveryAllowedForUser(input.userId)) {
        throw new StatusException(
          'This organisation does not allow a text or email code to recover access. Ask an owner or admin for Credentis Guard recovery help.',
          403,
        )
      }
      return {
        mode: 'recovery',
        requiredLevel: requiredLevel === 'G1' ? 'G2' : requiredLevel,
        requireDevice: false,
        requireCard: false,
        allowOtp: true,
      }
    }

    const level: GuardLevel =
      requiredLevel !== 'G1' ? requiredLevel : this.personalDeviceGuard(input.walletTenantId) ? 'G2' : 'G1'
    if (level === 'G1') return null

    const factors = factorsForLevel(level)
    // Enrolled device: OTP is not a silent bypass — only recovery mode allows it.
    // Card Guard (G3): OTP must not skip the card; first-device bootstrap OTP is G2-only.
    const allowOtp =
      !enrolled && !factors.requireCard && this.otpRecoveryAllowedForUser(input.userId)
    return {
      mode: 'step_up',
      requiredLevel: level,
      requireDevice: factors.requireDevice,
      requireCard: factors.requireCard,
      allowOtp,
    }
  }

  /**
   * After a login device is enrolled: revoke every other login key and bump session_version so
   * a lost phone cannot keep using an old session.
   */
  public sealLoginEnrollment(walletTenantId: string, keepDeviceKeyId: string): void {
    const db = DatabaseManager.getDatabase()
    const now = new Date().toISOString()
    db.transaction(() => {
      db.prepare(
        `UPDATE device_keys SET revoked_at = ?
          WHERE wallet_tenant_id = ? AND key_usage = 'login' AND id != ? AND revoked_at IS NULL`,
      ).run(now, walletTenantId, keepDeviceKeyId)
      db.prepare('DELETE FROM device_login_approvals WHERE device_key_id IN (SELECT id FROM device_keys WHERE wallet_tenant_id = ? AND revoked_at IS NOT NULL)').run(
        walletTenantId,
      )
      db.prepare('UPDATE ssi_users SET session_version = session_version + 1, updated_at = ? WHERE tenant_id = ?').run(
        now,
        walletTenantId,
      )
    })()
    void auditService.logAction({
      tenantId: walletTenantId,
      actionType: 'credentis_guard_enrol',
      resourceId: keepDeviceKeyId,
      details: { sealed: true },
    })
  }

  /** Wipe every login device and kill sessions (admin recovery or after dual-admin confirm). */
  public revokeAllLoginDevices(walletTenantId: string, reason: string): void {
    const db = DatabaseManager.getDatabase()
    const now = new Date().toISOString()
    db.transaction(() => {
      db.prepare(
        `UPDATE device_keys SET revoked_at = ? WHERE wallet_tenant_id = ? AND key_usage = 'login' AND revoked_at IS NULL`,
      ).run(now, walletTenantId)
      db.prepare('DELETE FROM device_login_approvals WHERE device_key_id IN (SELECT id FROM device_keys WHERE wallet_tenant_id = ?)').run(
        walletTenantId,
      )
      db.prepare('UPDATE ssi_users SET session_version = session_version + 1, updated_at = ? WHERE tenant_id = ?').run(
        now,
        walletTenantId,
      )
    })()
    void auditService.logAction({
      tenantId: walletTenantId,
      actionType: 'credentis_guard_revoke_devices',
      resourceId: walletTenantId,
      details: { reason },
    })
  }

  public assurance(input: {
    level: GuardLevel
    factors: GuardFactor[]
    deviceKeyId?: string
  }): GuardAssurance {
    return {
      level: input.level,
      factors: input.factors,
      ...(input.deviceKeyId
        ? { deviceKeyHash: createHash('sha256').update(input.deviceKeyId).digest('hex').slice(0, 32) }
        : {}),
    }
  }

  public startDualAdminRecovery(input: {
    orgTenantId: string
    targetUserId: string
    requestedBy: string
  }): { requestId: string; expiresAt: string } {
    const policy = this.getOrgPolicy(input.orgTenantId)
    if (!policy.dualAdminRecovery) {
      throw new StatusException('Dual-admin recovery is not switched on for Credentis Guard on this organisation.', 400)
    }
    this.assertOrgAdmin(input.orgTenantId, input.requestedBy)
    const membership = DatabaseManager.getDatabase()
      .prepare(
        `SELECT 1 AS ok FROM org_memberships WHERE user_id = ? AND org_tenant_id = ? AND status = 'active'`,
      )
      .get(input.targetUserId, input.orgTenantId)
    if (!membership) throw new StatusException('That person is not an active member of this organisation.', 404)

    const id = randomBytes(16).toString('hex')
    const expiresAt = new Date(Date.now() + RECOVERY_TTL_MS).toISOString()
    DatabaseManager.getDatabase()
      .prepare(
        `INSERT INTO guard_recovery_requests
          (id, user_id, org_tenant_id, requested_by, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(id, input.targetUserId, input.orgTenantId, input.requestedBy, new Date().toISOString(), expiresAt)
    void auditService.logAction({
      tenantId: input.orgTenantId,
      actionType: 'credentis_guard_recovery_request',
      resourceId: id,
      details: { targetUserId: input.targetUserId, requestedBy: input.requestedBy },
    })
    return { requestId: id, expiresAt }
  }

  public confirmDualAdminRecovery(input: {
    orgTenantId: string
    requestId: string
    confirmedBy: string
  }): { walletTenantId: string; userId: string } {
    const policy = this.getOrgPolicy(input.orgTenantId)
    if (!policy.dualAdminRecovery) {
      throw new StatusException('Dual-admin recovery is not switched on for this organisation.', 400)
    }
    this.assertOrgAdmin(input.orgTenantId, input.confirmedBy)
    const db = DatabaseManager.getDatabase()
    const row = db
      .prepare(`SELECT * FROM guard_recovery_requests WHERE id = ? AND org_tenant_id = ?`)
      .get(input.requestId, input.orgTenantId) as
      | {
          id: string
          user_id: string
          requested_by: string
          confirmed_by: string | null
          status: string
          expires_at: string
        }
      | undefined
    if (!row || row.status !== 'pending' || Date.parse(row.expires_at) <= Date.now()) {
      throw new StatusException('That recovery request is unavailable or has expired.', 404)
    }
    if (row.requested_by === input.confirmedBy) {
      throw new StatusException('A second owner or admin must confirm. The person who started it cannot confirm it.', 403)
    }
    const now = new Date().toISOString()
    const claimed = db
      .prepare(
        `UPDATE guard_recovery_requests
            SET status = 'confirmed', confirmed_by = ?, confirmed_at = ?
          WHERE id = ? AND status = 'pending'`,
      )
      .run(input.confirmedBy, now, input.requestId)
    if (claimed.changes !== 1) throw new StatusException('That recovery request was already handled.', 409)

    const user = db.prepare('SELECT tenant_id FROM ssi_users WHERE id = ?').get(row.user_id) as
      | { tenant_id: string }
      | undefined
    if (!user) throw new StatusException('That account is unavailable.', 404)
    this.revokeAllLoginDevices(user.tenant_id, 'dual_admin_recovery')
    db.prepare(`UPDATE guard_recovery_requests SET status = 'used', used_at = ? WHERE id = ?`).run(now, input.requestId)
    void auditService.logAction({
      tenantId: input.orgTenantId,
      actionType: 'credentis_guard_recovery_confirm',
      resourceId: input.requestId,
      details: { confirmedBy: input.confirmedBy, targetUserId: row.user_id },
    })
    return { walletTenantId: user.tenant_id, userId: row.user_id }
  }

  private assertOrgAdmin(orgTenantId: string, userId: string): void {
    const row = DatabaseManager.getDatabase()
      .prepare(
        `SELECT role FROM org_memberships WHERE user_id = ? AND org_tenant_id = ? AND status = 'active'`,
      )
      .get(userId, orgTenantId) as { role?: string } | undefined
    const role = String(row?.role || '').toLowerCase()
    if (role !== 'owner' && role !== 'admin') {
      throw new StatusException('Only an owner or admin can manage Credentis Guard recovery.', 403)
    }
  }
}

export const credentisGuardService = new CredentisGuardService()
