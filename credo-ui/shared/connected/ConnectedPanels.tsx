import { useState } from 'react'
import { Alert, Badge, Button, Group, Paper, Radio, Stack, Text } from '@mantine/core'

import type { AccountsImportKind, HrImportKind, OldSystemImportPreview, OldSystemImportResult } from '../../../src/config/accountsImport'
import type { CapabilityRoute, ConnectedCapability, ConnectedProvider } from '../../../src/config/connectedCapabilities'
import { BooksSheet } from '../books/BooksSheet'
import type { XeroSending } from '../books/booksApi'
import { BooksApiError } from '../books/booksApi'
import { OperationsApiError } from '../operations/operationsApi'

type Surface = 'portal' | 'phone'

/** One word, a colour and one line: the shape every integration card reports, like the fiscal device status. */
export type Health = { word: string; color: string; line: string }

export const ACCOUNTS_WHERE_IT_WENT: Record<AccountsImportKind, string> = {
  xero_invoices: 'Unpaid invoices are in Money in, under their client and job, ready to collect. Paid ones are noted on their job.',
  xero_bills: 'Unpaid bills are in Money out, under their supplier and job, ready to pay. Paid ones are noted on their job.',
}

export const HR_WHERE_IT_WENT: Record<HrImportKind, string> = {
  sensehr_staff:
    'Their details are on each person here. Anyone new is on the list with pay left for you to set; they are linked when they join with the same phone number or email.',
  sensehr_absence: 'Holiday is taken off each person’s allowance; sickness and other absence are on their file. Open a person to see it.',
}

