/* eslint-disable @typescript-eslint/explicit-member-accessibility */
/* eslint-disable no-console */
import 'reflect-metadata'
import type { RestMultiTenantAgentModules } from '../../cliAgent'
import type { WalletLoginPoll, WalletLoginStart } from '../../services/WalletLoginService'
import type { Request as ExRequest } from 'express'

import { Agent, W3cCredentialService, getPublicJwkFromVerificationMethod } from '@credo-ts/core'
import crypto from 'crypto'
import jwt from 'jsonwebtoken'
import { Controller, Post, Get, Put, Route, Tags, Body, Request, Path, Header, Security } from 'tsoa'
import { container, inject, injectable } from 'tsyringe'

import { AgentRole } from '../../enums'
import { StatusException } from '../../errors'
import { UnauthorizedError } from '../../errors/errors'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import {
  saveLoginChallenge,
  consumeLoginChallenge,
  cleanupExpiredChallenges,
} from '../../persistence/LoginChallengeRepository'
import { getWalletUserByWalletId } from '../../persistence/UserRepository'
import { saveWalletCredential, getWalletCredentialsByWalletId } from '../../persistence/WalletCredentialRepository'
import { DeviceLoginService, type DeviceLoginStart, type DeviceLoginPurpose } from '../../services/DeviceLoginService'
import { deviceTrustService } from '../../services/DeviceTrustService'
import { assertPersonalSessionActive } from '../../services/PersonalSessionPolicy'
import {
  findTenantByPhone,
  claimTenantForUser,
  getTenantCredentialCount,
} from '../../services/PhoneTenantLinkingService'
import {
  identityVerificationRequestService,
  type RegistryRequestState,
} from '../../services/IdentityVerificationRequestService'
import { InviteRequiredError, PinLockedError, SSIAuthService, type SecurityStatus } from '../../services/SSIAuthService'
import { secretShapeProblem } from '../../services/ssi/pinHash'
import { WalletLoginService } from '../../services/WalletLoginService'
// import type { VerifyPresentationRequestBody } from '../../types/api'

interface SameDeviceLoginBody {
  /** Wallet already on this phone. It must hold the platform identity card. */
  walletId: string
  /** Authorization request from POST /login-wallet. The phone does not scan it. */
  authorizationRequest: string
  deviceAssertion?: {
    deviceKeyId: string
    nonce: string
    purpose: string
    signedAt: string
    signature: string
  }
}

interface LoginRequest {
  username?: string
  email?: string
  phone?: string // Fastlane: Support phone-based login
  pin?: string // SSI: Optional PIN for Web2-friendly login
  /** Lost-phone recovery: enables OTP when Credentis Guard policy allows. */
  recovery?: boolean
  [key: string]: any // Allow additional properties from auth module
}

interface SecondFactorBody {
  challengeId: string
  challengeToken: string
}

interface RegisterRequest {
  username: string
  email?: string // Optional if phone is provided
  phone?: string // Fastlane: Phone-first registration
  pin?: string // SSI: Optional PIN for Web2-friendly login fallback
  tenantType?: 'USER' | 'ORG'
  domain?: string
  claimExistingTenant?: boolean // If true, claim any existing tenant linked to this phone
  /** Ask the Central Registry to confirm a date of birth. The identity card is still issued. */
  requestRegistryVerification?: boolean
}

interface InviteSummary {
  orgName: string
  role: string
  /** The name the organisation entered. The person confirms or corrects it. */
  proposedName?: string
  /** Last digits of the invited phone number */
  phoneHint?: string
  /** Invited by email only: they may give the phone number they will also sign in with. */
  needsPhone?: boolean
  /** Invited by email only: the email signs them in, so the phone can be added later. */
  phoneOptional?: boolean
  /** They already chose a PIN and are on the team. The link is a success, not a second signup. */
  alreadySignedIn?: boolean
  /** Country code of the invited number (or of the inviter, for an email invite) plus at most one digit. */
  phoneCountryDigits?: string
}

