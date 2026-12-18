import { useState } from 'react'
import { Alert, Button, Group, Modal, Stack, Text, Textarea } from '@mantine/core'
import { IconMailCheck, IconMailOff } from '@tabler/icons-react'

import type { OperationsApi } from './operationsApi'

/**
 * Office escape hatch while a store order waits for the Lidl completion email.
 * Same panel on the website job card and the phone job sheet (owners/admins only).
 */
export function CompletionEmailPanel({
  api,
  surface,
  runId,
  waiting,
  canClear,
  notify,
  onChanged,
}: {
  api: OperationsApi | null
  surface: 'portal' | 'phone'
  runId: string
  waiting: boolean
  canClear: boolean
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
  onChanged: () => void
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const busy = busyKey !== null
  const [waiveOpen, setWaiveOpen] = useState(false)
  const [reason, setReason] = useState('')
  if (!waiting || !canClear || !api) return null

  const size = surface === 'phone' ? 'md' : 'sm'
  const touch = surface === 'phone' ? { minHeight: 48 } : undefined

  const markReceived = async () => {
    setBusyKey('received')
    try {
      await api.markCompletionEmail(runId, {})
      notify('Marked the completion email as received. The job continues.', 'success')
      onChanged()
    } catch (error: any) {
      notify(String(error?.message || 'Could not mark the completion email.'), 'error')
    } finally {
      setBusyKey(null)
    }
  }

  const waive = async () => {
    const why = reason.trim()
    if (!why) {
      notify('Say why the completion email is not needed.', 'error')
      return
    }
    setBusyKey('waive')
    try {
      await api.markCompletionEmail(runId, { waived: true, reason: why })
      setWaiveOpen(false)
      setReason('')
      notify('Completion email marked as not needed. The job continues.', 'success')
      onChanged()
    } catch (error: any) {
      notify(String(error?.message || 'Could not update the completion email.'), 'error')
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <>
      <Alert color="credentis" variant="light" title="Waiting for the store's completion email">
        <Stack gap="sm">
          <Text size="sm">
            The worker has closed the job. When Lidl emails the contractor attendance report it is filed
            here and the job continues. If the email will not come, clear the wait below.
          </Text>
          <Group gap="sm" grow={surface === 'phone'}>
            <Button
              size={size}
              radius="xl"
              style={touch}
              leftSection={<IconMailCheck size={18} />}
              loading={busyKey === 'received'}
              disabled={busy && busyKey !== 'received'}
              onClick={() => void markReceived()}
            >
              Mark as received
            </Button>
            <Button
              size={size}
              radius="xl"
              variant="light"
              color="gray"
              style={touch}
              leftSection={<IconMailOff size={18} />}
              disabled={busy}
              onClick={() => setWaiveOpen(true)}
            >
              Not needed
            </Button>
          </Group>
        </Stack>
      </Alert>

      <Modal
        opened={waiveOpen}
        onClose={() => !busy && setWaiveOpen(false)}
        title="Completion email not needed"
        centered
        radius="xl"
      >
        <Stack gap="md">
          <Text size="sm" c="dimmed">
            Say why this store order does not need the contractor attendance report. The job will continue
            to billing.
          </Text>
          <Textarea
            label="Reason"
            placeholder="e.g. Store confirmed by phone; report will not be emailed"
            minRows={3}
            value={reason}
            onChange={(event) => setReason(event.currentTarget.value)}
            radius="sm"
          />
          <Group justify="flex-end" gap="sm">
            <Button variant="default" radius="xl" disabled={busy} onClick={() => setWaiveOpen(false)}>
              Cancel
            </Button>
            <Button radius="xl" loading={busyKey === 'waive'} disabled={busy && busyKey !== 'waive'} onClick={() => void waive()}>
              Continue without it
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  )
}
