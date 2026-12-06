/**
 * FinSync - Outbox Background Synchronization Worker
 * Publishes leased repository operations via the canonical Firestore transactions.
 */

import { getGlobalGroupRepository } from '../../groupExpenseRepository/indexedDbRepository';
import { getFirebaseAuth, getFirestoreDB, initFirebase } from './firebaseConfig';
import { requireSharedGroupSession } from './authService';
import { publishGroupRelatedOperation, SharedMembershipBalanceError, SharedSettlementBalanceError } from './groupPublication';
import { getRuntimeFirebaseEnvironment } from './firebaseEnvironment';
import { doc, getDocFromServer, type DocumentData, type Firestore } from 'firebase/firestore';
import type { CloudDeletionStatus, OutboxOperation } from '../../groupExpenseRepository/domain';
import { publishExpenseOperation } from './expensePublication';
import { FinancialHeadConflict, type GroupExpenseRepository, RepositoryStorageError } from '../../groupExpenseRepository/repository';
import { getGroupDeletionEpoch, registerGroupAbortController } from '../../groupExpenseRepository/groupDeletion';
import { CLOUD_GROUP_DELETION_ENABLED, processCloudDeleteQueue } from './cloudGroupDeletion';
import { createExpenseIngestion, isTransientSyncError } from './expenseIngestion';
import { readGroupLogo } from '../../utils/groupLogo';
import { isAndroidAppResetRequested } from '../androidAppResetState';

