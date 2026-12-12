/**
 * The device's location for a geotagged step photo, on the website and the phone.
 *
 * A precise (GPS) fix indoors or on a laptop often never arrives, and a request that allows no cached
 * position times out even when location is allowed. So: a precise fix first, accepting one taken in the
 * last half minute; if that does not come, the network fix, accepting one from the last ten minutes.
 * Each attempt has its own guard, because some browsers never call back at all.
 */

export interface LocationFix {
  lat: number
  lng: number
  accuracy?: number
}

export interface LocationRequest {
  enableHighAccuracy: boolean
  timeout: number
  maximumAge: number
}

/** Reads one position with the given options. The browser and Capacitor readers below both fit. */
export type LocationReader = (request: LocationRequest) => Promise<LocationFix>

export const LOCATION_ATTEMPTS: LocationRequest[] = [
  { enableHighAccuracy: true, timeout: 8_000, maximumAge: 30_000 },
  { enableHighAccuracy: false, timeout: 10_000, maximumAge: 600_000 },
]

export const LOCATION_DENIED =
  'Location is off for this app. Allow location in the browser or phone settings, then try again.'
export const LOCATION_SERVICES_OFF =
  'Location (GPS) is turned off on this device. Turn on Location in your phone or device settings, then try again.'
export const LOCATION_NOT_FOUND =
  'Your location could not be found in time. Turn on location (GPS), move near a window or outside, and try again.'
export const LOCATION_UNAVAILABLE = 'This device cannot share its location. Use a phone or laptop with location turned on.'

/** A refusal is final; a slow or missing fix is worth the second attempt. */
export function locationRefused(error: unknown): boolean {
  const code = Number((error as { code?: unknown })?.code)
  if (code === 1) return true
  return /denied|not allowed|permission/i.test(String((error as { message?: unknown })?.message || error || ''))
}

/** Device-level Location / GPS toggle is switched off; retrying network will not fix it. */
export function locationServicesDisabled(error: unknown): boolean {
  const text = String((error as { message?: unknown })?.message || error || '')
  return /location services (are )?(not enabled|disabled|off)|location (is )?(disabled|off)|gps (is )?(disabled|off)|provider.*disabled/i.test(text)
}

function guarded<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('Timeout expired'), { code: 3 })), ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/**
 * Tries each attempt in turn and returns the first fix. `onAttempt` is told which attempt is running
 * (0 precise, 1 network) so the screen can say what it is doing.
 */
export async function readLocationFix(
  read: LocationReader,
  onAttempt?: (attempt: number) => void,
  attempts: LocationRequest[] = LOCATION_ATTEMPTS,
): Promise<LocationFix> {
  for (let index = 0; index < attempts.length; index += 1) {
    onAttempt?.(index)
    try {
      const fix = await guarded(read(attempts[index]), attempts[index].timeout + 1_500)
      if (Number.isFinite(fix.lat) && Number.isFinite(fix.lng)) return fix
    } catch (error) {
      if (locationRefused(error)) throw new Error(LOCATION_DENIED)
      if (locationServicesDisabled(error)) throw new Error(LOCATION_SERVICES_OFF)
    }
  }
  throw new Error(LOCATION_NOT_FOUND)
}

/** Fast-check browser geolocation permission when supported so denied browsers fail immediately instead of hanging. */
async function browserGeolocationDenied(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) return false
  try {
    const status = await guarded(
      navigator.permissions.query({ name: 'geolocation' as PermissionName }),
      1_000,
    )
    return status?.state === 'denied'
  } catch {
    return false
  }
}

/** The browser's own location, as a reader. */
export const browserLocationReader: LocationReader = async (request) => {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    throw new Error(LOCATION_UNAVAILABLE)
  }
  if (await browserGeolocationDenied()) {
    throw Object.assign(new Error('Location permission denied'), { code: 1 })
  }
  return new Promise<LocationFix>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy }),
      (error) => reject(error),
      request,
    )
  })
}

/**
 * Best-effort optional location read (e.g. photo place stamp) with a hard JS timeout guard
 * so a browser or WebView that ignores the geolocation timeout can never hang the UI.
 */
