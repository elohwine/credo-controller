/**
 * An organisation's live Xero or SenseHR link. Zoho Books stays on `org_books_connections`.
 * Tokens and API keys are stored here and are never returned. Bringing records in uses the same
 * importers as a file: the live call is turned into an adapter of the same shape first.
 */
import { randomBytes } from 'crypto'
import type Database from 'better-sqlite3'

import type { AccountsImportKind, HrImportKind } from '../../config/accountsImport'
import { StatusException } from '../../errors'
import {
  fetchSenseAbsences,
  fetchSensePeople,
  senseEndpoint,
  senseHrLiveAdapter,
} from '../../integrations/connected/senseHrApi'
import type { AccountsAdapter, PeopleAdapter } from '../../integrations/connected/types'
import {
  fetchXeroDocuments,
  xeroAuthorizeUrl,
  xeroConnections,
  xeroExchangeCode,
  xeroLiveAdapter,
  xeroRefresh,
} from '../../integrations/connected/xeroApi'
import { DatabaseManager } from '../../persistence/DatabaseManager'

import { accountsImportService } from '../AccountsImportService'
import { hrImportService } from '../HrImportService'

import { connectedSendingRules } from './ConnectedSendingRules'

type Provider = 'xero' | 'sensehr'

interface ConnectionRow {
  org_tenant_id: string
  provider: string
  external_org_id?: string | null
  external_org_name?: string | null
  refresh_token?: string | null
  access_token?: string | null
  access_expires_at?: string | null
  api_key?: string | null
  employees_url?: string | null
  absences_url?: string | null
  status: string
}

export interface XeroConnectionStatus {
  provider: 'xero'
  configured: boolean
  status: string | null
  organisationName: string | null
  /** Approved for sending invoices and bills. False on a link made before sending existed: connect again. */
  canSend: boolean
}

export interface SenseHrConnectionStatus {
  provider: 'sensehr'
  status: string | null
  employees: boolean
  absences: boolean
}

const portalHome = () =>
  String(process.env.PORTAL_URL || process.env.PORTAL_UI_URL || process.env.CREDENTIS_PORTAL_URL || 'http://localhost:5000').replace(/\/$/, '')
/** Xero sends the browser back to Books, where Connect was pressed. */
const xeroReturn = (query: string) => `${portalHome()}/integrations?${query}`

export class ExternalConnectionService {
  public constructor(private readonly database?: Database.Database) {}

  private db(): Database.Database {
    return this.database || DatabaseManager.getDatabase()
  }

  public xeroConfigured(): boolean {
    return Boolean(process.env.XERO_CLIENT_ID?.trim() && process.env.XERO_CLIENT_SECRET?.trim() && process.env.XERO_REDIRECT_URI?.trim())
  }

  public xeroStatus(orgTenantId: string): XeroConnectionStatus {
    const row = this.row(orgTenantId, 'xero')
    return {
      provider: 'xero',
      configured: this.xeroConfigured(),
      status: row?.status || null,
      organisationName: row?.status === 'connected' ? row.external_org_name || null : null,
      canSend: row?.status === 'connected' && connectedSendingRules.canSend(orgTenantId, 'xero'),
    }
  }

  public senseStatus(orgTenantId: string): SenseHrConnectionStatus {
    const row = this.row(orgTenantId, 'sensehr')
    const connected = row?.status === 'connected'
    return {
      provider: 'sensehr',
      status: row?.status || null,
      employees: Boolean(connected && row?.employees_url),
      absences: Boolean(connected && row?.absences_url),
    }
  }

  public startXero(orgTenantId: string): { url: string } {
    const clientId = process.env.XERO_CLIENT_ID?.trim()
    const redirectUri = process.env.XERO_REDIRECT_URI?.trim()
    if (!clientId || !process.env.XERO_CLIENT_SECRET?.trim() || !redirectUri) {
      throw new StatusException('Xero is not configured on this server.', 503)
    }
    const state = randomBytes(16).toString('hex')
    const expires = new Date(Date.now() + 10 * 60_000).toISOString()
    this.db().prepare(`INSERT INTO org_external_oauth_states (state, org_tenant_id, provider, expires_at) VALUES (?, ?, 'xero', ?)`).run(state, orgTenantId, expires)
    return { url: xeroAuthorizeUrl(clientId, redirectUri, state) }
  }

