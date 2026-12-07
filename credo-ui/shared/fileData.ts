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

export const FILE_FETCH_TIMEOUT_MS = 120_000
export const FILE_TOO_SLOW = 'The file took too long to arrive. Check the connection and try again.'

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

/** Shows a PDF or picture in the app's own viewer. False when there is none, or the file is another type. */
export function showFileInApp(file: ShownFile): boolean {
  if (!inAppViewer || !opensInBrowser(String(file.mediaType || '').toLowerCase())) return false
  inAppViewer(file)
  return true
}

let nativeFileOpener: ((file: ShownFile) => Promise<void>) | null = null

/** The phone app registers this so "Open with another app" can hand the file to Android. The website never does. */
export function setNativeFileOpener(opener: (file: ShownFile) => Promise<void>): () => void {
  nativeFileOpener = opener
  return () => {
    if (nativeFileOpener === opener) nativeFileOpener = null
  }
}

/** Hands a file to another app on the phone. Saves a copy when the phone opener is not there. */
export async function openWithAnotherApp(file: ShownFile): Promise<void> {
  if (!nativeFileOpener) {
    saveBase64File(file)
    return
  }
  await nativeFileOpener(file)
}

/** Saves a file to the device, bypassing the in-app viewer. */
export function saveBase64File(file: ShownFile): void {
  const url = blobUrl(file)
  const link = document.createElement('a')
  link.href = url
  link.rel = 'noopener'
  link.download = file.filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/**
 * Opens a file the API sent back. A PDF or picture opens in the app. On the phone, a file the app
 * cannot show is handed to another app. On the website it opens in a new tab, or is saved.
 */
export function openBase64File(file: ShownFile): void {
  if (showFileInApp(file)) return
  if (nativeFileOpener) {
    void openWithAnotherApp(file)
    return
  }
  const url = blobUrl(file)
  const link = document.createElement('a')
  link.href = url
  link.rel = 'noopener'
  if (opensInBrowser(file.mediaType)) link.target = '_blank'
  else link.download = file.filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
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
    if (nativeFileOpener && typeof window !== 'undefined') {
      void fetch(href)
        .then(async (response) => {
          if (!response.ok) throw new Error('The file could not be opened')
          const blob = await response.blob()
          openBase64File({
            filename,
            mediaType: (blob.type || 'application/octet-stream').split(';')[0].toLowerCase(),
            dataBase64: await base64FromBlob(blob),
          })
        })
        .catch(() => {
          /* A remote file the phone cannot read stays unopened. A new tab would hand it to Google. */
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
  if (typeof window === 'undefined' || inAppViewer || nativeFileOpener) return null
  // No `noopener`: the returned tab must stay reachable so the fetched file can be shown in it.
  return window.open('about:blank', '_blank')
}

/** Puts a fetched file into a tab reserved by `reserveFileTab`. The phone opens it in the app instead. */
export function showFileInTab(tab: Window | null, file: ShownFile): void {
  if (nativeFileOpener) {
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
