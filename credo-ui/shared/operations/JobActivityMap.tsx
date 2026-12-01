import { useEffect, useMemo, useState } from 'react'
import { ActionIcon, Alert, Anchor, Badge, Box, Button, Checkbox, Group, Paper, Stack, Text } from '@mantine/core'
import { IconMapPin, IconMinus, IconPlus, IconRoute } from '@tabler/icons-react'

import type { ActivityMapPlaces, OperationsApi } from './operationsApi'
import { JOB_MAP_CONSENT_KEY, project } from './TodayJobsMap'

const WIDTH = 720
const HEIGHT = 280
const TILE = 256

export interface ActivityPin {
  id: string
  label: string
  latitude: number
  longitude: number
  when?: string
}

function pointOf(value: any): { latitude: number; longitude: number } | undefined {
  const latitude = Number(value?.latitude ?? value?.lat ?? value?.gps?.lat ?? value?.gps?.latitude)
  const longitude = Number(value?.longitude ?? value?.lng ?? value?.gps?.lng ?? value?.gps?.longitude)
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
    return undefined
  }
  return { latitude, longitude }
}

/** Arrival and each photo that recorded a phone location, in the order they happened. */
export function activityPins(input: { arrival?: any; photos?: any[] }): ActivityPin[] {
  const pins: ActivityPin[] = []
  const arrival = pointOf(input.arrival?.data?.gps || input.arrival?.gps || input.arrival)
  if (arrival) {
    pins.push({
      id: 'arrival',
      label: 'Arrived',
      ...arrival,
      when: input.arrival?.completedAt || input.arrival?.data?.arrivedAt,
    })
  }
  const phaseLabel: Record<string, string> = { before: 'Before work', after: 'After work', receipt: 'Receipt' }
  for (const photo of input.photos || []) {
    const point = pointOf(photo)
    if (!point) continue
    const phase = String(photo.phase || photo.type || '').toLowerCase()
    pins.push({
      id: String(photo.key || photo.phase || pins.length),
      label: String(photo.label || phaseLabel[phase] || 'Photo'),
      ...point,
      when: photo.deviceAt || photo.deviceCapturedAt || photo.capturedAt,
    })
  }
  return pins
}

/** The written site, then the phone reading. Coordinates stay, and they are not the only line. */
export function photoLocationLines(site: string | undefined, photo?: { latitude?: number; longitude?: number; location?: string } | null): string[] {
  const lines: string[] = []
  const place = String(site || '').trim()
  if (place) lines.push(`Site: ${place}`)
  const point = pointOf(photo)
  if (point) lines.push(`Phone location: ${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`)
  else if (!place) lines.push(photo?.location ? `Location: ${photo.location}` : 'Location: not shared')
  return lines
}

function fit(pins: ActivityPin[]): { zoom: number; center: { x: number; y: number } } {
  const points = pins.map((pin) => project(pin.latitude, pin.longitude, 0))
  const xs = points.map((point) => point.x)
  const ys = points.map((point) => point.y)
  const spanX = Math.max(...xs) - Math.min(...xs)
  const spanY = Math.max(...ys) - Math.min(...ys)
  const fitX = spanX > 0 ? Math.log2((WIDTH - 96) / TILE / spanX) : 16
  const fitY = spanY > 0 ? Math.log2((HEIGHT - 64) / TILE / spanY) : 16
  return {
    zoom: Math.max(3, Math.min(16, Math.floor(Math.min(fitX, fitY)))),
    center: { x: (Math.max(...xs) + Math.min(...xs)) / 2, y: (Math.max(...ys) + Math.min(...ys)) / 2 },
  }
}

/**
 * Where a job was, on the same OpenStreetMap as Today’s sites.
 * Phone readings are pins. The written address is the site. A lookup names the street.
 */
