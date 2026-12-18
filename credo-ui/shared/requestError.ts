/**
 * Turn a failed request into words a person can act on.
 *
 * The server's own 4xx message is kept because it explains what to fix. Gateway, server and
 * connection failures never show raw codes such as "Request failed with status code 502".
 */
/** A thrown Error that never went over the network (e.g. "Please say why you are declining."). */
function isLocalError(err: any): boolean {
  return !!err && !err.response && !err.request && !err.isAxiosError && err.code !== 'ECONNABORTED' && !!err.message
}

/** A plain-language 503 message from the API (e.g. a missing server setting) that the user/admin can act on. */
function isPlainServerNotice(message: string): boolean {
  if (!message || message.length > 200 || /[\r\n<>]/.test(message)) return false
  if (/\b(internal|exception|stack|sqlite|econn|enoent|enotfound|bad gateway|service unavailable|gateway timeout)\b/i.test(message)) {
    return false
  }
  return true
}

/** `reading`: the request only loaded something, so there are no entries to keep. */
export function friendlyRequestError(err: any, fallback = 'Something went wrong. Try again.', options: { reading?: boolean } = {}): string {
  if (isLocalError(err)) return String(err.message)
  const status = Number(err?.response?.status || 0)
  const serverMessage = String(err?.response?.data?.error || err?.response?.data?.message || '').trim()
  if (err?.code === 'ECONNABORTED' || /timeout/i.test(String(err?.message || ''))) {
    return options.reading
      ? 'This took too long to load. Check your connection and try again.'
      : 'The server took too long to answer. Your entries are kept; try again.'
  }
  if (!err?.response) {
    return 'No connection to the server. Check your data or Wi-Fi; your entries are kept, try again.'
  }
  if (status === 413) return 'That is too large to send. Use a smaller photo or fewer photos.'
  if (status >= 500) {
    if (status === 503 && isPlainServerNotice(serverMessage)) return serverMessage
    return status === 502 || status === 503 || status === 504
      ? 'The server is not reachable right now. Your entries are kept; try again in a moment.'
      : 'The server hit a problem saving this. Your entries are kept; try again.'
  }
  if (status === 401 && !serverMessage) return 'Your sign-in has ended. Sign in again to continue.'
  if (status === 403 && !serverMessage) return 'You do not have access to do this.'
  if (status === 404 && !serverMessage) return 'This could not be found. It may have been removed.'
  return serverMessage || String(err?.message || '') || fallback
}

/** Retry only makes sense when the failure was the network or the server, not the request itself. */
export function isRetryableRequestError(err: any): boolean {
  if (isLocalError(err)) return false
  const status = Number(err?.response?.status || 0)
  return !err?.response || status >= 500 || status === 408 || status === 429 || err?.code === 'ECONNABORTED'
}
