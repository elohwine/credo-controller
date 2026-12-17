import { useCallback, useEffect, useState } from 'react'
import { Badge, Button, Drawer, Group, Loader, NumberInput, Paper, SimpleGrid, Stack, Text, TextInput } from '@mantine/core'

import {
  TIMESHEET_STATUS_WORDS,
  hoursWord,
  type AttendanceEntry,
  type ClockStatus,
  type OperationsApi,
  type TimesheetWeek,
} from '../operations/operationsApi'
import { Row } from '../operations/OperationsRegisters'

type Surface = 'portal' | 'phone'
type Notify = (message: string, tone: 'success' | 'error' | 'info') => void

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.'
}

const clockTime = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
const shortDay = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

import { lastClockLocationError, readClockLocation } from '../location'

/** Optional device point for clock-in / clock-out. Asks the system dialog; never throws. */
async function optionalPosition(): Promise<{ lat?: number; lng?: number }> {
  const fix = await readClockLocation()
  return fix ? { lat: fix.lat, lng: fix.lng } : {}
}

const LOCATION_LATER =
  'Turn on location when you can so nearby jobs can find you. You are not tracked afterwards.'

/**
 * After a soft ask that returned no point: always prefer the Cap/browser miss reason so we never
 * hide a permission or GPS-off failure behind the vague later line.
 */
function locationMissWords(): string {
  const reason = lastClockLocationError().trim()
  return reason || LOCATION_LATER
}

const SOURCE_WORDS: Record<AttendanceEntry['source'], string> = {
  phone: 'Clocked on the phone',
  job_arrival: 'Started by arriving at a job',
  manager: 'Entered by the office',
}

/**
 * Clock in and out, and send the week for approval. On the phone home screen and the website home,
 * once per organisation that has staff time switched on and lists the person as staff. `api` is
 * signed in as the person's own account.
 */
export function TimeClock({ api, surface, notify }: { api: OperationsApi | null; surface: Surface; notify: Notify }) {
  const [targets, setTargets] = useState<Array<{ orgTenantId: string; orgName: string }>>([])
  useEffect(() => {
    api
      ?.memberOrgs()
      .then((orgs) => setTargets(orgs.filter((org) => org.kinds.includes('hr.timesheet'))))
      .catch(() => setTargets([]))
  }, [api])
  return (
    <>
      {targets.map((target) => (
        <OneClock key={target.orgTenantId} api={api} surface={surface} target={target} showName={targets.length > 1} notify={notify} />
      ))}
    </>
  )
}

