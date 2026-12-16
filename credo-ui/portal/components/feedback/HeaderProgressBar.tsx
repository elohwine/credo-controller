import { useIsFetching, useIsMutating } from '@tanstack/react-query'
import {
  HeaderProgressBar as SharedHeaderProgressBar,
  useBackgroundBusy as useSharedBackgroundBusy,
} from '../../../shared/feedback/HeaderProgressBar'

export function useBackgroundBusy(): boolean {
  const fetching = useIsFetching()
  const mutating = useIsMutating()
  return useSharedBackgroundBusy({
    extraBusy: fetching > 0 || mutating > 0,
  })
}

export function HeaderProgressBar({ active }: { active: boolean }) {
  return <SharedHeaderProgressBar active={active} />
}
