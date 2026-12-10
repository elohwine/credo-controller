/* eslint-disable no-console */
/**
 * Wallet credential inbox.
 *
 * Surfaces everything queued for a holder wallet in `wallet_pending_offers` (credential offers,
 * workflow-stage task cards, approval assignments, actor credentials …), lets the holder accept
 * OIDC4VCI offers into their tenant wallet, and keeps the queue tidy (stale / expired rows are
 * resolved instead of lingering as broken cards).
 */
import type { RestMultiTenantAgentModules } from '../../cliAgent'
import type { Request as ExRequest } from 'express'

import { Agent, SdJwtVcRecord, W3cCredentialRecord, W3cCredentialService } from '@credo-ts/core'
import { randomUUID } from 'crypto'
import { Controller, Post, Get, Put, Delete, Route, Tags, Body, Path, Query, Request, Security, ValidateError } from 'tsoa'
import { container } from 'tsyringe'

import { EMPLOYEE_OFFER_SOURCE_TYPE } from '../../config/credentials/EmployeeVC'
import { ORG_WORKFLOW_ACTOR_OFFER_SOURCE_TYPE } from '../../config/credentials/OrgWorkflowActorVC'
import { PLATFORM_IDENTITY_VC_TYPE } from '../../config/credentials/PlatformIdentityVC'
import { PLATFORM_IDENTITY_OFFER_SOURCE_TYPE } from '../../services/OrgMembershipCredentialService'
import { AuthContext, SCOPES } from '../../enums'
import { StatusException } from '../../errors'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import {
  gettingStartedService,
  guideProgressService,
  holderSettingsService,
  type GettingStartedStatus,
  type GuideProgress,
  type HolderSettings,
} from '../../services/GuideProgressService'
import { practiceJobService, type PracticeJobResult } from '../../services/PracticeJobService'
import {
  clampDoneDays,
  finishedOutcome,
  inboxPreferenceService,
  type FinishedOutcome,
  type InboxPreferences,
  type InboxReadState,
} from '../../services/InboxPreferenceService'
import { outboxService } from '../../services/OutboxService'
import { custodyRebindService } from '../../services/ssi/CustodyRebindService'
import { cardIssuerOf, holderActivityService } from '../../services/ssi/HolderActivityService'
import { classifyOfferFailure, isCommercialDocumentOffer } from '../../services/ssi/offerClassification'
import { redeemOfferIntoWallet, withTenantHolder } from '../../services/ssi/TenantHolder'
import { rootLogger } from '../../utils/pinoLogger'
import { PRODUCT_NAME } from '../../config/productEdition'

const logger = rootLogger.child({ module: 'WalletCredentialsController' })

type WalletAuthContext = AuthContext | 'unknown'

/** Who a card is from, the same before and after it is accepted. Cards with no organisation come from Credentis. */
function offerIssuerName(claims: Record<string, any>, row: { org_name?: string | null }): string {
  return String(claims.orgName || row.org_name || '').trim() || PRODUCT_NAME
}

interface PendingOffer {
  id: string
  sourceId?: string
  issuerName: string
  /** The organisation that sent the card, for its brand on bills and documents. */
  issuerTenantId?: string
  credentialType: string
  offerUri: string
  createdAt?: string
  sourceType?: string
  workflowRunId?: string
  status?: 'pending' | 'retrying' | 'accepted' | 'resolved'
  attemptCount?: number
  lastAttemptAt?: string
  lastError?: string
  title?: string
  body?: string
  claims?: Record<string, any>
  /** Finished items only: when it left the to-do list, and how. */
  resolvedAt?: string
  outcome?: FinishedOutcome
  /** The job behind a step, when there is one: where it is now. */
  runStatus?: string
  runStage?: string
}

/** Cleanup reasons that are bookkeeping, not something the person did: never shown under Done. */
/**
 * A card of a closed field job (its run reached COMPLETED or RECONCILED), once it was resolved or
 * accepted. Used on `w` and `run` in `finishedOffers`. Only field-job runs match: purchases and
 * school fees keep the Done window.
 */
const CLOSED_FIELD_JOB_CARD_SQL = `
  (w.resolved_at IS NOT NULL OR w.accepted_at IS NOT NULL)
  AND run.id IS NOT NULL
  AND (run.workflow_id LIKE '%field%' OR run.workflow_id LIKE '%fept%')
  AND (
    run.status = 'completed'
    OR UPPER(CASE WHEN json_valid(run.output) THEN json_extract(run.output, '$.workflowStage') END) IN ('COMPLETED', 'RECONCILED')
  )`

const HIDDEN_FINISH_REASONS = [
  'retired:%',
  'auto-resolved: superseded%',
  'expired: re-sent%',
  'resolved: identity credential already%',
  'resolved: actor credential already%',
]

interface PendingReceipt {
  receiptRowId: string
  paymentId?: string
  sourceId?: string
  credentialType: string
  offerUri: string
  sourceType?: string
  status?: 'pending' | 'retrying' | 'accepted' | 'resolved'
  amount?: number
  currency?: string
  merchant?: string
  merchantName?: string
  paymentLinkId?: string
  invoiceRef?: string
  quoteId?: string
  paymentUrl?: string
  metadata?: Record<string, any>
  issuedAt: string
}

interface PendingOfferRow {
  id: string
  source_id: string | null
  issuer_tenant_id?: string | null
  credential_type: string
  offer_uri: string
  title: string | null
  body: string | null
  metadata: string | null
  created_at: string | null
  source_type: string | null
  workflow_run_id: string | null
  attempt_count: number | null
  last_attempt_at: string | null
  last_error: string | null
  accepted_at: string | null
  resolved_at: string | null
  org_name?: string | null
}

/** Task-style rows that are rendered from their own tables, not as raw credential offers. */
const TASK_SOURCE_TYPES = [
  'workflow_assignment',
  'workflow_request_assignment',
  'ap_workflow_assignment',
  'requisition_stage_action',
  'workflow_stage_action',
]

function parseJson(raw: string | null | undefined): Record<string, any> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function normalizeOffer(raw?: string): { wrapper: string | null; inner: string | null } {
  if (!raw) return { wrapper: null, inner: null }

  let wrapper = raw
  for (let i = 0; i < 3; i++) {
    if (wrapper.startsWith('openid-credential-offer://') || wrapper.startsWith('openid-initiate-issuance://')) break
    try {
      const decoded = decodeURIComponent(wrapper)
      if (decoded === wrapper) break
      wrapper = decoded
    } catch {
      break
    }
  }

  let inner: string | null = null
  try {
    if (wrapper.startsWith('openid-credential-offer://') || wrapper.startsWith('openid-initiate-issuance://')) {
      const q = wrapper.split('?')[1] || ''
      const params = new URLSearchParams(q)
      inner = params.get('credential_offer_uri') || params.get('credential_offer_url') || params.get('request') || null
    } else if (wrapper.startsWith('http://') || wrapper.startsWith('https://')) {
      // Web-wallet wrappers (…/api/siop/initiateIssuance?credential_offer_uri=…) carry the real URI as a param.
      try {
        const url = new URL(wrapper)
        inner = url.searchParams.get('credential_offer_uri') || url.searchParams.get('credential_offer_url') || wrapper
      } catch {
        inner = wrapper
      }
    }
  } catch {
    inner = null
  }

  if (inner) {
    let candidate = inner
    for (let i = 0; i < 3; i++) {
      if (candidate.startsWith('http://') || candidate.startsWith('https://')) break
      try {
        const decoded = decodeURIComponent(candidate)
        if (decoded === candidate) break
        candidate = decoded
      } catch {
        break
      }
    }
    inner = candidate.startsWith('http://') || candidate.startsWith('https://') ? candidate : inner
  }

  return { wrapper, inner }
}

@Route('api/wallet/credentials')
@Tags('Wallet-Credentials')
export class WalletCredentialsController extends Controller {
  private resolveWalletContext(request: ExRequest): {
    walletTenantId?: string
    userId?: string
    authContext: WalletAuthContext
    orgRole?: string
    activeOrgTenantId?: string
  } {
    const reqUser = ((request as any).user || {}) as Record<string, any>
    const rawAuthContext = (request as any).authContext
    const authContext: WalletAuthContext =
      rawAuthContext === AuthContext.Org || rawAuthContext === AuthContext.Personal
        ? rawAuthContext
        : reqUser.orgRole
          ? AuthContext.Org
          : AuthContext.Personal
    const userId = (reqUser.id as string | undefined) || ((request as any).userId as string | undefined)
    const tokenTenantId = ((request as any).tenantId as string | undefined) || (reqUser.tenantId as string | undefined)
    const orgRole = reqUser.orgRole as string | undefined

    if (authContext !== AuthContext.Org) {
      return {
        walletTenantId: tokenTenantId || (reqUser.walletId as string | undefined),
        userId,
        authContext,
      }
    }

    // Org-context token: the inbox belongs to the person's own wallet, derived from their profile.
    if (!userId) {
      return { walletTenantId: undefined, userId: undefined, authContext, orgRole, activeOrgTenantId: tokenTenantId }
    }

    const db = DatabaseManager.getDatabase()
    const userRow = db.prepare('SELECT tenant_id as walletTenantId FROM ssi_users WHERE id = ? LIMIT 1').get(userId) as
      | { walletTenantId?: string }
      | undefined

    return {
      walletTenantId: userRow?.walletTenantId,
      userId,
      authContext,
      orgRole,
      activeOrgTenantId: tokenTenantId,
    }
  }

