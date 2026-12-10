import fs from 'fs'
import path from 'path'

import { stepConsentLabel } from '../credo-ui/shared/stepConsent'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

describe('portal staff-card step happens inside the step dialog', () => {
  const lib = read('credo-ui/portal/lib/stepProofShare.ts')
  const modal = read('credo-ui/portal/components/workflows/StageProofModal.tsx')

  it('shares with the fallback request and finishes with the request the server checked', () => {
    expect(lib).toMatch(/fallbackPresentationRequest:/)
    expect(lib).toMatch(/submission\?\.requestId/)
  })

  it('reviews, shares and finishes in the dialog when the screen passes onFinished', () => {
    expect(modal).toMatch(/const embedded = Boolean\(onFinished\)/)
    expect(modal).toMatch(/shareAndFinishStep\(/)
    expect(modal).toMatch(/matchStepCards\(/)
    expect(modal).toMatch(/<QRCode /)
    expect(modal).toMatch(/Copy link/)
  })

  it('reloads the step only after the person closes the done screen', () => {
    expect(modal).toMatch(/if \(phase === 'done'\) onFinished\?\.\(\)/)
    expect(modal).not.toMatch(/setPhase\('done'\);\s*onFinished/)
  })

  it.each([
    'credo-ui/portal/components/workflows/JobCardDetail.tsx',
    'credo-ui/portal/components/requests/RequestWorkspace.tsx',
    'credo-ui/portal/pages/finance/requisitions/[id].tsx',
  ])('%s keeps the step in the dialog', (file) => {
    const source = read(file)
    expect(source).toMatch(/onFinished=\{/)
    expect(source).toMatch(/onStartAgain=\{/)
  })

  it('passes the fallback request from the job and the request screens', () => {
    expect(read('credo-ui/portal/components/workflows/JobCardDetail.tsx')).toMatch(/fallbackRequestUrl=\{/)
    expect(read('credo-ui/portal/components/requests/RequestWorkspace.tsx')).toMatch(/fallbackRequestUrl=\{/)
  })

  it('the wallet review page uses the same share path', () => {
    const wallet = read('credo-ui/portal/pages/wallet/index.tsx')
    expect(wallet).toMatch(/from '@\/lib\/stepProofShare'/)
    expect(wallet).toMatch(/shareAndFinishStep\(/)
  })
})

describe('consent line is the same on the phone and the portal', () => {
  it('names the step', () => {
    expect(stepConsentLabel('field-signoff')).toBe('I agree to share my card to close this job')
    expect(stepConsentLabel('field-payout')).toBe('I agree to share the selected details to release payment for this job')
    expect(stepConsentLabel('workflow-step', 'approve_shipment')).toBe('I agree to share my staff card to approve shipment')
    expect(stepConsentLabel('request-staff-card', 'approved')).toBe('I agree to share my staff card to approve this request')
    expect(stepConsentLabel('requisition-release')).toBe('I agree to share the selected details to release the money')
    expect(stepConsentLabel(undefined)).toBe('I agree to share the selected details for this request')
  })

  it('both apps read the shared line', () => {
    expect(read('credo-ui/mobile/pages/present.tsx')).toMatch(/stepConsentLabel\(normalizePresentationMode\(mode\), stage\)/)
    expect(read('credo-ui/portal/lib/stepProofShare.ts')).toMatch(/stepConsentLabel\('field-signoff'\)/)
    expect(read('credo-ui/portal/components/workflows/StageProofModal.tsx')).toMatch(/stepConsentOf\(stepReview\)/)
  })
})
