import { useEffect, useState } from 'react'
import { Badge, Button, Group, Image, Paper, Stack, Text } from '@mantine/core'
import { IconFileText, IconPhoto } from '@tabler/icons-react'

import { fetchFileForOpen, openDataUrlFile, reserveFileTab, showFileInTab } from '../fileData'
import { PdfThumb, type PdfSource } from '../FileViewer'
import { fileFromDataUrl, isPdf } from '../pdfPages'
import { stageAttachmentsOf } from '../../../src/config/stageAttachment'
import { openIntakeFile } from './openIntakeFile'
import { JOB_DOCUMENT_KIND_WORDS, emailJobDocumentKind, officeDocumentKind, type JobDocumentKind } from './jobDocumentKinds'
import type { OperationsApi } from './operationsApi'

export interface EmailJobFile {
  id: string
  filename?: string
  mediaType?: string
  sizeBytes?: number
  /** The code already read from this purchase order PDF. */
  qrText?: string
}

/** Pictures a browser can show. A HEIC or TIFF photo is a file under Documents, where it can be opened. */
const VIEWABLE_PHOTO = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp'])

/** The small tonal tag on a document row. The word always shows; colour is never the only signal. */
export function JobDocumentKindBadge({ kind }: { kind: JobDocumentKind }) {
  const words = JOB_DOCUMENT_KIND_WORDS[kind]
  return (
    <Badge variant="light" color={words.color} size="sm" radius="sm" title={words.hint} style={{ flexShrink: 0 }}>
      {words.label}
    </Badge>
  )
}

/** A file added on the job (the purchase order, the client invoice, anything else), under Documents. */
export function OfficeAddedDocuments({
  files,
  surface,
  notify,
}: {
  files: Array<{ key: string; label: string; href: string; purpose?: string }>
  surface: 'portal' | 'phone'
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
}) {
  if (files.length === 0) return null
  const phone = surface === 'phone'
  return (
    <Stack gap="xs">
      <Text size="sm" fw={600}>
        Added to this job
      </Text>
      {files.map((file) => {
        const pdf = fileFromDataUrl(file.href)
        return (
          <Group key={file.key} justify="space-between" wrap="nowrap">
            <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
              {pdf && isPdf(pdf.mediaType, file.label) ? (
                <PdfThumb
                  source={{ key: file.key, label: file.label, load: async () => ({ filename: file.label, ...pdf }) }}
                  surface={surface}
                  width={56}
                  notify={notify}
                />
              ) : (
                <IconFileText size={phone ? 24 : 18} />
              )}
              <Stack gap={2} style={{ minWidth: 0 }}>
                <Text size="sm" truncate>
                  {file.label}
                </Text>
                <Group gap={0}>
                  <JobDocumentKindBadge kind={officeDocumentKind(file.purpose)} />
                </Group>
              </Stack>
            </Group>
            <Button
              size="sm"
              variant="light"
              radius="xl"
              mih={phone ? 48 : undefined}
              style={{ flexShrink: 0 }}
              onClick={() => openDataUrlFile(file.href, file.label)}
            >
              Open
            </Button>
          </Group>
        )
      })}
    </Stack>
  )
}

/** Photos that came with the email, separate from the PO and other documents. */
export function emailJobPhotos(files: EmailJobFile[]): EmailJobFile[] {
  return files.filter((file) => VIEWABLE_PHOTO.has(String(file.mediaType || '').toLowerCase()) && file.id)
}

/** The PO and other files that came with the email. Photos are shown with the photos. */
export function emailJobDocuments(files: EmailJobFile[]): EmailJobFile[] {
  return files.filter((file) => file.id && !VIEWABLE_PHOTO.has(String(file.mediaType || '').toLowerCase()))
}

/**
 * The job's purchase order PDFs, for the code printed on them: the one the office added first,
 * then the PDFs that came with the email.
 */
