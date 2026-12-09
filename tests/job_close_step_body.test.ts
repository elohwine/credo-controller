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
    expect(step).toContain('<PoQrWithPreview code={report.code}')
    expect(step).toContain('Open the form here')
    expect(step).toContain('<Checkbox')
    expect(step).toContain('label={ATTENDANCE_TICK_LABEL}')
    expect(ATTENDANCE_TICK_LABEL).toBe('I have completed the contractor attendance report.')
  })

  test('the PO PDF preview sits beside the QR and says the QR is from the PO (2026-12-09)', () => {
    const preview = body.slice(body.indexOf('function PoQrWithPreview'), body.indexOf('export function AttendanceReportStep'))
    expect(preview).toContain('data-testid="po-qr-preview"')
    expect(preview).toContain('This QR code is printed on the purchase order (PO).')
    expect(preview).toContain('QR code from the PO')
    expect(preview).toContain('The purchase order (PDF)')
    expect(preview).toMatch(/<Group align="flex-start" gap="md" wrap="nowrap">[\s\S]*?<PoQrImage[\s\S]*?<PdfThumb/)
  })

  test('both apps show the close card at the top of the job and on the sign-off row, built once, at the close pauses only (2026-12-09)', () => {
    // Portal: one element, shown under Next step and as the body of the "Closed by the worker (staff card)" row.
    expect(portal).toMatch(
      /const closeStepCard =\s*job\?\.status === 'paused' &&\s*\(pauseReason === 'await_completion_review' \|\| pauseReason === 'await_acknowledgement'\) \? \(\s*<AttendanceReportStep/,
    )
    expect(portal).toContain('{closeStepCard && <Box data-testid="close-step-top">{closeStepCard}</Box>}')
    expect(portal).toMatch(/ACKNOWLEDGED: closeStepCard \? \(\s*<Box data-testid="close-step-card" mt=\{6\}>\s*\{closeStepCard\}/)
    // Phone: JobEvidenceTabs builds it once and shows it above the tabs and on the sign-off row.
    expect(phone).toContain("const closeNode = closeStep ? (typeof closeStep === 'function' ? closeStep(poSources[0]) : closeStep) : null")
    expect(phone).toMatch(/<Box data-testid="close-step-top" mb="sm">\s*\{closeNode\}/)
    expect(phone).toMatch(/ACKNOWLEDGED: closeNode \? \(\s*<Box data-testid="close-step-card" mt=\{6\}>\s*\{closeNode\}/)
    // The phone builds it only at the close pauses.
    expect(phone).toMatch(/<JobEvidenceTabs[\s\S]*?closeStep=\{\s*pauseReason === 'await_completion_review' \|\| pauseReason === 'await_acknowledgement'\s*\? \(poSource\?: PdfSource\) => \{[\s\S]*?<AttendanceReportStep/)
    // One element on each app, so the code and the close button are written once.
    expect(portal.match(/<AttendanceReportStep/g)).toHaveLength(1)
    expect(phone.match(/<AttendanceReportStep/g)).toHaveLength(1)
  })

  test('ticking opens the staff card at once for whoever closes, and the code is always there to copy (2026-12-09)', () => {
    expect(portal).toContain('closeOnTick={canCloseJob && !held}')
    expect(portal).toContain('onTick={(done) => void handleAttendanceTick(done, canCloseJob && !held)}')
    expect(portal).toContain('if (done && closeAfter) void handleCloseJob()')
    expect(phone).toContain('closeOnTick={canClose && !stepsHeld}')
    expect(phone).toContain('canClose && !stepsHeld ? { pauseReason } : undefined')
    expect(phone).toContain('if (done && closeWith) void handleCloseFieldRun(runId, closeWith.pauseReason)')
    const step = body.slice(body.indexOf('export function AttendanceReportStep'))
    expect(step).toContain('closeOnTick')
    expect(step).toContain('Ticking opens your staff card to close the job.')
    // The copy button is for every code, not only one that is not a web address.
    expect(step).toMatch(/\{report\.isWebAddress && \(\s*<Button[\s\S]*?>\s*Open the form here/)
    expect(step).toMatch(/<CopyButton value=\{report\.code\}>/)
  })

  test('the page shows one call to action; the code, order, copy text, tick and close are in a dialog it opens (2026-12-09)', () => {
    const wrapper = body.slice(body.indexOf('export function AttendanceReportStep('), body.indexOf('function AttendanceReportBody('))
    // The call to action opens a dialog (a sheet on the phone) through the shared frame.
    expect(wrapper).toContain('data-testid="close-step-cta"')
    expect(wrapper).toContain('<ViewerFrame opened={open}')
    expect(wrapper).toContain('<AttendanceReportBody')
    expect(wrapper).toContain('bare')
    // The controls are in the body, not in the call to action.
    expect(wrapper).not.toContain('<PoQrImage')
    expect(wrapper).not.toContain('<Checkbox')
    expect(wrapper).not.toContain('<CopyButton')
    const dialogBody = body.slice(body.indexOf('function AttendanceReportBody('))
    expect(dialogBody).toContain('<PoQrWithPreview code={report.code} poSource={poSource}')
    expect(dialogBody).toContain('<CopyButton value={report.code}>')
    expect(dialogBody).toContain('<Checkbox')
    // Ticking closes the dialog as the staff card opens; pressing the close button closes it too.
    expect(wrapper).toContain('if (done && closeOnTick) setOpen(false)')
    expect(wrapper).toContain('<Box onClick={() => setOpen(false)}>{closeAction}</Box>')
    // The call to action carries the same words as the close button, written once on each app.
    expect(portal).toContain('ctaLabel={closeLabel}')
    expect(phone).toContain('ctaLabel={closeLabel}')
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

  test('no greyed-out Close button: until the tick starts the staff card the dialog shows the tick only (2026-12-09)', () => {
    const viewer = read('credo-ui/shared/FileViewer.tsx')
    expect(viewer).toContain('const tickStartsClose = Boolean(closeOnTick) && report.tickRequired && !report.done')
    expect(viewer).toContain('!tickStartsClose && (closeAction || closeNote)')
    // The call to action on the job itself is never disabled.
    const wrapper = viewer.slice(viewer.indexOf('export function AttendanceReportStep('), viewer.indexOf('function AttendanceReportBody'))
    expect(wrapper).not.toContain('disabled')
  })

})
