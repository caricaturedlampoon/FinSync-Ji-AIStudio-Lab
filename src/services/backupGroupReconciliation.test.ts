import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IndexedDbGroupExpenseRepository } from '../groupExpenseRepository/indexedDbRepository';
import type { ActorContext, Group, Member } from '../groupExpenseRepository/domain';
import type { Transaction } from '../types';
import { encryptBackupData, decryptBackupData } from '../utils/cryptoBackup';
import {
  classifyGroupLifecycleState,
  deduplicateRestoredGroupTransactions,
  getUnpublishedGroupsAbsentFromBackup,
  reconcileRestoredGroupsWithCloud,
} from './backupGroupReconciliation';

const NOW = Date.parse('2026-11-27T08:00:00.000Z');
const DAY = '2026-11-27';

test('backup replacement selects only unpublished groups owned by the restored account', () => {
  const group = (id: string, ownerUid: string, publicationState: Group['publicationState'] = 'local_only') => ({
    id,
    publicationState,
    provenance: { kind: 'local' as const, localIdentityId: ownerUid, deviceId: 'test-device' },
  }) as Group;
  const current = [group('kept', 'uid-a'), group('removed', 'uid-a'), group('other', 'uid-b'), group('published', 'uid-a', 'published')];
  assert.deepEqual([...getUnpublishedGroupsAbsentFromBackup(current, [current[0]], 'account:uid-a')], ['removed']);
});

async function acknowledgeTestOutbox(databaseName: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const tx = db.transaction('outbox_operations', 'readwrite');
  const request = tx.objectStore('outbox_operations').getAll();
  request.onsuccess = () => {
    for (const operation of request.result) {
      if (operation.status === 'rejected' || operation.status === 'acknowledged') continue;
      const { leaseOwner: _owner, leaseToken: _token, leaseExpiresAt: _expires, ...acknowledged } = operation;
      tx.objectStore('outbox_operations').put({ ...acknowledged, status: 'acknowledged', acknowledgedAt: NOW });
    }
  };
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
  db.close();
}

test('Batch 4 Backup: lifecycle classifier distinguishes unpublished local, published active, locally departed, cloud terminal, and tombstoned groups', () => {
  const baseGroup: Pick<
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
  > = {
    id: 'g1',
    publicationState: 'local_only',
    provenance: { kind: 'local', localIdentityId: 'user_me', deviceId: 'dev1' },
  };
  const selfActive: Array<Pick<Member, 'id' | 'accountUid' | 'status'>> = [
    { id: 'm1', accountUid: 'uid-a', status: 'active' },
  ];

  assert.equal(classifyGroupLifecycleState(baseGroup, selfActive, 'uid-a', true), 'tombstoned_deleted');
  assert.equal(classifyGroupLifecycleState(baseGroup, selfActive, 'uid-a', false), 'unpublished_local');
  assert.equal(
    classifyGroupLifecycleState({ ...baseGroup, publicationState: 'published' }, selfActive, 'uid-a', false),
    'published_active',
  );
  assert.equal(
    classifyGroupLifecycleState(
      { ...baseGroup, publicationState: 'published', isTerminal: true, deletionStatus: 'terminal' },
      selfActive,
      'uid-a',
      false,
    ),
    'cloud_deleted_terminal',
  );
  assert.equal(
    classifyGroupLifecycleState(
      { ...baseGroup, publicationState: 'published' },
      [{ id: 'm1', accountUid: 'uid-a', status: 'left' }],
      'uid-a',
      false,
    ),
    'locally_departed',
  );
});

