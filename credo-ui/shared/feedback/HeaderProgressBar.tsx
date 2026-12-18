import { useEffect, useState } from 'react'
import { useSyncStore } from '../state/syncStore'
import { useBackgroundBusyFromTasks } from '../state/taskStore'

/** Wait this long before showing the bar, so quick answers never flash it. */
const SHOW_DELAY_MS = 400
/** Keep it up at least this long once shown, so it never flickers. */
const MIN_VISIBLE_MS = 500

export interface UseBackgroundBusyOptions {
  /** Extra busy signal (TanStack Query fetching). Mutations are left out: their button spins. */
  extraBusy?: boolean
  /** When true, hide the bar (phone pull-to-refresh owns the chrome). */
  suppress?: boolean
}

/** True while something is being read from the server, or a non-blocking task runs. */
export function useBackgroundBusy(options: UseBackgroundBusyOptions = {}): boolean {
  const inflight = useSyncStore((state) => state.inflight)
  const tasksBusy = useBackgroundBusyFromTasks()
  const busy = inflight > 0 || tasksBusy || Boolean(options.extraBusy)
  const suppress = Boolean(options.suppress)
  const [visible, setVisible] = useState(false)
  const [shownAt, setShownAt] = useState(0)

  useEffect(() => {
    if (busy && !suppress) {
      if (visible) return
      const timer = window.setTimeout(() => {
        setVisible(true)
        setShownAt(Date.now())
      }, SHOW_DELAY_MS)
      return () => window.clearTimeout(timer)
    }
    if (!visible) return
    const wait = Math.max(0, MIN_VISIBLE_MS - (Date.now() - shownAt))
    const timer = window.setTimeout(() => setVisible(false), wait)
    return () => window.clearTimeout(timer)
  }, [busy, suppress, visible, shownAt])

  return visible
}

/**
 * The thin bar under the header. Content stays on screen and usable while it runs
 * (Material 3: linear progress for background work on content already shown).
 */
export function HeaderProgressBar({ active }: { active: boolean }) {
  return (
    <div
      className="credentis-progress-track"
      data-active={active ? 'true' : 'false'}
      role={active ? 'progressbar' : undefined}
      aria-label={active ? 'Updating' : undefined}
      aria-busy={active}
    >
      {active ? <div className="credentis-progress-bar" /> : null}
    </div>
  )
}
