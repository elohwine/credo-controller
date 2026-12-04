import { useEffect, useState } from 'react'
import { Button, Group, Stack, Text, Textarea } from '@mantine/core'

import { STAGE_FILE_STEPS } from '../../../src/config/stageAttachment'
import { BooksSheet } from '../books/BooksSheet'
import type { OperationsApi } from './operationsApi'

const LABELS = [...STAGE_FILE_STEPS, { value: 'ATTENDANCE_REPORT', label: 'Contractor attendance report' }]

/**
 * Correct a step that does not take photos. The change and the reason are required.
 * The job does not move. The line shows under History, in Changes.
 */
export function StageEditSheet({
  opened,
  onClose,
  surface,
  runId,
  stage,
  api,
  notify,
  onSaved,
}: {
  opened: boolean
  onClose: () => void
  surface: 'portal' | 'phone'
  runId: string
  stage?: string
  api: OperationsApi
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
  onSaved: () => void
}) {
  const phone = surface === 'phone'
  const label = LABELS.find((step) => step.value === stage)?.label || 'this step'
  const [change, setChange] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!opened) return
    setChange('')
    setReason('')
    setError(null)
  }, [opened, stage])

  const save = async () => {
    if (!stage) return
    if (!change.trim() || !reason.trim()) {
      setError('Say what changed, and give a reason.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await api.editJobStep(runId, stage, { change: change.trim(), reason: reason.trim() })
      notify('Change recorded.', 'success')
      onSaved()
      onClose()
    } catch (err: any) {
      setError(err?.message || 'The change could not be saved. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <BooksSheet opened={opened} onClose={onClose} title={`Edit ${label}`} surface={surface}>
      <Stack gap="sm" p="md">
        <Text size="sm" c="dimmed">
          This corrects {label}. It does not move the job. The change and the reason show under History, in Changes.
        </Text>
        <Textarea
          label="What changed"
          value={change}
          onChange={(event) => setChange(event.currentTarget.value)}
          maxLength={500}
          autosize
          minRows={2}
          required
        />
        <Textarea
          label="Reason"
          description="Required."
          value={reason}
          onChange={(event) => setReason(event.currentTarget.value)}
          maxLength={500}
          autosize
          minRows={2}
          required
        />
        {error && (
          <Text size="sm" c="red">
            {error}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" radius="xl" mih={phone ? 48 : undefined} onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button radius="xl" mih={phone ? 48 : undefined} loading={busy} onClick={() => void save()}>
            Save change
          </Button>
        </Group>
      </Stack>
    </BooksSheet>
  )
}
