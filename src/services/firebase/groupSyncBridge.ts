/**
 * FinSync - Firestore Remote Ingestion Bridge (GroupSyncBridge)
 * Connects Firestore real-time subscriptions to IndexedDbRepository#applyRemoteRecord()
 * supporting Groups, Members, Expenses, Payers, Splits, Settlements, and Activity.
 */

import { expenseSyncCursorKey } from '../../groupExpenseRepository/expenseSyncCheckpoint';
import { getGlobalGroupRepository } from '../../groupExpenseRepository/indexedDbRepository';
import { getCurrentUID } from './authService';
import { getFirestoreDB } from './firebaseConfig';
import {
  Timestamp,
  collection,
  doc,
  getDocFromServer,
  onSnapshot,
  query,
  where,
  type DocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import type { ExpenseRevisionProof, RemoteRecord } from '../../groupExpenseRepository/repository';
import type { CloudDeletionStatus, Group } from '../../groupExpenseRepository/domain';
import type { SharedGroup } from '../../types/groupExpense';
import { readGroupLogo } from '../../utils/groupLogo';
import { persistDiscoveredGroup } from '../../hooks/groupExpenseUiRepository';
import { createExpenseIngestion, restartableListener, type ExpenseIngestionDiagnostics } from './expenseIngestion';
import { loadExpenseAncestorProofs } from './expenseWire';
import { decodeMemberDocument } from './groupPublication';

type BridgeDiagnostics = ExpenseIngestionDiagnostics & { serverReady?: boolean };
type Observer = (diagnostics: BridgeDiagnostics) => void;

interface ActiveBridgeEntry {
  uid: string;
  subscribe: (observer?: Observer) => () => void;
  stopNow: () => void;
}

const activeSubscriptions = new Map<string, ActiveBridgeEntry>();
const GRACE_PERIOD_MS = 60_000;

function readExpenseCursor(groupId: string): Timestamp | undefined {
  try {
    const raw = globalThis.localStorage?.getItem(expenseSyncCursorKey(groupId));
    if (!raw) return;
    const [seconds, nanoseconds] = JSON.parse(raw) as number[];
    return new Timestamp(seconds, nanoseconds);
  } catch { return undefined; }
}

function writeExpenseCursor(groupId: string, boundary: Timestamp): void {
  try {
    const previous = readExpenseCursor(groupId);
    if (!previous || previous.valueOf() < boundary.valueOf()) {
      globalThis.localStorage?.setItem(expenseSyncCursorKey(groupId), JSON.stringify([boundary.seconds, boundary.nanoseconds]));
    }
  } catch { /* The next open reuses the last durable boundary. */ }
}

export function stopGroupSyncBridgeNow(groupId: string): void {
  activeSubscriptions.get(groupId)?.stopNow();
}

export function stopAccountGroupSyncBridges(uid: string): void {
  for (const bridge of activeSubscriptions.values()) {
    if (bridge.uid === uid) bridge.stopNow();
  }
}

export async function waitForSharedGroupServerSync(groupId: string, uid: string): Promise<void> {
  if (getCurrentUID() !== uid) throw new Error('The signed-in account changed.');
  let stop: (() => void) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Group synchronization could not be verified. Try again when online.')), 20_000);
      stop = startGroupSyncBridge(groupId, status => {
        if (getCurrentUID() !== uid) reject(new Error('The signed-in account changed.'));
        else if (status.serverReady) resolve();
      });
    });
  } finally {
    clearTimeout(timeout);
    stop?.();
  }
}

function toTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    const ms = (value as { toMillis: () => number }).toMillis();
    if (Number.isSafeInteger(ms) && ms >= 0) return ms;
  }
  return undefined;
}

export function isLocalOnlyGroupRecord(
  group: Pick<Group, 'publicationState' | 'publicationIntent'> | undefined,
): boolean {
  if (!group || group.publicationIntent) return false;
  return group.publicationState === 'local_only';
}

export function canGroupAttachCloudSyncBridge(params: {
  uid: string | null | undefined;
  group?: Pick<Group, 'publicationState' | 'publicationIntent' | 'deletedAt' | 'isTerminal' | 'cleanupStatus'>;
  tombstoned?: boolean;
}): { allowed: boolean; reason?: string } {
  const { uid, group, tombstoned } = params;
  if (!uid || uid === 'user_me') {
    return { allowed: false, reason: 'unauthenticated' };
  }
  if (tombstoned) {
    return { allowed: false, reason: 'tombstoned' };
  }
  if (!group) {
    return { allowed: true };
  }
  if (isLocalOnlyGroupRecord(group)) {
    return { allowed: false, reason: 'local_only' };
  }
  if (group.cleanupStatus === 'cleanup_complete' || group.isTerminal === true) {
    return { allowed: false, reason: 'terminal' };
  }
  return { allowed: true };
}

