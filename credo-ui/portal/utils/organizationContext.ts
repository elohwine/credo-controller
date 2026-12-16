import axios from 'axios'
import { captureOrganizationSwitchContext, isBoundTaskPath, readInboxTask } from '../../shared/taskContext'
import { decodeJwtPayload as decodeJwt } from '../../shared/jwt'
import {
  membershipOpensOrganization,
  readMemberships,
  persistMemberships,
  refreshMemberships,
  rememberOpenedOrganization,
} from '../../shared/organizationMemberships'
import { taskProgress } from '../../shared/state/taskStore'

export type OrganizationMembership = {
  orgTenantId: string
  name: string
  role?: string
  canOpenOrgContext?: boolean
}

/** Older builds stored a "first workflow" choice here; onboarding now stores answers in orgProfile.ts. */
const LEGACY_ONBOARDING_FOCUS_KEY = 'credoOnboardingWorkflowFocus'

function decodeJwtPayload(token: string): Record<string, any> | null {
  return decodeJwt(token)
}

/**
 * True only after a real sign-in. Guest flows (shop, consent) may still leave a tenant token,
 * and that must never open the signed-in app.
 */
export function hasSignedInSession(): boolean {
  if (typeof window === 'undefined') return false
  const storage = window.localStorage
  return ['walletToken', 'authToken', 'auth.token', 'credoOrgToken'].some((key) => {
    const value = storage.getItem(key)
    return Boolean(value && value !== 'undefined' && value !== 'null')
  })
}

export function getOrgScopedToken(): string | null {
  if (typeof window === 'undefined') return null
  if (!hasSignedInSession()) return null
  return (
    window.localStorage.getItem('credoOrgToken') ||
    window.localStorage.getItem('credoTenantToken') ||
    window.localStorage.getItem('tenantToken') ||
    window.localStorage.getItem('walletToken') ||
    null
  )
}

/** The signed-in person's user id, read from the organisation token (empty when signed out). */
export function readCurrentUserId(): string {
  const token = getOrgScopedToken()
  if (!token) return ''
  const payload = decodeJwtPayload(token)
  return String(payload?.id || payload?.userId || '')
}

export function getPersonalToken(): string | null {
  if (typeof window === 'undefined') return null
  if (!hasSignedInSession()) return null

  const authToken =
    window.localStorage.getItem('authToken') ||
    window.localStorage.getItem('auth.token') ||
    window.localStorage.getItem('walletToken')

  if (authToken) return authToken

  const candidate = window.localStorage.getItem('tenantToken') || window.localStorage.getItem('credoTenantToken')
  if (!candidate) return null

  const payload = decodeJwtPayload(candidate)
  if (payload?.orgRole) return null

  return candidate
}

export function readOrganizationsFromCache(): OrganizationMembership[] {
  if (typeof window === 'undefined') return []

  return readMemberships(window.localStorage, getPersonalToken())
}

export function persistOrganizationsToCache(orgs: OrganizationMembership[]) {
  if (typeof window === 'undefined') return
  persistMemberships(window.localStorage, getPersonalToken(), orgs.map((org) => ({ ...org, role: org.role || 'member' })))
}

export function readActiveOrganization(): OrganizationMembership | null {
  if (typeof window === 'undefined') return null

  try {
    const raw = window.localStorage.getItem('credoActiveOrg')
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed?.orgTenantId) return null

    return {
      orgTenantId: parsed.orgTenantId,
      name: parsed.name || 'Organization',
      role: parsed.role || 'member',
    }
  } catch {
    return null
  }
}

export function persistActiveOrganization(org: OrganizationMembership) {
  if (typeof window === 'undefined') return
  window.localStorage.setItem('credoActiveOrg', JSON.stringify(org))
}

/** Drop the previous organisation so a new sign-in does not keep acting as it. */
export function clearStoredOrganizationContext() {
  if (typeof window === 'undefined') return
  window.localStorage.removeItem('credoActiveOrg')
  window.localStorage.removeItem('credoOrganizations')
  window.localStorage.removeItem('credoOrgToken')
  window.localStorage.removeItem(LEGACY_ONBOARDING_FOCUS_KEY)
  window.localStorage.removeItem('credoOrgProfile')
}

export async function fetchOrganizations(backendUrl: string, personalToken: string): Promise<OrganizationMembership[]> {
  if (!personalToken) throw new Error('Sign in to your personal account to refresh organisations.')
  return refreshMemberships(window.localStorage, personalToken, async () => {
    const response = await axios.get(`${backendUrl}/api/organizations`, {
      headers: { Authorization: `Bearer ${personalToken}` },
    })
    return response.data
  }, getPersonalToken)
}

