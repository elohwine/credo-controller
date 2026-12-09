/**
 * Where photos, signatures and PDFs live once they leave the database.
 *
 * `FILE_STORE=firebase` keeps them in the Firebase Storage bucket of the service account
 * (`FIREBASE_ADMIN_PROJECT_ID`, `FIREBASE_ADMIN_CLIENT_EMAIL`, `FIREBASE_ADMIN_PRIVATE_KEY`,
 * `FIREBASE_STORAGE_BUCKET`, the same names as the LDK camera service). `FILE_STORE=local` keeps
 * them in a folder (development and tests). Unset: Firebase when it is configured, otherwise off,
 * and files stay inline as before. Objects sit under `FILE_STORE_PREFIX` (default `credo/`), so
 * one bucket can be shared with other apps.
 */
import axios from 'axios'
import fs from 'fs'
import path from 'path'

import { googleAccessToken, serviceAccountFrom, type GoogleServiceAccount } from '../../utils/googleServiceAccount'
import { rootLogger } from '../../utils/pinoLogger'

const logger = rootLogger.child({ module: 'FileStore' })

export interface StoredFile {
  bytes: Buffer
  contentType: string
}

interface Backend {
  name: 'firebase' | 'local'
  put(key: string, bytes: Buffer, contentType: string): Promise<void>
  get(key: string): Promise<StoredFile | null>
  remove(key: string): Promise<void>
}

const STORAGE_SCOPE = 'https://www.googleapis.com/auth/devstorage.read_write'

function firebaseAccount(): GoogleServiceAccount | null {
  return serviceAccountFrom(
    process.env.FIREBASE_ADMIN_PROJECT_ID,
    process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
    process.env.FIREBASE_ADMIN_PRIVATE_KEY,
  )
}

