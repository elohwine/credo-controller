import type { NextApiRequest, NextApiResponse } from 'next'
import axios from 'axios'

/** Same-origin read of an invite. The phone's own browser then never calls the API host. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ message: 'Method not allowed' })
  const code = typeof req.query.code === 'string' ? req.query.code : ''
  if (!code || code.length > 200) return res.status(404).json({ message: 'This invite link is incomplete.' })
  const backend = process.env.NEXT_PUBLIC_VC_REPO || process.env.BACKEND_URL || ''
  if (!/^https?:\/\//.test(backend)) return res.status(503).json({ message: 'The invite page is not configured.' })
  try {
    const response = await axios.get(`${backend.replace(/\/$/, '')}/api/wallet/auth/invite/${encodeURIComponent(code)}`, {
      timeout: 45000,
      validateStatus: () => true,
    })
    res.setHeader('Cache-Control', 'no-store')
    return res.status(response.status).json(response.data)
  } catch {
    return res.status(503).json({ message: 'The invitation could not be loaded. Wait a moment and open the link again.' })
  }
}
