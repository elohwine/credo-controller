import React, { useState, useEffect, useCallback, useContext, useRef } from 'react'
import { jobOrderTypeBadge } from '../../../shared/operations/jobOptions'
import axios from 'axios'
import { notifications } from '@mantine/notifications'
import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'next/router'
import { portalQueryKeys, PORTAL_STALE_TIME, portalSessionScope } from '@/lib/queries/keys'
import { currentAccountId } from '@/lib/savedAccounts'
import { taskProgress } from '../../../shared/state/taskStore'
import {
  Title,
  Text,
  Group,
  Paper,
  Badge,
  Button,
  Checkbox,
  Skeleton,
  Stack,
  Grid,
  SimpleGrid,
  Card,
  ActionIcon,
  Alert,
  Box,
  Divider,
  SegmentedControl,
  Table,
  Modal,
  Textarea,
  TextInput,
  Tooltip,
} from '@mantine/core'
import {
  IconBriefcase,
  IconMapPin,
  IconCalendar,
  IconUser,
  IconEye,
  IconRefresh,
  IconPlus,
  IconCalendarStats,
  IconUserQuestion,
  IconUserCheck,
  IconProgress,
  IconPlayerPause,
  IconAlertTriangle,
  IconCircleCheck,
  IconArchive,
  IconArchiveOff,
  IconMail,
  IconInbox,
} from '@tabler/icons-react'
import { JOB_INVOICE_REF_LABELS, jobInvoiceRefs } from '../../../../src/config/jobClientInvoice'
import { FIELD_JOB_SOURCE_OPTIONS, fieldJobSourceLabel, fieldJobSourceOf } from '../../../../src/config/fieldJobSource'
import { formatUkTime } from '../../../../src/services/integrations/mailClock'
import { StatTile } from '../../../shared/StatTile'
import JobCardDetail from './JobCardDetail'
import NewJobModal from './NewJobModal'
import { EnvContext } from '@/pages/_app'
import { getPreferredTenantToken } from '@/utils/portalTenant'
import { getPortalTaskPass, readActiveOrganization, refreshPortalJobTaskPass } from '@/utils/organizationContext'
import { jobStatusColor as getStatusColor, jobStatusLabel as getStatusLabel } from '../finance/financeStages'
import { jobNumberOf, jobSpecialInstructions } from '../finance/jobAuditTrail'
import { endPortalTask, getPortalTask } from '@/lib/portalContext'
import { usePortalOperations } from '@/lib/operations'
import {
  OPEN_FIELD_JOB_CATEGORIES,
  fieldJobArchived,
  fieldJobAssigneeId,
  fieldJobCategory,
  fieldJobFinishedDay,
  fieldJobInput,
  fieldJobIsDone,
  fieldJobOnWorkingList,
  fieldJobPriority,
  fieldJobStatusIsDoneFilter,
  fieldJobStep,
  fieldJobUrgent,
  isFieldJobRun,
  jobNeedsAttention,
  jobsListMatchesSearch,
  type FieldJobCategory as JobCategory,
} from '../../../../src/config/fieldJobCategory'
import { IncomingJobs } from '../../../shared/operations/IncomingJobs'
import { JobsOfficeMenu } from '../../../shared/operations/JobsOfficeMenu'
import { JobBoardRowActions } from '../../../shared/operations/JobBoardRowActions'
import { JOB_WAITING_FLAG_DAYS, jobWaitingDays } from '../../../shared/operations/operationsApi'
import { JobMarkBadges } from '../../../shared/operations/JobMarkBadges'
import {
  ATTENTION_WORDS,
  JOB_CATEGORY_WORDS,
  JOB_MARKS,
  type AttentionItem,
  type JobDetailsInput,
  type JobMark,
  type JobReport,
} from '../../../shared/operations/operationsApi'
import { JobBoard } from '../../../shared/operations/JobBoard'
import { jobClientWait } from '../../../shared/fieldJobOutcomes'
import { DataTable, useClientList, useListState, type DataColumn } from '../../../shared/DataTable'
import { inDateRange, ListFilters } from '../../../shared/ListFilters'
import { enrolledJobMembers } from '../../../shared/jobPeople'
import type { SortValue } from '../../../../src/config/listPage'
import { hasOmittedStageFiles, keepLoadedStageFiles } from '../../../../src/config/stageAttachment'

const PAGE = 50
const JOBS_REFRESH_MS = 60_000

const jobReceivedAt = (job: JobCard) => String(job.created_at || (job as any).createdAt || '')
const receivedWords = (job: JobCard) => formatUkTime(jobReceivedAt(job)) || '—'
const sourceBadge = (job: JobCard) => {
  const source = fieldJobSourceOf(fieldJobInput(job))
  return (
    <Badge
      variant="light"
      color={source === 'email' ? 'blue' : source === 'import' ? 'cyan' : source === 'booking' ? 'teal' : 'gray'}
      leftSection={source === 'email' ? <IconMail size={12} /> : undefined}
    >
      {fieldJobSourceLabel(source)}
    </Badge>
  )
}

const priorityWords = (job: JobCard) => {
  const priority = fieldJobPriority(job)
  if (priority === 'urgent' || (!priority && fieldJobUrgent(job))) return 'Urgent'
  if (priority === 'out_of_hours') return 'Out of hours'
  if (priority === 'normal') return 'Normal'
  return 'Not set'
}
const branchOf = (job: JobCard) => {
  const input = fieldJobInput(job)
  return String(input.branch || input.importedDetails?.branch || '').trim()
}
const JOB_SORTS: Record<string, SortValue<JobCard>> = {
    job: (job) => jobNumberOf(fieldJobInput(job)),
    store: (job) => fieldJobInput(job).storeNumber || '',
    priority: (job) => priorityWords(job),
    customer: (job) => fieldJobInput(job).clientName,
    address: (job) => fieldJobInput(job).location,
    assigned: (job) => fieldJobAssigneeId(job),
    assignedAt: (job) => String((job.output || {}).assignment?.assignedAt || (job.output || {}).assignedAt || ''),
    branch: (job) => branchOf(job),
    scheduled: (job) => fieldJobInput(job).scheduledDate || job.created_at,
    received: (job) => jobReceivedAt(job),
    source: (job) => fieldJobSourceLabel(fieldJobSourceOf(fieldJobInput(job))),
    status: (job) => fieldJobCategory(job),
    step: (job) => fieldJobStep(job) || '',
    externalRef: (job) => jobInvoiceRefs(job.output).external,
    invoiceRef: (job) => jobInvoiceRefs(job.output).invoice,
}

interface JobCard {
  id: string
  status: string
  workflowId: string
  input?: any
  output?: any
  created_at: string
  updated_at: string
  authToken?: string
  authContext?: 'personal' | 'org'
}

const jobInput = (job: JobCard) => fieldJobInput(job)

