import { decodeJwtPayload } from './jwt'

describe('decodeJwtPayload', () => {
  it('decodes URL-safe JWT payloads containing UTF-8 data', () => {
    const expected = { tenantId: 'org-123', name: 'Organisation ¾', orgRole: 'field_worker' }
    const payload = Buffer.from(JSON.stringify(expected)).toString('base64url')

    expect(payload).toMatch(/[-_]/)
    expect(decodeJwtPayload(`header.${payload}.signature`)).toEqual(expected)
  })

  it('returns null for malformed JWT payloads', () => {
    expect(decodeJwtPayload('header.not-json.signature')).toBeNull()
  })
})