interface AcceptInviteRequest {
  code: string
  name: string
  /** The invited phone number; must match the account. Optional when invited by email. */
  phone?: string
  /** A PIN of 4 to 6 digits or a password of 8 or more characters, chosen by the person */
  pin: string
  /** The person asks for WhatsApp alerts (tasks, cards, requests, payments) from this organisation */
  whatsappAlerts?: boolean
}

interface LoginChallengeResponse {
  nonce: string
  expiresAt: string
}

interface LoginVerifyRequest {
  did: string
  signature: string
  nonce: string
}

interface SessionResponse {
  id: string
  username: string
  email: string
  walletId: string
}

interface WalletListing {
  id: string
  name: string
  createdOn: string
  addedOn: string
  permission: string
}

interface WalletListings {
  account: string
  wallets: WalletListing[]
}

@Route('api/wallet/auth')
@Tags('Wallet-Auth')
@injectable()
export class WalletAuthController extends Controller {
  constructor(@inject(SSIAuthService) private ssiAuthService: SSIAuthService) {
    super()
  }

  @Post('/device-login/start')
  public startDeviceLogin(
    @Body()
    body: {
      deviceKeyId: string
      purpose: DeviceLoginPurpose
      authorizationRequest?: string
      newPin?: string
      secondFactorChallengeId?: string
      secondFactorChallengeToken?: string
    },
  ): DeviceLoginStart {
    return new DeviceLoginService(container.resolve(Agent), this.ssiAuthService).start(body)
  }

  @Post('/login/second-factor/device/start')
  public async startLoginSecondFactorDevice(@Body() body: SecondFactorBody): Promise<WalletLoginStart> {
    const pending = this.ssiAuthService.secondFactorWallet(body?.challengeId, body?.challengeToken)
    return this.walletLoginService().start({
      tenantId: pending.tenantId,
      challengeId: body.challengeId,
    })
  }

  @Post('/login/second-factor/otp/send')
  public async sendLoginSecondFactorOtp(
    @Body() body: SecondFactorBody & { phone: string },
  ): Promise<{ expiresAt: string; sentTo: string }> {
    return this.ssiAuthService.sendLoginOtp(body?.challengeId, body?.challengeToken, body?.phone)
  }

  @Post('/login/second-factor/otp/verify')
  public async verifyLoginSecondFactorOtp(
    @Body() body: SecondFactorBody & { code: string },
  ): Promise<{ token: string; tenantId: string; mustChangePin: boolean }> {
    const result = await this.ssiAuthService.verifyLoginOtp(body?.challengeId, body?.challengeToken, body?.code)
    this.setHeader(
      'Set-Cookie',
      `auth.token=${result.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 60 * 60}`,
    )
    return result
  }

  /**
   * Credentis Guard G3: finish PIN step-up with a live staff/identity card after the phone
   * device factor (when required).
   */
  @Post('/login/second-factor/card')
  public async completeLoginSecondFactorCard(
    @Body() body: SecondFactorBody & { verificationId: string },
  ): Promise<{ token: string; tenantId: string; mustChangePin: boolean }> {
    const result = await this.ssiAuthService.completeSecondFactorWithCard({
      challengeId: body?.challengeId,
      challengeToken: body?.challengeToken,
      verificationId: body?.verificationId,
    })
    this.setHeader(
      'Set-Cookie',
      `auth.token=${result.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 60 * 60}`,
    )
    return result
  }

  @Post('/device-login/finish')
  public async finishDeviceLogin(
    @Request() request: ExRequest,
    @Body()
    body: {
      challengeId: string
      signature: string
    },
  ): Promise<{
    token?: string
    tenantId?: string
    presented?: boolean
    mustChangePin?: boolean
    needsCard?: boolean
  }> {
    return new DeviceLoginService(container.resolve(Agent), this.ssiAuthService).finish(request, body)
  }

