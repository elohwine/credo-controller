/**
 * Phone sync chrome: shared inflight/online plus pull-to-refresh (phone-only).
 */
import { create } from 'zustand'
import {
  bindOnlineSyncStore,
  useSyncStore as useSharedSyncStore,
  waitForIdle,
} from '../../../shared/state/syncStore'

export type PullState = 'idle' | 'pulling' | 'armed' | 'refreshing'

interface PullOnlyState {
  pull: PullState
  pullDistance: number
  setPull: (pull: PullState, distance?: number) => void
}

const usePullStore = create<PullOnlyState>((set) => ({
  pull: 'idle',
  pullDistance: 0,
  setPull: (pull, distance = 0) => set({ pull, pullDistance: distance }),
}))

/**
 * Combined phone sync store API (same shape as before for api.ts / HeaderProgressBar).
 */
type Combined = {
  inflight: number
  online: boolean
  pull: PullState
  pullDistance: number
  requestStarted: () => void
  requestEnded: () => void
  setOnline: (online: boolean) => void
  setPull: (pull: PullState, distance?: number) => void
}

export function useSyncStore(): Combined
export function useSyncStore<T>(selector: (state: Combined) => T): T
export function useSyncStore<T>(selector?: (state: Combined) => T): any {
  const inflight = useSharedSyncStore((s) => s.inflight)
  const online = useSharedSyncStore((s) => s.online)
  const pull = usePullStore((s) => s.pull)
  const pullDistance = usePullStore((s) => s.pullDistance)
  const combined: Combined = {
    inflight,
    online,
    pull,
    pullDistance,
    requestStarted: () => useSharedSyncStore.getState().requestStarted(),
    requestEnded: () => useSharedSyncStore.getState().requestEnded(),
    setOnline: (value) => useSharedSyncStore.getState().setOnline(value),
    setPull: (pullState, distance) => usePullStore.getState().setPull(pullState, distance),
  }
  return selector ? selector(combined) : combined
}

useSyncStore.getState = (): Combined => ({
  inflight: useSharedSyncStore.getState().inflight,
  online: useSharedSyncStore.getState().online,
  pull: usePullStore.getState().pull,
  pullDistance: usePullStore.getState().pullDistance,
  requestStarted: () => useSharedSyncStore.getState().requestStarted(),
  requestEnded: () => useSharedSyncStore.getState().requestEnded(),
  setOnline: (value) => useSharedSyncStore.getState().setOnline(value),
  setPull: (pullState, distance) => usePullStore.getState().setPull(pullState, distance),
})

export { waitForIdle }

export function bindSyncStore(): () => void {
  return bindOnlineSyncStore()
}
