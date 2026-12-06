/**
 * FinSync - Simplified Cloud Group Closure, Departure & Resumable Terminal Cleanup
 *
 * The client checks the affected member's exact balance before shared departure or removal.
 * Terminal closure discards outstanding obligations after final synchronization. Security Rules
 * enforce identity, membership, revision and terminal transitions. Client flags match the
 * rules for the approved release.
 */

import {
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDocFromServer,
  getDocsFromServer,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  where,
  writeBatch,
  type DocumentData,
  type Firestore,
} from 'firebase/firestore';
import { computeGroupBalanceSummary } from '../../utils/groupBalanceEngine';
import type { GroupExpenseRepository } from '../../groupExpenseRepository/repository';
import type { CloudDeleteQueueRecord, CloudDeletionStatus } from '../../groupExpenseRepository/domain';
import { isTransientSyncError } from './expenseIngestion';
import { requireSharedGroupSession } from './authService';
import { getFirestoreDB } from './firebaseConfig';
import cloudLifecycleFlags from './cloudLifecycleFlags.json';

export const CLOUD_GROUP_DELETION_ENABLED = cloudLifecycleFlags.cloudGroupDeletionEnabled;
export const CLOUD_GROUP_CLEANUP_ENABLED = cloudLifecycleFlags.cloudGroupCleanupEnabled;

export const MAX_CLEANUP_BATCH_OPS = 450;
export const DEFAULT_CLEANUP_LEASE_MS = 120_000;
export const CLEANUP_LEASE_RENEWAL_INTERVAL_BATCHES = 3;

export interface CleanupLeaseInfo {
  ownerUid: string;
  leaseId: string;
  fenceToken: number;
  acquiredAt: number;
  expiresAt: number;
}

export interface DeletionFeatureGateOptions {
  /**
   * Unit/emulator test-only gate override. Application code MUST NOT supply this option so that
   * `CLOUD_GROUP_DELETION_ENABLED` and `CLOUD_GROUP_CLEANUP_ENABLED` remain strictly enforced.
   */
  __testOverrideFlags?: {
    deletionEnabled?: boolean;
    cleanupEnabled?: boolean;
  };
}

function isDeletionEnabled(opts?: DeletionFeatureGateOptions): boolean {
  return opts?.__testOverrideFlags?.deletionEnabled ?? CLOUD_GROUP_DELETION_ENABLED;
}

function isCleanupEnabled(opts?: DeletionFeatureGateOptions): boolean {
  return opts?.__testOverrideFlags?.cleanupEnabled ?? CLOUD_GROUP_CLEANUP_ENABLED;
}

export interface GroupParticipantDescriptor {
  memberId: string;
  uid?: string | null;
  accountUid?: string | null;
  displayName?: string;
  status?: string;
}

/**
 * Resolves all active authenticated participants without any consensus-specific member cap.
 * Pending (`accountUid == null`) and departed (`left` / `removed`) slots are excluded.
 */
export function resolveActiveAuthenticatedUIDs(
  groupMemberUIDs: unknown,
  memberDocs: GroupParticipantDescriptor[] = [],
): string[] {
  const fromGroup = Array.isArray(groupMemberUIDs)
    ? groupMemberUIDs.filter((uid): uid is string => typeof uid === 'string' && uid.length > 0 && uid !== 'user_me')
    : [];
  const activeFromMembers = memberDocs
    .filter((m) => m.status !== 'removed' && m.status !== 'left')
    .map((m) => m.uid || m.accountUid)
    .filter((uid): uid is string => typeof uid === 'string' && uid.length > 0 && uid !== 'user_me');
  return [...new Set([...fromGroup, ...activeFromMembers])].sort();
}

/**
 * Computes financial zero verification from server Firestore documents, supporting both
 * full-group checks and single departing-member checks.
 */
