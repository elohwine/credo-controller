/**
 * The worker's close step ("Closed by the worker (staff card)", stage key ACKNOWLEDGED) carries its body on
 * the step itself, on the website and on the phone: the purchase order code as an image, "Open the form here"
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

  test('both apps hang it on the ACKNOWLEDGED row of the timeline, not on a future-step placeholder', () => {
    expect(portal).toMatch(/stageExtra=\{\{[\s\S]*?ACKNOWLEDGED:[\s\S]*?<AttendanceReportStep/)
    expect(phone).toMatch(/stageExtra=\{\{[\s\S]*?ACKNOWLEDGED: closeStep/)
    expect(phone).toMatch(/<JobEvidenceTabs[\s\S]*?closeStep=\{[\s\S]*?<AttendanceReportStep/)
    // One copy only: the old one in the action area is gone, so the code is not shown twice.
    expect(portal.match(/<AttendanceReportStep/g)).toHaveLength(1)
    expect(phone.match(/<AttendanceReportStep/g)).toHaveLength(1)
    // It shows at the close pauses only, the current step.
    expect(portal).toMatch(/await_completion_review' \|\| pauseReason === 'await_acknowledgement'\) \? \(\s*<Box mt=\{8\}>\s*<AttendanceReportStep/)
    expect(phone).toMatch(/await_completion_review' \|\| pauseReason === 'await_acknowledgement' \? \(\s*<AttendanceReportStep/)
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
