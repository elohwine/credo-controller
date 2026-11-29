import 'reflect-metadata'
import { W3cJwtVerifiablePresentation } from '@credo-ts/core'
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals'
import Database from 'better-sqlite3'
import { DcqlQuery } from 'dcql'
import { readFileSync } from 'fs'
import { join } from 'path'

import { EDITION_STAFF_CARD_SIGNS_IN, setEditionStaffCardSignsIn } from '../../config/productEdition'
import { DatabaseManager } from '../../persistence/DatabaseManager'

const sessions = new Map<string, { state: string; presentations?: unknown[]; dcql?: Record<string, unknown[]> }>()
let created = 0
const createAuthorizationRequest = jest.fn(async () => {
  const id = `session-${++created}`
  sessions.set(id, { state: 'RequestCreated' })
  return {
    authorizationRequest: `openid4vp://authorize?client_id=did%3Adid%3Akey%3Az6Mkplatform&request_uri=${encodeURIComponent(`https://credentis.test/oidc/verifier/request/${id}`)}&request_uri_method=get`,
    verificationSession: { id, authorizationRequestUri: `https://credentis.test/oidc/verifier/request/${id}` },
  }
})
const verifier = {
  createAuthorizationRequest,
  getVerificationSessionById: async (id: string) => sessions.get(id),
  getVerifiedAuthorizationResponse: async (id: string) => ({
    presentationExchange: { presentations: sessions.get(id)?.presentations ?? [] },
    ...(sessions.get(id)?.dcql ? { dcql: { presentations: sessions.get(id)?.dcql } } : {}),
  }),
}

jest.unstable_mockModule('../ssi/StageProofService', () => ({
  shouldUseUnsignedLocalOid4vpRequest: () => false,
  verifierModuleOf: () => verifier,
  stageProofService: {
    getOrCreateDidForAgent: async () => ({ did: 'did:key:z6Mkplatform', didUrl: 'did:key:z6Mkplatform#key' }),
    getOrCreateVerifierForAgent: async () => ({ verifierId: 'platform', signerDidUrl: 'did:key:z6Mkplatform#key' }),
  },
}))

function fakePresentation(): W3cJwtVerifiablePresentation {
  return Object.create(W3cJwtVerifiablePresentation.prototype)
}

