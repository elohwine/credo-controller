import { useEffect, useState } from 'react'

import { booksApi } from '../books/booksApi'

import { xeroBooksLine } from './xeroBooksLine'

/** Looks up those amounts owed once. Missing or unsigned calls return no lines. */
export function useXeroBooksLines(
  backend: string,
  token: string | null | undefined,
  obligationIds: Array<string | undefined>,
): Record<string, string> {
  const [lines, setLines] = useState<Record<string, string>>({})
  const key = [...new Set(obligationIds.filter((id): id is string => Boolean(id)))].sort().join(',')
  useEffect(() => {
    if (!token || !key) {
      setLines({})
      return
    }
    let cancel = false
    booksApi(backend, token)
      .xeroRecords(key.split(','))
      .then((records) => {
        if (cancel) return
        const next: Record<string, string> = {}
        for (const record of records) {
          const line = xeroBooksLine(record)
          if (line) next[record.obligationId] = line
        }
        setLines(next)
      })
      .catch(() => {
        if (!cancel) setLines({})
      })
    return () => {
      cancel = true
    }
  }, [backend, token, key])
  return lines
}
