import React from 'react'
import { Container } from '@mantine/core'
import Layout from '@/components/Layout'
import RequestWorkspace from '@/components/requests/RequestWorkspace'
import { InboxGettingStarted } from '@/components/guides/SectionGuides'

export default function PortalInboxPage() {
  return (
    <Layout title="Inbox">
      <Container size={760} py="lg">
        <InboxGettingStarted wrap={{ maxWidth: 720, marginBottom: 16 }} />
        <RequestWorkspace mode="inbox" />
      </Container>
    </Layout>
  )
}
