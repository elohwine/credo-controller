/**
 * Rules for what shows as busy, kept free of React and zustand so both apps and the tests share them.
 */

/**
 * Which server calls move the header bar: reads only. A save, send or sign-in already spins its own
 * button, so the bar would be a second spinner. `silentProgress: true` leaves a read out too.
 */
export function countsForProgress(config: { method?: string; silentProgress?: boolean } | undefined): boolean {
  if (!config || config.silentProgress) return false
  const method = String(config.method || 'get').toLowerCase()
  return method === 'get' || method === 'head'
}

/**
 * One action at a time on a screen. The button that started it spins; the others are only disabled.
 * A second tap while one runs is ignored.
 */
export function busyGate<K extends string>(onChange: (key: K | null) => void) {
  let current: K | null = null
  return {
    get current() {
      return current
    },
    async run<T>(key: K, fn: () => Promise<T>): Promise<T | undefined> {
      if (current !== null) return undefined
      current = key
      onChange(key)
      try {
        return await fn()
      } finally {
        current = null
        onChange(null)
      }
    },
  }
}
