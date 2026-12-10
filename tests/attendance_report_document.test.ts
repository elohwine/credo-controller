import fs from 'fs'
import path from 'path'

import { attendanceReportOf } from '../src/config/stageAttachment'
import {
  JOB_DOCUMENT_KIND_WORDS,
  emailJobDocumentKind,
} from '../credo-ui/shared/operations/jobDocumentKinds'
import { buildJobAuditTrail as portalTrail, auditTableRows as portalRows, jobSheetEvidence as portalSheets, stageMedia as portalMedia } from '../credo-ui/portal/components/finance/jobAuditTrail'
import { buildJobAuditTrail as phoneTrail, auditTableRows as phoneRows, jobSheetEvidence as phoneSheets, stageMedia as phoneMedia } from '../credo-ui/mobile/lib/jobAuditTrail'
import { officeDocumentKind } from '../credo-ui/shared/operations/jobDocumentKinds'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

const order = { id: 'po-1', filename: 'order.pdf', mediaType: 'application/pdf', sizeBytes: 20000, qrText: '624966223' }
const report = { id: 'att-9', filename: 'attendance.pdf', mediaType: 'application/pdf', sizeBytes: 30000, qrText: 'ATTENDANCE-FORM-1' }

function run(attendanceReport: Record<string, unknown>) {
  return {
    id: 'run-1',
    status: 'running',
    output: {
      workflowStage: 'ACKNOWLEDGED',
      checksBeforeStart: true,
      attendanceReport,
      workflowInput: {
        reference: '624966223',
        jobIntakeId: 'intake-1',
        sourceSender: 'store@example.com',
        sourceAttachments: [order, report],
      },
    },
  }
}

