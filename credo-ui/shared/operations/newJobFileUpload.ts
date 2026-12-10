import {
  STAGE_ATTACHMENT_MAX_BYTES,
  STAGE_ATTACHMENT_MAX_FILES,
  type StageAttachmentFile,
} from '../../../src/config/stageAttachment'
import type { OperationsApi } from './operationsApi'

/** The step files added on "New job" sit on: the first one, where the job was created. */
const CREATED_STEP = 'REQUEST_CREATED'

export interface NewJobFilesValue {
  files: File[]
  /** The PDFs are the client's purchase order or work order. */
  pdfIsPo: boolean
}

export const EMPTY_NEW_JOB_FILES: NewJobFilesValue = { files: [], pdfIsPo: true }

/** Where one chosen file is while the job is being made. */
export type NewJobUploadStatus = 'waiting' | 'uploading' | 'attached' | 'failed'
export type NewJobUploads = Record<string, NewJobUploadStatus>

/** Identifies one chosen file while it uploads. The same file picked twice is one file. */
export const newJobFileKey = (file: File) => `${file.name}:${file.size}:${file.lastModified}`

/** Sizes the way emailed files show them: whole KB, never zero. */
export const fileSizeLabel = (bytes: number) => `${Math.max(1, Math.ceil(Number(bytes || 0) / 1024)).toLocaleString('en-GB')} KB`

/** True while any file is still going up, so the list cannot change under the upload. */
export const newJobUploading = (uploads?: NewJobUploads) =>
  Boolean(uploads && Object.values(uploads).some((status) => status === 'waiting' || status === 'uploading'))

export const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name)

/** Why the chosen files cannot be added, before the job is made. */
export function newJobFilesProblem(value: NewJobFilesValue): string | undefined {
  if (value.files.length > STAGE_ATTACHMENT_MAX_FILES) return `Add up to ${STAGE_ATTACHMENT_MAX_FILES} files`
  if (value.files.some((file) => file.size > STAGE_ATTACHMENT_MAX_BYTES)) return 'Each file must be 8 MB or smaller'
  return undefined
}

/**
 * Added to the "New job" body. With a PO chosen on the form, the details typed there win over what
 * the PO reads; a PO added later from the job sheet still fills them in as before.
 */
export function newJobFilesBody(value: NewJobFilesValue): { detailsEdited?: true } {
  return value.pdfIsPo && value.files.some(isPdf) ? { detailsEdited: true } : {}
}

const readFile = (file: File) =>
  new Promise<StageAttachmentFile>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve({ dataUrl: String(reader.result || ''), fileName: file.name })
    reader.onerror = () => reject(new Error(`${file.name} could not be read`))
    reader.readAsDataURL(file)
  })

/**
 * Put the files chosen on "New job" on the job just made. A PO PDF is marked as the purchase order;
 * the typed job details stay as they are. Returns how many were added and, if some failed, why.
 */
export async function attachNewJobFiles(
  api: Pick<OperationsApi, 'attachToStage'>,
  runId: string,
  value: NewJobFilesValue,
  /** Told as each file starts, finishes or fails, so the screen can show where the upload is. */
  onStatus?: (key: string, status: NewJobUploadStatus) => void,
): Promise<{ added: number; error?: string }> {
  if (!runId || value.files.length === 0) return { added: 0 }
  const problem = newJobFilesProblem(value)
  if (problem) return { added: 0, error: problem }
  const po = value.pdfIsPo ? value.files.filter(isPdf) : []
  const rest = value.files.filter((file) => !po.includes(file))
  let added = 0
  const errors: string[] = []
  // One file at a time, the purchase order first, so each file has its own status and a bad one
  // does not hold back the others.
  const queue: Array<{ file: File; purpose?: 'po' }> = [
    ...po.map((file) => ({ file, purpose: 'po' as const })),
    ...rest.map((file) => ({ file })),
  ]
  for (const { file } of queue) onStatus?.(newJobFileKey(file), 'waiting')
  for (const { file, purpose } of queue) {
    const key = newJobFileKey(file)
    onStatus?.(key, 'uploading')
    try {
      const result = await api.attachToStage(runId, {
        stage: CREATED_STEP,
        files: [await readFile(file)],
        notes: 'Added when the job was made',
        ...(purpose ? { purpose } : {}),
      })
      added += result.added
      onStatus?.(key, 'attached')
    } catch (err: any) {
      errors.push(`${file.name}: ${err?.message || 'could not be added'}`)
      onStatus?.(key, 'failed')
    }
  }
  return { added, ...(errors.length ? { error: errors.join('. ') } : {}) }
}

/** Bytes of a base64 or data URL string, without decoding it. */
export function base64Bytes(value: string): number {
  const data = value.includes(',') ? value.slice(value.indexOf(',') + 1) : value
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding)
}

/** What the screen says while photos go to the job: how many and how large. The same on the website and the phone. */
export function sendingPhotosWords(sizes: number[]): string {
  const total = sizes.reduce((sum, size) => sum + size, 0)
  return `Sending ${sizes.length} ${sizes.length === 1 ? 'photo' : 'photos'} to the job · ${fileSizeLabel(total)}. Keep this screen open.`
}
