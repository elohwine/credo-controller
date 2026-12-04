/**
 * PDF pages drawn as pictures inside the app, so a PDF never leaves the phone's app or the
 * website for another viewer. Also reads the QR code printed on a purchase order.
 * Same code on the website and the phone.
 */

type PdfJs = typeof import('pdfjs-dist')

let pdfJs: Promise<PdfJs> | null = null

function loadPdfJs(): Promise<PdfJs> {
  if (!pdfJs) {
    pdfJs = (async () => {
      // Runs pdf.js on the page instead of a separate worker file, so no extra asset has to ship with the app.
      // @ts-ignore the worker entry ships without types
      await import('pdfjs-dist/build/pdf.worker.entry')
      return await import('pdfjs-dist')
    })()
    pdfJs.catch(() => {
      pdfJs = null
    })
  }
  return pdfJs
}

export function bytesFromBase64(base64: string): Uint8Array {
  const raw = atob(base64 || '')
  const bytes = new Uint8Array(raw.length)
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index)
  return bytes
}

/** A `data:` address split into its type and bytes. Returns nothing for any other address. */
export function fileFromDataUrl(href: string): { mediaType: string; dataBase64: string } | undefined {
  const match = /^data:([^;,]+)?(;[^,]*)?,(.*)$/s.exec(String(href || ''))
  if (!match) return undefined
  const mediaType = (match[1] || 'application/octet-stream').toLowerCase()
  const dataBase64 = /;base64/i.test(match[2] || '') ? match[3] : btoa(decodeURIComponent(match[3]))
  return { mediaType, dataBase64 }
}

export function isPdf(mediaType: unknown, filename?: unknown): boolean {
  return String(mediaType || '').toLowerCase() === 'application/pdf' || /\.pdf$/i.test(String(filename || ''))
}

async function openPdf(data: Uint8Array) {
  const pdfjs = await loadPdfJs()
  // pdf.js takes ownership of the buffer it is given, so it gets a copy.
  return pdfjs.getDocument({ data: data.slice(), isEvalSupported: false }).promise
}

async function drawPage(page: any, width: number): Promise<HTMLCanvasElement> {
  const base = page.getViewport({ scale: 1 })
  const viewport = page.getViewport({ scale: width / base.width })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(viewport.width)
  canvas.height = Math.ceil(viewport.height)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This file could not be shown here.')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  await page.render({ canvasContext: context, viewport }).promise
  return canvas
}

/** Every page of a PDF as a picture, up to `maxPages`. */
export async function renderPdfPages(
  data: Uint8Array,
  options: { width?: number; maxPages?: number; onPage?: (src: string, index: number, total: number) => void } = {},
): Promise<{ pages: string[]; pageCount: number }> {
  const pdf = await openPdf(data)
  try {
    const total = Math.min(pdf.numPages, options.maxPages ?? 30)
    const pages: string[] = []
    for (let number = 1; number <= total; number += 1) {
      const canvas = await drawPage(await pdf.getPage(number), options.width ?? 1200)
      const src = canvas.toDataURL('image/jpeg', 0.85)
      pages.push(src)
      options.onPage?.(src, number - 1, pdf.numPages)
    }
    return { pages, pageCount: pdf.numPages }
  } finally {
    void pdf.destroy()
  }
}

const thumbnails = new Map<string, Promise<string>>()

/** The first page as a small picture. `key` keeps one drawing per file. */
export function pdfThumbnail(key: string, load: () => Promise<Uint8Array>, width = 240): Promise<string> {
  const cacheKey = `${key}:${width}`
  let found = thumbnails.get(cacheKey)
  if (!found) {
    found = (async () => {
      const pdf = await openPdf(await load())
      try {
        return (await drawPage(await pdf.getPage(1), width)).toDataURL('image/jpeg', 0.8)
      } finally {
        void pdf.destroy()
      }
    })()
    found.catch(() => thumbnails.delete(cacheKey))
    thumbnails.set(cacheKey, found)
  }
  return found
}

async function readQr(canvas: HTMLCanvasElement, region?: { x: number; y: number; w: number; h: number }) {
  const { default: jsQR } = await import('jsqr')
  const area = region || { x: 0, y: 0, w: canvas.width, h: canvas.height }
  const context = canvas.getContext('2d')
  if (!context) return undefined
  const image = context.getImageData(area.x, area.y, area.w, area.h)
  return jsQR(image.data, image.width, image.height, { inversionAttempts: 'attemptBoth' })?.data || undefined
}

const qrCodes = new Map<string, Promise<string | undefined>>()

/**
 * The text of the QR code printed on the first page, such as the address of the contractor
 * attendance form on a store's purchase order. Nothing when the page has no readable code.
 */
export function findPdfQr(key: string, load: () => Promise<Uint8Array>): Promise<string | undefined> {
  let found = qrCodes.get(key)
  if (!found) {
    found = (async () => {
      const pdf = await openPdf(await load())
      try {
        const page = await pdf.getPage(1)
        for (const width of [1400, 2200]) {
          const canvas = await drawPage(page, width)
          const text =
            (await readQr(canvas)) ||
            // Purchase orders print the code small in a corner; a closer look at each corner finds it.
            (await readQr(canvas, { x: 0, y: 0, w: Math.floor(canvas.width / 2), h: Math.floor(canvas.height / 3) })) ||
            (await readQr(canvas, {
              x: Math.floor(canvas.width / 2),
              y: 0,
              w: Math.floor(canvas.width / 2),
              h: Math.floor(canvas.height / 3),
            }))
          if (text) return text.trim()
        }
        return undefined
      } finally {
        void pdf.destroy()
      }
    })()
    found.catch(() => qrCodes.delete(key))
    qrCodes.set(key, found)
  }
  return found
}
