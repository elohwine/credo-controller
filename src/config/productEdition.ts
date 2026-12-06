/**
 * This branch is LDK iFacilities: LDK's white-label jobs platform, set up for its client SGK.
 * It is not the multi-organisation platform (that lives on its own branch).
 * Offered: field jobs, the team (staff cards and people), and the modules a job uses
 * (materials, supplier bills, the client's payment).
 * School fees, the shop and public discovery stay in the code and are not offered.
 */

/** The platform name people see. SGK is the client organisation on it, not the product. */
export const PRODUCT_NAME = 'LDK iFacilities'
export const PRODUCT_EDITION = 'sgk' as const
/** SGK is a UK company: its books, bills and pay run in pounds unless the organisation picks another currency. */
export const EDITION_DEFAULT_CURRENCY = 'GBP'

const KINDS = ['field'] as const
const MODULES = ['field_jobs', 'purchases', 'payables', 'collections', 'people_payroll'] as const

export function editionAllowsKind(kind: string): boolean {
  return (KINDS as readonly string[]).includes(kind)
}

export function editionAllowsModule(module: string): boolean {
  return (MODULES as readonly string[]).includes(module)
}

export function editionKinds<T extends string>(kinds: readonly T[]): T[] {
  return kinds.filter((kind) => editionAllowsKind(kind))
}

export function editionModules<T extends string>(modules: readonly T[]): T[] {
  return modules.filter((module) => editionAllowsModule(module))
}

/** Always on in this edition: the jobs, and the team who do them (staff, leave, payroll). */
export const EDITION_ALWAYS_ON_MODULES = ['field_jobs', 'people_payroll'] as const

export function editionAlwaysOn(module: string): boolean {
  return (EDITION_ALWAYS_ON_MODULES as readonly string[]).includes(module)
}

export function withEditionModules<T extends string>(modules: readonly T[]): T[] {
  return Array.from(new Set([...modules, ...(EDITION_ALWAYS_ON_MODULES as readonly string[] as readonly T[])]))
}

/**
 * The setup this edition runs with. The organisation is set up with it when it is created, so
 * nobody answers the setup questions and the onboarding screens are not shown.
 * The multi-organisation platform has no preset (`null`) and keeps the questions.
 */
export type EditionPresetSetup = { kinds: readonly string[]; modules: readonly string[] }

export const EDITION_PRESET_SETUP: EditionPresetSetup | null = {
  kinds: KINDS,
  modules: MODULES,
}

let presetSetup: EditionPresetSetup | null = EDITION_PRESET_SETUP

export function editionPresetSetup(): EditionPresetSetup | null {
  return presetSetup
}

export function editionHasPresetSetup(): boolean {
  return presetSetup !== null
}

/** Tests of the platform's setup questions switch the preset off, then restore `EDITION_PRESET_SETUP`. */
export function setEditionPresetSetup(value: EditionPresetSetup | null): void {
  presetSetup = value
}

/**
 * Here everyone is on the team: the staff card an invited member accepts is what they sign in
 * with on the phone, and they are not sent a second, platform identity card. On the
 * multi-organisation platform (`false`) a person may use the wallet outside any organisation,
 * so every invited member also gets the identity card and signs in with it.
 */
export const EDITION_STAFF_CARD_SIGNS_IN = true

let staffCardSignsIn = EDITION_STAFF_CARD_SIGNS_IN

export function editionStaffCardSignsIn(): boolean {
  return staffCardSignsIn
}

/** Tests of either edition switch it, then restore `EDITION_STAFF_CARD_SIGNS_IN`. */
export function setEditionStaffCardSignsIn(value: boolean): void {
  staffCardSignsIn = value
}

/**
 * Customer invoices stay in the accounts software (Xero at SGK). The office records which provider made the
 * invoice, its number and its PDF on the job.
 * This platform does not raise that bill. The multi-organisation platform (`false`) still sends its own.
 */
export const EDITION_INVOICES_KEPT_OUTSIDE = true

let invoicesKeptOutside = EDITION_INVOICES_KEPT_OUTSIDE

export function editionInvoicesKeptOutside(): boolean {
  return invoicesKeptOutside
}

/** Tests of a platform that sends its own bill switch this off, then restore `EDITION_INVOICES_KEPT_OUTSIDE`. */
export function setEditionInvoicesKeptOutside(value: boolean): void {
  invoicesKeptOutside = value
}

/**
 * Outside software SGK keeps a job in: Xero for the books, SenseHR for staff. Zoho Books stays on
 * the multi-organisation platform (`null` there means every provider).
 */
export const EDITION_CONNECTED_PROVIDERS: readonly string[] | null = ['native', 'xero', 'sensehr']

export function editionAllowsProvider(provider: string): boolean {
  return EDITION_CONNECTED_PROVIDERS === null || EDITION_CONNECTED_PROVIDERS.includes(provider)
}

/**
 * Sign-in partners, records sent from the organisation's own software and Zoho fiscal receipts
 * ("Connected systems"). SGK has none, so Integrations is the one page for outside systems; the
 * multi-organisation platform (`true`) keeps Connected systems beside it.
 */
export const EDITION_HAS_PARTNER_SYSTEMS = false

export function editionHasPartnerSystems(): boolean {
  return EDITION_HAS_PARTNER_SYSTEMS
}

/**
 * The day this edition starts assigning jobs. Mail that arrived earlier is still a job, but a
 * "waiting" or "not assigned" age is not counted from before this day.
 */
export const EDITION_JOBS_FROM = '2026-12-01'

/** When a wait is counted from. Before the start day, the job's own time. From that day on, not earlier than it. */
export function countedFrom(receivedMs: number, now = Date.now()): number {
  const start = Date.parse(`${EDITION_JOBS_FROM}T00:00:00Z`)
  if (!Number.isFinite(receivedMs)) return receivedMs
  if (!Number.isFinite(start) || now < start) return receivedMs
  return Math.max(receivedMs, start)
}
