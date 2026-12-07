/**
 * The QR code printed on a purchase order, read once when the PDF arrives and saved with the file.
 * Store orders carry the address of the contractor attendance form there. The phone and the website
 * show the saved text; they never read the PDF for it.
 *
 * The code is a picture on the first page (a 310×308 image on Lidl's orders), so the page's
 * pictures are read, not the drawn page. A PDF with no readable code gives nothing.
 */
import jsQR from 'jsqr'

type Unpdf = {
  getDocumentProxy: (data: Uint8Array) => Promise<{ numPages: number; destroy?: () => Promise<void> }>
  extractImages: (
    data: unknown,
    pageNumber: number,
  ) => Promise<Array<{ data: Uint8Array; width: number; height: number }>>
}

/** unpdf is ESM-only; a static import would be compiled to require() and fail to load. */
const loadUnpdf = (): Promise<Unpdf> => new Function('return import("unpdf")')()

/** A code smaller than this cannot be read; a picture larger is a scanned page, read only when nothing smaller had a code. */
const MIN_SIDE = 40
const MAX_PIXELS = 4_000_000
const PAGES_LOOKED_AT = 2

function onWhite(rgba: Uint8Array): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length)
  for (let at = 0; at < rgba.length; at += 4) {
    const alpha = rgba[at + 3] / 255
    out[at] = rgba[at] * alpha + 255 * (1 - alpha)
    out[at + 1] = rgba[at + 1] * alpha + 255 * (1 - alpha)
    out[at + 2] = rgba[at + 2] * alpha + 255 * (1 - alpha)
    out[at + 3] = 255
  }
  return out
}

function decode(image: { data: Uint8Array; width: number; height: number }): string | undefined {
  const text = jsQR(onWhite(image.data), image.width, image.height, { inversionAttempts: 'attemptBoth' })?.data
  return text?.trim() || undefined
}

export function isPdfFile(mediaType: unknown, filename?: unknown, bytes?: Buffer): boolean {
  return (
    String(mediaType || '').toLowerCase() === 'application/pdf' ||
    /\.pdf$/i.test(String(filename || '')) ||
    Boolean(bytes && bytes.subarray(0, 5).toString() === '%PDF-')
  )
}

/**
 * The text of the first QR code on the PDF's first pages. Undefined when there is none or the PDF
 * cannot be read. Null when the PDF reader itself did not load, so the file can be looked at later.
 */
export async function readPdfQr(bytes: Buffer): Promise<string | undefined | null> {
  let unpdf: Unpdf
  try {
    unpdf = await loadUnpdf()
  } catch {
    return null
  }
  try {
    const { getDocumentProxy, extractImages } = unpdf
    const pdf = await getDocumentProxy(new Uint8Array(bytes))
    try {
      const pages = Math.min(pdf.numPages || 1, PAGES_LOOKED_AT)
      for (let page = 1; page <= pages; page += 1) {
        const images = (await extractImages(pdf, page)).filter(
          (image) => Math.min(image.width, image.height) >= MIN_SIDE && image.width * image.height <= MAX_PIXELS,
        )
        // The code is a small picture; the logo and a scanned page come after it.
        images.sort((a, b) => a.width * a.height - b.width * b.height)
        for (const image of images) {
          const text = decode(image)
          if (text) return text.slice(0, 2000)
        }
      }
      return undefined
    } finally {
      await pdf.destroy?.().catch(() => undefined)
    }
  } catch {
    return undefined
  }
}
