/**
 * The QR code printed on a purchase order is read once when the PDF is added and saved with the
 * file as `qrText`. The test builds its own PDF (a page with the code as a picture), so it needs no
 * file on the machine. The saved text stays on the job list when a large file body is left out.
 */
import { deflateSync } from 'zlib'

import { stageAttachmentsOf, STAGE_ATTACHMENT_LIST_INLINE_MAX, withoutLargeStageFiles } from '../src/config/stageAttachment'
import { isPdfFile, readPdfQr } from '../src/services/integrations/poQrReader'

import qrcode from 'qrcode-generator'

const SCALE = 6
const QUIET = 4

/** A one-page PDF whose only content is the code, as a grey picture. */
function pdfWithQr(text: string | null): Buffer {
  let side = 120
  let pixels = Buffer.alloc(side * side, 255)
  if (text !== null) {
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    const modules = qr.getModuleCount()
    side = (modules + QUIET * 2) * SCALE
    pixels = Buffer.alloc(side * side, 255)
    for (let y = 0; y < side; y += 1) {
      for (let x = 0; x < side; x += 1) {
        const row = Math.floor(y / SCALE) - QUIET
        const col = Math.floor(x / SCALE) - QUIET
        if (row >= 0 && col >= 0 && row < modules && col < modules && qr.isDark(row, col)) pixels[y * side + x] = 0
      }
    }
  }
  const image = deflateSync(pixels)
  const content = Buffer.from(`q 300 0 0 300 50 400 cm /Im0 Do Q`)
  const parts: Buffer[] = []
  const offsets: number[] = []
  let length = 0
  const push = (chunk: Buffer | string) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'latin1')
    parts.push(buf)
    length += buf.length
  }
  const object = (n: number, body: Buffer | string) => {
    offsets[n] = length
    push(`${n} 0 obj\n`)
    push(body)
    push('\nendobj\n')
  }
  push('%PDF-1.4\n')
  object(1, '<< /Type /Catalog /Pages 2 0 R >>')
  object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  object(
    3,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 800] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>',
  )
  object(4, Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`), content, Buffer.from('\nendstream')]))
  object(
    5,
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${image.length} >>\nstream\n`,
      ),
      image,
      Buffer.from('\nendstream'),
    ]),
  )
  const xref = length
  push(`xref\n0 6\n0000000000 65535 f \n`)
  for (let n = 1; n <= 5; n += 1) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`)
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  return Buffer.concat(parts)
}

describe('purchase order QR code', () => {
  const address = 'https://contractor.example.com/attendance?site=LIDL-0412&po=PO-88231'

  it('reads the code printed on a generated PDF', async () => {
    expect(await readPdfQr(pdfWithQr(address))).toBe(address)
  })

  it('gives nothing for a PDF with no code', async () => {
    expect(await readPdfQr(pdfWithQr(null))).toBeUndefined()
  })

  it('knows a PDF by type, name or first bytes', () => {
    expect(isPdfFile('application/pdf')).toBe(true)
    expect(isPdfFile('application/octet-stream', 'PO-1.PDF')).toBe(true)
    expect(isPdfFile('', '', pdfWithQr(null))).toBe(true)
    expect(isPdfFile('image/png', 'a.png')).toBe(false)
  })

  it('keeps the saved code when the job list leaves a large file body out', () => {
    const state = {
      stageAttachments: [
        {
          id: 'po1',
          stage: 'BEFORE_EVIDENCE',
          kind: 'document' as const,
          fileUri: `data:application/pdf;base64,${'A'.repeat(STAGE_ATTACHMENT_LIST_INLINE_MAX + 1)}`,
          mimeType: 'application/pdf',
          sha256: 'po1',
          purpose: 'po' as const,
          qrText: address,
          qrChecked: true,
          addedBy: 'u1',
          addedAt: '2026-12-07T11:57:10.115Z',
        },
      ],
    }
    const [listed] = stageAttachmentsOf(withoutLargeStageFiles(state))
    expect(listed).toMatchObject({ fileUri: '', fileOmitted: true, qrText: address, qrChecked: true, purpose: 'po' })
  })
})
