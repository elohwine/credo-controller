import { useContext, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/router'
import { Container, Stack, Text, Title } from '@mantine/core'

import Layout from '@/components/Layout'
import { SectionTip } from '@/components/guides/SectionGuides'
import { usePortalOperations } from '@/lib/operations'
import { EnvContext } from '@/pages/_app'
import { getPersonalToken } from '@/utils/organizationContext'
import { operationsApi } from '../../../shared/operations/operationsApi'
import { MyDocuments } from '../../../shared/people/MyDocuments'

/** My documents on the website: the same list and signing as the phone's My documents screen. */
export default function MyDocumentsPage() {
  const router = useRouter()
  const env = useContext(EnvContext)
  const { notify } = usePortalOperations()
  const [token, setToken] = useState<string | null>(null)
  useEffect(() => setToken(getPersonalToken()), [])
  const api = useMemo(() => (token && env.NEXT_PUBLIC_VC_REPO ? operationsApi(env.NEXT_PUBLIC_VC_REPO, token) : null), [env.NEXT_PUBLIC_VC_REPO, token])
  const focusId = typeof router.query.doc === 'string' ? router.query.doc : undefined
  return (
    <Layout title="My documents">
      <Container size="md" py="xl">
        <Stack gap="md">
          <div>
            <Title order={2}>My documents</Title>
            <Text size="sm" c="dimmed">
              Your contract, policies and certificates from the organisations you work for. Some ask you to sign to say you have read them.
            </Text>
          </div>
          <SectionTip tip="tip_documents" />
          <MyDocuments api={api} surface="portal" focusId={focusId} notify={notify} />
        </Stack>
      </Container>
    </Layout>
  )
}
