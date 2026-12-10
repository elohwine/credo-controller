/**
 * GET routes whose controllers never read `request.agent` (checked: WorkflowController uses it only
 * in POST runs/{runId}/proof/request; OrganizationController and AuditController not at all).
 * A route added here must not read `request.agent`, which stays unset.
 */
const WALLETLESS_READS: RegExp[] = [
  /^\/workflows\/runs(\/|$)/,
  /^\/api\/organizations\/[^/]+\/members$/,
  /^\/api\/organizations\/[^/]+\/workflows\/actors$/,
  /^\/api\/audit\/(activity|logs)(\/|$)/,
]

export function readsWithoutWallet(request: { method?: string; originalUrl?: string; url?: string }): boolean {
  if (String(request.method || '').toUpperCase() !== 'GET') return false
  const path = String(request.originalUrl || request.url || '').split('?')[0]
  return WALLETLESS_READS.some((pattern) => pattern.test(path))
}
