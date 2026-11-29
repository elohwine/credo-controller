import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { notifications } from '@mantine/notifications'

import { EnvContext } from '@/pages/_app'
import { saveExport } from '@/lib/exportFile'
import { getOrgScopedToken } from '@/utils/organizationContext'
import { getPreferredTenantToken } from '@/utils/portalTenant'
import { booksApi } from '../../shared/books/booksApi'
import { operationsApi } from '../../shared/operations/operationsApi'

/** Stores, vans and incoming jobs, and the books, for the active organisation. */
export function usePortalOperations() {
  const env = useContext(EnvContext)
  const backend = env.NEXT_PUBLIC_VC_REPO
  // Read after mount so the server render and the first browser render match.
  const [token, setToken] = useState<string | null>(null)
  useEffect(() => setToken(getOrgScopedToken() || getPreferredTenantToken() || null), [])
  const api = useMemo(() => (token && backend ? operationsApi(backend, token) : null), [backend, token])
  const books = useMemo(() => (token && backend ? booksApi(backend, token) : null), [backend, token])
  const notify = useCallback((message: string, tone: 'success' | 'error' | 'info') => {
    notifications.show({ message, color: tone === 'error' ? 'red' : tone === 'success' ? 'teal' : 'blue' })
  }, [])
  const saveCsv = useCallback((name: string, body: string) => saveExport(name, 'text/csv', body), [])
  return { api, books, notify, saveCsv }
}
