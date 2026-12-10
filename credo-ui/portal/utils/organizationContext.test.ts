import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals'
import axios from 'axios'

import {
  getPortalTaskPass,
  isActingAsOrganization,
  refreshPortalJobTaskPass,
  sendWithJobTaskPass,
  switchOrganizationContext,
  tokenExpired,
} from './organizationContext'

const PERSONAL_TOKEN = `header.${Buffer.from(JSON.stringify({ tenantId: 'user-a' })).toString('base64')}.signature`

let storage: Storage

beforeEach(() => {
  const values = new Map<string, string>()
  storage = {
    get length() {
      return values.size
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key)
    },
    setItem: (key, value) => {
      values.set(key, value)
    },
  }
  storage.setItem('walletToken', PERSONAL_TOKEN)
  storage.setItem('credoContextMode', 'personal')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: storage, dispatchEvent: () => true },
  })
})

afterEach(() => {
  jest.restoreAllMocks()
  Reflect.deleteProperty(globalThis, 'window')
})

describe('organisation switch response ownership', () => {
  const switchOrg = () =>
    switchOrganizationContext({
      backendUrl: 'http://localhost:3000',
      orgTenantId: 'org-b',
      personalToken: PERSONAL_TOKEN,
    })

  test('applies a switch response when its initiating context remains current', async () => {
    jest.spyOn(axios, 'post').mockResolvedValue({ data: { token: 'new-org-token', name: 'Org B' } })
    await expect(switchOrg()).resolves.toBe('new-org-token')
    expect(storage.getItem('credoOrgToken')).toBe('new-org-token')
    expect(JSON.parse(storage.getItem('credoActiveOrg')!).orgTenantId).toBe('org-b')
  })

  test.each(['walletToken', 'credoActiveOrg', 'credoContextMode', 'credoTaskContext'])(
    'does not overwrite a newer %s choice with a delayed response',
    async (key) => {
      let complete!: (response: { data: { token: string } }) => void
      jest.spyOn(axios, 'post').mockImplementation(
        () =>
          new Promise((resolve) => {
            complete = resolve
          }),
      )
      const pending = switchOrg()
      storage.setItem(key, 'new-choice')
      complete({ data: { token: 'delayed-org-token' } })
      await expect(pending).rejects.toThrow('account or task changed')
      expect(storage.getItem(key)).toBe('new-choice')
      expect(storage.getItem('credoOrgToken')).toBeNull()
      expect(storage.getItem('tenantToken')).toBeNull()
    },
  )
})

describe('job task-pass refresh', () => {
  const seedTaskContext = (refs: string[]) => {
    storage.setItem(
      'credoActiveOrg',
      JSON.stringify({ orgTenantId: 'org-a', name: 'Org A', role: 'field_worker' }),
    )
    storage.setItem('credoContextMode', 'org')
    storage.setItem('credoOrgToken', 'expired-org-token')
    storage.setItem(
      'credoTaskContext',
      JSON.stringify({
        orgId: 'org-a',
        returnTo: '/inbox',
        startedAt: Date.now(),
        target: '/finance/job-cards?runId=run-a&orgTenantId=org-a',
      }),
    )
    storage.setItem(
      'credoTaskPass',
      JSON.stringify({ orgId: 'org-a', purpose: 'job', refs, expiresAt: new Date(Date.now() - 1000).toISOString() }),
    )
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: storage,
        location: {
          pathname: '/finance/job-cards',
          search: '?runId=run-a&orgTenantId=org-a',
        },
        dispatchEvent: () => true,
      },
    })
  }

  test('renews only the matching active job pass', async () => {
    seedTaskContext(['run-a'])
    jest.spyOn(axios, 'post').mockResolvedValue({
      data: {
        token: 'renewed-org-token',
        orgRole: 'field_worker',
        orgName: 'Org A',
        taskPass: true,
        purpose: 'job',
        refs: ['run-a'],
        expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      },
    })

    await expect(refreshPortalJobTaskPass('http://localhost:3000', 'run-a')).resolves.toBe('renewed-org-token')
    expect(axios.post).toHaveBeenCalledWith(
      'http://localhost:3000/api/organizations/org-a/task-access',
      { purpose: 'job', refs: ['run-a'] },
      { headers: { Authorization: `Bearer ${PERSONAL_TOKEN}` } },
    )
    expect(Date.parse(getPortalTaskPass()!.expiresAt!)).toBeGreaterThan(Date.now())
  })

  test('does not renew a pass for a different run', async () => {
    seedTaskContext(['another-run'])
    const post = jest.spyOn(axios, 'post')

    await expect(refreshPortalJobTaskPass('http://localhost:3000', 'run-a')).resolves.toBeNull()
    expect(post).not.toHaveBeenCalled()
  })

  // 2026-12-10: a worker's job outlasts the 30-minute pass; the step they save must still go through.
  test('a job action refused with 401 renews the pass for that job and is sent once more', async () => {
    seedTaskContext(['run-a'])
    jest.spyOn(axios, 'post').mockResolvedValue({
      data: { token: 'renewed-org-token', taskPass: true, purpose: 'job', refs: ['run-a'] },
    })
    const sent: string[] = []
    const result = await sendWithJobTaskPass('http://localhost:3000', 'run-a', async (token) => {
      sent.push(token)
      if (token !== 'renewed-org-token') throw Object.assign(new Error('expired'), { response: { status: 401 } })
      return 'saved'
    })
    expect(result).toBe('saved')
    expect(sent).toEqual(['expired-org-token', 'renewed-org-token'])
  })

  test('a refusal other than 401 is not retried', async () => {
    seedTaskContext(['run-a'])
    const post = jest.spyOn(axios, 'post')
    await expect(
      sendWithJobTaskPass('http://localhost:3000', 'run-a', async () => {
        throw Object.assign(new Error('not your step'), { response: { status: 403 } })
      }),
    ).rejects.toThrow('not your step')
    expect(post).not.toHaveBeenCalled()
  })
})

describe('token expiry', () => {
  const tokenWith = (payload: Record<string, unknown>) =>
    `header.${Buffer.from(JSON.stringify(payload)).toString('base64')}.signature`

  test('reads exp, with a margin, and treats a token without exp as live', () => {
    const now = Math.floor(Date.now() / 1000)
    expect(tokenExpired(tokenWith({ exp: now - 5 }))).toBe(true)
    expect(tokenExpired(tokenWith({ exp: now + 10 }), 15_000)).toBe(true)
    expect(tokenExpired(tokenWith({ exp: now + 600 }), 15_000)).toBe(false)
    expect(tokenExpired(tokenWith({ tenantId: 'org-a' }))).toBe(false)
    expect(tokenExpired(null)).toBe(true)
  })

  test('an organisation session whose token ran out is not treated as open', () => {
    const now = Math.floor(Date.now() / 1000)
    storage.setItem('credoContextMode', 'org')
    storage.setItem('credoActiveOrg', JSON.stringify({ orgTenantId: 'org-a', name: 'Org A', role: 'field_worker' }))
    storage.setItem('credoOrgToken', tokenWith({ tenantId: 'org-a', exp: now - 60 }))
    expect(isActingAsOrganization('org-a')).toBe(false)
    storage.setItem('credoOrgToken', tokenWith({ tenantId: 'org-a', exp: now + 600 }))
    expect(isActingAsOrganization('org-a')).toBe(true)
  })
})