test('Batch 4 Backup: IDB snapshot export/restore prevents deleted group resurrection, clears stale outbox ops, and preserves unpublished local groups', async t => {
  const dbNameA = crypto.randomUUID();
  const dbNameB = crypto.randomUUID();
  const repoA = new IndexedDbGroupExpenseRepository({ databaseName: dbNameA });
  const repoB = new IndexedDbGroupExpenseRepository({ databaseName: dbNameB });
  t.after(() => {
    repoA.close();
    repoB.close();
  });

  const actorA: ActorContext = { authenticatedUploaderUid: 'uid-a', localIdentityId: 'uid-a', deviceId: 'dev-a', createdAt: NOW };
  repoA.setActiveAccountKey('account:uid-a');
  repoB.setActiveAccountKey('account:uid-a');

  // Create two groups in repoA: one unpublished local-only, one published that will later be Mode-B deleted on repoB
  await repoA.createGroup(
    { id: 'g_local', name: 'Offline Roommates', currency: 'INR', publicationState: 'local_only', createdAt: NOW, updatedAt: NOW },
    actorA,
  );
  await repoA.createMember({ id: 'm_a', groupId: 'g_local', displayName: 'Alice', role: 'admin', status: 'active', createdAt: NOW, updatedAt: NOW }, actorA);
  await repoA.createMember({ id: 'm_b', groupId: 'g_local', displayName: 'Local Friend', role: 'member', status: 'active', createdAt: NOW, updatedAt: NOW }, actorA);
  await repoA.createExpense({
    expense: { id: 'exp_local_1', groupId: 'g_local', title: 'Groceries', amountPaise: 50_000, currency: 'INR', splitMode: 'equal', date: DAY, createdAt: NOW, updatedAt: NOW },
    payers: [{ memberId: 'm_a', displayName: 'Alice', amountPaise: 50_000 }],
    splits: [{ memberId: 'm_a', displayName: 'Alice', amountPaise: 25_000 }, { memberId: 'm_b', displayName: 'Local Friend', amountPaise: 25_000 }],
  }, actorA);

  await repoA.createGroup(
    { id: 'g_deleted_later', name: 'Old Trip', currency: 'INR', publicationState: 'published', createdAt: NOW, updatedAt: NOW },
    actorA,
  );
  await repoA.createMember({ id: 'm_del_a', groupId: 'g_deleted_later', displayName: 'Alice', accountUid: 'uid-a', role: 'admin', status: 'active', createdAt: NOW, updatedAt: NOW }, actorA);

  // Take older backup before deletion
  await acknowledgeTestOutbox(dbNameA);
  const oldSnapshot = await repoA.exportBackupSnapshot('account:uid-a');
  assert.equal(oldSnapshot.groups.length, 2);

  // On repoB, user already performed Complete Deletion (Mode B tombstone) for g_deleted_later
  await repoB.createGroup(
    { id: 'g_deleted_later', name: 'Old Trip', currency: 'INR', publicationState: 'published', createdAt: NOW, updatedAt: NOW },
    actorA,
  );
  await repoB.purgeGroupStoresAndRecordTombstone({
    groupId: 'g_deleted_later',
    accountKey: 'account:uid-a',
    deletedBy: 'uid-a',
    mode: 'remove_ledger',
    deletedAt: NOW + 1000,
    enqueueCloudNotification: false,
  });

  // Restore older backup snapshot onto repoB -> g_local restores intact, g_deleted_later MUST NOT resurrect
  const restoreRes = await repoB.restoreBackupSnapshot({
    snapshot: oldSnapshot,
    deletedGroupIds: new Set(['g_deleted_later']),
    accountKey: 'account:uid-a',
  });
  assert.deepEqual(restoreRes.restoredGroupIds, ['g_local']);
  assert.deepEqual(restoreRes.skippedDeletedGroupIds, ['g_deleted_later']);

  assert.ok(await repoB.getGroup('g_local'));
  assert.equal(await repoB.getGroup('g_deleted_later'), undefined);
  assert.equal(await repoB.isGroupTombstoned('g_deleted_later', 'account:uid-a'), true);

  // Outbox must be empty after restore so stale ops never push deleted/restored drafts
  const outbox = await repoB.listPendingOutbox({ limit: 50 });
  assert.equal(outbox.items.length, 0);

  // Verify encrypted backup V2 preserves groupExpenseRepoSnapshot through encrypt/decrypt roundtrip
  const encrypted = await encryptBackupData(
    { accounts: [], transactions: [], categories: [], groupExpenseRepoSnapshot: oldSnapshot },
    { customPassword: 'strong-test-password-123' },
  );
  const decrypted = await decryptBackupData(encrypted, { password: 'strong-test-password-123' });
  assert.equal(decrypted.success, true);
  assert.equal(decrypted.data.groupExpenseRepoSnapshot?.groups?.length, 2);
});

