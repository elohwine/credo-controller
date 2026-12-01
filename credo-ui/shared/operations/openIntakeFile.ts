import { reserveFileTab, showFileInTab } from '../fileData'
import type { OperationsApi } from './operationsApi'

/**
 * Opens a file that came with an emailed job. The bytes stay with the job intake, so the timeline
 * fetches them when someone taps the file. Same call on the website and the phone.
 */
export async function openIntakeFile(
  api: Pick<OperationsApi, 'intakeAttachment'>,
  file: { intakeId: string; attachmentId: string },
  notify: (message: string, tone: 'success' | 'error' | 'info') => void,
): Promise<void> {
  const tab = reserveFileTab()
  try {
    showFileInTab(tab, await api.intakeAttachment(file.intakeId, file.attachmentId))
  } catch (error: any) {
    try {
      tab?.close()
    } catch {
      /* a blocked tab cannot be closed */
    }
    notify(error?.message || 'The file could not be opened. Try again.', 'error')
  }
}
