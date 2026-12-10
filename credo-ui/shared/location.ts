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
  { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
  { enableHighAccuracy: false, timeout: 15_000, maximumAge: 600_000 },
]

export const LOCATION_DENIED =
  'Location is off for this app. Allow location in the browser or phone settings, then take the photo again.'
export const LOCATION_NOT_FOUND =
  'Your location could not be found in time. Turn on location (GPS), move near a window or outside, and take the photo again.'
export const LOCATION_UNAVAILABLE = 'This device cannot share its location. Use a phone or laptop with location turned on.'

/** A refusal is final; a slow or missing fix is worth the second attempt. */
export function locationRefused(error: unknown): boolean {
  const code = Number((error as { code?: unknown })?.code)
  if (code === 1) return true
  return /denied|not allowed|permission/i.test(String((error as { message?: unknown })?.message || error || ''))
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
      const fix = await guarded(read(attempts[index]), attempts[index].timeout + 2_000)
      if (Number.isFinite(fix.lat) && Number.isFinite(fix.lng)) return fix
    } catch (error) {
      if (locationRefused(error)) throw new Error(LOCATION_DENIED)
    }
  }
  throw new Error(LOCATION_NOT_FOUND)
}

/** The browser's own location, as a reader. */
export const browserLocationReader: LocationReader = (request) =>
  new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error(LOCATION_UNAVAILABLE))
      return
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy }),
      (error) => reject(error),
      request,
    )
  })

/** What the screen says while each attempt runs. */
export function locationAttemptWords(attempt: number): string {
  return attempt === 0 ? 'Finding your location…' : 'Still finding your location. Using the network…'
}