test('Batch 4 Backup: cloud reconciliation never treats network_error or permission_denied as deletion, and locks terminal cloud groups read-only', async t => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  t.after(() => repo.close());
  const actorA: ActorContext = { authenticatedUploaderUid: 'uid-a', localIdentityId: 'uid-a', deviceId: 'dev-a', createdAt: NOW };
  repo.setActiveAccountKey('account:uid-a');

  await repo.createGroup({ id: 'g_local', name: 'Local Only', currency: 'INR', publicationState: 'local_only', createdAt: NOW, updatedAt: NOW }, actorA);
  await repo.createGroup({ id: 'g_net_err', name: 'Offline Published', currency: 'INR', publicationState: 'published', createdAt: NOW, updatedAt: NOW }, actorA);
  await repo.createGroup({ id: 'g_perm', name: 'Permission Denied Published', currency: 'INR', publicationState: 'published', createdAt: NOW, updatedAt: NOW }, actorA);
  await repo.createGroup({ id: 'g_term', name: 'Cloud Closed', currency: 'INR', publicationState: 'published', createdAt: NOW, updatedAt: NOW }, actorA);

  let localChecked = false;
  const cleanedIndices: string[] = [];

  const report = await reconcileRestoredGroupsWithCloud({
    repo,
    uid: 'uid-a',
    accountKey: 'account:uid-a',
    cleanupIndex: async (_uid, gid) => {
      cleanedIndices.push(gid);
    },
    fetchCloudGroup: async (gid) => {
      if (gid === 'g_local') localChecked = true;
      if (gid === 'g_net_err') return { status: 'network_error', message: 'offline' };
      if (gid === 'g_perm') return { status: 'permission_denied', message: 'Missing or insufficient permissions.' };
      if (gid === 'g_term') {
        return {
          status: 'found',
          data: {
            name: 'Cloud Closed',
            isTerminal: true,
            deletionStatus: 'terminal',
            terminalClosedAt: NOW + 5000,
            terminalClosedBy: 'uid-other',
            updatedAt: NOW + 5000,
          },
        };
      }
      return { status: 'not_found' };
    },
  });

  assert.equal(localChecked, false);
  assert.equal(report.unpublishedLocalCount, 1);
  assert.equal(report.networkDeferredCount, 1);
  assert.equal(report.permissionDeniedCount, 1);
  assert.equal(report.lockedTerminalCount, 1);
  assert.deepEqual(cleanedIndices, ['g_term']);

  // Network error & permission denied groups stay active & un-deleted
  const netGroup = await repo.getGroup('g_net_err');
  const permGroup = await repo.getGroup('g_perm');
  assert.equal(netGroup?.isTerminal, undefined);
  assert.equal(permGroup?.isTerminal, undefined);
  assert.equal(netGroup?.deletedAt, undefined);
  assert.equal(permGroup?.deletedAt, undefined);

  // Terminal group stays as read-only local history locked by metadata
  const termGroup = await repo.getGroup('g_term');
  assert.equal(termGroup?.isTerminal, true);
  assert.equal(termGroup?.deletionStatus, 'terminal');
});

