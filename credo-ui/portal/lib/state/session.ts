/**
 * Portal session mirror — localStorage / portalContext stay the source of truth;
 * this store makes org/personal mode reactive for chrome and future Query keys.
 */
import { create } from 'zustand'
import { CONTEXT_UPDATED_EVENT, readPortalContext } from '@/lib/portalContext'
import { readInboxTask } from '../../../shared/taskContext'
import { hasSignedInSession, readCurrentUserId } from '@/utils/organizationContext'

export interface PortalSessionState {
  accountId: string | null
  mode: 'personal' | 'org'
  orgId: string | null
  orgLabel: string | null
  role: string | null
  taskActive: boolean
  scope: string
  refresh: () => void
}

function sessionScope(accountId: string | null, mode: string, orgId: string | null): string {
  return `${accountId || 'anon'}:${mode}:${orgId || 'none'}`
}

function readSession(): Omit<PortalSessionState, 'refresh'> {
  if (typeof window === 'undefined') {
    return {
      accountId: null,
      mode: 'personal',
      orgId: null,
      orgLabel: null,
      role: null,
      taskActive: false,
      scope: sessionScope(null, 'personal', null),
    }
  }
  const { mode, activeOrg } = readPortalContext()
  const accountId = hasSignedInSession() ? readCurrentUserId() || 'signed-in' : null
  const orgId = mode === 'org' ? activeOrg?.orgTenantId || null : null
  return {
    accountId,
    mode,
    orgId,
    orgLabel: mode === 'org' ? activeOrg?.name || null : null,
    role: mode === 'org' ? activeOrg?.role || null : null,
    taskActive: Boolean(readInboxTask(window.localStorage)),
    scope: sessionScope(accountId, mode, orgId),
  }
}

function sameSession(a: Omit<PortalSessionState, 'refresh'>, b: Omit<PortalSessionState, 'refresh'>): boolean {
  return (
    a.accountId === b.accountId &&
    a.mode === b.mode &&
    a.orgId === b.orgId &&
    a.orgLabel === b.orgLabel &&
    a.role === b.role &&
    a.taskActive === b.taskActive
  )
}

export const usePortalSessionStore = create<PortalSessionState>((set, get) => ({
  ...readSession(),
  refresh: () => {
    const next = readSession()
    const { refresh: _ignored, ...current } = get()
    if (!sameSession(current, next)) set(next)
  },
}))

let bound = false

export function bindPortalSessionStore(): () => void {
  if (typeof window === 'undefined' || bound) return () => undefined
  bound = true
  const refresh = () => usePortalSessionStore.getState().refresh()
  refresh()
  window.addEventListener('storage', refresh)
  window.addEventListener(CONTEXT_UPDATED_EVENT, refresh)
  window.addEventListener('credo-role-changed', refresh)
  window.addEventListener('focus', refresh)
  return () => {
    bound = false
    window.removeEventListener('storage', refresh)
    window.removeEventListener(CONTEXT_UPDATED_EVENT, refresh)
    window.removeEventListener('credo-role-changed', refresh)
    window.removeEventListener('focus', refresh)
  }
}
