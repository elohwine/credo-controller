/**
 * Who keeps what, and which outside records became which records here.
 *
 *  - Each job (customer invoices, staff records, holiday...) has one holder per organisation: this
 *    platform, or another system the organisation already pays for. A job the organisation never
 *    set is kept here, unless a live link (Zoho Books) or a file brought in says otherwise.
 *  - Every outside record keeps its own id, what it became here, its last sync time and its last
 *    error (`external_record_links`). Adapters and importers call `link` / `failed`; nothing else
 *    writes there.
 *  - Each file or sync is one `connected_sync_runs` row.
 */
import { randomUUID } from 'crypto'

import {
  CONNECTED_CAPABILITY_INFO,
  CONNECTED_PROVIDER_LABELS,
  CONNECTION_KIND_LABELS,
  connectedCapabilityInfo,
  type CapabilityRoute,
  type ConnectedCapability,
  type ConnectedProvider,
  type ConnectionKind,
} from '../../config/connectedCapabilities'
import { StatusException } from '../../errors'
import { DatabaseManager } from '../../persistence/DatabaseManager'
import { workEventService } from '../WorkEventService'

export interface ExternalRecordRef {
  orgTenantId: string
  provider: ConnectedProvider
  capability: ConnectedCapability
  externalType: string
  externalId: string
}

export interface ExternalRecordLink extends ExternalRecordRef {
  id: string
  localType?: string
  localId?: string
  syncStatus: 'linked' | 'failed'
  lastError?: string
  errorCount: number
  metadata: Record<string, unknown>
  firstSeenAt: string
  lastSyncedAt: string
}

type LinkRow = {
  id: string
  org_tenant_id: string
  provider: ConnectedProvider
  capability: ConnectedCapability
  external_type: string
  external_id: string
  local_type: string | null
  local_id: string | null
  sync_status: 'linked' | 'failed'
  last_error: string | null
  error_count: number
  metadata: string | null
  first_seen_at: string
  last_synced_at: string
}

function toLink(row: LinkRow): ExternalRecordLink {
  let metadata: Record<string, unknown> = {}
  try {
    metadata = JSON.parse(row.metadata || '{}') || {}
  } catch {
    metadata = {}
  }
  return {
    id: row.id,
    orgTenantId: row.org_tenant_id,
    provider: row.provider,
    capability: row.capability,
    externalType: row.external_type,
    externalId: row.external_id,
    localType: row.local_type || undefined,
    localId: row.local_id || undefined,
    syncStatus: row.sync_status,
    lastError: row.last_error || undefined,
    errorCount: row.error_count,
    metadata,
    firstSeenAt: row.first_seen_at,
    lastSyncedAt: row.last_synced_at,
  }
}

export class ConnectedCapabilityService {
  private db() {
    return DatabaseManager.getDatabase()
  }

  private zohoConnected(orgTenantId: string): boolean {
    try {
      const row = this.db()
        .prepare(`SELECT status, external_org_id FROM org_books_connections WHERE org_tenant_id = ? AND provider = 'zoho' LIMIT 1`)
        .get(orgTenantId) as { status?: string; external_org_id?: string } | undefined
      return row?.status === 'connected' && Boolean(row.external_org_id)
    } catch {
      return false
    }
  }

  private saved(orgTenantId: string): Map<ConnectedCapability, { provider: ConnectedProvider; how: ConnectionKind }> {
    const rows = this.db()
      .prepare(`SELECT capability, provider, how FROM org_capability_providers WHERE org_tenant_id = ?`)
      .all(orgTenantId) as Array<{ capability: ConnectedCapability; provider: ConnectedProvider; how: ConnectionKind }>
    return new Map(rows.map((row) => [row.capability, { provider: row.provider, how: row.how }]))
  }

