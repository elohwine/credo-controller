/**
 * The field-job step order, on the template, the website and the phone.
 * A new job arrives and does one on-site check (the site, the safety check and the before photos), and
 * only then is the job started. "Job started" is one step (there was a second "Work in progress" row).
 * A job made before that change keeps the order it was made with.
 */
import { feptStages as portalStages } from '../credo-ui/portal/components/finance/financeStages'
import { feptStages as mobileStages } from '../credo-ui/mobile/lib/uxCopy'
import { STAGE_FILE_STEPS } from '../src/config/stageAttachment'
import { onSiteCheckPayload } from '../src/services/workflow/actions/fieldCheckpoints'
import { resumeFieldsForRun } from '../src/services/RunAccessPolicy'
import { getTemplateById } from '../src/services/workflow/templates'

const NEW_ORDER = [
  'REQUEST_CREATED',
  'ASSIGNED',
  'ARRIVAL',
  'BEFORE_EVIDENCE',
  'IN_PROGRESS',
  'RECEIPTS',
  'EVIDENCE_CAPTURED',
  'ACKNOWLEDGED',
  'ATTENDANCE_REPORT',
  'CLIENT_INVOICE',
  'PAYMENT_TRIGGERED',
  'RECEIPT_ISSUED',
  'RECONCILED',
]

describe('field job step order', () => {
  const surfaces: Array<[string, typeof portalStages]> = [
    ['portal', portalStages],
    ['phone', mobileStages as typeof portalStages],
  ]

  it.each(surfaces)('%s lists the checks, then Job started, once each', (_name, stages) => {
    const keys = stages('ASSIGNED', { checksBeforeStart: true, workflowStage: 'ASSIGNED' }, {}).map((step) => step.key)
    expect(keys).toEqual(NEW_ORDER)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys).not.toContain('WORK')
    expect(keys.indexOf('IN_PROGRESS')).toBeGreaterThan(keys.indexOf('BEFORE_EVIDENCE'))
    // The site check, the safety check and the before photos are one on-site check.
    for (const merged of ['SITE_INSPECTION', 'RISK_ASSESSMENT', 'COMPLETION_REVIEW']) expect(keys).not.toContain(merged)
    const labels = stages('ASSIGNED', { checksBeforeStart: true }, {}).map((step) => step.label)
    expect(new Set(labels).size).toBe(labels.length)
  })

  it.each(surfaces)('%s keeps the older order for a job made before the change', (_name, stages) => {
    const keys = stages('IN_PROGRESS', { workflowStage: 'IN_PROGRESS' }, {}).map((step) => step.key)
    expect(keys.slice(0, 4)).toEqual(['REQUEST_CREATED', 'ASSIGNED', 'IN_PROGRESS', 'ARRIVAL'])
    expect(keys).not.toContain('WORK')
  })

  it.each(surfaces)('%s asks for arrival first, then the start, on a new job', (_name, stages) => {
    const before = stages('ASSIGNED', { checksBeforeStart: true, workflowStage: 'ASSIGNED' }, {})
    expect(before.find((step) => step.status === 'active')?.key).toBe('ARRIVAL')
    const ready = stages(
      'ASSIGNED',
      { checksBeforeStart: true, workflowStage: 'ASSIGNED', evidenceBefore: { evidenceHash: 'abc' } },
      {},
    )
    expect(ready.find((step) => step.status === 'active')?.key).toBe('IN_PROGRESS')
    const started = stages(
      'IN_PROGRESS',
      { checksBeforeStart: true, workflowStage: 'IN_PROGRESS', evidenceBefore: { evidenceHash: 'abc' } },
      {},
    )
    expect(started.find((step) => step.key === 'IN_PROGRESS')?.status).toBe('done')
    expect(started.find((step) => step.status === 'active')?.key).toBe('RECEIPTS')
  })

  it('the template starts the job after the before photos and marks the new order', () => {
    const steps = getTemplateById('tpl-fept-field-execution')?.steps || []
    expect(steps[0]?.config?.checksBeforeStart).toBe(true)
    const pauseIndex = (reason: string) =>
      steps.findIndex((step) => step.action === 'field.pause' && step.config?.reason === reason)
    const order = [
      'await_arrival',
      'await_site_inspection',
      'await_risk_assessment',
      'await_evidence_before',
      'await_worker_start',
      'await_evidence_receipt',
      'await_evidence_after',
      'await_acknowledgement',
      'await_attendance_report',
    ].map(pauseIndex)
    expect(order.every((index) => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('the file picker lists the steps in the order they happen, with one Job started', () => {
    const values = STAGE_FILE_STEPS.map((step) => step.value)
    expect(values.indexOf('IN_PROGRESS')).toBeGreaterThan(values.indexOf('BEFORE_EVIDENCE'))
    expect(values).not.toContain('SITE_INSPECTION')
    expect(values).not.toContain('RISK_ASSESSMENT')
    expect(values.indexOf('ATTENDANCE_REPORT')).toBeGreaterThan(values.indexOf('ACKNOWLEDGED'))
    expect(values).not.toContain('WORK')
    expect(new Set(values).size).toBe(values.length)
  })

  it('the on-site payload retains both the site and safety checks regardless of the legacy pause', () => {
    const combined = onSiteCheckPayload({
      found: 'Loose tile',
      decision: 'safe',
      controls: 'Barrier set',
      ppeConfirmed: true,
    })
    expect(combined).toMatchObject({
      siteInspection: {
        outcome: 'passed_with_notes',
        accessConfirmed: true,
        findings: 'Loose tile',
      },
      riskAssessment: {
        decision: 'safe',
        hazards: ['Loose tile'],
        controls: 'Barrier set',
        ppeConfirmed: true,
        safeToProceed: true,
      },
    })
    expect(combined).not.toHaveProperty('phase')

    const held = onSiteCheckPayload({
      found: 'Live wire',
      decision: 'not_safe',
      holdReason: 'Exposed wire',
      holdPhoto: { photoUri: 'data:image/jpeg;base64,AAA', evidenceHash: 'unsafe-hash' },
    })
    expect(held).toHaveProperty('riskAssessment')
    expect(held).not.toHaveProperty('siteInspection')
  })

  it.each(['await_site_inspection', 'await_risk_assessment', 'await_evidence_before'])(
    'allows only the combined on-site fields at %s',
    (pauseReason) => {
      const fields = resumeFieldsForRun({ output: { pauseReason } })
      expect(fields).toEqual(
        expect.arrayContaining([
          'siteInspection',
          'riskAssessment',
          'phase',
          'evidenceHash',
          'photoUri',
          'gps',
          'attachments',
        ]),
      )
      expect(fields).not.toContain('assigneeId')
    },
  )

  it('keeps an evidence-before legacy run resumable with its existing photo fields', () => {
    expect(resumeFieldsForRun({ output: { pauseReason: 'await_evidence_before' } })).toEqual(
      expect.arrayContaining(['phase', 'evidenceHash', 'photoUri', 'gps', 'attachments']),
    )
  })
})
