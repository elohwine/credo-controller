import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Box, Button, Center, Checkbox, CopyButton, Drawer, Group, Image, Loader, Modal, Paper, Skeleton, Stack, Text, UnstyledButton } from '@mantine/core'
import { IconExternalLink, IconFileText, IconQrcode, IconWallet } from '@tabler/icons-react'
import QRCode from 'react-qr-code'

import { fetchFileForOpen, openBase64File, openWithAnotherApp, saveBase64File, setInAppFileViewer, showFileInApp, type ShownFile } from './fileData'
import { bytesFromBase64, findPdfQr, isPdf, pdfThumbnail, renderPdfPages } from './pdfPages'
import { ATTENDANCE_NO_CODE_LINE, ATTENDANCE_TICK_LABEL, isWebAddress, type AttendanceReportView } from '../../src/config/stageAttachment'

type Surface = 'portal' | 'phone'

/**
 * Above every page sheet and dialog. Mantine mounts each sheet's layer when its page mounts, so at the
 * default level a job sheet opened after the app started covers a file opened from it.
 */
/** Above the phone job sheet (Drawer 2000) and dialogs (Modal 2200), below menus (2600) and notices (9999). */
const VIEWER_Z_INDEX = 2400
/** No page drawn after this long: say so instead of spinning. */
const FIRST_PAGE_TIMEOUT_MS = 30_000
const FILE_NOT_COMPLETE = 'This file is not a complete PDF.'
const FILE_LOCKED = 'This PDF is locked with a password.'
const FILE_NOT_SHOWN = 'This file could not be shown here.'

/** Says what actually stopped the drawing. A file that simply failed to draw is not called damaged or locked. */
function pdfDrawFailure(error: unknown): string {
  const name = String((error as { name?: string })?.name || '')
  const message = String((error as { message?: string })?.message || '')
  if (name === 'PasswordException' || /password/i.test(message)) return FILE_LOCKED
  if (name === 'InvalidPDFException' || /invalid pdf/i.test(message) || message === 'empty') return FILE_NOT_COMPLETE
  return FILE_NOT_SHOWN
}
const FILE_TOO_SLOW_TO_SHOW = 'This file is taking too long to show. Try again.'

/** A sheet on the phone, a dialog on the website. Same content on both. */
export function ViewerFrame({
  opened,
  onClose,
  title,
  surface,
  children,
}: {
  opened: boolean
  onClose: () => void
  title: string
  surface: Surface
  children: ReactNode
}) {
  if (surface === 'phone') {
    return (
      <Drawer
        opened={opened}
        onClose={onClose}
        title={title}
        position="bottom"
        size="92dvh"
        radius="lg"
        zIndex={VIEWER_Z_INDEX}
        styles={{
          content: { borderRadius: '16px 16px 0 0' },
          body: { paddingBottom: 'calc(16px + var(--app-safe-bottom, 0px))' },
        }}
      >
        <div className="sheet-handle" aria-hidden />
        {children}
      </Drawer>
    )
  }
  return (
    <Modal opened={opened} onClose={onClose} title={title} size="xl" centered zIndex={VIEWER_Z_INDEX}>
      {children}
    </Modal>
  )
}

