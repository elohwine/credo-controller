import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { Readable } from 'stream'

import {
  isNewerVersion,
  MobileReleaseService,
  nextWebVersion,
  RELEASE_DISK_RESERVE_BYTES,
  releaseTokenMatches,
  roomFor,
} from '../MobileReleaseService'

function service() {
  const dir = mkdtempSync(path.join(tmpdir(), 'mobile-release-'))
  return {
    dir,
    releases: new MobileReleaseService(dir, 'https://updates.example'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

function body(bytes: Buffer): Readable {
  return Readable.from([bytes])
}

describe('Phone release files', () => {
  it('keeps only the latest web bundle and install file', async () => {
    const { releases, dir, cleanup } = service()
    try {
      const first = Buffer.from('screens-1')
      await releases.saveWeb({ version: '1.0.55', nativeVersionCode: 56, declaredBytes: first.length, source: body(first) })
      const second = Buffer.from('screens-2')
      const view = await releases.saveWeb({
        version: '1.0.56',
        nativeVersionCode: 56,
        declaredBytes: second.length,
        source: body(second),
      })
      expect(view.web).toMatchObject({
        version: '1.0.56',
        url: 'https://updates.example/api/mobile/release/web/download',
        nativeVersionCode: 56,
      })
      expect(readFileSync(path.join(dir, 'web.zip')).equals(second)).toBe(true)
      expect(view.native).toBeNull()

      const apk = Buffer.from('apk-bytes')
      const withApk = await releases.saveApk({
        versionCode: 56,
        versionName: '1.0.55',
        declaredBytes: apk.length,
        source: body(apk),
      })
      expect(withApk.native).toMatchObject({ versionCode: 56, versionName: '1.0.55', required: true })
      expect(readFileSync(path.join(dir, 'app.apk')).equals(apk)).toBe(true)
    } finally {
      cleanup()
    }
  })

  it('offers the screens bundle only to a shell that can run it', async () => {
    const { releases, cleanup } = service()
    try {
      const zip = Buffer.from('bundle')
      await releases.saveWeb({ version: '1.0.56', nativeVersionCode: 56, declaredBytes: zip.length, source: body(zip) })
      expect(releases.capgo({ version_code: '55', version_name: '1.0.55' })).toEqual({
        error: 'no_new_version_available',
        message: 'No new version available',
        kind: 'blocked',
      })
      const offer = releases.capgo({ version_code: '56', version_name: '1.0.55' })
      expect(offer).toMatchObject({ version: '1.0.56', checksum: releases.view().web?.sha256 })
      expect(releases.capgo({ version_code: '56', version_name: '1.0.56' })).toMatchObject({
        error: 'no_new_version_available',
        kind: 'up_to_date',
      })
    } finally {
      cleanup()
    }
  })

  it('refuses a file that would crowd the databases', () => {
    expect(roomFor(RELEASE_DISK_RESERVE_BYTES, 1024)).toBe(false)
    expect(roomFor(RELEASE_DISK_RESERVE_BYTES + 1024, 1024)).toBe(true)
  })

  it('compares versions and the release token without printing them', () => {
    expect(isNewerVersion('1.0.55', '1.0.54')).toBe(true)
    expect(isNewerVersion('1.0.54', '1.0.54')).toBe(false)
    expect(isNewerVersion('1.0.54', '')).toBe(true)
    expect(nextWebVersion('1.0.55', '1.0.55')).toBe('1.0.56')
    expect(nextWebVersion('1.0.54', '1.0.60')).toBe('1.0.60')
    expect(releaseTokenMatches('secret-token', 'secret-token')).toBe(true)
    expect(releaseTokenMatches('secret-token', 'other-token')).toBe(false)
    expect(releaseTokenMatches(undefined, 'secret-token')).toBe(false)
  })
})
