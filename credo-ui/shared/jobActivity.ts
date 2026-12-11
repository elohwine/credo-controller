/**
 * How long the "job sign-off saved" success stays up before the app moves on. Long enough to read
 * and to see the animation play out; there is always an explicit Close.
 */
export const JOB_SIGNOFF_REDIRECT_DELAY_MS = 15000

/** Your own activity, with the share you just made for this job open. */
export function jobActivityPath(runId: string): string {
  return `/activity?${new URLSearchParams({ lens: 'personal', ref: runId }).toString()}`
}

/**
 * After a sign-off: someone who works inside the organisation (an owner, admin or manager with the
 * organisation open) stays on the job; a worker who only holds a pass for this one job is taken to
 * their own activity, where the exact summary of the workflow is kept for their audit.
 */
export function signOffStaysOnJob(access: { orgContext: boolean; taskPass: boolean }): boolean {
  return access.orgContext && !access.taskPass
}

/** What closing the success screen does, in the words shown under the animation. */
export function signOffNext(staysOnJob: boolean, seconds: number): string {
  return staysOnJob
    ? `Back to the job in ${seconds}…`
    : `Opening your job summary in ${seconds}…`
}
