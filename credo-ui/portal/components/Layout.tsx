import React, { ReactNode, useContext, useEffect, useState } from 'react'
import { BrandMark } from '../../shared/BrandMark'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import {
  ActionIcon,
  Alert,
  AppShell,
  Badge,
  Box,
  Burger,
  Button,
  Group,
  Indicator,
  NavLink,
  ScrollArea,
  Text,
  useMantineColorScheme,
} from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import {
  IconMoon,
  IconSun,
  IconHome,
  IconCertificate,
  IconBuilding,
  IconShieldCheck,
  IconSettings,
  IconHelpCircle,
  IconChecklist,
  IconInbox,
  IconReceipt,
  IconBriefcase,
  IconArchive,
  IconBan,
  IconCoin,
  IconWallet,
  IconCreditCard,
  IconUsers,
  IconSchool,
  IconShoppingBag,
  IconReportMoney,
  IconTruck,
  IconFileText,
  IconPlugConnected,
} from '@tabler/icons-react'
import OrgSwitcher from '@/components/OrgSwitcher'
import Footer from '@/components/sections/Footer'
import { HeaderProgressBar, useBackgroundBusy } from '@/components/feedback/HeaderProgressBar'
import { endPortalTask, usePortalContext, usePortalTaskGuard } from '@/lib/portalContext'
import { getOrgScopedToken, getPersonalToken, hasSignedInSession } from '@/utils/organizationContext'
import { PRODUCT_NAME, editionAllowsKind, editionAllowsModule, readOrgProfile } from '@/utils/orgProfile'
import { getWorkflowCapabilityFlags } from '@/lib/workflowCapabilities'
import { openInboxOffers } from '@/lib/inboxAttention'
import { RECORDS_TARGET_ATTR } from '../../shared/cardMotion'
import { UnreadCount } from '../../shared/UnreadCount'
import { PIN_CHANGE_FLAG } from '../../shared/security/AccountSecurity'
import { SHOW_REQUEST_MENUS } from '../../shared/requestCatalog'
import { notifications } from '@mantine/notifications'
import { TOUR_STEP_EVENT, TourHost } from '../../shared/GuidedTour'
import { useAppGuides } from '@/lib/guides'

const LayoutNestingContext = React.createContext(false)

/** Menu items a tour step points at. */
const NAV_TOUR_TARGETS: Record<string, string> = {
  '/inbox': 'inbox',
  '/hr?tab=team': 'team',
  '/finance/job-cards': 'jobs',
  '/finance?tab=ar': 'money-in',
  '/finance?tab=ap': 'money-out',
  '/finance/reports': 'books',
  '/integrations': 'integrations',
  '/requests/mine': 'my-requests',
  '/documents/mine': 'my-documents',
  '/help': 'help',
}

function PortalTours({ inOrg, role }: { inOrg: boolean; role?: string | null }) {
  const router = useRouter()
  const guides = useAppGuides()
  const navigate = React.useCallback((path: string) => void router.push(path), [router])
  const notify = React.useCallback(
    (message: string) => notifications.show({ position: 'bottom-center', message, autoClose: 4000 }),
    [],
  )
  return (
    <TourHost
      context={{ surface: 'portal', inOrg, role }}
      path={router.asPath}
      navigate={navigate}
      guides={guides}
      notify={notify}
    />
  )
}
const NAV_PINNED_KEY = 'portalNavPinned'
const NAV_WIDTH = 260
const RAIL_WIDTH = 72

interface LayoutProps {
  children: ReactNode
  title?: string
}

/** Pages a signed-out visitor may open: sign-in itself, and links sent to clients (pay, check a receipt, accept an offer). */
const OPEN_WITHOUT_SIGN_IN = ['/auth', '/pay', '/verify', '/offer', '/success', '/failed', '/consent']

function isOpenWithoutSignIn(pathname: string): boolean {
  return OPEN_WITHOUT_SIGN_IN.some((path) => pathname === path || pathname.startsWith(`${path}/`))
}

