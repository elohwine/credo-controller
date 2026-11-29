import { useEffect, useState } from 'react'
import { Box, Button, Text, Title } from '@mantine/core'
import { useRouter } from 'next/router'

import AppShellMobile from '@/components/layout/AppShellMobile'
import { SectionTip } from '@/components/guides/SectionGuides'
import { getActiveOrgId, getOrgRoleClaim } from '@/lib/auth'
import { usePhoneOperations } from '@/lib/operations'
import { BooksWorkspace } from '../../shared/books/BooksWorkspace'

/** Books and reports on the phone: the same screens as the portal's Books and reports page. */
export default function BooksPage() {
  const router = useRouter()
  const { books, notify, saveCsv } = usePhoneOperations()
  const [orgTenantId, setOrgTenantId] = useState<string | null>(null)
  useEffect(() => {
    setOrgTenantId(getActiveOrgId() || '')
  }, [])
  return (
    <AppShellMobile>
      <Box p="md">
        <Title order={3} fw={500}>
          Books and reports
        </Title>
        <Text size="sm" c="dimmed" mb="md">
          Profit and loss, balance sheet, cash flow and VAT from your books; your bank statements matched to payments; and the
          accounts your accountant works from.
        </Text>
        <SectionTip tip="tip_books" role={getOrgRoleClaim()} when={Boolean(orgTenantId)} wrap={{ marginBottom: 16 }} />
        {orgTenantId === null ? null : orgTenantId ? (
          <BooksWorkspace
            api={books}
            surface="phone"
            notify={notify}
            saveCsv={saveCsv}
            openAccounts={router.isReady && router.query.section === 'accounts'}
          />
        ) : (
          <Box>
            <Text size="sm" c="dimmed">
              Open your organisation to see its books.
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
