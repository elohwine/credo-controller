import { useEffect, useState } from 'react'
import { Stack, Text } from '@mantine/core'

import type { LocationFix } from '../location'
import type { SiteDestination } from '../location'
import type { OperationsApi } from './operationsApi'
import { SiteDirections } from './SiteDirections'
import { siteDistanceFromDevice } from './siteDistance'

/**
 * Worker strip under an assigned job: how far they are (soft) + Directions.
 * One place for Home Today and the open-job sheet. Never blocks on permission.
 */
export function SiteGoingThere({
  api,
  site,
  surface,
  deviceFix,
  fullWidth,
  variant = 'default',
}: {
  api: OperationsApi | null
  site: SiteDestination | null | undefined
  surface: 'portal' | 'phone'
  /** undefined = still asking; null = refused / no fix; otherwise the device point. */
  deviceFix: Pick<LocationFix, 'lat' | 'lng'> | null | undefined
  fullWidth?: boolean
  variant?: 'light' | 'default' | 'filled'
}) {
  const [label, setLabel] = useState<string | null>(null)
  const address = String(site?.address || '').trim()

  useEffect(() => {
    if (!api || !address || deviceFix === undefined) {
      setLabel(null)
      return
    }
    let live = true
    void siteDistanceFromDevice(api, address, deviceFix).then((result) => {
      if (live) setLabel(result.label)
    })
    return () => {
      live = false
    }
  }, [api, address, deviceFix])

  if (!site) return null
  return (
    <Stack gap={6} data-testid="site-going-there">
      {label ? (
        <Text size="sm" c="dimmed" data-testid="site-distance-label">
          {label}
        </Text>
      ) : null}
      <SiteDirections site={site} surface={surface} fullWidth={fullWidth} variant={variant} />
    </Stack>
  )
}
