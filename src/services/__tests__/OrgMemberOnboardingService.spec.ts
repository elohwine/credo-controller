import { jest } from '@jest/globals'
import Database from 'better-sqlite3'

import { EDITION_STAFF_CARD_SIGNS_IN, setEditionStaffCardSignsIn } from '../../config/productEdition'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { OrgMemberOnboardingService } from '../OrgMemberOnboardingService'

describe('OrgMemberOnboardingService identity card', () => {
  let db: Database.Database
  const service = new OrgMemberOnboardingService()
  const identity = (wallet: string) => (service as any).identityCard(wallet)
  const offer = (id: string, sourceId: string, createdAt: string, acceptedAt: string | null, resolvedAt = acceptedAt) =>
    db
      .prepare(
        `INSERT INTO wallet_pending_offers (id, tenant_id, source_type, source_id, created_at, accepted_at, resolved_at)
         VALUES (?, 'wallet-1', 'platform_identity', ?, ?, ?, ?)`,
      )
      .run(id, sourceId, createdAt, acceptedAt, resolvedAt)

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(`CREATE TABLE wallet_pending_offers (
        id TEXT PRIMARY KEY, tenant_id TEXT, source_type TEXT, source_id TEXT, created_at TEXT,
        accepted_at TEXT, resolved_at TEXT, metadata TEXT, last_error TEXT);
      CREATE TABLE vc_issuance_log (id TEXT PRIMARY KEY, tenant_id TEXT, vc_type TEXT, issuer_did TEXT, issued_at TEXT);`)
    DatabaseManager.setDatabase(db)
  })

  it('is waiting while the only identity card is unaccepted', () => {
    offer('id-1', 'wallet-1', '2026-11-01', null)
    expect(identity('wallet-1').state).toBe('waiting')
  })

  it('stays accepted when the optional age card is still open', () => {
    offer('id-1', 'wallet-1', '2026-11-01', '2026-11-01')
    offer('age-1', 'wallet-1:age_verification', '2026-11-20', null)
    expect(identity('wallet-1')).toMatchObject({ state: 'accepted', acceptedAt: '2026-11-01' })
  })

  it('stays accepted when a fresh copy was sent after they accepted', () => {
    offer('id-1', 'wallet-1', '2026-11-01', '2026-11-01')
    offer('id-2', 'wallet-1', '2026-11-10', null)
    expect(identity('wallet-1')).toMatchObject({ state: 'accepted', acceptedAt: '2026-11-01' })
  })

  it('is accepted when the card was saved but the inbox row was not matched', () => {
    offer('id-1', 'wallet-1', '2026-11-01', null)
    db.prepare(
      `INSERT INTO vc_issuance_log VALUES ('cred-1', 'wallet-1', 'PlatformIdentityCredential', 'did:key:x', '2026-11-02')`,
    ).run()
    expect(identity('wallet-1').state).toBe('accepted')
  })

  it('does not count a receipt or another person as holding the identity card', () => {
    offer('id-1', 'wallet-1', '2026-11-01', null)
    db.exec(`INSERT INTO vc_issuance_log VALUES ('r-1', 'wallet-1', 'ReceiptVC', 'did:key:x', '2026-11-02');
      INSERT INTO vc_issuance_log VALUES ('c-2', 'wallet-2', 'PlatformIdentityCredential', 'did:key:x', '2026-11-02');`)
    expect(identity('wallet-1').state).toBe('waiting')
  })

  it('reports an identity card that was never sent, for invite acceptance to send one', () => {
    expect(identity('wallet-1').state).toBe('accepted')
    expect(service.identityCardState('wallet-1')).toBe('not_sent')
    offer('id-1', 'wallet-1', '2026-11-01', null)
    expect(service.identityCardState('wallet-1')).toBe('waiting')
    db.prepare(
      `INSERT INTO vc_issuance_log VALUES ('cred-1', 'wallet-1', 'PlatformIdentityCredential', 'did:key:x', '2026-11-02')`,
    ).run()
    expect(service.identityCardState('wallet-1')).toBe('accepted')
  })

  describe('cards a member needs', () => {
    const row = {
      userId: 'u-1',
      role: 'worker',
      status: 'active',
      createdAt: '2026-11-01',
      walletTenantId: 'wallet-1',
      displayName: 'Lindiwe G',
      phone: null,
    }
    const staffCard = { kind: 'employee', label: 'Staff card', state: 'accepted' }
    afterEach(() => setEditionStaffCardSignsIn(EDITION_STAFF_CARD_SIGNS_IN))

    it('is the staff card alone where it signs people in, and ready once accepted', () => {
      setEditionStaffCardSignsIn(true)
      jest.spyOn(service as any, 'employeeCard').mockReturnValue(staffCard)
      offer('id-1', 'wallet-1', '2026-11-01', null)
      const member = (service as any).build('org-1', row)
      expect(member.cards.map((card: any) => card.kind)).toEqual(['employee'])
      expect(member.summary).toBe('ready')
    })

    it('includes the identity card on the multi-organisation edition', () => {
      setEditionStaffCardSignsIn(false)
      jest.spyOn(service as any, 'employeeCard').mockReturnValue(staffCard)
      offer('id-1', 'wallet-1', '2026-11-01', null)
      const member = (service as any).build('org-1', row)
      expect(member.cards.map((card: any) => [card.kind, card.state])).toEqual([
        ['identity', 'waiting'],
        ['employee', 'accepted'],
      ])
      expect(member.summary).not.toBe('ready')
    })
  })
})
