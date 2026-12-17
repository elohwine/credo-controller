/**
 * Phone clock-in / soft proximity location. Uses Capacitor `getCurrentPosition`, which asks Android
 * for the runtime location permission (system Allow dialog) before reading a fix — same pattern as
 * WhatsApp / Android's RequestMultiplePermissions. Cap's permission-query APIs throw when the
 * device Location switch is off and never show the Allow dialog, so this path never calls them.
 *
 * Registered from `_app` so webpack includes the plugin in Capgo WEB_ONLY builds.
 */
import { Capacitor } from '@capacitor/core'
import {
  locationErrorWords,
  noteClockLocationError,
  readLocationFix,
  setNativeClockLocationReader,
  type LocationFix,
} from '../../shared/location'

async function readCapClockLocation(): Promise<LocationFix | null> {
  try {
    const { Geolocation } = await import('@capacitor/geolocation')
    // getCurrentPosition requests FINE+COARSE via Cap's location alias when needed (system dialog),
    // then reads the fix. Location-services-off is handled after Allow, not before.
    return await readLocationFix(async (request) => {
      const pos = await Geolocation.getCurrentPosition(request)
      return { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }
    })
  } catch (error) {
    noteClockLocationError(locationErrorWords(error))
    return null
  }
}

/** Wire Cap Geolocation into shared `readClockLocation` while the phone app is running. */
export function registerNativeClockLocation(): () => void {
  if (!Capacitor.isNativePlatform()) return () => undefined
  return setNativeClockLocationReader(readCapClockLocation)
}