function OneClock({
  api,
  surface,
  target,
  showName,
  notify,
}: {
  api: OperationsApi | null
  surface: Surface
  target: { orgTenantId?: string; orgName?: string }
  showName: boolean
  notify: Notify
}) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [status, setStatus] = useState<ClockStatus | null>(null)
  const [hidden, setHidden] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [closing, setClosing] = useState(false)
  const [breakMinutes, setBreakMinutes] = useState<number | ''>(0)

  const load = useCallback(() => {
    api
      ?.myClock(target.orgTenantId)
      .then((data) => {
        setStatus(data)
        setHidden(false)
      })
      // Not on this organisation's staff list (or the work area is off): no clock to show.
      .catch(() => setHidden(true))
  }, [api, target.orgTenantId])
  useEffect(load, [load])

  const act = async (key: string, task: () => Promise<unknown>, done: string) => {
    setBusy(key)
    try {
      await task()
      notify(done, 'success')
      load()
    } catch (error) {
      notify(message(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  if (hidden || !api) return null
  if (!status) return <Loader size="sm" />
  const sheet = status.week.timesheet
  const canSend = !status.open && status.week.minutes > 0 && (!sheet || sheet.status === 'rejected')
  return (
    <Paper withBorder radius="md" p="md">
      <Stack gap="xs">
        <Group justify="space-between" wrap="nowrap">
          <Stack gap={0}>
            <Text fw={500}>{showName && target.orgName ? `Work time · ${target.orgName}` : 'Work time'}</Text>
            <Text size="sm" c="dimmed">
              {status.open ? `Clocked in at ${clockTime(status.open.clockInAt)} · ${hoursWord(status.todayMinutes)} today` : `Not clocked in · ${hoursWord(status.todayMinutes)} today`}
            </Text>
          </Stack>
          {status.open ? (
            <Button size={size} mih={48} radius="xl" color="warning" onClick={() => setClosing(true)}>
              Clock out
            </Button>
          ) : (
            <Button
              size={size}
              mih={48}
              radius="xl"
              loading={busy === 'in'}
              onClick={() =>
                void (async () => {
                  setBusy('in')
                  try {
                    const point = await optionalPosition()
                    await api.clockIn(point, target.orgTenantId)
                    notify('Clocked in. Have a good day.', 'success')
                    if (point.lat == null || point.lng == null) notify(locationMissWords(), 'info')
                    load()
                  } catch (error) {
                    notify(message(error), 'error')
                  } finally {
                    setBusy(null)
                  }
                })()
              }
            >
              Clock in
            </Button>
          )}
        </Group>
        {!status.open && (
          <Text size="xs" c="dimmed">
            Location helps the office send you nearby jobs. The phone asks once; you are not tracked afterwards.
          </Text>
        )}
        {status.open && status.open.located === false && (
          <Group justify="space-between" wrap="nowrap" gap="sm" align="flex-start">
            <Text size="sm" c="dimmed">
              Share your location so the office can see who is close to a job.
            </Text>
            <Button
              size="xs"
              mih={surface === 'phone' ? 48 : undefined}
              radius="xl"
              loading={busy === 'where'}
              onClick={() =>
                void (async () => {
                  setBusy('where')
                  try {
                    const point = await optionalPosition()
                    if (point.lat == null || point.lng == null) {
                      notify(locationMissWords(), 'info')
                      return
                    }
                    await api.clockIn(point, target.orgTenantId)
                    notify('Location saved. You are clocked in.', 'success')
                    load()
                  } catch (error) {
                    notify(message(error), 'error')
                  } finally {
                    setBusy(null)
                  }
                })()
              }
            >
              Allow location to finish clock-in
            </Button>
          </Group>
        )}
        <Group justify="space-between" wrap="nowrap">
          <Text size="sm">
            This week {hoursWord(status.week.minutes)}
            {status.week.overtimeMinutes > 0 ? ` · ${hoursWord(status.week.overtimeMinutes)} over your hours` : ''}
          </Text>
          {sheet && sheet.status !== 'rejected' ? (
            <Badge variant="light" color={TIMESHEET_STATUS_WORDS[sheet.status].color}>
              {TIMESHEET_STATUS_WORDS[sheet.status].label}
            </Badge>
          ) : (
            <Button
              size="xs"
              mih={surface === 'phone' ? 48 : undefined}
              radius="xl"
              variant="light"
              disabled={!canSend}
              loading={busy === 'send'}
              onClick={() =>
                void act('send', () => api.sendTimesheet(status.week.weekStart, target.orgTenantId), 'Sent. Your manager checks the week.')
              }
            >
              {sheet?.status === 'rejected' ? 'Send again' : 'Send the week'}
            </Button>
          )}
        </Group>
      </Stack>
      <Drawer
        opened={closing}
        onClose={() => setClosing(false)}
        position={surface === 'phone' ? 'bottom' : 'right'}
        size={surface === 'phone' ? 'auto' : 'sm'}
        radius={surface === 'phone' ? 'lg' : 0}
        styles={surface === 'phone' ? { content: { borderRadius: '16px 16px 0 0' } } : undefined}
        title="Clock out"
      >
        <Stack gap="sm" pb="md">
          <NumberInput
            size={size}
            label="Breaks today, in minutes"
            min={0}
            max={240}
            step={15}
            value={breakMinutes}
            onChange={(value) => setBreakMinutes(value === '' ? '' : Number(value))}
          />
          <Button
            size={size}
            mih={48}
            radius="xl"
            loading={busy === 'out'}
            onClick={() =>
              void act(
                'out',
                async () => {
                  await api.clockOut({ ...(await optionalPosition()), breakMinutes: Number(breakMinutes) || 0 }, target.orgTenantId)
                  setClosing(false)
                },
                'Clocked out.',
              )
            }
          >
            Clock out now
          </Button>
        </Stack>
      </Drawer>
    </Paper>
  )
}

/** One person's week on their file: hours per day, the entries, and the office's corrections. */
export function PersonTime({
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
  const today = new Date().toISOString().slice(0, 10)
  const [weekStart, setWeekStart] = useState(today)
  const [week, setWeek] = useState<TimesheetWeek | null>(null)
  const [form, setForm] = useState<{ id?: string; date: string; start: string; end: string; breakMinutes: number | ''; note: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    api
      ?.personWeek(employeeId, weekStart)
      .then(setWeek)
      .catch((error) => notify(message(error), 'error'))
  }, [api, employeeId, weekStart, notify])
  useEffect(load, [load])

  const edit = (entry?: AttendanceEntry) =>
    setForm(
      entry
        ? {
            id: entry.id,
            date: entry.clockInAt.slice(0, 10),
            start: clockTime(entry.clockInAt),
            end: entry.clockOutAt ? clockTime(entry.clockOutAt) : '',
            breakMinutes: entry.breakMinutes,
            note: entry.note || '',
          }
        : { date: week?.weekStart || today, start: '08:00', end: '16:00', breakMinutes: 30, note: '' },
    )

  const save = async () => {
    if (!api || !form) return
    setBusy(true)
    try {
      const local = (time: string) => new Date(`${form.date}T${time}:00`).toISOString()
      await api.saveTimeEntry(employeeId, {
        ...(form.id ? { id: form.id } : {}),
        clockInAt: local(form.start),
        ...(form.end ? { clockOutAt: local(form.end) } : {}),
        breakMinutes: Number(form.breakMinutes) || 0,
        note: form.note,
      })
      notify('Saved', 'success')
      setForm(null)
      load()
    } catch (error) {
      notify(message(error), 'error')
    } finally {
      setBusy(false)
    }
  }

  if (!week) return <Loader size="sm" />
  const sheet = week.timesheet
  return (
    <Stack gap="sm">
      <Group justify="space-between" wrap="nowrap">
        <Button size="xs" mih={surface === 'phone' ? 48 : undefined} variant="subtle" radius="xl" onClick={() => setWeekStart(addDays(week.weekStart, -7))}>
          Earlier
        </Button>
        <Text size="sm" fw={500}>
          Week of {shortDay(week.weekStart)}
        </Text>
        <Button
          size="xs"
          mih={surface === 'phone' ? 48 : undefined}
          variant="subtle"
          radius="xl"
          disabled={addDays(week.weekStart, 7) > today}
          onClick={() => setWeekStart(addDays(week.weekStart, 7))}
        >
          Later
        </Button>
      </Group>
      <SimpleGrid cols={surface === 'phone' ? 4 : 7} spacing={4}>
        {week.days.map((day) => (
          <Stack key={day.date} gap={0} align="center">
            <Text size="xs" c="dimmed">{shortDay(day.date).split(' ')[0]}</Text>
            <Text size="sm">{day.minutes ? hoursWord(day.minutes) : '–'}</Text>
          </Stack>
        ))}
      </SimpleGrid>
      <Group justify="space-between">
        <Text size="sm">
          {hoursWord(week.minutes)} of {hoursWord(week.contractedMinutes)}
          {week.overtimeMinutes > 0 ? ` · ${hoursWord(week.overtimeMinutes)} overtime` : ''}
        </Text>
        <Badge variant="light" color={sheet ? TIMESHEET_STATUS_WORDS[sheet.status].color : 'gray'}>
          {sheet ? TIMESHEET_STATUS_WORDS[sheet.status].label : 'Not sent yet'}
        </Badge>
      </Group>
      {week.entries.map((entry) => (
        <Row
          key={entry.id}
          surface={surface}
          title={`${shortDay(entry.clockInAt.slice(0, 10))} · ${clockTime(entry.clockInAt)} to ${entry.clockOutAt ? clockTime(entry.clockOutAt) : 'still in'}`}
          detail={[SOURCE_WORDS[entry.source], entry.breakMinutes ? `${entry.breakMinutes} min break` : '', entry.note].filter(Boolean).join(' · ')}
          trailing={<Text size="sm">{hoursWord(entry.minutes)}</Text>}
          onClick={canEdit && sheet?.status !== 'approved' ? () => edit(entry) : undefined}
        />
      ))}
      {canEdit && form && (
        <Stack gap="sm">
          <Group grow align="flex-start">
            <TextInput size={size} type="date" label="Day" value={form.date} onChange={(event) => setForm({ ...form, date: event.currentTarget.value })} />
            <NumberInput size={size} label="Break (minutes)" min={0} max={240} step={15} value={form.breakMinutes} onChange={(value) => setForm({ ...form, breakMinutes: value === '' ? '' : Number(value) })} />
          </Group>
          <Group grow align="flex-start">
            <TextInput size={size} type="time" label="Started" value={form.start} onChange={(event) => setForm({ ...form, start: event.currentTarget.value })} />
            <TextInput size={size} type="time" label="Finished" value={form.end} onChange={(event) => setForm({ ...form, end: event.currentTarget.value })} />
          </Group>
          <TextInput size={size} label="Note" placeholder="Why it was changed" value={form.note} onChange={(event) => setForm({ ...form, note: event.currentTarget.value })} />
          <Group justify="flex-end">
            <Button size={size} radius="xl" variant="default" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button size={size} radius="xl" loading={busy} onClick={() => void save()}>
              Save
            </Button>
          </Group>
        </Stack>
      )}
      {canEdit && !form && sheet?.status !== 'approved' && (
        <Button size={size} radius="xl" variant="light" style={{ alignSelf: 'flex-start' }} onClick={() => edit()}>
          Add hours
        </Button>
      )}
    </Stack>
  )
}

function monthBounds(offset = 0): { from: string; to: string } {
  const now = new Date()
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1))
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset + 1, 0))
  return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) }
}

