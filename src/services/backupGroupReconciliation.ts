import { doc, getDocFromServer } from 'firebase/firestore';
import type { Group, Member } from '../groupExpenseRepository/domain';
import type { GroupExpenseRepository } from '../groupExpenseRepository/repository';
import type { GroupSettlementLocalLink, Transaction } from '../types';
import { requireSharedGroupSession } from './firebase/authService';
import { getFirestoreDB } from './firebase/firebaseConfig';
import { removeUserGroupIndex } from './firebase/groupRepository';
import { buildCloudMetadataSyncPatch } from './firebase/outboxWorker';
import { parseGroupIdFromPostingKey } from '../utils/groupPassbookSync';

export type RestoredGroupLifecycleState =
  | 'tombstoned_deleted'
  | 'cloud_deleted_terminal'
  | 'locally_departed'
  | 'unpublished_local'
  | 'published_active';

export type AuthoritativeCloudGroupResult =
  | { status: 'found'; data: Record<string, unknown> }
  | { status: 'not_found' }
  | { status: 'permission_denied'; message: string }
  | { status: 'network_error'; message: string };

export interface BackupReconciliationReport {
  checkedCount: number;
  unpublishedLocalCount: number;
  tombstonedCount: number;
  departedCount: number;
  lockedTerminalCount: number;
  syncedActiveCount: number;
  notFoundOnServerCount: number;
  permissionDeniedCount: number;
  networkDeferredCount: number;
}

/** Identifies generated financial effects to drop when an older account backup replaces local-only groups. */
export function getUnpublishedGroupsAbsentFromBackup(
  currentGroups: ReadonlyArray<Group>,
  backupGroups: ReadonlyArray<Group>,
  accountKey: string,
): Set<string> {
  const uid = accountKey.startsWith('account:') ? accountKey.slice('account:'.length) : 'user_me';
  const backupIds = new Set(backupGroups.map(group => group.id));
  return new Set(currentGroups.filter(group => {
    const localOnly = group.publicationState === 'local_only' ||
      (!group.publicationState && !group.publicationIntent && group.provenance.kind === 'local');
    const ownedByAccount = group.provenance.localIdentityId === uid || group.provenance.authenticatedUploaderUid === uid;
    const hasOtherRetainers = Object.keys(group.localRetainedBy ?? {}).some(key => key !== accountKey);
    return localOnly && !group.publicationIntent && ownedByAccount && !hasOtherRetainers && !backupIds.has(group.id);
  }).map(group => group.id));
}

/**
 * Classifies a group's lifecycle state consistently across backup export, restore, and cloud sync.
 */
export function classifyGroupLifecycleState(
  group: Pick<
    Group,
    | 'id'
    | 'publicationState'
    | 'publicationIntent'
    | 'provenance'
    | 'isTerminal'
    | 'deletionStatus'
    | 'deletedAt'
    | 'cloudDeletedMemberUIDs'
    | 'departedMemberUIDs'
  >,
  members: ReadonlyArray<Pick<Member, 'id' | 'accountUid' | 'status'>>,
  uid: string | undefined,
  isTombstoned: boolean,
): RestoredGroupLifecycleState {
  if (isTombstoned) {
    return 'tombstoned_deleted';
  }
  if (
    group.isTerminal === true ||
    (group.deletionStatus !== undefined && group.deletionStatus !== 'active')
  ) {
    return 'cloud_deleted_terminal';
  }

  const normalizedUid = uid && uid !== 'user_me' ? uid : undefined;
  const selfMember = members.find(m =>
    normalizedUid
      ? m.accountUid === normalizedUid || m.id === normalizedUid
      : m.id === 'user_me' || m.id === 'm_user_me' || m.accountUid === 'user_me',
  );
  const departedByUid =
    Boolean(normalizedUid) &&
    (Boolean(group.departedMemberUIDs?.includes(normalizedUid!)) ||
      Boolean(group.cloudDeletedMemberUIDs?.includes(normalizedUid!)));

  if (departedByUid || selfMember?.status === 'left' || selfMember?.status === 'removed') {
    return 'locally_departed';
  }

  const isLocalOnly =
    group.publicationState === 'local_only' ||
    (!group.publicationState && !group.publicationIntent && group.provenance?.kind === 'local');

  if (isLocalOnly) {
    return 'unpublished_local';
  }

  return 'published_active';
}

