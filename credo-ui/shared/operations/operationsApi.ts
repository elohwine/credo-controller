/**
 * Stores and vans, plus the schedule check and incoming jobs, for both apps.
 * Mirrors `src/services/OperationsRegisterService.ts`; the words people read live here once.
 */

import {
  ONBOARDING_PATH,
  sendCardsPath,
  staffCardChangeRule,
  type MemberCardKind,
  type MemberOnboarding,
  type StaffCardChangeRule,
} from '../orgOnboarding'
import { SETUP_PROFILE_PATH } from '../orgProfile'
import type { FailedVisit } from '../../../src/config/failedVisit'
import { countedFrom } from '../../../src/config/productEdition'
import { formatMailTime, mailboxClock } from '../../../src/services/integrations/mailClock'
import type { StageAttachmentInput, StageAttachmentResult } from '../../../src/config/stageAttachment'
import type { ClientBillingInput, JobClientBillingResult } from '../../../src/config/jobClientInvoice'
import type { InvoiceEmailDraft, InvoiceEmailInput, InvoiceEmailRecord } from '../../../src/config/jobInvoiceEmail'
import type {
  FieldImportKind,
  FieldImportOptions,
  FieldImportPreview,
  FieldImportResult,
  ImportedJobDetails,
} from '../../../src/config/fieldDataImport'
import type { ListPage } from '../../../src/config/listPage'
import type { HrImportKind, OldSystemImportPreview, OldSystemImportResult } from '../../../src/config/accountsImport'
import type { CapabilityRoute, ConnectedCapability, ConnectedProvider } from '../../../src/config/connectedCapabilities'

export type JobCategory =
  | 'pending'
  | 'assigned'
  | 'active'
  | 'arrived'
  | 'on_hold'
  | 'failed'
  | 'completed'
  | 'reconciled'
  | 'cancelled'

export interface JobSummary {
  runId: string
  reference: string
  storeNumber?: string
  poNumber?: string
  description: string
  location?: string
  scheduledDate?: string
  /** The booked start time, `HH:MM`. */
  scheduledTime?: string
  /** When the job was closed, if it is finished. */
  completedAt?: string
  category: JobCategory
  /** The step an open job is on, in plain words. */
  step?: string
  callOut: boolean
  assigneeId?: string
  vanId?: string
  vehicle?: string
  createdAt: string
}

export interface BillSummary {
  id: string
  kind: 'quote' | 'invoice'
  reference?: string
  description: string
  amount: number
  currency: string
  status: string
  jobRunId?: string
  createdAt: string
}

export interface PendingIntakeSummary {
  id: string
  reference: string
  description: string
  scheduledDate?: string
  source: 'manual' | 'email' | 'import'
  duplicateOf?: string
  duplicateTarget?: { kind: 'job' | 'intake'; id: string; reference: string }
  createdAt: string
}

export interface StoreSummary {
  storeNumber: string
  contactId?: string
  name: string
  phone?: string
  email?: string
  address?: string
  postcode?: string
  /** The branch that usually covers this store. */
  branch?: string
  openJobs: number
  totalJobs: number
}

/** Branches and problem types already in use, most used first. */
export interface JobChoices {
  branches: string[]
  problemTypes: string[]
}

/** The store, branch, van, site and booked day a job is linked to. An empty value clears the link. */
export interface JobLinksInput {
  storeNumber?: string | null
  branch?: string | null
  vanId?: string | null
  location?: string | null
  /** `YYYY-MM-DD`: puts the job on that day of the bookings calendar. */
  scheduledDate?: string | null
  /** `HH:MM` start time that day. */
  scheduledTime?: string | null
}

/** Correct the words on a job after it was read from an email. Empty clears that one. */
export interface JobDetailsInput {
  storeNumber?: string | null
  poNumber?: string | null
  clientName?: string | null
  clientPhone?: string | null
  location?: string | null
  description?: string | null
  scheduledDate?: string | null
}

/** One line for a store's site: address and postcode. */
export function storeSite(store?: Pick<StoreSummary, 'address' | 'postcode'> | null): string {
  if (!store) return ''
  const address = store.address?.trim() || ''
  const postcode = store.postcode?.trim() || ''
  if (address && postcode && address.toUpperCase().includes(postcode.toUpperCase())) return address
  return [address, postcode].filter(Boolean).join(', ')
}

export interface StoreFile {
  store: StoreSummary
  jobCards: JobSummary[]
  outstanding: JobSummary[]
  callOuts: JobSummary[]
  cancelled: JobSummary[]
  completed: JobSummary[]
  quotes: BillSummary[]
  invoices: BillSummary[]
  waitingToBook: PendingIntakeSummary[]
  attendanceReports?: StoreAttendanceReport[]
}

export interface StoreAttendanceReport {
  runId: string
  reference: string
  storeNumber?: string
  poNumber?: string
  filename?: string
  receivedAt?: string
  waived?: boolean
  reason?: string
}

export type JobSource = 'email' | 'office' | 'booking' | 'import'
export type JobRegisterCategory = JobCategory | 'not_booked'

export interface JobRegisterRow {
  /** `history` is a finished job brought in from a file: shown and counted, never opened or billed. */
  kind: 'job' | 'intake' | 'history'
  id: string
  reference: string
  source: JobSource
  category: JobRegisterCategory
  /** The step an open job is on, in plain words. Missing for a job nobody has yet or one that is finished. */
  step?: string
  storeNumber?: string
  poNumber?: string
  clientName?: string
  description: string
  location?: string
  problemType?: string
  /** `ppm` for planned preventive maintenance. Absent on a reactive job. */
  orderType?: 'ppm'
  scheduledDate?: string
  /** The booked start time, `HH:MM`. */
  scheduledTime?: string
  /** The subject of the email that asked for the job. */
  emailSubject?: string
  branch?: string
  priority?: 'urgent' | 'out_of_hours' | 'normal'
  assigneeId?: string
  vehicle?: string
  callOut: boolean
  amount?: number
  currency?: string
  createdAt: string
  completedAt?: string
  /** When the current worker was put on the job. */
  assignedAt?: string
  /** Office pinned this job to the top of the working list. */
  pinnedAt?: string
  /** Office flagged this job for follow-up. */
  followUpAt?: string
  possibleRepeat?: boolean
  /** The other booking this waiting intake may repeat (same store + PO). */
  duplicateOf?: { kind: 'job' | 'intake'; id: string; reference: string }
  /** Who did the job, as the old system named them (imported jobs only). */
  workerName?: string
  /** What the old system said about an imported job: status, branch, times, notes and checks. */
  details?: ImportedJobDetails
  /** Why an open job is urgent beyond its priority. Missing from older servers. */
  marks?: JobMark[]
  sameStoreWith?: { id: string; reference: string; assigneeId?: string }
  /** Most recent failed visit on this job (open or rebooked), for Earlier visits on a redo. */
  lastFailedVisit?: { reason: string; label: string; note?: string; at: string }
}

export type JobMark = 'out_of_hours' | 'same_store' | 'repeat_visit' | 'waiting_week' | 'not_moving' | 'follow_up'

