import axios from 'axios'
import { PRODUCT_NAME } from '@/utils/orgProfile'
import { getPersonalWalletTenantId, getPersonalWalletToken } from '@/utils/portalTenant'
import { getOrgScopedToken } from '@/utils/organizationContext'
import { CLAIM_LABELS, HIDDEN_CLAIMS, plainStep } from '@/lib/recordCheck'
import { formatTxnTime } from '@/lib/inboxAttention'
import { stepConsentLabel } from '../../shared/stepConsent'

/**
 * Sharing a staff card to finish a step, on the website. The job dialog and the wallet review page
 * both use this, and it does what the phone's share screen does: try the main request, fall back
 * to the second one the server prepared, finish the step with the request the server checked,
 * and resume when the card was already shared on this request.
 */

/** What the step is: a job step, a request decision, or a purchase approval or release. */
export type StepReview = {
  workflowRunId?: string
  proofStage?: string
  platformRequestId?: string
  toStatus?: string
  requisitionId?: string
  requisitionAction?: string
  amount?: string
  currency?: string
  orgTenantId?: string
  orgName?: string
}

export type ShareRow = { label: string; value: string }

/** The step name the wallet server reads to pick the cards, the same names the phone sends. */
export function clientStageOf(review: StepReview): string | undefined {
  if (review.proofStage) return review.proofStage
  if (review.requisitionId) return review.requisitionAction === 'release' ? 'requisition-release' : 'requisition-approve'
  return undefined
}

/** The consent line for this step, in the same words as the phone consent screen. */
export function stepConsentOf(review: StepReview): string {
  if (review.requisitionId) return stepConsentLabel(clientStageOf(review))
  if (review.platformRequestId) return stepConsentLabel('request-staff-card', review.toStatus)
  if (review.proofStage === 'acknowledgement') return stepConsentLabel('field-signoff')
  if (review.proofStage === 'payout') return stepConsentLabel('field-payout')
  return stepConsentLabel('workflow-step', review.proofStage)
}

export const CARD_LABELS: Record<string, string> = {
    EmployeeCredential: 'Staff card',
    PlatformIdentityCredential: 'Identity card',
    PlatformIdentityVC: 'Identity card',
    OrgWorkflowActorCredential: 'Role card (older)',
    LeaveApprovalVC: 'Leave approved',
    ExpenseApprovalVC: 'Expense approved',
};

export function formatCredentialType(type: string): string {
    if (CARD_LABELS[type]) return CARD_LABELS[type];
    return type
        .replace(/VC$/, '')
        .replace(/Credential$/, '')
        .replace(/([A-Z])/g, ' $1')
        .trim();
}


export function personalWallet(): { token: string; walletId: string } | null {
  const token = getPersonalWalletToken()
  if (!token) return null
  try {
    const payload = JSON.parse(atob(token.split('.')[1] || ''))
    const walletId = getPersonalWalletTenantId() || payload.walletId || payload.tenantId || payload.sub
    return walletId ? { token, walletId: String(walletId) } : null
  } catch {
    return null
  }
}

export function parseRedirectUri(redirectUri: string): { vpToken?: string; idToken?: string; presentationSubmission?: any; state?: string } {
  try {
    const parsed = new URL(redirectUri, 'http://localhost')
    const params = new URLSearchParams(parsed.search || '')
    const hashParams = new URLSearchParams(parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash || '')
    for (const [key, value] of hashParams.entries()) params.append(key, value)
    const rawPresentationSubmission = params.get('presentation_submission')
    return {
      vpToken: params.get('vp_token') || undefined,
      idToken: params.get('id_token') || undefined,
      state: params.get('state') || undefined,
      presentationSubmission: rawPresentationSubmission
        ? (() => {
            try {
              return JSON.parse(rawPresentationSubmission)
            } catch {
              return undefined
            }
          })()
        : undefined,
    }
  } catch {
    return {}
  }
}

function decodeJwtPayloadLoose(token: string): any | null {
  const parts = String(token || '').split('.')
  if (parts.length < 2) return null
  try {
    const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(atob(padded.padEnd(padded.length + ((4 - (padded.length % 4)) % 4), '=')))
  } catch {
    return null
  }
}

function credentialDocument(match: any): any | null {
  const raw = match?.document ?? match?.disclosures ?? null
  if (raw == null || raw === '') return null
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.startsWith('{')) {
      try {
        return JSON.parse(trimmed)
      } catch {
        return null
      }
    }
    const payload = decodeJwtPayloadLoose(trimmed)
    return payload?.vc || payload || null
  }
  if (typeof raw === 'object') {
    if (typeof raw.compact === 'string') return credentialDocument({ document: raw.compact })
    if (typeof raw.jwt === 'string') return credentialDocument({ document: raw.jwt })
    return raw.vc || raw
  }
  return null
}

