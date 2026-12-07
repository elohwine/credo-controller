export const FIELD_BRANCH_OPTIONS = ['Peterborough', 'Luton', 'Exeter', 'LDK', 'Avonmouth', 'Wednesbury']

export const FIELD_PRIORITY_OPTIONS = [
  { value: 'urgent', label: 'Urgent' },
  { value: 'out_of_hours', label: 'Out of hours' },
  { value: 'normal', label: 'Normal' },
]

/** Used until the organisation's own problem types load. Same list as `DEFAULT_PROBLEM_TYPES` on the server. */
export const FIELD_PROBLEM_TYPES = [
  'Plumbing',
  'Electrical',
  'Painting',
  'HVAC',
  'General maintenance',
  'Cleaning',
  'High level cleaning',
  'Litter picking',
  'Other',
]

/**
 * What kind of purchase order the job is. A reactive job answers a request or a call-out (most emailed
 * jobs). A PPM job is planned preventive maintenance, usually booked by hand. A job without one is reactive.
 */
export const JOB_ORDER_TYPES = [
  { value: 'reactive', label: 'Reactive (a request or call-out)' },
  { value: 'ppm', label: 'PPM (planned preventive maintenance)' },
]

/** The badge for a job's order type, or nothing for a reactive job. */
export function jobOrderTypeBadge(input: { orderType?: unknown } | null | undefined): string | undefined {
  return String(input?.orderType || '').toLowerCase() === 'ppm' ? 'PPM' : undefined
}
