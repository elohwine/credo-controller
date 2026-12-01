/** Files that travel to and from the API as base64, the same way on the phone and the website. */

export interface Base64File {
  filename: string
  mediaType: string
  contentBase64: string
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

/**
 * Opens a file the API sent back. PDFs and pictures open in a new tab; other types are saved.
 * The tab is opened before the file is fetched, so the browser treats it as part of the click
 * and does not block it. Where a new tab is not available the file is saved instead.
 */
export function openBase64File(file: { filename: string; mediaType: string; dataBase64: string }): void {
  const raw = atob(file.dataBase64 || '')
  const bytes = new Uint8Array(raw.length)
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index)
  const url = URL.createObjectURL(new Blob([bytes], { type: file.mediaType || 'application/octet-stream' }))
  const link = document.createElement('a')
  link.href = url
  link.rel = 'noopener'
  if (opensInBrowser(file.mediaType)) link.target = '_blank'
  else link.download = file.filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** A blank tab opened in the same click that starts a file fetch, so the browser does not block it. */
export function reserveFileTab(): Window | null {
  if (typeof window === 'undefined') return null
  // No `noopener`: the returned tab must stay reachable so the fetched file can be shown in it.
  return window.open('about:blank', '_blank')
}

/** Puts a fetched file into a tab reserved by `reserveFileTab`. Saves it when no tab is available. */
export function showFileInTab(
  tab: Window | null,
  file: { filename: string; mediaType: string; dataBase64: string },
): void {
  if (!tab || tab.closed || !opensInBrowser(file.mediaType)) {
    try {
      tab?.close()
    } catch {
      /* a blocked tab cannot be closed */
    }
    openBase64File(file)
    return
  }
  const raw = atob(file.dataBase64 || '')
  const bytes = new Uint8Array(raw.length)
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index)
  const url = URL.createObjectURL(new Blob([bytes], { type: file.mediaType }))
  tab.location.replace(url)
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