function issuerLabel(issuer: unknown): string {
  if (!issuer) return 'Your organization'
  if (typeof issuer === 'string') return issuer.startsWith('did:') ? 'Your organization' : issuer
  if (typeof issuer === 'object') {
    const named = (issuer as any).name || (issuer as any).id
    if (typeof named === 'string' && named && !named.startsWith('did:')) return named
  }
  return 'Your organization'
}

/** The identity card is issued by the platform itself, not by an organisation. */
const isPlatformIdentity = (type: unknown) =>
  (Array.isArray(type) ? type : [type]).some((value) => String(value || '').includes('PlatformIdentity'))

export function parseCredentialSummary(match: any): { type: unknown; issuer: string } {
  if (match?.type) return { type: match.type, issuer: isPlatformIdentity(match.type) ? PRODUCT_NAME : 'Your organization' }
  const document = credentialDocument(match)
  if (!document) return { type: 'Record', issuer: 'Your organization' }
  const type = document.type || document.vct || 'Record'
  return { type, issuer: isPlatformIdentity(type) ? PRODUCT_NAME : issuerLabel(document.issuer || document.issuerDid) }
}

export function resolveCredentialId(match: any): string | undefined {
  if (!match) return undefined
  if (typeof match.id === 'string' && match.id.length > 0) return match.id
  if (typeof match.submissionCredential === 'string' && match.submissionCredential.length > 0) return match.submissionCredential
  if (typeof match.credentialRecord?.id === 'string' && match.credentialRecord.id.length > 0) return match.credentialRecord.id
  if (typeof match.credential?.id === 'string' && match.credential.id.length > 0) return match.credential.id
  return undefined
}

export function prettyClaimValue(key: string, value: string): string {
  if (key === 'stageActions') {
    return value.split(',').map((step) => plainStep(step)).filter(Boolean).join(', ')
  }
  if (key === 'permissions') {
    return value
      .split(',')
      .map((permission) => {
        const [noun, verb] = permission.trim().split('.')
        if (!verb) return permission.trim().replace(/[_.-]+/g, ' ')
        const thing = noun.replace(/[_.-]+/g, ' ').toLowerCase()
        return `${verb.replace(/[_.-]+/g, ' ').toLowerCase()} ${thing.endsWith('s') ? thing : `${thing}s`}`
      })
      .filter(Boolean)
      .join(', ')
  }
  if (key === 'orgAccess') return value === 'manage' ? 'Runs the organisation' : value.replace(/[_.-]+/g, ' ')
  if ((key === 'role' || key === 'memberRole') && value.includes('_')) return value.replace(/_/g, ' ')
  if (key === 'issuedAt' && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
    const when = new Date(value)
    if (!Number.isNaN(when.getTime())) return formatTxnTime(value)
  }
  return value
}

/**
 * The wallet server decides the split: `claims` are the details this request asked for and the
 * record will reveal; `withheld` are the details that stay with the person (a selective-disclosure
 * card). A whole card (older record, or a request that cannot name claims) has nothing withheld.
 */
export function splitShareClaims(match: any): { shared: ShareRow[]; withheld: ShareRow[]; basisLine?: string; wholeCard: boolean } {
  const serverRows = (rows: unknown): ShareRow[] | null =>
    Array.isArray(rows)
      ? rows
          .filter((row: any) => row && typeof row.label === 'string' && typeof row.value === 'string' && row.value.trim())
          .map((row: any) => ({ label: row.label, value: row.value }))
      : null
  const sharedRows = serverRows(match?.sharedRows)
  if (sharedRows) {
    return {
      shared: sharedRows,
      withheld: serverRows(match?.withheldRows) || [],
      basisLine: typeof match?.basisLine === 'string' && match.basisLine.trim() ? match.basisLine : undefined,
      wholeCard: match?.basis === 'whole_card' || match?.selective === false,
    }
  }
  const toRows = (source: unknown, held = false): ShareRow[] => {
    const entries: Array<[string, unknown]> =
      source && typeof source === 'object' && !Array.isArray(source) ? Object.entries(source as Record<string, unknown>) : []
    const rows: ShareRow[] = []
    const seen = new Set<string>()
    for (const [key, raw] of entries) {
      if (raw == null || HIDDEN_CLAIMS.test(key)) continue
      const value = prettyClaimValue(String(key), String(raw)).trim()
      if (!value || value.startsWith('did:')) continue
      const label =
        key === 'stageActions' && held
          ? 'Other steps on your card'
          : key === 'stageActions' && !value.includes(',')
            ? 'This step'
            : key === 'permissions'
              ? 'Allowed to'
              : key === 'orgAccess'
                ? 'Access'
                : CLAIM_LABELS[key] || key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (char) => char.toUpperCase())
      const stamp = `${label}:${value}`
      if (seen.has(stamp)) continue
      seen.add(stamp)
      rows.push({ label, value })
    }
    return rows
  }
  const shared = toRows(match?.claims)
  const withheld = toRows(match?.withheld, true)
  return { shared, withheld, wholeCard: match?.selective === false || withheld.length === 0 }
}