export function verifyServerGroupDocumentsZeroBalance(params: {
  groupId: string;
  members: Array<{ id: string; data: DocumentData }>;
  expenses: Array<{ id: string; data: DocumentData }>;
  settlements: Array<{ id: string; data: DocumentData }>;
  targetUid?: string;
  targetMemberId?: string;
}): { ok: boolean; reason?: string } {
  const roster = params.members.map((m) => ({
    memberId: m.id,
    displayName: typeof m.data.displayName === 'string' ? m.data.displayName : 'Member',
    uid: typeof m.data.uid === 'string' ? m.data.uid : (typeof m.data.accountUid === 'string' ? m.data.accountUid : null),
  }));
  const amounts = (rows: unknown) => Array.isArray(rows)
    ? rows.map(row => ({ uid: row?.memberId ?? row?.uid, displayName: row?.displayName, amountPaise: row?.amountPaise }))
    : [];
  const mappedExpenses = params.expenses.map((e) => ({
    groupId: params.groupId,
    amountPaise: e.data.amountPaise,
    isDeleted: e.data.isDeleted === true || e.data.deletedAt !== undefined,
    payers: amounts(e.data.payers),
    splits: amounts(e.data.splits),
  }));
  const mappedSettlements = params.settlements
    .filter((s) => s.data.isDeleted !== true && s.data.deletedAt === undefined)
    .map((s) => ({
      id: s.id,
      groupId: params.groupId,
      amountPaise: s.data.amountPaise,
      currency: typeof s.data.currency === 'string' ? s.data.currency : 'INR',
      status: (s.data.status ?? 'confirmed') as 'proposed' | 'confirmed' | 'rejected' | 'reversed',
      createdAt: Number(s.data.createdAt ?? 0),
      updatedAt: Number(s.data.updatedAt ?? 0),
      payerUID: String(s.data.payerUID ?? s.data.payerMemberId ?? ''),
      receiverUID: String(s.data.receiverUID ?? s.data.receiverMemberId ?? ''),
      payerName: '',
      receiverName: '',
      date: typeof s.data.date === 'string' ? s.data.date : '',
      createdBy: typeof s.data.createdBy === 'string' ? s.data.createdBy : '',
    }));

  const summary = computeGroupBalanceSummary(
    params.groupId,
    roster.map((m) => m.memberId),
    roster,
    mappedExpenses,
    mappedSettlements,
  );
  if (!summary.isReconciled) {
    return { ok: false, reason: 'Server ledger reconciliation check failed.' };
  }
  if (params.targetUid || params.targetMemberId) {
    const targetMember = params.members.find(m =>
      (!params.targetMemberId || m.id === params.targetMemberId) &&
      (params.targetUid
        ? (m.data.uid ?? m.data.accountUid) === params.targetUid && m.data.status === 'active'
        : ['active', 'pending'].includes(m.data.status)),
    );
    if (!targetMember) {
      return { ok: false, reason: 'Active member record not found for departing participant.' };
    }
    const targetNet = summary.memberBalances.find((mb) => mb.uid === targetMember.id)?.netBalancePaise;
    if (targetNet !== 0) {
      return { ok: false, reason: 'Departing member still has a non-zero server balance.' };
    }
    return { ok: true };
  }
  if (summary.memberBalances.some((mb) => mb.netBalancePaise !== 0)) {
    return { ok: false, reason: 'Server ledger still shows non-zero member balances.' };
  }
  if (summary.suggestedSettlements.length > 0) {
    return { ok: false, reason: 'Server ledger still has unresolved obligations.' };
  }
  return { ok: true };
}

export async function verifyServerGroupFinancialZero(
  db: Firestore,
  groupId: string,
  target?: { targetUid?: string; targetMemberId?: string },
): Promise<{
  ok: boolean;
  reason?: string;
  members?: Array<{ id: string; data: DocumentData }>;
}> {
  const [membersSnap, expensesSnap, settlementsSnap] = await Promise.all([
    getDocsFromServer(collection(db, 'groups', groupId, 'members')),
    getDocsFromServer(collection(db, 'groups', groupId, 'expenses')),
    getDocsFromServer(collection(db, 'groups', groupId, 'settlements')),
  ]);
  const members = membersSnap.docs.map((d) => ({ id: d.id, data: d.data() }));
  const expenses = expensesSnap.docs.map((d) => ({ id: d.id, data: d.data() }));
  const settlements = settlementsSnap.docs.map((d) => ({ id: d.id, data: d.data() }));

  const result = verifyServerGroupDocumentsZeroBalance({
    groupId,
    members,
    expenses,
    settlements,
    ...target,
  });
  return result.ok ? { ok: true, members } : result;
}

export async function assertNoPendingLocalMutationsForCloudDeletion(
  repo: GroupExpenseRepository,
  uid: string,
  groupId: string,
): Promise<{ ok: boolean; reason?: string }> {
  await repo.initialize();
  const details = await repo.getCloudOutboxDetails(uid, groupId);
  if (details.pendingCount > 0) {
    return {
      ok: false,
      reason: `${details.pendingCount} pending local cloud sync operation${details.pendingCount === 1 ? ' is' : 's are'} waiting to upload.`,
    };
  }
  if (details.failedCount > 0) {
    return {
      ok: false,
      reason: `${details.failedCount} failed cloud sync operation${details.failedCount === 1 ? '' : 's'} must be resolved first.`,
    };
  }
  let cursor: string | undefined;
  let unresolvedConflicts = 0;
  do {
    const page = await repo.listConflicts(groupId, { limit: 200, cursor });
    unresolvedConflicts += page.items.filter((c) => !c.resolvedAt).length;
    cursor = page.nextCursor;
  } while (cursor);
  if (unresolvedConflicts > 0) {
    return {
      ok: false,
      reason: `${unresolvedConflicts} unresolved sync conflict${unresolvedConflicts === 1 ? '' : 's'} must be resolved first.`,
    };
  }
  return { ok: true };
}

