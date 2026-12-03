import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { PRODUCT_NAME, editionHasPresetSetup, editionStaffCardSignsIn } from '../../src/config/productEdition'
import { DECIDER_ROLES, FIELD_ROLES, MONEY_ROLES } from './guideRoles'
import { SHOW_REQUEST_MENUS } from './requestCatalog'

/**
 * First-run guidance that follows the person, not the phone: progress is stored on the server per
 * account and cached here so tips do not flash while it loads. Both apps pass their own HTTP client.
 */

export type GuideKey =
  | 'welcome'
  | 'getting_started'
  | 'tip_inbox'
  | 'tip_records'
  | 'tip_network'
  | 'tip_scan'
  | 'tip_operations'
  | 'tip_org_settings'
  | 'tip_home'
  | 'tip_people'
  | 'tip_books'
  | 'tip_integrations'
  | 'tip_requests'
  | 'tip_documents'
  | 'records_seen'
  | 'device_signin'
  | 'next_use'
  | 'org_opened'
  | 'where_jobs'
  | 'invite_team'
  | 'connect_mailbox'
  | TourKey

/** Guided tours (see `tours.ts`). Kept with the other guides so Help resets them together. */
export type TourKey = 'tour_orientation' | 'tour_jobs' | 'tour_money' | 'tour_field' | 'tour_requests'

export const TOUR_KEYS: TourKey[] = ['tour_orientation', 'tour_jobs', 'tour_money', 'tour_field', 'tour_requests']

export type GuideStatus = 'done' | 'dismissed'

export interface GuideClient {
  get<T>(path: string): Promise<T>
  put<T>(path: string, body: unknown): Promise<T>
  post?<T>(path: string, body: unknown): Promise<T>
}

export interface GettingStartedOrg {
  orgTenantId: string
  orgName: string
}

export interface GettingStartedStatus {
  identityCard: boolean
  /** This account accepted an identity card. False when none was sent. */
  identityHeld?: boolean
  deviceSignIn: boolean
  /** A phone key that asks for fingerprint or face before a money step. */
  moneyConfirm?: boolean
  /** This person releases, pays out or records money in an organisation. */
  handlesMoney?: boolean
  organisation: boolean
  cardSaving: boolean
  /** An organisation sent this person a staff card they have not accepted yet. */
  staffCardWaiting?: (GettingStartedOrg & { offerId: string }) | null
  /** An organisation this person runs whose setup questions are not answered yet. */
  setupToFinish?: GettingStartedOrg | null
  /** An organisation this person can open (owner or admin). The guide ends by switching into it. */
  orgToOpen?: GettingStartedOrg | null
  /** The organisation this person works in, and the role they hold there. */
  workplace?: (GettingStartedOrg & { role: string }) | null
  /** Their practice job, once they have started one. */
  practice?: { runId: string; done: boolean } | null
}

export interface HolderSettings {
  autoSaveCards: boolean
}

export const GUIDE_PATHS = {
  guides: '/api/wallet/credentials/guides',
  gettingStarted: '/api/wallet/credentials/getting-started',
  holderSettings: '/api/wallet/credentials/holder-settings',
}

export type TipKey = Exclude<
  GuideKey,
  'welcome' | 'getting_started' | 'records_seen' | 'device_signin' | 'next_use' | 'org_opened' | 'where_jobs' | 'invite_team' | 'connect_mailbox' | TourKey
>

const SIGN_IN_SESSION = 'credoSignInSession'
const GUIDES_HIDDEN_FOR = 'credoGuidesHiddenFor'

/** A new sign-in. "Not now" only hides the guide until the next one. */
export function beginGuideSession(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(SIGN_IN_SESSION, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  } catch {
    /* the guide still shows */
  }
}

/** Hides the getting-started guide until the next sign-in. Finished steps stay finished. */
export function hideGuidesThisSignIn(): void {
  if (typeof window === 'undefined') return
  try {
    if (!window.localStorage.getItem(SIGN_IN_SESSION)) beginGuideSession()
    window.localStorage.setItem(GUIDES_HIDDEN_FOR, window.localStorage.getItem(SIGN_IN_SESSION) || '')
  } catch {
    /* the guide stays up */
  }
}

