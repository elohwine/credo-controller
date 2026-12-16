import { feedback } from '@/lib/feedback'
import React, { useContext, useEffect, useState } from 'react'
import axios from 'axios'
import {
  Drawer,
  Tabs,
  Stack,
  Box,
  Group,
  Text,
  Divider,
  Button,
  Anchor,
  ThemeIcon,
  Grid,
  Card,
  Center,
  Image,
  Badge,
  List,
  Select,
  Textarea,
  Alert,
  Loader,
  Progress,
} from '@mantine/core'
import {
  IconChecklist,
  IconFileText,
  IconPhoto,
  IconReceipt2,
  IconFiles,
  IconHistory,
  IconCheck,
  IconCash,
  IconWallet,
  IconArchive,
  IconArchiveOff,
} from '@tabler/icons-react'
import { isOrganisationJobRecord, jobClientWait } from '../../../shared/fieldJobOutcomes'
import { assertFieldStepSucceeded } from '../../../shared/fieldEvidence'
import { getPreferredTenantToken } from '@/utils/portalTenant'
import { getOrgScopedToken, readActiveOrganization, readCurrentUserId, sendWithJobTaskPass } from '@/utils/organizationContext'
import { enrolledJobMembers } from '@/lib/jobPeople'
import { EnvContext } from '@/pages/_app'
import type { TeamMember } from '../../../shared/operations/operationsApi'
import { formatTxnTime } from '@/lib/inboxAttention'
import { StageActorTimeline } from '@/components/finance/StageActorTimeline'
import {
  SAFETY_HOLD_COPY,
  actorsForWorkflow,
  feptStages,
  handoffWaitingLine,
  holdCountWords,
  jobGivenFeedback,
  jobPriceState,
  plainStepName,
  safetyHoldStateWords,
  type WorkflowActorReport,
} from '@/components/finance/financeStages'
import StageProofModal from './StageProofModal'
import JobHandoffsPanel, { RequestMaterials, useJobBillingNavigation, useRelatedWorkNavigation } from './JobHandoffsPanel'
import { handoffLinks } from '../../../shared/relatedWork'
import JobAuditTrailPanel, { auditCsvFor, jobPackFiles } from './JobAuditTrailPanel'
import { invoiceEmailFiles } from '@/lib/evidencePack'
import { InvoiceEmailSheet } from '../../../shared/operations/InvoiceEmailSheet'
import JobPriceModal from './JobPriceModal'
import { JobBillingSection } from '../../../shared/operations/JobBillingSection'
import { OutsideInvoiceSheet } from '../../../shared/operations/OutsideInvoiceSheet'
import {
  JOB_CLIENT_INVOICE_ADD_LABEL,
  JOB_CLIENT_INVOICE_EDIT_LABEL,
  JOB_INVOICE_REF_LABELS,
  jobClientInvoiceOf,
  jobInvoiceRefs,
  officeMayRecordClientInvoice,
  outsideInvoiceWaitFor,
} from '../../../../src/config/jobClientInvoice'
import WorkerJobSteps from './WorkerJobSteps'
import {
  buildJobAuditTrail,
  holdIsLive,
  jobSheetEvidence,
  peopleOnJob,
  isPracticeJob,
  jobHeading,
  jobSpecialInstructions,
  jobWorkLine,
  jobSourceWords,
  stageMedia,
  stageRelatedWork,
  whoDidStages,
  purchaseReceiptsFromHandoffs,
} from '@/components/finance/jobAuditTrail'
import { jobStatusColor as getStatusColor, jobStatusLabel as getStatusLabel } from '../finance/financeStages'
import { fieldJobArchived, fieldJobPriority, fieldJobUrgent } from '../../../../src/config/fieldJobCategory'
import { fieldJobSourceOf } from '../../../../src/config/fieldJobSource'
import { detailTabsFor, type DetailTabKey } from '../../../shared/detailTabs'
import { CompletionEmailPanel } from '../../../shared/operations/CompletionEmailPanel'
import { FailedVisitPanel } from '../../../shared/operations/FailedVisitPanel'
import { ImportedJobDetails } from '../../../shared/operations/ImportedJobDetails'
import { JobOnSite } from '../../../shared/operations/JobOnSite'
import { JobActivityLog } from '../../../shared/operations/JobActivityLog'
import { JobEmails } from '../../../shared/operations/JobEmails'
import { jobPeopleOptions, jobRemovedFeedback } from '../../../shared/jobPeople'
import { jobOrderTypeBadge } from '../../../shared/operations/jobOptions'
import { JobAssignSection, UNASSIGN_JOB_WORKER } from '../../../shared/operations/JobAssignSection'
import { JobBrief, jobNeedOf, materialsNotConfirmed } from '../../../shared/operations/JobBrief'
import { EarlierVisits, LastFailedVisitHint } from '../../../shared/operations/EarlierVisits'
import { JobRelatedPanel } from '../../../shared/operations/JobRelatedPanel'
import { SiteGoingThere } from '../../../shared/operations/SiteGoingThere'
import { readClockLocation } from '../../../shared/location'
import { friendlyRequestError } from '../../../shared/requestError'
import { useRouter } from 'next/router'
import { usePortalOperations } from '@/lib/operations'
import { JobLinksEditor } from '../../../shared/operations/JobLinksEditor'
import { StageAttachSheet } from '../../../shared/operations/StageAttachSheet'
import { StageEditSheet } from '../../../shared/operations/StageEditSheet'
import {
  attendanceReportOf,
  canAddFilesForOthers,
  PHOTO_FILE_STEPS,
  seesJobOffice,
  workerMayAddFiles,
  type StageAttachmentPurpose,
} from '../../../../src/config/stageAttachment'
import { EmailJobFiles, JobDocumentKindBadge, OfficeAddedDocuments, emailJobDocuments, emailJobPhotos, jobPoSources } from '../../../shared/operations/EmailJobFiles'
import { AttendanceReportStep, PoQrCode, ViewerFrame } from '../../../shared/FileViewer'
import { PracticeJobBanner } from '../../../shared/operations/PracticeJobBanner'
import { glowOnce, pointedAtJobJustNow } from '../../../shared/GuidedTour'
import { jobStepHighlight } from '../../../shared/tours'
import { JobActivityMap, activityPins, photoLocationLines } from '../../../shared/operations/JobActivityMap'
import { intakeFilePreview, openIntakeFile } from '../../../shared/operations/openIntakeFile'

const DETAIL_TAB_ICONS: Record<DetailTabKey, React.JSX.Element> = {
  details: <IconFileText size={16} />,
  brief: <IconChecklist size={16} />,
  photos: <IconPhoto size={16} />,
  receipts: <IconReceipt2 size={16} />,
  documents: <IconFiles size={16} />,
  history: <IconHistory size={16} />,
}

type ProofStage = 'acknowledgement' | 'payout'

/** The dialog names who receives the card, so the person knows before they review it. */
function proofCopy(stage: ProofStage, org?: string): { title: string; description: string } {
  const who = String(org || '').trim() || 'your organisation'
  return stage === 'acknowledgement'
    ? {
        title: 'Close this job',
        description: `You are sharing your staff card with ${who}, to confirm you are the worker on this job. The store then emails the completion report, and that marks the job done.`,
      }
    : {
        title: 'Release worker payout',
        description: `You are sharing your role card with ${who}, to confirm you are the person chosen to release the worker payout for this job.`,
      }
}

/** Records issued by this job, in plain words. */
const RECORD_LABEL: Record<string, string> = {
  JobAssignmentVC: 'Job assignment record (sent to the worker)',
  RequisitionVC: 'Job card (sent to the worker)',
  ReceiptVC: 'Material receipt record',
  ExecutionAckVC: 'Completion record',
  SiteInspectionVC: 'Site inspection (kept by the organisation)',
  InvoiceVC: 'Invoice',
  PaymentReceiptVC: 'Payment receipt',
}

const JOB_TEAM_CACHE_MS = 60_000
const jobTeamCache = new Map<string, { at: number; members: TeamMember[]; actors: WorkflowActorReport[] }>()

interface JobCardDetailProps {
  job: any
  opened: boolean
  onClose: () => void
  onRefresh: () => void | Promise<unknown>
  /** Open Details, or Receipts when a finished purchase sent the person here. */
  initialTab?: 'details' | 'receipts'
  /** The list left photos and files out; the board is reading them now. */
  filesLoading?: boolean
  /** Open another job from Related at this store / earlier visits. */
  onOpenRelatedJob?: (runId: string) => void
}

