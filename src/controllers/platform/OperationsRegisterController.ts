import type { Request as ExRequest } from 'express'

import { Body, Get, Path, Post, Put, Query, Request, Route, Security, Tags } from 'tsoa'

import { seesJobOffice } from '../../config/stageAttachment'
import { StatusException } from '../../errors'
import { workflowRunRepository } from '../../persistence/WorkflowRunRepository'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { memberTenant } from '../orgAccess'
import { FIELD_IMPORT_KINDS, isFieldImportKind } from '../../config/fieldDataImport'
import type { JobSheetItem } from '../../config/jobSheet'
import { jobRecordStateService } from '../../services/JobRecordStateService'
import { assignmentSuggestionService } from '../../services/AssignmentSuggestionService'
import { fieldDataImportService } from '../../services/FieldDataImportService'
import { fieldJobSheetService } from '../../services/FieldJobSheetService'
import { jobAttentionService } from '../../services/JobAttentionService'
import { jobDashboardSettingsService, type JobResponseTargets } from '../../services/JobDashboardSettingsService'
import {
  jobAuditLogService,
  type JobAuditLog,
  type JobNoteInput,
  type MyRecentWork,
} from '../../services/JobAuditLogService'
import { jobHistoryPromotionService } from '../../services/JobHistoryPromotionService'
import { jobIntakeOpeningService } from '../../services/JobIntakeOpeningService'
import { jobIntakeRepository } from '../../persistence/JobIntakeRepository'
import { jobRegisterService } from '../../services/JobRegisterService'
import {
  VAN_DAILY_CHECKS,
  operationsRegisterService,
  type JobDetailsInput,
  type JobLinksInput,
  type VanPhotoInput,
  type VanStatus,
} from '../../services/OperationsRegisterService'

const MANAGERS = ['owner', 'admin', 'dispatcher', 'manager']

function principalOf(request: ExRequest, managersOnly: boolean) {
  const user = (request as any).user
  if (!user?.tenantId || !user?.id) throw new StatusException('Organization-scoped login required', 401)
  const membership = DatabaseManager.getDatabase()
    .prepare(`SELECT role FROM org_memberships WHERE org_tenant_id = ? AND user_id = ? AND status = 'active'`)
    .get(String(user.tenantId), String(user.id)) as { role?: string } | undefined
  if (!membership) throw new StatusException('An active organization membership is required.', 403)
  const role = String(membership.role || '').toLowerCase()
  if (managersOnly && !MANAGERS.includes(role)) {
    throw new StatusException('Only an owner, admin, dispatcher or manager can change this.', 403)
  }
  return { tenantId: String(user.tenantId), subjectId: String(user.id), role }
}

/**
 * The same caller, signed in to the organisation or to their own account with `orgTenantId`
 * naming an organisation they are an active member of. Field workers never open the
 * organisation, so their Home reads their own jobs this way.
 */
function memberPrincipalOf(request: ExRequest, orgTenantId?: string) {
  if (!orgTenantId) return principalOf(request, false)
  const { tenantId, userId, role } = memberTenant(request, orgTenantId)
  return { tenantId, subjectId: userId, role: role.toLowerCase() }
}

/** Service messages written for people become 400s; anything else stays a server error. */
function asBadRequest<T>(work: () => T): T {
  try {
    return work()
  } catch (error) {
    if (error instanceof StatusException) throw error
    if (error instanceof Error && !/SQLITE|no such table/i.test(error.message)) {
      const conflict = /already (in use|on the register|saved)/i.test(error.message)
      throw new StatusException(error.message, conflict ? 409 : /not found/i.test(error.message) ? 404 : 400)
    }
    throw error
  }
}

/**
 * Stores (clients with a store number), attendants (staff with a staff number), the van register,
 * and the schedule check the job forms use to avoid booking a store, a worker or a van twice.
 */
@Route('api/platform/operations')
@Tags('Operations registers')
@Security('jwt', ['tenant'])
export class OperationsRegisterController {
  @Get('/stores')
  public stores(@Request() request: ExRequest) {
    const principal = principalOf(request, false)
    return { items: operationsRegisterService.listStores(principal.tenantId) }
  }