describe('the contractor attendance report is a document of its own', () => {
  test.each([
    ['portal', portalTrail, portalRows, portalMedia],
    ['phone', phoneTrail, phoneRows, phoneMedia],
  ] as const)('%s: it is named, tagged and opens from its own row', (_app, build, rows, media) => {
    const trail = build(run({ receivedAt: '2026-12-10T09:00:00.000Z', filename: 'attendance.pdf', attachmentId: 'att-9' }) as any)
    const added = trail.added || []

    const attendance = added.find((file) => file.item.intakeFile?.attachmentId === 'att-9')!
    expect(attendance.purpose).toBe('attendance_report')
    expect(attendance.item.lines).toContain('Contractor attendance report')
    expect(attendance.item.intakeFile).toEqual({ intakeId: 'intake-1', attachmentId: 'att-9' })

    // The purchase order PDF stays an ordinary email attachment.
    const other = added.find((file) => file.item.intakeFile?.attachmentId === 'po-1')!
    expect(other.purpose).toBe('email')

    // The "Completion email (attendance report)" row opens the file.
    const row = rows(trail).find((entry) => entry.id === 'attendance_report')!
    expect(row.evidence.some((item) => item.intakeFile?.attachmentId === 'att-9')).toBe(true)

    // It sits on the "Completion email (attendance report)" step of the timeline, not under "Job created".
    expect(media(trail).REQUEST_CREATED?.some((item) => item.intakeFile?.attachmentId === 'att-9')).toBeFalsy()
    expect(media(trail).ATTENDANCE_REPORT?.some((item) => item.intakeFile?.attachmentId === 'att-9')).toBe(true)
  })

  test('a report recorded before its file was linked leaves every file an email attachment', () => {
    for (const build of [portalTrail, phoneTrail]) {
      const trail = build(run({ receivedAt: '2026-12-10T09:00:00.000Z', filename: 'attendance.pdf' }) as any)
      expect((trail.added || []).every((file) => file.purpose === 'email')).toBe(true)
    }
  })

  test('the report is never read as the order\'s code', () => {
    const state = { attendanceReport: { receivedAt: '2026-12-10T09:00:00.000Z', attachmentId: 'att-9' } }
    expect(attendanceReportOf(state, { sourceAttachments: [report] }).code).toBeUndefined()
    expect(attendanceReportOf(state, { sourceAttachments: [report, order] }).code).toBe('624966223')
    // Without the link nothing changes for any other job.
    expect(attendanceReportOf({}, { sourceAttachments: [report] }).code).toBe('ATTENDANCE-FORM-1')
  })

  test('every document row says what it is', () => {
    expect(emailJobDocumentKind(report, 'att-9')).toBe('attendance_report')
    expect(emailJobDocumentKind(order, 'att-9')).toBe('email_attachment')
    expect(emailJobDocumentKind(order)).toBe('email_attachment')
    expect(JOB_DOCUMENT_KIND_WORDS.issued_record.label).toBe('Issued record')
    for (const words of Object.values(JOB_DOCUMENT_KIND_WORDS)) {
      expect(words.label + words.hint).not.toMatch(/\b(VC|SSI|DID|credential)\b/i)
    }
  })

  test('a purchase order added on the job is a document, not a receipt, on both apps', () => {
    const state = {
      stageAttachments: [
        {
          id: 'po-1',
          stage: 'REQUEST_CREATED',
          kind: 'document',
          fileUri: 'data:application/pdf;base64,QQ==',
          fileName: 'po.pdf',
          mimeType: 'application/pdf',
          purpose: 'po',
          sha256: 'abc',
          addedBy: 'owner',
          addedAt: '2026-12-10T09:00:00.000Z',
        },
      ],
    }
    for (const sheets of [portalSheets(state), phoneSheets(state)]) {
      expect(sheets.addedDocuments).toEqual([
        expect.objectContaining({ label: 'po.pdf', purpose: 'po', stage: 'REQUEST_CREATED' }),
      ])
      expect(sheets.receiptPhotos).toEqual([])
      expect(sheets.receiptCount).toBe(0)
    }
    expect(officeDocumentKind('po')).toBe('purchase_order')
    const portal = read('credo-ui/portal/components/workflows/JobCardDetail.tsx')
    const phone = read('credo-ui/mobile/pages/finance.tsx')
    expect(portal).toContain('<OfficeAddedDocuments files={officeDocuments}')
    expect(phone).toContain('<OfficeAddedDocuments files={sheets.addedDocuments}')
    expect(portal).toContain('documents: emailDocuments.length + officeDocuments.length')
    expect(portal).not.toMatch(/receipts:.*officeDocuments/)
    expect(phone).toContain('documents: sheets.records.length + emailJobDocuments(emailFiles).length + sheets.addedDocuments.length')
    expect(phone).not.toContain('sheets.receiptCount + sheets.addedDocuments.length')
  })

  test('both apps pass the report to Documents and tag issued records; the pack names it; the server links it', () => {
    const portal = read('credo-ui/portal/components/workflows/JobCardDetail.tsx')
    const phone = read('credo-ui/mobile/pages/finance.tsx')
    expect(portal).toContain('attendanceFileId={String(state.attendanceReport?.attachmentId')
    expect(phone).toContain('attendanceFileId={String((run.output as any)?.attendanceReport?.attachmentId')
    expect(portal).toContain('<JobDocumentKindBadge kind="issued_record" />')
    expect(phone).toContain('<JobDocumentKindBadge kind="issued_record" />')

    for (const file of ['credo-ui/portal/components/workflows/JobAuditTrailPanel.tsx', 'credo-ui/mobile/components/shared/JobAuditTrailPanel.tsx']) {
      const panel = read(file)
      expect(panel).toContain("report ? 'Contractor attendance report'")
      // The store already has its report: it joins the pack, not the invoice email.
      expect(panel).not.toMatch(/attach: invoice \|\| report/)
    }

    const mail = read('src/services/integrations/MicrosoftGraphMailIntakeService.ts')
    expect(mail).toContain('jobIntakeRepository.attachmentIdBySha(')
  })
})
