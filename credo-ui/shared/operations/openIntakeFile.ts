import { fetchFileForOpen, reserveFileTab, showFileInTab } from '../fileData'
import type { OperationsApi } from './operationsApi'

/**
 * Opens a file that came with an emailed job. The bytes stay with the job intake, so the timeline
 * fetches them when someone taps the file. Same call on the website and the phone.
 */
const VIEWABLE_PHOTO = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp'])

/** A picture from an emailed job, as a data address the timeline can show. A document returns nothing. */
export async function intakeFilePreview(
  api: Pick<OperationsApi, 'intakeAttachment'>,
  file: { intakeId: string; attachmentId: string },
): Promise<string | undefined> {
  const got = await api.intakeAttachment(file.intakeId, file.attachmentId)
  const type = String(got?.mediaType || '').toLowerCase()
  if (!got?.dataBase64 || !VIEWABLE_PHOTO.has(type)) return undefined
  return `data:${type};base64,${got.dataBase64}`
}

export async function openIntakeFile(
  api: Pick<OperationsApi, 'intakeAttachment'>,
  file: { intakeId: string; attachmentId: string },
  notify: (message: string, tone: 'success' | 'error' | 'info') => void,
): Promise<void> {
  const tab = reserveFileTab()
  try {
    showFileInTab(tab, await fetchFileForOpen(api.intakeAttachment(file.intakeId, file.attachmentId)))
  } catch (error: any) {
    try {
      tab?.close()
    } catch {
      /* a blocked tab cannot be closed */
    }
    notify(error?.message || 'The file could not be opened. Try again.', 'error')
  }
}
