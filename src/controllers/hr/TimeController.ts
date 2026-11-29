import { Request as ExRequest } from 'express'
import { Body, Controller, Get, Path, Post, Put, Query, Request, Route, Security, Tags } from 'tsoa'

import { SCOPES } from '../../enums'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { attendanceService, type AttendanceEntry, type ClockStatus, type TimesheetWeek } from '../../services/AttendanceService'
import { sendCsv } from '../../utils/csv'
import { IdempotencyGuard } from '../../utils/IdempotencyGuard'
import { memberTenant, peopleTenant } from '../orgAccess'

/**
 * Clock in and out, the week's timesheet, and the payroll inputs file. A member clocks in from the
 * phone home screen; HR checks weeks and downloads the file for the payroll provider.
 */
@Route('api/hr/time')
@Tags('HR')
@Security('jwt', [SCOPES.TENANT_AGENT])
export class TimeController extends Controller {
  @Get('me')
  @Security('jwt')
  public me(@Request() request: ExRequest, @Query() orgTenantId?: string): ClockStatus {
    const { tenantId, userId } = memberTenant(request, orgTenantId)
    return attendanceService.status(tenantId, userId)
  }

  @Post('clock-in')
  @Security('jwt')
  public clockIn(
    @Request() request: ExRequest,
    @Body() body: { lat?: number; lng?: number; note?: string },
    @Query() orgTenantId?: string,
  ): AttendanceEntry {
    const { tenantId, userId } = memberTenant(request, orgTenantId)
    return attendanceService.clockIn(tenantId, userId, { ...body, source: 'phone' })
  }

  @Post('clock-out')
  @Security('jwt')
  public clockOut(
    @Request() request: ExRequest,
    @Body() body: { lat?: number; lng?: number; breakMinutes?: number },
    @Query() orgTenantId?: string,
  ): AttendanceEntry {
    const { tenantId, userId } = memberTenant(request, orgTenantId)
    return attendanceService.clockOut(tenantId, userId, body)
  }

  /** Sends the week for approval. Safe to retry with the same `x-idempotency-key`. */
  @Post('timesheet')
  @Security('jwt')
  public async submit(
    @Request() request: ExRequest,
    @Body() body: { weekStart: string },
    @Query() orgTenantId?: string,
  ): Promise<TimesheetWeek> {
    const { tenantId, userId } = memberTenant(request, orgTenantId)
    const db = DatabaseManager.getDatabase()
    const action = `timesheet-submit:${tenantId}:${body?.weekStart}`
    const idempotency = IdempotencyGuard.guard(db, request, userId, action)
    if (idempotency.duplicate) return idempotency.response as TimesheetWeek
    const result = await attendanceService.submitWeek(tenantId, userId, String(body?.weekStart || ''))
    if (idempotency.key) IdempotencyGuard.record(db, idempotency.key, userId, action, result)
    return result
  }

  @Get('weeks/{employeeId}')
  public week(@Request() request: ExRequest, @Path() employeeId: string, @Query() weekStart: string): TimesheetWeek {
    return attendanceService.week(peopleTenant(request), employeeId, weekStart)
  }

  @Put('entries/{employeeId}')
  public saveEntry(
    @Request() request: ExRequest,
    @Path() employeeId: string,
    @Body() body: { id?: string; clockInAt: string; clockOutAt?: string; breakMinutes?: number; note?: string },
  ): AttendanceEntry {
    return attendanceService.saveEntry(peopleTenant(request), employeeId, body)
  }

  /** Per person for the pay period: hours, overtime, leave, sick days, expenses and salary. */
  @Get('payroll-inputs')
  public payrollInputs(
    @Request() request: ExRequest,
    @Query() from: string,
    @Query() to: string,
    @Query() format?: 'csv',
  ): { rows: Array<Record<string, string | number>> } | string {
    const tenantId = peopleTenant(request)
    if (format === 'csv') return sendCsv(request, `payroll-inputs-${from}-to-${to}.csv`, attendanceService.payrollInputsCsv(tenantId, from, to))
    return { rows: attendanceService.payrollInputs(tenantId, from, to) }
  }
}
