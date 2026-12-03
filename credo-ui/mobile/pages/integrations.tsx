import { useEffect, useState } from 'react'
import { Box, Button, Text, Title } from '@mantine/core'
import { useRouter } from 'next/router'

import AppShellMobile from '@/components/layout/AppShellMobile'
import { SectionTip } from '@/components/guides/SectionGuides'
import { getActiveOrgId, getOrgRoleClaim } from '@/lib/auth'
import { usePhoneOperations } from '@/lib/operations'
import { mailboxReturnNote, xeroReturnNote } from '../../shared/connected/ConnectedPanels'
import { IntegrationsDashboard } from '../../shared/connected/IntegrationsDashboard'

/** Integrations on the phone: the same cards and health as the website's Integrations page. */
export default function IntegrationsPage() {
  const router = useRouter()
  const { api, books, notify } = usePhoneOperations()
  const [orgTenantId, setOrgTenantId] = useState<string | null>(null)
  const [canChange, setCanChange] = useState(false)
  const [canSignInMailbox, setCanSignInMailbox] = useState(false)
  useEffect(() => {
    setOrgTenantId(getActiveOrgId() || '')
    const role = String(getOrgRoleClaim() || '').toLowerCase()
    setCanChange(['owner', 'admin'].includes(role))
    setCanSignInMailbox(['owner', 'admin', 'dispatcher', 'manager'].includes(role))
  }, [])
  const mailbox = typeof router.query.mailbox === 'string' ? router.query.mailbox : ''
  const xero = typeof router.query.xero === 'string' ? router.query.xero : ''
  const reason = typeof router.query.reason === 'string' ? router.query.reason : ''
  return (
    <AppShellMobile>
      <Box p="md" data-tour="integrations">
        <Title order={3} fw={500}>
          Integrations
        </Title>
        <Text size="sm" c="dimmed" mb="md">
          The systems you already use, whether each one is healthy, and which jobs each one still keeps.
        </Text>
        <SectionTip tip="tip_integrations" when={Boolean(orgTenantId)} wrap={{ marginBottom: 16 }} />
        {orgTenantId === null ? null : orgTenantId ? (
          books &&
          api && (
            <IntegrationsDashboard
              books={books}
              ops={api}
              surface="phone"
              canChange={canChange}
              notify={notify}
              returnNote={xeroReturnNote(xero, reason) || mailboxReturnNote(mailbox, reason)}
              canSignInMailbox={canSignInMailbox}
            />
          )
        ) : (
          <Box>
            <Text size="sm" c="dimmed">
              Open your organisation to see its integrations.
            </Text>
            <Button mt="md" mih={48} variant="light" onClick={() => void router.push('/organizations')}>
              Choose organisation
            </Button>
          </Box>
        )}
      </Box>
    </AppShellMobile>
  )
}