  /**
   * An old per-workflow role card that can no longer be accepted is replaced by the one staff
   * card for that person. Returns the staff-card offer, or null when this row is not a role card.
   */
  private async reissueExpiredRoleCard(
    db: ReturnType<typeof DatabaseManager.getDatabase>,
    tenantId: string,
    rawOffer: string,
    request: ExRequest,
  ): Promise<string | null> {
    try {
      const row = db
        .prepare(
          `SELECT id, metadata FROM wallet_pending_offers
           WHERE tenant_id = ? AND source_type = ? AND accepted_at IS NULL
             AND (offer_uri = ? OR offer_uri LIKE ?)
           ORDER BY datetime(created_at) DESC LIMIT 1`,
        )
        .get(tenantId, ORG_WORKFLOW_ACTOR_OFFER_SOURCE_TYPE, rawOffer, `%${rawOffer.slice(-60)}%`) as
        | { id: string; metadata?: string | null }
        | undefined
      if (!row) return null
      let meta: any = {}
      try {
        meta = row.metadata ? JSON.parse(row.metadata) : {}
      } catch {
        meta = {}
      }
      const orgTenantId = String(meta.orgTenantId || '')
      const userId = String(meta.userId || '')
      if (!orgTenantId || !userId) return null

      const { orgMembershipCredentialService } = await import('../../services/OrgMembershipCredentialService')
      const { EMPLOYEE_OFFER_SOURCE_TYPE } = await import('../../config/credentials/EmployeeVC')
      const result = await orgMembershipCredentialService.ensureEmployeeCredential({
        orgTenantId,
        userId,
        walletTenantId: tenantId,
        role: String(meta.role || meta.memberRole || 'employee'),
        source: 'membership',
        force: true,
        reason: 'offer_expired_auto_resend',
      })
      if (result.outcome !== 'offered' && result.outcome !== 'already_offered') {
        request.logger?.warn({ result }, 'Could not re-issue expired role card as a staff card')
        return null
      }
      const fresh = db
        .prepare(
          `SELECT offer_uri FROM wallet_pending_offers
           WHERE tenant_id = ? AND source_type = ? AND source_id = ? AND resolved_at IS NULL
           ORDER BY datetime(created_at) DESC LIMIT 1`,
        )
        .get(tenantId, EMPLOYEE_OFFER_SOURCE_TYPE, `${orgTenantId}:${userId}`) as { offer_uri?: string } | undefined
      if (!fresh?.offer_uri) return null
      db.prepare(
        `UPDATE wallet_pending_offers SET resolved_at = COALESCE(resolved_at, ?), last_error = 'expired: re-sent' WHERE id = ?`,
      ).run(new Date().toISOString(), row.id)
      return fresh.offer_uri
    } catch (error: any) {
      request.logger?.warn({ err: error?.message }, 'Re-issuing expired role card failed')
      return null
    }
  }

  /**
   * Employee offers expire when the issuer session is gone (restart, or the old 10-minute code).
   * Send a fresh EmployeeCredential for the same person and return its offer URI.
   */
  private async reissueExpiredEmployeeOffer(
    db: ReturnType<typeof DatabaseManager.getDatabase>,
    tenantId: string,
    rawOffer: string,
    request: ExRequest,
  ): Promise<string | null> {
    try {
      const row = db
        .prepare(
          `SELECT id, metadata FROM wallet_pending_offers
           WHERE tenant_id = ? AND source_type = ? AND accepted_at IS NULL
             AND (offer_uri = ? OR offer_uri LIKE ?)
           ORDER BY datetime(created_at) DESC LIMIT 1`,
        )
        .get(tenantId, EMPLOYEE_OFFER_SOURCE_TYPE, rawOffer, `%${rawOffer.slice(-60)}%`) as
        | { id: string; metadata?: string | null }
        | undefined
      if (!row) return null
      let meta: any = {}
      try {
        meta = row.metadata ? JSON.parse(row.metadata) : {}
      } catch {
        meta = {}
      }
      const orgTenantId = String(meta.orgTenantId || '')
      const userId = String(meta.userId || '')
      if (!orgTenantId || !userId) return null

      const now = new Date().toISOString()
      db.prepare(
        `UPDATE wallet_pending_offers SET resolved_at = COALESCE(resolved_at, ?), last_error = 'expired: re-sent' WHERE id = ?`,
      ).run(now, row.id)
      const reopen = () =>
        db
          .prepare(
            `UPDATE wallet_pending_offers SET resolved_at = NULL, last_error = 'expired: re-send failed' WHERE id = ?`,
          )
          .run(row.id)

      const { orgMembershipCredentialService } = await import('../../services/OrgMembershipCredentialService')
      const result = await orgMembershipCredentialService
        .ensureEmployeeCredential({
          orgTenantId,
          userId,
          walletTenantId: tenantId,
          role: String(meta.role || meta.memberRole || 'employee'),
          department: meta.department ? String(meta.department) : undefined,
          source: meta.source === 'onboarding' || meta.source === 'internal_contact' ? meta.source : 'membership',
        })
        .catch((error: any) => ({ outcome: 'failed', error: error?.message }) as any)
      if (result.outcome !== 'offered' && result.outcome !== 'already_offered') {
        reopen()
        request.logger?.warn({ result }, 'Could not re-issue expired employee credential')
        return null
      }
      const fresh = db
        .prepare(
          `SELECT offer_uri FROM wallet_pending_offers
           WHERE tenant_id = ? AND source_type = ? AND source_id = ? AND resolved_at IS NULL AND id != ?
           ORDER BY datetime(created_at) DESC LIMIT 1`,
        )
        .get(tenantId, EMPLOYEE_OFFER_SOURCE_TYPE, `${orgTenantId}:${userId}`, row.id) as
        | { offer_uri?: string }
        | undefined
      if (!fresh?.offer_uri) reopen()
      return fresh?.offer_uri || null
    } catch (error: any) {
      request.logger?.warn({ err: error?.message }, 'Re-issuing expired employee credential failed')
      return null
    }
  }

  /**
   * Platform identity cards stay in the inbox until accepted. If the issuer session is gone
   * or the offer cannot be claimed, send a fresh one and return its offer URI.
   */
  private async reissueExpiredPlatformIdentity(
    db: ReturnType<typeof DatabaseManager.getDatabase>,
    tenantId: string,
    rawOffer: string,
    request: ExRequest,
  ): Promise<string | null> {
    try {
      const row = db
        .prepare(
          `SELECT id, metadata FROM wallet_pending_offers
           WHERE tenant_id = ? AND source_type = ? AND accepted_at IS NULL
             AND (offer_uri = ? OR offer_uri LIKE ?)
           ORDER BY datetime(created_at) DESC LIMIT 1`,
        )
        .get(tenantId, PLATFORM_IDENTITY_OFFER_SOURCE_TYPE, rawOffer, `%${rawOffer.slice(-60)}%`) as
        | { id: string; metadata?: string | null }
        | undefined
      if (!row) return null
      let meta: any = {}
      try {
        meta = row.metadata ? JSON.parse(row.metadata) : {}
      } catch {
        meta = {}
      }
      const now = new Date().toISOString()
      db.prepare(
        `UPDATE wallet_pending_offers SET resolved_at = COALESCE(resolved_at, ?), last_error = 'expired: re-sent' WHERE id = ?`,
      ).run(now, row.id)
      // queueOffer skips a new card while an open one exists, so the old card is closed first and
      // reopened when no fresh offer could be made: the person never loses the card.
      const reopen = () =>
        db
          .prepare(
            `UPDATE wallet_pending_offers SET resolved_at = NULL, last_error = 'expired: re-send failed' WHERE id = ?`,
          )
          .run(row.id)

      const { SSIAuthService } = await import('../../services/SSIAuthService')
      const ssiAuthService = container.resolve(SSIAuthService)
      const displayName = meta.displayName ? String(meta.displayName) : undefined
      const freshUri = await ssiAuthService.reissuePlatformIdentityOffer(tenantId, displayName).catch((error: any) => {
        request.logger?.warn({ err: error?.message }, 'Platform identity re-issue threw')
        return undefined
      })
      if (!freshUri) {
        reopen()
        request.logger?.warn({ tenantId }, 'Could not re-issue platform identity')
        return null
      }
      const fresh = db
        .prepare(
          `SELECT offer_uri FROM wallet_pending_offers
           WHERE tenant_id = ? AND source_type = ? AND resolved_at IS NULL AND id != ?
           ORDER BY datetime(created_at) DESC LIMIT 1`,
        )
        .get(tenantId, PLATFORM_IDENTITY_OFFER_SOURCE_TYPE, row.id) as { offer_uri?: string } | undefined
      if (!fresh?.offer_uri) reopen()
      return fresh?.offer_uri || freshUri
    } catch (error: any) {
      request.logger?.warn({ err: error?.message }, 'Re-issuing platform identity failed')
      return null
    }
  }

