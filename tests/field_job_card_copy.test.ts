/**
 * Inbox cards for a field job say what the job is before it is opened (2026-12-08): the title names
 * the store and PO, and the body opens with the work and where and when it is booked.
 */
import { describe, expect, it } from '@jest/globals'
import { fieldJobCardBody, fieldJobInboxCopy, fieldJobName } from '../src/config/fieldJobInboxCopy'
import { rewriteFieldCard } from '../src/services/workflow/FieldJobCardRefresh'

const input = {
  reference: '624976159',
  poNumber: '624976159',
  storeNumber: '2034',
  orderType: 'ppm',
  problemType: 'Plumbing',
  description: 'Leaking tap in staff toilet',
  location: 'Brierley Hill Road',
  scheduledDate: '2026-12-09',
  priority: 'urgent',
}

describe('field job inbox cards', () => {
  it('names the store and PO, then the work, where and when', () => {
    const copy = fieldJobInboxCopy(input, 'run-1')
    expect(copy.title).toBe('Store 2034 · PO 624976159')
    expect(copy.about).toBe('PPM · Plumbing · Leaking tap in staff toilet')
    expect(copy.where).toBe('Brierley Hill Road · Booked 9 Dec · Urgent')
    expect(fieldJobCardBody(copy, 'Open it.')).toBe(`${copy.summary}\nOpen it.`)
  })

  it('falls back to the job number when there is no store, and never shows a raw run id', () => {
    const copy = fieldJobInboxCopy({ reference: 'FR-12' }, '0b6c2f1e-1111-4222-8333-444455556666')
    expect(copy.title).toBe('Job FR-12')
    expect(fieldJobInboxCopy({}, '0b6c2f1e-1111-4222-8333-444455556666').title).toBe('Field job')
  })

  it('carries the same fields in the metadata that the phone and website read', () => {
    const copy = fieldJobInboxCopy(input, 'run-1')
    expect(copy.metadata).toMatchObject({
      jobTitle: 'Store 2034 · PO 624976159',
      jobAbout: 'PPM · Plumbing · Leaking tap in staff toilet',
      jobWhere: 'Brierley Hill Road · Booked 9 Dec · Urgent',
      storeNumber: '2034',
      poNumber: '624976159',
    })
  })

  it('rewrites an open card once, keeping its action, and leaves a worded card alone', () => {
    const before = {
      title: 'Job 624976159: Choose who does it',
      body: 'Sipho sent this job by email at Brierley Hill Road. Open it and choose who does it.',
      metadata: { workflowRunId: 'run-1', pauseReason: 'await_assignment' },
    }
    const once = rewriteFieldCard(before, input, 'run-1')
    expect(once.title).toBe('Store 2034 · PO 624976159: Choose who does it')
    expect(once.body.startsWith('PPM · Plumbing · Leaking tap in staff toilet')).toBe(true)
    expect(once.body).toContain('Open it and choose who does it.')
    expect(once.metadata).toMatchObject({ workflowRunId: 'run-1', pauseReason: 'await_assignment', storeNumber: '2034' })
    const twice = rewriteFieldCard(once, input, 'run-1')
    expect(twice).toEqual(once)
  })

  it('keeps the assignment record name and the practice label', () => {
    const record = rewriteFieldCard(
      { title: 'Job assignment record · 624976159', body: 'SGK Construction assigned you this job.', metadata: {} },
      input,
      'run-1',
    )
    expect(record.title).toBe('Job assignment record · Store 2034 · PO 624976159')
    const practice = rewriteFieldCard({ title: 'Practice · Job 1: Do the on-site check', body: 'x', metadata: {} }, input, 'run-1')
    expect(practice.title).toBe('Practice · Store 2034 · PO 624976159: Do the on-site check')
  })
})

describe('fieldJobName (the job named in a sentence or title)', () => {
  it('names a store job by store and PO, never by a bare request reference', () => {
    expect(fieldJobName(input, 'run-1')).toBe('Store 2034 · PO 624976159')
    expect(fieldJobName({ reference: 'FR-1796765061898' }, 'run-1')).toBe('FR-1796765061898')
    expect(fieldJobName({ poNumber: '4500123' }, 'run-1')).toBe('PO 4500123')
  })

  it('falls back to the run only when the job has no number, and never shows a bare uuid as the name', () => {
    expect(fieldJobName({}, 'f0c5a1d2-1111-4222-8333-444455556666')).toBe('Field job')
  })
})

describe('a job with no store or PO is still named by its client', () => {
  it('puts the client and the job number in the title', () => {
    expect(fieldJobInboxCopy({ clientName: 'Test Client Ltd', reference: 'FR-1796765061898' }, 'run-2').title).toBe(
      'Test Client Ltd · Job FR-1796765061898',
    )
  })
})

describe('a store job with no PO', () => {
  it('names the store and the job reference, never labels an internal reference as a PO', () => {
    expect(fieldJobName({ storeNumber: '1473', reference: 'EM-1796408179995-7e179e' }, 'run-2')).toBe(
      'Store 1473 · Job EM-1796408179995-7e179e',
    )
  })
})