/** A table cell that becomes a field when clicked, for the jobs list. */
function EditableJobCell({
  value,
  label,
  canEdit,
  multiline,
  kind = 'text',
  onSave,
}: {
  value: string
  label: string
  canEdit: boolean
  multiline?: boolean
  kind?: 'text' | 'date'
  onSave: (next: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value)
  if (!canEdit) return value ? <Text size="sm" lineClamp={2} title={value}>{value}</Text> : <>{'—'}</>
  if (!open) {
    return (
      <Text
        size="sm"
        lineClamp={multiline ? 2 : 1}
        title={value ? `${value}. Click to edit.` : `Click to edit ${label}.`}
        style={{ cursor: 'text', minHeight: 22 }}
        onClick={(event) => {
          event.stopPropagation()
          setDraft(value)
          setOpen(true)
        }}
      >
        {value || '—'}
      </Text>
    )
  }
  const commit = () => {
    const next = draft.trim()
    setOpen(false)
    if (next !== value) void onSave(next)
  }
  const stop = (event: React.MouseEvent | React.KeyboardEvent) => event.stopPropagation()
  if (multiline) {
    return (
      <Textarea
        aria-label={label}
        size="xs"
        autosize
        minRows={2}
        maxRows={6}
        value={draft}
        autoFocus
        onClick={stop}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          stop(event)
          if (event.key === 'Escape') {
            setDraft(value)
            setOpen(false)
          }
        }}
      />
    )
  }
  return (
    <TextInput
      aria-label={label}
      size="xs"
      type={kind === 'date' ? 'date' : 'text'}
      value={draft}
      autoFocus
      onClick={stop}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        stop(event)
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') {
          setDraft(value)
          setOpen(false)
        }
      }}
    />
  )
}
const jobAssigneeId = (job: JobCard) => fieldJobAssigneeId(job)
type BoardCategory = Exclude<JobCategory, 'arrived'>
// The board counts an arrived job as in progress; its badge still says "Arrived on site".
const jobCategory = (job: JobCard): BoardCategory => {
    const category = fieldJobCategory(job)
    return category === 'arrived' ? 'active' : category
}

function isWaitingOverWeek(job: JobCard, now = Date.now()): boolean {
    if (jobCategory(job) !== 'pending') return false
    return (
      jobWaitingDays(
        { category: 'pending', createdAt: String(job.created_at || (job as any).createdAt || '') },
        now,
      ) >= JOB_WAITING_FLAG_DAYS
    )
}