  /** Items resolved within the last `days` days, newest first, one per source. */
  private finishedOffers(tenantId: string, days: number): PendingOffer[] {
    const db = DatabaseManager.getDatabase()
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
    const rows = db
      .prepare(
        `
        SELECT w.id, w.source_type, w.source_id, w.credential_type, w.offer_uri, w.title, w.body, w.metadata,
               w.created_at, w.workflow_run_id, w.accepted_at, w.resolved_at, w.last_error,
               o.name AS org_name, COALESCE(wr.status, req.status) AS request_status,
               run.status AS run_status,
               CASE WHEN json_valid(run.output) THEN json_extract(run.output, '$.workflowStage') END AS run_stage
        FROM wallet_pending_offers w
        LEFT JOIN organizations o ON o.tenant_id = w.issuer_tenant_id
        LEFT JOIN workflow_requests wr ON w.source_type = 'workflow_request_assignment' AND wr.id = w.source_id
        LEFT JOIN requests req ON w.source_type = 'workflow_stage_action'
          AND (req.id = w.source_id OR w.source_id LIKE req.id || ':delegation:%')
        LEFT JOIN workflow_runs run ON run.id = w.workflow_run_id
        WHERE w.tenant_id = ?
          AND (
            (w.resolved_at IS NOT NULL AND julianday(w.resolved_at) >= julianday(?))
            -- A closed field job is proof of the worker's work: its cards stay under Done whatever the window.
            OR (${CLOSED_FIELD_JOB_CARD_SQL})
          )
          ${HIDDEN_FINISH_REASONS.map(() => "AND COALESCE(w.last_error, '') NOT LIKE ?").join('\n          ')}
        ORDER BY julianday(w.resolved_at) DESC
        LIMIT 200
      `,
      )
      .all(tenantId, since, ...HIDDEN_FINISH_REASONS) as Array<Record<string, any>>

    const seen = new Set<string>()
    const out: PendingOffer[] = []
    for (const row of rows) {
      const key = `${row.source_type || ''}|${row.source_id || row.id}`
      if (seen.has(key)) continue
      seen.add(key)
      const claims = parseJson(row.metadata)
      const sourceType = String(row.source_type || '')
      out.push({
        id: row.id,
        sourceId: row.source_id || undefined,
        issuerName: offerIssuerName(claims, row),
        credentialType: row.credential_type || 'VerifiableCredential',
        offerUri: row.offer_uri || '',
        createdAt: row.created_at || undefined,
        sourceType: sourceType || undefined,
        workflowRunId: row.workflow_run_id || undefined,
        status: 'resolved',
        attemptCount: 0,
        title: row.title || undefined,
        body: row.body || undefined,
        claims,
        resolvedAt: row.resolved_at || undefined,
        outcome: finishedOutcome({
          sourceType,
          lastError: row.last_error,
          acceptedAt: row.accepted_at,
          requestStatus: row.request_status,
        }),
        runStatus: row.run_status || undefined,
        runStage: row.run_stage ? String(row.run_stage).toUpperCase() : undefined,
      })
    }
    return out
  }

  /** How long finished items stay under Done for this person, for one inbox. */
  @Get('/inbox-preferences')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async getInboxPreferences(
    @Request() request: ExRequest,
    @Query() scope?: string,
  ): Promise<InboxPreferences> {
    const { ownerTenantId, inboxScope } = this.inboxPreferenceTarget(request, scope)
    return inboxPreferenceService.get(ownerTenantId, inboxScope)
  }

  @Put('/inbox-preferences')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async setInboxPreferences(
    @Request() request: ExRequest,
    @Body() body: { scope?: string; doneDays: number },
  ): Promise<InboxPreferences> {
    const { ownerTenantId, inboxScope } = this.inboxPreferenceTarget(request, body?.scope)
    try {
      return inboxPreferenceService.set(ownerTenantId, inboxScope, Number(body?.doneDays))
    } catch (error: any) {
      throw new StatusException(error?.message || 'Invalid inbox preference', 400)
    }
  }

  /** Items this person opened in one inbox, and when they last looked at it: the same on every device. */
  @Get('/inbox-read-state')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async getInboxReadState(
    @Request() request: ExRequest,
    @Query() scope?: string,
  ): Promise<InboxReadState> {
    const { ownerTenantId, inboxScope } = this.inboxPreferenceTarget(request, scope)
    return inboxPreferenceService.getReadState(ownerTenantId, inboxScope)
  }

  @Post('/inbox-read-state')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async updateInboxReadState(
    @Request() request: ExRequest,
    @Body() body: { scope?: string; readKeys?: string[]; unreadKeys?: string[]; lastSeenAt?: string },
  ): Promise<InboxReadState> {
    const { ownerTenantId, inboxScope } = this.inboxPreferenceTarget(request, body?.scope)
    try {
      return inboxPreferenceService.updateReadState(ownerTenantId, inboxScope, body || {})
    } catch (error: any) {
      throw new StatusException(error?.message || 'Invalid inbox read state', 400)
    }
  }

  /** Welcome screens, getting-started guide and section tips this person finished: the same on every device. */
  @Get('/guides')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async getGuideProgress(@Request() request: ExRequest): Promise<GuideProgress> {
    return guideProgressService.get(this.guideOwner(request))
  }

  @Put('/guides/{key}')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async setGuideProgress(
    @Request() request: ExRequest,
    @Path() key: string,
    @Body() body: { status: 'done' | 'dismissed' | 'reset' },
  ): Promise<GuideProgress> {
    const owner = this.guideOwner(request)
    try {
      if (key === 'guide_mode') return guideProgressService.setMode(owner, body?.status !== 'dismissed')
      return guideProgressService.set(owner, key, body?.status)
    } catch (error: any) {
      throw new StatusException(error?.message || 'Invalid guide update', 400)
    }
  }

  /** Starts this person's practice job, or returns the one already open. */
  @Post('/practice-job')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async startPracticeJob(
    @Request() request: ExRequest,
    @Body() body: { orgTenantId: string },
  ): Promise<PracticeJobResult> {
    const orgTenantId = String(body?.orgTenantId || '').trim()
    if (!orgTenantId) throw new StatusException('Choose an organisation', 400)
    try {
      return await practiceJobService.start(this.guideOwner(request), orgTenantId)
    } catch (error: any) {
      throw new StatusException(error?.message || 'The practice job could not be started', 400)
    }
  }

  /** Cancels this person's open practice job. */
  @Delete('/practice-job')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async cancelPracticeJob(
    @Request() request: ExRequest,
    @Query() orgTenantId: string,
  ): Promise<{ cancelled: boolean }> {
    if (!String(orgTenantId || '').trim()) throw new StatusException('Choose an organisation', 400)
    try {
      return practiceJobService.cancel(this.guideOwner(request), orgTenantId)
    } catch (error: any) {
      throw new StatusException(error?.message || 'The practice job could not be cancelled', 400)
    }
  }

  /** Which getting-started steps this account has really finished. */
  @Get('/getting-started')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async getGettingStarted(@Request() request: ExRequest): Promise<GettingStartedStatus> {
    return gettingStartedService.status(this.guideOwner(request))
  }

  private guideOwner(request: ExRequest): string {
    const { walletTenantId } = this.resolveWalletContext(request)
    if (!walletTenantId) throw new StatusException('Unauthorized', 401)
    return walletTenantId
  }

  /** Account-wide holder choices, such as saving new cards without a tap. */
  @Get('/holder-settings')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async getHolderSettings(@Request() request: ExRequest): Promise<HolderSettings> {
    return holderSettingsService.get(this.guideOwner(request))
  }