  /** Branches and problem types already in use, for the job forms. */
  @Get('/job-choices')
  public jobChoices(@Request() request: ExRequest) {
    const principal = principalOf(request, false)
    return operationsRegisterService.jobChoices(principal.tenantId)
  }

  /**
   * Link a job (booked, or still waiting in intake) to a store, branch, van, site and booked day
   * and time (the bookings calendar uses this to put a job on a day). An empty
   * value clears that link; a field left out stays as it is.
   */
  @Put('/jobs/{jobId}/links')
  public linkJob(@Request() request: ExRequest, @Path() jobId: string, @Body() body: JobLinksInput) {
    const principal = principalOf(request, true)
    for (const [field, max] of [
      ['storeNumber', 40],
      ['branch', 100],
      ['vanId', 80],
      ['location', 500],
      ['scheduledDate', 20],
      ['scheduledTime', 5],
    ] as const) {
      const value = body?.[field]
      if (value !== undefined && value !== null && (typeof value !== 'string' || value.length > max)) {
        throw new StatusException(`${field} must be text no longer than ${max} characters`, 400)
      }
    }
    const before = jobAuditLogService.snapshot(principal.tenantId, jobId)
    const saved = asBadRequest(() => operationsRegisterService.linkJob(principal.tenantId, jobId, body || {}))
    if (body?.storeNumber !== undefined || body?.location !== undefined || body?.scheduledDate !== undefined) {
      jobIntakeRepository.keepOfficeEditsFromRun(principal.tenantId, jobId)
    }
    jobAuditLogService.recordEdits(principal.tenantId, jobId, before, principal.subjectId)
    return saved
  }

  /**
   * Correct a job after it was read from an email: the customer, phone, PO, store, address,
   * special instructions and booked day. Empty clears that one. A finished job is left as it was.
   */
  @Put('/jobs/{jobId}/details')
  public saveJobDetails(@Request() request: ExRequest, @Path() jobId: string, @Body() body: JobDetailsInput) {
    const principal = principalOf(request, true)
    const before = jobAuditLogService.snapshot(principal.tenantId, jobId)
    return asBadRequest(() => {
      jobIntakeRepository.saveJobDetails(principal.tenantId, jobId, body || {})
      jobAuditLogService.recordEdits(principal.tenantId, jobId, before, principal.subjectId)
      return { saved: true }
    })
  }

  /**
   * What a job needs before it starts, from its purchase order: the Type, Model, instructions and the
   * materials list. Office staff correct the list or confirm every material is gathered. Confirming is
   * not a gate: the job can still be given out, and the worker can ask for more later.
   */
  @Put('/jobs/{jobId}/brief')
  public saveJobBrief(
    @Request() request: ExRequest,
    @Path() jobId: string,
    @Body() body: { requiredMaterials?: Array<{ text: string; quantity?: string }>; materialsProvided?: boolean },
  ) {
    const principal = principalOf(request, true)
    return asBadRequest(() => {
      const before = workflowRunRepository.findRunById(jobId)?.input?.materialsProvided
      const saved = jobIntakeRepository.saveJobBrief(principal.tenantId, jobId, body || {}, principal.subjectId)
      const runId = jobIntakeRepository.getForTenant(jobId, principal.tenantId)?.workflowRunId || jobId
      if (body?.requiredMaterials !== undefined) {
        jobAuditLogService.recordAction(principal.tenantId, runId, 'materials_listed', principal.subjectId)
      }
      if (body?.materialsProvided === true && !before) {
        jobAuditLogService.recordAction(principal.tenantId, runId, 'materials_confirmed', principal.subjectId)
      } else if (body?.materialsProvided === false && before) {
        jobAuditLogService.recordAction(principal.tenantId, runId, 'materials_unconfirmed', principal.subjectId)
      }
      return saved
    })
  }

  /**
   * A note on this job. It shows in the history with who wrote it and when. Office staff only.
   */
  @Post('/jobs/{jobId}/notes')
  public addJobNote(@Request() request: ExRequest, @Path() jobId: string, @Body() body: JobNoteInput): { saved: boolean } {
    const principal = principalOf(request, true)
    return asBadRequest(() => {
      jobAuditLogService.addNote(principal.tenantId, jobId, body?.text, principal.subjectId)
      return { saved: true }
    })
  }