export async function switchOrganizationContext(params: {
  backendUrl: string
  orgTenantId: string
  orgName?: string
  personalToken: string
}): Promise<string> {
  const { backendUrl, orgTenantId, orgName, personalToken } = params
  const assertContextUnchanged =
    typeof window === 'undefined' ? undefined : captureOrganizationSwitchContext(window.localStorage)

  const response = await axios.post(
    `${backendUrl}/api/organizations/${encodeURIComponent(orgTenantId)}/switch`,
    {},
    { headers: { Authorization: `Bearer ${personalToken}` } },
  )

  const orgToken = response.data?.token
  if (!orgToken) {
    throw new Error('Organization switch succeeded but no token was returned')
  }

  if (typeof window !== 'undefined') {
    assertContextUnchanged?.()
    applyOrganizationSession(orgTenantId, response.data, orgName)
  }

  return orgToken
}

export type OrgTaskPurpose = 'job' | 'request' | 'requisition' | 'payable' | 'collection'

/**
 * Opens the organisation for one inbox item. Owners and admins get the organisation context;
 * other members get a task pass bound to the item (the server decides). Same call as the phone
 * (`credo-ui/mobile/lib/orgTaskAccess.ts`).
 */
export async function openOrganizationForTask(params: {
  backendUrl: string
  orgTenantId: string
  orgName?: string
  personalToken: string
  purpose: OrgTaskPurpose
  refs: Array<string | null | undefined>
}): Promise<{ token: string; taskPass: boolean }> {
  const { backendUrl, orgTenantId, orgName, personalToken, purpose } = params
  const refs = Array.from(new Set(params.refs.map((ref) => (typeof ref === 'string' ? ref.trim() : '')).filter(Boolean)))
  if (refs.length === 0) throw new Error('This item is not ready yet. Refresh your inbox and try again.')
  const assertContextUnchanged =
    typeof window === 'undefined' ? undefined : captureOrganizationSwitchContext(window.localStorage)

  const taskId = `task-access:${orgTenantId}`
  taskProgress.start({
    id: taskId,
    kind: 'job_open',
    title: purpose === 'job' ? 'Opening the job…' : 'Opening the task…',
    detail: orgName ? `Signing in to ${orgName}.` : 'Signing in for this task.',
    blocking: true,
  })
  try {
    const response = await axios.post(
      `${backendUrl}/api/organizations/${encodeURIComponent(orgTenantId)}/task-access`,
      { purpose, refs },
      { headers: { Authorization: `Bearer ${personalToken}` } },
    )
    const token = response.data?.token
    if (!token) throw new Error('Could not open this task. Try again.')

    if (typeof window !== 'undefined') {
      assertContextUnchanged?.()
      applyOrganizationSession(orgTenantId, response.data, orgName)
      if (response.data?.taskPass) {
        setPortalTaskPass({
          orgId: orgTenantId,
          purpose: response.data.purpose || purpose,
          refs: Array.isArray(response.data.refs) ? response.data.refs : refs,
          expiresAt: response.data.expiresAt,
        })
      }
    }
    return { token, taskPass: Boolean(response.data?.taskPass) }
  } finally {
    taskProgress.end(taskId)
  }
}

export function applyOrganizationSession(
  orgTenantId: string,
  session: {
    token: string
    orgName?: string
    name?: string
    role?: string
    orgRole?: string
    sector?: string
    workflowTypes?: string[]
  },
  orgName?: string,
): void {
  if (!session.token) throw new Error('Organisation entry did not return a session')
  const orgToken = session.token
  const resolvedName = session.orgName || session.name || orgName || orgTenantId
  const role = session.role || session.orgRole || 'member'

  // Same keys the header account picker writes, so every page sees the org session.
  window.localStorage.setItem('credoOrgToken', orgToken)
  window.localStorage.setItem('tenantToken', orgToken)
  window.localStorage.setItem('credoTenantToken', orgToken)
  window.localStorage.setItem('credoContextMode', 'org')
  window.localStorage.setItem('credoTenantId', orgTenantId)
  window.localStorage.setItem('tenantId', orgTenantId)
  window.localStorage.setItem('credoOrgName', resolvedName)
  if (session.sector) window.localStorage.setItem('credoTenantSector', session.sector)
  else window.localStorage.removeItem('credoTenantSector')
  if (session.workflowTypes)
    window.localStorage.setItem('credoActiveWorkflowTypes', JSON.stringify(session.workflowTypes))
  else window.localStorage.removeItem('credoActiveWorkflowTypes')

  persistActiveOrganization({ orgTenantId, name: resolvedName, role })
  if (membershipOpensOrganization({ role })) {
    rememberOpenedOrganization(window.localStorage, getPersonalToken(), orgTenantId)
  }
  const cached = readOrganizationsFromCache()
  persistOrganizationsToCache([
    { orgTenantId, name: resolvedName, role },
    ...cached.filter((org) => org.orgTenantId !== orgTenantId),
  ])
  // A full organisation session is not a one-item pass. The task opener sets the pass afterwards.
  setPortalTaskPass(null)
  window.dispatchEvent(new Event('credo:workflow-context-updated'))
}

