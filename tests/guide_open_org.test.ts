/**
 * The getting-started guide ends by moving the person into the organisation they were added to,
 * so nobody stays in their own space by accident. It comes after the staff card, only when the
 * person may open the organisation, and ticks once they have.
 */
import { describe, expect, test } from '@jest/globals'

import { checklistFor, guidePathFor, type GettingStartedStatus } from '../credo-ui/shared/guides'

const sgk = { orgTenantId: 'org-sgk', orgName: 'SGK Construction' }

const person = (over: Partial<GettingStartedStatus> = {}): GettingStartedStatus => ({
  identityCard: true,
  deviceSignIn: false,
  organisation: true,
  cardSaving: true,
  staffCardWaiting: null,
  setupToFinish: null,
  orgToOpen: sgk,
  ...over,
})

const local = { records: true, withDevice: false, nextUse: false }

describe('the guide moves a person into their organisation, last', () => {
  test('after the staff card is accepted, the last step opens the organisation by name', () => {
    const plan = checklistFor(person(), local)
    expect(plan.steps[plan.steps.length - 1]).toBe('openOrg')
    expect(plan.copy.openOrg?.title).toBe('Open SGK Construction')
    expect(plan.copy.openOrg?.action).toBe('Open it')
    expect(plan.status.openOrg).toBe(false)
  })

  test('while the staff card is waiting, the staff card comes first and the organisation is not offered yet', () => {
    const plan = checklistFor(
      person({ staffCardWaiting: { ...sgk, offerId: 'offer-1' } }),
      local,
    )
    expect(plan.steps).toContain('staffCard')
    expect(plan.steps).not.toContain('openOrg')
  })

  test('the step ticks once the person opened the organisation from the guide', () => {
    const plan = checklistFor(person(), { ...local, orgOpened: true })
    expect(plan.steps).toContain('openOrg')
    expect(plan.status.openOrg).toBe(true)
  })

  test('a worker who cannot open the organisation is offered nothing: their jobs come to Inbox', () => {
    const plan = checklistFor(person({ orgToOpen: null }), local)
    expect(plan.steps).not.toContain('openOrg')
    expect(plan.status.openOrg).toBe(true)
  })

  test('someone new with no organisation still chooses what to do next', () => {
    const plan = checklistFor(person({ organisation: false, orgToOpen: null }), local)
    expect(plan.steps[plan.steps.length - 1]).toBe('nextUse')
  })

  test('a field worker is shown a practice job, then where real jobs arrive', () => {
    const plan = guidePathFor(
      person({ workplace: { ...sgk, role: 'field_worker' }, orgToOpen: null }),
      local,
    )
    expect(plan.steps).toContain('practiceJob')
    expect(plan.steps[plan.steps.length - 1]).toBe('whereJobs')
    expect(plan.steps).not.toContain('openOrg')
    expect(plan.copy.practiceJob?.detail).toContain('Nothing is billed')
  })

  test('an owner is shown the organisation they are in, then the practice job and the team', () => {
    const plan = guidePathFor(person({ workplace: { ...sgk, role: 'owner' } }), local, { inOrg: true })
    expect(plan.steps).toContain('youAreIn')
    expect(plan.steps).toContain('practiceJob')
    expect(plan.steps).toContain('inviteTeam')
    expect(plan.steps).toContain('connectMailbox')
    expect(plan.status.youAreIn).toBe(false)
    expect(plan.copy.youAreIn?.title).toBe('You are in SGK Construction')
  })

  test('a member sent no identity card is asked for the staff card', () => {
    const plan = checklistFor(person({ identityHeld: false, staffCardWaiting: { ...sgk, offerId: 'offer-1' } }), local)
    expect(plan.steps).not.toContain('identityCard')
    expect(plan.copy.staffCard?.title).toBe('Accept your staff card from SGK Construction')
  })

  test('an owner whose setup is unfinished finishes setup, which already opens the organisation', () => {
    const plan = checklistFor(person({ setupToFinish: sgk }), local)
    expect(plan.steps).toContain('orgSetup')
    expect(plan.steps).not.toContain('openOrg')
  })
})