export async function readOptionalLocation(timeoutMs = 4_000): Promise<LocationFix | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return null
  if (await browserGeolocationDenied()) return null
  try {
    return await guarded(
      new Promise<LocationFix>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
          ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy }),
          (error) => reject(error),
          { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 600_000 },
        )
      }),
      timeoutMs + 1_000,
    )
  } catch {
    return null
  }
}

/**
 * Where the person is for clock-in / clock-out. Uses the same attempt stack as job arrival and
 * photos (precise, then network). On a Capacitor phone it asks through Capacitor Geolocation
 * (system dialog, no explain sheet); on the website it uses the browser. Never throws: returns
 * null when refused or off so clock-in can proceed and finish location later.
 */
export async function readClockLocation(): Promise<LocationFix | null> {
  try {
    const native = await readNativeClockLocation()
    if (native) return native
    return await readLocationFix(browserLocationReader)
  } catch {
    return null
  }
}

/**
 * Capacitor Geolocation on the phone app. Loaded by string so the website build does not need the
 * Capacitor packages. Returns null when Capacitor is not there or permission is refused.
 */
async function readNativeClockLocation(): Promise<LocationFix | null> {
  try {
    const load = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>
    const core = await load('@capacitor/core')
    if (!core?.Capacitor?.isNativePlatform?.()) return null
    const { Geolocation } = await load('@capacitor/geolocation')
    const current = await Geolocation.checkPermissions()
    const granted = current.location === 'granted' || current.coarseLocation === 'granted'
    if (!granted) {
      const asked = await Geolocation.requestPermissions({ permissions: ['location', 'coarseLocation'] })
      if (asked.location !== 'granted' && asked.coarseLocation !== 'granted') return null
    }
    return await readLocationFix(async (request) => {
      const pos = await Geolocation.getCurrentPosition(request)
      return { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }
    })
  } catch {
    return null
  }
}

/** What the screen says while each attempt runs. */
export function locationAttemptWords(attempt: number): string {
  return attempt === 0 ? 'Finding your location…' : 'Still finding your location. Using the network…'
}

/** A place a worker is sent to: the written address, and the map point when it was found. */
export interface SiteDestination {
  /** The address as written on the job, with postcode. */
  address?: string | null
  latitude?: number | null
  longitude?: number | null
  /** The point is only the middle of the postcode district: send the driver to the written address instead. */
  approximate?: boolean
}

function siteQuery(site: SiteDestination): string {
  const address = String(site.address || '').trim()
  const hasPoint = Number.isFinite(Number(site.latitude)) && Number.isFinite(Number(site.longitude)) && site.latitude !== null && site.longitude !== null
  if (hasPoint && !(site.approximate && address)) return `${site.latitude},${site.longitude}`
  return address
}

/** Whether there is anywhere to send the worker: an address or a map point. */
export function canGiveDirections(site: SiteDestination | null | undefined): boolean {
  return Boolean(site && siteQuery(site))
}

/** Google Maps directions to the site, from wherever the device is now. Works on the website and the phone. */
export function directionsUrl(site: SiteDestination): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(siteQuery(site))}`
}

/** An Android `geo:` link: opens the phone's own maps app, whichever one the person uses. */
export function geoUri(site: SiteDestination, label?: string): string {
  const query = siteQuery(site)
  const name = String(label || '').trim()
  return `geo:0,0?q=${encodeURIComponent(name && /^-?\d/.test(query) ? `${query}(${name})` : query)}`
}

/** The link the Directions button opens: `geo:` on an Android phone, the maps website anywhere else. */
export function directionsHref(site: SiteDestination, options: { android?: boolean; label?: string } = {}): string {
  return options.android ? geoUri(site, options.label) : directionsUrl(site)
}

/** This device is an Android phone (the Capacitor app and Chrome on Android). */
export function onAndroid(): boolean {
  return typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent || '')
}

/** The straight-line distance between two points, in metres. */
export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (degrees: number) => (degrees * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return Math.round(2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h))))
}

/** "850 m" or "2.4 km", for a straight-line distance. */
export function distanceWords(metres: number): string {
  if (!Number.isFinite(metres) || metres < 0) return ''
  if (metres < 1000) return `${Math.max(10, Math.round(metres / 10) * 10)} m`
  const km = metres / 1000
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`
}
