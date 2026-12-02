import { useState, type ReactNode } from 'react'
import { Badge, Button, Chip, Collapse, Drawer, Group, Paper, Select, SimpleGrid, Stack, Text, TextInput } from '@mantine/core'
import type { ComboboxItem, ComboboxLikeRenderOptionInput } from '@mantine/core'
import { IconAdjustmentsHorizontal, IconSearch, IconX } from '@tabler/icons-react'

export interface FilterSelect {
  key: string
  label: string
  data: Array<{ value: string; label: string }>
  value: string | null
  onChange: (value: string | null) => void
  searchable?: boolean
  renderOption?: (input: ComboboxLikeRenderOptionInput<ComboboxItem>) => ReactNode
  /** The choice that means "no filter". Defaults to `all`. */
  allValue?: string
}

export interface FilterDates {
  from: string
  to: string
  onChange: (from: string, to: string) => void
  /** What the dates are about, e.g. "Came in". */
  label?: string
}

const pad = (n: number) => String(n).padStart(2, '0')
const day = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

/** Local calendar days, so "Today" is the day on the office clock. */
export function quickRange(key: string, now = new Date()): { from: string; to: string } {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  if (key === 'today') return { from: day(today), to: day(today) }
  if (key === 'week') {
    const monday = new Date(today)
    monday.setDate(today.getDate() - ((today.getDay() + 6) % 7))
    const sunday = new Date(monday)
    sunday.setDate(monday.getDate() + 6)
    return { from: day(monday), to: day(sunday) }
  }
  if (key === 'month') {
    return { from: day(new Date(today.getFullYear(), today.getMonth(), 1)), to: day(new Date(today.getFullYear(), today.getMonth() + 1, 0)) }
  }
  if (key === 'last30') {
    const start = new Date(today)
    start.setDate(today.getDate() - 29)
    return { from: day(start), to: day(today) }
  }
  return { from: '', to: '' }
}

