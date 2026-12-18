/**
 * Background network busy for the thin header progress bar (portal + phone).
 * Axios (or fetch) interceptors call requestStarted / requestEnded.
 * Pull-to-refresh and online flags stay phone-local where Capacitor owns them.
 */
import { create } from 'zustand'

interface SyncState {
  inflight: number
  online: boolean
  requestStarted: () => void
  requestEnded: () => void
  setOnline: (online: boolean) => void
}

export const useSyncStore = create<SyncState>((set) => ({
  inflight: 0,
  online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  requestStarted: () => set((state) => ({ inflight: state.inflight + 1 })),
  requestEnded: () => set((state) => ({ inflight: Math.max(0, state.inflight - 1) })),
  setOnline: (online) => set({ online }),
}))

export { countsForProgress } from './actionRules'

let onlineBound = false

export function bindOnlineSyncStore(): () => void {
  if (typeof window === 'undefined' || onlineBound) return () => undefined
  onlineBound = true
  const update = () => useSyncStore.getState().setOnline(navigator.onLine !== false)
  update()
  window.addEventListener('online', update)
  window.addEventListener('offline', update)
  return () => {
    onlineBound = false
    window.removeEventListener('online', update)
    window.removeEventListener('offline', update)
  }
}

/** Resolves once no counted server call has been running for a moment (or after `maxMs`). */
export function waitForIdle(maxMs = 15000): Promise<void> {
  return new Promise((resolve) => {
    const started = Date.now()
    let quietSince = 0
    const tick = () => {
      const { inflight } = useSyncStore.getState()
      const now = Date.now()
      if (inflight === 0) {
        if (!quietSince) quietSince = now
        if (now - quietSince >= 250) return resolve()
      } else {
        quietSince = 0
      }
      if (now - started >= maxMs) return resolve()
      window.setTimeout(tick, 100)
    }
    window.setTimeout(tick, 150)
  })
}
