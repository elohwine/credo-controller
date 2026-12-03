import type { Request as ExRequest } from 'express'

import { Controller, Post, Get, Route, Tags, Body, Path, Request, Security } from 'tsoa'

import { SCOPES } from '../../enums'
import { StatusException } from '../../errors'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { OrganizationService } from '../../services/OrganizationService'
import { payoutService } from '../../services/PayoutService'
import { changedStaffCardDetails, staffCardDetails } from '../../services/OrgMembershipCredentialService'
import {
  payrollService,
  Employee,
  EmployeeHistoryEntry,
  EmploymentType,
  PayrollRun,
  Payslip,
  TaxCompliance,
} from '../../services/PayrollService'
import { IdempotencyGuard } from '../../utils/IdempotencyGuard'
import { orgTenantFor, PEOPLE_ROLES } from '../orgAccess'

export interface CreateEmployeeRequest {
  /** Send the id of an existing employee to change that record instead of adding one. */
  id?: string
  status?: 'active' | 'terminated' | 'on_leave'
  firstName: string
  lastName: string
  email?: string
  phone?: string
  baseSalary: number
  currency?: string
  nssaNumber?: string
  tin?: string
  did?: string
  /** Attendant number, unique in the organisation. */
  staffNumber?: string
  skills?: string[]
  qualifications?: Employee['qualifications']
  /** Team account, so this employee's jobs, leave and van can be listed. */
  userId?: string
  /** Employment details. Left out, a field keeps its value; sent empty, it is cleared. */
  startDate?: string
  jobTitle?: string
  department?: string
  employmentType?: EmploymentType | ''
  lineManagerId?: string
  emergencyContactName?: string
  emergencyContactPhone?: string
  contractedHours?: number | null
}

export interface CreateRunRequest {
  period: string // YYYY-MM
}

export interface IssueTaxComplianceRequest {
  taxType: 'NSSA' | 'PAYE' | 'AIDS_LEVY'
  referenceNumber?: string
}

export interface UpdateTaxComplianceStatusRequest {
  status: 'filed' | 'confirmed' | 'rejected'
  proofOfPaymentRef?: string
}

@Route('api/payroll')
@Tags('Payroll Module')
export class PayrollController extends Controller {
  /** Payroll belongs to one organisation, needs People & payroll switched on, and a role that runs pay. */
  private payrollTenant(request: ExRequest): string {
    return orgTenantFor(request, {
      roles: PEOPLE_ROLES,
      roleMessage: 'Only an owner, admin, HR or finance manager can run payroll.',
      module: 'people_payroll',
    })
  }

  private async ownRun(tenantId: string, runId: string): Promise<{ run: PayrollRun; payslips: Payslip[] }> {
    const details = await payrollService.getRunDetails(runId).catch(() => null)
    if (!details || details.run.tenantId !== tenantId) throw new StatusException('Payroll run not found', 404)
    return details
  }

  /** Every change to this person's employment details, newest first. */
  @Get('employees/{employeeId}/history')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public employeeHistory(@Request() request: ExRequest, @Path() employeeId: string): { history: EmployeeHistoryEntry[] } {
    return { history: payrollService.employeeHistory(this.payrollTenant(request), employeeId) }
  }

  /**
   * List all employees
   */
  @Get('employees')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async listEmployees(@Request() request: ExRequest): Promise<Employee[]> {
    const tenantId = this.payrollTenant(request)
    // Everyone on the team is listed here, so there is one list of people.
    payrollService.syncTeam(tenantId, new OrganizationService(undefined as any).listOrgMembers(tenantId))
    return payrollService.listEmployees(tenantId)
  }

  /**
   * Create or update an employee
   */
  @Post('employees')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async saveEmployee(@Request() request: ExRequest, @Body() body: CreateEmployeeRequest): Promise<Employee> {
    const tenantId = this.payrollTenant(request)
    try {
      const existing = body.id ? (await payrollService.listEmployees(tenantId)).find((item) => item.id === body.id) : undefined
      const before = existing?.userId ? staffCardDetails(tenantId, existing.userId) : undefined
      const employee = await payrollService.saveEmployee(
        { ...body, tenantId, employmentType: body.employmentType as EmploymentType | undefined, contractedHours: body.contractedHours as number | undefined },
        (request as any).user?.id,
      )
      const linkedUserId = existing?.userId
      if (before && linkedUserId && employee.userId === linkedUserId) {
        const after = staffCardDetails(tenantId, linkedUserId)
        const organizations = new OrganizationService(undefined as any)
        if (changedStaffCardDetails(before, after).length > 0) {
          organizations.staffCardDetailsChanged(tenantId, linkedUserId)
        }
        const name = `${employee.firstName || ''} ${employee.lastName || ''}`.replace(/\s+/g, ' ').trim()
        const previousName = `${existing?.firstName || ''} ${existing?.lastName || ''}`.replace(/\s+/g, ' ').trim()
        organizations.applyEditedPeople(tenantId, linkedUserId, {
          ...(name !== previousName ? { name } : {}),
          ...((existing?.phone || '') !== (employee.phone || '') ? { phone: employee.phone || '' } : {}),
          ...((existing?.email || '') !== (employee.email || '') ? { email: employee.email || '' } : {}),
        })
      }
      this.setStatus(201)
      return employee
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save the employee'
      const conflict = /already/i.test(message)
      throw new StatusException(message, conflict ? 409 : 400)
    }
  }

