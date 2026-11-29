import type { Request as ExRequest } from 'express'

import type { OrgModule } from '../config/orgModules'

import { StatusException } from '../errors'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { getTenantById } from '../persistence/TenantRepository'
import { orgEntitlementService } from '../services/OrgEntitlementService'

/** The same people who may issue payslips (`OrgWorkflowActorService` issue_payslip), plus owners and admins. */
export const PEOPLE_ROLES = new Set(['owner', 'admin', 'payroll', 'hr_manager', 'finance_manager', 'accountant'])

/** People who keep the books: owners, admins and the finance team. */
export const BOOKS_ROLES = new Set(['owner', 'admin', 'finance_manager', 'accountant'])

interface OrgAccessRule {
  roles: Set<string>
  /** Said when the signed-in role is not in `roles`. */
  roleMessage: string
  /** Plan module that must be switched on, if any. */
  module?: OrgModule
}

/**
 * The organisation the caller is signed into, checked against a role list and, when given, a plan
 * module. The tenant always comes from the session, never from the request body.
 */
export function orgTenantFor(request: ExRequest, rule: OrgAccessRule): string {
  const user = (request as any).user
  const tenantId = String(user?.tenantId || '')
  if (!tenantId) throw new StatusException('Unauthorized', 401)
  if (getTenantById(tenantId)?.tenantType !== 'ORG') {
    throw new StatusException('Switch into your organisation first.', 403)
  }
  if (!rule.roles.has(String(user?.orgRole || ''))) throw new StatusException(rule.roleMessage, 403)
  if (rule.module && !orgEntitlementService.hasModule(tenantId, rule.module)) {
    throw new StatusException(
      'Your organisation has not switched on People & payroll. Ask the owner to turn it on under Organization setup.',
      403,
    )
  }
  return tenantId
}

export function peopleTenant(request: ExRequest): string {
  return orgTenantFor(request, {
    roles: PEOPLE_ROLES,
    roleMessage: 'Only an owner, admin, HR or finance manager can do this.',
    module: 'people_payroll',
  })
}

/** Organisation-wide choices, such as which outside system keeps a job: owners and admins only. */
export function ownerTenant(request: ExRequest): string {
  return orgTenantFor(request, {
    roles: new Set(['owner', 'admin']),
    roleMessage: 'Only an owner or admin can change this.',
  })
}

export function booksTenant(request: ExRequest): string {
  return orgTenantFor(request, {
    roles: BOOKS_ROLES,
    roleMessage: 'Only an owner, admin, finance manager or accountant can open the books.',
  })
}

/**
 * Any signed-in member of the organisation (their own leave balance, clock-in, documents to sign).
 * From the personal app, `orgTenantId` names the organisation and the membership is checked.
 */
export function memberTenant(request: ExRequest, orgTenantId?: string): { tenantId: string; userId: string; role: string } {
  const user = (request as any).user
  const sessionTenant = String(user?.tenantId || '')
  const userId = String(user?.id || user?.userId || '')
  if (!sessionTenant || !userId) throw new StatusException('Unauthorized', 401)
  if (orgTenantId && orgTenantId !== sessionTenant) {
    const membership = DatabaseManager.getDatabase()
      .prepare(`SELECT role FROM org_memberships WHERE org_tenant_id = ? AND user_id = ? AND status = 'active' LIMIT 1`)
      .get(orgTenantId, userId) as { role?: string } | undefined
    if (!membership) throw new StatusException('You are not on this organisation’s team.', 403)
    return { tenantId: orgTenantId, userId, role: String(membership.role || '') }
  }
  if (getTenantById(sessionTenant)?.tenantType !== 'ORG') {
    throw new StatusException('Switch into your organisation first.', 403)
  }
  return { tenantId: sessionTenant, userId, role: String(user?.orgRole || '') }
}