/** Readable facts from the stored card, for matches the server returned without details. */
function claimsFromRow(row: any): Record<string, string> {
  const subject = row?.parsedDocument?.credentialSubject || {}
  const nested = subject.claims && typeof subject.claims === 'object' ? subject.claims : {}
  const claims: Record<string, string> = {}
  for (const [key, value] of Object.entries({ ...subject, ...nested })) {
    if (key === 'claims' || /id$/i.test(key) || /^(workflowType|assignmentMode|requestType|stageAction|templateId)$/i.test(key) || value == null) continue
    if (Array.isArray(value)) {
      const joined = value.map((item) => String(item).trim()).filter(Boolean).join(', ')
      if (joined) claims[key] = joined
      continue
    }
    if (typeof value === 'object') continue
    const text = String(value).trim()
    if (!text || text.startsWith('did:')) continue
    claims[key] = text
  }
  return claims
}

/** The staff cards in this person's wallet that answer the step, main request first, then the fallback. */
export async function matchStepCards(input: {
  backend: string
  requestUrl: string
  fallbackRequestUrl?: string | null
  stage?: string
  orgTenantId?: string
  workflowRunId?: string
  signal?: AbortSignal
}): Promise<any[]> {
  const wallet = personalWallet()
  if (!wallet) throw new Error('Sign in to your personal wallet to share your staff card for this step.')
  const headers = { Authorization: `Bearer ${wallet.token}` }
  const body = {
    presentationRequest: input.requestUrl,
    ...(input.orgTenantId && { orgTenantId: input.orgTenantId }),
    ...(input.stage && { stage: input.stage }),
    ...(input.workflowRunId && { workflowRunId: input.workflowRunId }),
  }
  const url = `${input.backend}/api/wallet/${wallet.walletId}/exchange/matchCredentialsForPresentationDefinition`
  const first = await axios.post(url, body, { headers, signal: input.signal })
  let matches: any[] = Array.isArray(first.data) ? first.data : []
  if (matches.length === 0 && input.fallbackRequestUrl) {
    const second = await axios.post(url, { ...body, presentationRequest: input.fallbackRequestUrl }, { headers, signal: input.signal })
    matches = Array.isArray(second.data) ? second.data : []
  }
  if (matches.some((match) => !match?.claims || Object.keys(match.claims).length === 0)) {
    try {
      const list = await axios.get(`${input.backend}/api/wallet/${wallet.walletId}/credentials`, { headers, signal: input.signal })
      const byId = new Map((Array.isArray(list.data) ? list.data : []).map((row: any) => [String(row.id), row]))
      for (const match of matches) {
        // A record the server already split (shared vs not shared) keeps that split.
        if ((match?.claims && Object.keys(match.claims).length > 0) || match?.withheld) continue
        const row: any = byId.get(String(match.id))
        if (!row) continue
        if (!match.type && row.type) match.type = row.type
        const claims = claimsFromRow(row)
        if (Object.keys(claims).length > 0) match.claims = claims
      }
    } catch {
      // The review still lists the cards if the extra details cannot be loaded.
    }
  }
  return matches
}

/** What a person reads while the step finishes, in order. */
export const SHARE_STEP_PHASES = {
  sharing: 'Sharing your staff card…',
  checking: 'Checking your staff card…',
  finishing: 'Saving this step on the job…',
} as const
export type ShareStepPhase = keyof typeof SHARE_STEP_PHASES

