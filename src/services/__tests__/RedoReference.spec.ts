import { earlierVisits, lastFailedVisitLine, nextRedoReference, redoBaseOf, redoNumberOf } from '../../config/failedVisit'

describe('redo references and earlier visits', () => {
  it('numbers a job booked again _2, then _3', () => {
    expect(redoBaseOf('1199_2')).toBe('1199')
    expect(redoNumberOf('1199')).toBe(1)
    expect(redoNumberOf('1199_3')).toBe(3)
    expect(nextRedoReference('1199', ['1199'])).toBe('1199_2')
    expect(nextRedoReference('1199', ['1199', '1199_2', '5000_4'])).toBe('1199_3')
    expect(nextRedoReference('1199', ['1199-extra'])).toBe('1199_2')
  })

  it('lists failed visits and earlier bookings of the same job, oldest first', () => {
    const visits = earlierVisits({
      runId: 'run-3',
      reference: '1199_3',
      storeNumber: '42',
      state: {
        failedVisits: [
          { id: 'v1', reason: 'store_closed', note: 'Shutters down', at: '2026-12-01T09:00:00Z', status: 'rebooked', rebookedFor: '2026-12-03' },
        ],
      },
      jobs: [
        { id: 'run-1', reference: '1199', storeNumber: '42', category: 'failed', createdAt: '2026-11-28T08:00:00Z', description: 'Fit sign' },
        { id: 'run-2', reference: '1199_2', storeNumber: '42', category: 'cancelled', createdAt: '2026-12-02T08:00:00Z' },
        { id: 'run-3', reference: '1199_3', storeNumber: '42', category: 'active', createdAt: '2026-12-05T08:00:00Z' },
        { id: 'other', reference: '1199_2', storeNumber: '77', category: 'failed', createdAt: '2026-12-02T08:00:00Z' },
      ],
    })
    expect(visits.map((v) => v.key)).toEqual(['job:run-1', 'failed:v1', 'job:run-2'])
    expect(visits[1].title).toBe('Store closed')
    expect(visits[1].detail).toContain('Booked again for 2026-12-03')
    expect(visits[0].detail).toBe('Could not be finished · Fit sign')
    // Earlier bookings carry jobId so Related / Earlier visits can Open that job.
    expect(visits.filter((v) => v.key.startsWith('job:')).map((v) => v.jobId)).toEqual(['run-1', 'run-2'])
    expect(visits[1].jobId).toBeUndefined()
  })

  it('prefers the earlier job\'s failed-visit reason and note over the register category', () => {
    const visits = earlierVisits({
      runId: 'run-2',
      reference: '1199_2',
      storeNumber: '42',
      state: {},
      jobs: [
        {
          id: 'run-1',
          reference: '1199',
          storeNumber: '42',
          category: 'failed',
          createdAt: '2026-11-28T08:00:00Z',
          description: 'Fit sign',
          lastFailedVisit: { reason: 'no_access', label: 'No access to the site', note: 'Key safe empty', at: '2026-11-28T10:00:00Z' },
        },
      ],
    })
    expect(visits).toHaveLength(1)
    expect(visits[0].detail).toBe('No access to the site · Key safe empty')
    expect(visits[0].at).toBe('2026-11-28T10:00:00Z')
    expect(lastFailedVisitLine(visits)).toBe('Last visit failed: No access to the site · Key safe empty')
  })

  it('shows nothing earlier for a first booking', () => {
    expect(earlierVisits({ runId: 'a', reference: '1199', storeNumber: '42', state: {}, jobs: [{ id: 'b', reference: '1199_2', storeNumber: '42' }] })).toEqual([])
  })
})