  @Put('/holder-settings')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async setHolderSettings(
    @Request() request: ExRequest,
    @Body() body: { autoSaveCards: boolean },
  ): Promise<HolderSettings> {
    const owner = this.guideOwner(request)
    try {
      return holderSettingsService.set(owner, body)
    } catch (error: any) {
      throw new StatusException(error?.message || 'Invalid setting', 400)
    }
  }

  /**
   * Saves waiting card offers when the person turned that on. Uses the same path as a tap on
   * "Accept", so custody, dedupe and the audit trail are identical. A bad offer stays for a manual
   * decision and is not retried. A network failure is tried again on the next inbox open.
   */
  private async autoSaveCards(request: ExRequest, walletTenantId: string): Promise<void> {
    let candidates: Array<{ id: string; offerUri: string }> = []
    try {
      candidates = holderSettingsService.autoSaveCandidates(walletTenantId)
    } catch (error: any) {
      request.logger?.warn({ err: error?.message }, 'Could not read cards to save automatically')
      return
    }
    for (const candidate of candidates) {
      ;(request as any).__autoSaving = true
      try {
        await this.acceptOffer(request, { offerUri: candidate.offerUri })
      } catch (error: any) {
        const message = String(error?.message || 'could not save')
        if (classifyOfferFailure(message).unreachable) {
          holderSettingsService.releaseAutoSaveClaim(candidate.id)
        } else {
          holderSettingsService.markAutoSaveFailed(candidate.id, message)
        }
        request.logger?.info({ offerId: candidate.id, err: error?.message }, 'Card left for a manual decision')
      } finally {
        ;(request as any).__autoSaving = false
      }
    }
    // A failed save above must not change the status of this inbox read.
    if (candidates.length) this.setStatus(200)
  }

  /** The person's own wallet owns the setting. An organisation inbox needs a sign-in to that organisation. */
  private inboxPreferenceTarget(request: ExRequest, scope?: string): { ownerTenantId: string; inboxScope: string } {
    const context = this.resolveWalletContext(request)
    if (!context.walletTenantId) throw new StatusException('Unauthorized', 401)
    const wanted = String(scope || 'personal').trim() || 'personal'
    if (wanted !== 'personal' && wanted !== context.activeOrgTenantId) {
      throw new StatusException('Sign in to that organisation to change its inbox', 403)
    }
    return { ownerTenantId: context.walletTenantId, inboxScope: wanted }
  }

  private markOfferResolved(rowId: string, reason: string): void {
    const db = DatabaseManager.getDatabase()
    const now = new Date().toISOString()
    db.prepare(
      `
      UPDATE wallet_pending_offers
      SET resolved_at = COALESCE(resolved_at, @now),
          last_attempt_at = @now,
          last_error = CASE WHEN last_error IS NULL OR last_error = '' THEN @reason ELSE last_error END
      WHERE id = @id
    `,
    ).run({ id: rowId, now, reason })
  }

  /**
   * Whether this sign-in is the wallet a WhatsApp (or other) inbox link was sent to.
   * Does not return the card. Another saved sign-in on the same phone asks the same question.
   */
  @Get('/inbox-item/{itemId}')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async inboxItemHolder(
    @Request() request: ExRequest,
    @Path() itemId: string,
  ): Promise<{ mine: boolean; holder: 'personal' | 'none' }> {
    if (!/^[A-Za-z0-9._:-]{1,200}$/.test(itemId)) return { mine: false, holder: 'none' }
    const context = this.resolveWalletContext(request)
    const walletTenantId = context.walletTenantId
    if (!walletTenantId) {
      this.setStatus(401)
      throw new Error('Unauthorized')
    }
    const row = DatabaseManager.getDatabase()
      .prepare('SELECT tenant_id AS tenantId FROM wallet_pending_offers WHERE id = ?')
      .get(itemId) as { tenantId?: string } | undefined
    if (!row?.tenantId) return { mine: false, holder: 'none' }
    // Only the wallet the card was queued to. Another member of the same organisation is not that person.
    if (row.tenantId === walletTenantId) return { mine: true, holder: 'personal' }
    return { mine: false, holder: 'none' }
  }

