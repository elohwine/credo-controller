import { useEffect, useMemo, useState } from 'react'
import { Badge, Button, Group, Loader, Stack, Text, UnstyledButton } from '@mantine/core'
import { IconMapPin, IconUser } from '@tabler/icons-react'

import type { AssignmentSuggestion, AssignmentSuggestions, OperationsApi } from './operationsApi'

const STATUS_WORD = { free: 'Free', busy: 'Busy', away: 'Away' } as const
const STATUS_COLOR = { free: 'green', busy: 'orange', away: 'gray' } as const
const SHOWN_FIRST = 4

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

/**
 * "Who is close and free" under the worker picker, on the website and the phone. It is a list of
 * the people the picker offers, nearest and free first, with the distance and the reason a person
 * is busy or away. Tapping a row chooses that person in the picker. Nobody's phone is tracked: the
 * distance is from today's clock-in point or the nearest job they already have that day.
 */
export function AssigneeSuggestions({
  api,
  surface,
  storeNumber,
  location,
  date,
  excludeRunId,
  need,
  note,
  allowedUserIds,
  selectedUserId,
  onPick,
}: {
  api: OperationsApi | null
  surface: 'portal' | 'phone'
  storeNumber?: string
  location?: string
  date?: string
  excludeRunId?: string
  need?: string
  /** A line of context above the list, such as "Materials are not confirmed yet." */
  note?: string
  /** Only these people can be chosen in the picker; others are not listed. */
  allowedUserIds?: string[]
  selectedUserId?: string | null
  onPick: (userId: string) => void
}) {
  const [data, setData] = useState<AssignmentSuggestions | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const phone = surface === 'phone'
  const hasSite = Boolean(storeNumber?.trim() || location?.trim())

  useEffect(() => {
    if (!api || !hasSite) {
      setData(null)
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
    }, 500)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [api, hasSite, storeNumber, location, date, excludeRunId, need])

  const people = useMemo(() => {
    const allowed = allowedUserIds ? new Set(allowedUserIds) : null
    return (data?.suggestions || []).filter((item) => !allowed || allowed.has(item.userId))
  }, [data, allowedUserIds])

  if (!hasSite) return null
  const shown = showAll ? people : people.slice(0, SHOWN_FIRST)

  return (
    <Stack gap={4} data-testid="assignee-suggestions">
      <Group gap="xs" wrap="nowrap">
        <IconMapPin size={phone ? 24 : 18} aria-hidden />
        <Text fw={500} size="sm">
          Who is close and free
        </Text>
        {loading && <Loader size="xs" />}
      </Group>
      {note && (
        <Text size="sm" c="orange.8">
          {note}
        </Text>
      )}
      {failed && (
        <Text size="sm" c="dimmed">
          Could not work out who is close. You can still choose anyone above.
        </Text>
      )}
      {data && data.site && !data.site.found && (
        <Text size="sm" c="dimmed">
          The map could not place this address, so distances are not shown.
        </Text>
      )}
      {data?.site?.approximate && (
        <Text size="sm" c="dimmed">
          This address is only placed to its postcode area, so distances are rough.
        </Text>
      )}
      {data && !people.length && !loading && (
        <Text size="sm" c="dimmed">
          Nobody on the team can be chosen yet.
        </Text>
      )}
      {shown.map((item) => {
        const chosen = selectedUserId === item.userId
        return (
          <UnstyledButton
            key={item.userId}
            onClick={() => onPick(item.userId)}
            aria-pressed={chosen}
            data-testid={`suggestion-${item.userId}`}
            style={{
              minHeight: phone ? 56 : 48,
              padding: '8px 12px',
              borderRadius: 12,
              border: `1px solid var(--mantine-color-${chosen ? 'credentis-6' : 'gray-3'})`,
              background: chosen ? 'var(--mantine-color-credentis-light)' : undefined,
            }}
          >
            <Group wrap="nowrap" gap="sm" justify="space-between">
              <Group wrap="nowrap" gap="sm" style={{ minWidth: 0 }}>
                <IconUser size={phone ? 24 : 18} aria-hidden />
                <Stack gap={0} style={{ minWidth: 0 }}>
                  <Text size="sm" fw={500} truncate>
                    {item.name}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {suggestionSupportLine(item)}
                  </Text>
                </Stack>
              </Group>
              <Badge variant="light" color={STATUS_COLOR[item.status]} style={{ flexShrink: 0 }}>
                {STATUS_WORD[item.status]}
              </Badge>
            </Group>
          </UnstyledButton>
        )
      })}
      {people.length > SHOWN_FIRST && (
        <Button
          variant="subtle"
          radius="xl"
          size={phone ? 'md' : 'xs'}
          style={phone ? { minHeight: 48 } : undefined}
          onClick={() => setShowAll((value) => !value)}
        >
          {showAll ? 'Show fewer' : `Show everyone (${people.length})`}
        </Button>
      )}
    </Stack>
  )
}
