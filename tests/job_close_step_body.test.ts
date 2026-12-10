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
    const step = body.slice(body.indexOf('function AttendanceReportBody('))
    expect(step).toContain('<PoQrWithPreview code={report.code}')
    expect(step).toContain('Open the form here')
    expect(step).toContain('<Checkbox')
    expect(step).toContain('label={ATTENDANCE_TICK_LABEL}')
    expect(ATTENDANCE_TICK_LABEL).toBe('I have completed the contractor attendance report.')
  })

  test('the PO PDF preview sits beside the QR and says the QR is from the PO (2026-12-09)', () => {
    const preview = body.slice(body.indexOf('function PoQrWithPreview'), body.indexOf('export type AttendanceReportStepProps'))
    expect(preview).toContain('data-testid="po-qr-preview"')
    expect(preview).toContain('This QR code is printed on the purchase order (PO).')
    expect(preview).toContain('QR code from the PO')
    expect(preview).toContain('The purchase order (PDF)')
    expect(preview).toMatch(/<Group align="flex-start" gap="md" wrap="nowrap">[\s\S]*?<PoQrImage[\s\S]*?<PdfThumb/)
  })

  test('both apps keep the top close action and show the report body on the sign-off row', () => {
    expect(portal).toContain('const buildCloseStepCard = (inline = false)')
    expect(portal).toContain('const closeStepCard = buildCloseStepCard()')
    expect(portal).toContain('const closeStepTimeline = buildCloseStepCard(true)')
    expect(portal).toContain('{closeStepCard && <Box data-testid="close-step-top">{closeStepCard}</Box>}')
    expect(portal).toMatch(/ACKNOWLEDGED: closeStepTimeline \? \(\s*<Box data-testid="close-step-card" mt=\{6\}>\s*\{closeStepTimeline\}/)
    expect(portal).toContain('inline={inline}')
    expect(phone).toContain('const closeNode = buildCloseNode(false)')
    expect(phone).toContain('const closeTimelineNode = buildCloseNode(true)')
    expect(phone).toMatch(/<Box data-testid="close-step-top" mb="sm">\s*\{closeNode\}/)
    expect(phone).toMatch(/ACKNOWLEDGED: closeTimelineNode \? \(\s*<Box data-testid="close-step-card" mt=\{6\}>\s*\{closeTimelineNode\}/)
    expect(phone).toContain('closeStep?: React.ReactNode | ((poSource?: PdfSource, inline?: boolean) => React.ReactNode)')
    expect(phone).toMatch(/<JobEvidenceTabs[\s\S]*?closeStep=\{\s*pauseReason === 'await_completion_review' \|\| pauseReason === 'await_acknowledgement'\s*\? \(poSource\?: PdfSource, inline = false\) => \{[\s\S]*?<AttendanceReportStep/)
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
    const step = body.slice(body.indexOf('function AttendanceReportBody('))
    expect(step).toContain('closeOnTick')
    expect(step).toContain('Ticking opens your staff card to close the job.')
    // The copy button is for every code, not only one that is not a web address.
    expect(step).toMatch(/\{report\.isWebAddress && \(\s*<Button[\s\S]*?>\s*Open the form here/)
    expect(step).toMatch(/<CopyButton value=\{report\.code\}>/)
  })

  test('the top action opens the report dialog and the timeline keeps the report body inline', () => {
    const wrapper = body.slice(body.indexOf('export function AttendanceReportStep('), body.indexOf('function AttendanceReportBody('))
    expect(wrapper).toContain('if (inline || !report.hasOrder) return <AttendanceReportBody {...props} />')
    expect(wrapper).toContain('<ViewerFrame opened={open}')
    expect(wrapper).toContain('onClick={() => setOpen(true)}')
    expect(wrapper).toContain('bare')
    const inlineBody = body.slice(body.indexOf('function AttendanceReportBody('))
    expect(inlineBody).toContain('<PoQrWithPreview code={report.code} poSource={poSource}')
    expect(inlineBody).toContain('<CopyButton value={report.code}>')
    expect(inlineBody).toContain('<Checkbox')
    expect(inlineBody).toContain('{closeBlock}')
    expect(portal).toContain('ACKNOWLEDGED: closeStepTimeline')
    expect(phone).toContain('ACKNOWLEDGED: closeTimelineNode')
  })

  test('the close button remains inside the current sign-off step, beside its purchase order information', () => {
    const step = body.slice(body.indexOf('function AttendanceReportBody('))
    expect(step).toContain('<PdfThumb source={poSource}')
    expect(step).toContain('{closeBlock}')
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

  test('the tick starts the staff card; hide the disabled close button until consent is recorded', () => {
    const viewer = read('credo-ui/shared/FileViewer.tsx')
    expect(viewer).toContain('const tickStartsClose = Boolean(closeOnTick) && report.tickRequired && !report.done')
    expect(viewer).toContain('!tickStartsClose && (closeAction || closeNote)')
    // The existing current-step action itself is never disabled.
    const wrapper = viewer.slice(viewer.indexOf('export function AttendanceReportStep('), viewer.indexOf('function AttendanceReportBody'))
    expect(wrapper).not.toContain('disabled')
  })

})
