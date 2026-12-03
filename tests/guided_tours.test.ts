import { readFileSync } from 'fs'
import { describe, expect, test } from '@jest/globals'
import { GUIDE_KEYS } from '../src/services/GuideProgressService'
import { SHOW_REQUEST_MENUS } from '../credo-ui/shared/requestCatalog'
import { firstTourFor, GUIDE_HIGHLIGHTS, onTourPage, tourForPage, tourKeysForTip, TOURS, toursFor, tourSteps } from '../credo-ui/shared/tours'

const read = (path: string) => readFileSync(path, 'utf8')
const PORTAL = [
  'credo-ui/portal/components/Layout.tsx',
  'credo-ui/portal/components/workflows/JobCardsBoard.tsx',
  'credo-ui/portal/components/workflows/JobCardDetail.tsx',
  'credo-ui/portal/pages/finance/index.tsx',
].map(read).join('\n')
const PHONE = [
  'credo-ui/mobile/components/layout/BottomNav.tsx',
  'credo-ui/mobile/components/layout/AppShellMobile.tsx',
  'credo-ui/mobile/components/home/ActionCenter.tsx',
  'credo-ui/mobile/pages/finance.tsx',
  'credo-ui/shared/FinanceList.tsx',
]
  .map(read)
  .join('\n')

const idOf = (selector: string) => selector.match(/data-tour="([^"]+)"/)?.[1] || ''
const marked = (source: string, id: string) => source.includes(`"${id}"`) || source.includes(`'${id}'`)

