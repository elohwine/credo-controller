/** Files that travel to and from the API as base64, the same way on the phone and the website. */

export interface Base64File {
  filename: string
  mediaType: string
  contentBase64: string
}

/** A file the API sent back, ready to show. */
export interface ShownFile {
  filename: string
  mediaType: string
  dataBase64: string
  /** Set when the file could not be fetched: the viewer says so instead of showing nothing. */
  problem?: string
}

/** A picked file (photo, PDF) ready to send. */
export function readFileBase64(file: File, what = 'the file'): Promise<Base64File> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`Could not read ${what}`))
    reader.onload = () => {
      const dataUrl = String(reader.result || '')
      resolve({ filename: file.name, mediaType: file.type, contentBase64: dataUrl.split(',')[1] || '' })
    }
    reader.readAsDataURL(file)
  })
}

/** PDFs and pictures open in the browser; anything else is saved. */
export function opensInBrowser(mediaType: string): boolean {
  return /^image\//i.test(mediaType) || mediaType === 'application/pdf'
}

function blobUrl(file: ShownFile): string {
  const raw = atob(file.dataBase64 || '')
  const bytes = new Uint8Array(raw.length)
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index)
  return URL.createObjectURL(new Blob([bytes], { type: file.mediaType || 'application/octet-stream' }))
}

/** Rejects with `message` when `work` has not settled after `ms`, so a spinner never waits forever. */
export function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/** A download that has not finished by then says so; the Open button never waits longer. */
export const FILE_FETCH_TIMEOUT_MS = 45_000
export const FILE_TOO_SLOW = 'The file took too long to arrive. Check the connection and try again.'
/** Handing a file to another app or the share sheet is near-instant; past this it has failed. */
export const OPEN_WITH_TIMEOUT_MS = 20_000
export const OPEN_WITH_TOO_SLOW = 'The other app did not open. Try again, or save a copy.'
/** The install on this phone predates the opener. Save a copy still works. */
export const UPDATE_APP_TO_OPEN = 'Update the app to open files in another app'
export const FILE_COULD_NOT_OPEN = 'The file could not be opened. Try again.'

/** Fetches a file for Open, giving up with a plain sentence when the connection stalls. */
export function fetchFileForOpen<T>(work: Promise<T>): Promise<T> {
  return withTimeout(work, FILE_FETCH_TIMEOUT_MS, FILE_TOO_SLOW)
}

let inAppViewer: ((file: ShownFile) => void) | null = null

/**
 * The app's own file viewer (`FileViewerHost`). While it is mounted, PDFs and pictures open
 * inside the app instead of a new tab or another app. Returns the function that unmounts it.
 */
export function setInAppFileViewer(viewer: (file: ShownFile) => void): () => void {
  inAppViewer = viewer
  return () => {
    if (inAppViewer === viewer) inAppViewer = null
  }
}

let nativeFileOpener: ((file: ShownFile) => Promise<void>) | null = null
let nativeFileSaver: ((file: ShownFile) => Promise<void>) | null = null

/** Inside the Android app: a browser download or a new tab would show nothing there. */
function onPhone(): boolean {
  return Boolean(nativeFileOpener || nativeFileSaver)
}

/**
 * Shows a file in the app's own viewer. False when there is none, or (on the website) the file is a
 * type a browser cannot show. On the phone every file lands in the viewer: one it cannot draw gets
 * the "cannot show here" sheet with Open with another app and Save a copy, never a silent nothing.
 */
export function showFileInApp(file: ShownFile): boolean {
  if (!inAppViewer) return false
  if (!onPhone() && !opensInBrowser(String(file.mediaType || '').toLowerCase())) return false
  inAppViewer(file)
  return true
}

/** The viewer's "cannot show" sheet for a file that never arrived, so an Open never ends in silence. */
export function showFileProblem(filename: string, problem: string): boolean {
  if (!inAppViewer) return false
  inAppViewer({ filename: filename || 'File', mediaType: 'application/octet-stream', dataBase64: '', problem })
  return true
}

/**
 * The phone app registers this so "Open with another app" can hand the file to Android. The website
 * never does, and an older install without the native opener does not either (`canOpenWithAnotherApp`
 * is then false and the viewer says to update the app).
 */
export function setNativeFileOpener(opener: (file: ShownFile) => Promise<void>): () => void {
  nativeFileOpener = opener
  return () => {
    if (nativeFileOpener === opener) nativeFileOpener = null
  }
}

/** The phone app registers this so "Save a copy" goes through the share sheet (Files, Drive, WhatsApp…). */
export function setNativeFileSaver(saver: (file: ShownFile) => Promise<void>): () => void {
  nativeFileSaver = saver
  return () => {
    if (nativeFileSaver === saver) nativeFileSaver = null
  }
}

