import React from 'react'
import { useRouter } from 'next/router'
import { Stack, Text, Title } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import AppShellMobile from '@/components/layout/AppShellMobile'
import { showGuidesAgain } from '@/components/guides/SectionGuides'
import { getActiveOrgId, getOrgRoleClaim, getUserRole } from '@/lib/auth'
import { useAppGuides } from '@/lib/guides'
import { HelpAndFeedback } from '../../shared/HelpAndFeedback'
import { TourPicker } from '../../shared/GuidedTour'
import { whereToFindFor } from '../../shared/whereToFind'
import { ORG_SETTINGS_GROUPS } from '../../shared/orgSettings'

export default function HelpPage() {
  const router = useRouter()
  const guides = useAppGuides()
  const [org, setOrg] = React.useState<{ id: string | null; admin: boolean; role: string | null }>({ id: null, admin: false, role: null })
  React.useEffect(() => {
    setOrg({ id: getActiveOrgId(), role: getOrgRoleClaim() || null, admin: ['owner', 'admin'].includes(String(getUserRole() || '').toLowerCase()) })
  }, [])
  const items = ORG_SETTINGS_GROUPS.flatMap((group) => group.items)
  const from = typeof router.query.from === 'string' ? router.query.from : 'app'

  return (
    <AppShellMobile>
      <Stack p="md" gap="lg">
        <div>
          <Title order={2}>Help & Feedback</Title>
          <Text size="sm" c="dimmed">Answers to common questions, and a way to tell us what is missing.</Text>
        </div>
        <TourPicker surface="phone" />
        <HelpAndFeedback
          context={`App · ${from}`}
          surface="phone"
          places={whereToFindFor({ isOrg: Boolean(org.id), role: org.role })}
          onOpenPlace={(path) => void router.push(path)}
          canOpenSetting={(id) => {
            const item = items.find((entry) => entry.id === id)
            return Boolean(org.id && item && (org.admin || !item.adminOnly) && (item.mobileSection || item.mobileHref))
          }}
          onOpenSetting={(id) => {
            const item = items.find((entry) => entry.id === id)
            if (item?.mobileSection) void router.push(`/settings/org/?section=${item.mobileSection}`)
            else if (item?.mobileHref) void router.push(item.mobileHref)
          }}
          onOpenSetup={org.id && org.admin ? () => void router.push('/settings/org/') : undefined}
          onShowGuides={() => {
            void guides.setGuideMode(true).then(() => showGuidesAgain(guides.mark)).then(() =>
              notifications.show({ color: 'green', message: 'The guide is back at the top of Inbox, each section shows its tip again, and the tour is offered again.' }),
            )
          }}
        />
      </Stack>
    </AppShellMobile>
  )
}
