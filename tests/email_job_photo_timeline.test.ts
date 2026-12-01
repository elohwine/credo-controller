import { buildJobAuditTrail as portalTrail, stageMedia as portalMedia, type JobAuditTrail } from '../credo-ui/portal/components/finance/jobAuditTrail'
import { buildJobAuditTrail as phoneTrail, stageMedia as phoneMedia } from '../credo-ui/mobile/lib/jobAuditTrail'

const run = {
  id: 'run-1',
  status: 'paused',
  output: {
    workflowStage: 'REQUEST_CREATED',
    workflowInput: {
      reference: '624966223',
      jobIntakeId: 'intake-1',
      sourceSender: 'carly.upton@lidl.co.uk',
      sourceAttachments: [
        { id: 'pdf-1', filename: '31341490_GB2007.pdf', mediaType: 'application/pdf', sizeBytes: 20000 },
        { id: 'img-1', filename: 'image.png', mediaType: 'image/png', sizeBytes: 40181 },
      ],
    },
  },
}

function expectEmailFiles(trail: JobAuditTrail, media: (trail: JobAuditTrail) => Record<string, { label: string; photo?: boolean; record?: boolean }[]>) {
  const created = (trail.added || []).filter((file) => file.stage === 'REQUEST_CREATED').map((file) => file.item)
  expect(created[0]).toMatchObject({ label: '31341490_GB2007.pdf', record: true })
  expect(created[0].photo).toBeUndefined()
  expect(created[1]).toMatchObject({
    label: 'image.png',
    photo: true,
    intakeFile: { intakeId: 'intake-1', attachmentId: 'img-1' },
  })
  expect(created[1].record).toBeUndefined()
  const shown = media(trail).REQUEST_CREATED
  expect(shown?.some((item) => item.photo && item.label === 'image.png')).toBe(true)
  expect(shown?.some((item) => item.record && item.label === '31341490_GB2007.pdf')).toBe(true)
}

test('an emailed photo is a picture on Job created, and the purchase order stays a file, on both apps', () => {
  expectEmailFiles(portalTrail(run), portalMedia)
  expectEmailFiles(phoneTrail(run), phoneMedia)
})
