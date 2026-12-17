/**
 * Credentis Guard — proprietary card + device MFA levels.
 *
 * Biometrics stay on the phone (unlock Android Keystore). The server trusts a device-bound
 * login key and/or a live holder-bound staff/identity card — never a biometric template.
 */

export type GuardLevel = 'G1' | 'G2' | 'G3'

export const GUARD_LEVELS: GuardLevel[] = ['G1', 'G2', 'G3']

export const GUARD_LEVEL_RANK: Record<GuardLevel, number> = { G1: 1, G2: 2, G3: 3 }

export const GUARD_LEVEL_LABEL: Record<GuardLevel, string> = {
  G1: 'Baseline (PIN)',
  G2: 'Device Guard',
  G3: 'Card Guard',
}

export type GuardFactor = 'pin' | 'device' | 'card' | 'otp'

export interface OrgGuardPolicy {
  orgTenantId: string
  /** Minimum assurance for members of this organisation. */
  minLevel: GuardLevel
  /** SMS/email OTP only for explicit lost-phone recovery when true. */
  allowOtpRecovery: boolean
  /** Temporary-PIN / device wipe needs two owners or admins. */
  dualAdminRecovery: boolean
  updatedAt: string
}

export interface GuardAssurance {
  level: GuardLevel
  factors: GuardFactor[]
  /** Opaque device key id hash when a device factor was used (never the raw key). */
  deviceKeyHash?: string
}

export function parseGuardLevel(value: unknown, fallback: GuardLevel = 'G1'): GuardLevel {
  const text = String(value || '').trim().toUpperCase()
  return GUARD_LEVELS.includes(text as GuardLevel) ? (text as GuardLevel) : fallback
}

export function maxGuardLevel(levels: GuardLevel[]): GuardLevel {
  let best: GuardLevel = 'G1'
  for (const level of levels) {
    if (GUARD_LEVEL_RANK[level] > GUARD_LEVEL_RANK[best]) best = level
  }
  return best
}

export function guardMeets(have: GuardLevel, need: GuardLevel): boolean {
  return GUARD_LEVEL_RANK[have] >= GUARD_LEVEL_RANK[need]
}

/** Factors required to complete a Guard challenge at this level (PIN already proven). */
export function factorsForLevel(level: GuardLevel): { requireDevice: boolean; requireCard: boolean } {
  if (level === 'G3') return { requireDevice: true, requireCard: true }
  if (level === 'G2') return { requireDevice: true, requireCard: false }
  return { requireDevice: false, requireCard: false }
}

export function defaultOrgGuardPolicy(orgTenantId: string): OrgGuardPolicy {
  return {
    orgTenantId,
    minLevel: 'G1',
    allowOtpRecovery: true,
    dualAdminRecovery: false,
    updatedAt: new Date(0).toISOString(),
  }
}