  /**
   * What happened to the job, newest first. The worker on the job sees Changes and the other
   * lines, not the email trail. Office staff see the whole log.
   */
  @Get('/jobs/{jobId}/history')
  public jobHistory(@Request() request: ExRequest, @Path() jobId: string): JobAuditLog {
    const principal = principalOf(request, false)
    const log = jobAuditLogService.log(principal.tenantId, jobId)
    if (!log) throw new StatusException('Job not found', 404)
    if (!seesJobOffice(principal.role)) {
      const run = workflowRunRepository.findRunById(jobId)
      const assignee = String(run?.output?.assignment?.assigneeId || run?.input?.assigneeId || '')
      if (!run || run.tenantId !== principal.tenantId || assignee !== principal.subjectId) {
        throw new StatusException('Only the office, or the worker on this job, can read its history.', 403)
      }
      log.entries = log.entries.filter((entry) => entry.kind !== 'email')
    }
    return log
  }

  /**
   * What the signed-in person did on field jobs, newest first (steps finished, photos added, notes,
   * failed visits). Only their own rows, in the words each job's history uses. `limit` is 1 to 20.
   */
  @Get('/my-recent-work')
  @Security('jwt')
  public myRecentWork(
    @Request() request: ExRequest,
    @Query() limit?: number,
    @Query() orgTenantId?: string,
  ): MyRecentWork {
    const principal = memberPrincipalOf(request, orgTenantId)
    return jobAuditLogService.recentForActor(principal.tenantId, principal.subjectId, limit)
  }

  /**
   * Correct a step that is not a photo step. The change and the reason are required.
   * The job does not move. The line shows under History, in Changes.
   */
  @Post('/jobs/{jobId}/steps/{stage}/edit')
  public editJobStep(
    @Request() request: ExRequest,
    @Path() jobId: string,
    @Path() stage: string,
    @Body() body: { change?: string; reason?: string },
  ): { saved: boolean } {
    const principal = principalOf(request, false)
    return asBadRequest(() => {
      const run = workflowRunRepository.findRunById(jobId)
      if (!run || run.tenantId !== principal.tenantId) throw new StatusException('Job not found', 404)
      const assignee = String(run.output?.assignment?.assigneeId || run.input?.assigneeId || '')
      if (!seesJobOffice(principal.role) && assignee !== principal.subjectId) {
        throw new StatusException('Only the office, or the worker on this job, can correct a step.', 403)
      }
      jobAuditLogService.recordStepEdit(principal.tenantId, jobId, stage, body?.change, body?.reason, principal.subjectId)
      return { saved: true }
    })
  }

  @Get('/stores/{storeNumber}')
  public storeFile(@Request() request: ExRequest, @Path() storeNumber: string) {
    const principal = principalOf(request, false)
    const file = operationsRegisterService.storeFile(principal.tenantId, storeNumber)
    if (!file) throw new StatusException('No store or job uses that store number yet.', 404)
    return file
  }

  @Get('/attendants')
  public attendants(@Request() request: ExRequest) {
    const principal = principalOf(request, false)
    return { items: operationsRegisterService.listAttendants(principal.tenantId) }
  }

  @Get('/attendants/{userId}')
  public attendantFile(@Request() request: ExRequest, @Path() userId: string) {
    const principal = principalOf(request, false)
    if (!MANAGERS.includes(principal.role) && principal.subjectId !== userId) {
      throw new StatusException('You can open your own file only.', 403)
    }
    const file = operationsRegisterService.attendantFile(principal.tenantId, userId)
    if (!file) throw new StatusException('That person is not on the team.', 404)
    return file
  }

  @Put('/attendants/{userId}')
  public saveAttendant(
    @Request() request: ExRequest,
    @Path() userId: string,
    @Body() body: { staffNumber: string; skills?: string[] },
  ) {
    const principal = principalOf(request, true)
    return asBadRequest(() => operationsRegisterService.saveAttendantProfile(principal.tenantId, userId, body || {}))
  }