describe('guided tours (both apps)', () => {
  test('every tour is saved with the other guides on the server', () => {
    const serverTours = GUIDE_KEYS.filter((key) => key.startsWith('tour_'))
    expect([...serverTours].sort()).toEqual(TOURS.map((tour) => tour.key).sort())
  })

  test('each tour has 3 to 5 steps per app, every step has a title and words', () => {
    for (const tour of TOURS) {
      expect(tour.label.trim()).not.toBe('')
      for (const surface of ['portal', 'phone'] as const) {
        const steps = tourSteps(tour, surface)
        expect(steps.length).toBeGreaterThanOrEqual(3)
        expect(steps.length).toBeLessThanOrEqual(5)
        for (const step of steps) {
          expect(step.title.trim()).not.toBe('')
          expect(step.body.trim().length).toBeGreaterThan(20)
        }
      }
      expect(tour.steps.length).toBeGreaterThanOrEqual(3)
      expect(tour.steps.length).toBeLessThanOrEqual(5)
    }
  })

  test('every control a tour points at is marked on each app', () => {
    for (const tour of TOURS) {
      for (const step of tourSteps(tour, 'portal')) {
        const id = idOf(step.target)
        expect([id, marked(PORTAL, id)]).toEqual([id, true])
      }
      for (const step of tourSteps(tour, 'phone')) {
        const id = idOf(step.target)
        expect([id, marked(PHONE, id)]).toEqual([id, true])
      }
    }
  })

  test('the website guide points at the same glowing controls as the phone', () => {
    const portal = read('credo-ui/portal/components/guides/SectionGuides.tsx')
    const phone = read('credo-ui/mobile/components/guides/SectionGuides.tsx')
    for (const key of ['GUIDE_HIGHLIGHTS.practice', 'GUIDE_HIGHLIGHTS.inbox', 'GUIDE_HIGHLIGHTS.account', 'GUIDE_HIGHLIGHTS.team', 'GUIDE_HIGHLIGHTS.mailbox']) {
      expect(portal.includes(key)).toBe(true)
      expect(phone.includes(key)).toBe(true)
    }
    expect(read('credo-ui/portal/pages/index.tsx').includes('InboxGettingStarted')).toBe(true)
    expect(read('credo-ui/portal/pages/inbox/index.tsx').includes('InboxGettingStarted')).toBe(true)
    expect(read('credo-ui/mobile/pages/inbox.tsx').includes('InboxGettingStarted')).toBe(true)
    expect(read('credo-ui/portal/pages/discover/index.tsx').includes('tip_network')).toBe(true)
    expect(read('credo-ui/mobile/pages/organizations.tsx').includes('tip_network')).toBe(true)
    expect(read('credo-ui/mobile/pages/scan.tsx').includes('tip_scan')).toBe(true)
  })

  test('the phone and the website use the same words, apart from the control that looks different', () => {
    const orientation = TOURS.find((tour) => tour.key === 'tour_orientation')!
    const portal = tourSteps(orientation, 'portal')
    const phone = tourSteps(orientation, 'phone')
    expect(phone.map((step) => idOf(step.target))).toEqual(['menu', 'inbox', 'scan', 'account', 'help'])
    expect(portal.map((step) => idOf(step.target))).toEqual(['menu', 'inbox', 'account', 'help'])
    expect(portal.find((step) => step.target.includes('inbox'))!.body).toBe(phone.find((step) => step.target.includes('inbox'))!.body)
  })

  test('tours follow the role in the organisation in use', () => {
    const keys = (inOrg: boolean, role?: string) => toursFor({ surface: 'portal', inOrg, role }).map((tour) => tour.key)
    expect(keys(true, 'owner')).toEqual(['tour_orientation', 'tour_jobs', 'tour_money'])
    expect(keys(true, 'dispatcher')).toEqual(['tour_orientation', 'tour_jobs'])
    expect(keys(true, 'accountant')).toEqual(['tour_orientation', 'tour_money'])
    expect(keys(true, 'field_worker')).toEqual(['tour_orientation', 'tour_field'])
    expect(keys(false)).toEqual(SHOW_REQUEST_MENUS ? ['tour_orientation', 'tour_requests'] : ['tour_orientation'])
  })

  test('"Show me" on the Jobs tip opens the jobs tour for the office and the field tour for a worker', () => {
    const tip = tourKeysForTip('tip_operations')
    expect(firstTourFor(tip, { surface: 'phone', inOrg: true, role: 'admin' })).toBe('tour_jobs')
    expect(firstTourFor(tip, { surface: 'phone', inOrg: true, role: 'technician' })).toBe('tour_field')
    expect(firstTourFor(tip, { surface: 'phone', inOrg: true, role: 'cashier' })).toBeNull()
    expect(tourKeysForTip('tip_people')).toEqual([])
  })

  test('Tour this page is the section tour for the page the person just left', () => {
    const office = { surface: 'portal' as const, inOrg: true, role: 'owner' }
    expect(tourForPage(office, '/finance/job-cards')?.key).toBe('tour_jobs')
    expect(tourForPage(office, '/finance?tab=ar')?.key).toBe('tour_money')
    expect(tourForPage({ surface: 'phone', inOrg: true, role: 'field_worker' }, '/finance?tab=field')?.key).toBe('tour_field')
    expect(tourForPage({ surface: 'portal', inOrg: false }, '/')?.key).toBe(SHOW_REQUEST_MENUS ? 'tour_requests' : undefined)
    expect(tourForPage(office, '/help')).toBeNull()
  })

  test('the getting-started guide points at controls that exist on both apps', () => {
    const portal = read('credo-ui/portal/components/Layout.tsx') + read('credo-ui/portal/components/requests/RequestWorkspace.tsx') + read('credo-ui/portal/pages/hr/index.tsx') + read('credo-ui/portal/pages/integrations.tsx') + read('credo-ui/portal/components/workflows/JobCardDetail.tsx') + read('credo-ui/shared/operations/PracticeJobBanner.tsx')
    const phone = read('credo-ui/mobile/components/layout/BottomNav.tsx') + read('credo-ui/mobile/components/layout/AppShellMobile.tsx') + read('credo-ui/mobile/pages/inbox.tsx') + read('credo-ui/mobile/pages/people.tsx') + read('credo-ui/mobile/pages/integrations.tsx') + read('credo-ui/mobile/pages/finance.tsx') + read('credo-ui/shared/operations/PracticeJobBanner.tsx')
    for (const step of Object.values(GUIDE_HIGHLIGHTS)) {
      expect(step.title.trim().length).toBeGreaterThan(0)
      expect(step.body.trim().length).toBeGreaterThan(20)
      expect(marked(portal, step.target) || marked(phone, step.target)).toBe(true)
      if (step.target !== 'team') expect(marked(phone, step.target)).toBe(true)
    }
    expect(marked(portal, 'team')).toBe(true)
    expect(marked(phone, 'team')).toBe(true)
  })

  test('a tour runs on its page, with or without a trailing slash or extra query', () => {
    expect(onTourPage('/finance?tab=field', '/finance/?tab=field&runId=1')).toBe(true)
    expect(onTourPage('/finance?tab=field', '/finance?tab=ar')).toBe(false)
    expect(onTourPage('/finance/job-cards', '/finance/job-cards')).toBe(true)
    expect(onTourPage(undefined, '/anything')).toBe(true)
    expect(onTourPage('/', '/inbox')).toBe(false)
  })
})
