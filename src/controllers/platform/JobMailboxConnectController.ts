import type { Request as ExRequest } from 'express'

import { Controller, Get, Query, Request, Route, Tags } from 'tsoa'

import { microsoftGraphMailIntakeService } from '../../services/integrations/MicrosoftGraphMailIntakeService'

/**
 * Microsoft sends the browser here after the jobs mailbox signs in.
 * There is no session on this request: it is Microsoft's redirect.
 */
@Route('api/platform/job-intake/mail/microsoft')
@Tags('Job Intake')
export class JobMailboxConnectController extends Controller {
  @Get('callback')
  public async callback(
    @Request() request: ExRequest,
    @Query() code?: string,
    @Query() state?: string,
    @Query() error?: string,
  ): Promise<void> {
    const location = await microsoftGraphMailIntakeService.finishSignIn({ code, state, error })
    const response = (request as ExRequest & { res?: { redirect: (code: number, url: string) => void } }).res
    response?.redirect(302, location)
  }
}
