/**
 * The phone update the API hands out. One web bundle (screens and wording) and one APK
 * (the install file). Older copies are replaced. The files share the database disk, so an
 * upload that would crowd that disk is refused.
 */
import { createHash, timingSafeEqual } from 'crypto'
import { createReadStream, createWriteStream, mkdirSync, readFileSync, renameSync, rmSync, statfsSync, writeFileSync } from 'fs'
import path from 'path'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'

export const RELEASE_DISK_RESERVE_BYTES = 200 * 1024 * 1024
export const WEB_MAX_BYTES = 80 * 1024 * 1024
export const APK_MAX_BYTES = 180 * 1024 * 1024

const WEB_FILE = 'web.zip'
const APK_FILE = 'app.apk'
const META_FILE = 'release.json'

export interface StoredWebRelease {
  version: string
  sha256: string
  nativeVersionCode: number
  bytes: number
  at: string
}

export interface StoredNativeRelease {
  versionCode: number
  versionName: string
  sha256: string
  bytes: number
  at: string
}

export interface StoredRelease {
  web: StoredWebRelease | null
  native: StoredNativeRelease | null
}

export interface MobileWebReleaseView {
  version: string
  url: string
  sha256: string
  /** Lowest Android versionCode that can run this bundle. */
  nativeVersionCode: number
}

export interface MobileNativeReleaseView {
  versionCode: number
  versionName: string
  url: string
  sha256: string
  /** True when the current web bundle does not run on a shell older than this APK. */
  required: boolean
}

export interface MobileReleaseView {
  web: MobileWebReleaseView | null
  native: MobileNativeReleaseView | null
}

export interface CapgoUpdate {
  version: string
  url: string
  checksum: string
}

export interface CapgoNone {
  error: 'no_new_version_available'
  message: string
  /** `up_to_date` keeps the current screens. `blocked` means this install is too old for them. */
  kind: 'up_to_date' | 'blocked'
}

export function roomFor(freeBytes: number, incoming: number, reserve = RELEASE_DISK_RESERVE_BYTES): boolean {
  return incoming > 0 && Number.isFinite(freeBytes) && freeBytes >= incoming + reserve
}

export function releaseTokenMatches(expected: string | undefined, supplied: string | undefined): boolean {
  const want = String(expected || '')
  const got = String(supplied || '')
  if (!want || !got) return false
  const left = Buffer.from(want)
  const right = Buffer.from(got)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Numeric dotted versions. `1.0.55` is newer than `1.0.54`. A blank current is older. */
export function isNewerVersion(next: string, current: string): boolean {
  const parts = (value: string) => {
    const bits = String(value || '')
      .split('.')
      .map((bit) => (/^\d+$/.test(bit) ? Number(bit) : NaN))
    if (bits.length === 0 || bits.some((bit) => !Number.isFinite(bit))) return null
    return bits
  }
  const left = parts(next)
  const right = parts(current)
  if (!left) return false
  if (!right) return true
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const a = left[index] || 0
    const b = right[index] || 0
    if (a > b) return true
    if (a < b) return false
  }
  return false
}

/** The next web version a build should publish: strictly newer than what phones already have. */
export function nextWebVersion(published: string | null | undefined, fallback: string): string {
  const base = isNewerVersion(fallback, String(published || '')) ? fallback : String(published || fallback)
  const bits = base.split('.').map((bit) => (/^\d+$/.test(bit) ? Number(bit) : 0))
  while (bits.length < 3) bits.push(0)
  if (!isNewerVersion(fallback, String(published || ''))) bits[2] += 1
  return bits.slice(0, 3).join('.')
}

function emptyRelease(): StoredRelease {
  return { web: null, native: null }
}

export class MobileReleaseService {
  constructor(
    private readonly dir: string,
    private readonly baseUrl: string,
  ) {}

  private metaPath(): string {
    return path.join(this.dir, META_FILE)
  }

  read(): StoredRelease {
    try {
      const parsed = JSON.parse(readFileSync(this.metaPath(), 'utf8')) as StoredRelease
      return {
        web: parsed?.web?.version ? parsed.web : null,
        native: parsed?.native?.versionCode ? parsed.native : null,
      }
    } catch {
      return emptyRelease()
    }
  }

  view(): MobileReleaseView {
    const stored = this.read()
    const base = this.baseUrl.replace(/\/$/, '')
    const web = stored.web
      ? {
          version: stored.web.version,
          url: `${base}/api/mobile/release/web/download`,
          sha256: stored.web.sha256,
          nativeVersionCode: stored.web.nativeVersionCode,
        }
      : null
    const native = stored.native
      ? {
          versionCode: stored.native.versionCode,
          versionName: stored.native.versionName,
          url: `${base}/api/mobile/release/apk/download`,
          sha256: stored.native.sha256,
          required: Boolean(web && web.nativeVersionCode >= stored.native.versionCode),
        }
      : null
    return { web, native }
  }

  /** What Capgo's updater asks on open. A shell that is too old is told there is nothing to apply. */
  capgo(body: Record<string, unknown>): CapgoUpdate | CapgoNone {
    const none = (kind: CapgoNone['kind']): CapgoNone => ({
      error: 'no_new_version_available',
      message: 'No new version available',
      kind,
    })
    const web = this.view().web
    if (!web) return none('up_to_date')
    const code = Number(body.version_code)
    const name = String(body.version_name || body.version_build || '')
    if (!Number.isFinite(code) || code < web.nativeVersionCode) return none('blocked')
    if (!isNewerVersion(web.version, name)) return none('up_to_date')
    return { version: web.version, url: web.url, checksum: web.sha256 }
  }

