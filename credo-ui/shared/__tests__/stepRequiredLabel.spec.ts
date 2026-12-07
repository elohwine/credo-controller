import { stepRequiredLabel as portalStep } from '../../portal/components/finance/financeStages'
import { stepRequiredLabel as phoneStep } from '../../mobile/lib/uxCopy'

describe.each([
  ['portal', portalStep],
  ['phone', phoneStep],
])('the step on a job card (%s)', (_app, stepRequiredLabel) => {
  it('never tells the worker holding a job to choose who does it', () => {
    expect(stepRequiredLabel({ stageAction: 'assign_field_worker' })).toBe('Start the job')
    expect(stepRequiredLabel({ stageAction: 'assign_field_worker', pauseReason: 'await_arrival' })).toBe('Confirm arrival')
    expect(stepRequiredLabel({ stageAction: 'assign_field_worker', pauseReason: 'await_job_price' })).toBe('Start the job')
    expect(
      stepRequiredLabel({ stageAction: 'assign_field_worker', workflowStage: 'ASSIGNED', pauseReason: 'await_arrival' }),
    ).toBe('Confirm arrival')
    expect(stepRequiredLabel({ stageAction: 'assign_field_worker', workflowStage: 'ASSIGNED' })).toBe('Start the job')
  })

  it('asks the office to choose only while the job waits for a worker', () => {
    expect(stepRequiredLabel({ stageAction: 'assign_field_worker', pauseReason: 'await_assignment' })).toBe(
      'Choose who does the job',
    )
    expect(stepRequiredLabel({ pauseReason: 'await_assignment' })).toBe('Choose who does the job')
  })
})