export function startGroupSyncBridge(groupId: string, observer?: Observer): () => void {
  const uid = getCurrentUID();
  const db = getFirestoreDB();
  if (!db || !uid || uid === 'user_me') return () => {};

  const existing = activeSubscriptions.get(groupId);
  if (existing?.uid === uid) return existing.subscribe(observer);
  existing?.stopNow();

  const unsubscribers: Array<() => void> = [];
  const reconnectListeners: Array<() => void> = [];
  const observers = new Set<Observer>();
  const repo = getGlobalGroupRepository();
  const online = () => typeof navigator === 'undefined' || navigator.onLine;
  const failedListeners = new Set<string>();
  const pendingServerSnapshots = new Set(['group', 'members', 'expenses', 'settlements']);
  let closed = false;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let diagnostics: BridgeDiagnostics = { temporary: 0, recovery: 0, listenerUnavailable: false };
  let pendingCursor: Timestamp | undefined;
  let expenseDiagnostics = diagnostics;
  let settlementDiagnostics = diagnostics;
  const verifiedMemberProgress = new Map<string, ExpenseRevisionProof>();
  const reportCombined = () => {
    const temporary = expenseDiagnostics.temporary + settlementDiagnostics.temporary;
    const recovery = expenseDiagnostics.recovery + settlementDiagnostics.recovery;
    const listenerUnavailable = expenseDiagnostics.listenerUnavailable || settlementDiagnostics.listenerUnavailable;
    diagnostics = { temporary, recovery, listenerUnavailable, serverReady:
      !closed && !listenerUnavailable && temporary === 0 && recovery === 0 && pendingServerSnapshots.size === 0 };
    for (const callback of observers) callback(diagnostics);
  };

  const readReceipt = async (operationId: string) => {
      const snapshot = await getDocFromServer(doc(db, 'groups', groupId, 'operationReceipts', operationId));
      if (snapshot.metadata.hasPendingWrites) {
        throw Object.assign(new Error('Receipt is awaiting server confirmation.'), { code: 'unavailable' });
      }
      return snapshot.data();
  };
  const ingestion = createExpenseIngestion({
    groupId, repo, online, readReceipt, acceptVerifiedSharedHead: true,
    report: next => {
      expenseDiagnostics = next;
      if (!closed && next.temporary === 0 && next.recovery === 0 && !next.listenerUnavailable && pendingCursor) {
        writeExpenseCursor(groupId, pendingCursor);
      }
      reportCombined();
    },
  });
  const settlementIngestion = createExpenseIngestion({
    groupId, repo, online, readReceipt, kind: 'settlement', acceptVerifiedSharedHead: true,
    report: next => { settlementDiagnostics = next; reportCombined(); },
  });

  function watch<T extends DocumentSnapshot | QuerySnapshot>(
    name: string,
    subscribe: (next: (snapshot: T) => void, fail: (error: unknown) => void) => () => void,
    consume: (snapshot: T, first: boolean) => void | Promise<void>,
  ) {
    failedListeners.add(name);
    ingestion.setListenerUnavailable(true);
    let applications = Promise.resolve();
    let latestSnapshot = 0;
    const listener = restartableListener<{ snapshot: T; first: boolean }>({
      listen: (next, fail) => {
        let first = true;
        return subscribe(snapshot => {
          if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
            if (snapshot.metadata.fromCache) {
              failedListeners.add(name);
              ingestion.setListenerUnavailable(true);
            }
            first = true;
            return;
          }
          next({ snapshot, first });
          first = false;
        }, fail);
      },
      next: ({ snapshot, first }) => {
        const snapshotVersion = ++latestSnapshot;
        pendingServerSnapshots.add(name);
        reportCombined();
        applications = applications.then(async () => {
          if (closed || getCurrentUID() !== uid) return;
          await consume(snapshot, first);
          if (snapshotVersion === latestSnapshot) pendingServerSnapshots.delete(name);
          reportCombined();
        }).catch(error => console.warn('[SyncBridge] Snapshot application failed:', error));
      },
      isServerSnapshot: () => true,
      online,
      setUnavailable: unavailable => {
        if (unavailable) failedListeners.add(name);
        else failedListeners.delete(name);
        ingestion.setListenerUnavailable(failedListeners.size > 0);
      },
    });
    unsubscribers.push(listener.stop);
    reconnectListeners.push(listener.reconnect);
  }

  const stopNow = () => {
    if (graceTimer !== undefined) {
      clearTimeout(graceTimer);
      graceTimer = undefined;
    }
    if (closed) return;
    closed = true;
    ingestion.stop();
    settlementIngestion.stop();
    for (const stop of unsubscribers) stop();
    activeSubscriptions.delete(groupId);
  };

  const subscribe = (callback?: Observer) => {
    if (graceTimer !== undefined) {
      clearTimeout(graceTimer);
      graceTimer = undefined;
    }
    const listener: Observer = next => callback?.(next);
    observers.add(listener);
    listener(diagnostics);
    return () => {
      if (!observers.delete(listener) || observers.size > 0) return;
      graceTimer = setTimeout(stopNow, GRACE_PERIOD_MS);
    };
  };

  activeSubscriptions.set(groupId, { uid, subscribe, stopNow });

  const startListeners = async () => {
    await repo.initialize();
    if (closed || getCurrentUID() !== uid) {
      stopNow();
      return;
    }
    const accountKey = `account:${uid}`;
    repo.setActiveAccountKey(accountKey);
    const [tombstoned, localGroup] = await Promise.all([
      repo.isGroupTombstoned(groupId, accountKey).catch(() => false),
      repo.getGroup(groupId).catch(() => undefined),
    ]);
    if (closed || getCurrentUID() !== uid) {
      stopNow();
      return;
    }
    const gate = canGroupAttachCloudSyncBridge({ uid: getCurrentUID(), group: localGroup, tombstoned });
    if (!gate.allowed) {
      stopNow();
      return;
    }

    // 1. Group metadata subscription (reconciles soft-delete, restore, rename, archive, credentials)
    const groupRef = doc(db, 'groups', groupId);
    watch<DocumentSnapshot>('group', (next, error) => onSnapshot(groupRef, { includeMetadataChanges: true }, next, error), async snap => {
    if (closed) return;
    if (!snap.exists()) throw new Error('The group is missing from the server.');
    const data = snap.data();
    const tombstonedLocally = await repo.isGroupTombstoned(snap.id).catch(() => false);
    if (data.cleanupStatus === 'cleanup_complete') {
      stopGroupSyncBridgeNow(snap.id);
      return;
    }
    if (tombstonedLocally) {
      if (data.isTerminal === true) {
        stopGroupSyncBridgeNow(snap.id);
      }
      return;
    }
    if (closed) return;
    const createdAt = toTimestampMs(data.createdAt);
    const updatedAt = toTimestampMs(data.updatedAt);
    if ((data.id !== undefined && data.id !== snap.id) || typeof data.name !== 'string' || !data.name.trim() ||
        typeof data.currency !== 'string' || !data.currency.trim() || createdAt === undefined ||
        updatedAt === undefined || updatedAt < createdAt ||
        (data.revision !== undefined && (!Number.isSafeInteger(data.revision) || data.revision < 1))) {
      throw new Error('The server returned invalid group metadata.');
    }

    const deletedAt = data.isDeleted === true ? (toTimestampMs(data.deletedAt) ?? updatedAt) : undefined;
    const deletedBy = data.isDeleted === true && typeof data.deletedBy === 'string' ? data.deletedBy : undefined;
    const deletedByName = data.isDeleted === true && typeof data.deletedByName === 'string' ? data.deletedByName : undefined;
    const inviteToken = typeof data.inviteToken === 'string' && data.inviteToken ? data.inviteToken : undefined;
    const accessCode = typeof data.accessCode === 'string' && data.accessCode ? data.accessCode : undefined;
    const inviteTokenStatus = data.inviteTokenStatus === 'revoked' ? 'revoked' as const : inviteToken ? 'active' as const : undefined;
    const accessCodeStatus = data.accessCodeStatus === 'revoked' ? 'revoked' as const : accessCode ? 'active' as const : undefined;
    const cloudDeletedMemberUIDs = Array.isArray(data.deletedMemberUIDs)
      ? data.deletedMemberUIDs.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : undefined;
    const departedMemberUIDs = Array.isArray(data.departedMemberUIDs)
      ? data.departedMemberUIDs.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : undefined;
    const departedMemberIds = Array.isArray(data.departedMemberIds)
      ? data.departedMemberIds.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : undefined;
    const rawDeletionStatus = data.deletionStatus;
    const deletionStatus: CloudDeletionStatus = data.isTerminal === true
      ? 'terminal'
      : (rawDeletionStatus === 'active' ||
          rawDeletionStatus === 'terminal' ||
          rawDeletionStatus === 'cleanup_in_progress' ||
          rawDeletionStatus === 'cleanup_complete')
        ? rawDeletionStatus
        : 'active';
    const cleanupStatus =
      data.cleanupStatus === 'pending' ||
      data.cleanupStatus === 'partial' ||
      data.cleanupStatus === 'cleanup_in_progress' ||
      data.cleanupStatus === 'cleanup_complete'
        ? data.cleanupStatus
        : undefined;
    const rawLease = data.cleanupLease;
    const cleanupLease =
      rawLease && typeof rawLease === 'object' && typeof rawLease.ownerUid === 'string' && typeof rawLease.leaseId === 'string'
        ? {
            ownerUid: rawLease.ownerUid,
            leaseId: rawLease.leaseId,
            fenceToken: Number(rawLease.fenceToken ?? 0),
            acquiredAt: toTimestampMs(rawLease.acquiredAt) ?? updatedAt,
            expiresAt: toTimestampMs(rawLease.expiresAt) ?? updatedAt,
          }
        : null;

    try {
      const existing = await repo.getGroup(snap.id);
      if (closed || (await repo.isGroupTombstoned(snap.id).catch(() => false))) return;
      if (existing) {
        await repo.syncCloudGroupMetadata(snap.id, {
          name: data.name,
          ...(data.logoDataUrl !== undefined ? { logoDataUrl: readGroupLogo(data.logoDataUrl) } : {}),
          description: typeof data.description === 'string' ? data.description : undefined,
          currency: data.currency,
          archivedAt: data.isArchived ? updatedAt : undefined,
          deletedAt,
          deletedBy,
          deletedByName,
          updatedAt,
          ...(typeof data.revision === 'number' ? { revision: data.revision } : {}),
          ...(typeof data.lastOperationId === 'string' ? { lastOperationId: data.lastOperationId } : {}),
          ...(inviteToken ? { inviteToken, inviteTokenStatus } : {}),
          ...(accessCode ? { accessCode, accessCodeStatus } : {}),
          ...(cloudDeletedMemberUIDs !== undefined ? { cloudDeletedMemberUIDs } : {}),
          ...(departedMemberUIDs !== undefined ? { departedMemberUIDs } : {}),
          ...(departedMemberIds !== undefined ? { departedMemberIds } : {}),
          ...(data.isTerminal === true ? { isTerminal: true } : {}),
          ...(typeof data.terminatedBy === 'string' ? { terminalClosedBy: data.terminatedBy } : {}),
          ...(toTimestampMs(data.terminatedAt) !== undefined ? { terminalClosedAt: toTimestampMs(data.terminatedAt) } : {}),
          ...(typeof data.terminalReason === 'string' ? { terminalReason: data.terminalReason } : {}),
          deletionStatus,
          ...(cleanupStatus !== undefined ? { cleanupStatus } : {}),
          cleanupLease,
        });
      } else if (deletedAt === undefined && data.isTerminal !== true) {
        await persistDiscoveredGroup(repo, snap.id, { ...data, id: snap.id } as Partial<SharedGroup>);
      }
    } catch (err) {
      console.warn('[SyncBridge] Reconcile group metadata warning:', err);
      throw err;
    }

    if (closed || (await repo.isGroupTombstoned(snap.id).catch(() => false))) return;
    if (inviteToken || accessCode) {
      await repo.cacheGroupJoinCredentials(snap.id, {
        inviteToken,
        accessCode,
      }).catch(() => {});
    }
  });

  // 2. Members subscription with causal revision & ancestor proof verification
  const membersRef = collection(db, 'groups', groupId, 'members');
  watch<QuerySnapshot>('members', (next, error) => onSnapshot(membersRef, { includeMetadataChanges: true }, next, error), async (snapshot, first) => {
    if (closed || (await repo.isGroupTombstoned(groupId).catch(() => false))) return;
    let failure: unknown;
    for (const change of serverChanges(snapshot, first)) {
      if (closed) return;
      if (change.type === 'added' || change.type === 'modified') {
        const data = change.doc.data() as Record<string, unknown>;
        const memberId = change.doc.id;
        try {
          const remoteRecord = await decodeMemberDocument(groupId, memberId, data);
          if (remoteRecord.requireVerifiedCausality && remoteRecord.parentOperationIds?.length) {
            const known = await repo.getFinancialKnownOperationIds(groupId, memberId, 'member');
            try {
              remoteRecord.ancestorProofs = await loadExpenseAncestorProofs(
                remoteRecord,
                known,
                readReceipt,
                verifiedMemberProgress,
              );
            } catch (ancErr: any) {
              if (ancErr?.kind === 'legacy-ancestry') {
                // Allow legacy member documents whose earlier receipts lacked memberRevision.
                const { requireVerifiedCausality: _req, ancestorProofs: _anc, ...legacyRecord } = remoteRecord;
                await repo.applyRemoteRecord(legacyRecord);
                continue;
              }
              throw ancErr;
            }
          }
          await repo.applyRemoteRecord({ ...remoteRecord, acceptVerifiedSharedHead: true });
        } catch (err) {
          console.warn('[SyncBridge] Apply member remote record warning:', err);
          failure = err;
        }
      }
    }
    if (failure) throw failure;
  });

  // 3. Expenses subscription with incremental cursor (avoids re-reading historical expenses when already cached locally)
  void (async () => {
    await repo.initialize();
    if (closed || (await repo.isGroupTombstoned(groupId).catch(() => false))) return;
    const savedCursor = readExpenseCursor(groupId);
    const localSample = savedCursor ? await repo.listExpenses(groupId, { limit: 1 }).catch(() => ({ items: [] })) : { items: [] };
    if (closed || (await repo.isGroupTombstoned(groupId).catch(() => false))) return;

    const useIncremental = savedCursor !== undefined && localSample.items.length > 0;
    const expensesCol = collection(db, 'groups', groupId, 'expenses');
    const expensesSource = useIncremental
      ? query(expensesCol, where('synchronizedAt', '>=', savedCursor))
      : expensesCol;

    watch<QuerySnapshot>('expenses', (next, error) => onSnapshot(expensesSource, { includeMetadataChanges: true }, next, error),
      async (snapshot, first) => {
        if (closed || (await repo.isGroupTombstoned(groupId).catch(() => false))) return;
        for (const docSnap of snapshot.docs) {
          const timestamp = docSnap.data()?.synchronizedAt;
          if (timestamp instanceof Timestamp && (!pendingCursor || timestamp.valueOf() > pendingCursor.valueOf())) {
            pendingCursor = timestamp;
          }
        }
        await ingestion.receive(
          serverChanges(snapshot, first).map(change => ({ id: change.doc.id, data: change.type === 'removed' ? undefined : change.doc.data() })),
          !useIncremental && first ? new Set(snapshot.docs.map(document => document.id)) : undefined,
        );
      });
  })().catch(err => console.warn('[SyncBridge] Failed to start incremental expense listener:', err));

  unsubscribers.push(repo.subscribe(groupId, change => {
    if (change.entityKind === 'group' || change.entityKind === 'member') {
      void ingestion.dependencyCommitted(change.entityId);
      void settlementIngestion.dependencyCommitted(change.entityId);
    }
  }));
  if (typeof window !== 'undefined') {
    const reconnect = () => {
      for (const restart of reconnectListeners) restart();
      void ingestion.reconnect();
      void settlementIngestion.reconnect();
    };
    window.addEventListener('online', reconnect);
    unsubscribers.push(() => window.removeEventListener('online', reconnect));
  }

    const settlementsRef = collection(db, 'groups', groupId, 'settlements');
    watch<QuerySnapshot>('settlements', (next, error) => onSnapshot(settlementsRef, { includeMetadataChanges: true }, next, error),
      async (snapshot, first) => {
        if (closed || (await repo.isGroupTombstoned(groupId).catch(() => false))) return;
        await settlementIngestion.receive(serverChanges(snapshot, first).map(change => ({
          id: change.doc.id, data: change.type === 'removed' ? undefined : change.doc.data(),
        })));
      });
  };

  void startListeners().catch(err => {
    console.warn('[SyncBridge] Failed to initialize cloud sync bridge:', err);
    stopNow();
  });

  return subscribe(observer);
}

function serverChanges(snapshot: QuerySnapshot, first: boolean) {
  return first ? snapshot.docs.map(document => ({ type: 'added' as const, doc: document }))
    : snapshot.docChanges({ includeMetadataChanges: true });
}
