import { openBase64File } from '../fileData'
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
  try {
    openBase64File(await api.intakeAttachment(file.intakeId, file.attachmentId))
  } catch (error: any) {
    notify(error?.message || 'The file could not be opened. Try again.', 'error')
  }
}
