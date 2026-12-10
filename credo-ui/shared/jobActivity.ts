export const JOB_SIGNOFF_REDIRECT_DELAY_MS = 3000

export function jobActivityPath(runId: string): string {
  return `/activity?${new URLSearchParams({ ref: runId }).toString()}`
}
