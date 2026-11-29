/**
 * Leave kinds and working-day counting, shared by the server and both apps so a request shows the
 * same number of days everywhere and the balance comes off by that number.
 */

export type LeaveType = 'annual' | 'sick' | 'maternity' | 'paternity' | 'family' | 'study' | 'unpaid' | 'other'

/** Leave kinds a person can pick. The key is stored; the label is shown. Only annual leave uses up the allowance. */
export const LEAVE_TYPES: Array<{ value: LeaveType; label: string }> = [
  { value: 'annual', label: 'Annual leave' },
  { value: 'sick', label: 'Sick leave' },
  { value: 'maternity', label: 'Maternity leave' },
  { value: 'paternity', label: 'Paternity leave' },
  { value: 'family', label: 'Family or compassionate' },
  { value: 'study', label: 'Study leave' },
  { value: 'unpaid', label: 'Unpaid leave' },
  { value: 'other', label: 'Other' },
]

export const LEAVE_TYPE_VALUES = LEAVE_TYPES.map((entry) => entry.value) as [LeaveType, ...LeaveType[]]

export function leaveTypeLabel(value: unknown): string {
  return LEAVE_TYPES.find((entry) => entry.value === value)?.label || 'Leave'
}

export function usesAllowance(leaveType: unknown): boolean {
  return leaveType === 'annual'
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Working days from `start` to `end`, both included: Monday to Friday, less bank holidays.
 * A half day off at the start or the end takes half a day off the count.
 */
export function countWorkingDays(
  start: string,
  end: string,
  options: { holidays?: Iterable<string>; halfDayStart?: boolean; halfDayEnd?: boolean } = {},
): number {
  if (!DATE.test(start) || !DATE.test(end) || end < start) return 0
  const holidays = new Set(options.holidays || [])
  const isWorkingDay = (date: string) => {
    const day = new Date(`${date}T00:00:00Z`).getUTCDay()
    return day !== 0 && day !== 6 && !holidays.has(date)
  }
  let days = 0
  const cursor = new Date(`${start}T00:00:00Z`)
  const last = new Date(`${end}T00:00:00Z`)
  for (let i = 0; cursor <= last && i < 400; i++) {
    if (isWorkingDay(cursor.toISOString().slice(0, 10))) days += 1
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  if (options.halfDayStart && isWorkingDay(start)) days -= 0.5
  if (options.halfDayEnd && end !== start && isWorkingDay(end)) days -= 0.5
  return Math.max(0, days)
}

/** "1 day", "2.5 days". */
export function dayWord(days: number): string {
  return `${days} day${days === 1 ? '' : 's'}`
}
