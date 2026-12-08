import { useEffect, useState } from 'react'

import type { InvoiceProvider } from '../../../src/config/jobClientInvoice'
import type { CapabilityRoute } from '../../../src/config/connectedCapabilities'
import type { BooksApi } from '../books/booksApi'

export function useConfiguredInvoiceProvider(books: BooksApi | null, enabled: boolean) {
  const [provider, setProvider] = useState<InvoiceProvider | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!enabled) return
    if (!books) {
      setProvider(null)
      setError('Sign in to load the organisation’s customer-invoice setup.')
      return
    }

    let active = true
    setLoading(true)
    setError(null)
    books
      .connected()
      .then((routes: CapabilityRoute[]) => {
        if (!active) return
        const route = routes.find((entry) => entry.capability === 'customer_invoicing')
        setProvider(route && route.provider !== 'native' ? route.provider : null)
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
  }, [books, enabled])

  return { provider, loading, error }
}