  /**
   * Everything waiting in the holder's wallet inbox: credential offers (identity, receipts,
   * actor credentials …) and workflow task cards.
   */
  @Get('/pending-offers')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async getPendingOffers(
    @Request() request: ExRequest,
    @Query() doneSinceDays?: number,
    @Query() status?: string,
  ): Promise<{ offers: PendingOffer[]; doneSinceDays: number; counts: { open: number; done: number } }> {
    const baseAgent = container.resolve(Agent as unknown as new (...args: any[]) => Agent<RestMultiTenantAgentModules>)
    const context = this.resolveWalletContext(request)
    // `?holder=organization` with an organisation sign-in reads the organisation's own records
    // (site inspection, completion). Without it an organisation sign-in still reads the person's.
    const wantsOrgHolder = String((request.query as any)?.holder || '') === 'organization'
    if (wantsOrgHolder) {
      // Only the people who run the organisation hold its records.
      if (context.authContext !== AuthContext.Org || !['owner', 'admin'].includes(String(context.orgRole || ''))) {
        return { offers: [], doneSinceDays: clampDoneDays(doneSinceDays), counts: { open: 0, done: 0 } }
      }
    }
    const tenantId = wantsOrgHolder ? context.activeOrgTenantId : context.walletTenantId

    if (!tenantId) {
      this.setStatus(401)
      throw new Error('Unauthorized')
    }

    const offers: PendingOffer[] = []
    const db = DatabaseManager.getDatabase()
    const nowIso = new Date().toISOString()
    custodyRebindService.scheduleRebind(tenantId)

    if (!wantsOrgHolder) await this.autoSaveCards(request, tenantId)

    // Same leave window or the same expense offered more than once: keep one card.
    try {
      const { platformRequestService } = await import('../../services/PlatformRequestService')
      platformRequestService.collapseDuplicateApprovalOffers()
    } catch (dedupeErr: any) {
      request.logger?.warn({ err: dedupeErr?.message }, 'Could not collapse duplicate approval offers')
    }

    try {
      const queuedRows = db
        .prepare(
          `
          SELECT w.id, w.source_id, w.credential_type, w.offer_uri, w.title, w.body, w.metadata, w.created_at,
                 w.source_type, w.workflow_run_id, w.attempt_count, w.last_attempt_at, w.last_error,
                 w.accepted_at, w.resolved_at, w.issuer_tenant_id, o.name AS org_name
          FROM wallet_pending_offers w
          LEFT JOIN organizations o ON o.tenant_id = w.issuer_tenant_id
          WHERE w.tenant_id = ?
            AND COALESCE(w.source_type, '') NOT IN (${TASK_SOURCE_TYPES.map(() => '?').join(', ')})
            AND w.resolved_at IS NULL
          ORDER BY w.created_at DESC
          LIMIT 200
        `,
        )
        .all(tenantId, ...TASK_SOURCE_TYPES) as PendingOfferRow[]

      // Wallet contents decide whether identity offers are still needed.
      let walletTypes: string[][] = []
      try {
        const tenantAgent = await baseAgent.modules.tenants.getTenantAgent({ tenantId })
        try {
          const w3cService = tenantAgent.dependencyManager.resolve(W3cCredentialService)
          const records = await w3cService.getAllCredentialRecords(tenantAgent.context)
          walletTypes = records.map((record: any) => {
            const direct = record?.credential?.type || []
            const vc = record?.credential?.vc?.type || []
            return [...direct, ...vc].filter(Boolean).map(String)
          })
        } finally {
          await tenantAgent.endSession()
        }
      } catch (walletErr: any) {
        request.logger?.warn({ err: walletErr?.message, tenantId }, 'Could not read wallet contents for inbox dedupe')
      }
      const walletHas = (type: string) => walletTypes.some((types) => types.includes(type))
      const hasPlatformIdentityInWallet = walletHas(PLATFORM_IDENTITY_VC_TYPE) || walletHas('PlatformIdentityVC')

      for (const row of queuedRows) {
        const credentialType = row.credential_type || 'VerifiableCredential'
        const claims = parseJson(row.metadata)

        // GenericID is retired from holder onboarding.
        if (credentialType.includes('GenericID')) {
          this.markOfferResolved(row.id, 'retired: GenericID onboarding')
          continue
        }

        const isPlatformIdentity = credentialType.includes('PlatformIdentity')
        if (isPlatformIdentity && hasPlatformIdentityInWallet) {
          this.markOfferResolved(row.id, 'resolved: identity credential already in wallet')
          continue
        }

        // Actor credentials: if the wallet already holds one with the same scope fingerprint the
        // offer is done; otherwise keep it pending even when the issuer-side offer expired (the
        // organization can re-offer from Setup → Workflow Actors).
        if (row.source_type === ORG_WORKFLOW_ACTOR_OFFER_SOURCE_TYPE && claims.fingerprint) {
          const accepted = db
            .prepare(
              `
              SELECT id FROM wallet_pending_offers
              WHERE tenant_id = ? AND source_type = ? AND accepted_at IS NOT NULL
                AND json_extract(metadata, '$.fingerprint') = ?
              LIMIT 1
            `,
            )
            .get(tenantId, ORG_WORKFLOW_ACTOR_OFFER_SOURCE_TYPE, claims.fingerprint) as { id?: string } | undefined
          if (accepted?.id) {
            this.markOfferResolved(row.id, 'resolved: actor credential already accepted')
            continue
          }
        }

        // Keep the card until the person accepts it. Probing the offer here used to
        // hide a still-valid platform identity card when issuer metadata failed to load.
        let status: PendingOffer['status'] = row.last_error ? 'retrying' : 'pending'

        offers.push({
          id: row.id,
          sourceId: row.source_id || undefined,
          issuerName: offerIssuerName(claims, row),
          issuerTenantId: row.issuer_tenant_id || undefined,
          credentialType,
          offerUri: row.offer_uri,
          createdAt: row.created_at || undefined,
          sourceType: row.source_type || undefined,
          workflowRunId: row.workflow_run_id || undefined,
          status,
          attemptCount: row.attempt_count || 0,
          lastAttemptAt: row.last_attempt_at || undefined,
          lastError: row.last_error || undefined,
          title: row.title || undefined,
          body: row.body || undefined,
          claims,
        })
      }

      // ── Field / workflow assignments: only while the run is still ASSIGNED ────────────────
      try {
        const assignmentRows = db
          .prepare(
            `
            SELECT id, source_type, source_id, credential_type, title, body, metadata, created_at, workflow_run_id
            FROM wallet_pending_offers
            WHERE tenant_id = ? AND source_type = 'workflow_assignment' AND resolved_at IS NULL
            ORDER BY created_at DESC
            LIMIT 100
          `,
          )
          .all(tenantId) as Array<
          Pick<
            PendingOfferRow,
            | 'id'
            | 'source_type'
            | 'source_id'
            | 'credential_type'
            | 'title'
            | 'body'
            | 'metadata'
            | 'created_at'
            | 'workflow_run_id'
          >
        >

        const seenRunIds = new Set<string>()
        for (const aRow of assignmentRows) {
          const meta = parseJson(aRow.metadata)
          const workflowRunId = String(aRow.workflow_run_id || aRow.source_id || meta.workflowRunId || '')
          let runStage = String(meta.workflowStage || 'ASSIGNED').toUpperCase()

          const run = workflowRunId
            ? (db.prepare('SELECT status, output FROM workflow_runs WHERE id = ? LIMIT 1').get(workflowRunId) as
                | { status: string | null; output: string | null }
                | undefined)
            : undefined
          const output = parseJson(run?.output)
          if (typeof output.workflowStage === 'string' && output.workflowStage.trim()) {
            runStage = output.workflowStage.toUpperCase()
          }

          const runStatus = String(run?.status || '').toLowerCase()
          const actionable = runStage === 'ASSIGNED' && (!run || ['pending', 'running', 'paused'].includes(runStatus))
          if (!actionable) {
            this.markOfferResolved(aRow.id, 'auto-resolved: workflow no longer ASSIGNED')
            continue
          }
          if (workflowRunId) {
            if (seenRunIds.has(workflowRunId)) {
              this.markOfferResolved(aRow.id, 'auto-resolved: superseded duplicate assignment')
              continue
            }
            seenRunIds.add(workflowRunId)
          }

          offers.push({
            id: aRow.id,
            issuerName:
              meta.orgName || (meta.orgTenantId ? `Org: ${String(meta.orgTenantId).slice(0, 8)}` : 'Field Dispatcher'),
            credentialType: aRow.credential_type || 'FieldTask',
            offerUri: '',
            createdAt: aRow.created_at || undefined,
            sourceType: 'workflow_assignment',
            workflowRunId: workflowRunId || undefined,
            status: 'pending',
            attemptCount: 0,
            title: aRow.title || meta.plainLanguageTitle || `Assigned Task: ${meta.poNumber || aRow.source_id}`,
            body: aRow.body || `Current stage: ${runStage} | ${meta.location || 'Field site'}`,
            claims: { ...meta, workflowRunId: workflowRunId || meta.workflowRunId, workflowStage: runStage },
          })
        }
      } catch (assignmentErr: any) {
        request.logger?.warn({ err: assignmentErr?.message }, 'workflow_assignment cards unavailable')
      }

      // ── Approval assignments: only while the workflow request is pending ───────────────────
      try {
        const requestRows = db
          .prepare(
            `
            SELECT wpo.id, wpo.source_id, wpo.offer_uri, wpo.title, wpo.body, wpo.metadata, wpo.created_at,
                   wr.status AS request_status, wr.request_type, wr.payload, wr.target_org_tenant_id, wr.assignee_role
            FROM wallet_pending_offers wpo
            LEFT JOIN workflow_requests wr ON wr.id = wpo.source_id
            WHERE wpo.tenant_id = ? AND wpo.source_type = 'workflow_request_assignment' AND wpo.resolved_at IS NULL
            ORDER BY wpo.created_at DESC
            LIMIT 100
          `,
          )
          .all(tenantId) as Array<{
          id: string
          source_id: string | null
          offer_uri: string | null
          title: string | null
          body: string | null
          metadata: string | null
          created_at: string | null
          request_status: string | null
          request_type: string | null
          payload: string | null
          target_org_tenant_id: string | null
          assignee_role: string | null
        }>

        for (const row of requestRows) {
          const requestId = String(row.source_id || '').trim()
          const requestStatus = String(row.request_status || '').toLowerCase()
          if (!requestId || requestStatus !== 'pending') {
            this.markOfferResolved(row.id, 'auto-resolved: workflow request not pending')
            continue
          }
          const metadataClaims = parseJson(row.metadata)
          const payloadClaims = parseJson(row.payload)
          offers.push({
            id: row.id,
            sourceId: requestId,
            issuerName: 'Organization Approval',
            credentialType: 'WorkflowRequestApproval',
            offerUri: row.offer_uri || `workflow-request://${encodeURIComponent(requestId)}`,
            createdAt: row.created_at || undefined,
            sourceType: 'workflow_request_assignment',
            status: 'pending',
            attemptCount: 0,
            title: row.title || `Approval Request: ${row.request_type || 'workflow'}`,
            body: row.body || 'You have an approval request assigned to you.',
            claims: {
              ...payloadClaims,
              ...metadataClaims,
              requestId,
              requestType: row.request_type || metadataClaims.requestType,
              targetOrgTenantId: row.target_org_tenant_id || metadataClaims.targetOrgTenantId,
              assigneeRole: row.assignee_role || metadataClaims.assigneeRole,
              requestStatus,
            },
          })
        }
      } catch (requestErr: any) {
        request.logger?.warn({ err: requestErr?.message }, 'workflow_request_assignment cards unavailable')
      }

      // ── AP / AR workflow actions: only while the transaction still needs this actor ───────
      try {
        const apRows = db
          .prepare(
            `
            SELECT wpo.id, wpo.source_id, wpo.offer_uri, wpo.title, wpo.body, wpo.metadata, wpo.created_at,
                   tx.status AS tx_status, tx.required_action, tx.required_proof_type, tx.required_actor_tenant_id,
                   tx.collector_tenant_id, tx.payer_tenant_id
            FROM wallet_pending_offers wpo
            LEFT JOIN ar_ap_workflow_transactions tx ON tx.id = wpo.source_id
            WHERE wpo.tenant_id = ? AND wpo.source_type = 'ap_workflow_assignment' AND wpo.resolved_at IS NULL
            ORDER BY wpo.created_at DESC
            LIMIT 100
          `,
          )
          .all(tenantId) as Array<Record<string, any>>

        for (const row of apRows) {
          const transactionId = String(row.source_id || '').trim()
          if (!transactionId) continue
          const status = String(row.tx_status || '').toLowerCase()
          const requiredAction = String(row.required_action || '').trim()
          const requiredActorTenant = String(row.required_actor_tenant_id || '').trim()
          if (
            !requiredAction ||
            ['completed', 'cancelled'].includes(status) ||
            (requiredActorTenant && requiredActorTenant !== tenantId)
          ) {
            db.prepare(
              `UPDATE wallet_pending_offers SET resolved_at = COALESCE(resolved_at, ?), accepted_at = COALESCE(accepted_at, ?), last_attempt_at = ? WHERE id = ?`,
            ).run(nowIso, nowIso, nowIso, row.id)
            continue
          }
          const metadataClaims = parseJson(row.metadata)
          offers.push({
            id: row.id,
            sourceId: transactionId,
            issuerName: 'AP Workflow Coordinator',
            credentialType: 'WorkflowActionAssignment',
            offerUri: row.offer_uri || `ap-workflow://${encodeURIComponent(transactionId)}`,
            createdAt: row.created_at || undefined,
            sourceType: 'ap_workflow_assignment',
            status: 'pending',
            attemptCount: 0,
            title: row.title || 'AP Workflow Action Required',
            body: row.body || `Action '${requiredAction}' is waiting for you.`,
            claims: {
              ...metadataClaims,
              requestType: 'ap_workflow',
              workflowType: 'ap_trust_workflow',
              transactionId,
              requiredAction,
              requiredProofType: row.required_proof_type || metadataClaims.requiredProofType,
              targetOrgTenantId: metadataClaims.targetOrgTenantId || row.collector_tenant_id || row.payer_tenant_id,
            },
          })
        }
      } catch (apErr: any) {
        request.logger?.debug({ err: apErr?.message }, 'ap_workflow_assignment cards unavailable')
      }

      // Stage tasks (requisitions, fees, AP/AR, FEPT, department, platform requests) including
      // cards copied to delegates. They are not credential offers.
      try {
        const stageRows = db
          .prepare(
            `
            SELECT id, source_type, source_id, credential_type, offer_uri, title, body, metadata, created_at
            FROM wallet_pending_offers
            WHERE tenant_id = ?
              AND source_type IN ('requisition_stage_action', 'workflow_stage_action')
              AND resolved_at IS NULL
            ORDER BY created_at DESC
            LIMIT 100
          `,
          )
          .all(tenantId) as Array<Record<string, any>>

        for (const row of stageRows) {
          const claims = parseJson(row.metadata)
          offers.push({
            id: row.id,
            sourceId: row.source_id || undefined,
            issuerName:
              claims.orgName ||
              (claims.targetOrgTenantId ? `Org: ${String(claims.targetOrgTenantId).slice(0, 8)}` : 'Organization'),
            credentialType: row.credential_type || 'WorkflowStageAction',
            offerUri: row.offer_uri || '',
            createdAt: row.created_at || undefined,
            sourceType: row.source_type || undefined,
            status: 'pending',
            attemptCount: 0,
            title: row.title || 'Workflow stage action',
            body: row.body || undefined,
            claims,
          })
        }
      } catch (stageErr: any) {
        request.logger?.warn({ err: stageErr?.message }, 'workflow stage cards unavailable')
      }

      // Finished items stay under Done for the person's chosen window, so a step or card that
      // was dealt with does not just vanish.
      const scope = wantsOrgHolder && context.activeOrgTenantId ? context.activeOrgTenantId : 'personal'
      const windowDays =
        doneSinceDays === undefined || doneSinceDays === null
          ? inboxPreferenceService.get(context.walletTenantId || tenantId, scope).doneDays
          : clampDoneDays(doneSinceDays)
      const openCount = offers.length
      let finished: PendingOffer[] = []
      try {
        finished = this.finishedOffers(tenantId, windowDays)
      } catch (finishedErr: any) {
        request.logger?.warn({ err: finishedErr?.message }, 'finished inbox items unavailable')
      }
      // Counts are the one source for "waiting for you": finished items never count as open.
      const counts = { open: openCount, done: finished.length }
      const statusWanted = String(status || '')
        .trim()
        .toLowerCase()
      const openOnly = ['open', 'pending'].includes(statusWanted)
      // `status=done`: only the finished items (Home's Completed list reads these, not the open cards).
      if (statusWanted === 'done') return { offers: finished, doneSinceDays: windowDays, counts }
      if (!openOnly) offers.push(...finished)

      return { offers, doneSinceDays: windowDays, counts }
    } catch (error: any) {
      request.logger?.error({ err: error.message }, 'Failed to get pending offers')
      throw error
    }
  }

