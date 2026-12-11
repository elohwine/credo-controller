import { describe, expect, test } from '@jest/globals'
import fs from 'fs'

const mobile = 'credo-ui/mobile'

describe('Phone app install offer', () => {
  test('a newer install is offered on open, not only when the screens need it', () => {
    const lib = fs.readFileSync(`${mobile}/lib/appUpdate.ts`, 'utf8')
    const body = lib.split('export async function newerInstall')[1]?.split('export async function installsAllowed')[0]
    expect(body).toBeDefined()
    expect(body).not.toMatch(/native\??\.required/)
    expect(body).toContain('native.versionCode > build')
  })

  test('the install sheet stays mounted in the app shell', () => {
    const app = fs.readFileSync(`${mobile}/pages/_app.tsx`, 'utf8')
    expect(app).toContain("import { AppUpdateSheet } from '@/components/AppUpdateSheet'")
    expect(app).toContain('<AppUpdateSheet />')
  })
})
