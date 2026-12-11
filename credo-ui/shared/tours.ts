import type { TipKey, TourKey } from './guides'
import { FIELD_ROLES, MONEY_ROLES } from './guideRoles'
import { SHOW_REQUEST_MENUS } from './requestCatalog'

/**
 * Short guided tours that point at the real controls. One definition for both apps: the words and
 * the order are the same, only where the control sits differs. A step whose control is not on the
 * screen is left out when the tour starts, never shown floating.
 */

export type TourSurface = 'portal' | 'phone'

export interface TourContext {
  surface: TourSurface
  /** Working in an organisation (not the personal account). */
  inOrg: boolean
  role?: string | null
}

export interface TourStepDef {
  /** Matches `data-tour="…"` on the control. */
  target: string
  title: string
  body: string
  /** Replaces `body` on the phone, where the control looks different. */
  phoneBody?: string
  only?: TourSurface
}

export interface TourDef {
  key: TourKey
  /** The button in Help. */
  label: string
  summary: string
  /** Page the tour runs on; none means any page. */
  page?: Record<TourSurface, string>
  who: (context: TourContext) => boolean
  steps: TourStepDef[]
}

export interface TourStep {
  target: string
  title: string
  body: string
}

/** People who book, assign and follow jobs for the office. */
export const OFFICE_ROLES = new Set(['owner', 'admin', 'dispatcher', 'supervisor', 'manager'])

const roleOf = (context: TourContext) => String(context.role || '').toLowerCase()

export const TOURS: TourDef[] = [
  {
    key: 'tour_orientation',
    label: 'Show me around',
    summary: 'The menu, Inbox, switching account and where Help is.',
    who: () => true,
    steps: [
      {
        target: 'menu',
        title: 'The menu',
        body: 'Every section is here. When the menu is folded to icons, point at it to open it.',
        phoneBody: 'Move between Home, your work, Inbox and Network from this bar.',
      },
      {
        target: 'inbox',
        title: 'Inbox',
        body: 'Jobs given to you, including a practice job, land here. The number shows how many are new.',
      },
      {
        target: 'scan',
        title: 'Scan',
        body: 'Scan a QR code to receive a card or share one. You always see who is asking first.',
        only: 'phone',
      },
      {
        target: 'account',
        title: 'Working as',
        body: 'This says Working as and the organisation, or Your own space. Switch between them here.',
      },
      {
        target: 'help',
        title: 'Help',
        body: 'Help & Feedback lists where everything is, and can show you these tours again.',
        phoneBody: 'Settings and Help & Feedback open from here. Help can show you these tours again.',
      },
    ],
  },
  {
    key: 'tour_jobs',
    label: 'Jobs',
    summary: 'Adding a job, the jobs mailbox, the list and finding a job.',
    page: { portal: '/finance/job-cards', phone: '/finance?tab=field' },
    who: (context) => context.inOrg && OFFICE_ROLES.has(roleOf(context)),
    steps: [
      {
        target: 'new-job',
        title: 'Add a job',
        body: 'Type a job in yourself. Jobs from the jobs mailbox and from imports arrive on their own.',
      },
      {
        target: 'jobs-mailbox',
        title: 'Jobs from email',
        body: 'Emails sent to the jobs mailbox become jobs. Last sync shows when it was last read, in the mailbox\'s time.',
      },
      {
        target: 'jobs-display',
        title: 'List or cards',
        body: 'Switch between a table and cards. The counts beside the filter show how many jobs are in each state.',
        phoneBody: 'Switch between cards and a table. The same jobs are in both.',
      },
      {
        target: 'jobs-filters',
        title: 'Find a job',
        body: 'Show only the jobs in one state, such as waiting for someone or needing attention.',
      },
      {
        target: 'job-list',
        title: 'Open a job',
        body: 'Open a job to see its progress, who did each step, and the emails about it.',
      },
    ],
  },
  {
    key: 'tour_money',
    label: 'Money',
    summary: 'Money in, money out, books and integrations.',
    page: { portal: '/finance?tab=ar', phone: '/finance?tab=ar' },
    who: (context) => context.inOrg && (['owner', 'admin'].includes(roleOf(context)) || MONEY_ROLES.has(roleOf(context))),
    steps: [
      {
        target: 'money-in',
        title: 'Money in',
        body: 'Invoices, pay links and payments from clients. Open a line to see where it came from.',
      },
      {
        target: 'money-out',
        title: 'Money out',
        body: 'Supplier bills and payouts waiting to be paid or released.',
      },
      {
        target: 'pay-link',
        title: 'Ask for a payment',
        body: 'Request payment sends the client a pay link. A supplier bill is recorded under Money out.',
      },
      {
        target: 'books',
        title: 'Books and reports',
        body: 'Reports, the bank and accounts for your organisation.',
      },
      {
        target: 'integrations',
        title: 'Integrations',
        body: 'Xero, SenseHR and the jobs mailbox connect here. Each card says whether it is working.',
      },
    ],
  },
  {
    key: 'tour_field',
    label: 'Your jobs',
    summary: 'Where your jobs arrive and how to work through one.',
    page: { portal: '/finance/job-cards', phone: '/finance?tab=field' },
    who: (context) => context.inOrg && FIELD_ROLES.has(roleOf(context)),
    steps: [
      {
        target: 'inbox',
        title: 'New work for you',
        body: 'A job or a step given to you arrives in Inbox.',
      },
      {
        target: 'jobs',
        title: 'Your jobs',
        body: 'Every job given to you is kept here.',
      },
      {
        target: 'job-list',
        title: 'Jobs given to you',
        body: 'Every job given to you is in this list. Open one to work through it.',
      },
      {
        target: 'job-sheet',
        title: 'The steps on a job',
        body: 'Say when you arrive, then do the on-site check: the site, the safety check and the before photos, all before the job starts. Add receipts and after photos, then mark it done. A practice job uses these same steps.',
      },
    ],
  },
  {
    key: 'tour_requests',
    label: 'Requests',
    summary: 'Asking for leave or an expense, and following what you asked for.',
    page: { portal: '/', phone: '/' },
    who: (context) => SHOW_REQUEST_MENUS && !context.inOrg,
    steps: [
      {
        target: 'make-request',
        title: 'Make a request',
        body: 'Ask your organisation for time off, an expense, a purchase or an advance.',
        only: 'phone',
      },
      {
        target: 'inbox',
        title: 'Who has it now',
        body: 'A request that needs a decision also waits in Inbox, with the person it is waiting for.',
        only: 'portal',
      },
      {
        target: 'my-requests',
        title: 'My requests',
        body: 'Everything you asked for. Each request shows who has it now.',
      },
      {
        target: 'my-documents',
        title: 'My documents',
        body: 'Payslips and letters from the organisations you work for.',
      },
    ],
  },
]

