import { api } from '@/lib/api'
import { APP_UPDATE_EVENT } from '@/lib/appUpdate'
import { appHref } from '@/lib/appPath'
import type { PermissionOutcome } from './nativePermissions'

/** Matches the server channel. Importance 4 is Android HIGH: sound and a banner. */
export const ANDROID_ALERT_CHANNEL = 'credentis_alerts'
const NOTIFICATIONS_DECLINED_KEY = 'ldk-notifications-declined'

let started = false
let deviceToken: string | null = null

function inboxPath(data: unknown): string {
  const path = data && typeof data === 'object' ? (data as { path?: unknown }).path : undefined
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') ? path : '/inbox'
}

function isAppUpdate(data: unknown): boolean {
  return Boolean(data && typeof data === 'object' && (data as { kind?: unknown }).kind === 'app_update')
}

export async function registerAndroidPush(): Promise<void> {
  if (started || typeof window === 'undefined') return

  const { Capacitor } = await import('@capacitor/core')
  if (Capacitor.getPlatform() !== 'android') {
    started = true
    return
  }

  started = true
  // register() crashes the app when the build has no google-services.json.
  const pushBridge = (window as { CredentisPush?: { isConfigured?: () => boolean } }).CredentisPush
  if (!pushBridge?.isConfigured?.()) return

  const { PushNotifications } = await import('@capacitor/push-notifications')

  try {
    await PushNotifications.createChannel({
      id: ANDROID_ALERT_CHANNEL,
      name: 'Alerts',
      description: 'Jobs, requests and records that need you',
      importance: 4,
      visibility: 1,
      vibration: true,
      lights: true,
      lightColor: '#2188ca',
    })
  } catch {
    // The browser preview has no Android channels.
  }

  // Asked once per phone: after a "Not now" the app does not show the sheet again at every start.
  // The screens still say where to switch notifications on.
  const declined = typeof localStorage !== 'undefined' && localStorage.getItem(NOTIFICATIONS_DECLINED_KEY) === '1'
  const { ensureAppPermission } = await import('./nativePermissions')
  const outcome: PermissionOutcome = declined
    ? await PushNotifications.checkPermissions().then((s) => (s.receive === 'granted' ? 'granted' : 'denied'))
    : await ensureAppPermission('notifications', {
        read: async () => (await PushNotifications.checkPermissions()).receive,
        ask: async () => (await PushNotifications.requestPermissions()).receive,
      })
  if (outcome !== 'granted') {
    if (!declined && typeof localStorage !== 'undefined') localStorage.setItem(NOTIFICATIONS_DECLINED_KEY, '1')
    return
  }

  await PushNotifications.addListener('registration', (token) => {
    const value = token?.value?.trim()
    if (!value) return
    deviceToken = value
    void api.post('/api/wallet/push-device', { token: value, platform: 'android' }).catch(() => undefined)
  })

  await PushNotifications.addListener('registrationError', () => {
    // Missing Firebase setup. The message can echo a token, so it is not logged.
  })

  await PushNotifications.addListener('pushNotificationReceived', (notification) => {
    if (isAppUpdate(notification.data)) window.dispatchEvent(new Event(APP_UPDATE_EVENT))
  })

  await PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
    if (isAppUpdate(action.notification?.data)) {
      window.dispatchEvent(new Event(APP_UPDATE_EVENT))
      return
    }
    const path = inboxPath(action.notification?.data)
    window.location.assign(appHref(path))
  })

  await PushNotifications.register()
}

export async function unregisterAndroidPush(): Promise<void> {
  const token = deviceToken
  deviceToken = null
  started = false
  if (!token) return
  await Promise.race([
    api.delete('/api/wallet/push-device', { data: { token } }).catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 2000)),
  ])
}
