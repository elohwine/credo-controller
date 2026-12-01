import { formatMailTime, formatUkTime, mailboxClock, originalMailStamp } from '../mailClock'

describe('mailbox clock', () => {
  it('reads a UK mailbox as UK time, and names UTC for any other address', () => {
    expect(mailboxClock('info@sgkconstruction.co.uk')).toEqual({ timeZone: 'Europe/London', label: 'UK time' })
    expect(mailboxClock('jobs@example.com')).toEqual({ timeZone: 'UTC', label: 'UTC' })
  })

  it('keeps the zone written on the email', () => {
    expect(originalMailStamp('Sun, 29 Nov 2026 16:29:11 -0800')).toBe('2026-11-29T16:29:11-08:00')
    expect(originalMailStamp('Mon, 30 Nov 2026 09:15:00 +0000')).toBe('2026-11-30T09:15:00+00:00')
    expect(originalMailStamp('Mon, 30 Nov 2026 09:15:00 GMT')).toBe('2026-11-30T09:15:00+00:00')
    expect(originalMailStamp('no zone here')).toBeUndefined()
  })

  it('shows the original clock when the email has one, and UK time for a UTC instant', () => {
    expect(formatMailTime('2026-11-29T16:29:11-08:00', mailboxClock('info@sgkconstruction.co.uk'))).toBe(
      '29 Nov 2026, 16:29 (UTC-8)',
    )
    expect(formatMailTime('2026-11-29T19:51:00.000Z', mailboxClock('info@sgkconstruction.co.uk'))).toBe(
      '29 Nov 2026, 19:51 (UK time)',
    )
    expect(formatMailTime('2026-11-29T19:51:00+00:00', mailboxClock('info@sgkconstruction.co.uk'))).toBe(
      '29 Nov 2026, 19:51 (UK time)',
    )
  })

  it('shows a job email time on the UK clock, including a stamp that arrived with another offset', () => {
    expect(formatUkTime('2026-11-30T16:17:00.000Z')).toBe('30 Nov 2026, 16:17 (UK time)')
    expect(formatUkTime('2026-11-30 10:55:59')).toBe('30 Nov 2026, 10:55 (UK time)')
    expect(formatUkTime('2026-06-15T12:00:00.000Z')).toBe('15 Jun 2026, 13:00 (UK time)')
    expect(formatUkTime('2026-11-29T16:29:11-08:00')).toBe('30 Nov 2026, 00:29 (UK time)')
  })
})