/** The guide is on. It stays on until the person chooses Do not show again after the steps are finished. */
export function guidesAreShowing(): boolean {
  return snapshot.guideMode !== false
}

export function guidesHiddenThisSignIn(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const session = window.localStorage.getItem(SIGN_IN_SESSION)
    return Boolean(session) && window.localStorage.getItem(GUIDES_HIDDEN_FOR) === session
  } catch {
    return false
  }
}

export function clearGuideHide(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(GUIDES_HIDDEN_FOR)
  } catch {
    /* it shows again on the next sign-in anyway */
  }
}

/** One short line per section: what this place is for and the one thing to do first. */
export const TIP_COPY: Record<TipKey, { title: string; body: string }> = {
  tip_inbox: {
    title: 'Everything that needs you lands here',
    body: 'New cards, tasks and requests wait here until you decide. Nothing is shared without your tap.',
  },
  tip_records: {
    title: 'Your saved cards and records',
    body: 'Cards you accept are kept here. Open one to see who issued it and when it expires.',
  },
  tip_network: {
    title: 'Organisations you work with',
    body: 'Find an organisation to see what it offers, or switch to one you belong to.',
  },
  tip_scan: {
    title: 'Scan to receive or share',
    body: `Point the camera at a QR code from ${PRODUCT_NAME}. You will always see who is asking before anything is shared.`,
  },
  tip_operations: editionHasPresetSetup()
    ? {
        title: 'Every job in one place',
        body: 'New, imported and emailed jobs all land here. Open one to assign it, follow its timeline and sign it off.',
      }
    : {
        title: 'Work in progress',
        body: 'Quotes, invoices, payments and jobs for the account in use are kept together here.',
      },
  tip_org_settings: editionHasPresetSetup()
    ? {
        title: 'Your organisation settings',
        body: 'Jobs, the team and money are already set up. The checklist shows what is left.',
      }
    : {
        title: 'Set up your organisation',
        body: 'Answer a few short questions and we prepare the rest. The checklist shows what is left.',
      },
  tip_home: {
    title: 'Start here',
    body: 'The things you do most are at the top. Anything waiting for you is in Inbox. Help & Feedback lists where everything is.',
  },
  tip_people: {
    title: 'Your team',
    body: SHOW_REQUEST_MENUS
      ? 'Add people, see who has accepted their staff card, and open payroll and time off from here.'
      : 'Add people, see who has accepted their staff card, and open payroll from here.',
  },
  tip_books: {
    title: 'Books and reports',
    body: 'Reports, the bank and accounts for your organisation. Only people who handle money see this.',
  },
  tip_integrations: {
    title: 'Connect what you already use',
    body: 'Xero, SenseHR and the jobs mailbox connect here. Each card says whether it is working. Move one job at a time.',
  },
  tip_requests: {
    title: 'Requests you made',
    body: 'Leave, expenses, purchases and advances are here. Open one to see who has it now.',
  },
  tip_documents: {
    title: 'Your documents',
    body: 'Payslips and letters from the organisations you work for are kept here. Open one to read or save it.',
  },
}

export { FIELD_ROLES, MONEY_ROLES, DECIDER_ROLES }

/** The tip for a section in words that fit the person's role in the organisation in use. */
export function tipCopyFor(tip: TipKey, role?: string | null): { title: string; body: string } {
  const value = String(role || '').toLowerCase()
  if (tip === 'tip_operations' && value) {
    if (FIELD_ROLES.has(value)) {
      return { title: 'Your jobs', body: 'Jobs assigned to you are here. Open one to start it, add photos and mark it done.' }
    }
    if (MONEY_ROLES.has(value)) {
      return { title: 'Money waiting for you', body: 'Payouts to release, supplier bills to pay and payments coming in. Each one opens its history.' }
    }
    if (DECIDER_ROLES.has(value)) {
      return { title: 'Work to check', body: 'Jobs to sign off and requests to decide. You confirm with your staff card.' }
    }
  }
  if (tip === 'tip_home' && FIELD_ROLES.has(value)) {
    return { title: 'Your day starts here', body: 'Jobs given to you are under Operations. Anything waiting for you is in Inbox.' }
  }
  if (tip === 'tip_books' && MONEY_ROLES.has(value)) {
    return { title: 'Your reports and accounts', body: 'Reports, the bank and accounts. Open a line to see where it came from.' }
  }
  return TIP_COPY[tip]
}