/**
 * Permanently closes a shared group after final synchronization by its last active authenticated
 * member. Outstanding group obligations are discarded without writing settlement records.
 */
export async function initiateLastMemberCloudClosure(
  db: Firestore,
  params: { groupId: string; uid: string; opId: string; terminalReason?: string; repo?: GroupExpenseRepository },
  testOpts?: DeletionFeatureGateOptions,
): Promise<{
  status: 'skipped_disabled' | 'terminal' | 'missing' | 'blocked';
  reason?: string;
}> {
  if (!isDeletionEnabled(testOpts)) {
    return { status: 'skipped_disabled', reason: 'Cloud group closure is gated off pending verification.' };
  }
  const { groupId, uid, repo } = params;
  if (repo) {
    const localSyncCheck = await assertNoPendingLocalMutationsForCloudDeletion(repo, uid, groupId);
    if (!localSyncCheck.ok) {
      return { status: 'blocked', reason: localSyncCheck.reason };
    }
  }

  const groupRef = doc(db, 'groups', groupId);
  const txResult = await runTransaction(db, async (tx) => {
    const snap = await tx.get(groupRef);
    if (!snap.exists()) return { status: 'missing' as const };
    const data = snap.data();
    if (
      data.isTerminal === true ||
      data.deletionStatus === 'terminal' ||
      data.deletionStatus === 'cleanup_in_progress' ||
      data.deletionStatus === 'cleanup_complete'
    ) {
      return { status: 'terminal' as const };
    }

    const activeUIDs = resolveActiveAuthenticatedUIDs(data.memberUIDs);
    if (activeUIDs.length !== 1 || activeUIDs[0] !== uid) {
      return {
        status: 'blocked' as const,
        reason: 'Only the last remaining active authenticated member can permanently close the group.',
      };
    }

    // Ledger and membership writes advance the root, so a concurrent change invalidates this read.
    const nextRevision = (typeof data.revision === 'number' ? data.revision : 0) + 1;
    const patch: Record<string, unknown> = {
      isTerminal: true,
      isDeleted: true,
      deletionStatus: 'terminal' as CloudDeletionStatus,
      cleanupStatus: 'pending',
      terminatedAt: serverTimestamp(),
      terminatedBy: uid,
      terminalReason: params.terminalReason ?? 'last_member_closed',
      deletedMemberUIDs: arrayUnion(uid),
      memberUIDs: [uid],
      revision: nextRevision,
      updatedAt: serverTimestamp(),
    };
    if (typeof data.inviteToken === 'string' && data.inviteToken) {
      patch.inviteTokenStatus = 'revoked';
    }
    if (typeof data.accessCode === 'string' && data.accessCode) {
      patch.accessCodeStatus = 'revoked';
    }
    tx.update(groupRef, patch);
    return { status: 'terminal' as const, nextRevision };
  });

  if (txResult.status === 'terminal' && repo && 'nextRevision' in txResult) {
    await repo.syncCloudGroupMetadata(groupId, {
      updatedAt: Date.now(),
      revision: txResult.nextRevision,
      isTerminal: true,
      deletionStatus: 'terminal',
      cleanupStatus: 'pending',
      terminalClosedBy: uid,
      terminalReason: params.terminalReason ?? 'last_member_closed',
      cloudDeletedMemberUIDs: [uid],
    }).catch(() => {});
  }

  return {
    status: txResult.status,
    ...('reason' in txResult && txResult.reason ? { reason: txResult.reason } : {}),
  };
}

export async function confirmSharedGroupClosure(repo: GroupExpenseRepository, groupId: string, uid: string) {
  await requireSharedGroupSession(uid);
  const db = getFirestoreDB();
  if (!db) throw new Error('Cloud closure requires a Firebase connection.');
  const result = await initiateLastMemberCloudClosure(db, { groupId, uid, opId: groupId, repo });
  return { ok: result.status === 'terminal', reason: result.reason };
}

const TERMINAL_CLEANUP_SUBCOLLECTIONS = [
  'expenses',
  'settlements',
  'activity',
  'operationReceipts',
  'changeLog',
  'conflicts',
  'invitationClaims',
  'joinReceipts',
  'identityCorrectionRequests',
  'members',
] as const;

function toEpochMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    const ms = (value as { toMillis: () => number }).toMillis();
    return Number.isFinite(ms) ? ms : undefined;
  }
  return undefined;
}

function readCleanupLease(data: DocumentData): CleanupLeaseInfo | undefined {
  const raw = data?.cleanupLease;
  if (!raw || typeof raw !== 'object') return undefined;
  const ownerUid = typeof raw.ownerUid === 'string' ? raw.ownerUid : '';
  const leaseId = typeof raw.leaseId === 'string' ? raw.leaseId : '';
  const fenceToken = typeof raw.fenceToken === 'number' && Number.isSafeInteger(raw.fenceToken) ? raw.fenceToken : -1;
  const acquiredAt = toEpochMs(raw.acquiredAt) ?? 0;
  const expiresAt = toEpochMs(raw.expiresAt) ?? 0;
  if (!ownerUid || !leaseId || fenceToken < 1) return undefined;
  return { ownerUid, leaseId, fenceToken, acquiredAt, expiresAt };
}

