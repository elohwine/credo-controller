import React, { useCallback, useEffect, useMemo, useState } from 'react'
import axios from 'axios'
import Layout from '@/components/Layout'
import { InboxGettingStarted, SectionTip } from '@/components/guides/SectionGuides'
import { getOrgScopedToken, getPersonalToken, readActiveOrganization } from '@/utils/organizationContext'
import {
    Anchor,
    Badge,
    Box,
    Button,
    Card,
    Container,
    Divider,
    Group,
    Paper,
    Modal,
    SimpleGrid,
    Stack,
    Text,
    Title,
    UnstyledButton,
} from '@mantine/core'
import {
    IconArrowRight,
    IconCircleCheck,
    IconBriefcase,
    IconCalendar,
    IconCash,
    IconCoins,
    IconFileText,
    IconId,
    IconMessage,
    IconMessagePlus,
    IconReceipt,
    IconSearch,
    IconShoppingCart,
    IconTool,
    IconInbox,
    IconFolder,
    IconBuilding,
    IconShare,
    IconUsers,
    IconChecklist,
} from '@tabler/icons-react'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { StatTile, type StatTileIcon } from '../../shared/StatTile'
import { CONTEXT_UPDATED_EVENT } from '@/lib/portalContext'
import { formatTxnTime, openInboxOffers } from '@/lib/inboxAttention'
import { nextStepCard, type NextStepItem } from '@/lib/nextSteps'
import { offerReplacement, stepRequiredLabel } from '@/components/finance/financeStages'
import { describeHolderActivity, type HolderActivityEntry } from '@/lib/holderActivity'
import { jobHeading } from '@/components/finance/jobAuditTrail'
import RequestSheet from '@/components/requests/RequestSheet'
import RecordCheckPanel from '@/components/records/RecordCheckPanel'
import JobsOverview, { portalJobsHref } from '@/components/home/JobsOverview'
import { MyJobsHome } from '../../shared/operations/JobsDashboard'
import { getPersonalWalletTenantId } from '@/utils/portalTenant'
import { SecurityReminder, type SecurityStatus } from '../../shared/security/AccountSecurity'
import { operationsApi } from '../../shared/operations/operationsApi'
import { TimeClock } from '../../shared/people/TimePanels'
import { usePortalOperations } from '@/lib/operations'
import { isRequestFlowRun } from '../../shared/requestDecision'
import {
    REQUEST_GROUP_WORDS,
    requestGroupsIn,
    requestKindsFor,
    SHOW_REQUEST_MENUS,
    type RequestContext,
    type RequestKind,
    type RequestKindIcon,
    type RequestOptions,
    type RequestRouteKey,
} from '@/lib/requestCatalog'

interface KpiTile {
    label: string
    value: string | number
    sub?: string
    color?: string
}

interface QuickLink {
    label: string
    description: string
    href?: string
    icon: React.ReactNode
    onClick?: () => void
    disabledLine?: string
}

interface AttentionItem {
    id: string
    title: string
    description: string
    action: string
    href: string
}

interface DashTile {
    label: string
    value: string | number
    href: string
}

