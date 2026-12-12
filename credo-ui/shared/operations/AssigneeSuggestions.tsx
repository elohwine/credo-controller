import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Badge, Button, Group, Loader, Stack, Text, TextInput, UnstyledButton } from '@mantine/core'
import { IconChevronDown, IconMapPin, IconUser, IconUsers } from '@tabler/icons-react'

import { ViewerFrame } from '../FileViewer'
import type { AssignmentSuggestion, AssignmentSuggestions, OperationsApi } from './operationsApi'

const STATUS_WORD = { free: 'Free', busy: 'Busy', away: 'Away' } as const
const STATUS_COLOR = { free: 'green', busy: 'orange', away: 'gray' } as const
/** Free (nearest) first, then Busy, then Away — never promote Busy above Free. */
const STATUS_GROUP_ORDER = ['free', 'busy', 'away'] as const

/** "4.2 km from the site", or why there is no distance, in plain words. */
export function suggestionDistanceLine(item: AssignmentSuggestion): string {
  if (item.distanceKm === undefined) return 'Location unknown'
  const km = item.distanceKm < 1 ? 'Under 1 km' : `${item.distanceKm} km`
  return `${km} from the site`
}

/** The second line of a row: distance, then why they are busy or away, then a skill match. */
export function suggestionSupportLine(item: AssignmentSuggestion): string {
  const reasons = item.reasons.filter((reason) => reason !== 'Location unknown')
  return [suggestionDistanceLine(item), ...reasons, item.skillMatch ? 'Has the skill' : ''].filter(Boolean).join(' · ')
}

function userIdOfOption(value: string): string {
  return value.replace(/^member:/, '')
}

function isPersonOption(value: string): boolean {
  return Boolean(value) && value !== 'stage-actor' && !value.startsWith('__')
}

type PickerRow = {
  value: string
  label: string
  suggestion?: AssignmentSuggestion
}

type PickerSection = { key: string; title: string; rows: PickerRow[] }

/**
 * Leading choices, then Free / Busy / Away in API order (Free nearest first).
 * People without a suggestion sit at the end of Free so the office can still pick them.
 */
export function groupAssigneeRows(rows: PickerRow[]): PickerSection[] {
  const leading = rows.filter((row) => !isPersonOption(row.value))
  const people = rows.filter((row) => isPersonOption(row.value))
  const sections: PickerSection[] = []
  if (leading.length) sections.push({ key: 'leading', title: '', rows: leading })
  for (const status of STATUS_GROUP_ORDER) {
    const group = people.filter((row) => (row.suggestion?.status || 'free') === status)
    if (group.length) sections.push({ key: status, title: STATUS_WORD[status], rows: group })
  }
  return sections
}

/**
 * "Who goes out" as one control: a closed field that opens the styled proximity list (Free / Busy /
 * Away badges, distance line). Sheet on the phone, dialog on the website. Pass `inline` when the
 * list already sits inside another sheet (job reassign). Same on both apps.
 */
