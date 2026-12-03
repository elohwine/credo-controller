/**
 * Stands in for React when a test imports a shared UI helper (credo-ui/shared/guides.ts) only for its
 * plain functions. The hooks in that file are never called there.
 */
export const useCallback = () => undefined
export const useEffect = () => undefined
export const useSyncExternalStore = () => undefined
