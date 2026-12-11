/**
 * Android permissions, asked the way other apps ask: first a short sheet says why, then the phone's
 * own system dialog. A permission the person already refused for good (Android "don't ask again")
 * cannot be asked again, so the sheet says where to switch it on instead.
 *
 * On the web (the browser preview) the browser asks by itself, so every check returns granted.
 */
import { Capacitor } from '@capacitor/core'

export type AppPermission = 'camera' | 'location' | 'notifications'
export type PermissionOutcome = 'granted' | 'denied' | 'blocked'

/** What the explanation and settings sheets say. Plain words; no permission names. */
export const PERMISSION_COPY: Record<AppPermission, { title: string; why: string; settings: string }> = {
  camera: {
    title: 'Allow the camera?',
    why: 'The camera takes the job photos and reads the QR code on the purchase order. Photos stay on the job.',
    settings: 'Camera',
  },
  location: {
    title: 'Allow your location?',
    why: 'Location shows where each job photo was taken and that you arrived at the site. It is read only while you do a job step.',
    settings: 'Location',
  },
  notifications: {
    title: 'Allow notifications?',
    why: 'We tell you when a job or request needs you, and when a job is finished. You can change this in Android Settings at any time.',
    settings: 'Notifications',
  },
}

/** What a plugin reports for one permission. Android adds `prompt-with-rationale` after a first refusal. */
export type RawPermissionState = 'granted' | 'limited' | 'prompt' | 'prompt-with-rationale' | 'denied' | string

export interface PermissionAdapter {
  read: () => Promise<RawPermissionState>
  ask: () => Promise<RawPermissionState>
}

const EXPLAIN_EVENT = 'app:permission-explain'
const READ_TIMEOUT_MS = 5_000
const ASK_TIMEOUT_MS = 30_000
let sheetListeners = 0

function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(fallback)
      },
    )
  })
}

export interface PermissionSheetRequest {
  kind: AppPermission
  mode: 'explain' | 'settings'
  resolve: (agreed: boolean) => void
}

function granted(state: RawPermissionState): boolean {
  return state === 'granted' || state === 'limited'
}

function showSheet(request: PermissionSheetRequest): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (typeof window === 'undefined' || sheetListeners === 0) return resolve(false)
    window.dispatchEvent(new CustomEvent<PermissionSheetRequest>(EXPLAIN_EVENT, { detail: { ...request, resolve } }))
  })
}

/** Subscribe to the sheet requests (the one host in the app shell does). */
export function onPermissionSheet(handler: (request: PermissionSheetRequest) => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<PermissionSheetRequest>).detail)
  sheetListeners += 1
  window.addEventListener(EXPLAIN_EVENT, listener)
  return () => {
    sheetListeners = Math.max(0, sheetListeners - 1)
    window.removeEventListener(EXPLAIN_EVENT, listener)
  }
}

export type PermissionSheet = (request: { kind: AppPermission; mode: 'explain' | 'settings' }) => Promise<boolean>

/**
 * The decision, without the platform: `native` says whether the phone's own dialog exists, `explain`
 * shows the sheet. Kept apart so the rules can be tested without Capacitor.
 */
export async function resolvePermission(
  native: boolean,
  kind: AppPermission,
  adapter: PermissionAdapter,
  explain: PermissionSheet = (request) => showSheet({ ...request, resolve: () => undefined }),
): Promise<PermissionOutcome> {
  if (!native) return 'granted'
  const current = await withTimeout(adapter.read(), READ_TIMEOUT_MS, 'prompt' as RawPermissionState)
  if (granted(current)) return 'granted'

  if (current === 'denied') {
    // Refused for good ("don't ask again"): Android will not show its dialog any more.
    await explain({ kind, mode: 'settings' })
    return 'blocked'
  }

  const agreed = await explain({ kind, mode: 'explain' })
  if (!agreed) return 'denied'
  const answer = await withTimeout(adapter.ask(), ASK_TIMEOUT_MS, 'denied' as RawPermissionState)
  return granted(answer) ? 'granted' : 'denied'
}

/**
 * Makes sure the app may use `kind`. Asks through the explanation sheet first; a permanent refusal
 * shows the settings sheet and returns `blocked`. On the web the browser asks by itself.
 */
export function ensureAppPermission(kind: AppPermission, adapter: PermissionAdapter): Promise<PermissionOutcome> {
  return resolvePermission(Capacitor.isNativePlatform(), kind, adapter)
}

/** Location for the steps that read it (photo place, arrival, job evidence). Same sheet and dialog as every other permission. */
export async function ensureLocationPermission(): Promise<PermissionOutcome> {
  const { Geolocation } = await import('@capacitor/geolocation')
  return ensureAppPermission('location', {
    read: async () => {
      const p = await Geolocation.checkPermissions()
      return p.location === 'granted' || p.coarseLocation === 'granted' ? 'granted' : p.location
    },
    ask: async () => {
      const p = await Geolocation.requestPermissions({ permissions: ['location', 'coarseLocation'] })
      return p.location === 'granted' || p.coarseLocation === 'granted' ? 'granted' : p.location
    },
  })
}

/**
 * Reads the device's location for a job step (arrival, site check, before/after photos).
 * Uses Capacitor Geolocation on Android/iOS and the browser geolocation API on web, always
 * checking permissions first and throwing a plain-English error if denied, off, or timed out.
 */
export async function readDeviceLocation(
  onAttempt?: (attempt: number) => void,
): Promise<{ lat: number; lng: number; accuracy?: number }> {
  const outcome = await ensureLocationPermission()
  if (outcome !== 'granted') {
    throw new Error(refusedPermissionMessage('location', outcome))
  }
  const { browserLocationReader, readLocationFix } = await import('../../shared/location')
  if (Capacitor.isNativePlatform()) {
    const { Geolocation } = await import('@capacitor/geolocation')
    return readLocationFix(
      async (request) => {
        const pos = await Geolocation.getCurrentPosition(request)
        return { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }
      },
      onAttempt,
    )
  }
  return readLocationFix(browserLocationReader, onAttempt)
}

/** Words for a refused permission, used where a step cannot go on without it. */
export function refusedPermissionMessage(kind: AppPermission, outcome: PermissionOutcome): string {
  if (outcome === 'granted') return ''
  const name = PERMISSION_COPY[kind].settings.toLowerCase()
  return outcome === 'blocked'
    ? `${PERMISSION_COPY[kind].settings} is off for this app. Turn it on in Android Settings → Apps → LDK iFacilities → Permissions, then try again.`
    : `${PERMISSION_COPY[kind].settings} is needed for this step. Allow ${name} when the phone asks, then try again.`
}