  /** Xero redirects the browser here. Returns the website address to send the person back to. */
  public async finishXero(input: { state?: string; code?: string; error?: string }): Promise<string> {
    const back = (reason: string) => xeroReturn(`xero=error&reason=${encodeURIComponent(reason)}`)
    if (input.error) return back(input.error === 'access_denied' ? 'Xero access was not granted.' : input.error)
    const state = String(input.state || '')
    const pending = this.db().prepare(`SELECT org_tenant_id, expires_at FROM org_external_oauth_states WHERE state = ? AND provider = 'xero'`).get(state) as
      | { org_tenant_id: string; expires_at: string }
      | undefined
    this.db().prepare(`DELETE FROM org_external_oauth_states WHERE state = ?`).run(state)
    if (!pending || pending.expires_at < new Date().toISOString()) return back('The Xero sign-in session expired. Try again.')
    if (!input.code) return back('Xero did not return an authorisation code.')
    try {
      const token = await xeroExchangeCode(
        process.env.XERO_CLIENT_ID || '',
        process.env.XERO_CLIENT_SECRET || '',
        process.env.XERO_REDIRECT_URI || '',
        input.code,
      )
      const organisations = await xeroConnections(token.accessToken)
      const chosen = organisations[0]
      this.saveXero(pending.org_tenant_id, token, chosen)
      if (!chosen) return xeroReturn('xero=pending')
      return xeroReturn('xero=connected')
    } catch (error) {
      return back(error instanceof Error ? error.message : 'Xero connection failed.')
    }
  }

  public async connectSenseHr(orgTenantId: string, input: { apiKey?: string; employeesUrl?: string; absencesUrl?: string }): Promise<SenseHrConnectionStatus> {
    const apiKey = String(input.apiKey || '').trim()
    if (apiKey.length < 8 || /[\r\n]/.test(apiKey)) throw new StatusException('Paste the API key SenseHR gave you.', 400)
    let employeesUrl: string
    let absencesUrl: string
    try {
      employeesUrl = senseEndpoint(input.employeesUrl)
      absencesUrl = senseEndpoint(input.absencesUrl)
    } catch (error) {
      throw new StatusException(error instanceof Error ? error.message : 'Check the SenseHR endpoint address.', 400)
    }
    await fetchSensePeople(employeesUrl, apiKey)
    const now = new Date().toISOString()
    this.db().prepare(
      `INSERT INTO org_external_connections (
        org_tenant_id, provider, api_key, employees_url, absences_url, status, updated_at
      ) VALUES (?, 'sensehr', ?, ?, ?, 'connected', ?)
      ON CONFLICT(org_tenant_id, provider) DO UPDATE SET
        api_key = excluded.api_key,
        employees_url = excluded.employees_url,
        absences_url = excluded.absences_url,
        status = 'connected',
        updated_at = excluded.updated_at`,
    ).run(orgTenantId, apiKey, employeesUrl, absencesUrl, now)
    return this.senseStatus(orgTenantId)
  }

  public disconnect(orgTenantId: string, provider: Provider): { disconnected: true } {
    this.db().prepare(`DELETE FROM org_external_connections WHERE org_tenant_id = ? AND provider = ?`).run(orgTenantId, provider)
    if (provider === 'xero') connectedSendingRules.clearLinkState(orgTenantId, 'xero')
    return { disconnected: true }
  }

  public async xeroAdapter(orgTenantId: string, direction: 'sales' | 'purchases'): Promise<AccountsAdapter> {
    const access = await this.xeroAccess(orgTenantId)
    const records = await fetchXeroDocuments(access.token, access.tenantId, direction)
    return xeroLiveAdapter(records)
  }

  public async senseAdapter(orgTenantId: string, kind: HrImportKind): Promise<PeopleAdapter> {
    const row = this.senseRow(orgTenantId)
    const people = await fetchSensePeople(String(row.employees_url), String(row.api_key))
    const absences = kind === 'sensehr_absence' ? await fetchSenseAbsences(String(row.absences_url), String(row.api_key), people) : []
    return senseHrLiveAdapter(people, absences)
  }

  public async importXero(orgTenantId: string, kind: AccountsImportKind, userId?: string, preview = false) {
    const adapter = await this.xeroAdapter(orgTenantId, kind === 'xero_invoices' ? 'sales' : 'purchases')
    return preview ? accountsImportService.preview(orgTenantId, kind, adapter) : accountsImportService.commit(orgTenantId, kind, adapter, undefined, userId)
  }

