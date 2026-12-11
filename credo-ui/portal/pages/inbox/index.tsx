import React from 'react'
import { Container } from '@mantine/core'
import Layout from '@/components/Layout'
import RequestWorkspace from '@/components/requests/RequestWorkspace'
import { InboxGettingStarted } from '@/components/guides/SectionGuides'

export default function PortalInboxPage() {
  return (
    <Layout title="Inbox">
      <Container size={760} py="md">
        <InboxGettingStarted wrap={{ width: '100%', marginBottom: 12 }} />
        <RequestWorkspace mode="inbox" />
      </Container>
    </Layout>
  )
}
