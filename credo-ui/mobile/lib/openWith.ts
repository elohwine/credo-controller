import { registerPlugin } from '@capacitor/core'

import { setNativeFileOpener, type ShownFile } from '../../shared/fileData'

interface OpenWithPlugin {
  open(file: ShownFile): Promise<void>
}

const OpenWith = registerPlugin<OpenWithPlugin>('OpenWith')

/** Android's app chooser. If that is missing, the share sheet. */
export async function openWithAnotherApp(file: ShownFile): Promise<void> {
  try {
    await OpenWith.open(file)
  } catch (error) {
    if (error && typeof error === 'object' && /cancel/i.test(String((error as { message?: string }).message || ''))) return
    const { Filesystem, Directory } = await import('@capacitor/filesystem')
    const { Share } = await import('@capacitor/share')
    const name = file.filename.replace(/[^A-Za-z0-9._-]/g, '_').slice(-80) || 'file'
    const written = await Filesystem.writeFile({
      path: `open/${name}`,
      data: file.dataBase64,
      directory: Directory.Cache,
      recursive: true,
    })
    await Share.share({ title: file.filename, files: [written.uri], dialogTitle: 'Open with another app' })
  }
}

export function registerNativeFileOpener(): () => void {
  return setNativeFileOpener(openWithAnotherApp)
}
