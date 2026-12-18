/* eslint-disable no-console */
/* eslint-disable @typescript-eslint/explicit-member-accessibility */
/**
 * SSI Auth Service - Self-Sovereign Identity Authentication
 *
 * The account record keeps a keyed hash of the phone number and email, never the number itself,
 * and the PIN as a slow per-account hash. The name, the number and the date of birth live in the
 * person's own card. See ssi/contactHash.ts and ssi/pinHash.ts for why a plain SHA-256 is not
 * enough, and docs/SSI_PRODUCTION_PROFILE.md for what else the platform does hold.
 *
 * Login options:
 *    a) Present the identity card → verify signature → issue a session
 *    b) Phone or email plus PIN, looked up by the keyed hash
 *
 * Fastlane Flow:
 * - At checkout, phone entered → encrypted temp record with tenantId (auto-expires 24h)
 * - On registration, if phone matches → claim existing tenant's VCs
 * - PlatformIdentityVC issued → temp record deleted
 */

import type {
  SSIUserRecord,
  PlatformIdentityClaims,
  IdentityVerificationSource,
} from '../config/credentials/PlatformIdentityVC'

import { Agent, W3cCredentialService, W3cJwtVerifiableCredential, W3cJwtVerifiablePresentation } from '@credo-ts/core'
import crypto from 'crypto'
import jwt from 'jsonwebtoken'
import { container, injectable, inject } from 'tsyringe'

import { RestMultiTenantAgentModules } from '../cliAgent'
import { PLATFORM_IDENTITY_VC_TYPE } from '../config/credentials/PlatformIdentityVC'
import { EMPLOYEE_OFFER_SOURCE_TYPE } from '../config/credentials/EmployeeVC'
import { StatusException } from '../errors'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { getTenantById } from '../persistence/TenantRepository'
import { deploymentSecret } from '../utils/deploymentSecret'
import { rootLogger } from '../utils/pinoLogger'
import { getIssuerApiKey } from '../utils/serviceApiKey'

import { credentisGuardService } from './CredentisGuardService'
import { type DeviceAssertion, deviceTrustService } from './DeviceTrustService'
import { billDocumentClaims, documentClaims } from './documentFacts'
import { MONEY_STEP_ROLES } from './GuideProgressService'
import { memberInviteService } from './MemberInviteService'
import { notificationService } from './NotificationService'
import { personalSessionVersion, requireDeviceLoginApproval } from './PersonalSessionPolicy'
import {
  contactHash,
  contactHashCandidates,
  emailHashCandidates,
  normalizeContactEmail,
  phoneCountryDigits,
  normalizeContactPhone,
  phoneHashCandidates,
  samePhoneNumber,
} from './ssi/contactHash'
import { hashPin, needsRehash, pinProblem, secretKind, secretProblem, verifyPin } from './ssi/pinHash'
import { PRODUCT_NAME, editionStaffCardSignsIn } from '../config/productEdition'
import { sameStaffName } from '../config/staffNames'

const logger = rootLogger.child({ module: 'SSIAuthService' })

/** The shape of the contact hashes written today; rows below this still hold an open digest. */
const CONTACT_HASH_VERSION = 2

/** Wrong PINs allowed against one account before it is locked, and for how long. */
const PIN_ATTEMPT_LIMIT = 5
const PIN_LOCK_MINUTES = 15

/** Too many wrong PINs against one account. Carries how long the wait is, in minutes. */
export class PinLockedError extends Error {
  public constructor(public readonly minutes: number) {
    super(
      `Too many wrong PINs. For safety this account is locked for ${minutes} minute${minutes === 1 ? '' : 's'}. ` +
        `Try again after that, or sign in on a device you have already used.`,
    )
    this.name = 'PinLockedError'
  }
}

export type PlatformIdentityFailure =
  | 'identity_credential_missing'
  | 'holder_binding_failed'
  | 'issuer_untrusted'
  | 'credential_unrecognised'
  | 'credential_inactive'
  | 'account_not_found'
  | 'presenter_not_account_holder'

/** A rejected PlatformIdentityVC presentation, with a stable reason code safe to share. */
export class PlatformIdentityError extends Error {
  public constructor(
    public readonly code: PlatformIdentityFailure,
    message: string,
  ) {
    super(message)
    this.name = 'PlatformIdentityError'
  }
}

/** An invited account signs in for the first time through its invite link, never with a guessed PIN. */
export class InviteRequiredError extends Error {
  public constructor() {
    super('Open the invite link sent to you to choose your PIN or password')
    this.name = 'InviteRequiredError'
  }
}

/** The audience a login presentation must be addressed to (bound into the VP `aud`). */
export function loginAudience(): string {
  const audience = (process.env.SSI_LOGIN_AUDIENCE || process.env.PUBLIC_BASE_URL || '').trim()
  if (!audience) throw new Error('VC login is not configured: set SSI_LOGIN_AUDIENCE or PUBLIC_BASE_URL')
  return audience
}

/** An email shown back without revealing it: first letter and the domain, as in j•••@example.com. */
function maskEmail(email: string): string {
  const [name, domain] = email.split('@')
  return `${(name || '').slice(0, 1)}•••@${domain || ''}`
}

/** Sign-in codes for adding or changing a sign-in phone or email. */
const CONTACT_CODE_TTL_MS = 10 * 60 * 1000
const CONTACT_CODE_RESEND_MS = 60 * 1000
const CONTACT_CODE_MAX_ATTEMPTS = 5
const CONTACT_CODE_MAX_SENDS = 5
const CONTACT_CODE_WINDOW_MS = 60 * 60 * 1000

/** What is still open to secure an account. Both apps nudge until each is done. */
export interface SecurityStatus {
  /** A temporary PIN from an organisation that must be replaced before anything else. */
  mustChangePin: boolean
  hasPin: boolean
  /** Whether they chose a PIN (4 to 6 digits) or a password. Both work with the phone and the email. */
  secretKind: 'pin' | 'password'
  /** A phone number signs them in. Only they add or change it, from their own app. */
  hasPhone: boolean
  /** An email address signs them in. Only they add or change it, from their own app. */
  hasEmail: boolean
  /** A phone signs this person in with fingerprint, face or screen lock. */
  phoneSignIn: boolean
  /** A phone asks for fingerprint or face before a money step. */
  moneyConfirm: boolean
  /** The person turned on "Require my phone at every sign-in". */
  deviceGuardPersonal: boolean
  /** An organisation they belong to requires Device Guard (G2 or G3); the switch is locked on. */
  deviceGuardByOrg: boolean
  /** This person releases, pays out or records money in an organisation. */
  handlesMoney: boolean
}

interface LoginSecondFactorChallenge {
  id: string
  user_id: string
  tenant_id: string
  token_hash: string
  expires_at: string
  used_at: string | null
  otp_hash: string | null
  otp_salt: string | null
  otp_expires_at: string | null
  otp_sent_at: string | null
  otp_attempts: number
  mode?: string
  require_device?: number
  require_card?: number
  allow_otp?: number
  device_ok_at?: string | null
  card_ok_at?: string | null
  required_level?: string
}

const LOGIN_SECOND_FACTOR_TTL_MS = 5 * 60 * 1000
const LOGIN_OTP_TTL_MS = 5 * 60 * 1000
const LOGIN_OTP_RESEND_MS = 60 * 1000
const LOGIN_OTP_MAX_ATTEMPTS = 5
const LOGIN_OTP_SEND_WINDOW_MS = 15 * 60 * 1000
const LOGIN_OTP_MAX_SENDS = 3

@injectable()
export class SSIAuthService {
  static readonly JOINED_ACCOUNT_MESSAGE =
    'This account was joined to your other one. Sign in with your phone number or email.'
  private agent: Agent<RestMultiTenantAgentModules>

  constructor(@inject(Agent) agent: Agent) {
    this.agent = agent as Agent<RestMultiTenantAgentModules>
  }

  /**
   * Register a new user - creates tenant and issues PlatformIdentityVC
   *
   * Flow:
   * 1. Check if phone/email hash exists
   * 2. Check for existing tenant to claim (Fastlane: phone was linked at checkout)
   * 3. Create or reuse Tenant (Wallet)
   * 4. Issue PlatformIdentityVC to that tenant (PII lives in wallet only)
   * 5. Save SSI User record (hashes only - NO PII, NO PASSWORD)
   */
  /**
   * Open an account for someone an organisation invited, before they have signed up.
   * Creates the wallet and queues their identity card. Does not choose a PIN and does not
   * hand the inviter a session. The person sets their PIN the first time they sign in.
   */
  async provisionInvitedHolder(
    contact: { phone?: string; email?: string },
    displayName: string,
    /** `reuseUserId`: the same person's earlier account, never signed in, when no contact finds one. */
    options: { reuseUserId?: string } = {},
  ): Promise<{ userId: string; tenantId: string; created: boolean }> {
    const phone = contact.phone?.trim() || undefined
    // Phone and email both sign in to this one account. The person uses whichever they have.
    const email = normalizeContactEmail(contact.email || '') || undefined
    if (!phone && !email) throw new Error('Enter a phone number or an email address for the invite')
    const earlier = options.reuseUserId ? this.loadAccount(options.reuseUserId) : undefined
    const existing =
      this.accountForInvite(phone, email) ||
      (earlier && !earlier.pin_hash ? (earlier as { id: string; tenant_id: string }) : undefined)
    if (existing?.id && existing.tenant_id) {
      // Invited again after the phone or email saved on the person changed: the account follows it.
      this.repointInviteSignIn(existing.id, { phone, email })
      this.claimFreeSignIn(existing.id, phone, email)
      return { userId: existing.id, tenantId: existing.tenant_id, created: false }
    }
    await this.register(
      { username: displayName.trim() || 'Team member', phone, email },
      { quiet: true, identityCard: !editionStaffCardSignsIn() },
    )
    const created = this.accountForInvite(phone, email)
    if (!created?.id || !created.tenant_id) {
      throw new Error(
        phone ? 'Could not open an account for that phone number' : 'Could not open an account for that email',
      )
    }
    return { userId: created.id, tenantId: created.tenant_id, created: true }
  }

