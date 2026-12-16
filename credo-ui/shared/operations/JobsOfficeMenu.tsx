import { ActionIcon, Menu } from '@mantine/core'
import {
  IconArchive,
  IconBan,
  IconDots,
  IconDownload,
  IconFileDescription,
  IconInbox,
  IconRefresh,
  IconTruck,
} from '@tabler/icons-react'

export type JobsOfficeMenuRole =
  | 'owner'
  | 'admin'
  | 'manager'
  | 'dispatcher'
  | 'supervisor'
  | 'finance_manager'
  | 'accountant'
  | 'field_worker'
  | string

const OFFICE = new Set(['owner', 'admin', 'manager', 'dispatcher', 'supervisor'])
const QUOTE = new Set(['owner', 'admin', 'finance_manager', 'accountant'])
const EXPORT = new Set(['owner', 'admin', 'manager', 'dispatcher'])

/**
 * Secondary Jobs actions next to New job (Money-in twin). Same labels on portal and phone.
 */
export function JobsOfficeMenu({
  surface,
  role,
  syncing,
  onSync,
  onMailbox,
  onStores,
  onNewQuote,
  onExport,
  onArchived,
  onCancelled,
}: {
  surface: 'portal' | 'phone'
  role: JobsOfficeMenuRole
  syncing?: boolean
  onSync?: () => void
  onMailbox?: () => void
  onStores?: () => void
  onNewQuote?: () => void
  onExport?: () => void
  onArchived?: () => void
  onCancelled?: () => void
}) {
  const r = String(role || '').toLowerCase()
  const office = OFFICE.has(r)
  const items: Array<{ key: string; label: string; icon: typeof IconInbox; onClick?: () => void; disabled?: boolean }> = []
  if (office && onSync) {
    items.push({ key: 'sync', label: 'Sync jobs', icon: IconRefresh, onClick: onSync, disabled: syncing })
  }
  if (office && onMailbox) {
    items.push({ key: 'mailbox', label: 'Mailbox & repeats', icon: IconInbox, onClick: onMailbox })
  }
  if ((office || r === 'field_worker') && onStores) {
    items.push({ key: 'stores', label: 'Stores & vans', icon: IconTruck, onClick: onStores })
  }
  if (QUOTE.has(r) && onNewQuote) {
    items.push({ key: 'quote', label: 'New quote', icon: IconFileDescription, onClick: onNewQuote })
  }
  if (EXPORT.has(r) && onExport) {
    items.push({ key: 'export', label: 'Export', icon: IconDownload, onClick: onExport })
  }
  if (office && onArchived) {
    items.push({ key: 'archived', label: 'Archived jobs', icon: IconArchive, onClick: onArchived })
  }
  if (office && onCancelled) {
    items.push({ key: 'cancelled', label: 'Cancelled jobs', icon: IconBan, onClick: onCancelled })
  }
  if (!items.length) return null
  return (
    <Menu position="bottom-end" withinPortal shadow="md" width={240}>
      <Menu.Target>
        <ActionIcon
          aria-label="More job actions"
          variant={surface === 'phone' ? 'light' : 'subtle'}
          color="gray"
          size={surface === 'phone' ? 48 : 'lg'}
          radius="md"
        >
          <IconDots size={surface === 'phone' ? 20 : 18} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {items.map((item) => (
          <Menu.Item
            key={item.key}
            leftSection={<item.icon size={16} />}
            mih={surface === 'phone' ? 48 : 44}
            disabled={item.disabled}
            onClick={() => item.onClick?.()}
          >
            {item.label}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  )
}
