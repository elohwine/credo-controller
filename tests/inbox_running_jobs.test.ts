import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from '@jest/globals'
import {
  defaultInboxTab,
  FOCUSED_INBOX_TAB_LABELS,
  FOCUSED_INBOX_TAB_ORDER,
  focusedInboxTabFromParam,
  getWorkflowCapabilityFlags,
  visibleFocusedInboxTabs,
} from '../credo-ui/shared/workflowCapabilities'
import { beforePhotosTaken } from '../credo-ui/shared/fieldEvidence'
import { buildRunningJobCards, stageKeyFromPauseReason } from '../credo-ui/shared/inbox/runningJobs'
import { feptStages as portalFeptStages } from '../credo-ui/portal/components/finance/financeStages'
import { feptStages as mobileFeptStages } from '../credo-ui/mobile/lib/uxCopy'

const ROOT = process.cwd()

describe('Focused Inbox tabs (no All kinds dump)', () => {
  it('excludes any "all" catch-all tab from the focused tab order', () => {
    expect(FOCUSED_INBOX_TAB_ORDER).toEqual(['jobs', 'requests', 'cards_receipts', 'updates', 'archived'])
    expect(Object.keys(FOCUSED_INBOX_TAB_LABELS)).not.toContain('all')
  })

  it('maps legacy ?filter= query parameters cleanly into focused tabs', () => {
    expect(focusedInboxTabFromParam('all')).toBeNull()
    expect(focusedInboxTabFromParam('')).toBeNull()
    expect(focusedInboxTabFromParam('field')).toBe('jobs')
    expect(focusedInboxTabFromParam('jobs')).toBe('jobs')
    expect(focusedInboxTabFromParam('requisitions')).toBe('requests')
    expect(focusedInboxTabFromParam('people')).toBe('requests')
    expect(focusedInboxTabFromParam('school_fees')).toBe('requests')
    expect(focusedInboxTabFromParam('supplier_bills')).toBe('requests')
    expect(focusedInboxTabFromParam('receipts')).toBe('cards_receipts')
    expect(focusedInboxTabFromParam('payments')).toBe('cards_receipts')
    expect(focusedInboxTabFromParam('cards')).toBe('cards_receipts')
    expect(focusedInboxTabFromParam('updates')).toBe('updates')
    expect(focusedInboxTabFromParam('archived')).toBe('archived')
  })

  it('hides Archived unless archived items exist and defaults to Jobs when active jobs exist', () => {
    const flags = getWorkflowCapabilityFlags([{ workflowType: 'field_execution_fept' }])
    const tabsNoArchived = visibleFocusedInboxTabs({ flags, counts: { jobs: 0, requests: 2 }, runningJobsCount: 1 })
    expect(tabsNoArchived).toEqual(['jobs', 'requests', 'cards_receipts', 'updates'])
    expect(defaultInboxTab(tabsNoArchived, { jobs: 0, requests: 2 }, 1)).toBe('jobs')

    const tabsWithArchived = visibleFocusedInboxTabs({ flags, counts: { requests: 1, archived: 3 }, runningJobsCount: 0 })
    expect(tabsWithArchived).toContain('archived')
    expect(defaultInboxTab(tabsWithArchived, { jobs: 0, requests: 1, archived: 3 }, 0)).toBe('requests')
  })
})

