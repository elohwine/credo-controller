import { useIsFetching, useIsMutating } from '@tanstack/react-query'
import {
  HeaderProgressBar as SharedHeaderProgressBar,
  useBackgroundBusy as useSharedBackgroundBusy,
} from '../../../shared/feedback/HeaderProgressBar'
import { useSyncStore } from '@/lib/state/sync'

/** True while anything is being fetched from or sent to the server (debounced). */
export function useBackgroundBusy(): boolean {
  const pull = useSyncStore((state) => state.pull)
  const fetching = useIsFetching()
  const mutating = useIsMutating()
  return useSharedBackgroundBusy({
    extraBusy: fetching > 0 || mutating > 0,
    suppress: pull === 'refreshing',
  })
}

export function HeaderProgressBar({ active }: { active: boolean }) {
  return <SharedHeaderProgressBar active={active} />
}
