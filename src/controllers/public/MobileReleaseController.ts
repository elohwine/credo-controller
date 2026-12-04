import 'reflect-metadata'
import type { Request as ExRequest } from 'express'
import { Controller, Get, Post, Request, Route, Tags } from 'tsoa'

import {
  mobileReleaseService,
  type CapgoNone,
  type CapgoUpdate,
  type MobileReleaseView,
} from '../../services/MobileReleaseService'

/**
 * What an installed phone asks when it opens. Public: the app is not signed in yet
 * when it looks for an update. The files themselves are downloaded from the matching
 * public addresses. Uploads are not here; they need the release token.
 */
@Route('api/mobile')
@Tags('Mobile')
export class MobileReleaseController extends Controller {
  /** The latest screens bundle and the latest install file. */
  @Get('release')
  public async current(): Promise<MobileReleaseView> {
    this.setHeader('Cache-Control', 'no-store')
    return mobileReleaseService.view()
  }

  /**
   * Capgo's updater posts here on open. A newer screens bundle is returned only when
   * this phone's install is new enough to run it. Otherwise there is nothing to apply.
   */
  @Post('release')
  public async capgo(@Request() request: ExRequest): Promise<CapgoUpdate | CapgoNone> {
    const body = request.body && typeof request.body === 'object' ? (request.body as Record<string, unknown>) : {}
    this.setHeader('Cache-Control', 'no-store')
    return mobileReleaseService.capgo(body)
  }
}