function collectAuthorizedCleanupUIDs(data: DocumentData): string[] {
  const toUidArray = (raw: unknown): string[] =>
    Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string' && id.length > 0 && id !== 'user_me') : [];
  return [
    ...new Set([
      ...toUidArray(data.deletedMemberUIDs),
      ...toUidArray(data.departedMemberUIDs),
      ...toUidArray(data.memberUIDs),
      ...(typeof data.terminatedBy === 'string' && data.terminatedBy ? [data.terminatedBy] : []),
      ...(typeof data.createdBy === 'string' && data.createdBy ? [data.createdBy] : []),
    ]),
  ];
}

export async function acquireOrTakeoverCleanupLease(
  db: Firestore,
  params: {
    groupId: string;
    uid: string;
    leaseId?: string;
    leaseDurationMs?: number;
    nowMs?: number;
  },
  testOpts?: DeletionFeatureGateOptions,
): Promise<{
  status: 'skipped_disabled' | 'acquired' | 'lease_held' | 'not_terminal' | 'already_cleaned' | 'missing' | 'blocked';
  lease?: CleanupLeaseInfo;
}> {
  if (!isCleanupEnabled(testOpts)) {
    return { status: 'skipped_disabled' };
  }
  const { groupId, uid } = params;
  const leaseId = params.leaseId || `clease_${crypto.randomUUID()}`;
  const leaseDurationMs = Math.max(1000, params.leaseDurationMs ?? DEFAULT_CLEANUP_LEASE_MS);
  const nowMs = params.nowMs ?? Date.now();
  const groupRef = doc(db, 'groups', groupId);

  return runTransaction(db, async (tx) => {
    const snap = await tx.get(groupRef);
    if (!snap.exists()) return { status: 'missing' as const };
    const data = snap.data();
    if (data.isTerminal !== true) return { status: 'not_terminal' as const };
    if (data.cleanupStatus === 'cleanup_complete') return { status: 'already_cleaned' as const };

    const authorizedUIDs = collectAuthorizedCleanupUIDs(data);
    if (!authorizedUIDs.includes(uid)) {
      return { status: 'blocked' as const };
    }

    const existingLease = readCleanupLease(data);
    if (existingLease && existingLease.expiresAt > nowMs) {
      if (existingLease.ownerUid === uid && params.leaseId && existingLease.leaseId === params.leaseId) {
        const renewed: CleanupLeaseInfo = {
          ...existingLease,
          expiresAt: nowMs + leaseDurationMs,
        };
        tx.update(groupRef, { cleanupLease: renewed });
        return { status: 'acquired' as const, lease: renewed };
      }
      return { status: 'lease_held' as const, lease: existingLease };
    }

    const priorCounter = typeof data.cleanupFenceCounter === 'number' && Number.isSafeInteger(data.cleanupFenceCounter)
      ? data.cleanupFenceCounter
      : (existingLease?.fenceToken ?? 0);
    const nextFenceToken = priorCounter + 1;
    const nextLease: CleanupLeaseInfo = {
      ownerUid: uid,
      leaseId,
      fenceToken: nextFenceToken,
      acquiredAt: nowMs,
      expiresAt: nowMs + leaseDurationMs,
    };
    tx.update(groupRef, {
      cleanupLease: nextLease,
      cleanupFenceCounter: nextFenceToken,
    });
    return { status: 'acquired' as const, lease: nextLease };
  });
}

export async function renewCleanupLease(
  db: Firestore,
  params: {
    groupId: string;
    uid: string;
    leaseId: string;
    fenceToken: number;
    leaseDurationMs?: number;
    nowMs?: number;
  },
  testOpts?: DeletionFeatureGateOptions,
): Promise<{ ok: boolean; lease?: CleanupLeaseInfo }> {
  if (!isCleanupEnabled(testOpts)) return { ok: false };
  const { groupId, uid, leaseId, fenceToken } = params;
  const leaseDurationMs = Math.max(1000, params.leaseDurationMs ?? DEFAULT_CLEANUP_LEASE_MS);
  const nowMs = params.nowMs ?? Date.now();
  const groupRef = doc(db, 'groups', groupId);

  return runTransaction(db, async (tx) => {
    const snap = await tx.get(groupRef);
    if (!snap.exists()) return { ok: false };
    const data = snap.data();
    if (data.isTerminal !== true || data.cleanupStatus === 'cleanup_complete') return { ok: false };
    const current = readCleanupLease(data);
    if (
      !current ||
      current.ownerUid !== uid ||
      current.leaseId !== leaseId ||
      current.fenceToken !== fenceToken ||
      current.expiresAt <= nowMs
    ) {
      return { ok: false };
    }
    const renewed: CleanupLeaseInfo = {
      ...current,
      expiresAt: nowMs + leaseDurationMs,
    };
    tx.update(groupRef, { cleanupLease: renewed });
    return { ok: true, lease: renewed };
  });
}

