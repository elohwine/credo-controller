import { Request as ExRequest } from 'express'
import { Body, Controller, Delete, Get, Path, Post, Put, Query, Request, Route, Security, Tags } from 'tsoa'

import {
  isHrImportKind,
  type HrImportKind,
  type OldSystemImportPreview,
  type OldSystemImportResult,
} from '../../config/accountsImport'
import {
  connectedCapabilityInfo,
  isConnectedCapability,
  isConnectedProvider,
  type CapabilityRoute,
} from '../../config/connectedCapabilities'
import { SCOPES } from '../../enums'
import { StatusException } from '../../errors'
import { getTenantById } from '../../persistence/TenantRepository'
import { connectedCapabilityService } from '../../services/connected/ConnectedCapabilityService'
import { hrImportService } from '../../services/HrImportService'
import { leaveService, type AbsenceInput, type AbsenceRecord } from '../../services/LeaveService'
import { staffDocumentService, type StaffDocument, type StaffDocumentInput } from '../../services/StaffDocumentService'
import { memberTenant, ownerTenant, peopleTenant } from '../orgAccess'

function callerId(request: ExRequest): string | undefined {
  const user = (request as any).user || {}
  return user.id || user.userId || undefined
}

/**
 * Absence the manager records, and documents given to staff to read and sign. HR sees and
 * changes everyone's; a member sees and signs their own.
 */
@Route('api/hr')
@Tags('HR')
@Security('jwt', [SCOPES.TENANT_AGENT])
export class StaffRecordsController extends Controller {
  @Get('absences/{employeeId}')
  public absences(@Request() request: ExRequest, @Path() employeeId: string): { absences: AbsenceRecord[] } {
    return { absences: leaveService.absences(peopleTenant(request), employeeId) }
  }

  @Post('absences/{employeeId}')
  public saveAbsence(@Request() request: ExRequest, @Path() employeeId: string, @Body() body: AbsenceInput): AbsenceRecord {
    return leaveService.saveAbsence(peopleTenant(request), employeeId, body, callerId(request))
  }

  @Delete('absences/{employeeId}/{absenceId}')
  public deleteAbsence(@Request() request: ExRequest, @Path() employeeId: string, @Path() absenceId: string): { removed: true } {
    leaveService.deleteAbsence(peopleTenant(request), employeeId, absenceId)
    return { removed: true }
  }

  /** What a SenseHR staff or absence report would add or change, before anything is saved. */
  @Post('imports/preview')
  public async previewImport(
    @Request() request: ExRequest,
    @Body() body: { kind: HrImportKind; content: string },
  ): Promise<OldSystemImportPreview<HrImportKind>> {
    if (!isHrImportKind(body?.kind)) throw new StatusException('Choose staff details or holiday and absence.', 400)
    return hrImportService.preview(peopleTenant(request), body.kind, String(body.content || ''))
  }

  @Post('imports')
  public async runImport(
    @Request() request: ExRequest,
    @Body() body: { kind: HrImportKind; content: string },
  ): Promise<OldSystemImportResult<HrImportKind>> {
    if (!isHrImportKind(body?.kind)) throw new StatusException('Choose staff details or holiday and absence.', 400)
    return hrImportService.commit(peopleTenant(request), body.kind, String(body.content || ''), (request as any).user?.id)
  }

  /** Who keeps the people jobs: here or SenseHR, and how many records came across. */
  @Get('connected')
  public connected(@Request() request: ExRequest): { routes: CapabilityRoute[] } {
    return { routes: connectedCapabilityService.routes(peopleTenant(request), 'people') }
  }

  @Put('connected/{capability}')
  public setConnected(@Request() request: ExRequest, @Path() capability: string, @Body() body: { provider: string }): CapabilityRoute {
    if (!isConnectedCapability(capability) || connectedCapabilityInfo(capability).area !== 'people') {
      throw new StatusException('Choose one of the people jobs.', 400)
    }
    if (!isConnectedProvider(body?.provider)) throw new StatusException('Choose who keeps it.', 400)
    return connectedCapabilityService.setHolder(ownerTenant(request), capability, body.provider, (request as any).user?.id)
  }

  @Get('documents')
  public documents(@Request() request: ExRequest, @Query() employeeId?: string): { documents: StaffDocument[] } {
    return { documents: staffDocumentService.list(peopleTenant(request), employeeId) }
  }

  @Post('documents')
  public upload(@Request() request: ExRequest, @Body() body: StaffDocumentInput): StaffDocument {
    return staffDocumentService.upload(peopleTenant(request), body, callerId(request))
  }

  @Get('documents/{documentId}/signatures')
  public signatures(@Request() request: ExRequest, @Path() documentId: string) {
    return { signatures: staffDocumentService.signatures(peopleTenant(request), documentId) }
  }

  @Put('documents/{documentId}/withdraw')
  public withdraw(@Request() request: ExRequest, @Path() documentId: string): StaffDocument {
    return staffDocumentService.withdraw(peopleTenant(request), documentId)
  }

  @Get('documents/{documentId}/file')
  public file(@Request() request: ExRequest, @Path() documentId: string) {
    return staffDocumentService.content(peopleTenant(request), documentId)
  }

  /** The signed-in person's documents, from the personal app or the organisation. */
  @Get('my-documents')
  @Security('jwt')
  public mine(@Request() request: ExRequest, @Query() orgTenantId?: string): { documents: StaffDocument[] } {
    const user = (request as any).user || {}
    if (!orgTenantId && getTenantById(String(user.tenantId || ''))?.tenantType !== 'ORG') {
      const userId = callerId(request)
      if (!userId) throw new StatusException('Unauthorized', 401)
      return { documents: staffDocumentService.mineEverywhere(userId) }
    }
    const { tenantId, userId } = memberTenant(request, orgTenantId)
    return { documents: staffDocumentService.mine(tenantId, userId) }
  }

  @Get('my-documents/{documentId}/file')
  @Security('jwt')
  public myFile(@Request() request: ExRequest, @Path() documentId: string, @Query() orgTenantId?: string) {
    const { tenantId, userId } = memberTenant(request, orgTenantId)
    return staffDocumentService.content(tenantId, documentId, userId)
  }

  @Post('my-documents/{documentId}/sign')
  @Security('jwt')
  public sign(
    @Request() request: ExRequest,
    @Path() documentId: string,
    @Body() body: { signerName?: string; imageDataUrl?: string },
    @Query() orgTenantId?: string,
  ): StaffDocument {
    const { tenantId, userId } = memberTenant(request, orgTenantId)
    return staffDocumentService.acknowledge(tenantId, documentId, userId, body)
  }
}
