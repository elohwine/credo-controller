/** Portal TanStack Query keys — same scope idea as the phone (`sessionScope`). */

export function portalSessionScope(accountId: string | null, mode: 'personal' | 'org', orgId: string | null): string {
  const account = accountId || 'signed-out'
  return mode === 'org' && orgId ? `${account}|org:${orgId}` : `${account}|personal`
}

export const portalQueryKeys = {
  jobs: (scope: string, limit: number, taskRunId: string | null) =>
    [scope, 'jobs', limit, taskRunId || 'list'] as const,
  inbox: (scope: string) => [scope, 'inbox'] as const,
}

export const PORTAL_STALE_TIME = {
  jobs: 15_000,
  inbox: 15_000,
} as const