export function AssigneePicker({
  api,
  surface,
  label = 'Who goes out',
  placeholder = 'Choose a worker',
  description,
  note,
  options,
  value,
  onChange,
  storeNumber,
  location,
  date,
  excludeRunId,
  need,
  allowedUserIds,
  disabled,
  nothingFoundMessage = 'No enrolled members found',
  inline = false,
  'data-testid': testId = 'assignee-picker',
}: {
  api?: OperationsApi | null
  surface: 'portal' | 'phone'
  label?: string
  placeholder?: string
  description?: string
  note?: string
  options: Array<{ value: string; label: string }>
  value: string | null
  onChange: (value: string | null) => void
  storeNumber?: string
  location?: string
  date?: string
  excludeRunId?: string
  need?: string
  allowedUserIds?: string[]
  disabled?: boolean
  nothingFoundMessage?: string
  comboboxProps?: { withinPortal?: boolean; zIndex?: number }
  /** Show the styled list here (inside an existing sheet). */
  inline?: boolean
  'data-testid'?: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [data, setData] = useState<AssignmentSuggestions | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const phone = surface === 'phone'
  const hasSite = Boolean(storeNumber?.trim() || location?.trim())
  const canSuggest = Boolean(api && hasSite)
  const listOpen = inline || open

  useEffect(() => {
    if (!canSuggest || !api || !listOpen) {
      if (!listOpen) setData(null)
      return
    }
    let live = true
    setLoading(true)
    setFailed(false)
    const timer = setTimeout(() => {
      api
        .assignmentSuggestions({
          storeNumber: storeNumber?.trim() || undefined,
          location: location?.trim() || undefined,
          date: date || undefined,
          excludeRunId,
          need: need?.trim() || undefined,
        })
        .then((result) => live && setData(result))
        .catch(() => live && (setData(null), setFailed(true)))
        .finally(() => live && setLoading(false))
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [api, canSuggest, listOpen, storeNumber, location, date, excludeRunId, need])

  const rows = useMemo((): PickerRow[] => {
    const leading = options.filter((item) => !isPersonOption(item.value)).map((item) => ({ ...item }))
    const people = options.filter((item) => isPersonOption(item.value))
    const allowed = allowedUserIds ? new Set(allowedUserIds) : null
    const byUser = new Map(people.map((item) => [userIdOfOption(item.value), item]))
    const ranked: PickerRow[] = []
    const seen = new Set<string>()

    if (data?.suggestions?.length) {
      for (const suggestion of data.suggestions) {
        if (allowed && !allowed.has(suggestion.userId)) continue
        const option = byUser.get(suggestion.userId)
        if (!option) continue
        seen.add(suggestion.userId)
        ranked.push({ value: option.value, label: option.label, suggestion })
      }
    }
    for (const option of people) {
      const userId = userIdOfOption(option.value)
      if (seen.has(userId)) continue
      if (allowed && !allowed.has(userId)) continue
      ranked.push({ value: option.value, label: option.label })
    }
    return [...leading, ...ranked]
  }, [options, data, allowedUserIds])

  const shown = useMemo(() => {
    const words = query.trim().toLowerCase()
    if (!words) return rows
    return rows.filter((row) => {
      const hay = [row.label, row.suggestion?.name, row.suggestion ? suggestionSupportLine(row.suggestion) : '']
        .join(' ')
        .toLowerCase()
      return hay.includes(words)
    })
  }, [rows, query])

  const sections = useMemo(() => groupAssigneeRows(shown), [shown])

  const selected = options.find((item) => item.value === value)
  const selectedSuggestion = rows.find((row) => row.value === value)?.suggestion
  const closedLabel = selected
    ? selectedSuggestion
      ? `${selectedSuggestion.name} · ${STATUS_WORD[selectedSuggestion.status]}`
      : selected.label
    : placeholder

  const pick = (next: string) => {
    onChange(next)
    if (!inline) {
      setOpen(false)
      setQuery('')
    }
  }

  const renderRow = (row: PickerRow) => {
    const chosen = value === row.value
    const suggestion = row.suggestion
    return (
      <UnstyledButton
        key={row.value}
        onClick={() => !disabled && pick(row.value)}
        disabled={disabled}
        aria-pressed={chosen}
        data-testid={suggestion ? `suggestion-${suggestion.userId}` : `assignee-option-${row.value}`}
        style={{
          minHeight: phone ? 56 : 48,
          padding: '8px 12px',
          borderRadius: 12,
          border: `1px solid var(--mantine-color-${chosen ? 'credentis-6' : 'gray-3'})`,
          background: chosen ? 'var(--mantine-color-credentis-light)' : undefined,
          width: '100%',
          textAlign: 'left',
          opacity: disabled ? 0.6 : 1,
        }}
      >
        <Group wrap="nowrap" gap="sm" justify="space-between">
          <Group wrap="nowrap" gap="sm" style={{ minWidth: 0 }}>
            <IconUser size={phone ? 24 : 18} aria-hidden />
            <Stack gap={0} style={{ minWidth: 0 }}>
              <Text size="sm" fw={500} truncate>
                {suggestion?.name || row.label}
              </Text>
              <Text size="xs" c="dimmed">
                {suggestion ? suggestionSupportLine(suggestion) : isPersonOption(row.value) ? row.label : 'Tap to choose'}
              </Text>
            </Stack>
          </Group>
          {suggestion ? (
            <Badge variant="light" color={STATUS_COLOR[suggestion.status]} style={{ flexShrink: 0 }}>
              {STATUS_WORD[suggestion.status]}
            </Badge>
          ) : null}
        </Group>
      </UnstyledButton>
    )
  }

  const list: ReactNode = (
    <Stack gap="sm" data-testid="assignee-picker-list">
      <Group gap="xs" wrap="nowrap">
        <IconMapPin size={phone ? 24 : 18} aria-hidden />
        <Text fw={500} size="sm">
          Who is close and free
        </Text>
        {loading && <Loader size="xs" />}
      </Group>
      {hasSite && failed && (
        <Text size="sm" c="dimmed">
          Could not work out who is close. The team list is still available.
        </Text>
      )}
      {hasSite && data?.site && !data.site.found && (
        <Text size="sm" c="dimmed">
          The map could not place this address, so distances are not shown.
        </Text>
      )}
      {hasSite && data?.site?.approximate && (
        <Text size="sm" c="dimmed">
          This address is only placed to its postcode area, so distances are rough.
        </Text>
      )}
      {!hasSite && (
        <Text size="sm" c="dimmed">
          Add the store or address to order by who is close.
        </Text>
      )}
      {rows.length > 6 && (
        <TextInput
          placeholder="Search by name"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          size={phone ? 'md' : 'sm'}
          styles={phone ? { input: { minHeight: 48 } } : undefined}
        />
      )}
      {!shown.length && !loading && (
        <Text size="sm" c="dimmed">
          {nothingFoundMessage}
        </Text>
      )}
      {sections.map((section) => (
        <Stack key={section.key} gap="xs" data-testid={section.key === 'leading' ? 'assignee-group-leading' : `assignee-group-${section.key}`}>
          {section.title ? (
            <Text size="xs" fw={500} c="dimmed" tt="uppercase">
              {section.title}
            </Text>
          ) : null}
          {section.rows.map(renderRow)}
        </Stack>
      ))}
      {!inline && (
        <Button variant="default" radius="xl" fullWidth style={phone ? { minHeight: 48 } : undefined} onClick={() => setOpen(false)}>
          Cancel
        </Button>
      )}
    </Stack>
  )

  return (
    <Stack gap={4} data-testid={testId}>
      {note && (
        <Text size="sm" c="orange.8">
          {note}
        </Text>
      )}
      <Text size="sm" fw={500}>
        {label}
      </Text>
      {description && (
        <Text size="xs" c="dimmed">
          {description}
        </Text>
      )}
      {inline ? (
        list
      ) : (
        <>
          <UnstyledButton
            onClick={() => !disabled && setOpen(true)}
            disabled={disabled}
            data-testid="assignee-picker-open"
            aria-haspopup="dialog"
            aria-expanded={open}
            style={{
              minHeight: phone ? 56 : 48,
              padding: '10px 14px',
              borderRadius: 12,
              border: '1px solid var(--mantine-color-default-border)',
              background: 'var(--mantine-color-body)',
              opacity: disabled ? 0.6 : 1,
              width: '100%',
              textAlign: 'left',
            }}
          >
            <Group justify="space-between" wrap="nowrap" gap="sm">
              <Group wrap="nowrap" gap="sm" style={{ minWidth: 0 }}>
                <IconUsers size={phone ? 24 : 18} aria-hidden />
                <Stack gap={0} style={{ minWidth: 0 }}>
                  <Text size="sm" fw={selected ? 500 : 400} truncate c={selected ? undefined : 'dimmed'}>
                    {closedLabel}
                  </Text>
                  {selectedSuggestion && (
                    <Text size="xs" c="dimmed" truncate>
                      {suggestionSupportLine(selectedSuggestion)}
                    </Text>
                  )}
                </Stack>
              </Group>
              <IconChevronDown size={phone ? 24 : 16} aria-hidden />
            </Group>
          </UnstyledButton>
          {!hasSite && (
            <Text size="xs" c="dimmed">
              Add the store or address to order by who is close.
            </Text>
          )}
          <ViewerFrame opened={open} onClose={() => setOpen(false)} title={label} surface={surface}>
            {list}
          </ViewerFrame>
        </>
      )}
    </Stack>
  )
}

/** @deprecated Use AssigneePicker. */
export const AssigneeSuggestions = AssigneePicker