/**
 * Fetches authoritative server state for a published group without relying on cache.
 * Explicitly separates network failures and permission denial from server non-existence.
 */
export async function fetchAuthoritativeGroupCloudState(
  groupId: string,
): Promise<AuthoritativeCloudGroupResult> {
  const db = getFirestoreDB();
  if (!db) {
    return { status: 'network_error', message: 'Firebase session unavailable.' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { status: 'network_error', message: 'Device is offline.' };
  }

  try {
    await requireSharedGroupSession();
    const snap = await getDocFromServer(doc(db, 'groups', groupId));
    if (!snap.exists()) {
      return { status: 'not_found' };
    }
    return { status: 'found', data: snap.data() as Record<string, unknown> };
  } catch (err: unknown) {
    const code = String((err as { code?: unknown })?.code ?? '').toLowerCase();
    const message = String((err as { message?: unknown })?.message ?? 'Cloud lookup failed.');
    if (code === 'permission-denied' || code.endsWith('/permission-denied')) {
      return { status: 'permission_denied', message };
    }
    return { status: 'network_error', message };
  }
}

/**
 * Deduplicates restored personal ledger transactions so group expenses and settlements
 * cannot create duplicate cashflow entries during backup restore or cross-device merges.
 */
export function deduplicateRestoredGroupTransactions(
  transactions: ReadonlyArray<Transaction>,
  modeBGroupIds: ReadonlySet<string>,
  groupSettlementLinks?: Readonly<Record<string, GroupSettlementLocalLink>>,
): Transaction[] {
  const seenIds = new Set<string>();
  const seenHistoricalPostingKeys = new Set<string>();
  const seenSettlementIds = new Set<string>();
  const seenExpensePostingKeys = new Set<string>();
  const linkedTxIdSet = new Set<string>(
    Object.values(groupSettlementLinks ?? {})
      .filter((link): link is GroupSettlementLocalLink => Boolean(link && link.mode === 'existing_tx' && link.transactionId))
      .map(link => link.transactionId as string),
  );

  const result: Transaction[] = [];

  for (const tx of transactions) {
    if (!tx || !tx.id) continue;
    if (seenIds.has(tx.id)) continue;

    const derivedGroupId = tx.groupId || parseGroupIdFromPostingKey(tx.groupPostingKey);
    const isGroupDerivedEntry = Boolean(
      tx.groupExpenseId ||
      tx.isHistoricalGroupPayment ||
      tx.groupPostingKey ||
      tx.groupSettlementId,
    );

    // Respect Complete Deletion (Mode B) decisions strictly for group-derived entries,
    // while preserving genuine personal entries that were explicitly unlinked earlier.
    if (isGroupDerivedEntry && derivedGroupId && modeBGroupIds.has(derivedGroupId)) {
      continue;
    }

    if (tx.isHistoricalGroupPayment) {
      if (tx.groupPostingKey) {
        if (seenHistoricalPostingKeys.has(tx.groupPostingKey)) continue;
        seenHistoricalPostingKeys.add(tx.groupPostingKey);
      }
      if (tx.groupSettlementId) {
        if (seenSettlementIds.has(tx.groupSettlementId)) continue;
        seenSettlementIds.add(tx.groupSettlementId);
      }
      // If a user already linked this settlement to a preserved genuine personal transaction,
      // do not keep a duplicate synthetic :payment row alongside the linked personal transaction.
      if (
        tx.id.endsWith(':payment') &&
        tx.groupPostingKey &&
        groupSettlementLinks?.[tx.groupPostingKey]?.mode === 'existing_tx' &&
        linkedTxIdSet.has(groupSettlementLinks[tx.groupPostingKey].transactionId || '')
      ) {
        continue;
      }
    } else if (tx.groupExpenseId && tx.groupPostingKey) {
      if (seenExpensePostingKeys.has(tx.groupPostingKey)) continue;
      seenExpensePostingKeys.add(tx.groupPostingKey);
    }

    seenIds.add(tx.id);
    result.push(tx);
  }

  return result;
}

/**
 * Reconciles restored/local groups against authoritative cloud state.
 * - Unpublished local groups are left completely untouched.
 * - Previously tombstoned groups remain purged and never resurrect.
 * - Network errors & permission denials NEVER trigger deletion or terminal locking.
 * - Server terminal groups are locked locally as read-only local history (`isTerminal: true`).
 * - Active published groups refresh their metadata from authoritative cloud state.
 */
export async function reconcileRestoredGroupsWithCloud(params: {
  repo: GroupExpenseRepository;
  uid: string | undefined;
  accountKey: string;
  fetchCloudGroup?: (groupId: string) => Promise<AuthoritativeCloudGroupResult>;
  cleanupIndex?: (uid: string, groupId: string) => Promise<void>;
}): Promise<BackupReconciliationReport> {
  const {
    repo,
    uid,
    accountKey,
    fetchCloudGroup = fetchAuthoritativeGroupCloudState,
    cleanupIndex = removeUserGroupIndex,
  } = params;

  await repo.initialize();
  const [groupsPage, tombstones] = await Promise.all([
    repo.listGroups({ limit: 500 }),
    repo.listGroupTombstones(accountKey),
  ]);
  const activeTombstoneIds = new Set(
    tombstones.filter(t => t.clearedAt === undefined).map(t => t.groupId),
  );

  const report: BackupReconciliationReport = {
    checkedCount: 0,
    unpublishedLocalCount: 0,
    tombstonedCount: 0,
    departedCount: 0,
    lockedTerminalCount: 0,
    syncedActiveCount: 0,
    notFoundOnServerCount: 0,
    permissionDeniedCount: 0,
    networkDeferredCount: 0,
  };

  for (const group of groupsPage.items) {
    const isTombstoned = activeTombstoneIds.has(group.id);
    const membersPage = await repo.listMembers(group.id, { limit: 250 });
    const classification = classifyGroupLifecycleState(group, membersPage.items, uid, isTombstoned);

    if (classification === 'tombstoned_deleted') {
      report.tombstonedCount += 1;
      continue;
    }
    if (classification === 'unpublished_local') {
      report.unpublishedLocalCount += 1;
      continue;
    }
    if (classification === 'cloud_deleted_terminal') {
      report.lockedTerminalCount += 1;
      if (uid && uid !== 'user_me') {
        await cleanupIndex(uid, group.id).catch(() => {});
      }
      continue;
    }

    if (!uid || uid === 'user_me') {
      if (classification === 'locally_departed') report.departedCount += 1;
      continue;
    }

    report.checkedCount += 1;
    const remote = await fetchCloudGroup(group.id);

    if (remote.status === 'network_error') {
      report.networkDeferredCount += 1;
      continue;
    }
    if (remote.status === 'permission_denied') {
      // Never interpret permission-denied as cloud deletion; keep read-only local history intact.
      report.permissionDeniedCount += 1;
      if (classification === 'locally_departed') report.departedCount += 1;
      continue;
    }
    if (remote.status === 'not_found') {
      report.notFoundOnServerCount += 1;
      await repo.clearRejectedOutboxErrors(group.id).catch(() => {});
      await cleanupIndex(uid, group.id).catch(() => {});
      continue;
    }

    const data = remote.data;
    const patch = buildCloudMetadataSyncPatch(data, group);
    await repo.syncCloudGroupMetadata(group.id, patch).catch(() => {});

    const isServerTerminal =
      data.isTerminal === true ||
      (typeof data.deletionStatus === 'string' && data.deletionStatus !== 'active');

    if (isServerTerminal) {
      report.lockedTerminalCount += 1;
      await repo.clearRejectedOutboxErrors(group.id).catch(() => {});
      await cleanupIndex(uid, group.id).catch(() => {});
    } else if (classification === 'locally_departed') {
      report.departedCount += 1;
    } else {
      report.syncedActiveCount += 1;
    }
  }

  return report;
}