export async function releaseCleanupLease(
  db: Firestore,
  params: { groupId: string; uid: string; leaseId: string; fenceToken: number },
  testOpts?: DeletionFeatureGateOptions,
): Promise<boolean> {
  if (!isCleanupEnabled(testOpts)) return false;
  const { groupId, uid, leaseId, fenceToken } = params;
  const groupRef = doc(db, 'groups', groupId);

  return runTransaction(db, async (tx) => {
    const snap = await tx.get(groupRef);
    if (!snap.exists()) return false;
    const data = snap.data();
    if (data.cleanupStatus === 'cleanup_complete') return true;
    const current = readCleanupLease(data);
    if (
      !current ||
      current.ownerUid !== uid ||
      current.leaseId !== leaseId ||
      current.fenceToken !== fenceToken
    ) {
      return false;
    }
    tx.update(groupRef, { cleanupLease: deleteField() });
    return true;
  });
}

export async function assertCleanupLeaseHeld(
  db: Firestore,
  params: { groupId: string; uid: string; leaseId: string; fenceToken: number; nowMs?: number },
): Promise<boolean> {
  const { groupId, uid, leaseId, fenceToken } = params;
  const nowMs = params.nowMs ?? Date.now();
  const snap = await getDocFromServer(doc(db, 'groups', groupId)).catch(() => null);
  if (!snap || !snap.exists()) return false;
  const data = snap.data();
  if (data.isTerminal !== true || data.cleanupStatus === 'cleanup_complete') return false;
  const current = readCleanupLease(data);
  return Boolean(
    current &&
    current.ownerUid === uid &&
    current.leaseId === leaseId &&
    current.fenceToken === fenceToken &&
    current.expiresAt > nowMs,
  );
}

export function buildCompactTerminalGroupTombstone(groupId: string, groupData: DocumentData, fallbackUid: string) {
  const deletedMemberUIDs = Array.isArray(groupData.deletedMemberUIDs) ? groupData.deletedMemberUIDs : [];
  const departedMemberUIDs = Array.isArray(groupData.departedMemberUIDs) ? groupData.departedMemberUIDs : [];
  return {
    id: groupId,
    isTerminal: true,
    isDeleted: true,
    deletionStatus: 'cleanup_complete' as const,
    cleanupStatus: 'cleanup_complete' as const,
    terminatedAt: groupData.terminatedAt ?? serverTimestamp(),
    terminatedBy: groupData.terminatedBy ?? fallbackUid,
    deletedMemberUIDs,
    departedMemberUIDs,
    memberUIDs: [],
  };
}

/**
 * Executes lease-fenced resumable cloud cleanup for a permanently terminal group.
 * Never blocks waiting for offline removed or departed members to acknowledge cleanup.
 */