describe('Running jobs strip model (portal & phone parity)', () => {
  it('maps pauseReason to the exact stage key so every stage is visible', () => {
    expect(stageKeyFromPauseReason('await_arrival', 'ASSIGNED')).toBe('ARRIVAL')
    expect(stageKeyFromPauseReason('await_before_evidence', 'IN_PROGRESS')).toBe('BEFORE_EVIDENCE')
    expect(stageKeyFromPauseReason('await_receipt', 'IN_PROGRESS')).toBe('RECEIPTS')
    expect(stageKeyFromPauseReason('await_after_evidence', 'IN_PROGRESS')).toBe('EVIDENCE_CAPTURED')
    expect(stageKeyFromPauseReason('await_acknowledgement', 'EVIDENCE_CAPTURED')).toBe('ACKNOWLEDGED')
  })

  it('groups by runId, excludes completed/cancelled jobs, sorts needsYou first, and matches on portal and phone', () => {
    const sources = [
      {
        runId: 'run-done',
        title: 'Finished plumbing job',
        status: 'completed',
        workflowStage: 'RECONCILED',
        needsYou: false,
      },
      {
        runId: 'run-2',
        title: 'Generator service',
        status: 'paused',
        workflowStage: 'IN_PROGRESS',
        pauseReason: 'await_after_evidence',
        needsYou: false,
        updatedAt: '2026-12-11T10:00:00.000Z',
      },
      {
        runId: 'run-1',
        title: 'Aircon repair',
        status: 'paused',
        workflowStage: 'ASSIGNED',
        pauseReason: 'await_before_evidence',
        needsYou: true,
        updatedAt: '2026-12-11T09:00:00.000Z',
      },
      {
        runId: 'run-1',
        title: 'Aircon repair',
        status: 'paused',
        workflowStage: 'ASSIGNED',
        pauseReason: 'await_before_evidence',
        needsYou: false,
        updatedAt: '2026-12-11T09:30:00.000Z',
      },
    ]

    const portalCards = buildRunningJobCards(sources, portalFeptStages)
    const mobileCards = buildRunningJobCards(sources, mobileFeptStages)
    const simplify = (cards: typeof portalCards) =>
      cards.map((card) => ({
        runId: card.runId,
        currentStageKey: card.currentStageKey,
        currentStageLabel: card.currentStageLabel,
        needsYou: card.needsYou,
        stages: card.stages.map(({ key, label, status }) => ({ key, label, status })),
      }))
    expect(simplify(portalCards)).toEqual(simplify(mobileCards))
    expect(portalCards.map((card) => card.runId)).toEqual(['run-1', 'run-2'])
    expect(portalCards[0].needsYou).toBe(true)
    expect(portalCards[0].currentStageKey).toBe('BEFORE_EVIDENCE')
    expect(portalCards[0].stages.some((s) => s.status === 'active' && s.key === 'BEFORE_EVIDENCE')).toBe(true)
    expect(portalCards[1].currentStageKey).toBe('EVIDENCE_CAPTURED')
  })

  it('mounts RunningJobsStrip and focused tabs on both phone and portal inboxes', () => {
    const mobileInbox = fs.readFileSync(path.join(ROOT, 'credo-ui/mobile/pages/inbox.tsx'), 'utf8')
    const portalInbox = fs.readFileSync(path.join(ROOT, 'credo-ui/portal/components/requests/RequestWorkspace.tsx'), 'utf8')
    for (const source of [mobileInbox, portalInbox]) {
      expect(source).toContain('RunningJobsStrip')
      expect(source).toContain('FOCUSED_INBOX_TAB_LABELS')
      expect(source).toContain('visibleFocusedInboxTabs')
      expect(source).toContain('defaultInboxTab')
      expect(source).toContain('/workflows/runs/summaries')
    }
  })
})