function PdfPagesView({ file, width }: { file: ShownFile; width: number }) {
  const [pages, setPages] = useState<string[]>([])
  const [total, setTotal] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    let drawn = 0
    setPages([])
    setError(null)
    setDone(false)
    const watchdog = setTimeout(() => {
      if (live && drawn === 0) setError(FILE_TOO_SLOW_TO_SHOW)
    }, FIRST_PAGE_TIMEOUT_MS)
    const work = (async () => {
      const bytes = bytesFromBase64(file.dataBase64)
      if (bytes.length === 0) throw new Error('empty')
      return renderPdfPages(bytes, {
        width,
        onPage: (src, _index, count) => {
          if (!live) return
          drawn += 1
          if (drawn === 1) setError(null)
          setTotal(count)
          setPages((current) => [...current, src])
        },
      })
    })()
    work
      .then(() => live && setDone(true))
      .catch((error: unknown) => live && setError(pdfDrawFailure(error)))
      .finally(() => clearTimeout(watchdog))
    return () => {
      live = false
      clearTimeout(watchdog)
    }
  }, [file, attempt, width])

  if (error && pages.length === 0) {
    return (
      <Stack gap="sm">
        <Text size="sm" c="red">
          {error}
        </Text>
        <Group>
          <Button variant="light" radius="xl" mih={48} onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </Button>
        </Group>
      </Stack>
    )
  }
  return (
    <Stack gap="sm">
      {pages.map((src, index) => (
        <Stack key={index} gap={4}>
          <Image src={src} alt={`Page ${index + 1}`} radius="sm" style={{ border: '1px solid var(--mantine-color-default-border)' }} />
          <Text size="xs" c="dimmed" ta="center">
            Page {index + 1} of {total}
          </Text>
        </Stack>
      ))}
      {error && (
        <Text size="sm" c="red" ta="center">
          The rest of this file could not be shown here.
        </Text>
      )}
      {!done && !error && (
        <Center py="md">
          <Group gap="xs">
            <Loader size="sm" />
            <Text size="sm" c="dimmed">
              Opening the file…
            </Text>
          </Group>
        </Center>
      )}
      {done && total > pages.length && (
        <Text size="xs" c="dimmed" ta="center">
          The first {pages.length} pages are shown.
        </Text>
      )}
    </Stack>
  )
}

/**
 * Shows PDFs and pictures inside the app. Mount once per app; every "Open" on a file then lands
 * here instead of a new tab or another app.
 */
