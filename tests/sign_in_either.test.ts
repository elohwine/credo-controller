/**
 * One account signs in with its phone or its email, and with its PIN or its password.
 * The same secret works with either contact. A second account that only has the email
 * still opens the team account, using the password that account already has.
 */
import 'reflect-metadata'
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals'
import { Agent } from '@credo-ts/core'
import jwt from 'jsonwebtoken'
import { container } from 'tsyringe'

import { upsertContact } from '../src/persistence/ContactRepository'
import { DatabaseManager } from '../src/persistence/DatabaseManager'
import { SSIAuthService } from '../src/services/SSIAuthService'
import { contactHash } from '../src/services/ssi/contactHash'
import { hashPin } from '../src/services/ssi/pinHash'

import { addMember, initTestDatabases, seedOrganization, type TestDatabases } from './utils/orgReadinessFixture'

let databases: TestDatabases

beforeAll(() => {
  databases = initTestDatabases('credo-sign-in-either-')
  process.env.JWT_SECRET = 'test-secret'
  container.register(Agent, { useValue: {} as any })
})

afterAll(() => {
  databases.cleanup()
})

const auth = () => new SSIAuthService({} as any)

function account(params: {
  phone?: string
  email?: string
  secret: string
  onTeam?: boolean
  contactEmail?: string
  contactPhone?: string
}) {
  const org = seedOrganization({ name: 'SGK Construction' })
  const userId = `user-${Math.random().toString(36).slice(2)}`
  if (params.onTeam !== false) {
    addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, userId, role: 'admin' })
  } else {
    const now = new Date().toISOString()
    DatabaseManager.getDatabase()
      .prepare(`INSERT INTO ssi_users (id, tenant_id, did, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
      .run(userId, `wallet-${userId}`, `did:key:${userId}`, now, now)
  }
  DatabaseManager.getDatabase()
    .prepare(
      `UPDATE ssi_users SET phone_hash = ?, email_hash = ?, pin_hash = ?, secret_kind = ? WHERE id = ?`,
    )
    .run(
      params.phone ? contactHash(params.phone) : null,
      params.email ? contactHash(params.email) : null,
      hashPin(params.secret),
      /^\d+$/.test(params.secret) ? 'pin' : 'password',
      userId,
    )
  if (params.contactPhone || params.contactEmail) {
    upsertContact({
      id: `${org.orgTenantId}:member:${userId}`,
      orgTenantId: org.orgTenantId,
      contactScope: 'internal',
      name: 'Tsitsi',
      phone: params.contactPhone,
      email: params.contactEmail,
      walletTenantId: `wallet-${userId}`,
    })
  }
  return { org, userId, tenantId: `wallet-${userId}` }
}

async function signedIn(body: { phone?: string; email?: string; pin: string }) {
  const result = await auth().loginWithPin(body)
  const claims = jwt.verify(result.token!, 'test-secret') as { id: string; tenantId: string }
  return { ...result, id: claims.id }
}

describe('phone or email, PIN or password', () => {
  test('a password works with the phone and with the email', async () => {
    const member = account({
      phone: '263771110001',
      secret: 'sgkpass1',
      contactPhone: '263771110001',
      contactEmail: 'tsitsi.password@example.com',
    })
    const byEmail = await signedIn({ email: 'Tsitsi.Password@example.com', pin: 'sgkpass1' })
    expect(byEmail.id).toBe(member.userId)
    expect(byEmail.tenantId).toBe(member.tenantId)
    const byPhone = await signedIn({ phone: '0771110001', pin: 'sgkpass1' })
    expect(byPhone.id).toBe(member.userId)
    await expect(signedIn({ email: 'tsitsi.password@example.com', pin: '2468' })).rejects.toThrow('Invalid credentials')
    await expect(signedIn({ phone: '0771110001', pin: '2468' })).rejects.toThrow('Invalid credentials')
  })

  test('a PIN works with the email and with the phone', async () => {
    const member = account({
      phone: '263771110002',
      email: 'pin.person@example.com',
      secret: '2468',
    })
    expect((await signedIn({ email: 'pin.person@example.com', pin: '2468' })).id).toBe(member.userId)
    expect((await signedIn({ phone: '0771110002', pin: '2468' })).id).toBe(member.userId)
    await expect(signedIn({ email: 'pin.person@example.com', pin: 'sgkpass1' })).rejects.toThrow('Invalid credentials')
    await expect(signedIn({ phone: '263771110002', pin: 'sgkpass1' })).rejects.toThrow('Invalid credentials')
  })

  test('an email and password on a second account still opens the team', async () => {
    const org = seedOrganization({ name: 'SGK Construction' })
    const memberId = `user-${Math.random().toString(36).slice(2)}`
    addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, userId: memberId, role: 'admin' })
    const emailId = `user-${Math.random().toString(36).slice(2)}`
    const now = new Date().toISOString()
    const db = DatabaseManager.getDatabase()
    db.prepare(`INSERT INTO ssi_users (id, tenant_id, did, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`).run(
      emailId,
      `wallet-${emailId}`,
      `did:key:${emailId}`,
      now,
      now,
    )
    db.prepare(`UPDATE ssi_users SET phone_hash = ?, pin_hash = ?, secret_kind = 'pin' WHERE id = ?`).run(
      contactHash('263771110003'),
      hashPin('2468'),
      memberId,
    )
    db.prepare(`UPDATE ssi_users SET email_hash = ?, pin_hash = ?, secret_kind = 'password' WHERE id = ?`).run(
      contactHash('split.person@example.com'),
      hashPin('mailbox9'),
      emailId,
    )
    upsertContact({
      id: `${org.orgTenantId}:member:${memberId}`,
      orgTenantId: org.orgTenantId,
      contactScope: 'internal',
      name: 'Split Person',
      phone: '263771110003',
      email: 'split.person@example.com',
      walletTenantId: `wallet-${memberId}`,
    })

    const byEmail = await signedIn({ email: 'split.person@example.com', pin: 'mailbox9' })
    expect(byEmail.id).toBe(memberId)
    expect(byEmail.tenantId).toBe(`wallet-${memberId}`)
    const byPhone = await signedIn({ phone: '0771110003', pin: '2468' })
    expect(byPhone.id).toBe(memberId)
    await expect(signedIn({ email: 'split.person@example.com', pin: '2468' })).rejects.toThrow('Invalid credentials')
    await expect(signedIn({ phone: '0771110003', pin: 'mailbox9' })).rejects.toThrow('Invalid credentials')
    const emailStillOwnsPassword = db
      .prepare('SELECT email_hash FROM ssi_users WHERE id = ?')
      .get(emailId) as { email_hash: string }
    expect(emailStillOwnsPassword.email_hash).toBe(contactHash('split.person@example.com'))
  })
})
