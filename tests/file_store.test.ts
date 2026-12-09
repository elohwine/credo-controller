/**
 * Photos, signatures and PDFs leave the job record for the file store (Firebase Storage in
 * production, a folder here) and the job keeps a short reference. The job list and the open job
 * load faster because they no longer parse megabytes of base64 for every read.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'

import { fileStoreEnabled, getFile, resetFileStore } from '../src/services/storage/FileStore'
import {
  hydrateStoredFiles,
  isStoredFileRef,
  offloadInlineFiles,
  parseDataUrl,
  resolveStoredFile,
  STORE_INLINE_MIN_CHARS,
} from '../src/services/storage/storedFiles'

const photoBytes = Buffer.alloc(STORE_INLINE_MIN_CHARS, 7)
const photo = `data:image/jpeg;base64,${photoBytes.toString('base64')}`
const pdf = `data:application/pdf;name=invoice.pdf;base64,${Buffer.alloc(STORE_INLINE_MIN_CHARS, 3).toString('base64')}`
const signature = 'data:image/png;base64,iVBORw0KGgo='

describe('file store', () => {
  let dir: string
  const saved = { ...process.env }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-store-'))
    process.env.FILE_STORE = 'local'
    process.env.FILE_STORE_DIR = dir
    process.env.FILE_STORE_PREFIX = 'credo-test/'
    resetFileStore()
  })

  afterEach(() => {
    process.env = { ...saved }
    resetFileStore()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('keeps a reference in place of each large file and the same key for the same bytes', async () => {
    const output = {
      evidenceBefore: { photoUri: photo, note: 'Ceiling leak' },
      evidenceAfter: { photos: [photo, signature] },
      clientInvoice: { pdf },
      signatureImage: signature,
    }
    const { value, stored } = await offloadInlineFiles(output, 'runs/t1/r1')

    expect(stored).toBe(2)
    expect(isStoredFileRef(value.evidenceBefore.photoUri)).toBe(true)
    expect(value.evidenceAfter.photos[0]).toBe(value.evidenceBefore.photoUri)
    expect(value.evidenceAfter.photos[1]).toBe(signature)
    expect(value.signatureImage).toBe(signature)
    expect(value.evidenceBefore.note).toBe('Ceiling leak')
    expect(value.clientInvoice.pdf).toMatch(/^stored:application\/pdf;name=invoice\.pdf,credo-test\/runs\/t1\/r1\/[0-9a-f]{40}\.pdf$/)
    expect(output.evidenceBefore.photoUri).toBe(photo)
  })

  it('gives back the same data URL, alone or inside the job', async () => {
    const { value } = await offloadInlineFiles({ a: { photo }, b: [pdf] }, 'runs/t1/r2')

    expect(await resolveStoredFile(value.a.photo)).toBe(photo)
    expect(await hydrateStoredFiles(value)).toEqual({ a: { photo }, b: [pdf] })
    const key = value.a.photo.slice(value.a.photo.lastIndexOf(',') + 1)
    expect((await getFile(key))?.bytes.equals(photoBytes)).toBe(true)
    expect(parseDataUrl(pdf)?.contentType).toBe('application/pdf')
  })

  it('leaves the job unchanged when no store is configured', async () => {
    process.env.FILE_STORE = 'off'
    resetFileStore()
    const output = { photo }
    const result = await offloadInlineFiles(output, 'runs/t1/r3')

    expect(fileStoreEnabled()).toBe(false)
    expect(result.value).toBe(output)
    expect(result.stored).toBe(0)
  })

  it('does not let a scope leave the store folder', async () => {
    const { value } = await offloadInlineFiles({ photo }, '../../etc/runs')
    expect(value.photo).toContain(',credo-test/etc/runs/')
    expect(fs.existsSync(path.join(dir, 'credo-test', 'etc', 'runs'))).toBe(true)
  })

  it('reports a missing file as missing, not as an error', async () => {
    expect(await resolveStoredFile('stored:image/jpeg,credo-test/runs/none.jpg')).toBeNull()
    expect(await resolveStoredFile('not a ref')).toBeNull()
  })
})
