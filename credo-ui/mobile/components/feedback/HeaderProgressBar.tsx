import { useIsFetching } from '@tanstack/react-query'
import {
  HeaderProgressBar as SharedHeaderProgressBar,
  useBackgroundBusy as useSharedBackgroundBusy,
} from '../../../shared/feedback/HeaderProgressBar'
import { useSyncStore } from '@/lib/state/sync'

/** True while something is being read from the server (debounced). A write spins its own button. */
export function useBackgroundBusy(): boolean {
  const pull = useSyncStore((state) => state.pull)
  const fetching = useIsFetching()
  return useSharedBackgroundBusy({
    extraBusy: fetching > 0,
    suppress: pull === 'refreshing',
  })
}

export function HeaderProgressBar({ active }: { active: boolean }) {
  return <SharedHeaderProgressBar active={active} />
}
