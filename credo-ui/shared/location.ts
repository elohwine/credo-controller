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
 * Best-effort optional location read (e.g. clock-in or photo place stamp) with a hard JS timeout guard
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

/** What the screen says while each attempt runs. */
export function locationAttemptWords(attempt: number): string {
  return attempt === 0 ? 'Finding your location…' : 'Still finding your location. Using the network…'
}