export async function executeTerminalGroupCloudCleanup(
  db: Firestore,
  params: {
    groupId: string;
    uid: string;
    maxBatches?: number;
    leaseId?: string;
    leaseDurationMs?: number;
    nowFn?: () => number;
  },
  testOpts?: DeletionFeatureGateOptions,
): Promise<{
  status:
    | 'skipped_disabled'
    | 'cleaned'
    | 'partial'
    | 'not_terminal'
    | 'lease_held'
    | 'lease_lost'
    | 'verification_failed';
  lease?: CleanupLeaseInfo;
  reason?: string;
}> {
  if (!isCleanupEnabled(testOpts)) {
    return { status: 'skipped_disabled' };
  }
  const { groupId, uid } = params;
  const maxBatches = Math.max(1, params.maxBatches ?? 20);
  const leaseDurationMs = Math.max(1000, params.leaseDurationMs ?? DEFAULT_CLEANUP_LEASE_MS);
  const nowFn = params.nowFn ?? (() => Date.now());
  let committedBatches = 0;

  const groupRef = doc(db, 'groups', groupId);
  const groupSnap = await getDocFromServer(groupRef);
  if (!groupSnap.exists()) {
    await deleteDoc(doc(db, 'users', uid, 'groupIndex', groupId)).catch(() => {});
    return { status: 'cleaned' };
  }
  const groupData = groupSnap.data();
  if (groupData.isTerminal !== true) {
    return { status: 'not_terminal' };
  }

  const isAlreadyCompacted =
    groupData.cleanupStatus === 'cleanup_complete' ||
    (Array.isArray(groupData.memberUIDs) &&
      groupData.memberUIDs.length === 0 &&
      groupData.name === undefined &&
      groupData.inviteToken === undefined);

  if (isAlreadyCompacted) {
    await deleteDoc(doc(db, 'users', uid, 'groupIndex', groupId)).catch(() => {});
    return { status: 'cleaned' };
  }

  const leaseAcquisition = await acquireOrTakeoverCleanupLease(
    db,
    {
      groupId,
      uid,
      leaseId: params.leaseId,
      leaseDurationMs,
      nowMs: nowFn(),
    },
    testOpts,
  );
  if (leaseAcquisition.status === 'already_cleaned' || leaseAcquisition.status === 'missing') {
    await deleteDoc(doc(db, 'users', uid, 'groupIndex', groupId)).catch(() => {});
    return { status: 'cleaned' };
  }
  if (leaseAcquisition.status === 'not_terminal') {
    return { status: 'not_terminal' };
  }
  if (leaseAcquisition.status === 'lease_held' || !leaseAcquisition.lease) {
    return { status: 'lease_held', lease: leaseAcquisition.lease };
  }

  let activeLease = leaseAcquisition.lease;
  const verifyLeaseOrRenew = async (): Promise<boolean> => {
    const held = await assertCleanupLeaseHeld(db, {
      groupId,
      uid,
      leaseId: activeLease.leaseId,
      fenceToken: activeLease.fenceToken,
      nowMs: nowFn(),
    });
    if (!held) return false;
    if (committedBatches > 0 && committedBatches % CLEANUP_LEASE_RENEWAL_INTERVAL_BATCHES === 0) {
      const renewed = await renewCleanupLease(
        db,
        {
          groupId,
          uid,
          leaseId: activeLease.leaseId,
          fenceToken: activeLease.fenceToken,
          leaseDurationMs,
          nowMs: nowFn(),
        },
        testOpts,
      );
      if (!renewed.ok || !renewed.lease) return false;
      activeLease = renewed.lease;
    }
    return true;
  };

  // 1. Purge all group subcollections
  for (const subcollectionName of TERMINAL_CLEANUP_SUBCOLLECTIONS) {
    let hasMore = true;
    while (hasMore) {
      if (committedBatches >= maxBatches) {
        await releaseCleanupLease(db, {
          groupId,
          uid,
          leaseId: activeLease.leaseId,
          fenceToken: activeLease.fenceToken,
        }, testOpts).catch(() => {});
        return { status: 'partial' };
      }
      const snap = await getDocsFromServer(
        query(collection(db, 'groups', groupId, subcollectionName), limit(MAX_CLEANUP_BATCH_OPS)),
      );
      if (snap.empty) {
        hasMore = false;
        break;
      }
      if (!(await verifyLeaseOrRenew())) {
        return { status: 'lease_lost' };
      }
      const batch = writeBatch(db);
      for (const docSnap of snap.docs) {
        batch.delete(docSnap.ref);
      }
      await batch.commit();
      committedBatches++;
      if (snap.docs.length < MAX_CLEANUP_BATCH_OPS) {
        hasMore = false;
      }
    }
  }

  // 2. Purge all groupInvitations and emailSlotInvites for this group
  for (const inviteCollection of ['groupInvitations', 'emailSlotInvites'] as const) {
    let hasMoreInvites = true;
    while (hasMoreInvites) {
      if (committedBatches >= maxBatches) {
        await releaseCleanupLease(db, {
          groupId,
          uid,
          leaseId: activeLease.leaseId,
          fenceToken: activeLease.fenceToken,
        }, testOpts).catch(() => {});
        return { status: 'partial' };
      }
      const inviteSnap = await getDocsFromServer(
        query(
          collection(db, inviteCollection),
          where('groupId', '==', groupId),
          limit(MAX_CLEANUP_BATCH_OPS),
        ),
      );
      if (inviteSnap.empty) {
        hasMoreInvites = false;
        break;
      }
      if (!(await verifyLeaseOrRenew())) {
        return { status: 'lease_lost' };
      }
      const inviteBatch = writeBatch(db);
      for (const d of inviteSnap.docs) {
        inviteBatch.delete(d.ref);
      }
      await inviteBatch.commit();
      committedBatches++;
      if (inviteSnap.docs.length < MAX_CLEANUP_BATCH_OPS) {
        hasMoreInvites = false;
      }
    }
  }

  // 3. Purge access credentials and participant indexes.
  const participantIndexUIDs = [
    ...new Set([
      ...collectAuthorizedCleanupUIDs(groupData),
      uid,
    ]),
  ].filter((id): id is string => typeof id === 'string' && id.length > 0 && id !== 'user_me');

  const refsToDeleteIfExisting = [
    ...(typeof groupData.inviteToken === 'string' && groupData.inviteToken
      ? [
          doc(db, 'groupAccessCredentials', groupData.inviteToken),
        ]
      : []),
    ...(typeof groupData.accessCode === 'string' && groupData.accessCode
      ? [doc(db, 'groupAccessCredentials', groupData.accessCode)]
      : []),
    ...participantIndexUIDs.map((participantUid) => doc(db, 'users', participantUid, 'groupIndex', groupId)),
  ];

  const existingOptionalSnaps = await Promise.all(refsToDeleteIfExisting.map(ref => getDocFromServer(ref)));
  const existingRefsToDelete = existingOptionalSnaps
    .filter(snap => snap.exists())
    .map((snap) => snap.ref);

  for (let i = 0; i < existingRefsToDelete.length; i += MAX_CLEANUP_BATCH_OPS) {
    if (committedBatches >= maxBatches) {
      await releaseCleanupLease(db, {
        groupId,
        uid,
        leaseId: activeLease.leaseId,
        fenceToken: activeLease.fenceToken,
      }, testOpts).catch(() => {});
      return { status: 'partial' };
    }
    if (!(await verifyLeaseOrRenew())) {
      return { status: 'lease_lost' };
    }
    const chunk = existingRefsToDelete.slice(i, i + MAX_CLEANUP_BATCH_OPS);
    const cleanupBatch = writeBatch(db);
    for (const ref of chunk) {
      cleanupBatch.delete(ref);
    }
    await cleanupBatch.commit();
    committedBatches++;
  }

  // 4. Post-purge verification across all targeted paths BEFORE compacting root group tombstone
  const subcollectionVerifySnaps = await Promise.all(
    TERMINAL_CLEANUP_SUBCOLLECTIONS.map((subcollectionName) =>
      getDocsFromServer(query(collection(db, 'groups', groupId, subcollectionName), limit(1))),
    ),
  );
  for (let i = 0; i < TERMINAL_CLEANUP_SUBCOLLECTIONS.length; i++) {
    if (!subcollectionVerifySnaps[i].empty) {
      await releaseCleanupLease(db, {
        groupId,
        uid,
        leaseId: activeLease.leaseId,
        fenceToken: activeLease.fenceToken,
      }, testOpts).catch(() => {});
      return {
        status: 'verification_failed',
        reason: `Subcollection ${TERMINAL_CLEANUP_SUBCOLLECTIONS[i]} still contains residual documents.`,
      };
    }
  }
  const [remainingInvitesSnap, remainingEmailInvitesSnap] = await Promise.all([
    getDocsFromServer(query(collection(db, 'groupInvitations'), where('groupId', '==', groupId), limit(1))),
    getDocsFromServer(query(collection(db, 'emailSlotInvites'), where('groupId', '==', groupId), limit(1))),
  ]);
  if (!remainingInvitesSnap.empty || !remainingEmailInvitesSnap.empty) {
    await releaseCleanupLease(db, {
      groupId,
      uid,
      leaseId: activeLease.leaseId,
      fenceToken: activeLease.fenceToken,
    }, testOpts).catch(() => {});
    return {
      status: 'verification_failed',
      reason: 'Residual invitation documents remain after purge.',
    };
  }
  const verifyOptionalSnaps = await Promise.all(refsToDeleteIfExisting.map(ref => getDocFromServer(ref)));
  if (verifyOptionalSnaps.some(snap => snap.exists())) {
    await releaseCleanupLease(db, {
      groupId,
      uid,
      leaseId: activeLease.leaseId,
      fenceToken: activeLease.fenceToken,
    }, testOpts).catch(() => {});
    return {
      status: 'verification_failed',
      reason: 'Residual access credentials or participant groupIndex entries remain after purge.',
    };
  }

  // 5. Atomically verify fence token + lease ownership inside transaction and compact root tombstone
  const compactionResult = await runTransaction(db, async (tx) => {
    const snap = await tx.get(groupRef);
    if (!snap.exists()) return { status: 'cleaned' as const };
    const latest = snap.data();
    if (latest.cleanupStatus === 'cleanup_complete') {
      return { status: 'cleaned' as const };
    }
    const currentLease = readCleanupLease(latest);
    if (
      latest.isTerminal !== true ||
      !currentLease ||
      currentLease.ownerUid !== uid ||
      currentLease.leaseId !== activeLease.leaseId ||
      currentLease.fenceToken !== activeLease.fenceToken ||
      currentLease.expiresAt <= nowFn()
    ) {
      return { status: 'lease_lost' as const };
    }
    tx.set(groupRef, buildCompactTerminalGroupTombstone(groupId, latest, uid));
    return { status: 'cleaned' as const };
  });

  return compactionResult;
}

