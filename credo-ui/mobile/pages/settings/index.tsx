import React from 'react'
import { useRouter } from 'next/router'
import { Stack, Text, Title } from '@mantine/core'
import {
  IconBell,
  IconBuilding,
  IconCertificate,
  IconCards,
  IconHelpCircle,
  IconPlugConnected,
  IconRefresh,
  IconShieldLock,
} from '@tabler/icons-react'
import AppShellMobile from '@/components/layout/AppShellMobile'
import { editionHasPartnerSystems } from '../../../../src/config/productEdition'
import { getActiveOrgId, getActiveOrgLabel, getUserRole } from '@/lib/auth'
import { guideClient, useAppGuides } from '@/lib/guides'
import { APP_UPDATE_EVENT, autoScreenUpdates } from '@/lib/appUpdate'
import { SettingsList, useHolderSettings, type SettingsGroup } from '../../../shared/Guides'

/** One place for every setting, grouped the way Android lays out app settings. */
export default function SettingsHome() {
  const router = useRouter()
  const guides = useAppGuides()
  const { settings } = useHolderSettings(guideClient)
  const [org, setOrg] = React.useState<{ id: string | null; label: string | null; admin: boolean }>({ id: null, label: null, admin: false })
  React.useEffect(() => {
    setOrg({
      id: getActiveOrgId(),
      label: getActiveOrgLabel(),
      admin: ['owner', 'admin'].includes(String(getUserRole() || '').toLowerCase()),
    })
  }, [])

  const go = (path: string) => () => void router.push(path)
  const cardSummary = settings?.autoSaveCards ? 'Saved automatically' : 'You accept each new card'
  const [autoUpdates, setAutoUpdates] = React.useState(true)
  React.useEffect(() => {
    const read = () => setAutoUpdates(autoScreenUpdates())
    read()
    window.addEventListener(APP_UPDATE_EVENT, read)
    return () => window.removeEventListener(APP_UPDATE_EVENT, read)
  }, [])

  const groups: SettingsGroup[] = [
    {
      title: 'Cards and records',
      rows: [{ key: 'cards', icon: <IconCards size={20} />, title: 'Saving new cards', summary: cardSummary, onSelect: go('/settings/cards/') }],
    },
    {
      title: 'Account',
      rows: [
        { key: 'security', icon: <IconShieldLock size={20} />, title: 'Sign-in and security', summary: 'Phone, email, PIN or password, and this phone', onSelect: go('/settings/security/') },
        { key: 'alerts', icon: <IconBell size={20} />, title: 'Notifications', summary: 'WhatsApp alerts', onSelect: go('/settings/alerts/') },
        {
          key: 'updates',
          icon: <IconRefresh size={20} />,
          title: 'Automatic updates',
          summary: autoUpdates ? 'On. New screens install themselves' : 'Off. New screens wait until you open the app',
          onSelect: go('/settings/updates/'),
        },
      ],
    },
    {
      title: org.label ? `Organisation · ${org.label}` : 'Organisation',
      rows: org.id && org.admin
        ? [
            { key: 'org', icon: <IconBuilding size={20} />, title: 'Organisation settings', summary: 'Next setup step and every organisation setting', onSelect: go('/settings/org/') },
            { key: 'ops', icon: <IconCertificate size={20} />, title: 'Manage records', summary: 'Issue, suspend and revoke', onSelect: go('/credential-operations') },
            { key: 'integrations', icon: <IconPlugConnected size={20} />, title: 'Integrations', summary: 'Xero, SenseHR and the jobs mailbox, and whether each is healthy', onSelect: go('/integrations') },
            ...(editionHasPartnerSystems()
              ? [{ key: 'systems', icon: <IconPlugConnected size={20} />, title: 'Connected systems', summary: 'Sign-in partners and records your software sends', onSelect: go('/connected-systems') }]
              : []),
          ]
        : [],
    },
    {
      title: 'Support',
      rows: [
        { key: 'help', icon: <IconHelpCircle size={20} />, title: 'Help & Feedback', summary: 'Common questions, the getting-started guide, tours and feedback', onSelect: go('/help/?from=settings') },
        {
          key: 'guides',
          icon: <IconHelpCircle size={20} />,
          title: guides.guideMode ? 'Guides stay on' : 'Show guides',
          summary: guides.guideMode
            ? 'They stay until the practice job is finished and you choose Do not show again'
            : 'Show the guide again',
          onSelect: guides.guideMode ? go('/inbox/') : () => void guides.setGuideMode(true),
        },
      ],
    },
  ]

  return (
    <AppShellMobile>
      <Stack p="md" gap="lg">
        <div>
          <Title order={2}>Settings</Title>
          <Text size="sm" c="dimmed">For your own account{org.label ? ` and ${org.label}` : ''}.</Text>
        </div>
        <SettingsList groups={groups} />
      </Stack>
    </AppShellMobile>
  )
}
