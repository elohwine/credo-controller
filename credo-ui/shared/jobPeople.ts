/**
 * How people are offered on a job. Shared by the portal and the mobile app.
 */

import { roleLabel } from './orgPeople'

export type JobContact = {
  name: string
  phone: string
  contactScope?: 'internal' | 'external'
  /** A store is a client we serve, never someone who goes out on a job. */
  storeNumber?: string
}

export function jobContactOption(contact: JobContact): { value: string; label: string } {
  const scope = contact.contactScope === 'internal' ? 'internal' : 'external'
  const tag = scope === 'internal' ? 'on the team' : 'outside contact'
  return {
    value: `contact:${scope}:${contact.phone}`,
    label: `${contact.name} (${tag})`,
  }
}

export function parseJobContactSelection(selection: string): { scope: 'internal' | 'external'; phone: string } | null {
  if (!selection.startsWith('contact:')) return null
  const rest = selection.slice('contact:'.length)
  if (rest.startsWith('internal:')) return { scope: 'internal', phone: rest.slice('internal:'.length) }
  if (rest.startsWith('external:')) return { scope: 'external', phone: rest.slice('external:'.length) }
  return { scope: 'internal', phone: rest }
}

export const OUTSIDE_CONTACT_NEEDS_APP =
  'They are not in the app yet. An outside contact is not added to the team. They can receive the job assignment record once they have the app.'

/** Select value meaning "use the field worker chosen under Who does what". */
export const STAGE_ACTOR_CHOICE = 'stage-actor'

export const CHOOSE_FIELD_WORKER = 'Choose who goes out. Nobody is set up for field work under Who does what yet.'

/**
 * Whether the organisation already named someone to go out on jobs.
 * Mirrors the API rule in `field.assign`: the owner fallback is not an assignment.
 * `actorsView` is the response of `GET /api/organizations/{orgTenantId}/workflows/actors`.
 */
export function hasConfiguredFieldWorker(actorsView: unknown): boolean {
  return fieldWorkerStageSet(fieldJobStages(actorsView))
}

/** Same rule for a field workflow's stage list that a page has already loaded. */
export function fieldWorkerStageSet(stages: unknown): boolean {
  return Boolean(stageActorUserId(stages, 'assign_field_worker'))
}

/** Stage list of the field job workflow in a `/workflows/actors` response. */
export function fieldJobStages(actorsView: unknown): unknown[] {
  const workflows = Array.isArray((actorsView as any)?.workflows) ? (actorsView as any).workflows : []
  const field = workflows.find((workflow: any) => /field_execution|fept/i.test(String(workflow?.workflowType || '')))
  return Array.isArray(field?.stages) ? field.stages : []
}

/**
 * The person already chosen for a stage, or undefined when nobody is.
 * The owner fallback is not a choice, matching the API rule in `field.assign`.
 */
export function stageActorUserId(stages: unknown, stageAction: string): string | undefined {
  const list = Array.isArray(stages) ? stages : []
  const stage = list.find((item: any) => String(item?.stageAction || '').toLowerCase() === stageAction)
  const actor = stage?.actor
  if (!actor || actor.mode === 'owner_fallback' || actor.mode === 'unassigned') return undefined
  return actor.userId ? String(actor.userId) : actor.walletTenantId ? String(actor.walletTenantId) : undefined
}

/** Field job stages whose person can be left as already chosen. */
export const FIELD_WORKER_STAGE = 'assign_field_worker'
export const FIELD_CHECKER_STAGE = 'acknowledge_execution'

/** Label for the "already chosen" option that names the person, so nobody is picked blind. */
export function stageActorChoiceLabel(userId: string | undefined, members: OrgMemberNameSource[]): string {
  if (!userId) return 'Use the person already chosen'
  const member = members.find((item) => item.userId === userId)
  return member ? `${orgMemberName(member)} (already chosen)` : 'Use the person already chosen'
}

/**
 * Label for a stage actor choice. If no direct user is set, infer from role when there is
 * exactly one active person with that role.
 */
export function stageActorChoiceLabelForStage(
  stages: unknown,
  stageAction: string,
  members: OrgMemberNameSource[],
): string {
  const list = Array.isArray(stages) ? stages : []
  const stage = list.find((item: any) => String(item?.stageAction || '').toLowerCase() === stageAction)
  const actor = stage?.actor
  if (!actor) return 'Use the person already chosen'

  const direct = stageActorUserId(stages, stageAction)
  if (direct) return stageActorChoiceLabel(direct, members)

  const role = String(actor.role || '')
    .trim()
    .toLowerCase()
  if (!role || role === 'owner' || role === 'member') return 'Use the person already chosen'
  const matches = members.filter(
    (member) =>
      String(member.role || '')
        .trim()
        .toLowerCase() === role,
  )
  if (matches.length === 1) return `${orgMemberName(matches[0])} (already chosen)`

  return 'Use the person already chosen'
}

export interface OrgMemberNameSource {
  userId: string
  role?: string | null
  displayName?: string | null
  phone?: string | null
  status?: string
  invitePending?: boolean
}

