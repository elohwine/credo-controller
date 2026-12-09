/**
 * The worker's close step ("Closed by the worker (staff card)", stage key ACKNOWLEDGED) carries its body on
 * the step itself (the timeline row, since 2026-12-09), on the website and on the phone: the purchase order code as an image, "Open the form here"
 * when the code is a web address, and the worker's own tick. The staff-card close stays disabled until the tick.
 * The server refuses the close without it (see fept_chain.test.ts, "contractor attendance report tick").
 */
import fs from 'fs'
import path from 'path'
import { ATTENDANCE_TICK_LABEL, attendanceReportOf } from '../src/config/stageAttachment'

const root = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

const portal = read('credo-ui/portal/components/workflows/JobCardDetail.tsx')
const phone = read('credo-ui/mobile/pages/finance.tsx')
const body = read('credo-ui/shared/FileViewer.tsx')

describe('the worker close step shows the attendance report body', () => {
  test('the step body holds the QR image, Open the form here and the tick', () => {
    const step = body.slice(body.indexOf('export function AttendanceReportStep'))
    expect(step).toContain('<PoQrImage text={report.code}')
    expect(step).toContain('Open the form here')
    expect(step).toContain('<Checkbox')
    expect(step).toContain('label={ATTENDANCE_TICK_LABEL}')
    expect(ATTENDANCE_TICK_LABEL).toBe('I have completed the contractor attendance report.')
  })

  test('both apps put it on the sign-off step of the timeline, in one card, at the close pauses only (2026-12-09)', () => {
    // The card is the body of the "Closed by the worker (staff card)" row, not a card above the timeline.
    expect(portal).toMatch(
      /ACKNOWLEDGED:\s*job\?\.status === 'paused' &&\s*\(pauseReason === 'await_completion_review' \|\| pauseReason === 'await_acknowledgement'\) \? \(\s*<Box data-testid="close-step-card" mt=\{6\}>\s*<AttendanceReportStep/,
    )
    expect(phone).toMatch(/ACKNOWLEDGED: closeStep \? \(\s*<Box data-testid="close-step-card" mt=\{6\}>\s*\{typeof closeStep === 'function'/)
    // The phone builds it only at the close pauses.
    expect(phone).toMatch(/<JobEvidenceTabs[\s\S]*?closeStep=\{\s*pauseReason === 'await_completion_review' \|\| pauseReason === 'await_acknowledgement'\s*\? \(poSource\?: PdfSource\) => \{[\s\S]*?<AttendanceReportStep/)
    // One copy only: no second card above the timeline, so the code is not shown twice.
    expect(portal.match(/<AttendanceReportStep/g)).toHaveLength(1)
    expect(phone.match(/<AttendanceReportStep/g)).toHaveLength(1)
    expect(portal.match(/data-testid="close-step-card"/g)).toHaveLength(1)
    expect(phone.match(/data-testid="close-step-card"/g)).toHaveLength(1)
  })

  test('the close button is on the step itself, one copy, with the purchase order beside the code (2026-12-08)', () => {
    const step = body.slice(body.indexOf('export function AttendanceReportStep'))
    expect(step).toContain('<PdfThumb source={poSource}')
    expect(step).toContain('{closeBlock}')
    // The old buttons beside the step are gone: each app has one close button, inside the step.
    expect(portal.match(/Close job with your staff card/g)).toHaveLength(1)
    expect(phone.match(/Close job with your staff card/g)).toHaveLength(1)
    expect(portal).toContain('poSource={poSources[0]}')
    expect(phone).toContain('poSource={poSource}')
  })

  test('an owner or admin can close for the worker with their own staff card; anyone else waits, with the worker named', () => {
    expect(portal).toContain("['owner', 'admin'].includes(String(activeOrgRole || '').toLowerCase())")
    expect(portal).toContain('Close job for the worker with your staff card')
    expect(portal).toContain('to close the job with their staff card.`')
    expect(phone).toContain('const canClose = isWorker || isOrgAdmin')
    expect(phone).toContain('Close job for the worker with your staff card')
    expect(phone).toContain('to close the job with their staff card.`')
  })

  test('the staff-card close is disabled until the tick is set, on both apps', () => {
    expect(portal).toContain('disabled={held || attendanceBlocksClose}')
    expect(portal).toContain('const attendanceBlocksClose = attendanceReport.tickRequired && !attendanceReport.done')
    expect(phone).toContain('disabled={stepsHeld || (attendance.tickRequired && !attendance.done)}')
  })

  test('a saved code makes the tick required, a code that is not saved does not', () => {
    const code = 'https://forms.example.com/attendance/PO-1'
    const withCode = attendanceReportOf({}, { sourceAttachments: [{ filename: 'po.pdf', qrText: code }] })
    expect(withCode).toMatchObject({ hasOrder: true, code, isWebAddress: true, tickRequired: true })
    expect(withCode.done).toBeUndefined()
    const ticked = attendanceReportOf(
      { attendanceReportTick: { done: true, by: 'u1', at: '2026-12-07T10:00:00.000Z' } },
      { sourceAttachments: [{ filename: 'po.pdf', qrText: code }] },
    )
    expect(ticked.done).toMatchObject({ done: true, by: 'u1' })
  })
})