const QUICK = [
  { value: 'any', label: 'Any time' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
  { value: 'last30', label: 'Last 30 days' },
]

/** True when an ISO date or time falls inside `from`–`to` (whole days, either end open). */
export function inDateRange(value: string | undefined | null, from: string, to: string): boolean {
  if (!from && !to) return true
  const text = String(value || '')
  if (!text) return false
  const parsed = new Date(text)
  const key = /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : Number.isNaN(parsed.getTime()) ? '' : day(parsed)
  if (!key) return false
  return (!from || key >= from) && (!to || key <= to)
}

/**
 * Search plus folded filters for any list, table or cards. The website opens them under the
 * search box; the phone opens them in a bottom sheet. A count shows how many are on, and Clear
 * turns them all off.
 */
export function ListFilters({
  surface,
  search,
  selects = [],
  dates,
  actions,
  onClear,
}: {
  surface: 'portal' | 'phone'
  search?: { value: string; onChange: (value: string) => void; placeholder?: string }
  selects?: FilterSelect[]
  dates?: FilterDates
  /** Buttons that sit beside the search box (Export, view switch). */
  actions?: ReactNode
  onClear?: () => void
}) {
  const phone = surface === 'phone'
  const [open, setOpen] = useState(false)
  const size = phone ? 'md' : 'sm'
  const live = selects.filter((item) => item.value && item.value !== (item.allValue ?? 'all'))
  const datesOn = Boolean(dates && (dates.from || dates.to))
  const count = live.length + (datesOn ? 1 : 0)
  const quick = dates
    ? QUICK.find((item) => {
        const range = quickRange(item.value)
        return range.from === dates.from && range.to === dates.to
      })?.value || (datesOn ? '' : 'any')
    : ''

  const clear = () => {
    if (onClear) return onClear()
    selects.forEach((item) => item.onChange(item.allValue ?? 'all'))
    dates?.onChange('', '')
    search?.onChange('')
  }

  const fields = (
    <Stack gap="sm">
      {dates && (
        <Stack gap={6}>
          <Text size="sm" fw={500}>
            {dates.label || 'Dates'}
          </Text>
          <Chip.Group
            value={quick}
            onChange={(value) => {
              const range = quickRange(String(value))
              dates.onChange(range.from, range.to)
            }}
          >
            <Group gap={6} wrap="wrap">
              {QUICK.map((item) => (
                <Chip key={item.value} value={item.value} size={phone ? 'md' : 'sm'} radius="xl" variant="light">
                  {item.label}
                </Chip>
              ))}
            </Group>
          </Chip.Group>
          <Group gap="sm" grow>
            <TextInput
              size={size}
              type="date"
              label="From"
              value={dates.from}
              max={dates.to || undefined}
              onChange={(event) => dates.onChange(event.currentTarget.value, dates.to)}
            />
            <TextInput
              size={size}
              type="date"
              label="To"
              value={dates.to}
              min={dates.from || undefined}
              onChange={(event) => dates.onChange(dates.from, event.currentTarget.value)}
            />
          </Group>
        </Stack>
      )}
      {selects.length > 0 && (
        <SimpleGrid cols={phone ? 1 : { base: 1, sm: 2, md: Math.min(4, selects.length) }} spacing="sm">
          {selects.map((item) => (
            <Select<string>
              key={item.key}
              size={size}
              label={item.label}
              data={item.data}
              value={item.value}
              onChange={(value) => item.onChange(value ?? item.allValue ?? 'all')}
              searchable={item.searchable}
              renderOption={item.renderOption}
              comboboxProps={phone ? { withinPortal: true } : undefined}
            />
          ))}
        </SimpleGrid>
      )}
    </Stack>
  )

  return (
    <Stack gap="xs">
      <Group gap="sm" wrap={phone ? 'wrap' : 'nowrap'} align="center">
        {search && (
          <TextInput
            size={size}
            leftSection={<IconSearch size={18} />}
            placeholder={search.placeholder || 'Search'}
            value={search.value}
            onChange={(event) => search.onChange(event.currentTarget.value)}
            rightSection={
              search.value ? (
                <IconX size={16} style={{ cursor: 'pointer' }} aria-label="Clear search" onClick={() => search.onChange('')} />
              ) : undefined
            }
            style={{ flex: 1, minWidth: phone ? '100%' : 200 }}
          />
        )}
        {(selects.length > 0 || dates) && (
          <Button
            size={size}
            radius="xl"
            variant={count > 0 ? 'light' : 'default'}
            leftSection={<IconAdjustmentsHorizontal size={18} />}
            rightSection={
              count > 0 ? (
                <Badge size="sm" circle>
                  {count}
                </Badge>
              ) : undefined
            }
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            mih={phone ? 48 : undefined}
          >
            Filters
          </Button>
        )}
        {count > 0 && (
          <Button size={size} radius="xl" variant="subtle" onClick={clear} mih={phone ? 48 : undefined}>
            Clear
          </Button>
        )}
        {actions}
      </Group>
      {phone ? (
        <Drawer
          opened={open}
          onClose={() => setOpen(false)}
          position="bottom"
          size="auto"
          radius="lg"
          styles={{
            content: { borderRadius: '16px 16px 0 0', maxHeight: '92dvh', paddingBottom: 'var(--app-safe-bottom, 0px)' },
          }}
          title="Filters"
        >
          <Stack gap="md">
            {fields}
            <Group grow>
              <Button size="md" radius="xl" variant="default" mih={48} onClick={clear} disabled={count === 0}>
                Clear
              </Button>
              <Button size="md" radius="xl" mih={48} onClick={() => setOpen(false)}>
                Show results
              </Button>
            </Group>
          </Stack>
        </Drawer>
      ) : (
        <Collapse expanded={open}>
          <Paper withBorder radius="md" p="sm">
            {fields}
          </Paper>
        </Collapse>
      )}
    </Stack>
  )
}
