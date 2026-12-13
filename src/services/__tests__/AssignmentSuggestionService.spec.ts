import 'reflect-metadata'

import { jest } from '@jest/globals'

import { assignmentSuggestionService } from '../AssignmentSuggestionService'
import { attendanceService } from '../AttendanceService'
import { jobDashboardSettingsService } from '../JobDashboardSettingsService'
import { leaveService } from '../LeaveService'
import { operationsRegisterService } from '../OperationsRegisterService'

const ORG = 'org-sgk'
const TODAY = new Date().toISOString().slice(0, 10)

// Nottingham-ish site; Derby is ~20 km away, Leicester ~40 km, Leeds ~110 km.
const SITE = { latitude: 52.9548, longitude: -1.1581 }
const DERBY = { latitude: 52.9225, longitude: -1.4746 }
const LEEDS = { latitude: 53.8008, longitude: -1.5491 }

const person = (userId: string, name: string, skills: string[] = []) =>
  ({ userId, name, role: 'member', skills, openJobs: 0 }) as any

function job(
  runId: string,
  assigneeId: string,
  location: string,
  scheduledDate = TODAY,
  storeNumber?: string,
) {
  return { runId, assigneeId, location, scheduledDate, category: 'assigned', storeNumber } as any
}

describe('AssignmentSuggestionService', () => {
  beforeEach(() => {
    jest.spyOn(operationsRegisterService, 'listStores').mockReturnValue([
      { storeNumber: '2153', name: 'Store', address: 'Resolution Road', postcode: 'NG1 1AA' } as any,
    ])
    jest.spyOn(operationsRegisterService, 'listAttendants').mockReturnValue([
      person('u-away', 'Amos', ['signage']),
      person('u-clock', 'Blessing', ['Signage']),
      person('u-job', 'Chipo'),
      person('u-none', 'Dumisani'),
      person('u-busy', 'Edith'),
      person('u-out', 'Farai'),
    ])
    jest.spyOn(leaveService, 'awayOn').mockReturnValue(new Map([['u-away', 'sick']]))
    jest.spyOn(attendanceService, 'dayClockPoints').mockReturnValue(
      new Map([
        ['u-clock', { clockInAt: `${TODAY}T07:40:00.000Z`, lat: DERBY.latitude, lng: DERBY.longitude }],
        ['u-out', { clockInAt: `${TODAY}T06:00:00.000Z`, clockOutAt: `${TODAY}T12:30:00.000Z`, lat: 52.95, lng: -1.15 }],
      ]),
    )
    jest.spyOn(operationsRegisterService, 'listJobs').mockReturnValue([
      job('r1', 'u-job', 'Leeds depot'),
      job('b1', 'u-busy', 'Leeds depot'),
      job('b2', 'u-busy', 'Leeds depot'),
      job('b3', 'u-busy', 'Leeds depot'),
      job('x1', 'u-none', 'Elsewhere', '2020-01-01'),
    ])
    jest.spyOn(jobDashboardSettingsService, 'placeOf').mockImplementation(async (_org: string, address: string) => {
      if (address.includes('Resolution Road')) return SITE
      if (address === 'Leeds depot') return LEEDS
      return undefined
    })
  })

  afterEach(() => jest.restoreAllMocks())

  it('lists nearest first regardless of Free/Busy/Away; status stays on the row for decisions', async () => {
    const result = await assignmentSuggestionService.suggest(ORG, { storeNumber: '2153', need: 'signage' })
    expect(result.site?.found).toBe(true)
    // Blessing (~20 km) before Leeds (~110 km); clocked-out Farai has no live point → unknown, last by name.
    expect(result.suggestions.map((s) => s.userId)).toEqual([
      'u-clock',
      'u-job',
      'u-busy',
      'u-away',
      'u-none',
      'u-out',
    ])

    const clock = result.suggestions.find((s) => s.userId === 'u-clock')!
    const busy = result.suggestions.find((s) => s.userId === 'u-busy')!
    const out = result.suggestions.find((s) => s.userId === 'u-out')!
    const unknown = result.suggestions.find((s) => s.userId === 'u-none')!
    expect(clock).toMatchObject({ status: 'free', basis: 'clock-in', skillMatch: true })
    expect(clock.distanceKm).toBeGreaterThan(15)
    expect(clock.distanceKm).toBeLessThan(30)
    expect(busy).toMatchObject({ status: 'busy', openJobsThatDay: 3 })
    expect(busy.distanceKm).toBeGreaterThan(90)
    expect(out).toMatchObject({ status: 'away', basis: 'unknown' })
    expect(out.distanceKm).toBeUndefined()
    expect(unknown).toMatchObject({ status: 'free', basis: 'unknown' })
    expect(unknown.reasons).toContain('Location unknown')
  })

  it('still lists everyone, by name, when the site cannot be placed', async () => {
    jest.spyOn(jobDashboardSettingsService, 'placeOf').mockResolvedValue(undefined)
    const result = await assignmentSuggestionService.suggest(ORG, { location: 'Nowhere in particular' })
    expect(result.site).toMatchObject({ found: false })
    expect(result.suggestions.every((s) => s.basis === 'unknown')).toBe(true)
    expect(result.suggestions.map((s) => s.name)).toEqual(
      ['Amos', 'Blessing', 'Chipo', 'Dumisani', 'Edith', 'Farai'].sort((a, b) => a.localeCompare(b)),
    )
  })

  it("still uses today's clock-in for distance when the job is booked for another day", async () => {
    const result = await assignmentSuggestionService.suggest(ORG, { storeNumber: '2153', date: '2030-01-01' })
    expect(result.suggestions.find((s) => s.userId === 'u-clock')).toMatchObject({
      basis: 'clock-in',
      clockedIn: true,
    })
    expect(result.suggestions.find((s) => s.userId === 'u-clock')?.distanceKm).toBeGreaterThan(15)
  })

  it('ranks Busy near ahead of Free far; status does not set order', async () => {
    const HARARE = { latitude: -17.8292, longitude: 31.0522 }
    const HARARE_NEAR = { latitude: -17.83, longitude: 31.05 }
    const HARARE_FAR = { latitude: -17.9, longitude: 31.2 }
    jest.spyOn(operationsRegisterService, 'listAttendants').mockReturnValue([
      person('u-busy-near', 'Busy Near'),
      person('u-free-far', 'Free Far'),
      person('u-free-near', 'Free Near'),
      person('u-away', 'Away'),
    ])
    jest.spyOn(leaveService, 'awayOn').mockReturnValue(new Map([['u-away', 'leave']]))
    jest.spyOn(attendanceService, 'dayClockPoints').mockReturnValue(
      new Map([
        ['u-free-near', { clockInAt: `${TODAY}T07:00:00.000Z`, lat: HARARE_NEAR.latitude, lng: HARARE_NEAR.longitude }],
        ['u-free-far', { clockInAt: `${TODAY}T07:00:00.000Z`, lat: HARARE_FAR.latitude, lng: HARARE_FAR.longitude }],
        ['u-busy-near', { clockInAt: `${TODAY}T07:00:00.000Z`, lat: HARARE_NEAR.latitude, lng: HARARE_NEAR.longitude }],
      ]),
    )
    jest.spyOn(operationsRegisterService, 'listJobs').mockReturnValue([
      job('b1', 'u-busy-near', 'Samora Machel Avenue, Harare'),
      job('b2', 'u-busy-near', 'Samora Machel Avenue, Harare'),
      job('b3', 'u-busy-near', 'Samora Machel Avenue, Harare'),
    ])
    jest.spyOn(jobDashboardSettingsService, 'placeOf').mockImplementation(async (_org: string, address: string) => {
      if (address.toLowerCase().includes('harare')) return HARARE
      return undefined
    })
    jest.spyOn(operationsRegisterService, 'listStores').mockReturnValue([])

    const result = await assignmentSuggestionService.suggest(ORG, { location: '123 Samora Machel Avenue, Harare' })
    expect(result.site?.found).toBe(true)
    // Both near people before Free far; already-at-store / name breaks the near tie (Busy Near before Free Near by name? Busy Near vs Free Near - B before F)
    expect(result.suggestions.map((s) => s.userId)).toEqual(['u-busy-near', 'u-free-near', 'u-free-far', 'u-away'])
    expect(result.suggestions[0].distanceKm!).toBeLessThan(result.suggestions[2].distanceKm!)
    expect(result.suggestions[0].status).toBe('busy')
    expect(result.suggestions[1].status).toBe('free')
  })

  it('boosts a worker already booked at the same store when distance is equal or unknown', async () => {
    jest.spyOn(operationsRegisterService, 'listAttendants').mockReturnValue([
      person('u-onsite', 'On Site'),
      person('u-other', 'Other'),
    ])
    jest.spyOn(leaveService, 'awayOn').mockReturnValue(new Map())
    jest.spyOn(attendanceService, 'dayClockPoints').mockReturnValue(new Map())
    jest.spyOn(operationsRegisterService, 'listJobs').mockReturnValue([
      job('r1', 'u-onsite', 'Resolution Road, NG1 1AA', TODAY, '2153'),
    ])
    jest.spyOn(jobDashboardSettingsService, 'placeOf').mockResolvedValue(undefined)

    const result = await assignmentSuggestionService.suggest(ORG, { storeNumber: '2153' })
    expect(result.suggestions.map((s) => s.userId)).toEqual(['u-onsite', 'u-other'])
    expect(result.suggestions[0]).toMatchObject({ alreadyAtStore: true })
    expect(result.suggestions[0].reasons).toContain('Already booked at this store today')
    expect(result.suggestions[1].alreadyAtStore).toBeFalsy()
  })
})
