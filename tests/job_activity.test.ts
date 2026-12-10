import { jobActivityPath } from '../credo-ui/shared/jobActivity'

describe('job sign-off activity redirect', () => {
  it('opens the job activity summary without carrying organization context', () => {
    const url = new URL(jobActivityPath('job/run 42'), 'https://example.test')

    expect(url.pathname).toBe('/activity')
    expect(url.searchParams.get('ref')).toBe('job/run 42')
    expect(url.searchParams.has('orgTenantId')).toBe(false)
  })
})