  async register(
    claims: {
      username: string
      pin?: string // Optional 4-6 digit PIN for Web2-friendly login fallback
      phone?: string
      email?: string
      claimExistingTenantId?: string
      /** Opt in to a Central Registry confirmation. The plain identity card is still issued. */
      requestRegistryVerification?: boolean
    },
    /** `identityCard: false`: an invited member in an edition where the staff card signs them in. */
    options?: { quiet?: boolean; identityCard?: boolean },
  ): Promise<{
    tenantId: string
    token: string
    walletId: string
    claimedExisting: boolean
    vcOfferUrl?: string
    vcOfferAutoAccepted?: boolean
    retroactiveReceiptsQueued?: number
  }> {
    const db = DatabaseManager.getDatabase()

    if (!options?.quiet) {
      console.log(
        '[SSIAuthService] Processing registration:',
        JSON.stringify(
          {
            username: claims.username,
            hasPhone: !!claims.phone,
            hasEmail: !!claims.email,
          },
          null,
          2,
        ),
      )
    }

    // 1. Hash PII for lookup (Privacy Preserving - only hashes stored)
    // We normalize phone to ensure consistent lookups (077... matches 26377...)
    const phoneHash = claims.phone ? this.hashData(this.normalizePhone(claims.phone)) : null
    const emailHash = claims.email ? this.hashData(claims.email) : null
    const pinHash = claims.pin ? this.hashPin(claims.pin) : null

    if (!options?.quiet) {
      console.log(
        '[SSIAuthService] Computed hashes:',
        JSON.stringify({ hasPhoneHash: !!phoneHash, hasEmailHash: !!emailHash, hasPinHash: !!pinHash }, null, 2),
      )
    }

    // Check duplication by hash. An account opened before the keyed hash still holds an open
    // digest, so the check has to look for both or the same person would be signed up twice.
    let existingUser = null
    if (phoneHash) {
      existingUser = this.findUserByContact(claims.phone) as any
      if (existingUser) {
        // If we have a guest tenant to claim, but user exists -> MIGRATE
        const guestId =
          claims.claimExistingTenantId || (claims.phone ? await this.findTenantByPhone(claims.phone) : undefined)

        if (guestId && guestId !== existingUser.tenant_id) {
          logger.info(
            { guestId, targetId: existingUser.tenant_id },
            'User exists: Migrating guest tenant data to registered account',
          )
          await this.migrateGuestTenant(guestId, existingUser.tenant_id)

          // Return successful "Registration" (effectively login + claim)
          const token = await this.generateSessionToken(existingUser.id, existingUser.tenant_id)
          this.noteRegistryOptIn(existingUser.tenant_id, claims.requestRegistryVerification)
          return {
            tenantId: existingUser.tenant_id,
            walletId: existingUser.tenant_id,
            token,
            claimedExisting: true,
            vcOfferUrl: undefined, // No new identity VC needed
          }
        }
        throw new Error('User already exists (phone)')
      }
    }
    if (emailHash) {
      const existing = this.findUserByContact(undefined, claims.email) as any
      if (existing) throw new Error('User already exists (email)')
    }

    // 2. Check for existing tenant to claim (from Fastlane checkout)
    let tenantId = claims.claimExistingTenantId
    let claimedExisting = false

    // Also check temp_phone_links if phone provided
    // We fetch ALL tenants that match the phone, to handle cases where multiple guest sessions were created
    // due to inconsistent phone formatting or device switching
    const foundGuestTenants = claims.phone ? await this.findAllTenantsByPhone(claims.phone) : []

    if (!tenantId && foundGuestTenants.length > 0) {
      tenantId = foundGuestTenants[0]
      if (tenantId) {
        logger.info(
          { tenantId, count: foundGuestTenants.length, phone: '***' },
          'Found existing tenant(s) to claim via phone link',
        )
      }
    }

    // 3. Create or Reuse Tenant
    let tenantRecord = null
    if (tenantId) {
      try {
        tenantRecord = await this.agent.modules.tenants.getTenantById(tenantId)
        claimedExisting = true
        logger.info({ tenantId }, 'Claiming existing tenant')

        // MIGRATE other found tenants to this one
        for (const guestId of foundGuestTenants) {
          if (guestId !== tenantId) {
            logger.info({ guestId, targetId: tenantId }, 'Merging secondary guest tenant into main account')
            await this.migrateGuestTenant(guestId, tenantId)
          }
        }
      } catch (e) {
        logger.warn({ tenantId }, 'Failed to find existing tenant, creating new one')
        tenantId = undefined
      }
    }

    if (!tenantId) {
      tenantRecord = await this.agent.modules.tenants.createTenant({
        config: { label: `user-${Date.now()}` }, // No PII in label
      })
      tenantId = tenantRecord.id
    }

    // Provision DID for the tenant
    const userDid = await this.provisionTenantDid(tenantId!)

    // 4. Issue PlatformIdentityVC (PII goes into wallet, not our DB)
    const vcOfferUrl =
      options?.identityCard === false
        ? undefined
        : await this.issuePlatformIdentityVC(tenantId!, {
            displayName: claims.username,
            phone: claims.phone,
            email: claims.email,
            registeredAt: new Date().toISOString(),
            platformTenantId: tenantId!,
            platformName: process.env.PLATFORM_NAME || PRODUCT_NAME,
            verificationLevel: 'unverified',
          })

    // 5. Create SSI User Record - NO PII, NO PASSWORD stored
    const userId = crypto.randomUUID()
    db.prepare(
      `
      INSERT INTO ssi_users (
        id, tenant_id, did, phone_hash, email_hash, pin_hash, contact_hash_version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    ).run(
      userId,
      tenantId,
      userDid,
      phoneHash,
      emailHash,
      pinHash,
      phoneHash || emailHash ? CONTACT_HASH_VERSION : null,
      new Date().toISOString(),
      new Date().toISOString(),
    )
    if (claims.pin) {
      db.prepare('UPDATE ssi_users SET secret_kind = ? WHERE id = ?').run(secretKind(claims.pin), userId)
    }

    if (vcOfferUrl && tenantId) {
      void import('./OrgMembershipCredentialService')
        .then(({ orgMembershipCredentialService }) => {
          orgMembershipCredentialService.queuePlatformIdentityOffer({
            walletTenantId: tenantId!,
            offerUri: vcOfferUrl,
            displayName: claims.username,
          })
        })
        .catch((error: any) => {
          logger.warn({ error: error?.message }, 'Could not queue platform identity offer')
        })
    }

    // 6. Retroactive Issuance: Source-of-Truth Re-Issuance (Fastlane Fix)
    // We check the immutable payment ledger for past transactions and issue fresh receipts
    // This removes dependency on fragile Guest Wallet migration
    let retroactiveReceiptsQueued = 0
    if (claims.phone) {
      retroactiveReceiptsQueued = await this.countPastReceipts(claims.phone)
      if (retroactiveReceiptsQueued > 0) {
        // Run un-awaited to not block the UI response
        this.reissuePastReceipts(tenantId!, claims.phone, userId).catch((err) =>
          logger.error({ error: err.message, phone: '***' }, 'Retroactive issuance failed'),
        )
      }
    }

    // Clean up temp phone link if we claimed it
    if (claimedExisting && claims.phone) {
      await this.deletePhoneLink(tenantId!)
    }

    this.noteRegistryOptIn(tenantId!, claims.requestRegistryVerification)

    // Generate Auth Token
    const token = await this.generateSessionToken(userId, tenantId!, userDid)

    // The identity card waits in the inbox until the person accepts it. Saving other cards
    // automatically never includes this card.
    const vcOfferAutoAccepted = vcOfferUrl ? false : undefined

    return {
      tenantId: tenantId!,
      walletId: tenantId!,
      token,
      claimedExisting,
      vcOfferUrl,
      vcOfferAutoAccepted,
      retroactiveReceiptsQueued,
    }
  }

  /**
   * Login via VC Presentation (TRUE SSI)
   *
   * The holder signs a JWT presentation over the one-time challenge nonce and includes
   * their PlatformIdentityVC. A session is issued only when the presentation and
   * credential signatures verify, the credential comes from this platform's issuer,
   * the presenter is the credential subject and owns that DID in the account's wallet,
   * and the credential has not been revoked.
   */
  async loginWithVC(params: {
    vpJwt: string
    nonce: string
    deviceAssertion?: DeviceAssertion
  }): Promise<{ token: string; tenantId: string; claims: PlatformIdentityClaims }> {
    const db = DatabaseManager.getDatabase()
    const challenge = db
      .prepare('SELECT tenant_id FROM ssi_login_challenges WHERE nonce = ? AND expires_at > ?')
      .get(params.nonce, new Date().toISOString()) as { tenant_id?: string | null } | undefined
    if (!challenge) throw new Error('Invalid or expired login challenge')
    // A presented nonce is spent even when the presentation is garbage, so it cannot be retried.
    db.prepare('DELETE FROM ssi_login_challenges WHERE nonce = ?').run(params.nonce)

    let presentation: W3cJwtVerifiablePresentation
    try {
      presentation = W3cJwtVerifiablePresentation.fromSerializedJwt(params.vpJwt)
    } catch {
      throw new Error('Invalid presentation format')
    }

    const audience = loginAudience()
    const verification = await this.agent.w3cCredentials.verifyPresentation({
      presentation,
      challenge: params.nonce,
      domain: audience,
      verifyCredentialStatus: false,
    })
    if (!verification.isValid) throw new Error('Presentation verification failed')
    if (!verification.validations.presentationSignature?.isValid) {
      throw new PlatformIdentityError('holder_binding_failed', 'Presentation signature did not verify')
    }

    const identity = await this.verifiedPlatformIdentity(presentation, this.presentationSignerDid(presentation))
    this.requireEnrolledDevice(identity.tenantId, params.nonce, params.deviceAssertion)
    return this.sessionForVerifiedPresentation(presentation, identity.holderDid, identity)
  }

  /**
   * When Device Guard is on (org G2/G3 or the person's own switch), the enrolled phone must sign the
   * same login nonce. A browser cannot. An enrolled phone alone does not make it compulsory.
   */
  private requireEnrolledDevice(walletTenantId: string, nonce: string, assertion?: DeviceAssertion): void {
    const enrolled = deviceTrustService.list(walletTenantId).some((device) => !device.revokedAt)
    if (!enrolled) return
    if (!credentisGuardService.deviceGuardRequiredForWallet(walletTenantId)) return
    if (!assertion) {
      throw new PlatformIdentityError(
        'holder_binding_failed',
        'Confirm with fingerprint or face on the enrolled phone.',
      )
    }
    deviceTrustService.verifyAssertion({
      walletTenantId,
      assertion: { ...assertion, nonce, purpose: 'vc_login' },
      purpose: 'vc_login',
      consumeNonce: false,
    })
  }

  /**
   * Sign-in from a presentation whose signature, nonce and audience a Credo verifier
   * session has already checked (the OpenID4VP wallet login). The same issuer, status,
   * holder-binding and account checks as `loginWithVC` apply.
   */
  async loginWithVerifiedPresentation(
    presentation: W3cJwtVerifiablePresentation,
    verificationId?: string,
    secondFactor?: { tenantId: string; challengeId: string },
  ): Promise<{ token: string; tenantId: string; claims: PlatformIdentityClaims; mustChangePin?: boolean }> {
    const identity = await this.verifiedPlatformIdentity(presentation, this.presentationSignerDid(presentation))
    if (!verificationId) throw new Error('A device-approved verifier session is required')
    const device = requireDeviceLoginApproval(verificationId, identity.tenantId)
    if (secondFactor && identity.tenantId !== secondFactor.tenantId) {
      throw new PlatformIdentityError(
        'presenter_not_account_holder',
        'The phone approval belongs to a different account',
      )
    }
    const result = await this.sessionForVerifiedPresentation(
      presentation,
      identity.holderDid,
      identity,
      device.deviceKeyId,
    )
    if (!secondFactor) return result
    const completion = this.finishSecondFactorAfterWalletProof(secondFactor.challengeId, identity.tenantId)
    return { ...result, mustChangePin: completion.mustChangePin }
  }

  /**
   * Wallet sign-in with a staff card, where the edition lets the staff card stand in for the
   * identity card (`editionStaffCardSignsIn`). The card passes the same checks as opening an
   * organisation; the person on it must be the account whose enrolled phone approved this sign-in.
   */
  async loginWithVerifiedStaffCard(
    verified: unknown,
    verificationId: string,
    secondFactor?: { tenantId: string; challengeId: string },
  ): Promise<{ token: string; tenantId: string; claims: PlatformIdentityClaims; mustChangePin?: boolean }> {
    if (!editionStaffCardSignsIn()) {
      throw new PlatformIdentityError('identity_credential_missing', 'Sign in with your identity card')
    }
    const { OrganizationService } = await import('./OrganizationService')
    const { verifyPresentedStaffCard } = await import('./OrganizationEntryProofService')
    const { presentedHolderDid } = await import('./ActorCredentialProofService')
    const { card, userId } = verifyPresentedStaffCard(verified as any, new OrganizationService(this.agent))
    const user = DatabaseManager.getDatabase()
      .prepare('SELECT id, did, tenant_id FROM ssi_users WHERE id = ?')
      .get(userId) as { id: string; did: string; tenant_id: string } | undefined
    if (!user?.tenant_id) throw new PlatformIdentityError('account_not_found', 'User not found')
    const holderDid = presentedHolderDid(verified)
    if (holderDid && !(await this.walletOwnsDid(user.tenant_id, user.did, holderDid))) {
      throw new PlatformIdentityError('presenter_not_account_holder', 'Presenter does not control this account')
    }
    const device = requireDeviceLoginApproval(verificationId, user.tenant_id)
    if (secondFactor && user.tenant_id !== secondFactor.tenantId) {
      throw new PlatformIdentityError('presenter_not_account_holder', 'The phone approval belongs to a different account')
    }
    DatabaseManager.getDatabase()
      .prepare('UPDATE ssi_users SET last_login_at = ? WHERE id = ?')
      .run(new Date().toISOString(), user.id)
    const token = await this.generateSessionToken(user.id, user.tenant_id, user.did, device.deviceKeyId)
    const claims = {
      displayName: String(card.subject.employeeName || ''),
      email: typeof card.subject.email === 'string' ? card.subject.email : undefined,
      platformTenantId: user.tenant_id,
      tenantId: user.tenant_id,
    } as unknown as PlatformIdentityClaims
    const result = { token, tenantId: user.tenant_id, claims }
    if (!secondFactor) return result
    const completion = this.finishSecondFactorAfterWalletProof(secondFactor.challengeId, user.tenant_id)
    return { ...result, mustChangePin: completion.mustChangePin }
  }

  /** Device (+ card when Guard G3) after a wallet presentation already proved the card. */
  private finishSecondFactorAfterWalletProof(
    challengeId: string,
    tenantId: string,
  ): { mustChangePin: boolean } {
    const afterDevice = this.noteLoginSecondFactorDevice(challengeId, tenantId)
    if (afterDevice.complete) return { mustChangePin: afterDevice.mustChangePin }
    if (afterDevice.needsCard) {
      const afterCard = this.noteLoginSecondFactorCard(challengeId, tenantId)
      if (!afterCard.complete) {
        throw new StatusException('Confirm with your enrolled phone to finish Credentis Guard.', 401)
      }
      return { mustChangePin: afterCard.mustChangePin }
    }
    throw new StatusException('Confirm with your enrolled phone to finish Credentis Guard.', 401)
  }

  /**
   * Finish a PIN Guard challenge with a verified staff or identity card (G3 Card Guard), after
   * the enrolled phone has already confirmed the device factor when required.
   */
  public async completeSecondFactorWithCard(input: {
    challengeId: string
    challengeToken: string
    verificationId: string
  }): Promise<{ token: string; tenantId: string; mustChangePin: boolean }> {
    const pending = this.pendingLoginSecondFactor(input.challengeId, input.challengeToken)
    if (Number(pending.require_card) !== 1) {
      throw new StatusException('This sign-in does not ask for a staff or identity card.', 400)
    }
    if (Number(pending.require_device) === 1 && !pending.device_ok_at) {
      throw new StatusException('Confirm with your enrolled phone first, then share your staff card.', 401)
    }
    // verificationId must be a wallet login bound to this Guard challenge and device-approved.
    const login = DatabaseManager.getDatabase()
      .prepare(
        `SELECT login_id, expected_tenant_id, second_factor_challenge_id, consumed_at
           FROM wallet_login_sessions WHERE login_id = ?`,
      )
      .get(input.verificationId) as
      | {
          login_id: string
          expected_tenant_id: string | null
          second_factor_challenge_id: string | null
          consumed_at: string | null
        }
      | undefined
    if (
      !login ||
      login.second_factor_challenge_id !== input.challengeId ||
      login.expected_tenant_id !== pending.tenant_id
    ) {
      throw new StatusException('Share your staff or identity card for this Credentis Guard sign-in.', 401)
    }
    const { requireDeviceLoginApproval } = await import('./PersonalSessionPolicy')
    requireDeviceLoginApproval(input.verificationId, pending.tenant_id)
    const completion = this.noteLoginSecondFactorCard(input.challengeId, pending.tenant_id)
    if (!completion.complete) {
      throw new StatusException('Credentis Guard could not finish this sign-in. Start again.', 401)
    }
    const user = DatabaseManager.getDatabase()
      .prepare('SELECT id, tenant_id, did, pin_change_required FROM ssi_users WHERE id = ?')
      .get(pending.user_id) as { id: string; tenant_id: string; did?: string; pin_change_required?: number } | undefined
    if (!user || user.tenant_id !== pending.tenant_id) {
      throw new StatusException('This account is unavailable. Start again.', 401)
    }
    const token = await this.generateSessionToken(user.id, user.tenant_id, user.did)
    return {
      token,
      tenantId: user.tenant_id,
      mustChangePin: Number(user.pin_change_required || 0) === 1,
    }
  }

  public async sessionForTrustedDevice(
    tenantId: string,
    deviceKeyId: string,
  ): Promise<{ token: string; tenantId: string }> {
    const account = DatabaseManager.getDatabase()
      .prepare('SELECT id, did FROM ssi_users WHERE tenant_id = ?')
      .get(tenantId) as { id: string; did: string } | undefined
    if (!account) throw new Error('Account unavailable')
    const device = deviceTrustService.getVerifiedDevice(deviceKeyId)
    if (device.walletTenantId !== tenantId) throw new Error('This device belongs to a different account')
    const token = await this.generateSessionToken(account.id, tenantId, account.did, deviceKeyId)
    return { token, tenantId }
  }

  public pinDigest(pin: string): string {
    return this.hashPin(pin)
  }

  public verifyEnrollmentPin(tenantId: string, pin: string): void {
    const db = DatabaseManager.getDatabase()
    const row = db.prepare('SELECT pin_hash FROM ssi_users WHERE tenant_id = ?').get(tenantId) as
      | { pin_hash: string | null }
      | undefined
    if (!row?.pin_hash || !verifyPin(pin, row.pin_hash)) {
      throw new Error('Confirm your account PIN to enroll this device.')
    }
    // A correct PIN is the moment an older, reversible hash can be replaced.
    if (needsRehash(row.pin_hash)) {
      db.prepare('UPDATE ssi_users SET pin_hash = ?, updated_at = ? WHERE tenant_id = ?').run(
        hashPin(pin),
        new Date().toISOString(),
        tenantId,
      )
    }
  }

  private async sessionForVerifiedPresentation(
    presentation: W3cJwtVerifiablePresentation,
    holderDid: string | undefined,
    known?: { user: { id: string; did: string }; tenantId: string; claims: Record<string, unknown> },
    deviceKeyId?: string,
  ): Promise<{ token: string; tenantId: string; claims: PlatformIdentityClaims }> {
    const resolved = known || (await this.verifiedPlatformIdentity(presentation, holderDid))
    const db = DatabaseManager.getDatabase()
    db.prepare('UPDATE ssi_users SET last_login_at = ? WHERE id = ?').run(new Date().toISOString(), resolved.user.id)
    const token = await this.generateSessionToken(resolved.user.id, resolved.tenantId, resolved.user.did, deviceKeyId)
    return {
      token,
      tenantId: resolved.tenantId,
      claims: resolved.claims as unknown as PlatformIdentityClaims,
    }
  }

  /**
   * The account behind a verified presentation of a PlatformIdentityVC, after the same
   * checks wallet sign-in applies: holder binding, trusted issuer, issued here and active,
   * and the presenter controls the account. Issues no session.
   */
  async verifiedPlatformIdentity(
    presentation: W3cJwtVerifiablePresentation,
    holderDid: string | undefined = this.presentationSignerDid(presentation),
  ): Promise<{
    user: { id: string; did: string }
    tenantId: string
    holderDid: string
    claims: Record<string, unknown>
  }> {
    const db = DatabaseManager.getDatabase()
    const presented = presentation.presentation.verifiableCredential
    const credential = (Array.isArray(presented) ? presented : [presented])
      .map((item) => (item instanceof W3cJwtVerifiableCredential ? item : undefined))
      .find((item) => item?.type.includes(PLATFORM_IDENTITY_VC_TYPE))
    if (!credential)
      throw new PlatformIdentityError(
        'identity_credential_missing',
        'Presentation does not contain a PlatformIdentityVC',
      )

    // Holder binding: the presentation signer must be the credential subject.
    const subjectIds = credential.credentialSubjectIds
    if (!holderDid || subjectIds.length === 0 || !subjectIds.includes(holderDid)) {
      throw new PlatformIdentityError('holder_binding_failed', 'Presentation is not bound to the credential subject')
    }

    // Issuer trust: only the platform issues PlatformIdentityVC.
    if (!(await this.platformIdentityIssuerDids()).has(credential.issuerId)) {
      throw new PlatformIdentityError('issuer_untrusted', 'Untrusted PlatformIdentityVC issuer')
    }

    // Status is fail-closed: the credential must be one this platform recorded as issued.
    const credentialId = credential.id || credential.jwt.payload.jti
    if (!credentialId)
      throw new PlatformIdentityError('credential_unrecognised', 'PlatformIdentityVC has no identifier')
    const { credentialLifecycleService } = await import('./ssi/CredentialLifecycleService')
    const { statusListAllocatorService } = await import('./ssi/StatusListAllocatorService')
    if (!credentialLifecycleService.isIssuedHere(credentialId))
      throw new PlatformIdentityError('credential_unrecognised', 'PlatformIdentityVC is not recognised')
    const status = statusListAllocatorService.getStatusByCredentialRef(credentialId)
    if (credentialLifecycleService.revocationOf(credentialId).revoked || (status && status !== 'valid')) {
      throw new PlatformIdentityError('credential_inactive', 'PlatformIdentityVC is not active')
    }

    const vcClaim = credential.jwt.payload.additionalClaims.vc as { credentialSubject?: unknown } | undefined
    const subject = Array.isArray(vcClaim?.credentialSubject)
      ? vcClaim?.credentialSubject[0]
      : vcClaim?.credentialSubject
    const claims = (subject && typeof subject === 'object' ? subject : {}) as Record<string, unknown>
    const tenantId = typeof claims.tenantId === 'string' ? claims.tenantId : undefined
    if (!tenantId) throw new PlatformIdentityError('account_not_found', 'VC missing tenantId claim')

    const user = db.prepare('SELECT * FROM ssi_users WHERE tenant_id = ?').get(tenantId) as any
    if (!user) throw new PlatformIdentityError('account_not_found', 'User not found')
    if (!(await this.walletOwnsDid(tenantId, user.did, holderDid))) {
      throw new PlatformIdentityError('presenter_not_account_holder', 'Presenter does not control this account')
    }

    return { user: { id: user.id, did: user.did }, tenantId, holderDid, claims }
  }

  /** Explicit allowlist when configured; otherwise only the pinned platform issuer DID. */
  private async platformIdentityIssuerDids(): Promise<Set<string>> {
    const configured = (process.env.PLATFORM_IDENTITY_ISSUER_DIDS || '')
      .split(',')
      .map((did) => did.trim())
      .filter(Boolean)
    if (configured.length > 0) return new Set(configured)
    const { platformIssuerDid } = await import('./ssi/PlatformIssuerDid')
    return new Set([await platformIssuerDid(this.agent.context)])
  }

  private presentationSignerDid(presentation: W3cJwtVerifiablePresentation): string | undefined {
    const kid = presentation.jwt.header.kid
    return typeof kid === 'string' && kid.startsWith('did:') ? kid.split('#')[0] : undefined
  }

  /** The holder DID is the account's registered DID or one created in its own wallet. */
  private async walletOwnsDid(
    tenantId: string,
    registeredDid: string | undefined,
    holderDid: string,
  ): Promise<boolean> {
    if (registeredDid && registeredDid === holderDid) return true
    const tenantAgent = await this.agent.modules.tenants.getTenantAgent({ tenantId })
    try {
      const created = await tenantAgent.dids.getCreatedDids({ did: holderDid })
      return created.length > 0
    } finally {
      await tenantAgent.endSession()
    }
  }

  /**
   * Login via Phone/Email + PIN (Web2-friendly fallback)
   * For users who prefer traditional UX
   */
  async loginWithPin(credentials: {
    phone?: string
    email?: string
    pin: string
    /** Explicit lost-phone recovery: allows OTP when org policy permits. */
    recovery?: boolean
  }): Promise<{
    token?: string
    tenantId: string
    mustChangePin: boolean
    secondFactor?: {
      challengeId: string
      challengeToken: string
      expiresAt: string
      mode: 'step_up' | 'recovery'
      requiredLevel: string
      requireDevice: boolean
      requireCard: boolean
      allowOtp: boolean
    }
  }> {
    const db = DatabaseManager.getDatabase()

    if (!credentials.phone?.trim() && !credentials.email?.trim()) throw new Error('Phone or Email required')

    const typedPhone = credentials.phone?.trim() ? this.normalizePhone(credentials.phone) : undefined
    const typedEmail = credentials.email?.trim() ? normalizeContactEmail(credentials.email) : undefined
    const kind: 'phone' | 'email' = typedPhone ? 'phone' : 'email'
    const typed = typedPhone || typedEmail || ''
    // The hash matches the account that bound this phone or email. When the team saved it on a
    // member and it was never bound, that member's account is the one. When it was bound to a
    // second account that is on no team, the PIN stays the one they already use and the session
    // is the team account, so signing in with either opens the organisation.
    let user = (
      typedPhone ? this.findUserByContact(typedPhone) : this.findUserByContact(undefined, typedEmail)
    ) as any
    let sessionUser = user
    let bindTypedContact = false
    let openedTeamAccount = false
    if (!user) {
      const memberId = this.soleTeamMember(kind, typed)
      user = memberId ? this.loadAccount(memberId) : undefined
      if (!user) throw new Error('Invalid credentials')
      sessionUser = user
      bindTypedContact = true
    } else if (!this.hasActiveMembership(user.id)) {
      const memberId = this.soleTeamMember(kind, typed)
      const member = memberId && memberId !== user.id ? this.loadAccount(memberId) : undefined
      if (member) {
        sessionUser = member
        openedTeamAccount = true
      }
    }

    if (!user) throw new Error('Invalid credentials')

    this.assertPinNotLocked(user)

    // An invited account has no PIN until the person opens their invite link and chooses one.
    // The organisation never sets that PIN, and nobody else can claim it by guessing first.
    if (!user.pin_hash && memberInviteService.wasInvited(user.id)) {
      throw new InviteRequiredError()
    }
    if (!user.pin_hash) {
      db.prepare(
        'UPDATE ssi_users SET pin_hash = ?, secret_kind = ?, pin_attempts = 0, pin_locked_until = NULL, updated_at = ? WHERE id = ?',
      ).run(hashPin(credentials.pin), secretKind(credentials.pin), new Date().toISOString(), user.id)
    } else if (!verifyPin(credentials.pin, user.pin_hash)) {
      this.notePinFailure(user.id, Number(user.pin_attempts || 0))
      throw new Error('Invalid credentials')
    } else if (needsRehash(user.pin_hash)) {
      db.prepare('UPDATE ssi_users SET pin_hash = ?, updated_at = ? WHERE id = ?').run(
        hashPin(credentials.pin),
        new Date().toISOString(),
        user.id,
      )
    }

    this.clearPinFailures(user.id)
    if (bindTypedContact) this.claimFreeSignIn(sessionUser.id, typedPhone, typedEmail)
    else if (!openedTeamAccount) this.rememberTeamSignIn(user.id)
    this.upgradeContactHashes(
      user.id,
      credentials.phone ? this.normalizePhone(credentials.phone) : undefined,
      openedTeamAccount ? undefined : credentials.email,
    )

    // Update last login on the account the session opens. That is the team account when the
    // phone or email they typed belongs to a second sign-in of the same person.
    db.prepare('UPDATE ssi_users SET last_login_at = ? WHERE id = ?').run(new Date().toISOString(), sessionUser.id)

    // Records issued before holder custody are rebound to this wallet's own key in the background.
    void import('./ssi/CustodyRebindService').then(({ custodyRebindService }) =>
      custodyRebindService.scheduleRebind(sessionUser.tenant_id),
    )

    const mustChangePin = openedTeamAccount ? false : Number(user.pin_change_required || 0) === 1
    const guard = credentisGuardService.challengeAfterPin({
      userId: sessionUser.id,
      walletTenantId: sessionUser.tenant_id,
      recovery: credentials.recovery === true,
    })
    if (guard) {
      return {
        tenantId: sessionUser.tenant_id,
        mustChangePin,
        secondFactor: this.createLoginSecondFactor(sessionUser.id, sessionUser.tenant_id, guard),
      }
    }

    const token = await this.generateSessionToken(sessionUser.id, sessionUser.tenant_id, sessionUser.did)
    return { token, tenantId: sessionUser.tenant_id, mustChangePin }
  }

  private createLoginSecondFactor(
    userId: string,
    tenantId: string,
    guard: {
      mode: 'step_up' | 'recovery'
      requiredLevel: string
      requireDevice: boolean
      requireCard: boolean
      allowOtp: boolean
    },
  ): {
    challengeId: string
    challengeToken: string
    expiresAt: string
    mode: 'step_up' | 'recovery'
    requiredLevel: string
    requireDevice: boolean
    requireCard: boolean
    allowOtp: boolean
  } {
    const now = new Date().toISOString()
    DatabaseManager.getDatabase()
      .prepare(
        `DELETE FROM login_second_factor_challenges
          WHERE julianday(expires_at) < julianday(?, '-1 day')
             OR julianday(used_at) < julianday(?, '-1 day')`,
      )
      .run(now, now)
    const id = crypto.randomUUID()
    const challengeToken = crypto.randomBytes(32).toString('base64url')
    const expiresAt = new Date(Date.now() + LOGIN_SECOND_FACTOR_TTL_MS).toISOString()
    DatabaseManager.getDatabase()
      .prepare(
        `INSERT INTO login_second_factor_challenges
          (id, user_id, tenant_id, token_hash, expires_at, mode, require_device, require_card, allow_otp, required_level)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        userId,
        tenantId,
        crypto.createHash('sha256').update(challengeToken).digest('hex'),
        expiresAt,
        guard.mode,
        guard.requireDevice ? 1 : 0,
        guard.requireCard ? 1 : 0,
        guard.allowOtp ? 1 : 0,
        guard.requiredLevel,
      )
    return {
      challengeId: id,
      challengeToken,
      expiresAt,
      mode: guard.mode,
      requiredLevel: guard.requiredLevel,
      requireDevice: guard.requireDevice,
      requireCard: guard.requireCard,
      allowOtp: guard.allowOtp,
    }
  }

