import {
  collection, doc, getDocFromServer, getDocsFromServer, query, where,
  type Firestore,
} from 'firebase/firestore';
import { getGlobalGroupRepository, type IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';
import { createExpenseIngestion } from './expenseIngestion';
import { getCurrentUID, requireSharedGroupSession } from './authService';
import { getFirestoreDB } from './firebaseConfig';
import { decodeMemberDocument } from './groupPublication';
import { loadExpenseAncestorProofs } from './expenseWire';
import { notifyReconciledGroupExpenses } from '../groupExpenseNotifications';

export interface GroupReconciliationResult {
  status: 'already_synced' | 'synchronized' | 'offline' | 'ineligible' | 'failed';
  serverRevision?: number;
  localRevision?: number;
  recovered?: boolean;
}

const tasks = new Map<string, Promise<GroupReconciliationResult>>();
const repositoryTaskIds = new WeakMap<object, number>();
let nextRepositoryTaskId = 1;
const online = () => typeof navigator === 'undefined' || navigator.onLine;

export interface GroupRevisionReconciliationDependencies {
  db?: Firestore;
  repo?: IndexedDbGroupExpenseRepository;
  currentUid?: () => string | null;
  online?: () => boolean;
  validateSession?: (uid: string) => Promise<void>;
}

/** Return joined account UIDs absent from the active local member bindings. */
export function findMissingMemberUids(
  cloudMemberUids: readonly string[],
  localMembers: readonly { accountUid?: string | null; status: string; deletedAt?: number }[],
): string[] {
  const locallyActive = new Set(localMembers
    .filter(member => member.status === 'active' && member.deletedAt === undefined && member.accountUid)
    .map(member => member.accountUid!));
  return [...new Set(cloudMemberUids.filter(uid => typeof uid === 'string' && uid.length > 0 && !locallyActive.has(uid)))];
}

async function reconcileMissingMemberBindings(
  db: Firestore, groupId: string, cloudMemberUids: readonly string[], repo: IndexedDbGroupExpenseRepository,
) {
  const localMembers: Array<{ accountUid?: string | null; status: string; deletedAt?: number }> = [];
  let cursor: string | undefined;
  do {
    const page = await repo.listMembers(groupId, { limit: 200, ...(cursor ? { cursor } : {}) });
    localMembers.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  const missing = findMissingMemberUids(cloudMemberUids, localMembers);
  if (!missing.length) return;

  // Firestore `in` queries are limited to 30 values. This reads only the newly joined
  // member heads that the local cache is missing, never the full roster.
  for (let offset = 0; offset < missing.length; offset += 30) {
    const batch = missing.slice(offset, offset + 30);
    const snapshot = await getDocsFromServer(query(
      collection(db, 'groups', groupId, 'members'), where('uid', 'in', batch),
    ));
    for (const memberDoc of snapshot.docs) {
      if (!batch.includes(String(memberDoc.get('uid') ?? ''))) continue;
      const record = await decodeMemberDocument(groupId, memberDoc.id, memberDoc.data() as Record<string, unknown>);
      if (record.value.status !== 'active' || !record.value.accountUid || !batch.includes(record.value.accountUid)) continue;
      if (record.requireVerifiedCausality && record.parentOperationIds?.length) {
        const known = await repo.getFinancialKnownOperationIds(groupId, memberDoc.id, 'member');
        const readReceipt = async (operationId: string) =>
          (await getDocFromServer(doc(db, 'groups', groupId, 'operationReceipts', operationId))).data();
        try {
          record.ancestorProofs = await loadExpenseAncestorProofs(record, known, readReceipt);
        } catch (error) {
          if ((error as { kind?: string }).kind !== 'legacy-ancestry') throw error;
          const { requireVerifiedCausality: _required, ancestorProofs: _proofs, ...legacyRecord } = record;
          await repo.applyRemoteRecord(legacyRecord);
          continue;
        }
      }
      await repo.applyRemoteRecord({ ...record, acceptVerifiedSharedHead: true });
    }
  }
}

export function inspectFinancialReceiptRange(
  checkpoint: number, target: number, rows: Array<{ id: string; data: Record<string, unknown> }>,
) {
  const affected = new Map<string, Set<string>>();
  const receiptCache = new Map<string, Record<string, unknown>>();
  const revisions = new Set<number>();
  for (const row of rows) {
    const { financialRevision: revision, entityType, entityId } = row.data;
    if (!Number.isSafeInteger(revision) || Number(revision) <= checkpoint || Number(revision) > target || revisions.has(Number(revision)) ||
        typeof entityId !== 'string' || !['expense', 'settlement', 'member'].includes(String(entityType))) {
      return { complete: false, affected, receiptCache };
    }
    revisions.add(Number(revision));
    const kind = String(entityType);
    if (!affected.has(kind)) affected.set(kind, new Set());
    affected.get(kind)!.add(entityId);
    receiptCache.set(row.id, row.data);
  }
  return { complete: revisions.size === target - checkpoint, affected, receiptCache };
}

async function readServerRevision(db: Firestore, groupId: string, uid: string) {
  const root = await getDocFromServer(doc(db, 'groups', groupId));
  if (!root.exists() || root.metadata.hasPendingWrites) throw new Error('server-group-unavailable');
  const data = root.data();
  if (data.isDeleted || data.isTerminal || data.deletionStatus && data.deletionStatus !== 'active') throw new Error('group-closed');
  if (!Array.isArray(data.memberUIDs) || !data.memberUIDs.includes(uid)) throw new Error('not-a-member');
  const revision = data.financialRevision ?? 0;
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('invalid-financial-revision');
  return {
    revision: revision as number,
    memberUIDs: Array.isArray(data.memberUIDs) ? data.memberUIDs.filter((memberUid): memberUid is string =>
      typeof memberUid === 'string' && memberUid.length > 0) : [],
  };
}

async function applyHeads(db: Firestore, groupId: string, ids: Map<string, Set<string>>, repo: IndexedDbGroupExpenseRepository, receiptCache: Map<string, Record<string, unknown>>, isOnline: () => boolean) {
  const readReceipt = async (id: string) => {
    const cached = receiptCache.get(id);
    if (cached) return cached;
    const snap = await getDocFromServer(doc(db, 'groups', groupId, 'operationReceipts', id));
    if (snap.metadata.hasPendingWrites) throw new Error('pending-receipt');
    return snap.data();
  };
  for (const [kind, entityIds] of [['member', ids.get('member')], ['expense', ids.get('expense')], ['settlement', ids.get('settlement')]] as const) {
    if (!entityIds?.size) continue;
    const collectionName = kind === 'member' ? 'members' : kind === 'expense' ? 'expenses' : 'settlements';
    const heads = await Promise.all([...entityIds].map(async id => {
      const snap = await getDocFromServer(doc(db, 'groups', groupId, collectionName, id));
      if (!snap.exists() || snap.metadata.hasPendingWrites) throw new Error('missing-or-unconfirmed-head');
      return { id, data: snap.data() as Record<string, unknown> };
    }));
    if (kind === 'member') {
      for (const { id, data } of heads) {
        const record = await decodeMemberDocument(groupId, id, data);
        if (record.requireVerifiedCausality && record.parentOperationIds?.length) {
          const known = await repo.getFinancialKnownOperationIds(groupId, id, 'member');
          record.ancestorProofs = await loadExpenseAncestorProofs(record, known, readReceipt);
        }
        await repo.applyRemoteRecord({ ...record, acceptVerifiedSharedHead: true });
      }
      continue;
    }
    let diagnostics = { temporary: 0, recovery: 0, listenerUnavailable: false };
    const ingestion = createExpenseIngestion({
      groupId, kind, repo, readReceipt, online: isOnline, report: value => { diagnostics = value; },
    });
    try {
      await ingestion.receive(heads.map(head => ({ id: head.id, data: head.data })));
      if (diagnostics.temporary || diagnostics.recovery || diagnostics.listenerUnavailable) throw new Error('head-ingestion-incomplete');
    } finally { ingestion.stop(); }
  }
}

async function runReconciliation(db: Firestore, groupId: string, uid: string, repo: IndexedDbGroupExpenseRepository, dependencies: GroupRevisionReconciliationDependencies): Promise<GroupReconciliationResult> {
  const currentUid = dependencies.currentUid ?? getCurrentUID;
  const isOnline = dependencies.online ?? online;
  const accountKey = `account:${uid}`;
  repo.setActiveAccountKey(accountKey);
  await repo.initialize();
  if (!isOnline()) return { status: 'offline' };
  try {
    if (dependencies.validateSession) await dependencies.validateSession(uid);
    else await requireSharedGroupSession(uid);
  } catch { return { status: 'ineligible' }; }
  if (await repo.isGroupTombstoned(groupId, accountKey)) return { status: 'ineligible' };
  const localGroup = await repo.getGroup(groupId);
  if (!localGroup || localGroup.publicationState === 'local_only') return { status: 'ineligible' };
  let recovered = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (currentUid() !== uid) return { status: 'ineligible' };
    const server = await readServerRevision(db, groupId, uid);
    const target = server.revision;
    let checkpoint = await repo.getFinancialSyncCheckpoint(groupId, accountKey);
    if (checkpoint !== undefined && checkpoint > target) {
      recovered = true;
      await repo.clearFinancialSyncCheckpoint(groupId, accountKey);
      checkpoint = undefined;
    }
    // Invitation claims change member.uid/accountUid and the group's memberUIDs,
    // but deliberately do not advance the financial revision or write a receipt.
    // Recover those missed bindings even when financial checkpoints already match.
    if (checkpoint !== undefined) {
      await reconcileMissingMemberBindings(db, groupId, server.memberUIDs, repo);
    }
    if (checkpoint === target) {
      console.info('[GroupRevisionSync] Server and local financial revisions match', { serverRevision: target, localCheckpoint: checkpoint });
      return { status: 'already_synced', serverRevision: target, localRevision: checkpoint, recovered };
    }
    let ids = new Map<string, Set<string>>();
    let receiptCount = 0;
    let receiptCache = new Map<string, Record<string, unknown>>();
    let full = checkpoint === undefined;
    if (!full) {
      const receipts = await getDocsFromServer(query(collection(db, 'groups', groupId, 'operationReceipts'),
        where('financialRevision', '>', checkpoint), where('financialRevision', '<=', target)));
      receiptCount = receipts.size;
      const inspected = inspectFinancialReceiptRange(checkpoint!, target, receipts.docs.map(row => ({ id: row.id, data: row.data() })));
      ids = inspected.affected;
      receiptCache = inspected.receiptCache;
      full = !inspected.complete;
    }
    if (full) {
      recovered = true;
      ids = new Map();
      receiptCache = new Map();
      for (const [kind, collectionName] of [['member', 'members'], ['expense', 'expenses'], ['settlement', 'settlements']]) {
        const snap = await getDocsFromServer(collection(db, 'groups', groupId, collectionName));
        ids.set(kind, new Set(snap.docs.map(row => row.id)));
      }
    }
    await applyHeads(db, groupId, ids, repo, receiptCache, isOnline);
    if (currentUid() !== uid) return { status: 'ineligible' };
    const after = await readServerRevision(db, groupId, uid);
    if (after.revision !== target) continue;
    await repo.setFinancialSyncCheckpoint(groupId, target, accountKey);
    if (!full && receiptCache.size > 0) {
      try {
        await notifyReconciledGroupExpenses({
          uid,
          groupId,
          repo,
          receipts: [...receiptCache].map(([operationId, data]) => ({ operationId, data })),
        });
      } catch (error) {
        // Local notification delivery is best effort and cannot change sync success.
        console.warn('[GroupRevisionSync] Local expense notification failed', error);
      }
    }
    console.info('[GroupRevisionSync] Reconciled server-confirmed group data', {
      serverRevision: target, previousCheckpoint: checkpoint ?? null, mode: full ? 'full-recovery' : 'incremental',
      receiptCount, entityHeadCount: [...ids.values()].reduce((sum, values) => sum + values.size, 0), recovered,
    });
    return { status: 'synchronized', serverRevision: target, localRevision: target, recovered };
  }
  throw new Error('server-revision-kept-changing');
}

export function reconcileGroupFromServer(groupId: string, expectedUid = getCurrentUID(), dependencies: GroupRevisionReconciliationDependencies = {}): Promise<GroupReconciliationResult> {
  const db = dependencies.db ?? getFirestoreDB();
  if (!db || !expectedUid) return Promise.resolve({ status: 'ineligible' });
  const repo = dependencies.repo ?? getGlobalGroupRepository();
  let taskId = repositoryTaskIds.get(repo);
  if (!taskId) { taskId = nextRepositoryTaskId++; repositoryTaskIds.set(repo, taskId); }
  const key = `${expectedUid}:${groupId}:${taskId}`;
  const active = tasks.get(key);
  if (active) return active;
  const task = runReconciliation(db, groupId, expectedUid, repo, dependencies).catch(error => {
    const code = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'reconciliation-failed';
    console.warn('[GroupRevisionSync] Reconciliation failed', { code });
    return { status: (dependencies.online ?? online)() ? 'failed' as const : 'offline' as const };
  }).finally(() => { if (tasks.get(key) === task) tasks.delete(key); });
  tasks.set(key, task);
  return task;
}

export async function reconcileGroupsBounded(groupIds: string[], uid: string, concurrency = 2) {
  const queue = [...new Set(groupIds)];
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), queue.length) }, async () => {
    while (queue.length && getCurrentUID() === uid) await reconcileGroupFromServer(queue.shift()!, uid);
  });
  await Promise.all(workers);
}
