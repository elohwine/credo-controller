import { useEffect, useState } from 'react'
import { Button, FileButton, Group, Select, Stack, Switch, Text, Textarea } from '@mantine/core'

import {
  STAGE_ATTACHMENT_ACCEPT,
  STAGE_ATTACHMENT_MAX_BYTES,
  STAGE_ATTACHMENT_MAX_FILES,
  STAGE_FILE_STEPS,
  WORKER_FILE_STEPS,
  waitingEvidenceStage,
  type StageAttachmentFile,
  type StageAttachmentPurpose,
} from '../../../src/config/stageAttachment'
import { BooksSheet } from '../books/BooksSheet'
import type { OperationsApi } from './operationsApi'

/** The step the client's PO or work order is filed on: the first one, where the job was created. */
const PO_STEP = 'REQUEST_CREATED'

/**
 * An owner, admin or supervisor adds a photo, a purchase order or a receipt to one step,
 * for someone who could not. Same sheet on the website and the phone. The files show on
 * that step of the timeline, with the photos and receipts.
 *
 * With `purpose="po"` it is the fallback for a job whose email brought no PO or work order (or
 * a job made by hand): the files go on the "Job created" step and are marked as the purchase order.
 */
export function StageAttachSheet({
  opened,
  onClose,
  surface,
  runId,
  pauseReason,
  purpose,
  own = false,
  lockedStage,
  api,
  notify,
  onSaved,
}: {
  opened: boolean
  onClose: () => void
  surface: 'portal' | 'phone'
  runId: string
  pauseReason?: string
  purpose?: StageAttachmentPurpose
  /** The worker on the job adding more photos or receipts to their own steps, before sign-off. */
  own?: boolean
  /** Opened from the + on one step. The photo goes on that step, including after it is done. */
  lockedStage?: string
  api: OperationsApi
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
  onSaved: () => void
}) {
  const phone = surface === 'phone'
  const isPo = purpose === 'po'
  const waiting = isPo ? undefined : waitingEvidenceStage(pauseReason)
  const fallbackStage = lockedStage || (own ? 'BEFORE_EVIDENCE' : 'RECEIPTS')
  const [stage, setStage] = useState(isPo ? PO_STEP : waiting || fallbackStage)
  const lockedLabel = STAGE_FILE_STEPS.find((step) => step.value === lockedStage)?.label
  const [notes, setNotes] = useState('')
  const [finishStep, setFinishStep] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!opened) return
    setStage(isPo ? PO_STEP : lockedStage || waiting || fallbackStage)
    setNotes('')
    setFinishStep(Boolean(waiting))
    setFiles([])
    setError(null)
  }, [opened, waiting, isPo, fallbackStage, lockedStage])

  const canFinish = !own && Boolean(waiting) && stage === waiting

  const readFiles = async (chosen: File[]): Promise<StageAttachmentFile[]> => {
    const out: StageAttachmentFile[] = []
    for (const file of chosen.slice(0, STAGE_ATTACHMENT_MAX_FILES)) {
      if (file.size > STAGE_ATTACHMENT_MAX_BYTES) {
        throw new Error('Each file must be 8 MB or smaller')
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result || ''))
        reader.onerror = () => reject(new Error('A file could not be read. Choose it again.'))
        reader.readAsDataURL(file)
      })
      out.push({ dataUrl, fileName: file.name })
    }
    return out
  }

  const save = async () => {
    if (files.length === 0) {
      setError(isPo ? 'Choose the PO or work order file' : 'Choose at least one photo or file')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await api.attachToStage(runId, {
        stage,
        files: await readFiles(files),
        notes: notes.trim() || undefined,
        finishStep: canFinish && finishStep,
        ...(isPo ? { purpose: 'po' as const } : {}),
      })
      if (result.added === 0) notify('Those files are already on this step.', 'info')
      else if (result.stepError) notify(result.stepError, 'info')
      else if (result.finished) notify('Added, and this step is finished.', 'success')
      else if (isPo) notify('PO or work order added to the job.', 'success')
      else notify('Added to this step.', 'success')
      onSaved()
      onClose()
    } catch (err: any) {
      setError(err?.message || 'The files could not be added. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <BooksSheet
      opened={opened}
      onClose={onClose}
      title={isPo ? 'Add the PO or work order' : own ? 'Add another photo' : 'Add a photo or file'}
      surface={surface}
    >
      <Stack gap="sm" p="md">
        <Text size="sm" c="dimmed">
          {isPo
            ? 'For a job whose email did not bring the client’s PO or work order. It shows on the Job created step and says the office added it. Photos and PDFs only.'
            : lockedLabel
              ? `This photo is added to ${lockedLabel}, including after that step is done.`
              : own
                ? 'Add more photos or receipts to a step of this job. They show on that step with your name, until the job is signed off.'
                : 'For a step someone could not do. It shows on that step, with the photos and receipts, and says the office added it.'}
        </Text>
        {!isPo && !lockedStage && (
          <Select
            label="Step"
            data={own ? WORKER_FILE_STEPS : STAGE_FILE_STEPS}
            value={stage}
            onChange={(value) => setStage(value || fallbackStage)}
            allowDeselect={false}
            size={phone ? 'md' : 'sm'}
          />
        )}
        <FileButton onChange={setFiles} accept={STAGE_ATTACHMENT_ACCEPT} multiple>
          {(props) => (
            <Button {...props} variant="light" radius="xl" mih={phone ? 48 : undefined}>
              {files.length === 0
                ? isPo
                  ? 'Choose the PO or work order'
                  : own
                    ? 'Choose photos or take one'
                    : 'Choose photos or files'
                : `${files.length} chosen`}
            </Button>
          )}
        </FileButton>
        {files.length > 0 && (
          <Text size="sm">{files.map((file) => file.name).join(', ')}</Text>
        )}
        <Textarea
          label="Notes"
          placeholder={isPo ? 'For example the PO number, or who sent it' : own ? 'What the photo shows' : 'Why these were added'}
          value={notes}
          onChange={(event) => setNotes(event.currentTarget.value)}
          maxLength={500}
          autosize
          minRows={2}
        />
        {canFinish && (
          <Switch
            label="Finish the step the job is waiting at"
            description="A photo finishes that step, the same way the worker's phone would."
            checked={finishStep}
            onChange={(event) => setFinishStep(event.currentTarget.checked)}
            size={phone ? 'md' : 'sm'}
          />
        )}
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
            {isPo ? 'Add to the job' : 'Add to this step'}
          </Button>
        </Group>
      </Stack>
    </BooksSheet>
  )
}
