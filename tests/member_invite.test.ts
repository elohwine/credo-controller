/**
 * Invite links: the organisation never picks the person's PIN. The person opens the link sent to
 * their own phone, confirms their name and chooses a PIN.
 */
import 'reflect-metadata'
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals'
import { Agent } from '@credo-ts/core'
import { createHash } from 'crypto'
import { container } from 'tsyringe'

import { EDITION_STAFF_CARD_SIGNS_IN, setEditionStaffCardSignsIn } from '../src/config/productEdition'
import { getContactById, upsertContact } from '../src/persistence/ContactRepository'
import { DatabaseManager } from '../src/persistence/DatabaseManager'
import { memberInviteLink, memberInviteService } from '../src/services/MemberInviteService'
import { notificationService } from '../src/services/NotificationService'
import { OrganizationService } from '../src/services/OrganizationService'
import { assertPinChangeNotPending } from '../src/services/PersonalSessionPolicy'
import { InviteRequiredError, SSIAuthService } from '../src/services/SSIAuthService'

import { addMember, initTestDatabases, seedOrganization, type TestDatabases } from './utils/orgReadinessFixture'

let databases: TestDatabases
const env = { ...process.env }

beforeAll(() => {
  databases = initTestDatabases('credo-member-invite-')
  process.env.JWT_SECRET = 'test-secret'
  process.env.WALLET_PUBLIC_URL = 'https://wallet.example'
  container.register(Agent, { useValue: {} as any })
})

afterAll(() => {
  process.env = env
  databases.cleanup()
})

const PHONE = '263771234567'

function invitedPerson(name = 'Rudo Moyo') {
  const org = seedOrganization({ setup: 'new' })
  const userId = `user-${Math.random().toString(36).slice(2)}`
  addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, userId, role: 'field_worker' })
  const phoneHash = createHash('sha256').update(PHONE).digest('hex')
  DatabaseManager.getDatabase()
    .prepare('UPDATE ssi_users SET phone_hash = ?, pin_hash = NULL WHERE id = ?')
    .run(`${phoneHash}`, userId)
  // Only one test user may own the phone at a time.
  DatabaseManager.getDatabase()
    .prepare('UPDATE ssi_users SET phone_hash = NULL WHERE phone_hash = ? AND id != ?')
    .run(phoneHash, userId)
  upsertContact({
    id: `${org.orgTenantId}:member:${userId}`,
    orgTenantId: org.orgTenantId,
    contactScope: 'internal',
    name: 'Team member',
    phone: PHONE,
    walletTenantId: `wallet-${userId}`,
  })
  const inviteId = memberInviteService.create({
    userId,
    orgTenantId: org.orgTenantId,
    invitedBy: 'owner',
    proposedName: name,
  })
  return { org, userId, inviteId }
}

