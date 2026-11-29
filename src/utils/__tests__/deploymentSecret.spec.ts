import { assertPersonalDataSecretsConfigured, PERSONAL_DATA_SECRETS } from '../deploymentSecret'

describe('deployment secret startup validation', () => {
  const originalEnv = process.env

  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: 'production' }
    for (const name of PERSONAL_DATA_SECRETS) delete process.env[name]
  })

  afterEach(() => {
    process.env = originalEnv
  })

  it('reports every missing secret together without exposing configured values', () => {
    process.env.JWT_SECRET = 'test-configured-value'
    expect(assertPersonalDataSecretsConfigured).toThrow(
      'Required deployment secrets are not set: CONTACT_HASH_PEPPER, PIN_SALT, PII_ENCRYPTION_KEY.',
    )
    expect(assertPersonalDataSecretsConfigured).not.toThrow(/test-configured-value/)
  })

  it('rejects whitespace-only secrets', () => {
    for (const name of PERSONAL_DATA_SECRETS) process.env[name] = 'test-secret'
    process.env.CONTACT_HASH_PEPPER = '   '
    expect(assertPersonalDataSecretsConfigured).toThrow('CONTACT_HASH_PEPPER')
  })

  it('allows production startup when all required secrets are configured', () => {
    for (const name of PERSONAL_DATA_SECRETS) process.env[name] = 'test-secret'
    expect(assertPersonalDataSecretsConfigured).not.toThrow()
  })

  it('preserves development startup without deployment secrets', () => {
    process.env.NODE_ENV = 'development'
    expect(assertPersonalDataSecretsConfigured).not.toThrow()
  })
})