export function FileViewerHost({ surface }: { surface: Surface }) {
  const [file, setFile] = useState<ShownFile | null>(null)
  const [openingWith, setOpeningWith] = useState(false)
  const [openNote, setOpenNote] = useState<string | null>(null)
  useEffect(() => setInAppFileViewer(setFile), [])
  const pdf = file ? isPdf(file.mediaType, file.filename) && !file.problem : false
  const picture = Boolean(file && !file.problem && !pdf && /^image\//i.test(file.mediaType) && file.dataBase64)
  const cannotShow = Boolean(file && !pdf && !picture)
  return (
    <ViewerFrame
      opened={Boolean(file)}
      onClose={() => {
        setFile(null)
        setOpenNote(null)
      }}
      title={file?.filename || 'File'}
      surface={surface}
    >
      {file && (
        <Stack gap="sm">
          {pdf ? (
            <PdfPagesView file={file} width={surface === 'phone' ? 800 : 1200} />
          ) : picture ? (
            <Image src={`data:${file.mediaType};base64,${file.dataBase64}`} alt={file.filename} radius="sm" fit="contain" />
          ) : (
            <Text size="sm">
              {file.problem ||
                (surface === 'phone' ? 'This phone cannot show the file here.' : 'This file cannot be shown here.')}
            </Text>
          )}
          {openNote && (
            <Text size="sm" c="red">
              {openNote}
            </Text>
          )}
          {surface === 'portal' && (
            <Group justify="flex-end">
              <Button variant="default" radius="xl" onClick={() => void saveBase64File(file)}>
                Save a copy
              </Button>
            </Group>
          )}
          {surface === 'phone' && (
            <Stack gap="xs">
              <Button
                variant="light"
                radius="xl"
                mih={48}
                loading={openingWith}
                onClick={() => {
                  setOpeningWith(true)
                  setOpenNote(null)
                  void openWithAnotherApp(file)
                    .catch((error: unknown) => setOpenNote((error as Error)?.message || 'The file could not be opened. Try again.'))
                    .finally(() => setOpeningWith(false))
                }}
              >
                Open with another app
              </Button>
              <Button
                variant="default"
                radius="xl"
                mih={48}
                onClick={() => {
                  setOpenNote(null)
                  void saveBase64File(file).catch((error: unknown) =>
                    setOpenNote((error as Error)?.message || 'The file could not be saved. Try again.'),
                  )
                }}
              >
                Save a copy
              </Button>
              {cannotShow && (
                <Text size="xs" c="dimmed">
                  Open with another app, or save a copy.
                </Text>
              )}
            </Stack>
          )}
        </Stack>
      )}
    </ViewerFrame>
  )
}

/** A PDF the screen can fetch: a stable key and how to get the bytes. */
export interface PdfSource {
  key: string
  label: string
  load: () => Promise<ShownFile>
  /** The code already read from this purchase order. Shown as the image, without reading the PDF again. */
  qrText?: string
}

const loaded = new Map<string, Promise<ShownFile>>()

function loadOnce(source: PdfSource): Promise<ShownFile> {
  let found = loaded.get(source.key)
  if (!found) {
    found = source.load()
    found.catch(() => loaded.delete(source.key))
    loaded.set(source.key, found)
  }
  return found
}

/** The first page of a PDF as a picture. Tap opens the whole file in the app. */
export function PdfThumb({
  source,
  surface,
  width = 96,
  notify,
}: {
  source: PdfSource
  surface: Surface
  width?: number
  notify?: (message: string, tone: 'success' | 'error' | 'info') => void
}) {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [opening, setOpening] = useState(false)
  const height = Math.round(width * 1.41)

  useEffect(() => {
    let live = true
    pdfThumbnail(source.key, async () => bytesFromBase64((await loadOnce(source)).dataBase64), width * 2)
      .then((got) => live && setSrc(got))
      .catch(() => live && setFailed(true))
    return () => {
      live = false
    }
    // The key names the file; a new load function for the same file does not draw it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.key, width])

  const open = async () => {
    setOpening(true)
    try {
      const file = await fetchFileForOpen(loadOnce(source))
      if (!showFileInApp(file)) openBase64File(file)
    } catch (error: any) {
      notify?.(error?.message || 'The file could not be opened. Try again.', 'error')
    } finally {
      setOpening(false)
    }
  }

  return (
    <UnstyledButton onClick={() => void open()} aria-label={`Open ${source.label}`} disabled={opening}>
      <Stack gap={4} align="center" w={width}>
        <Paper
          withBorder
          radius="sm"
          w={width}
          h={height}
          style={{ overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
        >
          {src ? (
            <Image src={src} alt={source.label} w={width} h={height} fit="cover" />
          ) : failed ? (
            <IconFileText size={surface === 'phone' ? 24 : 20} />
          ) : (
            <Skeleton w={width} h={height} />
          )}
        </Paper>
        <Text size="xs" c="dimmed" ta="center" lineClamp={2}>
          {opening ? 'Opening…' : source.label}
        </Text>
      </Stack>
    </UnstyledButton>
  )
}

/** A web page shown inside the app, with a way out to the browser if the page refuses to show here. */
function PageSheet({ url, opened, onClose, surface }: { url: string; opened: boolean; onClose: () => void; surface: Surface }) {
  return (
    <ViewerFrame opened={opened} onClose={onClose} title="Contractor attendance report" surface={surface}>
      <Stack gap="sm">
        {opened && (
          <Box
            component="iframe"
            src={url}
            title="Contractor attendance report"
            style={{ width: '100%', height: surface === 'phone' ? '62dvh' : '70vh', border: 0, borderRadius: 8 }}
          />
        )}
        <Text size="xs" c="dimmed">
          If the form does not show here, open it in the browser, then come back to this job.
        </Text>
        <Group grow>
          <CopyButton value={url}>
            {({ copied, copy }) => (
              <Button variant="default" radius="xl" mih={surface === 'phone' ? 48 : undefined} onClick={copy}>
                {copied ? 'Link copied' : 'Copy link'}
              </Button>
            )}
          </CopyButton>
          <Button
            variant="light"
            radius="xl"
            mih={surface === 'phone' ? 48 : undefined}
            leftSection={<IconExternalLink size={surface === 'phone' ? 24 : 18} />}
            onClick={() => window.open(url, '_blank', 'noopener')}
          >
            Open in the browser
          </Button>
        </Group>
      </Stack>
    </ViewerFrame>
  )
}

/** The purchase order's code as an image, large enough to scan from another device's screen. */
function PoQrImage({ text, surface, size }: { text: string; surface: Surface; size?: number }) {
  return (
    <Box p="sm" bg="white" style={{ borderRadius: 8, lineHeight: 0 }}>
      <QRCode value={text} size={size ?? (surface === 'phone' ? 220 : 200)} />
    </Box>
  )
}

/**
 * The QR code and the purchase order it was read from, side by side, each with its name under it, so it is
 * clear the code is the one printed on the PO. On a phone the code is a little smaller when the PDF sits beside it.
 */
function PoQrWithPreview({
  code,
  poSource,
  surface,
  notify,
}: {
  code: string
  poSource?: PdfSource
  surface: Surface
  notify?: (message: string, tone: 'success' | 'error' | 'info') => void
}) {
  const phone = surface === 'phone'
  return (
    <Stack gap={6} data-testid="po-qr-preview">
      <Text size="xs" c="dimmed">
        This QR code is printed on the purchase order (PO).
      </Text>
      <Group align="flex-start" gap="md" wrap="nowrap">
        <Stack gap={4} align="flex-start">
          <PoQrImage text={code} surface={surface} size={phone && poSource ? 150 : undefined} />
          <Text size="xs" fw={500}>
            QR code from the PO
          </Text>
        </Stack>
        {poSource && (
          <Stack gap={4} align="flex-start">
            <PdfThumb source={poSource} surface={surface} width={phone ? 112 : 130} notify={notify} />
            <Text size="xs" fw={500}>
              The purchase order (PDF)
            </Text>
          </Stack>
        )}
      </Group>
    </Stack>
  )
}

export type AttendanceReportStepProps = {
  report: AttendanceReportView
  surface: Surface
  /** The worker on this job, or an owner or admin ticking for them. Anyone else only sees the state. */
  canTick: boolean
  busy?: boolean
  doneByName?: string
  onTick?: (done: boolean) => void
  /** The purchase order the code is printed on, shown beside the code like a document on other steps. */
  poSource?: PdfSource
  notify?: (message: string, tone: 'success' | 'error' | 'info') => void
  /** The staff-card close button, on the step itself. Whoever may close the job gets it here. */
  closeAction?: ReactNode
  /** What this person is waiting for when they cannot close the job. */
  closeNote?: string
  /** Whoever ticking is for will close the job: the tick opens their staff card at once, as the last part of this step. */
  closeOnTick?: boolean
  /** The words on the call to action for whoever closes the job. */
  ctaLabel?: string
}

/**
 * The close step on the job's page is one call to action, not a block of controls. The code from the purchase order, the
 * order itself, the code as text to copy, the tick and the staff-card close are in a dialog (a bottom sheet on the phone)
 * that the button opens. Ticking in the dialog closes it and opens the staff card for whoever closes the job.
 */
export function AttendanceReportStep(props: AttendanceReportStepProps) {
  const { report, surface, closeAction, closeNote, closeOnTick, onTick, ctaLabel } = props
  const [open, setOpen] = useState(false)
  const phone = surface === 'phone'
  // A job with no purchase order has nothing to review: its close button stays on the step.
  if (!report.hasOrder) return <AttendanceReportBody {...props} />
  const canClose = Boolean(closeAction)
  return (
    <Paper withBorder radius="md" p="md" data-testid="close-step-cta">
      <Stack gap="sm">
        <Group gap="xs">
          <IconQrcode size={phone ? 24 : 20} />
          <Text size="sm" fw={500}>
            Contractor attendance report
          </Text>
        </Group>
        <Text size="sm" c="dimmed">
          {report.done
            ? 'The contractor attendance report is ticked as completed.'
            : canClose
              ? 'Review the report and tick it to close the job.'
              : 'The worker ticks the report, then closes the job.'}
        </Text>
        <Button
          color="teal"
          radius="xl"
          mih={phone ? 48 : undefined}
          leftSection={<IconWallet size={phone ? 24 : 16} />}
          onClick={() => setOpen(true)}
        >
          {canClose ? ctaLabel || 'Close job with your staff card' : 'Review the attendance report'}
        </Button>
        {!canClose && closeNote && (
          <Text size="sm" c="dimmed">
            {closeNote}
          </Text>
        )}
      </Stack>
      <ViewerFrame opened={open} onClose={() => setOpen(false)} title="Close the job" surface={surface}>
        <AttendanceReportBody
          {...props}
          bare
          onTick={(done) => {
            onTick?.(done)
            // Ticking is the last thing before the staff card, which opens on its own: the dialog steps aside.
            if (done && closeOnTick) setOpen(false)
          }}
          closeAction={closeAction ? <Box onClick={() => setOpen(false)}>{closeAction}</Box> : undefined}
        />
      </ViewerFrame>
    </Paper>
  )
}

/**
 * The contractor attendance report on the close step, the same on the website and the phone.
 * It shows the purchase order's code as the image (the one Photos shows), a way to open the form
 * inside the app when the code is a web address, and the worker's own tick. The worker cannot
 * close the job with their staff card until the tick is set. A code that is not a web address is
 * shown as text to copy, to be opened on another device; nobody is asked to scan on the same one.
 */
function AttendanceReportBody({
  report,
  surface,
  canTick,
  busy,
  doneByName,
  onTick,
  poSource,
  notify,
  closeAction,
  closeNote,
  closeOnTick,
  bare,
}: AttendanceReportStepProps & {
  /** Inside the dialog: no box of its own. */
  bare?: boolean
}) {
  const [pageOpen, setPageOpen] = useState(false)
  const phone = surface === 'phone'
  // The tick is what starts the staff card, so until it is ticked there is no greyed-out Close button to look at.
  const tickStartsClose = Boolean(closeOnTick) && report.tickRequired && !report.done
  const closeBlock =
    !tickStartsClose && (closeAction || closeNote) ? (
      <Stack gap={6}>
        {closeAction}
        {closeNote && (
          <Text size="sm" c="dimmed">
            {closeNote}
          </Text>
        )}
      </Stack>
    ) : null
  // A job with no purchase order has no report to tick, but it still closes here.
  if (!report.hasOrder) {
    return closeBlock ? (
      <Paper withBorder={!bare} radius="md" p={bare ? 0 : 'md'} bg={bare ? 'transparent' : undefined}>
        <Stack gap="sm">
          <Text size="sm" fw={500}>
            Close the job
          </Text>
          {closeBlock}
        </Stack>
      </Paper>
    ) : null
  }
  const heading = (
    <Group gap="xs">
      <IconQrcode size={phone ? 24 : 20} />
      <Text size="sm" fw={500}>
        Contractor attendance report
      </Text>
    </Group>
  )
  if (!report.code) {
    return (
      <Paper withBorder={!bare} radius="md" p={bare ? 0 : 'md'} bg={bare ? 'transparent' : undefined}>
        <Stack gap="xs">
          {heading}
          <Text size="sm" c="dimmed">
            {ATTENDANCE_NO_CODE_LINE}
          </Text>
          {poSource && <PdfThumb source={poSource} surface={surface} width={96} notify={notify} />}
          {closeBlock}
        </Stack>
      </Paper>
    )
  }
  const doneAt = report.done?.at ? new Date(report.done.at) : null
  const doneOn =
    doneAt && !Number.isNaN(doneAt.getTime())
      ? doneAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
      : ''
  return (
    <Paper withBorder={!bare} radius="md" p={bare ? 0 : 'md'} bg={bare ? 'transparent' : undefined}>
      <Stack gap="sm">
        {heading}
        <Text size="sm">Complete the contractor attendance report before you close the job.</Text>
        <PoQrWithPreview code={report.code} poSource={poSource} surface={surface} notify={notify} />
        {report.isWebAddress && (
          <Button variant="light" radius="xl" mih={phone ? 48 : undefined} onClick={() => setPageOpen(true)}>
            Open the form here
          </Button>
        )}
        <Stack gap={6}>
          <Text size="sm" style={{ wordBreak: 'break-all' }}>
            {report.code}
          </Text>
          <CopyButton value={report.code}>
            {({ copied, copy }) => (
              <Button variant="default" radius="xl" mih={phone ? 48 : undefined} onClick={copy}>
                {copied ? 'Copied' : 'Copy'}
              </Button>
            )}
          </CopyButton>
          {!report.isWebAddress && (
            <Text size="xs" c="dimmed">
              Open it in the other app, then come back to this job.
            </Text>
          )}
        </Stack>
        {canTick ? (
          <Checkbox
            size={phone ? 'md' : 'sm'}
            label={ATTENDANCE_TICK_LABEL}
            checked={Boolean(report.done)}
            disabled={busy}
            onChange={(event) => onTick?.(event.currentTarget.checked)}
            description={closeOnTick && !report.done ? 'Ticking opens your staff card to close the job.' : undefined}
          />
        ) : (
          <Text size="sm" c="dimmed">
            {report.done
              ? report.done.office
                ? `The office ticked that the contractor attendance report is completed${doneOn ? ` on ${doneOn}` : ''}, for the worker.`
                : `${doneByName || 'The worker'} ticked that the contractor attendance report is completed${doneOn ? ` on ${doneOn}` : ''}.`
              : 'The worker has not ticked the contractor attendance report yet.'}
          </Text>
        )}
        {closeBlock}
      </Stack>
      {report.isWebAddress && (
        <PageSheet url={report.code} opened={pageOpen} onClose={() => setPageOpen(false)} surface={surface} />
      )}
    </Paper>
  )
}

/**
 * The QR code printed on the job's purchase order, shown large enough to scan from the screen.
 * Store orders carry the contractor attendance form there. A job with no purchase order PDF shows
 * nothing; a purchase order without a readable code says so.
 */
export function PoQrCode({
  sources,
  surface,
  showThumb = true,
  notify,
}: {
  sources: PdfSource[]
  surface: Surface
  /** The office sees the order itself next to the code; the worker sees only the code. */
  showThumb?: boolean
  notify?: (message: string, tone: 'success' | 'error' | 'info') => void
}) {
  const [found, setFound] = useState<{ source: PdfSource; text: string } | null>(null)
  const [state, setState] = useState<'looking' | 'found' | 'none' | 'unreadable'>('looking')
  const [pageOpen, setPageOpen] = useState(false)
  const keys = useMemo(() => sources.map((source) => `${source.key}:${source.qrText || ''}`).join('|'), [sources])

  useEffect(() => {
    const saved = sources.find((source) => source.qrText?.trim())
    if (saved?.qrText) {
      setFound({ source: saved, text: saved.qrText.trim() })
      setState('found')
      return
    }
    let live = true
    setFound(null)
    setState('looking')
    void (async () => {
      let read = 0
      for (const source of sources.slice(0, 3)) {
        try {
          // Wait for the same download as the preview. A large purchase order can take longer than
          // the Open button is willing to wait, and giving up here left the code missing after the
          // file had arrived.
          const text = await findPdfQr(source.key, async () =>
            bytesFromBase64((await loadOnce(source)).dataBase64),
          )
          read += 1
          if (text) {
            if (live) {
              setFound({ source, text })
              setState('found')
            }
            return
          }
        } catch {
          /* a PDF that cannot be read has no code to show */
        }
      }
      if (live) setState(read > 0 ? 'none' : 'unreadable')
    })()
    return () => {
      live = false
    }
    // The keys name the files; new load functions for the same files do not read them again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys])

  if (sources.length === 0) return null
  const phone = surface === 'phone'
  const heading = (
    <Group gap="xs">
      <IconQrcode size={phone ? 24 : 20} />
      <Text size="sm" fw={500}>
        Code on the purchase order
      </Text>
    </Group>
  )
  if (!found || state !== 'found') {
    return (
      <Paper withBorder radius="md" p="md">
        <Stack gap="sm">
          {heading}
          {state === 'looking' ? (
            <Group gap="xs">
              <Loader size="sm" />
              <Text size="sm" c="dimmed">
                Looking for the code on the purchase order…
              </Text>
            </Group>
          ) : (
            <Text size="sm" c="dimmed">
              {state === 'none'
                ? 'No QR code was found on the purchase order.'
                : 'The purchase order could not be read here, so its code cannot be shown.'}
            </Text>
          )}
        </Stack>
      </Paper>
    )
  }
  const link = isWebAddress(found.text)
  return (
    <Paper withBorder radius="md" p="md">
      <Stack gap="sm">
        {heading}
        <Group align="flex-start" gap="md" wrap="wrap">
          <PoQrImage text={found.text} surface={surface} />
          {showThumb && <PdfThumb source={found.source} surface={surface} width={96} notify={notify} />}
        </Group>
        <Text size="sm">Scan this code for the contractor attendance report.</Text>
        {link && (
          <Button variant="light" radius="xl" mih={phone ? 48 : undefined} onClick={() => setPageOpen(true)}>
            Open the form here
          </Button>
        )}
      </Stack>
      {link && <PageSheet url={found.text} opened={pageOpen} onClose={() => setPageOpen(false)} surface={surface} />}
    </Paper>
  )
}
