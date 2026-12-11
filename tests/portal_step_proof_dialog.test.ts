import fs from 'fs'
import path from 'path'

import { stepConsentLabel } from '../credo-ui/shared/stepConsent'
import { isActionableJobAlertRow, jobStepHighlight } from '../credo-ui/shared/tours'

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

describe('the hint on an open job names the step that is the viewer\'s to do', () => {
  it('words each worker step, and gives nothing for a step nobody needs a hint for', () => {
    expect(jobStepHighlight({ pauseReason: 'await_acknowledgement' })?.title).toBe('Close the job')
    expect(jobStepHighlight({ pauseReason: 'await_evidence_after' })?.title).toBe('After photos')
    expect(jobStepHighlight({ pauseReason: 'await_evidence_receipt' })?.body).toMatch(/receipt/i)
    expect(jobStepHighlight({ pauseReason: 'await_assignment' })).toBeNull()
    expect(jobStepHighlight({ pauseReason: '' })).toBeNull()
  })

  it('says nothing is billed only on a practice job', () => {
    expect(jobStepHighlight({ pauseReason: 'await_arrival', practice: true })?.body).toMatch(/Nothing is billed or paid/)
    expect(jobStepHighlight({ pauseReason: 'await_arrival' })?.body).not.toMatch(/billed/)
  })

  it('both apps show it for the assigned worker only, once per step, and not right after the inbox glow', () => {
    for (const file of ['credo-ui/portal/components/workflows/JobCardDetail.tsx', 'credo-ui/mobile/pages/finance.tsx']) {
      const source = read(file)
      expect(source).toMatch(/glowOnce\(`job-step:\$\{/)
      expect(source).toMatch(/pointedAtJobJustNow\(\)/)
      expect(source).not.toMatch(/job-open:/)
    }
  })

  it('a hint is dropped when the control it points at leaves, so it does not follow the person', () => {
    expect(read('credo-ui/shared/GuidedTour.tsx')).toMatch(/missing >= 3/)
  })

  it('the inbox list item keeps its own glow on both apps', () => {
    expect(read('credo-ui/portal/components/requests/RequestWorkspace.tsx')).toMatch(/glowOnce\(`job-alert:/)
    expect(read('credo-ui/mobile/pages/inbox.tsx')).toMatch(/glowOnce\(`job-alert:/)
  })
})

describe('a refused worker step says why on the portal, as on the phone', () => {
  it('the step dialog gets the server reason, not the request status', () => {
    const detail = read('credo-ui/portal/components/workflows/JobCardDetail.tsx')
    const resume = detail.slice(detail.indexOf('const resumeWithOrgToken'), detail.indexOf('const handleRetry'))
    expect(resume).toContain('error?.response?.data?.error')
    expect(resume).toContain('throw new Error(message)')
    expect(resume).not.toMatch(/throw error\b/)
  })
})

describe('phone Home survives answers saved by older screens', () => {
  it('fills missing fields of a saved Home and drops saved answers from before the Home fields changed', () => {
    const home = read('credo-ui/mobile/pages/index.tsx')
    expect(home).toContain('({ ...EMPTY_HOME_SNAPSHOT, ...homeQuery.data })')
    expect(home).not.toMatch(/const home = homeQuery\.data \?\? EMPTY_HOME_SNAPSHOT/)
    const client = read('credo-ui/mobile/lib/queries/client.ts')
    expect(client).toContain("QUERY_CACHE_BUSTER = 'credentis-query-v2'")
  })
})

describe('client billing stays open at any stage for the office and stays hidden from workers', () => {
  it('both apps filter CLIENT_INVOICE out of the worker timeline and keep JobBillingSection office-only', () => {
    const portal = read('credo-ui/portal/components/workflows/JobCardDetail.tsx')
    const phone = read('credo-ui/mobile/pages/finance.tsx')
    expect(portal).toContain("(stage) => jobOffice || stage.key !== 'CLIENT_INVOICE'")
    expect(phone).toContain("(stage) => canNote || stage.key !== 'CLIENT_INVOICE'")
    expect(portal).toContain('<JobBillingSection')
    expect(phone).toContain('<JobBillingSection')
  })

  it('archive job (single + bulk) is wired on the API, portal and phone', () => {
    const controller = read('src/controllers/workflow/WorkflowController.ts')
    expect(controller).toContain("@Post('runs/archive')")
    const board = read('credo-ui/portal/components/workflows/JobCardsBoard.tsx')
    expect(board).toContain('Archive selected')
    expect(board).toContain('Restore selected')
    const detail = read('credo-ui/portal/components/workflows/JobCardDetail.tsx')
    expect(detail).toContain('Archive job')
    const phone = read('credo-ui/mobile/pages/finance.tsx')
    expect(phone).toContain('Archive selected')
    expect(phone).toContain('Archive job')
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

describe('on-site check before photos are never repeated after job starts', () => {
  it('portal WorkerJobSteps clears photos and notes when pauseReason changes and after saving a step', () => {
    const steps = read('credo-ui/portal/components/workflows/WorkerJobSteps.tsx')
    expect(steps).toContain('const resetStepInputs = () =>')
    expect(steps).toContain('setPhotos([]);')
    expect(steps).toMatch(/useEffect\(\(\) => \{\s*resetStepInputs\(\);\s*\}, \[pauseReason\]\)/)
  })
})

describe('portal inbox handles workflow_update, deep-link ?item= race, and job-alert glow', () => {
  it('mapJobUpdateToRow marks updates as workflow_request, excludes notices from Needs your action, and marks seen on open', () => {
    const portal = read('credo-ui/portal/components/requests/RequestWorkspace.tsx')
    const mapper = portal.split('function mapJobUpdateToRow')[1]?.split('function isJobUpdateRow')[0] || ''
    expect(mapper).toContain("__source: 'workflow_request'")
    expect(portal).toContain('!isJobUpdateNoticeRow(row)')
    expect(portal).toContain('mode === \'inbox\' && isJobUpdateRow(selectedRequest)')
    expect(portal).toContain('/api/wallet/credentials/offers/${encodeURIComponent(offerId)}')
  })

  it('deep-link ?item= waits for initial load and clears stale links cleanly without a red Load error', () => {
    const portal = read('credo-ui/portal/components/requests/RequestWorkspace.tsx')
    expect(portal).toContain('if (!itemId || loading || !hasLoadedOnce || openedNotificationItem.current === itemId) return')
    expect(portal).toContain('setStaleItemNotice(')
    expect(portal).not.toContain("setError('This inbox item is no longer available in this account. Refresh the inbox or check your records.')")
  })

  it('job-alert tour glow only targets unread actionable job steps, never wallet card offers or read-only updates', () => {
    expect(isActionableJobAlertRow({
      title: 'Job assignment record · PO Po-Demo07',
      isNew: true,
      isRecordOffer: true,
      isActionableJobStep: false,
    })).toBe(false)
    expect(isActionableJobAlertRow({
      title: 'TEST ONLY - Internal QA · Job FR-1796888117405',
      isNew: true,
      isJobUpdate: true,
      isActionableJobStep: false,
    })).toBe(false)
    expect(isActionableJobAlertRow({
      title: 'PO Po-Demo04: Confirm arrival',
      isNew: true,
      isRecordOffer: false,
      isJobUpdate: false,
      isActionableJobStep: true,
    })).toBe(true)
    expect(isActionableJobAlertRow({
      title: 'PO Po-Demo04: Confirm arrival',
      isNew: false,
      isActionableJobStep: true,
    })).toBe(false)
  })

  it('both apps suppress job-alert glow while a detail sheet is open and dismiss active highlights on item open', () => {
    const portal = read('credo-ui/portal/components/requests/RequestWorkspace.tsx')
    const phone = read('credo-ui/mobile/pages/inbox.tsx')
    const tour = read('credo-ui/shared/GuidedTour.tsx')
    expect(tour).toContain('export function dismissHighlight()')
    expect(portal).toContain('if (!jobAlert || selectedRequest) return')
    expect(portal).toContain('dismissHighlight()')
    expect(phone).toContain('if (!jobAlertKey || selectedItem) return;')
    expect(phone).toContain('dismissHighlight();')
  })
})
