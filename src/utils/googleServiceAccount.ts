import axios from 'axios'
import jwt from 'jsonwebtoken'

export interface GoogleServiceAccount {
  projectId: string
  clientEmail: string
  privateKey: string
}

const cached = new Map<string, { token: string; exp: number }>()

/** Private keys pasted into an env file keep their line breaks as `\n`. */
export function serviceAccountFrom(projectId?: string, clientEmail?: string, privateKey?: string): GoogleServiceAccount | null {
  const project = projectId?.trim()
  const email = clientEmail?.trim()
  const key = privateKey?.replace(/\\n/g, '\n').trim()
  if (!project || !email || !key) return null
  return { projectId: project, clientEmail: email, privateKey: key }
}

/** An OAuth access token for a service account, kept until a minute before it expires. */
export async function googleAccessToken(account: GoogleServiceAccount, scope: string): Promise<string | null> {
  const cacheKey = `${account.clientEmail} ${scope}`
  const now = Math.floor(Date.now() / 1000)
  const hit = cached.get(cacheKey)
  if (hit && hit.exp - 60 > now) return hit.token

  const assertion = jwt.sign(
    {
      iss: account.clientEmail,
      sub: account.clientEmail,
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
      scope,
    },
    account.privateKey,
    { algorithm: 'RS256' },
  )

  const { data } = await axios.post(
    'https://oauth2.googleapis.com/token',
    new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 },
  )

  const token = typeof data?.access_token === 'string' ? data.access_token : ''
  if (!token) return null
  cached.set(cacheKey, { token, exp: now + (Number(data?.expires_in) || 3600) })
  return token
}
