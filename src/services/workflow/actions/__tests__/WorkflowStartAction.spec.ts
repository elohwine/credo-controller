import { jest } from '@jest/globals'

import { CLIENT_BILL_KEY } from '../../jobPrice'
import type { WorkflowActionContext } from '../../ActionRegistry'
import { createWorkflowStartAction } from '../WorkflowStartAction'

describe('workflow.start phase-one client billing', () => {
  it('does not start native billing and does not pause the job', async () => {
    const execute = jest.fn(async () => ({ runId: 'native-billing-run', status: 'running', output: {} }))
    const start = createWorkflowStartAction(() => execute)
    const context: WorkflowActionContext = {
      input: { amount: 125 },
      workflowId: 'field-job',
      tenantId: 'org-1',
      runId: 'job-1',
      state: {},
    }

    await start(context, { workflow: 'tpl-payment-collection', key: CLIENT_BILL_KEY })

    expect(execute).not.toHaveBeenCalled()
    expect(context.state.startedWorkflows[CLIENT_BILL_KEY]).toMatchObject({
      status: 'not_needed',
      reason: expect.stringContaining('configured accounts provider'),
    })
    expect(context.state.pauseReason).toBeUndefined()
  })
})