export function jobPoSources(
  state: unknown,
  files: EmailJobFile[],
  intakeId: string | undefined,
  api: Pick<OperationsApi, 'intakeAttachment'> | null | undefined,
): PdfSource[] {
  const added: PdfSource[] = stageAttachmentsOf(state)
    .filter((file) => file.purpose === 'po' && isPdf(file.mimeType, file.fileName))
    .map((file) => ({
      key: `added:${file.id}`,
      label: file.fileName || 'Purchase order',
      ...(file.qrText ? { qrText: file.qrText } : {}),
      load: async () => {
        const got = fileFromDataUrl(file.fileUri)
        if (!got) throw new Error('The purchase order is not available right now.')
        return { filename: file.fileName || 'Purchase order.pdf', ...got }
      },
    }))
  const emailed: PdfSource[] =
    intakeId && api
      ? emailJobDocuments(files)
          .filter((file) => isPdf(file.mediaType, file.filename))
          .map((file) => ({
            key: `intake:${intakeId}:${file.id}`,
            label: file.filename || 'Document from the email',
            ...(file.qrText ? { qrText: file.qrText } : {}),
            load: () => api.intakeAttachment(intakeId, file.id),
          }))
      : []
  return [...added, ...emailed]
}

/**
 * Files that arrived with an email. Photos are shown as pictures. A PDF shows its first page and opens in the app.
 * The bytes stay with the job or the purchase and are fetched when someone opens the file.
 */
export function EmailJobFiles({
  files,
  intakeId,
  requestId,
  api,
  notify,
  show,
  surface = 'portal',
  attendanceFileId,
}: {
  files: EmailJobFile[]
  /** A job's email files live on the job intake. */
  intakeId?: string
  /** A purchase's email files, such as a supplier invoice, live on the request. */
  requestId?: string
  api: (Pick<OperationsApi, 'intakeAttachment'> & Partial<Pick<OperationsApi, 'requestFile'>>) | null
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
  show: 'photos' | 'documents'
  surface?: 'portal' | 'phone'
  /** The saved file the store's attendance report is, when the job recorded one. */
  attendanceFileId?: string
}) {
  const shown = show === 'photos' ? emailJobPhotos(files) : emailJobDocuments(files)
  const [pictures, setPictures] = useState<Record<string, string>>({})
  const [opening, setOpening] = useState<string | null>(null)
  const owner = requestId || intakeId

  const load = (fileId: string) => {
    if (!api) return Promise.reject(new Error('The document is not available right now.'))
    if (requestId) {
      if (!api.requestFile) return Promise.reject(new Error('The document is not available right now.'))
      return api.requestFile(requestId, fileId)
    }
    return api.intakeAttachment(intakeId || '', fileId)
  }

  useEffect(() => {
    if (show !== 'photos' || !api || !owner) return
    let live = true
    for (const file of shown) {
      void load(file.id)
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
    // The file ids are the stable key. Reloading the same record does not fetch twice per id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, owner, show, shown.map((file) => file.id).join('|')])

  if (!owner || shown.length === 0) return null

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
            {isPdf(file.mediaType, file.filename) && api && (requestId ? api.requestFile : intakeId) ? (
              <PdfThumb
                source={{
                  key: requestId ? `request:${requestId}:${file.id}` : `intake:${intakeId}:${file.id}`,
                  label: 'Preview',
                  load: () => load(file.id),
                }}
                surface={surface}
                width={56}
                notify={notify}
              />
            ) : (
              <IconFileText size={18} />
            )}
            <Stack gap={2} style={{ minWidth: 0 }}>
              <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                {file.filename || 'Document from the email'}
              </Text>
              <Group gap={0}>
                <JobDocumentKindBadge kind={emailJobDocumentKind(file, attendanceFileId)} />
              </Group>
            </Stack>
          </Group>
          <Button
            size="sm"
            variant="light"
            radius="xl"
            mih={48}
            loading={opening === file.id}
            onClick={() => {
              if (!api || (requestId ? !api.requestFile : !intakeId)) {
                notify('The document is not available right now.', 'error')
                return
              }
              setOpening(file.id)
              const open = requestId
                ? (async () => {
                    const tab = reserveFileTab()
                    try {
                      showFileInTab(tab, await fetchFileForOpen(api.requestFile!(requestId, file.id)))
                    } catch (error: any) {
                      try {
                        tab?.close()
                      } catch {
                        /* a blocked tab cannot be closed */
                      }
                      notify(error?.message || 'The file could not be opened. Try again.', 'error')
                    }
                  })()
                : openIntakeFile(api, { intakeId: intakeId || '', attachmentId: file.id }, notify)
              void open.finally(() => setOpening(null))
            }}
          >
            Open
          </Button>
        </Group>
      ))}
    </Stack>
  )
}