describe('Concealed-work photo pause sits inside Job started (portal & phone parity)', () => {
  it('maps await_evidence_concealed to Job started, not After photos', () => {
    expect(stageKeyFromPauseReason('await_evidence_concealed', 'IN_PROGRESS')).toBe('IN_PROGRESS')
  })

  it('keeps Job started active and receipts / after photos pending while the concealed photo is due', () => {
    const output = {
      checksBeforeStart: true,
      workflowStage: 'IN_PROGRESS',
      pauseReason: 'await_evidence_concealed',
      evidenceBefore: { evidenceHash: 'before-hash' },
      checkpoints: { arrival: { status: 'completed' } },
    }
    const input = { requireConcealedWorkPhoto: true }
    for (const [label, stages] of [
      ['portal', portalFeptStages('IN_PROGRESS', output, input)],
      ['phone', mobileFeptStages('IN_PROGRESS', output, input)],
    ] as const) {
      const byKey = Object.fromEntries(stages.map((s) => [s.key, s.status]))
      expect({ label, active: stages.find((s) => s.status === 'active')?.key }).toEqual({
        label,
        active: 'IN_PROGRESS',
      })
      expect(byKey.BEFORE_EVIDENCE).toBe('done')
      expect(byKey.RECEIPTS).toBe('pending')
      expect(byKey.EVIDENCE_CAPTURED).toBe('pending')
    }
  })

  it('marks Job started done again once the concealed photo is in and the job moves on', () => {
    const output = {
      checksBeforeStart: true,
      workflowStage: 'IN_PROGRESS',
      pauseReason: 'await_evidence_receipt',
      evidenceBefore: { evidenceHash: 'before-hash' },
      evidenceConcealed: { evidenceHash: 'concealed-hash' },
    }
    const stages = portalFeptStages('RECEIPTS', output, { requireConcealedWorkPhoto: true })
    expect(stages.find((s) => s.key === 'IN_PROGRESS')?.status).toBe('done')
    expect(stages.find((s) => s.status === 'active')?.key).toBe('RECEIPTS')
  })
})

describe('Before photos are never asked for again once the job is past the on-site check', () => {
  it('knows the before photos are taken from the photo, a later photo, or a started job', () => {
    expect(beforePhotosTaken({ evidenceBefore: { evidenceHash: 'h' } })).toBe(true)
    expect(beforePhotosTaken({ evidenceReceipt: { skipped: true } })).toBe(true)
    expect(beforePhotosTaken({ checksBeforeStart: true, workflowStage: 'IN_PROGRESS' })).toBe(true)
    expect(beforePhotosTaken({ checksBeforeStart: true, workflowStage: 'EVIDENCE_CAPTURED' })).toBe(true)
  })

  it('still asks for them before the job starts, and on an older job started before its photos', () => {
    expect(beforePhotosTaken(undefined)).toBe(false)
    expect(beforePhotosTaken({ checksBeforeStart: true, workflowStage: 'ASSIGNED' })).toBe(false)
    expect(beforePhotosTaken({ workflowStage: 'IN_PROGRESS' })).toBe(false)
  })
})

describe('Running jobs strip shows the two card steps (2026-12-11)', () => {
  const source = {
    runId: 'run-cards',
    title: 'Door repair',
    status: 'paused',
    workflowStage: 'ASSIGNED',
    pauseReason: 'await_before_evidence',
    needsYou: false,
  }

  it('adds assignment and completion card steps next to their stage, the same on portal and phone', () => {
    const records = { assignment: { state: 'accepted' as const }, completion: { state: 'waiting' as const } }
    for (const stages of [portalFeptStages, mobileFeptStages]) {
      const [card] = buildRunningJobCards([{ ...source, records }], stages)
      const keys = card.stages.map((s) => s.key)
      expect(keys.indexOf('ASSIGNMENT_ACCEPTED')).toBe(keys.indexOf('ASSIGNED') + 1)
      expect(keys.indexOf('COMPLETION_ACCEPTED')).toBe(keys.indexOf('ACKNOWLEDGED') + 1)
      expect(card.stages.find((s) => s.key === 'ASSIGNMENT_ACCEPTED')?.status).toBe('done')
      expect(card.stages.find((s) => s.key === 'COMPLETION_ACCEPTED')?.status).toBe('pending')
      expect(card.currentStageKey).toBe('BEFORE_EVIDENCE')
    }
  })

  it('adds nothing for a job with no cards', () => {
    const [card] = buildRunningJobCards([source], portalFeptStages)
    expect(card.stages.map((s) => s.key)).not.toContain('ASSIGNMENT_ACCEPTED')
  })
})