  /**
   * Dismiss a pending inbox card for the authenticated wallet.
   */
  @Delete('/offers/{offerId}')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async dismissOffer(
    @Path() offerId: string,
    @Request() request: ExRequest,
  ): Promise<{ success: boolean; dismissed: boolean }> {
    const context = this.resolveWalletContext(request)
    const tenantId = context.walletTenantId
    if (!tenantId) {
      this.setStatus(401)
      throw new Error('Unauthorized')
    }

    const db = DatabaseManager.getDatabase()
    const nowIso = new Date().toISOString()
    const result = db
      .prepare(
        `
        UPDATE wallet_pending_offers
        SET resolved_at = COALESCE(resolved_at, ?),
            last_attempt_at = ?,
            last_error = CASE WHEN last_error IS NULL OR last_error = '' THEN 'dismissed_by_user' ELSE last_error END
        WHERE id = ? AND tenant_id = ? AND resolved_at IS NULL
      `,
      )
      .run(nowIso, nowIso, offerId, tenantId)

    return { success: true, dismissed: (result.changes || 0) > 0 }
  }

  /**
   * Credential offers not yet accepted: payment receipts (ack_payment_receipts) plus queued
   * workflow/contact offers (wallet_pending_offers). The holder accepts each explicitly.
   */
  @Get('/pending-receipts')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async getPendingReceipts(@Request() request: ExRequest): Promise<{ pendingReceipts: PendingReceipt[] }> {
    const context = this.resolveWalletContext(request)
    const tenantId = context.walletTenantId
    if (!tenantId) {
      this.setStatus(401)
      throw new Error('Unauthorized')
    }

    const db = DatabaseManager.getDatabase()
    const pendingReceipts: PendingReceipt[] = []

    try {
      const receiptRows = db
        .prepare(
          `
          SELECT apr.id AS receipt_row_id, apr.payment_id, apr.credential_type, apr.credential_offer_url,
                 apr.issued_at, ap.amount, ap.currency, ap.invoice_id, ap.metadata AS payment_metadata
          FROM ack_payment_receipts apr
          JOIN ack_payments ap ON apr.payment_id = ap.id
          WHERE ap.tenant_id = ? AND apr.credential_offer_url IS NOT NULL AND apr.resolved_at IS NULL
          ORDER BY apr.issued_at DESC
        `,
        )
        .all(tenantId) as Array<Record<string, any>>

      for (const r of receiptRows) {
        const metadata = parseJson(r.payment_metadata)
        pendingReceipts.push({
          receiptRowId: r.receipt_row_id,
          paymentId: r.payment_id ?? undefined,
          credentialType: r.credential_type || 'ReceiptVC',
          offerUri: r.credential_offer_url,
          sourceType: 'payment',
          status: 'pending',
          amount: r.amount ?? undefined,
          currency: r.currency ?? undefined,
          merchant: typeof metadata.merchantTenantId === 'string' ? metadata.merchantTenantId : undefined,
          invoiceRef: String(r.invoice_id || metadata.invoiceRef || '').trim() || undefined,
          metadata,
          issuedAt: r.issued_at,
        })
      }
    } catch (receiptErr: any) {
      logger.error({ err: receiptErr }, 'Could not load payment receipt offers')
      throw receiptErr
    }

    const queuedRows = db
      .prepare(
        `
        SELECT id, credential_type, offer_uri, created_at, source_id, source_type, metadata
        FROM wallet_pending_offers
        WHERE tenant_id = ? AND resolved_at IS NULL
          AND COALESCE(source_type, '') NOT IN ('payment_link', ${TASK_SOURCE_TYPES.map(() => '?').join(', ')})
        ORDER BY created_at DESC
      `,
      )
      .all(tenantId, ...TASK_SOURCE_TYPES) as Array<Record<string, any>>

    for (const r of queuedRows) {
      if (!r.offer_uri) continue
      // Only commercial documents belong here. Identity, staff and role cards are already in
      // pending-offers; listing them again showed them as phantom "Receipt: Payment" items.
      if (!isCommercialDocumentOffer(r.source_type, r.credential_type)) continue
      const metadata = parseJson(r.metadata)
      pendingReceipts.push({
        receiptRowId: r.id,
        sourceId: r.source_id ?? undefined,
        credentialType: r.credential_type || 'VerifiableCredential',
        offerUri: r.offer_uri,
        sourceType: r.source_type || undefined,
        status: 'pending',
        paymentLinkId: String(metadata.paymentLinkId || '').trim() || undefined,
        invoiceRef: String(metadata.invoiceRef || metadata.invoiceId || '').trim() || undefined,
        quoteId: String(metadata.quoteId || '').trim() || undefined,
        paymentUrl: String(metadata.paymentUrl || '').trim() || undefined,
        merchantName: String(metadata.merchantName || metadata.orgName || '').trim() || undefined,
        metadata,
        issuedAt: r.created_at || new Date().toISOString(),
      })
    }

    pendingReceipts.sort((left, right) => String(right.issuedAt).localeCompare(String(left.issuedAt)))
    return { pendingReceipts }
  }