/** One thing a person can ask for from Home. A link when it opens a screen, a button when it opens the Request sheet. */
const QuickLinkCard = ({ label, description, href, icon, onClick, disabledLine }: QuickLink) => {
    const card = (
        <Card
            withBorder
            radius="md"
            p="md"
            style={{
                cursor: disabledLine ? 'default' : 'pointer',
                opacity: disabledLine ? 0.6 : 1,
                height: '100%',
                transition: 'box-shadow 0.15s ease, transform 0.15s ease',
            }}
            onMouseEnter={(e) => {
                if (disabledLine) return
                ; (e.currentTarget as HTMLElement).style.boxShadow = '0 4px 20px rgba(33,136,202,0.15)'
                    ; (e.currentTarget as HTMLElement).style.transform = 'translateY(-2px)'
            }}
            onMouseLeave={(e) => {
                ; (e.currentTarget as HTMLElement).style.boxShadow = ''
                    ; (e.currentTarget as HTMLElement).style.transform = ''
            }}
        >
            <Group gap="sm" wrap="nowrap" align="flex-start">
                <Box
                    style={{
                        width: 40,
                        height: 40,
                        borderRadius: 10,
                        backgroundColor: 'var(--mantine-primary-color-light)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--mantine-primary-color-light-color)',
                        flexShrink: 0,
                    }}
                >
                    {icon}
                </Box>
                <Box style={{ minWidth: 0 }}>
                    <Text size="sm" fw={600}>
                        {label}
                    </Text>
                    <Text size="xs" c="dimmed" mt={2} lineClamp={2}>
                        {disabledLine || description}
                    </Text>
                </Box>
            </Group>
        </Card>
    )
    if (href && !onClick && !disabledLine) {
        return (
            <Anchor component={Link} href={href} underline="never">
                {card}
            </Anchor>
        )
    }
    if (onClick && !disabledLine) {
        return (
            <UnstyledButton onClick={onClick} style={{ width: '100%', display: 'block' }} aria-label={label}>
                {card}
            </UnstyledButton>
        )
    }
    return card
}

/** Where the catalogue rows that open a screen go on the website. */
const CATALOGUE_ROUTES: Record<RequestRouteKey, string> = {
    discover: '',
    purchase_request: '/finance/requisitions/new',
    new_job: '/finance/job-cards',
    collect_payment: '/finance?tab=ar',
    my_requests: '/requests/mine',
}

const CATALOGUE_ICONS: Record<RequestKindIcon, React.ReactNode> = {
    calendar: <IconCalendar size={20} />,
    receipt: <IconReceipt size={20} />,
    cash: <IconCash size={20} />,
    message: <IconMessage size={20} />,
    id: <IconId size={20} />,
    file: <IconFileText size={20} />,
    briefcase: <IconBriefcase size={20} />,
    search: <IconSearch size={20} />,
    cart: <IconShoppingCart size={20} />,
    tool: <IconTool size={20} />,
    coins: <IconCoins size={20} />,
}

/** Icon, colour and one line of context for each home figure. */
const TILE_LOOK: Record<string, { icon: StatTileIcon; color: string; hint: string; alertWhenAny?: boolean }> = {
    'Requests to decide': { icon: IconChecklist, color: 'orange', hint: 'Waiting for someone here to decide', alertWhenAny: true },
    'Documents received': { icon: IconInbox, color: 'blue', hint: 'Sent to this organisation' },
    'People with access': { icon: IconUsers, color: 'teal', hint: 'Team members and their roles' },
    'Waiting for you': { icon: IconInbox, color: 'orange', hint: 'Requests and documents to answer', alertWhenAny: true },
    'My records': { icon: IconFolder, color: 'blue', hint: 'Your saved documents' },
    Organisations: { icon: IconBuilding, color: 'teal', hint: 'Switch to a place you work' },
    'Your shares': { icon: IconShare, color: 'grape', hint: 'Records you have shown' },
}

const SectionTitle = ({ label, emoji }: { label: string; emoji?: string }) => (
    <Box mb="sm">
    <Text size="xs" fw={700} tt="uppercase" c="dimmed" style={{ letterSpacing: '0.06em' }}>
            {emoji && `${emoji}  `}
            {label}
        </Text>
        <Divider mt={4} />
    </Box>
)

