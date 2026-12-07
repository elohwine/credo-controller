import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'

import { resolveMobileApiBaseUrl } from './baseUrl'

export const APP_UPDATE_EVENT = 'credentis-app-update'

/** Missing value means on. Screen updates stay automatic until the person turns this off. */
const AUTO_SCREEN_UPDATES_KEY = 'credentis:auto-screen-updates'
const SCREEN_UPDATE_CHECK_MS = 2 * 60 * 1000

export function autoScreenUpdates(): boolean {
  if (typeof window === 'undefined') return true
  return window.localStorage.getItem(AUTO_SCREEN_UPDATES_KEY) !== '0'
}

export function setAutoScreenUpdates(on: boolean): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(AUTO_SCREEN_UPDATES_KEY, on ? '1' : '0')
  window.dispatchEvent(new Event(APP_UPDATE_EVENT))
}

export interface MobileNativeRelease {
  versionCode: number
  versionName: string
  url: string
  sha256: string
  required: boolean
}

export interface MobileRelease {
  web: { version: string; url: string; sha256: string; nativeVersionCode: number } | null
  native: MobileNativeRelease | null
}

interface ApkInstallPlugin {
  canInstall(): Promise<{ allowed: boolean }>
  openInstallSettings(): Promise<void>
  install(options: { path: string; sha256: string }): Promise<void>
}

const ApkInstall = registerPlugin<ApkInstallPlugin>('ApkInstall')

export async function markAppReady(): Promise<void> {
  const { Capacitor } = await import('@capacitor/core')
  if (Capacitor.getPlatform() !== 'android') return
  const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
  await CapacitorUpdater.notifyAppReady()
}

/** The install file is ahead of this phone. Screens are handled by the updater on open. */
export async function newerInstall(): Promise<MobileNativeRelease | null> {
  const { Capacitor } = await import('@capacitor/core')
  if (Capacitor.getPlatform() !== 'android') return null
  const { App } = await import('@capacitor/app')
  const info = await App.getInfo()
  const build = Number(info.build)
  if (!Number.isFinite(build)) return null
  const base = resolveMobileApiBaseUrl().replace(/\/$/, '')
  const response = await fetch(`${base}/api/mobile/release`, { cache: 'no-store' })
  if (!response.ok) return null
  const release = (await response.json()) as MobileRelease
  const native = release?.native
  // A newer install file is offered only when the screens will not run on this phone.
  // Screen updates still apply by themselves and do not open this sheet.
  if (!native?.required || !(native.versionCode > build) || !native.url || !native.sha256) return null
  return native
}

export async function installsAllowed(): Promise<boolean> {
  const result = await ApkInstall.canInstall()
  return result.allowed !== false
}

export async function allowInstalls(): Promise<void> {
  await ApkInstall.openInstallSettings()
}

export async function downloadAndInstall(release: MobileNativeRelease): Promise<void> {
  const { Filesystem, Directory } = await import('@capacitor/filesystem')
  // The download does not create the folder. Without it Android reports the file is missing.
  await Filesystem.mkdir({ path: 'releases', directory: Directory.Cache, recursive: true }).catch(() => undefined)
  const saved = await Filesystem.downloadFile({
    url: release.url,
    path: 'releases/credentis-update.apk',
    directory: Directory.Cache,
  })
  const path = saved.path
  if (!path) throw new Error('The update did not download')
  await ApkInstall.install({ path, sha256: release.sha256 })
}

function screenVersion(bundle: { id?: string; version?: string } | undefined): string {
  const version = String(bundle?.version || '').trim()
  if (!version || version === 'builtin' || bundle?.id === 'builtin') return ''
  return version
}

/** Checks sooner while the app is open, and says when a downloaded update has been applied. */
export async function watchScreenUpdates(): Promise<() => void> {
  const { Capacitor } = await import('@capacitor/core')
  if (Capacitor.getPlatform() !== 'android') return () => undefined
  const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
  const { notifications } = await import('@mantine/notifications')

  const say = (message: string) => {
    notifications.show({ position: 'bottom-center', message, autoClose: 5000 })
  }
  const applied = (bundle: { id?: string; version?: string } | undefined) => {
    const version = screenVersion(bundle)
    if (!version) return
    say(`Updated to ${version}`)
  }

  const complete = await CapacitorUpdater.addListener('downloadComplete', (event) => {
    const version = screenVersion(event.bundle)
    if (!version) return
    say(`Update ${version} downloaded. It will open when you leave the app.`)
  })
  const set = await CapacitorUpdater.addListener('set', (event) => applied(event.bundle))

  let timer = 0
  const check = () => {
    if (!autoScreenUpdates() || document.visibilityState === 'hidden') return
    void CapacitorUpdater.triggerUpdateCheck().catch(() => undefined)
  }
  const arm = () => {
    window.clearInterval(timer)
    if (!autoScreenUpdates()) return
    check()
    timer = window.setInterval(check, SCREEN_UPDATE_CHECK_MS)
  }
  arm()
  const onPref = () => arm()
  const onVisible = () => {
    if (document.visibilityState === 'visible') check()
  }
  window.addEventListener(APP_UPDATE_EVENT, onPref)
  document.addEventListener('visibilitychange', onVisible)

  return () => {
    window.clearInterval(timer)
    window.removeEventListener(APP_UPDATE_EVENT, onPref)
    document.removeEventListener('visibilitychange', onVisible)
    void complete.remove()
    void set.remove()
  }
}

export function listenForUpdateNudge(onNudge: () => void): PluginListenerHandle | undefined {
  if (typeof window === 'undefined') return undefined
  const listener = () => onNudge()
  window.addEventListener(APP_UPDATE_EVENT, listener)
  return { remove: async () => window.removeEventListener(APP_UPDATE_EVENT, listener) }
}
