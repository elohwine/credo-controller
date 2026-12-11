import { useEffect, useRef, useState } from 'react'

import type { OperationsApi } from '../operations/operationsApi'
import type { RunningJobRecords } from './runningJobs'

/**
 * The assignment and completion cards of the jobs in the Running jobs strip, so the stepper can show them as
 * accepted or waiting. Fetched once per set of jobs; a failure just leaves the cards out of the stepper.
 */
export function useJobRecordStates(api: OperationsApi | null, runIds: string[]): Record<string, RunningJobRecords> {
  const [states, setStates] = useState<Record<string, RunningJobRecords>>({})
  const key = [...new Set(runIds)].sort().join(',')
  const apiRef = useRef(api)
  apiRef.current = api
  const ready = Boolean(api)
  useEffect(() => {
    const current = apiRef.current
    if (!current || !key) return
    let cancelled = false
    current
      .jobRecordStates(key.split(','))
      .then((rows) => {
        if (cancelled) return
        setStates(Object.fromEntries(rows.map((row) => [row.runId, { assignment: row.assignment, completion: row.completion }])))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [ready, key])
  return states
}
