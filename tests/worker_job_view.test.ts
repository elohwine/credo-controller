/**
 * A worker sees the job's tabs (details, photos, documents, history) but not the email the job came from
 * and not the office's notes list, on the website and the phone (2026-12-08).
 */
import fs from 'fs'
import path from 'path'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')
const portal = read('credo-ui/portal/components/workflows/JobCardDetail.tsx')
const phone = read('credo-ui/mobile/pages/finance.tsx')

describe('the worker view of a job', () => {
  test('the website shows the original email and the notes list to the office only', () => {
    expect(portal).toContain('{emailedJob && jobOffice && (')
    expect(portal).toMatch(/\{jobOffice && \(\s*<JobActivityLog/)
    expect(portal).toContain('<JobAuditTrailPanel')
  })

  test('the phone shows the original email and the notes list to the office only', () => {
    expect(phone).toMatch(/\{emails\?\.showThread && notify && \(\s*<JobEmails[\s\S]*?view="original"/)
    expect(phone).toMatch(/\{canNote && \(\s*<JobActivityLog/)
    expect(phone).toContain('<JobAuditTrailPanel')
  })
})
