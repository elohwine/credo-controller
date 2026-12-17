import fs from 'fs'
import path from 'path'

import {
  LOCATION_ATTEMPTS,
  LOCATION_DENIED,
  LOCATION_NOT_FOUND,
  LOCATION_SERVICES_OFF,
  locationErrorWords,
  locationRefused,
  locationServicesDisabled,
  readLocationFix,
  type LocationRequest,
} from '../credo-ui/shared/location'
import { base64Bytes, sendingPhotosWords } from '../credo-ui/shared/operations/newJobFileUpload'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')
const quick: LocationRequest[] = [
  { enableHighAccuracy: true, timeout: 20, maximumAge: 30_000 },
  { enableHighAccuracy: false, timeout: 20, maximumAge: 600_000 },
]
const fix = { lat: -17.82, lng: 31.05, accuracy: 40 }

describe('location for a geotagged step photo', () => {
  test('the first try accepts a recent position instead of demanding a fresh one', () => {
    expect(LOCATION_ATTEMPTS[0].maximumAge).toBeGreaterThan(0)
    expect(LOCATION_ATTEMPTS[0].enableHighAccuracy).toBe(true)
    expect(LOCATION_ATTEMPTS[1].enableHighAccuracy).toBe(false)
    expect(LOCATION_ATTEMPTS[1].maximumAge).toBeGreaterThan(LOCATION_ATTEMPTS[0].maximumAge)
  })

  test('a precise fix is used when it arrives', async () => {
    const seen: number[] = []
    const got = await readLocationFix(async () => fix, (attempt) => seen.push(attempt), quick)
    expect(got).toEqual(fix)
    expect(seen).toEqual([0])
  })

  test('a precise try that times out falls through to the network fix', async () => {
    const asked: boolean[] = []
    const got = await readLocationFix(
      (request) => {
        asked.push(request.enableHighAccuracy)
        return request.enableHighAccuracy
          ? Promise.reject(Object.assign(new Error('Timeout expired'), { code: 3 }))
          : Promise.resolve(fix)
      },
      undefined,
      quick,
    )
    expect(got).toEqual(fix)
    expect(asked).toEqual([true, false])
  })

  test('a reader that never answers is cut off, then the next try runs', async () => {
    let calls = 0
    const got = await readLocationFix(
      () => {
        calls += 1
        return calls === 1 ? new Promise(() => undefined) : Promise.resolve(fix)
      },
      undefined,
      [{ ...quick[0], timeout: 10 }, quick[1]],
    )
    expect(got).toEqual(fix)
    expect(calls).toBe(2)
  })

  test('a refusal is named as one and is not retried', async () => {
    let calls = 0
    await expect(
      readLocationFix(
        () => {
          calls += 1
          return Promise.reject(Object.assign(new Error('User denied Geolocation'), { code: 1 }))
        },
        undefined,
        quick,
      ),
    ).rejects.toThrow(LOCATION_DENIED)
    expect(calls).toBe(1)
    expect(locationRefused({ code: 1 })).toBe(true)
    expect(locationRefused(new Error('Location permission was denied'))).toBe(true)
    expect(locationRefused(Object.assign(new Error('Timeout expired'), { code: 3 }))).toBe(false)
  })

  test('no fix on any try says what to do, in plain words', async () => {
    await expect(
      readLocationFix(() => Promise.reject(Object.assign(new Error('Timeout expired'), { code: 3 })), undefined, quick),
    ).rejects.toThrow(LOCATION_NOT_FOUND)
    expect(LOCATION_NOT_FOUND).toMatch(/turn on location/i)
    expect(LOCATION_NOT_FOUND).not.toMatch(/timeout expired/i)
  })

  test('device location services turned off fails immediately with clear instructions and is not retried', async () => {
    let calls = 0
    await expect(
      readLocationFix(
        () => {
          calls += 1
          return Promise.reject(new Error('Location services are not enabled'))
        },
        undefined,
        quick,
      ),
    ).rejects.toThrow(LOCATION_SERVICES_OFF)
    expect(calls).toBe(1)
    expect(locationServicesDisabled(new Error('Location services are not enabled'))).toBe(true)
    expect(locationServicesDisabled(new Error('GPS is disabled'))).toBe(true)
    expect(locationServicesDisabled(Object.assign(new Error('Timeout expired'), { code: 3 }))).toBe(false)
  })

  test('both apps read the location through the same function, and say what they are doing', () => {
    const portal = read('credo-ui/portal/components/workflows/LiveJobPhoto.tsx')
    const portalArrival = read('credo-ui/portal/components/workflows/WorkerJobSteps.tsx')
    const phone = read('credo-ui/mobile/components/scan/EvidenceCapture.tsx')
    const phoneFinance = read('credo-ui/mobile/pages/finance.tsx')
    const stamp = read('credo-ui/mobile/lib/evidenceHash.ts')
    const timePanels = read('credo-ui/shared/people/TimePanels.tsx')
    const permissionHost = read('credo-ui/mobile/components/shared/PermissionExplainHost.tsx')
    const qrScanner = read('credo-ui/mobile/components/scan/QrScanner.tsx')
    expect(portal).toContain('readLocationFix(browserLocationReader')
    expect(portalArrival).toContain('locationAttemptWords')
    expect(phone).toContain('readLocationFix(')
    expect(phone).toContain('locationAttemptWords')
    expect(portal).toContain('locationAttemptWords')
    // The photo is taken when the button is pressed; the location is found after, not before.
    expect(portal.indexOf('context.drawImage')).toBeLessThan(portal.indexOf('await readJobLocation('))
    // The photo is stamped with the place the step already found; optional stamps/clock-in use guarded timeout.
    expect(phone).toContain('captureLivePhotoDataUrl(gps)')
    expect(stamp).toContain('known?: { lat: number; lng: number } | null')
    expect(stamp).toContain('readOptionalLocation(')
    expect(timePanels).toContain('readClockLocation(')
    expect(timePanels).toContain('optionalPosition')
    expect(timePanels).not.toContain('requirePosition')
    expect(timePanels).not.toContain('Share my location')
    expect(timePanels).toContain('Allow location to finish clock-in')
    expect(timePanels).toContain('LOCATION_LATER')
    expect(timePanels).toContain('locationMissWords')
    expect(timePanels).toContain('lastClockLocationError')
    // Phone clock-in registers Cap Geolocation via getCurrentPosition (system Allow dialog;
    // no Cap check/requestPermissions — those skip the dialog when device Location is off).
    const locationShared = read('credo-ui/shared/location.ts')
    const clockLocation = read('credo-ui/mobile/lib/clockLocation.ts')
    const phoneApp = read('credo-ui/mobile/pages/_app.tsx')
    expect(locationShared).toContain('export function setNativeClockLocationReader')
    expect(locationShared).toContain('export function lastClockLocationError')
    expect(locationShared).toContain('export function locationErrorWords')
    expect(clockLocation).toContain("import('@capacitor/geolocation')")
    expect(clockLocation).toContain('getCurrentPosition')
    expect(clockLocation).not.toMatch(/Geolocation\.(requestPermissions|checkPermissions)/)
    expect(clockLocation).not.toContain('ensureLocationPermission')
    expect(clockLocation).not.toContain('PermissionExplainHost')
    expect(phoneApp).toContain('registerNativeClockLocation')
    // Cap plain rejects map to permission / GPS-off words (not a blank snackbar).
    expect(locationErrorWords({ code: 'OS-PLUG-GLOC-0003', message: 'Location permission request was denied.' })).toBe(
      LOCATION_DENIED,
    )
    expect(locationErrorWords({ code: 'OS-PLUG-GLOC-0007', message: 'Location services are not enabled.' })).toBe(
      LOCATION_SERVICES_OFF,
    )
    // Mobile arrival uses readDeviceLocation (Capacitor on native, browser on web) and shows inline locating/error state.
    expect(phoneFinance).toContain('readDeviceLocation(')
    expect(phoneFinance).toContain('cpLocationError')
    expect(phoneFinance).toContain('cpLocating')
    // Permission sheet renders above open job/arrival bottom sheets.
    expect(permissionHost).toContain('zIndex={2600}')
    // QR scanner asks camera permission before starting either one-shot scan or live scan.
    expect(qrScanner.indexOf("ensureAppPermission('camera'")).toBeLessThan(qrScanner.indexOf('BarcodeScanner.scan('))
  })

  test('saving photos says how many and how large, on both apps', () => {
    expect(base64Bytes('data:image/jpeg;base64,QUJD')).toBe(3)
    expect(base64Bytes('QQ==')).toBe(1)
    expect(sendingPhotosWords([512_000, 512_000])).toBe('Sending 2 photos to the job · 1,000 KB. Keep this screen open.')
    expect(sendingPhotosWords([100])).toContain('Sending 1 photo to the job')
    expect(read('credo-ui/portal/components/workflows/WorkerJobSteps.tsx')).toContain('sendingPhotosWords(')
    expect(read('credo-ui/mobile/components/scan/EvidenceCapture.tsx')).toContain('sendingPhotosWords(')
  })

  test('Going-there distance words match Who goes out under-1 km', async () => {
    const { awayWords } = await import('../credo-ui/shared/operations/siteDistance')
    expect(awayWords(400)).toBe('Under 1 km away')
    expect(awayWords(2400)).toBe('2.4 km away')
    expect(awayWords(15_000)).toBe('15 km away')
  })
})