const WORKER_ID = `worker_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
const LEASE_MS = 30000;
const RETRY_BASE_MS = 2000;

let workerInterval: any = null;
let activeRunPromise: Promise<ProcessOutboxResult> | null = null;

export interface ProcessOutboxOptions {
  expectedUid?: string;
  targetOperationId?: string;
  groupId?: string;
  manual?: boolean;
  invitationOnly?: boolean;
}

export interface ProcessOutboxResult {
  ok: boolean;
  reason?: 'offline' | 'unauthenticated' | 'local_only' | 'firebase_unavailable' | 'partial_failure' | 'error';
  pushedCount: number;
  pendingCount: number;
  failedCount: number;
  lastError?: string;
  message: string;
}

function toTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    const ms = (value as { toMillis: () => number }).toMillis();
    if (Number.isSafeInteger(ms) && ms >= 0) return ms;
  }
  return undefined;
}

function parseCloudDeletionStatus(value: unknown): CloudDeletionStatus | undefined {
  return value === 'active' ||
    value === 'terminal' ||
    value === 'cleanup_in_progress' ||
    value === 'cleanup_complete'
    ? value
    : undefined;
}

export function buildCloudMetadataSyncPatch(
  data: DocumentData,
  fallback?: { name?: string; currency?: string },
) {
  const updatedAt = toTimestampMs(data.updatedAt) ?? Date.now();
  const deletedAt = data.isDeleted === true ? (toTimestampMs(data.deletedAt) ?? updatedAt) : undefined;
  const deletedBy = data.isDeleted === true && typeof data.deletedBy === 'string' ? data.deletedBy : undefined;
  const deletedByName = data.isDeleted === true && typeof data.deletedByName === 'string' ? data.deletedByName : undefined;
  const deletionStatus = data.isTerminal === true
    ? 'terminal'
    : (parseCloudDeletionStatus(data.deletionStatus) ?? 'active');
  const cleanupStatus =
    data.cleanupStatus === 'pending' ||
    data.cleanupStatus === 'partial' ||
    data.cleanupStatus === 'cleanup_in_progress' ||
    data.cleanupStatus === 'cleanup_complete'
      ? data.cleanupStatus
      : undefined;
  const rawLease = data.cleanupLease;
  const cleanupLease =
    rawLease &&
    typeof rawLease === 'object' &&
    typeof (rawLease as { ownerUid?: unknown }).ownerUid === 'string' &&
    typeof (rawLease as { leaseId?: unknown }).leaseId === 'string'
      ? {
          ownerUid: String((rawLease as { ownerUid: string }).ownerUid),
          leaseId: String((rawLease as { leaseId: string }).leaseId),
          fenceToken: Number((rawLease as { fenceToken?: unknown }).fenceToken ?? 0),
          acquiredAt: toTimestampMs((rawLease as { acquiredAt?: unknown }).acquiredAt) ?? updatedAt,
          expiresAt: toTimestampMs((rawLease as { expiresAt?: unknown }).expiresAt) ?? updatedAt,
        }
      : null;

  return {
    ...(typeof data.name === 'string' ? { name: data.name } : fallback?.name ? { name: fallback.name } : {}),
    ...(data.logoDataUrl !== undefined ? { logoDataUrl: readGroupLogo(data.logoDataUrl) } : {}),
    description: typeof data.description === 'string' ? data.description : undefined,
    ...(typeof data.currency === 'string' ? { currency: data.currency } : fallback?.currency ? { currency: fallback.currency } : {}),
    archivedAt: data.isArchived ? updatedAt : undefined,
    deletedAt,
    deletedBy,
    deletedByName,
    updatedAt,
    ...(typeof data.revision === 'number' ? { revision: data.revision } : {}),
    ...(typeof data.lastOperationId === 'string' ? { lastOperationId: data.lastOperationId } : {}),
    ...(Array.isArray(data.deletedMemberUIDs)
      ? { cloudDeletedMemberUIDs: data.deletedMemberUIDs.filter((u): u is string => typeof u === 'string') }
      : {}),
    ...(Array.isArray(data.departedMemberUIDs)
      ? { departedMemberUIDs: data.departedMemberUIDs.filter((u): u is string => typeof u === 'string') }
      : {}),
    ...(data.isTerminal === true ? { isTerminal: true } : {}),
    ...(typeof data.terminatedBy === 'string' ? { terminalClosedBy: data.terminatedBy } : {}),
    ...(toTimestampMs(data.terminatedAt) !== undefined ? { terminalClosedAt: toTimestampMs(data.terminatedAt) } : {}),
    ...(typeof data.terminalReason === 'string' ? { terminalReason: data.terminalReason } : {}),
    deletionStatus,
    ...(cleanupStatus !== undefined ? { cleanupStatus } : {}),
    cleanupLease,
  };
}

export async function classifyPermissionDeniedAgainstGroup(
  repo: Pick<GroupExpenseRepository, 'syncCloudGroupMetadata' | 'getGroup'>,
  db: Firestore,
  groupId: string,
  error: unknown,
): Promise<unknown> {
  const errCode = (error as { code?: string })?.code;
  if (errCode !== 'permission-denied') return error;
  const snap = await getDocFromServer(doc(db, 'groups', groupId)).catch(() => null);
  if (!snap) return error;
  if (!snap.exists()) {
    return Object.assign(
      new Error('Blocked because this group no longer exists on the server.'),
      { code: 'group-terminal' },
    );
  }
  const data = snap.data();
  const status = parseCloudDeletionStatus(data.deletionStatus);
  const local = await repo.getGroup(groupId).catch(() => undefined);
  if (data.isTerminal === true || status === 'terminal' || status === 'cleanup_in_progress' || status === 'cleanup_complete') {
    if (local) {
      await repo.syncCloudGroupMetadata(groupId, buildCloudMetadataSyncPatch(data, local)).catch(() => {});
    }
    return Object.assign(
      new Error('Blocked because this group has been permanently closed.'),
      { code: 'group-terminal' },
    );
  }
  return error;
}

export async function processOutboxQueue(
  arg?: string | ProcessOutboxOptions,
): Promise<ProcessOutboxResult> {
  const opts: ProcessOutboxOptions = typeof arg === 'string' ? { targetOperationId: arg } : (arg ?? {});
  if (isAndroidAppResetRequested()) {
    return {
      ok: false, reason: 'error', pushedCount: 0, pendingCount: 0, failedCount: 0,
      message: 'Group sync is paused while Android clears local app data.',
    };
  }
  const { targetOperationId, groupId, expectedUid, manual = false, invitationOnly = false } = opts;
  const repo = getGlobalGroupRepository();
  if (groupId) {
    await repo.initialize();
    const group = await repo.getGroup(groupId);
    if (group?.publicationState === 'local_only' && !group.publicationIntent) {
      return {
        ok: false, reason: 'local_only', pushedCount: 0, pendingCount: 0, failedCount: 0,
        message: 'This group is saved on this device. Use Share Invitation to publish it.',
      };
    }
  }

  if (!getRuntimeFirebaseEnvironment().verified || !initFirebase()) {
    return {
      ok: false,
      reason: 'firebase_unavailable',
      pushedCount: 0,
      pendingCount: 0,
      failedCount: 0,
      message: 'Cloud sync is not configured in this environment.',
    };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const uid = getFirebaseAuth()?.currentUser?.uid;
    const details = uid
      ? await getGlobalGroupRepository().getCloudOutboxDetails(uid, groupId).catch(() => null)
      : null;
    return {
      ok: false,
      reason: 'offline',
      pushedCount: 0,
      pendingCount: details?.pendingCount ?? 0,
      failedCount: details?.failedCount ?? 0,
      message: 'You are offline. Changes are saved locally and will sync when back online.',
    };
  }

  const auth = getFirebaseAuth();
  let publisherUid: string;
  try {
    publisherUid = (await requireSharedGroupSession(expectedUid)).uid;
  } catch (error) {
    return {
      ok: false,
      reason: 'unauthenticated',
      pushedCount: 0,
      pendingCount: 0,
      failedCount: 0,
      message: error instanceof Error ? error.message : 'Sign in with Google to sync group expenses.',
    };
  }

  const db = getFirestoreDB();
  if (!db) {
    return {
      ok: false,
      reason: 'firebase_unavailable',
      pushedCount: 0,
      pendingCount: 0,
      failedCount: 0,
      message: 'Cloud database is unavailable right now.',
    };
  }

  while (activeRunPromise) {
    if (!manual && !invitationOnly && !groupId && !targetOperationId) return activeRunPromise;
    await activeRunPromise.catch(() => undefined);
  }

  const run = (async (): Promise<ProcessOutboxResult> => {
    await repo.initialize();

    if (manual) {
      await repo.prepareManualOutboxRetry(groupId);
    }

    let totalPushed = 0;
    let membershipError: string | undefined;
    const maxCycles = targetOperationId ? 1 : (manual || invitationOnly ? 25 : 10);
    for (let cycle = 0; cycle < maxCycles && !isAndroidAppResetRequested(); cycle++) {
      const succeeded = await runOutboxCycle(repo, publisherUid!, async op => {
        if (auth?.currentUser?.uid !== publisherUid) throw new Error('The signed-in account changed.');
        try {
          await reconcileAndExecuteOperation(repo, db, op);
        } catch (error) {
          if (error instanceof SharedMembershipBalanceError) membershipError = error.message;
          throw error;
        }
      }, targetOperationId, invitationOnly ? groupId : undefined, groupId);
      totalPushed += succeeded;
      if (succeeded === 0) break;
    }

    if (CLOUD_GROUP_DELETION_ENABLED && !isAndroidAppResetRequested()) {
      await processCloudDeleteQueue({ repo, db, uid: publisherUid! }).catch(() => {});
    }

    if (manual && groupId && !isAndroidAppResetRequested()) {
      const currentGroup = await repo.getGroup(groupId).catch(() => undefined);
      const isTombstoned = await repo.isGroupTombstoned(groupId).catch(() => false);
      if (currentGroup && !isTombstoned && currentGroup.publicationState === 'published') {
        const snap = await getDocFromServer(doc(db, 'groups', groupId)).catch(() => null);
        if (snap && snap.exists()) {
          const data = snap.data() as Record<string, unknown>;
          await repo.syncCloudGroupMetadata(groupId, buildCloudMetadataSyncPatch(data, currentGroup)).catch(() => {});
        }
      }
    }

    const details = await repo.getCloudOutboxDetails(publisherUid, groupId);
    const remaining = details.pendingCount + details.failedCount;
    const effectiveError = membershipError ?? details.lastError;

    if (remaining > 0 || membershipError) {
      return {
        ok: false,
        reason: 'partial_failure',
        pushedCount: totalPushed,
        pendingCount: details.pendingCount,
        failedCount: details.failedCount,
        lastError: effectiveError,
        message: effectiveError
          ? `Cloud sync incomplete: ${effectiveError}`
          : `${remaining} change${remaining === 1 ? '' : 's'} still waiting to sync.`,
      };
    }

    return {
      ok: true,
      pushedCount: totalPushed,
      pendingCount: 0,
      failedCount: 0,
      message: totalPushed > 0
        ? `Synced ${totalPushed} change${totalPushed === 1 ? '' : 's'} to cloud!`
        : 'No pending outbound changes; remote updates were not checked.',
    };
  })();

  activeRunPromise = run;
  try {
    return await run;
  } finally {
    if (activeRunPromise === run) {
      activeRunPromise = null;
    }
  }
}

async function isGroupCancelledOrPurged(
  repo: ReturnType<typeof getGlobalGroupRepository>,
  groupId: string,
  epochBefore: number,
  aborted: boolean,
): Promise<boolean> {
  if (aborted || getGroupDeletionEpoch(groupId) !== epochBefore) return true;
  if (await repo.isGroupTombstoned(groupId).catch(() => false)) return true;
  const group = await repo.getGroup(groupId).catch(() => undefined);
  return !group;
}

export async function runOutboxCycle(
  repo: ReturnType<typeof getGlobalGroupRepository>,
  publisherUid: string,
  execute: (operation: OutboxOperation) => Promise<void>,
  targetOperationId?: string,
  invitationGroupId?: string,
  groupId?: string,
): Promise<number> {
  await repo.initialize();

  await repo.recoverExpiredOutboxLeases();

  // Group-level batching: limit claim to 10 operations maximum per cycle
  const claimResult = await repo.claimOutboxOperations({
    owner: WORKER_ID,
    leaseMs: LEASE_MS,
    limit: targetOperationId ? 1 : 10,
    operationId: targetOperationId,
    invitationGroupId,
    groupId,
    publisherUid,
  });

  let succeeded = 0;
  for (const op of claimResult.claimed) {
    const epochBefore = getGroupDeletionEpoch(op.groupId);
    const controller = new AbortController();
    const unregisterAbort = registerGroupAbortController(op.groupId, controller);
    try {
      if (await isGroupCancelledOrPurged(repo, op.groupId, epochBefore, controller.signal.aborted)) {
        continue;
      }
      if (isAndroidAppResetRequested()) break;
      await execute({ ...op, authenticatedUploaderUid: publisherUid });
      if (!isAndroidAppResetRequested() &&
          !(await isGroupCancelledOrPurged(repo, op.groupId, epochBefore, controller.signal.aborted))) {
        succeeded++;
      }
    } catch (err: any) {
      const missingOutboxRow =
        err instanceof RepositoryStorageError && /Outbox operation does not exist/i.test(err.message);
      if (
        (await isGroupCancelledOrPurged(repo, op.groupId, epochBefore, controller.signal.aborted)) ||
        (missingOutboxRow && (await repo.isGroupTombstoned(op.groupId).catch(() => false)))
      ) {
        continue;
      }
      const isFrozenOrTerminalRejection = err?.code === 'group-terminal' || err?.code === 'group-frozen';
      const rejectedExpenseMutation = (op.operationKind === 'expense.delete' || op.operationKind === 'expense.update') &&
        err?.code === 'permission-denied';
      const isPermanent = err instanceof FinancialHeadConflict || err instanceof SharedSettlementBalanceError ||
        err instanceof SharedMembershipBalanceError ||
        isFrozenOrTerminalRejection || rejectedExpenseMutation ||
        (op.entityKind === 'settlement' && (err?.code === 'permission-denied' || err?.code === 'not-found')) ||
        (op.entityKind !== 'expense' && op.entityKind !== 'settlement' && op.operationKind !== 'group.create' &&
          op.entityKind !== 'invitation' && !isTransientSyncError(err) &&
          (err?.code === 'permission-denied' || err?.code === 'not-found' || op.attemptCount >= 5));
      try {
        if (isPermanent) {
          await repo.recordOutboxPermanentRejection({
            operationId: op.id,
            leaseOwner: WORKER_ID,
            leaseToken: op.leaseToken || 'token',
            code: err?.code || 'permanent_failure',
            message: err?.message || 'Permanent synchronization rejection',
          });
        } else {
          const backoff = RETRY_BASE_MS * Math.pow(2, Math.min(op.attemptCount, 7));
          await repo.recordOutboxRetryableFailure({
            operationId: op.id,
            leaseOwner: WORKER_ID,
            leaseToken: op.leaseToken || 'token',
            error: err?.message || 'Retryable failure',
            nextAttemptAt: Date.now() + backoff,
          });
        }
      } catch (recordErr: any) {
        const deletedMidLease =
          recordErr instanceof RepositoryStorageError && /Outbox operation does not exist/i.test(recordErr.message);
        if (!deletedMidLease && !(await isGroupCancelledOrPurged(repo, op.groupId, epochBefore, controller.signal.aborted))) {
          throw recordErr;
        }
      }
    } finally {
      unregisterAbort();
    }
  }
  return succeeded;
}

async function reconcileAndExecuteOperation(repo: ReturnType<typeof getGlobalGroupRepository>, db: Firestore, op: OutboxOperation): Promise<void> {
  if (!op.leaseToken) throw new Error('Missing lease token for outbox operation execution.');
  const epochBefore = getGroupDeletionEpoch(op.groupId);
  try {
    if (op.entityKind === 'expense') {
      await publishExpenseOperation(db, op);
    } else {
      const intent = (await repo.getGroup(op.groupId))?.publicationIntent;
      if (isAndroidAppResetRequested()) return;
      await publishGroupRelatedOperation(db, op, intent);
    }
  } catch (error) {
    if (getGroupDeletionEpoch(op.groupId) !== epochBefore || (await repo.isGroupTombstoned(op.groupId).catch(() => false))) {
      return;
    }
    if (error instanceof FinancialHeadConflict && (op.entityKind === 'expense' || op.entityKind === 'settlement')) {
      // The rejected transaction already read the server head. Verify it through normal ingestion.
      const ingestion = createExpenseIngestion({
        groupId: op.groupId, kind: op.entityKind, repo, acceptVerifiedSharedHead: true,
        readReceipt: async id => (await getDocFromServer(doc(db, 'groups', op.groupId, 'operationReceipts', id))).data(),
        online: () => false, report: () => {},
      });
      try {
        await ingestion.receive([{ id: op.entityId, data: error.head }]);
      } finally {
        ingestion.stop();
      }
      throw error;
    }
    throw await classifyPermissionDeniedAgainstGroup(repo, db, op.groupId, error);
  }
  if (getGroupDeletionEpoch(op.groupId) !== epochBefore || (await repo.isGroupTombstoned(op.groupId).catch(() => false))) {
    return;
  }
  try {
    await repo.acknowledgeOutboxOperation({
      operationId: op.id, acknowledgementId: `ack_${Date.now()}`, leaseOwner: WORKER_ID, leaseToken: op.leaseToken,
    });
  } catch (ackErr: any) {
    const deletedMidLease =
      ackErr instanceof RepositoryStorageError && /Outbox operation does not exist/i.test(ackErr.message);
    if (!deletedMidLease && !(await repo.isGroupTombstoned(op.groupId).catch(() => false))) {
      throw ackErr;
    }
  }
}

export function startOutboxWorker(): () => void {
  if (!getRuntimeFirebaseEnvironment().verified || !initFirebase()) return () => {};
  if (workerInterval) return () => {};
  const process = () => {
    void processOutboxQueue().catch(() => console.warn('[OutboxWorker] Could not process the durable queue.'));
  };
  workerInterval = setInterval(process, 10000);
  const startup = setTimeout(process, 2000);
  if (typeof window !== 'undefined') window.addEventListener('online', process);

  return () => {
    clearTimeout(startup);
    if (workerInterval) clearInterval(workerInterval);
    workerInterval = null;
    if (typeof window !== 'undefined') window.removeEventListener('online', process);
  };
}
