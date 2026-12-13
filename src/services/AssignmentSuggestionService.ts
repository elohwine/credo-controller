/**
 * Who could take a job at a site, nearest first.
 *
 * Reads what the system already knows: today's clock-in point, the sites of the jobs a person
 * already has that day, booked leave and sickness, and the skills on their staff record. There is
 * no live tracking: a person with none of those is listed last as "location unknown".
 *
 * Free / Busy / Away are shown for decision-making only — they do not set list order. Proximity
 * ranks first so the office can still pick a Busy worker already at the same store for another PO.
 */

import { OPEN_FIELD_JOB_CATEGORIES } from '../config/fieldJobCategory'

import { attendanceService } from './AttendanceService'
import { jobDashboardSettingsService, kilometresBetween } from './JobDashboardSettingsService'
import { leaveService } from './LeaveService'
import { operationsRegisterService, storeSiteLocation } from './OperationsRegisterService'

export type SuggestionBasis = 'clock-in' | 'job that day' | 'unknown'
export type SuggestionStatus = 'free' | 'busy' | 'away'

export interface AssignmentSuggestion {
  userId: string
  name: string
  role: string
  status: SuggestionStatus
  basis: SuggestionBasis
  /** Today only: they have clocked in (and are still in). Absent for another day. */
  clockedIn?: boolean
  /** Straight-line distance from where they are to the site, one decimal. */
  distanceKm?: number
  /** Why they are away or busy, and where the distance is measured from, in plain words. */
  reasons: string[]
  skills: string[]
  /** The job's needed skill is on their staff record. Absent when no skill was asked for. */
  skillMatch?: boolean
  openJobsThatDay: number
  /** They already have an open field job at this store on the booked day. */
  alreadyAtStore?: boolean
}

export interface AssignmentSuggestions {
  date: string
  site?: { address: string; found: boolean; approximate?: boolean }
  suggestions: AssignmentSuggestion[]
}

/** More than this many other jobs that day and a person is shown as busy. */
export const FREE_JOBS_PER_DAY = 2
/** Lookups allowed for places not yet remembered in one request (one second each). */
const SITE_LOOKUPS = 6
const WORKER_LOOKUPS = 4

const DATE = /^\d{4}-\d{2}-\d{2}$/

function hhmm(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(11, 16)
}

/** Words in the job's type and model that a skill on the staff record may name. */
function skillMatches(skills: string[], need?: string): boolean | undefined {
  const text = String(need || '').toLowerCase().trim()
  if (!text) return undefined
  return skills.some((skill) => {
    const name = skill.toLowerCase().trim()
    return Boolean(name) && (text.includes(name) || name.includes(text))
  })
}

function sameStore(left?: string | null, right?: string | null): boolean {
  const a = String(left || '')
    .replace(/^0+/, '')
    .trim()
  const b = String(right || '')
    .replace(/^0+/, '')
    .trim()
  return Boolean(a && b && a === b)
}