/** True when this install can hand a file to another app. */
export function canOpenWithAnotherApp(): boolean {
  return Boolean(nativeFileOpener)
}

/** True inside the Android app (any version): Save a copy means the share sheet, not a browser download. */
export function savesThroughPhone(): boolean {
  return onPhone()
}

/**
 * Hands a file to another app on the phone. Rejects with a plain sentence when the opener is not
 * there (older install) or does not answer, so the button can say so instead of spinning.
 */
export async function openWithAnotherApp(file: ShownFile): Promise<void> {
  if (!nativeFileOpener) throw new Error(UPDATE_APP_TO_OPEN)
  await withTimeout(nativeFileOpener(file), OPEN_WITH_TIMEOUT_MS, OPEN_WITH_TOO_SLOW)
}

/**
 * Saves a file to the device, bypassing the in-app viewer. On the phone it is the share sheet, which
 * stays open as long as the person wants, so there is no timeout; the promise settles when it closes.
 */
export async function saveBase64File(file: ShownFile): Promise<void> {
  if (nativeFileSaver) {
    await nativeFileSaver(file)
    return
  }
  const url = blobUrl(file)
  const link = document.createElement('a')
  link.href = url
  link.rel = 'noopener'
  link.download = file.filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Opens a file in a new browser tab (the website's way out when the viewer cannot draw it). */
export function openInNewTab(file: ShownFile): void {
  const url = blobUrl(file)
  const link = document.createElement('a')
  link.href = url
  link.rel = 'noopener'
  link.target = '_blank'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/**
 * Opens a file the API sent back. A PDF or picture opens in the app. On the phone, every other file
 * lands in the viewer's "cannot show here" sheet, which offers another app or a saved copy. On the
 * website it opens in a new tab, or is saved.
 */
export function openBase64File(file: ShownFile): void {
  if (showFileInApp(file)) return
  if (onPhone()) {
    // No viewer mounted (a bare page): the share sheet is the only thing that shows anything.
    void (nativeFileOpener ? openWithAnotherApp(file) : saveBase64File(file)).catch(() => {
      /* nothing on screen can report it here; the viewer-mounted pages do */
    })
    return
  }
  if (opensInBrowser(file.mediaType)) {
    openInNewTab(file)
    return
  }
  void saveBase64File(file)
}

function base64FromBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('The file could not be read'))
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '')
    reader.readAsDataURL(blob)
  })
}

/** Opens a file kept as a `data:` address (a file the office added to a step). */
export function openDataUrlFile(href: string, filename = 'file'): void {
  const match = /^data:([^;,]+)?;base64,(.*)$/s.exec(String(href || ''))
  if (!match) {
    if (onPhone() && typeof window !== 'undefined') {
      // A new tab would hand the address to Google. Fetch it here; a file that does not arrive says so.
      void fetchFileForOpen(
        fetch(href).then(async (response) => {
          if (!response.ok) throw new Error(FILE_COULD_NOT_OPEN)
          const blob = await response.blob()
          return {
            filename,
            mediaType: (blob.type || 'application/octet-stream').split(';')[0].toLowerCase(),
            dataBase64: await base64FromBlob(blob),
          }
        }),
      )
        .then((file) => openBase64File(file))
        .catch((error: unknown) => {
          showFileProblem(filename, (error as Error)?.message || FILE_COULD_NOT_OPEN)
        })
      return
    }
    if (typeof window !== 'undefined') window.open(href, '_blank', 'noopener')
    return
  }
  openBase64File({ filename, mediaType: (match[1] || 'application/octet-stream').toLowerCase(), dataBase64: match[2] })
}

/**
 * A blank tab opened in the same click that starts a file fetch, so the browser does not block it.
 * None while the app's own viewer is mounted: the file is shown there instead.
 */
export function reserveFileTab(): Window | null {
  // The phone shows the file in the app, then offers another app only as a fallback.
  if (typeof window === 'undefined' || inAppViewer || onPhone()) return null
  // No `noopener`: the returned tab must stay reachable so the fetched file can be shown in it.
  return window.open('about:blank', '_blank')
}

/** Puts a fetched file into a tab reserved by `reserveFileTab`. The phone opens it in the app instead. */
export function showFileInTab(tab: Window | null, file: ShownFile): void {
  if (onPhone()) {
    try {
      tab?.close()
    } catch {
      /* a blocked tab cannot be closed */
    }
    openBase64File(file)
    return
  }
  if (!tab || tab.closed || !opensInBrowser(file.mediaType)) {
    try {
      tab?.close()
    } catch {
      /* a blocked tab cannot be closed */
    }
    openBase64File(file)
    return
  }
  const url = blobUrl(file)
  tab.location.replace(url)
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
