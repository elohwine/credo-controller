import { useEffect, useState } from 'react'
import { Button, Group, Image, Paper, Stack, Text } from '@mantine/core'
import { IconFileText, IconPhoto } from '@tabler/icons-react'

import { openIntakeFile } from './openIntakeFile'
import type { OperationsApi } from './operationsApi'

export interface EmailJobFile {
  id: string
  filename?: string
  mediaType?: string
  sizeBytes?: number
}

/** Pictures a browser can show. A HEIC or TIFF photo is a file under Documents, where it can be opened. */
const VIEWABLE_PHOTO = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp'])

/** Photos that came with the email, separate from the PO and other documents. */
export function emailJobPhotos(files: EmailJobFile[]): EmailJobFile[] {
  return files.filter((file) => VIEWABLE_PHOTO.has(String(file.mediaType || '').toLowerCase()) && file.id)
}

/** The PO and other files that came with the email. Photos are shown with the photos. */
export function emailJobDocuments(files: EmailJobFile[]): EmailJobFile[] {
  return files.filter((file) => file.id && !VIEWABLE_PHOTO.has(String(file.mediaType || '').toLowerCase()))
}

/**
 * Files that arrived with the job email. Photos are shown as pictures. A PO opens as a file.
 * The bytes stay with the intake and are fetched when the job is opened.
 */
export function EmailJobFiles({
  files,
  intakeId,
  api,
  notify,
  show,
}: {
  files: EmailJobFile[]
  intakeId?: string
  api: Pick<OperationsApi, 'intakeAttachment'> | null
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
  show: 'photos' | 'documents'
}) {
  const shown = show === 'photos' ? emailJobPhotos(files) : emailJobDocuments(files)
  const [pictures, setPictures] = useState<Record<string, string>>({})
  const [opening, setOpening] = useState<string | null>(null)

  useEffect(() => {
    if (show !== 'photos' || !api || !intakeId) return
    let live = true
    for (const file of shown) {
      void api
        .intakeAttachment(intakeId, file.id)
        .then((got) => {
          if (live && got?.dataBase64) {
            setPictures((current) => ({ ...current, [file.id]: `data:${got.mediaType};base64,${got.dataBase64}` }))
          }
        })
        .catch(() => {
          /* the row still offers Open */
        })
    }
    return () => {
      live = false
    }
    // The file ids are the stable key. Reloading the same job does not fetch twice per id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, intakeId, show, shown.map((file) => file.id).join('|')])

  if (!intakeId || shown.length === 0) return null

  if (show === 'photos') {
    return (
      <Stack gap="sm">
        <Text size="sm" fw={600}>
          Photos from the email
        </Text>
        {shown.map((file) => (
          <Paper key={file.id} withBorder radius="md" p="sm">
            {pictures[file.id] ? (
              <Image src={pictures[file.id]} alt={file.filename || 'Photo from the email'} radius="sm" mah={360} fit="contain" />
            ) : (
              <Group gap="xs">
                <IconPhoto size={20} />
                <Text size="sm">{file.filename || 'Photo from the email'}</Text>
              </Group>
            )}
            <Text size="xs" c="dimmed" mt={6}>
              Came with the email
            </Text>
          </Paper>
        ))}
      </Stack>
    )
  }

  return (
    <Stack gap="xs">
      <Text size="sm" fw={600}>
        Documents from the email
      </Text>
      {shown.map((file) => (
        <Group key={file.id} justify="space-between" wrap="nowrap">
          <Group gap="xs" wrap="nowrap">
            <IconFileText size={18} />
            <Text size="sm">{file.filename || 'Document from the email'}</Text>
          </Group>
          <Button
            size="sm"
            variant="light"
            radius="xl"
            mih={48}
            loading={opening === file.id}
            onClick={() => {
              if (!api) {
                notify('The document is not available right now.', 'error')
                return
              }
              setOpening(file.id)
              void openIntakeFile(api, { intakeId, attachmentId: file.id }, notify).finally(() => setOpening(null))
            }}
          >
            Open
          </Button>
        </Group>
      ))}
    </Stack>
  )
}
