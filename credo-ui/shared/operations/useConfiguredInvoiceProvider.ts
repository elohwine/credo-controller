import { useEffect, useRef, useState } from 'react'

import type { CapabilityRoute } from '../../../src/config/connectedCapabilities'
import type { InvoiceProvider } from '../../../src/config/jobClientInvoice'

/**
 * The accounts software the organisation has set to issue customer invoices (Xero for now), read from
 * "Who keeps what" (`GET /api/finance/ledger/connected`). `null` when it is kept here or not loaded yet.
 * The api object is read through a ref, so a new object on each render does not reload the list.
 */
export function useConfiguredInvoiceProvider(
  api: { moneyConnected: () => Promise<CapabilityRoute[]> } | null | undefined,
  enabled: boolean,
) {
  const [provider, setProvider] = useState<InvoiceProvider | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const apiRef = useRef(api)
  apiRef.current = api
  const ready = Boolean(api)

  useEffect(() => {
    if (!enabled) return
    const current = apiRef.current
    if (!current) {
      setProvider(null)
      setError('Sign in to load the organisation’s customer-invoice setup.')
      return
    }

    let active = true
    setLoading(true)
    setError(null)
    current
      .moneyConnected()
      .then((routes: CapabilityRoute[]) => {
        if (!active) return
        const route = routes.find((entry) => entry.capability === 'customer_invoicing')
        setProvider(route && route.provider !== 'native' ? (route.provider as InvoiceProvider) : null)
      })
      .catch(() => {
        if (active) {
          setProvider(null)
          setError('Could not load the organisation’s customer-invoice setup.')
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [enabled, ready])

  return { provider, loading, error }
}
