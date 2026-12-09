/**
 * Checks that the configured file store can write, read and delete one small object.
 * Prints the store name, the bucket object prefix and the timings; never a key or a token.
 *
 *   FILE_STORE=firebase npx ts-node --transpile-only scripts/file-store-check.ts
 */
import { fileStoreName, fileStorePrefix, getFile, putFile, removeFile } from '../src/services/storage/FileStore'

async function main() {
  const name = fileStoreName()
  if (!name) {
    console.log('No file store is configured (FILE_STORE off, or Firebase env missing).')
    process.exit(1)
  }
  const key = `${fileStorePrefix()}health/${Date.now()}.txt`
  const body = Buffer.from(`file store check ${new Date().toISOString()}`)
  let at = Date.now()
  await putFile(key, body, 'text/plain')
  const putMs = Date.now() - at
  at = Date.now()
  const { resetFileStore } = await import('../src/services/storage/FileStore')
  const back = await (async () => {
    // Read from the store itself, not the in-memory copy putFile kept.
    resetFileStore()
    return getFile(key)
  })()
  const getMs = Date.now() - at
  await removeFile(key)
  const same = Boolean(back?.bytes.equals(body))
  console.log(JSON.stringify({ store: name, prefix: fileStorePrefix(), wrote: true, readBack: same, putMs, getMs, removed: true }))
  process.exit(same ? 0 : 1)
}

main().catch((error) => {
  const status = error?.response?.status
  console.error(`File store check failed${status ? ` (HTTP ${status})` : ''}: ${error?.message || error}`)
  process.exit(1)
})