/** Which tour a section tip's "Show me" opens, first match for the person's role. */
const TIP_TOURS: Partial<Record<TipKey, TourKey[]>> = {
  tip_home: ['tour_orientation'],
  tip_inbox: ['tour_orientation'],
  tip_operations: ['tour_jobs', 'tour_field'],
  tip_books: ['tour_money'],
  tip_integrations: ['tour_money'],
  tip_requests: ['tour_requests'],
}

/** One glowing step from the getting-started guide. Same ring as the tours. */
export const GUIDE_HIGHLIGHTS = {
  account: {
    target: 'account',
    title: 'Working as',
    body: 'This says Working as and the organisation, or Your own space. Switch here. Your own cards stay one tap away.',
  },
  inbox: {
    target: 'inbox',
    title: 'Inbox',
    body: 'Jobs given to you wait here. A practice job is marked Practice. Open it and walk the steps.',
  },
  practice: {
    target: 'practice-card',
    title: 'Your practice job',
    body: 'Open this card. Nothing is billed or paid. The steps are the same as a real job.',
  },
  sheet: {
    target: 'practice-job',
    title: 'Practice job',
    body: 'Walk these steps. Nothing is billed, paid or reported. A real job uses the same ones.',
  },
  team: {
    target: 'team',
    title: 'Your team',
    body: 'Add the people who do the jobs. They get a staff card, and their jobs arrive in Inbox.',
  },
  mailbox: {
    target: 'integrations',
    title: 'The jobs mailbox',
    body: 'Integrations is where the jobs mailbox is connected. Sign in as the mailbox. Emails to it become jobs.',
  },
  tapOpen: {
    target: 'job-alert',
    title: 'Tap to open',
    body: 'A new job is waiting. Tap the card to open it and do the step.',
  },
}

/** First time a section opens, point at the control on that page. */
export const SECTION_GLOWS: Partial<Record<TipKey, { target: string; title: string; body: string }>> = {
  tip_home: GUIDE_HIGHLIGHTS.account,
  tip_inbox: GUIDE_HIGHLIGHTS.inbox,
  tip_people: GUIDE_HIGHLIGHTS.team,
  tip_integrations: GUIDE_HIGHLIGHTS.mailbox,
  tip_scan: {
    target: 'scan',
    title: 'Scan',
    body: 'Point the camera at a QR code. You see who is asking before anything is shared.',
  },
}

/**
 * True only when an unread inbox row is a real actionable field-job step (or practice job step)
 * that the person opens to do a step — never a wallet card offer ("Job assignment record"),
 * never a read-only job-completion update, and never a finished item.
 */
