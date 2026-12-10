/** How long the "card shared" success stays up before the app opens your activity. */
export const JOB_SIGNOFF_REDIRECT_DELAY_MS = 6000

/** Your own activity, with the share you just made for this job open. */
export function jobActivityPath(runId: string): string {
  return `/activity?${new URLSearchParams({ lens: 'personal', ref: runId }).toString()}`
}