/** An imported employee or an unanswered invitation cannot receive an app job. */
export function enrolledJobMembers<T extends OrgMemberNameSource>(members: T[]): T[] {
  return members.filter(
    (member) => Boolean(member.userId) && member.status === 'active' && member.invitePending === false,
  )
}

/**
 * The team member a picker chose, as their user id. Pickers that mark members with a `member:`
 * prefix (the phone's Move job) are read the same way as those that hold the bare id.
 */
export function selectedJobMember(selection: string, members: OrgMemberNameSource[]): string | undefined {
  if (!selection || selection === STAGE_ACTOR_CHOICE) return undefined
  const userId = selection.startsWith('member:') ? selection.slice('member:'.length).trim() : selection
  if (!enrolledJobMembers(members).some((member) => member.userId === userId)) {
    throw new Error('Choose an active member who has completed their invitation.')
  }
  return userId
}

/**
 * What both apps say after "Give them the job" or "Move job". The server answers `unchanged`
 * when that person already had the job; the office must hear that rather than see nothing happen.
 */
export function jobGivenFeedback(
  member: OrgMemberNameSource | undefined,
  result: { unchanged?: boolean } | undefined,
  firstAssignment: boolean,
): { tone: 'success' | 'info'; title: string; message: string } {
  const who = member ? orgMemberName(member) : 'The person you chose'
  if (result?.unchanged) {
    return {
      tone: 'info',
      title: 'No change',
      message: `${who} already has this job. If they cannot see it, check they sign in with the phone number on their team record.`,
    }
  }
  return {
    tone: 'success',
    title: firstAssignment ? 'Job given out' : 'Job moved',
    message: `${who} now has this job. Their job card is in their Inbox.`,
  }
}

/** What the office hears after choosing "Not assigned" on a job, on both apps. */
export function jobRemovedFeedback(
  previousName: string | undefined,
  result: { unchanged?: boolean; pauseReason?: string } | undefined,
): { tone: 'success' | 'info'; title: string; message: string } {
  if (result?.unchanged) {
    return { tone: 'info', title: 'No change', message: 'Nobody has this job.' }
  }
  const who = previousName || 'The worker'
  return {
    tone: 'success',
    title: 'Not assigned',
    message:
      result?.pauseReason === 'await_assignment'
        ? `${who} no longer has this job. It is back with the office: choose who does it.`
        : `${who} no longer has this job.`,
  }
}

/** A person's name for pickers: their name, else their phone, never a raw id when avoidable. */
export function orgMemberName(member: OrgMemberNameSource): string {
  const name = String(member.displayName || '').trim()
  const generic = !name || /^organization owner$/i.test(name)
  if (!generic) return name
  if (member.phone) return member.phone
  if (String(member.role || '').toLowerCase() === 'owner') return 'Organization owner'
  return `Team member · ${member.userId.slice(0, 6)}`
}

export function orgMemberLabel(member: OrgMemberNameSource): string {
  return `${orgMemberName(member)} (${roleLabel(String(member.role || 'member')).toLowerCase()})`
}

/** Pickers reject repeated values; imported contacts often share a phone number, so keep the first. */
export function uniqueOptions<T extends { value: string }>(options: T[]): T[] {
  const seen = new Set<string>()
  return options.filter((option) => {
    if (seen.has(option.value)) return false
    seen.add(option.value)
    return true
  })
}

/**
 * Who can go out or check the work: active team members who completed their invitation.
 */
export function jobPeopleOptions(members: OrgMemberNameSource[]): Array<{ value: string; label: string }> {
  return uniqueOptions(
    enrolledJobMembers(members).map((member) => ({ value: member.userId, label: orgMemberLabel(member) })),
  )
}

export const NOBODY_CHOSEN_YET = 'Nobody chosen yet. Pick someone below.'

/**
 * First choice of "Who goes out" / "Who checks the work": names the person the server would use
 * (`GET .../workflows/actors`, or the field job's stage list from it), or says nobody is chosen yet.
 * Value is always STAGE_ACTOR_CHOICE.
 */
export function stageActorOption(
  actorsViewOrStages: unknown,
  stageAction: string,
  members: OrgMemberNameSource[],
): { value: string; label: string } {
  const stages = Array.isArray(actorsViewOrStages) ? actorsViewOrStages : fieldJobStages(actorsViewOrStages)
  const label = stageActorChoiceLabelForStage(stages, stageAction, members)
  if (label !== 'Use the person already chosen' || stages.length === 0) return { value: STAGE_ACTOR_CHOICE, label }
  // Only going out needs a named person; any other step falls back to the owner.
  const owner = members.find((member) => String(member.role || '').toLowerCase() === 'owner')
  return {
    value: STAGE_ACTOR_CHOICE,
    label:
      stageAction === FIELD_WORKER_STAGE || !owner
        ? NOBODY_CHOSEN_YET
        : `${orgMemberName(owner)} (owner, until someone is chosen)`,
  }
}
