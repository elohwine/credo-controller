/**
 * Portal network busy — shared syncStore + axios interceptors.
 */
import axios from 'axios'
import { bindOnlineSyncStore, countsForProgress, useSyncStore, waitForIdle } from '../../../shared/state/syncStore'

export { useSyncStore, waitForIdle }

let interceptorsBound = false

/** Count axios reads for the header progress bar (writes spin their own button; skip with silentProgress: true). */
export function bindPortalSyncStore(): () => void {
  const unbindOnline = bindOnlineSyncStore()
  if (typeof window === 'undefined' || interceptorsBound) return unbindOnline
  interceptorsBound = true

  const started = axios.interceptors.request.use((config) => {
    if (countsForProgress(config as any)) {
      useSyncStore.getState().requestStarted()
      ;(config as any).__credentisCounted = true
    }
    return config
  })
  const ended = axios.interceptors.response.use(
    (response) => {
      if ((response.config as any).__credentisCounted) useSyncStore.getState().requestEnded()
      return response
    },
    (error) => {
      if (error?.config?.__credentisCounted) useSyncStore.getState().requestEnded()
      return Promise.reject(error)
    },
  )

  return () => {
    interceptorsBound = false
    axios.interceptors.request.eject(started)
    axios.interceptors.response.eject(ended)
    unbindOnline()
  }
}
