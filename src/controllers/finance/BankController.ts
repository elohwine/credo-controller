import { Request as ExRequest } from 'express'
import { Body, Controller, Delete, Get, Path, Post, Query, Request, Route, Security, Tags } from 'tsoa'

import { SCOPES } from '../../enums'
import {
  bankReconciliationService,
  type BankAccountView,
  type LineJournalKind,
  type MatchSuggestion,
  type StatementLineView,
  type StatementPreview,
} from '../../services/BankReconciliationService'
import { booksTenant } from '../orgAccess'

/** Bank accounts, statement imports and matching lines to the books. Finance roles only. */
@Route('api/finance/bank')
@Tags('Finance')
@Security('jwt', [SCOPES.TENANT_AGENT])
export class BankController extends Controller {
  @Get('accounts')
  public accounts(@Request() request: ExRequest): { accounts: BankAccountView[] } {
    return { accounts: bankReconciliationService.listAccounts(booksTenant(request)) }
  }

  @Post('accounts')
  public addAccount(
    @Request() request: ExRequest,
    @Body() body: { name: string; sortCode?: string; accountNumber?: string; currency?: string },
  ): BankAccountView {
    this.setStatus(201)
    return bankReconciliationService.addAccount(booksTenant(request), body)
  }

  @Post('accounts/{accountId}/statements/preview')
  public preview(
    @Request() request: ExRequest,
    @Path() accountId: string,
    @Body() body: { content: string },
  ): StatementPreview {
    return bankReconciliationService.preview(booksTenant(request), accountId, body.content)
  }

  @Post('accounts/{accountId}/statements')
  public commit(@Request() request: ExRequest, @Path() accountId: string, @Body() body: { content: string }) {
    return bankReconciliationService.commit(booksTenant(request), accountId, body.content)
  }

  @Get('accounts/{accountId}/lines')
  public lines(
    @Request() request: ExRequest,
    @Path() accountId: string,
    @Query() status?: 'unmatched' | 'matched',
    @Query() limit?: number,
    @Query() offset?: number,
  ): { items: StatementLineView[]; total: number } {
    return bankReconciliationService.lines(booksTenant(request), accountId, { status, limit, offset })
  }

  @Get('lines/{lineId}/suggestions')
  public suggestions(@Request() request: ExRequest, @Path() lineId: string): { suggestions: MatchSuggestion[] } {
    return { suggestions: bankReconciliationService.suggestions(booksTenant(request), lineId) }
  }

  @Post('lines/{lineId}/match')
  public match(
    @Request() request: ExRequest,
    @Path() lineId: string,
    @Body() body: { allocationId: string },
  ): StatementLineView {
    return bankReconciliationService.matchAllocation(booksTenant(request), lineId, body.allocationId, (request as any).user?.id)
  }

  @Post('lines/{lineId}/journal')
  public post(
    @Request() request: ExRequest,
    @Path() lineId: string,
    @Body() body: { kind: LineJournalKind; accountId?: string; toBankAccountId?: string; memo?: string },
  ): StatementLineView {
    return bankReconciliationService.postLine(booksTenant(request), lineId, body, (request as any).user?.id)
  }

  @Delete('lines/{lineId}/match')
  public unmatch(@Request() request: ExRequest, @Path() lineId: string): StatementLineView {
    return bankReconciliationService.unmatch(booksTenant(request), lineId, (request as any).user?.id)
  }
}