  /**
   * "Send it to me again": the holder asks for a record they already earned, on a new phone or
   * after a reset. Staff cards and payment receipts are queued through the services that issued
   * them; payslips are asked of the organisation (its payroll person sends them from their side).
   */
  @Post('/resend-mine')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async resendMine(
    @Request() request: ExRequest,
    @Body() body: { item: 'staff_card' | 'receipts' | 'payslips'; orgTenantId?: string },
  ): Promise<{ item: string; status: 'queued' | 'nothing_to_send' | 'ask_org'; count?: number; detail?: string }> {
    const context = this.resolveWalletContext(request)
    const walletTenantId = context.walletTenantId
    const userId = context.userId || ((request as any).user?.sub as string | undefined)
    if (!walletTenantId || !userId) {
      this.setStatus(401)
      throw new Error('Unauthorized')
    }
    const item = body?.item
    const orgTenantId = String(body?.orgTenantId || '').trim()

    if (item === 'staff_card') {
      if (!orgTenantId) throw new StatusException('Say which organisation the card is from', 400)
      const { orgMemberOnboardingService } = await import('../../services/OrgMemberOnboardingService')
      const result = await orgMemberOnboardingService.sendCards(orgTenantId, userId, 'employee')
      if (result.sent.length > 0) return { item, status: 'queued', count: result.sent.length }
      if (result.alreadyHeld.length > 0)
        return { item, status: 'nothing_to_send', detail: 'This card is already in your app.' }
      const skipped = result.skipped[0]?.reason
      return { item, status: 'ask_org', detail: skipped || 'The organisation has to send this card from its side.' }
    }

    if (item === 'receipts') {
      const { SSIAuthService } = await import('../../services/SSIAuthService')
      const count = await container.resolve(SSIAuthService).reissueReceiptsForUser(userId, walletTenantId)
      return count > 0 ? { item, status: 'queued', count } : { item, status: 'nothing_to_send' }
    }

    if (item === 'payslips') {
      // Payslips are issued per payroll run by the organisation; the holder asks, payroll sends.
      return { item, status: 'ask_org', detail: 'Your payroll person sends payslips again from their side.' }
    }

    throw new StatusException('Unknown record', 400)
  }

  /**
   * Refresh the inbox counters (kept for the wallet UI's "sync" affordance).
   */
  @Post('/sync-receipts')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async syncReceipts(@Request() request: ExRequest): Promise<{
    synced: boolean
    pendingCount: number
    context: { authContext: WalletAuthContext; walletTenantId?: string; activeOrgTenantId?: string; orgRole?: string }
  }> {
    const context = this.resolveWalletContext(request)
    const tenantId = context.walletTenantId
    if (!tenantId) {
      this.setStatus(401)
      throw new Error('Unauthorized')
    }

    const db = DatabaseManager.getDatabase()
    let paymentCount = 0
    try {
      paymentCount = (
        db
          .prepare(
            `SELECT COUNT(*) as count FROM ack_payment_receipts apr JOIN ack_payments ap ON apr.payment_id = ap.id
             WHERE ap.tenant_id = ? AND apr.credential_offer_url IS NOT NULL AND apr.resolved_at IS NULL`,
          )
          .get(tenantId) as { count: number }
      ).count
    } catch (error) {
      logger.error({ err: error }, 'Could not count payment receipt offers')
      throw error
    }
    const queuedCount = (
      db
        .prepare(`SELECT COUNT(*) as count FROM wallet_pending_offers WHERE tenant_id = ? AND resolved_at IS NULL`)
        .get(tenantId) as {
        count: number
      }
    ).count

    return {
      synced: true,
      pendingCount: paymentCount + queuedCount,
      context: {
        authContext: context.authContext,
        walletTenantId: tenantId,
        activeOrgTenantId: context.activeOrgTenantId,
        orgRole: context.orgRole,
      },
    }
  }