  /**
   * Check a file exported from the old job system (stores, staff, vans, tools, rates, jobs or job
   * check results) and say
   * what would be added, what is already here and which rows have a problem. Saves nothing.
   */
  @Post('/import/preview')
  public previewImport(
    @Request() request: ExRequest,
    @Body()
    body: {
      kind: 'stores' | 'people' | 'vans' | 'equipment' | 'rates' | 'jobs' | 'checks'
      content: string
      format?: 'csv' | 'json'
      /** Where local phone numbers in the file are from. Zimbabwe when not given. */
      country?: 'ZW' | 'GB' | 'ZA'
      /** Amounts without a currency column are in this currency. USD when not given. */
      currency?: string
    },
  ) {
    const principal = principalOf(request, true)
    return asBadRequest(() => {
      if (!isFieldImportKind(body?.kind)) {
        throw new Error(`Choose what the file holds: ${FIELD_IMPORT_KINDS.join(', ')}`)
      }
      return fieldDataImportService.preview(principal.tenantId, body.kind, body.content, body.format, body)
    })
  }

  /** Save the rows of a checked file. The same file again adds nothing. Open jobs go onto the Jobs list. */
  @Post('/import')
  public async runImport(
    @Request() request: ExRequest,
    @Body()
    body: {
      kind: 'stores' | 'people' | 'vans' | 'equipment' | 'rates' | 'jobs' | 'checks'
      content: string
      format?: 'csv' | 'json'
      /** Where local phone numbers in the file are from. Zimbabwe when not given. */
      country?: 'ZW' | 'GB' | 'ZA'
      /** Amounts without a currency column are in this currency. USD when not given. */
      currency?: string
    },
  ) {
    const principal = principalOf(request, true)
    const result = asBadRequest(() => {
      if (!isFieldImportKind(body?.kind)) {
        throw new Error(`Choose what the file holds: ${FIELD_IMPORT_KINDS.join(', ')}`)
      }
      return fieldDataImportService.commit(
        principal.tenantId,
        principal.subjectId,
        body.kind,
        body.content,
        body.format,
        body,
      )
    })
    if (body.kind === 'jobs' && result.waiting) await jobIntakeOpeningService.openPending(principal.tenantId)
    return result
  }

  /**
   * Turn finished jobs already brought in from the old system into ordinary closed jobs on the Jobs list,
   * and link every imported job to its store and client. Safe to run again.
   */
  @Post('/import/convert-history')
  public convertImportedHistory(@Request() request: ExRequest) {
    const principal = principalOf(request, true)
    return asBadRequest(() => {
      const relinked = fieldDataImportService.relinkImportedJobs(principal.tenantId).updated
      return { ...jobHistoryPromotionService.promote(principal.tenantId), relinked }
    })
  }

  /** Tools and devices the organisation has issued to its staff. */
  @Get('/equipment')
  public equipment(@Request() request: ExRequest) {
    const principal = principalOf(request, false)
    return { items: operationsRegisterService.listEquipment(principal.tenantId) }
  }

  @Get('/vans')
  public vans(@Request() request: ExRequest) {
    const principal = principalOf(request, false)
    return { items: operationsRegisterService.listVans(principal.tenantId) }
  }

  @Post('/vans')
  public addVan(
    @Request() request: ExRequest,
    @Body()
    body: {
      registration: string
      description?: string
      serviceDay?: string
      motDue?: string
      taxDue?: string
      branch?: string
      mileage?: number
      driverUserId?: string
    },
  ) {
    const principal = principalOf(request, true)
    return asBadRequest(() =>
      operationsRegisterService.saveVan(principal.tenantId, principal.subjectId, { ...body, id: undefined }),
    )
  }

  @Put('/vans/{vanId}')
  public updateVan(
    @Request() request: ExRequest,
    @Path() vanId: string,
    @Body()
    body: {
      registration?: string
      description?: string
      serviceDay?: string
      motDue?: string
      taxDue?: string
      branch?: string
      mileage?: number | null
      /** null takes the van off its driver */
      driverUserId?: string | null
      status?: VanStatus
    },
  ) {
    const principal = principalOf(request, true)
    return asBadRequest(() =>
      operationsRegisterService.saveVan(principal.tenantId, principal.subjectId, { ...body, id: vanId }),
    )
  }