  private pendingLoginSecondFactor(id: string, token: string): LoginSecondFactorChallenge {
    const row = DatabaseManager.getDatabase()
      .prepare('SELECT * FROM login_second_factor_challenges WHERE id = ?')
      .get(id) as LoginSecondFactorChallenge | undefined
    const supplied = crypto
      .createHash('sha256')
      .update(String(token || ''))
      .digest()
    const expected = Buffer.from(row?.token_hash || '', 'hex')
    if (
      !row ||
      !token ||
      row.used_at ||
      Date.parse(row.expires_at) <= Date.now() ||
      expected.length !== supplied.length ||
      !crypto.timingSafeEqual(expected, supplied)
    ) {
      throw new StatusException('This sign-in step is unavailable or has expired. Start again.', 401)
    }
    return row
  }

  public secondFactorWallet(id: string, token: string): { tenantId: string } {
    const challenge = this.pendingLoginSecondFactor(id, token)
    return { tenantId: challenge.tenant_id }
  }

  public async sendLoginOtp(id: string, token: string, phone: string): Promise<{ expiresAt: string; sentTo: string }> {
    const db = DatabaseManager.getDatabase()
    const challenge = this.pendingLoginSecondFactor(id, token)
    if (Number(challenge.allow_otp) !== 1) {
      throw new StatusException(
        challenge.mode === 'recovery'
          ? 'A text or email code is not allowed for recovery on this account. Ask an owner or admin for help.'
          : 'Use your enrolled phone to confirm. A text or email code is only for lost-phone recovery.',
        403,
      )
    }
    const typed = String(phone || '').trim()
    const byEmail = typed.includes('@')
    const normalized = byEmail ? normalizeContactEmail(typed) : this.normalizePhone(typed)
    const account = (
      byEmail ? this.findUserByContact(undefined, normalized) : this.findUserByContact(normalized)
    ) as { id?: string } | undefined
    if (!normalized || account?.id !== challenge.user_id) {
      throw new StatusException(
        byEmail ? 'Enter the email on this account.' : 'Enter the phone number on this account.',
        400,
      )
    }
    if (challenge.otp_sent_at && Date.now() - Date.parse(challenge.otp_sent_at) < LOGIN_OTP_RESEND_MS) {
      throw new StatusException('Wait a minute before requesting another code.', 429)
    }
    if (Number(challenge.otp_attempts) >= LOGIN_OTP_MAX_ATTEMPTS) {
      throw new StatusException('Too many incorrect codes. Start signing in again.', 429)
    }
    const code = String(crypto.randomInt(100000, 1000000))
    const salt = crypto.randomBytes(16).toString('hex')
    const otpHash = contactHash(`login-otp:${salt}:${code}`)
    const expiresAt = new Date(Date.now() + LOGIN_OTP_TTL_MS).toISOString()
    const sentAt = new Date().toISOString()
    const cooldown = new Date(Date.now() - LOGIN_OTP_RESEND_MS).toISOString()
    const windowStart = new Date(Date.now() - LOGIN_OTP_SEND_WINDOW_MS).toISOString()
    db.transaction(() => {
      const recent = db
        .prepare(
          `SELECT COUNT(*) AS count FROM login_second_factor_challenges
            WHERE user_id = ? AND otp_sent_at > ?`,
        )
        .get(challenge.user_id, windowStart) as { count: number }
      if (Number(recent.count) >= LOGIN_OTP_MAX_SENDS) {
        throw new StatusException('Too many sign-in codes requested. Wait 15 minutes and try again.', 429)
      }
      const claimed = db
        .prepare(
          `UPDATE login_second_factor_challenges
                SET otp_hash = ?, otp_salt = ?, otp_expires_at = ?, otp_sent_at = ?
            WHERE id = ? AND used_at IS NULL AND expires_at > ?
              AND otp_attempts < ? AND (otp_sent_at IS NULL OR otp_sent_at <= ?)`,
        )
        .run(otpHash, salt, expiresAt, sentAt, id, sentAt, LOGIN_OTP_MAX_ATTEMPTS, cooldown)
      if (claimed.changes !== 1) throw new StatusException('Wait before requesting another code, or start again.', 429)
    })()
    const message = `${PRODUCT_NAME} sign-in code: ${code}. It expires in 5 minutes. Do not share it.`
    const delivery = byEmail
      ? await notificationService
          .sendEmail({ to: normalized, subject: `${PRODUCT_NAME} sign-in code`, text: message })
          .catch(() => ({ success: false }))
      : await notificationService.sendSms(normalized, message, { logRecipient: false })
    if (!delivery.success) {
      db.prepare(
        `UPDATE login_second_factor_challenges
            SET otp_hash = NULL, otp_salt = NULL, otp_expires_at = NULL
          WHERE id = ? AND otp_sent_at = ? AND used_at IS NULL`,
      ).run(id, sentAt)
      throw new StatusException(
        byEmail
          ? 'We could not send an email. Try phone approval or try again later.'
          : 'We could not send a text message. Try phone approval or try again later.',
        503,
      )
    }
    if (byEmail) return { expiresAt, sentTo: maskEmail(normalized) }
    const digits = normalized.replace(/\D/g, '')
    return { expiresAt, sentTo: `****${digits.slice(-4)}` }
  }

