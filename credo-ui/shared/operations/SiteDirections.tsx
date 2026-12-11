import { Button } from '@mantine/core'
import { IconRoute } from '@tabler/icons-react'

import { canGiveDirections, directionsHref, onAndroid, type SiteDestination } from '../location'

/**
 * "Directions" to the site a worker is going to: opens the phone's maps app (Android) or the maps website,
 * with the route from wherever they are. Same words on the website and the phone. Nothing is sent from the
 * device: the maps app reads the position itself.
 */
export function SiteDirections({
  site,
  surface,
  fullWidth,
  variant = 'light',
  compact,
}: {
  site: SiteDestination | null | undefined
  surface: 'portal' | 'phone'
  fullWidth?: boolean
  variant?: 'light' | 'default' | 'filled'
  /** A small button for a card row. */
  compact?: boolean
}) {
  if (!site || !canGiveDirections(site)) return null
  const phone = surface === 'phone'
  return (
    <Button
      component="a"
      href={directionsHref(site, { android: phone && onAndroid() })}
      target="_blank"
      rel="noreferrer"
      radius="xl"
      variant={variant}
      color="credentis"
      fullWidth={fullWidth}
      size={compact ? 'compact-sm' : phone ? 'md' : 'sm'}
      leftSection={<IconRoute size={phone && !compact ? 24 : 16} />}
      styles={phone ? { root: { minHeight: 48 } } : undefined}
      onClick={(event: React.MouseEvent) => event.stopPropagation()}
      data-testid="site-directions"
    >
      Directions
    </Button>
  )
}
