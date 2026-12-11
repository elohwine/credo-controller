import { useEffect, useMemo, useState } from 'react'
import { Select, Stack, Text } from '@mantine/core'

import type { AssignmentSuggestion, AssignmentSuggestions, OperationsApi } from './operationsApi'

const STATUS_WORD = { free: 'Free', busy: 'Busy', away: 'Away' } as const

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

/** Label for the proximity dropdown: name, free/busy/away, then distance. */
export function suggestionOptionLabel(item: AssignmentSuggestion): string {
  return [item.name, STATUS_WORD[item.status], suggestionDistanceLine(item)].join(' · ')
}

function userIdOfOption(value: string): string {
  return value.replace(/^member:/, '')
}

function isPersonOption(value: string): boolean {
  return Boolean(value) && value !== 'stage-actor' && !value.startsWith('__')
}

/**
 * "Who goes out" as one searchable dropdown, ordered by who is close and free when the job has a
 * store or address. Leading options (nobody chosen, not assigned, stage-actor) stay first. When
 * there is no site yet, the caller's alpha list is used and a short line asks for the address.
 * Same control on the website and the phone.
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
  comboboxProps,
  'data-testid': testId = 'assignee-picker',
}: {
  api?: OperationsApi | null
  surface: 'portal' | 'phone'
  label?: string
  placeholder?: string
  description?: string
  /** Said above the dropdown, such as "Materials are not confirmed yet." */
  note?: string
  options: Array<{ value: string; label: string }>
  value: string | null
  onChange: (value: string | null) => void
  storeNumber?: string
  location?: string
  date?: string
  excludeRunId?: string
  need?: string
  /** Only these people can be chosen; others from suggestions are dropped. */
  allowedUserIds?: string[]
  disabled?: boolean
  nothingFoundMessage?: string
  comboboxProps?: { withinPortal?: boolean; zIndex?: number }
  'data-testid'?: string
}) {
  const [data, setData] = useState<AssignmentSuggestions | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const phone = surface === 'phone'
  const hasSite = Boolean(storeNumber?.trim() || location?.trim())
  const canSuggest = Boolean(api && hasSite)

  useEffect(() => {
    if (!canSuggest || !api) {
      setData(null)
      setFailed(false)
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
    }, 400)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [api, canSuggest, storeNumber, location, date, excludeRunId, need])

  const ordered = useMemo(() => {
    const leading = options.filter((item) => !isPersonOption(item.value))
    const people = options.filter((item) => isPersonOption(item.value))
    const allowed = allowedUserIds ? new Set(allowedUserIds) : null
    const byUser = new Map(people.map((item) => [userIdOfOption(item.value), item]))

    if (!data?.suggestions?.length) {
      const filtered = allowed ? people.filter((item) => allowed.has(userIdOfOption(item.value))) : people
      return [...leading, ...filtered]
    }

    const seen = new Set<string>()
    const ranked: Array<{ value: string; label: string }> = []
    for (const suggestion of data.suggestions) {
      if (allowed && !allowed.has(suggestion.userId)) continue
      const option = byUser.get(suggestion.userId)
      if (!option) continue
      seen.add(suggestion.userId)
      ranked.push({ value: option.value, label: suggestionOptionLabel(suggestion) })
    }
    for (const option of people) {
      const userId = userIdOfOption(option.value)
      if (seen.has(userId)) continue
      if (allowed && !allowed.has(userId)) continue
      ranked.push(option)
    }
    return [...leading, ...ranked]
  }, [options, data, allowedUserIds])

  return (
    <Stack gap={4} data-testid={testId}>
      {note && (
        <Text size="sm" c="orange.8">
          {note}
        </Text>
      )}
      <Select
        label={label}
        placeholder={loading ? 'Finding who is close…' : placeholder}
        description={description}
        data={ordered}
        value={value}
        onChange={onChange}
        searchable
        nothingFoundMessage={nothingFoundMessage}
        disabled={disabled}
        size={phone ? 'md' : 'sm'}
        styles={phone ? { input: { minHeight: 48 } } : undefined}
        comboboxProps={comboboxProps || { withinPortal: true, zIndex: 2600 }}
      />
      {!hasSite && (
        <Text size="xs" c="dimmed">
          Add the store or address to order by who is close.
        </Text>
      )}
      {hasSite && failed && (
        <Text size="xs" c="dimmed">
          Could not work out who is close. The team list is still available.
        </Text>
      )}
      {hasSite && data?.site && !data.site.found && (
        <Text size="xs" c="dimmed">
          The map could not place this address, so distances are not shown.
        </Text>
      )}
      {hasSite && data?.site?.approximate && (
        <Text size="xs" c="dimmed">
          This address is only placed to its postcode area, so distances are rough.
        </Text>
      )}
    </Stack>
  )
}

/** @deprecated Use AssigneePicker — the proximity list is now the dropdown itself. */
export const AssigneeSuggestions = AssigneePicker