const Layout = ({ children, title = `${PRODUCT_NAME} Portal` }: LayoutProps) => {
  const isNested = useContext(LayoutNestingContext)
  const router = useRouter()
  const { mounted, isOrg, activeOrg } = usePortalContext()
  const task = usePortalTaskGuard(!isNested)
  const backgroundBusy = useBackgroundBusy()
  const compactHeader = useMediaQuery('(max-width: 900px)')
  const { colorScheme, toggleColorScheme } = useMantineColorScheme()
  const [schemeReady, setSchemeReady] = useState(false)
  useEffect(() => {
    setSchemeReady(true)
    const color = colorScheme === 'dark' ? '#121417' : '#f7fbff'
    let meta = document.querySelector('meta[name="theme-color"]')
    if (!meta) {
      meta = document.createElement('meta')
      meta.setAttribute('name', 'theme-color')
      document.head.appendChild(meta)
    }
    meta.setAttribute('content', color)
  }, [colorScheme])
  const dark = schemeReady && colorScheme === 'dark'
  const [navOpened, setNavOpened] = useState(false)
  // Wide screens: the menu stays open (pinned) or folds to an icon rail that opens while the pointer is over it.
  const [navPinned, setNavPinned] = useState(true)
  const [railHover, setRailHover] = useState(false)
  useEffect(() => {
    setNavPinned(localStorage.getItem(NAV_PINNED_KEY) !== '0')
  }, [])
  const toggleNavPinned = () => {
    setNavPinned((pinned) => {
      localStorage.setItem(NAV_PINNED_KEY, pinned ? '0' : '1')
      return !pinned
    })
    setRailHover(false)
  }
  // A tour step that points into the folded menu holds it open, so the words sit beside the label.
  useEffect(() => {
    const onStep = (event: Event) => {
      const target = (event as CustomEvent<string | null>).detail
      const element = target ? document.querySelector(`[data-tour="${target}"]`) : null
      const inMenu = Boolean(element?.closest('.mantine-AppShell-navbar'))
      setRailHover(inMenu)
      // A narrow window keeps the menu closed. Open it while a step points inside it.
      if (inMenu) setNavOpened(true)
    }
    window.addEventListener(TOUR_STEP_EVENT, onStep)
    return () => window.removeEventListener(TOUR_STEP_EVENT, onStep)
  }, [])
  const [counts, setCounts] = useState({ inbox: 0, requests: 0, jobs: 0 })
  const [workflowTypes, setWorkflowTypes] = useState<string[]>([])
  const canManageOrg = ['owner', 'admin'].includes(String(activeOrg?.role || '').toLowerCase())
  // Sign-in pages and signed-out visitors get the header only: the app menu and account picker need a session.
  const publicPage = router.pathname.startsWith('/auth') || (mounted && !getPersonalToken() && !getOrgScopedToken())
  // Everything else needs a sign-in. Until the browser session is read, nothing private is drawn.
  const openWithoutSignIn = isOpenWithoutSignIn(router.pathname)
  const signedIn = mounted && hasSignedInSession()
  const needsSignIn = !isNested && !openWithoutSignIn && !signedIn

  useEffect(() => {
    if (!mounted || isNested || openWithoutSignIn || signedIn) return
    const back = router.asPath && router.asPath !== '/' ? `?returnUrl=${encodeURIComponent(router.asPath)}` : ''
    void router.replace(`/auth/login${back}`)
  }, [mounted, signedIn, isNested, openWithoutSignIn, router, router.asPath])

  // A temporary PIN from an organisation: the change-PIN screen is the only way forward.
  const pinChangePending = signedIn && localStorage.getItem(PIN_CHANGE_FLAG) === '1'
  useEffect(() => {
    if (!pinChangePending || isNested || router.pathname.startsWith('/auth')) return
    void router.replace(`/auth/change-pin?returnUrl=${encodeURIComponent(router.asPath || '/')}`)
  }, [pinChangePending, isNested, router, router.asPath])

  useEffect(() => {
    setNavOpened(false)
  }, [router.pathname])

  useEffect(() => {
    if (!mounted || isNested || task || publicPage) return
    const token = (isOrg ? getOrgScopedToken() : null) || getPersonalToken()
    if (!token) return
    const headers = { Authorization: `Bearer ${token}` }
    const backend = process.env.NEXT_PUBLIC_VC_REPO || 'http://localhost:3000'
    let cancelled = false
    const load = async () => {
      // Same sources as the Inbox page: an organisation reads its own records, a person their own.
      const [offers, receipts, assigned, inbound, runs, workflows, inboxRules] = await Promise.all([
        fetch(`${backend}/api/wallet/credentials/pending-offers?status=open${isOrg ? '&holder=organization' : ''}`, {
          headers,
        })
          .then((res) => res.json())
          .catch(() => null),
        !isOrg
          ? fetch(`${backend}/api/wallet/credentials/pending-receipts`, { headers })
              .then((res) => res.json())
              .catch(() => null)
          : Promise.resolve(null),
        !isOrg
          ? fetch(`${backend}/workflow-requests/assigned?status=pending&limit=50`, { headers })
              .then((res) => (res.ok ? res.json() : null))
              .catch(() => null)
          : Promise.resolve(null),
        isOrg
          ? fetch(`${backend}/workflow-requests/inbound?status=pending&limit=20`, { headers })
              .then((res) => res.json())
              .catch(() => null)
          : Promise.resolve(null),
        isOrg
          ? fetch(`${backend}/api/platform/operations/reports`, { headers })
              .then((res) => (res.ok ? res.json() : null))
              .catch(() => null)
          : Promise.resolve(null),
        isOrg && activeOrg?.orgTenantId
          ? fetch(`${backend}/api/organizations/${encodeURIComponent(activeOrg.orgTenantId)}/workflows`, { headers })
              .then((res) => res.json())
              .catch(() => null)
          : Promise.resolve(null),
        import('./requests/RequestWorkspace').catch(() => null),
      ])
      if (cancelled) return
      const requestRows = Array.isArray(inbound) ? inbound : []
      const inboxIds = new Set<string>(
        inboxRules ? inboxRules.inboxCardIds(openInboxOffers(offers), isOrg ? 'org' : 'personal') : [],
      )
      const pendingReceipts = Array.isArray(receipts?.pendingReceipts) ? receipts.pendingReceipts : []
      pendingReceipts
        .filter((row: any) => String(row?.sourceType || '').toLowerCase() === 'payment')
        .forEach((row: any) => inboxIds.add(`receipt:${row.receiptRowId}`))
      ;(Array.isArray(assigned) ? assigned : []).forEach((row: any) => inboxIds.add(String(row.id)))
      requestRows.forEach((row: any) => inboxIds.add(String(row.id)))
      const jobCounts = runs?.counts || {}
      // Every open job, matching the dashboard's Open jobs tile.
      const openJobs = ['pending', 'not_booked', 'assigned', 'active', 'arrived', 'on_hold', 'failed'].reduce(
        (sum, category) => sum + (Number(jobCounts[category]) || 0),
        0,
      )
      setCounts({ inbox: inboxIds.size, requests: requestRows.length, jobs: openJobs })
      setWorkflowTypes(Array.isArray(workflows?.workflowTypes) ? workflows.workflowTypes : [])
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [mounted, isOrg, activeOrg?.orgTenantId, isNested, task, publicPage])

  if (isNested) {
    return (
      <>
        <Head>
          <title>{`${title} | ${PRODUCT_NAME}`}</title>
          <meta charSet="utf-8" />
          <meta name="viewport" content="initial-scale=1.0, width=device-width" />
        </Head>
        {children}
      </>
    )
  }

  const countFor = (href: string) => {
    if (href === '/inbox') return counts.inbox
    if (href === '/requests') return counts.requests
    if (href === '/finance/job-cards') return counts.jobs
    return 0
  }

  const profile = readOrgProfile()
  const capabilityFlags = getWorkflowCapabilityFlags(workflowTypes.map((workflowType) => ({ workflowType })))
  const kinds = profile?.kinds || []
  const modules = profile?.modules || []
  const hasJobs = capabilityFlags.fieldExecution || kinds.includes('field')
  const hasSchool = editionAllowsKind('school') && (capabilityFlags.educationFees || kinds.includes('school'))
  const hasCommerce =
    editionAllowsModule('commerce') &&
    (capabilityFlags.cashCounter || capabilityFlags.ecommerce || kinds.includes('shop'))
  const hasPeople = capabilityFlags.hrOps || modules.includes('people_payroll')

  const groups: Array<{ label: string; items: Array<{ label: string; href: string; icon: React.ReactNode }> }> = [
    {
      label: 'Work',
      items: isOrg
        ? [
            { label: 'Home', href: '/', icon: <IconHome size={18} /> },
            { label: 'Inbox', href: '/inbox', icon: <IconInbox size={18} /> },
            { label: 'Approvals', href: '/approvals', icon: <IconShieldCheck size={18} /> },
            { label: 'All requests', href: '/requests', icon: <IconReceipt size={18} /> },
          ]
        : [
            { label: 'Home', href: '/', icon: <IconHome size={18} /> },
            { label: 'Inbox', href: '/inbox', icon: <IconInbox size={18} /> },
            { label: 'My requests', href: '/requests/mine', icon: <IconReceipt size={18} /> },
            { label: 'My documents', href: '/documents/mine', icon: <IconFileText size={18} /> },
          ],
    },
    ...(isOrg
      ? [
          {
            label: 'Operations',
            items: [
              ...(hasJobs
                ? [
                    { label: 'Jobs', href: '/finance/job-cards', icon: <IconBriefcase size={18} /> },
                    { label: 'Archived jobs', href: '/finance/job-cards?status=archived', icon: <IconArchive size={18} /> },
                    { label: 'Cancelled jobs', href: '/finance/job-cards?status=cancelled', icon: <IconBan size={18} /> },
                    { label: 'Stores & vans', href: '/operations', icon: <IconTruck size={18} /> },
                  ]
                : []),
              { label: 'Purchase requests', href: '/finance/requisitions', icon: <IconChecklist size={18} /> },
              ...(hasSchool
                ? [{ label: 'School fees', href: '/finance/school-fees', icon: <IconSchool size={18} /> }]
                : []),
              ...(hasCommerce
                ? [{ label: 'Shop & services', href: '/shop', icon: <IconShoppingBag size={18} /> }]
                : []),
            ],
          },
          {
            label: 'Money',
            items: [
              { label: 'Money in', href: '/finance?tab=ar', icon: <IconCoin size={18} /> },
              { label: 'Money out', href: '/finance?tab=ap', icon: <IconCreditCard size={18} /> },
              { label: 'Books and reports', href: '/finance/reports', icon: <IconReportMoney size={18} /> },
            ],
          },
          ...(hasPeople
            ? [
                {
                  label: 'HR operations',
                  items: [
                    { label: 'Team', href: '/hr?tab=team', icon: <IconUsers size={18} /> },
                    { label: 'Payroll', href: '/payroll', icon: <IconReceipt size={18} /> },
                    { label: 'Time off & expenses', href: '/hr/operations', icon: <IconReceipt size={18} /> },
                    { label: 'Staff requests', href: '/requests?tab=people', icon: <IconChecklist size={18} /> },
                  ],
                },
              ]
            : []),
        ]
      : []),
    {
      label: 'Records',
      items: [
        {
          label: isOrg && canManageOrg ? 'Organisation records' : 'My records',
          href: isOrg && canManageOrg ? '/wallet?holder=organization' : '/wallet',
          icon: <IconWallet size={18} />,
        },
      ],
    },
  ]

  // Leave, expenses and the request lists stay out of the menu until HR is taken up. Jobs stay.
  if (!SHOW_REQUEST_MENUS) {
    const hidden = new Set(['/requests', '/requests/mine', '/requests?tab=people', '/hr/operations'])
    for (const group of groups) group.items = group.items.filter((item) => !hidden.has(item.href))
  }

  if (isOrg && canManageOrg) {
    groups.push({
      label: 'Organisation',
      items: [
        { label: 'Workflows', href: '/workflows', icon: <IconChecklist size={18} /> },
        { label: 'Integrations', href: '/integrations', icon: <IconPlugConnected size={18} /> },
      ],
    })
  }

  // Android navigation order: settings after every other destination, then Help & Feedback last.
  groups.push({
    label: 'Settings',
    items: [
      ...(isOrg && canManageOrg
        ? [{ label: 'Organisation setup', href: '/organization/setup', icon: <IconBuilding size={18} /> }]
        : []),
      { label: 'Settings', href: '/settings', icon: <IconSettings size={18} /> },
      { label: 'Help & Feedback', href: '/help', icon: <IconHelpCircle size={18} /> },
    ],
  })

  const isActive = (href: string) => {
    const [pathWithQuery] = href.split('#')
    const [path, queryString] = pathWithQuery.split('?')
    if (path === '/') return router.pathname === '/'
    if (queryString) {
      const expected = new URLSearchParams(queryString)
      return (
        router.pathname === path &&
        Array.from(expected.entries()).every(([key, value]) => String(router.query[key] || '') === value)
      )
    }
    return router.pathname === path || router.pathname.startsWith(`${path}/`)
  }

  const rail = !compactHeader && !navPinned
  const showLabels = !rail || railHover
  // The open menu takes its own width and the page sits beside it. A full-width
  // overlay (Mantine's mobile navbar) would cover the page, so the breakpoint
  // stays at 0 and we hide the menu ourselves when it is closed.
  const menuHidden = Boolean(task) || (compactHeader && !navOpened)
  const menuWidth = rail && !railHover ? RAIL_WIDTH : NAV_WIDTH

  return (
    <AppShell
      header={{ height: 64 }}
      navbar={
        publicPage
          ? undefined
          : {
              width: menuWidth,
              breakpoint: '0px',
              collapsed: { mobile: false, desktop: menuHidden },
            }
      }
      padding="md"
      styles={{
        header: {
          background: 'var(--mantine-color-body)',
          borderBottom: '1px solid var(--mantine-color-default-border)',
        },
        navbar: {
          background: 'var(--mantine-color-body)',
          borderRight: '1px solid var(--mantine-color-default-border)',
        },
        main: {
          background: 'var(--mantine-color-body)',
          color: 'var(--mantine-color-text)',
          transition: 'padding-inline-start 150ms ease',
        },
      }}
    >
      <Head>
        <title>{`${title} | ${PRODUCT_NAME}`}</title>
        <meta charSet="utf-8" />
        <meta name="viewport" content="initial-scale=1.0, width=device-width" />
      </Head>
      <AppShell.Header style={{ position: 'relative' }}>
        <Box style={{ height: 3, backgroundColor: 'var(--mantine-primary-color-filled)' }} />
        <Group justify="space-between" h={61} px="md" wrap="nowrap">
          <Group gap="sm" wrap="nowrap">
            {!publicPage && !task && (
              <Burger
                opened={compactHeader ? navOpened : navPinned}
                onClick={() => (compactHeader ? setNavOpened((open) => !open) : toggleNavPinned())}
                aria-label={compactHeader ? 'Open menu' : navPinned ? 'Fold the menu' : 'Keep the menu open'}
                title={compactHeader ? undefined : navPinned ? 'Fold the menu' : 'Keep the menu open'}
              />
            )}
            <Link href="/" style={{ display: 'flex', alignItems: 'center', textDecoration: 'none' }}>
              <Group gap={6} wrap="nowrap" c="var(--mantine-primary-color-light-color)">
                <BrandMark size={40} />
                <Text fw={700} size="lg">
                  {PRODUCT_NAME}
                </Text>
              </Group>
            </Link>
          </Group>
          <Group gap="sm" wrap="nowrap">
            <ActionIcon
              variant="default"
              size={44}
              radius="md"
              aria-label={dark ? 'Switch to Light mode' : 'Switch to Dark mode'}
              onClick={() => toggleColorScheme()}
            >
              {dark ? <IconSun size={18} /> : <IconMoon size={18} />}
            </ActionIcon>
            {!publicPage && (
              <Box data-tour="account" style={{ flexShrink: 0, minWidth: compactHeader ? undefined : 220, maxWidth: 340 }}>
                <OrgSwitcher compact={!!compactHeader} />
              </Box>
            )}
          </Group>
        </Group>
        <HeaderProgressBar active={backgroundBusy} />
      </AppShell.Header>
      {!publicPage && (
        <AppShell.Navbar
          p="sm"
          data-tour="menu"
          onMouseEnter={rail ? () => setRailHover(true) : undefined}
          onMouseLeave={rail ? () => setRailHover(false) : undefined}
          onFocusCapture={rail ? () => setRailHover(true) : undefined}
          onBlurCapture={
            rail
              ? (event: React.FocusEvent<HTMLElement>) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setRailHover(false)
                }
              : undefined
          }
          style={rail ? { transition: 'width 150ms ease', overflowX: 'hidden' } : undefined}
        >
          {/* The org menu is taller than many screens: it scrolls on its own instead of the page behind it. */}
          <AppShell.Section
            grow
            component={ScrollArea}
            type="scroll"
            scrollbarSize={6}
            offsetScrollbars
            style={{ overscrollBehavior: 'contain' }}
          >
            <Box style={{ visibility: mounted ? 'visible' : 'hidden' }}>
              {!task &&
                groups.map((group) => (
                  <Box key={group.label} mb="md">
                    {showLabels ? (
                      <Text size="xs" fw={700} c="dimmed" tt="uppercase" px="sm" mb={4} style={{ whiteSpace: 'nowrap' }}>
                        {group.label}
                      </Text>
                    ) : (
                      <Box h={1} mx="sm" mb={8} bg="var(--mantine-color-default-border)" />
                    )}
                    {group.items.map((item) => {
                      const count = countFor(item.href)
                      return (
                        <NavLink
                          key={`${group.label}-${item.label}`}
                          component={Link}
                          href={item.href}
                          label={showLabels ? item.label : undefined}
                          aria-label={item.label}
                          title={showLabels ? undefined : item.label}
                          leftSection={
                            showLabels || count === 0 ? (
                              item.icon
                            ) : (
                              <Indicator size={8} color="red" offset={2}>
                                {item.icon}
                              </Indicator>
                            )
                          }
                          active={isActive(item.href)}
                          style={{ whiteSpace: 'nowrap' }}
                          rightSection={
                            showLabels && count > 0 ? (
                              item.href === '/inbox' ? (
                                <UnreadCount count={count} />
                              ) : (
                                <Badge size="sm" miw={22} px={6}>
                                  {count > 99 ? '99+' : count}
                                </Badge>
                              )
                            ) : undefined
                          }
                          onClick={() => setNavOpened(false)}
                          data-tour={NAV_TOUR_TARGETS[item.href]}
                          {...(item.href === '/wallet' ? { [RECORDS_TARGET_ATTR]: '' } : null)}
                        />
                      )
                    })}
                  </Box>
                ))}
            </Box>
          </AppShell.Section>
        </AppShell.Navbar>
      )}
      <AppShell.Main>
        <LayoutNestingContext.Provider value={true}>
          <Box maw={1280} mx="auto">
            {task && (
              <Alert mb="sm">
                <Group justify="space-between">
                  <Text size="sm">Opened for {activeOrg?.name || 'your organisation'}</Text>
                  <Button
                    size="xs"
                    onClick={() => {
                      endPortalTask()
                      void router.replace('/inbox')
                    }}
                  >
                    Back to inbox
                  </Button>
                </Group>
              </Alert>
            )}
            {needsSignIn ? null : children}
          </Box>
        </LayoutNestingContext.Provider>
        <Footer />
      </AppShell.Main>
      {mounted && signedIn && !publicPage && !task && !pinChangePending && (
        <PortalTours inOrg={isOrg} role={activeOrg?.role} />
      )}
    </AppShell>
  )
}

export default Layout
