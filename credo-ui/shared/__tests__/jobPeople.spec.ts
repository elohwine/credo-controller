import { jobGivenFeedback, selectedJobMember } from '../jobPeople'

const members = [
  { userId: 'u-admore', displayName: 'Admore Test', role: 'field_worker', status: 'active', invitePending: false },
  { userId: 'u-pending', displayName: 'Not Yet', role: 'field_worker', status: 'active', invitePending: true },
]

describe('who a job picker chose', () => {
  it('reads the bare id and the phone picker\'s "member:" value the same way', () => {
    expect(selectedJobMember('u-admore', members)).toBe('u-admore')
    expect(selectedJobMember('member:u-admore', members)).toBe('u-admore')
  })

  it('refuses someone who has not finished their invitation', () => {
    expect(() => selectedJobMember('member:u-pending', members)).toThrow(/completed their invitation/)
    expect(() => selectedJobMember('u-nobody', members)).toThrow(/completed their invitation/)
  })
})

describe('what the office hears after Give them the job / Move job', () => {
  it('names the person and whether the job was given out or moved', () => {
    expect(jobGivenFeedback(members[0], {}, true)).toEqual({
      tone: 'success',
      title: 'Job given out',
      message: 'Admore Test now has this job. Their job card is in their Inbox.',
    })
    expect(jobGivenFeedback(members[0], {}, false).title).toBe('Job moved')
  })

  it('says so when the person already had the job instead of staying silent', () => {
    const line = jobGivenFeedback(members[0], { unchanged: true }, false)
    expect(line.tone).toBe('info')
    expect(line.message).toMatch(/Admore Test already has this job/)
  })
})
