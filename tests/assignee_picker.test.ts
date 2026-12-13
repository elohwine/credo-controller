import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from '@jest/globals'

const ROOT = process.cwd()
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

describe('Proximity assignee dropdown (2026-12-11)', () => {
  it('is the sole Who-goes-out control on New Job, reassign, intake book and failed-visit rebook', () => {
    const files = [
      'credo-ui/shared/operations/JobAssignSection.tsx',
      'credo-ui/portal/components/workflows/NewJobModal.tsx',
      'credo-ui/mobile/pages/finance.tsx',
      'credo-ui/shared/operations/IncomingJobs.tsx',
      'credo-ui/shared/operations/FailedVisitPanel.tsx',
    ]
    for (const file of files) {
      const source = read(file)
      expect(source).toContain('AssigneePicker')
    }
    const picker = read('credo-ui/shared/operations/AssigneeSuggestions.tsx')
    expect(picker).toContain('export function AssigneePicker')
    expect(picker).toContain('Who is close')
    expect(picker).toContain('suggestionSupportLine')
    expect(picker).toContain('STATUS_COLOR')
    expect(picker).toContain('assignee-picker-list')
    expect(picker).toContain('groupAssigneeRows')
    expect(picker).toContain('assignee-group-${section.key}')
    expect(picker).toContain("sections.push({ key: 'people'")
    expect(picker).not.toContain('STATUS_GROUP_ORDER')
    expect(picker).toContain('alreadyAtStore')
    expect(read('credo-ui/shared/operations/FailedVisitPanel.tsx')).toContain('Materials are not confirmed yet.')
    expect(read('credo-ui/shared/operations/IncomingJobs.tsx')).toContain('Materials are not confirmed yet.')
    expect(read('credo-ui/shared/operations/EarlierVisits.tsx')).toContain('LastFailedVisitHint')
    // The styled list is the control — not a plain Mantine Select of flat labels.
    expect(picker).not.toMatch(/<Select[\s\S]*suggestionOptionLabel/)
    expect(picker).toContain('ViewerFrame')
    // Reassign sheet remounts the inline list when opened (fresh distances).
    const assign = read('credo-ui/shared/operations/JobAssignSection.tsx')
    expect(assign).toMatch(/\{open \? \([\s\S]*AssigneePicker[\s\S]*inline[\s\S]*\) : null\}/)
  })

  it('worker Home Today and open job show distance + Directions', () => {
    const dashboard = read('credo-ui/shared/operations/JobsDashboard.tsx')
    expect(dashboard).toContain('my-jobs-today')
    expect(dashboard).toContain('SiteGoingThere')
    expect(dashboard).toContain('showDirections')
    expect(dashboard).toContain('title="Today"')
    expect(dashboard).toContain('readClockLocation')
    expect(read('credo-ui/shared/operations/SiteGoingThere.tsx')).toContain('siteDistanceFromDevice')
    expect(read('credo-ui/shared/operations/siteDistance.ts')).toContain('awayWords')
    expect(read('credo-ui/mobile/pages/finance.tsx')).toContain('SiteGoingThere')
    expect(read('credo-ui/portal/components/workflows/JobCardDetail.tsx')).toContain('SiteGoingThere')
  })

  it('clock-in asks for location then proceeds; finish CTA when still missing', () => {
    const timePanels = read('credo-ui/shared/people/TimePanels.tsx')
    const location = read('credo-ui/shared/location.ts')
    const attendance = read('src/services/AttendanceService.ts')
    expect(location).toContain('export async function readClockLocation')
    expect(timePanels).toContain('optionalPosition')
    expect(timePanels).not.toContain('requirePosition')
    expect(timePanels).toContain('Allow location to finish clock-in')
    expect(timePanels).toContain('LOCATION_LATER')
    expect(timePanels).not.toContain('Share my location')
    expect(attendance).not.toContain("Allow location to clock in.")
    expect(attendance).toContain('finish later')
  })

  it('office can clear a stuck completion-email wait on both apps', () => {
    const panel = read('credo-ui/shared/operations/CompletionEmailPanel.tsx')
    expect(panel).toContain('export function CompletionEmailPanel')
    expect(panel).toContain('Mark as received')
    expect(panel).toContain('Not needed')
    expect(panel).toContain('markCompletionEmail')
    expect(read('credo-ui/portal/components/workflows/JobCardDetail.tsx')).toContain('CompletionEmailPanel')
    expect(read('credo-ui/mobile/pages/finance.tsx')).toContain('CompletionEmailPanel')
    expect(read('credo-ui/shared/operations/operationsApi.ts')).toContain('markCompletionEmail')
    expect(read('src/controllers/workflow/WorkflowController.ts')).toContain("runs/{runId}/completion-email")
  })
})