  @Get('/vans/{vanId}')
  public vanFile(@Request() request: ExRequest, @Path() vanId: string) {
    const principal = principalOf(request, false)
    const file = operationsRegisterService.vanFile(principal.tenantId, vanId)
    if (!file) throw new StatusException('Van not found', 404)
    return file
  }

  /** Record a service, an MOT or an accident in the van's file. */
  @Post('/vans/{vanId}/events')
  public addVanEvent(
    @Request() request: ExRequest,
    @Path() vanId: string,
    @Body()
    body: {
      kind: 'service' | 'mot' | 'accident'
      eventDate?: string
      userId?: string
      notes?: string
      nextDue?: string
    },
  ) {
    const principal = principalOf(request, true)
    return asBadRequest(() =>
      operationsRegisterService.addVanEvent(principal.tenantId, principal.subjectId, vanId, body || {}),
    )
  }

  /**
   * Jobs that are stopped, late, have nobody on them or are not moving, and jobs nobody has booked.
   * The office sees them all; anyone else sees only the jobs they are on.
   */
  @Get('/attention')
  @Security('jwt')
  public attention(@Request() request: ExRequest, @Query() orgTenantId?: string) {
    const principal = memberPrincipalOf(request, orgTenantId)
    const items = jobAttentionService.attention(principal.tenantId)
    return {
      items: MANAGERS.includes(principal.role)
        ? items
        : items.filter((item) => item.assigneeId === principal.subjectId),
    }
  }

  @Get('/response-targets')
  public responseTargets(@Request() request: ExRequest) {
    const principal = principalOf(request, true)
    return { targets: jobDashboardSettingsService.responseTargets(principal.tenantId) }
  }

  @Put('/response-targets')
  public saveResponseTargets(@Request() request: ExRequest, @Body() body: { targets: Partial<JobResponseTargets> }) {
    const principal = principalOf(request, true)
    return asBadRequest(() => ({
      targets: jobDashboardSettingsService.saveResponseTargets(principal.tenantId, body?.targets || {}),
    }))
  }

  @Get('/map/today')
  public todayJobsMap(@Request() request: ExRequest, @Query() scope?: string) {
    const principal = principalOf(request, true)
    return jobDashboardSettingsService.todayJobsMap(principal.tenantId, scope === 'open' ? 'open' : 'today')
  }

  /** The street and place for a job's photo and arrival points, after the office has agreed to share them. */
  @Post('/map/places')
  public async nameActivityPlaces(
    @Request() request: ExRequest,
    @Body() body: { confirmed: boolean; points?: Array<{ latitude?: number; longitude?: number }>; address?: string },
  ) {
    principalOf(request, false)
    try {
      return await jobDashboardSettingsService.nameActivityPlaces(body?.confirmed === true, {
        points: body?.points,
        address: body?.address,
      })
    } catch (error) {
      return asBadRequest(() => {
        throw error
      })
    }
  }

  /** How far a worker's phone is from a written site, for the arrival check. Any active member may ask. */
  @Post('/map/site-check')
  public async checkSite(
    @Request() request: ExRequest,
    @Body() body: { address: string; latitude: number; longitude: number; accuracy?: number },
  ) {
    const principal = principalOf(request, false)
    try {
      return await jobDashboardSettingsService.checkSite(principal.tenantId, body || ({} as any))
    } catch (error) {
      return asBadRequest(() => {
        throw error
      })
    }
  }

  @Post('/map/today/geocode')
  public async geocodeTodayJobs(
    @Request() request: ExRequest,
    @Body() body: { confirmed: boolean; limit?: number; scope?: string },
  ) {
    const principal = principalOf(request, true)
    try {
      return await jobDashboardSettingsService.geocodeTodayJobs(
        principal.tenantId,
        body?.confirmed === true,
        body?.limit,
        body?.scope === 'open' ? 'open' : 'today',
      )
    } catch (error) {
      return asBadRequest(() => {
        throw error
      })
    }
  }