  /** The holder of one job: saved choice, then a live link, then here. */
  public holder(orgTenantId: string, capability: ConnectedCapability): { provider: ConnectedProvider; how: ConnectionKind } {
    const saved = this.saved(orgTenantId).get(capability)
    if (saved && connectedCapabilityInfo(capability).providers.includes(saved.provider)) return saved
    if (
      capability === 'customer_invoicing' &&
      connectedCapabilityInfo(capability).providers.includes('zoho_books') &&
      this.zohoConnected(orgTenantId)
    ) {
      return { provider: 'zoho_books', how: 'api' }
    }
    return { provider: 'native', how: 'here' }
  }

  public routes(orgTenantId: string, area?: 'money' | 'people'): CapabilityRoute[] {
    const counts = this.db()
      .prepare(
        `SELECT capability, provider,
                SUM(CASE WHEN sync_status = 'linked' THEN 1 ELSE 0 END) AS linked,
                SUM(CASE WHEN sync_status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM external_record_links WHERE org_tenant_id = ? GROUP BY capability, provider`,
      )
      .all(orgTenantId) as Array<{ capability: string; provider: string; linked: number; failed: number }>
    const last = this.db()
      .prepare(
        `SELECT capability, provider, MAX(finished_at) AS at FROM connected_sync_runs
          WHERE org_tenant_id = ? AND kind NOT LIKE 'send_%' AND kind NOT IN ('read_back', 'reconcile') GROUP BY capability, provider`,
      )
      .all(orgTenantId) as Array<{ capability: string; provider: string; at: string }>
    const sending = this.sendCounts(orgTenantId)
    const work = this.workCounts(orgTenantId)
    return CONNECTED_CAPABILITY_INFO.filter((info) => !area || info.area === area).map((info) => {
      const { provider, how } = this.holder(orgTenantId, info.capability)
      const count = counts.find((row) => row.capability === info.capability && row.provider === provider)
      const sent = sending.find((row) => row.capability === info.capability && row.provider === provider)
      const here = work.get(info.capability)
      return {
        capability: info.capability,
        label: info.label,
        area: info.area,
        provider,
        providerLabel: CONNECTED_PROVIDER_LABELS[provider],
        how,
        howLabel: CONNECTION_KIND_LABELS[how],
        linked: Number(count?.linked || 0),
        failed: Number(count?.failed || 0),
        lastBroughtIn: last.find((row) => row.capability === info.capability && row.provider === provider)?.at,
        choices: info.providers.map((entry) => ({ provider: entry, label: CONNECTED_PROVIDER_LABELS[entry] })),
        note: provider === 'native' ? info.hereNote : undefined,
        ...(sent ? { sent: Number(sent.sent || 0), waiting: Number(sent.waiting || 0), sendFailed: Number(sent.failed || 0) } : {}),
        ...(here?.startedHere ? { startedHere: here.startedHere } : {}),
        ...(here?.broughtIn ? { broughtIn: here.broughtIn } : {}),
      }
    })
  }

  /**
   * How much of each job was started here, and how much was brought in from another system.
   * Started here is money posted in this platform, so it is there when nothing is connected.
   * Empty when the event record is not on this database yet.
   */
  private workCounts(orgTenantId: string): Map<string, { startedHere: number; broughtIn: number }> {
    const totals = new Map<string, { startedHere: number; broughtIn: number }>()
    const add = (capability: string, field: 'startedHere' | 'broughtIn', count: number) => {
      if (!capability || !(count > 0)) return
      const current = totals.get(capability) || { startedHere: 0, broughtIn: 0 }
      current[field] += count
      totals.set(capability, current)
    }
    try {
      const started = this.db()
        .prepare(
          `SELECT CASE
                    WHEN o.direction = 'receivable' THEN 'customer_invoicing'
                    WHEN o.source_type = 'payroll_run' THEN 'payroll'
                    WHEN o.source_type = 'ap_invoice' THEN 'supplier_bills'
                    ELSE NULL
                  END AS capability,
                  COUNT(*) AS n
             FROM work_events e
             JOIN financial_obligations o ON o.id = e.case_id AND o.tenant_id = e.org_tenant_id
            WHERE e.org_tenant_id = ? AND e.activity = 'money.posted' AND e.case_kind = 'obligation' AND e.source = 'credo'
            GROUP BY 1`,
        )
        .all(orgTenantId) as Array<{ capability: string | null; n: number }>
      for (const row of started) if (row.capability) add(row.capability, 'startedHere', Number(row.n || 0))
      const brought = this.db()
        .prepare(
          `SELECT case_id AS capability,
                  SUM(CASE WHEN CAST(detail AS INTEGER) > 0 THEN CAST(detail AS INTEGER) ELSE 0 END) AS n
             FROM work_events
            WHERE org_tenant_id = ? AND activity = 'books.brought_in'
            GROUP BY case_id`,
        )
        .all(orgTenantId) as Array<{ capability: string; n: number }>
      for (const row of brought) add(row.capability, 'broughtIn', Number(row.n || 0))
    } catch {
      return totals
    }
    return totals
  }