  public async importSenseHr(orgTenantId: string, kind: HrImportKind, userId?: string, preview = false) {
    const adapter = await this.senseAdapter(orgTenantId, kind)
    return preview ? hrImportService.preview(orgTenantId, kind, adapter) : hrImportService.commit(orgTenantId, kind, adapter, userId)
  }

  private saveXero(
    orgTenantId: string,
    token: { accessToken: string; refreshToken: string; expiresIn: number; scope?: string },
    organisation?: { id: string; name: string },
  ) {
    const now = new Date()
    const expires = new Date(now.getTime() + Math.max(60, token.expiresIn - 60) * 1000).toISOString()
    this.db().prepare(
      `INSERT INTO org_external_connections (
        org_tenant_id, provider, external_org_id, external_org_name, refresh_token, access_token, access_expires_at, status, updated_at
      ) VALUES (?, 'xero', ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(org_tenant_id, provider) DO UPDATE SET
        external_org_id = COALESCE(excluded.external_org_id, org_external_connections.external_org_id),
        external_org_name = COALESCE(excluded.external_org_name, org_external_connections.external_org_name),
        refresh_token = COALESCE(NULLIF(excluded.refresh_token, ''), org_external_connections.refresh_token),
        access_token = excluded.access_token,
        access_expires_at = excluded.access_expires_at,
        status = excluded.status,
        updated_at = excluded.updated_at`,
    ).run(
      orgTenantId,
      organisation?.id || null,
      organisation?.name || null,
      token.refreshToken || null,
      token.accessToken,
      expires,
      organisation ? 'connected' : 'pending',
      now.toISOString(),
    )
    if (token.scope) connectedSendingRules.saveLinkState(orgTenantId, 'xero', { scopes: token.scope })
  }

  /** A fresh access token and the Xero organisation id, for reading or sending. */
  public xeroAccessFor(orgTenantId: string): Promise<{ token: string; tenantId: string }> {
    return this.xeroAccess(orgTenantId)
  }

  /** The organisation here that connected this Xero organisation. */
  public orgForXeroTenant(xeroTenantId: string): string | undefined {
    const row = this.db()
      .prepare(`SELECT org_tenant_id FROM org_external_connections WHERE provider = 'xero' AND status = 'connected' AND external_org_id = ? LIMIT 1`)
      .get(xeroTenantId) as { org_tenant_id: string } | undefined
    return row?.org_tenant_id
  }

  private async xeroAccess(orgTenantId: string): Promise<{ token: string; tenantId: string }> {
    const row = this.row(orgTenantId, 'xero')
    if (!row || row.status !== 'connected' || !row.external_org_id) {
      throw new StatusException('Connect Xero first.', 409)
    }
    if (row.access_token && row.access_expires_at && row.access_expires_at > new Date().toISOString()) {
      return { token: row.access_token, tenantId: row.external_org_id }
    }
    if (!row.refresh_token) throw new StatusException('The Xero connection has expired. Connect again.', 409)
    if (!this.xeroConfigured()) throw new StatusException('Xero is not configured on this server.', 503)
    try {
      const refreshed = await xeroRefresh(process.env.XERO_CLIENT_ID || '', process.env.XERO_CLIENT_SECRET || '', row.refresh_token)
      this.saveXero(orgTenantId, refreshed, { id: row.external_org_id, name: row.external_org_name || 'Xero' })
      return { token: refreshed.accessToken, tenantId: row.external_org_id }
    } catch {
      throw new StatusException('The Xero connection has expired. Connect again.', 409)
    }
  }

  private senseRow(orgTenantId: string): ConnectionRow {
    const row = this.row(orgTenantId, 'sensehr')
    if (!row || row.status !== 'connected' || !row.api_key || !row.employees_url || !row.absences_url) {
      throw new StatusException('Connect SenseHR first.', 409)
    }
    return row
  }

  private row(orgTenantId: string, provider: Provider): ConnectionRow | undefined {
    return this.db().prepare(`SELECT * FROM org_external_connections WHERE org_tenant_id = ? AND provider = ?`).get(orgTenantId, provider) as ConnectionRow | undefined
  }
}

export const externalConnectionService = new ExternalConnectionService()