  @Get('/schedule-check')
  public scheduleCheck(
    @Request() request: ExRequest,
    @Query() storeNumber?: string,
    @Query() date?: string,
    @Query() assigneeId?: string,
    @Query() vanId?: string,
    @Query() excludeRunId?: string,
    @Query() excludeIntakeId?: string,
  ) {
    const principal = principalOf(request, false)
    return operationsRegisterService.scheduleCheck(principal.tenantId, {
      storeNumber,
      date,
      assigneeId,
      vanId,
      excludeRunId,
      excludeIntakeId,
    })
  }

  /**
   * Who could take a job at a site: nearest and free first. Away (leave, sick, clocked out) and busy
   * people are listed after, with the reason. Distances are straight-line from today's clock-in point
   * or the nearest job they already have that day; nobody's phone is tracked.
   */
  @Get('/assignment-suggestions')
  public async assignmentSuggestions(
    @Request() request: ExRequest,
    @Query() storeNumber?: string,
    @Query() location?: string,
    @Query() date?: string,
    @Query() excludeRunId?: string,
    @Query() need?: string,
  ) {
    const principal = principalOf(request, true)
    try {
      return await assignmentSuggestionService.suggest(principal.tenantId, {
        storeNumber,
        location,
        date,
        excludeRunId,
        need,
      })
    } catch (error) {
      return asBadRequest(() => {
        throw error
      })
    }
  }

  /**
   * Every job in one list: booked jobs and jobs waiting in intake (from the mailbox or added by
   * the office), with the same filters on both apps. Anyone who is not office sees their own jobs.
   * `limit` and `offset` page the list (`total` is every match); `sort` is one of received, date,
   * reference, store, client, status or amount, with `dir` asc or desc.
   */
  /**
   * Whether the assignment card and the completion card of these jobs were accepted, for the Running jobs strip.
   * Managers see every job of the organisation; anyone else only the jobs given to them.
   */
  @Get('/jobs/record-states')
  @Security('jwt')
  public jobRecordStates(@Request() request: ExRequest, @Query() runIds?: string, @Query() orgTenantId?: string) {
    const principal = memberPrincipalOf(request, orgTenantId)
    const manager = MANAGERS.includes(principal.role)
    return {
      states: jobRecordStateService.forRuns(
        principal.tenantId,
        String(runIds || '').split(','),
        manager ? undefined : principal.subjectId,
      ),
    }
  }

  @Get('/jobs')
  @Security('jwt')
  public jobs(
    @Request() request: ExRequest,
    @Query() source?: string,
    @Query() category?: string,
    @Query() storeNumber?: string,
    @Query() assigneeId?: string,
    @Query() from?: string,
    @Query() to?: string,
    @Query() q?: string,
    @Query() branch?: string,
    @Query() sort?: string,
    @Query() dir?: string,
    @Query() limit?: number,
    @Query() offset?: number,
    @Query() orgTenantId?: string,
  ) {
    const principal = memberPrincipalOf(request, orgTenantId)
    const manager = MANAGERS.includes(principal.role)
    return asBadRequest(() =>
      jobRegisterService.page(
        principal.tenantId,
        { source, category, storeNumber, assigneeId: manager ? assigneeId : principal.subjectId, branch, from, to, q },
        { sort, dir, limit, offset },
      ),
    )
  }

  /** The same list as a spreadsheet (CSV), with the same filters. */
  @Get('/jobs/export')
  public exportJobs(
    @Request() request: ExRequest,
    @Query() source?: string,
    @Query() category?: string,
    @Query() storeNumber?: string,
    @Query() assigneeId?: string,
    @Query() from?: string,
    @Query() to?: string,
    @Query() q?: string,
    @Query() branch?: string,
  ) {
    const principal = principalOf(request, true)
    const csv = asBadRequest(() =>
      jobRegisterService.csv(principal.tenantId, { source, category, storeNumber, assigneeId, from, to, q, branch }),
    )
    const res = (request as any).res
    if (res) {
      res.status(200)
      res.setHeader('Content-Type', 'text/csv; charset=utf-8')
      res.setHeader('Content-Disposition', `attachment; filename="jobs-${new Date().toISOString().slice(0, 10)}.csv"`)
      res.send(csv)
    }
    return csv
  }

