import { ActionIcon, Button, FileButton, Group, Stack, Switch, Text } from '@mantine/core'
import { IconFile, IconPhoto, IconX } from '@tabler/icons-react'

import {
  STAGE_ATTACHMENT_ACCEPT,
  STAGE_ATTACHMENT_MAX_BYTES,
  STAGE_ATTACHMENT_MAX_FILES,
  type StageAttachmentFile,
} from '../../../src/config/stageAttachment'
import type { OperationsApi } from './operationsApi'

/** The step files added on "New job" sit on: the first one, where the job was created. */
const CREATED_STEP = 'REQUEST_CREATED'

export interface NewJobFilesValue {
  files: File[]
  /** The PDFs are the client's purchase order or work order. */
  pdfIsPo: boolean
}

export const EMPTY_NEW_JOB_FILES: NewJobFilesValue = { files: [], pdfIsPo: true }

const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name)

/** Why the chosen files cannot be added, before the job is made. */
export function newJobFilesProblem(value: NewJobFilesValue): string | undefined {
  if (value.files.length > STAGE_ATTACHMENT_MAX_FILES) return `Add up to ${STAGE_ATTACHMENT_MAX_FILES} files`
  if (value.files.some((file) => file.size > STAGE_ATTACHMENT_MAX_BYTES)) return 'Each file must be 8 MB or smaller'
  return undefined
}

/**
 * Added to the "New job" body. With a PO chosen on the form, the details typed there win over what
 * the PO reads; a PO added later from the job sheet still fills them in as before.
 */
export function newJobFilesBody(value: NewJobFilesValue): { detailsEdited?: true } {
  return value.pdfIsPo && value.files.some(isPdf) ? { detailsEdited: true } : {}
}

/**
 * Photos and documents for a job made by hand: the PO, a PPM schedule, a site photo. They go on
 * the "Job created" step once the job exists. Same field on the website and the phone.
 */
export function NewJobFilesField({
  value,
  onChange,
  surface,
}: {
  value: NewJobFilesValue
  onChange: (next: NewJobFilesValue) => void
  surface: 'portal' | 'phone'
}) {
  const phone = surface === 'phone'
  const problem = newJobFilesProblem(value)
  const hasPdf = value.files.some(isPdf)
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
          <Text size="sm" style={{ flex: 1, minWidth: 0 }} truncate>
            {file.name}
          </Text>
          <ActionIcon
            variant="subtle"
            color="gray"
            size={phone ? 48 : 'md'}
            radius="xl"
            aria-label={`Remove ${file.name}`}
            onClick={() => onChange({ ...value, files: value.files.filter((_, at) => at !== index) })}
          >
            <IconX size={phone ? 24 : 16} />
          </ActionIcon>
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

const readFile = (file: File) =>
  new Promise<StageAttachmentFile>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve({ dataUrl: String(reader.result || ''), fileName: file.name })
    reader.onerror = () => reject(new Error(`${file.name} could not be read`))
    reader.readAsDataURL(file)
  })

/**
 * Put the files chosen on "New job" on the job just made. A PO PDF is marked as the purchase order;
 * the typed job details stay as they are. Returns how many were added and, if some failed, why.
 */
export async function attachNewJobFiles(
  api: Pick<OperationsApi, 'attachToStage'>,
  runId: string,
  value: NewJobFilesValue,
): Promise<{ added: number; error?: string }> {
  if (!runId || value.files.length === 0) return { added: 0 }
  const problem = newJobFilesProblem(value)
  if (problem) return { added: 0, error: problem }
  const po = value.pdfIsPo ? value.files.filter(isPdf) : []
  const rest = value.files.filter((file) => !po.includes(file))
  let added = 0
  const errors: string[] = []
  const groups: Array<{ files: File[]; purpose?: 'po' }> = [
    { files: po, purpose: 'po' },
    { files: rest },
  ]
  for (const group of groups) {
    if (group.files.length === 0) continue
    try {
      const result = await api.attachToStage(runId, {
        stage: CREATED_STEP,
        files: await Promise.all(group.files.map(readFile)),
        notes: 'Added when the job was made',
        ...(group.purpose ? { purpose: group.purpose } : {}),
      })
      added += result.added
    } catch (err: any) {
      errors.push(err?.message || 'The files could not be added')
    }
  }
  return { added, ...(errors.length ? { error: errors.join('. ') } : {}) }
}
