import { ActionIcon, Badge, Button, FileButton, Group, Progress, Stack, Switch, Text } from '@mantine/core'
import { IconFile, IconPhoto, IconX } from '@tabler/icons-react'

import {
  EMPTY_NEW_JOB_FILES,
  attachNewJobFiles,
  fileSizeLabel,
  isPdf,
  newJobFileKey,
  newJobFilesBody,
  newJobFilesProblem,
  newJobUploading,
  type NewJobFilesValue,
  type NewJobUploadStatus,
  type NewJobUploads,
} from './newJobFileUpload'
import { STAGE_ATTACHMENT_ACCEPT, STAGE_ATTACHMENT_MAX_FILES } from '../../../src/config/stageAttachment'

export { EMPTY_NEW_JOB_FILES, attachNewJobFiles, fileSizeLabel, newJobFileKey, newJobFilesBody, newJobFilesProblem, newJobUploading }
export type { NewJobFilesValue, NewJobUploadStatus, NewJobUploads }

const UPLOAD_WORDS: Record<NewJobUploadStatus, { label: string; color: string }> = {
  waiting: { label: 'Waiting', color: 'gray' },
  uploading: { label: 'Uploading', color: 'credentis' },
  attached: { label: 'Attached', color: 'success' },
  failed: { label: 'Not added', color: 'danger' },
}

/** One line and a bar for the upload as a whole: files done, bytes done. */
export function NewJobUploadProgress({ value, uploads }: { value: NewJobFilesValue; uploads: NewJobUploads }) {
  const files = value.files.filter((file) => uploads[newJobFileKey(file)])
  if (files.length === 0) return null
  const finished = files.filter((file) => ['attached', 'failed'].includes(uploads[newJobFileKey(file)]))
  const total = files.reduce((sum, file) => sum + file.size, 0)
  const sent = finished.reduce((sum, file) => sum + file.size, 0)
  const current = files.find((file) => uploads[newJobFileKey(file)] === 'uploading')
  const failed = files.filter((file) => uploads[newJobFileKey(file)] === 'failed').length
  const text =
    finished.length === files.length
      ? failed
        ? `${files.length - failed} of ${files.length} files attached, ${failed} not added`
        : `${files.length} ${files.length === 1 ? 'file' : 'files'} attached`
      : `Uploading file ${Math.min(finished.length + 1, files.length)} of ${files.length}${current ? ` · ${current.name}` : ''}`
  return (
    <Stack gap={4} aria-live="polite" data-testid="new-job-upload-progress">
      <Text size="sm">{text}</Text>
      <Progress value={total ? Math.round((sent / total) * 100) : 100} size="sm" aria-label="Uploading the files" />
      <Text size="xs" c="dimmed">
        {fileSizeLabel(sent)} of {fileSizeLabel(total)}
      </Text>
    </Stack>
  )
}

/**
 * Photos and documents for a job made by hand: the PO, a PPM schedule, a site photo. They go on
 * the "Job created" step once the job exists. Same field on the website and the phone.
 */
export function NewJobFilesField({
  value,
  onChange,
  surface,
  uploads,
}: {
  value: NewJobFilesValue
  onChange: (next: NewJobFilesValue) => void
  surface: 'portal' | 'phone'
  /** Set while the job is being made: each file shows where it is. */
  uploads?: NewJobUploads
}) {
  const phone = surface === 'phone'
  const problem = newJobFilesProblem(value)
  const hasPdf = value.files.some(isPdf)
  const locked = newJobUploading(uploads)
  const add = (chosen: File[]) => {
    const seen = new Set(value.files.map((file) => `${file.name}:${file.size}`))
    const fresh = chosen.filter((file) => !seen.has(`${file.name}:${file.size}`))
    onChange({ ...value, files: [...value.files, ...fresh] })
  }

  return (
    <Stack gap={6}>
      <Text size="sm" fw={500}>
        Photos and documents
      </Text>
      <Text size="xs" c="dimmed">
        The client&apos;s PO, a PPM schedule or a site photo. They go on the Job created step. Photos and PDFs, up to{' '}
        {STAGE_ATTACHMENT_MAX_FILES}, 8 MB each.
      </Text>
      {value.files.map((file, index) => (
        <Group key={`${file.name}-${index}`} gap="xs" wrap="nowrap" mih={phone ? 48 : undefined}>
          {isPdf(file) ? <IconFile size={phone ? 24 : 18} /> : <IconPhoto size={phone ? 24 : 18} />}
          <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
            <Text size="sm" truncate>
              {file.name}
            </Text>
            <Text size="xs" c="dimmed">
              {fileSizeLabel(file.size)}
            </Text>
          </Stack>
          {uploads?.[newJobFileKey(file)] ? (
            <Badge
              variant="light"
              size="sm"
              radius="sm"
              color={UPLOAD_WORDS[uploads[newJobFileKey(file)]].color}
              style={{ flexShrink: 0 }}
            >
              {UPLOAD_WORDS[uploads[newJobFileKey(file)]].label}
            </Badge>
          ) : (
            <ActionIcon
              variant="subtle"
              color="gray"
              size={phone ? 48 : 'md'}
              radius="xl"
              aria-label={`Remove ${file.name}`}
              disabled={locked}
              onClick={() => onChange({ ...value, files: value.files.filter((_, at) => at !== index) })}
            >
              <IconX size={phone ? 24 : 16} />
            </ActionIcon>
          )}
        </Group>
      ))}
      <FileButton onChange={add} accept={STAGE_ATTACHMENT_ACCEPT} multiple>
        {(props) => (
          <Button {...props} variant="light" radius="xl" mih={phone ? 48 : undefined} style={{ alignSelf: 'flex-start' }}>
            {value.files.length === 0 ? 'Choose photos or files' : 'Add more'}
          </Button>
        )}
      </FileButton>
      {hasPdf && (
        <Switch
          label="The PDF is the client's purchase order or work order"
          checked={value.pdfIsPo}
          onChange={(event) => onChange({ ...value, pdfIsPo: event.currentTarget.checked })}
          size={phone ? 'md' : 'sm'}
        />
      )}
      {problem && (
        <Text size="sm" c="red">
          {problem}
        </Text>
      )}
    </Stack>
  )
}