  /** Records sent from here to the holder, per job. Empty before sending was ever turned on. */
  private sendCounts(orgTenantId: string): Array<{ capability: string; provider: string; sent: number; waiting: number; failed: number }> {
    try {
      return this.db()
        .prepare(
          `SELECT capability, provider,
                  SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
                  SUM(CASE WHEN status = 'waiting' THEN 1 ELSE 0 END) AS waiting,
                  SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
             FROM connected_send_items WHERE org_tenant_id = ? GROUP BY capability, provider`,
        )
        .all(orgTenantId) as Array<{ capability: string; provider: string; sent: number; waiting: number; failed: number }>
    } catch {
      return []
    }
  }

  private xeroConnected(orgTenantId: string): boolean {
    try {
      const row = this.db()
        .prepare(`SELECT status, external_org_id FROM org_external_connections WHERE org_tenant_id = ? AND provider = 'xero' LIMIT 1`)
        .get(orgTenantId) as { status?: string; external_org_id?: string } | undefined
      return row?.status === 'connected' && Boolean(row.external_org_id)
    } catch {
      return false
    }
  }

  /** An owner or admin moves one job to another holder. Live links are only made by connecting. */
  public setHolder(orgTenantId: string, capability: ConnectedCapability, provider: ConnectedProvider, userId?: string): CapabilityRoute {
    const info = connectedCapabilityInfo(capability)
    if (!info.providers.includes(provider)) {
      throw new StatusException(`${CONNECTED_PROVIDER_LABELS[provider]} cannot hold ${info.label.toLowerCase()}.`, 400)
    }
    const live = (provider === 'zoho_books' && this.zohoConnected(orgTenantId)) || (provider === 'xero' && this.xeroConnected(orgTenantId))
    const how: ConnectionKind = provider === 'native' ? 'here' : live ? 'api' : 'file'
    this.save(orgTenantId, capability, provider, how, userId)
    return this.routes(orgTenantId, info.area).find((route) => route.capability === capability)!
  }

