import { readsWithoutWallet } from '../src/utils/walletlessReads'

/**
 * 2026-12-10: reading a job, the team and the activity log opens no wallet session (speed).
 * Anything that writes, or proves with a card, still gets the caller's wallet.
 */
describe('reads that open no wallet session', () => {
  const get = (url: string) => ({ method: 'GET', originalUrl: url, url })

  it('skips the wallet for job, team and activity reads', () => {
    expect(readsWithoutWallet(get('/workflows/runs'))).toBe(true)
    expect(readsWithoutWallet(get('/workflows/runs/run-1?view=light'))).toBe(true)
    expect(readsWithoutWallet(get('/workflows/runs/summaries?ids=a,b'))).toBe(true)
    expect(readsWithoutWallet(get('/workflows/runs/run-1/files/evidenceBefore.photoUri'))).toBe(true)
    expect(readsWithoutWallet(get('/api/organizations/org-1/members'))).toBe(true)
    expect(readsWithoutWallet(get('/api/organizations/org-1/workflows/actors'))).toBe(true)
    expect(readsWithoutWallet(get('/api/audit/activity/run-1/paged'))).toBe(true)
  })

  it('keeps the wallet for writes, proofs and wallet routes', () => {
    expect(readsWithoutWallet({ method: 'POST', originalUrl: '/workflows/runs/run-1/proof/request', url: '' })).toBe(false)
    expect(readsWithoutWallet({ method: 'POST', originalUrl: '/workflows/runs/run-1/resume', url: '' })).toBe(false)
    expect(readsWithoutWallet(get('/api/wallet/activity'))).toBe(false)
    expect(readsWithoutWallet(get('/api/organizations/org-1'))).toBe(false)
    expect(readsWithoutWallet(get('/workflows/actions/available'))).toBe(false)
  })
})