  /**
   * Accept an OIDC4VCI offer into the holder's tenant wallet.
   *
   * Note: the OpenId4VcHolder module lives on the BASE agent; the resulting credential is stored in
   * the tenant wallet. On success the matching `wallet_pending_offers` row is marked accepted and a
   * `vc_issuance_log` recovery entry + `wallet.vc.accepted` outbox event are written.
   */
  @Post('/accept-offer')
  @Security('jwt', [SCOPES.TENANT_AGENT])
  @Security('jwt', ['wallet'])
  public async acceptOffer(
    @Request() request: ExRequest,
    @Body() body: { offerUri?: string; offerUrl?: string },
  ): Promise<{ success: boolean; credentialId?: string }> {
    const baseAgent = container.resolve(Agent as unknown as new (...args: any[]) => Agent<RestMultiTenantAgentModules>)
    const context = this.resolveWalletContext(request)
    const rawOffer = body.offerUri || body.offerUrl
    if (!rawOffer) {
      this.setStatus(422)
      throw new ValidateError({ 'body.offerUri': { message: "'offerUri' is required" } }, 'Validation Failed')
    }

    const db = DatabaseManager.getDatabase()

    // A record queued for the organisation is saved in the organisation's records, not the person's.
    const orgHeld =
      context.authContext === AuthContext.Org && context.activeOrgTenantId
        ? (db
            .prepare('SELECT 1 FROM wallet_pending_offers WHERE tenant_id = ? AND offer_uri = ? LIMIT 1')
            .get(context.activeOrgTenantId, rawOffer) as unknown)
        : undefined
    const tenantId = orgHeld ? context.activeOrgTenantId : context.walletTenantId
    if (orgHeld && !['owner', 'admin'].includes(String(context.orgRole || ''))) {
      this.setStatus(403)
      throw new StatusException('Only an owner or admin can keep this record for the organisation.', 403)
    }

    if (!tenantId) {
      this.setStatus(401)
      throw new Error('Unauthorized')
    }

    const { workflowVcOfferDispatcher } = await import('../../services/workflow/WorkflowVcOfferDispatcher')
    const assignmentOffer = workflowVcOfferDispatcher.checkJobAssignmentOffer(tenantId, rawOffer)
    if (assignmentOffer.outcome === 'not_current') {
      throw new StatusException(`This assignment record is no longer current: ${assignmentOffer.reason}.`, 409)
    }
    if (assignmentOffer.outcome === 'already_saved') {
      throw new StatusException('This assignment record is already saved in your records.', 409)
    }

    // Payment links are not credentials: acknowledging them just clears the card.
    if (/^https?:\/\//i.test(rawOffer) && (/\/pay\//i.test(rawOffer) || /\/v\/[A-Za-z0-9_-]+/.test(rawOffer))) {
      db.prepare(
        `UPDATE wallet_pending_offers SET resolved_at = COALESCE(resolved_at, ?) WHERE tenant_id = ? AND offer_uri = ? AND COALESCE(source_type, '') = 'payment_link'`,
      ).run(new Date().toISOString(), tenantId, rawOffer)
      return { success: true, credentialId: `payment-link:${Buffer.from(rawOffer).toString('base64').slice(0, 24)}` }
    }

    try {
      console.log('[acceptOffer] === START (tenant wallet holder) ===')
      let offerToProcess = rawOffer

      // DOCKER NETWORK FIX: the holder cannot reach localhost:3000 inside a container.
      const issuerApiUrl = process.env.ISSUER_API_URL || ''
      if (issuerApiUrl && issuerApiUrl.includes('172.')) {
        offerToProcess = offerToProcess.replace(/http:\/\/localhost:3000/g, issuerApiUrl)
        const encodedLocalhost = encodeURIComponent('http://localhost:3000')
        const encodedIssuer = encodeURIComponent(issuerApiUrl)
        offerToProcess = offerToProcess.split(encodedLocalhost).join(encodedIssuer)
      }

      const { wrapper, inner } = normalizeOffer(offerToProcess)
      const candidates = [
        wrapper,
        inner ? `openid-credential-offer://?credential_offer_uri=${encodeURIComponent(inner)}` : null,
        inner,
      ].filter((value, index, all): value is string => !!value && all.indexOf(value) === index)

      // Custody: the offer is redeemed by the person's own wallet and bound to its own key.
      const redeemed = await withTenantHolder(
        tenantId,
        (tenantAgent) => redeemOfferIntoWallet(tenantAgent, candidates),
        baseAgent,
      )
      console.log('[acceptOffer] Stored in tenant wallet:', redeemed.storedRecords.length)
      const savedCredentialId = redeemed.savedCredentialId
      const acceptedTypes = new Set<string>(redeemed.acceptedTypes)
      const issuerDid = redeemed.issuerDid

      const now = new Date().toISOString()
      const leafTypes = [...acceptedTypes].filter((type) => type !== 'VerifiableCredential')

      // Mark the queued offer accepted (matches the stored URI or the issuer offer URI it wraps).
      try {
        const innerTail = inner ? `%${inner.slice(-60)}%` : null
        db.prepare(
          `
          UPDATE wallet_pending_offers
          SET resolved_at = @now, accepted_at = @now, accepted_credential_id = @credentialId,
              last_error = NULL, last_attempt_at = @now, attempt_count = COALESCE(attempt_count, 0) + 1
          WHERE tenant_id = @tenantId
            AND accepted_at IS NULL
            AND (offer_uri = @rawOffer OR offer_uri LIKE @rawTail OR (@innerTail IS NOT NULL AND offer_uri LIKE @innerTail))
        `,
        ).run({
          now,
          credentialId: savedCredentialId || null,
          tenantId,
          rawOffer,
          rawTail: `%${rawOffer.slice(-60)}%`,
          innerTail,
        })
        db.prepare(
          `UPDATE ack_payment_receipts SET resolved_at = COALESCE(resolved_at, ?) WHERE credential_offer_url = ? OR credential_offer_url LIKE ?`,
        ).run(now, rawOffer, `%${rawOffer.slice(-60)}%`)

        // The person's own log: "<organisation> gave you a <card>" (names only, no card data).
        const acceptedRows = db
          .prepare(
            `SELECT id, source_type, issuer_tenant_id, credential_type, metadata, workflow_run_id
               FROM wallet_pending_offers WHERE tenant_id = ? AND accepted_at = ?`,
          )
          .all(tenantId, now) as Array<{
          id: string
          source_type: string
          issuer_tenant_id: string | null
          credential_type: string | null
          metadata: string | null
          workflow_run_id: string | null
        }>
        for (const row of acceptedRows) {
          let meta: Record<string, any> = {}
          try {
            meta = JSON.parse(row.metadata || '{}')
          } catch {
            meta = {}
          }
          const issuer = cardIssuerOf(row.source_type, row.issuer_tenant_id, meta)
          holderActivityService.record({
            walletTenantId: tenantId,
            kind: 'card_received',
            outcome: meta.replaces ? 'replaced' : 'received',
            orgTenantId: issuer.orgTenantId,
            orgName: issuer.orgName,
            workflowRunId: row.workflow_run_id || undefined,
            reference: typeof meta.poNumber === 'string' ? meta.poNumber : undefined,
            requestedTypes: row.credential_type ? [row.credential_type] : leafTypes,
            requestedClaims: Array.isArray(meta.stageActions) ? ['stageActions', 'role', 'orgName'] : [],
            reason: typeof meta.replaces?.note === 'string' ? meta.replaces.note : undefined,
            sourceId: row.id,
            occurredAt: now,
          })
        }

        // A newly accepted staff card replaces the earlier ones from the same organisation.
        const acceptedStaffRows = acceptedRows.filter((row) => row.source_type === EMPLOYEE_OFFER_SOURCE_TYPE)
        for (const row of acceptedStaffRows) {
          try {
            const { orgMembershipCredentialService } = await import('../../services/OrgMembershipCredentialService')
            orgMembershipCredentialService.staffCardAccepted(tenantId, row.id)
          } catch (retireErr: any) {
            console.warn('[acceptOffer] Could not withdraw the earlier staff card:', retireErr?.message)
          }
        }
      } catch (markErr: any) {
        console.warn('[acceptOffer] Could not mark offer as accepted:', markErr?.message)
      }

      // Recovery index (no VC data, audit only).
      try {
        db.prepare(
          `INSERT OR IGNORE INTO vc_issuance_log (id, tenant_id, vc_type, issuer_did, issued_at) VALUES (?, ?, ?, ?, ?)`,
        ).run(
          savedCredentialId || `${tenantId}:${now}:${randomUUID().slice(0, 8)}`,
          tenantId,
          leafTypes.join(',') || 'VerifiableCredential',
          issuerDid,
          now,
        )
      } catch (logErr: any) {
        console.warn('[acceptOffer] Could not write vc_issuance_log:', logErr?.message)
      }

      try {
        outboxService.enqueue({
          topic: 'wallet.vc.accepted',
          aggregateKey: tenantId,
          payload: {
            tenantId,
            credentialId: savedCredentialId || null,
            credentialTypes: leafTypes,
            offerUri: rawOffer.slice(0, 300),
            acceptedAt: now,
          },
        })
      } catch (outboxErr: any) {
        console.warn('[acceptOffer] Could not enqueue wallet.vc.accepted:', outboxErr?.message)
      }

      console.log('[acceptOffer] === SUCCESS ===')
      return { success: true, credentialId: savedCredentialId || 'credential-received' }
    } catch (error: any) {
      console.error('[acceptOffer] === FAILED ===', error?.message || error)
      request.logger?.error({ err: error?.message || error, stack: error?.stack }, 'Failed to accept offer')
      logger.warn({ tenantId, err: error?.message }, 'accept-offer failed')

      const msg = (error && (error.message || JSON.stringify(error))) || String(error)
      const failure = classifyOfferFailure(msg)
      const offerGone = failure.gone
      const isExpiredOrInvalid =
        offerGone ||
        msg.includes('Invalid Credential Offer Request') ||
        /pre-authorized code has expired/i.test(msg) ||
        (msg.includes('invalid_grant') && msg.includes('expired'))
      // Network trouble or an issuer outage says nothing about the offer: keep it and let the
      // person try again instead of replacing it.
      const issuerUnreachable = failure.unreachable
      const notAnOffer = failure.notAnOffer
      const offerUnusable = failure.unusable

      // Role cards, employee cards, and platform identity can be re-issued by the platform:
      // send a fresh offer and accept that one straight away (one retry only).
      // A background save never sends a fresh offer: each inbox read would queue another one.
      if (offerUnusable && !(request as any).__roleCardReissued && !(request as any).__autoSaving) {
        const assignment = await workflowVcOfferDispatcher.reissueJobAssignmentOffer(tenantId, rawOffer)
        if (assignment.outcome === 'not_current') {
          throw new StatusException(`This assignment record is no longer current: ${assignment.reason}.`, 409)
        }
        if (assignment.outcome === 'reissued') {
          ;(request as any).__roleCardReissued = true
          return this.acceptOffer(request, { offerUri: assignment.offerUri })
        }
        const reissued =
          (await this.reissueExpiredRoleCard(db, tenantId, rawOffer, request)) ||
          (await this.reissueExpiredEmployeeOffer(db, tenantId, rawOffer, request)) ||
          (await this.reissueExpiredPlatformIdentity(db, tenantId, rawOffer, request))
        if (reissued) {
          console.log('[acceptOffer] Re-issued expired offer, retrying with the new one')
          ;(request as any).__roleCardReissued = true
          return this.acceptOffer(request, { offerUri: reissued })
        }
      }

      if (issuerUnreachable) {
        this.setStatus(503)
        throw new Error('Could not reach the organisation just now. Your offer is still here; try again shortly.')
      }

      if (isExpiredOrInvalid) {
        try {
          const now = new Date().toISOString()
          db.prepare(
            `
            UPDATE wallet_pending_offers
            SET last_attempt_at = ?, last_error = 'offer_expired_or_invalid', attempt_count = COALESCE(attempt_count, 0) + 1
            WHERE resolved_at IS NULL AND tenant_id = ? AND (offer_uri = ? OR offer_uri LIKE ?)
          `,
          ).run(now, tenantId, rawOffer, `%${rawOffer.slice(-80)}%`)
        } catch (cleanupErr: any) {
          request.logger?.warn({ err: cleanupErr.message }, 'Failed to flag stale offer row')
        }
        if (offerGone) {
          this.setStatus(410)
          throw new Error('This offer has expired or was withdrawn. Ask the organization to send it again.')
        }
        this.setStatus(409)
        throw new Error(
          'Credential offer expired. Ask the issuer to re-offer it (organizations can re-offer actor credentials from Setup → Workflow Actors).',
        )
      }

      if (
        msg.includes('Invalid state for credential offer') ||
        (msg.includes('invalid_request') && msg.includes('Invalid state'))
      ) {
        this.setStatus(409)
        throw new Error(
          'Credential offer is no longer valid or has an invalid state. Request a fresh credential offer from the issuer and try again.',
        )
      }

      if (notAnOffer) {
        this.setStatus(400)
        throw new Error('This link is not a credential offer. Ask the organization to send it again.')
      }

      this.setStatus(400)
      throw new Error(`Failed to accept offer: ${msg}`)
    }
  }
}