const TASK_PASS_KEY = 'credoTaskPass'

export interface PortalTaskPass {
  orgId: string
  purpose: string
  refs: string[]
  expiresAt?: string
}

/** Same record the phone keeps (`credoTaskPass`): this session works for one item, not the whole organisation. */
export function setPortalTaskPass(pass: PortalTaskPass | null): void {
  if (typeof window === 'undefined') return
  if (!pass) {
    window.localStorage.removeItem(TASK_PASS_KEY)
    return
  }
  window.localStorage.setItem(TASK_PASS_KEY, JSON.stringify(pass))
}

export function getPortalTaskPass(): PortalTaskPass | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(TASK_PASS_KEY)
    const pass = raw ? (JSON.parse(raw) as PortalTaskPass) : null
    if (!pass?.orgId || !Array.isArray(pass.refs)) return null
    if (window.localStorage.getItem('credoContextMode') !== 'org') return null
    if (readActiveOrganization()?.orgTenantId !== pass.orgId) return null
    return pass
  } catch {
    return null
  }
}

/** Refresh an expired job pass only for the same active inbox task and run. */
export async function refreshPortalJobTaskPass(backendUrl: string, runId: string): Promise<string | null> {
  if (typeof window === 'undefined' || !runId) return null

  const pass = getPortalTaskPass()
  const task = readInboxTask(window.localStorage)
  const activeOrg = readActiveOrganization()
  if (
    !pass ||
    pass.purpose !== 'job' ||
    !pass.refs.includes(runId) ||
    !task ||
    task.orgId !== pass.orgId ||
    !isBoundTaskPath(task, `${window.location.pathname}${window.location.search}`) ||
    activeOrg?.orgTenantId !== pass.orgId
  ) {
    return null
  }

  const personalToken = getPersonalToken()
  if (!personalToken) return null

  const refreshed = await openOrganizationForTask({
    backendUrl,
    orgTenantId: pass.orgId,
    orgName: activeOrg.name,
    personalToken,
    purpose: 'job',
    refs: pass.refs,
  })
  return refreshed.token
}

/** True when the token's `exp` has passed, or passes within `skewMs`. A token without `exp` never expires here. */
export function tokenExpired(token: string | null | undefined, skewMs = 0): boolean {
  if (!token) return true
  const exp = Number(decodeJwtPayload(token)?.exp)
  if (!Number.isFinite(exp) || exp <= 0) return false
  return exp * 1000 <= Date.now() + skewMs
}

/**
 * Sends one job action as the organisation. A member's pass lasts 30 minutes, a job much longer:
 * a pass about to run out, or refused with 401, is renewed for the same inbox task and run, and the
 * action is sent once more. Owners and admins hold a full session and are sent as they are.
 */
export async function sendWithJobTaskPass<T>(
  backendUrl: string,
  runId: string,
  send: (token: string) => Promise<T>,
  missingTokenMessage = 'Open this job again from your inbox to continue.',
): Promise<T> {
  let token = getOrgScopedToken()
  if (token && getPortalTaskPass() && tokenExpired(token, 15_000)) {
    token = (await refreshPortalJobTaskPass(backendUrl, runId).catch(() => null)) || token
  }
  if (!token) throw new Error(missingTokenMessage)
  try {
    return await send(token)
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status
    if (status !== 401) throw error
    const renewed = await refreshPortalJobTaskPass(backendUrl, runId).catch(() => null)
    if (!renewed) throw error
    return send(renewed)
  }
}

/** True when the session is already acting as this organization, with a token that has not run out. */
export function isActingAsOrganization(orgTenantId: string): boolean {
  if (typeof window === 'undefined' || !orgTenantId) return false
  if (window.localStorage.getItem('credoContextMode') !== 'org') return false
  const active = readActiveOrganization()
  if (active?.orgTenantId !== orgTenantId) return false
  const orgToken = window.localStorage.getItem('credoOrgToken')
  return Boolean(orgToken && decodeJwtPayload(orgToken)?.tenantId === orgTenantId && !tokenExpired(orgToken, 15_000))
}

/** Display name for an organization the person belongs to, from the cached list. */
export function organizationNameFor(orgTenantId: string): string | undefined {
  return readOrganizationsFromCache().find((org) => org.orgTenantId === orgTenantId)?.name
}