  private save(orgTenantId: string, capability: ConnectedCapability, provider: ConnectedProvider, how: ConnectionKind, userId?: string) {
    this.db()
      .prepare(
        `INSERT INTO org_capability_providers (org_tenant_id, capability, provider, how, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(org_tenant_id, capability) DO UPDATE SET provider = excluded.provider, how = excluded.how,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(orgTenantId, capability, provider, how, userId || null, new Date().toISOString())
  }

  /**
   * A file from another system was brought in. The first one tells us who holds that job; a choice
   * an owner already made is left alone.
   */
  public recordRun(input: {
    orgTenantId: string
    provider: ConnectedProvider
    capability: ConnectedCapability
    how: ConnectionKind
    kind: string
    added: number
    alreadyThere: number
    problems: number
    userId?: string
    /** False for sends and read-backs: they follow the holder, they do not name it. */
    nameHolder?: boolean
  }): void {
    const db = this.db()
    const id = randomUUID()
    db.prepare(
      `INSERT INTO connected_sync_runs (id, org_tenant_id, provider, capability, how, kind, added, already_there, problems, run_by, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.orgTenantId,
      input.provider,
      input.capability,
      input.how,
      input.kind,
      input.added,
      input.alreadyThere,
      input.problems,
      input.userId || null,
      new Date().toISOString(),
    )
    // Sends and read-backs write their own events. A file brought in is one row, even when
    // the organisation has no live connection. The detail starts with how many records came in.
    if (!input.kind.startsWith('send_') && input.kind !== 'read_back' && input.kind !== 'reconcile') {
      const source = input.provider === 'xero' || input.provider === 'sensehr' || input.provider === 'zoho_books' ? input.provider : 'credo'
      workEventService.record({
        orgTenantId: input.orgTenantId,
        caseId: input.capability,
        caseKind: 'capability',
        activity: 'books.brought_in',
        actorId: input.userId,
        source,
        outsideId: id,
        detail: `${Number(input.added) || 0} brought in`,
      })
    }
    if (input.nameHolder !== false && !this.saved(input.orgTenantId).has(input.capability)) {
      this.save(input.orgTenantId, input.capability, input.provider, input.how, input.userId)
    }
  }

  public find(ref: ExternalRecordRef): ExternalRecordLink | undefined {
    const row = this.db()
      .prepare(`SELECT * FROM external_record_links WHERE org_tenant_id = ? AND provider = ? AND external_type = ? AND external_id = ?`)
      .get(ref.orgTenantId, ref.provider, ref.externalType, ref.externalId) as LinkRow | undefined
    return row ? toLink(row) : undefined
  }

  /** The outside records behind one record here (a bill, a person). */
  public linksFor(orgTenantId: string, localType: string, localId: string): ExternalRecordLink[] {
    return (
      this.db()
        .prepare(`SELECT * FROM external_record_links WHERE org_tenant_id = ? AND local_type = ? AND local_id = ? ORDER BY last_synced_at DESC`)
        .all(orgTenantId, localType, localId) as LinkRow[]
    ).map(toLink)
  }

  /** The outside record became (or still is) this record here. */
  public link(ref: ExternalRecordRef, local: { type: string; id: string }, metadata: Record<string, unknown> = {}): ExternalRecordLink {
    const now = new Date().toISOString()
    this.db()
      .prepare(
        `INSERT INTO external_record_links (id, org_tenant_id, provider, capability, external_type, external_id, local_type, local_id,
           sync_status, last_error, error_count, metadata, first_seen_at, last_synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'linked', NULL, 0, ?, ?, ?)
         ON CONFLICT(org_tenant_id, provider, external_type, external_id) DO UPDATE SET
           local_type = excluded.local_type, local_id = excluded.local_id, capability = excluded.capability,
           sync_status = 'linked', last_error = NULL, metadata = excluded.metadata, last_synced_at = excluded.last_synced_at`,
      )
      .run(randomUUID(), ref.orgTenantId, ref.provider, ref.capability, ref.externalType, ref.externalId, local.type, local.id, JSON.stringify(metadata), now, now)
    return this.find(ref)!
  }

  /** The outside record could not be brought in; an earlier link, if any, is kept. */
  public failed(ref: ExternalRecordRef, error: string): void {
    const now = new Date().toISOString()
    this.db()
      .prepare(
        `INSERT INTO external_record_links (id, org_tenant_id, provider, capability, external_type, external_id,
           sync_status, last_error, error_count, metadata, first_seen_at, last_synced_at)
         VALUES (?, ?, ?, ?, ?, ?, 'failed', ?, 1, '{}', ?, ?)
         ON CONFLICT(org_tenant_id, provider, external_type, external_id) DO UPDATE SET
           sync_status = CASE WHEN external_record_links.local_id IS NULL THEN 'failed' ELSE external_record_links.sync_status END,
           last_error = excluded.last_error, error_count = external_record_links.error_count + 1, last_synced_at = excluded.last_synced_at`,
      )
      .run(randomUUID(), ref.orgTenantId, ref.provider, ref.capability, ref.externalType, ref.externalId, error.slice(0, 500), now, now)
  }
}

export const connectedCapabilityService = new ConnectedCapabilityService()
