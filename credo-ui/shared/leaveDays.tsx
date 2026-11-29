import React, { useEffect, useMemo, useState } from 'react'
import { Checkbox, Group, Stack, Text } from '@mantine/core'

import { countWorkingDays, dayWord, usesAllowance } from '../../src/config/leave'

interface BalanceFacts {
  remaining: number
  yearEnd: string
}

/**
 * Under the dates on a leave request, on the portal and the phone: half-day choices, the working
 * days the request takes (weekends and bank holidays left out), and the allowance left after it.
 * The server counts the same way when the request is approved.
 */
export function LeaveDaysSummary({
  backend,
  token,
  orgTenantId,
  leaveType,
  startDate,
  endDate,
  halfDayStart,
  halfDayEnd,
  onHalfDays,
  onDays,
}: {
  backend: string
  token: string | null | undefined
  orgTenantId?: string
  leaveType?: string
  startDate?: string
  endDate?: string
  halfDayStart?: boolean
  halfDayEnd?: boolean
  onHalfDays: (half: { halfDayStart: boolean; halfDayEnd: boolean }) => void
  onDays: (days: number) => void
}) {
  const [holidays, setHolidays] = useState<Array<{ date: string; name: string }>>([])
  const [balance, setBalance] = useState<BalanceFacts | null>(null)
  const base = backend.replace(/\/$/, '')
  const org = orgTenantId ? `orgTenantId=${encodeURIComponent(orgTenantId)}` : ''

  useEffect(() => {
    if (!token || !orgTenantId) return
    fetch(`${base}/api/hr/leave/mine?${org}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => setBalance(data?.balance || null))
      .catch(() => setBalance(null))
  }, [base, org, token, orgTenantId])

  useEffect(() => {
    if (!token || !startDate || !endDate || endDate < startDate) {
      setHolidays([])
      return
    }
    fetch(`${base}/api/hr/leave/holidays?from=${startDate}&to=${endDate}${org ? `&${org}` : ''}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((response) => (response.ok ? response.json() : { holidays: [] }))
      .then((data) => setHolidays(data?.holidays || []))
      .catch(() => setHolidays([]))
  }, [base, org, token, startDate, endDate])

  const days = useMemo(
    () =>
      startDate && endDate
        ? countWorkingDays(startDate, endDate, { holidays: holidays.map((h) => h.date), halfDayStart, halfDayEnd })
        : 0,
    [startDate, endDate, holidays, halfDayStart, halfDayEnd],
  )
  useEffect(() => onDays(days), [days]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!startDate || !endDate) return null
  const oneDay = startDate === endDate
  const after = balance ? Math.round((balance.remaining - days) * 2) / 2 : null
  return (
    <Stack gap={6}>
      <Group gap="md">
        <Checkbox
          label={oneDay ? 'Half a day' : 'Half day at the start'}
          checked={Boolean(halfDayStart)}
          onChange={(event) => onHalfDays({ halfDayStart: event.currentTarget.checked, halfDayEnd: Boolean(halfDayEnd) })}
          styles={{ body: { minHeight: 48, alignItems: 'center' } }}
        />
        {!oneDay && (
          <Checkbox
            label="Half day at the end"
            checked={Boolean(halfDayEnd)}
            onChange={(event) => onHalfDays({ halfDayStart: Boolean(halfDayStart), halfDayEnd: event.currentTarget.checked })}
            styles={{ body: { minHeight: 48, alignItems: 'center' } }}
          />
        )}
      </Group>
      {endDate < startDate ? (
        <Text size="sm" c="danger">The last day must be on or after the first day.</Text>
      ) : (
        <Text size="sm">
          {days > 0 ? `${dayWord(days)} off work` : 'No working days in these dates'}
          {holidays.length > 0 && <Text span c="dimmed">{` · ${holidays.map((h) => h.name).join(', ')} not counted`}</Text>}
        </Text>
      )}
      {balance && usesAllowance(leaveType) && after !== null && (
        <Text size="sm" c={after < 0 ? 'danger' : 'dimmed'}>
          {after < 0
            ? `This is ${dayWord(-after)} more than you have left. Your manager can still agree it.`
            : `You have ${dayWord(balance.remaining)} left this holiday year; ${dayWord(after)} after this.`}
        </Text>
      )}
    </Stack>
  )
}
