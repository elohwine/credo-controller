/**
 * Android popup (heads-up) notifications.
 *
 * Android shows a banner like other apps only when the channel importance is
 * HIGH. On Android 8 and later, the message priority field is ignored and the
 * channel decides. Firebase still needs delivery priority HIGH so a sleeping
 * phone is woken. See:
 * - https://developer.android.com/develop/ui/views/notifications/channels
 * - https://firebase.google.com/docs/cloud-messaging/android/message-priority
 * - https://capacitorjs.com/docs/v7/apis/push-notifications
 *
 * @credo-ts/push-notifications only carries a device token between two agents
 * (Aries RFC 0734). It does not draw the banner. This phone is not an agent,
 * so the banner is sent with Firebase Cloud Messaging.
 */

import axios from 'axios'

import { deleteDevicePushTokenValue, listAllDevicePushTokens, listDevicePushTokens } from '../persistence/DevicePushRepository'
import { rootLogger } from '../utils/pinoLogger'
import { googleAccessToken, serviceAccountFrom, type GoogleServiceAccount } from '../utils/googleServiceAccount'
import { PRODUCT_NAME } from '../config/productEdition'

const logger = rootLogger.child({ module: 'AndroidPushService' })

export const ANDROID_ALERT_CHANNEL = 'credentis_alerts'

export interface AndroidPopup {
  title: string
  body: string
  path: string
}

let missingConfigLogged = false

export function popupForOffer(payload: Record<string, unknown>): AndroidPopup {
  const source = String(payload.sourceType || '')
  const job = /job|field|requisition|execution|inspection/i.test(source)
  if (job) {
    return {
      title: 'A job is waiting',
      body: `Open ${PRODUCT_NAME} to see what to do next.`,
      path: '/inbox',
    }
  }
  return {
    title: 'Something needs you',
    body: `Open ${PRODUCT_NAME} to see it.`,
    path: '/inbox',
  }
}

export function buildAndroidPopupMessage(deviceToken: string, popup: AndroidPopup, data?: Record<string, string>) {
  return {
    message: {
      token: deviceToken,
      notification: {
        title: popup.title,
        body: popup.body,
      },
      android: {
        priority: 'HIGH',
        ttl: '86400s',
        notification: {
          channel_id: ANDROID_ALERT_CHANNEL,
          icon: 'ic_stat_credentis',
          color: '#2188CA',
          notification_priority: 'PRIORITY_HIGH',
          visibility: 'PUBLIC',
          default_sound: true,
          default_vibrate_timings: true,
        },
      },
      data: data || {
        path: popup.path,
      },
    },
  }
}

function fcmConfig(): GoogleServiceAccount | null {
  return serviceAccountFrom(process.env.FCM_PROJECT_ID, process.env.FCM_CLIENT_EMAIL, process.env.FCM_PRIVATE_KEY)
}

async function fcmAccessToken(): Promise<{ projectId: string; accessToken: string } | null> {
  const config = fcmConfig()
  if (!config) {
    if (!missingConfigLogged) {
      missingConfigLogged = true
      logger.warn('Android popup notifications are not configured')
    }
    return null
  }

  const accessToken = await googleAccessToken(config, 'https://www.googleapis.com/auth/firebase.messaging')
  return accessToken ? { projectId: config.projectId, accessToken } : null
}

/** A nudge that an update is published. Opening the app is what installs it. */
export async function notifyMobileRelease(): Promise<void> {
  let access: { projectId: string; accessToken: string } | null = null
  try {
    access = await fcmAccessToken()
  } catch (error) {
    logger.warn(
      { err: error instanceof Error ? error.message : 'token request failed' },
      'App update nudge could not be authorised',
    )
    return
  }
  if (!access) return
  const popup: AndroidPopup = {
    title: 'Update the app',
    body: 'A new version is ready. Open the app to take it.',
    path: '/',
  }
  let tokens: string[] = []
  try {
    tokens = listAllDevicePushTokens()
  } catch (error) {
    logger.warn(
      { err: error instanceof Error ? error.message : 'token list failed' },
      'App update nudge could not list phones',
    )
    return
  }
  for (const deviceToken of tokens) {
    try {
      const message = buildAndroidPopupMessage(deviceToken, popup, { kind: 'app_update', path: '/' })
      await axios.post(`https://fcm.googleapis.com/v1/projects/${access.projectId}/messages:send`, message, {
        headers: { Authorization: `Bearer ${access.accessToken}` },
        timeout: 10000,
      })
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined
      if (status === 404 || status === 410) deleteDevicePushTokenValue(deviceToken)
      logger.warn({ status }, 'App update nudge was not delivered')
    }
  }
}

export async function notifyAndroidPopup(payload: Record<string, unknown>): Promise<void> {
  const tenantId = typeof payload.tenantId === 'string' ? payload.tenantId.trim() : ''
  if (!tenantId) return

  let access: { projectId: string; accessToken: string } | null = null
  try {
    access = await fcmAccessToken()
  } catch (error) {
    logger.warn(
      { tenantId, err: error instanceof Error ? error.message : 'token request failed' },
      'Android popup could not be authorised',
    )
    return
  }
  if (!access) return

  const popup = popupForOffer(payload)
  const tokens = listDevicePushTokens(tenantId)
  for (const deviceToken of tokens) {
    try {
      await axios.post(
        `https://fcm.googleapis.com/v1/projects/${access.projectId}/messages:send`,
        buildAndroidPopupMessage(deviceToken, popup),
        {
          headers: { Authorization: `Bearer ${access.accessToken}` },
          timeout: 10000,
        },
      )
      logger.info({ tenantId }, 'Android popup sent')
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined
      if (status === 404 || status === 410) {
        deleteDevicePushTokenValue(deviceToken)
      }
      logger.warn({ tenantId, status }, 'Android popup was not delivered')
    }
  }
}