  /**
   * List payroll runs
   */
  @Get('runs')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async listRuns(@Request() request: ExRequest): Promise<PayrollRun[]> {
    return payrollService.listRuns(this.payrollTenant(request))
  }

  /**
   * Calculate a new payroll run (Draft)
   */
  @Post('runs')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async createRun(@Request() request: ExRequest, @Body() body: CreateRunRequest): Promise<PayrollRun> {
    const tenantId = this.payrollTenant(request)
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(body?.period || ''))) {
      throw new StatusException('Choose a month as YYYY-MM.', 400)
    }
    const db = DatabaseManager.getDatabase()
    const action = `payroll:create-run:${body.period}`
    const replay = IdempotencyGuard.guard(db, request, tenantId, action)
    if (replay.duplicate) return replay.response as PayrollRun
    const run = await payrollService.calculatePayrollRun(tenantId, body.period)
    if (replay.key) IdempotencyGuard.record(db, replay.key, tenantId, action, run)
    return run
  }

  /**
   * Get details of a specific payroll run including payslips
   */
  @Get('runs/{runId}')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async getRunDetails(
    @Request() request: ExRequest,
    @Path() runId: string,
  ): Promise<{ run: PayrollRun; payslips: Payslip[] }> {
    return this.ownRun(this.payrollTenant(request), runId)
  }

  /**
   * Issue Payslip VCs for a completed payroll run
   * Also issues a PayrollRunVC as batch summary
   */
  @Post('runs/{runId}/issue')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async issuePayslips(
    @Request() request: ExRequest,
    @Path() runId: string,
  ): Promise<{ issuedCount: number; runVcId?: string; status: string }> {
    const tenantId = this.payrollTenant(request)
    await this.ownRun(tenantId, runId)
    const result = await payrollService.issuePayslips(runId)
    return {
      issuedCount: result.issuedCount,
      runVcId: result.runVcId,
      status: 'completed',
    }
  }

  /**
   * Re-offer PayrollRunVC credential
   * Returns the credential offer URI for users who missed the initial invitation
   */
  @Post('runs/{runId}/reoffer')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async reofferPayrollRunVC(
    @Request() request: ExRequest,
    @Path() runId: string,
  ): Promise<{ offerUri: string; credential_offer_deeplink: string }> {
    const tenantId = this.payrollTenant(request)
    await this.ownRun(tenantId, runId)
    const offer = await payrollService.getPayrollRunVCOffer(runId)
    return {
      offerUri: offer.credential_offer_deeplink,
      credential_offer_deeplink: offer.credential_offer_deeplink,
    }
  }

  /**
   * Pay salaries for a run once. A run that is already paid answers with its earlier result.
   */
  @Post('runs/{runId}/payout')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async processPayout(@Request() request: ExRequest, @Path() runId: string): Promise<any> {
    const tenantId = this.payrollTenant(request)
    const { run } = await this.ownRun(tenantId, runId)
    const db = DatabaseManager.getDatabase()
    const action = 'payroll:payout'
    const naturalKey = `natural:payroll-payout:${tenantId}:${runId}`
    const replay = IdempotencyGuard.checkAndReturn(db, naturalKey, tenantId, action)
    if (replay) return replay.response
    if (run.status === 'paid') throw new StatusException('This payroll run is already paid.', 409)
    if (run.status !== 'completed') {
      throw new StatusException('Issue the payslips for this run before paying it.', 409)
    }
    const result = await payoutService.processRunPayout(runId)
    if (result.failures === 0) IdempotencyGuard.record(db, naturalKey, tenantId, action, result)
    return result
  }

  // ==================== TAX COMPLIANCE ENDPOINTS ====================

  /**
   * List all tax compliance records
   */
  @Get('tax-compliance')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async listTaxCompliance(@Request() request: ExRequest): Promise<TaxCompliance[]> {
    return payrollService.listTaxCompliance(this.payrollTenant(request))
  }

  /**
   * Issue a TaxComplianceVC for a payroll run
   */
  @Post('runs/{runId}/tax-compliance')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async issueTaxCompliance(
    @Request() request: ExRequest,
    @Path() runId: string,
    @Body() body: IssueTaxComplianceRequest,
  ): Promise<TaxCompliance> {
    const tenantId = this.payrollTenant(request)
    await this.ownRun(tenantId, runId)
    return payrollService.issueTaxComplianceVC(runId, body.taxType, body.referenceNumber)
  }

  /**
   * Update tax compliance status after filing with authority
   */
  @Post('tax-compliance/{complianceId}/status')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async updateTaxComplianceStatus(
    @Request() request: ExRequest,
    @Path() complianceId: string,
    @Body() body: UpdateTaxComplianceStatusRequest,
  ): Promise<{ success: boolean }> {
    const tenantId = this.payrollTenant(request)
    const owned = (await payrollService.listTaxCompliance(tenantId)).some((row) => row.id === complianceId)
    if (!owned) throw new StatusException('Tax record not found', 404)
    await payrollService.updateTaxComplianceStatus(complianceId, body.status, body.proofOfPaymentRef)
    return { success: true }
  }
}