function firebaseBucket(): string {
  return String(process.env.FIREBASE_STORAGE_BUCKET || '')
    .trim()
    .replace(/^gs:\/\//, '')
    .replace(/\/+$/, '')
}

function firebaseBackend(account: GoogleServiceAccount, bucket: string): Backend {
  const object = (key: string) => `https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(key)}`
  const auth = async () => {
    const token = await googleAccessToken(account, STORAGE_SCOPE)
    if (!token) throw new Error('Firebase Storage did not give an access token')
    return { Authorization: `Bearer ${token}` }
  }
  return {
    name: 'firebase',
    async put(key, bytes, contentType) {
      const url = `https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?uploadType=media&ifGenerationMatch=0&name=${encodeURIComponent(key)}`
      try {
        await axios.post(url, bytes, {
          headers: { ...(await auth()), 'Content-Type': contentType },
          maxBodyLength: Infinity,
          maxContentLength: Infinity,
          timeout: 60000,
        })
      } catch (error) {
        // Keys are the hash of the bytes: an object that is already there holds the same file.
        if (axios.isAxiosError(error) && error.response?.status === 412) return
        throw error
      }
    },
    async get(key) {
      try {
        const response = await axios.get(`${object(key)}?alt=media`, {
          headers: await auth(),
          responseType: 'arraybuffer',
          maxContentLength: Infinity,
          timeout: 60000,
        })
        return {
          bytes: Buffer.from(response.data),
          contentType: String(response.headers['content-type'] || 'application/octet-stream'),
        }
      } catch (error) {
        if (axios.isAxiosError(error) && error.response?.status === 404) return null
        throw error
      }
    },
    async remove(key) {
      try {
        await axios.delete(object(key), { headers: await auth(), timeout: 30000 })
      } catch (error) {
        if (axios.isAxiosError(error) && error.response?.status === 404) return
        throw error
      }
    },
  }
}

function localBackend(root: string): Backend {
  const fileOf = (key: string) => {
    const target = path.resolve(root, key)
    if (!target.startsWith(path.resolve(root) + path.sep)) throw new Error('File key leaves the file store')
    return target
  }
  return {
    name: 'local',
    async put(key, bytes, contentType) {
      const target = fileOf(key)
      await fs.promises.mkdir(path.dirname(target), { recursive: true })
      await fs.promises.writeFile(target, bytes)
      await fs.promises.writeFile(`${target}.type`, contentType)
    },
    async get(key) {
      const target = fileOf(key)
      try {
        const bytes = await fs.promises.readFile(target)
        const contentType = await fs.promises.readFile(`${target}.type`, 'utf8').catch(() => 'application/octet-stream')
        return { bytes, contentType }
      } catch (error: any) {
        if (error?.code === 'ENOENT') return null
        throw error
      }
    },
    async remove(key) {
      const target = fileOf(key)
      await fs.promises.rm(target, { force: true })
      await fs.promises.rm(`${target}.type`, { force: true })
    },
  }
}

let chosen: Backend | null | undefined

function backend(): Backend | null {
  if (chosen !== undefined) return chosen
  const mode = String(process.env.FILE_STORE || '').trim().toLowerCase()
  const account = firebaseAccount()
  const bucket = firebaseBucket()
  const firebaseReady = Boolean(account && bucket) && process.env.FIREBASE_ENABLED !== 'false'
  if (mode === 'local') {
    const dir =
      process.env.FILE_STORE_DIR ||
      path.join(process.env.CONFIG_DATA_DIR || path.resolve(process.cwd(), 'data'), 'files')
    chosen = localBackend(dir)
  } else if (mode === 'off' || mode === 'inline') {
    chosen = null
  } else if (firebaseReady) {
    chosen = firebaseBackend(account!, bucket)
  } else {
    if (mode === 'firebase') {
      logger.warn('FILE_STORE=firebase needs FIREBASE_ADMIN_PROJECT_ID, FIREBASE_ADMIN_CLIENT_EMAIL, FIREBASE_ADMIN_PRIVATE_KEY and FIREBASE_STORAGE_BUCKET; files stay in the database')
    }
    chosen = null
  }
  return chosen
}

/** Forget the chosen store, so a test can switch `FILE_STORE`. */
export function resetFileStore(): void {
  chosen = undefined
  cache.clear()
  cacheBytes = 0
  putKeys.clear()
}

export function fileStoreName(): 'firebase' | 'local' | null {
  return backend()?.name ?? null
}

export function fileStoreEnabled(): boolean {
  return backend() !== null
}

export function fileStorePrefix(): string {
  const prefix = String(process.env.FILE_STORE_PREFIX ?? 'credo/').trim().replace(/^\/+/, '')
  return prefix && !prefix.endsWith('/') ? `${prefix}/` : prefix
}

// Recently read files, so a job opened twice does not download its photos twice.
const cache = new Map<string, StoredFile>()
let cacheBytes = 0

function cacheLimit(): number {
  return Math.max(0, Number(process.env.FILE_STORE_CACHE_MB ?? 64)) * 1024 * 1024
}

function remember(key: string, file: StoredFile): void {
  if (file.bytes.length > cacheLimit() / 4) return
  cache.delete(key)
  cache.set(key, file)
  cacheBytes += file.bytes.length
  for (const [oldKey, old] of cache) {
    if (cacheBytes <= cacheLimit()) break
    cache.delete(oldKey)
    cacheBytes -= old.bytes.length
  }
}

// Keys this process already put: a job is saved many times with the same photos.
const putKeys = new Set<string>()

/** `once`: the key names its bytes (a hash), so a key already put by this process is not sent again. */
export async function putFile(key: string, bytes: Buffer, contentType: string, options: { once?: boolean } = {}): Promise<void> {
  const store = backend()
  if (!store) throw new Error('No file store is configured')
  if (options.once && putKeys.has(key)) return
  await store.put(key, bytes, contentType)
  if (putKeys.size > 20000) putKeys.clear()
  putKeys.add(key)
  remember(key, { bytes, contentType })
}

export async function getFile(key: string): Promise<StoredFile | null> {
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  const store = backend()
  if (!store) return null
  const file = await store.get(key)
  if (file) remember(key, file)
  return file
}

export async function removeFile(key: string): Promise<void> {
  const old = cache.get(key)
  if (old) {
    cache.delete(key)
    cacheBytes -= old.bytes.length
  }
  await backend()?.remove(key)
}
