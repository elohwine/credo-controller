import { JOB_SIGNOFF_REDIRECT_DELAY_MS, jobActivityPath } from '../credo-ui/shared/jobActivity'

describe('job sign-off activity redirect', () => {
  it('opens the job activity summary without carrying organization context', () => {
    const url = new URL(jobActivityPath('job/run 42'), 'https://example.test')

    expect(url.pathname).toBe('/activity')
    expect(url.searchParams.get('ref')).toBe('job/run 42')
    expect(url.searchParams.has('orgTenantId')).toBe(false)
  })

  it('opens your own activity, where the share for the job opens, after six seconds (2026-12-10)', () => {
    const url = new URL(jobActivityPath('run-7'), 'https://example.test')
    expect(url.searchParams.get('lens')).toBe('personal')
    expect(JOB_SIGNOFF_REDIRECT_DELAY_MS).toBe(6000)
  })
})