export class AssignmentSuggestionService {
  public async suggest(
    orgTenantId: string,
    input: { storeNumber?: string; location?: string; date?: string; excludeRunId?: string; need?: string },
  ): Promise<AssignmentSuggestions> {
    const date = DATE.test(String(input.date || '')) ? String(input.date) : new Date().toISOString().slice(0, 10)
    const today = new Date().toISOString().slice(0, 10)
    const storeNumber = String(input.storeNumber || '').trim()
    const store = storeNumber
      ? operationsRegisterService.listStores(orgTenantId).find((item) => item.storeNumber === storeNumber)
      : undefined
    const address = String(input.location || '').trim() || (store ? storeSiteLocation(store) || '' : '')
    const sitePoint = address
      ? await jobDashboardSettingsService.placeOf(orgTenantId, address, { lookups: SITE_LOOKUPS })
      : undefined

    const attendants = operationsRegisterService.listAttendants(orgTenantId)
    const away = leaveService.awayOn(orgTenantId, date)
    // Where people are now always comes from today's clock-in, even when the job is booked for
    // another day (New job often defaults Booked for to the next local morning while UTC is still
    // yesterday). Leave and "jobs that day" still use the job's date.
    const clock = attendanceService.dayClockPoints(orgTenantId, today)
    const jobs = operationsRegisterService
      .listJobs(orgTenantId)
      .filter((job) => job.runId !== input.excludeRunId && OPEN_FIELD_JOB_CATEGORIES.has(job.category))
    const lookups = { left: WORKER_LOOKUPS }

    const suggestions: AssignmentSuggestion[] = []
    for (const person of attendants) {
      const reasons: string[] = []
      const theirDay = jobs.filter((job) => job.assigneeId === person.userId && job.scheduledDate === date)
      const alreadyAtStore = Boolean(
        storeNumber && theirDay.some((job) => sameStore(job.storeNumber, storeNumber)),
      )
      let status: SuggestionStatus = 'free'

      const absence = away.get(person.userId)
      if (absence) {
        status = 'away'
        reasons.push(absence === 'sick' ? 'Off sick that day' : 'On leave that day')
      }
      const today_ = clock.get(person.userId) as
        | { clockInAt: string; clockOutAt?: string; lat?: number; lng?: number }
        | undefined
      if (date === today && today_?.clockOutAt) {
        status = 'away'
        reasons.push(`Clocked out at ${hhmm(today_.clockOutAt)}`)
      }
      if (date === today && !today_) reasons.push('Not clocked in yet')
      if (status !== 'away' && theirDay.length > FREE_JOBS_PER_DAY) status = 'busy'
      if (theirDay.length) reasons.push(`${theirDay.length} other job${theirDay.length === 1 ? '' : 's'} that day`)
      if (alreadyAtStore) reasons.push('Already booked at this store today')

      // Where they are: today's clock-in point, else the site of their nearest job on the booked day.
      if (today_ && !today_.clockOutAt && today_.lat === undefined) reasons.push('Clocked in without sharing a location')
      let basis: SuggestionBasis = 'unknown'
      let distanceKm: number | undefined
      if (sitePoint) {
        if (today_ && !today_.clockOutAt && today_.lat !== undefined && today_.lng !== undefined) {
          basis = 'clock-in'
          distanceKm = kilometresBetween(
            { latitude: today_.lat, longitude: today_.lng },
            { latitude: sitePoint.latitude, longitude: sitePoint.longitude },
          )
          reasons.push(`Clocked in at ${hhmm(today_.clockInAt)}`)
        } else {
          for (const job of theirDay) {
            const where = String(job.location || '').trim()
            if (!where) continue
            const place = await jobDashboardSettingsService.placeOf(orgTenantId, where, {
              lookups: lookups.left > 0 ? 1 : 0,
            })
            if (!place) continue
            lookups.left = Math.max(0, lookups.left - 1)
            const km = kilometresBetween(
              { latitude: place.latitude, longitude: place.longitude },
              { latitude: sitePoint.latitude, longitude: sitePoint.longitude },
            )
            if (distanceKm === undefined || km < distanceKm) {
              distanceKm = km
              basis = 'job that day'
            }
          }
          if (basis === 'job that day') reasons.push('Measured from the nearest job they already have that day')
        }
      }
      if (basis === 'unknown') reasons.push('Location unknown')

      const skillMatch = skillMatches(person.skills, input.need)
      suggestions.push({
        userId: person.userId,
        name: person.name,
        role: person.role,
        status,
        basis,
        clockedIn: Boolean(today_ && !today_.clockOutAt),
        ...(distanceKm !== undefined ? { distanceKm: Math.round(distanceKm * 10) / 10 } : {}),
        reasons,
        skills: person.skills,
        ...(skillMatch !== undefined ? { skillMatch } : {}),
        openJobsThatDay: theirDay.length,
        ...(alreadyAtStore ? { alreadyAtStore: true } : {}),
      })
    }

    // Proximity first; status is not a sort key. Same-store bookings beat equal distance.
    suggestions.sort(
      (a, b) =>
        (a.distanceKm === undefined ? 1 : 0) - (b.distanceKm === undefined ? 1 : 0) ||
        (a.distanceKm ?? 0) - (b.distanceKm ?? 0) ||
        Number(Boolean(b.alreadyAtStore)) - Number(Boolean(a.alreadyAtStore)) ||
        a.name.localeCompare(b.name),
    )
    return {
      date,
      ...(address
        ? { site: { address, found: Boolean(sitePoint), ...(sitePoint?.approximate ? { approximate: true } : {}) } }
        : {}),
      suggestions,
    }
  }
}

export const assignmentSuggestionService = new AssignmentSuggestionService()
