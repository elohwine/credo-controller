/**
 * The one HTTP call the live Xero and SenseHR links use. Tests replace it; the server uses fetch.
 */
export interface ConnectedHttpResponse {
  status: number
  body: unknown
  /** Seconds to wait, when a busy service said so (`Retry-After`). */
  retryAfter?: number
}

export type ConnectedHttp = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<ConnectedHttpResponse>

const fetchHttp: ConnectedHttp = async (url, init) => {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) })
  const text = await response.text()
  let body: unknown = null
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = text
    }
  }
  const retryAfter = Number(response.headers.get('retry-after'))
  return { status: response.status, body, retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined }
}

let current: ConnectedHttp = fetchHttp

export function connectedHttp(url: string, init: { method: string; headers: Record<string, string>; body?: string }) {
  return current(url, init)
}

/** Pass null to go back to fetch. */
export function setConnectedHttp(next: ConnectedHttp | null) {
  current = next || fetchHttp
}
