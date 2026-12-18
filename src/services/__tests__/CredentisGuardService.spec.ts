import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { credentisGuardService } from '../CredentisGuardService'

describe('CredentisGuardService', () => {
  let db: Database.Database
  let restore: { mockRestore: () => void }

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(`
      CREATE TABLE org_guard_policies (
        org_tenant_id TEXT PRIMARY KEY, min_level TEXT, allow_otp_recovery INTEGER, dual_admin_recovery INTEGER, updated_at TEXT
      );
      CREATE TABLE org_memberships (user_id TEXT, org_tenant_id TEXT, status TEXT, role TEXT);
      CREATE TABLE device_keys (
        id TEXT PRIMARY KEY, wallet_tenant_id TEXT, key_usage TEXT, revoked_at TEXT, verified_at TEXT
      );
      CREATE TABLE device_login_approvals (device_key_id TEXT);
      CREATE TABLE ssi_users (
        id TEXT PRIMARY KEY, tenant_id TEXT, session_version INTEGER DEFAULT 0, updated_at TEXT,
        require_device_signin INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE guard_recovery_requests (
        id TEXT PRIMARY KEY, user_id TEXT, org_tenant_id TEXT, requested_by TEXT, confirmed_by TEXT,
        status TEXT, created_at TEXT, confirmed_at TEXT, used_at TEXT, expires_at TEXT
      );
      CREATE TABLE audit_logs (
        id TEXT, tenant_id TEXT, actor_did TEXT, action_type TEXT, resource_id TEXT, details TEXT, ip_address TEXT, user_agent TEXT
      );
    `)
    db.prepare(`INSERT INTO ssi_users (id, tenant_id, session_version) VALUES ('u1', 'w1', 0)`).run()
    db.prepare(
      `INSERT INTO org_memberships (user_id, org_tenant_id, status, role) VALUES ('u1', 'org-a', 'active', 'member')`,
    ).run()
    db.prepare(
      `INSERT INTO org_memberships (user_id, org_tenant_id, status, role) VALUES ('admin1', 'org-a', 'active', 'owner')`,
    ).run()
    db.prepare(
      `INSERT INTO org_memberships (user_id, org_tenant_id, status, role) VALUES ('admin2', 'org-a', 'active', 'admin')`,
    ).run()
    restore = jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db)
  })

  afterEach(() => {
    restore.mockRestore()
    db.close()
  })

  it('defaults to G1 and raises required level from org policy', () => {
    expect(credentisGuardService.requiredLevelForUser('u1')).toBe('G1')
    credentisGuardService.setOrgPolicy('org-a', { minLevel: 'G3', allowOtpRecovery: false })
    expect(credentisGuardService.requiredLevelForUser('u1')).toBe('G3')
    expect(credentisGuardService.otpRecoveryAllowedForUser('u1')).toBe(false)
  })

  it('requires device step-up for G2 and seals enrollment by revoking other login keys', () => {
    credentisGuardService.setOrgPolicy('org-a', { minLevel: 'G2' })
    const challenge = credentisGuardService.challengeAfterPin({
      userId: 'u1',
      walletTenantId: 'w1',
    })
    expect(challenge).toMatchObject({
      mode: 'step_up',
      requiredLevel: 'G2',
      requireDevice: true,
      requireCard: false,
    })

    db.prepare(
      `INSERT INTO device_keys (id, wallet_tenant_id, key_usage, revoked_at, verified_at)
       VALUES ('old', 'w1', 'login', NULL, '2026-01-01'), ('new', 'w1', 'login', NULL, '2026-01-02')`,
    ).run()
    credentisGuardService.sealLoginEnrollment('w1', 'new')
    const keys = db.prepare(`SELECT id, revoked_at IS NOT NULL AS revoked FROM device_keys ORDER BY id`).all() as Array<{
      id: string
      revoked: number
    }>
    expect(keys).toEqual([
      { id: 'new', revoked: 0 },
      { id: 'old', revoked: 1 },
    ])
    expect(db.prepare(`SELECT session_version FROM ssi_users WHERE id = 'u1'`).get()).toEqual({ session_version: 1 })
  })

  it('requires card for G3 and refuses OTP bootstrap that would skip Card Guard', () => {
    credentisGuardService.setOrgPolicy('org-a', { minLevel: 'G3', allowOtpRecovery: true })
    expect(
      credentisGuardService.challengeAfterPin({
        userId: 'u1',
        walletTenantId: 'w1',
      }),
    ).toMatchObject({
      mode: 'step_up',
      requiredLevel: 'G3',
      requireDevice: true,
      requireCard: true,
      allowOtp: false,
    })
    expect(
      credentisGuardService.challengeAfterPin({
        userId: 'u1',
        walletTenantId: 'w1',
        recovery: true,
      }),
    ).toMatchObject({
      mode: 'recovery',
      requireDevice: false,
      requireCard: false,
      allowOtp: true,
    })
  })

  it('refuses lost-phone recovery when OTP is switched off (dual-admin path instead)', () => {
    credentisGuardService.setOrgPolicy('org-a', { allowOtpRecovery: false, minLevel: 'G2' })
    expect(() =>
      credentisGuardService.challengeAfterPin({
        userId: 'u1',
        walletTenantId: 'w1',
        recovery: true,
      }),
    ).toThrow(/Credentis Guard recovery help/i)
  })

  it('at G1 an enrolled phone is optional until the person turns on Require my phone', () => {
    db.prepare(
      `INSERT INTO device_keys (id, wallet_tenant_id, key_usage, revoked_at, verified_at)
       VALUES ('phone', 'w1', 'login', NULL, '2026-01-01')`,
    ).run()
    expect(credentisGuardService.challengeAfterPin({ userId: 'u1', walletTenantId: 'w1' })).toBeNull()
    expect(credentisGuardService.deviceGuardRequiredForWallet('w1')).toBe(false)

    credentisGuardService.setPersonalDeviceGuard('w1', true)
    expect(credentisGuardService.challengeAfterPin({ userId: 'u1', walletTenantId: 'w1' })).toMatchObject({
      mode: 'step_up',
      requiredLevel: 'G2',
      requireDevice: true,
      allowOtp: false,
    })
    expect(credentisGuardService.deviceGuardRequiredForWallet('w1')).toBe(true)

    db.prepare(`UPDATE device_keys SET revoked_at = '2026-02-01'`).run()
    expect(credentisGuardService.personalDeviceGuard('w1')).toBe(false)
    expect(credentisGuardService.challengeAfterPin({ userId: 'u1', walletTenantId: 'w1' })).toBeNull()
  })

  it('refuses the personal switch without a phone that signs in', () => {
    expect(() => credentisGuardService.setPersonalDeviceGuard('w1', true)).toThrow(/Sign in with this phone/)
    expect(credentisGuardService.setPersonalDeviceGuard('w1', false)).toBe(false)
  })

  it('dual-admin recovery needs two different admins then wipes devices', () => {
    credentisGuardService.setOrgPolicy('org-a', { dualAdminRecovery: true, minLevel: 'G3' })
    db.prepare(
      `INSERT INTO device_keys (id, wallet_tenant_id, key_usage, revoked_at, verified_at)
       VALUES ('phone', 'w1', 'login', NULL, '2026-01-01')`,
    ).run()
    const started = credentisGuardService.startDualAdminRecovery({
      orgTenantId: 'org-a',
      targetUserId: 'u1',
      requestedBy: 'admin1',
    })
    expect(() =>
      credentisGuardService.confirmDualAdminRecovery({
        orgTenantId: 'org-a',
        requestId: started.requestId,
        confirmedBy: 'admin1',
      }),
    ).toThrow(/second owner or admin/i)
    const done = credentisGuardService.confirmDualAdminRecovery({
      orgTenantId: 'org-a',
      requestId: started.requestId,
      confirmedBy: 'admin2',
    })
    expect(done.userId).toBe('u1')
    expect(db.prepare(`SELECT revoked_at IS NOT NULL AS revoked FROM device_keys WHERE id = 'phone'`).get()).toEqual({
      revoked: 1,
    })
  })
})