test('Batch 4 Backup: deduplicateRestoredGroupTransactions removes Mode B items & duplicate cashflows while preserving personal links', () => {
  const modeBIds = new Set(['g_mode_b']);
  const txs: Transaction[] = [
    {
      id: 'tx_group_settlement_k1:payment',
      date: DAY,
      amount: 500,
      type: 'transfer',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC',
      toAccountId: 'acc_debt_ledger',
      toAccountName: 'Debt Loan',
      note: 'Settlement 1',
      tags: ['GroupSettlement', 'VerifiedPayment', 'SharedSettlementDiffers'],
      isHistoricalGroupPayment: true,
      groupId: 'g_active',
      groupSettlementId: 's_1',
      groupPostingKey: 'uid-a:g_active:settlement:s_1',
      createdAt: '2026-11-27T08:00:00.000Z',
    },
    {
      // Duplicate settlement entry with different id & legacy key
      id: 'tx_group_settlement_legacy:payment',
      date: DAY,
      amount: 500,
      type: 'transfer',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC',
      toAccountId: 'acc_debt_ledger',
      toAccountName: 'Debt Loan',
      note: 'Duplicate Settlement 1',
      tags: ['GroupSettlement'],
      isHistoricalGroupPayment: true,
      groupId: 'g_active',
      groupSettlementId: 's_1',
      groupPostingKey: 'user_me:g_active:settlement:s_1',
      createdAt: '2026-11-27T08:01:00.000Z',
    },
    {
      // Should be stripped due to Mode B tombstone
      id: 'tx_ge_old',
      date: DAY,
      amount: 200,
      type: 'expense',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC',
      note: 'Mode B group dinner',
      tags: ['GroupExpense'],
      groupExpenseId: 'e_old',
      groupId: 'g_mode_b',
      groupPostingKey: 'uid-a:g_mode_b:expense:e_old',
      createdAt: '2026-11-27T07:00:00.000Z',
    },
    {
      // Genuine personal transaction must remain intact
      id: 'tx_personal_coffee',
      date: DAY,
      amount: 150,
      type: 'expense',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC',
      note: 'Morning coffee',
      tags: ['Food'],
      createdAt: '2026-11-27T07:30:00.000Z',
    },
  ];

  const deduped = deduplicateRestoredGroupTransactions(txs, modeBIds);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].id, 'tx_group_settlement_k1:payment');
  assert.equal(deduped[0].tags.includes('SharedSettlementDiffers'), true);
  assert.equal(deduped[1].id, 'tx_personal_coffee');
});

