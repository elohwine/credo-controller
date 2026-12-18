import { useCallback, useRef, useState } from 'react'

import { busyGate } from './actionRules'

/**
 * One action at a time on a screen. The button that started it spins; the others are only disabled.
 * The top progress bar is for reads, not for these.
 */
export function useBusyAction<K extends string = string>() {
  const [busy, setBusy] = useState<K | null>(null)
  const gate = useRef(busyGate<K>(setBusy))
  const run = useCallback(<T,>(key: K, fn: () => Promise<T>) => gate.current.run(key, fn), [])
  /** This button's action is running: show its spinner. */
  const isBusy = useCallback((key: K) => busy === key, [busy])
  /** Another action is running: disable this button without a spinner. */
  const isOtherBusy = useCallback((key: K) => busy !== null && busy !== key, [busy])
  return { busy, run, isBusy, isOtherBusy }
}
