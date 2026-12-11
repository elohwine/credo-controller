import { createHash } from 'crypto'

import { DatabaseManager } from '../persistence/DatabaseManager'
import { operationsRegisterService, type JobSummary } from './OperationsRegisterService'

export const RESPONSE_PRIORITIES = ['urgent', 'out_of_hours', 'normal'] as const
export type ResponsePriority = (typeof RESPONSE_PRIORITIES)[number]

export type JobResponseTargets = Record<ResponsePriority, number | null>

export interface TodayMapJob {
  runId: string
  reference: string
  description: string
  storeNumber?: string
  location: string
  priority?: ResponsePriority
  latitude?: number
  longitude?: number
  /** Placed at the centre of the postcode district because the exact address was not found. */
  approximate?: boolean
  scheduledDate?: string
  /** Where the job stands (assigned, active, failed, …). */
  category?: string
}

export type MapScope = 'today' | 'open'

export interface ActivityPlace {
  latitude: number
  longitude: number
  /** Street and place, when a lookup could name the point. */
  name?: string
  /** The pin is the postcode centre, not a phone reading. */
  approximate?: boolean
}

export interface ActivityMapPlaces {
  places: ActivityPlace[]
  site?: ActivityPlace
}

export interface TodayJobsMap {
  date: string
  /** `today`: open jobs booked for today. `open`: every open job. */
  scope: MapScope
  jobs: TodayMapJob[]
  pendingLocations: number
  notFoundLocations: number
  /** Set when OpenStreetMap stopped answering part-way; the rest can be tried again shortly. */
  notice?: string
}

const EMPTY_TARGETS: JobResponseTargets = { urgent: null, out_of_hours: null, normal: null }
const MAX_GEOCODES_PER_REQUEST = 10
/** Each lookup waits a second (OpenStreetMap's limit), so this keeps one request under ~20 seconds. */
const MAX_LOOKUPS_PER_REQUEST = 18
const ONE_SECOND = 1000
/** A place not found earlier is tried again after this long, in case the address was corrected. */
const RETRY_NOT_FOUND_MS = 30 * 24 * 60 * 60 * 1000

const UK_POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*([0-9O][A-Z]{2})\b/i

/**
 * The searches to try for one job address, best first. Job addresses come from store lists and
 * emails ("2153 Lidl Ashby-de-la-Zouch, Resolution Road, Ashby-de-la-Zouch, LE65 1HW"): a store
 * number, a site name and a postcode the geocoder does not know make the whole text unmatched,
 * while "Resolution Road, Ashby-de-la-Zouch" is found. A UK postcode also limits the search to GB.
 */
export function geocodePlan(location: string): {
  queries: string[]
  countryCode?: string
  postcode?: string
  outcode?: string
} {
  const text = location.replace(/\s+/g, ' ').trim()
  const postcode = text.match(UK_POSTCODE)
  // Typed postcodes swap a zero for the letter O ("NR31 ODW"); the inward code always starts with a digit.
  const outcode = postcode?.[1].toUpperCase()
  const fullPostcode = postcode ? `${outcode} ${postcode[2].toUpperCase().replace(/^O/, '0')}` : undefined
  const parts: string[] = []
  for (const [index, raw] of text.split(',').entries()) {
    let part = raw
      .replace(UK_POSTCODE, '')
      .replace(/[.\s]+$/, '')
      .trim()
    // The store number leads the first part: "2153 Lidl …", "1007 - Great Bridge".
    if (index === 0) part = part.replace(/^\d{2,6}\s*[-–_:]?\s*/, '').trim()
    if (part && !parts.some((seen) => seen.toLowerCase() === part.toLowerCase())) parts.push(part)
  }
  const candidates = [
    parts.join(', '),
    parts.length > 2 ? parts.slice(-2).join(', ') : '',
    parts.length > 1 ? parts.slice(1).join(', ') : '',
    parts.length > 1 ? parts[parts.length - 1] : '',
  ]
  const queries = [...new Set(candidates.filter((query) => query.length >= 3))].slice(0, 3)
  return {
    queries: queries.length ? queries : [text],
    ...(postcode ? { countryCode: 'gb', postcode: fullPostcode, outcode } : {}),
  }
}

