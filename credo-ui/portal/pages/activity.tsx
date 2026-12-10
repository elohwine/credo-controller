import React, { useEffect, useMemo, useState } from 'react'
import axios from 'axios'
import { useRouter } from 'next/router'
import { Alert, Badge, Box, Button, Container, Group, Loader, Paper, Stack, Text, Title } from '@mantine/core'
import Layout from '@/components/Layout'
import PersonalActivityPanel, { type PersonalActivityClient } from '@/components/activity/PersonalActivityPanel'
import { stepRequiredLabel } from '@/components/finance/financeStages'
import { getPersonalToken } from '@/utils/organizationContext'

type JobSummary = {
  reference: string
  title: string
  status: string
  step?: string
  location?: string
  worker?: string
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      return asRecord(JSON.parse(value))
    } catch {
      return {}
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function firstText(...values: unknown[]): string | undefined {
  for (const value of values) {
    if ((typeof value === 'string' || typeof value === 'number') && String(value).trim()) {
      return String(value).trim()
    }
  }
  return undefined
}

/**
 * Your activity on the website: who has your data, what you shared, and for what.
 * Reads your own wallet log; the organisation's job history lives under Progress / Finance.
 * The phone shows the same panel on /activity in a personal account.
 */
export default function ActivityPage() {
  const router = useRouter()
  const backendUrl = process.env.NEXT_PUBLIC_VC_REPO || 'http://localhost:3000'
  // Read after mount so the server and the first client render agree.
  const [token, setToken] = useState<string | null>(null)
  const [mounted, setMounted] = useState(false)
  const [jobSummary, setJobSummary] = useState<JobSummary | null>(null)
  const [jobSummaryLoading, setJobSummaryLoading] = useState(false)
  const [jobSummaryError, setJobSummaryError] = useState<string | null>(null)
  const [jobSummaryAttempt, setJobSummaryAttempt] = useState(0)
  useEffect(() => {
    setToken(getPersonalToken())
    setMounted(true)
  }, [])
  const client = useMemo<PersonalActivityClient>(
    () => ({
      get: async (path, params) => {
        const res = await axios.get(`${backendUrl}${path}`, {
          params,
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        })
        return res.data
      },
    }),
    [backendUrl, token],
  )
  const entry = typeof router.query.entry === 'string' ? router.query.entry : undefined
  const runId = router.isReady && typeof router.query.ref === 'string' ? router.query.ref.trim() : ''

  useEffect(() => {
    if (!mounted || !token || !runId) return
    let cancelled = false
    setJobSummary(null)
    setJobSummaryError(null)
    setJobSummaryLoading(true)
    axios.get(`${backendUrl}/workflows/runs/${encodeURIComponent(runId)}`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then(({ data }) => {
      if (cancelled) return
      const run = asRecord(data?.run ?? data)
      const input = asRecord(run.input)
      const output = asRecord(run.output)
      const currentStep = firstText(run.currentStep, output.pauseReason, output.currentStep)
      setJobSummary({
        reference: firstText(input.reference, output.reference, run.reference, run.id) || runId,
        title: firstText(input.jobTitle, input.title, input.summary, input.description, input.problemType) || 'Field job',
        status: (firstText(run.status, output.status) || 'In progress').replace(/[_-]+/g, ' '),
        step: currentStep ? stepRequiredLabel({ stageAction: currentStep }) : undefined,
        location: firstText(input.siteAddress, input.address, input.location, input.siteName),
        worker: firstText(input.workerName, input.assigneeName, input.assignedToName),
      })
    }).catch((error: unknown) => {
      if (cancelled) return
      const response = error && typeof error === 'object'
        ? error as { response?: { data?: { message?: unknown; error?: unknown } }; message?: unknown }
        : {}
      const message = firstText(response.response?.data?.message, response.response?.data?.error, response.message)
      setJobSummaryError(message || 'Unable to load this job summary.')
    }).finally(() => {
      if (!cancelled) setJobSummaryLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [backendUrl, jobSummaryAttempt, mounted, runId, token])

  return (
    <Layout title="Your activity">
      <Container size="md" py="xl">
        {!mounted ? null : !token ? (
          <Paper withBorder radius="md" p="lg">
            <Text size="sm">Sign in to your own account to see who has your data and what you shared.</Text>
          </Paper>
        ) : (
          <Stack gap="lg">
            {runId && (
              <Paper withBorder radius="md" p="lg" aria-live="polite">
                <Group justify="space-between" align="flex-start" mb="sm">
                  <Box>
                    <Text size="xs" c="dimmed" tt="uppercase" fw={700}>Job summary</Text>
                    <Title order={4} mt={4} lineClamp={2}>{jobSummary?.title || 'Job details'}</Title>
                  </Box>
                  {jobSummary && <Badge variant="light">{jobSummary.status}</Badge>}
                </Group>
                {jobSummaryLoading && <Group gap="xs"><Loader size="xs" /><Text size="sm">Loading job details…</Text></Group>}
                {jobSummaryError && (
                  <Alert color="red" title="Job summary unavailable" mt="sm">
                    <Stack gap="xs">
                      <Text size="sm">{jobSummaryError}</Text>
                      <Button size="xs" variant="light" color="red" onClick={() => setJobSummaryAttempt((attempt) => attempt + 1)}>
                        Retry
                      </Button>
                    </Stack>
                  </Alert>
                )}
                {jobSummary && (
                  <Stack gap={4} mt="sm">
                    <Text size="sm"><strong>Reference:</strong> {jobSummary.reference}</Text>
                    {jobSummary.location && <Text size="sm"><strong>Site:</strong> {jobSummary.location}</Text>}
                    {jobSummary.worker && <Text size="sm"><strong>Worker:</strong> {jobSummary.worker}</Text>}
                    {jobSummary.step && <Text size="sm"><strong>Latest step:</strong> {jobSummary.step}</Text>}
                  </Stack>
                )}
              </Paper>
            )}
            <PersonalActivityPanel
              client={client}
              labelStep={(step) => stepRequiredLabel({ stageAction: step })}
              initialEntryId={entry}
              initialRunId={runId || undefined}
              onEntryClosed={() => {
                const { entry: _entry, ...rest } = router.query
                void router.replace({ pathname: router.pathname, query: rest }, undefined, { shallow: true })
              }}
            />
          </Stack>
        )}
      </Container>
    </Layout>
  )
}