  public async verifyLoginOtp(
    id: string,
    token: string,
    code: string,
  ): Promise<{ token: string; tenantId: string; mustChangePin: boolean; mustReenrolDevice?: boolean }> {
    const db = DatabaseManager.getDatabase()
    const challenge = this.pendingLoginSecondFactor(id, token)
    if (Number(challenge.allow_otp) !== 1) {
      throw new StatusException(
        'Use your enrolled phone to confirm. A text or email code is only for lost-phone recovery.',
        403,
      )
    }
    if (
      !challenge.otp_hash ||
      !challenge.otp_salt ||
      !challenge.otp_expires_at ||
      Date.parse(challenge.otp_expires_at) <= Date.now() ||
      Number(challenge.otp_attempts) >= LOGIN_OTP_MAX_ATTEMPTS
    ) {
      throw new StatusException('That code has expired. Request a new one.', 401)
    }
    const supplied = Buffer.from(contactHash(`login-otp:${challenge.otp_salt}:${String(code || '')}`), 'hex')
    const expected = Buffer.from(challenge.otp_hash, 'hex')
    const matches =
      /^\d{6}$/.test(String(code || '')) &&
      expected.length === supplied.length &&
      crypto.timingSafeEqual(expected, supplied)
    if (!matches) {
      db.prepare(
        `UPDATE login_second_factor_challenges SET otp_attempts = otp_attempts + 1
          WHERE id = ? AND used_at IS NULL AND otp_attempts < ?`,
      ).run(id, LOGIN_OTP_MAX_ATTEMPTS)
      throw new StatusException('That code is not right. Try again.', 401)
    }
    const usedAt = new Date().toISOString()
    const claimed = db
      .prepare(
        `UPDATE login_second_factor_challenges SET used_at = ?
          WHERE id = ? AND user_id = ? AND used_at IS NULL AND expires_at > ?
            AND otp_expires_at > ? AND otp_attempts < ?`,
      )
      .run(usedAt, id, challenge.user_id, usedAt, usedAt, LOGIN_OTP_MAX_ATTEMPTS)
    if (claimed.changes !== 1) throw new StatusException('This sign-in step has already been used.', 401)
    const user = db
      .prepare('SELECT id, tenant_id, did, pin_change_required FROM ssi_users WHERE id = ?')
      .get(challenge.user_id) as
      | { id: string; tenant_id: string; did?: string; pin_change_required?: number }
      | undefined
    if (!user || user.tenant_id !== challenge.tenant_id)
      throw new StatusException('This account is unavailable. Start again.', 401)
    const recovery = challenge.mode === 'recovery'
    if (recovery) {
      const { credentisGuardService } = await import('./CredentisGuardService')
      credentisGuardService.revokeAllLoginDevices(user.tenant_id, 'otp_recovery')
      void import('./AuditService').then(({ auditService }) =>
        auditService.logAction({
          tenantId: user.tenant_id,
          actionType: 'credentis_guard_recovery_otp',
          resourceId: user.id,
          details: { challengeId: id },
        }),
      )
    }
    // Recovery sessions are scoped to Sign-in and security until Device Guard is enrolled again.
    const sessionToken = await this.generateSessionToken(
      user.id,
      user.tenant_id,
      user.did,
      undefined,
      recovery ? { guardReenrol: true } : undefined,
    )
    return {
      token: sessionToken,
      tenantId: user.tenant_id,
      mustChangePin: Number(user.pin_change_required || 0) === 1,
      ...(recovery ? { mustReenrolDevice: true } : {}),
    }
  }

  /**
   * Device factor for Credentis Guard (biometric unlock of the enrolled login key).
   * Returns `complete: false` when Card Guard still needs a staff/identity presentation.
   */
  public noteLoginSecondFactorDevice(
    id: string,
    tenantId: string,
  ): { complete: boolean; mustChangePin: boolean; needsCard: boolean } {
    const db = DatabaseManager.getDatabase()
    const now = new Date().toISOString()
    const challenge = db
      .prepare(
        `SELECT * FROM login_second_factor_challenges
          WHERE id = ? AND tenant_id = ? AND used_at IS NULL AND expires_at > ?`,
      )
      .get(id, tenantId, now) as LoginSecondFactorChallenge | undefined
    if (!challenge) throw new StatusException('This sign-in step is unavailable or has expired. Start again.', 401)
    db.prepare(
      `UPDATE login_second_factor_challenges SET device_ok_at = COALESCE(device_ok_at, ?) WHERE id = ? AND used_at IS NULL`,
    ).run(now, id)
    return this.finishLoginSecondFactorIfReady(id, tenantId)
  }

  /** Card factor for Credentis Guard G3 (live holder-bound staff or identity presentation). */
  public noteLoginSecondFactorCard(
    id: string,
    tenantId: string,
  ): { complete: boolean; mustChangePin: boolean; needsCard: boolean } {
    const db = DatabaseManager.getDatabase()
    const now = new Date().toISOString()
    const challenge = db
      .prepare(
        `SELECT * FROM login_second_factor_challenges
          WHERE id = ? AND tenant_id = ? AND used_at IS NULL AND expires_at > ?`,
      )
      .get(id, tenantId, now) as LoginSecondFactorChallenge | undefined
    if (!challenge) throw new StatusException('This sign-in step is unavailable or has expired. Start again.', 401)
    if (Number(challenge.require_card) !== 1) {
      throw new StatusException('This sign-in does not ask for a staff or identity card.', 400)
    }
    db.prepare(
      `UPDATE login_second_factor_challenges SET card_ok_at = COALESCE(card_ok_at, ?) WHERE id = ? AND used_at IS NULL`,
    ).run(now, id)
    return this.finishLoginSecondFactorIfReady(id, tenantId)
  }

  /** @deprecated Prefer noteLoginSecondFactorDevice — kept for callers that treat device as full completion. */
  public completeLoginSecondFactor(id: string, tenantId: string): { mustChangePin: boolean; complete?: boolean; needsCard?: boolean } {
    const result = this.noteLoginSecondFactorDevice(id, tenantId)
    if (!result.complete) {
      throw new StatusException('Confirm with your staff card or identity card to finish Credentis Guard.', 401)
    }
    return result
  }

  private finishLoginSecondFactorIfReady(
    id: string,
    tenantId: string,
  ): { complete: boolean; mustChangePin: boolean; needsCard: boolean } {
    const db = DatabaseManager.getDatabase()
    const now = new Date().toISOString()
    const challenge = db
      .prepare(`SELECT * FROM login_second_factor_challenges WHERE id = ? AND tenant_id = ?`)
      .get(id, tenantId) as LoginSecondFactorChallenge | undefined
    if (!challenge || challenge.used_at) {
      throw new StatusException('This sign-in step is unavailable or has expired. Start again.', 401)
    }
    const needDevice = Number(challenge.require_device) === 1
    const needCard = Number(challenge.require_card) === 1
    const deviceOk = !needDevice || Boolean(challenge.device_ok_at)
    const cardOk = !needCard || Boolean(challenge.card_ok_at)
    // Re-read after updates in the same call
    const fresh = db
      .prepare(`SELECT device_ok_at, card_ok_at FROM login_second_factor_challenges WHERE id = ?`)
      .get(id) as { device_ok_at: string | null; card_ok_at: string | null }
    const deviceReady = !needDevice || Boolean(fresh.device_ok_at || challenge.device_ok_at)
    const cardReady = !needCard || Boolean(fresh.card_ok_at || challenge.card_ok_at)
    void deviceOk
    void cardOk
    if (!deviceReady || !cardReady) {
      const user = db
        .prepare('SELECT pin_change_required FROM ssi_users WHERE id = ? AND tenant_id = ?')
        .get(challenge.user_id, tenantId) as { pin_change_required?: number } | undefined
      return {
        complete: false,
        needsCard: needCard && !cardReady,
        mustChangePin: Number(user?.pin_change_required || 0) === 1,
      }
    }
    const claimed = db
      .prepare(
        `UPDATE login_second_factor_challenges SET used_at = ?
          WHERE id = ? AND tenant_id = ? AND used_at IS NULL AND expires_at > ?
          RETURNING user_id`,
      )
      .get(now, id, tenantId, now) as { user_id: string } | undefined
    if (!claimed) throw new StatusException('This sign-in step is unavailable or has expired. Start again.', 401)
    const user = db
      .prepare('SELECT pin_change_required FROM ssi_users WHERE id = ? AND tenant_id = ?')
      .get(claimed.user_id, tenantId) as { pin_change_required?: number } | undefined
    if (!user) throw new StatusException('This account is unavailable. Start again.', 401)
    return { complete: true, needsCard: false, mustChangePin: Number(user.pin_change_required || 0) === 1 }
  }

  /**
   * The person replaces their PIN while signed in: the current one proves it is them. Ends every
   * other sign-in (session version moves on) and returns a fresh session for this one.
   */
  async changePin(userId: string, currentPin: string, newPin: string): Promise<{ token: string; tenantId: string }> {
    const db = DatabaseManager.getDatabase()
    const user = db
      .prepare('SELECT id, tenant_id, did, pin_hash, pin_attempts, pin_locked_until FROM ssi_users WHERE id = ?')
      .get(userId) as
      | {
          id: string
          tenant_id: string
          did?: string
          pin_hash?: string | null
          pin_attempts?: number
          pin_locked_until?: string | null
        }
      | undefined
    if (!user) throw new Error('This account is unavailable')
    this.assertPinNotLocked(user)
    if (!user.pin_hash || !verifyPin(String(currentPin || ''), user.pin_hash)) {
      this.notePinFailure(user.id, Number(user.pin_attempts || 0))
      throw new Error('Your current PIN or password is not right')
    }
    const problem = secretProblem(String(newPin || ''))
    if (problem) throw new Error(problem)
    if (verifyPin(newPin, user.pin_hash)) throw new Error('Choose something different from the one you have now')
    db.prepare(
      `UPDATE ssi_users
          SET pin_hash = ?, secret_kind = ?, pin_change_required = 0, pin_attempts = 0, pin_locked_until = NULL,
              session_version = session_version + 1, updated_at = ?
        WHERE id = ?`,
    ).run(hashPin(newPin), secretKind(newPin), new Date().toISOString(), user.id)
    const token = await this.generateSessionToken(user.id, user.tenant_id, user.did)
    return { token, tenantId: user.tenant_id }
  }

  /**
   * An owner or admin gives someone who has never chosen a PIN a temporary one, for a person
   * with no email or WhatsApp. Their first sign-in only opens the change-PIN screen, and any
   * open invite link stops working. Never replaces a PIN the person chose themselves.
   */
  setTemporaryPin(userId: string, pin: string): void {
    const problem = pinProblem(String(pin || ''))
    if (problem) throw new Error(problem.replace('Choose a PIN', 'Give a temporary PIN'))
    const db = DatabaseManager.getDatabase()
    const set = db.transaction(() => {
      const result = db
        .prepare(
          `UPDATE ssi_users SET pin_hash = ?, pin_change_required = 1, pin_attempts = 0, pin_locked_until = NULL,
                  updated_at = ?
            WHERE id = ? AND pin_hash IS NULL`,
        )
        .run(hashPin(pin), new Date().toISOString(), userId)
      if (result.changes) memberInviteService.markUsed(userId)
      return result.changes > 0
    })()
    if (!set) throw new Error('They have already chosen their own PIN')
  }

