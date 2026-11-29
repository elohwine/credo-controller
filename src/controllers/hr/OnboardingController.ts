import { timingSafeEqual } from 'crypto'

import { Request as ExRequest } from 'express'
import { Body, Controller, Get, Path, Post, Put, Query, Route, Security, Tags, Request } from 'tsoa'

import { SCOPES } from '../../enums'
import { StatusException } from '../../errors'
import { onboardingService, OnboardingRequest, OnboardingData } from '../../services/OnboardingService'
import { rootLogger } from '../../utils/pinoLogger'
import { peopleTenant } from '../orgAccess'

const logger = rootLogger.child({ module: 'OnboardingController' })

interface InitOnboardingPayload {
  email: string
  fullName: string
  phone?: string
}

interface UpdateOnboardingPayload {
  step: string // 'personal_details', 'documents', 'contract', 'complete'
  data: Partial<OnboardingData>
}

export interface ApproveOnboardingPayload {
  jobTitle?: string
  department?: string
  /** YYYY-MM-DD */
  startDate?: string
  employmentType?: string
}

function sameToken(given: string | undefined, expected: string | undefined): boolean {
  if (!given || !expected) return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

@Route('api/onboarding')
@Tags('HR')
export class OnboardingController extends Controller {
  /** A case belongs to the organisation the HR user is signed into. */
  private async ownCase(request: ExRequest, id: string): Promise<{ tenantId: string; req: OnboardingRequest }> {
    const tenantId = peopleTenant(request)
    const req = await onboardingService.getRequest(id)
    if (!req || req.tenantId !== tenantId) throw new StatusException('Onboarding request not found', 404)
    return { tenantId, req }
  }

  /** The candidate opens their own case with the link token; nobody else can read or change it. */
  private async candidateCase(id: string, token?: string): Promise<OnboardingRequest> {
    const req = await onboardingService.getRequest(id)
    if (!req || !sameToken(token, req.accessToken)) throw new StatusException('Onboarding request not found', 404)
    return req
  }

  /**
   * List all onboarding cases for the signed-in organisation.
   */
  @Get('/cases')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async listCases(@Request() request: ExRequest): Promise<{ cases: OnboardingRequest[] }> {
    const tenantId = peopleTenant(request)
    const cases = await onboardingService.listCases(tenantId)
    return { cases }
  }

  /**
   * Create a new onboarding case (alias for init).
   */
  @Post('/cases')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async createCase(
    @Request() request: ExRequest,
    @Body() payload: { employeeName: string; email: string; startDate?: string; department?: string; role?: string },
  ): Promise<OnboardingRequest> {
    const tenantId = peopleTenant(request)
    const req = await onboardingService.createRequest(tenantId, payload.email, payload.employeeName, undefined)
    this.setStatus(201)
    return req
  }

  /**
   * Invite a new candidate for onboarding.
   */
  @Post('/init')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async initOnboarding(
    @Request() request: ExRequest,
    @Body() payload: InitOnboardingPayload,
  ): Promise<OnboardingRequest> {
    const tenantId = peopleTenant(request)
    logger.info({ tenantId }, 'Initializing onboarding')
    const req = await onboardingService.createRequest(tenantId, payload.email, payload.fullName, payload.phone)
    this.setStatus(201)
    return req
  }

  /**
   * The candidate's own case, opened with the token from their invitation link.
   */
  @Get('{id}')
  public async getRequest(@Path() id: string, @Query() token?: string): Promise<OnboardingRequest> {
    return this.candidateCase(id, token)
  }

  /**
   * Save the candidate's progress, opened with the token from their invitation link.
   */
  @Put('{id}/step')
  public async updateStep(
    @Path() id: string,
    @Body() payload: UpdateOnboardingPayload,
    @Query() token?: string,
  ): Promise<OnboardingRequest> {
    await this.candidateCase(id, token)
    return onboardingService.updateProgress(id, payload.step, payload.data)
  }

  /**
   * Approve onboarding and hire the candidate. Issues the employment contract record.
   */
  @Post('{id}/approve')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async approveRequest(
    @Request() request: ExRequest,
    @Path() id: string,
    @Body() body?: ApproveOnboardingPayload,
  ): Promise<{ status: string; employeeId: string; credentialOffer?: any }> {
    await this.ownCase(request, id)
    logger.info({ id }, 'Approving onboarding request')
    const result = await onboardingService.approveRequest(id, body || {})
    return { status: 'approved', employeeId: result.employeeId, credentialOffer: result.credentialOffer }
  }

  /**
   * Re-offer the employment contract record.
   */
  @Post('{id}/reoffer')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public async reofferContract(
    @Request() request: ExRequest,
    @Path() id: string,
  ): Promise<{ offerUri: string; credential_offer_deeplink: string }> {
    await this.ownCase(request, id)
    const offer = await onboardingService.getContractVCOffer(id)
    return { offerUri: offer.credential_offer_deeplink, credential_offer_deeplink: offer.credential_offer_deeplink }
  }
}
