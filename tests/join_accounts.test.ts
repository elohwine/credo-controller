/**
 * One person opened two accounts, one with a phone (on the team) and one with an email (on none).
 * Adding the phone to the email account joins them: a code to the phone and the PIN of the other
 * account prove both are theirs. The team account is kept, the other cannot sign in.
 */
import 'reflect-metadata'
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals'
import { Agent } from '@credo-ts/core'
import { container } from 'tsyringe'

import { DatabaseManager } from '../src/persistence/DatabaseManager'
import { notificationService } from '../src/services/NotificationService'
import { OrganizationService } from '../src/services/OrganizationService'
import { assertPersonalSessionActive } from '../src/services/PersonalSessionPolicy'
import { SSIAuthService } from '../src/services/SSIAuthService'
import { contactHash } from '../src/services/ssi/contactHash'
import { hashPin } from '../src/services/ssi/pinHash'

import { addMember, initTestDatabases, seedOrganization, type TestDatabases } from './utils/orgReadinessFixture'

let databases: TestDatabases

beforeAll(() => {
  databases = initTestDatabases('credo-join-accounts-')
  process.env.JWT_SECRET = 'test-secret'
  container.register(Agent, { useValue: {} as any })
})

afterAll(() => {
  databases.cleanup()
})

function twoAccounts(tag: string) {
  const db = DatabaseManager.getDatabase()
  const org = seedOrganization({ name: `SGK Construction ${tag}` })
  const teamId = `team-${tag}`
  addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, userId: teamId, role: 'admin' })
  const phone = `26377${tag.padStart(7, '0')}`
  db.prepare('UPDATE ssi_users SET phone_hash = ?, pin_hash = ?, secret_kind = ? WHERE id = ?').run(
    contactHash(phone),
    hashPin('2468'),
    'pin',
    teamId,
  )
  const emailId = `email-${tag}`
  const now = new Date().toISOString()
  db.prepare('INSERT INTO ssi_users (id, tenant_id, did, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(
    emailId,
    `wallet-${emailId}`,
    `did:key:${emailId}`,
    now,
    now,
  )
  db.prepare('UPDATE ssi_users SET email_hash = ?, pin_hash = ?, secret_kind = ? WHERE id = ?').run(
    contactHash(`${tag}@example.com`),
    hashPin('mailbox9'),
    'password',
    emailId,
  )
  return { org, teamId, emailId, phone, email: `${tag}@example.com` }
}

async function codeSentTo(auth: SSIAuthService, userId: string, kind: 'phone' | 'email', value: string) {
  const sendSms = jest.spyOn(notificationService, 'sendSms').mockResolvedValue({ success: true } as any)
  const started = await auth.startContactChange(userId, kind, value)
  const code = String(sendSms.mock.calls.at(-1)?.[1]).match(/\b\d{6}\b/)?.[0]
  sendSms.mockRestore()
  return { started, code: code! }
}

describe('joining two accounts of one person', () => {
  test('the phone of the team account is added to the email account: the team account is kept', async () => {
    const { teamId, emailId, phone, org } = twoAccounts('1')
    const auth = new SSIAuthService({} as any)
    jest.spyOn(container.resolve(OrganizationService), 'accountsJoined').mockResolvedValue(undefined)

    const { started, code } = await codeSentTo(auth, emailId, 'phone', phone)
    expect(started.joins).toEqual({ needsSecret: true })

    await expect(auth.finishContactChange(emailId, started.changeId, code, 'mailbox9')).rejects.toThrow(
      'Enter the PIN or password you use with that number.',
    )
    await expect(auth.finishContactChange(emailId, started.changeId, code, 'mailbox9', '9999')).rejects.toThrow(
      'The PIN or password for that number is not right.',
    )
    const result = await auth.finishContactChange(emailId, started.changeId, code, 'mailbox9', '2468')
    expect(result).toEqual({ kind: 'phone', joined: true, signInAgain: true })

    const db = DatabaseManager.getDatabase()
    const kept = db.prepare('SELECT phone_hash, email_hash, merged_into FROM ssi_users WHERE id = ?').get(teamId) as any
    expect(kept.merged_into).toBeNull()
    expect(kept.phone_hash).toBe(contactHash(phone))
    expect(kept.email_hash).toBe(contactHash('1@example.com'))
    const dropped = db.prepare('SELECT phone_hash, email_hash, merged_into FROM ssi_users WHERE id = ?').get(emailId) as any
    expect(dropped).toEqual({ phone_hash: null, email_hash: null, merged_into: teamId })
    expect(
      db.prepare(`SELECT role, status FROM org_memberships WHERE user_id = ? AND org_tenant_id = ?`).get(teamId, org.orgTenantId),
    ).toEqual({ role: 'admin', status: 'active' })

    // The phone and the email both open the kept account, and the joined-away account cannot sign in.
    await expect(auth.loginWithPin({ phone, pin: '2468' })).resolves.toMatchObject({ tenantId: `wallet-${teamId}` })
    await expect(auth.loginWithPin({ email: '1@example.com', pin: '2468' })).resolves.toMatchObject({
      tenantId: `wallet-${teamId}`,
    })
    expect(() => assertPersonalSessionActive({ id: emailId, sessionVersion: 0 } as any)).toThrow('joined')
  })

  test('a team account that holds the current session keeps it', async () => {
    const { teamId, emailId, email } = twoAccounts('2')
    const auth = new SSIAuthService({} as any)
    jest.spyOn(container.resolve(OrganizationService), 'accountsJoined').mockResolvedValue(undefined)

    // Signed in as the team account, adding the email that already opens the other account.
    const sendEmail = jest.spyOn(notificationService, 'sendEmail').mockResolvedValue({ success: true } as any)
    const started = await auth.startContactChange(teamId, 'email', email)
    const code = String((sendEmail.mock.calls.at(-1)?.[0] as any)?.text).match(/\b\d{6}\b/)?.[0]!
    sendEmail.mockRestore()
    expect(started.joins).toEqual({ needsSecret: true })

    const result = await auth.finishContactChange(teamId, started.changeId, code, '2468', 'mailbox9')
    expect(result).toEqual({ kind: 'email', joined: true, signInAgain: false })
    const db = DatabaseManager.getDatabase()
    expect(db.prepare('SELECT merged_into FROM ssi_users WHERE id = ?').get(emailId)).toEqual({ merged_into: teamId })
    expect(db.prepare('SELECT email_hash FROM ssi_users WHERE id = ?').get(teamId)).toEqual({ email_hash: contactHash(email) })
  })

  test('a phone nobody uses is added the usual way, with no joining', async () => {
    const { teamId } = twoAccounts('3')
    const auth = new SSIAuthService({} as any)
    const { started, code } = await codeSentTo(auth, teamId, 'phone', '263779990001')
    expect(started.joins).toBeUndefined()
    await expect(auth.finishContactChange(teamId, started.changeId, code, '2468')).resolves.toEqual({ kind: 'phone' })
  })
})
