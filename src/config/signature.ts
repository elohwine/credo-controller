/**
 * One check for a drawn signature, wherever someone signs: the store person on a job sheet, an
 * employee acknowledging a contract or policy. The phone and the website draw it with the shared
 * `SignaturePad`; the server checks it here before storing it.
 */

export const MAX_SIGNATURE_DATA_URL = 300_000

const PNG_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/

export interface CheckedSignature {
  signerName: string
  imageDataUrl: string
}

/** Throws the words to show the signer, or returns the trimmed name and the image. */
export function checkedSignature(body: { signerName?: unknown; imageDataUrl?: unknown }): CheckedSignature {
  const signerName = String(body.signerName ?? '')
    .trim()
    .slice(0, 160)
  if (!signerName) throw new Error('Write the name of the person signing')
  const imageDataUrl = String(body.imageDataUrl || '')
  if (!PNG_DATA_URL.test(imageDataUrl)) throw new Error('Ask them to sign in the box first')
  if (imageDataUrl.length > MAX_SIGNATURE_DATA_URL) throw new Error('The signature is too large. Clear it and sign again.')
  return { signerName, imageDataUrl }
}
