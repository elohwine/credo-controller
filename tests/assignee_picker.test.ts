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
      expect(source).not.toContain('data-testid="assignee-suggestions"')
      expect(source).not.toContain('Who is close and free')
    }
    const picker = read('credo-ui/shared/operations/AssigneeSuggestions.tsx')
    expect(picker).toContain('export function AssigneePicker')
    expect(picker).toContain('suggestionOptionLabel')
    expect(picker).toContain('Add the store or address to order by who is close')
    expect(picker).toContain('assignmentSuggestions')
  })

  it('clock-in uses the arrival location path, not a separate share button', () => {
    const timePanels = read('credo-ui/shared/people/TimePanels.tsx')
    const location = read('credo-ui/shared/location.ts')
    expect(location).toContain('export async function readClockLocation')
    expect(timePanels).toContain('readClockLocation(')
    expect(timePanels).not.toContain('Share my location')
    expect(timePanels).toContain('try once more with the same path as arrival')
  })
})
