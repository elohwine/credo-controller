import { JOB_SIGNOFF_REDIRECT_DELAY_MS, jobActivityPath, orgRoleOfToken, signOffStaysOnJob } from '../credo-ui/shared/jobActivity'

describe('job sign-off activity redirect', () => {
  it('opens the job activity summary without carrying organization context', () => {
    const url = new URL(jobActivityPath('job/run 42'), 'https://example.test')

    expect(url.pathname).toBe('/activity')
    expect(url.searchParams.get('ref')).toBe('job/run 42')
    expect(url.searchParams.has('orgTenantId')).toBe(false)
  })

  it('opens your own activity, where the share for the job opens, after fifteen seconds (2026-12-10, 15 s since f9ecb5fe)', () => {
    const url = new URL(jobActivityPath('run-7'), 'https://example.test')
    expect(url.searchParams.get('lens')).toBe('personal')
    expect(JOB_SIGNOFF_REDIRECT_DELAY_MS).toBe(15000)
  })
})

describe('who stays on the job after a staff-card step (2026-12-11)', () => {
  const tokenFor = (orgRole: string) =>
    `x.${Buffer.from(JSON.stringify({ orgRole })).toString('base64url')}.y`

  it('reads the organisation role from the token and never throws on a bad one', () => {
    expect(orgRoleOfToken(tokenFor('worker'))).toBe('worker')
    expect(orgRoleOfToken('not-a-token')).toBeUndefined()
    expect(orgRoleOfToken(undefined)).toBeUndefined()
  })

  it('office roles stay on the job; a field worker goes to the activity summary', () => {
    expect(signOffStaysOnJob({ orgContext: true, taskPass: false, orgRole: 'owner' })).toBe(true)
    expect(signOffStaysOnJob({ orgContext: true, taskPass: false, orgRole: 'dispatcher' })).toBe(true)
    expect(signOffStaysOnJob({ orgContext: true, taskPass: false, orgRole: 'worker' })).toBe(false)
    expect(signOffStaysOnJob({ orgContext: true, taskPass: true, orgRole: 'owner' })).toBe(false)
    expect(signOffStaysOnJob({ orgContext: false, taskPass: false })).toBe(false)
  })
})
