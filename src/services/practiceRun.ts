/** A practice job is a real field job that never bills, pays, or counts. */

function asRecord(input: unknown): Record<string, unknown> | undefined {
  if (!input) return undefined
  if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input)
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined
    } catch {
      return undefined
    }
  }
  return typeof input === 'object' ? (input as Record<string, unknown>) : undefined
}

export function isPracticeInput(input: unknown): boolean {
  const record = asRecord(input)
  if (!record) return false
  return record.practice === true || record.practice === 1
}

/** A real job is always listed. A practice job is listed only for the person it was made for, or the worker on it. */
export function practiceVisibleTo(run: { input?: unknown }, userId?: string): boolean {
  const input = asRecord(run.input)
  if (!input || (input.practice !== true && input.practice !== 1)) return true
  if (!userId) return false
  return input.practiceFor === userId || input.assigneeId === userId || input.assigneeUserId === userId
}