/** The file for the payroll provider or the accountant: one row per person for the pay period. */
export function PayrollInputs({
  api,
  surface,
  notify,
  saveCsv,
}: {
  api: OperationsApi | null
  surface: Surface
  notify: Notify
  saveCsv?: (name: string, body: string) => Promise<void> | void
}) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [period, setPeriod] = useState(monthBounds(0))
  const [busy, setBusy] = useState(false)

  const download = async () => {
    if (!api || !saveCsv) return
    setBusy(true)
    try {
      const csv = await api.payrollInputsCsv(period.from, period.to)
      await saveCsv(`payroll-inputs-${period.from}-to-${period.to}.csv`, csv)
    } catch (error) {
      notify(message(error), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        Per person: approved hours and overtime, holiday, unpaid and sick days, expenses still to pay back, and salary. Hours count from
        timesheets approved for weeks starting in the period.
      </Text>
      <Group gap="xs">
        <Button size="xs" mih={surface === 'phone' ? 48 : undefined} radius="xl" variant="light" onClick={() => setPeriod(monthBounds(-1))}>
          Last month
        </Button>
        <Button size="xs" mih={surface === 'phone' ? 48 : undefined} radius="xl" variant="light" onClick={() => setPeriod(monthBounds(0))}>
          This month
        </Button>
      </Group>
      <Group grow align="flex-start">
        <TextInput size={size} type="date" label="From" value={period.from} onChange={(event) => setPeriod({ ...period, from: event.currentTarget.value })} />
        <TextInput size={size} type="date" label="To" value={period.to} onChange={(event) => setPeriod({ ...period, to: event.currentTarget.value })} />
      </Group>
      <Group justify="flex-end">
        <Button size={size} radius="xl" loading={busy} disabled={!saveCsv} onClick={() => void download()}>
          Download payroll inputs
        </Button>
      </Group>
    </Stack>
  )
}