/** Every section tip, in the order a person meets them. Both apps reset these in "Show guides again". */
export const SECTION_TIP_KEYS: GuideKey[] = [
  'tip_inbox',
  'tip_records',
  'tip_network',
  'tip_scan',
  'tip_operations',
  'tip_org_settings',
  'tip_home',
  'tip_people',
  'tip_books',
  'tip_integrations',
  'tip_requests',
  'tip_documents',
]

type Progress = Partial<Record<GuideKey, GuideStatus>>
interface Snapshot {
  account: string | null
  ready: boolean
  progress: Progress
  guideMode: boolean
}

interface GuideCache {
  progress: Progress
  guideMode: boolean
}

const CACHE_PREFIX = 'credoGuides:'
const listeners = new Set<() => void>()
let snapshot: Snapshot = { account: null, ready: false, progress: {}, guideMode: true }
let loading: string | null = null

function emit(next: Snapshot) {
  snapshot = next
  listeners.forEach((listener) => listener())
}

function readCache(account: string): GuideCache | null {
  try {
    const raw = window.localStorage.getItem(CACHE_PREFIX + account)
    if (!raw) return null
    const parsed = JSON.parse(raw) as GuideCache | Progress
    if (parsed && typeof parsed === 'object' && 'progress' in parsed) {
      return { progress: parsed.progress || {}, guideMode: parsed.guideMode !== false }
    }
    return { progress: parsed as Progress, guideMode: true }
  } catch {
    return null
  }
}

function writeCache(account: string, progress: Progress, guideMode: boolean) {
  try {
    window.localStorage.setItem(CACHE_PREFIX + account, JSON.stringify({ progress, guideMode }))
  } catch {
    /* storage full or blocked: the server copy still counts */
  }
}

function fromServer(value: unknown): Progress {
  const guides = (value as { guides?: Record<string, { status?: GuideStatus }> })?.guides || {}
  const progress: Progress = {}
  for (const [key, state] of Object.entries(guides)) {
    if (state?.status === 'done' || state?.status === 'dismissed') progress[key as GuideKey] = state.status
  }
  return progress
}

let guideRevision = 0

export async function loadGuides(client: GuideClient, account: string) {
  if (loading === account) return
  loading = account
  const revisionAtStart = guideRevision
  try {
    const loaded = await client.get<{ guides?: Record<string, { status?: GuideStatus }>; guideMode?: boolean }>(GUIDE_PATHS.guides)
    const progress = fromServer(loaded)
    const guideMode = loaded?.guideMode !== false
    // A guide marked while this load was in flight is newer than the server copy.
    if (guideRevision !== revisionAtStart) return
    writeCache(account, progress, guideMode)
    if (snapshot.account === account) emit({ account, ready: true, progress, guideMode })
  } catch {
    // Offline or signed out: keep the cache. With no cache, stay quiet rather than repeat guides.
    if (snapshot.account === account && !snapshot.ready) emit({ ...snapshot, ready: Boolean(readCache(account)) })
  } finally {
    if (loading === account) loading = null
  }
}