/** One colour per mark, the same on Home and the Jobs list, on both apps. Drawn filled, unlike the status badge. */
export const JOB_MARKS: Record<JobMark, { label: string; color: string; hint: string }> = {
  out_of_hours: {
    label: 'Out of hours',
    color: 'indigo',
    hint: 'This job is out of hours. Put it first and book someone for it.',
  },
  follow_up: {
    label: 'Follow up',
    color: 'yellow',
    hint: 'The office flagged this job to follow up.',
  },
  not_moving: {
    label: 'Not moving',
    color: 'orange',
    hint: 'A worker has this job but has not started it. Check with them.',
  },
  repeat_visit: {
    label: 'Failed / repeat',
    color: 'red',
    hint: 'The visit failed, needs another visit, or the job number ends in _1, _2 like a job sent again.',
  },
  same_store: {
    label: 'Also at this store',
    color: 'orange',
    hint: 'Someone is already on another job at this store. Ask them to cover this one too.',
  },
  waiting_week: {
    label: 'Waiting a week',
    color: 'violet',
    hint: 'Nobody has been put on this job and it came in more than a week ago.',
  },
}

export const JOB_MARK_ORDER: JobMark[] = ['out_of_hours', 'follow_up', 'not_moving', 'repeat_visit', 'same_store', 'waiting_week']

export interface NamedJob {
  id: string
  kind: JobRegisterRow['kind']
  reference: string
  storeNumber?: string
  storeName?: string
  poNumber?: string
  location?: string
  description: string
  category: JobRegisterCategory
  /** The step an open job is on, in plain words. */
  step?: string
  scheduledDate?: string
  workerName?: string
  receivedAt: string
  marks: JobMark[]
  sameStoreWith?: { id: string; reference: string; workerName?: string }
}

export interface PeriodFigures {
  from: string
  to: string
  cameIn: number
  booked: number
  nobodyOnIt: number
  onSite: number
  done: number
  failed: number
}

export interface JobReport {
  from?: string
  to?: string
  total: number
  counts: Record<JobRegisterCategory, number>
  bySource: Array<{ source: JobSource; label: string; count: number }>
  /** Busiest stores first: most open jobs, then most jobs overall. */
  byStore: Array<{ storeNumber: string; name?: string; open: number; completed: number; total: number; completedPercent?: number; failed?: number }>
  /** Team members, and the people the old system had on imported jobs (`userId` empty, `oldSystem` set). */
  byWorker: Array<{
    userId: string
    name: string
    open: number
    completed: number
    failed: number
    oldSystem?: boolean
    /** Open imported jobs naming this old-system worker but not yet assigned in LDK. */
    toAssign?: number
  }>
  /** Stage figures are missing from older APIs. */
  byBranch?: Array<{
    branch: string
    open: number
    completed: number
    total: number
    unassigned?: number
    assigned?: number
    inProgress?: number
    onHold?: number
    failed?: number
    urgent?: number
  }>
  byProblemType?: Array<{ problemType: string; open: number; total: number }>
  averageDaysToComplete?: number
  /** Step waits, stalled jobs and bills with no job. Missing from servers older than the event record. */
  process?: {
    typicalWaitDays?: number
    stalled: number
    billsWithoutJob: number
  }
  /** Jobs done on the first visit, out of every job that is done or had to be visited again. */
  firstTimeFix?: { fixed: number; returnVisits: number; percent?: number }
  /** Where the work stands today, whatever the date filter (missing from servers older than this screen). */
  today?: {
    date: string
    scheduled: number
    overdue: number
    unassigned: number
    urgent: number
    outOfHours?: number
    receivedLast7Days: number
    completedLast7Days: number
    completedLast30Days: number
    oldestOpenDays?: number
  }
  /** The last eight weeks, oldest first (Monday start). */
  weekly?: Array<{ weekStart: string; received: number; completed: number }>
  /** Today and this week, from jobs here only (never brought-in history). Missing from older servers. */
  periods?: { today: PeriodFigures; week: PeriodFigures }
  marked?: NamedJob[]
  marksById?: Record<string, JobMark[]>
  todayJobs?: NamedJob[]
  workersNow?: Array<{
    userId: string
    name: string
    assigned: number
    onSite: number
    doneToday: number
    doneThisWeek: number
    failed: number
    stores: string[]
  }>
}

/** The same sentences on the website and the phone. Empty when the server has no event record yet. */
export function processReportLines(process?: JobReport['process']): string[] {
  if (!process) return []
  const lines = [
    process.typicalWaitDays === undefined
      ? 'Not enough finished work yet to time the steps.'
      : waitSentence(process.typicalWaitDays),
  ]
  if (process.stalled > 0) {
    lines.push(
      process.stalled === 1
        ? '1 job has a step that has not moved.'
        : `${process.stalled} jobs have a step that has not moved.`,
    )
  }
  if (process.billsWithoutJob > 0) {
    lines.push(
      process.billsWithoutJob === 1
        ? '1 bill is not linked to a job.'
        : `${process.billsWithoutJob} bills are not linked to a job.`,
    )
  }
  return lines
}

function waitSentence(days: number): string {
  if (days < 0.1) return 'A step is typically finished in less than a day.'
  const shown = Number.isInteger(days) ? String(days) : String(days)
  return days === 1
    ? 'A step typically waits 1 day before it is finished.'
    : `A step typically waits ${shown} days before it is finished.`
}

