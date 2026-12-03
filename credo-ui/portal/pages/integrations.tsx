import { PRODUCT_NAME } from '@/utils/orgProfile'
import Head from 'next/head'
import { useRouter } from 'next/router'
import { Stack, Text, Title } from '@mantine/core'

import Layout from '../components/Layout'
import { SectionTip } from '@/components/guides/SectionGuides'
import { useRequireOrgContext } from '@/lib/portalContext'
import { usePortalOperations } from '@/lib/operations'
import { readActiveOrganization } from '@/utils/organizationContext'
import { mailboxReturnNote, xeroReturnNote } from '../../shared/connected/ConnectedPanels'
import { IntegrationsDashboard } from '../../shared/connected/IntegrationsDashboard'

/** Every outside system this organisation is connected to, and whether each one is healthy. Same screen as the phone's Integrations. */
export default function IntegrationsPage() {
  useRequireOrgContext('/inbox')
  const router = useRouter()
  const { api, books, notify } = usePortalOperations()
  const canChange = ['owner', 'admin'].includes(String(readActiveOrganization()?.role || '').toLowerCase())
  const xero = typeof router.query.xero === 'string' ? router.query.xero : ''
  const reason = typeof router.query.reason === 'string' ? router.query.reason : ''
  const mailbox = typeof router.query.mailbox === 'string' ? router.query.mailbox : ''
  const role = String(readActiveOrganization()?.role || '').toLowerCase()
  const canSignInMailbox = ['owner', 'admin', 'dispatcher', 'manager'].includes(role)

  return (
    <Layout>
      <Head>
        <title>{`Integrations | ${PRODUCT_NAME} Portal`}</title>
      </Head>
      <Stack gap="lg" p={{ base: 'sm', sm: 'lg' }} maw={1100}>
        <div data-tour="integrations">
          <Title order={2}>Integrations</Title>
          <Text size="sm" c="dimmed" mt={4}>
            The systems you already use, whether each one is healthy, and which jobs each one still keeps.
          </Text>
        </div>
        <SectionTip tip="tip_integrations" wrap={{ maxWidth: 720 }} />
        {books && api && (
          <IntegrationsDashboard
            books={books}
            ops={api}
            surface="portal"
            canChange={canChange}
            notify={notify}
            returnNote={xeroReturnNote(xero, reason) || mailboxReturnNote(mailbox, reason)}
            canSignInMailbox={canSignInMailbox}
          />
        )}
      </Stack>
    </Layout>
  )
}
