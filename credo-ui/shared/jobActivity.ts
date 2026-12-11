/**
 * How long the "job sign-off saved" success stays up before the app moves on. Long enough to read
 * and to see the animation play out; there is always an explicit Close.
 */
export const JOB_SIGNOFF_REDIRECT_DELAY_MS = 15000

/** Your own activity, with the share you just made for this job open. */
export function jobActivityPath(runId: string): string {
  return `/activity?${new URLSearchParams({ lens: 'personal', ref: runId }).toString()}`
}

/** Roles that run jobs from the office: they go back to the job after a sign-off. Everyone else is the person doing the work. */
const OFFICE_ROLES = new Set(['owner', 'admin', 'manager', 'dispatcher', 'accountant', 'finance']);

/** The person's role in the organisation, read from the organisation session token (no check: the server checks). */
export function orgRoleOfToken(token?: string | null): string | undefined {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return undefined;
    const json = typeof atob === 'function'
      ? decodeURIComponent(
          atob(part.replace(/-/g, '+').replace(/_/g, '/'))
            .split('')
            .map((char) => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`)
            .join(''),
        )
      : '';
    const role = String(JSON.parse(json)?.orgRole || '').trim().toLowerCase();
    return role || undefined;
  } catch {
    return undefined;
  }
}

/**
 * After a sign-off or a close: someone who runs jobs from the organisation (an owner, admin or manager with
 * the organisation open) stays on the job; the worker who did the job, or anyone holding a pass for this one
 * job, is taken to their own activity, where the exact summary of the workflow is kept for their audit.
 * When the role is not known the older rule applies: the organisation being open is enough to stay.
 */
export function signOffStaysOnJob(access: { orgContext: boolean; taskPass: boolean; orgRole?: string }): boolean {
  if (!access.orgContext || access.taskPass) return false;
  const role = String(access.orgRole || '').trim().toLowerCase();
  return !role || OFFICE_ROLES.has(role);
}

/** What closing the success screen does, in the words shown under the animation. */
export function signOffNext(staysOnJob: boolean, seconds: number): string {
  return staysOnJob
    ? `Back to the job in ${seconds}…`
    : `Opening your job summary in ${seconds}…`
}
