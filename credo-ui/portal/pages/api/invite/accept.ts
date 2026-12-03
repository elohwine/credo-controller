import type { NextApiRequest, NextApiResponse } from 'next'
import axios from 'axios'

/** Same-origin accept. A webview that blocks a call to the API host still reaches this page. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ message: 'Method not allowed' })
  const backend = process.env.NEXT_PUBLIC_VC_REPO || process.env.BACKEND_URL || ''
  if (!/^https?:\/\//.test(backend)) return res.status(503).json({ message: 'The invite page is not configured.' })
  try {
    const response = await axios.post(`${backend.replace(/\/$/, '')}/api/wallet/auth/invite/accept`, req.body, {
      timeout: 45000,
      headers: { 'Content-Type': 'application/json' },
      validateStatus: () => true,
    })
    res.setHeader('Cache-Control', 'no-store')
    return res.status(response.status).json(response.data)
  } catch {
    return res.status(503).json({ message: 'The invitation could not be accepted. Wait a moment and try again.' })
  }
}