export function isActionableJobAlertRow(input: {
  isNew: boolean
  title?: string
  sourceType?: string
  isRecordOffer?: boolean
  isJobUpdate?: boolean
  isActionableJobStep?: boolean
}): boolean {
  if (!input.isNew) return false
  if (input.isRecordOffer || input.isJobUpdate) return false
  const src = String(input.sourceType || '').toLowerCase()
  if (
    src === 'workflow_vc_offer' ||
    src === 'workflow_update' ||
    src === 'credential_offer' ||
    src === 'org_employee' ||
    src === 'platform_identity'
  ) {
    return false
  }
  const title = String(input.title || '')
  if (/^job assignment record\b/i.test(title)) return false
  if (typeof input.isActionableJobStep === 'boolean') return input.isActionableJobStep
  return src === 'workflow_stage_action' || /^practice\b/i.test(title)
}

/** The glow on a new job card. A practice job uses the practice card, which is already on the inbox. */
export function jobAlertHighlight(practice: boolean): { target: string; title: string; body: string } {
  if (!practice) return GUIDE_HIGHLIGHTS.tapOpen
  return {
    target: 'practice-card',
    title: 'Tap to open',
    body: 'A practice job is waiting. Tap the card to open it. Nothing is billed or paid.',
  }
}

/**
 * The hint on an open job, worded for the step the person has to do now, and for nobody else's.
 * `null` when the step is not theirs or needs no hint, so a job waiting on someone else shows none.
 */
export function jobStepHighlight(input: {
  pauseReason?: string
  practice?: boolean
}): { target: string; title: string; body: string } | null {
  const reason = String(input.pauseReason || '').toLowerCase()
  const words: Record<string, { title: string; body: string }> = {
    await_worker_start: { title: 'Start the job', body: 'The job starts once you have arrived and the on-site check is done.' },
    await_arrival: { title: 'Say you have arrived', body: 'Confirm you are on site, with your location or the site code.' },
    await_site_inspection: { title: 'On-site check', body: 'Check the site and safety, then take the before photos.' },
    await_risk_assessment: { title: 'On-site check', body: 'Check the site and safety, then take the before photos.' },
    await_evidence_before: { title: 'Before photos', body: 'Take the photos of the work area before you start.' },
    await_evidence_concealed: { title: 'Photo the hidden work', body: 'Take a photo of the work that is about to be covered up (wiring, pipework). It is not the before photo.' },
    await_evidence_receipt: { title: 'Receipts', body: 'Add the receipt for any materials you bought, or say none were bought.' },
    await_evidence_after: { title: 'After photos', body: 'Finish the work, then take the photos of what you did.' },
    await_acknowledgement: { title: 'Close the job', body: 'Share your staff card to close it. The store then emails the completion report.' },
    await_completion_review: { title: 'Close the job', body: 'Share your staff card to close it. The store then emails the completion report.' },
  }
  const step = words[reason]
  if (!step) return null
  return {
    target: 'job-sheet',
    title: step.title,
    body: input.practice ? `${step.body} Nothing is billed or paid.` : step.body,
  }
}

export function tourTarget(id: string): string {
  return `[data-tour="${id}"]`
}

export function tourByKey(key: TourKey): TourDef | undefined {
  return TOURS.find((tour) => tour.key === key)
}

/** Tours this person can take here, in the order Help lists them. */
export function toursFor(context: TourContext): TourDef[] {
  return TOURS.filter((tour) => tour.who(context) && tourSteps(tour, context.surface).length > 0)
}

/** The steps for one app, in order, with that app's words. */
export function tourSteps(tour: TourDef, surface: TourSurface): TourStep[] {
  return tour.steps
    .filter((step) => !step.only || step.only === surface)
    .map((step) => ({
      target: tourTarget(step.target),
      title: step.title,
      body: surface === 'phone' && step.phoneBody ? step.phoneBody : step.body,
    }))
}

/** The first of the candidate tours this person can take, or null. */
export function firstTourFor(candidates: TourKey[], context: TourContext): TourKey | null {
  const allowed = new Set(toursFor(context).map((tour) => tour.key))
  return candidates.find((key) => allowed.has(key)) ?? null
}

export function tourKeysForTip(tip: TipKey): TourKey[] {
  return TIP_TOURS[tip] || []
}

/** The section tour for the page the person is on, if they can take it. */
export function tourForPage(context: TourContext, current: string): TourDef | null {
  return (
    toursFor(context).find((tour) => Boolean(tour.page) && onTourPage(tour.page?.[context.surface], current)) ?? null
  )
}

/** True when `current` (path with query) is the tour's page. Extra query values are allowed. */
export function onTourPage(page: string | undefined, current: string): boolean {
  if (!page) return true
  const trim = (path: string) => (path.length > 1 ? path.replace(/\/+$/, '') : path)
  const [wantPath, wantQuery = ''] = page.split('?')
  const [hereFull] = current.split('#')
  const [herePath, hereQuery = ''] = hereFull.split('?')
  if (trim(wantPath) !== trim(herePath)) return false
  const here = new URLSearchParams(hereQuery)
  return Array.from(new URLSearchParams(wantQuery).entries()).every(([key, value]) => here.get(key) === value)
}
