import { Request as ExRequest } from 'express'
import { Body, Controller, Get, Path, Put, Query, Request, Route, Security, Tags } from 'tsoa'

import { SCOPES } from '../../enums'
import { leaveService, type BankHoliday, type LeaveBalance, type LeavePolicy } from '../../services/LeaveService'
import { memberTenant, peopleTenant } from '../orgAccess'

/**
 * Holiday rules, each person's allowance and what is left. HR sets the rules and sees everyone;
 * a member sees their own balance and the bank holidays when they ask for time off.
 */
@Route('api/hr/leave')
@Tags('HR')
@Security('jwt', [SCOPES.TENANT_AGENT])
export class LeaveController extends Controller {
  @Get('policy')
  public policy(@Request() request: ExRequest): LeavePolicy {
    return leaveService.policy(peopleTenant(request))
  }

  @Put('policy')
  public savePolicy(@Request() request: ExRequest, @Body() body: Partial<LeavePolicy>): LeavePolicy {
    return leaveService.savePolicy(peopleTenant(request), body)
  }

  @Get('balances/{employeeId}')
  public balance(@Request() request: ExRequest, @Path() employeeId: string): LeaveBalance {
    return leaveService.balance(peopleTenant(request), employeeId)
  }

  @Put('balances/{employeeId}')
  public setEntitlement(
    @Request() request: ExRequest,
    @Path() employeeId: string,
    @Body() body: { entitledDays?: number | null; carriedDays?: number; note?: string },
  ): LeaveBalance {
    return leaveService.setEntitlement(peopleTenant(request), employeeId, body)
  }

  /** The signed-in person's own balance. Empty when they have no staff record yet. */
  @Get('mine')
  @Security('jwt')
  public mine(@Request() request: ExRequest, @Query() orgTenantId?: string): { balance: LeaveBalance | null } {
    const { tenantId, userId } = memberTenant(request, orgTenantId)
    return { balance: leaveService.balanceForUser(tenantId, userId) }
  }

  @Get('holidays')
  @Security('jwt')
  public holidays(
    @Request() request: ExRequest,
    @Query() from: string,
    @Query() to: string,
    @Query() orgTenantId?: string,
  ): { holidays: BankHoliday[] } {
    const { tenantId } = memberTenant(request, orgTenantId)
    return { holidays: leaveService.holidays(tenantId, from, to) }
  }
}