/** Share the chosen cards and finish the step the review names. Throws a readable error. */
export async function shareAndFinishStep(input: {
  backend: string
  requestUrl: string
  fallbackRequestUrl?: string | null
  requestId?: string | null
  selectedCredentials: string[]
  review: StepReview
  onPhase?: (phase: ShareStepPhase) => void
}): Promise<void> {
  const wallet = personalWallet()
  if (!wallet) throw new Error('Your personal wallet session expired. Sign in again, then retry.')
  if (input.selectedCredentials.length === 0) throw new Error('Choose the staff card to share.')
  const { review } = input
  const stage = review.proofStage
  const clientStage = clientStageOf(review)
  input.onPhase?.('sharing')
  let submission: any
  try {
    const res = await axios.post(
      `${input.backend}/api/wallet/${wallet.walletId}/exchange/usePresentationRequest`,
      {
        presentationRequest: input.requestUrl,
        ...(input.fallbackRequestUrl && { fallbackPresentationRequest: input.fallbackRequestUrl }),
        selectedCredentials: input.selectedCredentials,
        ...(review.orgTenantId && { orgTenantId: review.orgTenantId }),
        ...(clientStage && { stage: clientStage }),
        ...(review.workflowRunId && { workflowRunId: review.workflowRunId }),
      },
      { headers: { Authorization: `Bearer ${wallet.token}` } },
    )
    submission = res.data
  } catch (error: any) {
    // The card was already shared on this request (a retry after the finish failed): go straight
    // to finishing. Every finish call is idempotent on the request id.
    const message = String(error?.response?.data?.message ?? error?.message ?? '')
    if (!/invalid session|already (used|verified|submitted|completed)/i.test(message)) throw error
    submission = { directPost: true, resumedAfterShare: true }
  }

  const directPost = Boolean(submission?.directPost)
  const redirectUri = submission?.redirectUri
  if (!directPost && !redirectUri) throw new Error('Your wallet did not send the staff card. Try again.')
  const parsed = directPost ? {} : parseRedirectUri(redirectUri)
  const { vpToken, idToken, presentationSubmission, state } = parsed as ReturnType<typeof parseRedirectUri>
  // The request the server checked: the fallback's id when the main request was not accepted.
  const requestId = String(submission?.requestId || input.requestId || state || '')
  if (!requestId) throw new Error('This step lost its reference. Close it and open it again.')

  const orgToken = getOrgScopedToken() || (typeof window !== 'undefined' ? localStorage.getItem('credoTenantToken') : null) || wallet.token
  if (!directPost) {
    input.onPhase?.('checking')
    if (!vpToken && !idToken) throw new Error('Your wallet did not send the staff card. Try again.')
    const verified = await axios.post(
      `${input.backend}/oidc/verifier/verify`,
      { requestId, state: state || requestId, verifiablePresentation: vpToken, idToken, presentationSubmission },
      { headers: { Authorization: `Bearer ${orgToken}` } },
    )
    if (!verified?.data?.verified) throw new Error(String(verified?.data?.error || 'Your staff card was not accepted.'))
  }

  input.onPhase?.('finishing')
  const headers = (key: string) => ({ Authorization: `Bearer ${orgToken}`, 'x-idempotency-key': key })
  try {
    if (review.workflowRunId && stage) {
      const done = await axios.post(
        `${input.backend}/workflows/runs/${encodeURIComponent(review.workflowRunId)}/proof/complete`,
        { stage, requestId },
        { headers: headers(`wallet-step:${review.workflowRunId}:${stage}:${requestId}`) },
      )
      if (done.data?.status === 'failed' || done.data?.error) throw new Error(String(done.data?.error || 'This step was not accepted.'))
    } else if (review.platformRequestId) {
      const toStatus = review.toStatus || 'approved'
      await axios.post(
        `${input.backend}/api/platform/requests/${encodeURIComponent(review.platformRequestId)}/proof/complete`,
        { toStatus, requestId, vpToken, idToken, presentationSubmission },
        { headers: headers(`wallet-request-card:${review.platformRequestId}:${toStatus}:${requestId}`) },
      )
    } else if (review.requisitionId && review.requisitionAction === 'release') {
      const payload: Record<string, unknown> = { requestId, vpToken, idToken, presentationSubmission }
      const amount = review.amount !== undefined ? Number(review.amount) : undefined
      if (typeof amount === 'number' && Number.isFinite(amount)) payload.amount = amount
      if (review.currency) payload.currency = review.currency
      const released = await axios.post(
        `${input.backend}/api/finance/requisitions/${encodeURIComponent(review.requisitionId)}/release`,
        payload,
        { headers: headers(`wallet-release:${review.requisitionId}:${requestId}`) },
      )
      if (released.data?.error) throw new Error(String(released.data.error))
    } else if (review.requisitionId) {
      await axios.post(
        `${input.backend}/api/finance/requisitions/${encodeURIComponent(review.requisitionId)}/approve`,
        { requestId, state: state || requestId, vpToken, idToken, presentationSubmission },
        { headers: headers(`wallet-approve:${review.requisitionId}:${requestId}`) },
      )
    }
  } catch (error) {
    if (submission?.resumedAfterShare) {
      throw new Error('This request has ended. Start again to make a new one.')
    }
    throw error
  }
}

/** True when the request behind the step can no longer be used and a new one is needed. */
export function needsNewRequest(message: string): boolean {
  return /has ended|start again|failed with status code '?400|request_object|expired|no longer available|invalid session/i.test(message)
}
