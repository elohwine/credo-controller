import { useEffect, useState } from 'react'
import { Button, Group, Loader, NumberInput, Select, SimpleGrid, Stack, Switch, Text } from '@mantine/core'

import { dayWord, leaveTypeLabel } from '../../../src/config/leave'
import type { LeaveBalance, LeavePolicy, OperationsApi } from '../operations/operationsApi'

type Surface = 'portal' | 'phone'
type Notify = (message: string, tone: 'success' | 'error' | 'info') => void

const MONTHS = Array.from({ length: 12 }, (_, index) => ({
  value: String(index + 1),
  label: new Date(2026, index, 1).toLocaleDateString('en-GB', { month: 'long' }),
}))

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.'
}

function shortDate(value: string): string {
  return new Date(`${value}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

/** Holiday on one person's file: what they get this year, what is booked, and a hand override. */
export function PersonHoliday({
  api,
  employeeId,
  surface,
  canEdit,
  notify,
}: {
  api: OperationsApi | null
  employeeId: string
  surface: Surface
  canEdit: boolean
  notify: Notify
}) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [balance, setBalance] = useState<LeaveBalance | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [entitled, setEntitled] = useState<number | ''>('')
  const [carried, setCarried] = useState<number | ''>(0)

  useEffect(() => {
    if (!api) return
    setLoading(true)
    api
      .leaveBalance(employeeId)
      .then((data) => {
        setBalance(data)
        setEntitled(data.overridden ? data.entitled : '')
        setCarried(data.carried)
      })
      .catch((error) => notify(message(error), 'error'))
      .finally(() => setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, employeeId])

  const save = async () => {
    if (!api) return
    setBusy(true)
    try {
      const next = await api.setLeaveAllowance(employeeId, {
        entitledDays: entitled === '' ? null : Number(entitled),
        carriedDays: Number(carried) || 0,
      })
      setBalance(next)
      setEntitled(next.overridden ? next.entitled : '')
      setCarried(next.carried)
      notify('Holiday allowance saved', 'success')
    } catch (error) {
      notify(message(error), 'error')
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <Loader size="sm" />
  if (!balance) return <Text size="sm" c="dimmed">Holiday could not be loaded.</Text>
  return (
    <Stack gap="sm">
      <Text size="xs" c="dimmed">
        Holiday year {shortDate(balance.yearStart)} to {shortDate(balance.yearEnd)}
      </Text>
      <SimpleGrid cols={surface === 'phone' ? 2 : 4} spacing="xs">
        {[
          { label: 'Allowance', value: balance.entitled + balance.carried },
          { label: 'Bank holidays', value: balance.bankHolidayDays },
          { label: 'Booked', value: balance.booked },
          { label: 'Left', value: balance.remaining },
        ].map((tile) => (
          <Stack key={tile.label} gap={0}>
            <Text size="xs" c="dimmed">{tile.label}</Text>
            <Text fw={500} c={tile.label === 'Left' && tile.value < 0 ? 'danger' : undefined}>
              {dayWord(tile.value)}
            </Text>
          </Stack>
        ))}
      </SimpleGrid>
      {balance.bankHolidayDays > 0 && (
        <Text size="xs" c="dimmed">The allowance includes bank holidays, so they come out of it.</Text>
      )}
      {balance.bookings.length > 0 && (
        <Stack gap={2}>
          {balance.bookings.map((booking) => (
            <Text key={booking.requestId} size="sm">
              {leaveTypeLabel(booking.leaveType)} · {shortDate(booking.startDate)}
              {booking.endDate !== booking.startDate ? ` to ${shortDate(booking.endDate)}` : ''} · {dayWord(booking.days)}
            </Text>
          ))}
        </Stack>
      )}
      {canEdit && (
        <>
          <Group grow align="flex-start">
            <NumberInput
              size={size}
              label="Allowance this year"
              description="Leave empty to work it out from the rules"
              min={0}
              max={366}
              step={0.5}
              decimalScale={1}
              value={entitled}
              onChange={(value) => setEntitled(value === '' ? '' : Number(value))}
            />
            <NumberInput
              size={size}
              label="Carried from last year"
              min={0}
              max={60}
              step={0.5}
              decimalScale={1}
              value={carried}
              onChange={(value) => setCarried(value === '' ? '' : Number(value))}
            />
          </Group>
          <Group justify="flex-end">
            <Button size={size} radius="xl" loading={busy} onClick={() => void save()}>
              Save
            </Button>
          </Group>
        </>
      )}
    </Stack>
  )
}

/** The organisation's holiday rules, shown under the people list. */
export function HolidayRules({ api, surface, notify }: { api: OperationsApi | null; surface: Surface; notify: Notify }) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [policy, setPolicy] = useState<LeavePolicy | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!api) return
    api
      .leavePolicy()
      .then(setPolicy)
      .catch((error) => notify(message(error), 'error'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api])

  const save = async () => {
    if (!api || !policy) return
    setBusy(true)
    try {
      setPolicy(await api.saveLeavePolicy(policy))
      notify('Holiday rules saved. Everyone’s allowance now follows them.', 'success')
    } catch (error) {
      notify(message(error), 'error')
    } finally {
      setBusy(false)
    }
  }

  if (!policy) return <Loader size="sm" />
  return (
    <Stack gap="sm">
      <Group grow align="flex-start">
        <Select
          size={size}
          label="Holiday year starts"
          data={MONTHS}
          value={String(policy.yearStartMonth)}
          allowDeselect={false}
          onChange={(value) => value && setPolicy({ ...policy, yearStartMonth: Number(value) })}
        />
        <NumberInput
          size={size}
          label="Days a year, full time"
          min={0}
          max={366}
          step={0.5}
          decimalScale={1}
          value={policy.annualDays}
          onChange={(value) => setPolicy({ ...policy, annualDays: Number(value) || 0 })}
        />
      </Group>
      <Group grow align="flex-start">
        <NumberInput
          size={size}
          label="Full-time hours a week"
          description="Part-time allowances are scaled from this"
          min={1}
          max={80}
          decimalScale={1}
          value={policy.fullTimeHours}
          onChange={(value) => setPolicy({ ...policy, fullTimeHours: Number(value) || 37.5 })}
        />
        <NumberInput
          size={size}
          label="Days people may carry over"
          min={0}
          max={60}
          step={0.5}
          decimalScale={1}
          value={policy.carryOverDays}
          onChange={(value) => setPolicy({ ...policy, carryOverDays: Number(value) || 0 })}
        />
      </Group>
      <Switch
        size={size}
        label="The allowance includes bank holidays"
        description="UK statutory holiday is 28 days for full time, bank holidays included"
        checked={policy.includesBankHolidays}
        onChange={(event) => setPolicy({ ...policy, includesBankHolidays: event.currentTarget.checked })}
        styles={{ body: { minHeight: 48, alignItems: 'center' } }}
      />
      <Group justify="flex-end">
        <Button size={size} radius="xl" loading={busy} onClick={() => void save()}>
          Save
        </Button>
      </Group>
    </Stack>
  )
}