  file(kind: 'web' | 'apk'): { path: string; sha256: string; bytes: number; type: string; name: string } | null {
    const stored = this.read()
    const entry = kind === 'web' ? stored.web : stored.native
    if (!entry) return null
    return {
      path: path.join(this.dir, kind === 'web' ? WEB_FILE : APK_FILE),
      sha256: entry.sha256,
      bytes: entry.bytes,
      type: kind === 'web' ? 'application/zip' : 'application/vnd.android.package-archive',
      name: kind === 'web' ? 'credentis-web.zip' : `credentis-${stored.native?.versionName || 'app'}.apk`,
    }
  }

  open(kind: 'web' | 'apk'): Readable | null {
    const file = this.file(kind)
    if (!file) return null
    return createReadStream(file.path)
  }

  private freeBytes(): number {
    mkdirSync(this.dir, { recursive: true })
    const stat = statfsSync(this.dir)
    return Number(stat.bavail) * Number(stat.bsize)
  }

  async saveWeb(input: {
    version: string
    nativeVersionCode: number
    declaredBytes: number
    source: Readable
  }): Promise<MobileReleaseView> {
    if (!/^\d+\.\d+\.\d+$/.test(input.version)) throw new ReleaseUploadError('The web version must look like 1.0.55', 400)
    if (!Number.isInteger(input.nativeVersionCode) || input.nativeVersionCode < 1) {
      throw new ReleaseUploadError('The web bundle needs the Android version code it can run on', 400)
    }
    const sha256 = await this.write(WEB_FILE, input.declaredBytes, WEB_MAX_BYTES, input.source)
    const stored = this.read()
    stored.web = {
      version: input.version,
      sha256,
      nativeVersionCode: input.nativeVersionCode,
      bytes: input.declaredBytes,
      at: new Date().toISOString(),
    }
    this.writeMeta(stored)
    return this.view()
  }

  async saveApk(input: {
    versionCode: number
    versionName: string
    declaredBytes: number
    source: Readable
  }): Promise<MobileReleaseView> {
    if (!Number.isInteger(input.versionCode) || input.versionCode < 1) {
      throw new ReleaseUploadError('The APK needs its version code', 400)
    }
    if (!/^\d+\.\d+\.\d+$/.test(input.versionName)) {
      throw new ReleaseUploadError('The APK version must look like 1.0.55', 400)
    }
    const sha256 = await this.write(APK_FILE, input.declaredBytes, APK_MAX_BYTES, input.source)
    const stored = this.read()
    stored.native = {
      versionCode: input.versionCode,
      versionName: input.versionName,
      sha256,
      bytes: input.declaredBytes,
      at: new Date().toISOString(),
    }
    this.writeMeta(stored)
    return this.view()
  }

  private async write(name: string, declaredBytes: number, maxBytes: number, source: Readable): Promise<string> {
    if (!Number.isFinite(declaredBytes) || declaredBytes < 1) {
      throw new ReleaseUploadError('Say how large the file is', 411)
    }
    if (declaredBytes > maxBytes) throw new ReleaseUploadError('That file is too large to publish', 413)
    mkdirSync(this.dir, { recursive: true })
    let free = 0
    try {
      free = this.freeBytes()
    } catch {
      throw new ReleaseUploadError('The server could not check its free space, so the update was not stored', 507)
    }
    if (!roomFor(free, declaredBytes)) {
      throw new ReleaseUploadError(
        'Not enough room on the server to store this update. The databases need the remaining space.',
        507,
      )
    }
    const part = path.join(this.dir, `${name}.part`)
    const dest = path.join(this.dir, name)
    const hash = createHash('sha256')
    let seen = 0
    try {
      await pipeline(
        source,
        async function* count(chunks) {
          for await (const chunk of chunks) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            seen += buffer.length
            if (seen > declaredBytes) throw new ReleaseUploadError('The file is larger than it said', 400)
            hash.update(buffer)
            yield buffer
          }
        },
        createWriteStream(part),
      )
    } catch (error) {
      rmSync(part, { force: true })
      if (error instanceof ReleaseUploadError) throw error
      throw new ReleaseUploadError('The file did not finish uploading', 400)
    }
    if (seen !== declaredBytes) {
      rmSync(part, { force: true })
      throw new ReleaseUploadError('The file arrived shorter than it said', 400)
    }
    renameSync(part, dest)
    return hash.digest('hex')
  }

  private writeMeta(stored: StoredRelease): void {
    mkdirSync(this.dir, { recursive: true })
    writeFileSync(this.metaPath(), JSON.stringify(stored), 'utf8')
    for (const name of [WEB_FILE, APK_FILE]) {
      const present = name === WEB_FILE ? stored.web : stored.native
      if (!present) rmSync(path.join(this.dir, name), { force: true })
    }
  }
}

export class ReleaseUploadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export const mobileReleaseService = new MobileReleaseService(
  path.join(process.env.CONFIG_DATA_DIR || path.resolve(process.cwd(), 'data'), 'mobile-releases'),
  (process.env.PUBLIC_BASE_URL || 'https://ldk-ifacilities-api.onrender.com').replace(/\/$/, ''),
)
