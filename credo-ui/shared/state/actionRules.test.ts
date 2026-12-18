import { describe, expect, it } from '@jest/globals'

import { busyGate, countsForProgress } from './actionRules'

describe('countsForProgress', () => {
  it('moves the header bar for reads only', () => {
    expect(countsForProgress({ method: 'get' })).toBe(true)
    expect(countsForProgress({ method: 'GET' })).toBe(true)
    expect(countsForProgress({})).toBe(true)
    expect(countsForProgress({ method: 'post' })).toBe(false)
    expect(countsForProgress({ method: 'put' })).toBe(false)
    expect(countsForProgress({ method: 'get', silentProgress: true })).toBe(false)
  })
})

describe('busyGate', () => {
  it('runs one action at a time and reports which one', async () => {
    const seen: Array<string | null> = []
    const gate = busyGate<'save' | 'send'>((key) => seen.push(key))
    let release: () => void = () => undefined
    const first = gate.run('save', () => new Promise<string>((resolve) => (release = () => resolve('saved'))))
    expect(gate.current).toBe('save')
    await expect(gate.run('send', async () => 'sent')).resolves.toBeUndefined()
    release()
    await expect(first).resolves.toBe('saved')
    expect(gate.current).toBeNull()
    expect(seen).toEqual(['save', null])
  })

  it('clears the busy key when the action fails', async () => {
    const gate = busyGate<'save'>(() => undefined)
    await expect(gate.run('save', async () => Promise.reject(new Error('no')))).rejects.toThrow('no')
    expect(gate.current).toBeNull()
    await expect(gate.run('save', async () => 'again')).resolves.toBe('again')
  })
})