describe('member invite links', () => {
  test('each send replaces the code; used and replaced links stop working', () => {
    const { inviteId } = invitedPerson()
    const first = memberInviteService.issueCode(inviteId)!
    const second = memberInviteService.issueCode(inviteId)!
    expect(memberInviteService.findOpenByCode(first)).toBeUndefined()
    expect(memberInviteService.findOpenByCode(second)?.id).toBe(inviteId)
  })

  test('a newer invite for the same person retires the older one', () => {
    const { org, userId, inviteId } = invitedPerson()
    const code = memberInviteService.issueCode(inviteId)!
    memberInviteService.create({ userId, orgTenantId: org.orgTenantId, invitedBy: 'owner' })
    expect(memberInviteService.findOpenByCode(code)).toBeUndefined()
    expect(memberInviteService.issueCode(inviteId)).toBeUndefined()
  })

  test('an invited account cannot be claimed by guessing the first PIN', async () => {
    invitedPerson()
    const auth = new SSIAuthService({} as any)
    await expect(auth.loginWithPin({ phone: '0771234567', pin: '1234' })).rejects.toBeInstanceOf(InviteRequiredError)
  })

  test('on the multi-organisation edition, joining sends an identity card when they have none, even under the same name', async () => {
    setEditionStaffCardSignsIn(false)
    try {
      const { userId, inviteId } = invitedPerson('Rudo Moyo')
      const code = memberInviteService.issueCode(inviteId)!
      const auth = new SSIAuthService({} as any)
      jest.spyOn(auth, 'reissuePlatformIdentityOffer').mockResolvedValue(undefined)
      DatabaseManager.getDatabase().prepare('UPDATE ssi_users SET phone_hash = NULL WHERE id != ?').run(userId)
      await auth.acceptInvite({ code, name: 'Rudo Moyo', phone: PHONE, pin: '2468' })
      expect(auth.reissuePlatformIdentityOffer).toHaveBeenCalledWith(`wallet-${userId}`, 'Rudo Moyo', PHONE)
    } finally {
      setEditionStaffCardSignsIn(EDITION_STAFF_CARD_SIGNS_IN)
    }
  })

  test('where the staff card signs people in, joining sends no identity card', async () => {
    setEditionStaffCardSignsIn(true)
    try {
      const { userId, inviteId } = invitedPerson('Rudo')
      const code = memberInviteService.issueCode(inviteId)!
      const auth = new SSIAuthService({} as any)
      jest.spyOn(auth, 'reissuePlatformIdentityOffer').mockResolvedValue(undefined)
      DatabaseManager.getDatabase().prepare('UPDATE ssi_users SET phone_hash = NULL WHERE id != ?').run(userId)
      await auth.acceptInvite({ code, name: 'Rudo Moyo', phone: PHONE, pin: '2468' })
      expect(auth.reissuePlatformIdentityOffer).not.toHaveBeenCalled()
    } finally {
      setEditionStaffCardSignsIn(EDITION_STAFF_CARD_SIGNS_IN)
    }
  })

  test('the person confirms their name and chooses their PIN through the link', async () => {
    setEditionStaffCardSignsIn(false)
    const { org, userId, inviteId } = invitedPerson('Rudo')
    const code = memberInviteService.issueCode(inviteId)!
    const auth = new SSIAuthService({} as any)
    jest.spyOn(auth, 'reissuePlatformIdentityOffer').mockResolvedValue(undefined)

    expect(auth.describeInvite(code)).toMatchObject({
      role: 'field_worker',
      proposedName: 'Rudo',
      phoneHint: '•••• 4567',
    })
    await expect(auth.acceptInvite({ code, name: 'Rudo Moyo', phone: '0779999999', pin: '2580' })).rejects.toThrow(
      'not the phone number',
    )
    await expect(auth.acceptInvite({ code, name: 'Rudo Moyo', phone: PHONE, pin: '1234' })).rejects.toThrow('too easy')
    await expect(auth.acceptInvite({ code, name: 'Team member', phone: PHONE, pin: '1234' })).rejects.toThrow(
      'Enter your name',
    )

    const accepted = await auth.acceptInvite({ code, name: 'Rudo Moyo', phone: '0771234567', pin: '2468' })
    expect(accepted.token).toBeTruthy()
    expect(auth.reissuePlatformIdentityOffer).toHaveBeenCalledWith(`wallet-${userId}`, 'Rudo Moyo', PHONE)
    expect(getContactById(`${org.orgTenantId}:member:${userId}`, org.orgTenantId)?.name).toBe('Rudo Moyo')

    await expect(auth.acceptInvite({ code, name: 'Rudo Moyo', phone: PHONE, pin: '1111' })).rejects.toThrow('expired')
    await expect(auth.loginWithPin({ phone: PHONE, pin: '2468' })).resolves.toHaveProperty('token')
    await expect(auth.loginWithPin({ phone: PHONE, pin: '1111' })).rejects.toThrow('Invalid credentials')
    setEditionStaffCardSignsIn(EDITION_STAFF_CARD_SIGNS_IN)
  })

  test('a person who asks for WhatsApp alerts on joining gets every alert from that org', async () => {
    const { org, userId, inviteId } = invitedPerson()
    const code = memberInviteService.issueCode(inviteId)!
    const auth = new SSIAuthService({} as any)
    await auth.acceptInvite({ code, name: 'Rudo Moyo', phone: '0771234567', pin: '1357', whatsappAlerts: true })
    for (const eventType of ['task', 'vc_offer', 'proof_request', 'payment_link', 'remittance']) {
      expect(notificationService.consentedRecipient(org.orgTenantId, eventType, { userId })).toEqual({
        userId,
        phone: PHONE,
      })
    }
  })

  test('without the alerts tick, joining turns on nothing beyond the invite', async () => {
    const { org, userId, inviteId } = invitedPerson()
    const code = memberInviteService.issueCode(inviteId)!
    const auth = new SSIAuthService({} as any)
    await auth.acceptInvite({ code, name: 'Rudo Moyo', phone: PHONE, pin: '1357' })
    const rows = DatabaseManager.getDatabase()
      .prepare('SELECT event_type FROM notification_preferences WHERE tenant_id = ? AND user_id = ? AND enabled = 1')
      .all(org.orgTenantId, userId) as Array<{ event_type: string }>
    expect(rows.map((r) => r.event_type).filter((e) => e !== 'invite')).toEqual([])
  })

  test('an invite link keeps a path on the wallet address', () => {
    process.env.WALLET_PUBLIC_URL = 'http://localhost:3006/app'
    expect(memberInviteLink('abc')).toBe('http://localhost:3006/app/login/join?code=abc')
    process.env.WALLET_PUBLIC_URL = 'https://wallet.example'
    expect(memberInviteLink('abc')).toBe('https://wallet.example/login/join?code=abc')
  })

  test('a text fallback is not spent when no text message can be sent', async () => {
    const { inviteId } = invitedPerson()
    delete process.env.SMS_API_KEY
    delete process.env.AT_API_KEY
    delete process.env.SMS_GATEWAY_URL
    const sms = jest.spyOn(notificationService, 'sendSms')
    await expect(notificationService.sendInviteFallbackSms(inviteId, PHONE)).resolves.toBe(false)
    expect(sms).not.toHaveBeenCalled()
    expect(memberInviteService.get(inviteId)?.fallback_sent_at).toBeNull()
    expect(memberInviteService.issueCode(inviteId)).toBeTruthy()
    sms.mockRestore()
  })

  test('an invite WhatsApp cannot carry falls back to one text message with a fresh link', async () => {
    const { inviteId } = invitedPerson()
    process.env.WALLET_PUBLIC_URL = 'https://wallet.example'
    process.env.SMS_API_KEY = 'test-key'
    const sms = jest.spyOn(notificationService, 'sendSms').mockResolvedValue({ success: true })
    await expect(notificationService.sendInviteFallbackSms(inviteId, PHONE)).resolves.toBe(true)
    await expect(notificationService.sendInviteFallbackSms(inviteId, PHONE)).resolves.toBe(false)
    expect(sms).toHaveBeenCalledTimes(1)
    const text = String(sms.mock.calls[0][1])
    const code = new URL(text.match(/https:\/\/\S+/)![0]).searchParams.get('code')!
    expect(text).toContain('https://wallet.example/login/join?code=')
    expect(memberInviteService.findOpenByCode(code)?.id).toBe(inviteId)
    sms.mockRestore()
  })

  test('a temporary PIN from the organisation opens only the change-PIN screen until replaced', async () => {
    const { userId, inviteId } = invitedPerson()
    const code = memberInviteService.issueCode(inviteId)!
    const auth = new SSIAuthService({} as any)
    expect(() => auth.setTemporaryPin(userId, '0000')).toThrow('too easy')
    auth.setTemporaryPin(userId, '4826')
    expect(memberInviteService.findOpenByCode(code)).toBeUndefined()

    // Earlier tests leave the same phone on accepted accounts in its keyed form.
    DatabaseManager.getDatabase().prepare('UPDATE ssi_users SET phone_hash = NULL WHERE id != ?').run(userId)
    const first = await auth.loginWithPin({ phone: PHONE, pin: '4826' })
    expect(first.mustChangePin).toBe(true)
    expect(auth.securityStatus(userId)).toMatchObject({ mustChangePin: true, hasPin: true })
    const claims = { id: userId }
    expect(() => assertPinChangeNotPending(claims, '/api/organizations/x/members')).toThrow('Choose your own PIN')
    expect(() => assertPinChangeNotPending(claims, '/api/wallet/auth/pin/change')).not.toThrow()

    await expect(auth.changePin(userId, '9999', '7391')).rejects.toThrow('current PIN')
    await expect(auth.changePin(userId, '4826', '4826')).rejects.toThrow('different')
    await expect(auth.changePin(userId, '4826', '7391')).resolves.toHaveProperty('token')
    expect(() => assertPinChangeNotPending(claims, '/api/organizations/x/members')).not.toThrow()
    await expect(auth.loginWithPin({ phone: PHONE, pin: '7391' })).resolves.toMatchObject({ mustChangePin: false })
    // The organisation can never overwrite a PIN the person chose.
    expect(() => auth.setTemporaryPin(userId, '5172')).toThrow('already chosen')
  })

  test('someone left with an organisation-set temporary PIN can still be sent a link and choose their own', async () => {
    const { org, userId } = invitedPerson('Clive')
    const auth = new SSIAuthService({} as any)
    jest.spyOn(auth, 'reissuePlatformIdentityOffer').mockResolvedValue(undefined)
    auth.setTemporaryPin(userId, '4826')
    const organizations = container.resolve(OrganizationService)
    expect(organizations.pendingInviteUserIds(org.orgTenantId).has(userId)).toBe(true)

    DatabaseManager.getDatabase().prepare('UPDATE ssi_users SET phone_hash = NULL WHERE id != ?').run(userId)
    const fresh = memberInviteService.create({ userId, orgTenantId: org.orgTenantId, invitedBy: 'owner', proposedName: 'Clive' })
    const code = memberInviteService.issueCode(fresh)!
    await auth.acceptInvite({ code, name: 'Clive Madande', phone: PHONE, pin: '7391' })

    expect(auth.securityStatus(userId)).toMatchObject({ mustChangePin: false, hasPin: true })
    expect(organizations.pendingInviteUserIds(org.orgTenantId).has(userId)).toBe(false)
    await expect(auth.loginWithPin({ phone: PHONE, pin: '4826' })).rejects.toThrow('Invalid credentials')
  })

  test('security status reports phone sign-in and fingerprint for money only once verified', () => {
    const { userId } = invitedPerson()
    const db = DatabaseManager.getDatabase()
    db.prepare("UPDATE ssi_users SET pin_hash = 'set', pin_change_required = 0 WHERE id = ?").run(userId)
    const auth = new SSIAuthService({} as any)
    expect(auth.securityStatus(userId)).toEqual({
      mustChangePin: false,
      hasPin: true,
      secretKind: 'pin',
      hasPhone: true,
      hasEmail: false,
      phoneSignIn: false,
      moneyConfirm: false,
      handlesMoney: false,
    })

    const { tenant_id: tenantId } = db.prepare('SELECT tenant_id FROM ssi_users WHERE id = ?').get(userId) as {
      tenant_id: string
    }
    const addKey = (usage: string, verified: boolean) =>
      db
        .prepare(
          `INSERT INTO device_keys (id, wallet_tenant_id, public_jwk, thumbprint, platform, created_at, verified_at, key_usage)
           VALUES (?, ?, '{}', ?, 'android', ?, ?, ?)`,
        )
        .run(`key-${usage}-${userId}`, tenantId, `thumb-${usage}-${userId}`, new Date().toISOString(), verified ? new Date().toISOString() : null, usage)
    addKey('login', true)
    addKey('payment', false)
    db.prepare("UPDATE org_memberships SET role = 'admin' WHERE user_id = ?").run(userId)
    expect(auth.securityStatus(userId)).toMatchObject({ phoneSignIn: true, moneyConfirm: false, handlesMoney: true })
  })

  test('inviting someone who was removed puts them back on the team as an admin', async () => {
    const org = seedOrganization({ setup: 'new', name: 'SGK Construction' })
    const userId = `user-${Math.random().toString(36).slice(2)}`
    addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, userId, role: 'field_worker' })
    const db = DatabaseManager.getDatabase()
    db.prepare(`UPDATE org_memberships SET status = 'suspended' WHERE user_id = ? AND org_tenant_id = ?`).run(
      userId,
      org.orgTenantId,
    )
    const organizations = new OrganizationService({} as any)
    const restored = await organizations.inviteMember(org.orgTenantId, userId, 'admin', org.ownerUserId)
    expect(restored.restored).toBe(true)
    expect(
      db.prepare(`SELECT role, status FROM org_memberships WHERE user_id = ? AND org_tenant_id = ?`).get(userId, org.orgTenantId),
    ).toEqual({ role: 'admin', status: 'active' })
    const visible = await organizations.listUserOrganizations(userId)
    expect(visible.find((item) => item.orgTenantId === org.orgTenantId)?.role).toBe('admin')
    const again = await organizations.inviteMember(org.orgTenantId, userId, 'field_worker', org.ownerUserId)
    expect(again.alreadyMember).toBe(true)
    expect(
      db.prepare(`SELECT role FROM org_memberships WHERE user_id = ? AND org_tenant_id = ?`).get(userId, org.orgTenantId),
    ).toEqual({ role: 'admin' })
  })

  test('an email invite and a WhatsApp invite are one account, and both sign in', async () => {
    setEditionStaffCardSignsIn(true)
    delete process.env.SMS_API_KEY
    delete process.env.AT_API_KEY
    delete process.env.SMS_GATEWAY_URL
    const did = jest
      .spyOn(SSIAuthService.prototype as any, 'provisionTenantDid')
      .mockResolvedValue('did:key:dual-invite')
    const agent = container.resolve(Agent) as any
    agent.modules = {
      tenants: {
        createTenant: async () => ({ id: `wallet-dual-${Math.random().toString(36).slice(2)}` }),
        getTenantById: async () => {
          throw new Error('none')
        },
      },
    }
    const issued: string[] = []
    const issue = jest.spyOn(memberInviteService, 'issueCode').mockImplementation((inviteId: string) => {
      const real = Object.getPrototypeOf(memberInviteService).issueCode.call(memberInviteService, inviteId) as
        | string
        | undefined
      if (real) issued.push(real)
      return real
    })
    // This check is the account, not the mail provider. Email is left unsent so the link is in hand.
    const email = jest.spyOn(notificationService, 'queueInviteEmail').mockResolvedValue(false)
    try {
      const org = seedOrganization({ setup: 'new', name: 'SGK Construction' })
      const organizations = container.resolve(OrganizationService)
      const auth = new SSIAuthService({} as any)
      const emailFirst = await organizations.inviteMemberByPhone(org.orgTenantId, undefined, 'field_worker', org.ownerUserId, {
        name: 'Nyasha Dube',
        email: 'Nyasha.Dube@example.com',
      })
      const whatsappSecond = await organizations.inviteMemberByPhone(
        org.orgTenantId,
        '0779001122',
        'field_worker',
        org.ownerUserId,
        { name: 'Nyasha Dube', email: 'nyasha.dube@example.com', whatsappConsent: true },
      )
      expect(whatsappSecond.targetUserId).toBe(emailFirst.targetUserId)
      expect(whatsappSecond.accountCreated).toBe(false)

      const byEmail = await organizations.resendMemberInvite(org.orgTenantId, emailFirst.targetUserId, org.ownerUserId, {
        channel: 'email',
        email: 'nyasha.dube@example.com',
      })
      const byWhatsapp = await organizations.resendMemberInvite(org.orgTenantId, emailFirst.targetUserId, org.ownerUserId, {
        channel: 'whatsapp',
        whatsappConsent: true,
      })
      expect(byEmail.channel === 'email' || byEmail.channel === 'link').toBe(true)
      expect(['whatsapp', 'sms', 'link']).toContain(byWhatsapp.channel)
      const code = issued[issued.length - 1]
      expect(memberInviteService.findOpenByCode(code)?.user_id).toBe(emailFirst.targetUserId)

      await auth.acceptInvite({ code, name: 'Nyasha Dube', phone: '0779001122', pin: '2468' })
      const phoneLogin = await auth.loginWithPin({ phone: '263779001122', pin: '2468' })
      const emailLogin = await auth.loginWithPin({ email: 'nyasha.dube@example.com', pin: '2468' })
      expect(phoneLogin.tenantId).toBe(emailLogin.tenantId)
      expect(phoneLogin.mustChangePin).toBe(false)
      await expect(auth.loginWithPin({ email: 'nyasha.dube@example.com', pin: '1357' })).rejects.toThrow(
        'Invalid credentials',
      )
      await expect(auth.loginWithPin({ phone: '0779001122', pin: '1357' })).rejects.toThrow('Invalid credentials')

      const whatsappFirst = await organizations.inviteMemberByPhone(
        org.orgTenantId,
        '0779001133',
        'field_worker',
        org.ownerUserId,
        { name: 'Tariro Ncube', whatsappConsent: true },
      )
      const emailSecond = await organizations.inviteMemberByPhone(
        org.orgTenantId,
        '0779001133',
        'field_worker',
        org.ownerUserId,
        { name: 'Tariro Ncube', email: 'tariro.ncube@example.com' },
      )
      expect(emailSecond.targetUserId).toBe(whatsappFirst.targetUserId)
      expect(emailSecond.accountCreated).toBe(false)
      expect(['email', 'whatsapp', 'sms', 'link', 'none']).toContain(emailSecond.invite.channel)
      const emailCode = issued[issued.length - 1]
      await auth.acceptInvite({ code: emailCode, name: 'Tariro Ncube', phone: '263779001133', pin: '2580' })
      const tariroPhone = await auth.loginWithPin({ phone: '0779001133', pin: '2580' })
      const tariroEmail = await auth.loginWithPin({ email: 'Tariro.Ncube@example.com', pin: '2580' })
      expect(tariroPhone.tenantId).toBe(tariroEmail.tenantId)
      expect(tariroPhone.tenantId).not.toBe(phoneLogin.tenantId)
    } finally {
      email.mockRestore()
      issue.mockRestore()
      did.mockRestore()
      delete agent.modules
      setEditionStaffCardSignsIn(EDITION_STAFF_CARD_SIGNS_IN)
    }
  })

  test('an email left on someone else is freed for the person being invited', async () => {
    setEditionStaffCardSignsIn(true)
    const did = jest
      .spyOn(SSIAuthService.prototype as any, 'provisionTenantDid')
      .mockResolvedValue('did:key:moved-email')
    const agent = container.resolve(Agent) as any
    agent.modules = {
      tenants: {
        createTenant: async () => ({ id: `wallet-moved-${Math.random().toString(36).slice(2)}` }),
        getTenantById: async () => {
          throw new Error('none')
        },
      },
    }
    const email = jest.spyOn(notificationService, 'queueInviteEmail').mockResolvedValue(false)
    const held = 'simon.powell@example.com'
    try {
      const org = seedOrganization({ setup: 'new', name: 'SGK Construction' })
      const organizations = container.resolve(OrganizationService)
      const db = DatabaseManager.getDatabase()
      const simon = await organizations.inviteMemberByPhone(org.orgTenantId, undefined, 'field_worker', org.ownerUserId, {
        name: 'Simon K',
        email: held,
      })
      db.prepare(
        `INSERT INTO employees (id, tenant_id, first_name, last_name, email, base_salary, currency, status, user_id)
         VALUES (?, ?, 'Simon', 'K', ?, 0, 'GBP', 'active', ?)`,
      ).run(`emp-${simon.targetUserId}`, org.orgTenantId, held, simon.targetUserId)

      await expect(
        organizations.inviteMemberByPhone(org.orgTenantId, undefined, 'field_worker', org.ownerUserId, {
          name: 'Simon Powell',
          email: held,
        }),
      ).rejects.toThrow('Simon K, who is still on the team')

      const again = await organizations.inviteMemberByPhone(org.orgTenantId, undefined, 'field_worker', org.ownerUserId, {
        name: 'Simon K',
        email: held,
      })
      expect(again.targetUserId).toBe(simon.targetUserId)

      db.prepare(`UPDATE employees SET email = 'dummy@example.com' WHERE id = ?`).run(`emp-${simon.targetUserId}`)
      const powell = await organizations.inviteMemberByPhone(org.orgTenantId, undefined, 'field_worker', org.ownerUserId, {
        name: 'Simon Powell',
        email: held,
      })
      expect(powell.targetUserId).not.toBe(simon.targetUserId)
      expect(powell.accountCreated).toBe(true)
      expect(
        db.prepare(`SELECT status FROM org_memberships WHERE user_id = ? AND org_tenant_id = ?`).get(
          simon.targetUserId,
          org.orgTenantId,
        ),
      ).toEqual({ status: 'active' })
      expect(new SSIAuthService({} as any).signInAccount('email', held)?.userId).toBe(powell.targetUserId)

      organizations.removeMember(org.orgTenantId, simon.targetUserId, org.ownerUserId)
      expect(db.prepare('SELECT user_id FROM employees WHERE id = ?').get(`emp-${simon.targetUserId}`)).toEqual({
        user_id: null,
      })
    } finally {
      email.mockRestore()
      did.mockRestore()
      delete agent.modules
      setEditionStaffCardSignsIn(EDITION_STAFF_CARD_SIGNS_IN)
    }
  })

  test('typed names are cleaned and placeholders refused', () => {
    expect(OrganizationService.cleanPersonName('  Tendai   Moyo ')).toBe('Tendai Moyo')
    expect(OrganizationService.cleanPersonName('Team member')).toBeUndefined()
    expect(OrganizationService.cleanPersonName('x')).toBeUndefined()
  })
})