  /**
   * The person adds or changes the phone number or email they sign in with. Only they can: a code
   * goes to the new phone or email, and `finishContactChange` also asks for their PIN or password.
   * An organisation never changes it for them.
   */
  async startContactChange(
    userId: string,
    kind: 'phone' | 'email',
    value: string,
  ): Promise<{ changeId: string; sentTo: string; expiresAt: string; joins?: { needsSecret: boolean } }> {
    const db = DatabaseManager.getDatabase()
    const contact = this.cleanSignInContact(kind, value)
    const owner = (
      kind === 'phone' ? this.findUserByContact(contact) : this.findUserByContact(undefined, contact)
    ) as { id: string; pin_hash?: string | null } | undefined
    if (owner?.id === userId) {
      throw new StatusException(
        kind === 'phone' ? 'You already sign in with that number.' : 'You already sign in with that email.',
        400,
      )
    }
    // The number or email opens another account. If it is theirs too, finishing joins the two: the
    // code proves they hold that phone or email, and that account's PIN or password proves the rest.
    const now = Date.now()
    const recent = db
      .prepare(
        `SELECT created_at FROM contact_change_challenges
          WHERE user_id = ? AND created_at > ? ORDER BY created_at DESC`,
      )
      .all(userId, new Date(now - CONTACT_CODE_WINDOW_MS).toISOString()) as Array<{ created_at: string }>
    if (recent[0] && now - Date.parse(recent[0].created_at) < CONTACT_CODE_RESEND_MS) {
      throw new StatusException('Wait a minute before asking for another code.', 429)
    }
    if (recent.length >= CONTACT_CODE_MAX_SENDS) {
      throw new StatusException('Too many codes asked for. Wait an hour and try again.', 429)
    }
    const code = String(crypto.randomInt(100000, 1000000))
    const salt = crypto.randomBytes(16).toString('hex')
    const changeId = crypto.randomUUID()
    const expiresAt = new Date(now + CONTACT_CODE_TTL_MS).toISOString()
    const message = `${PRODUCT_NAME} code to sign in with this ${kind === 'phone' ? 'number' : 'email'}: ${code}. It expires in 10 minutes. Do not share it.`
    const delivery =
      kind === 'phone'
        ? await notificationService.sendSms(contact, message, { logRecipient: false })
        : await notificationService
            .sendEmail({ to: contact, subject: `${PRODUCT_NAME} code to confirm your email`, text: message })
            .catch(() => ({ success: false }))
    if (!delivery.success) {
      throw new StatusException(
        kind === 'phone'
          ? 'We could not send a text message to that number. Check it and try again.'
          : 'We could not send an email to that address. Check it and try again.',
        503,
      )
    }
    db.prepare(
      `INSERT INTO contact_change_challenges
         (id, user_id, kind, contact_value, code_hash, code_salt, attempts, expires_at, created_at, other_user_id)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    ).run(
      changeId,
      userId,
      kind,
      this.encryptPII(contact),
      contactHash(`contact-change:${salt}:${code}`),
      salt,
      expiresAt,
      new Date(now).toISOString(),
      owner?.id ?? null,
    )
    const sentTo = kind === 'phone' ? `****${contact.slice(-4)}` : maskEmail(contact)
    return { changeId, sentTo, expiresAt, ...(owner ? { joins: { needsSecret: Boolean(owner.pin_hash) } } : {}) }
  }

  /** Finishes `startContactChange` with the code and the person's current PIN or password. */
  async finishContactChange(
    userId: string,
    changeId: string,
    code: string,
    secret: string,
    otherSecret?: string,
  ): Promise<{ kind: 'phone' | 'email'; joined?: boolean; signInAgain?: boolean }> {
    const db = DatabaseManager.getDatabase()
    const user = db
      .prepare('SELECT id, pin_hash, pin_attempts, pin_locked_until FROM ssi_users WHERE id = ?')
      .get(userId) as
      | { id: string; pin_hash?: string | null; pin_attempts?: number; pin_locked_until?: string | null }
      | undefined
    if (!user) throw new StatusException('This account is unavailable.', 401)
    const row = db
      .prepare('SELECT * FROM contact_change_challenges WHERE id = ? AND user_id = ?')
      .get(changeId, userId) as
      | {
          id: string
          kind: 'phone' | 'email'
          contact_value: string
          code_hash: string
          code_salt: string
          attempts: number
          expires_at: string
          used_at: string | null
        }
      | undefined
    if (!row || row.used_at || Date.parse(row.expires_at) <= Date.now() || row.attempts >= CONTACT_CODE_MAX_ATTEMPTS) {
      throw new StatusException('That code has expired. Ask for a new one.', 410)
    }
    this.assertPinNotLocked(user)
    if (!user.pin_hash || !verifyPin(String(secret || ''), user.pin_hash)) {
      this.notePinFailure(user.id, Number(user.pin_attempts || 0))
      throw new StatusException('Your PIN or password is not right.', 401)
    }
    const supplied = Buffer.from(contactHash(`contact-change:${row.code_salt}:${String(code || '').trim()}`), 'hex')
    const expected = Buffer.from(row.code_hash, 'hex')
    const matches =
      /^\d{6}$/.test(String(code || '').trim()) &&
      supplied.length === expected.length &&
      crypto.timingSafeEqual(supplied, expected)
    if (!matches) {
      db.prepare('UPDATE contact_change_challenges SET attempts = attempts + 1 WHERE id = ?').run(row.id)
      throw new StatusException('That code is not right. Try again.', 401)
    }
    this.clearPinFailures(user.id)
    const contact = this.decryptPII(row.contact_value)
    const owner = (
      row.kind === 'phone' ? this.findUserByContact(contact) : this.findUserByContact(undefined, contact)
    ) as
      | { id: string; pin_hash?: string | null; pin_attempts?: number; pin_locked_until?: string | null }
      | undefined
    if (owner && owner.id !== userId) {
      if (owner.pin_hash) {
        this.assertPinNotLocked(owner)
        if (!String(otherSecret || '')) {
          throw new StatusException(
            row.kind === 'phone'
              ? 'Enter the PIN or password you use with that number.'
              : 'Enter the PIN or password you use with that email.',
            400,
          )
        }
        if (!verifyPin(String(otherSecret), owner.pin_hash)) {
          this.notePinFailure(owner.id, Number(owner.pin_attempts || 0))
          throw new StatusException(
            row.kind === 'phone'
              ? 'The PIN or password for that number is not right.'
              : 'The PIN or password for that email is not right.',
            401,
          )
        }
        this.clearPinFailures(owner.id)
      }
      const spent = db
        .prepare('UPDATE contact_change_challenges SET used_at = ? WHERE id = ? AND used_at IS NULL')
        .run(new Date().toISOString(), row.id)
      if (spent.changes !== 1) throw new StatusException('That code was already used.', 410)
      const kept = await this.joinAccounts(userId, owner.id, { kind: row.kind, contact })
      return { kind: row.kind, joined: true, signInAgain: kept !== userId }
    }
    const now = new Date().toISOString()
    db.transaction(() => {
      const spent = db
        .prepare('UPDATE contact_change_challenges SET used_at = ? WHERE id = ? AND used_at IS NULL')
        .run(now, row.id)
      if (spent.changes !== 1) throw new StatusException('That code was already used.', 410)
      db.prepare(
        `UPDATE ssi_users SET ${row.kind === 'phone' ? 'phone_hash' : 'email_hash'} = ?, updated_at = ? WHERE id = ?`,
      ).run(contactHash(contact), now, userId)
    })()
    try {
      const { OrganizationService } = await import('./OrganizationService')
      container
        .resolve(OrganizationService)
        .applySignInContact(userId, row.kind === 'phone' ? { phone: contact } : { email: contact })
    } catch (error: any) {
      logger.warn({ error: error?.message }, 'Sign-in contact changed, but the team records were not updated')
    }
    return { kind: row.kind }
  }

  /**
   * One person opened two accounts, one with a phone and one with an email, and has proved both are
   * theirs. The account on more teams is kept (then the one with phone sign-in, then the one they
   * are signed in to). Its teams, People records, phone and email become one sign-in. The other
   * account is kept as a record pointing at it: its sessions and phone keys stop working.
   * `keepCurrent` keeps the account they are joining with (an invite link, where the other
   * account never signed in). Returns the id of the account that was kept.
   */
  private async joinAccounts(
    currentUserId: string,
    otherUserId: string,
    added: { kind: 'phone' | 'email'; contact: string },
    options: { keepCurrent?: boolean } = {},
  ): Promise<string> {
    const db = DatabaseManager.getDatabase()
    type Account = { id: string; tenant_id: string; phone_hash: string | null; email_hash: string | null }
    const read = (id: string) =>
      db
        .prepare('SELECT id, tenant_id, phone_hash, email_hash FROM ssi_users WHERE id = ? AND merged_into IS NULL')
        .get(id) as Account | undefined
    const current = read(currentUserId)
    const other = read(otherUserId)
    if (!current || !other) throw new StatusException('This account is unavailable.', 401)
    const teams = (id: string) =>
      (db.prepare(`SELECT COUNT(*) AS n FROM org_memberships WHERE user_id = ? AND status = 'active'`).get(id) as {
        n: number
      }).n
    const phoneSignIn = (account: Account) =>
      Boolean(
        db
          .prepare(
            `SELECT 1 FROM device_keys WHERE wallet_tenant_id = ? AND key_usage = 'login'
                AND revoked_at IS NULL AND verified_at IS NOT NULL LIMIT 1`,
          )
          .get(account.tenant_id),
      )
    const otherFirst =
      !options.keepCurrent &&
      (teams(other.id) > teams(current.id) ||
        (teams(other.id) === teams(current.id) && phoneSignIn(other) && !phoneSignIn(current)))
    const kept = otherFirst ? other : current
    const dropped = otherFirst ? current : other
    const addedHash = contactHash(added.contact)
    const rank = (role: string) => (role === 'owner' ? 3 : role === 'admin' ? 2 : 1)
    const now = new Date().toISOString()
    const touchedOrgs = new Set<string>()

    db.transaction(() => {
      const keptRows = new Map(
        (
          db.prepare('SELECT id, org_tenant_id, role, status FROM org_memberships WHERE user_id = ?').all(kept.id) as Array<{
            id: string
            org_tenant_id: string
            role: string
            status: string
          }>
        ).map((row) => [row.org_tenant_id, row]),
      )
      const droppedRows = db
        .prepare('SELECT id, org_tenant_id, role, status FROM org_memberships WHERE user_id = ?')
        .all(dropped.id) as Array<{ id: string; org_tenant_id: string; role: string; status: string }>
      for (const row of droppedRows) {
        const mine = keptRows.get(row.org_tenant_id)
        if (!mine) {
          db.prepare('UPDATE org_memberships SET user_id = ?, updated_at = ? WHERE id = ?').run(kept.id, now, row.id)
          if (row.status === 'active') touchedOrgs.add(row.org_tenant_id)
          continue
        }
        if (row.status === 'active' && (mine.status !== 'active' || rank(row.role) > rank(mine.role))) {
          const role = mine.status === 'active' && rank(mine.role) >= rank(row.role) ? mine.role : row.role
          db.prepare(`UPDATE org_memberships SET status = 'active', role = ?, updated_at = ? WHERE id = ?`).run(
            role,
            now,
            mine.id,
          )
          touchedOrgs.add(row.org_tenant_id)
        }
        // Both were on this team: the second team contact goes and the staff card follows the kept account.
        if (mine.status === 'active') touchedOrgs.add(row.org_tenant_id)
        db.prepare(`UPDATE org_memberships SET status = 'merged', updated_at = ? WHERE id = ?`).run(now, row.id)
      }
      // People records and the platform person behind authorisation follow the account, unless
      // the kept account already has its own in that organisation.
      db.prepare(
        `UPDATE employees SET user_id = ? WHERE user_id = ?
           AND tenant_id NOT IN (SELECT tenant_id FROM employees WHERE user_id = ?)`,
      ).run(kept.id, dropped.id, kept.id)
      db.prepare(
        `UPDATE people SET subject_ref = ? WHERE subject_ref = ?
           AND organization_id NOT IN (SELECT organization_id FROM people WHERE subject_ref = ?)`,
      ).run(kept.id, dropped.id, kept.id)

      const phone = added.kind === 'phone' && kept.id === currentUserId ? addedHash : kept.phone_hash || dropped.phone_hash
      const email = added.kind === 'email' && kept.id === currentUserId ? addedHash : kept.email_hash || dropped.email_hash
      db.prepare(
        `UPDATE ssi_users SET phone_hash = NULL, email_hash = NULL, merged_into = ?, merged_at = ?,
                session_version = session_version + 1, updated_at = ? WHERE id = ?`,
      ).run(kept.id, now, now, dropped.id)
      db.prepare('UPDATE ssi_users SET phone_hash = ?, email_hash = ?, updated_at = ? WHERE id = ?').run(
        phone,
        email,
        now,
        kept.id,
      )
      db.prepare('UPDATE device_keys SET revoked_at = ? WHERE wallet_tenant_id = ? AND revoked_at IS NULL').run(
        now,
        dropped.tenant_id,
      )
    })()
    logger.info({ keptUserId: kept.id, droppedUserId: dropped.id, teams: touchedOrgs.size }, 'Two accounts joined')

    try {
      const { OrganizationService } = await import('./OrganizationService')
      await container.resolve(OrganizationService).accountsJoined(kept.id, dropped.id, [...touchedOrgs])
    } catch (error: any) {
      logger.warn({ error: error?.message }, 'Accounts joined, but the team records were not refreshed')
    }
    return kept.id
  }

  /** A phone number or email typed by the person, in the form its hash is kept under. */
  private cleanSignInContact(kind: 'phone' | 'email', value: string): string {
    const typed = String(value || '').trim()
    if (kind === 'email') {
      const email = normalizeContactEmail(typed)
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new StatusException('Enter a valid email address.', 400)
      }
      return email
    }
    const phone = this.normalizePhone(typed)
    if (!/^\d{9,15}$/.test(phone)) throw new StatusException('Enter a valid phone number.', 400)
    return phone
  }

  /** What the person still has to do to secure their account. */
  securityStatus(userId: string): SecurityStatus {
    const db = DatabaseManager.getDatabase()
    const user = db.prepare('SELECT * FROM ssi_users WHERE id = ?').get(userId) as
      | {
          tenant_id: string
          pin_hash?: string | null
          pin_change_required?: number
          phone_hash?: string | null
          email_hash?: string | null
          secret_kind?: string | null
          require_device_signin?: number
        }
      | undefined
    if (!user) throw new Error('This account is unavailable')
    const phoneKey = (usage: 'login' | 'payment') =>
      Boolean(
        db
          .prepare(
            `SELECT 1 FROM device_keys WHERE wallet_tenant_id = ? AND key_usage = ?
                AND revoked_at IS NULL AND verified_at IS NOT NULL LIMIT 1`,
          )
          .get(user.tenant_id, usage),
      )
    const handlesMoney = Boolean(
      db
        .prepare(
          `SELECT 1 FROM org_memberships WHERE user_id = ? AND status = 'active'
              AND role IN (${MONEY_STEP_ROLES.map(() => '?').join(', ')}) LIMIT 1`,
        )
        .get(userId, ...MONEY_STEP_ROLES),
    )
    return {
      mustChangePin: Number(user.pin_change_required || 0) === 1,
      hasPin: Boolean(user.pin_hash),
      secretKind: user.secret_kind === 'password' ? 'password' : 'pin',
      hasPhone: Boolean(user.phone_hash),
      hasEmail: Boolean(user.email_hash),
      phoneSignIn: phoneKey('login'),
      moneyConfirm: phoneKey('payment'),
      deviceGuardPersonal: Number(user.require_device_signin || 0) === 1 && phoneKey('login'),
      deviceGuardByOrg: credentisGuardService.requiredLevelForUser(userId) !== 'G1',
      handlesMoney,
    }
  }

  /** What the invite link shows before the person accepts: organisation, role, proposed name. */
  describeInvite(code: string): {
    orgName: string
    role: string
    proposedName?: string
    phoneHint?: string
    /** Invited by email only: the join page offers a phone number, which they may leave for later. */
    needsPhone: boolean
    /** Invited by email only: they can sign in with that email, so the phone is optional. */
    phoneOptional: boolean
    /** They already chose a PIN and are on the team. The link is a success, not a second signup. */
    alreadySignedIn: boolean
    /**
     * The country code of the invited number (or, for an email invite, of whoever sent it) and at
     * most one more digit, so the join page opens its phone field on that country.
     */
    phoneCountryDigits?: string
  } {
    const invite = memberInviteService.findOpenByCode(code)
    if (!invite) throw new Error('This invite link has expired or was replaced by a newer one')
    const db = DatabaseManager.getDatabase()
    const membership = db
      .prepare('SELECT role FROM org_memberships WHERE user_id = ? AND org_tenant_id = ?')
      .get(invite.user_id, invite.org_tenant_id) as { role: string } | undefined
    const account = db
      .prepare('SELECT phone_hash, email_hash, pin_hash, pin_change_required FROM ssi_users WHERE id = ?')
      .get(invite.user_id) as
      | {
          phone_hash?: string | null
          email_hash?: string | null
          pin_hash?: string | null
          pin_change_required?: number
        }
      | undefined
    const invitedPhone = this.teamContactPhone(invite.org_tenant_id, invite.user_id)
    const digits = (invitedPhone || '').replace(/\D/g, '')
    return {
      orgName: getTenantById(invite.org_tenant_id)?.label || 'Your organisation',
      role: membership?.role || 'member',
      proposedName: invite.proposed_name || undefined,
      phoneHint: digits.length >= 4 ? `•••• ${digits.slice(-4)}` : undefined,
      phoneCountryDigits:
        phoneCountryDigits(invitedPhone || '') ||
        phoneCountryDigits(this.teamContactPhone(invite.org_tenant_id, invite.invited_by) || ''),
      needsPhone: !account?.phone_hash,
      phoneOptional: !account?.phone_hash && Boolean(account?.email_hash),
      alreadySignedIn: Boolean(account?.pin_hash) && Number(account?.pin_change_required || 0) === 0,
    }
  }

  /**
   * The invited person confirms their name, proves they hold the invited phone number and
   * chooses their own PIN. Spends the link and signs them in.
   */
  async acceptInvite(input: {
    code: string
    name: string
    phone?: string
    pin: string
    whatsappAlerts?: boolean
  }): Promise<{ token: string; tenantId: string; name: string; phone?: string; staffCardOfferUri?: string }> {
    const { OrganizationService } = await import('./OrganizationService')
    const invite = memberInviteService.findOpenByCode(input.code)
    if (!invite) throw new Error('This invite link has expired or was replaced by a newer one')
    const name = OrganizationService.cleanPersonName(input.name)
    if (!name) throw new Error('Enter your name')
    const weakSecret = secretProblem(String(input.pin || ''))
    if (weakSecret) throw new Error(weakSecret)
    const db = DatabaseManager.getDatabase()
    const user = db
      .prepare('SELECT id, tenant_id, did, phone_hash, email_hash, pin_hash FROM ssi_users WHERE id = ? AND merged_into IS NULL')
      .get(invite.user_id) as
      | {
          id: string
          tenant_id: string
          did?: string
          phone_hash?: string
          email_hash?: string | null
          pin_hash?: string | null
        }
      | undefined
    if (!user) throw new Error('This invite link has expired or was replaced by a newer one')
    const typed = String(input.phone || '').trim()
    let phone = typed ? this.normalizePhone(typed) : undefined
    // Invited by email: the email already signs them in, so a phone is theirs to add now or later.
    if (!phone && !(user.email_hash && !user.phone_hash)) throw new Error('Enter your phone number')
    if (phone && user.phone_hash && !this.contactMatches(user.phone_hash, phone)) {
      // The join page was left on another country, the number was typed in local form (07…), or the
      // office changed the phone saved on the person after the account was opened. The number the
      // invite carries is the one saved on the person now; the typed one only has to be that number.
      const sent = this.teamPhones(invite.org_tenant_id, user.id)
        .map((saved) => this.normalizePhone(saved))
        .find((saved) => samePhoneNumber(saved, phone as string))
      if (!sent) throw new Error('That is not the phone number this invite was sent to')
      // A saved number in local form (07…) has no country; the typed one carries it.
      phone = sent.startsWith('0') ? phone : sent
    }
    if (!phone) {
      // Email only. Nothing to check.
    } else if (!this.contactMatches(user.phone_hash, phone)) {
      // No sign-in number yet, or the saved number replaced the one the account was opened with:
      // it becomes their sign-in number, unless it is someone else's.
      const owner = this.findUserByContact(phone) as
        | { id: string; pin_hash?: string | null; pin_change_required?: number }
        | undefined
      if (owner && owner.id !== user.id) {
        if (!(await this.sameInviteeInvitedTwice(owner, invite.org_tenant_id, name))) {
          throw new Error(
            'That phone number already has an account. Sign in with it, or ask whoever invited you to invite that number instead',
          )
        }
        await this.joinAccounts(user.id, owner.id, { kind: 'phone', contact: phone }, { keepCurrent: true })
      }
    }
    const now = new Date().toISOString()
    const claimed = db.transaction(() => {
      const set = db
        .prepare(
          `UPDATE ssi_users
              SET pin_hash = ?, secret_kind = ?, pin_change_required = 0, phone_hash = COALESCE(?, phone_hash),
                  contact_hash_version = ?, updated_at = ?, last_login_at = ?
            WHERE id = ? AND (pin_hash IS NULL OR pin_change_required = 1)`,
        )
        .run(
          hashPin(input.pin),
          secretKind(input.pin),
          phone ? contactHash(phone) : null,
          CONTACT_HASH_VERSION,
          now,
          now,
          user.id,
        )
      if (!set.changes) return false
      memberInviteService.markUsed(user.id)
      return true
    })()
    if (!claimed) throw new Error('A PIN was already chosen for this account. Sign in with it instead')

    const organizations = container.resolve(OrganizationService)
    await organizations.applyConfirmedMemberName(user.id, name, phone)
    // Where the staff card signs people in, an invited member gets no identity card. Elsewhere
    // they get one in their own name, also when the first one never reached their inbox.
    if (!editionStaffCardSignsIn()) {
      const { orgMemberOnboardingService } = await import('./OrgMemberOnboardingService')
      const card = orgMemberOnboardingService.identityCardState(user.tenant_id)
      if (name !== invite.proposed_name || card === 'not_sent' || card === 'expired') {
        await this.reissuePlatformIdentityOffer(user.tenant_id, name, phone).catch((error: any) =>
          logger.warn({ error: error?.message }, 'Could not send the identity card after invite'),
        )
      }
    }
    if (input.whatsappAlerts && phone) {
      // The person's own opt-in, so their staff card, tasks and requests from this org reach WhatsApp too.
      const { notificationService } = await import('./NotificationService')
      for (const eventType of ['task', 'vc_offer', 'proof_request', 'payment_link', 'remittance']) {
        try {
          notificationService.setPreference({
            tenantId: invite.org_tenant_id,
            userId: user.id,
            phone,
            eventType,
            enabled: true,
          })
        } catch (error: any) {
          logger.warn({ error: error?.message, eventType }, 'Could not turn on WhatsApp alerts after invite')
        }
      }
    }
    void import('./ssi/CustodyRebindService').then(({ custodyRebindService }) =>
      custodyRebindService.scheduleRebind(user.tenant_id),
    )
    const token = await this.generateSessionToken(user.id, user.tenant_id, user.did)
    // Joining is the person's yes to this organisation, so the join page saves the staff card it
    // offered them through the normal accept path. If that fails, the card still waits in Inbox.
    const staffCard = db
      .prepare(
        `SELECT offer_uri FROM wallet_pending_offers
          WHERE tenant_id = ? AND source_type = ? AND source_id = ?
            AND accepted_at IS NULL AND resolved_at IS NULL
          ORDER BY datetime(created_at) DESC LIMIT 1`,
      )
      .get(user.tenant_id, EMPLOYEE_OFFER_SOURCE_TYPE, `${invite.org_tenant_id}:${user.id}`) as
      | { offer_uri?: string }
      | undefined
    return { token, tenantId: user.tenant_id, name, phone, staffCardOfferUri: staffCard?.offer_uri || undefined }
  }

  /**
   * The phones saved on the person in this organisation, as the office typed them: the People record
   * first, then the team contact. These are the numbers an invite to them carries.
   */
  private teamPhones(orgTenantId: string, userId: string): string[] {
    const db = DatabaseManager.getDatabase()
    const found: string[] = []
    try {
      const rows = db
        .prepare(`SELECT phone FROM employees WHERE tenant_id = ? AND user_id = ? AND phone IS NOT NULL`)
        .all(orgTenantId, userId) as Array<{ phone: string }>
      found.push(...rows.map((row) => row.phone))
    } catch {
      // People & payroll is not set up here. The team contact is enough.
    }
    const contact = db
      .prepare(`SELECT phone FROM org_contacts WHERE org_tenant_id = ? AND id IN (?, ?) AND phone IS NOT NULL LIMIT 1`)
      .get(orgTenantId, `${orgTenantId}:member:${userId}`, `${orgTenantId}:owner:${userId}`) as
      | { phone: string }
      | undefined
    if (contact?.phone) found.push(contact.phone)
    return [...new Set(found.map((phone) => phone.trim()).filter(Boolean))]
  }

  /** The phone the invite to this person carries. */
  private teamContactPhone(orgTenantId: string, userId: string): string | undefined {
    return this.teamPhones(orgTenantId, userId)[0]
  }

  /**
   * An invited account that has not chosen a PIN signs in with the phone and email saved on the
   * person now. Called when they are invited again after the office changed them, so the join
   * check and the account agree. A number or address another account signs in with is left alone,
   * and so is an account that already has a PIN: its owner signs in with what they know.
   */
  repointInviteSignIn(userId: string, contact: { phone?: string; email?: string }): void {
    const db = DatabaseManager.getDatabase()
    const row = db.prepare('SELECT pin_hash FROM ssi_users WHERE id = ? AND merged_into IS NULL').get(userId) as
      | { pin_hash?: string | null }
      | undefined
    if (!row || row.pin_hash) return
    const set = (kind: 'phone' | 'email', value: string) => {
      if (!value) return
      const owner = (kind === 'phone' ? this.findUserByContact(value) : this.findUserByContact(undefined, value)) as
        | { id: string }
        | undefined
      if (owner && owner.id !== userId) return
      db.prepare(`UPDATE ssi_users SET ${kind}_hash = ?, updated_at = ? WHERE id = ?`).run(
        contactHash(value),
        new Date().toISOString(),
        userId,
      )
    }
    set('phone', contact.phone?.trim() ? this.normalizePhone(contact.phone) : '')
    set('email', normalizeContactEmail(contact.email || ''))
  }

  /**
   * Invited by email, the person gives a number another account was invited with. It is the same
   * person invited twice when that account never chose a PIN or password, is on this organisation's
   * team, and carries the name they just confirmed. Nobody else can sign in with it yet.
   */
  private async sameInviteeInvitedTwice(
    other: { id: string; pin_hash?: string | null; pin_change_required?: number },
    orgTenantId: string,
    name: string,
  ): Promise<boolean> {
    if (other.pin_hash && Number(other.pin_change_required || 0) === 0) return false
    const onTeam = DatabaseManager.getDatabase()
      .prepare(
        `SELECT 1 FROM org_memberships WHERE user_id = ? AND org_tenant_id = ? AND status IN ('active', 'invited') LIMIT 1`,
      )
      .get(other.id, orgTenantId)
    if (!onTeam) return false
    const { OrganizationService } = await import('./OrganizationService')
    const theirName = container.resolve(OrganizationService).personName(orgTenantId, other.id)
    return Boolean(theirName && sameStaffName(name, theirName))
  }

  /**
   * Create login challenge for VC presentation
   */
  async createLoginChallenge(): Promise<{ nonce: string; expiresAt: string; audience: string }> {
    const db = DatabaseManager.getDatabase()
    const audience = loginAudience()
    const nonce = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString() // 5 min

    db.prepare(
      `
      INSERT INTO ssi_login_challenges (nonce, expires_at, created_at)
      VALUES (?, ?, ?)
    `,
    ).run(nonce, expiresAt, new Date().toISOString())

    return { nonce, expiresAt, audience }
  }

  /**
   * Link phone to tenant temporarily (Fastlane: checkout → registration)
   * Phone is encrypted and auto-expires after 24h
   */
  async linkPhoneTemporarily(tenantId: string, phone: string): Promise<void> {
    const db = DatabaseManager.getDatabase()
    const encryptedPhone = this.encryptPII(phone)
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()

    db.prepare(
      `
      INSERT OR REPLACE INTO temp_phone_links (tenant_id, encrypted_phone, expires_at, created_at)
      VALUES (?, ?, ?, ?)
    `,
    ).run(tenantId, encryptedPhone, expiresAt, new Date().toISOString())

    logger.info({ tenantId }, 'Phone linked temporarily for Fastlane flow')
  }

  /**
   * Find REGISTERED tenant by phone
   */
  async findRegisteredTenantByPhone(phone: string): Promise<string | undefined> {
    const user = this.findUserByContact(phone) as { tenant_id: string } | undefined

    if (user) {
      logger.info({ tenantId: user.tenant_id }, 'Found Registered Tenant for phone number')
      return user.tenant_id
    }
    return undefined
  }

  /**
   * Find tenant by phone (for claiming pre-registration VCs)
   */
  async findTenantByPhone(phone: string): Promise<string | undefined> {
    const tenants = await this.findAllTenantsByPhone(phone)
    return tenants.length > 0 ? tenants[0] : undefined
  }

  async findAllTenantsByPhone(phone: string): Promise<string[]> {
    const db = DatabaseManager.getDatabase()
    const foundIds: string[] = []

    const links = db
      .prepare(
        `
      SELECT tenant_id, encrypted_phone FROM temp_phone_links 
      WHERE expires_at > ?
    `,
      )
      .all(new Date().toISOString()) as { tenant_id: string; encrypted_phone: string }[]

    const normalizedInput = this.normalizePhone(phone)
    for (const link of links) {
      try {
        const decrypted = this.decryptPII(link.encrypted_phone)
        if (this.normalizePhone(decrypted) === normalizedInput) {
          foundIds.push(link.tenant_id)
        }
      } catch {
        // Skip corrupted records
      }
    }
    return foundIds
  }

  async deletePhoneLink(tenantId: string): Promise<void> {
    const db = DatabaseManager.getDatabase()
    db.prepare('DELETE FROM temp_phone_links WHERE tenant_id = ?').run(tenantId)
  }

  // --- Private Helpers ---

  private async provisionTenantDid(tenantId: string): Promise<string> {
    const tenantAgent = await this.agent.modules.tenants.getTenantAgent({ tenantId })
    const existingDids = await tenantAgent.dids.getCreatedDids({ method: 'key' })
    let userDid: string
    if (existingDids.length === 0) {
      const result = await tenantAgent.dids.create({
        method: 'key',
        options: {
          createKey: {
            type: {
              kty: 'OKP',
              crv: 'Ed25519',
            },
          },
        },
      })
      if (!result.didState.did) {
        await tenantAgent.endSession()
        const reason = (result.didState as { reason?: string }).reason
        throw new Error(`Could not create the account DID (${result.didState.state}${reason ? `: ${reason}` : ''})`)
      }
      userDid = result.didState.did
    } else {
      userDid = existingDids[0].did
    }
    await tenantAgent.endSession()
    return userDid
  }

  /** Records an opt-in. The identity card issued above is unchanged. */
  private noteRegistryOptIn(walletTenantId: string, optedIn: boolean | undefined): void {
    if (!optedIn) return
    try {
      const { identityVerificationRequestService } =
        require('./IdentityVerificationRequestService') as typeof import('./IdentityVerificationRequestService')
      identityVerificationRequestService.requestRegistryVerification(walletTenantId)
    } catch (error: any) {
      logger.warn({ error: error?.message }, 'Could not record the registry verification request')
    }
  }

  private async issuePlatformIdentityVC(tenantId: string, claims: PlatformIdentityClaims): Promise<string | undefined> {
    return this.createPlatformOfferUri({
      credentialDefinitionId: PLATFORM_IDENTITY_VC_TYPE,
      claims: {
        ...claims,
        tenantId, // Include tenantId for later lookup
      },
    })
  }

  /** An offer signed by the platform (root) issuer, e.g. identity or checkout receipts. */
  public async createPlatformOfferUri(input: {
    credentialDefinitionId: string
    claims: Record<string, unknown>
    format?: 'jwt_vc_json' | 'sd_jwt'
  }): Promise<string | undefined> {
    const issuerApiUrl = process.env.ISSUER_API_URL || 'http://localhost:3000'
    const apiKey = getIssuerApiKey()

    try {
      const response = await fetch(`${issuerApiUrl}/custom-oidc/issuer/credential-offers`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify({
          credentials: [
            {
              credentialDefinitionId: input.credentialDefinitionId,
              format: input.format || 'jwt_vc_json',
              type: ['VerifiableCredential', input.credentialDefinitionId],
              claims: input.claims,
            },
          ],
        }),
      })

      if (!response.ok) {
        logger.error(
          { status: response.status, credentialDefinitionId: input.credentialDefinitionId },
          'Failed to create platform credential offer',
        )
        return undefined
      }

      const data = (await response.json()) as {
        offerUrl?: string
        credentialOffer?: string
        credential_offer_uri?: string
      }
      return data.offerUrl || data.credentialOffer || data.credential_offer_uri
    } catch (err: any) {
      logger.error(
        { error: err.message, credentialDefinitionId: input.credentialDefinitionId },
        'Error creating platform credential offer',
      )
      return undefined
    }
  }

  /** A platform identity offer carrying the given claims, not queued in the inbox (custody rebind). */
  public async createPlatformIdentityOfferUri(
    walletTenantId: string,
    claims: PlatformIdentityClaims,
  ): Promise<string | undefined> {
    return this.issuePlatformIdentityVC(walletTenantId, claims)
  }

  /** A fresh platform identity offer when the inbox card can no longer be accepted. */
  public async reissuePlatformIdentityOffer(
    walletTenantId: string,
    displayName?: string,
    phone?: string,
  ): Promise<string | undefined> {
    const offerUri = await this.issuePlatformIdentityVC(walletTenantId, {
      displayName: displayName || 'Member',
      ...(phone ? { phone } : {}),
      registeredAt: new Date().toISOString(),
      platformTenantId: walletTenantId,
      platformName: process.env.PLATFORM_NAME || PRODUCT_NAME,
      verificationLevel: 'unverified',
    })
    if (!offerUri) return undefined
    const { orgMembershipCredentialService } = await import('./OrgMembershipCredentialService')
    orgMembershipCredentialService.queuePlatformIdentityOffer({
      walletTenantId,
      offerUri,
      displayName,
    })
    return offerUri
  }

  /**
   * The same PlatformIdentityCredential, carrying a dateOfBirth and the over18 fact it
   * derives — not a new credential type. Issued as `vc+sd-jwt` (see
   * SELECTIVE_DISCLOSURE_VC_TYPES) so a verifier can be shown only "18 or over" while
   * name, phone and the date of birth itself stay on the phone. The person's existing
   * jwt_vc_json identity card is untouched and keeps working for sign-in.
   *
   * `source` records how dateOfBirth got here: 'self_attested' when the person entered it
   * themselves, 'registry_confirmed' when the Central Registry supplied it. Nothing here
   * invents a date of birth; the caller must have a real one.
   */
  public async reissuePlatformIdentityWithDateOfBirth(
    walletTenantId: string,
    dateOfBirth: string,
    source: IdentityVerificationSource,
    displayName?: string,
    phone?: string,
  ): Promise<string | undefined> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) {
      throw new Error('dateOfBirth must be an ISO date (YYYY-MM-DD)')
    }
    const over18: 'Yes' | 'No' = this.isAtLeast18(dateOfBirth) ? 'Yes' : 'No'
    const offerUri = await this.createPlatformOfferUri({
      credentialDefinitionId: PLATFORM_IDENTITY_VC_TYPE,
      format: 'sd_jwt',
      claims: {
        displayName: displayName || 'Member',
        ...(phone ? { phone } : {}),
        registeredAt: new Date().toISOString(),
        platformTenantId: walletTenantId,
        platformName: process.env.PLATFORM_NAME || PRODUCT_NAME,
        verificationLevel: source === 'registry_confirmed' ? 'kyc_verified' : 'phone_verified',
        dateOfBirth,
        over18,
        identityVerification: source,
        tenantId: walletTenantId,
      },
    })
    if (!offerUri) return undefined
    const { orgMembershipCredentialService } = await import('./OrgMembershipCredentialService')
    orgMembershipCredentialService.queuePlatformIdentityOffer({
      walletTenantId,
      offerUri,
      displayName,
      variant: 'age_verification',
    })
    return offerUri
  }

  private isAtLeast18(dateOfBirthIso: string): boolean {
    const dob = new Date(`${dateOfBirthIso}T00:00:00Z`)
    if (Number.isNaN(dob.getTime())) throw new Error('dateOfBirth is not a valid date')
    const now = new Date()
    let age = now.getUTCFullYear() - dob.getUTCFullYear()
    const beforeBirthdayThisYear =
      now.getUTCMonth() < dob.getUTCMonth() ||
      (now.getUTCMonth() === dob.getUTCMonth() && now.getUTCDate() < dob.getUTCDate())
    if (beforeBirthdayThisYear) age -= 1
    return age >= 18
  }

  /**
   * Retroactive Issuance:
   * Query ack_payments for past successful transactions matching this phone
   * and issue ReceiptVCs to the new tenant.
   * This is the "Source of Truth" recovery strategy.
   */
  private async reissuePastReceipts(tenantId: string, phone: string, userId?: string): Promise<void> {
    const payments = await this.getPastPayments(phone)

    if (payments.length === 0) return

    logger.info({ tenantId, count: payments.length }, 'Found past payments for retroactive receipt issuance')
    await this.reissueReceiptsForPayments(tenantId, payments, this.hashData(this.normalizePhone(phone)), userId)
  }

  /**
   * Payment receipts this signed-in person earned, matched on the phone they registered with.
   * The ledger keeps the payer's phone; the account keeps only its hash, so match by hash.
   */
  public pastPaymentsForUser(userId: string): any[] {
    const db = DatabaseManager.getDatabase()
    const user = db.prepare('SELECT phone_hash FROM ssi_users WHERE id = ? LIMIT 1').get(userId) as
      | { phone_hash?: string }
      | undefined
    if (!user?.phone_hash) return []
    const paid = db
      .prepare(
        `SELECT * FROM ack_payments WHERE state IN ('paid', 'delivered') AND payer_phone IS NOT NULL AND payer_phone <> ''`,
      )
      .all() as any[]
    return paid.filter((payment) => this.hashData(this.normalizePhone(String(payment.payer_phone))) === user.phone_hash)
  }

  /**
   * "Send my receipts again": fresh receipt records for every payment this person made, issued
   * to the wallet they are signed in with now (a new phone, for example). Returns how many.
   */
  public async reissueReceiptsForUser(userId: string, walletTenantId: string): Promise<number> {
    const payments = this.pastPaymentsForUser(userId)
    if (payments.length === 0) return 0
    const user = DatabaseManager.getDatabase()
      .prepare('SELECT phone_hash FROM ssi_users WHERE id = ? LIMIT 1')
      .get(userId) as { phone_hash?: string } | undefined
    await this.reissueReceiptsForPayments(walletTenantId, payments, String(user?.phone_hash || ''), userId)
    return payments.length
  }

  private async reissueReceiptsForPayments(
    tenantId: string,
    payments: any[],
    subjectHash: string,
    userId?: string,
  ): Promise<void> {
    const issuerApiUrl = process.env.ISSUER_API_URL || 'http://localhost:3000'
    const apiKey = getIssuerApiKey()
    const holderApiUrl = process.env.HOLDER_API_URL || process.env.HOLDER_BASE_URL || 'http://localhost:7000'
    const sessionToken = undefined

    for (const payment of payments) {
      try {
        const merchantTenantId = this.merchantOfPayment(payment)
        const receipt = {
          transactionId: payment.provider_ref || payment.id,
          paymentRef: payment.provider_ref || payment.id,
          amount: String(payment.amount),
          currency: payment.currency || 'USD',
          payerPhone: payment.payer_phone,
          subjectHash,
          merchant: merchantTenantId,
          cartId: payment.cart_id,
          invoiceId: payment.invoice_id,
          invoiceRef: payment.invoice_id,
          invoiceHash: payment.invoice_hash, // Preserves audit chain if available
          previousRecordHash: payment.invoice_hash,
          paidAt: payment.updated_at || new Date().toISOString(),
          timestamp: payment.updated_at || new Date().toISOString(),
        }
        const billLink = this.billLinkOfPayment(payment)
        const receiptClaims = billLink
          ? billDocumentClaims('ReceiptVC', billLink, receipt)
          : documentClaims('ReceiptVC', receipt, merchantTenantId, { when: payment.updated_at || undefined })
        // Issue ReceiptVC
        // We issue directly to the new tenant (x-tenant-id header target)
        const response = await fetch(`${issuerApiUrl}/custom-oidc/issuer/credential-offers`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'x-tenant-id': tenantId, // Target the new registered tenant!
          },
          body: JSON.stringify({
            credentials: [
              {
                credentialDefinitionId: 'ReceiptVC',
                format: 'jwt_vc_json',
                type: ['VerifiableCredential', 'ReceiptVC'],
                claims: receiptClaims,
              },
            ],
          }),
        })

        if (response.ok) {
          logger.debug({ paymentId: payment.id, tenantId }, 'Retroactively issued ReceiptVC')
          const offerPayload = (await response.json()) as any
          const offerUri =
            offerPayload?.credential_offer_uri ||
            offerPayload?.credential_offer_url ||
            offerPayload?.offerUrl ||
            offerPayload?.credentialOffer
          if (offerUri && userId) {
            await this.queueRetroReceiptOffer({
              tenantId,
              userId,
              payment,
              offerUri,
            })
          }
          if (sessionToken) {
            try {
              const retryOfferUri = offerUri
              if (retryOfferUri) {
                await fetch(`${holderApiUrl}/api/wallet/credentials/accept-offer`, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${sessionToken}`,
                  },
                  body: JSON.stringify({ offerUri: retryOfferUri }),
                })
              }
            } catch (acceptError: any) {
              logger.warn(
                { paymentId: payment.id, error: acceptError.message },
                'Failed to auto-accept retro ReceiptVC',
              )
            }
          }
        } else {
          logger.warn({ status: response.status, paymentId: payment.id }, 'Failed to retro-issue receipt')
        }
      } catch (e: any) {
        logger.error({ error: e.message, paymentId: payment.id }, 'Error retro-issuing receipt')
      }
    }
  }

  private paymentMetadata(payment: any): Record<string, any> {
    try {
      const parsed = JSON.parse(String(payment?.metadata || '{}'))
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  /** The organisation that was paid. Pay-link payments keep it in metadata; their tenant column is the payer's wallet. */
  private merchantOfPayment(payment: any): string | undefined {
    const fromMetadata = this.paymentMetadata(payment).merchantTenantId
    if (typeof fromMetadata === 'string' && fromMetadata.trim()) return fromMetadata.trim()
    return payment?.tenant_id || undefined
  }

  private billLinkOfPayment(
    payment: any,
  ): { merchant_id: string; sector?: string; metadata?: string; created_at?: string } | undefined {
    const linkId = this.paymentMetadata(payment).paymentLinkId
    if (typeof linkId !== 'string' || !linkId) return undefined
    return DatabaseManager.getDatabase()
      .prepare('SELECT merchant_id, sector, metadata, created_at FROM payment_links WHERE id = ?')
      .get(linkId) as { merchant_id: string; sector?: string; metadata?: string; created_at?: string } | undefined
  }

  private async queueRetroReceiptOffer(input: {
    tenantId: string
    userId: string
    payment: any
    offerUri: string
  }): Promise<void> {
    const db = DatabaseManager.getDatabase()
    const now = new Date().toISOString()
    const amount = Number(input.payment.amount || 0)
    const currency = String(input.payment.currency || 'USD')
    const reference = String(input.payment.provider_ref || input.payment.id || '').trim()
    const sourceId = String(input.payment.id || reference || crypto.randomUUID())
    try {
      db.prepare(
        `INSERT INTO wallet_pending_offers (
           id, tenant_id, issuer_tenant_id, source_type, source_id, credential_type, offer_uri,
           title, body, metadata, created_at, attempt_count, last_attempt_at
         )
         SELECT @id, @tenantId, @issuerTenantId, 'payment', @sourceId, 'ReceiptVC', @offerUri,
                @title, @body, @metadata, @now, 0, @now
         WHERE NOT EXISTS (
           SELECT 1 FROM wallet_pending_offers
            WHERE tenant_id = @tenantId AND source_type = 'payment' AND source_id = @sourceId AND resolved_at IS NULL
         )`,
      ).run({
        id: crypto.randomUUID(),
        tenantId: input.tenantId,
        issuerTenantId: this.merchantOfPayment(input.payment) || null,
        sourceId,
        offerUri: input.offerUri,
        title: `Payment receipt${reference ? ` · ${reference}` : ''}`,
        body: `A payment receipt record (${currency} ${amount.toFixed(2)}) is ready. Keep it from your inbox.`,
        metadata: JSON.stringify({
          userId: input.userId,
          amount,
          currency,
          providerRef: reference || null,
          paymentId: input.payment.id || null,
          offerUri: input.offerUri,
        }),
        now,
      })
    } catch (error: any) {
      logger.warn(
        { error: error?.message, paymentId: input.payment.id },
        'Could not queue retro receipt offer in inbox',
      )
    }
  }

  private async countPastReceipts(phone: string): Promise<number> {
    const payments = await this.getPastPayments(phone)
    return payments.length
  }

  private async getPastPayments(phone: string): Promise<any[]> {
    const db = DatabaseManager.getDatabase()

    // Normalize phone to match potential DB formats
    const normalizedPhone = this.normalizePhone(phone)

    // Find all PAID payments for this phone (check both raw and normalized)
    return db
      .prepare(
        `
        SELECT * FROM ack_payments 
        WHERE (payer_phone = ? OR payer_phone = ?) 
        AND state IN ('paid', 'delivered')
    `,
      )
      .all(normalizedPhone, phone) as any[]
  }

  private normalizePhone(phone: string): string {
    return normalizeContactPhone(phone)
  }

  /**
   * The value written to `phone_hash` / `email_hash`: a keyed hash, so the number cannot be
   * recovered by hashing every possible number. See `ssi/contactHash.ts` for why that matters.
   */
  private hashData(data: string): string {
    return contactHash(data.trim().toLowerCase())
  }

  /**
   * The invited account. A phone and an email name one person: the account already on a team is
   * kept when the two contacts were signed up separately. A contact that already signs another
   * account in is left where it is.
   */
  private accountForInvite(phone?: string, email?: string): { id: string; tenant_id: string } | undefined {
    const byPhone = phone ? (this.findUserByContact(phone) as { id: string; tenant_id: string } | undefined) : undefined
    const byEmail = email
      ? (this.findUserByContact(undefined, email) as { id: string; tenant_id: string } | undefined)
      : undefined
    if (byPhone && byEmail && byPhone.id !== byEmail.id) {
      if (!this.hasActiveMembership(byPhone.id) && this.hasActiveMembership(byEmail.id)) return byEmail
      return byPhone
    }
    return byPhone || byEmail
  }

  /**
   * The account that signs in with this phone or email. Empty when the contact is free.
   * A phone is not matched against an email hash, or the other way round.
   */
  signInAccount(kind: 'phone' | 'email', value: string): { userId: string } | undefined {
    const normalized = kind === 'phone' ? this.normalizePhone(value) : normalizeContactEmail(value)
    if (!normalized) return undefined
    const user = kind === 'phone' ? this.findUserByContact(normalized) : this.findUserByContact(undefined, normalized)
    if (!user?.id) return undefined
    const column = kind === 'phone' ? 'phone_hash' : 'email_hash'
    const candidates = kind === 'phone' ? phoneHashCandidates(normalized) : emailHashCandidates(normalized)
    if (!candidates.includes(user[column])) return undefined
    return { userId: String(user.id) }
  }

  /** Take a phone or email off the account that signs in with it, so it can be used for someone else. */
  releaseSignInContact(kind: 'phone' | 'email', value: string): void {
    const account = this.signInAccount(kind, value)
    if (!account) return
    const column = kind === 'phone' ? 'phone_hash' : 'email_hash'
    DatabaseManager.getDatabase()
      .prepare(`UPDATE ssi_users SET ${column} = NULL, updated_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), account.userId)
  }

  /** Writes a phone or email onto this account when no account signs in with it yet. */
  private claimFreeSignIn(userId: string, phone?: string, email?: string): void {
    if (phone) this.writeSignInHash(userId, 'phone', this.normalizePhone(phone))
    if (email) this.writeSignInHash(userId, 'email', normalizeContactEmail(email))
  }

  /**
   * After a sign-in, copy the phone and email the team saved for this person onto the account
   * when that contact belongs to them alone and does not already sign someone in.
   */
  private rememberTeamSignIn(userId: string): void {
    try {
      const rows = DatabaseManager.getDatabase()
        .prepare(
          `SELECT phone, email FROM org_contacts
            WHERE contact_scope = 'internal' AND (id LIKE ? OR id LIKE ?)`,
        )
        .all(`%:member:${userId}`, `%:owner:${userId}`) as Array<{ phone?: string | null; email?: string | null }>
      for (const row of rows) {
        const phone = row.phone?.trim() ? this.normalizePhone(row.phone) : undefined
        const email = normalizeContactEmail(row.email || '') || undefined
        if (phone && this.soleTeamMember('phone', phone) === userId) this.writeSignInHash(userId, 'phone', phone)
        if (email && this.soleTeamMember('email', email) === userId) this.writeSignInHash(userId, 'email', email)
      }
    } catch (error) {
      logger.warn({ userId, error: (error as Error).message }, 'Could not keep the team phone and email on the sign-in')
    }
  }

  private writeSignInHash(userId: string, kind: 'phone' | 'email', value: string): void {
    if (!value) return
    const owner = (
      kind === 'phone' ? this.findUserByContact(value) : this.findUserByContact(undefined, value)
    ) as { id: string } | undefined
    if (owner && owner.id !== userId) return
    const column = kind === 'phone' ? 'phone_hash' : 'email_hash'
    DatabaseManager.getDatabase()
      .prepare(`UPDATE ssi_users SET ${column} = ?, updated_at = ? WHERE id = ? AND ${column} IS NULL`)
      .run(contactHash(value), new Date().toISOString(), userId)
  }

  private hasActiveMembership(userId: string): boolean {
    try {
      return Boolean(
        DatabaseManager.getDatabase()
          .prepare(`SELECT 1 FROM org_memberships WHERE user_id = ? AND status = 'active' LIMIT 1`)
          .get(userId),
      )
    } catch {
      // A sign-in store without the team tables keeps today's account. It does not guess a team.
      return true
    }
  }

  private loadAccount(userId: string): any | undefined {
    const row = DatabaseManager.getDatabase().prepare('SELECT * FROM ssi_users WHERE id = ?').get(userId) as any
    if (!row || row.merged_into) return undefined
    return row
  }

  /**
   * The one active member whose team contact uses this phone or email. Two people sharing it,
   * such as a company inbox, match nobody: that address must not open one person's organisation.
   */
  private soleTeamMember(kind: 'phone' | 'email', value: string): string | undefined {
    try {
      const wanted = kind === 'phone' ? this.normalizePhone(value) : normalizeContactEmail(value)
      if (!wanted) return undefined
      const rows = DatabaseManager.getDatabase()
        .prepare(`SELECT id, phone, email FROM org_contacts WHERE contact_scope = 'internal'`)
        .all() as Array<{ id: string; phone?: string | null; email?: string | null }>
      const users = new Set<string>()
      for (const row of rows) {
        const hit =
          kind === 'phone'
            ? Boolean(row.phone?.trim()) && this.normalizePhone(row.phone || '') === wanted
            : normalizeContactEmail(row.email || '') === wanted
        if (!hit) continue
        const userId = row.id.match(/:(?:member|owner):(.+)$/)?.[1]
        if (!userId || !this.hasActiveMembership(userId)) continue
        users.add(userId)
      }
      return users.size === 1 ? [...users][0] : undefined
    } catch {
      return undefined
    }
  }

  /** The row for a phone number or email address, matching the keyed hash or an older digest. */
  private findUserByContact(phone?: string, email?: string): any | undefined {
    const candidates = contactHashCandidates(phone, email)
    if (candidates.length === 0) return undefined
    const db = DatabaseManager.getDatabase()
    const placeholders = candidates.map(() => '?').join(', ')
    const values = [...candidates, ...candidates]
    try {
      return db
        .prepare(
          `SELECT * FROM ssi_users
            WHERE (phone_hash IN (${placeholders}) OR email_hash IN (${placeholders}))
              AND merged_into IS NULL
            ORDER BY (
              SELECT COUNT(*) FROM org_memberships m
              WHERE m.user_id = ssi_users.id AND m.status = 'active'
            ) DESC
            LIMIT 1`,
        )
        .get(...values)
    } catch {
      return db
        .prepare(
          `SELECT * FROM ssi_users
            WHERE phone_hash IN (${placeholders}) OR email_hash IN (${placeholders})
            LIMIT 1`,
        )
        .get(...values)
    }
  }

  /** Whether a stored hash belongs to this phone number, old shape or new. */
  private contactMatches(storedHash: string | null | undefined, phone: string): boolean {
    if (!storedHash) return false
    return phoneHashCandidates(phone).includes(storedHash)
  }

  /**
   * Rewrites an account's contact hashes to the keyed form. Called on a successful sign-in, the
   * one moment the person's own number is in hand, so the open digests disappear as people return.
   */
  private upgradeContactHashes(userId: string, phone?: string, email?: string): void {
    try {
      const db = DatabaseManager.getDatabase()
      const row = db
        .prepare('SELECT phone_hash, email_hash, contact_hash_version FROM ssi_users WHERE id = ?')
        .get(userId) as { phone_hash?: string; email_hash?: string; contact_hash_version?: number } | undefined
      if (!row || row.contact_hash_version === CONTACT_HASH_VERSION) return

      const phoneHash = phone?.trim() ? contactHash(this.normalizePhone(phone)) : row.phone_hash
      const emailHash = email?.trim() ? contactHash(normalizeContactEmail(email)) : row.email_hash
      // Only mark the row done once every stored contact hash has been rewritten. Signing in with
      // a phone leaves an old email digest in place, and the report should keep counting it.
      const phoneSettled = !row.phone_hash || Boolean(phone?.trim())
      const emailSettled = !row.email_hash || Boolean(email?.trim())
      db.prepare(
        'UPDATE ssi_users SET phone_hash = ?, email_hash = ?, contact_hash_version = ?, updated_at = ? WHERE id = ?',
      ).run(
        phoneHash ?? null,
        emailHash ?? null,
        phoneSettled && emailSettled ? CONTACT_HASH_VERSION : null,
        new Date().toISOString(),
        userId,
      )
    } catch (error) {
      // A failed rewrite must never block a sign-in; the row stays on the old digest and the
      // data-protection report keeps counting it.
      logger.warn({ userId, error: (error as Error).message }, 'Could not rewrite contact hashes to the keyed form')
    }
  }

  /**
   * How long an account is locked after repeated wrong PINs. A four-to-six digit PIN with no limit
   * is guessable by anyone who can reach the endpoint; the global rate limit counted every caller
   * together rather than attempts against one account.
   */
  private assertPinNotLocked(user: { id: string; pin_locked_until?: string | null }): void {
    if (!user.pin_locked_until) return
    const until = new Date(user.pin_locked_until)
    if (Number.isNaN(until.getTime()) || until.getTime() <= Date.now()) return
    const minutes = Math.max(1, Math.ceil((until.getTime() - Date.now()) / 60000))
    throw new PinLockedError(minutes)
  }

  /** Counts a wrong PIN and locks the account once the allowance is used up. */
  private notePinFailure(userId: string, attempts: number): void {
    const db = DatabaseManager.getDatabase()
    const next = attempts + 1
    const lockedUntil = next >= PIN_ATTEMPT_LIMIT ? new Date(Date.now() + PIN_LOCK_MINUTES * 60000).toISOString() : null
    db.prepare('UPDATE ssi_users SET pin_attempts = ?, pin_locked_until = ? WHERE id = ?').run(
      next >= PIN_ATTEMPT_LIMIT ? 0 : next,
      lockedUntil,
      userId,
    )
  }

  /** Clears the attempt count after a correct PIN. */
  private clearPinFailures(userId: string): void {
    DatabaseManager.getDatabase()
      .prepare('UPDATE ssi_users SET pin_attempts = 0, pin_locked_until = NULL WHERE id = ?')
      .run(userId)
  }

  private hashPin(pin: string): string {
    return hashPin(pin)
  }

  private encryptPII(data: string): string {
    const iv = crypto.randomBytes(16)
    const cipher = crypto.createCipheriv('aes-256-cbc', this.piiKey(), iv)
    let encrypted = cipher.update(data, 'utf8', 'hex')
    encrypted += cipher.final('hex')
    return iv.toString('hex') + ':' + encrypted
  }

  private decryptPII(encryptedData: string): string {
    const [ivHex, encrypted] = encryptedData.split(':')
    const iv = Buffer.from(ivHex, 'hex')
    const decipher = crypto.createDecipheriv('aes-256-cbc', this.piiKey(), iv)
    let decrypted = decipher.update(encrypted, 'hex', 'utf8')
    decrypted += decipher.final('utf8')
    return decrypted
  }

  /**
   * The AES key for the short-lived guest phone link. The configured secret is stretched to 32
   * bytes with SHA-256 rather than padded with spaces, which is what the old code did: padding
   * threw away the end of a long secret and filled a short one with a known byte.
   */
  private piiKey(): Buffer {
    return crypto
      .createHash('sha256')
      .update(deploymentSecret('PII_ENCRYPTION_KEY', 'credo-development-pii-key'))
      .digest()
  }

  /**
   * Migrate credentials from a guest/anonymous tenant to a registered tenant
   */
  async migrateGuestTenant(guestTenantId: string, targetTenantId: string): Promise<void> {
    try {
      const guestAgent = await this.agent.modules.tenants.getTenantAgent({ tenantId: guestTenantId })
      const targetAgent = await this.agent.modules.tenants.getTenantAgent({ tenantId: targetTenantId })

      // 1. Get W3C Credentials (JWT VCs)
      // Note: We resolve service from dependency manager to ensure correct context
      const guestW3c = guestAgent.dependencyManager.resolve(W3cCredentialService)
      const targetW3c = targetAgent.dependencyManager.resolve(W3cCredentialService)

      const records = await guestW3c.getAllCredentialRecords(guestAgent.context)

      logger.info(
        { guestTenantId, targetTenantId, count: records.length },
        'Migrating credentials from guest to registered account',
      )

      for (const record of records) {
        try {
          // Check if already exists? (by ID)
          // W3cCredentialService doesn't strictly enforce ID uniqueness across wallets, but good to check?
          // Just try store, if it fails it fails.
          await (targetW3c as any).storeCredential(targetAgent.context, {
            credential: (record as any).credential,
          } as any)
        } catch (e: any) {
          // Ignore duplicates
          logger.debug({ id: record.id, error: e.message }, 'Skipping credential migration (likely duplicate)')
        }
      }

      // 2. Clear temp links for guest so we don't find it again
      await this.deletePhoneLink(guestTenantId)

      // 3. Mark guest tenant as migrated in some way?
      // For now, removing the phone link effectively "hides" it from future lookups.
    } catch (error: any) {
      logger.error({ error: error.message, guestTenantId, targetTenantId }, 'Tenant migration failed')
      // Don't block the auth flow, best effort
    }
  }

  private async generateSessionToken(
    userId: string,
    tenantId: string,
    did?: string,
    deviceKeyId?: string,
    options?: { guardReenrol?: boolean },
  ): Promise<string> {
    const joined = DatabaseManager.getDatabase()
      .prepare('SELECT merged_into FROM ssi_users WHERE id = ?')
      .get(userId) as { merged_into?: string | null } | undefined
    if (joined?.merged_into) throw new StatusException(SSIAuthService.JOINED_ACCOUNT_MESSAGE, 401)
    let secret = process.env.JWT_SECRET

    if (!secret) {
      const genericRecords = await this.agent.genericRecords.findAllByQuery({ hasSecretKey: 'true' })
      secret = genericRecords[0]?.content.secretKey as string
    }

    if (!secret) {
      throw new Error('No JWT secret found for signing session token')
    }

    return jwt.sign(
      {
        id: userId,
        tenantId,
        did: did || 'unknown',
        role: 'RestTenantAgent',
        sessionVersion: personalSessionVersion(userId),
        ...(deviceKeyId ? { deviceKeyId, amr: ['device_key'], auth_time: Math.floor(Date.now() / 1000) } : {}),
        ...(options?.guardReenrol ? { guardReenrol: true } : {}),
        // NO PII in token - claims come from VC when needed
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60, // 30 days
      },
      secret,
    )
  }

  async generateScopedSessionToken(params: {
    userId: string
    tenantId: string
    did?: string
    expiresInSeconds: number
    audience?: string
  }): Promise<string> {
    let secret = process.env.JWT_SECRET

    if (!secret) {
      const genericRecords = await this.agent.genericRecords.findAllByQuery({ hasSecretKey: 'true' })
      secret = genericRecords[0]?.content.secretKey as string
    }

    if (!secret) {
      throw new Error('No JWT secret found for signing session token')
    }

    const now = Math.floor(Date.now() / 1000)
    return jwt.sign(
      {
        id: params.userId,
        sessionVersion: personalSessionVersion(params.userId),
        tenantId: params.tenantId,
        did: params.did || 'unknown',
        role: 'RestTenantAgent',
        aud: params.audience || 'holder-wallet',
        iat: now,
        exp: now + params.expiresInSeconds,
      },
      secret,
    )
  }

  /**
   * Cleanup expired challenges and temp phone links
   */
  async cleanupExpired(): Promise<void> {
    const db = DatabaseManager.getDatabase()
    const now = new Date().toISOString()
    db.prepare('DELETE FROM ssi_login_challenges WHERE expires_at < ?').run(now)
    db.prepare('DELETE FROM temp_phone_links WHERE expires_at < ?').run(now)
  }
}