/** "2035 · Brierley Hill", without repeating a number the saved store name already starts with. */
export function storeLabel(storeNumber: string, name?: string): string {
  if (!name) return `Store ${storeNumber}`
  const number = storeNumber.replace(/^0+/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const rest = name.replace(new RegExp(`^0*${number}(?!\\d)\\s*[-–:]?\\s*`, 'i'), '').trim()
  return `${storeNumber} · ${rest || name}`
}

export interface MailMessage {
  id: string
  direction: 'in' | 'out'
  sender?: string
  subject?: string
  bodyText?: string
  receivedAt: string
  webLink?: string
}

export interface RateCard {
  id: string
  name: string
  unit: string
  unitPrice: number
  currency: string
  problemType?: string
  active: boolean
}

export interface JobSheetItem {
  id: string
  label: string
  kind: 'check' | 'measure' | 'text'
  unit?: string
  required?: boolean
}

export type VanStatus = 'active' | 'off_road' | 'retired'

export interface VanRecord {
  id: string
  registration: string
  description?: string
  serviceDay?: string
  motDue?: string
  taxDue?: string
  branch?: string
  mileage?: number
  lastCheckDate?: string
  lastCheckOutcome?: 'ok' | 'defect'
  driverUserId?: string
  driverName?: string
  status: VanStatus
}

export interface EquipmentItem {
  id: string
  name: string
  category?: string
  productCode?: string
  serialNumber?: string
  value?: number
  currency?: string
  holderName?: string
  notes?: string
  createdAt: string
}

export interface VanEvent {
  id: string
  vanId: string
  registration?: string
  kind: 'allocated' | 'service' | 'mot' | 'accident' | 'daily_check'
  userId?: string
  userName?: string
  eventDate: string
  notes?: string
  outcome?: 'ok' | 'defect'
  checklist?: Array<{ item: string; ok: boolean; note?: string }>
  mileage?: number
  photos?: Array<{ id: string; filename: string; mediaType: string; sizeBytes: number }>
}

export interface AttendantSummary {
  userId: string
  name: string
  role: string
  phone?: string
  staffNumber?: string
  skills: string[]
  van?: { id: string; registration: string }
  openJobs: number
}

export interface LeaveSummary {
  requestId: string
  leaveType: string
  startDate?: string
  endDate?: string
  status: string
}

export interface AttendantFile {
  attendant: AttendantSummary
  jobCards: JobSummary[]
  failed: JobSummary[]
  completed: JobSummary[]
  holidays: LeaveSummary[]
  offSick: LeaveSummary[]
  accidents: VanEvent[]
}

export interface VanFile {
  van: VanRecord
  services: VanEvent[]
  mots: VanEvent[]
  accidents: VanEvent[]
  drivers: VanEvent[]
  dailyChecks: VanEvent[]
  jobs: JobSummary[]
}

export interface ScheduleCheck {
  storeNumber?: string
  storeName?: string
  storeOpenJobs: JobSummary[]
  storeWaiting: PendingIntakeSummary[]
  workerSameDay: JobSummary[]
  vanSameDay: JobSummary[]
  vanWarning?: string
}

/** What a purchase order says a job is and needs (`PUT /jobs/{id}/brief`). */
export interface JobBriefMaterial {
  text: string
  quantity?: string
}

export interface JobBriefSaved {
  requiredMaterials: JobBriefMaterial[]
  materialsProvided: { at: string; by?: string } | null
}

/** One person in "who is close and free" for a site (`GET /assignment-suggestions`). */
export interface AssignmentSuggestion {
  userId: string
  name: string
  role: string
  status: 'free' | 'busy' | 'away'
  basis: 'clock-in' | 'job that day' | 'unknown'
  /** Today only: whether they have clocked in, and whether that shared a location. */
  clockedIn?: boolean
  distanceKm?: number
  reasons: string[]
  skills: string[]
  skillMatch?: boolean
  openJobsThatDay: number
  /** Already has an open field job at this store on the booked day. */
  alreadyAtStore?: boolean
}

export interface AssignmentSuggestions {
  date: string
  site?: { address: string; found: boolean; approximate?: boolean }
  suggestions: AssignmentSuggestion[]
}

export interface IntakeAttachment {
  id: string
  filename: string
  mediaType: string
  sizeBytes: number
}

export interface IntakeItem {
  id: string
  status: 'pending' | 'assigning' | 'assigned'
  payload: {
    reference: string
    storeNumber?: string
    poNumber?: string
    problemType?: string
    description: string
    clientName?: string
    clientPhone?: string
    location?: string
    scheduledDate?: string
    amount: number
    currency: string
    vanId?: string
    vehicleReference?: string
    callOut?: boolean
    sourceType?: 'manual' | 'email' | 'import'
    sourceSender?: string
    sourceSubject?: string
    importedWorkerName?: string
    importedDetails?: { oldStatus?: string; priority?: string }
  }
  assignedTo?: string
  workflowRunId?: string
  /** Raw id of the other booking (confirm-repeat gate). */
  duplicateOf?: string
  /** Resolved other booking for Open job / compare. */
  duplicateTarget?: { kind: 'job' | 'intake'; id: string; reference: string }
  createdAt: string
  attachments: IntakeAttachment[]
}

export interface MailStatus {
  connected: boolean
  /** Settings still to be filled in on the server, by name. */
  missing?: string[]
  mailbox?: string
  /** The mailbox has signed in once, so the server can read it as itself. */
  signedIn?: boolean
  lastReadAt?: string
  lastError?: string
  imported?: number
  repeats?: number
}

export type AttentionKind =
  | 'failed'
  | 'overdue'
  | 'unassigned'
  | 'stalled'
  | 'waiting'
  | 'response_at_risk'
  | 'response_breached'

/** A job that is stopped, late, has nobody on it, is not moving, or was never booked. Mirrors `JobAttentionService`. */
export interface AttentionItem {
  kind: AttentionKind
  runId?: string
  intakeId?: string
  reference: string
  label: string
  storeNumber?: string
  assigneeId?: string
  since: string
  days: number
  headline: string
  detail: string
  elapsedMinutes?: number
  targetMinutes?: number
}

export const ATTENTION_WORDS: Record<AttentionKind, { label: string; color: string }> = {
  failed: { label: 'Stopped', color: 'red' },
  overdue: { label: 'Late', color: 'orange' },
  unassigned: { label: 'Nobody on it', color: 'yellow' },
  stalled: { label: 'Not moving', color: 'orange' },
  waiting: { label: 'Not booked', color: 'blue' },
  response_at_risk: { label: 'Response at risk', color: 'orange' },
  response_breached: { label: 'Response late', color: 'red' },
}

export type ResponsePriority = 'urgent' | 'out_of_hours' | 'normal'
export type JobResponseTargets = Record<ResponsePriority, number | null>

export type JobRecordState = 'accepted' | 'waiting' | 'declined'

/** Where a job's assignment card and completion card are in the worker's inbox. */
export interface JobRecordStates {
  runId: string
  assignment?: { state: JobRecordState; at?: string }
  completion?: { state: JobRecordState; at?: string }
}

export interface TodayMapJob {
  runId: string
  reference: string
  description: string
  storeNumber?: string
  location: string
  priority?: ResponsePriority
  latitude?: number
  longitude?: number
  /** Placed at the centre of the postcode district because the exact address was not found. */
  approximate?: boolean
  scheduledDate?: string
  category?: string
}

export interface ActivityPlace {
  latitude: number
  longitude: number
  name?: string
  approximate?: boolean
}

/** How far a phone is from a written site, from the map. `found` is false when the address cannot be placed. */
export interface SiteCheckResult {
  found: boolean
  address: string
  reason?: string
  distanceMeters?: number
  allowedMeters?: number
  atSite?: boolean
  approximate?: boolean
}

export interface ActivityMapPlaces {
  places: ActivityPlace[]
  site?: ActivityPlace
}

export interface TodayJobsMap {
  date: string
  scope?: 'today' | 'open'
  jobs: TodayMapJob[]
  pendingLocations: number
  notFoundLocations: number
  /** Set when the map services stopped answering part-way; the rest can be tried again shortly. */
  notice?: string
}

/** One person on the team, as `GET /api/organizations/{org}/members` returns them. */
export interface TeamMember {
  userId: string
  role: string
  status: string
  createdAt?: string
  displayName?: string
  phone?: string
  invitePending?: boolean
  /** How the latest invite send went, while they still have to open it. Owners and admins only. */
  inviteDelivery?: InviteDeliveryStatus
}

export interface InviteDeliveryStatus {
  channel: 'email' | 'whatsapp' | 'sms' | 'link'
  status: 'sending' | 'sent' | 'delivered' | 'failed' | 'not_sent' | 'expired'
  reason?: string
  to?: string
  at?: string
  expiresAt: string
}

export interface EmployeeQualification {
  name: string
  expiresAt?: string
  issuer?: string
}

/** A payroll employee. Everyone on the team has one; this is the single record for a person. */
export interface EmployeeRecord {
  id: string
  firstName: string
  lastName: string
  email?: string | null
  phone?: string | null
  did?: string | null
  baseSalary: number
  currency: string
  nssaNumber?: string | null
  tin?: string | null
  staffNumber?: string
  skills?: string[]
  qualifications?: EmployeeQualification[]
  userId?: string
  /** Role their invite starts on, set by an import (office users: manager). */
  intendedRole?: string
  startDate?: string
  jobTitle?: string
  department?: string
  employmentType?: EmploymentType | ''
  lineManagerId?: string
  emergencyContactName?: string
  emergencyContactPhone?: string
  contractedHours?: number | null
  status: string
}

export type EmploymentType = 'full_time' | 'part_time' | 'zero_hours' | 'fixed_term' | 'contractor'

/** The words for each employment type, the same on both apps. */
export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  full_time: 'Full time',
  part_time: 'Part time',
  zero_hours: 'Zero hours',
  fixed_term: 'Fixed term',
  contractor: 'Contractor',
}

export interface EmployeeHistoryEntry {
  field: string
  oldValue?: string
  newValue?: string
  changedBy?: string
  changedAt: string
}

export interface LeavePolicy {
  /** 1 = January. */
  yearStartMonth: number
  annualDays: number
  includesBankHolidays: boolean
  fullTimeHours: number
  carryOverDays: number
}