export async function markGuide(
  client: GuideClient,
  account: string,
  key: GuideKey,
  status: GuideStatus | 'reset',
) {
  guideRevision += 1
  const progress = { ...(snapshot.account === account ? snapshot.progress : {}) }
  const guideMode = snapshot.account === account ? snapshot.guideMode : true
  if (status === 'reset') delete progress[key]
  else progress[key] = status
  writeCache(account, progress, guideMode)
  emit({ account, ready: true, progress, guideMode })
  try {
    await client.put(`${GUIDE_PATHS.guides}/${key}`, { status })
  } catch {
    /* kept locally; the next load reconciles with the server */
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const serverSnapshot: Snapshot = { account: null, ready: false, progress: {}, guideMode: true }

export function useGuides(client: GuideClient | null, account: string | null) {
  const state = useSyncExternalStore(subscribe, () => snapshot, () => serverSnapshot)

  useEffect(() => {
    if (!client || !account) return
    if (snapshot.account !== account) {
      const cached = readCache(account)
      emit({ account, ready: Boolean(cached), progress: cached?.progress || {}, guideMode: cached?.guideMode !== false })
    }
    void loadGuides(client, account)
  }, [client, account])

  const current = state.account === account ? state : serverSnapshot

  const mark = useCallback(
    async (key: GuideKey, status: GuideStatus | 'reset') => {
      if (!account || !client) return
      await markGuide(client, account, key, status)
    },
    [client, account],
  )

  const setGuideMode = useCallback(
    async (on: boolean) => {
      if (!account || !client) return
      guideRevision += 1
      const progress = snapshot.account === account ? snapshot.progress : {}
      writeCache(account, progress, on)
      emit({ account, ready: true, progress, guideMode: on })
      if (on) clearGuideHide()
      try {
        await client.put(`${GUIDE_PATHS.guides}/guide_mode`, { status: on ? 'done' : 'dismissed' })
      } catch {
        /* kept locally; the next load reconciles with the server */
      }
    },
    [client, account],
  )

  return {
    ready: current.ready,
    /** On until this person turns guides off. */
    guideMode: current.guideMode !== false,
    /** True when this guide should not be shown again. Unknown until ready, so nothing flashes. */
    isDone: (key: GuideKey) => !current.ready || Boolean(current.progress[key]),
    mark,
    setGuideMode,
  }
}

/** Real account state behind the checklist. Returns null until it loads. */
export async function loadGettingStarted(client: GuideClient): Promise<GettingStartedStatus | null> {
  try {
    const value = await client.get<GettingStartedStatus>(GUIDE_PATHS.gettingStarted)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

/** Sent when inbox items change outside the checklist (a card accepted or saved automatically). */
export const INBOX_CHANGED_EVENT = 'credentis:inbox-changed'

export function announceInboxChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(INBOX_CHANGED_EVENT))
}

/** True when every listed step is done. The portal list omits phone sign-in. */
export function checklistMarkedDone(stepIds: ChecklistStep[], status: ChecklistStatus): boolean {
  const finished = stepIds.every((id) => Boolean(status[id]))
  return finished
}

export type ChecklistStep = keyof ChecklistStatus

/**
 * Phone security steps stay up after the shared checklist is closed, until each is turned on or the
 * prompt is dismissed. Returns the steps still open; empty when there is nothing to show.
 */
export function phoneSecurityStepsStillOpen(
  server: GettingStartedStatus,
  input: { deviceLogin: boolean; devicePromptDone: boolean },
): ChecklistStep[] {
  if (input.devicePromptDone) return []
  const steps = phoneSecuritySteps(server, input.deviceLogin)
  const done: Partial<Record<ChecklistStep, boolean>> = { deviceSignIn: server.deviceSignIn, moneyConfirm: Boolean(server.moneyConfirm) }
  return steps.some((step) => !done[step]) ? steps : []
}

/**
 * Phone security steps still to do, in order: sign in with the phone, then (for people who handle
 * money) fingerprint or face on money steps. Phone only; the portal never shows them.
 */
export function phoneSecuritySteps(server: GettingStartedStatus, withDevice: boolean): ChecklistStep[] {
  if (!withDevice || !server.identityCard) return []
  const steps: ChecklistStep[] = ['deviceSignIn']
  if (server.handlesMoney) steps.push('moneyConfirm')
  return steps
}

/** Server state plus progress only the app knows, such as having looked at Records. */
export interface ChecklistStatus extends Omit<GettingStartedStatus, 'staffCardWaiting' | 'setupToFinish' | 'orgToOpen' | 'moneyConfirm' | 'handlesMoney' | 'workplace' | 'practice' | 'identityHeld'> {
  /** Ticked once this phone confirms money steps with fingerprint or face. */
  moneyConfirm: boolean
  records: boolean
  /** Ticked when no organisation is waiting on this person's setup answers. */
  orgSetup: boolean
  /** Ticked when no staff card is waiting for this person. */
  staffCard: boolean
  /** Ticked when this person chose to keep cards only, with no organisation. */
  nextUse: boolean
  /** Ticked when there is no organisation to open, or this person already opened it from the guide. */
  openOrg: boolean
  /** Ticked when the practice job is finished. */
  practiceJob: boolean
  /** Ticked when the person has seen where their real jobs arrive. */
  whereJobs: boolean
  /** Ticked when an owner or admin has seen which organisation they are in. */
  youAreIn: boolean
  /** Ticked when the person has opened the team page. */
  inviteTeam: boolean
  /** Ticked when the person has opened Integrations. */
  connectMailbox: boolean
}

export interface ChecklistChoice {
  id: string
  label: string
}

export interface ChecklistCopy {
  title: string
  detail: string
  action: string
  /** Replaces the single action when the step is a choice. Value first, then the action. */
  choices?: ChecklistChoice[]
}

/**
 * The steps this person sees, in order. Until the identity card is accepted, that is the only step.
 * After it, saving other cards is a choice, then Records, then either a waiting staff card, unfinished
 * organisation setup, or what they want to do next. An organisation is never required.
 * `withDevice` adds phone sign-in (phone only).
 */
export function checklistFor(
  server: GettingStartedStatus,
  local: { records: boolean; withDevice: boolean; nextUse: boolean; orgOpened?: boolean },
): { status: ChecklistStatus; steps: ChecklistStep[]; copy: Partial<Record<ChecklistStep, ChecklistCopy>> } {
  const status: ChecklistStatus = {
    identityCard: server.identityCard,
    deviceSignIn: server.deviceSignIn,
    moneyConfirm: Boolean(server.moneyConfirm),
    organisation: server.organisation,
    cardSaving: server.cardSaving,
    records: local.records,
    orgSetup: !server.setupToFinish,
    staffCard: !server.staffCardWaiting,
    nextUse: local.nextUse || server.organisation,
    openOrg: !server.orgToOpen || Boolean(local.orgOpened),
    practiceJob: false,
    whereJobs: false,
    youAreIn: false,
    inviteTeam: false,
    connectMailbox: false,
  }
  const copy: Partial<Record<ChecklistStep, ChecklistCopy>> = {}
  if (!server.identityCard) {
    return { status, steps: ['identityCard'], copy }
  }
  // identityCard is also true when none was sent. That member accepts a staff card, not an identity card.
  const identityNotHeld = editionStaffCardSignsIn() && !server.identityHeld
  const steps: ChecklistStep[] = [
    ...(identityNotHeld ? [] : ['identityCard' as const]),
    'cardSaving',
    'records',
    ...phoneSecuritySteps(server, local.withDevice),
  ]
  if (identityNotHeld) {
    copy.cardSaving = {
      ...CHECKLIST_COPY.cardSaving,
      detail:
        'You accept each card yourself, including your staff card. If you turn this on, receipts, staff cards and records are saved the next time you open Inbox. Tasks, bills, payment requests and requests to share still wait for you.',
    }
  }
  if (server.staffCardWaiting) {
    steps.push('staffCard')
    copy.staffCard = {
      title: `Accept your staff card from ${server.staffCardWaiting.orgName}`,
      detail: 'It shows you work there and lets you confirm the steps you handle. It is waiting in Inbox.',
      action: 'Show card',
    }
  } else if (server.setupToFinish) {
    steps.push('orgSetup')
    copy.orgSetup = {
      title: `Finish setting up ${server.setupToFinish.orgName}`,
      detail: 'A few short questions decide which work it runs. You can stop and come back.',
      action: 'Continue',
    }
  } else if (server.orgToOpen) {
    // Last: the person belongs to an organisation they can open and is still in their own space.
    steps.push('openOrg')
    copy.openOrg = {
      title: `Open ${server.orgToOpen.orgName}`,
      detail: `You are in your own space. Your team's jobs, people and money are in ${server.orgToOpen.orgName}. Switch to it now. You can switch back from the menu.`,
      action: 'Open it',
    }
  } else if (!server.organisation) {
    steps.push('nextUse')
  }
  return { status, steps, copy }
}

const FIELD_GUIDE_ROLES = new Set(['field_worker', 'worker', 'technician', 'member'])
const OFFICE_GUIDE_ROLES = new Set(['owner', 'admin', 'dispatcher', 'supervisor', 'manager'])

/**
 * The guide this person sees. A field worker is shown their staff card, then a practice job, then
 * where real jobs arrive. An owner or admin is shown the organisation they are in, the practice job,
 * then inviting the team and connecting the jobs mailbox. Everyone else keeps the general list.
 */
export function guidePathFor(
  server: GettingStartedStatus,
  local: { records: boolean; withDevice: boolean; nextUse: boolean; orgOpened?: boolean; whereJobs?: boolean; inviteTeam?: boolean; connectMailbox?: boolean },
  context: { inOrg: boolean } = { inOrg: false },
): { status: ChecklistStatus; steps: ChecklistStep[]; copy: Partial<Record<ChecklistStep, ChecklistCopy>> } {
  const base = checklistFor(server, local)
  const role = String(server.workplace?.role || '').toLowerCase()
  const name = server.workplace?.orgName
  if (!server.identityCard || !name) return base

  if (FIELD_GUIDE_ROLES.has(role)) {
    const steps = base.steps.filter((step) => step !== 'openOrg' && step !== 'nextUse')
    steps.push('practiceJob', 'whereJobs')
    return {
      status: {
        ...base.status,
        practiceJob: Boolean(server.practice?.done),
        whereJobs: Boolean(local.whereJobs),
      },
      steps,
      copy: {
        ...base.copy,
        practiceJob: {
          title: 'Try a practice job',
          detail: 'A sample job lands in your inbox. Start it, arrive, take the photos and mark it done. Nothing is billed or paid.',
          action: server.practice && !server.practice.done ? 'Continue' : 'Start',
        },
        whereJobs: {
          title: 'Where your real jobs arrive',
          detail: 'Jobs given to you wait in Inbox. The list of your jobs is under Operations.',
          action: 'Show me',
        },
      },
    }
  }

  if (OFFICE_GUIDE_ROLES.has(role)) {
    const steps = base.steps.filter((step) => step !== 'openOrg' && step !== 'nextUse')
    if (!server.staffCardWaiting && !server.setupToFinish) steps.push('youAreIn')
    steps.push('practiceJob', 'inviteTeam', 'connectMailbox')
    return {
      status: {
        ...base.status,
        youAreIn: Boolean(local.orgOpened),
        practiceJob: Boolean(server.practice?.done),
        inviteTeam: Boolean(local.inviteTeam),
        connectMailbox: Boolean(local.connectMailbox),
      },
      steps,
      copy: {
        ...base.copy,
        youAreIn: {
          title: `You are in ${name}`,
          detail: context.inOrg
            ? 'This is your team\'s space. Your own cards and requests are one tap away, under Switch.'
            : `Your team's jobs, people and money are in ${name}. Open it from the menu. Your own cards stay one tap away.`,
          action: context.inOrg ? 'Show me' : 'Open it',
        },
        practiceJob: {
          title: 'Try a practice job',
          detail: 'A sample job lands in your inbox, the same steps a field worker walks. Nothing is billed, paid or counted.',
          action: server.practice && !server.practice.done ? 'Continue' : 'Start',
        },
        inviteTeam: {
          title: 'Invite your team',
          detail: 'Add the people who do the jobs. They get a staff card, and their jobs arrive in Inbox.',
          action: 'Open team',
        },
        connectMailbox: {
          title: 'Connect the jobs mailbox',
          detail: 'Emails to the jobs mailbox become jobs. Connect it under Integrations.',
          action: 'Open Integrations',
        },
      },
    }
  }

  return base
}

/** The sentence shown when sign-in cannot find the card this edition uses. */
export function signInMissingCardMessage(message: string): string {
  if (!/does not hold|identity card/i.test(message)) return message
  return editionStaffCardSignsIn()
    ? 'Accept your staff card in Inbox, then try again.'
    : 'Accept your identity card in Inbox, then try again.'
}

export const CHECKLIST_COPY: Record<ChecklistStep, ChecklistCopy> = {
  staffCard: {
    title: 'Accept your staff card',
    detail: 'It shows you work there and lets you confirm the steps you handle. It is waiting in Inbox.',
    action: 'Show card',
  },
  orgSetup: {
    title: 'Finish setting up your organisation',
    detail: 'A few short questions decide which work it runs. You can stop and come back.',
    action: 'Continue',
  },
  identityCard: {
    title: 'Accept your identity card',
    detail: 'It is waiting in Inbox. You need it to sign in with your phone and to prove who you are.',
    action: 'Show card',
  },
  records: {
    title: 'Find it in Records',
    detail: 'Saved cards live in Records. Open yours to see who issued it and what it holds.',
    action: 'Open Records',
  },
  deviceSignIn: {
    title: 'Sign in with this phone',
    detail: 'Next time, use your fingerprint, face or screen lock instead of typing your PIN. It only works on this phone.',
    action: 'Turn on',
  },
  moneyConfirm: {
    title: 'Confirm money with your fingerprint',
    detail: 'Before money is released, paid out or recorded, this phone asks for your fingerprint or face. Someone with only your PIN cannot do it.',
    action: 'Turn on',
  },
  organisation: {
    title: 'Start an organisation',
    detail: 'Only if you want to run one. You can keep cards here without it.',
    action: 'Start',
  },
  openOrg: {
    title: 'Open your organisation',
    detail: 'You are in your own space. Your team\'s jobs, people and money are in your organisation. Switch to it now. You can switch back from the menu.',
    action: 'Open it',
  },
  nextUse: {
    title: 'What do you want to do?',
    detail: 'You can keep cards here with no organisation. Or find a business to ask for a service, or start an organisation.',
    action: 'Choose',
    choices: [
      { id: 'keep', label: 'Just my cards' },
      { id: 'find', label: 'Find a business' },
      { id: 'start', label: 'Start an organisation' },
    ],
  },
  practiceJob: {
    title: 'Try a practice job',
    detail: 'A sample job lands in your inbox. Nothing is billed, paid or counted.',
    action: 'Start',
  },
  whereJobs: {
    title: 'Where your real jobs arrive',
    detail: 'Jobs given to you wait in Inbox. The list of your jobs is under Operations.',
    action: 'Show me',
  },
  youAreIn: {
    title: 'You are in your organisation',
    detail: 'This is your team\'s space. Your own cards and requests are one tap away, under Switch.',
    action: 'Got it',
  },
  inviteTeam: {
    title: 'Invite your team',
    detail: 'Add the people who do the jobs. They get a staff card, and their jobs arrive in Inbox.',
    action: 'Open team',
  },
  connectMailbox: {
    title: 'Connect the jobs mailbox',
    detail: 'Emails to the jobs mailbox become jobs. Connect it under Integrations.',
    action: 'Open Integrations',
  },
  cardSaving: {
    title: 'Save some cards for you?',
    detail: 'You accept each card yourself, including your identity card. If you turn this on, receipts, staff cards and records are saved the next time you open Inbox. Tasks, bills, payment requests and requests to share still wait for you.',
    action: 'Choose',
    choices: [
      { id: 'on', label: 'Turn on' },
      { id: 'off', label: 'Not now' },
    ],
  },
}
