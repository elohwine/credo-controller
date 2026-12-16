/** What a person reads while a staff-card step finishes, in order. Same on portal and phone. */
export const SHARE_STEP_PHASES = {
  sharing: 'Sharing your staff card…',
  checking: 'Checking your staff card…',
  finishing: 'Saving this step on the job…',
} as const

export type ShareStepPhase = keyof typeof SHARE_STEP_PHASES

export const SHARE_STEP_PERCENT: Record<ShareStepPhase, number> = {
  sharing: 33,
  checking: 66,
  finishing: 90,
}