  /** Active, completed, waiting and on-hold jobs, by source, store and worker. */
  @Get('/reports')
  public reports(
    @Request() request: ExRequest,
    @Query() from?: string,
    @Query() to?: string,
    @Query() source?: string,
  ) {
    const principal = principalOf(request, true)
    return asBadRequest(() => jobRegisterService.report(principal.tenantId, { from, to, source }))
  }

  /** The items a driver checks every day before the van goes out. */
  @Get('/van-checks')
  public vanCheckItems(@Request() request: ExRequest) {
    principalOf(request, false)
    return { items: [...VAN_DAILY_CHECKS] }
  }

  /** The driver's daily check: anyone on the team may record one for a van they take out. */
  @Post('/vans/{vanId}/checks')
  public addDailyCheck(
    @Request() request: ExRequest,
    @Path() vanId: string,
    @Body()
    body: {
      checks: Array<{ item: string; ok: boolean; note?: string }>
      mileage?: number
      notes?: string
      photos?: VanPhotoInput[]
    },
  ) {
    const principal = principalOf(request, false)
    return asBadRequest(() =>
      operationsRegisterService.recordDailyCheck(principal.tenantId, principal.subjectId, vanId, body || {}),
    )
  }

  /** A driver reports an accident with photos. */
  @Post('/vans/{vanId}/accidents')
  public reportAccident(
    @Request() request: ExRequest,
    @Path() vanId: string,
    @Body() body: { eventDate?: string; notes: string; photos?: VanPhotoInput[] },
  ) {
    const principal = principalOf(request, false)
    return asBadRequest(() =>
      operationsRegisterService.reportAccident(principal.tenantId, principal.subjectId, vanId, body || ({} as any)),
    )
  }

  @Get('/vans/{vanId}/events/{eventId}/photos/{photoId}')
  public vanEventPhoto(
    @Request() request: ExRequest,
    @Path() vanId: string,
    @Path() eventId: string,
    @Path() photoId: string,
  ) {
    const principal = principalOf(request, false)
    const photo = operationsRegisterService.vanEventPhoto(principal.tenantId, vanId, eventId, photoId)
    if (!photo) throw new StatusException('Photo not found', 404)
    return { filename: photo.filename, mediaType: photo.mediaType, dataBase64: photo.content.toString('base64') }
  }

  @Get('/rate-cards')
  public rateCards(@Request() request: ExRequest, @Query() archived?: boolean) {
    const principal = principalOf(request, false)
    return { items: fieldJobSheetService.listRateCards(principal.tenantId, archived === true) }
  }

  @Post('/rate-cards')
  public addRateCard(
    @Request() request: ExRequest,
    @Body() body: { name: string; unit?: string; unitPrice: number; currency?: string; problemType?: string },
  ) {
    const principal = principalOf(request, true)
    return asBadRequest(() => fieldJobSheetService.saveRateCard(principal.tenantId, { ...body, id: undefined }))
  }

  @Put('/rate-cards/{rateCardId}')
  public updateRateCard(
    @Request() request: ExRequest,
    @Path() rateCardId: string,
    @Body()
    body: {
      name?: string
      unit?: string
      unitPrice?: number
      currency?: string
      problemType?: string
      active?: boolean
    },
  ) {
    const principal = principalOf(request, true)
    return asBadRequest(() => fieldJobSheetService.saveRateCard(principal.tenantId, { ...body, id: rateCardId }))
  }

  /** Job sheets per problem type; a job with no matching sheet uses the general one. */
  @Get('/job-sheets')
  public jobSheets(@Request() request: ExRequest) {
    const principal = principalOf(request, false)
    return {
      items: fieldJobSheetService.listSheets(principal.tenantId),
      general: fieldJobSheetService.sheetFor(principal.tenantId).items,
    }
  }

  @Put('/job-sheets')
  public saveJobSheet(@Request() request: ExRequest, @Body() body: { problemType: string; items: JobSheetItem[] }) {
    const principal = principalOf(request, true)
    return asBadRequest(() => fieldJobSheetService.saveSheet(principal.tenantId, body?.problemType, body?.items))
  }
}
