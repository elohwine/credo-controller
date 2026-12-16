import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { OfferReviewCard } from '@/components/feedback/OfferReviewCard';
import dayjs from 'dayjs';
import { fieldJobCopy } from '@/lib/fieldJobCopy';
import { PRICE_CURRENCIES, acceptPriceBody, acceptPriceNeed } from '../../shared/acceptPrice';
import { isPlatformRequestDecided, isPlatformRequestWaiting, platformRequestDecidedAt, type PlatformInboxRequest } from '../../shared/requestInbox';
import { SHOW_REQUEST_MENUS } from '../../shared/requestCatalog';
import {
  Stack, Title, Text, Box, Divider, Button, Center, ThemeIcon, Paper,
  Loader, Alert, Group, Badge, ActionIcon, Tabs, Textarea, Modal, SegmentedControl, NumberInput, TextInput, Select,
  useMantineColorScheme, useMantineTheme,
} from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys, STALE_TIME } from '@/lib/queries/keys';
import { useSessionStore } from '@/lib/state/session';
import { useActivityStore } from '@/lib/state/activity';
import { useUiStore } from '@/lib/state/ui';
import { taskProgress } from '../../shared/state/taskStore';
import { ListSkeleton } from '@/components/feedback/ListSkeleton';
import { IconInbox, IconRefresh, IconCheck, IconX, IconAlertCircle, IconReceipt, IconTrash, IconShieldCheck, IconId, IconPlayerPlay, IconActivity, IconChevronRight, IconChevronDown, IconFileText } from '@tabler/icons-react';
import { useRouter } from 'next/router';
import AppShellMobile from '@/components/layout/AppShellMobile';
import InboxItem, { InboxItemData, isExpiredItem } from '@/components/inbox/InboxItem';
import BottomSheet from '@/components/shared/BottomSheet';
import StatusBadge from '@/components/shared/StatusBadge';
import EmptyState from '@/components/shared/EmptyState';
import ErrorAlert from '@/components/shared/ErrorAlert';
import ReceiptProofField, { receiptProofPayload, type ReceiptProof } from '@/components/shared/ReceiptProofField';
import api, { safeArray } from '@/lib/api';
import { appHref } from '@/lib/appPath';
import { formatCredentialType } from '@/lib/format';
import { jobClientWait } from '../../shared/fieldJobOutcomes';
import { jobClientInvoiceOf } from '../../../src/config/jobClientInvoice';
import { OrgSwitchDialog } from '../../shared/operations/OrgSwitchDialog';
import { JobStepSummary } from '../../shared/operations/JobStepSummary';
import type { OrgSwitchDetail, OrgSwitchPurpose } from '../../shared/operations/orgSwitchCopy';
import { SAFETY_HOLD_COPY, feptStages, fieldStepExplanation, getInboxDisplayDescription, getInboxDisplayTitle, getInboxPrimaryActionLabel, offerReplacement, stepRequiredLabel, toFeptStageLabel } from '@/lib/uxCopy';
import { seesJobOffice } from '../../../src/config/stageAttachment';
import { applyOrgContext, beginTaskContext, endTaskContext, getTaskContext, getTaskPass, getActiveOrgId, getWalletToken, getActiveOrgLabel, getOrgRoleClaim, isEmployeeOrgRole, isOrgActionRole, getContextMode, getOrgToken, getPersonalWalletTenantId, getPersonalWalletToken, setPersonalContext } from '@/lib/auth';
import { openOrganizationForTask, taskRefs } from '@/lib/orgTaskAccess';
import { findRunningProofResume, getRunningActions, removeRunningAction, RunningAction, upsertRunningAction } from '@/lib/runningActions';
import { getOfflineStorageAdapter } from '@/lib/offline/storage';
import { getOfflineSyncEngine, OfflineSyncState } from '@/lib/offline/syncEngine';
import { getMobileOfflineFlags } from '@/lib/offline/flags';
import { flushOfflineQueueToServer } from '@/lib/offline/queueSync';
import { getCachedWalletSnapshot } from '@/lib/offline/walletSnapshotSync';
import {
  classifyBusinessCentre,
  defaultInboxTab,
  FOCUSED_INBOX_TAB_LABELS,
  focusedInboxTabFromParam,
  getWorkflowCapabilityFlags,
  isPeopleRequestType,
  resolveCanonicalWorkflowType,
  visibleFocusedInboxTabs,
  type FocusedInboxTabKey,
  type WorkflowTemplateLike,
} from '@/lib/workflowCapabilities';
import { readOrgProfile } from '@/lib/orgProfile';
import { captureOrganizationSwitchContext } from '../../shared/taskContext';
import { UnreadCount } from '../../shared/UnreadCount';
import { requestIdFromStageCard } from '../../shared/requestExperience';
import { currentAccountId, restoreAccount, savedAccountTokens } from '@/lib/savedAccounts';
import { RequestStepSummary } from '@/components/requests/RequestProgress';
import { isRequestFlowRun, requestDecisionBlockText, STAFF_CARD_APPROVE_LABEL } from '../../shared/requestDecision';
import { feedback, tick } from '@/lib/feedback';
import { CARD_TARGET_ATTR, celebrateSaved } from '../../shared/cardMotion';
import { milestone } from '@/components/feedback/Milestone';
import { LottiePlayer } from '@/components/feedback/LottiePlayer';
import { InboxGettingStarted } from '@/components/guides/SectionGuides';
import { dismissHighlight, glowOnce } from '../../shared/GuidedTour';
import { isActionableJobAlertRow, jobAlertHighlight } from '../../shared/tours';
import BrandedDocumentView from '@/components/records/BrandedDocumentView';
import { documentFromClaims } from '@/lib/brandedDocument';
import { requestFamily } from '../../../src/config/requestExperience';
import {
  emptyInboxHint,
  finishedItemLine,
  finishedItemStatus,
  buildInboxFeed,
  buildRunningJobCards,
  inboxAttention,
  inboxWhenLabel,
  INBOX_ATTENTION_FILTERS,
  matchesInboxAttention,
  type InboxAttention,
  type InboxAttentionFilter,
  type RunningJobCard,
  type RunningJobSource,
} from '@/lib/inboxAttention';
import RunningJobsStrip from '../../shared/inbox/RunningJobsStrip';
import { useJobRecordStates } from '../../shared/inbox/useJobRecordStates';
import { operationsApi } from '../../shared/operations/operationsApi';
import { resolveMobileApiBaseUrl } from '@/lib/baseUrl';

const MODULE_BY_FEATURE: Record<string, string> = {
  ECOMMERCE: 'ecommerce',
  INTERNAL_REQUISITIONS: 'requisitions',
  EDUCATION_FEES: 'education',
  CASH_COUNTER: 'cash',
  FIELD_EXECUTION: 'field',
};

const INBOX_META_KEY = 'credoInboxMeta.v1';
const INBOX_ITEM_CACHE_KEY = 'credoInboxItems.v1';
const INBOX_CACHE_TTL_DAYS = 21;
const INBOX_CACHE_MAX_ITEMS = 500;
const INBOX_SYNC_META_KEY = 'inbox';

type CachedInboxEntry = {
  key: string;
  item: InboxItemData;
  lastSeenAt: string;
};

type InboxSyncMeta = {
  lastSyncAt?: string;
  lastAttemptAt?: string;
  lastError?: string;
};

function inboxScopeId(): string {
  if (getContextMode() === 'org') return `org:${getActiveOrgId() || 'none'}`;
  return `personal:${getPersonalWalletTenantId() || 'signed-out'}`;
}

function inboxItemCacheKey(): string {
  return `${INBOX_ITEM_CACHE_KEY}:${inboxScopeId()}`;
}

function inboxMetaKey(): string {
  return `${INBOX_META_KEY}:${inboxScopeId()}`;
}

function inboxSyncMetaKey(): string {
  return `${INBOX_SYNC_META_KEY}:${inboxScopeId()}`;
}

function readInboxSyncMeta(): InboxSyncMeta {
  if (typeof window === 'undefined') return {};
  return getOfflineStorageAdapter().get<InboxSyncMeta>('sync_state', inboxSyncMetaKey()) || {};
}

function writeInboxSyncMeta(meta: InboxSyncMeta): void {
  if (typeof window === 'undefined') return;
  getOfflineStorageAdapter().set('sync_state', inboxSyncMetaKey(), meta);
}

function formatFreshnessLabel(lastSyncAt?: string): string {
  if (!lastSyncAt) return 'Never synced';

  const parsedAt = Date.parse(lastSyncAt);
  if (!Number.isFinite(parsedAt)) return 'Sync time unknown';

  const deltaMs = Date.now() - parsedAt;
  if (deltaMs < 0) return 'Sync time unknown';

  const minutes = Math.floor(deltaMs / (60 * 1000));
  if (minutes < 1) return 'Last synced just now';
  if (minutes < 60) return `Last synced ${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Last synced ${hours}h ago`;

  const days = Math.floor(hours / 24);
  return `Last synced ${days}d ago`;
}

function readInboxItemCache(): CachedInboxEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(inboxItemCacheKey());
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is CachedInboxEntry => Boolean(entry && typeof entry === 'object' && entry.item))
      .map((entry) => ({
        key: String(entry.key || getInboxItemKey(entry.item)),
        item: entry.item,
        lastSeenAt: String(entry.lastSeenAt || entry.item?.createdAt || new Date().toISOString()),
      }));
  } catch {
    return [];
  }
}

function writeInboxItemCache(entries: CachedInboxEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(inboxItemCacheKey(), JSON.stringify(entries.slice(0, INBOX_CACHE_MAX_ITEMS)));
  } catch {
    // Best effort only.
  }
}

function mergeWithInboxCache(
  liveItems: InboxItemData[],
  deleted: Record<string, boolean>,
  authoritative = false,
): InboxItemData[] {
  const now = Date.now();
  const ttlMs = INBOX_CACHE_TTL_DAYS * 24 * 60 * 60 * 1000;
  const cacheEntries = readInboxItemCache();
  const byKey = new Map<string, InboxItemData>();

  for (const item of liveItems) {
    const key = getInboxItemKey(item);
    if (deleted[key]) continue;
    byKey.set(key, item);
  }

  // A successful load is the list. The cache is only for a failed load, so a card the
  // server has closed (a duplicate leave record, an accepted offer) does not come back.
  let resurrected = 0;
  if (!authoritative) {
    for (const entry of cacheEntries) {
      const key = entry.key || getInboxItemKey(entry.item);
      if (!key || deleted[key]) continue;
      const seenMs = Date.parse(entry.lastSeenAt || '') || 0;
      if (seenMs && now - seenMs > ttlMs) continue;
      if (!byKey.has(key)) {
        byKey.set(key, entry.item);
        resurrected += 1;
      }
    }
  }

  const merged = Array.from(byKey.values()).sort((a, b) => {
    const aTime = Date.parse(a.createdAt || '') || 0;
    const bTime = Date.parse(b.createdAt || '') || 0;
    return bTime - aTime;
  });

  const cacheByKey = new Map(cacheEntries.map((entry) => [entry.key, entry]));
  const persistEntries: CachedInboxEntry[] = merged.map((item) => {
    const key = getInboxItemKey(item);
    const existing = cacheByKey.get(key);
    return {
      key,
      item,
      lastSeenAt: existing?.lastSeenAt || new Date().toISOString(),
    };
  });
  writeInboxItemCache(persistEntries);

  return merged;
}

function removeInboxItemFromCacheByKey(key: string): void {
  if (typeof window === 'undefined') return;
  if (!key) return;
  const cacheEntries = readInboxItemCache();
  const filtered = cacheEntries.filter((entry) => entry.key !== key);
  writeInboxItemCache(filtered);
}

function normalizeWorkflowType(value: unknown): string {
  return String(value || '').trim().toLowerCase();
}

const FEPT_STAGES = new Set([
  'DRAFT',
  'REQUEST_CREATED',
  'APPROVAL_PENDING',
  'APPROVED',
  'RELEASE_AUTHORIZED',
  'ASSIGNED',
  'IN_PROGRESS',
  'EVIDENCE_CAPTURED',
  'ACKNOWLEDGED',
  'PAYMENT_TRIGGERED',
  'RECEIPT_ISSUED',
  'RECONCILED',
  'COMPLETED',
  'DISPUTED',
  'CANCELLED',
  'REVOKED',
]);

function normalizeStage(value: unknown): string {
  return String(value ?? '').trim().toUpperCase().replace(/\s+/g, '_');
}

function normalizeRunId(value: unknown): string | null {
  const runId = String(value ?? '').trim();
  if (!runId) return null;

  const lowered = runId.toLowerCase();
  if (lowered === 'undefined' || lowered === 'null' || lowered === 'nan') return null;

  return runId;
}

const UUID_ONLY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the message is about: the work itself, then where, then the offer sentence. A stage name is not enough. */
function jobAboutLine(work: unknown, place: unknown, fallback: unknown): string {
  const job = String(work || '').trim();
  const where = String(place || '').trim();
  const message = String(fallback || '').trim();
  const lead = job || (message && !/^stage\s/i.test(message) ? message : '');
  if (lead && where && !lead.toLowerCase().includes(where.toLowerCase())) return `${lead} · ${where}`;
  if (lead) return lead;
  if (where) return where;
  return message;
}

function getFieldRunActionLabel(stage: string): string {
  const labels: Record<string, string> = {
    ASSIGNED: 'Open job',
    IN_PROGRESS: 'Add photos',
    EVIDENCE_CAPTURED: 'Waiting for the worker to close it',
    ACKNOWLEDGED: 'Waiting for payment',
    PAYMENT_TRIGGERED: 'Worker paid',
    RECEIPT_ISSUED: 'Closing',
    RECONCILED: 'Closed',
    COMPLETED: 'Closed',
    CANCELLED: 'Cancelled',
    REVOKED: 'Revoked',
    DISPUTED: 'Review Dispute',
  };

  return labels[stage] || 'Open';
}

function toReadableActionLabel(value: string): string {
  return String(value || '')
    .trim()
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\b\w/g, (s) => s.toUpperCase());
}

function getRequisitionStageActionUiCopy(stageAction: string): { title: string; description: string; actionLabel: string } {
  const normalized = String(stageAction || '').toLowerCase();
  if (normalized === 'finance_approval') {
    return {
      title: 'Finance Approval Required',
      description: 'Manager approval completed. Finance review is required to proceed.',
      actionLabel: 'Review Approval',
    };
  }

  if (normalized === 'release_funds') {
    return {
      title: 'Release Funds Required',
      description: 'Finance approval completed. Release funds to move to the next stage.',
      actionLabel: 'Release Funds',
    };
  }

  if (normalized === 'acknowledge_execution') {
    return {
      title: 'Confirm delivery',
      description: 'The money was released. Confirm the items arrived to close this purchase.',
      actionLabel: 'Confirm delivery',
    };
  }

  const pretty = toReadableActionLabel(normalized || 'action');
  return {
    title: `${pretty} Required`,
    description: `Next requisition step requires ${pretty.toLowerCase()}.`,
    actionLabel: pretty,
  };
}

function getAssignmentRequestUiCopy(requestTypeRaw: string): { title: string; actionLabel: string } {
  const requestType = String(requestTypeRaw || '').toLowerCase();
  // What staff raise from Home (Request sheet). Same words as requestCatalog.requestKindLabel.
  if (requestType === 'hr.leave') {
    return { title: 'Leave request', actionLabel: 'Decide' };
  }
  if (requestType === 'finance.expense_claim') {
    return { title: 'Expense claim', actionLabel: 'Decide' };
  }
  if (requestType === 'finance.payout_request') {
    return { title: 'Payout reminder', actionLabel: 'Release worker payout' };
  }
  if (requestType === 'platform.general') {
    return { title: 'Request from a member', actionLabel: 'Decide' };
  }
  if (requestType.includes('requis')) {
    return { title: 'Requisition Approval Request', actionLabel: 'Open Requisition' };
  }
  if (requestType.includes('fee') || requestType.includes('school') || requestType.includes('tuition')) {
    return { title: 'Fee Collection', actionLabel: 'Open Fees' };
  }
  if (requestType.includes('payable') || requestType.includes('ap_') || requestType.includes('expense') || requestType.includes('purchase')) {
    return { title: 'Accounts Payable', actionLabel: 'Open AP' };
  }
  if (requestType.includes('receivable') || requestType.includes('ar_') || requestType.includes('invoice') || requestType.includes('quote')) {
    return { title: 'Accounts Receivable', actionLabel: 'Open AR' };
  }
  if (requestType.includes('fept') || requestType.includes('field')) {
    return { title: 'Field Assignment', actionLabel: 'Open Field Job' };
  }
  if (requestType.includes('onboarding') || requestType.includes('employee')) {
    return { title: 'Employee Onboarding', actionLabel: 'Open Onboarding' };
  }
  if (requestType.includes('department') || requestType.includes('dept')) {
    return { title: 'Department Request', actionLabel: 'Open Request' };
  }
  if (requestType.includes('invoice')) {
    return { title: 'Invoice Workflow Request', actionLabel: 'Open Invoice' };
  }
  if (requestType.includes('payment')) {
    return { title: 'Payment Workflow Request', actionLabel: 'Open Payment' };
  }
  return { title: 'Workflow Approval Request', actionLabel: 'Open Request' };
}

function getApWorkflowActionUiCopy(requiredActionRaw: string, isArCollection: boolean): { title: string; actionLabel: string } {
  if (isArCollection) {
    return { title: 'A customer payment needs you', actionLabel: 'Open payment plan' };
  }

  const requiredAction = String(requiredActionRaw || '').toLowerCase();
  if (requiredAction === 'approve_payment') {
    return { title: 'A supplier bill needs your approval', actionLabel: 'Approve payment' };
  }
  if (requiredAction === 'record_payment') {
    return { title: 'Record a supplier payment', actionLabel: 'Record payment' };
  }
  if (requiredAction === 'release_funds') {
    return { title: 'Release money for a supplier bill', actionLabel: 'Release money' };
  }
  if (requiredAction === 'acknowledge_remittance') {
    return { title: 'Confirm a payment arrived', actionLabel: 'Confirm payment' };
  }
  if (requiredAction === 'issue_receipt_vc') {
    return { title: 'Send a receipt', actionLabel: 'Send receipt' };
  }

  const pretty = toReadableActionLabel(requiredAction || 'review');
  return { title: 'A supplier bill step is waiting for you', actionLabel: pretty };
}

function toOperationalWorkflowType(
  value: unknown
): 'ecommerce' | 'education_fees' | 'cash_counter' | 'field_execution' | 'internal_requisitions' | null {
  const workflowType = normalizeWorkflowType(value);
  if (!workflowType) return null;

  const canonical = resolveCanonicalWorkflowType(workflowType);
  if (
    canonical === 'tpl-internal-requisition'
    || canonical === 'tpl-internal-requisitions'
    || canonical === 'tpl-requisition'
    || canonical === 'tpl-requisitions'
    || canonical === 'internal-requisition'
    || canonical === 'internal-requisitions'
  ) return 'internal_requisitions';

  if (canonical === 'tpl-fept-field-execution') return 'field_execution';
  if (canonical === 'tpl-education-fee') return 'education_fees';
  if (canonical === 'tpl-cash-counter') return 'cash_counter';
  if (canonical === 'ar_collection') return 'ecommerce';
  if (canonical === 'tpl-quote-invoice-receipt' || canonical === 'tpl-delivery-escrow') return 'ecommerce';

  return null;
}

type InboxMetaState = {
  read: Record<string, boolean>;
  archived: Record<string, boolean>;
  deleted: Record<string, boolean>;
};

const emptyMetaState: InboxMetaState = {
  read: {},
  archived: {},
  deleted: {},
};

/** The inbox whose read marks are kept on the server: the person's own, or the active organisation's. */
function inboxReadTarget(): { token: string; scope: string } | null {
  const orgMode = getContextMode() === 'org';
  const token = orgMode ? getOrgToken() : getWalletToken();
  if (!token) return null;
  return { token, scope: orgMode ? (getActiveOrgId() || 'personal') : 'personal' };
}

/** Best effort: the read marks still work on this device if the server cannot be reached. */
function postInboxReadState(update: { readKeys?: string[]; unreadKeys?: string[]; lastSeenAt?: string }): void {
  const target = inboxReadTarget();
  if (!target) return;
  api.post(
    '/api/wallet/credentials/inbox-read-state',
    { scope: target.scope, ...update },
    { headers: { Authorization: 'Bearer ' + target.token } },
  ).catch(() => undefined);
}

function getInboxItemKey(item: InboxItemData): string {
  if (item.workflowRequestId) return `wr:${item.workflowRequestId}`;
  if (item.workflowRunId) return `run:${item.workflowRunId}`;
  if (item.offerUri) return `offer:${item.offerUri}`;
  return `${item.itemType || 'item'}:${item.id}`;
}