export default function JobCardDetail({
  job,
  opened,
  onClose,
  onRefresh,
  initialTab = 'details',
  filesLoading = false,
  onOpenRelatedJob,
}: JobCardDetailProps) {
  const env = useContext(EnvContext)
  const backend = env.NEXT_PUBLIC_VC_REPO
  const { api: operations, notify } = usePortalOperations()
  const router = useRouter()
  const openRelatedWork = useRelatedWorkNavigation()
  const openBilling = useJobBillingNavigation()
  const [submitting, setSubmitting] = useState(false)
  const [attendanceBusy, setAttendanceBusy] = useState(false)
  const [reassigning, setReassigning] = useState(false)
  const [resolveHoldId, setResolveHoldId] = useState<string | null>(null)
  const [nextAssignee, setNextAssignee] = useState<string | null>(null)
  const [reassignError, setReassignError] = useState<string | null>(null)
  const [members, setMembers] = useState<TeamMember[]>([])
  const [membersLoading, setMembersLoading] = useState(false)
  const [membersError, setMembersError] = useState<string | null>(null)
  const [membersRetry, setMembersRetry] = useState(0)
  const [actorReports, setActorReports] = useState<WorkflowActorReport[]>([])
  const [actionError, setActionError] = useState<string | null>(null)
  const [holdResolveNote, setHoldResolveNote] = useState('')
  const [proofStage, setProofStage] = useState<ProofStage | null>(null)
  const [proofRequest, setProofRequest] = useState<{ requestId: string; presentationRequestUrl: string; fallbackPresentationRequestUrl?: string } | null>(null)
  const [proofCreating, setProofCreating] = useState(false)
  const [proofError, setProofError] = useState<string | null>(null)
  // True while the job waits on related work (a purchase or quote); step buttons are disabled.
  const [held, setHeld] = useState(false)
  const [priceOpen, setPriceOpen] = useState(false)
  const [tab, setTab] = useState<'details' | 'brief' | 'photos' | 'receipts' | 'documents' | 'history'>(initialTab)

  useEffect(() => {
    setTab(initialTab === 'receipts' ? 'receipts' : 'details')
  }, [initialTab, job?.id])

  useEffect(() => {
    if (!opened || !backend) return
    const org = readActiveOrganization()
    const token = getOrgScopedToken()
    setNextAssignee(null)
    if (!org?.orgTenantId || !token) {
      setMembers([])
      setMembersError(seesJobOffice(String(org?.role || '').toLowerCase()) ? 'Open the organisation to load its team.' : null)
      return
    }
    // One team read serves every job opened in the next minute; Try again reads it fresh.
    const cacheKey = `${backend}|${org.orgTenantId}|${readCurrentUserId()}`
    const cached = jobTeamCache.get(cacheKey)
    if (cached && membersRetry === 0 && Date.now() - cached.at < JOB_TEAM_CACHE_MS) {
      setMembers(cached.members)
      setActorReports(cached.actors)
      setMembersError(null)
      return
    }
    setMembers([])
    let active = true
    setMembersLoading(true)
    setMembersError(null)
    const headers = { Authorization: `Bearer ${token}` }
    const orgPath = `${backend}/api/organizations/${encodeURIComponent(org.orgTenantId)}`
    const actorsRead = axios
      .get(`${orgPath}/workflows/actors`, { headers })
      .then((res) => (Array.isArray(res.data?.workflows) ? res.data.workflows as WorkflowActorReport[] : []))
      .catch(() => null)
    const membersRead = axios
      .get<TeamMember[]>(`${orgPath}/members`, { headers })
      .then((res) => enrolledJobMembers(res.data))
      .catch(() => null)
    Promise.all([actorsRead, membersRead])
      .then(([actors, team]) => {
        if (!active) return
        setActorReports(actors || [])
        if (team) setMembers(team)
        if (team && actors) jobTeamCache.set(cacheKey, { at: Date.now(), members: team, actors })
        // Only the office acts on the team list; a worker sees the job without it.
        if (!team) setMembersError(seesJobOffice(String(org.role || '').toLowerCase()) ? 'Could not load the team. Try again.' : null)
      })
      .finally(() => {
        if (active) setMembersLoading(false)
      })
    return () => {
      active = false
    }
  }, [opened, backend, membersRetry])

  const activeOrgRole = String(readActiveOrganization()?.role || '').toLowerCase()
  // Only organization owners and admins can move a job to another worker.
  const canReassign = ['owner', 'admin'].includes(activeOrgRole)
  const officeAddsFiles =
    canAddFilesForOthers(activeOrgRole) &&
    !['CANCELLED', 'REVOKED'].includes(String(job?.output?.workflowStage || '').toUpperCase()) &&
    String(job?.status || '').toLowerCase() !== 'cancelled'
  const ownFiles = !canAddFilesForOthers(activeOrgRole)
  const [attachOpen, setAttachOpen] = useState(false)
  const [attachPurpose, setAttachPurpose] = useState<StageAttachmentPurpose | undefined>(undefined)
  const [attachStage, setAttachStage] = useState<string | undefined>(undefined)
  const [editOpen, setEditOpen] = useState(false)
  const [invoiceOpen, setInvoiceOpen] = useState(false)
  const [invoiceEmailOpen, setInvoiceEmailOpen] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [editStage, setEditStage] = useState<string | undefined>(undefined)
  const [goingFix, setGoingFix] = useState<{ lat: number; lng: number } | null | undefined>(undefined)
  const [sameStoreWith, setSameStoreWith] = useState<
    { id: string; reference: string; workerName?: string; assigneeId?: string } | undefined
  >(undefined)
  const photoSteps = PHOTO_FILE_STEPS.map((step) => step.value)
  const jobOffice = seesJobOffice(activeOrgRole)
  const isArchived = fieldJobArchived(job || {})
  const handleArchiveToggle = async () => {
    if (!job?.id || !operations) return
    setArchiving(true)
    try {
      const next = !isArchived
      await operations.archiveJobs([String(job.id)], next)
      feedback.success(next ? 'Job archived from the working board.' : 'Job restored to the working board.', {
        title: next ? 'Job archived' : 'Job restored',
      })
      onRefresh()
    } catch (error: any) {
      feedback.error(friendlyRequestError(error, 'Could not update the job.'), { title: 'Could not update' })
    } finally {
      setArchiving(false)
    }
  }
  const canLinkResources =
    ['owner', 'admin', 'dispatcher', 'manager'].includes(activeOrgRole) &&
    !['completed', 'cancelled', 'failed'].includes(String(job?.status || '').toLowerCase()) &&
    !['RECONCILED', 'CANCELLED', 'COMPLETED'].includes(String(job?.output?.workflowStage || '').toUpperCase())
  const currentUserId = readCurrentUserId()
  const fieldActors = actorsForWorkflow(actorReports, ['field', 'fept'])

  const state = job?.output || {}
  const input = state.workflowInput || job?.input || {}
  const sourceAttachments = Array.isArray(input.sourceAttachments) ? input.sourceAttachments : []
  const emailDocuments = emailJobDocuments(sourceAttachments)
  const poSources = jobPoSources(state, sourceAttachments, String(input.jobIntakeId || '') || undefined, operations)
  const jobSite = String(input.location || '').trim()
  const jobOpen = !['completed', 'cancelled'].includes(String(job?.status || '').toLowerCase())
  useEffect(() => {
    if (!opened || !jobOpen || !jobSite) {
      setGoingFix(undefined)
      return
    }
    let cancelled = false
    setGoingFix(undefined)
    void readClockLocation().then((fix) => {
      if (cancelled) return
      setGoingFix(fix ? { lat: fix.lat, lng: fix.lng } : null)
    })
    return () => {
      cancelled = true
    }
  }, [opened, jobOpen, jobSite, job?.id])

  const assigneeId = String(state?.assignment?.assigneeId || state?.assigneeId || input.assigneeId || '')
  // The office and the worker on the job see every tab; anyone else sees the details only.
  const seesWholeJob = jobOffice || (Boolean(currentUserId) && assigneeId === currentUserId)
  useEffect(() => {
    if (!seesWholeJob && tab !== 'details') setTab('details')
  }, [seesWholeJob, tab])
  const canAddFiles =
    officeAddsFiles ||
    (Boolean(currentUserId) && assigneeId === currentUserId && workerMayAddFiles(job?.output, job?.status))
  const namedPeople = peopleOnJob(job, members)
  const peopleNames = Object.fromEntries(
    namedPeople
      .map((person) => [person.userId, String(person.displayName || person.phone || '').trim()])
      .filter(([, name]) => name && !/^(organization owner|team member)$/i.test(name)),
  ) as Record<string, string>
  useEffect(() => {
    if (!opened || !jobOffice || !operations || !job?.id) {
      setSameStoreWith(undefined)
      return
    }
    const store = String(input.storeNumber || '').trim()
    if (!store) {
      setSameStoreWith(undefined)
      return
    }
    let cancelled = false
    operations
      .jobs({ storeNumber: store })
      .then((page) => {
        if (cancelled) return
        const row = (page.items || []).find((item) => item.id === String(job.id) && item.kind === 'job')
        const peer = row?.sameStoreWith
        setSameStoreWith(
          peer
            ? {
                ...peer,
                workerName: peer.assigneeId ? peopleNames[peer.assigneeId] : undefined,
              }
            : undefined,
        )
      })
      .catch(() => !cancelled && setSameStoreWith(undefined))
    return () => {
      cancelled = true
    }
  }, [opened, jobOffice, operations, job?.id, input.storeNumber, peopleNames])
  const emailedJob = fieldJobSourceOf(input) === 'email'
  const emailFallback = {
    subject: input.sourceSubject,
    sender: input.sourceSender,
    body: input.description,
    receivedAt: job?.createdAt ? String(job.createdAt) : undefined,
  }
  const mayBookJobs =
    canReassign ||
    (Boolean(currentUserId) &&
      fieldActors.some((s) => s.stageAction === 'dispatch_job' && s.actor?.userId === currentUserId))
  const assigneeName = (() => {
    if (!assigneeId) return undefined
    const member = namedPeople.find((m) => m.userId === assigneeId)
    if (!member) return undefined
    const name = String(member.displayName || '').trim()
    if (name && !/^(organization owner|team member)$/i.test(name)) return name
    if (member.phone) return member.phone
    const role = String(member.role || '').toLowerCase()
    if (role === 'owner') return 'Organization owner'
    if (role === 'field_worker') return 'Field worker'
    return undefined
  })()

  const childWait = handoffWaitingLine(state?.handoffs)
  const pauseReason = String(state?.pauseReason || '').toLowerCase()
  // A hint for the step that is the viewer's to do, once per step. None when the new-job message
  // on the inbox was just pointed at, and none for a job that waits on someone else.
  const stepIsMine = Boolean(currentUserId) && assigneeId === currentUserId && job?.status === 'paused'
  useEffect(() => {
    if (!opened || !job?.id || !stepIsMine || pointedAtJobJustNow()) return
    const hint = jobStepHighlight({ pauseReason, practice: isPracticeJob(input) })
    if (hint) glowOnce(`job-step:${job.id}:${pauseReason}`, [hint])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, job?.id, pauseReason, stepIsMine])
  const workerName = assigneeName || 'The person assigned'
  const waitingFor: Record<string, string> = {
    await_site_inspection: `${workerName} to do the on-site check (site, safety, before photos)`,
    await_risk_assessment: `${workerName} to do the on-site check (site, safety, before photos)`,
    await_assignment: 'An owner or admin to choose who does the job',
    await_worker_start: `${workerName} to start the job`,
    await_arrival: `${workerName} to confirm arrival (location or site code)`,
    await_evidence_before: `${workerName} to finish the on-site check (before photos)`,
    await_evidence_concealed: `Photo of the hidden work from ${workerName}`,
    await_evidence_after: `${workerName} to finish and take after photos`,
    await_evidence_receipt: `Receipts for materials from ${workerName} (or none bought)`,
    await_completion_review: `${workerName} to close the job with their staff card`,
    await_acknowledgement: `${workerName} to close the job with their staff card`,
    await_attendance_report: "The store's completion email (the attendance report). It marks the job done.",
    await_payout_release: 'Worker payout release from the money person',
    await_job_price: jobClientInvoiceOf(state)
      ? ''
      : outsideInvoiceWaitFor('await_job_price') || 'An owner or admin to set the price and how the client pays',
  }
  const priceState = jobPriceState({ ...job, input })
  const canSetPrice = canReassign && priceState.canSet

  const issuedRecords: Array<{ type: string; label: string; recipientStage?: string; offerId?: string }> =
    Object.entries(
      (state?.issuedCredentials && typeof state.issuedCredentials === 'object'
        ? state.issuedCredentials
        : {}) as Record<string, any>,
    ).map(([type, info]) => ({
      type,
      label: RECORD_LABEL[type] || type.replace(/VC$/, '').replace(/([a-z])([A-Z])/g, '$1 $2'),
      recipientStage: isOrganisationJobRecord(type, info)
        ? 'Organisation records'
        : plainStepName(info?.recipientStage),
      offerId: info?.offerId ? String(info.offerId) : undefined,
    }))

  // Every job action goes out as the organisation; a member's 30-minute pass is renewed for this job when it runs out.
  const asOrg = <T,>(send: (token: string) => Promise<T>) => sendWithJobTaskPass(backend, String(job?.id || ''), send)

  // The worker ticks that they completed the contractor attendance report before they close the job.
  const attendanceReport = attendanceReportOf(state, input)
  const [optimisticAttendanceDone, setOptimisticAttendanceDone] = useState<boolean | null>(null)
  useEffect(() => {
    setOptimisticAttendanceDone(null)
  }, [job?.id, attendanceReport.done])
  const effectiveAttendanceDone = optimisticAttendanceDone !== null ? optimisticAttendanceDone : Boolean(attendanceReport.done)
  const handleAttendanceTick = async (done: boolean, closeAfter = false) => {
    if (!job?.id) return
    setAttendanceBusy(true)
    setActionError(null)
    const sendTick = () => asOrg((token) => axios.post(
      `${backend}/workflows/runs/${job.id}/attendance-report`,
      { done },
      { headers: { Authorization: `Bearer ${token}` } },
    ))
    try {
      let response
      try {
        response = await sendTick()
      } catch (firstError: any) {
        if (firstError?.response) throw firstError
        await new Promise((resolve) => setTimeout(resolve, 800))
        response = await sendTick()
      }
      const { data } = response
      if (data?.error) throw new Error(String(data.error))
      setOptimisticAttendanceDone(done)
      await Promise.resolve(onRefresh())
      // Ticking is the last thing before the staff card: it opens at once, so the flow carries on.
      if (done && closeAfter) void handleCloseJob()
    } catch (error: any) {
      setOptimisticAttendanceDone(null)
      const msg = error?.response?.data?.error
        || (!error?.response ? 'Could not reach the server. Please try again.' : error?.message)
        || 'The tick could not be saved.'
      setActionError(String(msg))
    } finally {
      setAttendanceBusy(false)
    }
  }
  const attendanceBlocksClose = attendanceReport.tickRequired && !effectiveAttendanceDone
  // The worker closes it with their staff card. An owner or admin may close it with their own when the worker cannot.
  const canCloseJob =
    Boolean(currentUserId) &&
    (assigneeId === currentUserId || ['owner', 'admin'].includes(String(activeOrgRole || '').toLowerCase()))

  // Only the worker on the job closes it, with their staff card. A job still at the old work
  // review moves on to the close first; the staff card share then finishes it.
  const handleCloseJob = async () => {
    if (!job?.id) return
    if (pauseReason === 'await_acknowledgement') {
      void openProof('acknowledgement')
      return
    }
    setSubmitting(true)
    setActionError(null)
    try {
      const { data } = await asOrg((token) => axios.post(
        `${backend}/workflows/runs/${job.id}/close`,
        {},
        { headers: { Authorization: `Bearer ${token}` } },
      ))
      if (data?.error) throw new Error(String(data.error))
      await Promise.resolve(onRefresh())
      if (data?.needsStaffCard) void openProof('acknowledgement')
    } catch (error: any) {
      setActionError(String(error?.response?.data?.error || error?.message || 'The job could not be closed.'))
    } finally {
      setSubmitting(false)
    }
  }

  const resumeWithOrgToken = async (payload: Record<string, unknown>) => {
    setActionError(null)
    try {
      const { data } = await asOrg((token) => axios.post(`${backend}/workflows/runs/${job.id}/resume`, payload, {
        headers: { Authorization: `Bearer ${token}` },
      }))
      assertFieldStepSucceeded(data)
    } catch (error: any) {
      const message = String(
        error?.response?.data?.error || error?.response?.data?.message || error?.message || 'Step could not be recorded',
      )
      setActionError(message)
      throw new Error(message)
    }
  }

  // A job that stopped on an error (for example a message that could not be sent) can be run again
  // from the step that failed. Steps already done are not repeated.
  const handleRetry = async () => {
    setSubmitting(true)
    setActionError(null)
    try {
      const { data } = await asOrg((token) => axios.post(
        `${backend}/workflows/runs/${job.id}/retry`,
        {},
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      ))
      if (data?.error) throw new Error(String(data.error))
      feedback.success('The job carried on from where it stopped.', { title: 'Job resumed' })
    } catch (error: any) {
      setActionError(String(error?.response?.data?.error || error?.message || 'The job could not be resumed.'))
    } finally {
      onRefresh()
      setSubmitting(false)
    }
  }

  // The organisation sorted out a worker's safety hold. The worker is told and redoes the check.
  const handleResolveSafetyHold = async (holdId: string) => {
    const note = holdResolveNote.trim()
    if (!note || !holdId) return
    setSubmitting(true)
    setActionError(null)
    const credoBackend = backend
    const token = getOrgScopedToken() || getPreferredTenantToken()
    if (!token) {
      setSubmitting(false)
      return
    }
    try {
      const { data } = await axios.post(
        `${credoBackend}/workflows/runs/${job.id}/holds/${encodeURIComponent(holdId)}/resolve`,
        { note },
        {
          headers: { Authorization: `Bearer ${token}`, 'x-idempotency-key': `safety-hold-resolve:${job.id}:${holdId}` },
        },
      )
      if (data?.error) throw new Error(String(data.error))
      setHoldResolveNote('')
      feedback.success('The worker has been told to redo the safety check.', { title: 'Issue marked resolved' })
    } catch (error: any) {
      setActionError(String(error?.response?.data?.error || error?.message || 'The hold could not be marked resolved.'))
    } finally {
      onRefresh()
      setSubmitting(false)
    }
  }

  // Sign-off and payout: prove from the wallet first, then the server moves the job.
  const openProof = async (stage: ProofStage) => {
    if (!getOrgScopedToken()) {
      feedback.warn('Open this job again from your inbox to continue.', { title: 'Open the job from your inbox' })
      return
    }
    setProofStage(stage)
    setProofRequest(null)
    setProofError(null)
    setProofCreating(true)
    try {
      const { data } = await asOrg((token) => axios.post(
        `${backend}/workflows/runs/${job.id}/proof/request`,
        { stage },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      ))
      if (data?.error) throw new Error(String(data.error))
      setProofRequest({
        requestId: String(data.requestId),
        presentationRequestUrl: String(data.presentationRequestUrl),
        ...(data.fallbackPresentationRequestUrl ? { fallbackPresentationRequestUrl: String(data.fallbackPresentationRequestUrl) } : {}),
      })
    } catch (error: any) {
      setProofError(String(error?.response?.data?.error || error?.message || 'This step could not be prepared.'))
    } finally {
      setProofCreating(false)
    }
  }

  const handleReassign = async () => {
    if (!job?.id || !nextAssignee) return
    setReassigning(true)
    setReassignError(null)
    try {
      const credoBackend = backend
      const token = getOrgScopedToken() || getPreferredTenantToken()
      if (!token) throw new Error('Switch to the organization before reassigning this job')
      if (nextAssignee === UNASSIGN_JOB_WORKER) {
        const { data } = await axios.post(
          `${credoBackend}/workflows/runs/${job.id}/reassign`,
          { assigneeUserId: '' },
          { headers: { Authorization: `Bearer ${token}` } },
        )
        if (data?.error) throw new Error(String(data.error))
        const line = jobRemovedFeedback(assigneeName, data)
        feedback[line.tone](line.message, { title: line.title })
        setNextAssignee(null)
        onRefresh()
        return
      }
      const chosen = members.find((member) => member.userId === nextAssignee)
      if (!chosen) {
        throw new Error('Choose an active member who has completed their invitation.')
      }
      const { data } = await axios.post(
        `${credoBackend}/workflows/runs/${job.id}/reassign`,
        {
          assigneeUserId: nextAssignee,
        },
        { headers: { Authorization: `Bearer ${token}` } },
      )
      if (data?.error) throw new Error(String(data.error))
      // Always say what happened: given out, moved, or already theirs. Silence looks like a failure.
      const line = jobGivenFeedback(chosen, data, pauseReason === 'await_assignment')
      feedback[line.tone](line.message, { title: line.title })
      setNextAssignee(null)
      onRefresh()
    } catch (err: any) {
      setReassignError(friendlyRequestError(err, 'Try again.'))
    } finally {
      setReassigning(false)
    }
  }

  // Each capture is its own sealed record: live photo, device location, device time and a
  // server-sealed time. Before and after are shown as a pair so a reviewer can compare them.
  const evidence: any[] = []
  if (state?.evidenceBefore) evidence.push({ ...state.evidenceBefore, phase: 'before' })
  if (state?.evidenceAfter) evidence.push({ ...state.evidenceAfter, phase: 'after' })
  if (state?.evidenceReceipt) evidence.push({ ...state.evidenceReceipt, phase: 'receipt' })

  if (Array.isArray(state?.evidence)) {
    evidence.push(...state.evidence)
  } else if (state?.evidence && !state.evidenceBefore && !state.evidenceAfter && !state.evidenceReceipt) {
    // Older runs kept a single generic evidence object.
    evidence.push(state.evidence)
  }

  const receipts = Array.isArray(state?.receipts) ? state.receipts : []

  const isReceiptEvidence = (e: any) => String(e?.type || e?.phase || '').toLowerCase() === 'receipt'
  const manualReceipts = evidence.filter(isReceiptEvidence)
  const photoEvidence = evidence.filter((e: any) => !isReceiptEvidence(e))
  const officeEvidence = jobSheetEvidence(state)
  const officePhotos = officeEvidence.otherPhotos.filter((item) => item.key.startsWith('added-'))
  const officeReceipts = officeEvidence.receiptPhotos.filter((item) => item.key.startsWith('added-'))
  const officeDocuments = officeEvidence.addedDocuments
  const vcReceipts = receipts // Digital receipts attached from supplier records
  const beforePhoto = photoEvidence.find((e: any) => String(e?.phase || '').toLowerCase() === 'before')
  const afterPhoto = photoEvidence.find((e: any) => String(e?.phase || '').toLowerCase() === 'after')
  const evidenceTime = (e: any) => e?.capturedAt || e?.deviceCapturedAt || e?.timestamp
  const formatTime = (value?: string) => formatTxnTime(value) || undefined
  const minutesBetween = (a?: string, b?: string) => {
    if (!a || !b) return undefined
    const ms = new Date(b).getTime() - new Date(a).getTime()
    if (Number.isNaN(ms) || ms < 0) return undefined
    const mins = Math.round(ms / 60000)
    if (mins < 60) return `${mins} min`
    const hours = Math.floor(mins / 60)
    return `${hours} h ${mins % 60} min`
  }
  const workDuration = minutesBetween(evidenceTime(beforePhoto), evidenceTime(afterPhoto))
  const PHASE_LABEL: Record<string, string> = { before: 'Before work', after: 'After work', receipt: 'Receipt' }

  const attachmentThumbs = (ev: any): Array<{ src?: string; label: string }> => {
    const extras = Array.isArray(ev?.attachments) ? ev.attachments : []
    return extras
      .map((item: any, index: number) => ({
        src: typeof item?.photoUri === 'string' ? item.photoUri : undefined,
        label: item?.label || `Photo ${index + 2}`,
      }))
      .filter((item: { src?: string }) => item.src)
  }

  const renderEvidenceCard = (ev: any, fallbackLabel: string) => (
    <Card withBorder radius="md" p={0}>
      {ev?.photoUri ? (
        <Image src={ev.photoUri} height={140} alt={fallbackLabel} fit="cover" />
      ) : (
        <Center h={140} bg="gray.1">
          <Stack align="center" gap={4}>
            <IconPhoto size={28} color="gray" />
            <Text size="xs" c="dimmed">
              {ev ? 'Record kept without a photo' : 'Not taken yet'}
            </Text>
          </Stack>
        </Center>
      )}
      {attachmentThumbs(ev).length > 0 && (
        <Group gap={6} px="sm" pt="sm">
          {attachmentThumbs(ev).map((thumb, index) => (
            <Image key={index} src={thumb.src} w={56} h={56} radius="sm" alt={thumb.label} fit="cover" />
          ))}
        </Group>
      )}
      <Stack gap={4} p="md">
        <Group justify="space-between">
          <Text size="sm" fw={600}>
            {PHASE_LABEL[String(ev?.phase || '').toLowerCase()] || fallbackLabel}
          </Text>
          {ev?.evidenceHash && (
            <Badge size="xs" color="green" variant="light">
              Sealed
            </Badge>
          )}
        </Group>
        {ev && (
          <>
            <Text size="xs" c="dimmed">
              Taken: {formatTime(ev.deviceCapturedAt) || formatTime(ev.capturedAt) || 'time not recorded'}
            </Text>
            {ev.capturedAt && ev.deviceCapturedAt && (
              <Text size="xs" c="dimmed">
                Recorded by the system: {formatTime(ev.capturedAt)}
              </Text>
            )}
            {photoLocationLines(input.location, ev).map((line) => (
              <Text key={line} size="xs" c="dimmed">
                {line}
              </Text>
            ))}
            {ev.notes && <Text size="xs">{String(ev.notes)}</Text>}
          </>
        )}
      </Stack>
    </Card>
  )

  const isAwaitingEvidence = job?.status === 'paused'
  const isCompleted =
    job?.status === 'completed' || state?.workflowStage === 'RECONCILED' || state?.workflowStage === 'ACKNOWLEDGED'
  // One history for both tabs: the Progress list shows who really did each step from it.
  const auditTrail = buildJobAuditTrail(job, members)
  const loadPackFile = operations
    ? async (file: { intakeId: string; attachmentId: string }) => {
        const got = await operations.intakeAttachment(file.intakeId, file.attachmentId)
        return `data:${got.mediaType || 'application/octet-stream'};base64,${got.dataBase64}`
      }
    : undefined
  const whoDid = whoDidStages(auditTrail)
  const mediaByStage = stageMedia(auditTrail)

  // The top action opens the report and consent flow; the sign-off row shows that same flow inline.
  // Ticking opens the staff card at once, so nobody scrolls back up to close.
  const closeLabel =
    assigneeId === currentUserId ? 'Close job with your staff card' : 'Close job for the worker with your staff card'
  const buildCloseStepCard = (inline = false) =>
    job?.status === 'paused' &&
    (pauseReason === 'await_completion_review' || pauseReason === 'await_acknowledgement') ? (
      <AttendanceReportStep
        report={
          optimisticAttendanceDone === null
            ? attendanceReport
            : {
                ...attendanceReport,
                done: optimisticAttendanceDone
                  ? attendanceReport.done || { done: true, by: currentUserId || '', at: new Date().toISOString() }
                  : undefined,
              }
        }
        surface="portal"
        // The worker ticks; when they cannot, the office (owner, admin, supervisor) ticks for them.
        canTick={Boolean(currentUserId) && (assigneeId === currentUserId || jobOffice)}
        busy={attendanceBusy}
        doneByName={workerName}
        closeOnTick={canCloseJob && !held}
        onTick={(done) => void handleAttendanceTick(done, canCloseJob && !held)}
        poSource={poSources[0]}
        notify={notify}
        inline={inline}
        ctaLabel={closeLabel}
        closeAction={
          canCloseJob ? (
            <Button
              color="teal"
              leftSection={<IconWallet size={16} />}
              loading={submitting || (proofCreating && proofStage === 'acknowledgement')}
              disabled={held || attendanceBlocksClose}
              onClick={() => void handleCloseJob()}
            >
              {closeLabel}
            </Button>
          ) : undefined
        }
        closeNote={
          !canCloseJob
            ? `Waiting for ${assigneeName || 'the worker'} to close the job with their staff card.`
            : attendanceBlocksClose
              ? 'Tick that the contractor attendance report is completed to close the job.'
              : assigneeId !== currentUserId
                ? `${assigneeName || 'The worker'} normally closes this. If they cannot, close it with your own staff card.`
                : undefined
        }
      />
    ) : null
  const closeStepCard = buildCloseStepCard()
  const closeStepTimeline = buildCloseStepCard(true)

  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      position="right"
      size="xl"
      closeButtonProps={{ 'aria-label': 'Close job details' }}
      title={(() => {
        const heading = jobHeading(input)
        const work = jobWorkLine(input)
        return (
          <Stack gap={2}>
            <Group gap="sm" wrap="wrap" align="flex-start">
              <Text fw={700} size="lg" lineClamp={3} style={{ flex: '1 1 220px', minWidth: 0 }}>
                {work || heading.title}
              </Text>
              <Badge
                style={{ flexShrink: 0 }}
                color={
                  isCompleted && !jobClientWait(state)
                    ? 'green'
                    : getStatusColor(String(job?.status || ''), state?.workflowStage, state)
                }
              >
                {getStatusLabel(String(job?.status || ''), state?.workflowStage, pauseReason, state)}
              </Badge>
              {!isCompleted &&
                (fieldJobPriority(job || {}) === 'urgent' ||
                  (!fieldJobPriority(job || {}) && fieldJobUrgent(job || {}))) && (
                  <Badge color="red" variant="filled">
                    Urgent
                  </Badge>
                )}
              {!isCompleted && fieldJobPriority(job || {}) === 'out_of_hours' && (
                <Badge color="indigo" variant="light">
                  Out of hours
                </Badge>
              )}
              {jobOrderTypeBadge(input) && (
                <Badge color="credentis" variant="light">
                  {jobOrderTypeBadge(input)}
                </Badge>
              )}
              {isArchived && (
                <Badge color="gray" variant="light">
                  Archived
                </Badge>
              )}
            </Group>
            {work && (
              <Text size="sm" c="dimmed" lineClamp={2}>
                {heading.title}
              </Text>
            )}
            {heading.detail && (
              <Text size="xs" c="dimmed">
                {heading.detail}
              </Text>
            )}
            <Text size="xs" c="dimmed" lineClamp={1}>
              Source: {jobSourceWords(input)}
            </Text>
          </Stack>
        )
      })()}
      padding="xl"
    >
      <Stack gap="sm" mb="md" data-tour="job-sheet">
        {jobOffice && operations && job?.id && (
          <Group justify="flex-end">
            <Button
              size="xs"
              variant="light"
              color={isArchived ? 'teal' : 'gray'}
              radius="xl"
              loading={archiving}
              leftSection={isArchived ? <IconArchiveOff size={14} /> : <IconArchive size={14} />}
              onClick={() => void handleArchiveToggle()}
            >
              {isArchived ? 'Restore job' : 'Archive job'}
            </Button>
          </Group>
        )}
        {isPracticeJob(input) && <PracticeJobBanner />}
        {job && (
          <JobAssignSection
            canChange={job.status === 'paused' && canReassign}
            firstAssignment={pauseReason === 'await_assignment' || !assigneeId}
            currentName={assigneeId ? assigneeName || 'Someone on the team' : undefined}
            options={jobPeopleOptions(members)}
            value={nextAssignee}
            onChange={(value) => {
              setNextAssignee(value)
              setReassignError(null)
            }}
            onSubmit={handleReassign}
            loading={reassigning}
            disabled={membersLoading}
            error={reassignError}
            loadError={membersError}
            onRetryLoad={() => setMembersRetry((value) => value + 1)}
            suggest={{
              api: operations,
              storeNumber: input.storeNumber ? String(input.storeNumber) : undefined,
              location: input.location ? String(input.location) : undefined,
              date: input.scheduledDate ? String(input.scheduledDate).slice(0, 10) : undefined,
              excludeRunId: job.id,
              need: jobNeedOf(input),
              materialsNote: materialsNotConfirmed(input) ? 'Materials are not confirmed yet.' : undefined,
              allowedUserIds: jobPeopleOptions(members).map((option) => option.value),
            }}
          />
        )}
        {job?.status === 'paused' && (childWait || waitingFor[pauseReason]) && (
          <Text fw={600}>Next step</Text>
        )}
        {job?.status === 'paused' && (childWait || waitingFor[pauseReason]) && (
          <Text size="sm" c="dimmed">
            Waiting for:{' '}
            {childWait?.requestId ? (
              <Anchor
                component="button"
                onClick={() => {
                  const links = handoffLinks(state.handoffs)
                  const link = links.find((item) => item.id === childWait.requestId)
                  if (link) openRelatedWork(link, links)
                }}
              >
                {childWait.line}
              </Anchor>
            ) : (
              childWait?.line || waitingFor[pauseReason]
            )}
          </Text>
        )}
        {closeStepCard && <Box data-testid="close-step-top">{closeStepCard}</Box>}
        {job?.id && (
          <CompletionEmailPanel
            api={operations}
            surface="portal"
            runId={String(job.id)}
            waiting={job.status === 'paused' && pauseReason === 'await_attendance_report'}
            canClear={canReassign}
            notify={notify}
            onChanged={onRefresh}
          />
        )}
        {job?.status === 'paused' && (
          <WorkerJobSteps
            key={`${job.id}:${pauseReason}`}
            pauseReason={pauseReason}
            canWork={Boolean(currentUserId) && assigneeId === currentUserId}
            held={held}
            safetyHold={[...auditTrail.holds]
              .reverse()
              .find((hold) => hold.checkpoint === 'risk_assessment' && holdIsLive(hold.status))}
            purchaseReceipts={purchaseReceiptsFromHandoffs(state?.handoffs)}
            resume={resumeWithOrgToken}
            onRefresh={onRefresh}
            siteAddress={typeof input.location === 'string' ? input.location : undefined}
            office={jobOffice}
          />
        )}
        {job?.status === 'failed' && (
          <Alert color="red" variant="light" title="This job stopped on an error">
            <Text size="sm">{String(job?.error || 'Something went wrong on the last step.')}</Text>
            <Button size="xs" mt="sm" color="red" variant="light" loading={submitting} onClick={handleRetry}>
              Try again from where it stopped
            </Button>
          </Alert>
        )}
        {priceState.waiting && canSetPrice && (
          <Button leftSection={<IconCash size={16} />} onClick={() => setPriceOpen(true)}>
            {priceState.action}
          </Button>
        )}
        {job?.status === 'paused' && pauseReason === 'await_payout_release' && (
          <Button
            color="teal"
            leftSection={<IconCash size={16} />}
            onClick={() => openProof('payout')}
            loading={proofCreating && proofStage === 'payout'}
            disabled={held}
          >
            Release worker payout
          </Button>
        )}
      </Stack>
      {actionError && (
        <Alert color="red" variant="light" mb="md">
          {actionError}
        </Alert>
      )}
      {canAddFiles && operations && (
        <Group gap="sm" mb="md">
          <Button
            variant="light"
            radius="xl"
            onClick={() => {
              setAttachPurpose(undefined)
              setAttachStage(undefined)
              setAttachOpen(true)
            }}
          >
            {ownFiles ? 'Add another photo' : 'Add a photo or file'}
          </Button>
          {!ownFiles && (
            <Button
              variant="light"
              radius="xl"
              onClick={() => {
                setAttachPurpose('po')
                setAttachOpen(true)
              }}
            >
              Add PO or work order
            </Button>
          )}
        </Group>
      )}
      {(reassigning || submitting) && (
        <Stack gap={4} mb="md" role="status" data-testid="job-action-progress">
          <Progress value={100} animated size="sm" aria-label="Working" />
          <Text size="sm" c="dimmed">
            {reassigning
              ? nextAssignee === UNASSIGN_JOB_WORKER
                ? 'Taking the job off its worker…'
                : 'Moving the job…'
              : 'Saving your sign-off…'}
          </Text>
        </Stack>
      )}
      {filesLoading && (
        <Group gap="xs" mb="md" data-testid="job-files-loading">
          <Loader size="xs" />
          <Text size="xs" c="dimmed">
            Loading photos and files…
          </Text>
        </Group>
      )}
      <Tabs value={tab} keepMounted={false} onChange={(value) => setTab((value as typeof tab) || 'details')}>
        <Tabs.List mb="md">
          {detailTabsFor({
            brief: true,
            capturesPhotos: true,
            movesMoney: true,
            issuesRecords: true,
            photos: photoEvidence.length + officePhotos.length + emailJobPhotos(sourceAttachments).length,
            receipts: manualReceipts.length + vcReceipts.length + officeReceipts.length,
            documents: emailDocuments.length + officeDocuments.length + issuedRecords.length,
            panels: seesWholeJob ? undefined : ['details'],
          }).map((item) => (
            <Tabs.Tab key={item.key} value={item.key} leftSection={DETAIL_TAB_ICONS[item.key]}>
              {item.label}
            </Tabs.Tab>
          ))}
        </Tabs.List>

        <Tabs.Panel value="history">
          <Stack gap="md">
            {emailedJob && jobOffice && (
              <JobEmails
                api={operations}
                surface="portal"
                intakeId={String(input.jobIntakeId || '') || undefined}
                view="thread"
                canReply={mayBookJobs}
                fallback={emailFallback}
                notify={notify}
              />
            )}
            {/* The notes list is the office's: the worker sees the job's history, not the office's notes. */}
            {jobOffice && (
              <JobActivityLog
                api={operations}
                jobId={String(job.id)}
                surface="portal"
                refreshKey={job}
                canNote={jobOffice}
              />
            )}
            <JobAuditTrailPanel
              trail={auditTrail}
              showSteps={false}
              loadPackFile={loadPackFile}
            />
          </Stack>
        </Tabs.Panel>

        <Tabs.Panel value="details">
          <Stack gap="lg">
            {jobOpen && (
              <SiteGoingThere
                api={operations}
                site={{ address: input.location }}
                surface="portal"
                deviceFix={goingFix}
                variant="default"
              />
            )}
            {jobOffice ? (
              <JobRelatedPanel
                api={operations}
                surface="portal"
                job={job}
                sameStoreWith={sameStoreWith}
                onOpenJob={onOpenRelatedJob}
              />
            ) : (
              <LastFailedVisitHint api={operations} job={job} />
            )}
            {jobOffice && priceState.canSet && (
              <Card withBorder radius="md">
                <Text fw={600}>Price and payment</Text>
                <Text size="sm">{priceState.line}</Text>
                {canSetPrice && !priceState.waiting && (
                  <Button mt="sm" variant="light" onClick={() => setPriceOpen(true)}>
                    {priceState.action}
                  </Button>
                )}
              </Card>
            )}
            {jobOffice && job?.id && (
              <Card withBorder radius="md">
                <JobBillingSection
                  job={{ input, state }}
                  surface="portal"
                  onEdit={operations && String(job?.status || '').toLowerCase() !== 'cancelled' ? () => setInvoiceOpen(true) : undefined}
                  onEmail={operations ? () => setInvoiceEmailOpen(true) : undefined}
                />
              </Card>
            )}
            {jobOffice && state.clientBill && state.clientBill.kind !== 'quote' && (
              <Card withBorder radius="md">
                <Text fw={600}>Bill sent to the client</Text>
                <Text size="sm">
                  {state.clientBill.status === 'paid'
                    ? state.clientBill.settlement
                      ? `Paid · the job has not been updated yet (${state.clientBill.settlement.status === 'failed' ? 'retries used up' : 'retrying'})`
                      : 'Paid'
                    : state.clientBill.status === 'sent'
                      ? state.clientBill.notification?.accepted
                        ? 'Payment link accepted by provider · Awaiting payment'
                        : 'Bill is in the client’s inbox · Awaiting payment'
                      : state.clientBill.status === 'queued'
                        ? 'Bill message queued for delivery · Awaiting payment'
                        : state.clientBill.reason || 'Invoice delivery needs attention'}
                </Text>
                <Button mt="sm" variant="light" onClick={() => openBilling(job.id, state.clientBill.linkId)}>
                  Open client billing details
                </Button>
              </Card>
            )}

            {job?.id && (
              <div id="job-related-work">
              <JobHandoffsPanel
                runId={String(job.id)}
                refreshKey={`${job?.status}:${pauseReason}:${String(job?.updatedAt || '')}`}
                onChanged={onRefresh}
                onHoldChange={setHeld}
                showClientPayment={jobOffice}
              />
              </div>
            )}

            {job?.id && (
              <FailedVisitPanel
                api={operations}
                surface="portal"
                job={job}
                canReport={Boolean(currentUserId) && (assigneeId === currentUserId || mayBookJobs)}
                canRebook={mayBookJobs}
                people={jobPeopleOptions(members)}
                names={peopleNames}
                notify={notify}
                onChanged={onRefresh}
              />
            )}

            {/* Check status lives in the Progress timeline above; this card only adds what the timeline cannot show.
                            The safety check itself is done by the worker on site, from their phone. The office can only
                            mark a hold's issue as sorted; the worker then redoes the check. */}
            {(state?.checkpoints?.risk_assessment?.data?.hazards?.length > 0 || auditTrail.holds.length > 0) && (
              <Card withBorder radius="md">
                <Text fw={600} mb="xs">
                  Safety notes and holds
                </Text>
                <Stack gap="sm">
                  {state?.checkpoints?.risk_assessment?.data?.hazards?.length > 0 && (
                    <Text size="xs" c="dimmed">
                      Hazards: {state.checkpoints.risk_assessment.data.hazards.join(', ')} · Controls:{' '}
                      {state.checkpoints.risk_assessment.data.controls}
                      {state.checkpoints.risk_assessment.data.whatChanged
                        ? ` · What changed since the hold: ${state.checkpoints.risk_assessment.data.whatChanged}`
                        : ''}
                    </Text>
                  )}
                  {[...auditTrail.holds].reverse().map((hold, idx) => {
                    const words = safetyHoldStateWords(hold.status, 'org', {
                      by: hold.by,
                      resolvedBy: hold.resolvedBy,
                      fixBy: hold.fixBy,
                    })
                    const live = holdIsLive(hold.status)
                    const safetyIndex =
                      hold.checkpoint === 'risk_assessment'
                        ? auditTrail.holds
                            .filter((h) => h.checkpoint === 'risk_assessment')
                            .findIndex((h) => h === hold) + 1
                        : 0
                    const canResolve =
                      live &&
                      hold.status === 'open' &&
                      hold.checkpoint === 'risk_assessment' &&
                      Boolean(hold.id) &&
                      (canReassign ||
                        (Boolean(currentUserId) &&
                          fieldActors.some(
                            (s) => s.stageAction === 'resolve_safety_hold' && s.actor?.userId === currentUserId,
                          ))) &&
                      !(Boolean(currentUserId) && hold.byUserId === currentUserId && !canReassign)
                    return (
                      <Alert
                        key={hold.id || idx}
                        color={words.color}
                        variant="light"
                        title={`${hold.label} · ${words.label}${safetyIndex > 1 ? ` · ${holdCountWords(safetyIndex)}` : ''}`}
                      >
                        <Group align="flex-start" wrap="nowrap" gap="sm">
                          {hold.photo && (
                            <Image
                              src={hold.photo}
                              alt="What made the job unsafe"
                              w={72}
                              h={72}
                              radius="sm"
                              fit="cover"
                            />
                          )}
                          <Stack gap={2} style={{ flex: 1 }}>
                            <Text size="sm">{hold.reason}</Text>
                            <Text size="xs" c="dimmed">
                              {hold.by ? `Raised by ${hold.by}` : 'Raised'}
                              {hold.at ? ` · ${formatTxnTime(hold.at)}` : ''}
                            </Text>
                            {hold.resolutionNote && (
                              <Text size="xs" c="dimmed">
                                Sorted{hold.resolvedBy ? ` by ${hold.resolvedBy}` : ''}
                                {hold.resolvedAt ? ` · ${formatTxnTime(hold.resolvedAt)}` : ''}: {hold.resolutionNote}
                              </Text>
                            )}
                            {hold.whatChanged && (
                              <Text size="xs" c="dimmed">
                                What changed: {hold.whatChanged}
                              </Text>
                            )}
                            <Text size="xs">{words.line}</Text>
                          </Stack>
                        </Group>
                        {canResolve && (
                          <Button
                            size="xs"
                            mt="sm"
                            color="blue"
                            variant="light"
                            radius="xl"
                            onClick={() => setResolveHoldId(String(hold.id))}
                          >
                            {SAFETY_HOLD_COPY.resolveButton}
                          </Button>
                        )}
                      </Alert>
                    )
                  })}
                </Stack>
              </Card>
            )}

            {jobOffice && job?.id && (
              <Card withBorder radius="md">
                <JobBillingSection
                  job={{ input, state }}
                  surface="portal"
                  onEdit={operations && String(job?.status || '').toLowerCase() !== 'cancelled' ? () => setInvoiceOpen(true) : undefined}
                  onEmail={operations ? () => setInvoiceEmailOpen(true) : undefined}
                />
              </Card>
            )}

            <Card withBorder radius="md">
              <StageActorTimeline
                caption={jobWorkLine(input) || undefined}
                stages={feptStages(String(state?.workflowStage || state?.stage || job?.status || ''), state, input).filter(
                  (stage) => jobOffice || stage.key !== 'CLIENT_INVOICE',
                )}
                actors={fieldActors}
                people={namedPeople}
                assigneeName={assigneeName}
                hasAssignee={Boolean(assigneeId)}
                whoDid={whoDid}
                media={mediaByStage}
                photoSteps={photoSteps}
                onAddPhoto={
                  canAddFiles
                    ? (stageKey) => {
                        setAttachPurpose(undefined)
                        setAttachStage(stageKey)
                        setAttachOpen(true)
                      }
                    : undefined
                }
                onEditStep={
                  seesWholeJob && operations
                    ? (stageKey) => {
                        setEditStage(stageKey)
                        setEditOpen(true)
                      }
                    : undefined
                }
                onOpenIntakeFile={operations ? (file) => openIntakeFile(operations, file, notify) : undefined}
                previewIntakeFile={operations ? (file) => intakeFilePreview(operations, file) : undefined}
                links={stageRelatedWork(auditTrail)}
                stageExtra={{
                  RECEIPTS: job?.id ? (
                    <RequestMaterials
                      runId={String(job.id)}
                      refreshKey={`${job?.status}:${pauseReason}:${String(job?.updatedAt || '')}`}
                      onChanged={onRefresh}
                    />
                  ) : null,
                  // The sign-off step carries its own body: the code from the purchase order, the order itself, the
                  // worker's tick and the staff-card close, so nobody has to look for them elsewhere on the job.
                  ACKNOWLEDGED: closeStepTimeline ? (
                    <Box data-testid="close-step-card" mt={6}>
                      {closeStepTimeline}
                    </Box>
                  ) : null,
                  CLIENT_INVOICE:
                    job?.id && operations && jobOffice && officeMayRecordClientInvoice({ status: job.status, input, output: state }) ? (
                      <Stack gap={4} mt={6}>
                        {jobInvoiceRefs(state).external && (
                          <Text size="xs">
                            {JOB_INVOICE_REF_LABELS.external}: {jobInvoiceRefs(state).external}
                          </Text>
                        )}
                        {jobClientInvoiceOf(state)?.attachmentId && (
                          <Group gap="xs">
                            <Button variant="light" radius="xl" onClick={() => setInvoiceEmailOpen(true)}>
                              Email the invoice
                            </Button>
                          </Group>
                        )}
                      </Stack>
                    ) : null,
                }}
                stageEdit={{
                  CLIENT_INVOICE:
                    job?.id && operations && jobOffice && officeMayRecordClientInvoice({ status: job.status, input, output: state })
                      ? () => setInvoiceOpen(true)
                      : undefined,
                }}
                stageEditLabel={{
                  CLIENT_INVOICE: jobClientInvoiceOf(state) ? JOB_CLIENT_INVOICE_EDIT_LABEL : JOB_CLIENT_INVOICE_ADD_LABEL,
                }}
              />
            </Card>

            {!seesWholeJob && (
              <Stack gap="sm">
                <EmailJobFiles
                  files={sourceAttachments}
                  intakeId={String(input.jobIntakeId || '')}
                  api={operations}
                  notify={notify}
                  show="photos"
                />
                <PoQrCode sources={poSources} surface="portal" showThumb={false} notify={notify} />
              </Stack>
            )}

            {job?.id && (
              <JobOnSite
                api={operations}
                surface="portal"
                job={job}
                canFill={Boolean(currentUserId) && (assigneeId === currentUserId || mayBookJobs)}
                canShare={mayBookJobs}
                notify={notify}
                onChanged={onRefresh}
                atSignOff={job?.status === 'paused' && pauseReason === 'await_acknowledgement'}
              />
            )}

            {input?.importedDetails && (
              <Card withBorder radius="md">
                <Text fw={600} mb="xs">
                  From the old system
                </Text>
                <ImportedJobDetails details={input.importedDetails} workerName={input.workerName} />
              </Card>
            )}

            {(state?.ack || state?.payment) && (
              <Card withBorder radius="md">
                <Text fw={600} mb="xs">
                  Sign-off and payment
                </Text>
                <Stack gap={6}>
                  {state?.ack && (
                    <Group justify="space-between">
                      <Text size="sm">
                        Signed off {state.ack.acknowledgedAt ? formatTxnTime(state.ack.acknowledgedAt) : ''}
                      </Text>
                      <Badge size="sm" color={state.ack.isVerifiable ? 'green' : 'gray'}>
                        {state.ack.isVerifiable ? 'Confirmed from wallet' : 'Recorded'}
                      </Badge>
                    </Group>
                  )}
                  {state?.payment?.status === 'triggered' && (
                    <Group justify="space-between">
                      <Text size="sm">
                        Worker payout released{' '}
                        {state.payment.amount ? `· ${state.payment.currency || ''} ${state.payment.amount}` : ''}
                      </Text>
                      <Badge size="sm" color={state.payment.isVerifiable ? 'green' : 'gray'}>
                        {state.payment.isVerifiable ? 'Confirmed from wallet' : 'Recorded'}
                      </Badge>
                    </Group>
                  )}
                </Stack>
              </Card>
            )}

            <Card withBorder radius="md">
              <Text fw={600} mb="xs">
                Customer
              </Text>
              <Text size="sm" c="dimmed">
                Name
              </Text>
              <Text size="md" mb="sm">
                {input.clientName || 'N/A'}
              </Text>

              {(input.customerMsisdn || input.clientPhone) && (
                <>
                  <Text size="sm" c="dimmed">
                    Phone
                  </Text>
                  <Group gap="xs" mb="sm">
                    <Text size="md">{String(input.customerMsisdn || input.clientPhone)}</Text>
                    <Anchor size="sm" href={`tel:${String(input.customerMsisdn || input.clientPhone)}`}>
                      Call
                    </Anchor>
                    <Anchor
                      size="sm"
                      href={`https://wa.me/${String(input.customerMsisdn || input.clientPhone).replace(/\D/g, '')}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      WhatsApp
                    </Anchor>
                  </Group>
                </>
              )}

              {input.bookedVia && (
                <>
                  <Text size="sm" c="dimmed">
                    How it came in
                  </Text>
                  <Text size="md" mb="sm">
                    {`Booked by the client ${input.bookedVia === 'whatsapp' ? 'on WhatsApp' : 'in the app'}${input.serviceName ? ` · ${input.serviceName}` : ''}`}
                  </Text>
                </>
              )}

              <Text size="sm" c="dimmed">
                PO No
              </Text>
              <Text size="md" mb="sm">
                {input.poNumber || 'N/A'}
              </Text>

              <Divider my="sm" />
              <JobLinksEditor
                api={operations}
                surface="portal"
                jobId={String(job?.id || '')}
                links={input}
                canEdit={canLinkResources}
                assigneeId={assigneeId || null}
                date={input.scheduledDate}
                names={Object.fromEntries(members.map((m) => [m.userId, m.displayName || m.phone || 'Team member']))}
                onOpenStore={(storeNumber) => void router.push(`/operations?store=${encodeURIComponent(storeNumber)}`)}
                onSaved={() => {
                  notify('Saved on this job.', 'success')
                  onRefresh()
                }}
              />
            </Card>

            {/* The email the job came from is the office's; the worker reads the job's own details. */}
            {emailedJob && jobOffice && (
              <JobEmails
                api={operations}
                surface="portal"
                intakeId={String(input.jobIntakeId || '') || undefined}
                view="original"
                canReply={false}
                fallback={emailFallback}
                notify={notify}
              />
            )}

            <Card withBorder radius="md">
              <Text fw={600} mb="xs">
                The work
              </Text>
              <Text size="sm" c="dimmed">
                Special instructions
              </Text>
              <Text size="md" mb="sm">
                {jobSpecialInstructions(input) || 'N/A'}
              </Text>
              {input.documentSource?.file && (
                <Text size="sm" c="dimmed" mb="sm">
                  {`Read from ${input.documentSource.kind === 'hss_invoice' ? 'the HSS invoice' : 'the purchase order'} ${input.documentSource.file}${input.documentSource.accountNumber ? ` · Account ${input.documentSource.accountNumber}` : ''}`}
                </Text>
              )}
              {input.problemType && (
                <>
                  <Text size="sm" c="dimmed">
                    Problem type
                  </Text>
                  <Text size="md" mb="sm">
                    {input.problemType}
                  </Text>
                </>
              )}
            </Card>
          </Stack>
        </Tabs.Panel>

        <Tabs.Panel value="brief">
          <JobBrief
            input={input}
            surface="portal"
            api={operations}
            jobId={String(job.id)}
            canEdit={jobOffice}
            canRequest={seesWholeJob && !['completed', 'cancelled', 'failed'].includes(String(job?.status || '').toLowerCase())}
            earlier={
              <EarlierVisits api={operations} job={job} surface="portal" onOpenJob={jobOffice ? onOpenRelatedJob : undefined} />
            }
            onChanged={onRefresh}
            onRequestMaterials={() => {
              setTab('details')
              setTimeout(() => document.getElementById('job-related-work')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150)
            }}
          />
        </Tabs.Panel>

        <Tabs.Panel value="photos">
          <Stack gap="md">
            <Text size="xs" c="dimmed">
              Photos are taken live on the worker’s phone, one step at a time: before any work, then after the work is
              finished. Each photo is sealed with its time and location when it is taken. Photos sent with the email
              are shown here too.
            </Text>
            <JobActivityMap
              api={operations}
              site={input.location}
              pins={activityPins({ arrival: state?.checkpoints?.arrival, photos: evidence })}
            />
            <EmailJobFiles
              files={sourceAttachments}
              intakeId={String(input.jobIntakeId || '')}
              api={operations}
              notify={notify}
              show="photos"
            />
            <Grid>
              <Grid.Col span={6}>{renderEvidenceCard(beforePhoto, 'Before work')}</Grid.Col>
              <Grid.Col span={6}>{renderEvidenceCard(afterPhoto, 'After work')}</Grid.Col>
            </Grid>
            {workDuration && (
              <Text size="xs" c="dimmed">
                Time between the before and after photos: {workDuration}
              </Text>
            )}
            {photoEvidence.filter((e: any) => e !== beforePhoto && e !== afterPhoto).length + officePhotos.length > 0 && (
              <Grid>
                {photoEvidence
                  .filter((e: any) => e !== beforePhoto && e !== afterPhoto)
                  .map((ev: any, idx: number) => (
                    <Grid.Col span={6} key={idx}>
                      {renderEvidenceCard(ev, 'Photo')}
                    </Grid.Col>
                  ))}
                {officePhotos.map((photo) => (
                  <Grid.Col span={6} key={photo.key}>
                    {renderEvidenceCard(
                      { photoUri: photo.photoUri, notes: photo.notes, capturedAt: photo.capturedAt },
                      photo.label,
                    )}
                  </Grid.Col>
                ))}
              </Grid>
            )}
            <PoQrCode sources={poSources} surface="portal" notify={notify} />
          </Stack>
        </Tabs.Panel>

        <Tabs.Panel value="receipts">
          <Stack gap="lg">
            {/* SECTION 1: Trusted Supplier VCs */}
            <Card withBorder radius="md">
              <Group justify="space-between" mb="md">
                <Text fw={600}>Digital receipts from suppliers</Text>
                <Badge color="green" variant="light">
                  Checked
                </Badge>
              </Group>

              {vcReceipts.length === 0 ? (
                <Text size="sm" c="dimmed" fs="italic">
                  No digital receipts from suppliers on this job yet.
                </Text>
              ) : (
                <List spacing="sm">
                  {vcReceipts.map((vc: any, idx: number) => (
                    <List.Item
                      key={idx}
                      icon={
                        <ThemeIcon color="green" size={24} radius="xl">
                          <IconCheck size={16} />
                        </ThemeIcon>
                      }
                    >
                      <Group justify="space-between" align="start">
                        <div>
                          <Text size="sm" fw={500}>
                            {vc.supplierName || 'Verified Supplier'}
                          </Text>
                          <Text size="xs" c="dimmed">
                            Supplier reference: {String(vc.issuerDID || '').slice(-8) || '—'}
                          </Text>
                        </div>
                        <Text size="sm" fw={700}>
                          ${vc.amount}
                        </Text>
                      </Group>
                    </List.Item>
                  ))}
                </List>
              )}
            </Card>

            {/* SECTION 2: Manual Receipts */}
            <Card withBorder radius="md">
              <Text fw={600} mb="md">
                Receipt photos
              </Text>
              <Grid>
                {manualReceipts.map((ev: any, idx: number) => (
                  <Grid.Col span={6} key={idx}>
                    {renderEvidenceCard(ev, 'Receipt')}
                  </Grid.Col>
                ))}
                {officeReceipts.map((photo) => (
                  <Grid.Col span={6} key={photo.key}>
                    {renderEvidenceCard(
                      { photoUri: photo.photoUri, notes: photo.notes, capturedAt: photo.capturedAt },
                      photo.label,
                    )}
                  </Grid.Col>
                ))}
              </Grid>
              {manualReceipts.length === 0 && officeReceipts.length === 0 && (
                <Text size="sm" c="dimmed" fs="italic">
                  No receipt photos on this job yet.
                </Text>
              )}
            </Card>
          </Stack>
        </Tabs.Panel>

        <Tabs.Panel value="documents">
          <Card withBorder radius="md" p="md" mb="md">
            <Text fw={600} mb="xs">
              Attachments
            </Text>
            <EmailJobFiles
              files={sourceAttachments}
              intakeId={String(input.jobIntakeId || '')}
              api={operations}
              notify={notify}
              show="documents"
              attendanceFileId={String(state.attendanceReport?.attachmentId || '')}
            />
            <OfficeAddedDocuments files={officeDocuments} surface="portal" notify={notify} />
            {emailDocuments.length === 0 && officeDocuments.length === 0 ? (
              <Text size="sm" c="dimmed" fs="italic">
                No documents on this job yet.
              </Text>
            ) : null}
          </Card>
          <Card withBorder radius="md" p="md">
            <Text fw={600} mb="xs">
              Records issued by this job
            </Text>
            <Text size="xs" c="dimmed" mb="sm">
              Assignment records go to the worker. Organisation records stay in the organisation wallet.
            </Text>
            {canReassign && state.issuedCredentials?.RequisitionVC && !state.issuedCredentials?.JobAssignmentVC && (
              <Button
                size="xs"
                mb="sm"
                variant="light"
                loading={submitting}
                onClick={async () => {
                  setSubmitting(true)
                  try {
                    await axios.post(
                      `${backend}/workflows/runs/${encodeURIComponent(job.id)}/assignment-record/replace`,
                      {},
                      {
                        headers: { Authorization: `Bearer ${getOrgScopedToken()}` },
                      },
                    )
                    onRefresh()
                  } catch (error) {
                    feedback.error(
                      axios.isAxiosError(error)
                        ? error.response?.data?.message || error.message
                        : 'Could not replace the assignment record',
                    )
                  } finally {
                    setSubmitting(false)
                  }
                }}
              >
                Replace legacy assignment record
              </Button>
            )}
            {issuedRecords.length === 0 ? (
              <Text size="sm" c="dimmed" fs="italic">
                No records issued yet. The job card is issued when a worker is assigned.
              </Text>
            ) : (
              <Stack gap={6}>
                {issuedRecords.map((record) => (
                  <Group key={record.type} justify="space-between">
                    <Group gap="xs">
                      <ThemeIcon size="sm" color="green" variant="light" radius="xl">
                        <IconCheck size={12} />
                      </ThemeIcon>
                      <Stack gap={2} style={{ minWidth: 0 }}>
                        <Text size="sm">{record.label}</Text>
                        <Group gap={0}>
                          <JobDocumentKindBadge kind="issued_record" />
                        </Group>
                      </Stack>
                    </Group>
                    <Text size="xs" c="dimmed">
                      {record.recipientStage ? `to: ${record.recipientStage}` : 'issued'}
                    </Text>
                  </Group>
                ))}
              </Stack>
            )}
          </Card>
        </Tabs.Panel>
      </Tabs>

      <Divider my="xl" />

      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>
          Close
        </Button>
      </Group>

      {job?.id && operations && jobOffice && (
        <OutsideInvoiceSheet
          opened={invoiceOpen}
          onClose={() => setInvoiceOpen(false)}
          surface="portal"
          runId={String(job.id)}
          api={operations}
          notify={notify}
          onSaved={onRefresh}
          job={{ input, state }}
        />
      )}
      {job?.id && operations && jobOffice && (
        <InvoiceEmailSheet
          opened={invoiceEmailOpen}
          onClose={() => setInvoiceEmailOpen(false)}
          surface="portal"
          runId={String(job.id)}
          api={operations}
          makeFiles={() =>
            invoiceEmailFiles({ ...auditTrail, files: jobPackFiles(auditTrail) }, auditCsvFor(auditTrail), fetch, loadPackFile)
          }
          notify={notify}
          onSent={onRefresh}
        />
      )}
      {job?.id && operations && seesWholeJob && (
        <StageEditSheet
          opened={editOpen}
          onClose={() => setEditOpen(false)}
          surface="portal"
          runId={String(job.id)}
          stage={editStage}
          api={operations}
          notify={notify}
          onSaved={onRefresh}
        />
      )}
      {job?.id && operations && (
        <StageAttachSheet
          opened={attachOpen}
          onClose={() => setAttachOpen(false)}
          surface="portal"
          runId={String(job.id)}
          pauseReason={pauseReason}
          purpose={ownFiles ? undefined : attachPurpose}
          own={ownFiles}
          lockedStage={attachStage}
          api={operations}
          notify={notify}
          onSaved={onRefresh}
        />
      )}

      {job?.id && (
        <JobPriceModal
          job={{ ...job, input }}
          opened={priceOpen}
          onClose={() => setPriceOpen(false)}
          onSaved={onRefresh}
        />
      )}

      <ViewerFrame
        opened={Boolean(resolveHoldId)}
        onClose={() => setResolveHoldId(null)}
        title="Resolve the safety issue"
        surface="portal"
      >
        <Stack gap="sm">
          <Text size="sm" c="dimmed">
            {SAFETY_HOLD_COPY.resolveHelp}
          </Text>
          <Textarea
            label={SAFETY_HOLD_COPY.resolveNoteLabel}
            placeholder="For example: site electrician isolated the supply at 14:10"
            value={holdResolveNote}
            onChange={(e) => setHoldResolveNote(e.currentTarget.value)}
            autosize
            minRows={3}
          />
          <Button
            fullWidth
            radius="xl"
            color="blue"
            loading={submitting}
            disabled={!holdResolveNote.trim()}
            onClick={async () => {
              if (resolveHoldId) await handleResolveSafetyHold(resolveHoldId)
              setResolveHoldId(null)
            }}
          >
            {SAFETY_HOLD_COPY.resolveButton}
          </Button>
        </Stack>
      </ViewerFrame>

      {proofStage && (
        <StageProofModal
          opened={Boolean(proofStage)}
          onClose={() => {
            setProofStage(null)
            setProofRequest(null)
            setProofError(null)
          }}
          title={proofCopy(proofStage, readActiveOrganization()?.name).title}
          description={proofCopy(proofStage, readActiveOrganization()?.name).description}
          requestUrl={proofRequest?.presentationRequestUrl || null}
          fallbackRequestUrl={proofRequest?.fallbackPresentationRequestUrl || null}
          requestId={proofRequest?.requestId || null}
          onFinished={onRefresh}
          onStartAgain={() => void openProof(proofStage)}
          review={{
            workflowRunId: String(job?.id || ''),
            proofStage,
            orgTenantId: String(readActiveOrganization()?.orgTenantId || ''),
            orgName: String(readActiveOrganization()?.name || ''),
          }}
          creating={proofCreating}
          error={proofError}
        />
      )}
    </Drawer>
  )
}
