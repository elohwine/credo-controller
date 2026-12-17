import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { assertGuardReenrolNotPending } from '../PersonalSessionPolicy'

describe('assertGuardReenrolNotPending', () => {
  let db: Database.Database
  let restore: { mockRestore: () => void }

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(`
      CREATE TABLE device_keys (
        id TEXT PRIMARY KEY, wallet_tenant_id TEXT, key_usage TEXT, revoked_at TEXT, verified_at TEXT
      );
    `)
    restore = jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db)
  })

  afterEach(() => {
    restore.mockRestore()
    db.close()
  })

  it('blocks non-security routes until a login device is enrolled again', () => {
    const claims = { guardReenrol: true, tenantId: 'w1', id: 'u1' }
    expect(() => assertGuardReenrolNotPending(claims, '/api/workflows/runs')).toThrow(/Device Guard/i)
    expect(() => assertGuardReenrolNotPending(claims, '/api/wallet/device-keys')).not.toThrow()
    expect(() => assertGuardReenrolNotPending(claims, '/api/wallet/auth/device-enrollment')).not.toThrow()

    db.prepare(
      `INSERT INTO device_keys (id, wallet_tenant_id, key_usage, revoked_at, verified_at)
       VALUES ('k1', 'w1', 'login', NULL, '2026-01-01')`,
    ).run()
    expect(() => assertGuardReenrolNotPending(claims, '/api/workflows/runs')).not.toThrow()
  })

  it('ignores sessions without the recovery claim', () => {
    expect(() => assertGuardReenrolNotPending({ tenantId: 'w1' }, '/api/workflows/runs')).not.toThrow()
  })
})
