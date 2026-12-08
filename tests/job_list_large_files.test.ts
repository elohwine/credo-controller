import { readFileSync } from 'fs'
import { join } from 'path'
/**
 * The job list stays small when someone adds a large file to a step. On 2026-12-07 one 4.5 MB
 * photo made the 50-job list 3.6 MB and the Jobs screen stayed on "Loading jobs…" on both apps.
 * The list leaves the big file's body out; the job read on its own still carries it.
 */
import {
  hasOmittedStageFiles,
  keepLoadedStageFiles,
  LIST_INLINE_FILE_MAX,
  STAGE_ATTACHMENT_LIST_INLINE_MAX,
  stageAttachmentsOf,
  withoutLargeStageFiles,
  withoutListFiles,
} from '../src/config/stageAttachment'

const big = `data:image/jpeg;base64,${'A'.repeat(STAGE_ATTACHMENT_LIST_INLINE_MAX + 1)}`
const small = 'data:image/jpeg;base64,AAAA'
const file = (id: string, fileUri: string) => ({
  id,
  stage: 'BEFORE_EVIDENCE',
  kind: 'photo' as const,
  fileUri,
  mimeType: 'image/jpeg',
  sha256: id,
  addedBy: 'u1',
  addedAt: '2026-12-07T11:57:10.115Z',
})

describe('job list with a large step file', () => {
  const state = { workflowStage: 'BEFORE_EVIDENCE', stageAttachments: [file('big', big), file('small', small)] }

  it('leaves out only the large body and keeps every detail of the file', () => {
    const listed = withoutLargeStageFiles(state)
    const [bigFile, smallFile] = stageAttachmentsOf(listed)
    expect(bigFile).toMatchObject({ id: 'big', fileUri: '', fileOmitted: true, sha256: 'big', stage: 'BEFORE_EVIDENCE' })
    expect(smallFile).toEqual(file('small', small))
    expect(listed.workflowStage).toBe('BEFORE_EVIDENCE')
    expect(JSON.stringify(listed).length).toBeLessThan(2000)
    expect(hasOmittedStageFiles(listed)).toBe(true)
    // The saved job is not changed.
    expect(state.stageAttachments[0].fileUri).toBe(big)
  })

  it('returns a job with no large file as it is', () => {
    const plain = { stageAttachments: [file('small', small)] }
    expect(withoutLargeStageFiles(plain)).toBe(plain)
    expect(withoutLargeStageFiles(undefined)).toBeUndefined()
    expect(hasOmittedStageFiles(plain)).toBe(false)
  })

  it('keeps a file already read for the open job when the list refreshes', () => {
    const opened = { id: 'run-1', output: state }
    const refreshed = { id: 'run-1', status: 'paused', output: withoutLargeStageFiles(state) }
    const kept = keepLoadedStageFiles(refreshed, opened)
    expect(kept.status).toBe('paused')
    expect(stageAttachmentsOf(kept.output).map((item) => item.fileUri)).toEqual([big, small])
    expect(hasOmittedStageFiles(kept.output)).toBe(false)
    // Nothing read yet: the row stays as listed, so the screen reads the job.
    expect(keepLoadedStageFiles(refreshed, { output: refreshed.output })).toBe(refreshed)
  })
})

describe('job list leaves every photo out, the open job reads them once (2026-12-08)', () => {
  const photo = `data:image/jpeg;base64,${'B'.repeat(LIST_INLINE_FILE_MAX + 1)}`
  const state = {
    workflowStage: 'EVIDENCE_CAPTURED',
    evidenceBefore: { photoUri: photo, evidenceHash: 'h1', capturedAt: '2026-12-08T08:00:00Z' },
    evidence: [{ phase: 'after', photoUri: photo }],
    storeSignature: photo,
    stageAttachments: [file('mid', `data:image/jpeg;base64,${'C'.repeat(LIST_INLINE_FILE_MAX + 1)}`), file('small', small)],
    note: 'data:short',
  }

  it('blanks each inline file, lists where it was and keeps every other field', () => {
    const listed = withoutListFiles(state) as any
    expect(listed.evidenceBefore).toEqual({ photoUri: '', evidenceHash: 'h1', capturedAt: '2026-12-08T08:00:00Z' })
    expect(listed.evidence[0]).toEqual({ phase: 'after', photoUri: '' })
    expect(listed.storeSignature).toBe('')
    expect(listed.note).toBe('data:short')
    expect(listed.omittedFiles.sort()).toEqual(['evidence.0.photoUri', 'evidenceBefore.photoUri', 'storeSignature'])
    expect(stageAttachmentsOf(listed).map((item) => [item.fileUri, item.fileOmitted])).toEqual([
      ['', true],
      [small, undefined],
    ])
    expect(hasOmittedStageFiles(listed)).toBe(true)
    expect(JSON.stringify(listed).length).toBeLessThan(2500)
    expect(state.evidenceBefore.photoUri).toBe(photo)
  })

  it('puts the photos back from the job already opened when the list refreshes', () => {
    const refreshed = { id: 'run-2', status: 'paused', output: withoutListFiles(state) }
    const kept = keepLoadedStageFiles(refreshed, { output: state }) as any
    expect(kept.status).toBe('paused')
    expect(kept.output.evidenceBefore.photoUri).toBe(photo)
    expect(kept.output.evidence[0].photoUri).toBe(photo)
    expect(kept.output.storeSignature).toBe(photo)
    expect(kept.output.omittedFiles).toBeUndefined()
    expect(hasOmittedStageFiles(kept.output)).toBe(false)
    expect(keepLoadedStageFiles(refreshed, { output: refreshed.output })).toBe(refreshed)
  })
})

describe('a status chip that finds nothing among the newest jobs says so, on both apps', () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

  it('points to Show more jobs instead of only to clearing the filters', () => {
    const portal = read('credo-ui/portal/components/workflows/JobCardsBoard.tsx')
    const phone = read('credo-ui/mobile/pages/finance.tsx')
    expect(portal).toContain('The counts cover every job: choose Show more jobs to look further back')
    expect(phone).toContain('The counts cover every job: choose Show more jobs to look further back')
    // With every job loaded the old words stay.
    expect(portal).toContain('No jobs match these filters. Clear them to see more jobs.')
    expect(phone).toContain('Clear the filters to see the full list.')
  })
})
