/**
 * The job list stays small when someone adds a large file to a step. On 2026-12-07 one 4.5 MB
 * photo made the 50-job list 3.6 MB and the Jobs screen stayed on "Loading jobs…" on both apps.
 * The list leaves the big file's body out; the job read on its own still carries it.
 */
import {
  hasOmittedStageFiles,
  keepLoadedStageFiles,
  STAGE_ATTACHMENT_LIST_INLINE_MAX,
  stageAttachmentsOf,
  withoutLargeStageFiles,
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
