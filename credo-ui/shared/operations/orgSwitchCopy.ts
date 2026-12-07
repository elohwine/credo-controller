/**
 * The words of the "open for your organisation" step, shared by the phone inbox and the website
 * inbox so a worker reads the same thing on both. Re-exported from `uxCopy.ts` (phone) and
 * `financeStages.ts` (website).
 */

export type OrgSwitchPurpose = 'job' | 'requisition' | 'payable' | 'collection' | 'request'

/** What the person is about to open, shown in the prompt so they know the step before agreeing. */
export type OrgSwitchDetail = { title?: string; step?: string; explanation?: string }

export const ORG_SWITCH_TITLE = 'Open for your organisation'

export const ORG_SWITCH_RETURN_LINE = 'You return to your personal inbox when you close or leave this task.'

export const ORG_SWITCH_COPY: Record<OrgSwitchPurpose, { banner: string; action: string }> = {
  job: { banner: 'This job belongs to an organization you work with.', action: 'open this job' },
  requisition: { banner: 'This approval is for an organization you work with.', action: 'open this request' },
  payable: { banner: 'This payment is for an organization you work with.', action: 'open this payment' },
  collection: { banner: 'This collection is for an organization you work with.', action: 'open this collection' },
  request: { banner: 'This item is for an organization you work with.', action: 'open it' },
}

/** The line under a job card once it is open: the step is done inside the job, not here. */
export const JOB_OPEN_HINT = 'Open the job to see every step, what is done and who each step waits on.'

// ── What a field job step asks of the person, shown before they open the job ───────────────

const FIELD_STEP_EXPLANATION: Record<string, string> = {
  'Choose who does the job': 'Pick the worker who will go to the site. They get the job in their inbox.',
  'Start the job': 'Tell the organisation you are taking the job and heading out. Nothing is charged yet.',
  'Confirm arrival': 'When you reach the site, confirm you are there. Your phone location is saved with the job.',
  'Site check': 'Look over the site and note what you find: access, the state of the area and anything that changes the work.',
  'Safety check': 'List any hazards and say whether it is safe to start. If it is not safe, the job stops until the organisation sorts it out.',
  'Add photos': 'Take the photos the job asks for (before or after the work). Each photo is saved on the phone first, so a bad signal does not lose it.',
  'Add receipts': 'Photograph the receipts for materials you bought so they can be paid back.',
  'Review work': 'Check the photos and notes from the worker and accept the work or send it back.',
  'Close the job': 'The worker on the job confirms with their staff card that the work is finished. The completion email then marks it done.',
  'Sort out the safety hold': 'The worker stopped because the site was not safe. Fix the problem, then mark it resolved so the worker can carry on.',
  'Sign off job': 'Confirm the job is finished so payment can go ahead.',
  'Release worker payout': 'Pay the worker for the finished job.',
  'Release payment': 'Release the payment for the finished job.',
}

/** A plain sentence on what the named step asks the person to do; undefined when there is none. */
export function fieldStepExplanation(stepLabel: string | undefined): string | undefined {
  if (!stepLabel) return undefined
  return FIELD_STEP_EXPLANATION[stepLabel]
}
