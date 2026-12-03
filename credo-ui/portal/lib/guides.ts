import { useContext, useEffect, useMemo, useState } from 'react'
import axios from 'axios'
import { EnvContext } from '@/pages/_app'
import { getPersonalWalletTenantId, getPersonalWalletToken } from '@/utils/portalTenant'
import { SECTION_TIP_KEYS, useGuides, type GuideClient, type GuideKey } from '../../shared/guides'

export const TIP_KEYS: GuideKey[] = SECTION_TIP_KEYS

const headers = () => ({ Authorization: `Bearer ${getPersonalWalletToken() || ''}` })

export function makeGuideClient(backend: string): GuideClient {
  return {
    get: async (path) => (await axios.get(`${backend}${path}`, { headers: headers() })).data,
    put: async (path, body) => (await axios.put(`${backend}${path}`, body, { headers: headers() })).data,
    post: async (path, body) => (await axios.post(`${backend}${path}`, body, { headers: headers() })).data,
  }
}

/** Guide progress belongs to the person, so it always uses the personal wallet session. */
export function useGuideClient(): GuideClient {
  return useGuideBackend().client
}

/** The client, and whether the runtime settings have loaded. Before then the backend is only a guess. */
function useGuideBackend(): { client: GuideClient; known: boolean } {
  const env = useContext(EnvContext)
  const known = Boolean(env?.NEXT_PUBLIC_VC_REPO)
  const backend = env?.NEXT_PUBLIC_VC_REPO || 'http://localhost:3000'
  const client = useMemo(() => makeGuideClient(backend), [backend])
  return { client, known }
}

export function useAppGuides() {
  const { client, known } = useGuideBackend()
  const [account, setAccount] = useState<string | null>(null)
  useEffect(() => {
    setAccount(getPersonalWalletTenantId() || null)
  }, [])
  // Load only once the real backend is known, so the first render does not call localhost.
  return { ...useGuides(account && known ? client : null, account), client }
}