test('Batch 3 Regression [C-1]: restoreBackupSnapshot restores settlements, members, and personal_finance_links without IDB NotFoundError even when remote_operation_history and idempotency contain records', async t => {
  const dbNameA = `test-restore-src-${crypto.randomUUID()}`;
  const dbNameB = `test-restore-dst-${crypto.randomUUID()}`;
  const repoA = new IndexedDbGroupExpenseRepository({ databaseName: dbNameA });
  const repoB = new IndexedDbGroupExpenseRepository({ databaseName: dbNameB });
  t.after(() => {
    repoA.close();
    repoB.close();
  });

  const actorA: ActorContext = {
    authenticatedUploaderUid: 'uid-a',
    localIdentityId: 'uid-a',
    deviceId: 'dev-a',
    createdAt: NOW,
  };
  repoA.setActiveAccountKey('account:uid-a');
  repoB.setActiveAccountKey('account:uid-a');

  // Seed repoA with a group, 2 members, 1 expense, 1 settlement, and 1 personal_finance_link
  await repoA.createGroupWithAdminMember(
    { id: 'g_full', name: 'Full Group', currency: 'INR', publicationState: 'local_only', createdAt: NOW, updatedAt: NOW },
    { id: 'm_a', groupId: 'g_full', accountUid: 'uid-a', displayName: 'Alice', role: 'admin', status: 'active', createdAt: NOW, updatedAt: NOW },
    actorA,
  );
  await repoA.createMember(
    { id: 'm_b', groupId: 'g_full', displayName: 'Bob', role: 'member', status: 'active', createdAt: NOW, updatedAt: NOW },
    actorA,
  );
  await repoA.createExpense(
    {
      expense: { id: 'exp_1', groupId: 'g_full', title: 'Hotel', amountPaise: 100_000, currency: 'INR', splitMode: 'equal', date: DAY, createdAt: NOW, updatedAt: NOW },
      payers: [{ memberId: 'm_a', displayName: 'Alice', amountPaise: 100_000 }],
      splits: [
        { memberId: 'm_a', displayName: 'Alice', amountPaise: 50_000 },
        { memberId: 'm_b', displayName: 'Bob', amountPaise: 50_000 },
      ],
    },
    actorA,
  );
  await repoA.createSettlement(
    {
      id: 'set_1',
      groupId: 'g_full',
      payerMemberId: 'm_b',
      receiverMemberId: 'm_a',
      amountPaise: 50_000,
      currency: 'INR',
      status: 'confirmed',
      date: DAY,
      createdAt: NOW + 100,
      updatedAt: NOW + 100,
    },
    actorA,
  );
  await repoA.savePersonalFinanceLink(
    {
      id: 'pfl_1',
      groupId: 'g_full',
      groupExpenseId: 'exp_1',
      personalTransactionId: 'tx_personal_1',
      mySharePaise: 50_000,
      linkedAt: NOW + 120,
    },
    actorA,
  );

  await acknowledgeTestOutbox(dbNameA);
  const snapshot = await repoA.exportBackupSnapshot('account:uid-a');

  // Pre-populate repoB with an existing copy of g_full + records inside idempotency & remote_operation_history
  await repoB.createGroupWithAdminMember(
    { id: 'g_full', name: 'Stale Group', currency: 'INR', publicationState: 'local_only', createdAt: NOW, updatedAt: NOW },
    { id: 'm_a', groupId: 'g_full', accountUid: 'uid-a', displayName: 'Alice', role: 'admin', status: 'active', createdAt: NOW, updatedAt: NOW },
    actorA,
  );
  // Seed remote_operation_history, mutation_idempotency, and legacy_quarantine rows directly for g_full
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.open(dbNameB);
    req.onblocked = () => reject(new Error('IndexedDB open blocked while seeding test records.'));
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed while seeding test records.'));
    req.onsuccess = () => {
      const db = req.result;
      try {
        const tx = db.transaction(['remote_operation_history', 'mutation_idempotency', 'legacy_quarantine'], 'readwrite');
        tx.objectStore('remote_operation_history').put({ recordKey: 'g_full::op_1', groupId: 'g_full', operationId: 'op_1', appliedAt: NOW });
        tx.objectStore('mutation_idempotency').put({ key: 'idem_1', entityId: 'g_full', createdAt: NOW });
        tx.objectStore('legacy_quarantine').put({ id: 'q_1', originalGroupId: 'g_full', importAttemptId: 'imp_1' });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onabort = () => {
          db.close();
          reject(tx.error ?? new Error('IndexedDB seed transaction aborted.'));
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error ?? new Error('IndexedDB seed transaction failed.'));
        };
      } catch (err) {
        try {
          db.close();
        } catch {
          // ignore close error during rejection cleanup
        }
        reject(err);
      }
    };
  });

  // This used to throw NotFoundError because those stores were missing from writeStores!
  await acknowledgeTestOutbox(dbNameB);
  const restored = await repoB.restoreBackupSnapshot({
    snapshot,
    deletedGroupIds: new Set(),
    accountKey: 'account:uid-a',
  });
  assert.deepEqual(restored.restoredGroupIds, ['g_full']);

  const members = (await repoB.listMembers('g_full', { limit: 20 })).items;
  const settlements = (await repoB.listSettlements('g_full', { limit: 20 })).items;
  const links = (await repoB.listPersonalFinanceLinks('g_full', { limit: 20 })).items;
  assert.equal(members.length, 2);
  assert.equal(settlements.length, 1);
  assert.equal(settlements[0].amountPaise, 50_000);
  assert.equal(links.length, 1);
  assert.equal(links[0].personalTransactionId, 'tx_personal_1');
});