export function broughtIn(value?: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

export function xeroHealth(
  xero: { configured: boolean; status: string | null; organisationName: string | null; canSend?: boolean } | null,
  sending: XeroSending | null,
): Health {
  if (!xero) return { word: 'Checking', color: 'gray', line: 'Checking the connection.' }
  if (!xero.configured) {
    return { word: 'Not set up', color: 'gray', line: 'Xero is not set up on this server yet.' }
  }
  if (xero.status !== 'connected') {
    return { word: 'Not connected', color: 'gray', line: 'Sign in to Xero to bring invoices and bills across, and to send new ones.' }
  }
  const where = xero.organisationName ? `Connected to ${xero.organisationName}` : 'Connected'
  if (xero.canSend === false) {
    return { word: 'Needs attention', color: 'warning', line: `${where}. Connect Xero again to allow sending.` }
  }
  const bits = [where]
  if (sending) {
    bits.push(sending.on ? 'Sending is on' : 'Sending is off')
    if (sending.failed > 0) bits.push(`${sending.failed} not sent`)
    else if (sending.waiting > 0) bits.push(`${sending.waiting} waiting`)
    else if (sending.sent > 0) bits.push(`${sending.sent} sent`)
    const checked = broughtIn(sending.lastChecked)
    if (checked) bits.push(`last checked ${checked}`)
  }
  const needs = (sending?.failed || 0) > 0
  return { word: needs ? 'Needs attention' : 'Healthy', color: needs ? 'warning' : 'success', line: `${bits.join(' · ')}.` }
}

export function denied(error: unknown): boolean {
  const status = error instanceof BooksApiError || error instanceof OperationsApiError ? error.status : 0
  return status === 401 || status === 403
}

export function problem(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

/** One row per job: who holds it, how records arrive, and how the last bring-in went. */
export function WhoKeepsWhat({
  routes,
  surface,
  canChange,
  onChange,
  title = 'Who keeps what',
}: {
  routes: CapabilityRoute[]
  surface: Surface
  canChange: boolean
  onChange: (capability: ConnectedCapability, provider: ConnectedProvider) => Promise<void>
  title?: string
}) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [editing, setEditing] = useState<CapabilityRoute | null>(null)
  const [choice, setChoice] = useState<ConnectedProvider | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const open = (route: CapabilityRoute) => {
    setEditing(route)
    setChoice(route.provider)
    setError('')
  }

  const save = async () => {
    if (!editing || !choice || choice === editing.provider) {
      setEditing(null)
      return
    }
    setBusy(true)
    setError('')
    try {
      await onChange(editing.capability, choice)
      setEditing(null)
    } catch (cause) {
      setError(problem(cause, 'That could not be saved.'))
    } finally {
      setBusy(false)
    }
  }

  if (routes.length === 0) return null
  return (
    <Stack gap="xs">
      <div>
        <Text fw={500}>{title}</Text>
        <Text size="sm" c="dimmed">
          Each job stays where it is until an owner moves it here.
        </Text>
      </div>
      {routes.map((route) => {
        const when = broughtIn(route.lastBroughtIn)
        return (
          <Paper key={route.capability} withBorder radius="md" p="sm" mih={56}>
            <Group justify="space-between" wrap="nowrap" align="flex-start" gap="sm">
              <div>
                <Text size="sm" fw={500}>
                  {route.label}
                </Text>
                <Text size="xs" c="dimmed">
                  {route.providerLabel === route.howLabel ? route.providerLabel : `${route.providerLabel} · ${route.howLabel}`}
                </Text>
                <Text size="xs" c="dimmed">
                  {route.linked} linked
                  {route.failed > 0 ? ` · ${route.failed} failed` : ''}
                  {when ? ` · last brought in ${when}` : ''}
                  {route.startedHere ? ` · ${route.startedHere} started here` : ''}
                  {route.broughtIn ? ` · ${route.broughtIn} brought in` : ''}
                  {typeof route.sent === 'number' ? ` · ${route.sent} sent` : ''}
                  {route.waiting ? ` · ${route.waiting} waiting` : ''}
                  {route.sendFailed ? ` · ${route.sendFailed} not sent` : ''}
                </Text>
                {route.note && (
                  <Text size="xs" c="dimmed" mt={4}>
                    {route.note}
                  </Text>
                )}
              </div>
              {canChange && (
                <Button size={size} variant="light" radius="xl" mih={48} onClick={() => open(route)}>
                  Change
                </Button>
              )}
            </Group>
          </Paper>
        )
      })}
      <BooksSheet opened={editing !== null} onClose={() => setEditing(null)} title={editing ? `Who keeps ${editing.label.toLowerCase()}` : 'Who keeps what'} surface={surface}>
        <Stack gap="sm">
          <Radio.Group value={choice} onChange={(value) => setChoice(value as ConnectedProvider)}>
            <Stack gap="sm">
              {(editing?.choices || []).map((option) => (
                <Radio key={option.provider} value={option.provider} label={option.label} />
              ))}
            </Stack>
          </Radio.Group>
          {error && (
            <Alert color="danger" variant="light">
              {error}
            </Alert>
          )}
          <Button size={size} radius="xl" mih={48} loading={busy} onClick={() => void save()}>
            Save
          </Button>
        </Stack>
      </BooksSheet>
    </Stack>
  )
}

export function ImportCheck<K extends string>({
  preview,
  surface,
  busy,
  where,
  onSave,
  onCancel,
}: {
  preview: OldSystemImportPreview<K>
  surface: Surface
  busy: boolean
  where: string
  onSave: () => void
  onCancel: () => void
}) {
  const size = surface === 'phone' ? 'md' : 'sm'
  return (
    <Paper withBorder radius="md" p="sm">
      <Stack gap="sm">
        <Group gap={6}>
          <Badge variant="light" color="success">
            {preview.counts.new} to add
          </Badge>
          {preview.counts.exists > 0 && (
            <Badge variant="light" color="gray">
              {preview.counts.exists} already here
            </Badge>
          )}
          {preview.counts.problem > 0 && (
            <Badge variant="light" color="danger">
              {preview.counts.problem} with a problem
            </Badge>
          )}
        </Group>
        <Text size="sm">{where}</Text>
        {preview.rows
          .filter((row) => row.status === 'problem')
          .slice(0, 3)
          .map((row) => (
            <Text key={row.row} size="xs" c="dimmed">
              {row.summary}
              {row.problem ? ` — ${row.problem}` : ''}
            </Text>
          ))}
        {preview.counts.problem > 3 && (
          <Text size="xs" c="dimmed">
            {preview.counts.problem - 3} more were left out.
          </Text>
        )}
        <Group grow={surface === 'phone'}>
          <Button size={size} radius="xl" mih={48} loading={busy} disabled={preview.counts.new === 0} onClick={onSave}>
            {preview.counts.new === 0 ? 'Nothing new to add' : `Add ${preview.counts.new}`}
          </Button>
          <Button size={size} radius="xl" mih={48} variant="default" onClick={onCancel}>
            Cancel
          </Button>
        </Group>
      </Stack>
    </Paper>
  )
}

export function ImportDone<K extends string>({ result, where }: { result: OldSystemImportResult<K>; where: string }) {
  return (
    <Alert color={result.problems ? 'warning' : 'success'} variant="light" title={`${result.label}: ${result.added} added`}>
      <Stack gap={4}>
        {result.alreadyThere > 0 && <Text size="sm">{result.alreadyThere} were already here and were left alone.</Text>}
        {result.problems > 0 && <Text size="sm">{result.problems} could not be added and were skipped.</Text>}
        <Text size="sm">{where}</Text>
      </Stack>
    </Alert>
  )
}

/** The sentence shown when Xero sends the browser back to Books. */
export function xeroReturnNote(xero: string, reason: string): string {
  if (xero === 'connected') return 'Xero is connected.'
  if (xero === 'pending') return 'Xero did not name an organisation. Connect again and choose one.'
  if (xero === 'error') return reason || 'Xero could not be connected. Try again.'
  return ''
}

/** What to say when Microsoft sends the browser back from the jobs mailbox sign-in. Never a token. */
export function mailboxReturnNote(mailbox: string, reason: string): string {
  if (mailbox === 'connected') return 'Signed in to the jobs mailbox.'
  if (mailbox === 'error') return reason || 'The jobs mailbox could not be signed in. Try again.'
  return ''
}
