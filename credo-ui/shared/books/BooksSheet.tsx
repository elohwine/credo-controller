import React from 'react'
import { Drawer } from '@mantine/core'

/** A bottom sheet with a drag handle on the phone, a side panel on the portal. Same content on both. */
export function BooksSheet({
  opened,
  onClose,
  title,
  surface,
  children,
}: {
  opened: boolean
  onClose: () => void
  title: string
  surface: 'portal' | 'phone'
  children: React.ReactNode
}) {
  const phone = surface === 'phone'
  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      title={title}
      position={phone ? 'bottom' : 'right'}
      size={phone ? 'auto' : 'md'}
      radius={phone ? 'lg' : undefined}
      styles={phone ? { content: { borderRadius: '16px 16px 0 0', maxHeight: '90dvh' } } : undefined}
    >
      {phone && <div className="sheet-handle" aria-hidden />}
      {children}
    </Drawer>
  )
}
