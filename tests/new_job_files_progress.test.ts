import fs from 'fs'
import path from 'path'

import {
  EMPTY_NEW_JOB_FILES,
  attachNewJobFiles,
  fileSizeLabel,
  newJobFileKey,
  newJobUploading,
  type NewJobUploadStatus,
} from '../credo-ui/shared/operations/newJobFileUpload'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

// A browser reads a file with FileReader; the test stands one in.
beforeAll(() => {
  ;(global as any).FileReader = class {
    result: string | null = null
    onload: null | (() => void) = null
    onerror: null | (() => void) = null
    readAsDataURL(file: File) {
      this.result = `data:${file.type};base64,${Buffer.from(file.name).toString('base64')}`
      setTimeout(() => this.onload?.(), 0)
    }
  }
})

const file = (name: string, bytes: number, type = 'application/pdf') =>
  new File([new Uint8Array(bytes)], name, { type, lastModified: 1 })

describe('files added when a job is made by hand', () => {
  test('sizes read like the emailed files: whole KB, never zero', () => {
    expect(fileSizeLabel(0)).toBe('1 KB')
    expect(fileSizeLabel(1)).toBe('1 KB')
    expect(fileSizeLabel(1024)).toBe('1 KB')
    expect(fileSizeLabel(1025)).toBe('2 KB')
    expect(fileSizeLabel(2_500_000)).toBe('2,442 KB')
  })

  test('each file reports waiting, uploading, attached in order, the purchase order first', async () => {
    const po = file('po.pdf', 3000)
    const photo = file('site.png', 5000, 'image/png')
    const events: Array<[string, NewJobUploadStatus]> = []
    const calls: Array<{ names: number; purpose?: string }> = []
    const api = {
      attachToStage: async (_runId: string, body: any) => {
        calls.push({ names: body.files.length, purpose: body.purpose })
        return { added: body.files.length } as any
      },
    }

    const result = await attachNewJobFiles(api, 'run-1', { files: [photo, po], pdfIsPo: true }, (key, status) =>
      events.push([key, status]),
    )

    expect(result).toEqual({ added: 2 })
    // One call per file, so each has its own progress. The PDF goes first, marked as the order.
    expect(calls).toEqual([
      { names: 1, purpose: 'po' },
      { names: 1, purpose: undefined },
    ])
    const poKey = newJobFileKey(po)
    const photoKey = newJobFileKey(photo)
    expect(events.map(([key, status]) => `${key === poKey ? 'po' : 'photo'}:${status}`)).toEqual([
      'po:waiting',
      'photo:waiting',
      'po:uploading',
      'po:attached',
      'photo:uploading',
      'photo:attached',
    ])
  })

  test('a file that fails is named and the others still go up', async () => {
    const bad = file('bad.pdf', 100)
    const good = file('good.png', 200, 'image/png')
    const final: Record<string, NewJobUploadStatus> = {}
    let n = 0
    const api = {
      attachToStage: async () => {
        n += 1
        if (n === 1) throw new Error('A file is empty. Choose it again.')
        return { added: 1 } as any
      },
    }

    const result = await attachNewJobFiles(api, 'run-1', { files: [bad, good], pdfIsPo: true }, (key, status) => {
      final[key] = status
    })

    expect(result.added).toBe(1)
    expect(result.error).toBe('bad.pdf: A file is empty. Choose it again.')
    expect(final[newJobFileKey(bad)]).toBe('failed')
    expect(final[newJobFileKey(good)]).toBe('attached')
  })

  test('nothing is sent without a job or without files; the list is locked only while files are going up', async () => {
    let sent = 0
    const api = { attachToStage: async () => ({ added: (sent += 1) }) as any }
    expect(await attachNewJobFiles(api as any, '', { files: [file('a.pdf', 10)], pdfIsPo: true })).toEqual({ added: 0 })
    expect(await attachNewJobFiles(api as any, 'run-1', EMPTY_NEW_JOB_FILES)).toEqual({ added: 0 })
    expect(sent).toBe(0)

    expect(newJobUploading(undefined)).toBe(false)
    expect(newJobUploading({ a: 'attached', b: 'failed' })).toBe(false)
    expect(newJobUploading({ a: 'attached', b: 'uploading' })).toBe(true)
    expect(newJobUploading({ a: 'waiting' })).toBe(true)
  })

  test('both apps pass the status to the same field and show the same progress', () => {
    const portal = read('credo-ui/portal/components/workflows/NewJobModal.tsx')
    const phone = read('credo-ui/mobile/pages/finance.tsx')
    expect(portal).toContain('uploads={uploads}')
    expect(portal).toContain('<NewJobUploadProgress value={jobFiles} uploads={uploads} />')
    expect(phone).toContain('uploads={fieldJobUploads}')
    expect(phone).toContain('<NewJobUploadProgress value={fieldJobFiles} uploads={fieldJobUploads} />')
    expect(portal).toContain('setUploads({})')
    expect(phone).toContain('setFieldJobUploads({})')
  })
})
