import { distanceWords, type LocationFix } from '../location'
import type { OperationsApi } from './operationsApi'

export type SiteDistanceLabel = { metres?: number; label: string }

/** Plain distance for the worker Going-there strip (aligned with Who goes out under-1 km). */
export function awayWords(metres: number): string {
  if (!Number.isFinite(metres) || metres < 0) return 'Location unknown'
  if (metres < 1000) return 'Under 1 km away'
  const km = metres / 1000
  const body = km < 10 ? km.toFixed(1) : String(Math.round(km))
  return `${body} km away`
}

/**
 * How far the device is from a job site, using the same site-check map path as arrival.
 * Soft labels when location was refused or the map could not place the address.
 */
export async function siteDistanceFromDevice(
  api: OperationsApi,
  address: string | null | undefined,
  fix: Pick<LocationFix, 'lat' | 'lng'> | null,
): Promise<SiteDistanceLabel> {
  if (!fix) return { label: 'Share location to see how far' }
  const trimmed = String(address || '').trim()
  if (!trimmed) return { label: 'Location unknown' }
  try {
    const result = await api.siteCheck({
      address: trimmed,
      latitude: fix.lat,
      longitude: fix.lng,
    })
    if (!result.found || result.distanceMeters == null || !Number.isFinite(result.distanceMeters)) {
      return { label: 'Location unknown' }
    }
    return { metres: result.distanceMeters, label: awayWords(result.distanceMeters) }
  } catch {
    return { label: 'Location unknown' }
  }
}

/** Prefer awayWords for the Going-there strip; distanceWords stays for other screens. */
export function siteDistanceFallbackLabel(metres: number | undefined): string {
  if (metres == null || !Number.isFinite(metres)) return 'Location unknown'
  return awayWords(metres) || distanceWords(metres)
}
