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
import { payrollService } from '../src/services/PayrollService'
import { assertPinChangeNotPending } from '../src/services/PersonalSessionPolicy'
import { InviteRequiredError, SSIAuthService } from '../src/services/SSIAuthService'
import { contactHash } from '../src/services/ssi/contactHash'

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
      deviceGuardPersonal: false,
      deviceGuardByOrg: false,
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

  test('a UK number invited, then typed with the join page left on Zimbabwe or in local form, still joins', async () => {
    setEditionStaffCardSignsIn(true)
    const db = DatabaseManager.getDatabase()
    const invitedUk = (phone: string, name: string) => {
      const org = seedOrganization({ setup: 'new', name: 'SGK Construction' })
      const userId = `user-${Math.random().toString(36).slice(2)}`
      addMember({ orgTenantId: org.orgTenantId, organizationId: org.organizationId, userId, role: 'field_worker' })
      db.prepare('UPDATE ssi_users SET phone_hash = ?, pin_hash = NULL WHERE id = ?').run(contactHash(phone), userId)
      upsertContact({
        id: `${org.orgTenantId}:member:${userId}`,
        orgTenantId: org.orgTenantId,
        contactScope: 'internal',
        name,
        phone,
        walletTenantId: `wallet-${userId}`,
      })
      const inviteId = memberInviteService.create({ userId, orgTenantId: org.orgTenantId, invitedBy: org.ownerUserId, proposedName: name })
      return { userId, code: memberInviteService.issueCode(inviteId)! }
    }
    try {
      const auth = new SSIAuthService({} as any)
      const simon = invitedUk('447700900811', 'Simon Powell')
      expect(auth.describeInvite(simon.code)).toMatchObject({ phoneHint: '•••• 0811', phoneCountryDigits: '447' })
      await expect(
        auth.acceptInvite({ code: simon.code, name: 'Simon Powell', phone: '447700900899', pin: '2468' }),
      ).rejects.toThrow('not the phone number')
      // The phone field opened on +263 and he typed 07700 900811: it sends 2637700900811.
      const joined = await auth.acceptInvite({ code: simon.code, name: 'Simon Powell', phone: '2637700900811', pin: '2468' })
      expect(joined.phone).toBe('447700900811')
      await expect(auth.loginWithPin({ phone: '447700900811', pin: '2468' })).resolves.toMatchObject({
        tenantId: `wallet-${simon.userId}`,
      })
      expect(new SSIAuthService({} as any).signInAccount('phone', '2637700900811')).toBeUndefined()

      const local = invitedUk('447700900814', 'Tendai Moyo')
      const localJoin = await auth.acceptInvite({ code: local.code, name: 'Tendai Moyo', phone: '07700900814', pin: '1357' })
      expect(localJoin.phone).toBe('447700900814')
    } finally {
      setEditionStaffCardSignsIn(EDITION_STAFF_CARD_SIGNS_IN)
    }
  })

  test('an email invite for someone already invited by phone becomes one account when they give that number', async () => {
    setEditionStaffCardSignsIn(true)
    delete process.env.SMS_API_KEY
    delete process.env.AT_API_KEY
    delete process.env.SMS_GATEWAY_URL
    const did = jest
      .spyOn(SSIAuthService.prototype as any, 'provisionTenantDid')
      .mockResolvedValue('did:key:invited-twice')
    const agent = container.resolve(Agent) as any
    agent.modules = {
      tenants: {
        createTenant: async () => ({ id: `wallet-twice-${Math.random().toString(36).slice(2)}` }),
        getTenantById: async () => {
          throw new Error('none')
        },
      },
    }
    const email = jest.spyOn(notificationService, 'queueInviteEmail').mockResolvedValue(false)
    try {
      const org = seedOrganization({ setup: 'new', name: 'SGK Construction' })
      const organizations = container.resolve(OrganizationService)
      const auth = new SSIAuthService({} as any)
      const db = DatabaseManager.getDatabase()
      const byPhone = await organizations.inviteMemberByPhone(org.orgTenantId, '447700900812', 'field_worker', org.ownerUserId, {
        name: 'Simon Powell',
      })
      const byEmail = await organizations.inviteMemberByPhone(org.orgTenantId, undefined, 'field_worker', org.ownerUserId, {
        name: 'Simon Powell',
        email: 'simon.twice@example.com',
      })
      expect(byEmail.targetUserId).not.toBe(byPhone.targetUserId)
      const open = memberInviteService.openForMember(byEmail.targetUserId, org.orgTenantId)!
      const code = memberInviteService.issueCode(open.id)!
      expect(auth.describeInvite(code)).toMatchObject({ phoneOptional: true })

      const joined = await auth.acceptInvite({ code, name: 'Simon Powell', phone: '447700900812', pin: '2468' })
      expect(joined.phone).toBe('447700900812')
      expect(db.prepare('SELECT merged_into FROM ssi_users WHERE id = ?').get(byPhone.targetUserId)).toEqual({
        merged_into: byEmail.targetUserId,
      })
      expect(
        db.prepare('SELECT status FROM org_memberships WHERE user_id = ? AND org_tenant_id = ?').get(
          byPhone.targetUserId,
          org.orgTenantId,
        ),
      ).toEqual({ status: 'merged' })
      expect(getContactById(`${org.orgTenantId}:member:${byPhone.targetUserId}`, org.orgTenantId)).toBeFalsy()
      expect(getContactById(`${org.orgTenantId}:member:${byEmail.targetUserId}`, org.orgTenantId)?.phone).toBe(
        '447700900812',
      )
      const phoneLogin = await auth.loginWithPin({ phone: '447700900812', pin: '2468' })
      const emailLogin = await auth.loginWithPin({ email: 'simon.twice@example.com', pin: '2468' })
      expect(phoneLogin.tenantId).toBe(emailLogin.tenantId)

      // A number invited for someone else is still refused.
      await organizations.inviteMemberByPhone(org.orgTenantId, '447700900813', 'field_worker', org.ownerUserId, {
        name: 'Farai Majoni',
      })
      const other = await organizations.inviteMemberByPhone(org.orgTenantId, undefined, 'field_worker', org.ownerUserId, {
        name: 'Kuda Matare',
        email: 'kuda.twice@example.com',
      })
      const otherCode = memberInviteService.issueCode(
        memberInviteService.openForMember(other.targetUserId, org.orgTenantId)!.id,
      )!
      await expect(
        auth.acceptInvite({ code: otherCode, name: 'Kuda Matare', phone: '447700900813', pin: '1357' }),
      ).rejects.toThrow('already has an account')
    } finally {
      email.mockRestore()
      did.mockRestore()
      delete agent.modules
      setEditionStaffCardSignsIn(EDITION_STAFF_CARD_SIGNS_IN)
    }
  })

  test('inviting again after removal, and after the saved phone or email changed, joins with the saved number', async () => {
    setEditionStaffCardSignsIn(true)
    delete process.env.SMS_API_KEY
    delete process.env.AT_API_KEY
    delete process.env.SMS_GATEWAY_URL
    const did = jest.spyOn(SSIAuthService.prototype as any, 'provisionTenantDid').mockResolvedValue('did:key:re-invite')
    const agent = container.resolve(Agent) as any
    agent.modules = {
      tenants: {
        createTenant: async () => ({ id: `wallet-re-${Math.random().toString(36).slice(2)}` }),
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
    const email = jest.spyOn(notificationService, 'queueInviteEmail').mockResolvedValue(false)
    try {
      const org = seedOrganization({ setup: 'new', name: 'SGK Construction' })
      const organizations = container.resolve(OrganizationService)
      const auth = new SSIAuthService({} as any)
      const db = DatabaseManager.getDatabase()
      const people = (userId: string, name: string, phone: string, address?: string) =>
        db
          .prepare(
            `INSERT INTO employees (id, tenant_id, first_name, last_name, phone, email, base_salary, currency, status, user_id)
             VALUES (?, ?, ?, ?, ?, ?, 0, 'GBP', 'active', ?)`,
          )
          .run(`emp-${userId}`, org.orgTenantId, name.split(' ')[0], name.split(' ')[1], phone, address || null, userId)
      const edit = (userId: string, phone: string, address?: string) => {
        db.prepare('UPDATE employees SET phone = ?, email = COALESCE(?, email) WHERE id = ?').run(
          phone,
          address || null,
          `emp-${userId}`,
        )
        const contact = getContactById(`${org.orgTenantId}:member:${userId}`, org.orgTenantId)!
        upsertContact({ ...contact, orgTenantId: org.orgTenantId, contactScope: 'internal', phone, email: address || contact.email })
      }
      const openCodes = (userId: string) =>
        issued.filter((code) => memberInviteService.findOpenByCode(code)?.user_id === userId)

      // 1. Invited, never joined, taken off the team; the office then saves another phone on the person.
      const first = await organizations.inviteMemberByPhone(org.orgTenantId, '447700900821', 'field_worker', org.ownerUserId, {
        name: 'Rudo Moyo',
      })
      people(first.targetUserId, 'Rudo Moyo', '447700900821')
      const oldCode = issued[issued.length - 1]
      organizations.removeMember(org.orgTenantId, first.targetUserId, org.ownerUserId)
      db.prepare('UPDATE employees SET phone = ? WHERE id = ?').run('+44 7700 900 822', `emp-${first.targetUserId}`)
      const again = await organizations.inviteMemberByPhone(org.orgTenantId, '+44 7700 900 822', 'field_worker', org.ownerUserId, {
        name: 'Rudo Moyo',
      })
      // The same person's account is reused, not left as an orphan beside a second one.
      expect(again.targetUserId).toBe(first.targetUserId)
      expect(again.accountCreated).toBe(false)
      expect(db.prepare('SELECT status FROM org_memberships WHERE user_id = ? AND org_tenant_id = ?').all(first.targetUserId, org.orgTenantId)).toEqual([{ status: 'active' }])
      expect(memberInviteService.findOpenByCode(oldCode)).toBeUndefined()
      const newCode = issued[issued.length - 1]
      expect(openCodes(first.targetUserId)).toEqual([newCode])
      expect(auth.signInAccount('phone', '447700900822')?.userId).toBe(first.targetUserId)
      expect(auth.signInAccount('phone', '447700900821')).toBeUndefined()
      // Typing the old number is refused; the saved one joins, written any way.
      await expect(
        auth.acceptInvite({ code: newCode, name: 'Rudo Moyo', phone: '447700900821', pin: '2468' }),
      ).rejects.toThrow('not the phone number')
      const joined = await auth.acceptInvite({ code: newCode, name: 'Rudo Moyo', phone: '+44 7700 900822', pin: '2468' })
      expect(joined.phone).toBe('447700900822')
      await expect(auth.loginWithPin({ phone: '447700900822', pin: '2468' })).resolves.toMatchObject({
        tenantId: `wallet-re-${joined.tenantId.split('wallet-re-')[1]}`,
      })

      // 2. The email stays, the phone saved on the person changes, then they are invited again.
      const second = await organizations.inviteMemberByPhone(org.orgTenantId, '447700900823', 'field_worker', org.ownerUserId, {
        name: 'Chipo Zhou',
        email: 'Chipo.Zhou@Example.com',
      })
      people(second.targetUserId, 'Chipo Zhou', '447700900823', 'chipo.zhou@example.com')
      organizations.removeMember(org.orgTenantId, second.targetUserId, org.ownerUserId)
      edit(second.targetUserId, '447700900824')
      const secondAgain = await organizations.inviteMemberByPhone(org.orgTenantId, '447700900824', 'field_worker', org.ownerUserId, {
        name: 'Chipo Zhou',
        email: ' chipo.zhou@example.com ',
      })
      expect(secondAgain.targetUserId).toBe(second.targetUserId)
      // The email goes out through the mailer (stubbed here), so take the code from the open invite.
      const secondCode = memberInviteService.issueCode(
        memberInviteService.openForMember(second.targetUserId, org.orgTenantId)!.id,
      )!
      expect(openCodes(second.targetUserId)).toEqual([secondCode])
      await auth.acceptInvite({ code: secondCode, name: 'Chipo Zhou', phone: '447700900824', pin: '1357' })
      const byPhone = await auth.loginWithPin({ phone: '447700900824', pin: '1357' })
      const byEmail = await auth.loginWithPin({ email: 'CHIPO.ZHOU@example.com', pin: '1357' })
      expect(byPhone.tenantId).toBe(byEmail.tenantId)

      // 3. Still on the team, the phone is edited, and the invite is sent again.
      const third = await organizations.inviteMemberByPhone(org.orgTenantId, '447700900825', 'field_worker', org.ownerUserId, {
        name: 'Farai Majoni',
        email: 'farai.majoni@example.com',
      })
      people(third.targetUserId, 'Farai Majoni', '447700900825', 'farai.majoni@example.com')
      edit(third.targetUserId, '07700 900826')
      await organizations.resendMemberInvite(org.orgTenantId, third.targetUserId, org.ownerUserId, { channel: 'whatsapp', whatsappConsent: true })
      const thirdCode = issued[issued.length - 1]
      expect(openCodes(third.targetUserId)).toEqual([thirdCode])
      // A number saved in local form (no country) is joined with the typed international one.
      expect(auth.describeInvite(thirdCode)).toMatchObject({ phoneHint: '•••• 0826' })
      const thirdJoin = await auth.acceptInvite({ code: thirdCode, name: 'Farai Majoni', phone: '+44 7700 900826', pin: '2580' })
      expect(thirdJoin.phone).toBe('447700900826')
      await expect(auth.loginWithPin({ phone: '447700900826', pin: '2580' })).resolves.toMatchObject({ tenantId: thirdJoin.tenantId })
      expect(auth.signInAccount('phone', '447700900825')).toBeUndefined()

      // Someone else on the team keeps their number: a different person is not given it.
      const other = await organizations.inviteMemberByPhone(org.orgTenantId, '447700900827', 'field_worker', org.ownerUserId, {
        name: 'Kuda Matare',
      })
      people(other.targetUserId, 'Kuda Matare', '447700900827')
      await expect(
        organizations.inviteMemberByPhone(org.orgTenantId, '447700900827', 'field_worker', org.ownerUserId, { name: 'Nyasha Dube' }),
      ).rejects.toThrow('Kuda Matare, who is still on the team')
    } finally {
      email.mockRestore()
      issue.mockRestore()
      did.mockRestore()
      delete agent.modules
      setEditionStaffCardSignsIn(EDITION_STAFF_CARD_SIGNS_IN)
    }
  })

  test('editing a saved phone or email keeps the invite already sent working, and the next invite uses the new details', async () => {
    setEditionStaffCardSignsIn(true)
    delete process.env.SMS_API_KEY
    delete process.env.AT_API_KEY
    delete process.env.SMS_GATEWAY_URL
    const did = jest.spyOn(SSIAuthService.prototype as any, 'provisionTenantDid').mockResolvedValue('did:key:edit-after')
    const agent = container.resolve(Agent) as any
    agent.modules = {
      tenants: {
        createTenant: async () => ({ id: `wallet-edit-${Math.random().toString(36).slice(2)}` }),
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
    const email = jest.spyOn(notificationService, 'queueInviteEmail').mockResolvedValue(false)
    try {
      const org = seedOrganization({ setup: 'new', name: 'SGK Construction' })
      const organizations = container.resolve(OrganizationService)
      const auth = new SSIAuthService({} as any)
      const db = DatabaseManager.getDatabase()
      const lastCode = () => issued[issued.length - 1]
      // The staff form's save: the People record, then the same follow-on the website and phone run.
      const editOnPeople = async (userId: string, patch: { phone?: string; email?: string }) => {
        const existing = (await payrollService.listEmployees(org.orgTenantId)).find(
          (item) => item.userId === userId || item.id === employeeIds.get(userId),
        )!
        const saved = await payrollService.saveEmployee({ ...existing, ...patch, tenantId: org.orgTenantId })
        organizations.applyEditedPeople(org.orgTenantId, userId, {
          ...((existing.phone || '') !== (saved.phone || '') ? { phone: saved.phone || '' } : {}),
          ...((existing.email || '') !== (saved.email || '') ? { email: saved.email || '' } : {}),
        })
        return saved
      }
      const employeeIds = new Map<string, string>()
      const invite = async (name: string, phone: string, address?: string) => {
        const sent = await organizations.inviteMemberByPhone(org.orgTenantId, phone, 'field_worker', org.ownerUserId, {
          name,
          email: address,
        })
        const [first, ...rest] = name.split(' ')
        const record = await payrollService.saveEmployee({
          tenantId: org.orgTenantId,
          firstName: first,
          lastName: rest.join(' '),
          baseSalary: 0,
          phone,
          email: address,
          userId: sent.targetUserId,
        })
        employeeIds.set(sent.targetUserId, record.id)
        return { userId: sent.targetUserId, code: lastCode() }
      }
      const teamPhone = (userId: string) => organizations.listOrgMembers(org.orgTenantId).find((m) => m.userId === userId)?.phone
      const peopleRow = (userId: string) =>
        db.prepare('SELECT phone, email FROM employees WHERE tenant_id = ? AND user_id = ?').get(org.orgTenantId, userId) as {
          phone: string | null
          email: string | null
        }

      // 1. Phone edited after the invite went out: everywhere shows the new phone; the sent invite still joins with the old one.
      const a = await invite('Tendai Chuma', '447700900831')
      await editOnPeople(a.userId, { phone: '447700900832' })
      expect(peopleRow(a.userId).phone).toBe('447700900832')
      expect(teamPhone(a.userId)).toBe('447700900832')
      expect(getContactById(`${org.orgTenantId}:member:${a.userId}`, org.orgTenantId)?.phone).toBe('447700900832')
      expect(memberInviteService.findOpenByCode(a.code)?.user_id).toBe(a.userId)
      const aJoined = await auth.acceptInvite({ code: a.code, name: 'Tendai Chuma', phone: '447700900831', pin: '2468' })
      expect(aJoined.phone).toBe('447700900831')
      await expect(auth.loginWithPin({ phone: '447700900831', pin: '2468' })).resolves.toMatchObject({ tenantId: aJoined.tenantId })
      // The edit did not rewrite the invite or the account behind it.
      expect(peopleRow(a.userId).phone).toBe('447700900832')

      // 2. Phone edited, then the invite is sent again: the new invite carries the new phone.
      const b = await invite('Nyasha Dube', '447700900833')
      const bOld = b.code
      await editOnPeople(b.userId, { phone: '447700900834' })
      expect(memberInviteService.findOpenByCode(bOld)?.user_id).toBe(b.userId)
      await organizations.resendMemberInvite(org.orgTenantId, b.userId, org.ownerUserId, { channel: 'whatsapp', whatsappConsent: true })
      const bNew = lastCode()
      expect(memberInviteService.findOpenByCode(bOld)).toBeUndefined()
      expect(auth.describeInvite(bNew)).toMatchObject({ phoneHint: '•••• 0834' })
      expect(auth.signInAccount('phone', '447700900834')?.userId).toBe(b.userId)
      expect(auth.signInAccount('phone', '447700900833')).toBeUndefined()
      await expect(auth.acceptInvite({ code: bNew, name: 'Nyasha Dube', phone: '447700900833', pin: '1357' })).rejects.toThrow(
        'not the phone number',
      )
      const bJoined = await auth.acceptInvite({ code: bNew, name: 'Nyasha Dube', phone: '447700900834', pin: '1357' })
      await expect(auth.loginWithPin({ phone: '447700900834', pin: '1357' })).resolves.toMatchObject({ tenantId: bJoined.tenantId })

      // 3. Email edited after the invite went out: the sent invite still joins and signs in with the old email.
      const c = await invite('Rudo Zhou', '447700900835', 'rudo.old@example.com')
      await editOnPeople(c.userId, { email: 'rudo.new@example.com' })
      expect(peopleRow(c.userId).email).toBe('rudo.new@example.com')
      expect(getContactById(`${org.orgTenantId}:member:${c.userId}`, org.orgTenantId)?.email).toBe('rudo.new@example.com')
      expect(memberInviteService.findOpenByCode(c.code)?.user_id).toBe(c.userId)
      const cJoined = await auth.acceptInvite({ code: c.code, name: 'Rudo Zhou', phone: '447700900835', pin: '2580' })
      await expect(auth.loginWithPin({ email: 'rudo.old@example.com', pin: '2580' })).resolves.toMatchObject({ tenantId: cJoined.tenantId })

      // 4. Email edited, then the invite is sent again: the new invite carries the new email.
      const d = await invite('Farai Ncube', '447700900836', 'farai.old@example.com')
      await editOnPeople(d.userId, { email: 'Farai.New@Example.com' })
      expect(memberInviteService.findOpenByCode(d.code)?.user_id).toBe(d.userId)
      const queued: string[] = []
      email.mockImplementation((async (input: any) => {
        queued.push(input.email)
        return false
      }) as any)
      await organizations.resendMemberInvite(org.orgTenantId, d.userId, org.ownerUserId, {})
      expect(queued).toEqual(['farai.new@example.com'])
      const dNew = lastCode()
      expect(memberInviteService.findOpenByCode(d.code)).toBeUndefined()
      expect(auth.signInAccount('email', 'farai.new@example.com')?.userId).toBe(d.userId)
      expect(auth.signInAccount('email', 'farai.old@example.com')).toBeUndefined()
      const dJoined = await auth.acceptInvite({ code: dNew, name: 'Farai Ncube', phone: '447700900836', pin: '3579' })
      await expect(auth.loginWithPin({ email: 'farai.new@example.com', pin: '3579' })).resolves.toMatchObject({ tenantId: dJoined.tenantId })

      // 5. Removed, edited on People, then invited again: the saved phone and email are used.
      const e = await invite('Chipo Ndlovu', '447700900837', 'chipo.old@example.com')
      organizations.removeMember(org.orgTenantId, e.userId, org.ownerUserId)
      await editOnPeople(e.userId, { phone: '447700900838', email: 'chipo.new@example.com' })
      const again = await organizations.inviteMemberByPhone(org.orgTenantId, '447700900838', 'field_worker', org.ownerUserId, {
        name: 'Chipo Ndlovu',
        email: 'chipo.new@example.com',
      })
      expect(again.targetUserId).toBe(e.userId)
      expect(auth.signInAccount('phone', '447700900838')?.userId).toBe(e.userId)
      expect(auth.signInAccount('email', 'chipo.new@example.com')?.userId).toBe(e.userId)
      const eJoined = await auth.acceptInvite({ code: lastCode(), name: 'Chipo Ndlovu', phone: '447700900838', pin: '4680' })
      await expect(auth.loginWithPin({ phone: '447700900838', pin: '4680' })).resolves.toMatchObject({ tenantId: eJoined.tenantId })
    } finally {
      email.mockRestore()
      issue.mockRestore()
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
