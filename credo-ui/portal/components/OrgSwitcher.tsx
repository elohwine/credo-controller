import { feedback } from '@/lib/feedback';
import React, { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { Box, Badge, Divider, Group, Loader, Menu, ScrollArea, Text, UnstyledButton } from '@mantine/core'
import { IconBuilding, IconCheck, IconChevronDown, IconPlus, IconUser, IconWallet } from '@tabler/icons-react'
import { useRouter } from 'next/router'
import axios from 'axios'
import { clearPortalTask, CONTEXT_UPDATED_EVENT, OPEN_ORG_SWITCHER_EVENT } from '@/lib/portalContext'
import { roleLabel } from '../../shared/orgPeople'
import { beginAddAccount, currentAccountId, isSavedAccountsKey, isSessionStorageKey, listSavedAccounts, loadSavedAccountNames, rememberCurrentAccount, restoreAccount } from '@/lib/savedAccounts'
import { isOrgContextActive } from '@/utils/portalTenant'
import { getPortalTaskPass } from '@/utils/organizationContext'
import { captureOrganizationSwitchContext } from '../../shared/taskContext'
import { decodeJwtPayload } from '../../shared/jwt'
import { persistMemberships, readMemberships, refreshMemberships, rememberOpenedOrganization } from '../../shared/organizationMemberships'
import { EnvContext } from '@/pages/_app'
import { taskProgress } from '../../shared/state/taskStore'

export interface OrgInfo {
  orgTenantId: string
  name: string
  role: string
  canOpenOrgContext?: boolean
}

// Owners and admins run an organisation; everyone else works for it from their personal account.
function canOpenOrg(org: OrgInfo): boolean {
  if (typeof org.canOpenOrgContext === 'boolean') return org.canOpenOrgContext
  return ['owner', 'admin'].includes(String(org.role || '').toLowerCase())
}

interface OrgSwitcherProps {
  compact?: boolean
}

const ORG_REFRESH_INTERVAL_MS = 30_000

const ORG_TOKEN_KEY = 'credoOrgToken'
const ACTIVE_ORG_KEY = 'credoActiveOrg'

function normalizeRole(role: unknown): string {
  if (Array.isArray(role)) return String(role[0] || '').trim()
  return String(role || '').trim()
}

function getOrgScopedToken(): string | null {
  if (typeof window === 'undefined') return null
  return (
    window.localStorage.getItem(ORG_TOKEN_KEY) ||
    window.localStorage.getItem('credoTenantToken') ||
    window.localStorage.getItem('tenantToken') ||
    null
  )
}

function getPersonalToken(): string | null {
  if (typeof window === 'undefined') return null
  const authToken =
    window.localStorage.getItem('authToken') ||
    window.localStorage.getItem('auth.token') ||
    window.localStorage.getItem('walletToken')

  // `walletToken` is always the holder session (every JWT the API mints carries role
  // "RestTenantAgent", so the role claim cannot be used to tell personal from org).
  if (authToken) return authToken

  // Legacy sessions only stored tenantToken. Accept it unless it is an org-scoped token
  // (org tokens carry an `orgRole` claim from /api/organizations/{id}/switch).
  const candidate =
    window.localStorage.getItem('tenantToken') || window.localStorage.getItem('credoTenantToken')
  if (!candidate) return null
  const payload = decodeJwtPayload(candidate)
  if (payload?.orgRole) return null
  if (normalizeRole(payload?.role) === 'RestTenantAgent' && payload?.orgTenantId) return null
  return candidate
}

function readOrganizationsFromCache(): OrgInfo[] {
  if (typeof window === 'undefined') return []
  return readMemberships(window.localStorage, getPersonalToken())
}

function persistOrganizationsToCache(orgs: OrgInfo[]) {
  if (typeof window === 'undefined') return
  persistMemberships(window.localStorage, getPersonalToken(), orgs)
}

export function getActiveOrg(): OrgInfo | null {
  if (typeof window === 'undefined') return null
  try {
    // A remembered organization only counts as "active" while the session is actually in
    // org mode with a usable org token. Otherwise the picker would show the organization as
    // current (and disable re-selecting it) while every org page refuses to open.
    if (!isOrgContextActive()) return null
    const raw = localStorage.getItem(ACTIVE_ORG_KEY)
    if (raw) return JSON.parse(raw)

    const orgToken = localStorage.getItem(ORG_TOKEN_KEY) || localStorage.getItem('credoTenantToken')
    const orgTenantId = localStorage.getItem('credoTenantId')
    const orgName = localStorage.getItem('credoOrgName')
    if (orgToken && orgTenantId && orgName) {
      const fallback: OrgInfo = { orgTenantId, name: orgName, role: 'owner' }
      localStorage.setItem(ACTIVE_ORG_KEY, JSON.stringify(fallback))
      return fallback
    }

    return null
  } catch {
    return null
  }
}

export function clearActiveOrg() {
  if (typeof window === 'undefined') return
  localStorage.removeItem(ORG_TOKEN_KEY)
  localStorage.removeItem(ACTIVE_ORG_KEY)
}

export default function OrgSwitcher({ compact }: OrgSwitcherProps) {
  const env = useContext(EnvContext)
  const router = useRouter()
  const [organizations, setOrganizations] = useState<OrgInfo[]>([])
  const [activeOrg, setActiveOrg] = useState<OrgInfo | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [switching, setSwitching] = useState(false)
  const [mounted, setMounted] = useState(false)
  const [opened, setOpened] = useState(false)
  const [accounts, setAccounts] = useState<Array<{ id: string; label: string; signedOut?: boolean; phone?: string }>>([])
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null)
  const [roleChangedOrg, setRoleChangedOrg] = useState<OrgInfo | null>(null)

  const holderBackend = env.NEXT_PUBLIC_VC_REPO
  const loadingRef = useRef(false)
  const loadedAtRef = useRef(0)

  // "No organization selected" prompts across the portal can open this picker directly.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const open = () => setOpened(true)
    window.addEventListener(OPEN_ORG_SWITCHER_EVENT, open)
    return () => window.removeEventListener(OPEN_ORG_SWITCHER_EVENT, open)
  }, [])

  // Focus, page changes and opening the picker only refresh a list older than this; a real
  // context change (sign-in, switch) always refreshes.
  const loadOrganizations = useCallback((force = false) => {
    if (typeof window === 'undefined' || !holderBackend) return
    setActiveOrg(getActiveOrg())
    const token = getPersonalToken()
    if (!token) {
      setOrganizations([])
      setLoadError('Sign in to your personal account to load organisations.')
      return
    }
    if (!force && (loadingRef.current || Date.now() - loadedAtRef.current < ORG_REFRESH_INTERVAL_MS)) return

    loadingRef.current = true
    setLoading(true)
    refreshMemberships(localStorage, token, async () => {
      const res = await axios.get(`${holderBackend}/api/organizations`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      return res.data
    }, getPersonalToken)
      .then((orgs) => {
        loadedAtRef.current = Date.now()
        setLoadError(null)
        setOrganizations(orgs)
        window.dispatchEvent(new Event('credentis:memberships-updated'))

        const current = getActiveOrg()
        const taskPass = getPortalTaskPass()
        // A field worker cannot open the organisation, but a task pass is the session for the one
        // job they just opened. The phone keeps that pass (auth.ts syncOrgContextFromServer).
        if (
          current &&
          taskPass?.orgId !== current.orgTenantId &&
          !orgs.some((org: OrgInfo) => org.orgTenantId === current.orgTenantId && canOpenOrg(org))
        ) {
          clearActiveOrg()
          localStorage.removeItem('credoOrgName')
          localStorage.removeItem('credoTenantSector')
          localStorage.removeItem('credoTenantFeatures')
          localStorage.setItem('credoContextMode', 'personal')
          localStorage.setItem('credoTenantToken', token)
          localStorage.setItem('tenantToken', token)
          const personalId = decodeJwtPayload(token)?.tenantId
          if (typeof personalId === 'string') {
            localStorage.setItem('credoTenantId', personalId)
            localStorage.setItem('tenantId', personalId)
          }
          clearPortalTask()
          setActiveOrg(null)
          window.dispatchEvent(new Event(CONTEXT_UPDATED_EVENT))
        } else if (current) {
          // The membership on the server decides the role. When it changed since this organisation
          // session was opened, open a new session so the page, the token and the server agree.
          const live = orgs.find((org: OrgInfo) => org.orgTenantId === current.orgTenantId)
          const orgToken = localStorage.getItem(ORG_TOKEN_KEY)
          const tokenRole = String((orgToken ? decodeJwtPayload(orgToken) : null)?.orgRole || '')
          // Re-open at most once per role change in this tab: if the server keeps issuing the old
          // role, reloading again would only loop.
          const resyncKey = `credoOrgRoleResync:${current.orgTenantId}:${live?.role || ''}`
          if (live && live.role && tokenRole && tokenRole !== live.role && !sessionStorage.getItem(resyncKey)) {
            sessionStorage.setItem(resyncKey, '1')
            setRoleChangedOrg(live)
          } else if (live && (live.role !== current.role || live.name !== current.name)) {
            const next = { ...current, role: live.role, name: live.name }
            localStorage.setItem(ACTIVE_ORG_KEY, JSON.stringify(next))
            localStorage.setItem('credoOrgName', live.name)
            setActiveOrg(next)
          }
        }
      })
      .catch((error) => {
        console.warn('Could not refresh organisation switcher', error)
        const cachedOrgs = readOrganizationsFromCache()
        setOrganizations(cachedOrgs)
        setLoadError(cachedOrgs.length ? 'Saved organisations; could not refresh. Retry.' : 'Could not load organisations. Retry.')
      })
      .finally(() => {
        loadingRef.current = false
        setLoading(false)
      })
  }, [holderBackend])

  // The Layout (and this picker) survives client-side navigation, so the org list must be
  // re-read whenever the session changes (login/logout, context switch) and when the menu opens.
  useEffect(() => {
    if (typeof window === 'undefined') return
    setMounted(true)
    rememberCurrentAccount()
    setAccounts(listSavedAccounts())
    setActiveAccountId(currentAccountId())
    loadOrganizations(true)
    const refreshAccounts = () => {
      setAccounts(listSavedAccounts())
      setActiveAccountId(currentAccountId())
    }
    const onContext = () => {
      rememberCurrentAccount()
      refreshAccounts()
      loadOrganizations(true)
    }
    const onStorage = (event: StorageEvent) => {
      if (isSavedAccountsKey(event.key)) refreshAccounts()
      else if (isSessionStorageKey(event.key)) onContext()
    }
    const resume = () => {
      if (document.visibilityState === 'hidden') return
      refreshAccounts()
      loadOrganizations()
    }
    const onRoute = () => loadOrganizations()
    window.addEventListener('storage', onStorage)
    window.addEventListener(CONTEXT_UPDATED_EVENT, onContext)
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', resume)
    router.events.on('routeChangeComplete', onRoute)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener(CONTEXT_UPDATED_EVENT, onContext)
      window.removeEventListener('focus', resume)
      document.removeEventListener('visibilitychange', resume)
      router.events.off('routeChangeComplete', onRoute)
    }
  }, [loadOrganizations, router])

  useEffect(() => {
    if (opened && holderBackend) {
      setAccounts(listSavedAccounts())
      setActiveAccountId(currentAccountId())
      loadOrganizations()
      void loadSavedAccountNames(holderBackend).finally(() => setAccounts(listSavedAccounts())).catch((error: Error) => {
        feedback.warn(error.message, { title: 'Account names unavailable' })
      })
    }
  }, [opened, loadOrganizations, holderBackend])

  const switchToOrg = useCallback(async (org: OrgInfo) => {
    const assertContextUnchanged = captureOrganizationSwitchContext(localStorage)
    const switchTaskId = `org-switch:${org.orgTenantId}`
    setSwitching(true)
    taskProgress.start({
      id: switchTaskId,
      kind: 'org_switch',
      title: 'Opening the organisation…',
      detail: `Signing in to ${org.name}.`,
      blocking: true,
    })
    try {
      const personalToken = getPersonalToken()
      if (!personalToken) {
        const orgScopedToken = getOrgScopedToken()
        const payload = orgScopedToken ? decodeJwtPayload(orgScopedToken) : null
        const tokenTenantId = String(payload?.tenantId || '')

        if (orgScopedToken && tokenTenantId && tokenTenantId === org.orgTenantId) {
          localStorage.setItem(ORG_TOKEN_KEY, orgScopedToken)
          localStorage.setItem(ACTIVE_ORG_KEY, JSON.stringify(org))
          localStorage.setItem('credoContextMode', 'org')
          localStorage.setItem('credoTenantId', org.orgTenantId)
          localStorage.setItem('tenantId', org.orgTenantId)
          localStorage.setItem('credoOrgName', org.name)
          persistOrganizationsToCache([org, ...organizations.filter((entry) => entry.orgTenantId !== org.orgTenantId)])
          if (canOpenOrg(org)) rememberOpenedOrganization(localStorage, getPersonalToken(), org.orgTenantId)
          window.dispatchEvent(new Event('credo:workflow-context-updated'))
          setActiveOrg(org)
          router.reload()
          return
        }

        feedback.warn('Return to personal wallet first, then switch into organization context.', { title: 'Switch requires personal context' })
        return
      }

      const res = await axios.post(
        `${holderBackend}/api/organizations/${org.orgTenantId}/switch`,
        {},
        { headers: { Authorization: `Bearer ${personalToken}` } },
      )

      const { token: orgToken, sector, workflowTypes } = res.data
      assertContextUnchanged()

      localStorage.setItem(ORG_TOKEN_KEY, orgToken)
      localStorage.setItem(ACTIVE_ORG_KEY, JSON.stringify(org))
      localStorage.setItem('credoTenantToken', orgToken)
      localStorage.setItem('tenantToken', orgToken)
      localStorage.setItem('credoContextMode', 'org')
      localStorage.setItem('credoTenantId', org.orgTenantId)
      localStorage.setItem('tenantId', org.orgTenantId)
      localStorage.setItem('credoOrgName', org.name)

      if (sector) {
        localStorage.setItem('credoTenantSector', sector)
      } else {
        localStorage.removeItem('credoTenantSector')
      }

      if (workflowTypes) {
        localStorage.setItem('credoActiveWorkflowTypes', JSON.stringify(workflowTypes))
      } else {
        localStorage.removeItem('credoActiveWorkflowTypes')
      }

      persistOrganizationsToCache([org, ...organizations.filter((entry) => entry.orgTenantId !== org.orgTenantId)])
      if (canOpenOrg(org)) rememberOpenedOrganization(localStorage, personalToken, org.orgTenantId)
      // Chosen in the account picker, so it is no longer a one-task switch.
      clearPortalTask()

      window.dispatchEvent(new Event('credo:workflow-context-updated'))

      setActiveOrg(org)
      router.reload()
    } catch (err: any) {
      const status = err?.response?.status
      const message = err?.response?.data?.message || err?.message || 'Failed to switch organization'

      if (status === 409) {
        setOrganizations((prev) => prev.filter((o) => o.orgTenantId !== org.orgTenantId))
        feedback.warn(`${org.name} is currently unavailable in runtime context.`, { title: 'Organization unavailable' })
      } else {
        feedback.error(message, { title: 'Switch failed' })
      }
    } finally {
      taskProgress.end(switchTaskId)
      setSwitching(false)
    }
  }, [holderBackend, organizations, router])

  useEffect(() => {
    if (!roleChangedOrg || switching) return
    setRoleChangedOrg(null)
    void switchToOrg(roleChangedOrg)
  }, [roleChangedOrg, switching, switchToOrg])

  const switchToPersonal = useCallback(() => {
    const personalToken = localStorage.getItem('walletToken')
    if (!personalToken) {
      feedback.warn('No personal wallet token is available in this session. Stay in org context or sign in again.', { title: 'Personal context unavailable' })
      return
    }

    if (personalToken) {
      localStorage.setItem('credoTenantToken', personalToken)
      localStorage.setItem('tenantToken', personalToken)
      try {
        const payload = JSON.parse(atob(personalToken.split('.')[1]))
        if (payload.tenantId) {
          localStorage.setItem('credoTenantId', payload.tenantId)
          localStorage.setItem('tenantId', payload.tenantId)
        }
      } catch {
        // ignore invalid jwt payloads
      }
    }

    clearActiveOrg()
    clearPortalTask()
    localStorage.setItem('credoContextMode', 'personal')
    localStorage.removeItem('credoOrgName')
    localStorage.removeItem('credoTenantSector')
    localStorage.removeItem('credoTenantFeatures')
    setActiveOrg(null)
    window.dispatchEvent(new Event(CONTEXT_UPDATED_EVENT))
    // Org-only pages are not part of the personal context: land on a personal surface.
    const orgOnlyPath = /^\/(finance|requests|tasks|approvals|organization\/(people|roles|departments|authorities|delegations))/.test(
      router.pathname,
    )
    if (orgOnlyPath) {
      void router.replace('/inbox').then(() => router.reload())
      return
    }
    router.reload()
  }, [organizations, router])

  // Not signed in at all (no personal token, no org, nothing cached): nothing to switch between.
  if (!mounted || (!activeOrg && !getPersonalToken() && organizations.length === 0)) return null

  const personalLabel = accounts.find((account) => account.id === activeAccountId)?.label || 'Personal account'
  const otherAccounts = accounts.filter((account) => account.id !== activeAccountId)
  const currentLabel = activeOrg ? activeOrg.name : personalLabel
  const currentIcon = activeOrg ? <IconBuilding size={16} /> : <IconWallet size={16} />

  return (
    <Menu
      shadow="md"
      width={300}
      position="bottom-end"
      opened={opened}
      onChange={setOpened}
    >
      <Menu.Target>
        <UnstyledButton
          aria-label="Account picker: switch between personal and organization context"
          style={{
            borderRadius: 8,
            border: `1px solid ${activeOrg ? 'light-dark(var(--mantine-color-blue-3), var(--mantine-color-dark-3))' : 'var(--mantine-color-default-border)'}`,
            padding: compact ? '8px 10px' : '8px 12px',
            backgroundColor: activeOrg ? 'light-dark(var(--mantine-color-blue-0), var(--mantine-color-dark-5))' : 'transparent',
            color: 'var(--mantine-color-text)',
            width: '100%',
          }}
        >
          <Group gap="xs" wrap="nowrap">
            {currentIcon}
            <Box style={{ minWidth: 0 }}>
              <Text size="xs" c="dimmed" lh={1.1}>
                {activeOrg ? 'Working as' : 'Your own space'}
              </Text>
              <Text size="sm" fw={500} lineClamp={1} style={{ maxWidth: compact ? 120 : 170 }}>
                {currentLabel}
              </Text>
            </Box>
            {activeOrg && (
              <Badge size="xs" variant="light" color="blue">
                {roleLabel(activeOrg.role)}
              </Badge>
            )}
            <Box style={{ flexGrow: 1 }} />
            {switching || (loading && organizations.length === 0) ? <Loader size={14} /> : <IconChevronDown size={14} style={{ opacity: 0.5 }} />}
          </Group>
        </UnstyledButton>
      </Menu.Target>

      <Menu.Dropdown>
        <ScrollArea.Autosize mah={360} type="scroll" scrollbarSize={8}>
          <Menu.Label>{activeOrg ? `Acting as ${roleLabel(activeOrg.role)} · ${activeOrg.name}` : 'Personal account'}</Menu.Label>

          <Menu.Item
            onClick={switchToPersonal}
            disabled={!activeOrg}
            leftSection={activeOrg ? <IconWallet size={16} /> : <IconCheck size={16} />}
          >
            <Text size="sm" fw={500}>{personalLabel}</Text>
            <Text size="xs" c="dimmed">
              {activeOrg ? 'Back to your own jobs and requests' : 'Your own jobs, requests and receipts'}
            </Text>
          </Menu.Item>

          <Divider my="xs" />

          <Menu.Label>Organizations</Menu.Label>
          {loading && organizations.length === 0 && (
            <Menu.Item disabled leftSection={<Loader size={14} />}>
              Loading organizations…
            </Menu.Item>
          )}
          {loadError && <Menu.Item color="orange" closeMenuOnClick={false} onClick={() => loadOrganizations(true)}>{loadError}</Menu.Item>}
          {!loading && organizations.length === 0 && (
            <Menu.Item disabled>
              <Text size="sm">No organizations yet</Text>
              <Text size="xs" c="dimmed">Set one up below to run jobs, your team and approvals.</Text>
            </Menu.Item>
          )}
          {organizations.filter((org) => !canOpenOrg(org)).map((org) => (
            <Menu.Item key={org.orgTenantId} disabled leftSection={<IconBuilding size={16} />}>
              <Text size="sm" fw={500}>You work for {org.name}</Text>
              <Text size="xs" c="dimmed">
                {roleLabel(org.role)} · your jobs come to your personal inbox
              </Text>
            </Menu.Item>
          ))}
          {organizations.filter(canOpenOrg).map((org) => {
            const selected = activeOrg?.orgTenantId === org.orgTenantId
            return (
              <Menu.Item
                key={org.orgTenantId}
                onClick={() => switchToOrg(org)}
                disabled={switching || selected}
                leftSection={selected ? <IconCheck size={16} /> : <IconBuilding size={16} />}
              >
                <Text size="sm" fw={500}>{org.name}</Text>
                <Text size="xs" c="dimmed">
                  {roleLabel(org.role)} · {selected ? 'current organisation' : 'switch to this organisation'}
                </Text>
              </Menu.Item>
            )
          })}

          <Divider my="xs" />

          {otherAccounts.length > 0 && <Menu.Label>Other accounts</Menu.Label>}
          {otherAccounts.map((account) => {
            const selected = account.id === activeAccountId
            return (
              <Menu.Item
                key={account.id}
                onClick={() => {
                  if (selected) return
                  if (account.signedOut) {
                    // The saved session stopped working: sign in again with that number.
                    beginAddAccount()
                    const phone = account.phone ? `&phone=${encodeURIComponent(account.phone)}` : ''
                    void router.push(`/auth?add=1${phone}`)
                    return
                  }
                  if (restoreAccount(account.id)) router.reload()
                }}
                disabled={switching || selected}
                leftSection={selected ? <IconCheck size={16} /> : <IconUser size={16} />}
              >
                <Text size="sm" fw={500}>{account.label}</Text>
                <Text size="xs" c="dimmed">
                  {selected ? 'Signed in now' : account.signedOut ? 'Signed out · sign in again' : 'Switch to this account'}
                </Text>
              </Menu.Item>
            )
          })}
          <Menu.Item
            leftSection={<IconPlus size={16} />}
            onClick={() => {
              beginAddAccount()
              void router.push('/auth?add=1')
            }}
          >
            <Text size="sm" fw={500}>Add account</Text>
            <Text size="xs" c="dimmed">Sign in on this browser. The accounts above stay saved.</Text>
          </Menu.Item>

          <Divider my="xs" />

          <Menu.Item leftSection={<IconPlus size={16} />} component="a" href="/organization/setup">
            <Text size="sm" fw={500}>Set up an organisation</Text>
            <Text size="xs" c="dimmed">Add a business you manage</Text>
          </Menu.Item>
        </ScrollArea.Autosize>
      </Menu.Dropdown>
    </Menu>
  )
}