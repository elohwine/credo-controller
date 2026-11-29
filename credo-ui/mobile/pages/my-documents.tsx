import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/router'
import { Box, Text, Title } from '@mantine/core'

import AppShellMobile from '@/components/layout/AppShellMobile'
import { SectionTip } from '@/components/guides/SectionGuides'
import { API_BASE_URL } from '@/lib/api'
import { getPersonalWalletToken, getWalletToken } from '@/lib/auth'
import { usePhoneOperations } from '@/lib/operations'
import { operationsApi } from '../../shared/operations/operationsApi'
import { MyDocuments } from '../../shared/people/MyDocuments'

/** My documents on the phone: the same list and signing as the website's My documents page. */
export default function MyDocumentsPage() {
  const router = useRouter()
  const { notify } = usePhoneOperations()
  const [token, setToken] = useState<string | null>(null)
  useEffect(() => setToken(getPersonalWalletToken() || getWalletToken()), [])
  const api = useMemo(() => (token ? operationsApi(API_BASE_URL, token) : null), [token])
  const focusId = typeof router.query.doc === 'string' ? router.query.doc : undefined
  return (
    <AppShellMobile>
      <Box p="md">
        <Title order={3} fw={500}>
          My documents
        </Title>
        <Text size="sm" c="dimmed" mb="md">
          Your contract, policies and certificates from the organisations you work for. Some ask you to sign to say you have read them.
        </Text>
        <SectionTip tip="tip_documents" wrap={{ marginBottom: 16 }} />
        <MyDocuments api={api} surface="phone" focusId={focusId} notify={notify} />
      </Box>
    </AppShellMobile>
  )
}