function extractPaymentCode(offerUri?: string): string | null {
  if (!offerUri) return null;
  try {
    const parsed = new URL(offerUri);
    const parts = parsed.pathname.split('/').filter(Boolean);
    const vIndex = parts.findIndex((part) => part === 'v');
    if (vIndex >= 0 && parts[vIndex + 1]) {
      return decodeURIComponent(parts[vIndex + 1]);
    }
    const payIndex = parts.findIndex((part) => part === 'pay');
    if (payIndex >= 0 && parts[payIndex + 1]) {
      return decodeURIComponent(parts[payIndex + 1]);
    }
  } catch {
    const match = offerUri.match(/\/(?:v|pay)\/([^/?#]+)/i);
    if (match?.[1]) {
      return decodeURIComponent(match[1]);
    }
  }
  return null;
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return undefined;
}

function resolvePaymentNavigationTarget(input: {
  paymentCode?: string;
  paymentUrl?: string;
  offerUri?: string;
}): { paymentCode?: string; paymentUrl?: string } {
  const paymentUrl = firstNonEmptyString(input.paymentUrl, input.offerUri);
  const paymentCode = firstNonEmptyString(
    input.paymentCode,
    extractPaymentCode(paymentUrl),
    extractPaymentCode(input.offerUri)
  );

  return {
    paymentCode,
    paymentUrl,
  };
}

function buildPayRoute(input: { paymentCode: string; invoiceRef?: string; orgTenantId?: string }): string {
  const params = new URLSearchParams();
  if (input.invoiceRef) params.set('invoiceRef', input.invoiceRef);
  if (input.orgTenantId) params.set('orgTenantId', input.orgTenantId);
  const query = params.toString();
  return `/pay/${encodeURIComponent(input.paymentCode)}${query ? `?${query}` : ''}`;
}

function buildArCollectionSettlementRoute(item: InboxItemData): string {
  const transactionId = firstNonEmptyString(item.transactionId, item.workflowRequestId, item.id) || item.id;
  const params = new URLSearchParams();
  params.set('tab', 'ar');
  if (item.paymentLinkId) {
    params.set('linkId', item.paymentLinkId);
  }
  if (item.invoiceRef) {
    params.set('invoiceRef', item.invoiceRef);
  }
  if (item.paymentCode) {
    params.set('paymentCode', item.paymentCode);
  }
  params.set('transactionId', transactionId);
  if (item.actingOrgTenantId) params.set('orgTenantId', item.actingOrgTenantId);
  return `/finance?${params.toString()}`;
}

function mergeInvoiceAndPaymentOffers(offers: InboxItemData[]): InboxItemData[] {
  const merged = [...offers];
  const invoiceIndexByRef = new Map<string, number>();

  for (let i = 0; i < merged.length; i += 1) {
    const current = merged[i];
    if (!current) continue;

    const isInvoiceFlow = current.itemType === 'invoice_offer' || current.itemType === 'payment_link';
    const invoiceRef = current.invoiceRef?.trim();
    if (!isInvoiceFlow || !invoiceRef) continue;

    const existingIndex = invoiceIndexByRef.get(invoiceRef);
    if (existingIndex == null) {
      invoiceIndexByRef.set(invoiceRef, i);
      continue;
    }

    const existing = merged[existingIndex];
    if (!existing) {
      invoiceIndexByRef.set(invoiceRef, i);
      continue;
    }

    const existingIsInvoiceOffer = existing.itemType === 'invoice_offer';
    const currentIsInvoiceOffer = current.itemType === 'invoice_offer';

    if (existingIsInvoiceOffer && !currentIsInvoiceOffer) {
      const resolved = resolvePaymentNavigationTarget({
        paymentCode: existing.paymentCode || current.paymentCode,
        paymentUrl: existing.paymentUrl || current.paymentUrl,
        offerUri: current.offerUri || existing.offerUri,
      });
      merged[existingIndex] = {
        ...existing,
        expiresAt: existing.expiresAt || current.expiresAt,
        paymentUrl: resolved.paymentUrl,
        paymentCode: resolved.paymentCode,
        paymentLinkId: existing.paymentLinkId || current.paymentLinkId,
      };
      merged[i] = { ...current, id: `deduped-${current.id}` };
      continue;
    }

    if (!existingIsInvoiceOffer && currentIsInvoiceOffer) {
      const resolved = resolvePaymentNavigationTarget({
        paymentCode: current.paymentCode || existing.paymentCode,
        paymentUrl: current.paymentUrl || existing.paymentUrl,
        offerUri: existing.offerUri || current.offerUri,
      });
      merged[existingIndex] = {
        ...current,
        expiresAt: current.expiresAt || existing.expiresAt,
        paymentUrl: resolved.paymentUrl,
        paymentCode: resolved.paymentCode,
        paymentLinkId: current.paymentLinkId || existing.paymentLinkId,
      };
      merged[i] = { ...current, id: `deduped-${current.id}` };
      continue;
    }

    merged[i] = { ...current, id: `deduped-${current.id}` };
  }

  return merged;
}

function isRequisitionApproval(item: InboxItemData): boolean {
  if (item.itemType !== 'workflow') return false;
  // Organisation requests (e.g. "Buy materials" as procurement.requisition) are decided through
  // /api/platform/requests, not the legacy requisition approval screen.
  if (item.platformRequestId) return false;
  if (String(item.module || '').toLowerCase() !== 'approvals') return false;
  const requestType = String(item.workflowRequestType || '').toLowerCase();
  return requestType === 'requisition' || requestType.includes('requis') || Boolean(item.requisitionId);
}

/**
 * A card for a step a workflow is waiting at. It names the run and the step, and is confirmed
 * with a staff card, so it is not approved or declined through the request screens.
 */
function isWorkflowStepCard(item: InboxItemData): boolean {
  if (item.itemType !== 'workflow' || item.platformRequestId) return false;
  if (String(item.module || '').toLowerCase() !== 'approvals') return false;
  return Boolean(item.workflowRunId && item.stageAction);
}

function isApWorkflowApproval(item: InboxItemData): boolean {
  if (item.itemType !== 'workflow') return false;
  if (String(item.module || '').toLowerCase() !== 'approvals') return false;
  return String(item.workflowRequestType || '').toLowerCase() === 'ap_workflow' || Boolean(item.transactionId);
}

function isArCollectionAssignment(item: InboxItemData): boolean {
  if (item.itemType === 'ar_collection') return true;
  if (String(item.workflowRequestType || '').toLowerCase() === 'ar_collection') return true;
  return String(item.requiredAction || '').toLowerCase() === 'present_payment_proof';
}

const AR_COLLECTION_STAGE_WORDS: Record<string, string> = {
  issued: 'Bill sent',
  proof_requested: 'Waiting for the customer to confirm',
  proof_presented: 'Customer confirmed',
  settled: 'Paid',
};

function deriveArCollectionFlowStage(item: InboxItemData): 'issued' | 'proof_requested' | 'proof_presented' | 'settled' {
  const trustState = String(item.trustStatus || '').toLowerCase();
  const workflowState = String(item.status || '').toLowerCase();
  if (trustState === 'settled' || workflowState === 'completed') return 'settled';
  if (item.proofResponseId || trustState === 'proof_presented') return 'proof_presented';
  if (item.proofRequestId || String(item.requiredAction || '').toLowerCase() === 'present_payment_proof') return 'proof_requested';
  return 'issued';
}

type RunningActionDraft = Parameters<typeof upsertRunningAction>[0]

function toRunningActionFromItem(item: InboxItemData): RunningActionDraft | null {
  if (item.itemType === 'ar_collection') {
    const transactionId = firstNonEmptyString(item.transactionId, item.workflowRequestId, item.id);
    if (!transactionId) return null;
    const params = new URLSearchParams();
    params.set('tab', 'ar');
    params.set('itemId', item.id);
    params.set('transactionId', transactionId);
    if (item.actingOrgTenantId) params.set('orgTenantId', item.actingOrgTenantId);
    if (item.proofRequestId) params.set('proofRequestId', item.proofRequestId);
    return {
      id: `ar-collection:${transactionId}`,
      type: 'workflow',
      title: item.title || getInboxDisplayTitle(item) || 'AR collection assignment',
      description: item.description || getInboxDisplayDescription(item),
      route: `/finance?${params.toString()}`,
      refId: transactionId,
      orgTenantId: item.actingOrgTenantId || item.ownerOrgTenantId,
      status: 'active',
    };
  }

  if (item.itemType === 'payment_link') {
    const { paymentCode: code } = resolvePaymentNavigationTarget({
      paymentCode: item.paymentCode,
      paymentUrl: item.paymentUrl,
      offerUri: item.offerUri,
    })
    const paymentToken = firstNonEmptyString(code, item.paymentLinkId)
    if (!paymentToken) return null
    const route = buildPayRoute({
      paymentCode: paymentToken,
      invoiceRef: item.invoiceRef,
      orgTenantId: item.ownerOrgTenantId,
    })
    return {
      id: `payment:${paymentToken}`,
      type: 'payment',
      title: item.title || getInboxDisplayTitle(item) || `Payment ${paymentToken}`,
      description: item.description || getInboxDisplayDescription(item),
      route,
      refId: paymentToken,
      orgTenantId: item.ownerOrgTenantId,
      status: 'active',
    }
  }

  if (item.module === 'field' && item.workflowRunId) {
    return {
      id: `field:${item.workflowRunId}`,
      type: 'field_run',
      title: item.title || getInboxDisplayTitle(item) || 'Field run in progress',
      description: item.description || getInboxDisplayDescription(item),
      route: `/finance?tab=field&runId=${encodeURIComponent(item.workflowRunId)}${item.ownerOrgTenantId ? `&orgTenantId=${encodeURIComponent(item.ownerOrgTenantId)}` : ''}`,
      refId: item.workflowRunId,
      orgTenantId: item.ownerOrgTenantId,
      status: 'active',
    }
  }

  if (isRequisitionApproval(item) && (item.workflowRequestId || item.requisitionId)) {
    const requisitionPart = item.requisitionId ? `&requisitionId=${encodeURIComponent(item.requisitionId)}` : ''
    const orgPart = item.actingOrgTenantId ? `&orgTenantId=${encodeURIComponent(item.actingOrgTenantId)}` : ''
    const ref = item.workflowRequestId || item.requisitionId || item.id
    return {
      id: `requisition:${ref}`,
      type: 'requisition',
      title: item.title || getInboxDisplayTitle(item) || 'Requisition approval',
      description: item.description || getInboxDisplayDescription(item),
      route: `/finance?tab=requisitions${item.workflowRequestId ? `&requestId=${encodeURIComponent(item.workflowRequestId)}` : ''}${requisitionPart}${orgPart}`,
      refId: ref,
      orgTenantId: item.actingOrgTenantId || item.ownerOrgTenantId,
      status: 'active',
    }
  }

  if (isApWorkflowApproval(item)) {
    const transactionId = item.transactionId || item.workflowRequestId || item.id;
    const orgPart = item.actingOrgTenantId ? `&orgTenantId=${encodeURIComponent(item.actingOrgTenantId)}` : '';
    return {
      id: `ap:${transactionId}`,
      type: 'workflow',
      title: item.title || getInboxDisplayTitle(item) || 'AP workflow action',
      description: item.description || getInboxDisplayDescription(item),
      route: `/finance?tab=ap&transactionId=${encodeURIComponent(transactionId)}${orgPart}`,
      refId: transactionId,
      orgTenantId: item.actingOrgTenantId || item.ownerOrgTenantId,
      status: 'active',
    }
  }

  if (item.module === 'present' && item.offerUri) {
    return {
      id: `proof:${item.id}`,
      type: 'proof',
      title: item.title || getInboxDisplayTitle(item) || 'Proof request',
      description: item.description || getInboxDisplayDescription(item),
      route: `/present?request_uri=${encodeURIComponent(item.offerUri)}`,
      refId: item.offerUri,
      orgTenantId: item.ownerOrgTenantId,
      status: 'active',
    }
  }

  return null
}

// ── Workflow grouping (NNG progressive disclosure + Carbon: user-initiated) ──

interface InboxGroup {
  key: string
  primaryItem: InboxItemData
  secondaryItems: InboxItemData[]
  orgLabel?: string
  orgLogoUrl?: string
}

type GroupedInboxEntry = { type: 'group'; data: InboxGroup } | { type: 'standalone'; data: InboxItemData }

function getWorkflowGroupKey(item: InboxItemData): string | null {
  if (item.workflowRunId) return `run:${item.workflowRunId}`
  // paymentLinkId groups the full commerce chain: Quote → Invoice → Receipt
  const trailId = firstNonEmptyString(item.paymentLinkId, item.invoiceRef)
  if (trailId && (item.itemType === 'credential_offer' || item.itemType === 'invoice_offer' || item.itemType === 'payment_link' || item.itemType === 'receipt_offer')) return `trail:${trailId}`
  if (item.workflowRequestId) return `wr:${item.workflowRequestId}`
  return null
}

const ITEM_GROUP_PRIORITY: Record<string, number> = {
  receipt_offer: 0,
  invoice_offer: 1,
  payment_link: 2,
  credential_offer: 3,
  workflow: 4,
}

function groupPrimaryPriority(item: InboxItemData): number {
  const typeRank = ITEM_GROUP_PRIORITY[item.itemType || ''] ?? 5
  const statusRank = item.status === 'pending' ? 0 : 1
  const priorityRank = item.priority === 'high' ? 0 : item.priority === 'medium' ? 1 : 2
  return typeRank * 10 + statusRank * 3 + priorityRank
}

function groupInboxItems(items: InboxItemData[]): GroupedInboxEntry[] {
  const groupMap = new Map<string, InboxItemData[]>()
  const standaloneIds = new Set<string>()

  for (const item of items) {
    const key = getWorkflowGroupKey(item)
    if (!key) { standaloneIds.add(item.id); continue }
    if (!groupMap.has(key)) groupMap.set(key, [])
    groupMap.get(key)!.push(item)
  }

  const entries: GroupedInboxEntry[] = []

  for (const [key, groupItems] of groupMap) {
    if (groupItems.length <= 1) {
      // Only 1 item matched this key — show as standalone
      if (groupItems[0]) standaloneIds.add(groupItems[0].id)
      continue
    }
    // The step shown on top is the newest one still waiting, so a fresh step is what the person sees.
    const sorted = [...groupItems].sort((a, b) => {
      const waitingDiff = (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1)
      if (waitingDiff !== 0) return waitingDiff
      const timeDiff = inboxItemTime(b) - inboxItemTime(a)
      if (timeDiff !== 0) return timeDiff
      return groupPrimaryPriority(a) - groupPrimaryPriority(b)
    })
    const primary = sorted[0]!
    entries.push({
      type: 'group',
      data: {
        key,
        primaryItem: primary,
        secondaryItems: sorted.slice(1),
        orgLabel: primary.ownerDisplayName,
        orgLogoUrl: primary.ownerLogoUrl,
      },
    })
  }

  for (const item of items) {
    if (standaloneIds.has(item.id)) {
      entries.push({ type: 'standalone', data: item })
    }
  }

  // Newest activity first; a group counts as new as its newest step.
  return entries.sort((a, b) => groupedEntryTime(b) - groupedEntryTime(a))
}

/** The latest stamp on a row. A step that moved today sorts as today, not as the day the job started. */
function latestStamp(...values: Array<string | undefined | null>): string {
  let best = ''
  let bestTime = -Infinity
  for (const value of values) {
    const time = Date.parse(value || '')
    if (Number.isFinite(time) && time >= bestTime) {
      bestTime = time
      best = String(value)
    }
  }
  return best
}

function inboxItemTime(item: InboxItemData): number {
  const time = Date.parse(item.createdAt || '')
  return Number.isFinite(time) ? time : 0
}

function groupedEntryItems(entry: GroupedInboxEntry): InboxItemData[] {
  return entry.type === 'standalone' ? [entry.data] : [entry.data.primaryItem, ...entry.data.secondaryItems]
}

function groupedEntryKey(entry: GroupedInboxEntry): string {
  return entry.type === 'standalone' ? entry.data.id : entry.data.key
}

function groupedEntryTime(entry: GroupedInboxEntry): number {
  return Math.max(...groupedEntryItems(entry).map(inboxItemTime))
}

/** Waiting for this person's step: pinned under "Needs your action". */
function itemNeedsAction(item: InboxItemData): boolean {
  return item.status === 'pending' && !isExpiredItem(item) && Boolean(stepRequiredLabel(item))
}

function fmtMoney(amount?: number, currency = 'USD') {
  if (typeof amount !== 'number' || Number.isNaN(amount)) return null
  try { return new Intl.NumberFormat('en', { style: 'currency', currency: currency || 'USD', minimumFractionDigits: 2 }).format(amount) } catch { return `${currency} ${amount.toFixed(2)}` }
}

interface WorkflowGroupRowProps {
  group: InboxGroup
  isExpanded: boolean
  onToggleExpand: () => void
  onItemClick: (item: InboxItemData) => void
  attention?: InboxAttention
  /** Glow target for a new job. Practice cards keep `practice-card`. */
  tour?: string
  /** New, opened or done for one step, using the read marks kept on the server. */
  attentionOf?: (item: InboxItemData) => InboxAttention
  /** Kind of work (Jobs, Receipts, ...), shown on the All list. */
  kindLabel?: string
}

function WorkflowGroupRow({ group, isExpanded, onToggleExpand, onItemClick, attention: attentionProp, attentionOf, kindLabel, tour }: WorkflowGroupRowProps) {
  const { colorScheme } = useMantineColorScheme()
  const theme = useMantineTheme()
  const isDark = colorScheme === 'dark'
  const { primaryItem, secondaryItems, orgLabel } = group
  const secondaryCount = secondaryItems.length
  const totalCount = 1 + secondaryCount
  const amountText = fmtMoney(primaryItem.amount, primaryItem.currency)
  const attention = attentionProp || inboxAttention({ status: primaryItem.status, isRead: primaryItem.isRead === true })
  const attentionWord = attention === 'new' ? 'New' : attention === 'opened' ? 'Opened' : 'Done'
  const stepLine = stepRequiredLabel(primaryItem)
  const stepAttentionOf = (item: InboxItemData) => attentionOf ? attentionOf(item) : inboxAttention({ status: item.status, isRead: item.isRead === true })
  const newSteps = secondaryItems.filter((item) => stepAttentionOf(item) === 'new').length
  const unreadCount = (attention === 'new' ? 1 : 0) + newSteps
  const isNew = unreadCount > 0
  const latestAt = Math.max(...[primaryItem, ...secondaryItems].map(inboxItemTime))

  return (
    <Paper
      radius="md"
      withBorder
      data-tour={tour || (String(primaryItem.title || '').startsWith('Practice') ? 'practice-card' : undefined)}
      style={{
        overflow: 'hidden',
        cursor: 'default',
        opacity: attention === 'done' && !isNew ? 0.8 : 1,
        background: 'light-dark(var(--mantine-color-white), var(--mantine-color-dark-5))',
        borderColor: 'light-dark(var(--mantine-color-gray-3), var(--mantine-color-dark-3))',
      }}
    >
      {/* Primary item header — always visible, click to open detail sheet */}
      <Box px="sm" pt="sm" pb={secondaryCount > 0 ? 'xs' : 'sm'} style={{ cursor: 'pointer' }} onClick={() => onItemClick(primaryItem)}>
        <Group gap={6} mb={4} wrap="wrap">
          {kindLabel && (
            <Text size="xs" c="dimmed">{kindLabel}</Text>
          )}
          <Badge size="xs" variant="light" color="gray">
            {attentionWord}
          </Badge>
          {stepLine && attention !== 'done' && (
            <Text size="xs" c="dimmed">Your step: {stepLine}</Text>
          )}
        </Group>
        <Group justify="space-between" align="flex-start" wrap="nowrap">
          <Box style={{ flex: 1, minWidth: 0 }}>
            {orgLabel && (
              <Text size="xs" c="dimmed" lineClamp={1}>
                Organization: {orgLabel}
              </Text>
            )}
            <Text fw={isNew ? 700 : 500} size="sm" truncate c={attention === 'done' && !isNew ? 'dimmed' : undefined}>{primaryItem.title}</Text>
            <Text size="xs" c={isNew ? undefined : 'dimmed'} fw={isNew ? 600 : undefined} lineClamp={2} mt={2}>{primaryItem.description}</Text>
            {amountText && <Text fw={500} size="sm" mt={4}>{amountText}</Text>}
          </Box>
          <Stack gap={4} align="flex-end" style={{ flexShrink: 0 }}>
            <Text size="xs" c={isNew ? 'credentis' : 'dimmed'} fw={isNew ? 600 : undefined} style={{ whiteSpace: 'nowrap' }}>
              {inboxWhenLabel(latestAt > 0 ? new Date(latestAt).toISOString() : primaryItem.createdAt)}
            </Text>
            {isNew && <UnreadCount count={unreadCount} />}
            <Text size="xs" c="dimmed">{primaryItem.actionLabel || 'Open'}</Text>
            <IconChevronRight size={13} color={theme.colors.gray[5]} />
          </Stack>
        </Group>
      </Box>

      {/* Step expander — only when multiple steps share this workflow */}
      {secondaryCount > 0 && (
        <>
          <Divider />
          <Box
            px="sm"
            py={6}
            style={{ cursor: 'pointer', background: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.02)' }}
            onClick={(e) => { e.stopPropagation(); onToggleExpand() }}
          >
            <Group gap={6} align="center">
              {isExpanded ? <IconChevronDown size={12} color={theme.colors.gray[5]} /> : <IconChevronRight size={12} color={theme.colors.gray[5]} />}
              <Text size="xs" c="dimmed" fw={600}>
                {secondaryCount} other step{secondaryCount > 1 ? 's' : ''} in this workflow
              </Text>
              <Badge size="xs" variant="outline" color="gray">{totalCount} total</Badge>
              {newSteps > 0 && <Badge size="xs" variant="light" color="gray">{newSteps} new</Badge>}
            </Group>
          </Box>
          {isExpanded && (
            <Stack gap={0}>
              {secondaryItems.map((item, idx) => {
                const stepAttention = stepAttentionOf(item)
                const stepWord = stepAttention === 'new' ? 'New' : stepAttention === 'opened' ? 'Opened' : 'Done'
                return (
                <Box key={item.id}>
                  <Divider />
                  <Box
                    px="sm"
                    py="xs"
                    style={{ cursor: 'pointer', opacity: stepAttention === 'done' ? 0.6 : 1 }}
                    onClick={() => onItemClick(item)}
                  >
                    <Group justify="space-between" align="center" wrap="nowrap">
                      <Group gap={6} style={{ flex: 1, minWidth: 0 }}>
                        <Badge size="xs" variant="light" color="gray">
                          {stepWord}
                        </Badge>
                        <Text size="xs" fw={stepAttention === 'new' ? 700 : 500} truncate>{item.title}</Text>
                        {item.amount != null && (
                          <Text size="xs" fw={500}>{fmtMoney(item.amount, item.currency) || ''}</Text>
                        )}
                      </Group>
                      <Group gap={4} style={{ flexShrink: 0 }}>
                        <Text size="xs" c={stepAttention === 'new' ? 'credentis' : 'dimmed'} fw={stepAttention === 'new' ? 600 : undefined}>{inboxWhenLabel(item.createdAt)}</Text>
                        {stepAttention === 'new' && <UnreadCount count={1} />}
                        <IconChevronRight size={11} color={theme.colors.gray[5]} />
                      </Group>
                    </Group>
                  </Box>
                </Box>
                )
              })}
            </Stack>
          )}
        </>
      )}
    </Paper>
  )
}

async function fetchOrganizationBranding(orgTenantId: string): Promise<{ displayName?: string; logoUrl?: string }> {
  try {
    const response = await api.get(`/api/discovery/organizations/${encodeURIComponent(orgTenantId)}`);
    const organization = response.data?.org || response.data || {};
    return {
      displayName: organization.displayName || organization.name || organization.label,
      logoUrl: organization.logoUrl || organization.logo || undefined,
    };
  } catch {
    try {
      const response = await api.get(`/api/organizations/${encodeURIComponent(orgTenantId)}`);
      const organization = Array.isArray(response.data)
        ? response.data.find((entry: any) => (entry.orgTenantId || entry.id) === orgTenantId)
        : response.data;
      return {
        displayName: organization?.displayName || organization?.name || organization?.label,
        logoUrl: organization?.logoUrl || organization?.logo || undefined,
      };
    } catch {
      return {};
    }
  }
}

export default function InboxPage() {
  const router = useRouter();
  const filterParam = String((router.query.filter as string) ?? '').toLowerCase();
  const explicitFilterTab = focusedInboxTabFromParam(filterParam);
  const initialTab: FocusedInboxTabKey = explicitFilterTab ?? 'jobs';

  // The list lives in the shared cache, filed under this account + context: coming back to the
  // inbox (or switching back to this account) shows it at once while it is checked again.
  const queryClient = useQueryClient();
  const scope = useSessionStore((state) => state.scope);
  const inboxKey = useMemo(() => queryKeys.inbox(scope), [scope]);
  const fetchInboxRef = useRef<(expectedScope: string) => Promise<InboxItemData[]>>(async () => []);
  const inboxQuery = useQuery<InboxItemData[]>({
    queryKey: inboxKey,
    queryFn: () => fetchInboxRef.current(scope),
    staleTime: STALE_TIME.inbox,
    meta: { persist: true },
    // Before the saved cache is read back, show this account's last list kept by the inbox itself.
    placeholderData: () => {
      const personal = getContextMode() !== 'org';
      const cached = readInboxItemCache()
        .map((entry) => entry.item)
        .filter((item) => (item.authContext === 'personal' ? personal : !personal));
      return cached.length ? cached : undefined;
    },
  });
  const items = useMemo(() => inboxQuery.data ?? [], [inboxQuery.data]);
  const setItems = useCallback((update: InboxItemData[] | ((prev: InboxItemData[]) => InboxItemData[])) => {
    queryClient.setQueryData<InboxItemData[]>(inboxKey, (prev) =>
      typeof update === 'function' ? update(prev ?? []) : update,
    );
  }, [queryClient, inboxKey]);
  const loading = inboxQuery.isFetching;
  const firstLoad = items.length === 0 && (inboxQuery.isPending || (inboxQuery.isFetching && !inboxQuery.isFetched));
  const [filter, setFilter] = useState<FocusedInboxTabKey>(initialTab);
  const userPickedTabRef = useRef(Boolean(explicitFilterTab));
  useEffect(() => {
    if (router.isReady && explicitFilterTab) {
      userPickedTabRef.current = true;
      setFilter(explicitFilterTab);
    }
  }, [router.isReady, explicitFilterTab]);
  const [attention, setAttention] = useState<InboxAttentionFilter>('all');
  // A link from Home ("Completed") opens the Done view.
  useEffect(() => { if (router.isReady && router.query.attention === 'done') setAttention('done'); }, [router.isReady, router.query.attention]);
  // How long finished items stay under Done. Kept on the server, per person and per inbox.
  const [doneDays, setDoneDays] = useState<number>(7);
  const [doneDaysSaving, setDoneDaysSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Background and pull refreshes show in the header; this button spins only when it was tapped.
  const [manualRefresh, setManualRefresh] = useState(false);
  const [selectedItem, setSelectedItem] = useState<InboxItemData | null>(null);
  const [billDocumentOpen, setBillDocumentOpen] = useState(false);
  useEffect(() => setBillDocumentOpen(false), [selectedItem?.id]);
  const openedNotificationItem = useRef('');
  // A link (WhatsApp, notification) can point at a card in the other inbox: stage cards and
  // bills live in the person's own inbox, organisation requests in the organisation inbox.
  const [otherInboxItem, setOtherInboxItem] = useState<{ itemId: string; target: 'personal' | 'org' } | null>(null);
  useEffect(() => {
    const itemId = typeof router.query.item === 'string' ? router.query.item : '';
    if (!itemId || loading || openedNotificationItem.current === itemId) return;
    const match = items.find((item) => item.id === itemId);
    if (match) {
      openedNotificationItem.current = itemId;
      setOtherInboxItem(null);
      setSelectedItem(match);
      return;
    }
    // Wait for this session's own fetch before deciding the card is gone.
    if (!inboxQuery.isFetchedAfterMount) return;
    let cancelled = false;
    void (async () => {
      const here = currentAccountId();
      for (const account of savedAccountTokens()) {
        if (cancelled || account.id === here) continue;
        try {
          const probe = await api.get<{ mine: boolean; holder: string }>(
            `/api/wallet/credentials/inbox-item/${encodeURIComponent(itemId)}`,
            { headers: { Authorization: `Bearer ${account.token}` } },
          );
          if (!probe.data?.mine) continue;
          if (!restoreAccount(account.id)) continue;
          openedNotificationItem.current = itemId;
          if (probe.data.holder === 'personal') setPersonalContext();
          window.location.replace(appHref('/inbox?item=' + encodeURIComponent(itemId)));
          return;
        } catch {
          // This sign-in could not be checked. Try the next one, then the message below.
        }
      }
      if (cancelled) return;
      openedNotificationItem.current = itemId;
      const inOrg = getContextMode() === 'org';
      if (inOrg) {
        const personalToken = getPersonalWalletToken() || getWalletToken();
        if (personalToken) {
          try {
            const headers = { Authorization: 'Bearer ' + personalToken };
            const [offersRes, receiptsRes] = await Promise.all([
              api.get('/api/wallet/credentials/pending-offers', { headers }).catch(() => null),
              api.get('/api/wallet/credentials/pending-receipts', { headers }).catch(() => null),
            ]);
            const offers = safeArray(offersRes?.data?.offers ?? offersRes?.data);
            const receipts = safeArray(receiptsRes?.data?.pendingReceipts ?? receiptsRes?.data?.receipts ?? receiptsRes?.data);
            const found = offers.some((o: any) => String(o?.id ?? o?.offerId ?? '') === itemId)
              || receipts.some((r: any) => [r?.id, r?.receiptRowId, r?.offerId, r?.linkId].some((v) => v != null && String(v) === itemId));
            if (found) {
              if (!cancelled) setOtherInboxItem({ itemId, target: 'personal' });
              return;
            }
          } catch {
            // Fall through to the plain message.
          }
        }
      } else if (itemId.startsWith('platform-request:') || readInboxItemCache().some((entry) => entry.item?.id === itemId && entry.item?.authContext === 'org')) {
        if (!cancelled) setOtherInboxItem({ itemId, target: 'org' });
        return;
      }
      if (!cancelled) setError('This card is finished or was removed, so there is nothing left to do here. Your records keep anything that was issued.');
    })();
    return () => { cancelled = true; };
  }, [router.query.item, items, loading, inboxQuery.isFetchedAfterMount]);
  const openPersonalInboxItem = useCallback((itemId: string) => {
    setPersonalContext();
    window.location.replace(appHref('/inbox?item=' + encodeURIComponent(itemId)));
  }, []);
  useEffect(() => {
    const requestId = String(router.query.request || '').trim();
    if (!requestId || items.length === 0) return;
    const match = items.find((item) => item.platformRequestId === requestId || item.workflowRequestId === requestId);
    if (match) setSelectedItem(match);
  }, [router.query.request, items]);
  const [actionLoading, setActionLoading] = useState(false);
  const [decisionReason, setDecisionReason] = useState('');
  const [nextStepValues, setNextStepValues] = useState<Record<string, string | number>>({});
  const [receiptProof, setReceiptProof] = useState<ReceiptProof | null>(null);
  const [metaState, setMetaState] = useState<InboxMetaState>(emptyMetaState);
  // When the person last looked at this inbox, as it was when the page opened: the
  // "Before your last visit" line stays put while they read.
  const [lastSeenSnapshot, setLastSeenSnapshot] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(30);
  const [arrivals, setArrivals] = useState(0);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const knownKeysRef = useRef<Set<string> | null>(null);
  const [syncMeta, setSyncMeta] = useState<InboxSyncMeta>({});
  const [syncMetaReady, setSyncMetaReady] = useState(false);
  // Enabled workflow templates of the active organisation: the same source the Money page
  // uses to decide which tabs it shows, so inbox tabs and Money tabs stay in step.
  const [activeTemplates, setActiveTemplates] = useState<WorkflowTemplateLike[]>([]);
  const [syncEngineState, setSyncEngineState] = useState<OfflineSyncState>({ isRunning: false, isSyncing: false });
  const [online, setOnline] = useState<boolean>(true);
  const [onlineReady, setOnlineReady] = useState(false);
  const [switchConsentOpen, setSwitchConsentOpen] = useState(false);
  const [switchConsentTarget, setSwitchConsentTarget] = useState<{ orgTenantId: string; orgName: string; purpose: OrgSwitchPurpose; detail?: OrgSwitchDetail } | null>(null);
  const blockScreen = useUiStore((state) => state.block);
  const unblockScreen = useUiStore((state) => state.unblock);
  const [expandedGroupKey, setExpandedGroupKey] = useState<string | null>(null);
  const switchConsentResolverRef = useRef<((approved: boolean) => void) | null>(null);
  const orgBrandingCacheRef = useRef<Record<string, { displayName?: string; logoUrl?: string }>>({});

  // Domain gating — approve/reject/issue require org action role (matrix §20.5)
  const canOrgAction = isOrgActionRole();
  const orgRoleClaim = getOrgRoleClaim();
  const activeOrgLabel = getActiveOrgLabel();

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem(inboxMetaKey());
      if (!raw) return;
      const parsed = JSON.parse(raw);
      setMetaState({
        read: parsed?.read && typeof parsed.read === 'object' ? parsed.read : {},
        archived: parsed?.archived && typeof parsed.archived === 'object' ? parsed.archived : {},
        deleted: parsed?.deleted && typeof parsed.deleted === 'object' ? parsed.deleted : {},
      });
    } catch {
      setMetaState(emptyMetaState);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    localStorage.setItem(inboxMetaKey(), JSON.stringify(metaState));
  }, [metaState]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    setSyncMeta(readInboxSyncMeta());
    setSyncMetaReady(true);

    const handleStorageRefresh = () => {
      setSyncMeta(readInboxSyncMeta());
    };

    window.addEventListener('focus', handleStorageRefresh);
    window.addEventListener('pageshow', handleStorageRefresh);

    return () => {
      window.removeEventListener('focus', handleStorageRefresh);
      window.removeEventListener('pageshow', handleStorageRefresh);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    setOnline(window.navigator.onLine);
    setOnlineReady(true);

    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const ensureOrgContextForApproval = useCallback(async (orgTenantId?: string, orgNameHint?: string, purpose: OrgSwitchPurpose = 'request', detail?: OrgSwitchDetail, refs: Array<string | null | undefined> = []) => {
    if (!orgTenantId) return true;
    const assertContextUnchanged = captureOrganizationSwitchContext(localStorage);

    const currentMode = getContextMode();
    const currentOrgId = getActiveOrgId();
    const boundRefs = taskRefs(...refs);
    const pass = getTaskPass();
    const passCoversItem = !pass || boundRefs.some((ref) => pass.refs.includes(ref));
    if (currentMode === 'org' && currentOrgId === orgTenantId && passCoversItem) {
      beginTaskContext({ orgId: orgTenantId });
      return true;
    }

    const orgName = orgNameHint || orgTenantId;
    const consentGranted = await new Promise<boolean>((resolve) => {
      switchConsentResolverRef.current = resolve;
      setSwitchConsentTarget({ orgTenantId, orgName, purpose, detail });
      setSwitchConsentOpen(true);
    });

    if (!consentGranted) {
      return false;
    }
    assertContextUnchanged();

    await openOrganizationForTask({ orgId: orgTenantId, orgNameHint, purpose, refs: boundRefs, beforeApply: assertContextUnchanged });
    beginTaskContext({ orgId: orgTenantId });

    return true;
  }, []);

  useEffect(() => {
    const task = getTaskContext();
    if (!selectedItem && !actionLoading && task && !task.target) endTaskContext();
  }, [selectedItem, actionLoading]);

  const resolveSwitchConsent = useCallback((approved: boolean) => {
    const resolver = switchConsentResolverRef.current;
    switchConsentResolverRef.current = null;
    setSwitchConsentOpen(false);
    setSwitchConsentTarget(null);
    if (resolver) resolver(approved);
  }, []);

  const metaReadRef = useRef(metaState.read);
  metaReadRef.current = metaState.read;
  const metaDeletedRef = useRef(metaState.deleted);
  metaDeletedRef.current = metaState.deleted;

  fetchInboxRef.current = async (expectedScope): Promise<InboxItemData[]> => {
    if (useSessionStore.getState().scope !== expectedScope) throw new Error('Inbox context changed.');
    const metaState = { read: metaReadRef.current, deleted: metaDeletedRef.current };
    setError(null);
    const startedAt = new Date().toISOString();
    const initialMeta: InboxSyncMeta = {
      ...readInboxSyncMeta(),
      lastAttemptAt: startedAt,
      lastError: undefined,
    };
    writeInboxSyncMeta(initialMeta);
    setSyncMeta(initialMeta);
    let holderOffersFailed = false;
    let holderReceiptsFailed = false;
    try {
      const contextMode = getContextMode();
      const walletToken = getWalletToken();
      const orgToken = contextMode === 'org' ? getOrgToken() : null;
      const walletHeaders = walletToken ? { Authorization: `Bearer ${walletToken}` } : undefined;
      const orgHeaders = orgToken ? { Authorization: `Bearer ${orgToken}` } : undefined;
      const holderToken = walletToken;
      const activeOrgId = getActiveOrgId();

      // Fetch enabled workflow templates — single source of truth replacing deprecated features
      let enabledTemplates: WorkflowTemplateLike[] = [];
      if (activeOrgId && orgHeaders) {
        try {
          const wfRes = await api.get(`/api/organizations/${activeOrgId}/workflows`, { headers: orgHeaders });
          enabledTemplates = safeArray(wfRes.data?.templates).filter((t: any) => t?.enabled);
        } catch (e) {
          console.warn('Workflow templates fetch failed — inbox gating skipped', e);
        }
      }
      if (useSessionStore.getState().scope !== expectedScope) throw new Error('Inbox context changed.');
      setActiveTemplates(enabledTemplates);
      const enabledWorkflowTypes = enabledTemplates.map((t) => String(t.workflowType ?? '').toLowerCase());

      const operationalWorkflowTypes = Array.from(new Set(
        enabledWorkflowTypes
          .map((workflowType) => toOperationalWorkflowType(workflowType))
          .filter((workflowType): workflowType is Exclude<ReturnType<typeof toOperationalWorkflowType>, null> => Boolean(workflowType))
      ));

      // Auto-sync receipts — only when a personal wallet token is available.
      // Calling with an org token (or no token) causes 401 which clears auth and breaks the session.
      if (walletToken) {
        try {
          const walletTenantId = getPersonalWalletTenantId();
          await api.post('/api/wallet/credentials/sync-receipts', {}, {
            headers: {
              ...walletHeaders,
              'x-context-mode': 'personal',
              ...(walletTenantId ? { 'x-context-tenant-id': walletTenantId } : {}),
            },
            skipAuthRedirect: true as any,
          } as any);
        } catch (e) {
          console.warn('Sync failed or timed out', e);
        }
      }

      let offers: any[] = [];
      let receipts: any[] = [];
      let requisitions: any[] = [];
      let assignedApprovals: any[] = [];
      let personalDoneDays = 7;
      let inboundOrgRequests: any[] = [];
      let platformOrgRequests: PlatformInboxRequest[] = [];
      let decidedPlatformRequests: PlatformInboxRequest[] = [];
      let orgDoneDays = doneDays;
      let exceptions: any[] = [];
      let fieldRuns: any[] = [];

      // A person who also runs the organisation still has two inboxes. The organisation
      // inbox never includes their personal cards, and their personal inbox never includes
      // the organisation's work.
      const personalInbox = contextMode !== 'org';

      if (personalInbox && holderToken) {
        // Note: AbortController signals are NOT supported by CapacitorHttp (which
        // patches fetch/XHR natively on Android). Using signals causes silent failures.
        // Use the axios-level timeout (20s) set in api.ts instead.
        try {
          const resOffers = await api.get('/api/wallet/credentials/pending-offers', {
            headers: { Authorization: `Bearer ${holderToken}` },
          });
          const rows = safeArray(resOffers.data?.offers ?? resOffers.data);
          offers = offers.concat(rows.map((row: any) => ({ ...row, _context: 'personal', _token: holderToken })));
          if (Number(resOffers.data?.doneSinceDays) > 0) {
            personalDoneDays = Number(resOffers.data.doneSinceDays);
            setDoneDays(personalDoneDays);
          }
        } catch (e) {
          console.warn('Offers fetch failed for holder context', e);
          holderOffersFailed = true;
        }

        try {
          const resReceipts = await api.get('/api/wallet/credentials/pending-receipts', {
            headers: { Authorization: `Bearer ${holderToken}` },
          });
          const rows = safeArray(resReceipts.data?.pendingReceipts ?? resReceipts.data?.receipts ?? resReceipts.data);
          receipts = receipts.concat(rows.map((row: any) => ({ ...row, _context: 'personal', _token: holderToken })));
        } catch (e) {
          console.warn('Receipts fetch failed for holder context', e);
          holderReceiptsFailed = true;
        }

        try {
          const assignedRes = await api.get(`/workflow-requests/assigned?status=pending&limit=50&includeDoneSinceDays=${personalDoneDays}`, {
            headers: { Authorization: `Bearer ${holderToken}` },
            // Some deployments may still enforce tenant scope here; avoid
            // triggering global logout on that probe and continue with org inbound.
            skipAuthRedirect: true as any,
          } as any);
          assignedApprovals = safeArray(assignedRes.data).map((row: any) => ({
            ...row,
            _context: 'personal',
            _token: holderToken,
          }));
        } catch (e) {
          console.warn('Assigned approvals fetch failed for holder context', e);
        }

      }

      if (personalInbox && (holderOffersFailed || holderReceiptsFailed) && holderToken) {
        const walletId = getPersonalWalletTenantId();
        const cachedSnapshot = walletId ? getCachedWalletSnapshot(walletId) : null;
        if (cachedSnapshot) {
          if (holderOffersFailed && offers.length === 0) {
            offers = offers.concat(
              safeArray(cachedSnapshot.pendingOffers).map((row: any) => ({ ...row, _context: 'personal', _token: holderToken }))
            );
          }

          if (holderReceiptsFailed && receipts.length === 0) {
            receipts = receipts.concat(
              safeArray(cachedSnapshot.pendingReceipts).map((row: any) => ({ ...row, _context: 'personal', _token: holderToken }))
            );
          }
        }
      }

      if (!personalInbox && activeOrgId && orgHeaders && operationalWorkflowTypes.includes('internal_requisitions')) {
        try {
          const reqRes = await api.get('/api/finance/requisitions', { headers: orgHeaders });
          requisitions = Array.isArray(reqRes.data) ? reqRes.data : [];
        } catch (e) {
          console.warn('Requisitions fetch failed', e);
        }
      }

      // Fetch inbound workflow requests for org approvers (owner/admin/approver seeing requests
      // submitted by holders that need org action, regardless of specific assignee).
      if (!personalInbox && activeOrgId && orgHeaders) {
        try {
          const orgOffers = await api.get('/api/wallet/credentials/pending-offers?holder=organization', { headers: orgHeaders });
          const rows = safeArray(orgOffers.data?.offers ?? orgOffers.data);
          offers = offers.concat(rows.map((row: any) => ({ ...row, _context: 'org', _token: orgHeaders.Authorization?.slice(7) })));
          if (Number(orgOffers.data?.doneSinceDays) > 0) {
            orgDoneDays = Number(orgOffers.data.doneSinceDays);
            setDoneDays(orgDoneDays);
          }
        } catch (e) {
          console.warn('Organisation records fetch failed', e);
        }
        if (['owner', 'admin', 'manager', 'approver'].includes(getOrgRoleClaim() || '')) try {
          const inboundRes = await api.get('/workflow-requests/inbound?status=pending&limit=50', { headers: orgHeaders });
          inboundOrgRequests = safeArray(inboundRes.data).map((row: any) => ({ ...row, _context: 'org', _token: orgHeaders.Authorization?.slice(7) }));
        } catch (e) {
          console.warn('Inbound org workflow requests fetch failed', e);
        }
        const platformRes = await api.get<{ items: PlatformInboxRequest[] }>('/api/platform/requests', {
          headers: orgHeaders, params: { limit: 100 },
        });
        platformOrgRequests = platformRes.data.items.filter(isPlatformRequestWaiting);
        // Decided requests stay under Done for the inbox window, so an approval does not just vanish.
        const doneSince = Date.now() - orgDoneDays * 24 * 60 * 60 * 1000;
        decidedPlatformRequests = platformRes.data.items.filter((row) => isPlatformRequestDecided(row, doneSince));
      }

      if (!personalInbox && activeOrgId && operationalWorkflowTypes.includes('field_execution')) {
        try {
          const runHeaderCandidates = [orgHeaders].filter(Boolean) as Array<Record<string, string>>;
          for (const headers of runHeaderCandidates) {
            try {
              const runRes = await api.get('/workflows/runs?limit=25', { headers });
              const rows = Array.isArray(runRes.data) ? runRes.data : [];
              fieldRuns = rows.filter((run: any) => {
                if (isRequestFlowRun(run)) return false;
                const workflowId = String(run.workflowId || run.workflow_id || '');
                const stage = normalizeStage(run.output?.workflowStage || run.output?.stage || run.status || '');
                return workflowId.includes('field') || workflowId.includes('fept') || FEPT_STAGES.has(stage);
              });
              break;
            } catch {
              // Try next auth context.
            }
          }
        } catch (e) {
          console.warn('Field workflow runs fetch failed', e);
        }
      }

      if (!personalInbox && activeOrgId && orgHeaders && operationalWorkflowTypes.some((workflowType) => ['ecommerce', 'education_fees', 'cash_counter', 'field_execution'].includes(workflowType))) {
        try {
          const exceptionRes = await api.get(`/api/reconciliation/exceptions?tenantId=${activeOrgId}&limit=20`, { headers: orgHeaders });
          exceptions = exceptionRes.data?.exceptions ?? [];
        } catch (e) {
          console.warn('Reconciliation exceptions fetch failed', e);
        }
      }

      const mappedReceipts: InboxItemData[] = receipts.flatMap((r: any): InboxItemData[] => {
        const credentialType = String(r.credentialType || r.credential_type || '').toLowerCase();
        const sourceType = String(r.sourceType || r.source_type || '').toLowerCase();
        const paymentLinkId = String(r.paymentLinkId || r.payment_link_id || r.metadata?.paymentLinkId || r.metadata?.payment_link_id || r.claims?.paymentLinkId || r.sourceId || r.source_id || '').trim() || undefined;
        const invoiceRef = String(r.invoiceRef || r.invoice_id || r.invoiceId || r.metadata?.invoiceRef || r.metadata?.invoiceId || r.claims?.invoiceId || '').trim() || undefined;
        const quoteId = String(r.quoteId || r.metadata?.quoteId || r.claims?.quoteId || '').trim() || undefined;
        const merchantName = String(r.merchantName || r.payment_link_merchant_name || r.metadata?.merchantName || r.claims?.merchantName || '').trim() || undefined;
        const paymentUrl = String(r.paymentUrl || r.metadata?.paymentUrl || r.claims?.paymentUrl || '').trim() || undefined;
        const amount = Number.isFinite(Number(r.amount)) ? Number(r.amount) : undefined;
        const currency = String(r.currency || 'USD').trim() || 'USD';

        let itemType: InboxItemData['itemType'] = 'receipt_offer';
        let module = 'Receipt';
        let flowType: NonNullable<InboxItemData['flowType']> = 'RECEIPT';
        let title = `Receipt: ${r.description || r.paymentId || invoiceRef || 'Payment'}`;
        let description = 'Verify and save your transaction receipt to your wallet';
        let actionLabel = 'Save';
        let priority: InboxItemData['priority'] = 'high';

        if (credentialType.includes('quote')) {
          itemType = 'credential_offer';
          module = 'finance';
          flowType = 'PAYMENT';
          title = `Quote from ${merchantName || 'Merchant'}`;
          description = amount != null
            ? `Review the quote (${currency} ${amount}) before accepting the invoice.`
            : 'Review the quote before continuing the purchase.';
          actionLabel = 'View Quote';
          priority = 'medium';
        } else if (credentialType.includes('invoice')) {
          itemType = 'invoice_offer';
          module = 'finance';
          flowType = 'PAYMENT';
          title = invoiceRef ? `Invoice ${invoiceRef}` : `Invoice from ${merchantName || 'Merchant'}`;
          description = amount != null
            ? `Accept the invoice (${currency} ${amount}) and continue payment.`
            : 'Accept the invoice and continue payment.';
          actionLabel = 'Accept & Pay';
          priority = 'high';
        } else if (credentialType.includes('receipt') || sourceType === 'payment') {
          itemType = 'receipt_offer';
          module = 'Receipt';
          flowType = 'RECEIPT';
          title = `Receipt: ${r.description || r.paymentId || invoiceRef || 'Payment'}`;
          description = 'Verify and save your transaction receipt to your wallet';
          actionLabel = 'Save';
          priority = 'high';
        } else {
          // Not a receipt, invoice or quote: other cards come from pending-offers.
          return [];
        }

        return [{
          id: r.id ?? r.receiptRowId ?? r.offerId ?? r.linkId,
          title,
          description,
          module,
          status: 'pending' as const,
          priority,
          createdAt: r.createdAt ?? r.issuedAt ?? new Date().toISOString(),
          actionLabel,
          offerUri: r.offerUri,
          authContext: r._context,
          authToken: r._token,
          itemType,
          amount,
          currency,
          paymentLinkId,
          invoiceRef,
          quoteId,
          paymentUrl,
          ownerOrgTenantId: activeOrgId || undefined,
          ownerDisplayName: merchantName,
          flowType,
        }];
      });

      const runStageById = new Map<string, string>();
      const runPauseById = new Map<string, string>();
      for (const run of fieldRuns) {
        const runId = normalizeRunId(run.id || run.runId);
        if (!runId) continue;
        const runStage = String(run.output?.workflowStage || '').toUpperCase();
        if (runStage) runStageById.set(runId, runStage);
        runPauseById.set(runId, String(run.output?.pauseReason || ''));
      }

      const runHeaderCandidates = [walletHeaders, orgHeaders].filter(Boolean) as Array<Record<string, string>>;
      if (runHeaderCandidates.length > 0) {
        const workflowRunIds = Array.from(new Set(
          offers
            .map((o: any) => normalizeRunId(
              o.workflowRunId
                || o.claims?.workflowRunId
                || (o.sourceType === 'workflow_stage_action' && UUID_ONLY.test(String(o.sourceId || '')) ? o.sourceId : null),
            ))
            .filter((id: any): id is string => typeof id === 'string' && id.length > 0)
        )) as string[];

        // Jobs already in the loaded list need no request. The rest come back in one request;
        // only a sign-in that refuses it (a pass for one job) falls back to one request per job.
        const unknownRunIds = workflowRunIds.filter((runId) => !runStageById.has(runId));
        for (const headers of runHeaderCandidates) {
          const missing = unknownRunIds.filter((runId) => !runStageById.has(runId));
          if (missing.length === 0) break;
          try {
            const batch = await api.get('/workflows/runs/summaries', { headers, params: { ids: missing.join(',') } });
            for (const run of safeArray(batch.data?.runs)) {
              const runId = normalizeRunId(run?.id);
              if (!runId) continue;
              const stage = String(run?.workflowStage || '').toUpperCase();
              if (stage) runStageById.set(runId, stage);
              runPauseById.set(runId, String(run?.pauseReason || ''));
            }
          } catch {
            // Try the next sign-in, then one request per job.
          }
        }
        const stillUnknown = unknownRunIds.filter((runId) => !runStageById.has(runId));
        if (stillUnknown.length > 0) {
          await Promise.all(stillUnknown.map(async (runId) => {
            for (const headers of runHeaderCandidates) {
              try {
                const runRes = await api.get(`/workflows/runs/${runId}`, { headers, params: { view: 'summary' } });
                const stage = String(runRes.data?.output?.workflowStage || '').toUpperCase();
                if (stage) {
                  runStageById.set(runId, stage);
                }
                runPauseById.set(runId, String(runRes.data?.output?.pauseReason || ''));
                break;
              } catch {
                // Try next auth context.
              }
            }
          }));
        }
      }

      const mapOffer = (o: any): InboxItemData => {
        if (o.sourceType === 'staff_document') {
          const claim = o.claims || {};
          return {
            id: o.id ?? o.offerId,
            title: o.title || 'A document to sign',
            description: o.body || 'Read it, then sign to say you have.',
            module: 'documents',
            flowType: 'REQUEST' as const,
            status: 'pending' as const,
            priority: 'medium' as const,
            createdAt: o.createdAt ?? new Date().toISOString(),
            actionLabel: 'Read and sign',
            sourceType: 'staff_document',
            offerUri: o.offerUri || undefined,
            ownerOrgTenantId: claim.targetOrgTenantId || claim.orgTenantId || undefined,
            ownerDisplayName: claim.orgName || o.issuerName || undefined,
            authContext: 'personal',
            authToken: o._token || holderToken,
          };
        }
        if (o.sourceType === 'requisition_stage_action' || String(o.credentialType || '').toLowerCase() === 'requisitionstageaction') {
          const claim = o.claims || {};
          const stageAction = String(claim.stageAction || '').toLowerCase();
          const stageCopy = getRequisitionStageActionUiCopy(stageAction);
          const workflowRequestId = String(claim.requestId || '').trim() || undefined;
          const rawRequisitionId = String(claim.requisitionId || '').trim();
          const requisitionId = rawRequisitionId || String(o.sourceId || '').split(':')[0] || undefined;
          const targetOrgTenantId = claim.targetOrgTenantId || undefined;

          return {
            id: o.id ?? o.offerId,
            title: stageCopy.title,
            description: stageCopy.description
              || `Next requisition step is assigned to ${claim.assigneeRole || 'your role'}.`,
            module: 'requisitions',
            flowType: 'WORKFLOW' as const,
            status: 'pending' as const,
            priority: 'high' as const,
            createdAt: o.createdAt ?? new Date().toISOString(),
            actionLabel: stageCopy.actionLabel,
            itemType: 'workflow' as const,
            stageAction: stageAction || undefined,
            workflowRequestId,
            workflowRequestType: 'requisition',
            requisitionId,
            actingOrgTenantId: targetOrgTenantId,
            ownerOrgTenantId: targetOrgTenantId,
            ownerDisplayName: claim.targetOrgName || claim.orgName || activeOrgLabel || undefined,
            assignmentRole: claim.assigneeRole,
            authContext: 'personal',
            authToken: o._token || holderToken,
          };
        }

        if (o.sourceType === 'workflow_stage_action' || String(o.credentialType || '').toLowerCase() === 'workflowstageaction') {
          const claim = o.claims || {};
          const requestType = String(claim.requestType || claim.workflowType || 'workflow');
          const requestCopy = getAssignmentRequestUiCopy(requestType);
          const delegated = String(claim.routedVia || '') === 'delegation';
          const targetOrgTenantId = claim.targetOrgTenantId || claim.orgTenantId || undefined;
          const workflowTypeLower = String(claim.workflowType || requestType).toLowerCase();
          const declaredRequestId = requestIdFromStageCard(o.sourceId, claim);
          const isFieldStage = !declaredRequestId &&
            requestFamily(requestType, workflowTypeLower)?.experience.family === 'field_jobs';
          const stageAction = String(claim.stageAction || '').toLowerCase();
          // A step any workflow declared for itself: the card carries the run and the step, and is
          // confirmed with a staff card like a job sign-off.
          const gateRunId = String(claim.pauseReason || '').startsWith('await_stage:')
            ? normalizeRunId(o.workflowRunId || claim.workflowRunId)
            : undefined;
          if (!isFieldStage && gateRunId && stageAction) {
            return {
              id: o.id ?? o.offerId,
              title: o.title || requestCopy.title,
              description: delegated
                ? `Passed to you. ${o.body || requestCopy.title}`
                : (o.body || 'This step is waiting for you.'),
              module: 'approvals',
              flowType: 'WORKFLOW' as const,
              status: 'pending' as const,
              priority: 'high' as const,
              createdAt: o.createdAt ?? new Date().toISOString(),
              actionLabel: 'Confirm with staff card',
              itemType: 'workflow' as const,
              stageAction,
              workflowRunId: gateRunId,
              workflowRequestType: requestType,
              amount: Number.isFinite(Number(claim.amount)) ? Number(claim.amount) : undefined,
              currency: String(claim.currency || 'USD').trim() || 'USD',
              actingOrgTenantId: targetOrgTenantId,
              ownerOrgTenantId: targetOrgTenantId,
              ownerDisplayName: claim.targetOrgName || claim.orgName || activeOrgLabel || undefined,
              assignmentRole: claim.assigneeRole,
              authContext: 'personal',
              authToken: o._token || holderToken,
            };
          }
          const stageRunId = isFieldStage
            ? normalizeRunId(
              o.workflowRunId
              || claim.workflowRunId
              || String(o.sourceId || '').replace(/:(signoff|payout|review|inspection|safety-hold:[^:]+|safety-resume:[^:]+|failed-visit:[^:]+|rebooked:[^:]+)(:delegation:.*)?$/i, ''),
            )
            : undefined;
          if (isFieldStage && stageRunId) {
            // Field stage cards open the assigned job instead of the generic approve/reject form.
            const stage = String(runStageById.get(stageRunId) || claim.workflowStage || 'ASSIGNED').toUpperCase();
            const stagePause = runPauseById.has(stageRunId) ? String(runPauseById.get(stageRunId)) : String(claim.pauseReason || '');
            const stageActionLabel = stepRequiredLabel({ stageAction, workflowStage: stage, pauseReason: stagePause }) || null;
            return {
              id: o.id ?? o.offerId,
              title: o.title || requestCopy.title,
              // The card says what the job is before it is opened: the store, PO, the work, then where and when.
              description: claim.jobAbout
                ? `${delegated ? 'Passed to you. ' : ''}${[claim.jobAbout, claim.jobWhere].filter(Boolean).join(' · ')}`
                : jobAboutLine(
                    claim.description,
                    claim.location,
                    delegated ? `Passed to you. ${o.body || requestCopy.title}` : (o.body || 'This job is assigned to you.'),
                  ),
              module: 'field',
              flowType: 'WORKFLOW' as const,
              status: 'pending' as const,
              priority: 'high' as const,
              createdAt: o.createdAt ?? new Date().toISOString(),
              actionLabel: stageActionLabel || 'Open',
              itemType: 'workflow' as const,
              stageAction: stageAction || undefined,
              workflowRunId: stageRunId,
              holdId: claim.holdId ? String(claim.holdId) : undefined,
              holdFixBy: claim.holdFixBy ? String(claim.holdFixBy) : undefined,
              workflowStage: stage,
              pauseReason: stagePause || undefined,
              workflowRequestType: requestType,
              amount: Number.isFinite(Number(claim.amount)) ? Number(claim.amount) : undefined,
              currency: String(claim.currency || 'USD').trim() || 'USD',
              actingOrgTenantId: targetOrgTenantId,
              ownerOrgTenantId: targetOrgTenantId,
              ownerDisplayName: claim.orgName || activeOrgLabel || undefined,
              assignmentRole: claim.assigneeRole,
              authContext: 'personal',
              authToken: o._token || holderToken,
            };
          }
          // Organization requests (purchases, quotes, general asks) are approved or declined right here.
          const platformRequestId = declaredRequestId || (/^[a-z]+\.[a-z_]+$/i.test(requestType) && !requestType.toLowerCase().startsWith('field.')
            ? String(o.sourceId || '').replace(/:delegation:.*$/, '') || undefined
            : undefined);
          const platformNextStep = platformRequestId && claim.requestStep === 'follow_up'
            ? {
                label: String(claim.nextStepLabel || 'Finish'),
                hint: claim.nextStepHint ? String(claim.nextStepHint) : undefined,
                fields: Array.isArray(claim.nextStepFields) ? claim.nextStepFields : [],
              }
            : undefined;
          const partOfLine = String(claim.partOfLine || '').trim() || undefined;
          const holdLine = String(claim.holdLine || '').trim() || undefined;
          const familyBody = [partOfLine, holdLine].filter(Boolean).join('. ');
          return {
            id: o.id ?? o.offerId,
            title: o.title || requestCopy.title,
            description: familyBody
              || (delegated
                ? `Passed to you. ${o.body || requestCopy.title}`
                : (o.body || 'Waiting for your decision.')),
            partOfLine,
            holdLine,
            holdsParent: Boolean(claim.holdsParent),
            module: 'approvals',
            flowType: 'WORKFLOW' as const,
            status: 'pending' as const,
            priority: 'high' as const,
            createdAt: o.createdAt ?? new Date().toISOString(),
            actionLabel: platformNextStep ? platformNextStep.label : platformRequestId ? 'Review' : requestCopy.actionLabel,
            itemType: 'workflow' as const,
            stageAction: stageAction || undefined,
            workflowRequestType: requestType,
            platformRequestId,
            platformNextStep,
            amount: Number.isFinite(Number(claim.amount)) ? Number(claim.amount) : undefined,
            currency: String(claim.currency || 'USD').trim() || 'USD',
            actingOrgTenantId: targetOrgTenantId,
            ownerOrgTenantId: targetOrgTenantId,
            ownerDisplayName: claim.targetOrgName || claim.orgName || activeOrgLabel || undefined,
            assignmentRole: claim.assigneeRole,
            authContext: 'personal',
            authToken: o._token || holderToken,
          };
        }

        if (o.sourceType === 'workflow_request_assignment' || String(o.credentialType || '').toLowerCase() === 'workflowrequestapproval') {
          const claim = o.claims || {};
          const requestType = String(claim.requestType || 'workflow').toLowerCase();
          const requestCopy = getAssignmentRequestUiCopy(requestType);
          const isRequisition = requestType === 'requisition' || requestType.includes('requis');
          const workflowRequestId = String(claim.requestId || o.offerUri || '').replace(/^workflow-request:\/\//, '');
          const pendingAssignment = assignedApprovals.find((row: any) => row.id === workflowRequestId && String(row.status || 'pending') === 'pending')
            || inboundOrgRequests.find((row: any) => row.id === workflowRequestId);
          if (!pendingAssignment) {
            // Skip stale assignment offers that remain in wallet_pending_offers after the
            // underlying workflow request is no longer pending.
            return null as any;
          }
          const targetOrgTenantId = claim.targetOrgTenantId || undefined;
          const requisitionId = pendingAssignment?.payload?.requisitionId || claim.requisitionId || undefined;

          return {
            id: o.id ?? o.offerId,
            title: requestCopy.title,
            description: claim.assigneeRole
              ? `Assigned as ${claim.assigneeRole}. Switch to org context to review and act.`
              : 'You have an org approval request assigned to you.',
            module: 'approvals',
            flowType: 'WORKFLOW' as const,
            status: 'pending' as const,
            priority: 'high' as const,
            createdAt: o.createdAt ?? new Date().toISOString(),
            actionLabel: requestCopy.actionLabel,
            itemType: 'workflow' as const,
            workflowRequestId,
            workflowRequestType: requestType,
            acceptPrice: acceptPriceNeed(pendingAssignment?.payload || claim) || undefined,
            requisitionId,
            actingOrgTenantId: targetOrgTenantId,
            ownerOrgTenantId: targetOrgTenantId,
            ownerDisplayName: claim.targetOrgName || claim.orgName || claim.merchantName || activeOrgLabel || undefined,
            assignmentRole: claim.assigneeRole,
            authContext: 'personal',
            authToken: o._token || holderToken,
          };
        }

        if (o.sourceType === 'ap_workflow_assignment' || String(o.credentialType || '').toLowerCase() === 'workflowactionassignment') {
          const claim = o.claims || {};
          const transactionId = String(claim.transactionId || o.sourceId || '').trim();
          if (!transactionId) return null as any;
          const proofRequestId = String(claim.proofRequestId || '').trim() || undefined;
          const proofResponseId = String(claim.proofResponseId || '').trim() || undefined;
          const requiredActionRaw = String(claim.requiredAction || '').trim();
          const requiredAction = requiredActionRaw || (proofResponseId ? 'record_payment' : 'present_payment_proof');
          const targetOrgTenantId = claim.targetOrgTenantId || undefined;
          const rawStatus = String(claim.txStatus || claim.status || '').toLowerCase();
          const trustStatus: InboxItemData['trustStatus'] = rawStatus === 'proof_presented'
            ? 'proof_presented'
            : rawStatus === 'paid'
              ? 'settled'
              : rawStatus === 'disputed'
                ? 'disputed'
                : 'pending';
          const isArCollection = requiredAction === 'present_payment_proof' || String(claim.workflowType || '').toLowerCase() === 'ap_trust_workflow';
          const apCopy = getApWorkflowActionUiCopy(requiredAction, isArCollection);
          const amountValue = Number.isFinite(Number(claim.amount)) ? Number(claim.amount) : undefined;
          const currency = String(claim.currency || 'USD').trim() || 'USD';
          const invoiceRef = String(claim.invoiceRef || claim.invoiceId || claim.apInvoiceId || '').trim() || undefined;
          const paymentUrl = firstNonEmptyString(claim.paymentUrl, claim.shortlinkUrl, claim.offerUri);
          const { paymentCode } = resolvePaymentNavigationTarget({
            paymentCode: firstNonEmptyString(claim.paymentCode, claim.shortlinkCode),
            paymentUrl,
            offerUri: o.offerUri,
          });
          const sourcePaymentLinkId = String(claim.sourcePaymentLinkId || claim.source_payment_link_id || '').trim() || undefined;
          const counterpartyName = String(claim.collectorOrgName || claim.counterpartyOrgName || claim.ownerOrgName || '').trim();
          const oweCounterpartyText = counterpartyName ? `You owe ${counterpartyName}` : 'You owe a supplier';

          return {
            id: o.id ?? o.offerId,
            title: apCopy.title,
            description: isArCollection
              ? `${oweCounterpartyText}.${amountValue != null ? ` Amount ${currency} ${amountValue}.` : ''} Confirm in the app to continue.`
              : `${apCopy.title}. Open it for your organisation to continue.`,
            module: isArCollection ? 'finance' : 'approvals',
            flowType: isArCollection ? 'PAYMENT' as const : 'WORKFLOW' as const,
            status: 'pending' as const,
            priority: 'high' as const,
            createdAt: o.createdAt ?? new Date().toISOString(),
            actionLabel: apCopy.actionLabel,
            itemType: isArCollection ? 'ar_collection' as const : 'workflow' as const,
            workflowRequestId: transactionId,
            workflowRequestType: isArCollection ? 'ar_collection' : 'ap_workflow',
            transactionId,
            requiredAction,
            proofRequestId,
            proofResponseId,
            trustStatus,
            invoiceRef,
            amount: amountValue,
            currency,
            paymentUrl,
            paymentCode,
            paymentLinkId: sourcePaymentLinkId,
            actingOrgTenantId: targetOrgTenantId,
            ownerOrgTenantId: targetOrgTenantId,
            ownerDisplayName: claim.targetOrgName || claim.orgName || activeOrgLabel || undefined,
            counterpartyOrgName: claim.collectorOrgName || claim.counterpartyOrgName || claim.ownerOrgName || undefined,
            assignmentRole: claim.assigneeRole,
            authContext: 'personal',
            authToken: o._token || holderToken,
          };
        }

        if (o.sourceType === 'proof_request' || String(o.credentialType || '').toLowerCase() === 'proofrequest') {
          const claim = o.claims || {};
          return {
            id: o.id ?? o.offerId,
            title: 'Proof Request',
            description: claim.providerRef
              ? `Open and present requested proof for ${claim.providerRef}`
              : 'Open and present requested credential proof',
            module: 'present',
            flowType: 'REQUEST' as const,
            status: 'pending' as const,
            priority: 'high' as const,
            createdAt: o.createdAt ?? new Date().toISOString(),
            actionLabel: 'Open request',
            offerUri: o.offerUri,
            authContext: o._context,
            authToken: o._token,
            itemType: 'workflow' as const,
          };
        }

        const isVpRequest = Boolean(o.offerUri?.includes('request_uri=') || o.offerUri?.startsWith('openid-vc:') || o.offerUri?.startsWith('openid4vp:'));
        if (o.sourceType === 'payment_link' || String(o.credentialType || '').toLowerCase() === 'paymentlink' || String(o.credentialType || '').toLowerCase() === 'schoolfeesinvoice') {
          const claim = o.claims || {};
          const amountValue = Number.isFinite(Number(claim.amount)) ? Number(claim.amount) : undefined;
          const amount = claim.amount != null ? `${claim.currency || ''} ${claim.amount}`.trim() : null;
          const invoiceRef = String(claim.invoiceRef || claim.invoiceId || o.sourceId || '').trim() || undefined;

          // Generalized metadata decoding
          const metadata = claim.metadata || {};
          const typeLabel = metadata.type || (String(o.credentialType || '').toLowerCase() === 'schoolfeesinvoice' ? 'School Fees' : 'Invoice');
          const paymentUrl = firstNonEmptyString(
            claim.shortlinkUrl,
            claim.paymentUrl,
            metadata.shortlinkUrl,
            metadata.paymentUrl,
            o.offerUri
          );
          const { paymentCode } = resolvePaymentNavigationTarget({
            paymentCode: firstNonEmptyString(claim.shortlinkCode, claim.paymentCode, metadata.shortlinkCode, metadata.paymentCode),
            paymentUrl,
            offerUri: o.offerUri,
          });

          return {
            id: o.id ?? o.offerId,
            title: isVpRequest ? 'Payment Request' : (invoiceRef ? `${typeLabel} ${invoiceRef}` : `${typeLabel} Details`),
            description: isVpRequest ? 'Verify identity to continue payment' : (amount
              ? `Tap to complete payment (${amount})${claim.schoolName || metadata.customerName ? ` · ${claim.schoolName || metadata.customerName}` : ''}`
              : 'Tap to continue payment in app'),
            module: isVpRequest ? 'present' : 'finance',
            flowType: isVpRequest ? 'REQUEST' as const : 'PAYMENT' as const,
            status: 'pending' as const,
            priority: 'high' as const,
            createdAt: o.createdAt ?? new Date().toISOString(),
            expiresAt: o.expiresAt ?? o.expires_at,
            actionLabel: isVpRequest ? 'Open Request' : 'Pay now',
            offerUri: o.offerUri,
            authContext: o._context,
            authToken: o._token,
            itemType: 'payment_link' as const,
            workflowRequestType: /school|education|fee/i.test(`${typeLabel} ${claim.schoolName || ''} ${o.credentialType || ''}`) ? 'school_fees' : undefined,
            invoiceRef,
            paymentUrl,
            paymentCode,
            paymentLinkId: String(o.sourceId || claim.paymentLinkId || metadata.paymentLinkId || '').trim() || undefined,
            bill: {
              kind: String(claim.kind || '').toLowerCase() === 'quote' ? 'quote' as const : 'invoice' as const,
              orgTenantId: firstNonEmptyString(o.issuerTenantId, claim.merchantTenantId) || undefined,
              merchantName: firstNonEmptyString(claim.merchantName, claim.schoolName, claim.orgName) || undefined,
              description: firstNonEmptyString(claim.description) || undefined,
              payerName: firstNonEmptyString(claim.payerName, metadata.customerName) || undefined,
              dueDate: firstNonEmptyString(claim.dueDate) || undefined,
              expiresAt: firstNonEmptyString(claim.expiresAt, o.expiresAt, o.expires_at) || undefined,
              instalment: Number(claim.instalment) || undefined,
              totalInstalments: Number(claim.totalInstalments) || undefined,
              fromJob: Boolean(claim.fromJob),
              issuedAt: firstNonEmptyString(claim.issuedAt) || undefined,
              sentAt: firstNonEmptyString(claim.sentAt) || undefined,
              facts: claim,
            },
            amount: amountValue,
            currency: String(claim.currency || 'USD').trim() || 'USD',
            ownerOrgTenantId: String(claim.orgTenantId || claim.targetOrgTenantId || activeOrgId || '').trim() || undefined,
            ownerDisplayName: claim.merchantName || claim.schoolName || claim.orgName || metadata.type || activeOrgLabel || undefined,
          };
        }

        if (o.sourceType === 'quote_offer' || String(o.credentialType || '').toLowerCase() === 'quotevc') {
          const claim = o.claims || {};
          const amountValue = Number.isFinite(Number(claim.amount)) ? Number(claim.amount) : undefined;
          const merchantName = String(claim.merchantName || claim.orgName || activeOrgLabel || 'Merchant').trim();
          return {
            id: o.id ?? o.offerId,
            title: `Quote from ${merchantName}`,
            description: amountValue
              ? `Price confirmed: ${claim.currency || 'USD'} ${amountValue}. Invoice will follow.`
              : 'Price quote issued for your purchase.',
            module: 'finance',
            flowType: 'PAYMENT' as const,
            status: 'pending' as const,
            priority: 'medium' as const,
            createdAt: o.createdAt ?? new Date().toISOString(),
            actionLabel: 'View Quote',
            offerUri: o.offerUri,
            authContext: o._context,
            authToken: o._token,
            itemType: 'credential_offer' as const,
            // paymentLinkId links this quote to its invoice and receipt in the group
            paymentLinkId: String(claim.paymentLinkId || o.sourceId || '').trim() || undefined,
            invoiceRef: String(claim.quoteId || '').trim() || undefined,
            amount: amountValue,
            currency: String(claim.currency || 'USD').trim() || 'USD',
            ownerOrgTenantId: String(claim.orgTenantId || activeOrgId || '').trim() || undefined,
            ownerDisplayName: merchantName,
          };
        }

        if (o.sourceType === 'invoice_offer' || String(o.credentialType || '').toLowerCase() === 'invoicevc') {
          const claim = o.claims || {};
          const invoiceRef = String(claim.invoiceId || claim.invoiceRef || o.sourceId || '').trim() || undefined;
          const amountValue = Number.isFinite(Number(claim.amount)) ? Number(claim.amount) : undefined;
          const amount = claim.amount != null ? `${claim.currency || ''} ${claim.amount}`.trim() : null;

          const metadata = claim.metadata || {};
          const typeLabel = metadata.type || 'Invoice';
          const paymentUrl = firstNonEmptyString(
            claim.paymentUrl,
            claim.shortlinkUrl,
            metadata.paymentUrl,
            metadata.shortlinkUrl,
            o.offerUri
          );
          const { paymentCode } = resolvePaymentNavigationTarget({
            paymentCode: firstNonEmptyString(claim.paymentCode, claim.shortlinkCode, metadata.paymentCode, metadata.shortlinkCode),
            paymentUrl,
            offerUri: o.offerUri,
          });

          return {
            id: o.id ?? o.offerId,
            title: invoiceRef ? `${typeLabel} ${invoiceRef}` : typeLabel,
            description: amount
              ? `Accept ${typeLabel.toLowerCase()} and continue payment (${amount}).`
              : `Accept ${typeLabel.toLowerCase()} and continue payment.`,
            module: 'finance',
            flowType: 'PAYMENT' as const,
            status: 'pending' as const,
            priority: 'high' as const,
            createdAt: o.createdAt ?? new Date().toISOString(),
            expiresAt: o.expiresAt ?? o.expires_at,
            actionLabel: 'Accept & Pay',
            offerUri: o.offerUri,
            authContext: o._context,
            authToken: o._token,
            itemType: 'invoice_offer' as const,
            workflowRequestType: /school|education|fee/i.test(`${typeLabel} ${claim.schoolName || ''}`) ? 'school_fees' : undefined,
            invoiceRef,
            paymentUrl,
            paymentCode,
            paymentLinkId: String(claim.paymentLinkId || metadata.paymentLinkId || o.sourceId || '').trim() || undefined,
            amount: amountValue,
            currency: String(claim.currency || 'USD').trim() || 'USD',
            ownerOrgTenantId: String(claim.orgTenantId || claim.targetOrgTenantId || activeOrgId || '').trim() || undefined,
            ownerDisplayName: claim.schoolName || claim.orgName || claim.merchantName || metadata.customerName || activeOrgLabel || undefined,
          };
        }

        // Field task assignments come back as credential_type='FieldTask' with no offerUri.
        if (o.sourceType === 'workflow_assignment' || o.credentialType === 'FieldTask') {
          const meta = o.claims || {}
          const workflowRunId = normalizeRunId(o.workflowRunId || meta.workflowRunId)
          const stage = String((workflowRunId ? runStageById.get(workflowRunId) : null) || meta.workflowStage || 'ASSIGNED').toUpperCase()
          const createdAt = o.createdAt || o.created_at || meta.assignedAt || new Date().toISOString()
          return {
            id: o.id ?? o.offerId,
            title: o.title || fieldJobCopy(meta, o.workflowRunId || meta.workflowRunId).title,
            description: meta.jobAbout || meta.jobWhere
              ? [meta.jobAbout, meta.jobWhere].filter(Boolean).join('\n')
              : jobAboutLine(meta.description, meta.location, o.body),
            module: 'field',
            flowType: 'WORKFLOW' as const,
            status: 'pending' as const,
            priority: 'high' as const,
            createdAt,
            actionLabel: stage === 'ASSIGNED' ? 'Open job' : stage === 'IN_PROGRESS' ? 'Capture Evidence' : 'Open',
            itemType: 'workflow' as const,
            workflowRunId: workflowRunId || undefined,
            workflowStage: stage,
            amount: Number.isFinite(Number(meta.amount)) ? Number(meta.amount) : undefined,
            currency: String(meta.currency || 'USD').trim() || 'USD',
            authContext: o._context,
            authToken: o._token,
            ownerOrgTenantId: String(meta.orgTenantId || meta.targetOrgTenantId || activeOrgId || '').trim() || undefined,
            ownerDisplayName: meta.orgName || meta.targetOrgName || activeOrgLabel || undefined,
          }
        }

        const credentialType = String(o.credentialType || '');
        const claim = o.claims || {};
        const orgLabel = claim.orgName || o.issuerName;
        const credentialTitle =
          o.sourceType === 'org_employee' || credentialType === 'EmployeeCredential'
            ? `Staff card${orgLabel ? ` · ${orgLabel}` : ''}`
            : o.sourceType === 'org_delegation' || credentialType === 'DelegationCredential'
              ? `Delegation${orgLabel ? ` · ${orgLabel}` : ''}`
              : o.sourceType === 'employment_contract' || credentialType === 'EmploymentContractVC'
                ? `Employment contract${orgLabel ? ` · ${orgLabel}` : ''}`
                : o.sourceType === 'org_workflow_actor' || credentialType === 'OrgWorkflowActorCredential'
                  ? (o.title || `Role credential${orgLabel ? ` · ${orgLabel}` : ''}`)
                  : o.sourceType === 'workflow_vc_offer'
                    ? (o.title || `Job record${orgLabel ? ` · ${orgLabel}` : ''}`)
                  : o.sourceType === 'platform_identity' || credentialType === 'PlatformIdentityCredential'
                    ? 'Identity card'
                    : o.sourceType === 'connected_system_record' && o.title
                      ? `${o.title}${orgLabel ? ` · ${orgLabel}` : ''}`
                      : formatCredentialType(credentialType || 'Credential Offer');
        const credentialBody =
          o.body
          || (orgLabel ? `From ${orgLabel}` : o.issuerName ? `From ${o.issuerName}` : 'Waiting for you to add it to your wallet');
        // A record that answers a staff request (leave approved, expense approved) belongs to
        // Staff requests. Records issued from a job (job card, completion record, material
        // receipts) belong to the Jobs tab.
        // The pending-offers API returns the offer's metadata as `claims`.
        const offerRequestType = String(claim.requestType || o.metadata?.requestType || o.requestType || '');
        const peopleRecordOffer = o.sourceType === 'workflow_vc_offer'
          && (isPeopleRequestType(offerRequestType) || /^(LeaveApproval|ExpenseApproval)/.test(credentialType));
        const jobRecordOffer = o.sourceType === 'workflow_vc_offer'
          && !peopleRecordOffer
          && Boolean(o.workflowRunId || o.workflow_run_id || o.metadata?.workflowRunId || claim.workflowRunId);

        return {
          id: o.id ?? o.offerId,
          title: credentialTitle,
          description: credentialBody,
          module: 'Request',
          flowType: 'REQUEST' as const,
          status: 'pending' as const,
          priority: 'medium' as const,
          createdAt: o.createdAt ?? new Date().toISOString(),
          expiresAt: o.expiresAt ?? o.expires_at,
          actionLabel: 'Accept',
          offerUri: o.offerUri,
          authContext: o._context,
          authToken: o._token,
          itemType: 'credential_offer' as const,
          sourceType: o.sourceType || undefined,
          workflowRequestType: peopleRecordOffer ? (offerRequestType || 'hr_requests') : jobRecordOffer ? 'field_execution' : undefined,
          ownerDisplayName: o.issuerName || undefined,
        }
      };
      // A job that finished or was cancelled: one update for everyone who had a step on it.
      const mapJobUpdate = (o: any): InboxItemData => {
        const claim = o.claims || {};
        const cancelled = String(claim.outcome || '') === 'cancelled';
        // A stopped, late or stuck job (or the daily or weekly list of them) is a warning, not a result.
        const warning = claim.attention === true;
        const seen = o.status === 'resolved';
        return {
          id: o.id,
          title: o.title || (warning ? 'A job needs attention' : cancelled ? 'Job cancelled' : 'Job complete'),
          description: o.body || (warning ? 'Open Jobs to deal with it.' : 'Nothing more is needed from you.'),
          module: 'field',
          flowType: 'SYSTEM' as const,
          status: seen ? 'completed' as const : 'pending' as const,
          finished: seen,
          priority: warning ? 'high' as const : 'low' as const,
          createdAt: o.createdAt ?? new Date().toISOString(),
          actionLabel: warning ? 'Review' : 'Got it',
          itemType: 'workflow' as const,
          sourceType: 'workflow_update',
          workflowRunId: normalizeRunId(String(o.workflowRunId || claim.workflowRunId || '')) || undefined,
          workflowStage: warning ? undefined : cancelled ? 'CANCELLED' : 'COMPLETED',
          ownerOrgTenantId: claim.orgTenantId || undefined,
          ownerDisplayName: claim.orgName || o.issuerName || undefined,
          authContext: o._context || 'personal',
          authToken: o._token || holderToken,
        };
      };

      // Finished items keep their usual kind, so they sit in the same section, marked done.
      const mapFinishedOffer = (o: any): InboxItemData | null => {
        if (o.sourceType === 'workflow_update') return mapJobUpdate(o);
        if (o.sourceType === 'workflow_request_assignment') {
          const requestId = String(o.claims?.requestId || o.offerUri || '').replace(/^workflow-request:\/\//, '');
          // The decided request itself is listed from the approvals feed.
          if (assignedApprovals.some((row: any) => row.id === requestId)) return null;
        }
        let base: InboxItemData | null = null;
        try {
          base = mapOffer({ ...o, status: 'pending' }) || null;
        } catch {
          base = null;
        }
        const stage = String(o.runStage || '').toUpperCase();
        const line = finishedItemLine({
          outcome: o.outcome,
          runStatus: o.runStatus,
          runStage: stage,
          stageLabel: stage ? toFeptStageLabel(stage) : undefined,
        });
        const fallback: InboxItemData = {
          id: o.id,
          title: o.title || formatCredentialType(o.credentialType || 'Update'),
          description: '',
          module: o.workflowRunId ? 'field' : 'Request',
          flowType: 'SYSTEM' as const,
          status: 'completed' as const,
          priority: 'low' as const,
          createdAt: o.createdAt ?? new Date().toISOString(),
          sourceType: o.sourceType || undefined,
          workflowRunId: o.workflowRunId || undefined,
          ownerDisplayName: o.issuerName || undefined,
          authContext: o._context,
          authToken: o._token,
        };
        const item = base || fallback;
        return {
          ...item,
          status: finishedItemStatus(o.outcome),
          finished: true,
          description: line,
          actionLabel: 'View',
          createdAt: o.resolvedAt || item.createdAt,
          workflowStage: stage || item.workflowStage,
        };
      };

      // Any card that replaces one the person already holds says so, whatever kind it is.
      const mappedOffers: InboxItemData[] = offers
        .map((o: any) => {
          const item = o.status === 'resolved'
            ? mapFinishedOffer(o)
            : o.sourceType === 'workflow_update'
              ? mapJobUpdate(o)
              : mapOffer(o);
          if (!item) return item;
          const replaces = offerReplacement(o.claims);
          const at = latestStamp(o.updatedAt, o.updated_at, o.resolvedAt, o.resolved_at, o.createdAt, item.createdAt)
          return { ...(replaces && !item.replaces ? { ...item, replaces } : item), createdAt: at || item.createdAt };
        })
        .filter(Boolean);

      const mergedMappedOffers = mergeInvoiceAndPaymentOffers(mappedOffers)
        .filter((item) => !item.id.startsWith('deduped-'));

      const offerUriSet = new Set(mergedMappedOffers.filter(item => item.offerUri).map((item) => item.offerUri).filter(Boolean))
      const dedupedReceipts = mappedReceipts.filter((item) => !item.offerUri || !offerUriSet.has(item.offerUri));

      const mappedRequisitions: InboxItemData[] = requisitions.map((r: any) => ({
        id: r.id,
        title: r.metadata?.department ? `Requisition: ${r.metadata.department}` : `Requisition ${r.id}`,
        description: r.metadata?.notes || 'Review approvals, release, and acknowledgement state for this requisition.',
        module: 'requisitions',
        flowType: 'WORKFLOW' as const,
        status: ['APPROVED', 'RELEASED', 'ACKNOWLEDGED', 'COMPLETED', 'RECONCILED'].includes(String(r.status ?? '').toUpperCase()) ? 'completed' : 'pending',
        priority: 'medium' as const,
        createdAt: r.updatedAt ?? new Date().toISOString(),
        actionLabel: 'Open',
        itemType: 'workflow' as const,
        workflowRequestId: r.workflowRequestId,
        workflowRequestType: 'requisition',
        workflowStage: String(r.status || '').toUpperCase(),
        amount: Number.isFinite(Number(r.metadata?.amount)) ? Number(r.metadata?.amount) : Number.isFinite(Number(r.metadata?.totalAmount)) ? Number(r.metadata?.totalAmount) : undefined,
        currency: String(r.metadata?.currency || 'USD').trim() || 'USD',
        ownerOrgTenantId: activeOrgId || undefined,
        ownerDisplayName: activeOrgLabel || undefined,
      }));

      // Merge personal assigned approvals + org inbound requests, deduped by request ID.
      const allApprovalRows = [
        ...assignedApprovals,
        // Include inbound org requests not already covered by personal assignment
        ...inboundOrgRequests.filter(
          (inboundRow: any) => !assignedApprovals.some((a: any) => a.id === inboundRow.id)
        ),
      ];

      const mappedAssignedApprovals: InboxItemData[] = allApprovalRows.map((row: any) => {
        const requestType = String(row.requestType || 'workflow');
        const isRequisition = requestType.toLowerCase() === 'requisition';
        const requisitionCopy = isRequisition ? 'Review requisition and approve' : 'Review request and approve';
        const rowStatus = String(row.status || 'pending').toLowerCase();
        const decidedStatus = rowStatus === 'approved' || rowStatus === 'rejected'
          ? rowStatus as 'approved' | 'rejected'
          : rowStatus === 'fulfilled' || rowStatus === 'cancelled'
            ? 'completed' as const
            : undefined;

        return {
          id: `approval-${row.id}`,
          title: isRequisition
            ? 'Requisition Approval Request'
            : `Approval Request: ${requestType.replace(/_/g, ' ')}`,
          description: decidedStatus
            ? rowStatus === 'approved'
              ? 'Approved. Nothing more is needed from you.'
              : rowStatus === 'rejected'
                ? 'Declined. Nothing more is needed from you.'
                : rowStatus === 'cancelled'
                  ? 'This request was cancelled.'
                  : 'This request is complete.'
            : row.contactName
              ? `From ${row.contactName}. ${requisitionCopy} as ${row.assigneeRole || 'org approver'} on behalf of your org.`
              : `${requisitionCopy} as ${row.assigneeRole || 'org approver'} on behalf of your organization.`,
          module: 'approvals',
          flowType: 'WORKFLOW' as const,
          status: decidedStatus ?? ('pending' as const),
          finished: Boolean(decidedStatus),
          priority: decidedStatus ? 'low' as const : 'high' as const,
          createdAt: row.updatedAt ?? row.createdAt ?? new Date().toISOString(),
          actionLabel: decidedStatus ? 'View' : 'Approve',
          itemType: 'workflow' as const,
          workflowRequestId: row.id,
          workflowRequestType: row.requestType,
          requisitionId: row.payload?.requisitionId,
          workflowStage: String(row.currentStatus || row.status || '').toUpperCase() || undefined,
          amount: Number.isFinite(Number(row.payload?.amount)) ? Number(row.payload?.amount) : Number.isFinite(Number(row.payload?.totalAmount)) ? Number(row.payload?.totalAmount) : undefined,
          currency: String(row.payload?.currency || 'USD').trim() || 'USD',
          actingOrgTenantId: row.targetOrgTenantId,
          ownerOrgTenantId: row.targetOrgTenantId,
          ownerDisplayName: row.targetOrgName || row.orgName || activeOrgLabel || undefined,
          assignmentRole: row.assigneeRole,
          authContext: row._context,
          authToken: row._token,
        };
      });

      const mappedPlatformRequests: InboxItemData[] = platformOrgRequests.map(row => ({
        id: `platform-request:${row.id}`,
        platformRequestId: row.id,
        title: row.title || 'Organisation request',
        description: row.description || row.nextStep?.hint || 'Review the request and its next step.',
        module: 'approvals',
        flowType: 'WORKFLOW',
        status: 'pending',
        priority: 'high',
        createdAt: row.created_at || '',
        itemType: 'workflow',
        workflowRequestType: row.request_type,
        platformNextStep: row.nextStep,
        requestDecision: row.decision,
        actionLabel: row.nextStep?.label || 'Review',
        actingOrgTenantId: activeOrgId || undefined,
        ownerOrgTenantId: activeOrgId || undefined,
        ownerDisplayName: activeOrgLabel || undefined,
        authContext: 'org',
        authToken: orgToken || undefined,
      }));
      const mappedDecidedPlatformRequests: InboxItemData[] = decidedPlatformRequests.map(row => {
        const declined = row.status === 'rejected';
        const cancelled = row.status === 'cancelled';
        return {
          id: `platform-request:${row.id}`,
          platformRequestId: row.id,
          title: row.title || 'Organisation request',
          description: declined
            ? 'Declined. Nothing more is needed from you.'
            : cancelled
              ? 'This request was cancelled.'
              : row.status === 'completed'
                ? 'This request is complete.'
                : 'Approved. Nothing more is needed from you.',
          module: 'approvals',
          flowType: 'WORKFLOW',
          status: declined ? 'rejected' : row.status === 'approved' || row.status === 'in_fulfilment' ? 'approved' : 'completed',
          finished: true,
          priority: 'low',
          createdAt: platformRequestDecidedAt(row),
          itemType: 'workflow',
          workflowRequestType: row.request_type,
          actionLabel: 'View',
          actingOrgTenantId: activeOrgId || undefined,
          ownerOrgTenantId: activeOrgId || undefined,
          ownerDisplayName: activeOrgLabel || undefined,
          authContext: 'org',
          authToken: orgToken || undefined,
        };
      });

      const operationalType = operationalWorkflowTypes.find((workflowType) => ['ecommerce', 'education_fees', 'cash_counter', 'field_execution'].includes(workflowType));
      const operationalModule = operationalType ? (MODULE_BY_FEATURE[operationalType.toUpperCase()] ?? operationalType) : 'ecommerce';
      const mappedExceptions: InboxItemData[] = exceptions.map((entry: any) => {
        const payRef = String(entry.providerRef ?? entry.provider_ref ?? entry.id ?? '').trim();
        const amount = Number(entry.paymentAmount ?? entry.payment_amount);
        const amountWords = Number.isFinite(amount) && amount > 0 ? `${amount.toFixed(2)} ` : '';
        const statusWords = String(entry.status || '').toLowerCase().replace(/_/g, ' ') || 'needs a check';
        return {
        id: entry.providerRef ?? entry.provider_ref ?? entry.id,
        title: entry.jobLabel
          ? `Payment for ${entry.jobLabel}${amountWords ? ` · ${amountWords.trim()}` : ''} · ${statusWords}`
          : payRef ? `Payment ${payRef} ${amountWords}· ${statusWords}` : `Payment ${statusWords}`,
        description: entry.mismatchReason
          ? `${entry.mismatchReason}. Check it in Money in.`
          : entry.jobLabel
            ? `For ${entry.jobLabel}. It is not matched to the job yet. Check it in Money in.`
            : 'The payment has not been matched to a job or sale yet. Check it in Money in.',
        module: operationalModule,
        flowType: 'SYSTEM' as const,
        status: 'pending' as const,
        priority: 'high' as const,
        createdAt: entry.updatedAt ?? entry.updated_at ?? new Date().toISOString(),
        actionLabel: 'Open',
        itemType: 'workflow' as const,
        ownerOrgTenantId: activeOrgId || undefined,
        ownerDisplayName: activeOrgLabel || undefined,
        };
      });

      const mappedFieldRuns: InboxItemData[] = fieldRuns.map((run: any) => {
        const stage = normalizeStage(run.output?.workflowStage || run.output?.stage || run.status || '');
        const workflowInput = run.output?.workflowInput || run.input || {};
        const copy = fieldJobCopy(workflowInput, run.id);
        const location = workflowInput.location || 'Field site';
        const terminalStages = new Set(['RECONCILED', 'COMPLETED', 'CANCELLED', 'REVOKED']);

        return {
          id: `field-${run.id}`,
          title: copy.title,
          description: copy.summary || jobAboutLine(workflowInput.description || workflowInput.notes, location === 'Field site' ? '' : location, ''),
          module: 'field',
          flowType: 'WORKFLOW' as const,
          status: terminalStages.has(stage) || String(run.status || '').toLowerCase() === 'completed' ? 'completed' : 'pending',
          priority: stage === 'ASSIGNED' || stage === 'IN_PROGRESS' || stage === 'EVIDENCE_CAPTURED' ? 'high' as const : 'medium' as const,
          createdAt: latestStamp(run.updatedAt, run.updated_at, run.output?.updatedAt, run.createdAt, run.created_at) || new Date().toISOString(),
          actionLabel: stepRequiredLabel({
            workflowStage: stage,
            pauseReason: String(run.output?.pauseReason || ''),
            module: 'field',
            output: run.output,
          }) || jobClientWait(run.output)?.label || (jobClientInvoiceOf(run.output) ? 'Open' : getFieldRunActionLabel(stage)),
          itemType: 'workflow' as const,
          workflowRunId: run.id,
          workflowStage: stage,
          pauseReason: String(run.output?.pauseReason || ''),
          output: run.output,
          amount: Number.isFinite(Number(workflowInput.amount)) ? Number(workflowInput.amount) : Number.isFinite(Number(workflowInput.budget)) ? Number(workflowInput.budget) : undefined,
          currency: String(workflowInput.currency || 'USD').trim() || 'USD',
          ownerOrgTenantId: activeOrgId || undefined,
          ownerDisplayName: activeOrgLabel || undefined,
        };
      });

      const storedRunningItems: InboxItemData[] = getRunningActions()
        .filter((entry) => entry.status !== 'completed' && !entry.id.startsWith('ar-collection:'))
        .map((entry) => {
          const flowType = entry.type === 'payment' ? 'PAYMENT' : 'WORKFLOW'
          const module = entry.type === 'payment' ? 'finance' : entry.type === 'field_run' ? 'field' : entry.type === 'requisition' ? 'approvals' : 'Request'
          const workflowRunId = entry.type === 'field_run' ? entry.refId : undefined
          const workflowRequestId = entry.type === 'requisition' ? entry.refId : undefined
          const paymentCode = entry.type === 'payment' ? entry.refId : undefined
          const isArCollection = entry.id.startsWith('ar-collection:')
          return {
            id: `running-${entry.id}`,
            title: entry.title,
            description: entry.description || 'Resume this in-progress flow',
            module: isArCollection ? 'finance' : module,
            flowType: isArCollection ? 'PAYMENT' as const : flowType,
            status: 'pending' as const,
            priority: 'high' as const,
            createdAt: entry.updatedAt || entry.createdAt,
            actionLabel: 'Resume',
            itemType: isArCollection ? 'ar_collection' as const : entry.type === 'payment' ? 'payment_link' as const : 'workflow' as const,
            workflowRunId,
            workflowRequestId,
            requisitionId: entry.type === 'requisition' ? entry.refId : undefined,
            transactionId: isArCollection ? entry.refId : undefined,
            paymentCode,
            ownerOrgTenantId: entry.orgTenantId,
            ownerDisplayName: entry.orgTenantId || undefined,
            offerUri: entry.type === 'proof' ? entry.refId : undefined,
          }
        })

      const dedupeKey = (item: InboxItemData) =>
        item.platformRequestId ? `platform-request:${item.platformRequestId}` :
        item.workflowRequestId && (item.itemType === 'workflow' || item.itemType === 'ar_collection')
          ? `workflow-request:${item.workflowRequestId}`
          : item.workflowRunId && item.itemType === 'workflow'
            ? `workflow:${item.workflowRunId}`
            : item.offerUri || `${item.itemType}:${item.id}`;
      const merged = [...dedupedReceipts, ...mergedMappedOffers, ...mappedFieldRuns, ...mappedAssignedApprovals, ...mappedPlatformRequests, ...mappedDecidedPlatformRequests, ...mappedRequisitions, ...mappedExceptions, ...storedRunningItems];
      const seen = new Map<string, InboxItemData>();
      for (const item of merged) {
        const key = dedupeKey(item);
        const kept = seen.get(key);
        if (!kept) {
          seen.set(key, item);
          continue;
        }
        const at = latestStamp(kept.createdAt, item.createdAt)
        const keptAbout = String(kept.description || '').trim();
        const nextAbout = String(item.description || '').trim();
        const keptIsStageOnly = /^stage\s/i.test(keptAbout);
        const incomingIsWork = item.id.startsWith('field-') && Boolean(nextAbout) && !/^stage\s/i.test(nextAbout);
        const timed = at && at !== kept.createdAt ? { ...kept, createdAt: at } : kept
        if ((!keptAbout || keptIsStageOnly) && nextAbout) {
          seen.set(key, { ...timed, description: nextAbout });
        } else if (incomingIsWork && !keptAbout.includes(nextAbout)) {
          seen.set(key, { ...timed, description: nextAbout });
        } else if (timed !== kept) {
          seen.set(key, timed);
        }
      }
      const mapped = [...seen.values()];

      const brandingOrgIds = Array.from(new Set(
        mapped
          .map((item) => item.ownerOrgTenantId || item.actingOrgTenantId)
          .filter((value): value is string => typeof value === 'string' && value.length > 0)
      ));

      const brandingByOrgId = new Map<string, { displayName?: string; logoUrl?: string }>();
      await Promise.all(brandingOrgIds.map(async (orgTenantId) => {
        const cached = orgBrandingCacheRef.current[orgTenantId];
        if (cached) {
          brandingByOrgId.set(orgTenantId, cached);
          return;
        }

        const branding = await fetchOrganizationBranding(orgTenantId);
        orgBrandingCacheRef.current[orgTenantId] = branding;
        brandingByOrgId.set(orgTenantId, branding);
      }));

      const brandedMapped = mapped.map((item) => {
        const orgTenantId = item.ownerOrgTenantId || item.actingOrgTenantId;
        const branding = orgTenantId ? brandingByOrgId.get(orgTenantId) : undefined;
        return {
          ...item,
          ownerDisplayName: item.ownerDisplayName || branding?.displayName,
          ownerLogoUrl: item.ownerLogoUrl || branding?.logoUrl,
        };
      });

      const sorted = [...brandedMapped].sort((a, b) => {
        const aTime = Date.parse(a.createdAt || '') || 0;
        const bTime = Date.parse(b.createdAt || '') || 0;
        return bTime - aTime;
      }).map((item) => {
        const key = getInboxItemKey(item);
        return {
          ...item,
          isRead: Boolean(metaState.read[key]),
        };
      });

      if (useSessionStore.getState().scope !== expectedScope) throw new Error('Inbox context changed.');
      const mergedWithCache = mergeWithInboxCache(sorted, metaState.deleted, navigator.onLine !== false && !holderOffersFailed)
        .map((item) => {
          const key = getInboxItemKey(item);
          return {
            ...item,
            isRead: Boolean(metaState.read[key]),
          };
        });

      const scopedItems = mergedWithCache.filter((item) => {
        if (item.authContext === 'personal') return personalInbox;
        if (item.authContext === 'org') return !personalInbox;
        return !personalInbox;
      });
      const completedMeta: InboxSyncMeta = {
        ...initialMeta,
        lastSyncAt: new Date().toISOString(),
        lastError: undefined,
      };
      writeInboxSyncMeta(completedMeta);
      setSyncMeta(completedMeta);

      if (personalInbox && (holderOffersFailed || holderReceiptsFailed)) {
        const missing = holderOffersFailed && holderReceiptsFailed
          ? 'pending offers and receipts'
          : holderReceiptsFailed ? 'payment receipts' : 'pending offers';
        const warning = `Could not check for ${missing}. Other inbox items are shown; pull to refresh to try again.`;
        setError(warning);
        feedback.warn(warning, {
          title: 'Some items did not load',
          id: 'inbox-sync',
          silent: true,
          action: { label: 'Retry', onClick: () => void queryClient.refetchQueries({ queryKey: inboxKey, exact: true }) },
        });
      }
      return scopedItems;
    } catch (err: any) {
      if (useSessionStore.getState().scope !== expectedScope) throw err;
      // The server refused because this list was asked for with the pass for one job. The job is
      // over once the person is back here, so this is not a failure: leave the job's context, then
      // read their own inbox again instead of telling them it did not refresh.
      if (err?.response?.data?.code === 'org_task_scope') {
        // The list was asked for with the pass for one job. That pass cannot load the whole inbox.
        // While the job is open this is not a failure and the task stays. Only a pass with no job
        // left is dropped, and the personal inbox is read again. Nothing is shown either way.
        setError(null);
        if (getTaskContext()) return queryClient.getQueryData<InboxItemData[]>(queryKeys.inbox(expectedScope)) ?? [];
        endTaskContext();
        void queryClient.invalidateQueries({ queryKey: queryKeys.inbox(useSessionStore.getState().scope) });
        return [];
      }
      const failedMeta: InboxSyncMeta = {
        ...initialMeta,
        lastError: err?.response?.data?.message ?? err?.message ?? 'Sync failed',
      };
      writeInboxSyncMeta(failedMeta);
      setSyncMeta(failedMeta);

      const message = err.response?.data?.message ?? 'Failed to load inbox';
      setError(message);
      feedback.fromError(err, {
        title: 'Inbox did not refresh',
        fallback: 'Failed to load inbox',
        id: 'inbox-sync',
        retry: () => void queryClient.refetchQueries({ queryKey: inboxKey, exact: true }),
      });
      // Failing keeps the last list on screen instead of emptying it.
      throw err;
    }
  };

  const saveDoneDays = async (days: number) => {
    if (![7, 30, 90].includes(days) || days === doneDays) return;
    const orgMode = getContextMode() === 'org';
    const token = orgMode ? getOrgToken() : getWalletToken();
    if (!token) return;
    const previous = doneDays;
    setDoneDays(days);
    setDoneDaysSaving(true);
    try {
      await api.put(
        '/api/wallet/credentials/inbox-preferences',
        { scope: orgMode ? (getActiveOrgId() || 'personal') : 'personal', doneDays: days },
        { headers: { Authorization: 'Bearer ' + token } },
      );
      void inboxQuery.refetch();
    } catch (e) {
      setDoneDays(previous);
      feedback.error('Could not change how long finished items stay.', { title: 'Not saved', action: { label: 'Retry', onClick: () => void saveDoneDays(days) } });
    } finally {
      setDoneDaysSaving(false);
    }
  };

  const syncAndFetch = useCallback(async () => {
    await queryClient.refetchQueries({ queryKey: inboxKey, exact: true }).catch(() => undefined);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.home(scope) }),
      queryClient.invalidateQueries({ queryKey: [scope, 'org-requests'] }),
      queryClient.invalidateQueries({ queryKey: [scope, 'org-request'] }),
    ]);
  }, [queryClient, inboxKey, scope]);

  // Every screen shows the same Activity count for this account + context.
  const publishInboxCount = useActivityStore((state) => state.setInboxNew);

  useEffect(() => {
    if (!getMobileOfflineFlags().offlineSyncEnabled) {
      return undefined;
    }

    const engine = getOfflineSyncEngine();
    const unsubscribe = engine.subscribe((state) => setSyncEngineState(state));

    engine.start({
      onSync: async () => {
        await flushOfflineQueueToServer();
        await syncAndFetch();
      },
      cooldownMs: 15000,
    });

    return () => {
      unsubscribe();
      engine.stop();
    };
  }, [syncAndFetch]);

  // One inbox_sync task for RQ fetch + offline engine, so the header bar has a single source.
  useEffect(() => {
    const syncing = loading || syncEngineState.isSyncing;
    const taskId = 'inbox-sync';
    if (syncing) {
      taskProgress.start({
        id: taskId,
        kind: 'inbox_sync',
        title: 'Updating inbox…',
        phase: 'syncing',
        blocking: false,
      });
      return undefined;
    }
    taskProgress.end(taskId);
    return undefined;
  }, [loading, syncEngineState.isSyncing]);

  const dismissItem = useCallback((itemId: string) => {
    const item = items.find((i) => i.id === itemId);
    if (item) {
      const key = getInboxItemKey(item);
      setMetaState((prev) => ({
        ...prev,
        deleted: { ...prev.deleted, [key]: true },
      }));
      removeInboxItemFromCacheByKey(key);
    }
    setItems((prev) => prev.filter((i) => i.id !== itemId));
    // Best-effort server-side dismiss — non-blocking
    const walletToken = getWalletToken();
    api.delete(`/api/wallet/credentials/offers/${itemId}`, {
      headers: walletToken ? { Authorization: `Bearer ${walletToken}` } : undefined,
    }).catch(() => {/* non-fatal */ });
  }, [items]);

  const setReadState = useCallback((item: InboxItemData, isRead: boolean) => {
    const key = getInboxItemKey(item);
    setMetaState((prev) => ({
      ...prev,
      read: { ...prev.read, [key]: isRead },
    }));
    setItems((prev) => prev.map((entry) => (getInboxItemKey(entry) === key ? { ...entry, isRead } : entry)));
    postInboxReadState(isRead ? { readKeys: [key] } : { unreadKeys: [key] });
  }, []);

  const openInboxItem = useCallback((item: InboxItemData) => {
    dismissHighlight();
    if (item.isRead !== true) setReadState(item, true);
    // A document to sign opens on My documents, where it is read and signed.
    if (item.sourceType === 'staff_document' && item.status === 'pending') {
      const documentId = decodeURIComponent(String(item.offerUri || '').replace(/^staff-document:\/\//, ''));
      void router.push(`/my-documents${documentId ? `?doc=${encodeURIComponent(documentId)}` : ''}`);
      return;
    }
    // A job update needs nothing more: reading it files it under Done, on every device.
    if (item.sourceType === 'workflow_update' && item.status === 'pending') {
      const seen = { ...item, status: 'completed' as const, finished: true, isRead: true };
      setItems((prev) => prev.map((entry) => (entry.id === item.id ? seen : entry)));
      setSelectedItem(seen);
      const token = item.authToken || getWalletToken();
      api.delete(`/api/wallet/credentials/offers/${item.id}`, {
        headers: token ? { Authorization: 'Bearer ' + token } : undefined,
      }).catch(() => {/* non-fatal: it is marked seen next time */ });
      return;
    }
    setSelectedItem({ ...item, isRead: true });
  }, [setReadState, router]);

  const setArchivedState = useCallback((item: InboxItemData, archived: boolean) => {
    const key = getInboxItemKey(item);
    setMetaState((prev) => ({
      ...prev,
      archived: { ...prev.archived, [key]: archived },
    }));
    if (!archived) return;
    if (selectedItem && getInboxItemKey(selectedItem) === key) {
      setSelectedItem(null);
    }
  }, [selectedItem]);

  // An expired offer or link is filed under Archived on its own, the same way the wallet files
  // a replaced or withdrawn card (`cardLife.fileAway`). It stays as a record; it cannot be acted on.
  const isArchived = useCallback((item: InboxItemData) => {
    if (isExpiredItem(item)) return true;
    const key = getInboxItemKey(item);
    return Boolean(metaState.archived[key]);
  }, [metaState.archived]);

  const isDeleted = useCallback((item: InboxItemData) => {
    const key = getInboxItemKey(item);
    return Boolean(metaState.deleted[key]);
  }, [metaState.deleted]);

  const clearExpired = useCallback(() => {
    setItems((prev) => prev.filter((i) => !isExpiredItem(i)));
  }, []);

  const [acceptPriceForm, setAcceptPriceForm] = useState<{ amount: number | string; currency: string; note: string } | null>(null);

  const handleAction = async (action: 'approve' | 'reject' | 'dismiss') => {
    if (!selectedItem) return;
    if (action === 'dismiss') {
      dismissItem(selectedItem.id);
      setSelectedItem(null);
      return;
    }
    setActionLoading(true);
    try {
      if (selectedItem.itemType === 'credential_offer' || selectedItem.itemType === 'receipt_offer') {
        if (action === 'approve') {
          if (!selectedItem.offerUri) throw new Error('Missing offer URI');
          const token = selectedItem.authToken || getWalletToken();
          if (!token) throw new Error('Missing holder wallet token');
          await api.post('/api/wallet/credentials/accept-offer', { offerUri: selectedItem.offerUri }, {
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          });
          dismissItem(selectedItem.id);
          const savedTitle = selectedItem.itemType === 'receipt_offer' ? 'Receipt saved' : 'Card saved';
          const personalRecord = !selectedItem.authContext || selectedItem.authContext === 'personal';
          const showMilestone = () => milestone.show({
            kind: 'card_saved',
            title: savedTitle,
            detail: personalRecord ? 'Kept in your records.' : "Kept in the organisation's records.",
          });
          if (personalRecord) {
            // Runs alongside the sheet closing; the card drops into the Records tab.
            void celebrateSaved({
              title: selectedItem.sourceType === 'platform_identity' ? 'Identity card' : selectedItem.title,
              detail: 'Saved to Records',
              onCheck: tick,
            }).then((flew) => {
              if (flew) feedback.success('Kept in your records.', { title: savedTitle, action: { label: 'Open', onClick: () => void router.push('/proofs') } });
              else showMilestone();
            });
          } else {
            showMilestone();
          }
        } else {
          // Reject — remove from local state without a server call
          dismissItem(selectedItem.id);
          setSelectedItem(null);
          setActionLoading(false);
          return;
        }
      } else if (selectedItem.itemType === 'invoice_offer') {
        if (!selectedItem.offerUri) throw new Error('Missing invoice offer URI');
        if (action === 'approve') {
          const token = selectedItem.authToken || getWalletToken();
          if (!token) throw new Error('Missing holder wallet token');
          await api.post('/api/wallet/credentials/accept-offer', { offerUri: selectedItem.offerUri }, {
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          });

          dismissItem(selectedItem.id);

          feedback.success('Invoice saved. Opening checkout…', { title: 'Invoice accepted' });

          setSelectedItem(null);
          const { paymentCode, paymentUrl } = resolvePaymentNavigationTarget({
            paymentCode: selectedItem.paymentCode,
            paymentUrl: selectedItem.paymentUrl,
            offerUri: selectedItem.offerUri,
          });
          const paymentToken = firstNonEmptyString(paymentCode, selectedItem.paymentLinkId);
          if (paymentToken) {
            router.push(buildPayRoute({
              paymentCode: paymentToken,
              invoiceRef: selectedItem.invoiceRef,
              orgTenantId: selectedItem.ownerOrgTenantId,
            }));
            return;
          }

          feedback.warn(paymentUrl
              ? 'Invoice saved, but checkout token could not be parsed. Refresh inbox to re-sync this payment card.'
              : 'Invoice saved, but no payment link was attached. Refresh inbox to fetch the payment card.', { title: 'Payment link not ready' });
          await syncAndFetch();
          return;
        }

        dismissItem(selectedItem.id);
        setSelectedItem(null);
        return;
      } else if (selectedItem.itemType === 'payment_link') {
        const { paymentCode, paymentUrl } = resolvePaymentNavigationTarget({
          paymentCode: selectedItem.paymentCode,
          paymentUrl: selectedItem.paymentUrl,
          offerUri: selectedItem.offerUri,
        });
        const paymentToken = firstNonEmptyString(paymentCode, selectedItem.paymentLinkId);
        if (!paymentCode && !paymentUrl) throw new Error('Missing payment link URL');

        const running = toRunningActionFromItem(selectedItem);
        if (running) upsertRunningAction(running);

        feedback.info('Opening in-app checkout with payment options.', { title: 'Opening checkout' });

        setSelectedItem(null);
        if (paymentToken) {
          router.push(buildPayRoute({
            paymentCode: paymentToken,
            invoiceRef: selectedItem.invoiceRef,
            orgTenantId: selectedItem.ownerOrgTenantId,
          }));
        } else {
          feedback.error(paymentUrl
              ? 'Checkout token could not be parsed from this link. Refresh inbox and try again.'
              : 'Missing payment link URL.', { title: 'Payment link not ready' });
        }
        return;
      } else if (selectedItem.itemType === 'ar_collection') {
        const running = toRunningActionFromItem(selectedItem);
        if (running) upsertRunningAction(running);

        if (selectedItem.requiredAction === 'present_payment_proof' || selectedItem.proofRequestId) {
          await handleOpenArCollectionProof(selectedItem);
          return;
        }

        if (selectedItem.actingOrgTenantId) {
          const switched = await ensureOrgContextForApproval(
            selectedItem.actingOrgTenantId,
            selectedItem.ownerDisplayName || selectedItem.actingOrgTenantId,
            'collection',
            undefined,
            [selectedItem.transactionId, selectedItem.workflowRequestId, selectedItem.id],
          );
          if (!switched) {
            setActionLoading(false);
            return;
          }
        }

        const { paymentCode, paymentUrl } = resolvePaymentNavigationTarget({
          paymentCode: selectedItem.paymentCode,
          paymentUrl: selectedItem.paymentUrl,
          offerUri: selectedItem.offerUri,
        });
        const paymentToken = firstNonEmptyString(paymentCode, selectedItem.paymentLinkId);
        setSelectedItem(null);

        if (paymentToken) {
          await router.push(buildPayRoute({
            paymentCode: paymentToken,
            invoiceRef: selectedItem.invoiceRef,
            orgTenantId: selectedItem.actingOrgTenantId || selectedItem.ownerOrgTenantId,
          }));
          return;
        }

        if (paymentUrl) {
          feedback.error('This payment link could not be opened in the app. Refresh the inbox and try again.', { title: 'Checkout did not open' });
        }

        await router.push(buildArCollectionSettlementRoute(selectedItem));
        return;
      } else {
        if (selectedItem.module === 'approvals' && selectedItem.platformRequestId && !selectedItem.platformNextStep) {
          // Decided on the organisation's Requests screen, after the switch.
          await handleOpenPlatformRequest(selectedItem);
          return;
        }
        if (selectedItem.module === 'approvals' && selectedItem.platformRequestId && selectedItem.platformNextStep) {
          // Approved already: mark it bought, delivered or paid with the receipt or bill number
          // and a photo of it (or a wallet receipt record), acting for the organisation.
          if (selectedItem.actingOrgTenantId) {
            const switched = await ensureOrgContextForApproval(selectedItem.actingOrgTenantId, selectedItem.ownerDisplayName, 'request', undefined, [selectedItem.platformRequestId, selectedItem.workflowRequestId]);
            if (!switched) {
              setActionLoading(false);
              return;
            }
          }
          const orgToken = getOrgToken();
          if (!orgToken) throw new Error('Open the organization first, then try again.');
          const imageField = selectedItem.platformNextStep.fields.find((field) => field.type === 'image');
          if (imageField?.required && !receiptProof) {
            throw new Error(`${imageField.label} is needed, or a receipt record from your wallet.`);
          }
          await api.post(
            '/api/platform/requests/transition',
            {
              requestId: selectedItem.platformRequestId,
              toStatus: 'completed',
              payload: { ...nextStepValues, ...receiptProofPayload(receiptProof) },
            },
            { headers: { Authorization: `Bearer ${orgToken}` } },
          );
          milestone.show({
            kind: 'workflow_complete',
            title: 'Request completed',
            detail: selectedItem.partOfLine ? 'The job continues.' : 'Anything waiting on it continues now.',
          });
          setSelectedItem(null);
          setNextStepValues({});
          setReceiptProof(null);
          await syncAndFetch();
          return;
        }

        if (selectedItem.module === 'approvals' && selectedItem.workflowRequestId) {
          if (isRequisitionApproval(selectedItem) && action === 'approve') {
            const running = toRunningActionFromItem(selectedItem);
            if (running) upsertRunningAction(running);
            await handleOpenRequisitionApproval(selectedItem);
            return;
          }

          const token = selectedItem.authToken || getWalletToken();
          if (!token) throw new Error('Missing holder wallet token');

          if (action === 'reject' && !decisionReason.trim()) {
            throw new Error('Please provide a reason before rejecting this request');
          }

          if (action === 'approve') {
            let priceBody = {};
            if (selectedItem.acceptPrice) {
              if (!acceptPriceForm) {
                const need = selectedItem.acceptPrice;
                setAcceptPriceForm({ amount: need.amount ?? '', currency: need.currency, note: need.note });
                return;
              }
              priceBody = acceptPriceBody(acceptPriceForm);
            }
            await api.put(`/workflow-requests/${selectedItem.workflowRequestId}/approve-from-inbox`, {
              executeWorkflow: true,
              ...priceBody,
            }, {
              headers: { Authorization: `Bearer ${token}` },
            });

            setAcceptPriceForm(null);
            milestone.show({
              kind: 'request_approved',
              title: 'Approved',
              detail: selectedItem.acceptPrice
                ? `The ${selectedItem.acceptPrice.document} is on its way to them.`
                : 'Approved for the organisation with the approval access you were given.',
            });
          } else if (action === 'reject') {
            await api.put(`/workflow-requests/${selectedItem.workflowRequestId}/reject-from-inbox`, {
              reason: decisionReason.trim(),
            }, {
              headers: { Authorization: `Bearer ${token}` },
            });

            feedback.info('Declined for the organisation with the approval access you were given.', { title: 'Declined' });
          }

          setSelectedItem(null);
          setDecisionReason('');
          await syncAndFetch();
          return;
        }

        setSelectedItem(null);
        if (selectedItem.module === 'present' && selectedItem.offerUri) {
          const url = selectedItem.offerUri;
          const isVp = url.includes('request_uri=') || url.startsWith('openid-vc:') || url.startsWith('openid4vp:');
          const running = toRunningActionFromItem(selectedItem);
          if (running) upsertRunningAction(running);
          if (isVp) {
            router.push(`/present?request_uri=${encodeURIComponent(url)}`);
          } else {
            window.location.assign(url);
          }
          return;
        }
        const isRequisitionWorkflow =
          selectedItem.module === 'requisitions'
          || isRequisitionApproval(selectedItem)
          || String(selectedItem.workflowRequestType || '').toLowerCase() === 'requisition';
        const isApWorkflow = isApWorkflowApproval(selectedItem);
        if (selectedItem.module === 'field' || selectedItem.workflowStage) {
          if (!seesJobOffice(getOrgRoleClaim())) {
            await handleOpenFieldRun(selectedItem);
            return;
          }
          if (isEmployeeOrgRole()) {
            const runId = normalizeRunId(selectedItem.workflowRunId);
            const running = toRunningActionFromItem(selectedItem);
            if (running) upsertRunningAction(running);
            router.push(runId
              ? `/finance?tab=field&runId=${encodeURIComponent(runId)}`
              : '/finance?tab=field');
          } else {
            router.push('/activity');
          }
          return;
        }
        if (isRequisitionWorkflow) {
          if (selectedItem.actingOrgTenantId) {
            const switched = await ensureOrgContextForApproval(selectedItem.actingOrgTenantId, activeOrgLabel || undefined, 'requisition', undefined, [selectedItem.requisitionId, selectedItem.workflowRequestId]);
            if (!switched) {
              setActionLoading(false);
              return;
            }
          }
          const running = toRunningActionFromItem(selectedItem);
          if (running) upsertRunningAction(running);
          router.push(`/finance?tab=requisitions${selectedItem.workflowRequestId ? `&requestId=${encodeURIComponent(selectedItem.workflowRequestId)}` : ''}${selectedItem.requisitionId ? `&requisitionId=${encodeURIComponent(selectedItem.requisitionId)}` : ''}${selectedItem.actingOrgTenantId ? `&orgTenantId=${encodeURIComponent(selectedItem.actingOrgTenantId)}` : ''}`);
          return;
        }

        if (isApWorkflow) {
          if (selectedItem.actingOrgTenantId) {
            const switched = await ensureOrgContextForApproval(selectedItem.actingOrgTenantId, activeOrgLabel || undefined, 'payable', undefined, [selectedItem.transactionId, selectedItem.workflowRequestId, selectedItem.id]);
            if (!switched) {
              setActionLoading(false);
              return;
            }
          }
          const transactionId = selectedItem.transactionId || selectedItem.workflowRequestId || selectedItem.id;
          const running = toRunningActionFromItem(selectedItem);
          if (running) upsertRunningAction(running);
          router.push(`/finance?tab=ap&transactionId=${encodeURIComponent(transactionId)}${selectedItem.actingOrgTenantId ? `&orgTenantId=${encodeURIComponent(selectedItem.actingOrgTenantId)}` : ''}`);
          return;
        } else {
          if (isArCollectionAssignment(selectedItem)) {
            const running = toRunningActionFromItem(selectedItem);
            if (running) upsertRunningAction(running);
            const txId = selectedItem.transactionId || selectedItem.workflowRequestId || selectedItem.id;
            router.push(`/finance?tab=ar&transactionId=${encodeURIComponent(txId)}${selectedItem.actingOrgTenantId ? `&orgTenantId=${encodeURIComponent(selectedItem.actingOrgTenantId)}` : ''}`);
            return;
          }
          router.push('/activity');
        }
        return;
      }
      setSelectedItem(null);
      setDecisionReason('');
      syncAndFetch();
    } catch (err: any) {
      feedback.fromError(err, { title: 'That did not go through', retry: () => void handleAction(action) });
    } finally {
      setActionLoading(false);
    }
  };

  const handleOpenRequisitionDetails = async (item: InboxItemData) => {
    if (!item.workflowRequestId) return;

    const running = toRunningActionFromItem(item);
    if (running) upsertRunningAction(running);

    if (item.actingOrgTenantId) {
      const switched = await ensureOrgContextForApproval(item.actingOrgTenantId, activeOrgLabel || undefined, 'requisition', undefined, [item.requisitionId, item.workflowRequestId]);
      if (!switched) return;
    }

    setSelectedItem(null);
    setDecisionReason('');
    await router.push(`/finance?tab=requisitions&requestId=${encodeURIComponent(item.workflowRequestId)}${item.requisitionId ? `&requisitionId=${encodeURIComponent(item.requisitionId)}` : ''}${item.actingOrgTenantId ? `&orgTenantId=${encodeURIComponent(item.actingOrgTenantId)}` : ''}`);
  };

  const handleOpenArCollectionProof = async (item: InboxItemData) => {
    const transactionId = item.transactionId || item.workflowRequestId || item.id;
    if (!transactionId) return;

    setActionLoading(true);
    try {
      let resolvedOrgTenantId = item.actingOrgTenantId || undefined;
      if (item.actingOrgTenantId) {
        try {
          const switched = await ensureOrgContextForApproval(item.actingOrgTenantId, item.ownerDisplayName || activeOrgLabel || undefined, 'collection', undefined, [transactionId, item.workflowRequestId, item.id]);
          if (!switched) return;
        } catch (switchErr: any) {
          const switchStatus = Number(switchErr?.response?.status || 0);
          if (switchStatus === 403) {
            console.warn('[inbox][ar-collection] org switch rejected, continuing with active org context', {
              requestedOrgTenantId: item.actingOrgTenantId,
              activeOrgTenantId: getActiveOrgId(),
            });
            resolvedOrgTenantId = getActiveOrgId() || undefined;
          } else {
            throw switchErr;
          }
        }
      }

      const personalToken = getPersonalWalletToken() || getWalletToken();
      if (!personalToken) {
        throw new Error('Personal wallet session is required to generate AR proof request');
      }

      let orgTokenForProof = getOrgToken() || undefined;
      // A member's task pass is already bound to this item; only an organisation session is refreshed.
      if (resolvedOrgTenantId && !getTaskPass()) {
        try {
          const switchRes = await api.post(
            `/api/organizations/${encodeURIComponent(resolvedOrgTenantId)}/switch`,
            {},
            {
              headers: { Authorization: `Bearer ${personalToken}` },
              skipAuthRedirect: true as any,
            } as any,
          );

          const refreshedOrgToken = String(switchRes.data?.token || '').trim();
          if (refreshedOrgToken) {
            applyOrgContext({
              orgId: resolvedOrgTenantId,
              orgName: switchRes.data?.name || switchRes.data?.label || switchRes.data?.orgName || item.ownerDisplayName || resolvedOrgTenantId,
              orgToken: refreshedOrgToken,
              orgRole: switchRes.data?.orgRole,
              sector: switchRes.data?.sector,
              workflowTypes: switchRes.data?.workflowTypes,
            });
            orgTokenForProof = refreshedOrgToken;
          }
        } catch {
          // Best-effort refresh only; continue with existing context token(s).
        }
      }

      let resolvedTransactionId = String(transactionId);
      const lookupToken = orgTokenForProof || getOrgToken() || personalToken;
      if (/^ARAPTX-/i.test(resolvedTransactionId) || /^running-/i.test(resolvedTransactionId) || resolvedTransactionId.length < 24) {
        try {
          const lookupRes = await api.get('/api/finance/ap/workflow-actions', {
            params: { onlyPending: true },
            headers: { Authorization: `Bearer ${lookupToken}` },
          });
          const actions = safeArray<any>(lookupRes.data);
          const proofActions = actions.filter((row) => {
            const requiredAction = String(row?.required_action || row?.requiredAction || '').toLowerCase();
            const workflowType = String(row?.workflow_type || row?.workflowType || '').toLowerCase();
            return requiredAction === 'present_payment_proof' || workflowType.includes('trust');
          });
          const byExactRef = actions.find((row) => {
            const rowId = String(row?.id || '').trim();
            const txRef = String(row?.transaction_id || row?.transactionId || row?.source_reference || '').trim();
            return rowId === resolvedTransactionId || txRef === resolvedTransactionId;
          });

          const byInvoiceRef = !byExactRef && item.invoiceRef
            ? actions.find((row) => String(row?.invoice_ref || row?.invoiceRef || '').trim() === String(item.invoiceRef).trim())
            : null;

          const byAnyProofAction = !byExactRef && !byInvoiceRef ? proofActions[0] : null;
          const candidate = byExactRef || byInvoiceRef || byAnyProofAction;
          const candidateId = String(candidate?.id || '').trim();
          if (candidateId) {
            resolvedTransactionId = candidateId;
          }
        } catch {
          // Keep original transaction reference when lookup is unavailable.
        }
      }

      let requestRes: any = null;
      let lastRequestError: any = null;
      const requestTokens = [orgTokenForProof, getOrgToken(), personalToken]
        .filter((token): token is string => typeof token === 'string' && token.length > 0)
        .filter((token, index, arr) => arr.indexOf(token) === index);
      for (let attempt = 0; attempt < 3; attempt++) {
        for (const requestToken of requestTokens) {
          try {
            requestRes = await api.post(
              `/api/finance/ap/workflow-actions/${encodeURIComponent(resolvedTransactionId)}/proof-request`,
              {},
              { headers: { Authorization: `Bearer ${requestToken}` } },
            );
            lastRequestError = null;
            break;
          } catch (err: any) {
            lastRequestError = err;
          }
        }
        if (requestRes) {
          break;
        }
        const status = Number(lastRequestError?.response?.status || 0) || 0;
        const isRetryable = status === 404 || status >= 500;
        if (!isRetryable || attempt === 2) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
      }

      // A step that moves no money (for example issuing the receipt) asks for no wallet share:
      // the server says so with 409, and the signed-in step is finished here.
      if (!requestRes && Number(lastRequestError?.response?.status) === 409 && item.requiredAction) {
        const stepToken = requestTokens[0];
        await api.post(
          `/api/finance/ap/workflow-actions/${encodeURIComponent(resolvedTransactionId)}/transition`,
          { transition: String(item.requiredAction), consentTimestamp: new Date().toISOString() },
          {
            headers: {
              Authorization: `Bearer ${stepToken}`,
              'x-idempotency-key': `money-step:${resolvedTransactionId}:${item.requiredAction}`,
            },
          },
        );
        feedback.success('This step is done.', { title: 'Step recorded' });
        setSelectedItem(null);
        return;
      }

      if (!requestRes) {
        throw lastRequestError || new Error('Failed to create AR proof request');
      }

      const requestUrl = requestRes.data?.presentationRequestUrl as string | undefined;
      const requestId = requestRes.data?.requestId as string | undefined;
      if (!requestUrl) {
        throw new Error('AR proof request URL was not returned by server');
      }

      const params = new URLSearchParams({
        request_uri: requestUrl,
        mode: 'ar-collection-consent',
        transactionId: resolvedTransactionId,
        transition: String(item.requiredAction || 'present_payment_proof'),
      });

      if (resolvedOrgTenantId) {
        params.set('orgTenantId', resolvedOrgTenantId);
      }
      if (requestId) {
        params.set('requestId', requestId);
      }

      const running = toRunningActionFromItem(item);
      if (running) upsertRunningAction(running);

      setSelectedItem(null);
      await router.push(`/present?${params.toString()}`);
    } catch (err: any) {
      const status = Number(err?.response?.status || 0) || undefined;
      console.warn('[inbox][ar-collection] open proof failed', {
        transactionId,
        actingOrgTenantId: item.actingOrgTenantId,
        stage: deriveArCollectionFlowStage(item),
        status,
        hasProofRequestId: Boolean(item.proofRequestId),
        hasProofResponseId: Boolean(item.proofResponseId),
      });

      // If a proof request already exists on the item, navigate directly to the present page
      // instead of staying on inbox.
      if (item.proofRequestId) {
        const fallbackParams = new URLSearchParams({
          request_uri: String(item.proofRequestId),
          mode: 'ar-collection-consent',
          transactionId: String(transactionId),
        });
        if (item.actingOrgTenantId) fallbackParams.set('orgTenantId', item.actingOrgTenantId);
        setSelectedItem(null);
        void router.push(`/present?${fallbackParams.toString()}`);
        return;
      }

      // Fall back to the obligations view so the user can resume from there.
      feedback.warn(`${err.response?.data?.message ?? err.message}. Opening the payment steps instead.`, { title: 'Proof of payment not requested' });
      setSelectedItem(null);
      void router.push(buildArCollectionSettlementRoute(item));
    } finally {
      setActionLoading(false);
    }
  };

  const handleOpenRequisitionApproval = async (item: InboxItemData) => {
    if (!item.workflowRequestId) return;
    if (!item.requisitionId) {
      await handleOpenRequisitionDetails(item);
      return;
    }

    setActionLoading(true);
    try {
      if (item.actingOrgTenantId) {
        const switched = await ensureOrgContextForApproval(item.actingOrgTenantId, activeOrgLabel || undefined, 'requisition', undefined, [item.requisitionId, item.workflowRequestId]);
        if (!switched) {
          return;
        }
      }

      const orgToken = getOrgToken();
      if (!orgToken) {
        throw new Error('Organization session is required to generate requisition approval request');
      }

      const requestRes = await api.post(
        `/api/finance/requisitions/${encodeURIComponent(item.requisitionId)}/approval/request`,
        {},
        { headers: { Authorization: `Bearer ${orgToken}` } },
      );

      const requestUrl = requestRes.data?.presentationRequestUrl as string | undefined;
      const requestId = requestRes.data?.requestId as string | undefined;
      if (!requestUrl) {
        throw new Error('Approval request URL was not returned by server');
      }

      const params = new URLSearchParams({
        request_uri: requestUrl,
        mode: 'requisition-approve',
        requisitionId: item.requisitionId,
      });
      if (item.actingOrgTenantId) {
        params.set('orgTenantId', item.actingOrgTenantId);
      }
      if (requestId) {
        params.set('requestId', requestId);
      }

      upsertRunningAction({
        id: `requisition:${item.workflowRequestId}`,
        type: 'requisition',
        title: item.title || 'Requisition approval',
        description: item.description,
        route: `/present?${params.toString()}`,
        refId: item.workflowRequestId,
        orgTenantId: item.actingOrgTenantId,
        status: 'active',
      });

      setSelectedItem(null);
      setDecisionReason('');
      await router.push(`/present?${params.toString()}`);
    } catch (err: any) {
      // Keep finance requisition view available as fallback when OID4VP request setup fails.
      await handleOpenRequisitionDetails(item);
      feedback.fromError(err, { title: 'Could not open the approval', retry: () => void handleOpenRequisitionApproval(item) });
    } finally {
      setActionLoading(false);
    }
  };

  /**
   * Confirm a step any workflow is waiting at by sharing the acting person's staff card.
   * The step names itself, so a workflow added later needs no new screen here.
   */
  const handleOpenWorkflowStep = async (item: InboxItemData) => {
    const runId = normalizeRunId(item.workflowRunId);
    const stage = String(item.stageAction || '').toLowerCase();
    if (!runId || !stage) return;
    setActionLoading(true);
    try {
      if (item.actingOrgTenantId) {
        const switched = await ensureOrgContextForApproval(item.actingOrgTenantId, item.ownerDisplayName, 'request', undefined, [runId]);
        if (!switched) return;
      }
      const orgToken = getOrgToken();
      if (!orgToken) throw new Error('Open the organization first, then try again.');
      const requestRes = await api.post(
        `/workflows/runs/${encodeURIComponent(runId)}/proof/request`,
        { stage },
        { headers: { Authorization: `Bearer ${orgToken}` } },
      );
      const requestUrl = requestRes.data?.presentationRequestUrl as string | undefined;
      if (!requestUrl) throw new Error('This step could not be prepared. Try again.');
      const params = new URLSearchParams({
        request_uri: requestUrl,
        mode: 'workflow-step',
        workflowRunId: runId,
        stage,
        ...(requestRes.data?.fallbackPresentationRequestUrl
          ? { fallback_request_uri: String(requestRes.data.fallbackPresentationRequestUrl) }
          : {}),
      });
      if (item.actingOrgTenantId) params.set('orgTenantId', item.actingOrgTenantId);
      if (requestRes.data?.requestId) params.set('requestId', String(requestRes.data.requestId));
      upsertRunningAction({
        id: `step:${runId}:${stage}`,
        type: 'proof',
        title: item.title || 'Step waiting for you',
        description: item.description,
        route: `/present?${params.toString()}`,
        refId: runId,
        orgTenantId: item.actingOrgTenantId,
        status: 'active',
      });
      setSelectedItem(null);
      setDecisionReason('');
      await router.push(`/present?${params.toString()}`);
    } catch (err: any) {
      feedback.fromError(err, { title: 'Could not open this step', retry: () => void handleOpenWorkflowStep(item) });
    } finally {
      setActionLoading(false);
    }
  };

  /**
   * An organisation request opens like a job: ask to switch, then the organisation's Requests
   * screen shows its steps, Details and History, and the Approve and Decline buttons.
   */
  const handleOpenPlatformRequest = async (item: InboxItemData) => {
    if (!item.platformRequestId) return;
    const orgTenantId = item.actingOrgTenantId || item.ownerOrgTenantId;
    setActionLoading(true);
    try {
      if (orgTenantId) {
        const switched = await ensureOrgContextForApproval(orgTenantId, item.ownerDisplayName || activeOrgLabel || undefined, 'request', {
          title: item.title || getInboxDisplayTitle(item),
          step: item.requestDecision?.stageLabel || (item.status === 'pending' ? 'Review and decide' : undefined),
          explanation: 'You see every step, who does it and the history there, then approve or decline.',
        }, [item.platformRequestId, item.workflowRequestId]);
        if (!switched) return;
      }
      // Stays up across the move; the Requests screen takes it down once the request is drawn.
      blockScreen({ key: 'open-request', title: 'Opening the request…', detail: item.title || getInboxDisplayTitle(item) || 'Loading its steps.' });
      setSelectedItem(null);
      setDecisionReason('');
      await router.push(`/requests?request=${encodeURIComponent(item.platformRequestId)}`);
    } catch (err: any) {
      unblockScreen('open-request');
      feedback.fromError(err, { title: 'Could not open the request', retry: () => void handleOpenPlatformRequest(item) });
    } finally {
      setActionLoading(false);
    }
  };

  const handleOpenFieldRun = async (item: InboxItemData) => {
    const runId = normalizeRunId(item.workflowRunId);
    if (!runId) {
      feedback.warn('This job is not ready yet. Refresh and try again.', { title: 'Run ID Missing' });
      return;
    }

    // Never open a job page without the organisation it belongs to: the page would have no
    // organisation context and bounce the person away from it.
    const jobOrgId = item.ownerOrgTenantId || item.actingOrgTenantId;
    if (!jobOrgId) {
      feedback.warn('This job card is not linked to its organisation yet. Refresh your inbox and try again.', { title: 'Job not linked' });
      return;
    }

    setActionLoading(true);
    const step = stepRequiredLabel(item);
    try {
      const switched = await ensureOrgContextForApproval(jobOrgId, item.ownerDisplayName || activeOrgLabel || undefined, 'job', {
        title: item.title || getInboxDisplayTitle(item),
        step,
        explanation: fieldStepExplanation(step),
      }, [runId]);
      if (!switched) return;

      const running = toRunningActionFromItem(item);
      if (running) upsertRunningAction(running);

      // Stays up across the move to the Jobs screen, which takes it down once it is drawing the job.
      blockScreen({ key: 'open-job', title: 'Opening the job…', detail: item.title || getInboxDisplayTitle(item) || 'Loading the job and its steps.' });
      setSelectedItem(null);
      setDecisionReason('');
      await router.push(`/finance?tab=field&runId=${encodeURIComponent(runId)}&orgTenantId=${encodeURIComponent(jobOrgId)}`);
    } catch (err: any) {
      unblockScreen('open-job');
      feedback.fromError(err, { title: 'Could not open the job', retry: () => void handleOpenFieldRun(item) });
    } finally {
      setActionLoading(false);
    }
  };

  /** The organisation marks a worker's safety hold resolved straight from its inbox card. */
  const handleResolveSafetyHoldFromInbox = async (item: InboxItemData) => {
    const runId = normalizeRunId(item.workflowRunId);
    const holdId = String(item.holdId || '');
    const note = decisionReason.trim();
    if (!runId || !holdId) return;
    if (!note) {
      feedback.warn('Write a short note on how the issue was sorted before you mark it resolved.', { title: 'Say what was done' });
      return;
    }
    setActionLoading(true);
    try {
      if (item.ownerOrgTenantId) {
        const switched = await ensureOrgContextForApproval(item.ownerOrgTenantId, item.ownerDisplayName || activeOrgLabel || undefined, 'job', undefined, [runId]);
        if (!switched) return;
      }
      const orgToken = getOrgToken();
      if (!orgToken) throw new Error('Open the organization first, then try again.');
      await api.post(
        `/workflows/runs/${encodeURIComponent(runId)}/holds/${encodeURIComponent(holdId)}/resolve`,
        { note },
        { headers: { Authorization: `Bearer ${orgToken}`, 'x-idempotency-key': `safety-hold-resolve:${runId}:${holdId}` } },
      );
      feedback.success('The worker has been told to redo the safety check.', { title: 'Issue marked resolved' });
      setDecisionReason('');
      setSelectedItem(null);
      dismissItem(item.id);
    } catch (err: any) {
      const status = err.response?.status;
      const message = err.response?.data?.error || err.response?.data?.message || err.message;
      feedback.error(message, { title: status === 403 ? 'You cannot resolve this hold' : 'Could not mark it resolved' });
    } finally {
      setActionLoading(false);
    }
  };

  const activeItems = items.filter((item) => !isDeleted(item));
  const pendingCount = activeItems.filter((i) => i.status === 'pending' && !isArchived(i)).length;
  const countReady = inboxQuery.isFetched && !inboxQuery.isPlaceholderData;
  useEffect(() => {
    if (countReady) publishInboxCount(scope, pendingCount);
  }, [countReady, publishInboxCount, scope, pendingCount]);

  // Read marks and "last seen" live on the server, so an item opened on another device is not new here.
  useEffect(() => {
    knownKeysRef.current = null;
    setArrivals(0);
    setLastSeenSnapshot(null);
    const target = inboxReadTarget();
    if (!target) return undefined;
    let cancelled = false;
    api.get('/api/wallet/credentials/inbox-read-state', {
      params: { scope: target.scope },
      headers: { Authorization: 'Bearer ' + target.token },
    }).then((res) => {
      if (cancelled) return;
      const keys = safeArray(res.data?.readKeys).filter((key: unknown): key is string => typeof key === 'string');
      if (keys.length) {
        setMetaState((prev) => ({ ...prev, read: { ...prev.read, ...Object.fromEntries(keys.map((key) => [key, true])) } }));
      }
      setLastSeenSnapshot(typeof res.data?.lastSeenAt === 'string' ? res.data.lastSeenAt : null);
      postInboxReadState({ lastSeenAt: new Date().toISOString() });
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [scope]);

  useEffect(() => { setVisibleLimit(30); }, [filter, attention, scope]);

  // Items that arrive while the person is scrolled down: a pill offers to jump back to the top.
  useEffect(() => {
    if (inboxQuery.isPlaceholderData) return;
    const keys = new Set(items.map(getInboxItemKey));
    const known = knownKeysRef.current;
    knownKeysRef.current = keys;
    if (!known) return;
    let fresh = 0;
    keys.forEach((key) => { if (!known.has(key)) fresh += 1; });
    if (fresh > 0 && (listScrollRef.current?.scrollTop ?? 0) > 80) setArrivals((count) => count + fresh);
  }, [items, inboxQuery.isPlaceholderData]);
  const expiredCount = items.filter(isExpiredItem).length;
  // Mutually distinct focused Inbox tabs: Jobs, Requests, Cards & receipts, Updates (no mixed "All kinds").
  const focusedTabForItem = (item: InboxItemData): FocusedInboxTabKey => {
    if (item.sourceType === 'workflow_update') return 'updates';
    const requestType = String(item.workflowRequestType || '').toLowerCase();
    const module = String(item.module || '').toLowerCase();
    const classification = classifyBusinessCentre({ requestType, workflowType: module });
    const isPeople = classification.centre === 'people' || isPeopleRequestType(requestType);
    if (!isPeople && (classification.centre === 'field_jobs' || module === 'field' || Boolean(item.workflowRunId))) {
      return 'jobs';
    }
    if (
      item.itemType === 'receipt_offer'
      || item.itemType === 'credential_offer'
      || item.itemType === 'ar_collection'
      || item.itemType === 'payment_link'
      || item.itemType === 'invoice_offer'
      || requestType === 'ar_collection'
      || item.sourceType === 'platform_identity'
      || item.sourceType === 'org_employee'
      || item.sourceType === 'workflow_vc_offer'
    ) {
      return 'cards_receipts';
    }
    if (
      item.workflowRequestId
      || item.platformRequestId
      || isPeople
      || classification.centre === 'purchases'
      || module === 'requisitions'
      || Boolean(item.requisitionId)
      || classification.centre === 'school_fees'
      || requestType === 'ap_workflow'
      || (module === 'approvals' && Boolean(item.transactionId))
      || (classification.centre === 'commerce' && (/rtc|cash[-_ ]?counter|counter[-_ ]?sale/.test(requestType) || module === 'cash_counter'))
      || item.sourceType === 'staff_document'
    ) {
      return 'requests';
    }
    return 'updates';
  };

  const liveItems = activeItems.filter((item) => !isArchived(item) && !isExpiredItem(item));
  const runningJobSources: RunningJobSource[] = [];
  for (const item of liveItems) {
    if (focusedTabForItem(item) !== 'jobs') continue;
    const runId = normalizeRunId(item.workflowRunId);
    if (!runId) continue;
    runningJobSources.push({
      runId,
      title: getInboxDisplayTitle(item) || item.title || 'Field job',
      subtitle: item.description,
      status: item.status === 'completed' || item.status === 'rejected' ? 'completed' : 'paused',
      workflowStage: item.workflowStage,
      pauseReason: item.pauseReason,
      needsYou: itemNeedsAction(item),
      actionLabel: itemNeedsAction(item) ? (getInboxPrimaryActionLabel(item) || 'Continue') : 'Open job',
      updatedAt: item.createdAt,
      orgTenantId: item.ownerOrgTenantId || item.actingOrgTenantId,
      itemId: item.id,
    });
  }
  const recordStates = useJobRecordStates(
    getOrgToken() ? operationsApi(resolveMobileApiBaseUrl(), getOrgToken()) : null,
    runningJobSources.map((source) => source.runId),
  );
  const runningJobs = buildRunningJobCards(
    runningJobSources.map((source) => ({ ...source, records: recordStates[source.runId] })),
    feptStages,
  );

  const tabCounts: Partial<Record<FocusedInboxTabKey, number>> = {
    jobs: 0,
    requests: 0,
    cards_receipts: 0,
    updates: 0,
    archived: activeItems.filter((item) => isArchived(item)).length,
  };
  for (const item of liveItems) {
    const tab = focusedTabForItem(item);
    tabCounts[tab] = (tabCounts[tab] ?? 0) + 1;
  }
  const capabilityFlags = getWorkflowCapabilityFlags(activeTemplates);
  const orgKinds = (readOrgProfile()?.kinds || []) as string[];
  const inboxTabs = visibleFocusedInboxTabs({
    flags: capabilityFlags,
    orgKinds,
    counts: tabCounts,
    runningJobsCount: runningJobs.length,
  });
  const recommendedTab = defaultInboxTab(inboxTabs, tabCounts, runningJobs.length);

  const hiddenActiveFilter = !inboxTabs.includes(filter);

  useEffect(() => {
    if (hiddenActiveFilter) {
      setFilter(recommendedTab);
    } else if (!userPickedTabRef.current && !explicitFilterTab && liveItems.length > 0 && filter !== recommendedTab) {
      setFilter(recommendedTab);
    }
  }, [hiddenActiveFilter, recommendedTab, explicitFilterTab, liveItems.length, filter]);

  const isItemRead = (item: InboxItemData) => item.isRead === true || Boolean(metaState.read[getInboxItemKey(item)]);
  const itemAttention = (item: InboxItemData): InboxAttention =>
    inboxAttention({ status: item.status, isRead: isItemRead(item), archived: isArchived(item) });

  const priorityRank: Record<string, number> = { high: 0, medium: 1, low: 2 };
  const filteredItems = activeItems.filter((item) => {
    if (filter === 'archived') return isArchived(item);
    // Filed on its own because it expired: shown under Archived only, like a replaced card.
    if (isExpiredItem(item)) return false;
    if (focusedTabForItem(item) !== filter) return false;
    if (isArchived(item)) return attention === 'done' || attention === 'all';
    return matchesInboxAttention(itemAttention(item), attention);
  }).sort((a, b) => {
    const createdDiff = inboxItemTime(b) - inboxItemTime(a);
    if (createdDiff !== 0) return createdDiff;

    const priorityDiff = (priorityRank[a.priority] ?? 99) - (priorityRank[b.priority] ?? 99);
    if (priorityDiff !== 0) return priorityDiff;

    return String(a.title).localeCompare(String(b.title));
  });

  const attentionCounts = activeItems.reduce(
    (counts, item) => {
      if (filter !== 'archived' && isExpiredItem(item)) return counts;
      if (filter !== 'archived' && focusedTabForItem(item) !== filter) return counts;
      if (filter === 'archived' && !isArchived(item)) return counts;
      counts[itemAttention(item)] += 1;
      return counts;
    },
    { new: 0, opened: 0, done: 0 } as Record<InboxAttention, number>,
  );

  // One list, newest first. Steps of the same job stay together and sit where their newest step is.
  const groupedEntries = groupInboxItems(filteredItems);
  const pinActions = filter !== 'archived' && attention !== 'done';
  const fullFeed = buildInboxFeed(groupedEntries, {
    keyOf: groupedEntryKey,
    timeOf: groupedEntryTime,
    needsAction: pinActions ? (entry) => groupedEntryItems(entry).some(itemNeedsAction) : undefined,
    lastSeenAt: lastSeenSnapshot,
  });
  const feed: typeof fullFeed = [];
  let shownEntries = 0;
  for (const entry of fullFeed) {
    if (entry.kind === 'item') {
      if (shownEntries >= visibleLimit) break;
      shownEntries += 1;
    }
    feed.push(entry);
  }
  while (feed.length && feed[feed.length - 1].kind !== 'item') feed.pop();
  let jobAlertKey = '';
  let jobAlertPractice = false;
  for (const entry of feed) {
    if (entry.kind !== 'item') continue;
    const item = entry.item.type === 'standalone' ? entry.item.data : entry.item.data.primaryItem;
    const title = String(item.title || '');
    const actionable = isActionableJobAlertRow({
      title,
      isNew: itemAttention(item) === 'new',
      isRecordOffer: item.itemType === 'credential_offer' || item.sourceType === 'workflow_vc_offer',
      isJobUpdate: item.sourceType === 'workflow_update',
      isActionableJobStep:
        item.status === 'pending' &&
        (item.sourceType === 'workflow_stage_action' || item.module === 'field' || title.startsWith('Practice')),
    });
    if (!actionable) continue;
    jobAlertKey = getInboxItemKey(item);
    jobAlertPractice = title.startsWith('Practice');
    break;
  }
  useEffect(() => {
    if (!jobAlertKey || selectedItem) return;
    glowOnce(`job-alert:${jobAlertKey}`, [jobAlertHighlight(jobAlertPractice)]);
  }, [jobAlertKey, jobAlertPractice, selectedItem]);
  const hiddenEntries = groupedEntries.length - shownEntries;
  const newInView = filteredItems.filter((item) => itemAttention(item) === 'new');
  const markAllRead = () => {
    const keys = Array.from(new Set(newInView.map(getInboxItemKey)));
    if (!keys.length) return;
    const marked = new Set(keys);
    setMetaState((prev) => ({ ...prev, read: { ...prev.read, ...Object.fromEntries(keys.map((key) => [key, true])) } }));
    setItems((prev) => prev.map((entry) => (marked.has(getInboxItemKey(entry)) ? { ...entry, isRead: true } : entry)));
    for (let i = 0; i < keys.length; i += 500) postInboxReadState({ readKeys: keys.slice(i, i + 500) });
  };
  const kindLabelOf = (_item: InboxItemData) => undefined;
  const handleOpenRunningJob = (job: RunningJobCard) => {
    dismissHighlight();
    const matching = liveItems.find(
      (item) => normalizeRunId(item.workflowRunId) === job.runId && itemNeedsAction(item),
    ) || liveItems.find((item) => normalizeRunId(item.workflowRunId) === job.runId);
    if (matching) {
      openInboxItem(matching);
      return;
    }
    const orgPart = job.orgTenantId ? `&orgTenantId=${encodeURIComponent(job.orgTenantId)}` : '';
    void router.push(`/finance?tab=field&runId=${encodeURIComponent(job.runId)}${orgPart}`);
  };
  const jumpToTop = () => {
    listScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    setArrivals(0);
  };

  return (
    <AppShellMobile inboxCount={pendingCount}>
      <Stack gap="md" px="md" pt="md">
        <Group justify="space-between" align="center">
          <Box>
            <Title order={3} data-tour="inbox">Inbox</Title>
            <Text size="sm" c="dimmed">
              {attentionCounts.new > 0
                ? `${attentionCounts.new} new`
                : pendingCount > 0
                  ? `${pendingCount} still waiting`
                  : 'Nothing new'}
            </Text>
            <Text size="xs" c="dimmed" mt={4}>
              {onlineReady ? (online ? 'Online' : 'Offline') : 'Checking connection'}
              {syncMetaReady ? ` · ${formatFreshnessLabel(syncMeta.lastSyncAt)}` : ''}
              {syncEngineState.isSyncing ? ' · Syncing' : ''}
            </Text>
            {!!syncMeta.lastError && (
              <Text size="xs" c="red">Sync pending retry</Text>
            )}
          </Box>
          <Group gap="xs">
            {filter === 'archived' && expiredCount > 0 && (
              <Button variant="subtle" color="gray" size="xs" leftSection={<IconTrash size={14} />} onClick={clearExpired}>
                Clear {expiredCount} expired
              </Button>
            )}
            <ActionIcon
              variant="subtle"
              color="gray"
              size="lg"
              aria-label="Refresh inbox"
              onClick={() => {
                setManualRefresh(true);
                void syncAndFetch().finally(() => setManualRefresh(false));
              }}
              loading={manualRefresh}
            >
              <IconRefresh size={18} />
            </ActionIcon>
          </Group>
        </Group>

        <InboxGettingStarted
            refreshKey={pendingCount}
            onShowIdentityCard={() => {
              const card = items.find((item) => item.sourceType === 'platform_identity' && item.status === 'pending');
              if (card) openInboxItem(card);
              else void syncAndFetch();
            }}
          />

        <RunningJobsStrip compact jobs={runningJobs} onOpenJob={handleOpenRunningJob} />

        {filter !== 'archived' && (
          <SegmentedControl
            fullWidth
            value={attention}
            onChange={(value) => setAttention((value as InboxAttentionFilter) || 'all')}
            data={INBOX_ATTENTION_FILTERS.map((entry) => ({
              value: entry.value,
              label: entry.value === 'all' ? entry.label : `${entry.label}${attentionCounts[entry.value] ? ` ${attentionCounts[entry.value]}` : ''}`,
            }))}
          />
        )}

        {filter !== 'archived' && newInView.length > 0 && (
          <Group justify="space-between" align="center" gap="xs">
            <Text size="xs" c="dimmed">{newInView.length} new {newInView.length === 1 ? 'item' : 'items'}</Text>
            <Button size="compact-xs" variant="subtle" color="gray" leftSection={<IconCheck size={12} />} onClick={markAllRead}>
              Mark all read
            </Button>
          </Group>
        )}

        <Tabs
          value={filter}
          onChange={(v) => {
            if (!v) return;
            userPickedTabRef.current = true;
            setFilter(v as FocusedInboxTabKey);
          }}
        >
          <Tabs.List>
            {inboxTabs.map((tab) => {
              const count = tabCounts[tab] ?? 0;
              return (
                <Tabs.Tab
                  key={tab}
                  value={tab}
                  rightSection={count > 0 ? (
                    <Badge size="sm" radius="xl" px={6} variant={filter === tab ? 'filled' : 'light'} color="credentis">
                      {count > 99 ? '99+' : count}
                    </Badge>
                  ) : undefined}
                >
                  {FOCUSED_INBOX_TAB_LABELS[tab]}
                </Tabs.Tab>
              );
            })}
          </Tabs.List>
        </Tabs>
        {SHOW_REQUEST_MENUS && (
          <Button
            variant="subtle"
            justify="flex-start"
            onClick={() => router.push(getContextMode() === 'org' ? '/requests' : '/my-requests')}
          >
            {getContextMode() === 'org' ? 'Requests' : 'My requests'}
          </Button>
        )}
        <Divider />

        {error && <ErrorAlert message={error} />}
        {otherInboxItem && (
          <Alert color="blue" variant="light" icon={<IconShieldCheck size={16} />} withCloseButton onClose={() => setOtherInboxItem(null)}>
            {otherInboxItem.target === 'personal' ? (
              <Stack gap={8}>
                <Text size="sm">This card is in your personal inbox, not the organisation inbox. Steps you are chosen for arrive there.</Text>
                <Button size="xs" variant="light" onClick={() => openPersonalInboxItem(otherInboxItem.itemId)}>Open my personal inbox</Button>
              </Stack>
            ) : (
              <Text size="sm">This card is in your organisation inbox. Switch to the organisation from the menu to open it.</Text>
            )}
          </Alert>
        )}

        {filter !== 'archived' && attention === 'done' && (
          <Group justify="space-between" align="center" wrap="nowrap" gap="xs">
            <Text size="xs" c="dimmed">Keep finished items for</Text>
            <SegmentedControl
              size="xs"
              value={String(doneDays)}
              disabled={doneDaysSaving}
              onChange={(value) => { void saveDoneDays(Number(value)); }}
              data={[
                { value: '7', label: '7 days' },
                { value: '30', label: '30 days' },
                { value: '90', label: '90 days' },
              ]}
            />
          </Group>
        )}

        {firstLoad ? (
          <ListSkeleton rows={5} label="Loading your inbox" />
        ) : filteredItems.length === 0 ? (
          <Stack gap="xs">
          <EmptyState
            icon={<IconInbox size={28} />}
            art={attention === 'opened' || attention === 'done' ? undefined : <LottiePlayer kind="empty_inbox" size={104} />}
            title={attention === 'new' ? 'Nothing new' : attention === 'opened' ? 'Nothing opened' : attention === 'done' ? 'Nothing finished' : 'All caught up'}
            description={
              attention === 'new'
                ? 'Items you have already opened are under Opened. Finished ones are under Done.'
                : attention === 'opened'
                  ? 'Open a new item and it stays here until you finish it.'
                  : attention === 'done'
                    ? `Steps you finished, cards you added and jobs that closed in the last ${doneDays} days show up here.`
                    : `Nothing is waiting for you. Finished items stay for ${doneDays} days.`
            }
          />
          {emptyInboxHint(attention, attentionCounts.done) && (
            <Button variant="light" color="credentis" size="sm" onClick={() => setAttention('done')}>
              {emptyInboxHint(attention, attentionCounts.done)} Show Done
            </Button>
          )}
          </Stack>
        ) : (
          <Box style={{ position: 'relative' }}>
            {arrivals > 0 && (
              <Button
                size="xs"
                radius="xl"
                color="blue"
                onClick={jumpToTop}
                style={{ position: 'absolute', top: 8, left: '50%', transform: 'translateX(-50%)', zIndex: 2, boxShadow: '0 2px 8px rgba(0,0,0,0.25)' }}
              >
                ↑ {arrivals} new
              </Button>
            )}
          <Box
            ref={listScrollRef}
            onScroll={(event) => { if (arrivals > 0 && event.currentTarget.scrollTop < 40) setArrivals(0); }}
            style={{
              maxHeight: '72svh',
              overflowY: 'auto',
              paddingRight: 4,
              WebkitOverflowScrolling: 'touch',
            }}
          >
            <Stack gap="xs">
              {feed.map((entry) => {
                if (entry.kind === 'pinned-head') {
                  return (
                    <Group key={entry.key} gap={6} mt={4}>
                      <Text size="sm" fw={500}>{entry.label}</Text>
                      <Text size="sm" c="dimmed">{entry.total}</Text>
                      {entry.total > entry.shown && (
                        <Text size="xs" c="dimmed">newest {entry.shown} shown here</Text>
                      )}
                    </Group>
                  );
                }
                if (entry.kind === 'day') {
                  return <Text key={entry.key} size="xs" fw={700} c="dimmed" tt="uppercase" mt="sm">{entry.label}</Text>;
                }
                if (entry.kind === 'seen-divider') {
                  return <Divider key={entry.key} my={4} label={entry.label} labelPosition="center" />;
                }
                const unit = entry.item;
                const rowKey = `${entry.pinned ? 'pin:' : ''}${entry.key}`;
                if (unit.type === 'standalone') {
                  const alert = jobAlertKey && getInboxItemKey(unit.data) === jobAlertKey;
                  const row = (
                    <InboxItem
                      key={rowKey}
                      item={unit.data}
                      kindLabel={kindLabelOf(unit.data)}
                      attention={itemAttention(unit.data)}
                      onClick={openInboxItem}
                    />
                  );
                  if (alert) {
                    return <div key={rowKey} data-tour={jobAlertPractice ? 'practice-card' : 'job-alert'}>{row}</div>;
                  }
                  // The welcome screen's card flies into this row.
                  return unit.data.sourceType === 'platform_identity' && unit.data.status === 'pending'
                    ? <div key={rowKey} {...{ [CARD_TARGET_ATTR]: 'identity' }} style={{ borderRadius: 16 }}>{row}</div>
                    : row;
                }
                return (
                  <WorkflowGroupRow
                    key={rowKey}
                    group={unit.data}
                    attention={itemAttention(unit.data.primaryItem)}
                    attentionOf={itemAttention}
                    kindLabel={kindLabelOf(unit.data.primaryItem)}
                    tour={jobAlertKey && getInboxItemKey(unit.data.primaryItem) === jobAlertKey ? (jobAlertPractice ? 'practice-card' : 'job-alert') : undefined}
                    isExpanded={expandedGroupKey === rowKey}
                    onToggleExpand={() => setExpandedGroupKey((prev) => (prev === rowKey ? null : rowKey))}
                    onItemClick={openInboxItem}
                  />
                );
              })}
              {hiddenEntries > 0 && (
                <Button variant="light" color="credentis" onClick={() => setVisibleLimit((limit) => limit + 30)}>
                  Show {Math.min(30, hiddenEntries)} more ({hiddenEntries} older)
                </Button>
              )}
            </Stack>
          </Box>
          </Box>
        )}

      </Stack>

      <BottomSheet
        opened={!!selectedItem} onClose={() => { setSelectedItem(null); setDecisionReason(''); setNextStepValues({}); setReceiptProof(null); }}
        title={selectedItem?.title ?? ''}
      >
        {selectedItem && (() => {
          // A request card reads like a job step card: a short summary here, the steps and the
          // decision in the organisation after the switch.
          const requestFirst = Boolean(selectedItem.platformRequestId && (selectedItem.authToken || getPersonalWalletToken() || getWalletToken()))
          const fieldJob = selectedItem.module === 'field' && Boolean(selectedItem.workflowRunId)
          const orgRequestCard = selectedItem.module === 'approvals' && Boolean(selectedItem.platformRequestId) && !selectedItem.platformNextStep
          const openRequestButton = orgRequestCard && !isExpiredItem(selectedItem) ? (
            <Button
              fullWidth
              size="lg"
              radius="xl"
              color="teal"
              leftSection={<IconFileText size={20} />}
              loading={actionLoading}
              onClick={() => void handleOpenPlatformRequest(selectedItem)}
            >
              {selectedItem.status === 'pending' && selectedItem.requestDecision?.canAct !== false ? 'Review and decide' : 'Open request'}
            </Button>
          ) : null
          const actionArea = (
            <>
              {isExpiredItem(selectedItem) ? (
              <Stack gap="xs" mt="sm">
                <Text size="sm" c="dimmed" fw={500}>This expired, so it was filed under Archived. It can no longer be accepted.</Text>
                <Button fullWidth size="lg" color="gray" variant="light" leftSection={<IconTrash size={18} />} onClick={() => handleAction('dismiss')}>
                  Remove
                </Button>
              </Stack>
            ) : selectedItem.status === 'pending' && (
              <Stack gap="xs" mt="sm">
                {/* Signing context banner for org workflow actions (matrix §20.5) */}
                {selectedItem.itemType === 'workflow' && canOrgAction && activeOrgLabel && orgRoleClaim && (
                  <Alert
                    icon={<IconShieldCheck size={16} />}
                    color="blue"
                    variant="light"
                    radius="md"
                    title={`Signing as ${activeOrgLabel} — ${orgRoleClaim}`}
                  >
                    This approval will be recorded against your org role. Ensure you have authority to act.
                  </Alert>
                )}

                {/* Holder actions: accept offers / save receipts — always visible */}
                {(selectedItem.itemType === 'credential_offer' || selectedItem.itemType === 'receipt_offer' || selectedItem.itemType === 'invoice_offer') && (
                  <>
                    <OfferReviewCard
                      kind={selectedItem.itemType}
                      title={selectedItem.title}
                      description={selectedItem.description}
                      issuerName={selectedItem.ownerDisplayName}
                      issuerLogoUrl={selectedItem.ownerLogoUrl}
                      savesTo={selectedItem.authContext === 'org' ? 'org' : 'personal'}
                      orgLabel={activeOrgLabel || undefined}
                    />
                    <Button fullWidth size="lg" color="green" leftSection={<IconCheck size={18} />} loading={actionLoading} onClick={() => handleAction('approve')}>
                      {selectedItem.itemType === 'receipt_offer' ? 'Save receipt' : selectedItem.itemType === 'invoice_offer' ? 'Accept and pay' : 'Accept card'}
                    </Button>
                    {selectedItem.itemType === 'credential_offer' && (
                      <Button fullWidth size="lg" color="red" variant="light" leftSection={<IconX size={18} />} loading={actionLoading} onClick={() => handleAction('reject')}>
                        Decline
                      </Button>
                    )}
                    {selectedItem.itemType === 'invoice_offer' && (
                      <Button fullWidth size="lg" color="red" variant="light" leftSection={<IconX size={18} />} loading={actionLoading} onClick={() => handleAction('reject')}>
                        Dismiss
                      </Button>
                    )}
                  </>
                )}

                {selectedItem.itemType === 'payment_link' && (
                  <Button
                    fullWidth
                    size="lg"
                    color="teal"
                    leftSection={<IconCheck size={18} />}
                    loading={actionLoading}
                    onClick={() => handleAction('approve')}
                  >
                    Pay now
                  </Button>
                )}

                {selectedItem.itemType === 'ar_collection' && (
                  <>
                    {/* Counterparty identity header — replaces raw IDs with friendly org name */}
                    {(selectedItem.counterpartyOrgName || selectedItem.ownerDisplayName) && (
                      <Paper p="sm" radius="md" withBorder>
                        <Group gap="sm" wrap="nowrap">
                          <Box
                            style={{
                              width: 36,
                              height: 36,
                              borderRadius: 10,
                              display: 'grid',
                              placeItems: 'center',
                              background: '#e0f2fe',
                              fontWeight: 700,
                              fontSize: 15,
                              color: '#0284c7',
                              flexShrink: 0,
                            }}
                          >
                            {String(selectedItem.counterpartyOrgName || selectedItem.ownerDisplayName || '').charAt(0).toUpperCase()}
                          </Box>
                          <Box>
                            <Text fw={700} size="sm">
                              {selectedItem.counterpartyOrgName || selectedItem.ownerDisplayName}
                            </Text>
                            <Text size="xs" c="dimmed">
                              {selectedItem.amount != null
                                ? `Requesting ${selectedItem.currency || 'USD'} ${selectedItem.amount}`
                                : 'Collection request'}
                            </Text>
                          </Box>
                        </Group>
                      </Paper>
                    )}
                    {selectedItem.proofRequestId ? (
                      <Button
                        fullWidth
                        size="lg"
                        color="indigo"
                        leftSection={<IconShieldCheck size={18} />}
                        loading={actionLoading}
                        onClick={() => handleAction('approve')}
                      >
                        Resume AR Consent Proof
                      </Button>
                    ) : null}
                    <Button
                      fullWidth
                      size="lg"
                      color="teal"
                      leftSection={<IconCheck size={18} />}
                      loading={actionLoading}
                      onClick={() => handleAction('approve')}
                    >
                      {selectedItem.requiredAction === 'present_payment_proof' ? 'Start AR Consent Proof' : 'Continue AR Settlement'}
                    </Button>
                    <Button
                      fullWidth
                      size="lg"
                      color="gray"
                      variant="light"
                      loading={actionLoading}
                      onClick={() => {
                        if (selectedItem.requiredAction === 'present_payment_proof') {
                          const orgQ = selectedItem.actingOrgTenantId
                            ? `?orgTenantId=${encodeURIComponent(selectedItem.actingOrgTenantId)}`
                            : '';
                          router.push(`/finance/my-ar-obligations${orgQ}`);
                          return;
                        }
                        router.push(buildArCollectionSettlementRoute(selectedItem));
                      }}
                    >
                      View What I Owe
                    </Button>
                  </>
                )}

                {/* Workflow actions: field task execution must be available to assignees,
                    while org-role gating still applies to org approval actions. */}
                {selectedItem.itemType === 'workflow' && selectedItem.platformNextStep && (
                  <>
                    {selectedItem.platformNextStep.hint && (
                      <Text size="sm" c="dimmed">{selectedItem.platformNextStep.hint}</Text>
                    )}
                    {selectedItem.platformNextStep.fields.map((field) =>
                      field.type === 'image' ? (
                        <ReceiptProofField
                          key={field.name}
                          label={field.label}
                          hint={field.hint}
                          required={field.required}
                          value={receiptProof}
                          onChange={setReceiptProof}
                        />
                      ) : field.type === 'number' ? (
                        <NumberInput
                          key={field.name}
                          label={field.label}
                          required={field.required}
                          min={0}
                          value={nextStepValues[field.name] as number | undefined}
                          onChange={(value) => setNextStepValues((current) => ({ ...current, [field.name]: value }))}
                        />
                      ) : (
                        <TextInput
                          key={field.name}
                          label={field.label}
                          required={field.required}
                          value={String(nextStepValues[field.name] ?? '')}
                          onChange={(event) => {
                            const next = event.currentTarget.value;
                            setNextStepValues((current) => ({ ...current, [field.name]: next }));
                          }}
                        />
                      ),
                    )}
                    <Button
                      fullWidth
                      size="lg"
                      color="teal"
                      leftSection={<IconCheck size={18} />}
                      loading={actionLoading}
                      onClick={() => handleAction('approve')}
                    >
                      {selectedItem.platformNextStep.label}
                    </Button>
                  </>
                )}
                {selectedItem.itemType === 'workflow' && !selectedItem.platformNextStep && (
                  <>
                    {orgRequestCard && selectedItem.requestDecision && !selectedItem.requestDecision.canApprove && !selectedItem.requestDecision.canReject && (
                      <Alert color="blue" variant="light" icon={<IconShieldCheck size={16} />}>
                        {requestDecisionBlockText(selectedItem.requestDecision)}
                      </Alert>
                    )}
                    {!orgRequestCard && selectedItem.module === 'approvals' && !isRequisitionApproval(selectedItem) && !isWorkflowStepCard(selectedItem) && (
                      selectedItem.requestDecision && !selectedItem.requestDecision.canApprove && !selectedItem.requestDecision.canReject ? (
                        <Alert color="blue" variant="light" icon={<IconShieldCheck size={16} />}>
                          {requestDecisionBlockText(selectedItem.requestDecision)}
                        </Alert>
                      ) : (
                        selectedItem.requestDecision?.canReject !== false && (
                          <Textarea
                            label="Decision Reason"
                            placeholder="Explain why you are declining this request"
                            minRows={2}
                            autosize
                            value={decisionReason}
                            onChange={(e) => setDecisionReason(e.currentTarget.value)}
                          />
                        )
                      )
                    )}
                    {selectedItem.module === 'approvals' && isRequisitionApproval(selectedItem) && selectedItem.workflowRequestId && (() => {
                      const running = findRunningProofResume([selectedItem.workflowRequestId, selectedItem.requisitionId]);
                      return (
                        <>
                          {running && (
                            <Alert color="yellow" variant="light" icon={<IconAlertCircle size={14} />}>
                              You started this approval earlier. Resume it to finish.
                            </Alert>
                          )}
                          <Button
                            fullWidth
                            size="lg"
                            color="indigo"
                            loading={actionLoading}
                            onClick={() => {
                              if (running) {
                                setSelectedItem(null);
                                void router.push(running.route);
                                return;
                              }
                              void handleAction('approve');
                            }}
                          >
                            {running ? 'Resume approval' : 'Approve In App'}
                          </Button>
                        </>
                      );
                    })()}
                    {selectedItem.module === 'approvals' && isRequisitionApproval(selectedItem) && selectedItem.workflowRequestId && (
                      <Button
                        fullWidth
                        size="lg"
                        color="gray"
                        variant="light"
                        loading={actionLoading}
                        onClick={() => void handleOpenRequisitionDetails(selectedItem)}
                      >
                        Fallback: Open Requisition
                      </Button>
                    )}
                    {String(selectedItem.id || '').startsWith('running-') && (
                      <Button
                        fullWidth
                        size="lg"
                        color="red"
                        variant="light"
                        loading={actionLoading}
                        onClick={() => {
                          const runningId = String(selectedItem.id || '').replace(/^running-/, '');
                          removeRunningAction(runningId);
                          dismissItem(selectedItem.id);
                        }}
                      >
                        Remove From Running
                      </Button>
                    )}
                    {selectedItem.module === 'field' && selectedItem.workflowRunId && selectedItem.stageAction === 'resolve_safety_hold' && selectedItem.holdId ? (
                      <Stack gap="xs">
                        <Text size="xs" c="dimmed">{SAFETY_HOLD_COPY.inboxResolveHelp}</Text>
                        <Textarea
                          label={SAFETY_HOLD_COPY.resolveNoteLabel}
                          placeholder="For example: site electrician isolated the supply at 14:10"
                          value={decisionReason}
                          onChange={(e) => setDecisionReason(e.currentTarget.value)}
                          autosize
                          minRows={2}
                        />
                        <Button
                          fullWidth
                          size="lg"
                          color="blue"
                          variant="light"
                          leftSection={<IconCheck size={18} />}
                          loading={actionLoading}
                          disabled={!decisionReason.trim()}
                          onClick={() => void handleResolveSafetyHoldFromInbox(selectedItem)}
                        >
                          {SAFETY_HOLD_COPY.resolveButton}
                        </Button>
                      </Stack>
                    ) : null}
                    {selectedItem.module === 'field' && selectedItem.workflowRunId ? (
                      <Button
                        fullWidth
                        size="lg"
                        color="teal"
                        variant="light"
                        leftSection={<IconActivity size={18} />}
                        loading={actionLoading}
                        onClick={() => void handleOpenFieldRun(selectedItem)}
                      >
                        Open job
                      </Button>
                    ) : null}
                    {isWorkflowStepCard(selectedItem) ? (
                      <Button
                        fullWidth
                        size="lg"
                        variant="outline"
                        leftSection={<IconId size={18} />}
                        loading={actionLoading}
                        onClick={() => void handleOpenWorkflowStep(selectedItem)}
                      >
                        {STAFF_CARD_APPROVE_LABEL}
                      </Button>
                    ) : null}
                    {!orgRequestCard
                      && selectedItem.module !== 'field'
                      && !isWorkflowStepCard(selectedItem)
                      && (!isRequisitionApproval(selectedItem) || selectedItem.module !== 'approvals')
                      && (selectedItem.requestDecision?.canApprove !== false || !selectedItem.platformRequestId)
                      && !selectedItem.requestDecision?.cardRequired && (
                      <Button
                        fullWidth
                        size="lg"
                        color={canOrgAction ? 'green' : 'blue'}
                        variant="light"
                        leftSection={canOrgAction ? <IconCheck size={18} /> : undefined}
                        loading={actionLoading}
                        onClick={() => handleAction('approve')}
                      >
                        {selectedItem.module === 'approvals' ? 'Approve request' : 'Open'}
                      </Button>
                    )}
                    {!orgRequestCard
                      && selectedItem.module === 'approvals'
                      && !isRequisitionApproval(selectedItem)
                      && !isWorkflowStepCard(selectedItem)
                      && (selectedItem.requestDecision?.canReject !== false || !selectedItem.platformRequestId) && (
                      <Button
                        fullWidth
                        size="lg"
                        color="red"
                        variant="light"
                        leftSection={<IconX size={18} />}
                        loading={actionLoading}
                        onClick={() => handleAction('reject')}
                      >
                        Reject
                      </Button>
                    )}
                  </>
                )}
              </Stack>
            )}
            </>
          )
          return (
          <Stack gap="md" pb="lg">
            {selectedItem.replaces && (
              <Alert color="orange" variant="light" icon={<IconAlertCircle size={16} />} title={selectedItem.replaces.label}>
                {selectedItem.replaces.note}
              </Alert>
            )}
            {selectedItem.itemType !== 'payment_link' && <Text size="sm" c="dimmed">{selectedItem.description}</Text>}
            {inboxWhenLabel(selectedItem.createdAt) && (
              <Text size="xs" c="dimmed">{inboxWhenLabel(selectedItem.createdAt)}</Text>
            )}
            <Group gap="xs">
              <Badge color="gray" variant="light">
                {itemAttention(selectedItem) === 'new' ? 'New' : itemAttention(selectedItem) === 'opened' ? 'Opened' : 'Done'}
              </Badge>
              <StatusBadge status={selectedItem.status === 'pending' ? 'pending' : 'done'} />
            </Group>
            {selectedItem.platformRequestId && (selectedItem.authToken || getPersonalWalletToken() || getWalletToken()) && (
              <RequestStepSummary
                requestId={selectedItem.platformRequestId}
                token={(selectedItem.authToken || getPersonalWalletToken() || getWalletToken()) as string}
                orgName={selectedItem.ownerDisplayName}
              >
                {!fieldJob && actionArea}
                {!fieldJob && openRequestButton}
              </RequestStepSummary>
            )}

            {selectedItem.module === 'field' && selectedItem.workflowRunId && (() => {
              const step = stepRequiredLabel(selectedItem);
              return (
                <JobStepSummary
                  step={step}
                  explanation={fieldStepExplanation(step)}
                  forOrg={selectedItem.ownerDisplayName || (selectedItem.ownerOrgTenantId ? activeOrgLabel : '') || undefined}
                  waiting={selectedItem.status === 'pending'}
                />
              );
            })()}

            {selectedItem.itemType === 'payment_link' && (() => {
              const bill = selectedItem.bill || {};
              const when = (iso?: string) => (iso && dayjs(iso).isValid() ? dayjs(iso).format('D MMM YYYY, HH:mm') : undefined);
              const day = (iso?: string) => (iso && dayjs(iso).isValid() ? dayjs(iso).format('D MMM YYYY') : undefined);
              const expired = Boolean(bill.expiresAt && dayjs(bill.expiresAt).isBefore(dayjs()));
              const overdue = Boolean(bill.dueDate && dayjs(bill.dueDate).isBefore(dayjs(), 'day'));
              const paid = selectedItem.status !== 'pending';
              const amount = selectedItem.amount != null
                ? `${selectedItem.currency || 'USD'} ${Number(selectedItem.amount).toFixed(2)}`
                : undefined;
              const rows: Array<[string, string | undefined]> = [
                ['From', bill.merchantName || selectedItem.ownerDisplayName],
                ['For', bill.description],
                ['Billed to', bill.payerName],
                ['Reference', selectedItem.invoiceRef],
                ['Instalment', bill.instalment && bill.totalInstalments && bill.totalInstalments > 1 ? `${bill.instalment} of ${bill.totalInstalments}` : undefined],
                ['Due', day(bill.dueDate)],
                ['Sent to you', when(bill.sentAt) || when(bill.issuedAt) || when(selectedItem.createdAt)],
                ['Pay link valid until', when(bill.expiresAt)],
              ];
              return (
                <Paper withBorder radius="md" p="sm">
                  <Stack gap={6}>
                    <Group justify="space-between" align="flex-start" wrap="nowrap">
                      <Box>
                        <Text size="xs" c="dimmed" tt="uppercase" fw={600}>Bill to pay</Text>
                        {amount && <Text fw={800} size="xl">{amount}</Text>}
                      </Box>
                      <Badge color={paid ? 'teal' : expired ? 'gray' : overdue ? 'red' : 'orange'} variant="light">
                        {paid ? 'Paid' : expired ? 'Link expired' : overdue ? 'Overdue' : 'Unpaid'}
                      </Badge>
                    </Group>
                    {rows.filter(([, value]) => Boolean(value)).map(([label, value]) => (
                      <Group key={label} justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
                        <Text size="sm" c="dimmed" style={{ flexShrink: 0 }}>{label}</Text>
                        <Text size="sm" fw={500} ta="right">{value}</Text>
                      </Group>
                    ))}
                    {bill.fromJob && (
                      <Text size="xs" c="dimmed">This bill is for work done on a job by {bill.merchantName || 'the organisation'}.</Text>
                    )}
                    {selectedItem.amount != null && (
                      <>
                        <Button size="xs" variant="subtle" onClick={() => setBillDocumentOpen((open) => !open)}>
                          {billDocumentOpen ? 'Hide' : 'View'} {bill.kind === 'quote' ? 'quotation' : 'invoice'}
                        </Button>
                        {billDocumentOpen && (
                          <BrandedDocumentView
                            orgTenantId={bill.orgTenantId}
                            fallbackName={bill.merchantName || selectedItem.ownerDisplayName}
                            height={460}
                            model={documentFromClaims({
                              kind: bill.kind === 'quote' ? 'quote' : 'invoice',
                              issuedAt: bill.issuedAt || selectedItem.createdAt,
                              signed: false,
                              claims: {
                                ...(bill.facts || {}),
                                invoiceId: selectedItem.invoiceRef,
                                quoteId: bill.kind === 'quote' ? selectedItem.invoiceRef : undefined,
                                amount: selectedItem.amount,
                                currency: selectedItem.currency,
                                description: bill.description,
                                payerName: bill.payerName,
                                dueDate: bill.dueDate,
                                validUntil: bill.kind === 'quote' ? bill.expiresAt : undefined,
                                status: paid ? 'paid' : expired ? 'expired' : undefined,
                              },
                            })}
                          />
                        )}
                      </>
                    )}
                    <Divider my={2} />
                    <Text size="xs" fw={600}>What happens next</Text>
                    <Text size="xs" c="dimmed">
                      {paid
                        ? 'This bill is settled. Your receipt is kept in your wallet.'
                        : expired
                          ? 'The pay link has expired. Pay now opens the checkout, where you can ask for a fresh link without contacting the organisation.'
                          : 'Pay now opens the secure checkout, where you choose how to pay (EcoCash or another listed option). Once payment is confirmed, your receipt arrives here in your inbox.'}
                    </Text>
                  </Stack>
                </Paper>
              );
            })()}

            {/* Any step started on the share screen and not finished: resume it, whatever the workflow. */}
            {selectedItem.status === 'pending' && !isRequisitionApproval(selectedItem) && (() => {
              const running = findRunningProofResume([
                selectedItem.workflowRequestId,
                selectedItem.requisitionId,
                selectedItem.workflowRunId,
                selectedItem.transactionId,
              ]);
              if (!running) return null;
              return (
                <>
                  <Alert color="yellow" variant="light" icon={<IconAlertCircle size={14} />}>
                    You started this step earlier. Resume it to finish.
                  </Alert>
                  <Button
                    fullWidth
                    size="lg"
                    color="indigo"
                    loading={actionLoading}
                    onClick={() => {
                      setSelectedItem(null);
                      void router.push(running.route);
                    }}
                  >
                    Resume step
                  </Button>
                </>
              );
            })()}

            {selectedItem.itemType === 'ar_collection' && (
              <Paper withBorder radius="md" p="sm">
                <Stack gap={6}>
                  {(() => {
                    const stage = deriveArCollectionFlowStage(selectedItem);
                    const stageColor = stage === 'settled' ? 'teal' : stage === 'proof_presented' ? 'indigo' : stage === 'proof_requested' ? 'orange' : 'blue';
                    return (
                      <Group justify="space-between" align="center" wrap="nowrap">
                        <Group gap={6}>
                          <IconShieldCheck size={14} />
                          <Text size="sm" fw={500}>Payment checks</Text>
                        </Group>
                        <Badge size="xs" color={stageColor} variant="light">{AR_COLLECTION_STAGE_WORDS[stage] || 'Waiting'}</Badge>
                      </Group>
                    );
                  })()}
                  <Text size="xs" c="dimmed">
                    From: {selectedItem.counterpartyOrgName || selectedItem.ownerDisplayName || 'Another organisation'}
                  </Text>
                  <Text size="xs" c="dimmed">
                    Checks: {AR_COLLECTION_STAGE_WORDS[String(selectedItem.trustStatus || '')] || 'Not started'}
                  </Text>
                  {selectedItem.invoiceRef && <Text size="xs" c="dimmed">Invoice: {selectedItem.invoiceRef}</Text>}
                </Stack>
              </Paper>
            )}

            {/* The thing to do comes first. Mark as new, Archive and Delete are housekeeping and sit last.
                A job card always shows Open job here, even when the request summary is also on the sheet. */}
            {(!requestFirst || fieldJob) && actionArea}
            {(!requestFirst || fieldJob) && openRequestButton}

            <Group grow>
              <Button
                size="sm"
                variant="light"
                color={selectedItem.isRead ? 'blue' : 'gray'}
                onClick={() => {
                  setReadState(selectedItem, !selectedItem.isRead);
                  setSelectedItem((prev) => (prev ? { ...prev, isRead: !prev.isRead } : prev));
                }}
              >
                {selectedItem.isRead ? 'Mark as new' : 'Mark as opened'}
              </Button>
              {!isExpiredItem(selectedItem) && (
                <Button
                  size="sm"
                  variant="light"
                  color={isArchived(selectedItem) ? 'teal' : 'gray'}
                  onClick={() => {
                    const nextArchived = !isArchived(selectedItem);
                    setArchivedState(selectedItem, nextArchived);
                  }}
                >
                  {isArchived(selectedItem) ? 'Unarchive' : 'Archive'}
                </Button>
              )}
              <Button
                size="sm"
                variant="light"
                color="red"
                leftSection={<IconTrash size={14} />}
                onClick={() => {
                  dismissItem(selectedItem.id);
                  setSelectedItem(null);
                }}
              >
                Delete
              </Button>
            </Group>
          </Stack>
          )
        })()}
      </BottomSheet>

      <Modal
        opened={Boolean(acceptPriceForm && selectedItem?.acceptPrice)}
        onClose={() => setAcceptPriceForm(null)}
        title={selectedItem?.acceptPrice?.title || 'Price'}
        centered
      >
        {acceptPriceForm && selectedItem?.acceptPrice && (
          <Stack gap="sm">
            <Text size="sm" c="dimmed">{selectedItem.acceptPrice.hint}</Text>
            <Group grow>
              <NumberInput
                label="Amount"
                min={0}
                decimalScale={2}
                value={acceptPriceForm.amount}
                onChange={(value) => setAcceptPriceForm({ ...acceptPriceForm, amount: value ?? '' })}
                required
                data-autofocus
              />
              <Select
                label="Currency"
                data={PRICE_CURRENCIES}
                value={acceptPriceForm.currency}
                onChange={(value) => setAcceptPriceForm({ ...acceptPriceForm, currency: value || 'USD' })}
              />
            </Group>
            <TextInput
              label={selectedItem.acceptPrice.document === 'quote' ? 'What the quote covers' : 'What the bill is for'}
              value={acceptPriceForm.note}
              onChange={(event) => setAcceptPriceForm({ ...acceptPriceForm, note: event.currentTarget.value })}
            />
            <Button fullWidth loading={actionLoading} onClick={() => void handleAction('approve')}>
              Accept and send {selectedItem.acceptPrice.document}
            </Button>
          </Stack>
        )}
      </Modal>

      <OrgSwitchDialog
        opened={switchConsentOpen}
        purpose={switchConsentTarget?.purpose}
        orgName={switchConsentTarget?.orgName || switchConsentTarget?.orgTenantId}
        detail={switchConsentTarget?.detail}
        onCancel={() => resolveSwitchConsent(false)}
        onContinue={() => resolveSwitchConsent(true)}
      />
    </AppShellMobile>
  );
}
