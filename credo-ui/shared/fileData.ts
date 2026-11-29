/** Files that travel to and from the API as base64, the same way on the phone and the website. */

export interface Base64File {
  filename: string
  mediaType: string
  contentBase64: string
}

/** A picked file (photo, PDF) ready to send. */
export function readFileBase64(file: File, what = 'the file'): Promise<Base64File> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`Could not read ${what}`))
    reader.onload = () => {
      const dataUrl = String(reader.result || '')
      resolve({ filename: file.name, mediaType: file.type, contentBase64: dataUrl.split(',')[1] || '' })
    }
    reader.readAsDataURL(file)
  })
}

/** Opens (downloads) a file the API sent back. */
export function openBase64File(file: { filename: string; mediaType: string; dataBase64: string }): void {
  const raw = atob(file.dataBase64 || '')
  const bytes = new Uint8Array(raw.length)
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index)
  const url = URL.createObjectURL(new Blob([bytes], { type: file.mediaType }))
  const link = document.createElement('a')
  link.href = url
  link.download = file.filename
  link.rel = 'noopener'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