export default function DashboardPage() {
    const router = useRouter()
    const [orgName, setOrgName] = useState<string | null>(null)
    const [readinessPercent, setReadinessPercent] = useState<number | null>(null)
    const [readinessState, setReadinessState] = useState<string | null>(null)
    const [attentionItems, setAttentionItems] = useState<AttentionItem[]>([])
    const [nextSteps, setNextSteps] = useState<NextStepItem[]>([])
    const [tiles, setTiles] = useState<DashTile[]>([])
    const [activity, setActivity] = useState<Array<{ id: string; title: string; at?: string; href?: string }>>([])
    // Finished items (closed jobs, cards dealt with): listed under Recent activity, like the phone Home.
    const [completedItems, setCompletedItems] = useState<Array<{ id: string; title: string; summary: string; at?: string }>>([])
    const [records, setRecords] = useState<Array<{ id: string; title: string }>>([])
    const [dashboardLoading, setDashboardLoading] = useState(true)
    const [contextVersion, setContextVersion] = useState(0)
    const [requestOptions, setRequestOptions] = useState<RequestOptions | null>(null)
    const [requestContext, setRequestContext] = useState<RequestContext>({ contextMode: 'personal' })
    const [requestOpen, setRequestOpen] = useState(false)
    const [checkOpen, setCheckOpen] = useState(false)
    const [requestKindId, setRequestKindId] = useState<string | undefined>(undefined)
    const [jobsToken, setJobsToken] = useState<string | null>(null)
    const [today, setToday] = useState('')

    const backendUrl = process.env.NEXT_PUBLIC_VC_REPO || 'http://localhost:3000'

    const [accountKey, setAccountKey] = useState<string | null>(null)
    useEffect(() => setAccountKey(getPersonalWalletTenantId() || null), [contextVersion])
    const { notify } = usePortalOperations()
    // Work time belongs to the person, so it uses their own account in either mode.
    const [personalToken, setPersonalToken] = useState<string | null>(null)
    useEffect(() => setPersonalToken(getPersonalToken() || null), [contextVersion])
    const personalApi = useMemo(() => (personalToken ? operationsApi(backendUrl, personalToken) : null), [backendUrl, personalToken])
    const loadSecurity = useCallback(async (): Promise<SecurityStatus> => {
        const res = await axios.get(`${backendUrl}/api/wallet/auth/security-status`, {
            headers: { Authorization: `Bearer ${getPersonalToken() || ''}` },
        })
        return res.data
    }, [backendUrl])

    const openRequest = (kindId?: string) => {
        setRequestKindId(kindId)
        setRequestOpen(true)
    }

    /** The same catalogue the Request sheet shows, laid out as cards on Home. */
    const catalogueRows = requestKindsFor(requestOptions, requestContext)
    const catalogueGroups = requestGroupsIn(catalogueRows)
    const catalogueCard = (row: RequestKind) => {
        const key = `${row.id}:${row.orgTenantId || ''}:${row.payoutJob?.workflowRunId || ''}`
        const href = row.routeKey && row.routeKey !== 'discover' ? CATALOGUE_ROUTES[row.routeKey] : undefined
        return (
            <QuickLinkCard
                key={key}
                label={row.label}
                description={row.line}
                icon={CATALOGUE_ICONS[row.icon]}
                href={href}
                onClick={href ? undefined : () => openRequest(row.payoutJob ? undefined : row.id)}
                disabledLine={row.disabledLine}
            />
        )
    }

    useEffect(() => {
        const refreshContext = () => setContextVersion((version) => version + 1)
        window.addEventListener(CONTEXT_UPDATED_EVENT, refreshContext)
        return () => window.removeEventListener(CONTEXT_UPDATED_EVENT, refreshContext)
    }, [])

    useEffect(() => {
        setDashboardLoading(true)
        setReadinessPercent(null)
        setReadinessState(null)
        setAttentionItems([])
        setNextSteps([])
        setTiles([])
        setActivity([])
        setRecords([])
        const activeOrg = readActiveOrganization()
        const orgToken = activeOrg?.orgTenantId ? getOrgScopedToken() : null
        const personalToken = getPersonalToken()
        setOrgName(activeOrg?.name || null)
        setJobsToken(orgToken)
        setToday(new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }))

        // What this person can ask for, from the same payload the Request sheet uses.
        const loadRequestCatalogue = async () => {
            setRequestOptions(null)
            const baseContext: RequestContext = activeOrg?.orgTenantId
        ? {
            contextMode: 'org',
            activeOrgTenantId: activeOrg.orgTenantId,
            activeOrgName: activeOrg.name,
            orgRole: activeOrg.role,
          }
                : { contextMode: 'personal' }
            setRequestContext(baseContext)
            if (!personalToken) return
            try {
                const res = await axios.get(`${backendUrl}/api/platform/requests/options`, {
                    headers: { Authorization: `Bearer ${personalToken}` },
                })
                setRequestOptions(res.data || null)
            } catch {
                setRequestOptions(null)
            }
            if (activeOrg?.orgTenantId && orgToken) {
                try {
                    const workflows = await axios.get(
                        `${backendUrl}/api/organizations/${encodeURIComponent(activeOrg.orgTenantId)}/workflows`,
                        { headers: { Authorization: `Bearer ${orgToken}` } },
                    )
                    const types = Array.isArray(workflows.data?.workflowTypes) ? workflows.data.workflowTypes.map(String) : []
                    setRequestContext({ ...baseContext, activeWorkflowTypes: types })
                } catch {
                    // The grid shows every organisation action when the workflow list is unavailable.
                }
            }
        }
        void loadRequestCatalogue()

        const load = async () => {
            try {
                const headers = orgToken
                    ? { Authorization: `Bearer ${orgToken}` }
                    : personalToken
                        ? { Authorization: `Bearer ${personalToken}` }
                        : undefined
                if (!headers) {
                    setTiles([
                        { label: 'Waiting for you', value: 0, href: '/inbox' },
                        { label: 'My records', value: 'Open', href: '/wallet' },
                        { label: 'Organisations', value: 'Open', href: '/' },
                        { label: 'Your shares', value: 0, href: '/activity' },
                    ])
                    return
                }

                const requests: Array<Promise<any>> = []
                if (activeOrg?.orgTenantId && orgToken) {
                    requests.push(
            axios.get(`${backendUrl}/api/organizations/${encodeURIComponent(activeOrg.orgTenantId)}/setup/readiness`, {
              headers,
            }),
                        axios.get(`${backendUrl}/api/wallet/credentials/pending-offers`, {
                            params: { holder: 'organization', status: 'open' },
                            headers,
                        }),
                        axios.get(`${backendUrl}/workflow-requests/inbound`, {
                            params: { status: 'pending', limit: 6 },
                            headers,
                        }),
                    )
                    const [readiness, offers, inbound] = await Promise.all(requests)
                    try {
                        const steps = await axios.get(
                            `${backendUrl}/api/organizations/${encodeURIComponent(activeOrg.orgTenantId)}/next-steps`,
                            { headers },
                        )
                        setNextSteps(Array.isArray(steps.data?.items) ? steps.data.items : [])
                    } catch {
                        setNextSteps([])
                    }
                    setReadinessPercent(readiness.data?.readinessPercent ?? null)
                    setReadinessState(readiness.data?.readinessState ?? null)
                    const offerRows: any[] = openInboxOffers(offers.data)
                    const inboundRows = Array.isArray(inbound.data) ? inbound.data : []
                    let memberCount = 0
                    try {
                        const [members, runs] = await Promise.all([
              axios.get(`${backendUrl}/api/organizations/${encodeURIComponent(activeOrg.orgTenantId)}/members`, {
                headers,
              }),
                            axios.get(`${backendUrl}/workflows/runs`, { headers, params: { limit: 8 } }),
                        ])
                        memberCount = Array.isArray(members.data) ? members.data.length : 0
                        const runRows = (Array.isArray(runs.data) ? runs.data : []).filter((run: any) => !isRequestFlowRun(run))
            setActivity(
              runRows.slice(0, 5).map((run: any) => {
                            const input = run.output?.workflowInput || run.input || {}
                            const at = run.updatedAt || run.updated_at || run.completedAt || run.createdAt || run.created_at
                            const field = /field|fept/i.test(String(run.workflowId || run.workflow_id || ''))
                            return {
                              id: String(run.id),
                              title: jobHeading(input).title,
                              at: at ? String(at) : '',
                              href: field ? `/finance/job-cards?runId=${encodeURIComponent(String(run.id))}` : undefined,
                            }
              }),
            )
                    } catch {
                        setActivity([])
                    }
                    setTiles([
                        { label: 'Requests to decide', value: inboundRows.length, href: '/requests' },
                        { label: 'Documents received', value: offerRows.length, href: '/inbox' },
                        { label: 'People with access', value: memberCount, href: '/hr?tab=team' },
                    ])
          setRecords(
            offerRows.slice(0, 4).map((row: any) => ({
                        id: String(row.id || row.offerId || row.title),
                        title: String(row.title || 'Record'),
            })),
          )
          setAttentionItems(
            [
                        ...offerRows.map((row: any) => ({
                            id: String(row.id || row.offerId || row.title),
                            title: String(row.title || 'Record waiting'),
                            description: offerReplacement(row.claims)?.note || 'Sent to this organisation',
                            action: 'Keep',
                            href: '/inbox',
                        })),
                        ...inboundRows.map((row: any) => ({
                            id: String(row.id || row.requestId || row.title),
                            title: String(row.title || 'Request waiting'),
                            description: String(row.description || 'This request needs a decision.'),
                            action: 'Open',
                            href: '/requests',
                        })),
            ].slice(0, 6),
          )
                } else {
                    const [offers, receiptsRes, activityRes, sharesRes, doneRes] = await Promise.all([
                        axios.get(`${backendUrl}/api/wallet/credentials/pending-offers`, { headers, params: { status: 'open' } }),
                        axios.get(`${backendUrl}/api/wallet/credentials/pending-receipts`, { headers }).catch(() => ({ data: [] })),
                        // Your own activity: cards you were given, what you shared and with whom.
            axios
              .get(`${backendUrl}/api/wallet/activity`, { headers, params: { limit: 5 } })
              .catch(() => ({ data: {} })),
            axios
              .get(`${backendUrl}/api/wallet/activity`, { headers, params: { limit: 1, kind: 'shared' } })
              .catch(() => ({ data: {} })),
            axios
              .get(`${backendUrl}/api/wallet/credentials/pending-offers`, { headers, params: { status: 'done' } })
              .catch(() => ({ data: {} })),
                    ])
                    const doneOffers: any[] = Array.isArray((doneRes as any).data?.offers) ? (doneRes as any).data.offers : []
                    setCompletedItems(
                        doneOffers.slice(0, 3).map((o) => ({
                            id: String(o.id || o.offerUri || ''),
                            title: String(o.title || 'Finished'),
                            summary: String(o.body || ''),
                            at: o.resolvedAt || o.createdAt || undefined,
                        })),
                    )
                    const offerRows: any[] = openInboxOffers(offers.data)
                    const receiptRows = (Array.isArray(receiptsRes.data) ? receiptsRes.data : []).filter(
                        (row: any) => String(row?.sourceType || '').toLowerCase() === 'payment',
                    )
                    const combinedAttention = [...offerRows, ...receiptRows]
          const activityItems: HolderActivityEntry[] = Array.isArray(activityRes.data?.items)
            ? activityRes.data.items
            : []
          setActivity(
            activityItems.map((entry) => {
              const line = describeHolderActivity(entry, {
                labelStep: (step) => stepRequiredLabel({ stageAction: step }),
              })
              return {
                id: entry.id,
                title: line.title,
                at: entry.occurredAt,
                href: `/activity?entry=${encodeURIComponent(entry.id)}`,
              }
            }),
          )
                    setTiles([
                        { label: 'Waiting for you', value: combinedAttention.length, href: '/inbox' },
                        { label: 'My records', value: 'Open', href: '/wallet' },
                        { label: 'Organisations', value: 'Open', href: '/' },
                        { label: 'Your shares', value: Number(sharesRes.data?.total) || 0, href: '/activity' },
                    ])
          setRecords(
            offerRows.slice(0, 4).map((row: any) => ({
                        id: String(row.id || row.offerId || row.title),
                        title: String(row.title || 'Record'),
            })),
          )
                    setNextSteps([])
          setAttentionItems(
            combinedAttention.slice(0, 6).map((row: any) => ({
                        id: String(row.id || row.offerId || row.title),
                        title: String(row.title || 'Record waiting'),
                        description: offerReplacement(row.claims)?.note || 'Waiting in your inbox.',
                        action: 'Open',
                        href: '/inbox',
            })),
          )
                }
            } catch {
                // The dashboard stays useful when one summary endpoint is unavailable.
                setAttentionItems([])
                setNextSteps([])
            } finally {
                setDashboardLoading(false)
            }
        }
        void load()
    }, [backendUrl, contextVersion])

  const readinessBadgeColor = readinessState === 'ready' ? 'teal' : readinessState === 'in_progress' ? 'yellow' : 'red'
    const step = nextStepCard(nextSteps, 'portal')

    return (
        <Layout title="Dashboard">
            <Container size="xl" py="xl">
                <Stack gap="xl">
                    <Group justify="space-between" align="flex-end" wrap="wrap">
                        <Box>
              {today && (
                <Text size="xs" c="dimmed" tt="uppercase" fw={700}>
                  {today}
                </Text>
              )}
                            <Title order={2}>{orgName ? `Hello, ${orgName}` : 'Hello'}</Title>
                            <Text c="dimmed" size="sm" mt={4}>
                                {orgName ? 'Here is what needs you in this organisation.' : 'Here is what needs you.'}
                            </Text>
                        </Box>
                        <Group gap="xs" wrap="wrap" role="group" aria-label="Quick actions">
                            <Button
                                component={Link}
                                href={orgName ? '/finance/job-cards' : '/wallet'}
                                rightSection={<IconArrowRight size={16} />}
                            >
                                {orgName ? 'Start a job' : 'Share a record'}
                            </Button>
              {SHOW_REQUEST_MENUS && (
                <Button variant="light" leftSection={<IconMessagePlus size={16} />} onClick={() => openRequest()}>
                                Request
                            </Button>
              )}
              <Button variant="light" leftSection={<IconCircleCheck size={16} />} onClick={() => setCheckOpen(true)}>
                                Check a record
                            </Button>
                        </Group>
                        <Modal opened={checkOpen} onClose={() => setCheckOpen(false)} title="Check a record" centered>
                            <Text size="sm" c="dimmed" mb="sm">
                                Paste the reference from a record issued here. Anyone can check one.
                            </Text>
                            {checkOpen && <RecordCheckPanel />}
                        </Modal>
                    </Group>

                    <InboxGettingStarted wrap={{ maxWidth: 720 }} />
                    <SectionTip tip="tip_home" role={orgName ? readActiveOrganization()?.role : null} wrap={{ maxWidth: 720 }} />

                    {readinessPercent != null && orgName && (
                        <Group gap="xs">
                            <Badge color={readinessBadgeColor} size="lg">
                {readinessState === 'ready'
                  ? 'Ready'
                  : readinessState === 'in_progress'
                    ? 'Setup in progress'
                    : 'Setup needed'}
                            </Badge>
              <Anchor component={Link} href="/organization/setup" size="sm">
                Open setup
              </Anchor>
                        </Group>
                    )}

          {accountKey && (
            <SecurityReminder
              load={loadSecurity}
              surface="web"
              accountKey={accountKey}
              onOpen={() => void router.push('/account-security')}
            />
          )}

          <TimeClock api={personalApi} surface="portal" notify={notify} />

          {!orgName && (
            <MyJobsHome
              key={contextVersion}
              api={personalApi}
              surface="portal"
              onOpen={(target) => void router.push(portalJobsHref(target))}
            />
          )}

          {orgName && jobsToken && (
            <JobsOverview
              key={`${contextVersion}:${jobsToken.slice(-12)}`}
              backendUrl={backendUrl}
              token={jobsToken}
              canManage={['owner', 'admin', 'dispatcher', 'manager'].includes(
                String(readActiveOrganization()?.role || '').toLowerCase(),
              )}
            />
          )}

                    {orgName && (dashboardLoading || step) && (
                        <Paper withBorder radius="lg" p="lg">
              <Text size="xs" c="dimmed" tt="uppercase" fw={700}>
                Next step
              </Text>
              {dashboardLoading && (
                <Text size="sm" c="dimmed" mt="xs">
                  Checking what is waiting…
                </Text>
              )}
                            {!dashboardLoading && !step && (
                <Text fw={600} mt="xs">
                  You're up to date
                </Text>
                            )}
                            {!dashboardLoading && step && (
                                <Stack gap={4} mt="xs">
                                    <Anchor component={Link} href={step.href} fw={600}>
                                        {step.sentence}
                                    </Anchor>
                  <Text size="sm" c="dimmed" lineClamp={2}>
                    {step.detail}
                  </Text>
                                    {step.moreLabel && (
                                        <Anchor component={Link} href={step.moreHref} size="sm">
                                            {step.moreLabel}
                                        </Anchor>
                                    )}
                                </Stack>
                            )}
                        </Paper>
                    )}

                    <SimpleGrid cols={{ base: orgName ? 1 : 2, xs: orgName ? 3 : 2, md: orgName ? 3 : 4 }} spacing="md">
            {(tiles.length
              ? tiles
              : orgName
                ? [
                    { label: 'Requests to decide', value: dashboardLoading ? '…' : 0, href: '/requests' },
                    { label: 'Documents received', value: dashboardLoading ? '…' : 0, href: '/inbox' },
                    { label: 'People with access', value: dashboardLoading ? '…' : 0, href: '/hr?tab=team' },
                  ]
                : [
                    { label: 'Waiting for you', value: dashboardLoading ? '…' : 0, href: '/inbox' },
                    { label: 'My records', value: dashboardLoading ? '…' : 'Open', href: '/wallet' },
                    { label: 'Organisations', value: dashboardLoading ? '…' : 'Open', href: '/' },
                    { label: 'Your shares', value: dashboardLoading ? '…' : 0, href: '/activity' },
                  ]
            ).map((tile) => {
              const look = TILE_LOOK[tile.label]
              const count = typeof tile.value === 'number' ? tile.value : 0
              return (
                <StatTile
                  key={tile.label}
                  label={tile.label}
                  value={tile.value}
                  hint={look?.hint}
                  icon={look?.icon}
                  color={look?.color}
                  alert={Boolean(look?.alertWhenAny && count > 0)}
                  onClick={() => void router.push(tile.href)}
                />
              )
            })}
                    </SimpleGrid>

                    <Paper withBorder radius="lg" p="lg">
            <Title order={3} mb="sm">
              {orgName ? 'Requests and documents' : 'Needs you'}
            </Title>
            {dashboardLoading && (
              <Text size="sm" c="dimmed">
                Checking what is waiting…
              </Text>
                        )}
            {!dashboardLoading && attentionItems.length === 0 && (
              <Text size="sm" c="dimmed">
                {orgName
                  ? 'No requests or documents are waiting. Jobs that need attention are listed above.'
                  : 'You are all caught up.'}
              </Text>
            )}
                        <Stack gap="sm">
                            {attentionItems.map((item) => (
                                <Group key={item.id} justify="space-between" wrap="nowrap">
                                    <Box style={{ minWidth: 0 }}>
                    <Text fw={600} truncate>
                      {item.title}
                    </Text>
                    <Text size="sm" c="dimmed" lineClamp={1}>
                      {item.description}
                    </Text>
                                    </Box>
                  <Button component={Link} href={item.href} size="sm" variant="light">
                    {item.action}
                  </Button>
                                </Group>
                            ))}
                        </Stack>
                    </Paper>

                    {SHOW_REQUEST_MENUS && catalogueGroups.length > 0 && (
                        <Paper withBorder radius="lg" p="lg">
                            <Group justify="space-between" align="flex-end" mb="sm">
                                <Box>
                                    <Title order={3}>Ask for something</Title>
                                    <Text size="sm" c="dimmed">
                                        {orgName
                                            ? 'A purchase, a job, or a bill this organisation can run. Not a request to another supplier. Only what was turned on in setup is listed.'
                                            : 'Time off, an expense, a payout, a record sent again, or a quote from a business.'}
                                    </Text>
                                </Box>
                <Anchor component={Link} href={orgName ? '/requests' : '/requests/mine'} size="sm">
                  {orgName ? 'Requests' : 'My requests'}
                </Anchor>
                            </Group>
                            <Stack gap="md">
                                {catalogueGroups.map((group) => (
                                    <Box key={group}>
                                        <SectionTitle label={REQUEST_GROUP_WORDS[group].title} />
                                        <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="sm">
                                            {catalogueRows.filter((row) => row.group === group).map(catalogueCard)}
                                        </SimpleGrid>
                                    </Box>
                                ))}
                            </Stack>
                        </Paper>
                    )}

                    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
                        <Paper withBorder radius="md" p="md">
                            <Group justify="space-between" align="center" mb="sm">
                                <Title order={4}>Recent activity</Title>
                {!orgName && (
                  <Anchor component={Link} href="/activity" size="sm">
                    View all
                  </Anchor>
                )}
                            </Group>
              {activity.length === 0 && (
                <Text size="sm" c="dimmed">
                  Nothing new yet.
                </Text>
              )}
                            <Stack gap={6}>
                                {activity.map((item) => (
                                    <Group key={item.id} justify="space-between" wrap="nowrap" gap="sm">
                                        {item.href ? (
                      <Anchor component={Link} href={item.href} size="sm" truncate style={{ minWidth: 0 }} c="inherit">
                        {item.title}
                      </Anchor>
                                        ) : (
                      <Text size="sm" truncate style={{ minWidth: 0 }}>
                        {item.title}
                      </Text>
                    )}
                    {item.at && (
                      <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                        {formatTxnTime(item.at)}
                      </Text>
                                        )}
                                    </Group>
                                ))}
                            </Stack>
                        </Paper>
                        <Paper withBorder radius="md" p="md">
              <Title order={4} mb="sm">
                Recent records
              </Title>
              {records.length === 0 && (
                <Text size="sm" c="dimmed">
                  No records waiting.
                </Text>
              )}
                            <Stack gap={6}>
                                {records.map((item) => (
                  <Anchor key={item.id} component={Link} href="/wallet" size="sm">
                    {item.title}
                  </Anchor>
                                ))}
                            </Stack>
                        </Paper>
                    </SimpleGrid>
                    {completedItems.length > 0 && (
                        <Paper withBorder radius="md" p="md">
                            <Group justify="space-between" align="center" mb="sm">
                                <Title order={4}>Completed</Title>
                                <Anchor component={Link} href="/inbox?attention=done" size="sm">
                                    View all
                                </Anchor>
                            </Group>
                            <Stack gap={6}>
                                {completedItems.map((item) => (
                                    <Group key={item.id || item.title} justify="space-between" wrap="nowrap" gap="sm">
                                        <Anchor component={Link} href="/inbox?attention=done" size="sm" truncate style={{ minWidth: 0 }} c="inherit">
                                            {item.title}
                                        </Anchor>
                                        {item.at && (
                                            <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                                                {formatTxnTime(item.at)}
                                            </Text>
                                        )}
                                    </Group>
                                ))}
                            </Stack>
                        </Paper>
                    )}
                </Stack>
            </Container>
            <RequestSheet
                opened={requestOpen}
                onClose={() => setRequestOpen(false)}
                context={requestContext}
                initialKindId={requestKindId}
            />
        </Layout>
    )
}
