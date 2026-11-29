/**
 * The map of the app: one row per place, in plain words, with where it is on the website and on the phone.
 * The Help & Feedback screen on both apps reads this list, so the two cannot drift apart.
 * A place that exists on one app only says so in its `where` text.
 */

export type WherePlaceWho = 'everyone' | 'personal' | 'organisation' | 'money' | 'admins'

export interface WherePlace {
  id: string
  label: string
  /** What it is for, one sentence. */
  line: string
  who: WherePlaceWho
  portal: { path: string; where: string }
  phone: { path: string; where: string }
}

const MONEY_ROLES = ['owner', 'admin', 'finance_manager', 'finance_officer', 'accountant', 'payroll', 'cashier']
const ADMIN_ROLES = ['owner', 'admin']

export const WHERE_TO_FIND: WherePlace[] = [
  {
    id: 'home',
    label: 'Home',
    line: 'Your main actions and saved cards.',
    who: 'everyone',
    portal: { path: '/', where: 'Work, then Home in the menu' },
    phone: { path: '/', where: 'Home in the bottom bar' },
  },
  {
    id: 'inbox',
    label: 'Inbox',
    line: 'Cards, tasks and requests waiting for you.',
    who: 'everyone',
    portal: { path: '/inbox', where: 'Work, then Inbox in the menu' },
    phone: { path: '/inbox', where: 'Inbox in the bottom bar' },
  },
  {
    id: 'jobs',
    label: 'Jobs',
    line: 'New, imported and emailed jobs. Open one to assign it, follow its timeline and sign it off.',
    who: 'organisation',
    portal: { path: '/finance/job-cards', where: 'Operations, then Jobs in the menu' },
    phone: { path: '/finance', where: 'Operations in the bottom bar' },
  },
  {
    id: 'requests-mine',
    label: 'My requests',
    line: 'Leave, expenses, purchases and advances you asked for.',
    who: 'personal',
    portal: { path: '/requests/mine', where: 'Work, then My requests in the menu' },
    phone: { path: '/my-requests', where: 'Home, then My requests' },
  },
  {
    id: 'requests-all',
    label: 'All requests',
    line: 'Requests across the organisation, to decide or follow.',
    who: 'organisation',
    portal: { path: '/requests', where: 'Work, then All requests in the menu' },
    phone: { path: '/requests', where: 'Inbox, then Requests' },
  },
  {
    id: 'documents',
    label: 'My documents',
    line: 'Payslips and letters from the organisations you work for.',
    who: 'personal',
    portal: { path: '/documents/mine', where: 'Work, then My documents in the menu' },
    phone: { path: '/my-documents', where: 'Home, then My documents' },
  },
  {
    id: 'people',
    label: 'People',
    line: 'Your team, who has accepted their staff card, payroll and time off.',
    who: 'organisation',
    portal: { path: '/hr?tab=team', where: 'HR operations, then Team in the menu' },
    phone: { path: '/people', where: 'Network, then People' },
  },
  {
    id: 'books',
    label: 'Books and reports',
    line: 'Reports, the bank and accounts. Only people who handle money see this.',
    who: 'money',
    portal: { path: '/finance/reports', where: 'Money, then Books and reports in the menu' },
    phone: { path: '/books', where: 'Operations, then the three dots, then Books and reports' },
  },
  {
    id: 'integrations',
    label: 'Integrations',
    line: 'Connect Xero, SenseHR and the jobs mailbox. Owners and admins only.',
    who: 'admins',
    portal: { path: '/integrations', where: 'Organisation, then Integrations in the menu' },
    phone: { path: '/integrations', where: 'Operations, then the three dots, then Integrations' },
  },
  {
    id: 'records',
    label: 'Records',
    line: 'Cards you accepted. Open one to see who issued it and when it expires.',
    who: 'everyone',
    portal: { path: '/wallet', where: 'Records, then My records in the menu' },
    phone: { path: '/proofs', where: 'Records in the bottom bar' },
  },
  {
    id: 'settings',
    label: 'Settings',
    line: 'Your sign-in, alerts and saved cards. Help & Feedback is next to it.',
    who: 'everyone',
    portal: { path: '/settings', where: 'Settings in the menu' },
    phone: { path: '/settings', where: 'The gear at the top' },
  },
]

/** The places this person can open, for the website or the phone. */
export function whereToFindFor(input: { isOrg: boolean; role?: string | null }): WherePlace[] {
  const role = String(input.role || '').toLowerCase()
  return WHERE_TO_FIND.filter((place) => {
    switch (place.who) {
      case 'everyone':
        return true
      case 'personal':
        return !input.isOrg
      case 'organisation':
        return input.isOrg
      case 'money':
        return input.isOrg && MONEY_ROLES.includes(role)
      case 'admins':
        return input.isOrg && ADMIN_ROLES.includes(role)
      default:
        return false
    }
  })
}
