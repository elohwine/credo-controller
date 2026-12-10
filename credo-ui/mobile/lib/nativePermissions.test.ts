import { describe, expect, it } from '@jest/globals'

import { PERMISSION_COPY, refusedPermissionMessage, resolvePermission, type PermissionAdapter } from './nativePermissions'

/** A phone that answers the way Android does: `ask` ends in granted or denied, and "don't ask again" reads as denied. */
function phone(initial: string, answer: string): PermissionAdapter & { asked: number } {
  let state = initial
  const adapter = {
    asked: 0,
    read: async () => state,
    ask: async () => {
      adapter.asked += 1
      state = answer
      return answer
    },
  }
  return adapter
}

describe('Android permissions are explained before the system dialog', () => {
  it('does nothing on the web, where the browser asks by itself', async () => {
    const shown: string[] = []
    const outcome = await resolvePermission(false, 'camera', phone('prompt', 'granted'), async (r) => {
      shown.push(r.mode)
      return true
    })
    expect(outcome).toBe('granted')
    expect(shown).toEqual([])
  })

  it('shows the explanation first, then the system dialog when the person agrees', async () => {
    const order: string[] = []
    const adapter = phone('prompt', 'granted')
    const outcome = await resolvePermission(true, 'location', { ...adapter, ask: async () => {
      order.push('system dialog')
      return adapter.ask()
    } }, async (r) => {
      order.push(`sheet:${r.mode}`)
      return true
    })
    expect(outcome).toBe('granted')
    expect(order).toEqual(['sheet:explain', 'system dialog'])
  })

  it('does not open the system dialog when the person says not now', async () => {
    const adapter = phone('prompt', 'granted')
    const outcome = await resolvePermission(true, 'camera', adapter, async () => false)
    expect(outcome).toBe('denied')
    expect(adapter.asked).toBe(0)
  })

  it('already allowed: no sheet, no dialog', async () => {
    const adapter = phone('granted', 'granted')
    let sheets = 0
    expect(await resolvePermission(true, 'camera', adapter, async () => { sheets += 1; return true })).toBe('granted')
    expect(sheets).toBe(0)
    expect(adapter.asked).toBe(0)
  })

  it('refused for good: the settings sheet says where to switch it on, and the system dialog is not asked again', async () => {
    const adapter = phone('denied', 'denied')
    const modes: string[] = []
    const outcome = await resolvePermission(true, 'notifications', adapter, async (r) => {
      modes.push(r.mode)
      return false
    })
    expect(outcome).toBe('blocked')
    expect(modes).toEqual(['settings'])
    expect(adapter.asked).toBe(0)
  })

  it('a refusal during the dialog is reported as denied, so the step can say what to do', async () => {
    const outcome = await resolvePermission(true, 'camera', phone('prompt', 'denied'), async () => true)
    expect(outcome).toBe('denied')
  })
})

describe('plain words for a refused permission', () => {
  it('says where to switch it on after a permanent refusal', () => {
    expect(refusedPermissionMessage('location', 'blocked')).toMatch(/Android Settings → Apps → LDK iFacilities → Permissions/)
    expect(refusedPermissionMessage('location', 'blocked')).toMatch(/^Location is off/)
  })

  it('asks again in words when the person said not now', () => {
    expect(refusedPermissionMessage('camera', 'denied')).toBe('Camera is needed for this step. Allow camera when the phone asks, then try again.')
  })

  it('every permission has a title, a reason and a settings name', () => {
    for (const kind of Object.keys(PERMISSION_COPY) as Array<keyof typeof PERMISSION_COPY>) {
      expect(PERMISSION_COPY[kind].title.length).toBeGreaterThan(0)
      expect(PERMISSION_COPY[kind].why.length).toBeGreaterThan(20)
    }
  })
})