export function JobActivityMap({
  api,
  site,
  pins,
}: {
  api?: OperationsApi | null
  site?: string
  pins: ActivityPin[]
}) {
  const place = String(site || '').trim()
  const [consented, setConsented] = useState(false)
  const [agree, setAgree] = useState(false)
  const [named, setNamed] = useState<ActivityMapPlaces | null>(null)
  const [zoomShift, setZoomShift] = useState(0)
  const [selected, setSelected] = useState<string | null>(pins[0]?.id || null)

  useEffect(() => {
    setConsented(typeof window !== 'undefined' && window.localStorage.getItem(JOB_MAP_CONSENT_KEY) === '1')
  }, [])

  const shown = useMemo(() => {
    const list = [...pins]
    if (!list.length && named?.site) {
      list.push({
        id: 'site',
        label: 'Site',
        latitude: named.site.latitude,
        longitude: named.site.longitude,
      })
    }
    return list
  }, [pins, named])

  const pinKey = pins.map((pin) => `${pin.id}:${pin.latitude.toFixed(5)},${pin.longitude.toFixed(5)}`).join('|')
  useEffect(() => {
    if (!consented || !api || (!pins.length && !place)) return
    let live = true
    api
      .activityPlaces({
        points: pins.map((pin) => ({ latitude: pin.latitude, longitude: pin.longitude })),
        address: place || undefined,
      })
      .then((result) => {
        if (live) setNamed(result)
      })
      .catch(() => {
        if (live) setNamed(null)
      })
    return () => {
      live = false
    }
    // pinKey is the pin list. The array itself is a new object on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [consented, api, place, pinKey])

  if (!pins.length && !place) return null

  const view = shown.length ? fit(shown) : null
  const zoom = view ? Math.max(3, Math.min(17, view.zoom + zoomShift)) : 3
  const names = new Map((named?.places || []).map((item) => [`${item.latitude.toFixed(4)},${item.longitude.toFixed(4)}`, item.name]))

  const allow = () => {
    window.localStorage.setItem(JOB_MAP_CONSENT_KEY, '1')
    setConsented(true)
  }

  return (
    <Paper withBorder radius="md" p="md">
      <Stack gap="sm">
        <Group justify="space-between" align="flex-start" wrap="nowrap">
          <div>
            <Text fw={600}>Where this job was</Text>
            <Text size="sm" c="dimmed">
              {place ? `Site: ${place}` : 'The phone location recorded with the photos.'}
            </Text>
          </div>
          <IconMapPin size={20} color="var(--mantine-color-dimmed)" />
        </Group>

        {!consented && (pins.length > 0 || place) && (
          <Alert color="gray" variant="light" title="Before the map names the site">
            <Stack gap="xs">
              <Text size="sm">
                Phone locations are sent to our server, then to postcodes.io or OpenStreetMap, to name the street. Map
                pictures are loaded from OpenStreetMap.
              </Text>
              <Checkbox
                checked={agree}
                onChange={(event) => setAgree(event.currentTarget.checked)}
                label="Share this job’s locations to show them on the map"
              />
              <Button size="sm" mih={48} disabled={!agree} onClick={allow}>
                Show the map
              </Button>
            </Stack>
          </Alert>
        )}

        {consented && view && (
          <MapCanvas
            pins={shown}
            zoom={zoom}
            center={view.center}
            approximate={shown.some((pin) => pin.id === 'site' && named?.site?.approximate)}
            selected={selected}
            onSelect={setSelected}
            onZoom={(step) => setZoomShift((value) => Math.max(3 - view.zoom, Math.min(17 - view.zoom, value + step)))}
          />
        )}

        <Stack gap={4}>
          {shown.map((pin) => {
            const key = `${pin.latitude.toFixed(4)},${pin.longitude.toFixed(4)}`
            const street = pin.id === 'site' ? place : names.get(key)
            return (
              <Text key={pin.id} size="sm">
                <Text span fw={600}>
                  {pin.label}
                </Text>
                {street ? ` · ${street}` : ''}
                {pin.id === 'site' && named?.site?.approximate ? ' · postcode area only' : ''}
                {pin.id !== 'site' ? ` · Phone location: ${pin.latitude.toFixed(5)}, ${pin.longitude.toFixed(5)}` : ''}
              </Text>
            )
          })}
        </Stack>
      </Stack>
    </Paper>
  )
}

function MapCanvas({
  pins,
  zoom,
  center,
  approximate,
  selected,
  onSelect,
  onZoom,
}: {
  pins: ActivityPin[]
  zoom: number
  center: { x: number; y: number }
  approximate?: boolean
  selected: string | null
  onSelect: (id: string) => void
  onZoom: (step: number) => void
}) {
  const scale = 2 ** zoom
  const originX = center.x * scale * TILE - WIDTH / 2
  const originY = center.y * scale * TILE - HEIGHT / 2
  const tileCount = 2 ** zoom
  const tiles = []
  for (let x = Math.floor(originX / TILE); x <= Math.floor((originX + WIDTH) / TILE); x += 1) {
    for (let y = Math.floor(originY / TILE); y <= Math.floor((originY + HEIGHT) / TILE); y += 1) {
      if (y < 0 || y >= tileCount) continue
      const wrappedX = ((x % tileCount) + tileCount) % tileCount
      tiles.push(
        <image
          key={`${zoom}:${x}:${y}`}
          href={`https://tile.openstreetmap.org/${zoom}/${wrappedX}/${y}.png`}
          x={x * TILE - originX}
          y={y * TILE - originY}
          width={TILE}
          height={TILE}
        />,
      )
    }
  }
  const seen = new Map<string, number>()
  const drawn = pins.map((pin, index) => {
    const point = project(pin.latitude, pin.longitude, zoom)
    const spot = `${Math.round(point.x * TILE)}:${Math.round(point.y * TILE)}`
    const clash = seen.get(spot) ?? 0
    seen.set(spot, clash + 1)
    const angle = clash * 2.4
    const spread = clash ? 16 + clash * 2 : 0
    return {
      pin,
      number: index + 1,
      x: point.x * TILE - originX + Math.cos(angle) * spread,
      y: point.y * TILE - originY + Math.sin(angle) * spread,
    }
  })
  const active = drawn.find((pin) => pin.pin.id === selected) || drawn[0]
  const destination = active
    ? `${active.pin.latitude},${active.pin.longitude}`
    : ''

  return (
    <Stack gap="xs">
      <Box pos="relative">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          role="img"
          aria-label="Map of where this job was"
          style={{
            display: 'block',
            width: '100%',
            height: 'auto',
            borderRadius: 'var(--mantine-radius-md)',
            border: '1px solid var(--mantine-color-default-border)',
            background: 'var(--mantine-color-default-hover)',
          }}
        >
          {tiles}
          {drawn.map((pin) => (
            <g key={pin.pin.id} onClick={() => onSelect(pin.pin.id)} style={{ cursor: 'pointer' }}>
              {approximate && pin.pin.id === 'site' && (
                <circle cx={pin.x} cy={pin.y} r={24} fill="var(--mantine-primary-color-filled)" fillOpacity={0.12} />
              )}
              <circle
                cx={pin.x}
                cy={pin.y}
                r={pin === active ? 16 : 13}
                fill="var(--mantine-primary-color-filled)"
                stroke="white"
                strokeWidth={3}
                strokeDasharray={approximate && pin.pin.id === 'site' ? '4 3' : undefined}
              />
              <text x={pin.x} y={pin.y + 4} textAnchor="middle" fill="white" fontSize={11} fontWeight={700}>
                {pin.number}
              </text>
              <title>{pin.pin.label}</title>
            </g>
          ))}
        </svg>
        <Stack gap={4} pos="absolute" top={8} right={8}>
          <ActionIcon variant="default" size={48} aria-label="Zoom in" onClick={() => onZoom(1)}>
            <IconPlus size={18} />
          </ActionIcon>
          <ActionIcon variant="default" size={48} aria-label="Zoom out" onClick={() => onZoom(-1)}>
            <IconMinus size={18} />
          </ActionIcon>
        </Stack>
      </Box>
      <Group justify="space-between" gap="xs">
        {destination ? (
          <Button
            component="a"
            href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`}
            target="_blank"
            rel="noreferrer"
            size="sm"
            mih={48}
            variant="default"
            leftSection={<IconRoute size={16} />}
          >
            Directions
          </Button>
        ) : (
          <span />
        )}
        <Text size="xs" c="dimmed">
          ©{' '}
          <Anchor href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" inherit>
            OpenStreetMap contributors
          </Anchor>
          {approximate ? (
            <Badge ml={6} size="xs" color="gray" variant="light">
              Area only
            </Badge>
          ) : null}
        </Text>
      </Group>
    </Stack>
  )
}