  /**
   * Opt in to the Central Registry confirming this person's date of birth. Not a lookup: it
   * only records the request. When the registry connection is approved and built, confirming
   * it reissues the platform identity (see IdentityVerificationRequestService). One request at
   * a time; asking again while pending returns the same one.
   */
  @Post('/identity-verification/registry-request')
  @Security('jwt')
  public requestRegistryIdentityVerification(@Request() request: ExRequest): RegistryRequestState {
    const user = (request as ExRequest & { user?: { tenantId?: string } }).user
    if (!user?.tenantId) throw new StatusException('Sign in required', 401)
    return identityVerificationRequestService.requestRegistryVerification(user.tenantId)
  }

  @Get('/identity-verification/status')
  @Security('jwt')
  public identityVerificationStatus(@Request() request: ExRequest): RegistryRequestState {
    const user = (request as ExRequest & { user?: { tenantId?: string } }).user
    if (!user?.tenantId) throw new StatusException('Sign in required', 401)
    return identityVerificationRequestService.statusFor(user.tenantId)
  }

  /**
   * The person enters their own date of birth now, instead of (or after) asking the registry.
   * Reissues the platform identity with `identityVerification: 'self_attested'` — the same
   * credential type, not a new one.
   */
  @Post('/identity-verification/self-attest')
  @Security('jwt')
  public async selfAttestDateOfBirth(
    @Request() request: ExRequest,
    @Body() body: { dateOfBirth: string; displayName?: string; phone?: string },
  ): Promise<{ offered: boolean }> {
    const user = (request as ExRequest & { user?: { tenantId?: string } }).user
    if (!user?.tenantId) throw new StatusException('Sign in required', 401)
    const dateOfBirth = String(body?.dateOfBirth || '').trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) {
      throw new StatusException('Enter a date of birth as YYYY-MM-DD', 400)
    }
    const offerUri = await this.ssiAuthService
      .reissuePlatformIdentityWithDateOfBirth(
        user.tenantId,
        dateOfBirth,
        'self_attested',
        body?.displayName,
        body?.phone,
      )
      .catch((error: any) => {
        request.logger?.warn({ err: error?.message }, 'Self-attested date of birth reissue failed')
        return undefined
      })
    if (!offerUri) throw new StatusException('Could not create the age verification card', 500)
    // A pending registry request stays open: its confirmation later replaces this self-entered date.
    return { offered: true }
  }

  @Post('/device-enrollment')
  @Security('jwt')
  public beginDeviceEnrollment(
    @Request() request: ExRequest,
    @Body() body: { pin: string },
  ): { nonce: string; expiresAt: string } {
    const user = (request as ExRequest & { user?: { tenantId?: string; orgRole?: string } }).user
    if (!user?.tenantId || user.orgRole)
      throw new StatusException('Switch to your personal account to enroll this device.', 403)
    try {
      this.ssiAuthService.verifyEnrollmentPin(user.tenantId, body.pin)
    } catch {
      throw new StatusException('Confirm your account PIN to enroll this device.', 401)
    }
    return deviceTrustService.createEnrollmentChallenge(user.tenantId)
  }

  @Post('/register')
  public async register(
    @Request() request: ExRequest,
    @Body() body: RegisterRequest,
  ): Promise<{
    message: string
    walletId: string
    holderDid?: string
    claimedExistingTenant?: boolean
    existingCredentialsCount?: number
    vcOfferUrl?: string
    vcOfferAutoAccepted?: boolean
  }> {
    let claimExistingTenantId: string | undefined
    let existingCredentialsCount = 0
    const secretError = body.pin ? secretShapeProblem(body.pin) : undefined
    if (secretError) throw new StatusException(secretError, 400)

    // Fastlane: Check if phone has an associated anonymous tenant
    if (body.claimExistingTenant && body.phone) {
      // Use SSIAuthService (temp_phone_links) instead of PhoneTenantLinkingService (browser_session_tenants)
      // to ensure compatibility with WhatsApp/Checkout flows
      const existingTenantId = await this.ssiAuthService.findTenantByPhone(body.phone)

      if (existingTenantId) {
        // Check if it's already claimed/registered?
        // SSIAuthService.findTenantByPhone returns IDs from temp links (unclaimed usually)
        // or we can check via ssi_users table if we had that method exposed

        // Assume if it's in temp links, it's a candidate for claiming
        // OR it might be the registered tenant ID if we updated checkout logic
        claimExistingTenantId = existingTenantId

        // Optional: Get credential count for logging
        try {
          existingCredentialsCount = getTenantCredentialCount(existingTenantId)
        } catch (e) {
          // Ignore count error
        }

        request.logger?.info(
          {
            phone: body.phone,
            tenantId: claimExistingTenantId,
            creds: existingCredentialsCount,
          },
          'Found existing tenant to claim via SSIAuthService',
        )
      }
    }

    try {
      const result = await this.ssiAuthService.register({
        username: body.username,
        pin: body.pin,
        email: body.email,
        phone: body.phone,
        claimExistingTenantId,
        requestRegistryVerification: body.requestRegistryVerification === true,
      })

      // If we claimed a tenant, ensure the link is finalized
      if (claimExistingTenantId) {
        try {
          // If we accessed the user ID from the result (implied), we'd use it here.
          // The service handles most logic, but let's confirm usage.
        } catch (e) {
          // ignore
        }
      }

      return {
        message: 'User registered successfully (SSI)',
        walletId: result.walletId,
        claimedExistingTenant: !!claimExistingTenantId,
        existingCredentialsCount,
        vcOfferUrl: result.vcOfferUrl,
        vcOfferAutoAccepted: result.vcOfferAutoAccepted,
      }
    } catch (e: any) {
      if (e.message.includes('already exists')) {
        throw new StatusException('An account already exists with these details. Sign in with your account PIN.', 409)
      } else {
        console.error('Registration failed:', e)
        this.setStatus(500)
      }
      throw e
    }
  }

  @Post('/login')
  public async login(
    @Request() request: ExRequest,
    @Body() body: LoginRequest,
  ): Promise<{
    token?: string
    tenantId: string
    hasGenericId?: boolean
    mustChangePin?: boolean
    secondFactor?: {
      challengeId: string
      challengeToken: string
      expiresAt: string
      mode?: string
      requiredLevel?: string
      requireDevice?: boolean
      requireCard?: boolean
      allowOtp?: boolean
    }
  }> {
    console.log('[LOGIN] ===== START LOGIN FLOW (SSI) =====')

    try {
      // If no PIN provided, we can't do PIN-based login
      if (!body.pin) {
        this.setStatus(400)
        throw new Error('PIN required for login')
      }

      const result = await this.ssiAuthService.loginWithPin({
        phone: body.phone,
        email: body.email || (body.username?.includes('@') ? body.username : undefined),
        pin: body.pin,
        recovery: body.recovery === true,
      })

      if (result.token) {
        this.setHeader(
          'Set-Cookie',
          `auth.token=${result.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 60 * 60}`,
        )
      }
      console.log('[LOGIN] User authenticated via SSI Service')
      return {
        token: result.token,
        tenantId: result.tenantId,
        hasGenericId: true,
        mustChangePin: result.mustChangePin,
        secondFactor: result.secondFactor,
      }
    } catch (e: any) {
      console.log('[LOGIN] Authentication failed:', e.message)
      if (e instanceof InviteRequiredError) throw new StatusException(e.message, 403)
      if (e instanceof PinLockedError) throw new StatusException(e.message, 429)
      throw new StatusException('Invalid credentials', 401)
    }
  }

  /**
   * The signed-in person replaces their PIN; the current one proves it is them. Also the way out
   * of a temporary PIN an owner or admin gave. Other sign-ins end; this one gets a fresh session.
   */
  @Post('/pin/change')
  @Security('jwt')
  public async changePin(
    @Request() request: ExRequest,
    @Body() body: { currentPin: string; newPin: string },
  ): Promise<{ token: string; tenantId: string }> {
    const user = (request as ExRequest & { user?: { id?: string; orgRole?: string } }).user
    if (!user?.id) throw new StatusException('Sign in required', 401)
    if (user.orgRole) throw new StatusException('Switch to your personal account to change your PIN.', 403)
    try {
      return await this.ssiAuthService.changePin(user.id, body?.currentPin, body?.newPin)
    } catch (e: any) {
      if (e instanceof PinLockedError) throw new StatusException(e.message, 429)
      const message = String(e?.message || 'Could not change your PIN')
      if (/current PIN/.test(message)) throw new StatusException(message, 401)
      if (/PIN|digits|password|different/.test(message)) throw new StatusException(message, 400)
      throw e
    }
  }

  /**
   * The signed-in person adds or changes the phone number or email they sign in with. A code goes
   * to the new one. Nobody else can do this for them, including an owner or admin.
   */
  @Post('/contact/start')
  @Security('jwt')
  public async startContactChange(
    @Request() request: ExRequest,
    @Body() body: { kind: 'phone' | 'email'; value: string },
  ): Promise<{ changeId: string; sentTo: string; expiresAt: string; joins?: { needsSecret: boolean } }> {
    const user = (request as ExRequest & { user?: { id?: string; orgRole?: string } }).user
    if (!user?.id) throw new StatusException('Sign in required', 401)
    if (user.orgRole) throw new StatusException('Switch to your personal account to change how you sign in.', 403)
    if (body?.kind !== 'phone' && body?.kind !== 'email') throw new StatusException('Choose phone or email.', 400)
    return this.ssiAuthService.startContactChange(user.id, body.kind, body.value)
  }

  /**
   * Finishes the change with the code that was sent and the person's current PIN or password.
   * When the phone or email opens another account of theirs, `otherPin` is that account's PIN or
   * password and the two accounts become one. `signInAgain` means the other account was kept.
   */
  @Post('/contact/finish')
  @Security('jwt')
  public async finishContactChange(
    @Request() request: ExRequest,
    @Body() body: { changeId: string; code: string; pin: string; otherPin?: string },
  ): Promise<{ kind: 'phone' | 'email'; joined?: boolean; signInAgain?: boolean }> {
    const user = (request as ExRequest & { user?: { id?: string; orgRole?: string } }).user
    if (!user?.id) throw new StatusException('Sign in required', 401)
    if (user.orgRole) throw new StatusException('Switch to your personal account to change how you sign in.', 403)
    try {
      return await this.ssiAuthService.finishContactChange(
        user.id,
        body?.changeId,
        body?.code,
        body?.pin,
        body?.otherPin,
      )
    } catch (e: any) {
      if (e instanceof PinLockedError) throw new StatusException(e.message, 429)
      throw e
    }
  }

  /** What is still open to secure this account: a temporary PIN to replace, phone sign-in, fingerprint for money. */
  @Get('/security-status')
  @Security('jwt')
  public securityStatus(@Request() request: ExRequest): SecurityStatus {
    const user = (request as ExRequest & { user?: { id?: string } }).user
    if (!user?.id) throw new StatusException('Sign in required', 401)
    return this.ssiAuthService.securityStatus(user.id)
  }

  /**
   * The person's own "Require my phone at every sign-in" switch. Needs a phone that signs in.
   * When an organisation requires Device Guard (G2/G3) it applies whatever this says.
   */
  @Put('/device-guard')
  @Security('jwt')
  public async setDeviceGuard(
    @Request() request: ExRequest,
    @Body() body: { on: boolean },
  ): Promise<SecurityStatus> {
    const user = (request as ExRequest & { user?: { id?: string; tenantId?: string; orgRole?: string } }).user
    if (!user?.id || !user.tenantId) throw new StatusException('Sign in required', 401)
    if (user.orgRole) throw new StatusException('Switch to your personal account to change how you sign in.', 403)
    if (typeof body?.on !== 'boolean') throw new StatusException('Say on or off.', 400)
    const { credentisGuardService } = await import('../../services/CredentisGuardService')
    credentisGuardService.setPersonalDeviceGuard(user.tenantId, body.on)
    return this.ssiAuthService.securityStatus(user.id)
  }

  /** What an invite link is for, before the person accepts it. */
  @Get('/invite/{code}')
  public async describeInvite(@Path() code: string): Promise<InviteSummary> {
    // A cached answer would outlive a resend that replaced this link.
    this.setHeader('Cache-Control', 'no-store')
    try {
      return this.ssiAuthService.describeInvite(code)
    } catch (e: any) {
      throw new StatusException(e.message, 404)
    }
  }

  /** The invited person confirms their name and chooses their own PIN, then is signed in. */
  @Post('/invite/accept')
  public async acceptInvite(
    @Body() body: AcceptInviteRequest,
  ): Promise<{ token: string; tenantId: string; name: string; phone?: string; staffCardOfferUri?: string }> {
    try {
      return await this.ssiAuthService.acceptInvite(body)
    } catch (e: any) {
      const message = String(e?.message || 'Could not accept the invite')
      if (/expired|replaced/.test(message)) throw new StatusException(message, 404)
      if (/already chosen/.test(message)) throw new StatusException(message, 409)
      if (/Enter your|PIN of|too easy|not the phone|password|already has an account/.test(message))
        throw new StatusException(message, 400)
      throw e
    }
  }

  /**
   * Start a cross-device wallet sign-in (OpenID4VP). Show `authorizationRequest` as a QR
   * code for the wallet, keep `pollToken` in this browser only, and poll
   * `GET /login-wallet/{loginId}` with it until the wallet has answered.
   */
  @Post('/login-wallet')
  public async loginWithWallet(): Promise<WalletLoginStart> {
    return this.walletLoginService().start()
  }

  /**
   * Collect the result of a wallet sign-in. Returns `pending` until the wallet has answered
   * the verifier, then issues one session token for the verified account.
   */
  @Get('/login-wallet/{loginId}')
  public async walletLoginStatus(
    @Path() loginId: string,
    @Header('x-login-poll-token') pollToken: string,
  ): Promise<WalletLoginPoll> {
    return this.walletLoginService().poll(loginId, pollToken)
  }

  /**
   * Same-device sign-in. The phone starts a wallet login, then answers it here
   * with the platform card already in its wallet. No QR. Fingerprint or face is
   * required when this phone is enrolled.
   */
  @Post('/login-wallet/present')
  public async presentSameDeviceLogin(
    @Request() request: ExRequest,
    @Body() body: SameDeviceLoginBody,
  ): Promise<{ presented: true }> {
    throw new StatusException(
      'Use the updated Android app and turn on sign-in with this phone in Settings, Sign-in and security.',
      403,
    )
  }

  @Get('/session')
  public async getSession(@Request() request: ExRequest): Promise<SessionResponse> {
    const authHeader = request.headers.authorization
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('No token provided')
    }

    const token = authHeader.substring(7) // Remove 'Bearer ' prefix
    const secret = await this.getJwtSecret()

    try {
      const decoded = jwt.verify(token, secret) as any
      assertPersonalSessionActive(decoded)
      const user = getWalletUserByWalletId(decoded.walletId)
      if (!user) {
        throw new UnauthorizedError('User not found')
      }

      return {
        id: user.id.toString(),
        username: user.username,
        email: user.email,
        walletId: user.walletId,
      }
    } catch (error) {
      throw new UnauthorizedError('Invalid token')
    }
  }

  /**
   * Generate a login challenge (nonce) for DID-based authentication
   */
  @Post('/login-challenge')
  public async loginChallenge(@Request() request: ExRequest): Promise<LoginChallengeResponse> {
    // Cleanup expired challenges periodically
    cleanupExpiredChallenges()

    const nonce = crypto.randomUUID()
    const now = new Date()
    const expiresAt = new Date(now.getTime() + 5 * 60 * 1000) // 5 minutes

    saveLoginChallenge({
      id: nonce,
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
    })

    request.logger?.info({ nonce }, 'Generated login challenge')

    return {
      nonce,
      expiresAt: expiresAt.toISOString(),
    }
  }

  /**
   * Verify signed nonce and authenticate user by DID
   */
  @Post('/login-verify')
  public async loginVerify(
    @Request() request: ExRequest,
    @Body() body: LoginVerifyRequest,
  ): Promise<{ token: string }> {
    const { did, signature, nonce } = body
    if (!did || !signature || !nonce) throw new StatusException('did, signature and nonce are required', 400)

    // 1. A challenge can be used once, by whoever claims it first while it is unexpired.
    if (!consumeLoginChallenge(nonce)) throw new StatusException('Invalid or expired nonce', 401)

    const baseAgent = container.resolve(Agent as unknown as new (...args: any[]) => Agent<RestMultiTenantAgentModules>)

    try {
      // 2. Only a key the DID lists for authentication may sign in.
      const resolvedDid = await baseAgent.dids.resolve(did)
      const didDocument = resolvedDid.didDocument
      const authenticationIds = new Set(
        (didDocument?.authentication ?? []).map((entry: any) => (typeof entry === 'string' ? entry : entry?.id)),
      )
      const verificationMethod = [
        ...(didDocument?.verificationMethod ?? []),
        ...(didDocument?.authentication ?? []).filter((entry: any) => typeof entry === 'object'),
      ].find((method: any) => method?.id && authenticationIds.has(method.id))
      if (!verificationMethod) throw new Error('Invalid DID: no authentication key')

      const signatureBytes = new Uint8Array(Buffer.from(signature, 'base64'))
      const messageBytes = new TextEncoder().encode(nonce)
      const publicJwk = getPublicJwkFromVerificationMethod(verificationMethod as any) as any

      const verification = await baseAgent.kms.verify({
        key: { publicJwk },
        algorithm: 'EdDSA',
        data: messageBytes,
        signature: signatureBytes,
      })

      if (verification.verified !== true) throw new Error('Invalid signature')

      // 3. The DID must be the one registered for an account.
      const account = DatabaseManager.getDatabase()
        .prepare('SELECT id, tenant_id AS tenantId FROM ssi_users WHERE did = ?')
        .get(did) as { id: string; tenantId: string } | undefined
      if (!account?.tenantId) throw new Error('No account for this DID')
      const user = { id: account.id, walletId: account.tenantId }

      const token = await this.generateJwtToken(user)

      request.logger?.info({ did, userId: user.id }, 'User authenticated via DID signature')

      return { token }
    } catch (error) {
      request.logger?.error({ error: (error as Error).message, did }, 'DID verification failed')
      throw new StatusException('Authentication failed', 401)
    }
  }

  @Post('/logout')
  public async logout(@Request() request: ExRequest): Promise<{ message: string }> {
    // Clear session cookie
    if (request.res) {
      request.res.clearCookie('auth.token', { path: '/' })
      // Clear potential other cookies if used
      request.res.clearCookie('auth.refreshToken', { path: '/' })
    }
    return { message: 'Logged out successfully' }
  }

  // --- Private Helpers ---

  private walletLoginService(): WalletLoginService {
    return new WalletLoginService(container.resolve(Agent), this.ssiAuthService)
  }

  private async getJwtSecret(): Promise<string> {
    if (process.env.JWT_SECRET) return process.env.JWT_SECRET

    const agent = container.resolve<Agent<RestMultiTenantAgentModules>>(Agent)
    const genericRecords = await agent.genericRecords.findAllByQuery({ hasSecretKey: 'true' })
    const record = genericRecords[0]
    if (!record?.content?.secretKey) {
      throw new Error('JWT secret not configured')
    }
    return record.content.secretKey as string
  }

  private async generateJwtToken(user: { id: string | number; walletId?: string }): Promise<string> {
    const secret = await this.getJwtSecret()
    return jwt.sign(
      {
        id: user.id,
        walletId: user.walletId || user.id,
        role: AgentRole.RestTenantAgent,
        tenantId: user.walletId || user.id,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60, // 30 days
      },
      secret,
    )
  }
}