describe('WalletLoginService', () => {
  let db: Database.Database
  let service: any
  const loginWithVerifiedPresentation = jest.fn(async (_presentation: unknown) => ({
    token: 'session-token',
    tenantId: 'tenant-1',
    claims: {},
  }))
  const loginWithVerifiedStaffCard = jest.fn(async (_verified: unknown, _loginId: string, _secondFactor?: unknown) => ({
    token: 'staff-session',
    tenantId: 'tenant-2',
    claims: {},
  }))

  beforeAll(async () => {
    db = new Database(':memory:')
    db.exec(readFileSync(join(process.cwd(), 'migrations/120_wallet_login_sessions.sql'), 'utf8'))
    db.exec('ALTER TABLE wallet_login_sessions ADD COLUMN authorization_request TEXT')
    db.exec(readFileSync(join(process.cwd(), 'migrations/165_login_second_factor.sql'), 'utf8'))
    ;(DatabaseManager as any).instance = db
    const { WalletLoginService } = await import('../WalletLoginService')
    service = new WalletLoginService({} as any, { loginWithVerifiedPresentation, loginWithVerifiedStaffCard } as any)
  })

  afterAll(() => {
    ;(DatabaseManager as any).instance = undefined
    setEditionStaffCardSignsIn(EDITION_STAFF_CARD_SIGNS_IN)
  })

  beforeEach(() => {
    loginWithVerifiedPresentation.mockClear()
    loginWithVerifiedStaffCard.mockClear()
    setEditionStaffCardSignsIn(false)
  })

  describe('where the staff card signs people in', () => {
    const staff = { orgTenantId: 'org-sgk', userId: 'lg', role: 'field_worker', employmentStatus: 'active' }
    beforeEach(() => setEditionStaffCardSignsIn(true))

    it('asks for the identity card or an active staff card, either one', async () => {
      await service.start()
      const options = (createAuthorizationRequest.mock.calls.at(-1) as any)[0]
      expect(options.presentationExchange).toBeUndefined()
      const query = options.dcql.query
      expect(query.credential_sets).toEqual([
        { options: [['identity'], ['staff_card'], ['legacy_staff_card']], required: true },
      ])
      const staff = query.credentials.find((c: any) => c.id === 'staff_card')
      expect(staff.meta.vct_values).toEqual(['EmployeeCredential'])
      expect(staff.claims).toContainEqual({ id: 'status', path: ['employmentStatus'], values: ['active'] })
      expect(staff.claims.map((c: any) => c.id)).toEqual(['person', 'org', 'role', 'status'])
    })

    it.each([
      ['an SD-JWT staff card', { credential_format: 'vc+sd-jwt', vct: 'EmployeeCredential', claims: staff }, 'staff_card'],
      [
        'an older staff card',
        { credential_format: 'jwt_vc_json', type: ['VerifiableCredential', 'EmployeeCredential'], claims: { credentialSubject: staff } },
        'legacy_staff_card',
      ],
      [
        'the identity card',
        { credential_format: 'jwt_vc_json', type: ['VerifiableCredential', 'PlatformIdentityCredential'], claims: {} },
        'identity',
      ],
    ])('lets the installed DCQL engine match %s', async (_label, record, queryId) => {
      const { walletLoginQuery } = await import('../WalletLoginService')
      const result = DcqlQuery.query(DcqlQuery.parse(walletLoginQuery() as any), [
        { cryptographic_holder_binding: true, ...record } as any,
      ])
      expect(result.can_be_satisfied).toBe(true)
      expect(result.credential_matches[queryId].success).toBe(true)
    })

    it('does not match a staff card for someone who has left', async () => {
      const { walletLoginQuery } = await import('../WalletLoginService')
      const result = DcqlQuery.query(DcqlQuery.parse(walletLoginQuery() as any), [
        { credential_format: 'vc+sd-jwt', cryptographic_holder_binding: true, vct: 'EmployeeCredential', claims: { ...staff, employmentStatus: 'terminated' } } as any,
      ])
      expect(result.can_be_satisfied).toBe(false)
    })

    it('signs in with the staff card through the staff-card checks', async () => {
      const start = await service.start({ tenantId: 'tenant-2', challengeId: 'pin-2' })
      sessions.set(start.loginId, { state: 'ResponseVerified', dcql: { staff_card: [{ sdJwt: true }] } })
      expect(await service.poll(start.loginId, start.pollToken)).toMatchObject({ status: 'verified', token: 'staff-session' })
      expect(loginWithVerifiedStaffCard).toHaveBeenCalledWith(expect.anything(), start.loginId, {
        tenantId: 'tenant-2',
        challengeId: 'pin-2',
      })
      expect(loginWithVerifiedPresentation).not.toHaveBeenCalled()
    })

    it('still signs an owner in with the identity card', async () => {
      const start = await service.start()
      const presentation = fakePresentation()
      sessions.set(start.loginId, { state: 'ResponseVerified', dcql: { identity: [presentation] } })
      expect(await service.poll(start.loginId, start.pollToken)).toMatchObject({ status: 'verified', token: 'session-token' })
      expect(loginWithVerifiedPresentation).toHaveBeenCalledWith(presentation, start.loginId)
      expect(loginWithVerifiedStaffCard).not.toHaveBeenCalled()
    })

    it('refuses a staff card the checks reject, and burns the sign-in', async () => {
      const start = await service.start()
      sessions.set(start.loginId, { state: 'ResponseVerified', dcql: { staff_card: [{ sdJwt: true }] } })
      loginWithVerifiedStaffCard.mockRejectedValueOnce(new Error('This staff card is unrecognised or no longer active'))
      await expect(service.poll(start.loginId, start.pollToken)).rejects.toMatchObject({ status: 401 })
      await expect(service.poll(start.loginId, start.pollToken)).rejects.toMatchObject({ status: 410 })
    })
  })

  it('ignores a staff card on the multi-organisation edition', async () => {
    const start = await service.start()
    sessions.set(start.loginId, { state: 'ResponseVerified', dcql: { staff_card: [{ sdJwt: true }] } })
    await expect(service.poll(start.loginId, start.pollToken)).rejects.toMatchObject({ status: 401 })
    expect(loginWithVerifiedStaffCard).not.toHaveBeenCalled()
  })

  it('asks the wallet for a platform identity by reference and keeps only a hash of the poll token', async () => {
    const start = await service.start()
    expect(start.authorizationRequest).toBe(
      `openid4vp://authorize?client_id=did%3Adid%3Akey%3Az6Mkplatform&request_uri=${encodeURIComponent(`https://credentis.test/oidc/verifier/request/${start.loginId}`)}&request_uri_method=get`,
    )
    const definition = (createAuthorizationRequest.mock.calls.at(-1) as any)[0].presentationExchange.definition
    expect(JSON.stringify(definition)).toContain('PlatformIdentityCredential')
    const row = db
      .prepare('SELECT poll_token_hash FROM wallet_login_sessions WHERE login_id = ?')
      .get(start.loginId) as any
    expect(row.poll_token_hash).not.toContain(start.pollToken)
  })

  it('binds a PIN second-factor wallet session to the account that passed the PIN', async () => {
    const start = await service.start({ tenantId: 'tenant-1', challengeId: 'pin-challenge' })
    const row = db
      .prepare('SELECT expected_tenant_id, second_factor_challenge_id FROM wallet_login_sessions WHERE login_id = ?')
      .get(start.loginId) as any
    expect(row).toEqual({ expected_tenant_id: 'tenant-1', second_factor_challenge_id: 'pin-challenge' })
    sessions.set(start.loginId, { state: 'ResponseVerified', presentations: [fakePresentation()] })
    await service.poll(start.loginId, start.pollToken)
    expect(loginWithVerifiedPresentation).toHaveBeenLastCalledWith(fakePresentation(), start.loginId, {
      tenantId: 'tenant-1',
      challengeId: 'pin-challenge',
    })
  })

  it('only answers the browser holding the poll token', async () => {
    const start = await service.start()
    await expect(service.poll(start.loginId, 'guess')).rejects.toMatchObject({ status: 404 })
    await expect(service.poll(start.loginId, '')).rejects.toMatchObject({ status: 404 })
  })

  it('does not replace a missing SDK request with an incomplete request_uri wrapper', async () => {
    createAuthorizationRequest.mockResolvedValueOnce({
      authorizationRequest: '',
      verificationSession: { id: 'missing-request', authorizationRequestUri: 'https://credentis.test/request' },
    })
    await expect(service.start()).rejects.toMatchObject({ status: 500 })
    expect(
      db.prepare('SELECT login_id FROM wallet_login_sessions WHERE login_id = ?').get('missing-request'),
    ).toBeUndefined()
  })

  it('stays pending until the wallet answers, then issues one token', async () => {
    const start = await service.start()
    expect(await service.poll(start.loginId, start.pollToken)).toMatchObject({ status: 'pending' })

    const presentation = fakePresentation()
    sessions.set(start.loginId, { state: 'ResponseVerified', presentations: [presentation] })
    const result = await service.poll(start.loginId, start.pollToken)
    expect(result).toMatchObject({ status: 'verified', token: 'session-token', tenantId: 'tenant-1' })
    expect(loginWithVerifiedPresentation).toHaveBeenCalledWith(presentation, start.loginId)

    await expect(service.poll(start.loginId, start.pollToken)).rejects.toMatchObject({ status: 410 })
    expect(loginWithVerifiedPresentation).toHaveBeenCalledTimes(1)
  })

  it('fails and burns the sign-in when the account checks refuse the presentation', async () => {
    const start = await service.start()
    sessions.set(start.loginId, { state: 'ResponseVerified', presentations: [fakePresentation()] })
    loginWithVerifiedPresentation.mockRejectedValueOnce(
      new Error('Presentation is not bound to the credential subject'),
    )
    await expect(service.poll(start.loginId, start.pollToken)).rejects.toMatchObject({ status: 401 })
    await expect(service.poll(start.loginId, start.pollToken)).rejects.toMatchObject({ status: 410 })
  })

  it('fails when the verifier rejected the wallet response', async () => {
    const start = await service.start()
    sessions.set(start.loginId, { state: 'Error' })
    await expect(service.poll(start.loginId, start.pollToken)).rejects.toMatchObject({ status: 401 })
  })

  it('fails when the wallet shared no platform identity presentation', async () => {
    const start = await service.start()
    sessions.set(start.loginId, { state: 'ResponseVerified', presentations: [{ notA: 'jwt presentation' }] })
    await expect(service.poll(start.loginId, start.pollToken)).rejects.toMatchObject({ status: 401 })
    expect(loginWithVerifiedPresentation).not.toHaveBeenCalled()
  })

  it('refuses an expired sign-in', async () => {
    const start = await service.start()
    db.prepare('UPDATE wallet_login_sessions SET expires_at = ? WHERE login_id = ?').run(
      new Date(Date.now() - 1000).toISOString(),
      start.loginId,
    )
    sessions.set(start.loginId, { state: 'ResponseVerified', presentations: [fakePresentation()] })
    await expect(service.poll(start.loginId, start.pollToken)).rejects.toMatchObject({ status: 410 })
    expect(loginWithVerifiedPresentation).not.toHaveBeenCalled()
  })
})