export interface LeaveBalance {
  employeeId: string
  yearStart: string
  yearEnd: string
  entitled: number
  bankHolidayDays: number
  carried: number
  booked: number
  remaining: number
  overridden: boolean
  bookings: Array<{ requestId: string; leaveType: string; startDate: string; endDate: string; days: number }>
  holidays: Array<{ date: string; name: string }>
}

export type AbsenceType = 'sickness' | 'other'
export type AbsenceEvidence = 'self_certified' | 'fit_note' | 'none'
export const ABSENCE_TYPE_LABELS: Record<AbsenceType, string> = { sickness: 'Sickness', other: 'Other absence' }
export const ABSENCE_EVIDENCE_LABELS: Record<AbsenceEvidence, string> = {
  self_certified: 'Self-certified',
  fit_note: 'Fit note from a doctor',
  none: 'None yet',
}

export interface AbsenceInput {
  id?: string
  absenceType?: AbsenceType
  startDate: string
  endDate?: string
  evidence?: AbsenceEvidence
  reason?: string
  returnToWorkNote?: string
}

export interface AbsenceRecord extends AbsenceInput {
  id: string
  employeeId: string
  absenceType: AbsenceType
  endDate: string
  days: number
  evidence: AbsenceEvidence
  createdAt: string
}

export type StaffDocumentType = 'contract' | 'policy' | 'certificate' | 'other'
export const STAFF_DOCUMENT_TYPE_LABELS: Record<StaffDocumentType, string> = {
  contract: 'Contract',
  policy: 'Policy',
  certificate: 'Certificate',
  other: 'Other',
}

export interface StaffDocumentInput {
  title: string
  docType?: StaffDocumentType
  employeeId?: string
  requiresSignature?: boolean
  filename: string
  mediaType: string
  contentBase64: string
}

export interface StaffDocument {
  id: string
  title: string
  docType: StaffDocumentType
  employeeId?: string
  forWho: string
  requiresSignature: boolean
  filename: string
  mediaType: string
  sizeBytes: number
  createdAt: string
  withdrawnAt?: string
  signedAt?: string
  signedName?: string
  signedCount?: number
  neededCount?: number
  orgTenantId?: string
  orgName?: string
}

export interface AttendanceEntry {
  id: string
  employeeId: string
  clockInAt: string
  clockOutAt?: string
  breakMinutes: number
  minutes: number
  source: 'phone' | 'job_arrival' | 'manager'
  jobRunId?: string
  note?: string
  /** The phone shared where it was at clock-in. */
  located?: boolean
}

export interface TimesheetWeek {
  employeeId: string
  weekStart: string
  weekEnd: string
  entries: AttendanceEntry[]
  days: Array<{ date: string; minutes: number }>
  minutes: number
  overtimeMinutes: number
  contractedMinutes: number
  timesheet?: { status: 'submitted' | 'approved' | 'rejected'; requestId?: string }
}

export interface ClockStatus {
  employeeId: string
  open?: AttendanceEntry
  todayMinutes: number
  week: TimesheetWeek
}

