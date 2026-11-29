import type { Request as ExRequest } from 'express'

import { Body, Controller, Delete, Get, Path, Post, Put, Query, Request, Route, Security, Tags } from 'tsoa'

import { isAccountsImportKind, isHrImportKind, type AccountsImportKind, type HrImportKind } from '../../config/accountsImport'
import { SCOPES } from '../../enums'
import { StatusException } from '../../errors'
import { connectedPullService } from '../../services/connected/ConnectedPullService'
import { connectedSendingRules } from '../../services/connected/ConnectedSendingRules'
import { externalConnectionService } from '../../services/connected/ExternalConnectionService'
import { booksTenant, ownerTenant, peopleTenant } from '../orgAccess'

interface XeroSendingInput {
  on?: boolean
  sendFrom?: string
  salesAccount?: string
  purchaseAccount?: string
  salesTaxType?: string
  purchaseTaxType?: string
  paymentAccount?: string
}

interface SenseHrConnect {
  apiKey: string
  employeesUrl: string
  absencesUrl: string
}

interface LiveImport {
  kind: string
  preview?: boolean
}

/**
 * A live link to Xero or SenseHR. Connecting and disconnecting is for an owner or admin.
 * Bringing records in uses the same import as a file, for the people who already do that import.
 * The Xero callback has no session: Xero's browser redirect lands there.
 */
@Route('api/connections')
@Tags('Connected systems')
export class ExternalConnectionController extends Controller {
  @Get('xero')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public xeroStatus(@Request() request: ExRequest) {
    return externalConnectionService.xeroStatus(booksTenant(request))
  }

  @Post('xero/start')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public startXero(@Request() request: ExRequest): { url: string } {
    return externalConnectionService.startXero(ownerTenant(request))
  }

  @Get('xero/callback')
  public async xeroCallback(
    @Request() request: ExRequest,
    @Query() code?: string,
    @Query() state?: string,
    @Query() error?: string,
  ): Promise<void> {
    const location = await externalConnectionService.finishXero({ code, state, error })
    const response = (request as ExRequest & { res?: { redirect: (code: number, url: string) => void } }).res
    response?.redirect(302, location)
  }

  @Delete('xero')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public disconnectXero(@Request() request: ExRequest) {
    return externalConnectionService.disconnect(ownerTenant(request), 'xero')
  }

  @Post('xero/import')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public importXero(@Request() request: ExRequest, @Body() body: LiveImport) {
    if (!isAccountsImportKind(body?.kind)) throw new StatusException('Choose customer invoices or supplier bills.', 400)
    return externalConnectionService.importXero(booksTenant(request), body.kind as AccountsImportKind, (request as any).user?.id, Boolean(body.preview))
  }

  /** Whether records made here are sent to Xero, where they land, and what did not go. */
  @Get('xero/sending')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public xeroSending(@Request() request: ExRequest) {
    const org = booksTenant(request)
    const counts = connectedSendingRules.counts(org, 'xero')
    const status = externalConnectionService.xeroStatus(org)
    return {
      on: connectedSendingRules.sendingOn(org, 'xero'),
      connected: status.status === 'connected',
      reconnectNeeded: status.status === 'connected' && !status.canSend,
      settings: connectedSendingRules.settings(org, 'xero') || {},
      sent: counts.reduce((sum, row) => sum + Number(row.sent || 0), 0),
      waiting: counts.reduce((sum, row) => sum + Number(row.waiting || 0), 0),
      failed: counts.reduce((sum, row) => sum + Number(row.failed || 0), 0),
      failedItems: connectedSendingRules.failedItems(org, 'xero').map((item) => ({
        id: item.id,
        what: item.eventKind === 'allocation' ? 'Payment' : item.eventKind === 'cancel' ? 'Void' : item.capability === 'supplier_bills' ? 'Bill' : 'Invoice',
        description: item.description,
        error: item.lastError,
        at: item.updatedAt,
      })),
      lastChecked: connectedSendingRules.linkState(org, 'xero').changesSince,
    }
  }

  @Put('xero/sending')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public setXeroSending(@Request() request: ExRequest, @Body() body: XeroSendingInput) {
    const org = ownerTenant(request)
    if (body?.on && !externalConnectionService.xeroStatus(org).canSend) {
      throw new StatusException('Connect Xero again to allow sending, then turn it on.', 409)
    }
    connectedSendingRules.saveSettings(org, body || {}, (request as any).user?.id, 'xero')
    return this.xeroSending(request)
  }

  @Post('xero/sending/{itemId}/retry')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public retryXeroSend(@Request() request: ExRequest, @Path() itemId: string) {
    const item = connectedSendingRules.retry(booksTenant(request), itemId)
    if (!item) throw new StatusException('That record is not on the sending list.', 404)
    return { id: item.id, status: item.status }
  }

  /** What Xero shows for these amounts owed: number and sent, waiting, failed, paid or voided. */
  @Get('xero/records')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public xeroRecords(@Request() request: ExRequest, @Query() obligationIds?: string) {
    const ids = String(obligationIds || '').split(',').map((id) => id.trim()).filter(Boolean).slice(0, 100)
    return { records: connectedSendingRules.statusFor(booksTenant(request), ids, 'xero') }
  }

  /** Xero's webhook: signed with the webhook key, answered at once, the records read afterwards. */
  @Post('xero/webhook')
  public xeroWebhook(@Request() request: ExRequest): void {
    const signature = request.headers['x-xero-signature']
    const result = connectedPullService.webhook((request as any).rawBody as Buffer | undefined, typeof signature === 'string' ? signature : undefined)
    request.res?.status(result.accepted ? 200 : 401).end()
  }

  @Get('sensehr')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public senseStatus(@Request() request: ExRequest) {
    return externalConnectionService.senseStatus(peopleTenant(request))
  }

  @Post('sensehr')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public connectSenseHr(@Request() request: ExRequest, @Body() body: SenseHrConnect) {
    return externalConnectionService.connectSenseHr(ownerTenant(request), body)
  }

  @Delete('sensehr')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public disconnectSenseHr(@Request() request: ExRequest) {
    return externalConnectionService.disconnect(ownerTenant(request), 'sensehr')
  }

  @Post('sensehr/import')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  public importSenseHr(@Request() request: ExRequest, @Body() body: LiveImport) {
    if (!isHrImportKind(body?.kind)) throw new StatusException('Choose staff details or holiday and absence.', 400)
    return externalConnectionService.importSenseHr(peopleTenant(request), body.kind as HrImportKind, (request as any).user?.id, Boolean(body.preview))
  }
}