type Point = { latitude: number; longitude: number }

function validPoint(latitude: unknown, longitude: unknown): Point | undefined {
  const lat = Number(latitude)
  const lon = Number(longitude)
  return Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180
    ? { latitude: lat, longitude: lon }
    : undefined
}

export function kilometresBetween(a: Point, b: Point): number {
  const rad = Math.PI / 180
  const dLat = (b.latitude - a.latitude) * rad
  const dLon = (b.longitude - a.longitude) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}

/** A street search further than this from the postcode area is a same-named street elsewhere. */
const MAX_KM_FROM_POSTCODE_AREA = 25
/** A postcode points at a street, not the shop door, so the least distance that counts as on site. */
const SITE_MATCH_METERS = 250
/** Added to the phone's own reported error before a distance counts as too far. */
const SITE_MARGIN_METERS = 150

export interface SiteCheck {
  found: boolean
  address: string
  reason?: string
  distanceMeters?: number
  allowedMeters?: number
  atSite?: boolean
  approximate?: boolean
  site?: { latitude: number; longitude: number }
}

function normalizedLocation(location: string): string {
  return location.trim().replace(/\s+/g, ' ').toLowerCase()
}

function locationKey(location: string): string {
  return createHash('sha256').update(normalizedLocation(location)).digest('hex')
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class JobDashboardSettingsService {
  private lastGeocodeRequest = 0
  private geocodeQueue: Promise<void> = Promise.resolve()
  private placeNames = new Map<string, string | undefined>()

  private get db() {
    return DatabaseManager.getDatabase()
  }

  public responseTargets(orgTenantId: string): JobResponseTargets {
    const rows = this.db
      .prepare('SELECT priority, target_minutes AS targetMinutes FROM job_response_targets WHERE org_tenant_id = ?')
      .all(orgTenantId) as Array<{ priority: ResponsePriority; targetMinutes: number }>
    const targets = { ...EMPTY_TARGETS }
    for (const row of rows) {
      if (RESPONSE_PRIORITIES.includes(row.priority)) targets[row.priority] = Number(row.targetMinutes)
    }
    return targets
  }

  public saveResponseTargets(orgTenantId: string, input: Partial<JobResponseTargets>): JobResponseTargets {
    const save = this.db.transaction(() => {
      for (const priority of RESPONSE_PRIORITIES) {
        const value = input[priority]
        if (value === undefined || value === null || value === 0) {
          this.db
            .prepare('DELETE FROM job_response_targets WHERE org_tenant_id = ? AND priority = ?')
            .run(orgTenantId, priority)
          continue
        }
        const minutes = Number(value)
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) {
          throw new Error(`${priority.replace('_', ' ')} response target must be from 1 to 10080 minutes`)
        }
        this.db
          .prepare(
            `INSERT INTO job_response_targets (org_tenant_id, priority, target_minutes, updated_at)
           VALUES (?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(org_tenant_id, priority) DO UPDATE SET
             target_minutes = excluded.target_minutes, updated_at = CURRENT_TIMESTAMP`,
          )
          .run(orgTenantId, priority, minutes)
      }
    })
    save()
    return this.responseTargets(orgTenantId)
  }

  public todayJobsMap(orgTenantId: string, scope: MapScope = 'today'): TodayJobsMap {
    return this.mapForJobs(orgTenantId, operationsRegisterService.listJobs(orgTenantId), scope)
  }

  public async geocodeTodayJobs(
    orgTenantId: string,
    confirmed: boolean,
    requestedLimit?: number,
    scope: MapScope = 'today',
  ): Promise<TodayJobsMap> {
    if (confirmed !== true) throw new Error('Confirm sharing job locations with the map services before mapping them.')
    const limit = Math.max(
      1,
      Math.min(MAX_GEOCODES_PER_REQUEST, Math.trunc(Number(requestedLimit) || MAX_GEOCODES_PER_REQUEST)),
    )
    const jobs = operationsRegisterService.listJobs(orgTenantId).filter((job) => this.isMapJob(job, scope))
    const locations = [...new Set(jobs.map((job) => String(job.location || '').trim()).filter(Boolean))]
    const budget = { lookups: MAX_LOOKUPS_PER_REQUEST }
    let completed = 0
    let notice: string | undefined
    for (const location of locations) {
      if (completed >= limit || budget.lookups <= 0) break
      const key = locationKey(location)
      const cached = this.db
        .prepare('SELECT status, updated_at FROM job_map_geocodes WHERE org_tenant_id = ? AND location_key = ?')
        .get(orgTenantId, key) as { status: string; updated_at?: string } | undefined
      const stale =
        cached?.status === 'not_found' && Date.now() - Date.parse(`${cached.updated_at || ''}Z`) > RETRY_NOT_FOUND_MS
      if (cached && !stale) continue
      try {
        await this.geocodeOne(orgTenantId, key, location, budget)
      } catch {
        // A refusal or timeout says nothing about the address: keep it pending for the next try.
        notice = 'OpenStreetMap is not answering right now. Try the remaining locations again in a minute.'
        break
      }
      completed += 1
    }
    return { ...this.mapForJobs(orgTenantId, jobs, scope), ...(notice ? { notice } : {}) }
  }

  /** Today's open jobs, or every open job at any site (`open`). */
  private isMapJob(job: JobSummary, scope: MapScope): boolean {
    if (scope === 'open') return !['completed', 'reconciled', 'cancelled'].includes(job.category)
    return this.isTodayOpenJob(job)
  }

  private isTodayOpenJob(job: JobSummary): boolean {
    return (
      job.scheduledDate?.slice(0, 10) === new Date().toISOString().slice(0, 10) &&
      !['completed', 'reconciled', 'cancelled'].includes(job.category)
    )
  }

  private mapForJobs(orgTenantId: string, jobs: JobSummary[], scope: MapScope = 'today'): TodayJobsMap {
    const date = new Date().toISOString().slice(0, 10)
    const todayJobs = jobs.filter((job) => this.isMapJob(job, scope))
    const mapped: TodayMapJob[] = []
    const pending = new Set<string>()
    const notFound = new Set<string>()
    for (const job of todayJobs) {
      const location = String(job.location || '').trim()
      if (!location) continue
      const key = locationKey(location)
      const cached = this.db
        .prepare(
          `SELECT latitude, longitude, status FROM job_map_geocodes
          WHERE org_tenant_id = ? AND location_key = ?`,
        )
        .get(orgTenantId, key) as { latitude?: number; longitude?: number; status: string } | undefined
      if (!cached) {
        pending.add(key)
        continue
      }
      if (cached.status === 'not_found') {
        notFound.add(key)
        continue
      }
      if (Number.isFinite(cached.latitude) && Number.isFinite(cached.longitude)) {
        mapped.push({
          runId: job.runId,
          reference: job.reference,
          description: job.description,
          storeNumber: job.storeNumber,
          location,
          priority: job.priority,
          ...(job.scheduledDate ? { scheduledDate: job.scheduledDate.slice(0, 10) } : {}),
          category: job.category,
          latitude: Number(cached.latitude),
          longitude: Number(cached.longitude),
          ...(cached.status === 'approximate' ? { approximate: true } : {}),
        })
      }
    }
    return { date, scope, jobs: mapped, pendingLocations: pending.size, notFoundLocations: notFound.size }
  }

  private geocodeOne(orgTenantId: string, key: string, location: string, budget: { lookups: number }): Promise<void> {
    const request = this.geocodeQueue.then(() => this.performGeocode(orgTenantId, key, location, budget))
    this.geocodeQueue = request.then(
      () => undefined,
      () => undefined,
    )
    return request
  }

  private async performGeocode(
    orgTenantId: string,
    key: string,
    location: string,
    budget: { lookups: number },
  ): Promise<void> {
    const plan = geocodePlan(location)
    let point: Point | undefined
    let status: 'found' | 'approximate' | 'not_found' = 'not_found'
    // A UK postcode is the most exact thing on a job: postcodes.io (ONS open data) knows live
    // and retired codes. Street searches are a fallback and must land in the postcode's area.
    let area: Point | undefined
    if (plan.postcode && budget.lookups > 0) {
      budget.lookups -= 1
      point = await this.postcodeLookup(plan.postcode)
      if (!point && plan.outcode) area = await this.postcodeLookup(plan.outcode, true)
    }
    if (point) status = 'found'
    let tried = 0
    for (const query of point ? [] : plan.queries) {
      if (budget.lookups <= 0) break
      budget.lookups -= 1
      tried += 1
      const hit = await this.search(query, plan.countryCode)
      if (hit && (!area || kilometresBetween(hit, area) <= MAX_KM_FROM_POSTCODE_AREA)) {
        point = hit
        status = 'found'
        break
      }
    }
    if (!point && area) {
      point = area
      status = 'approximate'
    }
    // Out of lookups before every search was tried: leave it pending rather than call it unknown.
    if (!point && tried < plan.queries.length) return
    this.db
      .prepare(
        `INSERT OR REPLACE INTO job_map_geocodes
         (org_tenant_id, location_key, latitude, longitude, status, updated_at)
       VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      )
      .run(orgTenantId, key, point?.latitude ?? null, point?.longitude ?? null, status)
  }

  /** A UK postcode, or with `outcode` just its district ("LE65"), from postcodes.io. */
  private async postcodeLookup(code: string, outcode = false): Promise<Point | undefined> {
    const compact = encodeURIComponent(code.replace(/\s+/g, ''))
    const paths = outcode ? [`outcodes/${compact}`] : [`postcodes/${compact}`, `terminated_postcodes/${compact}`]
    for (const path of paths) {
      const response = await fetch(`https://api.postcodes.io/${path}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(10000),
      })
      if (response.status === 404) continue
      if (!response.ok) throw new Error(`Postcode lookup failed (${response.status})`)
      const body = (await response.json()) as { result?: { latitude?: number; longitude?: number } }
      const point = validPoint(body.result?.latitude, body.result?.longitude)
      if (point) return point
    }
    return undefined
  }

  /**
   * Names the places a job's photos and arrival were taken, and places the written site
   * when the phone shared no location. A UK point uses postcodes.io; anywhere else uses
   * OpenStreetMap. The caller must already have agreed to share the locations.
   */
  public async nameActivityPlaces(
    confirmed: boolean,
    input: { points?: Array<{ latitude?: number; longitude?: number }>; address?: string },
  ): Promise<ActivityMapPlaces> {
    if (confirmed !== true) throw new Error('Confirm sharing job locations with the map services before mapping them.')
    const places: ActivityPlace[] = []
    const seen = new Set<string>()
    for (const raw of (input.points || []).slice(0, 8)) {
      const point = validPoint(raw?.latitude, raw?.longitude)
      if (!point) continue
      const key = `${point.latitude.toFixed(4)},${point.longitude.toFixed(4)}`
      if (seen.has(key)) continue
      seen.add(key)
      let name: string | undefined
      try {
        name = await this.placeName(point)
      } catch {
        name = undefined
      }
      places.push({ ...point, ...(name ? { name } : {}) })
    }
    let site: ActivityPlace | undefined
    const address = String(input.address || '').trim()
    if (!places.length && address) {
      const plan = geocodePlan(address)
      try {
        const exact = plan.postcode ? await this.postcodeLookup(plan.postcode) : undefined
        const point = exact || (plan.outcode ? await this.postcodeLookup(plan.outcode, true) : undefined)
        if (point) site = { ...point, name: address, ...(!exact ? { approximate: true } : {}) }
      } catch {
        site = undefined
      }
    }
    return { places, ...(site ? { site } : {}) }
  }

  /**
   * Whether a phone's reading is at the written site. The site is placed the same way the jobs map
   * places it (postcode first, then OpenStreetMap, remembered per address). A match is allowed the
   * phone's own error plus a margin, and a site known only to its postcode district is never a
   * match: it is too rough to say.
   */
  public async checkSite(
    orgTenantId: string,
    input: { address?: string; latitude?: number; longitude?: number; accuracy?: number },
  ): Promise<SiteCheck> {
    const address = String(input.address || '').trim()
    const phone = validPoint(input.latitude, input.longitude)
    if (!address) throw new Error('Choose the site to check against.')
    if (!phone) throw new Error('Your location is needed to check the site.')
    const key = locationKey(address)
    const read = () =>
      this.db
        .prepare(
          `SELECT latitude, longitude, status, updated_at AS updatedAt FROM job_map_geocodes
          WHERE org_tenant_id = ? AND location_key = ?`,
        )
        .get(orgTenantId, key) as { latitude?: number; longitude?: number; status: string; updatedAt?: string } | undefined
    let cached = read()
    const stale =
      cached?.status === 'not_found' && Date.now() - Date.parse(`${cached.updatedAt}Z`) > RETRY_NOT_FOUND_MS
    if (!cached || stale) {
      try {
        await this.geocodeOne(orgTenantId, key, address, { lookups: 6 })
      } catch {
        return { found: false, address, reason: 'The map service did not answer. Try again in a moment.' }
      }
      cached = read()
    }
    const site = cached && cached.status !== 'not_found' ? validPoint(cached.latitude, cached.longitude) : undefined
    if (!site) return { found: false, address, reason: 'The map could not place this address.' }
    const approximate = cached?.status === 'approximate'
    const distanceMeters = Math.round(kilometresBetween(phone, site) * 1000)
    const accuracy = Number.isFinite(Number(input.accuracy)) ? Math.max(0, Number(input.accuracy)) : 0
    const allowedMeters = Math.round(Math.max(SITE_MATCH_METERS, accuracy + SITE_MARGIN_METERS))
    return {
      found: true,
      address,
      distanceMeters,
      allowedMeters,
      atSite: !approximate && distanceMeters <= allowedMeters,
      ...(approximate ? { approximate: true } : {}),
      site,
    }
  }

  /**
   * Where a written address is, from the same remembered places the jobs map and the arrival check
   * use. With `lookups` above zero an address not yet remembered is looked up (one second each);
   * with none it only reads what is remembered. Never throws: a place it cannot give is undefined.
   */
  public async placeOf(
    orgTenantId: string,
    address: string,
    options: { lookups?: number } = {},
  ): Promise<{ latitude: number; longitude: number; approximate?: boolean } | undefined> {
    const text = String(address || '').trim()
    if (!text) return undefined
    const key = locationKey(text)
    const read = () =>
      this.db
        .prepare(
          `SELECT latitude, longitude, status, updated_at AS updatedAt FROM job_map_geocodes
          WHERE org_tenant_id = ? AND location_key = ?`,
        )
        .get(orgTenantId, key) as { latitude?: number; longitude?: number; status: string; updatedAt?: string } | undefined
    let cached = read()
    const stale =
      cached?.status === 'not_found' && Date.now() - Date.parse(`${cached.updatedAt}Z`) > RETRY_NOT_FOUND_MS
    if ((!cached || stale) && (options.lookups || 0) > 0) {
      try {
        await this.geocodeOne(orgTenantId, key, text, { lookups: Math.min(6, options.lookups || 0) })
      } catch {
        return undefined
      }
      cached = read()
    }
    if (!cached || cached.status === 'not_found') return undefined
    const point = validPoint(cached.latitude, cached.longitude)
    return point ? { ...point, ...(cached.status === 'approximate' ? { approximate: true } : {}) } : undefined
  }

  /** The street and town for one point. A UK reading comes from the postcode; any other from OpenStreetMap. */
  private async placeName(point: Point): Promise<string | undefined> {
    const key = `${point.latitude.toFixed(4)},${point.longitude.toFixed(4)}`
    if (this.placeNames.has(key)) return this.placeNames.get(key)
    const named = (await this.ukPlace(point)) || (await this.nominatimPlace(point))
    this.placeNames.set(key, named)
    return named
  }

  private async ukPlace(point: Point): Promise<string | undefined> {
    const url = new URL('https://api.postcodes.io/postcodes')
    url.searchParams.set('lon', String(point.longitude))
    url.searchParams.set('lat', String(point.latitude))
    url.searchParams.set('limit', '1')
    const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) })
    if (!response.ok) return undefined
    const body = (await response.json()) as {
      result?: Array<{ postcode?: string; parish?: string; admin_ward?: string; admin_district?: string }>
    }
    const hit = body.result?.[0]
    if (!hit?.postcode) return undefined
    const parts = [hit.parish || hit.admin_ward, hit.admin_district, hit.postcode]
    const unique: string[] = []
    for (const part of parts) {
      const text = String(part || '').trim()
      if (text && !unique.some((seen) => seen.toLowerCase() === text.toLowerCase())) unique.push(text)
    }
    return unique.join(', ') || undefined
  }

  /** One OpenStreetMap reverse lookup, never more than one a second across the whole server. */
  private async nominatimPlace(point: Point): Promise<string | undefined> {
    const elapsed = Date.now() - this.lastGeocodeRequest
    if (elapsed < ONE_SECOND) await sleep(ONE_SECOND - elapsed)
    const url = new URL('https://nominatim.openstreetmap.org/reverse')
    url.searchParams.set('format', 'jsonv2')
    url.searchParams.set('zoom', '16')
    url.searchParams.set('lat', String(point.latitude))
    url.searchParams.set('lon', String(point.longitude))
    this.lastGeocodeRequest = Date.now()
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'LDK-iFacilities/1.0 (https://ldk-ifacilities-portal.onrender.com)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) return undefined
    const body = (await response.json()) as {
      address?: {
        road?: string
        suburb?: string
        neighbourhood?: string
        city?: string
        town?: string
        village?: string
        state?: string
      }
    }
    const address = body.address || {}
    const parts = [
      address.road,
      address.suburb || address.neighbourhood,
      address.city || address.town || address.village || address.state,
    ]
    const unique: string[] = []
    for (const part of parts) {
      const text = String(part || '').trim()
      if (text && !unique.some((seen) => seen.toLowerCase() === text.toLowerCase())) unique.push(text)
    }
    return unique.join(', ') || undefined
  }

  /** One OpenStreetMap search, never more than one a second across the whole server. */
  private async search(query: string, countryCode?: string): Promise<Point | undefined> {
    const elapsed = Date.now() - this.lastGeocodeRequest
    if (elapsed < ONE_SECOND) await sleep(ONE_SECOND - elapsed)
    const url = new URL('https://nominatim.openstreetmap.org/search')
    url.searchParams.set('format', 'jsonv2')
    url.searchParams.set('limit', '1')
    url.searchParams.set('q', query)
    if (countryCode) url.searchParams.set('countrycodes', countryCode)
    this.lastGeocodeRequest = Date.now()
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'LDK-iFacilities/1.0 (https://ldk-ifacilities-portal.onrender.com)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) throw new Error(`OpenStreetMap geocoding failed (${response.status})`)
    const results = (await response.json()) as Array<{ lat?: string; lon?: string }>
    return validPoint(results[0]?.lat, results[0]?.lon)
  }
}

export const jobDashboardSettingsService = new JobDashboardSettingsService()