/** "7h 30m" for a number of minutes. */
export function hoursWord(minutes: number): string {
  const total = Math.max(0, Math.round(minutes))
  const h = Math.floor(total / 60)
  const m = total % 60
  return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`
}

export const TIMESHEET_STATUS_WORDS: Record<'submitted' | 'approved' | 'rejected', { label: string; color: string }> = {
  submitted: { label: 'Sent · waiting', color: 'blue' },
  approved: { label: 'Approved', color: 'success' },
  rejected: { label: 'Declined · send again', color: 'danger' },
}

export interface StaffDocumentSignature {
  employeeId: string
  name: string
  signedName?: string
  signedAt?: string
  imageDataUrl?: string
}

export type JobAuditKind = 'email' | 'created' | 'edit' | 'note' | 'step' | 'evidence' | 'money' | 'books' | 'notice'

/** One line in a job's history. Words come from the server so both apps read the same. */
export interface JobAuditEntry {
  id: string
  at: string
  kind: JobAuditKind
  title: string
  detail?: string
  by?: string
}

export class OperationsApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message)
  }
}

export function operationsApi(backend: string, token: string | null | undefined) {
  const call = async <T>(path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string>; text?: boolean }): Promise<T> => {
    if (!token) throw new OperationsApiError('Sign in to the organisation first.', 401)
    const response = await fetch(`${backend.replace(/\/$/, '')}${path}`, {
      method: init?.method || 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers || {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    })
    if (init?.text && response.ok) return (await response.text()) as T
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new OperationsApiError(
        String(data?.message || data?.error || 'Something went wrong. Try again.'),
        response.status,
      )
    }
    return data as T
  }
  const base = '/api/platform/operations'
  const orgBase = (org: string) => `/api/organizations/${encodeURIComponent(org)}`
  const query = (params: Record<string, string | undefined>) => {
    const search = new URLSearchParams()
    Object.entries(params).forEach(([key, value]) => value && search.set(key, value))
    const text = search.toString()
    return text ? `?${text}` : ''
  }
  return {
    stores: () => call<{ items: StoreSummary[] }>(`${base}/stores`).then((data) => data.items),
    jobChoices: () => call<JobChoices>(`${base}/job-choices`),
    linkJob: (jobId: string, links: JobLinksInput) =>
      call<JobSummary | PendingIntakeSummary>(`${base}/jobs/${encodeURIComponent(jobId)}/links`, {
        method: 'PUT',
        body: links,
      }),
    /** Correct the customer, PO, address or special instructions. Empty clears that one. */
    saveJobDetails: (jobId: string, details: JobDetailsInput) =>
      call<{ saved: boolean }>(`${base}/jobs/${encodeURIComponent(jobId)}/details`, {
        method: 'PUT',
        body: details,
      }),
    /** Correct a step that is not a photo step. The reason is required. */
    editJobStep: (jobId: string, stage: string, body: { change: string; reason: string }) =>
      call<{ saved: boolean }>(
        `${base}/jobs/${encodeURIComponent(jobId)}/steps/${encodeURIComponent(stage)}/edit`,
        { method: 'POST', body },
      ),
    /** What happened to the job, newest first. A worker does not receive the email trail. */
    jobHistory: (jobId: string) =>
      call<{ entries: JobAuditEntry[] }>(`${base}/jobs/${encodeURIComponent(jobId)}/history`).then((data) => data.entries || []),
    /** What the signed-in person did on field jobs, newest first, in the job history's words. */
    myRecentWork: (limit = 8, orgTenantId?: string) =>
      call<{ items: Array<JobAuditEntry & { jobId: string; job?: string }> }>(
        `${base}/my-recent-work${query({ limit: String(limit), orgTenantId })}`,
      ).then((data) => data.items || []),
    /** A note on the job. It comes back in the history, with who wrote it. */
    addJobNote: (jobId: string, text: string) =>
      call<{ saved: boolean }>(`${base}/jobs/${encodeURIComponent(jobId)}/notes`, { method: 'POST', body: { text } }),
    storeFile: (storeNumber: string) => call<StoreFile>(`${base}/stores/${encodeURIComponent(storeNumber)}`),
    saveStore: (input: { contactId?: string; name: string; phone?: string; email?: string; storeNumber: string }) =>
      input.contactId
        ? call(`/api/contacts/${encodeURIComponent(input.contactId)}`, {
            method: 'PATCH',
            body: {
              name: input.name,
              phone: input.phone || undefined,
              email: input.email || undefined,
              storeNumber: input.storeNumber,
            },
          })
        : call('/api/contacts', {
            method: 'POST',
            body: {
              name: input.name,
              phone: input.phone || undefined,
              email: input.email || undefined,
              storeNumber: input.storeNumber,
              contactScope: 'external',
            },
          }),
    attendants: () => call<{ items: AttendantSummary[] }>(`${base}/attendants`).then((data) => data.items),
    attendantFile: (userId: string) => call<AttendantFile>(`${base}/attendants/${encodeURIComponent(userId)}`),
    saveAttendant: (userId: string, input: { staffNumber: string; skills: string[] }) =>
      call<AttendantSummary>(`${base}/attendants/${encodeURIComponent(userId)}`, { method: 'PUT', body: input }),
    vans: () => call<{ items: VanRecord[] }>(`${base}/vans`).then((data) => data.items),
    vanFile: (vanId: string) => call<VanFile>(`${base}/vans/${encodeURIComponent(vanId)}`),
    saveVan: (input: Partial<VanRecord> & { registration?: string }) =>
      input.id
        ? call<VanRecord>(`${base}/vans/${encodeURIComponent(input.id)}`, {
            method: 'PUT',
            body: {
              registration: input.registration,
              description: input.description ?? '',
              serviceDay: input.serviceDay ?? '',
              motDue: input.motDue ?? '',
              taxDue: input.taxDue ?? '',
              branch: input.branch ?? '',
              mileage: input.mileage ?? null,
              driverUserId: input.driverUserId ?? null,
              status: input.status,
            },
          })
        : call<VanRecord>(`${base}/vans`, {
            method: 'POST',
            body: {
              registration: input.registration,
              description: input.description || undefined,
              serviceDay: input.serviceDay || undefined,
              motDue: input.motDue || undefined,
              taxDue: input.taxDue || undefined,
              branch: input.branch || undefined,
              mileage: input.mileage ?? undefined,
              driverUserId: input.driverUserId || undefined,
            },
          }),
    addVanEvent: (
      vanId: string,
      input: {
        kind: 'service' | 'mot' | 'accident'
        eventDate?: string
        userId?: string
        notes?: string
        nextDue?: string
      },
    ) => call<VanEvent>(`${base}/vans/${encodeURIComponent(vanId)}/events`, { method: 'POST', body: input }),
    scheduleCheck: (params: {
      storeNumber?: string
      date?: string
      assigneeId?: string
      vanId?: string
      excludeRunId?: string
      excludeIntakeId?: string
    }) => call<ScheduleCheck>(`${base}/schedule-check${query(params)}`),
    saveJobBrief: (jobId: string, body: { requiredMaterials?: JobBriefMaterial[]; materialsProvided?: boolean }) =>
      call<JobBriefSaved>(`${base}/jobs/${encodeURIComponent(jobId)}/brief`, { method: 'PUT', body }),
    assignmentSuggestions: (params: {
      storeNumber?: string
      location?: string
      date?: string
      excludeRunId?: string
      need?: string
    }) => call<AssignmentSuggestions>(`${base}/assignment-suggestions${query(params)}`),
    /** Whether each job's assignment card and completion card were accepted. */
    jobRecordStates: (runIds: string[], orgTenantId?: string) =>
      call<{ states: JobRecordStates[] }>(`${base}/jobs/record-states${query({ runIds: runIds.join(','), orgTenantId })}`).then(
        (data) => data.states,
      ),
    attention: (orgTenantId?: string) =>
      call<{ items: AttentionItem[] }>(`${base}/attention${query({ orgTenantId })}`).then((data) => data.items),
    responseTargets: () =>
      call<{ targets: JobResponseTargets }>(`${base}/response-targets`).then((data) => data.targets),
    saveResponseTargets: (targets: JobResponseTargets) =>
      call<{ targets: JobResponseTargets }>(`${base}/response-targets`, { method: 'PUT', body: { targets } }).then(
        (data) => data.targets,
      ),
    todayJobsMap: (scope: 'today' | 'open' = 'today') => call<TodayJobsMap>(`${base}/map/today${query({ scope })}`),
    geocodeTodayJobs: (limit = 10, scope: 'today' | 'open' = 'today') =>
      call<TodayJobsMap>(`${base}/map/today/geocode`, { method: 'POST', body: { confirmed: true, limit, scope } }),
    activityPlaces: (input: { points: Array<{ latitude: number; longitude: number }>; address?: string }) =>
      call<ActivityMapPlaces>(`${base}/map/places`, { method: 'POST', body: { confirmed: true, ...input } }),
    siteCheck: (input: { address: string; latitude: number; longitude: number; accuracy?: number }) =>
      call<SiteCheckResult>(`${base}/map/site-check`, { method: 'POST', body: input }),
    intakes: () => call<{ items: IntakeItem[] }>('/api/platform/job-intake').then((data) => data.items),
    assignIntake: (
      intakeId: string,
      input: { assigneeId: string; receiverId?: string; vanId?: string; amount?: number; confirmRepeat?: boolean },
    ) =>
      call<{ runId?: string; status: string }>(`/api/platform/job-intake/${encodeURIComponent(intakeId)}/assign`, {
        method: 'POST',
        body: input,
      }),
    intakeAttachment: (intakeId: string, attachmentId: string) =>
      call<{ filename: string; mediaType: string; dataBase64: string }>(
        `/api/platform/job-intake/${encodeURIComponent(intakeId)}/attachments/${encodeURIComponent(attachmentId)}`,
      ),
    requestFile: (requestId: string, fileId: string) =>
      call<{ filename: string; mediaType: string; dataBase64: string }>(
        `/api/platform/requests/${encodeURIComponent(requestId)}/files/${encodeURIComponent(fileId)}`,
      ),
    // ── People: the payroll employee is the one record; app access hangs off it ──
    employees: () => call<EmployeeRecord[]>('/api/payroll/employees'),
    saveEmployee: (input: Partial<EmployeeRecord> & { firstName: string; lastName: string; baseSalary: number }) =>
      // Only the fields the API takes, and no empty ones: a null is not a valid text.
      call<EmployeeRecord>('/api/payroll/employees', {
        method: 'POST',
        body: Object.fromEntries(
          (
            [
              'id',
              'status',
              'firstName',
              'lastName',
              'email',
              'phone',
              'baseSalary',
              'currency',
              'nssaNumber',
              'tin',
              'did',
              'staffNumber',
              'skills',
              'qualifications',
              'userId',
              'startDate',
              'jobTitle',
              'department',
              'employmentType',
              'lineManagerId',
              'emergencyContactName',
              'emergencyContactPhone',
              'contractedHours',
            ] as const
          )
            .map((key) => [key, input[key]])
            // Contracted hours sent as null clears them; every other null is left out.
            .filter(([key, value]) => value !== undefined && (value !== null || key === 'contractedHours')),
        ),
      }),
    employeeHistory: (employeeId: string) =>
      call<{ history: EmployeeHistoryEntry[] }>(`/api/payroll/employees/${encodeURIComponent(employeeId)}/history`).then(
        (data) => data.history,
      ),
    previewHrImport: (kind: HrImportKind, content: string) =>
      call<OldSystemImportPreview<HrImportKind>>('/api/hr/imports/preview', { method: 'POST', body: { kind, content } }),
    runHrImport: (kind: HrImportKind, content: string) =>
      call<OldSystemImportResult<HrImportKind>>('/api/hr/imports', { method: 'POST', body: { kind, content } }),
    /** Who keeps each money job (same list as Books). The job's billing sheet reads the customer-invoice holder from it. */
    moneyConnected: () => call<{ routes: CapabilityRoute[] }>('/api/finance/ledger/connected').then((data) => data.routes),
    /** Who keeps each people job, and the live SenseHR link. The status never includes the API key. */
    hrConnected: () => call<{ routes: CapabilityRoute[] }>('/api/hr/connected').then((data) => data.routes),
    setHrConnected: (capability: ConnectedCapability, provider: ConnectedProvider) =>
      call<CapabilityRoute>(`/api/hr/connected/${encodeURIComponent(capability)}`, { method: 'PUT', body: { provider } }),
    senseStatus: () =>
      call<{ provider: 'sensehr'; status: string | null; employees: boolean; absences: boolean }>('/api/connections/sensehr'),
    connectSense: (input: { apiKey: string; employeesUrl: string; absencesUrl: string }) =>
      call<{ provider: 'sensehr'; status: string | null; employees: boolean; absences: boolean }>('/api/connections/sensehr', {
        method: 'POST',
        body: input,
      }),
    disconnectSense: () => call<{ disconnected: true }>('/api/connections/sensehr', { method: 'DELETE' }),
    previewSense: (kind: HrImportKind) =>
      call<OldSystemImportPreview<HrImportKind>>('/api/connections/sensehr/import', { method: 'POST', body: { kind, preview: true } }),
    runSense: (kind: HrImportKind) =>
      call<OldSystemImportResult<HrImportKind>>('/api/connections/sensehr/import', { method: 'POST', body: { kind } }),
    leavePolicy: () => call<LeavePolicy>('/api/hr/leave/policy'),
    saveLeavePolicy: (policy: Partial<LeavePolicy>) => call<LeavePolicy>('/api/hr/leave/policy', { method: 'PUT', body: policy }),
    leaveBalance: (employeeId: string) => call<LeaveBalance>(`/api/hr/leave/balances/${encodeURIComponent(employeeId)}`),
    setLeaveAllowance: (employeeId: string, input: { entitledDays?: number | null; carriedDays?: number; note?: string }) =>
      call<LeaveBalance>(`/api/hr/leave/balances/${encodeURIComponent(employeeId)}`, { method: 'PUT', body: input }),
    absences: (employeeId: string) =>
      call<{ absences: AbsenceRecord[] }>(`/api/hr/absences/${encodeURIComponent(employeeId)}`).then((data) => data.absences),
    saveAbsence: (employeeId: string, input: AbsenceInput) =>
      call<AbsenceRecord>(`/api/hr/absences/${encodeURIComponent(employeeId)}`, { method: 'POST', body: input }),
    deleteAbsence: (employeeId: string, absenceId: string) =>
      call<{ removed: true }>(`/api/hr/absences/${encodeURIComponent(employeeId)}/${encodeURIComponent(absenceId)}`, { method: 'DELETE' }),
    staffDocuments: (employeeId?: string) =>
      call<{ documents: StaffDocument[] }>(`/api/hr/documents${query({ employeeId })}`).then((data) => data.documents),
    uploadStaffDocument: (input: StaffDocumentInput) => call<StaffDocument>('/api/hr/documents', { method: 'POST', body: input }),
    staffDocumentFile: (documentId: string) =>
      call<{ filename: string; mediaType: string; dataBase64: string }>(`/api/hr/documents/${encodeURIComponent(documentId)}/file`),
    staffDocumentSignatures: (documentId: string) =>
      call<{ signatures: StaffDocumentSignature[] }>(`/api/hr/documents/${encodeURIComponent(documentId)}/signatures`).then(
        (data) => data.signatures,
      ),
    withdrawStaffDocument: (documentId: string) =>
      call<StaffDocument>(`/api/hr/documents/${encodeURIComponent(documentId)}/withdraw`, { method: 'PUT' }),
    myDocuments: (orgTenantId?: string) =>
      call<{ documents: StaffDocument[] }>(`/api/hr/my-documents${query({ orgTenantId })}`).then((data) => data.documents),
    myDocumentFile: (documentId: string, orgTenantId?: string) =>
      call<{ filename: string; mediaType: string; dataBase64: string }>(
        `/api/hr/my-documents/${encodeURIComponent(documentId)}/file${query({ orgTenantId })}`,
      ),
    signMyDocument: (documentId: string, input: { signerName: string; imageDataUrl: string }, orgTenantId?: string) =>
      call<StaffDocument>(`/api/hr/my-documents/${encodeURIComponent(documentId)}/sign${query({ orgTenantId })}`, {
        method: 'POST',
        body: input,
      }),
    /** Organisations the signed-in person works for, with what they may send each one. */
    memberOrgs: () =>
      call<{ memberships?: Array<{ orgTenantId: string; orgName: string; role?: string; kinds: string[] }> }>('/api/platform/requests/options').then(
        (data) => data.memberships || [],
      ),
    myClock: (orgTenantId?: string) => call<ClockStatus>(`/api/hr/time/me${query({ orgTenantId })}`),
    clockIn: (input: { lat?: number; lng?: number }, orgTenantId?: string) =>
      call<AttendanceEntry>(`/api/hr/time/clock-in${query({ orgTenantId })}`, { method: 'POST', body: input }),
    clockOut: (input: { lat?: number; lng?: number; breakMinutes?: number }, orgTenantId?: string) =>
      call<AttendanceEntry>(`/api/hr/time/clock-out${query({ orgTenantId })}`, { method: 'POST', body: input }),
    sendTimesheet: (weekStart: string, orgTenantId?: string) =>
      call<TimesheetWeek>(`/api/hr/time/timesheet${query({ orgTenantId })}`, {
        method: 'POST',
        body: { weekStart },
        headers: { 'x-idempotency-key': `timesheet:${orgTenantId || 'org'}:${weekStart}` },
      }),
    personWeek: (employeeId: string, weekStart: string) =>
      call<TimesheetWeek>(`/api/hr/time/weeks/${encodeURIComponent(employeeId)}${query({ weekStart })}`),
    saveTimeEntry: (employeeId: string, input: { id?: string; clockInAt: string; clockOutAt?: string; breakMinutes?: number; note?: string }) =>
      call<AttendanceEntry>(`/api/hr/time/entries/${encodeURIComponent(employeeId)}`, { method: 'PUT', body: input }),
    payrollInputsCsv: (from: string, to: string) =>
      call<string>(`/api/hr/time/payroll-inputs${query({ from, to, format: 'csv' })}`, { text: true }),
    members: (org: string) => call<TeamMember[]>(`${orgBase(org)}/members`),
    memberOnboarding: (org: string) => call<MemberOnboarding[]>(`${orgBase(org)}${ONBOARDING_PATH}`),
    teamRoles: (org: string) => call<Array<{ name?: string; membershipRole?: string }>>(`${orgBase(org)}/roles`),
    inviteMember: (
      org: string,
      input: {
        phone?: string
        name: string
        role: string
        email?: string
        whatsappConsent: boolean
      },
    ) =>
      call<{ targetUserId: string; message?: string; invite?: { channel?: string; link?: string } }>(
        `${orgBase(org)}/members/invite`,
        { method: 'POST', body: input },
      ),
    resendInvite: (
      org: string,
      userId: string,
      input: { email?: string; whatsappConsent?: boolean; channel?: 'email' | 'whatsapp' } = {},
    ) =>
      call<{ message?: string; channel?: string; link?: string }>(
        `${orgBase(org)}/members/${encodeURIComponent(userId)}/resend-invite`,
        { method: 'POST', body: input },
      ).then(({ message, channel, link }) => ({ message, invite: { channel, link } })),
    changeRole: (org: string, userId: string, role: string) =>
      call(`${orgBase(org)}/members/${encodeURIComponent(userId)}`, { method: 'PATCH', body: { role } }),
    removeMember: (org: string, userId: string) =>
      call(`${orgBase(org)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
    sendCards: (org: string, userId: string, kind: MemberCardKind | 'all') =>
      call<{ sent?: string[]; skipped?: Array<{ reason: string }>; member?: MemberOnboarding }>(
        `${orgBase(org)}${sendCardsPath(userId)}`,
        { method: 'POST', body: { kind } },
      ),
    staffCardChange: (org: string) =>
      call<{ staffCardChange?: string }>(`${orgBase(org)}${SETUP_PROFILE_PATH}`).then((data) =>
        staffCardChangeRule(data?.staffCardChange),
      ),
    saveStaffCardChange: (org: string, rule: StaffCardChangeRule) =>
      call(`${orgBase(org)}${SETUP_PROFILE_PATH}`, { method: 'PUT', body: { staffCardChange: rule } }),
    reportFailedVisit: (runId: string, input: { reason: string; note?: string }) =>
      call<{ visit: FailedVisit; created: boolean }>(`/workflows/runs/${encodeURIComponent(runId)}/failed-visit`, {
        method: 'POST',
        body: { reason: input.reason, ...(input.note ? { note: input.note } : {}) },
      }),
    rebookFailedVisit: (
      runId: string,
      visitId: string,
      input: { scheduledDate: string; assigneeUserId?: string; vanId?: string; note?: string },
    ) =>
      call<{ visit: FailedVisit; scheduledDate: string }>(
        `/workflows/runs/${encodeURIComponent(runId)}/failed-visits/${encodeURIComponent(visitId)}/rebook`,
        {
          method: 'POST',
          body: Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined && value !== '')),
        },
      ),
    /** One page of the Jobs list and how many matched; without `limit`, every match. */
    jobs: (filter: Record<string, string | undefined> = {}) =>
      call<ListPage<JobRegisterRow>>(`${base}/jobs${query(filter)}`),
    jobReport: (filter: Record<string, string | undefined> = {}) => call<JobReport>(`${base}/reports${query(filter)}`),
    exportJobs: async (filter: Record<string, string | undefined> = {}) => {
      if (!token) throw new OperationsApiError('Sign in to the organisation first.', 401)
      const response = await fetch(`${backend.replace(/\/$/, '')}${base}/jobs/export${query(filter)}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const raw = await response.text()
      const text = raw.trim().startsWith('"') ? String(JSON.parse(raw)) : raw
      if (!response.ok) {
        let message = 'The job list could not be exported.'
        try {
          message = String(JSON.parse(text)?.message || JSON.parse(text)?.error || message)
        } catch {
          /* the body is not JSON */
        }
        throw new OperationsApiError(message, response.status)
      }
      return text.charCodeAt(0) === 0xfeff || text.startsWith('Job,') ? text : text
    },
    intakeThread: (intakeId: string) =>
      call<{ messages: MailMessage[] }>(`/api/platform/job-intake/${encodeURIComponent(intakeId)}/thread`).then(
        (data) => data.messages,
      ),
    /** Answer the latest email on the job from the jobs mailbox, in the same conversation. */
    replyToIntakeThread: (intakeId: string, body: { text: string; replyAll?: boolean }) =>
      call<{ message: MailMessage }>(`/api/platform/job-intake/${encodeURIComponent(intakeId)}/thread/reply`, {
        method: 'POST',
        body,
      }).then((data) => data.message),
    jobSheet: (runId: string) =>
      call<{
        sheet: { problemType?: string; items: JobSheetItem[]; general: boolean }
        saved: {
          answers: Record<string, { ok?: boolean; value?: string }>
          materials: Array<{ name: string; quantity: number; unit?: string }>
        } | null
      }>(`/workflows/runs/${encodeURIComponent(runId)}/job-sheet`),
    saveJobSheet: (
      runId: string,
      body: {
        answers: Record<string, { ok?: boolean; value?: string }>
        materials: Array<{ name: string; quantity: number; unit?: string }>
      },
    ) => call(`/workflows/runs/${encodeURIComponent(runId)}/job-sheet`, { method: 'POST', body }),
    saveStoreSignature: (runId: string, body: { signerName: string; signerRole?: string; imageDataUrl: string }) =>
      call(`/workflows/runs/${encodeURIComponent(runId)}/store-signature`, { method: 'POST', body }),
    /** A photo, PO or receipt added to one step for someone who could not add it. */
    attachToStage: (runId: string, body: StageAttachmentInput) =>
      call<StageAttachmentResult>(`/workflows/runs/${encodeURIComponent(runId)}/attachments`, { method: 'POST', body }),
    /**
     * The job's client billing: the client, the amount and the invoice made outside (provider, external ref, optional
     * PDF). Lists the invoice under Money in when the job has an amount. Does not send a bill and does not move the job.
     */
    recordClientInvoice: (runId: string, body: ClientBillingInput) =>
      call<JobClientBillingResult>(`/workflows/runs/${encodeURIComponent(runId)}/client-invoice`, {
        method: 'POST',
        body,
      }),
    /** Archive or restore one or more jobs to keep the working board tidy. Never deletes records. */
    archiveJobs: (runIds: string[], archived: boolean) =>
      call<{ updated: number; archived: boolean; runIds: string[] }>(`/workflows/runs/archive`, {
        method: 'POST',
        body: { runIds, archived },
      }),
    /** Pin or flag a job on the working board. Office only. */
    setBoardFlags: (runId: string, body: { pinned?: boolean; followUp?: boolean }) =>
      call<{ runId: string; pinnedAt?: string; followUpAt?: string }>(
        `/workflows/runs/${encodeURIComponent(runId)}/board-flags`,
        { method: 'POST', body },
      ),
    /** Who the invoicing email goes to, its subject and message, whether the jobs mailbox can send, and what was sent. */
    invoiceEmailDraft: (runId: string) =>
      call<InvoiceEmailDraft>(`/workflows/runs/${encodeURIComponent(runId)}/invoice-email`),
    /** The invoice, the PO and the evidence pack from the jobs mailbox. The same `requestId` sends once. */
    sendInvoiceEmail: (runId: string, body: InvoiceEmailInput) =>
      call<InvoiceEmailRecord & { alreadySent?: boolean }>(`/workflows/runs/${encodeURIComponent(runId)}/invoice-email`, {
        method: 'POST',
        body,
      }),
    createStatusLink: (runId: string) =>
      call<{ url: string; code: string }>(`/workflows/runs/${encodeURIComponent(runId)}/status-link`, {
        method: 'POST',
      }),
    revokeStatusLink: (runId: string) =>
      call<{ revoked: number }>(`/workflows/runs/${encodeURIComponent(runId)}/status-link`, { method: 'DELETE' }),
    /**
     * Owner/admin: while a store order waits for the Lidl completion email, mark it received or
     * say it is not needed so the job continues.
     */
    markCompletionEmail: (runId: string, body: { filename?: string; waived?: boolean; reason?: string } = {}) =>
      call<{ status: string; pauseReason?: string }>(`/workflows/runs/${encodeURIComponent(runId)}/completion-email`, {
        method: 'POST',
        body,
      }),
    rateCards: () => call<{ items: RateCard[] }>(`${base}/rate-cards`).then((data) => data.items),
    saveJobSheetTemplate: (problemType: string, items: JobSheetItem[]) =>
      call(`${base}/job-sheets`, { method: 'PUT', body: { problemType, items } }),
    saveRateCard: (input: {
      id?: string
      name: string
      unit?: string
      unitPrice: number
      currency?: string
      problemType?: string
      active?: boolean
    }) =>
      input.id
        ? call<RateCard>(`${base}/rate-cards/${encodeURIComponent(input.id)}`, { method: 'PUT', body: input })
        : call<RateCard>(`${base}/rate-cards`, { method: 'POST', body: input }),
    previewImport: (kind: FieldImportKind, content: string, options: FieldImportOptions = {}) =>
      call<FieldImportPreview>(`${base}/import/preview`, { method: 'POST', body: { kind, content, ...options } }),
    runImport: (kind: FieldImportKind, content: string, options: FieldImportOptions = {}) =>
      call<FieldImportResult>(`${base}/import`, { method: 'POST', body: { kind, content, ...options } }),
    equipment: () => call<{ items: EquipmentItem[] }>(`${base}/equipment`).then((data) => data.items),
    vanCheckItems: () => call<{ items: string[] }>(`${base}/van-checks`).then((data) => data.items),
    dailyCheck: (
      vanId: string,
      body: {
        checks: Array<{ item: string; ok: boolean; note?: string }>
        mileage?: number
        notes?: string
        photos?: Array<{ filename: string; mediaType: string; contentBase64: string }>
      },
    ) => call<VanEvent>(`${base}/vans/${encodeURIComponent(vanId)}/checks`, { method: 'POST', body }),
    reportVanAccident: (
      vanId: string,
      body: {
        eventDate?: string
        notes: string
        photos?: Array<{ filename: string; mediaType: string; contentBase64: string }>
      },
    ) => call<VanEvent>(`${base}/vans/${encodeURIComponent(vanId)}/accidents`, { method: 'POST', body }),
    mailStatus: () => call<MailStatus>('/api/platform/job-intake/mail'),
    /** The address Microsoft opens for the mailbox to sign in. It comes back to Integrations with `mailbox=`. */
    mailSignIn: () => call<{ url: string }>('/api/platform/job-intake/mail/microsoft/start'),
    mailSync: () =>
      call<{
        imported: number
        repeats: number
        replies?: number
        alreadySaved: number
        skipped: number
        failed: number
        /** Store orders whose Lidl completion (attendance) email was matched or filed. */
        completionEmails?: number
        error?: string
      }>('/api/platform/job-intake/mail/sync', { method: 'POST' }),
  }
}

export type OperationsApi = ReturnType<typeof operationsApi>

/**
 * Job state, colour-coded the way the office asked (SGK meeting): completed, arrived and failed
 * stand out, and no two states share a colour. Used by the job board, the registers and the reports.
 */
export const JOB_CATEGORY_WORDS: Record<JobRegisterCategory, { label: string; color: string }> = {
  not_booked: { label: 'Not booked yet', color: 'grape' },
  pending: { label: 'Unassigned', color: 'yellow' },
  assigned: { label: 'Assigned', color: 'indigo' },
  active: { label: 'In progress', color: 'blue' },
  arrived: { label: 'Arrived', color: 'cyan' },
  on_hold: { label: 'On hold', color: 'orange' },
  failed: { label: 'Needs attention', color: 'red' },
  completed: { label: 'Completed', color: 'green' },
  reconciled: { label: 'Closed', color: 'teal' },
  cancelled: { label: 'Cancelled', color: 'gray' },
}

/** An unassigned or unbooked job older than this is flagged on the list (gap map: "waiting over a week"). */
export const JOB_WAITING_FLAG_DAYS = 7

/** Whole days a job has waited for a worker, or 0 when it is not waiting. */
export function jobWaitingDays(row: Pick<JobRegisterRow, 'category' | 'createdAt'>, now = Date.now()): number {
  if (row.category !== 'pending' && row.category !== 'not_booked') return 0
  const value = String(row.createdAt || '').trim()
  if (!value) return 0
  const timestamp = /[zZ]|[+-]\d{2}:?\d{2}$/.test(value)
    ? value
    : `${value.replace(' ', 'T')}${value.length === 10 ? 'T00:00:00' : ''}Z`
  const created = Date.parse(timestamp)
  if (!Number.isFinite(created)) return 0
  const from = countedFrom(created, now)
  return Math.max(0, Math.floor((now - from) / 86_400_000))
}

export const SERVICE_DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map(
  (day) => ({
    value: day,
    label: day.charAt(0).toUpperCase() + day.slice(1),
  }),
)

export const LEAVE_WORDS: Record<string, string> = {
  annual: 'Holiday',
  sick: 'Off sick',
  maternity: 'Maternity leave',
  paternity: 'Paternity leave',
  unpaid: 'Unpaid leave',
  other: 'Leave',
}

export function jobLine(job: JobSummary, names: Record<string, string> = {}): string {
  return [
    job.scheduledDate || 'No date',
    job.completedAt ? `Closed ${readableDate(job.completedAt)}` : '',
    job.assigneeId ? names[job.assigneeId] || 'Assigned' : 'Not assigned',
    job.vehicle,
  ]
    .filter(Boolean)
    .join(' · ')
}

export interface ScheduleWarning {
  tone: 'warning' | 'danger'
  title: string
  text: string
}

/** The schedule check in plain sentences, most serious first. */
export function scheduleWarnings(check: ScheduleCheck | null, names: Record<string, string> = {}): ScheduleWarning[] {
  if (!check) return []
  const warnings: ScheduleWarning[] = []
  const store = check.storeName ? `${check.storeName} (store ${check.storeNumber})` : `Store ${check.storeNumber}`
  if (check.storeOpenJobs.length) {
    const list = check.storeOpenJobs
      .slice(0, 3)
      .map((job) => `${job.reference} (${job.scheduledDate || 'no date'})`)
      .join(', ')
    warnings.push({
      tone: 'warning',
      title: 'Already booked for this store',
      text: `${store} already has ${check.storeOpenJobs.length} open job${check.storeOpenJobs.length === 1 ? '' : 's'}: ${list}. Check this is not the same job, or send one person for both.`,
    })
  }
  if (check.storeWaiting.length) {
    warnings.push({
      tone: 'warning',
      title: 'Waiting for this store',
      text: `${check.storeWaiting.length} more job${check.storeWaiting.length === 1 ? '' : 's'} for ${store} ${check.storeWaiting.length === 1 ? 'is' : 'are'} still to check.`,
    })
  }
  if (check.workerSameDay.length) {
    const person = names[check.workerSameDay[0].assigneeId || ''] || 'This person'
    warnings.push({
      tone: 'danger',
      title: 'Double booking',
      text: `${person} already has ${check.workerSameDay.length} job${check.workerSameDay.length === 1 ? '' : 's'} that day: ${check.workerSameDay
        .slice(0, 3)
        .map((job) => job.reference)
        .join(', ')}.`,
    })
  }
  if (check.vanSameDay.length) {
    warnings.push({
      tone: 'danger',
      title: 'Double booking',
      text: `This van is already out that day on ${check.vanSameDay
        .slice(0, 3)
        .map((job) => job.reference)
        .join(', ')}.`,
    })
  }
  if (check.vanWarning) warnings.push({ tone: 'danger', title: 'Check the van', text: check.vanWarning })
  return warnings.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === 'danger' ? -1 : 1))
}

export function readableDate(value?: string): string {
  if (!value) return '—'
  const date = new Date(value.length === 10 ? `${value}T12:00:00` : value)
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
    : value
}

/** Date and time for the jobs mailbox, in that mailbox's clock. An email that brought its own zone keeps it. */
export function readableDateTime(value?: string, mailbox?: string): string {
  return formatMailTime(value, mailbox ? mailboxClock(mailbox) : undefined) || 'not yet'
}