export async function cleanupStaleUserGroupIndexEntry(
  db: Firestore,
  uid: string,
  groupId: string,
  cloudStatus: 'missing' | 'terminal' | 'active',
  testOpts?: DeletionFeatureGateOptions,
): Promise<boolean> {
  if (!isCleanupEnabled(testOpts)) return false;
  if (cloudStatus !== 'missing' && cloudStatus !== 'terminal') return false;
  if (!uid || uid === 'user_me') return false;
  await deleteDoc(doc(db, 'users', uid, 'groupIndex', groupId));
  return true;
}

export async function processCloudDeleteQueue(
  params: {
    repo: GroupExpenseRepository;
    db: Firestore;
    uid: string;
  },
  testOpts?: DeletionFeatureGateOptions,
): Promise<{ processed: number; skippedDisabled: boolean }> {
  if (!isDeletionEnabled(testOpts)) {
    return { processed: 0, skippedDisabled: true };
  }
  const { repo, db, uid } = params;
  await repo.initialize();
  const accountKey = `account:${uid}`;
  const entries = await repo.listCloudDeleteQueue(uid);
  const now = Date.now();
  let processed = 0;

  const finalizeCleanedEntry = async (groupId: string) => {
    await cleanupStaleUserGroupIndexEntry(db, uid, groupId, 'terminal', testOpts).catch(() => {});
    await repo.compactCompletedDeletionJournal(groupId, accountKey).catch(() => {});
    await repo.removeCloudDeleteQueueRecord(uid, groupId);
  };

  const handleTerminalCleanup = async (
    entry: CloudDeleteQueueRecord,
  ): Promise<{ cleaned: boolean; record: CloudDeleteQueueRecord }> => {
    const cleanup = await executeTerminalGroupCloudCleanup(
      db,
      { groupId: entry.groupId, uid },
      testOpts,
    );
    if (cleanup.status === 'cleaned') {
      await finalizeCleanedEntry(entry.groupId);
      return { cleaned: true, record: { ...entry, status: 'cleaned', updatedAt: Date.now() } };
    }
    return {
      cleaned: false,
      record: {
        ...entry,
        status: 'closed',
        ...(cleanup.status === 'partial' || cleanup.status === 'lease_held' || cleanup.status === 'lease_lost'
          ? { nextAttemptAt: Date.now() + 1_000 }
          : {}),
        updatedAt: Date.now(),
      },
    };
  };

  for (const entry of entries) {
    if (entry.status === 'cleaned' || entry.status === 'blocked') continue;
    if (entry.nextAttemptAt && entry.nextAttemptAt > now) continue;

    const [journal, tombstone] = await Promise.all([
      repo.getDeletionJournal(entry.groupId, accountKey),
      repo.getGroupTombstone(entry.groupId, accountKey),
    ]);
    if (journal?.status !== 'completed' || !tombstone || tombstone.clearedAt !== undefined) {
      continue;
    }

    try {
      const groupSnap = await getDocFromServer(doc(db, 'groups', entry.groupId));
      if (!groupSnap.exists()) {
        await cleanupStaleUserGroupIndexEntry(db, uid, entry.groupId, 'missing', testOpts).catch(() => {});
        await repo.compactCompletedDeletionJournal(entry.groupId, accountKey).catch(() => {});
        await repo.removeCloudDeleteQueueRecord(uid, entry.groupId);
        processed++;
        continue;
      }

      const groupData = groupSnap.data();
      if (groupData.cleanupStatus === 'cleanup_complete') {
        await finalizeCleanedEntry(entry.groupId);
        processed++;
        continue;
      }

      if (groupData.isTerminal === true) {
        const terminalRes = await handleTerminalCleanup(entry);
        if (!terminalRes.cleaned) {
          await repo.putCloudDeleteQueueRecord(terminalRes.record);
        }
        processed++;
        continue;
      }

      const activeUIDs = resolveActiveAuthenticatedUIDs(groupData.memberUIDs);
      if (entry.action === 'leave' && !activeUIDs.includes(uid)) {
        // Departed member already left in cloud; clear local queue entry without waiting on cloud cleanup.
        await cleanupStaleUserGroupIndexEntry(db, uid, entry.groupId, 'terminal', testOpts).catch(() => {});
        await repo.compactCompletedDeletionJournal(entry.groupId, accountKey).catch(() => {});
        await repo.removeCloudDeleteQueueRecord(uid, entry.groupId);
        processed++;
        continue;
      } else {
        await repo.putCloudDeleteQueueRecord({
          ...entry,
          status: 'blocked',
          lastError: 'The cloud lifecycle transition must be confirmed before cleanup.',
          updatedAt: Date.now(),
        });
        processed++;
        continue;
      }
    } catch (error) {
      const transient = isTransientSyncError(error);
      const attemptCount = entry.attemptCount + 1;
      await repo.putCloudDeleteQueueRecord({
        ...entry,
        status: transient && attemptCount < 8 ? 'pending' : 'failed',
        attemptCount,
        nextAttemptAt: transient ? Date.now() + Math.min(60_000, 2000 * 2 ** attemptCount) : undefined,
        lastError: error instanceof Error ? error.message : String(error),
        updatedAt: Date.now(),
      });
    }
  }

  return { processed, skippedDisabled: false };
}
