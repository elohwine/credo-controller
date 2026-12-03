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
        body: 'Tasks, cards and requests that need you land here. The number shows how many are new.',
      },
      {
        target: 'scan',
        title: 'Scan',
        body: 'Scan a QR code to receive a card or share one. You always see who is asking first.',
        only: 'phone',
      },
      {
        target: 'account',
        title: 'Your account or your organisation',
        body: 'Switch between your own account and the organisation you work for here.',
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
        body: 'Start the job, say when you arrive, add photos and receipts, then mark it done.',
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