export default function JobCardsBoard() {
  const env = useContext(EnvContext)
  const queryClient = useQueryClient()
  const [jobs, setJobs] = useState<JobCard[]>([])
  const [loading, setLoading] = useState(true)
  const [jobsLoadError, setJobsLoadError] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<string | null>('all')
  const [query, setQuery] = useState('')
  const [sourceFilter, setSourceFilter] = useState<string | null>('all')
  const [storeFilter, setStoreFilter] = useState<string | null>('all')
  const [workerFilter, setWorkerFilter] = useState<string | null>('all')
  const [fromDay, setFromDay] = useState('')
  const [toDay, setToDay] = useState('')
  const [storeChoices, setStoreChoices] = useState<Array<{ value: string; label: string }>>([])
  const [viewMode, setViewMode] = useState<'list' | 'cards'>('list')
  const [selectedJob, setSelectedJob] = useState<JobCard | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const [showNewJob, setShowNewJob] = useState(false)
  const [showBoard, setShowBoard] = useState(false)
  const [boardView, setBoardView] = useState<'list' | 'reports'>('list')
  const [limit, setLimit] = useState(PAGE)
  const [hasMore, setHasMore] = useState(false)
  const [canCreate, setCanCreate] = useState(false)
  const [mailSyncing, setMailSyncing] = useState(false)
  const [memberNames, setMemberNames] = useState<Record<string, string>>({})
  const [teamMembers, setTeamMembers] = useState<
    Array<{ userId: string; role: string; displayName?: string; phone?: string; status?: string; invitePending?: boolean }>
  >([])
  const { api: operations, notify } = usePortalOperations()
    // Stuck jobs are rows in the list with a flag, not a second list of the same jobs.
  const [attention, setAttention] = useState<Map<string, AttentionItem>>(new Map())
    // Counts for every job, not only the newest ones loaded into the list.
  const [totals, setTotals] = useState<JobReport['counts'] | null>(null)
  const [marks, setMarks] = useState<Record<string, JobMark[]>>({})

    useEffect(() => {
    const role = String(readActiveOrganization()?.role || '').toLowerCase()
    setCanCreate(['owner', 'admin', 'dispatcher', 'manager'].includes(role))
  }, [])

    // People are shown by name, never by id.
    useEffect(() => {
    const org = readActiveOrganization()
    const token = localStorage.getItem('credoOrgToken') || getPreferredTenantToken()
    if (!org?.orgTenantId || !token) return
    const credoBackend = env.NEXT_PUBLIC_VC_REPO
    if (!credoBackend) return
    axios
      .get(`${credoBackend}/api/organizations/${encodeURIComponent(org.orgTenantId)}/members`, {
            headers: { Authorization: `Bearer ${token}` },
      })
      .then((res) => {
        const rows = Array.isArray(res.data) ? res.data : []
        setTeamMembers(
          rows
            .filter((m: any) => m?.userId)
            .map((m: any) => ({
                userId: String(m.userId),
                role: String(m.role || 'member'),
                displayName: m.displayName ? String(m.displayName) : undefined,
                phone: m.phone ? String(m.phone) : undefined,
                status: m.status ? String(m.status) : undefined,
                invitePending: m.invitePending,
            })),
        )
        const names: Record<string, string> = {}
            for (const m of rows) {
          if (!m?.userId) continue
          const name = String(m.displayName || '').trim()
          const generic = !name || /^(organization owner|team member)$/i.test(name)
          const userId = String(m.userId)
          const role = String(m.role || '').toLowerCase()
                names[userId] = !generic
                    ? name
                    : m.phone
                        ? String(m.phone)
                        : role === 'owner'
                            ? 'Organization owner'
                            : role === 'field_worker'
                                ? 'Field worker'
                  : `Team member · ${userId.slice(0, 6)}`
            }
        setMemberNames(names)
      })
      .catch(() => {
        /* names stay as fallbacks */
      })
  }, [env.NEXT_PUBLIC_VC_REPO])

  useEffect(() => {
    if (!operations || getPortalTaskPass()) return
    operations
      .stores()
      .then((items) =>
        setStoreChoices(
          items
            .filter((store) => store.storeNumber)
            .map((store) => ({
              value: store.storeNumber,
              label: store.name ? `${store.storeNumber} · ${store.name}` : `Store ${store.storeNumber}`,
            })),
        ),
      )
      .catch(() => setStoreChoices([]))
  }, [operations])

    // The backend address can change while a load is still running; only the newest load may fill the list.
  const fetchSeq = useRef(0)
  const loadingRef = useRef(false)
    const fetchJobs = useCallback(async (options?: { quiet?: boolean } | React.MouseEvent) => {
  if (!env.NEXT_PUBLIC_VC_REPO) return
    // A background refresh never interrupts a load the person asked for, and never shows a spinner or error.
    const quiet = Boolean(options && 'quiet' in options && options.quiet)
    if (quiet && loadingRef.current) return
    const seq = ++fetchSeq.current
    const stale = () => seq !== fetchSeq.current
    const listTaskId = quiet ? '' : 'jobs-list-load'
    if (!quiet) {
      loadingRef.current = true
      setLoading(true)
      setJobsLoadError(null)
      taskProgress.start({
        id: listTaskId,
        kind: 'generic',
        title: 'Loading jobs…',
        blocking: false,
      })
    }
        try {
      const credoBackend = env.NEXT_PUBLIC_VC_REPO

      const contextMode = localStorage.getItem('credoContextMode') === 'org' ? 'org' : 'personal'
      const preferredToken = getPreferredTenantToken()
      const walletToken = localStorage.getItem('walletToken')
      const orgToken = localStorage.getItem('credoOrgToken')
      const task = getPortalTask()
      const taskRunId = task ? new URL(window.location.href).searchParams.get('runId') : null
      const scope = portalSessionScope(
        currentAccountId(),
        contextMode,
        readActiveOrganization()?.orgTenantId || null,
      )

      const loadRows = async (): Promise<{ feJobs: any[]; hasMore: boolean }> => {
        const orderedCandidates = taskRunId
          ? [{ token: orgToken, context: 'org' as const }]
          : contextMode === 'org'
            ? [
                { token: orgToken, context: 'org' as const },
                { token: preferredToken, context: 'org' as const },
                { token: walletToken, context: 'personal' as const },
              ]
            : [
                { token: walletToken, context: 'personal' as const },
                { token: preferredToken, context: 'personal' as const },
                { token: orgToken, context: 'org' as const },
              ]

        const candidates = orderedCandidates.filter((entry, index, list) => {
          if (!entry.token) return false
          return list.findIndex((candidate) => candidate.token === entry.token) === index
        })

        if (candidates.length === 0) return { feJobs: [], hasMore: false }

        // One list request. The next sign-in is tried only when the first one is refused or fails,
        // so a refresh no longer sends the heaviest request twice.
        const responses: Array<{ rows: any[]; context: 'org' | 'personal'; error: unknown }> = []
        // The inbox's job opens light (no photos or files) and reads its files straight after.
        const requestUrl = taskRunId
          ? `${credoBackend}/workflows/runs/${encodeURIComponent(taskRunId)}?view=light`
          : `${credoBackend}/workflows/runs?limit=${limit}`
        for (const { token, context } of candidates) {
          try {
            const res = await axios.get(requestUrl, { headers: { Authorization: `Bearer ${token}` }, timeout: 45_000 })
            const rows = taskRunId ? [res.data] : Array.isArray(res.data) ? res.data : []
            responses.push({
              rows: rows.map((row: any) => ({ ...row, authToken: token, authContext: context })),
              context,
              error: undefined,
            })
            break
          } catch (error) {
            if (taskRunId && context === 'org' && axios.isAxiosError(error) && error.response?.status === 401) {
              const refreshedToken = await refreshPortalJobTaskPass(credoBackend, taskRunId)
              if (refreshedToken) {
                const res = await axios.get(requestUrl, {
                  headers: { Authorization: `Bearer ${refreshedToken}` },
                  timeout: 45_000,
                })
                responses.push({
                  rows: [{ ...res.data, authToken: refreshedToken, authContext: 'org' }],
                  context: 'org',
                  error: undefined,
                })
                break
              }
            }
            if (taskRunId) throw error
            responses.push({ rows: [], context, error })
          }
        }

        const contextFailed = responses.find((response) => response.context === contextMode && response.error)
        if (contextFailed && !responses.some((response) => response.context === contextMode && !response.error)) {
          throw contextFailed.error
        }
        const mergedRows = responses.flatMap((response) => response.rows)
        const byRunId = new Map<string, any>()
        for (const row of mergedRows) {
          const runId = String(row.id || '').trim()
          if (!runId || byRunId.has(runId)) continue
          byRunId.set(runId, row)
        }

        const dedupedRows = Array.from(byRunId.values())
        const feJobs = taskRunId ? dedupedRows : dedupedRows.filter((job: any) => isFieldJobRun(job))
        return {
          feJobs,
          hasMore: !taskRunId && responses.some(({ rows }) => rows.length >= limit),
        }
      }

      const queryKey = portalQueryKeys.jobs(scope, limit, taskRunId)
      const loaded = await queryClient.fetchQuery({
        queryKey,
        staleTime: quiet ? 0 : PORTAL_STALE_TIME.jobs,
        queryFn: loadRows,
      })
      // Quiet refresh must write the cache so a later Refresh cannot roll back to a 15s-stale list.
      if (quiet) queryClient.setQueryData(queryKey, loaded)

      if (stale()) return
      setHasMore(loaded.hasMore)
      setJobs(loaded.feJobs)
            // Keep the open drawer in step with the refreshed list so actions show their result immediately.
            setSelectedJob((current) => {
        if (!current) return current
        const fresh = loaded.feJobs.find((job: any) => String(job.id) === String(current.id))
        return fresh ? keepLoadedStageFiles(fresh, current) : current
      })
        } catch (err) {
      if (stale() || quiet) return
      console.error('Failed to fetch job cards:', err)
      const message = axios.isAxiosError(err)
        ? String(err.response?.data?.error || err.response?.data?.message || err.message)
        : 'The job list could not be loaded. Try again.'
      setJobsLoadError(message)
      notifications.show({
        title: 'Could not load jobs',
        message,
        color: 'red',
      })
        } finally {
      if (listTaskId) taskProgress.end(listTaskId)
      if (!quiet) loadingRef.current = false
      if (!stale() && !quiet) setLoading(false)
        }
  }, [env.NEXT_PUBLIC_VC_REPO, limit, queryClient])

    useEffect(() => {
    fetchJobs()
  }, [fetchJobs])

  // Emailed and booked jobs arrive on the server at any time; keep the open list current.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') void fetchJobs({ quiet: true })
    }
    const timer = window.setInterval(refresh, JOBS_REFRESH_MS)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [fetchJobs])

  const router = useRouter()
  const openedFromQuery = useRef<string | null>(null)

    // Home links straight to a filtered list, e.g. `/finance/job-cards?status=done&from=&to=`.
    useEffect(() => {
    if (!router.isReady) return
    const status = String(router.query.status || '').trim()
    if (status) {
      // Legacy Home/Completed links use status=completed; the Done filter is status=done.
      setStatusFilter(status === 'completed' ? 'done' : status)
      setLimit((current) => Math.max(current, 1000))
    } else {
      setStatusFilter((current) => (current && current !== 'all' ? 'all' : current))
    }
    const from = String(router.query.from || '').trim()
    const to = String(router.query.to || '').trim()
    setFromDay(/^\d{4}-\d{2}-\d{2}$/.test(from) ? from : '')
    setToDay(/^\d{4}-\d{2}-\d{2}$/.test(to) ? to : '')
        if (router.query.report === '1') {
      setBoardView('reports')
      setShowBoard(true)
        }
  }, [router.isReady, router.query.status, router.query.from, router.query.to, router.query.report])

    // A stuck job may be older than the 50 runs on the board: load it by itself when it is not there.
    const openJobById = async (runId: string) => {
      const loaded = jobs.find((job) => String(job.id) === runId)
      if (loaded) {
        setSelectedJob(loaded)
        return
      }
      const token = localStorage.getItem('credoOrgToken') || getPreferredTenantToken()
      const credoBackend = env.NEXT_PUBLIC_VC_REPO
      if (!credoBackend) {
        notify('The job service is unavailable. Try again shortly.', 'error')
        return
      }
      if (!token) {
        notify('Open this job again from your inbox to restore access.', 'error')
        return
      }
      const openTaskId = `job-open:${runId}`
      taskProgress.start({
        id: openTaskId,
        kind: 'job_open',
        title: 'Opening the job…',
        detail: 'Loading the job and its steps.',
        blocking: true,
      })
      try {
        const request = (authToken: string) =>
          axios.get(`${credoBackend}/workflows/runs/${encodeURIComponent(runId)}`, {
            params: { view: 'light' },
            headers: { Authorization: `Bearer ${authToken}` },
            timeout: 45_000,
          })
        let activeToken = token
        let response: Awaited<ReturnType<typeof request>>
        try {
          response = await request(activeToken)
        } catch (error) {
          if (!axios.isAxiosError(error) || error.response?.status !== 401) throw error
          const refreshedToken = await refreshPortalJobTaskPass(credoBackend, runId)
          if (!refreshedToken) throw error
          activeToken = refreshedToken
          response = await request(activeToken)
        }
        setSelectedJob({ ...response.data, authToken: activeToken, authContext: 'org' })
      } catch (error) {
        const message = axios.isAxiosError(error)
          ? String(error.response?.data?.message || error.response?.data?.error || error.message)
          : error instanceof Error
            ? error.message
            : 'That job could not be opened. Refresh the list and try again.'
        notify(message, 'error')
      } finally {
        taskProgress.end(openTaskId)
      }
    }

    // The list leaves out large step files; the open job reads itself once to show them.
    const selectedNeedsFiles = selectedJob && hasOmittedStageFiles(selectedJob.output) ? String(selectedJob.id) : ''
    const [filesLoading, setFilesLoading] = useState(false)
    useEffect(() => {
    if (!selectedNeedsFiles) return
    const token = (selectedJob as any)?.authToken || localStorage.getItem('credoOrgToken') || getPreferredTenantToken()
    if (!token) return
    let cancelled = false
    const filesTaskId = `job-files:${selectedNeedsFiles}`
    setFilesLoading(true)
    taskProgress.start({
      id: filesTaskId,
      kind: 'generic',
      title: "Loading this job's steps…",
      detail: 'Fetching photos and files.',
      blocking: false,
    })
    axios
      .get(`${env.NEXT_PUBLIC_VC_REPO}/workflows/runs/${encodeURIComponent(selectedNeedsFiles)}`, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 45_000,
      })
      .then((res) => {
        if (cancelled || !res.data?.id) return
        setSelectedJob((current) =>
          current && String(current.id) === selectedNeedsFiles
            ? { ...current, ...res.data, authToken: (current as any).authToken, authContext: (current as any).authContext }
            : current,
        )
      })
      .catch(() => {
        if (cancelled) return
        notifications.show({
          title: 'Photos and files did not load',
          message: 'Close the job and open it again to try once more.',
          color: 'red',
        })
      })
      .finally(() => {
        taskProgress.end(filesTaskId)
        if (!cancelled) setFilesLoading(false)
      })
    return () => {
      cancelled = true
      taskProgress.end(filesTaskId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedNeedsFiles, env.NEXT_PUBLIC_VC_REPO])

    // `/finance/job-cards?runId=…` opens that job. If it is older than the loaded board, fetch it.
    useEffect(() => {
    if (!router.isReady || loading) return
    const runId = String(router.query.runId || '').trim()
    if (!runId) return
    const match = jobs.find((job) => String(job.id) === runId)
        if (match) {
      setSelectedJob((current) => (current && String(current.id) === runId ? current : match))
      return
        }
    if (openedFromQuery.current === runId) return
    openedFromQuery.current = runId
    void openJobById(runId)
  }, [router.isReady, router.query.runId, jobs, loading])

    useEffect(() => {
    if (!operations || getPortalTaskPass()) return
    let cancelled = false
    operations
      .attention()
      .then((items) => {
        if (!cancelled)
          setAttention(new Map(items.filter((item) => item.runId).map((item) => [String(item.runId), item])))
      })
      .catch(() => {
        /* rows just show no flag */
      })
        if (canCreate) {
      operations
        .jobReport()
        .then((report) => {
          if (cancelled) return
          setTotals(report.counts)
          setMarks(report.marksById || {})
        })
        .catch(() => {
          /* the tiles count the loaded jobs */
        })
    }
    return () => {
      cancelled = true
        }
  }, [operations, canCreate, jobs])

  const attentionOf = (job: JobCard) => attention.get(String(job.id))
  const needsAttention = (job: JobCard) => jobNeedsAttention(job, attention)
  const archivedCount = jobs.filter((job) => fieldJobArchived(job)).length
    const filteredJobs = jobs.filter((job) => {
        if (statusFilter === 'archived') {
          if (!fieldJobArchived(job)) return false
        } else {
          if (fieldJobArchived(job)) return false
          if (statusFilter === 'urgent') {
            if (!(fieldJobUrgent(job) && OPEN_FIELD_JOB_CATEGORIES.has(fieldJobCategory(job)))) return false
          } else if (statusFilter === 'waiting') {
            if (!isWaitingOverWeek(job)) return false
          } else if (statusFilter === 'pending') {
            if (jobCategory(job) !== 'pending') return false
          } else if (statusFilter === 'failed') {
            if (!needsAttention(job)) return false
          } else if (fieldJobStatusIsDoneFilter(statusFilter)) {
            // Home Done / Team workload "Completed": finished work (completed or closed).
            if (!fieldJobIsDone(job)) return false
          } else if (statusFilter && statusFilter !== 'all' && jobCategory(job) !== statusFilter) {
            return false
          } else if ((!statusFilter || statusFilter === 'all') && !fieldJobOnWorkingList(job)) {
            return false
          }
        }
        const input = jobInput(job)
        if (sourceFilter && sourceFilter !== 'all' && fieldJobSourceOf(input) !== sourceFilter) return false
        if (storeFilter && storeFilter !== 'all' && String(input.storeNumber || '') !== storeFilter) return false
        if (workerFilter && workerFilter !== 'all' && jobAssigneeId(job) !== workerFilter) return false
        const booked = String(input.scheduledDate || '').slice(0, 10)
        const finished = fieldJobFinishedDay(job)
        // Done links filter by the day the job finished; other filters keep booked / received day.
        const day =
          fieldJobStatusIsDoneFilter(statusFilter) && finished
            ? finished
            : /^\d{4}-\d{2}-\d{2}$/.test(booked)
              ? booked
              : jobReceivedAt(job)
        if (!inDateRange(day, fromDay, toDay)) return false
        const who = jobAssigneeId(job)
        return jobsListMatchesSearch(job, query, who ? memberNames[who] : '')
    }).sort((a, b) => {
      const ap = String((a.output || {}).pinnedAt || '')
      const bp = String((b.output || {}).pinnedAt || '')
      return Number(Boolean(bp)) - Number(Boolean(ap)) || bp.localeCompare(ap)
    })
  const activeBoardJobs = jobs.filter((job) => !fieldJobArchived(job))
  const categoryCounts = activeBoardJobs.reduce<Record<BoardCategory, number>>(
    (counts, job) => {
        counts[jobCategory(job)] += 1
        return counts
    },
    { pending: 0, assigned: 0, active: 0, on_hold: 0, failed: 0, completed: 0, reconciled: 0, cancelled: 0 },
  )
    const teamWorkload = activeBoardJobs
        .filter((job) => job.authContext === 'org')
        .reduce<Record<string, { active: number; completed: number }>>((workload, job) => {
            const assigneeId = jobAssigneeId(job)
            if (!assigneeId) return workload
            const category = jobCategory(job)
            const memberWorkload = workload[assigneeId] || { active: 0, completed: 0 }
            if (['assigned', 'active', 'on_hold'].includes(category)) memberWorkload.active += 1
            if (['completed', 'reconciled'].includes(category)) memberWorkload.completed += 1
            workload[assigneeId] = memberWorkload
            return workload
        }, {})
  // Count only jobs on the loaded board so the tile matches the filtered table.
  const attentionCount = activeBoardJobs.filter((job) => needsAttention(job)).length
    const tileCount = (category: BoardCategory) =>
        totals ? (category === 'active' ? totals.active + totals.arrived : totals[category]) : categoryCounts[category]
  const workloadRows = Object.entries(teamWorkload).sort(
    (a, b) => b[1].active - a[1].active || a[0].localeCompare(b[0]),
  )
  const listState = useListState({
    resetKey: JSON.stringify({ statusFilter, query, sourceFilter, storeFilter, workerFilter, fromDay, toDay }),
  })
  const { items: listItems, paging: listPaging } = useClientList(filteredJobs, JOB_SORTS, listState)
    const assigneeName = (job: JobCard) => {
        const assigneeId = jobAssigneeId(job)
    return assigneeId
      ? memberNames[assigneeId] || `Team member · ${assigneeId.slice(0, 6)}`
      : jobInput(job).workerName || 'Not assigned'
    }
    const statusBadge = (job: JobCard) => {
        const state = job.output || {}
        const overdue = isWaitingOverWeek(job)
        const words = JOB_CATEGORY_WORDS[fieldJobCategory(job)]
        const wait = jobClientWait(state)
        const stuck = attentionOf(job)
        const stuckWords = stuck && stuck.kind !== 'failed' ? ATTENTION_WORDS[stuck.kind] : null
    const priority = fieldJobPriority(job)
        return (
            <Group gap={4} wrap="wrap">
        {priority === 'urgent' || (!priority && fieldJobUrgent(job)) ? (
          <Badge color="red" variant="filled">
            Urgent
          </Badge>
        ) : null}
        {priority === 'out_of_hours' && !marks[String(job.id)]?.includes('out_of_hours') && (
          <Badge color="indigo" variant="light">
            Out of hours
          </Badge>
        )}
        {jobOrderTypeBadge(jobInput(job)) && (
          <Badge color="credentis" variant="light">
            {jobOrderTypeBadge(jobInput(job))}
          </Badge>
        )}
        <JobMarkBadges marks={marks[String(job.id)]?.filter((mark) => !(overdue && mark === 'waiting_week'))} />
                {stuck && stuckWords && (
                    <Tooltip label={stuck.detail || stuck.headline} withArrow multiline maw={280}>
                        <Badge color={stuckWords.color} variant="outline">
              {stuckWords.label}
              {stuck.days >= 1 ? ` · ${stuck.days} day${stuck.days === 1 ? '' : 's'}` : ''}
                        </Badge>
                    </Tooltip>
                )}
        <Tooltip
          label={getStatusLabel(job.status, state.workflowStage, String(state.pauseReason || '').toLowerCase(), state)}
          withArrow
          multiline
          maw={280}
        >
          <Badge color={wait ? getStatusColor(job.status, state.workflowStage, state) : overdue ? JOB_MARKS.waiting_week.color : words.color} variant="light">
            {wait ? wait.label : overdue ? 'Waiting over a week' : words.label}
          </Badge>
        </Tooltip>
            </Group>
        )
    }
    const jobEditable = (job: JobCard) => {
      if (!canCreate || !operations) return false
      const status = String(job.status || '').toLowerCase()
      if (['completed', 'cancelled', 'failed', 'reconciled'].includes(status)) return false
      const stage = String(job.output?.workflowStage || '').toUpperCase()
      return !['RECONCILED', 'CANCELLED', 'COMPLETED'].includes(stage)
    }
    const saveJobCell = async (job: JobCard, details: JobDetailsInput) => {
      if (!operations) return
      try {
        await operations.saveJobDetails(String(job.id), details)
        notify('Saved on this job.', 'success')
        await fetchJobs({ quiet: true })
      } catch (error) {
        notify(error instanceof Error ? error.message : 'The job could not be updated.', 'error')
      }
    }
    const visibleIds = (viewMode === 'list' ? listItems : filteredJobs).map((job) => String(job.id))
    const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id))
    const someVisibleSelected = visibleIds.some((id) => selectedIds.has(id))
    const toggleSelected = (id: string) => {
      setSelectedIds((current) => {
        const next = new Set(current)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    }
    const toggleSelectAllVisible = () => {
      setSelectedIds((current) => {
        const next = new Set(current)
        if (allVisibleSelected) {
          for (const id of visibleIds) next.delete(id)
        } else {
          for (const id of visibleIds) next.add(id)
        }
        return next
      })
    }
    const handleBulkArchive = async (archived: boolean) => {
      if (!operations || selectedIds.size === 0) return
      const ids = Array.from(selectedIds)
      setBulkBusy(true)
      try {
        const res = await operations.archiveJobs(ids, archived)
        notify(
          archived
            ? `${res.updated} job${res.updated === 1 ? '' : 's'} archived.`
            : `${res.updated} job${res.updated === 1 ? '' : 's'} restored.`,
          'success',
        )
        setSelectedIds(new Set())
        await fetchJobs({ quiet: true })
      } catch (error) {
        notify(error instanceof Error ? error.message : 'Could not update selected jobs.', 'error')
      } finally {
        setBulkBusy(false)
      }
    }
    const syncJobsMailbox = async () => {
      if (!operations) return
      setMailSyncing(true)
      try {
        const result = await operations.mailSync()
        const completions = Number(result.completionEmails || 0)
        notify(
          completions > 0
            ? `Synced jobs. ${completions} attendance report${completions === 1 ? '' : 's'} matched.`
            : 'Synced jobs.',
          'success',
        )
        await fetchJobs({ quiet: true })
      } catch (error) {
        notify(error instanceof Error ? error.message : 'Could not sync the jobs mailbox.', 'error')
      } finally {
        setMailSyncing(false)
      }
    }
    const jobColumns: Array<DataColumn<JobCard>> = [
        ...(canCreate && operations
          ? [
              {
                key: 'select',
                title: (
                  <Checkbox
                    size="xs"
                    aria-label="Select all visible jobs"
                    checked={allVisibleSelected}
                    indeterminate={someVisibleSelected && !allVisibleSelected}
                    onChange={toggleSelectAllVisible}
                  />
                ),
                nowrap: true,
                render: (job: JobCard) => (
                  <Box onClick={(event) => event.stopPropagation()}>
                    <Checkbox
                      size="xs"
                      aria-label={`Select job ${jobNumberOf(jobInput(job)) || job.id}`}
                      checked={selectedIds.has(String(job.id))}
                      onChange={() => toggleSelected(String(job.id))}
                    />
                  </Box>
                ),
              } as DataColumn<JobCard>,
            ]
          : []),
        {
          key: 'priority',
          title: 'Priority',
          sortable: true,
          nowrap: true,
          render: (job) => {
            const words = priorityWords(job)
            return (
              <Badge color={words === 'Urgent' ? 'red' : words === 'Out of hours' ? 'violet' : 'gray'} variant={words === 'Not set' ? 'outline' : 'light'}>
                {words}
              </Badge>
            )
          },
        },
        {
      key: 'job',
      title: 'Job number',
      sortable: true,
      nowrap: true,
      render: (job) => {
                const number = jobNumberOf(jobInput(job))
                return (
            <Text size="sm" fw={600}>
              {number || '—'}
            </Text>
                )
            },
        },
        {
          key: 'description',
          title: 'Special instructions',
          minWidth: 220,
          render: (job) => (
            <EditableJobCell
              value={jobSpecialInstructions(jobInput(job))}
              label="Special instructions"
              canEdit={jobEditable(job)}
              multiline
              onSave={(next) => saveJobCell(job, { description: next })}
            />
          ),
        },
        {
          key: 'store',
          title: 'Store',
          sortable: true,
          nowrap: true,
          render: (job) => (
            <EditableJobCell
              value={String(jobInput(job).storeNumber || '')}
              label="Store"
              canEdit={jobEditable(job)}
              onSave={(next) => saveJobCell(job, { storeNumber: next })}
            />
          ),
        },
        {
          key: 'received',
          title: 'Received (UK)',
          sortable: true,
          firstDir: 'desc',
          nowrap: true,
          render: (job) => receivedWords(job),
        },
        { key: 'source', title: 'Source', sortable: true, nowrap: true, render: (job) => sourceBadge(job) },
        {
          key: 'customer',
          title: 'Customer',
          sortable: true,
          render: (job) => (
            <EditableJobCell
              value={String(jobInput(job).clientName || '')}
              label="Customer"
              canEdit={jobEditable(job)}
              onSave={(next) => saveJobCell(job, { clientName: next })}
            />
          ),
        },
        {
          key: 'address',
          title: 'Address',
          sortable: true,
          render: (job) => (
            <EditableJobCell
              value={String(jobInput(job).location || '')}
              label="Address"
              canEdit={jobEditable(job)}
              onSave={(next) => saveJobCell(job, { location: next })}
            />
          ),
        },
        { key: 'assigned', title: 'Assigned to', sortable: true, render: (job) => assigneeName(job) },
        {
          key: 'assignedAt',
          title: 'Assigned',
          sortable: true,
          nowrap: true,
          render: (job) => {
            const at = String((job.output || {}).assignment?.assignedAt || (job.output || {}).assignedAt || '')
            return <Text size="sm">{at ? formatUkTime(at) || '—' : '—'}</Text>
          },
        },
        { key: 'branch', title: 'Branch', sortable: true, render: (job) => branchOf(job) || '—' },
    {
      key: 'scheduled',
      title: 'Time slot',
      sortable: true,
      firstDir: 'desc',
      nowrap: true,
      render: (job) => (
        <EditableJobCell
          value={String(jobInput(job).scheduledDate || '').slice(0, 10)}
          label="Time slot"
          canEdit={jobEditable(job)}
          kind="date"
          onSave={(next) => saveJobCell(job, { scheduledDate: next })}
        />
      ),
    },
        { key: 'status', title: 'Status', sortable: true, nowrap: true, render: (job) => statusBadge(job) },
        {
          key: 'step',
          title: 'Step',
          sortable: true,
          minWidth: 160,
          render: (job) => <Text size="sm">{fieldJobStep(job) || '—'}</Text>,
        },
        {
          key: 'externalRef',
          title: JOB_INVOICE_REF_LABELS.external,
          sortable: true,
          nowrap: true,
          render: (job) => <Text size="sm">{jobInvoiceRefs(job.output).external || '—'}</Text>,
        },
        {
          key: 'invoiceRef',
          title: JOB_INVOICE_REF_LABELS.invoice,
          sortable: true,
          nowrap: true,
          render: (job) => <Text size="sm">{jobInvoiceRefs(job.output).invoice || '—'}</Text>,
        },
        ...(canCreate && operations
          ? [
              {
                key: 'board',
                title: '',
                nowrap: true,
                align: 'right' as const,
                render: (job: JobCard) => (
                  <Box onClick={(event) => event.stopPropagation()}>
                    <JobBoardRowActions
                      runId={String(job.id)}
                      surface="portal"
                      api={operations}
                      pinned={Boolean((job.output || {}).pinnedAt)}
                      followUp={Boolean((job.output || {}).followUpAt)}
                      archived={fieldJobArchived(job)}
                      notify={notify}
                      onChanged={() => void fetchJobs({ quiet: true })}
                    />
                  </Box>
                ),
              } as DataColumn<JobCard>,
            ]
          : []),
        {
      key: 'action',
      title: 'Action',
      render: (job) => (
        <Button
          size="xs"
          variant="light"
          onClick={(event) => {
            event.stopPropagation()
            setSelectedJob(job)
          }}
        >
          View details
        </Button>
            ),
        },
  ]
  const [inboxTask, setInboxTask] = useState(false)
  useEffect(() => {
    setInboxTask(Boolean(getPortalTask()))
  }, [router.asPath])

    return (
        <Box>
            <Box style={inboxTask ? { display: 'none' } : undefined}>
            <Group justify="space-between" mb="lg">
                <div>
            <Title order={2}>
              Jobs
            </Title>
            <Text size="sm" c="dimmed">
              Create field jobs, follow progress, sign off and release payment
            </Text>
                </div>
                <Group>
                    <SegmentedControl
                        data-tour="jobs-display"
                        aria-label="Job list display"
                        value={viewMode}
                        onChange={(value) => setViewMode(value as 'list' | 'cards')}
                        data={[
                            { label: 'List', value: 'list' },
                            { label: 'Cards', value: 'cards' },
                        ]}
                    />
            <Button
              variant="light"
              leftSection={<IconCalendarStats size={16} />}
              onClick={() => {
                setBoardView('list')
                setShowBoard(true)
              }}
            >
                        Calendar & report
                    </Button>
                    <ActionIcon aria-label="Refresh jobs" variant="light" size="lg" onClick={fetchJobs} loading={loading}>
                        <IconRefresh size={18} />
                    </ActionIcon>
                    {canCreate && (
              <Button
                data-tour="new-job"
                leftSection={<IconPlus size={16} />}
                onClick={() => setShowNewJob(true)}
              >
                            New job
                        </Button>
                    )}
                    <JobsOfficeMenu
                      surface="portal"
                      role={String(readActiveOrganization()?.role || '')}
                      syncing={mailSyncing}
                      onSync={() => void syncJobsMailbox()}
                      onMailbox={() => {
                        const el = document.querySelector('[data-tour="jobs-mailbox"]')
                        el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                      }}
                      onStores={() => void router.push('/operations')}
                      onNewQuote={() => void router.push('/finance?tab=ar&create=1')}
                      onExport={
                        operations
                          ? () => {
                              void operations
                                .exportJobs({})
                                .then((csv) => {
                                  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
                                  const url = URL.createObjectURL(blob)
                                  const link = document.createElement('a')
                                  link.href = url
                                  link.download = `jobs-${new Date().toISOString().slice(0, 10)}.csv`
                                  link.click()
                                  URL.revokeObjectURL(url)
                                })
                                .catch((error) =>
                                  notify(error instanceof Error ? error.message : 'Could not export the jobs', 'error'),
                                )
                            }
                          : undefined
                      }
                      onArchived={() => {
                        setStatusFilter('archived')
                        setLimit((current) => Math.max(current, 1000))
                        void router.replace({ pathname: router.pathname, query: { ...router.query, status: 'archived' } }, undefined, {
                          shallow: true,
                        })
                      }}
                      onCancelled={() => {
                        setStatusFilter('cancelled')
                        setLimit((current) => Math.max(current, 1000))
                        void router.replace({ pathname: router.pathname, query: { ...router.query, status: 'cancelled' } }, undefined, {
                          shallow: true,
                        })
                      }}
                    />
                </Group>
            </Group>

            <Box data-tour="jobs-filters" mb="md">
              <ListFilters
                surface="portal"
                search={{ value: query, onChange: setQuery, placeholder: 'Job, store, client, place or worker' }}
                selects={[
                  {
                    key: 'status',
                    label: 'Status',
                    data: [
                      { value: 'all', label: 'All jobs' },
                      { value: 'urgent', label: 'Urgent (open)' },
                      { value: 'pending', label: 'Pending / unassigned' },
                      { value: 'waiting', label: 'Waiting over a week' },
                      { value: 'assigned', label: 'Assigned' },
                      { value: 'active', label: 'In progress' },
                      { value: 'on_hold', label: 'On hold' },
                      { value: 'failed', label: 'Needs attention' },
                      { value: 'done', label: 'Done' },
                      { value: 'reconciled', label: 'Closed' },
                      { value: 'cancelled', label: 'Cancelled' },
                      { value: 'archived', label: archivedCount > 0 ? `Archived (${archivedCount})` : 'Archived' },
                    ],
                    value: statusFilter,
                    onChange: (value) => {
                      setSelectedIds(new Set())
                      setLimit((current) => Math.max(current, 1000))
                      setStatusFilter(value)
                      const next = { ...router.query }
                      if (!value || value === 'all') delete next.status
                      else next.status = value
                      void router.replace({ pathname: router.pathname, query: next }, undefined, { shallow: true })
                    },
                  },
                  {
                    key: 'source',
                    label: 'Source',
                    data: FIELD_JOB_SOURCE_OPTIONS,
                    value: sourceFilter,
                    onChange: setSourceFilter,
                  },
                  {
                    key: 'store',
                    label: 'Store',
                    data: [{ value: 'all', label: 'All stores' }, ...storeChoices],
                    value: storeFilter,
                    onChange: setStoreFilter,
                    searchable: true,
                  },
                  {
                    key: 'worker',
                    label: 'Worker',
                    data: [
                      { value: 'all', label: 'Everyone' },
                      ...enrolledJobMembers(teamMembers).map((member) => ({
                        value: member.userId,
                        label: member.displayName || memberNames[member.userId] || 'Team member',
                      })),
                    ],
                    value: workerFilter,
                    onChange: setWorkerFilter,
                    searchable: true,
                  },
                ]}
                dates={{
                  from: fromDay,
                  to: toDay,
                  label: fieldJobStatusIsDoneFilter(statusFilter)
                    ? 'Day the job was finished'
                    : 'Booked day, or the day it came in',
                  onChange: (nextFrom, nextTo) => {
                    setFromDay(nextFrom)
                    setToDay(nextTo)
                    const next = { ...router.query }
                    if (nextFrom) next.from = nextFrom
                    else delete next.from
                    if (nextTo) next.to = nextTo
                    else delete next.to
                    void router.replace({ pathname: router.pathname, query: next }, undefined, { shallow: true })
                  },
                }}
                onClear={() => {
                  setQuery('')
                  setStatusFilter('all')
                  setSourceFilter('all')
                  setStoreFilter('all')
                  setWorkerFilter('all')
                  setFromDay('')
                  setToDay('')
                  setSelectedIds(new Set())
                  const next = { ...router.query }
                  delete next.status
                  delete next.from
                  delete next.to
                  void router.replace({ pathname: router.pathname, query: next }, undefined, { shallow: true })
                }}
              />
            </Box>

            <NewJobModal
                opened={showNewJob}
                onClose={() => setShowNewJob(false)}
                onCreated={() => setTimeout(fetchJobs, 800)}
            />

            {canCreate && (
                <Paper withBorder radius="md" px="md" py="sm" mb="md" data-tour="jobs-mailbox">
            <Text size="sm" fw={600} mb={4}>
              Jobs mailbox and possible repeats
            </Text>
                    <IncomingJobs
                        api={operations}
                        surface="portal"
                        members={teamMembers}
                        notify={notify}
                        onOpenJob={(runId) => void openJobById(runId)}
                        onStarted={() => setTimeout(fetchJobs, 800)}
                        onMailRead={() => void fetchJobs({ quiet: true })}
                    />
                </Paper>
            )}

            <SimpleGrid cols={{ base: 2, sm: 4, lg: 7 }} spacing="sm" mb="md">
                {[
                    { label: 'Pending / unassigned', count: tileCount('pending'), icon: IconUserQuestion, filter: 'pending' },
                    { label: 'Assigned', count: tileCount('assigned'), icon: IconUserCheck, filter: 'assigned' },
                    { label: 'In progress', count: tileCount('active'), icon: IconProgress, filter: 'active' },
                    { label: 'On hold', count: tileCount('on_hold'), icon: IconPlayerPause, filter: 'on_hold' },
                    { label: 'Needs attention', count: attentionCount, icon: IconAlertTriangle, filter: 'failed', alert: true },
                    {
                      label: 'Done',
                      count: totals
                        ? totals.completed + totals.reconciled
                        : categoryCounts.completed + categoryCounts.reconciled,
                      icon: IconCircleCheck,
                      filter: 'done',
                    },
                    { label: 'Closed', count: tileCount('reconciled'), icon: IconArchive, filter: 'reconciled' },
                ].map((item) => (
                    <StatTile
                        key={item.filter}
                        compact
                        label={item.label}
                        value={item.count}
                        icon={item.icon}
                        alert={Boolean(item.alert && Number(item.count) > 0)}
                        onClick={() => {
                            setLimit((current) => Math.max(current, 1000))
                            setStatusFilter(item.filter)
                            void router.replace(
                              { pathname: router.pathname, query: { ...router.query, status: item.filter } },
                              undefined,
                              { shallow: true },
                            )
                        }}
                    />
                ))}
            </SimpleGrid>
            {totals && hasMore && (
                <Text size="xs" c="dimmed" mt={-8} mb="md">
            The counts cover every job. The list has the newest {jobs.length}; Show more jobs at the bottom loads older
            ones.
                </Text>
            )}

            {workloadRows.length > 0 && (
                <Paper p="md" mb="md" withBorder>
                    <Group justify="space-between" mb="sm">
                        <Text fw={600}>Team workload</Text>
              <Text size="xs" c="dimmed">
                Based on jobs currently loaded on this board
              </Text>
                    </Group>
                    <Table.ScrollContainer minWidth={420}>
                        <Table striped>
                            <Table.Thead>
                                <Table.Tr>
                                    <Table.Th>Team member</Table.Th>
                                    <Table.Th>Active jobs</Table.Th>
                                    <Table.Th>Done</Table.Th>
                                </Table.Tr>
                            </Table.Thead>
                            <Table.Tbody>
                                {workloadRows.map(([userId, workload]) => (
                                    <Table.Tr key={userId}>
                                        <Table.Td>{memberNames[userId] || `Team member · ${userId.slice(0, 6)}`}</Table.Td>
                                        <Table.Td>{workload.active}</Table.Td>
                                        <Table.Td>{workload.completed}</Table.Td>
                                    </Table.Tr>
                                ))}
                            </Table.Tbody>
                        </Table>
                    </Table.ScrollContainer>
                </Paper>
            )}

            {jobsLoadError && (
              <Alert color="red" title="Jobs could not be loaded" mb="md">
                <Stack gap="sm">
                  <Text size="sm">{jobsLoadError}</Text>
                  {jobs.length > 0 && <Text size="sm">The previously loaded jobs are still shown below.</Text>}
                  <Button variant="light" size="sm" onClick={fetchJobs} loading={loading}>Try again</Button>
                </Stack>
              </Alert>
            )}
            {loading && jobs.length === 0 && (
              <Stack gap="xs" mb="md" role="status" aria-label="Loading jobs">
                <Skeleton height={56} radius="md" />
                <Skeleton height={56} radius="md" />
                <Skeleton height={56} radius="md" />
                <Text size="xs" c="dimmed">Loading jobs…</Text>
              </Stack>
            )}
            <Box data-tour="job-list">
            {canCreate && operations && selectedIds.size > 0 && (
              <Paper withBorder radius="md" px="md" py="xs" mb="sm">
                <Group justify="space-between" wrap="wrap" gap="sm">
                  <Text size="sm" fw={600}>
                    {selectedIds.size} job{selectedIds.size === 1 ? '' : 's'} selected
                  </Text>
                  <Group gap="xs">
                    {statusFilter === 'archived' ? (
                      <Button
                        size="xs"
                        color="teal"
                        variant="light"
                        radius="xl"
                        loading={bulkBusy}
                        leftSection={<IconArchiveOff size={14} />}
                        onClick={() => void handleBulkArchive(false)}
                      >
                        Restore selected
                      </Button>
                    ) : (
                      <Button
                        size="xs"
                        color="gray"
                        variant="light"
                        radius="xl"
                        loading={bulkBusy}
                        leftSection={<IconArchive size={14} />}
                        onClick={() => void handleBulkArchive(true)}
                      >
                        Archive selected
                      </Button>
                    )}
                    <Button size="xs" variant="subtle" radius="xl" disabled={bulkBusy} onClick={() => setSelectedIds(new Set())}>
                      Clear
                    </Button>
                  </Group>
                </Group>
              </Paper>
            )}
            {viewMode === 'list' ? (
                <DataTable
                    rows={listItems}
                    columns={jobColumns}
                    rowKey={(job) => String(job.id)}
                    rowAccent={(job) => {
                        if (isWaitingOverWeek(job)) return 'var(--mantine-color-grape-6)'
                        const stuck = attentionOf(job)
                        return stuck ? `var(--mantine-color-${ATTENTION_WORDS[stuck.kind].color}-6)` : undefined
                    }}
                    onRowClick={(job) => setSelectedJob(job)}
                    rowLabel={(job) => String(jobInput(job).reference || job.id)}
                    sort={listState.sort}
                    onSortChange={listState.setSort}
                    paging={listPaging}
                    itemWord="job"
                    minWidth={900}
                    empty=""
                />
            ) : (
            <Grid>
            {filteredJobs.map((job) => {
              const state = job.output || {}
              const input = jobInput(job)
              const number = jobNumberOf(input) || 'Job'
              const instructions = jobSpecialInstructions(input)
              const client = input.clientName || 'Unknown Client'
              const location = input.location || 'Pending Location'
              const assigneeId = jobAssigneeId(job)
                    const assignee = assigneeId
                        ? memberNames[assigneeId] || `Team member · ${assigneeId.slice(0, 6)}`
                : 'Not assigned'
              const overdue = isWaitingOverWeek(job)

                    return (
                        <Grid.Col key={job.id} span={{ base: 12, md: 6, lg: 4 }}>
                            <Card
                                shadow="sm"
                                padding="lg"
                                radius="md"
                                withBorder
                    style={
                      overdue
                        ? {
                            backgroundColor: 'light-dark(var(--mantine-color-grape-0), var(--mantine-color-dark-6))',
                            borderLeft: '4px solid var(--mantine-color-grape-6)',
                          }
                        : undefined
                    }
                            >
                                <Group justify="space-between" mb="xs">
                                    <Group gap="xs">
                                      {canCreate && operations && (
                                        <Checkbox
                                          size="xs"
                                          aria-label={`Select job ${number}`}
                                          checked={selectedIds.has(String(job.id))}
                                          onChange={() => toggleSelected(String(job.id))}
                                        />
                                      )}
                        <div
                          style={{
                            backgroundColor: 'var(--mantine-primary-color-light)',
                            color: 'var(--mantine-primary-color-light-color)',
                            padding: '6px',
                            borderRadius: '50%',
                          }}
                        >
                                            <IconBriefcase size={16} />
                                        </div>
                                        <div>
                          <Text fw={600} size="md">
                            {number}
                          </Text>
                          <Text size="sm">Store {input.storeNumber || '—'}</Text>
                          {instructions && (
                            <Text size="sm" c="dimmed" lineClamp={2}>
                              {instructions}
                            </Text>
                          )}
                          <Text size="xs" c="dimmed">
                            {client}
                          </Text>
                                        </div>
                                    </Group>
                                    {statusBadge(job)}
                                </Group>
                                {canCreate && operations && (
                                  <Box mb="xs" onClick={(event) => event.stopPropagation()}>
                                    <JobBoardRowActions
                                      runId={String(job.id)}
                                      surface="portal"
                                      api={operations}
                                      pinned={Boolean(state.pinnedAt)}
                                      followUp={Boolean(state.followUpAt)}
                                      archived={fieldJobArchived(job)}
                                      notify={notify}
                                      onChanged={() => void fetchJobs({ quiet: true })}
                                    />
                                  </Box>
                                )}
                                <Group gap={6} mb="xs" wrap="nowrap">
                                  <IconUser size={14} color="var(--mantine-color-dimmed)" />
                                  <Text size="sm" fw={500} lineClamp={1}>
                                    {assigneeId ? `Assigned to: ${assignee}` : 'Not assigned'}
                                    {state.assignment?.assignedAt
                                      ? ` · ${formatUkTime(String(state.assignment.assignedAt)) || ''}`
                                      : ''}
                                  </Text>
                                </Group>
                                {fieldJobStep(job) && (
                                  <Text size="sm" fw={500} mb="xs">
                                    {fieldJobStep(job)}
                                  </Text>
                                )}

                                <Divider my="sm" />

                                <Stack gap="xs" mb="lg">
                                    <Group gap={6} mt="xs">
                                        <IconInbox size={14} color="var(--mantine-color-dimmed)" />
                        <Text size="xs" c="dimmed">
                          Received (UK): {receivedWords(job)}
                        </Text>
                        {sourceBadge(job)}
                                    </Group>
                                    <Group gap={6}>
                                        <IconMapPin size={14} color="var(--mantine-color-dimmed)" />
                        <Text size="xs" c="dimmed">
                          {location}
                        </Text>
                                    </Group>
                                    <Group gap={6}>
                                        <IconCalendar size={14} color="var(--mantine-color-dimmed)" />
                        <Text size="xs" c="dimmed">
                          Time slot: {input.scheduledDate || 'Not set'}
                        </Text>
                                    </Group>
                                    <Text size="xs" data-job-refs>
                                      {JOB_INVOICE_REF_LABELS.external}: {jobInvoiceRefs(job.output).external || '—'}
                                      {' · '}
                                      {JOB_INVOICE_REF_LABELS.invoice}: {jobInvoiceRefs(job.output).invoice || '—'}
                                    </Text>
                                </Stack>

                                <Group grow>
                                    <Button
                                        variant="outline"
                                        leftSection={<IconEye size={16} />}
                                        onClick={() => setSelectedJob(job)}
                                    >
                                        View details
                                    </Button>
                                </Group>
                            </Card>
                        </Grid.Col>
              )
                })}
            </Grid>
            )}
            </Box>
            {hasMore && (
                <Group justify="center" mt="md">
                    <Button variant="default" loading={loading} onClick={() => setLimit((current) => current + PAGE)}>
                        Show more jobs
                    </Button>
                </Group>
            )}
            {!loading && !jobsLoadError && filteredJobs.length === 0 && (
                <Paper p="xl" mt="md" radius="md" withBorder ta="center" style={{ backgroundColor: 'var(--mantine-color-default-hover)' }}>
                    <Text c="dimmed">
                      {statusFilter !== 'all' || query.trim() || sourceFilter !== 'all' || storeFilter !== 'all' || workerFilter !== 'all' || fromDay || toDay
                        ? hasMore
                          ? totals
                            ? `None of the newest ${jobs.length} jobs match these filters. The counts cover every job: choose Show more jobs to look further back, or clear the filters.`
                            : `None of the newest ${jobs.length} loaded jobs match. Choose Show more jobs to look further back, or clear the filters.`
                          : 'No jobs match these filters. Clear them to see more jobs.'
                        : `No jobs here yet.${canCreate ? ' Use “New job” to create one.' : ''}`}
                    </Text>
                </Paper>
            )}
            </Box>

            <Modal opened={showBoard} onClose={() => setShowBoard(false)} title="Calendar & report" size="90%">
                {showBoard && (
                    <JobBoard
                        api={operations}
                        surface="portal"
                        names={memberNames}
                        members={teamMembers}
                        canBook={canCreate}
                        canExport={canCreate}
                        notify={notify}
                        refreshKey={jobs.length}
                        initialView={boardView}
                        onOpenJob={(runId) => {
              setShowBoard(false)
              void openJobById(runId)
                        }}
                    />
                )}
            </Modal>

            {selectedJob && (
                <JobCardDetail
                    job={selectedJob}
                    opened={!!selectedJob}
                    onClose={() => {
                        if (getPortalTask()) {
              endPortalTask()
              void router.replace('/inbox')
            } else setSelectedJob(null)
                    }}
                    onRefresh={fetchJobs}
                    filesLoading={filesLoading}
                    initialTab={String(router.query.stage || '') === 'receipts' ? 'receipts' : 'details'}
                    onOpenRelatedJob={(runId) => void openJobById(runId)}
                />
            )}
        </Box>
  )
}
