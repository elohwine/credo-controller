import { Request as ExRequest } from 'express'
import { Body, Controller, Get, Path, Post, Put, Query, Request, Route, Security, Tags } from 'tsoa'

import {
  isAccountsImportKind,
  type AccountsImportKind,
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
import { accountsImportService } from '../../services/AccountsImportService'
import { connectedCapabilityService } from '../../services/connected/ConnectedCapabilityService'
import {
  ledgerService,
  type LedgerAccount,
  type LedgerAccountType,
  type OpeningBalancePreview,
  type PeriodView,
  type ReportGroup,
  type TrialBalance,
} from '../../services/LedgerService'
import { sendCsv } from '../../utils/csv'
import { booksTenant, ownerTenant } from '../orgAccess'

/**
 * The organisation's books: chart, journals, trial balance, month locks and opening balances.
 * Owners, admins, finance managers and accountants only.
 */
@Route('api/finance/ledger')
@Tags('Finance')
@Security('jwt', [SCOPES.TENANT_AGENT])
export class LedgerController extends Controller {
  @Get('accounts')
  public accounts(@Request() request: ExRequest): { accounts: LedgerAccount[] } {
    return { accounts: ledgerService.listAccounts(booksTenant(request)) }
  }

  @Post('accounts')
  public addAccount(
    @Request() request: ExRequest,
    @Body() body: { code: string; name: string; type: LedgerAccountType; reportGroup?: ReportGroup },
  ): LedgerAccount {
    this.setStatus(201)
    return ledgerService.addAccount(booksTenant(request), body)
  }

  @Get('journals')
  public journals(
    @Request() request: ExRequest,
    @Query() from?: string,
    @Query() to?: string,
    @Query() sourceType?: string,
    @Query() limit?: number,
    @Query() offset?: number,
    @Query() format?: 'json' | 'csv',
  ): any {
    const tenantId = booksTenant(request)
    if (format === 'csv') {
      return sendCsv(request, `journals-${from || 'all'}-${to || 'today'}.csv`, ledgerService.journalCsv(tenantId, { from, to }))
    }
    return ledgerService.listJournals(tenantId, { from, to, sourceType, limit, offset })
  }

  @Post('journals/{journalId}/reverse')
  public reverse(@Request() request: ExRequest, @Path() journalId: string, @Body() body?: { date?: string; memo?: string }) {
    const tenantId = booksTenant(request)
    return ledgerService.reverseJournal(tenantId, journalId, {
      date: body?.date,
      memo: body?.memo,
      userId: (request as any).user?.id,
    })
  }

  @Get('trial-balance')
  public trialBalance(
    @Request() request: ExRequest,
    @Query() from?: string,
    @Query() to?: string,
    @Query() format?: 'json' | 'csv',
  ): TrialBalance | string {
    const tenantId = booksTenant(request)
    if (format === 'csv') {
      return sendCsv(request, `trial-balance-${to || 'today'}.csv`, ledgerService.trialBalanceCsv(tenantId, { from, to }))
    }
    return ledgerService.trialBalance(tenantId, { from, to })
  }

  @Get('periods')
  public periods(@Request() request: ExRequest): { periods: PeriodView[]; lockedThrough?: string } {
    const tenantId = booksTenant(request)
    return { periods: ledgerService.listPeriods(tenantId), lockedThrough: ledgerService.lockedThrough(tenantId) }
  }

  @Post('periods/{period}/lock')
  public lock(@Request() request: ExRequest, @Path() period: string): PeriodView {
    return ledgerService.lockPeriod(booksTenant(request), period, (request as any).user?.id)
  }

  @Post('periods/{period}/unlock')
  public unlock(@Request() request: ExRequest, @Path() period: string): PeriodView {
    return ledgerService.unlockPeriod(booksTenant(request), period)
  }

  @Post('opening-balances/preview')
  public previewOpening(
    @Request() request: ExRequest,
    @Body() body: { content: string; asOf: string },
  ): OpeningBalancePreview {
    return ledgerService.previewOpeningBalances(booksTenant(request), body.content, body.asOf)
  }

  @Post('opening-balances')
  public importOpening(@Request() request: ExRequest, @Body() body: { content: string; asOf: string }) {
    return ledgerService.importOpeningBalances(booksTenant(request), body.content, body.asOf, (request as any).user?.id)
  }

  /** Unpaid invoices or bills from Xero: what would be added, matched to jobs and checked against the opening balances. */
  @Post('imports/preview')
  public previewImport(
    @Request() request: ExRequest,
    @Body() body: { kind: AccountsImportKind; content: string; asOf?: string },
  ): OldSystemImportPreview<AccountsImportKind> {
    if (!isAccountsImportKind(body?.kind)) throw new StatusException('Choose customer invoices or supplier bills.', 400)
    return accountsImportService.preview(booksTenant(request), body.kind, String(body.content || ''), body.asOf)
  }

  @Post('imports')
  public runImport(
    @Request() request: ExRequest,
    @Body() body: { kind: AccountsImportKind; content: string; asOf?: string },
  ): OldSystemImportResult<AccountsImportKind> {
    if (!isAccountsImportKind(body?.kind)) throw new StatusException('Choose customer invoices or supplier bills.', 400)
    return accountsImportService.commit(booksTenant(request), body.kind, String(body.content || ''), body.asOf, (request as any).user?.id)
  }

  /** Who keeps the money jobs: here, Xero or Zoho Books, and how many records came across. */
  @Get('connected')
  public connected(@Request() request: ExRequest): { routes: CapabilityRoute[] } {
    return { routes: connectedCapabilityService.routes(booksTenant(request), 'money') }
  }

  @Put('connected/{capability}')
  public setConnected(@Request() request: ExRequest, @Path() capability: string, @Body() body: { provider: string }): CapabilityRoute {
    if (!isConnectedCapability(capability) || connectedCapabilityInfo(capability).area !== 'money') {
      throw new StatusException('Choose one of the money jobs.', 400)
    }
    if (!isConnectedProvider(body?.provider)) throw new StatusException('Choose who keeps it.', 400)
    return connectedCapabilityService.setHolder(ownerTenant(request), capability, body.provider, (request as any).user?.id)
  }
}
