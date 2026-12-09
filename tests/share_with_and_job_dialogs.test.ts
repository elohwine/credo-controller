import 'reflect-metadata'

import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, test } from '@jest/globals'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

/** The text of one exported function, from its `export function` line to the closing brace at column 0. */
function fn(source: string, name: string): string {
  const start = source.indexOf(`export function ${name}`)
  expect(start).toBeGreaterThan(-1)
  return source.slice(start, source.indexOf('\n}\n', start) + 3)
}

describe('every sharing step says who receives the details and what for (2026-12-09)', () => {
  const portalHelpers = read('credo-ui/portal/components/finance/financeStages.ts')
  const phoneHelpers = read('credo-ui/mobile/lib/uxCopy.ts')

  test('the two helper copies are identical', () => {
    for (const name of ['sharePurposeLine', 'shareWithLines']) {
      expect(fn(portalHelpers, name)).toBe(fn(phoneHelpers, name))
    }
  })

  test('shareWithLines names the organisation, and falls back to words, never an id', () => {
    const text = fn(portalHelpers, 'shareWithLines')
    expect(text).toContain('You are sharing with ${who}')
    expect(text).toContain("'the organisation that asked'")
  })

  test('the purpose words cover requests and named workflow steps as well as jobs and money', () => {
    const text = fn(portalHelpers, 'sharePurposeLine')
    for (const words of [
      'Release worker payout',
      'Close this job with your staff card',
      'Approve this request',
      'Release the money',
      'Confirm this supplier bill',
      'Agree to this collection',
      'Confirm your step on this request',
      'Complete this step',
    ]) {
      expect(text).toContain(words)
    }
  })

  test('the wallet answers with the organisation name on both kinds of request', () => {
    const wallet = read('src/controllers/wallet/WalletController.ts')
    expect(wallet.match(/sharedWith/g)?.length).toBeGreaterThanOrEqual(4)
    expect(wallet).toContain('organisationNameOf(requestedOrgTenantId)')
  })

  test('the portal wallet page and the phone share screen show Who receives this, then What it is for', () => {
    const portal = read('credo-ui/portal/pages/wallet/index.tsx')
    const phone = read('credo-ui/mobile/pages/present.tsx')
    for (const screen of [portal, phone]) {
      expect(screen).toContain('data-testid="share-with"')
      expect(screen).toContain('Who receives this')
      expect(screen).toContain('What it is for')
      expect(screen).toContain('shareWithLines({')
      expect(screen.indexOf('Who receives this')).toBeLessThan(screen.indexOf('What it is for'))
    }
  })

  test('the launcher dialog names the organisation on both apps', () => {
    const portal = read('credo-ui/portal/components/workflows/JobCardDetail.tsx')
    const phone = read('credo-ui/mobile/pages/finance.tsx')
    expect(portal).toContain('You are sharing your staff card with ${who}')
    expect(phone).toContain('You are sharing your staff card with ${who}')
    expect(portal).toContain('proofCopy(proofStage, readActiveOrganization()?.name)')
    expect(phone).toContain('fieldProofCopy(fieldProofStage, getActiveOrgLabel() || undefined)')
  })
})

describe('job forms sit behind a button and open in a dialog (2026-12-09)', () => {
  test('Who does this job shows the worker and one button; the picker is in the dialog', () => {
    const source = read('credo-ui/shared/operations/JobAssignSection.tsx')
    const card = source.slice(source.indexOf('data-testid="job-assign-open"') - 400, source.indexOf('<ViewerFrame'))
    expect(card).toContain("firstAssignment ? 'Choose a worker' : 'Change worker'")
    expect(card).not.toContain('<Select')
    const dialog = source.slice(source.indexOf('<ViewerFrame'), source.indexOf('<Modal'))
    expect(dialog).toContain('<Select')
    expect(dialog).toContain('Give them the job')
    expect(dialog).toContain('Move job')
    // The dialog closes by itself after a move that worked; a failure keeps the reason on screen.
    expect(source).toMatch(/if \(!error\) setOpen\(false\)/)
  })

  test('resolving a safety issue is a button on the alert; the note is typed in a dialog, on both apps', () => {
    for (const [path, surface] of [
      ['credo-ui/portal/components/workflows/JobCardDetail.tsx', 'portal'],
      ['credo-ui/mobile/pages/finance.tsx', 'phone'],
    ]) {
      const source = read(path)
      const dialogAt = source.indexOf('title="Resolve the safety issue"')
      expect(dialogAt).toBeGreaterThan(-1)
      expect(source.slice(dialogAt, dialogAt + 300)).toContain(`surface="${surface}"`)
      // The only note field for a hold lives after the dialog opens.
      const fields = [...source.matchAll(/label=\{SAFETY_HOLD_COPY\.resolveNoteLabel\}/g)]
      expect(fields).toHaveLength(1)
      expect(fields[0].index as number).toBeGreaterThan(dialogAt)
    }
  })
})
