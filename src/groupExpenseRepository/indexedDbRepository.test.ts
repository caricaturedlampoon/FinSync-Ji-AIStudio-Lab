import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { ActorContext, Expense, ExpensePayer, ExpenseSplit, Group, Member, OutboxOperation, Provenance, Settlement } from './domain';
import { IndexedDbGroupExpenseRepository, GROUP_REPOSITORY_SCHEMA_VERSION, hashExpenseSnapshot, hashRemoteCausalEnvelope } from './indexedDbRepository';
import { RepositoryStorageError } from './repository';
import { commitCoordinatedBackupRestore, ensurePreparedRestoreIdentity, resumeCoordinatedBackupRestore } from '../services/coordinatedBackupRestore';
import { idbDelete, idbGet, idbSet } from '../utils/storageEngine';

const openRepositories: IndexedDbGroupExpenseRepository[] = [];
const testDatabaseNames: string[] = [];

afterEach(async () => {
  for (const repository of openRepositories.splice(0)) repository.close();
  await Promise.all(testDatabaseNames.splice(0).map((name) => new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  })));
});

function createRepository(options: ConstructorParameters<typeof IndexedDbGroupExpenseRepository>[0] = {}) {
  const name = options?.databaseName ?? `test-finsync-${crypto.randomUUID()}`;
  testDatabaseNames.push(name);
  const repository = new IndexedDbGroupExpenseRepository({ ...options, databaseName: name });
  openRepositories.push(repository);
  return repository;
}

const actor: ActorContext = {
  localIdentityId: 'local-identity-a',
  deviceId: 'device-a',
  actorMemberId: 'member-a',
  createdAt: 1_750_000_000_000,
};

function groupInput(id = 'group-a') {
  return { id, name: 'Trip', description: 'Local first', currency: 'INR', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000 };
}

function expenseWrite(id: string, amountPaise: number, title = 'Dinner') {
  return {
    expense: { id, groupId: 'group-a', title, amountPaise, currency: 'INR', splitMode: 'exact' as const, date: '2025-04-01', createdAt: 1_700_000_000_010, updatedAt: 1_700_000_000_010 },
    payers: [{ memberId: 'member-a', displayName: 'A', amountPaise }],
    splits: [{ memberId: 'member-a', displayName: 'A', amountPaise }],
  };
}

async function openTestDatabase(databaseName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function rawPut(databaseName: string, storeName: string, values: unknown[]) {
  const db = await openTestDatabase(databaseName);
  const tx = db.transaction(storeName, 'readwrite');
  for (const value of values) tx.objectStore(storeName).put(value);
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
  db.close();
}

async function rawGet<T>(databaseName: string, storeName: string, key: IDBValidKey): Promise<T | undefined> {
  const db = await openTestDatabase(databaseName);
  const tx = db.transaction(storeName, 'readonly');
  const value = await new Promise<T | undefined>((resolve, reject) => {
    const request = tx.objectStore(storeName).get(key);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
  db.close();
  return value;
}

async function markExpenseSynced(databaseName: string, expenseId: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const tx = db.transaction('expenses', 'readwrite');
  const store = tx.objectStore('expenses');
  const request = store.get(expenseId);
  request.onsuccess = () => store.put({ ...request.result, syncStatus: 'synced', lastSyncedRevision: request.result.revision });
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
  db.close();
}

async function acknowledgeGroupOutbox(databaseName: string, groupId: string) {
  const db = await openTestDatabase(databaseName);
  const tx = db.transaction('outbox_operations', 'readwrite');
  const store = tx.objectStore('outbox_operations');
  const request = store.getAll();
  request.onsuccess = () => {
    for (const operation of request.result as OutboxOperation[]) {
      if (operation.groupId === groupId && operation.status !== 'rejected') {
        const { leaseOwner: _owner, leaseToken: _token, leaseExpiresAt: _expires, ...acknowledged } = operation;
        store.put({ ...acknowledged, status: 'acknowledged', acknowledgedAt: 1_750_000_000_100 });
      }
    }
  };
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
  db.close();
}

async function seedGroupAndMembers(repository: IndexedDbGroupExpenseRepository) {
  await repository.createGroup(groupInput(), actor);
  const memberBase = {
    groupId: 'group-a', displayName: 'A', role: 'admin' as const, status: 'active' as const,
    createdAt: 1_700_000_000_001, updatedAt: 1_700_000_000_001,
  };
  await repository.createMember({ ...memberBase, id: 'member-a', accountUid: actor.localIdentityId }, actor);
  await repository.createMember({ ...memberBase, id: 'member-b', displayName: 'B', role: 'member' }, actor);
}

async function prepareBatchARestore() {
  const repo = createRepository();
  const databaseName = testDatabaseNames.at(-1)!;
  const accountKey = 'local:user_me';
  const owner = { ...actor, localIdentityId: 'user_me' };
  const existing = await repo.createGroup(groupInput('retained-unpublished'), owner);
  await repo.createMember({
    id: 'member-a', groupId: existing.id, displayName: 'A', accountUid: 'user_me',
    role: 'admin', status: 'active', createdAt: 1, updatedAt: 1,
  }, owner);
  const write = expenseWrite('restore-expense', 12000);
  await repo.createExpense({ ...write, expense: { ...write.expense, groupId: existing.id } }, owner);
  await acknowledgeGroupOutbox(databaseName, existing.id);
  const snapshot = await repo.exportBackupSnapshot(accountKey);
  const removed = await repo.createGroup(groupInput('newer-unpublished'), owner);
  await acknowledgeGroupOutbox(databaseName, removed.id);
  const expense = snapshot.expenses.find(row => row.id === 'restore-expense');
  assert.ok(expense);
  return {
    repo, databaseName, owner, removed, existing, expense,
    plan: {
      restoreId: crypto.randomUUID(), snapshot, accountKey, deletedGroupIds: new Set<string>(),
      expectedRemovedUnpublishedGroupIds: new Set([removed.id]),
    },
  };
}

describe('Batch A coordinated database recovery', () => {
  for (const interruption of ['none', 'before group commit', 'after group commit', 'during personal write'] as const) {
    it(`converges both databases with interruption ${interruption}`, async t => {
      const { databaseName, plan, removed, existing, expense } = await prepareBatchARestore();
      let repo = openRepositories.at(-1)!;
      const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
      Object.defineProperty(globalThis, 'window', { configurable: true, value: { indexedDB } });
      const checkpointKey = `checkpoint-${plan.restoreId}`;
      const ledgerKey = `ledger-${plan.restoreId}`;
      const oldLedger = { accounts: [{ id: 'cash', balance: 230 }], transactions: [{ id: 'newer-payment', amount: 230 }] };
      const restoredLedger = { accounts: [{ id: 'cash', balance: 120 }], transactions: [{ id: 'saved-payment', amount: 120 }] };
      const prepared = { status: 'prepared' as const, restoreId: plan.restoreId, ledger: restoredLedger };
      const completed = { ...prepared, status: 'completed' as const };
      try {
        assert.equal(await idbSet(ledgerKey, oldLedger), true);
        const base = {
          preparedCheckpoint: prepared,
          completedCheckpoint: completed,
          writeCheckpoint: (value: typeof prepared | typeof completed) => idbSet(checkpointKey, value),
          clearCheckpoint: async () => { await idbDelete(checkpointKey); },
          restoreGroupData: async () => { await repo.restoreBackupSnapshot(plan); },
          persistPersonalData: () => idbSet(ledgerKey, restoredLedger),
        };
        const abortStore = interruption === 'before group commit' ? 'migration_metadata' : undefined;
        const abortLedger = interruption === 'during personal write' ? ledgerKey : undefined;
        const originalPut = IDBObjectStore.prototype.put;
        const abort = t.mock.method(IDBObjectStore.prototype, 'put', function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
          const request = originalPut.call(this, value, key);
          if (this.name === abortStore || (abortLedger !== undefined && key === abortLedger)) {
            request.addEventListener('success', () => request.transaction!.abort());
          }
          return request;
        });
        const firstAttempt = commitCoordinatedBackupRestore({
          ...base,
          persistPersonalData: interruption === 'after group commit'
            ? async () => { throw new Error('Interrupted before writing the personal ledger'); }
            : base.persistPersonalData,
        });
        if (interruption === 'none') await firstAttempt;
        else await assert.rejects(firstAttempt);
        abort.mock.restore();

        if (interruption !== 'none') {
          assert.deepEqual(await idbGet(ledgerKey, { fresh: true }), oldLedger);
          assert.deepEqual(await idbGet(checkpointKey, { fresh: true }), prepared);
          assert.equal(Boolean(await repo.getGroup(removed.id)), interruption === 'before group commit');
          repo.close();
          repo = createRepository({ databaseName });
          const persisted = await idbGet<typeof prepared>(checkpointKey, { fresh: true });
          assert.equal(persisted?.restoreId, plan.restoreId);
          await resumeCoordinatedBackupRestore({ ...base, preparedCheckpoint: persisted! });
        }
        assert.deepEqual(await idbGet(ledgerKey, { fresh: true }), restoredLedger);
        assert.equal(await idbGet(checkpointKey, { fresh: true }), null);
        assert.equal(await repo.getGroup(removed.id), undefined);
        assert.ok(await repo.getGroup(existing.id));
        repo.close();
        repo = createRepository({ databaseName });
        assert.equal((await repo.restoreBackupSnapshot(plan)).alreadyApplied, true);
        assert.deepEqual(await idbGet(ledgerKey, { fresh: true }), restoredLedger);
        assert.equal(await repo.getGroup(removed.id), undefined);
        assert.deepEqual((await repo.listExpenses(existing.id, { limit: 10 })).items, [expense]);
      } finally {
        await idbDelete(ledgerKey);
        await idbDelete(checkpointKey);
        if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow);
        else Reflect.deleteProperty(globalThis, 'window');
      }
    });
  }

  it('rejects concurrent changes and never treats a different restore identity or payload as applied', async () => {
    const { repo, databaseName, plan, owner, removed, existing } = await prepareBatchARestore();
    const concurrent = await repo.createGroup(groupInput('concurrent-group'), owner);
    await acknowledgeGroupOutbox(databaseName, concurrent.id);
    await assert.rejects(repo.restoreBackupSnapshot(plan), /changed while restore was prepared/);
    assert.ok(await repo.getGroup(removed.id));
    assert.ok(await repo.getGroup(concurrent.id));
    const retry = { ...plan, expectedRemovedUnpublishedGroupIds: new Set([removed.id, concurrent.id]) };
    await repo.restoreBackupSnapshot(retry);
    await repo.updateGroup(existing.id, { name: 'Post-restore edit' }, owner);
    assert.equal((await repo.restoreBackupSnapshot(retry)).alreadyApplied, true);
    assert.equal((await repo.getGroup(existing.id))?.name, 'Post-restore edit');
    await assert.rejects(repo.restoreBackupSnapshot(plan), /does not match the prepared backup/);
    await assert.rejects(repo.restoreBackupSnapshot({ ...retry, restoreId: crypto.randomUUID() }), /changed while restore was prepared/);
  });

  it('gives a legacy prepared checkpoint a durable identity before its first group commit', async () => {
    const { repo, plan, removed } = await prepareBatchARestore();
    type LegacyCheckpoint = { status: 'prepared'; restoreId?: string };
    const key = `legacy-${plan.restoreId}`;
    const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { indexedDB } });
    try {
      assert.equal(await idbSet<LegacyCheckpoint>(key, { status: 'prepared' }), true);
      const legacy = (await idbGet<LegacyCheckpoint>(key, { fresh: true }))!;
      await assert.rejects(ensurePreparedRestoreIdentity(legacy, async () => false), /Could not save/);
      assert.ok(await repo.getGroup(removed.id));
      const prepared = await ensurePreparedRestoreIdentity(legacy, value => idbSet(key, value));
      assert.ok(prepared.restoreId);
      await repo.restoreBackupSnapshot({ ...plan, restoreId: prepared.restoreId });
      const reopened = (await idbGet<LegacyCheckpoint>(key, { fresh: true }))!;
      const stable = await ensurePreparedRestoreIdentity(reopened, async () => assert.fail('Already persisted'));
      assert.equal((await repo.restoreBackupSnapshot({ ...plan, restoreId: stable.restoreId })).alreadyApplied, true);
    } finally {
      await idbDelete(key);
      if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  });

  it('preserves published history, pending shared work and other-account groups while applying restore tombstones', async () => {
    const { repo, databaseName, plan, owner, removed } = await prepareBatchARestore();
    const current = await repo.createGroup({ ...groupInput('shared-present'), publicationState: 'published' }, owner);
    const other = await repo.createGroup(groupInput('other-account'), { ...owner, localIdentityId: 'other-user' });
    const history = await repo.createGroup({ ...groupInput('closed-history'), publicationState: 'published' }, owner);
    await rawPut(databaseName, 'groups', [{ ...history, isTerminal: true }]);
    const pendingBefore = (await repo.listPendingOutbox({ limit: 100 })).items;
    assert.ok(pendingBefore.some(row => row.groupId === current.id));
    await repo.restoreBackupSnapshot({
      ...plan,
      deletedGroupIds: new Set([current.id, history.id, other.id]),
      tombstonesToApply: [current, history, other].map(group => ({
        groupId: group.id, accountKey: plan.accountKey, deletionMode: 'keep_ledger' as const,
        deletedAt: 100, deletedBy: owner.localIdentityId,
      })),
    });
    assert.equal(await repo.getGroup(removed.id), undefined);
    assert.deepEqual(await repo.getGroup(current.id), current);
    assert.deepEqual(await repo.getGroup(other.id), other);
    assert.equal((await repo.getGroup(history.id))?.isTerminal, true);
    const pendingAfter = (await repo.listPendingOutbox({ limit: 100 })).items;
    for (const row of pendingBefore.filter(row => [current.id, history.id, other.id].includes(row.groupId))) {
      assert.ok(pendingAfter.some(operation => operation.id === row.id && operation.status === row.status));
    }
    assert.equal(await repo.isGroupTombstoned(history.id, plan.accountKey), true);
    assert.equal(await repo.isGroupTombstoned(other.id, 'account:other-user'), false);
  });
});

describe('IndexedDB group expense repository contract', () => {
  it('persists financial checkpoints by account and group and clears them explicitly', async () => {
    const repo = createRepository();
    repo.setActiveAccountKey('account:alice');
    await repo.setFinancialSyncCheckpoint('trip', 7);
    assert.equal(await repo.getFinancialSyncCheckpoint('trip'), 7);
    assert.equal(await repo.getFinancialSyncCheckpoint('trip', 'account:bob'), undefined);
    assert.equal(await repo.getFinancialSyncCheckpoint('other-trip', 'account:alice'), undefined);
    await assert.rejects(repo.setFinancialSyncCheckpoint('trip', -1), /Invalid financial synchronization checkpoint/);
    await repo.clearFinancialSyncCheckpoint('trip', 'account:alice');
    assert.equal(await repo.getFinancialSyncCheckpoint('trip', 'account:alice'), undefined);
  });

  it('invalidates a checkpoint when local shared group data is purged', async () => {
    const repo = createRepository();
    await repo.createGroup(groupInput(), actor);
    await repo.setFinancialSyncCheckpoint('group-a', 12, 'account:alice');
    await repo.purgeGroupStoresAndRecordTombstone({
      groupId: 'group-a', accountKey: 'account:alice', deletedBy: 'alice', mode: 'keep_ledger', deletedAt: 20,
    });
    assert.equal(await repo.getFinancialSyncCheckpoint('group-a', 'account:alice'), undefined);
  });

  it('exports recovery context and replaces only the restored account unpublished groups', async () => {
    const repository = createRepository();
    const databaseName = testDatabaseNames.at(-1)!;
    await repository.initialize();
    const owner: ActorContext = { ...actor, localIdentityId: 'user_me' };
    const accountKey = 'local:user_me';
    const groupA = await repository.createGroup(groupInput('group-a'), { ...owner, idempotencyKey: 'backup-group-a' });
    await repository.createMember({
      id: 'member-a', groupId: 'group-a', displayName: 'A', accountUid: 'user_me', role: 'admin', status: 'active',
      createdAt: 1_700_000_000_001, updatedAt: 1_700_000_000_001,
    }, owner);
    await repository.createMember({
      id: 'member-a2', groupId: 'group-a', displayName: 'A2', role: 'member', status: 'active',
      createdAt: 1_700_000_000_002, updatedAt: 1_700_000_000_002,
    }, owner);
    await repository.createExpense({
      expense: { id: 'expense-a', groupId: 'group-a', title: 'Shared cost', amountPaise: 2500, currency: 'INR', splitMode: 'exact', date: '2026-01-01', createdAt: 1_700_000_000_003, updatedAt: 1_700_000_000_003 },
      payers: [{ memberId: 'member-a', displayName: 'A', amountPaise: 2500 }],
      splits: [{ memberId: 'member-a2', displayName: 'A2', amountPaise: 2500 }],
    }, owner);
    await repository.savePersonalFinanceLink({
      id: 'link-a', groupId: 'group-a', groupExpenseId: 'expense-a', personalTransactionId: 'private-tx-a',
      mySharePaise: 2500, linkedAt: 1_700_000_000_004,
    }, owner);
    await repository.createSettlement({
      id: 'settlement-a', groupId: 'group-a', payerMemberId: 'member-a2', receiverMemberId: 'member-a',
      amountPaise: 500, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment',
      createdAt: 1_700_000_000_005, updatedAt: 1_700_000_000_005,
    }, {
      ...owner,
      groupPaymentIntent: {
        accountId: 'acc_debt_ledger',
        debtLedgerAdjustment: { counterpartyMemberId: 'member-a2', debtId: 'private-debt-a' },
      },
    });
    await repository.createGroup(groupInput('published-group'), owner);
    await repository.createMember({
      id: 'published-member', groupId: 'published-group', displayName: 'A', role: 'admin', status: 'active', accountUid: 'user_me',
      createdAt: 1_700_000_000_001, updatedAt: 1_700_000_000_001,
    }, owner);
    await repository.createGroup(groupInput('published-missing'), owner);
    await repository.createMember({
      id: 'published-missing-member', groupId: 'published-missing', displayName: 'A', role: 'admin', status: 'active', accountUid: 'user_me',
      createdAt: 1_700_000_000_001, updatedAt: 1_700_000_000_001,
    }, owner);
    const initialDb = await openTestDatabase(databaseName);
    const initialTx = initialDb.transaction('groups', 'readwrite');
    const initialPublished = initialTx.objectStore('groups').get('published-group');
    initialPublished.onsuccess = () => initialTx.objectStore('groups').put({ ...initialPublished.result, publicationState: 'published' });
    const initialMissingPublished = initialTx.objectStore('groups').get('published-missing');
    initialMissingPublished.onsuccess = () => initialTx.objectStore('groups').put({ ...initialMissingPublished.result, publicationState: 'published' });
    await new Promise<void>((resolve, reject) => { initialTx.oncomplete = () => resolve(); initialTx.onabort = () => reject(initialTx.error); });
    initialDb.close();
    await acknowledgeGroupOutbox(databaseName, groupA.id);
    await acknowledgeGroupOutbox(databaseName, 'published-group');
    await acknowledgeGroupOutbox(databaseName, 'published-missing');
    const backup = await repository.exportBackupSnapshot(accountKey);
    assert.equal(backup.groups.some(group => group.id === 'group-a'), true);
    assert.equal(backup.groups.some(group => group.id === 'published-group'), true);
    assert.equal(backup.members.some(member => member.id === 'member-a'), true);
    assert.equal(backup.links.some(link => link.personalTransactionId === 'private-tx-a'), true);
    assert.equal(backup.settlements.some(settlement => settlement.classification === 'non_cash_adjustment'), true);
    assert.equal(backup.recoveryOutbox?.some(operation => operation.groupPaymentIntent?.debtLedgerAdjustment?.debtId === 'private-debt-a'), true);
    assert.ok((backup.idempotencyMappings?.length ?? 0) > 0);
    assert.equal(backup.recoveryOutbox?.some(operation => operation.groupId === 'group-a' && operation.status === 'pending'), false);
    assert.ok(backup.deletionTombstones);

    await repository.updateGroup('group-a', { name: 'Changed after backup' }, owner);
    await acknowledgeGroupOutbox(databaseName, 'group-a');
    await repository.updateGroup('published-group', { name: 'Newer cloud group name' }, owner);
    await acknowledgeGroupOutbox(databaseName, 'published-group');
    await repository.createGroup(groupInput('group-b'), owner);
    await repository.createMember({
      id: 'member-b', groupId: 'group-b', displayName: 'B', role: 'admin', status: 'active',
      createdAt: 1_700_000_000_002, updatedAt: 1_700_000_000_002,
    }, owner);
    await acknowledgeGroupOutbox(databaseName, 'group-b');
    await repository.createGroup(groupInput('other-account-group'), { ...owner, localIdentityId: 'user_bob' });
    const db = await openTestDatabase(databaseName);
    const tx = db.transaction('groups', 'readwrite');
    const publishedRequest = tx.objectStore('groups').get('published-group');
    const currentPublished = await new Promise<Group>((resolve, reject) => {
      publishedRequest.onsuccess = () => resolve(publishedRequest.result as Group);
      publishedRequest.onerror = () => reject(publishedRequest.error);
    });
    tx.objectStore('groups').delete('published-missing');
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
    db.close();

    await acknowledgeGroupOutbox(databaseName, 'other-account-group');
    const result = await repository.restoreBackupSnapshot({ snapshot: backup, deletedGroupIds: new Set(), accountKey, notify: false });
    assert.equal(result.restoredGroupIds.includes('group-a'), true);
    assert.equal((await repository.getGroup('group-a'))?.name, 'Trip');
    assert.equal((await repository.listPersonalFinanceLinks('group-a', { limit: 10 })).items[0]?.personalTransactionId, 'private-tx-a');
    assert.equal((await repository.listSettlements('group-a', { limit: 10 })).items[0]?.classification, 'non_cash_adjustment');
    assert.equal(await repository.getGroup('group-b'), undefined);
    assert.equal((await repository.listMembers('group-b', { limit: 10 })).items.length, 0);
    assert.ok(await repository.getGroup('other-account-group'));
    assert.equal((await repository.getGroup('published-group'))?.name, currentPublished.name);
    assert.ok(await repository.getGroup('published-missing'));
    await repository.restoreBackupSnapshot({ snapshot: backup, deletedGroupIds: new Set(), accountKey, notify: false });
    assert.equal((await repository.listPersonalFinanceLinks('group-a', { limit: 10 })).items.length, 1);
    assert.equal((await repository.listSettlements('group-a', { limit: 10 })).items.length, 1);
  });

  it('refuses replacement when affected unpublished groups have pending operations or conflicts', async () => {
    const repository = createRepository();
    const databaseName = testDatabaseNames.at(-1)!;
    await repository.initialize();
    const owner: ActorContext = { ...actor, localIdentityId: 'user_me' };
    const group = await repository.createGroup(groupInput('backup-base'), owner);
    await acknowledgeGroupOutbox(databaseName, group.id);
    const backup = await repository.exportBackupSnapshot('local:user_me');
    await repository.createGroup(groupInput('pending-newer-group'), owner);
    await assert.rejects(
      repository.restoreBackupSnapshot({ snapshot: backup, deletedGroupIds: new Set(), accountKey: 'local:user_me' }),
      (error: unknown) => error instanceof RepositoryStorageError && error.code === 'conflict',
    );
    assert.ok(await repository.getGroup('pending-newer-group'));

    await acknowledgeGroupOutbox(databaseName, 'pending-newer-group');
    await rawPut(databaseName, 'repository_conflicts', [{
      id: 'restore-conflict', groupId: 'pending-newer-group', entityKind: 'group', entityId: 'pending-newer-group',
      reason: 'concurrent_revision', localValue: {}, operationIds: [], createdAt: 1_750_000_000_101,
    }]);
    await assert.rejects(
      repository.restoreBackupSnapshot({ snapshot: backup, deletedGroupIds: new Set(), accountKey: 'local:user_me' }),
      (error: unknown) => error instanceof RepositoryStorageError && error.code === 'conflict',
    );
    assert.ok(await repository.getGroup('pending-newer-group'));
  });

  it('creates, reads, updates and soft-deletes groups and keeps each mutation in the outbox', async () => {
    const repository = createRepository();
    await repository.initialize();
    const created = await repository.createGroup(groupInput(), actor);
    assert.equal((await repository.getGroup(created.id))?.name, 'Trip');
    const updated = await repository.updateGroup(created.id, { name: 'Updated trip' }, actor);
    assert.equal(updated.revision, 2);
    assert.deepEqual(updated.causalHeadOperationIds.length, 1);
    const deleted = await repository.deleteGroup(created.id, actor);
    assert.ok(deleted.deletedAt);
    const operations = await repository.listPendingOutbox({ limit: 20 });
    const activity = await repository.listActivity(created.id, { limit: 20 });
    assert.equal(operations.items.length, 3);
    assert.equal(activity.items.length, 3);
    assert.ok(operations.items.every((item) => item.payloadHash.length === 64));
  });

  it('atomically commits group, members, expense payer/splits, settlement, activity and outbox with paise precision', async () => {
    const repository = createRepository();
    await repository.initialize();
    await seedGroupAndMembers(repository);
    const details = await repository.createExpense({
      expense: {
        id: 'expense-a', groupId: 'group-a', title: 'Dinner', amountPaise: 125050, currency: 'INR',
        splitMode: 'exact', date: '2025-01-01', createdAt: 1_700_000_000_002, updatedAt: 1_700_000_000_002,
      },
      payers: [{ memberId: 'member-a', displayName: 'A', amountPaise: 125050 }],
      splits: [
        { memberId: 'member-a', displayName: 'A', amountPaise: 62525 },
        { memberId: 'member-b', displayName: 'B', amountPaise: 62525 },
      ],
    }, actor);
    assert.equal(details.expense.amountPaise, 125050);
    assert.equal(details.payers[0].amountPaise, 125050);
    assert.equal((await repository.getExpenseDetails('expense-a'))?.splits[1].amountPaise, 62525);

    const settlementInput: Omit<Settlement, 'revision' | 'localRevision' | 'lastSyncedRevision' | 'payloadHash' | 'lastSyncedHash' | 'causalHeadOperationIds' | 'syncStatus' | 'provenance'> = {
      id: 'settlement-a', groupId: 'group-a', payerMemberId: 'member-b', receiverMemberId: 'member-a',
      amountPaise: 62525, currency: 'INR', status: 'proposed', createdAt: 1_700_000_000_003,
      updatedAt: 1_700_000_000_003,
    };
    await repository.createSettlement(settlementInput, actor);
    assert.equal((await repository.listSettlements('group-a', { limit: 10 })).items[0].amountPaise, 62525);

    const operations = await repository.listPendingOutbox({ limit: 20 });
    const activity = await repository.listActivity('group-a', { limit: 20 });
    assert.equal(operations.items.length, 5);
    assert.equal(activity.items.length, 5);
  });

  it('updates and deletes members, expenses, settlements and personal-finance links', async () => {
    const repository = createRepository();
    await repository.initialize();
    await seedGroupAndMembers(repository);
    const member = await repository.updateMember('group-a', 'member-b', { displayName: 'B revised' }, actor);
    assert.equal(member.displayName, 'B revised');

    const created = await repository.createExpense({
      expense: {
        id: 'expense-crud', groupId: 'group-a', title: 'Shared', amountPaise: 400,
        currency: 'INR', splitMode: 'exact', date: '2025-02-01', createdAt: 10, updatedAt: 10,
      },
      payers: [{ memberId: 'member-a', displayName: 'A', amountPaise: 400 }],
      splits: [{ memberId: 'member-a', displayName: 'A', amountPaise: 400 }],
    }, actor);
    const link = await repository.savePersonalFinanceLink({
      id: 'link-a', groupId: 'group-a', groupExpenseId: created.expense.id,
      personalTransactionId: 'personal-tx-a', mySharePaise: 400, linkedAt: 11,
    }, actor);
    assert.equal((await repository.listPersonalFinanceLinks('group-a', { limit: 10 })).items[0].id, link.id);

    const edited = await repository.updateExpense(
      created.expense.id,
      { title: 'Edited shared', amountPaise: 600 },
      [{ memberId: 'member-b', displayName: 'B revised', amountPaise: 600 }],
      [{ memberId: 'member-a', displayName: 'A', amountPaise: 600 }],
      { ...actor, createdAt: actor.createdAt! + 1 },
    );
    assert.equal(edited.expense.title, 'Edited shared');
    assert.equal(edited.expense.amountPaise, 600);
    assert.deepEqual(edited.payers.map((item) => item.memberId), ['member-b']);
    assert.equal((await repository.getExpenseDetails(created.expense.id))?.payers.length, 1);

    const settlement = await repository.createSettlement({
      id: 'settlement-crud', groupId: 'group-a', payerMemberId: 'member-a',
      receiverMemberId: 'member-b', amountPaise: 200, currency: 'INR',
      status: 'proposed', createdAt: 12, updatedAt: 12,
    }, actor);
    const confirmed = await repository.updateSettlement(settlement.id, { status: 'confirmed', confirmedAt: 13 }, actor);
    assert.equal(confirmed.status, 'confirmed');
    assert.ok((await repository.deleteSettlement(settlement.id, actor)).deletedAt);
    assert.ok((await repository.deletePersonalFinanceLink(link.id, actor)).deletedAt);
    assert.ok((await repository.deleteExpense(created.expense.id, actor)).deletedAt);
  });

  it('rolls back expense, payer/split rows, activity and outbox after a child-write failure', async () => {
    let inject = false;
    const repository = createRepository({
      faultInjector: (stage) => {
        if (inject && stage === 'after_children') throw new Error('injected child write failure');
      },
    });
    await repository.initialize();
    await seedGroupAndMembers(repository);
    const beforeOutbox = (await repository.listPendingOutbox({ limit: 20 })).items.length;
    const beforeActivity = (await repository.listActivity('group-a', { limit: 20 })).items.length;
    inject = true;
    await assert.rejects(repository.createExpense({
      expense: {
        id: 'expense-rollback', groupId: 'group-a', title: 'Must roll back', amountPaise: 500,
        currency: 'INR', splitMode: 'exact', date: '2025-03-01', createdAt: 20, updatedAt: 20,
      },
      payers: [{ memberId: 'member-a', displayName: 'A', amountPaise: 500 }],
      splits: [{ memberId: 'member-a', displayName: 'A', amountPaise: 500 }],
    }, actor), (error: unknown) => error instanceof RepositoryStorageError && error.code === 'transaction_aborted');
    inject = false;
    assert.equal(await repository.getExpenseDetails('expense-rollback'), undefined);
    assert.equal((await repository.listPendingOutbox({ limit: 20 })).items.length, beforeOutbox);
    assert.equal((await repository.listActivity('group-a', { limit: 20 })).items.length, beforeActivity);
  });

  it('rolls back entity, child rows, activity and outbox when an injected failure occurs', async () => {
    const repository = createRepository({
      faultInjector: (stage) => {
        if (stage === 'after_activity') throw new Error('injected failure');
      },
    });
    await repository.initialize();
    await assert.rejects(repository.createGroup(groupInput(), actor), (error: unknown) =>
      error instanceof RepositoryStorageError && error.code === 'transaction_aborted');
    assert.equal((await repository.listGroups({ limit: 10 })).items.length, 0);
    assert.equal((await repository.listPendingOutbox({ limit: 10 })).items.length, 0);
    assert.equal((await repository.listActivity('group-a', { limit: 10 })).items.length, 0);
  });

  it('paginates chronological group expenses with stable cursors', async () => {
    const repository = createRepository();
    await repository.initialize();
    await seedGroupAndMembers(repository);
    for (let index = 1; index <= 3; index += 1) {
      await repository.createExpense({
        expense: {
          id: `expense-${index}`, groupId: 'group-a', title: `Item ${index}`, amountPaise: index,
          currency: 'INR', splitMode: 'exact', date: '2025-01-01',
          createdAt: 1_700_000_000_000 + index, updatedAt: 1_700_000_000_000 + index,
        },
        payers: [{ memberId: 'member-a', displayName: 'A', amountPaise: index }],
        splits: [{ memberId: 'member-a', displayName: 'A', amountPaise: index }],
      }, actor);
    }
    const first = await repository.listExpenses('group-a', { limit: 2 });
    assert.equal(first.items.length, 2);
    assert.ok(first.nextCursor);
    const second = await repository.listExpenses('group-a', { limit: 2, cursor: first.nextCursor });
    assert.equal(second.items.length, 1);
    assert.equal(new Set([...first.items, ...second.items].map((item) => item.id)).size, 3);
  });

  it('persists data across adapter close/reopen and records local-over-remote conflicts without overwriting pending edits', async () => {
    const first = createRepository();
    await first.initialize();
    const local = await first.createGroup(groupInput(), actor);
    first.close();

    const second = new IndexedDbGroupExpenseRepository({ databaseName: testDatabaseNames[0] });
    openRepositories.push(second);
    await second.initialize();
    assert.equal((await second.getGroup('group-a'))?.id, 'group-a');

    const provenance: Provenance = { kind: 'remote', localIdentityId: 'remote-identity', deviceId: 'remote-device' };
    const remote: Group = {
      ...local, name: 'Remote copy', revision: 9, localRevision: 0, lastSyncedRevision: 9,
      payloadHash: 'remote-hash', lastSyncedHash: 'remote-hash', causalHeadOperationIds: ['remote-op'],
      syncStatus: 'synced', provenance,
    };
    await assert.rejects(second.applyRemoteRecord({ kind: 'group', value: remote }), (error: unknown) =>
      error instanceof RepositoryStorageError && error.code === 'conflict');
    assert.equal((await second.getGroup('group-a'))?.name, 'Trip');
    const conflicts = await second.listConflicts('group-a', { limit: 10 });
    assert.equal(conflicts.items.length, 1);
    assert.equal(conflicts.items[0].remoteValue && (conflicts.items[0].remoteValue as Group).name, 'Remote copy');
  });

  it('upgrades a v1 repository schema to v8 without losing records', async () => {
    const name = `test-finsync-upgrade-${crypto.randomUUID()}`;
    testDatabaseNames.push(name);
    const v1 = new IndexedDbGroupExpenseRepository({ databaseName: name, schemaVersion: 1 });
    openRepositories.push(v1);
    await v1.initialize();
    await v1.createGroup(groupInput(), actor);
    v1.close();

    const v2 = new IndexedDbGroupExpenseRepository({ databaseName: name });
    openRepositories.push(v2);
    await v2.initialize();
    assert.equal((await v2.getGroup('group-a'))?.name, 'Trip');
    assert.equal(GROUP_REPOSITORY_SCHEMA_VERSION, 8);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    assert.ok(db.transaction('expenses', 'readonly').objectStore('expenses').indexNames.contains('by_group_created'));
    assert.ok(db.objectStoreNames.contains('mutation_idempotency'));
    assert.ok(db.objectStoreNames.contains('legacy_quarantine'));
    assert.ok(db.objectStoreNames.contains('group_tombstones'));
    assert.ok(db.objectStoreNames.contains('deletion_journal'));
    assert.ok(db.objectStoreNames.contains('cloud_delete_queue'));
    db.close();
  });

  it('stores migration metadata and resolves conflict metadata', async () => {
    const repository = createRepository();
    await repository.initialize();
    await seedGroupAndMembers(repository);
    const local = await repository.createExpense({
      expense: {
        id: 'expense-conflict', groupId: 'group-a', title: 'Local', amountPaise: 100,
        currency: 'INR', splitMode: 'exact', date: '2025-01-01', createdAt: 1, updatedAt: 1,
      },
      payers: [{ memberId: 'member-a', displayName: 'A', amountPaise: 100 }],
      splits: [{ memberId: 'member-a', displayName: 'A', amountPaise: 100 }],
    }, actor);
    await repository.applyRemoteRecord({
      kind: 'expense',
      value: {
        expense: { ...local.expense, title: 'Remote', revision: 5, payloadHash: 'remote-hash', causalHeadOperationIds: ['remote-op'], syncStatus: 'synced' },
        payers: [{ id: 'remote-payer', groupId: 'group-a', expenseId: local.expense.id, memberId: 'member-b', displayName: 'B', amountPaise: 100 }],
        splits: [{ id: 'remote-split', groupId: 'group-a', expenseId: local.expense.id, memberId: 'member-b', displayName: 'B', amountPaise: 100 }],
      },
    }).catch(() => undefined);
    const conflict = (await repository.listConflicts('group-a', { limit: 5 })).items[0];
    assert.ok(conflict);
    const resolved = await repository.resolveConflict(conflict.id, {
      choice: 'keep_local', expectedRevision: local.expense.revision, actor: { ...actor, createdAt: 2 },
    });
    assert.equal(resolved.resolutionChoice, 'keep_local');
    assert.ok(resolved.resolutionOperationId);
    assert.equal((await repository.getExpenseDetails('expense-conflict'))?.expense.syncStatus, 'pending');
    assert.ok((await repository.listPendingOutbox({ limit: 20 })).items.some((item) => item.operationKind === 'expense.resolve_conflict'));
    await repository.putMigrationMetadata({ key: 'local-v1-import', version: 1, status: 'in_progress', startedAt: 1 });
    assert.equal((await repository.getMigrationMetadata('local-v1-import'))?.status, 'in_progress');
  });

  it('treats a resolved stale-base rejection as history only after its replacement is acknowledged', async () => {
    const repository = createRepository();
    await repository.initialize();
    await seedGroupAndMembers(repository);
    const databaseName = (repository as unknown as { databaseName: string }).databaseName;
    const group = (await repository.getGroup('group-a'))!;
    await rawPut(databaseName, 'groups', [{ ...group, publicationState: 'published' }]);
    const created = await repository.createExpense(expenseWrite('historical-rejection', 75000), {
      ...actor, authenticatedUploaderUid: actor.localIdentityId,
    });
    const original = (await repository.listPendingOutbox({ limit: 20 })).items.find(op =>
      op.entityKind === 'expense' && op.entityId === created.expense.id)!;
    await acknowledgeGroupOutbox(databaseName, 'group-a');
    const rejected: OutboxOperation = {
      ...original, operationKind: 'expense.update', status: 'rejected', rejectionCode: 'stale-base',
      rejectionMessage: 'The expense or settlement cloud head changed or is deleted.',
      baseRevision: 1, resultRevision: 2, rejectedAt: 1_750_000_000_020,
    };
    const conflict = {
      id: 'remote:expense:group-a:historical-rejection:remote-head', groupId: 'group-a',
      entityKind: 'expense' as const, entityId: created.expense.id,
      reason: 'concurrent_revision' as const, adoptedSharedHead: true,
      localValue: {}, remoteValue: {}, operationIds: [rejected.id, 'remote-head'],
      sourceOperationIds: { local: [rejected.id], remote: ['remote-head'] },
      revisions: { local: 2, remote: 2 }, createdAt: 1_750_000_000_021,
    };
    await rawPut(databaseName, 'outbox_operations', [rejected]);
    await rawPut(databaseName, 'repository_conflicts', [conflict]);

    let details = await repository.getCloudOutboxDetails(actor.localIdentityId, 'group-a');
    assert.equal(details.byGroup['group-a'].detailedState, 'conflicted');
    assert.equal(details.failedCount, 1);

    const resolved = { ...conflict, resolvedAt: 1_750_000_000_030, resolutionChoice: 'keep_local' as const };
    await rawPut(databaseName, 'repository_conflicts', [resolved]);
    details = await repository.getCloudOutboxDetails(actor.localIdentityId, 'group-a');
    assert.equal(details.failedCount, 1, 'resolution alone must not hide an unpublished replacement');

    const replacement: OutboxOperation = {
      ...rejected, id: 'replacement-expense-update', parentOperationIds: ['remote-head'],
      baseRevision: 2, resultRevision: 3, createdAt: 1_750_000_000_025,
      payloadHash: 'replacement-payload', status: 'pending', attemptCount: 0,
      rejectionCode: undefined, rejectionMessage: undefined, rejectedAt: undefined,
    };
    await rawPut(databaseName, 'outbox_operations', [replacement]);
    details = await repository.getCloudOutboxDetails(actor.localIdentityId, 'group-a');
    assert.equal(details.pendingCount, 1);
    assert.equal(details.failedCount, 1);

    await rawPut(databaseName, 'outbox_operations', [{ ...replacement, status: 'rejected', rejectionCode: 'permission-denied' }]);
    details = await repository.getCloudOutboxDetails(actor.localIdentityId, 'group-a');
    assert.equal(details.failedCount, 2, 'a rejected replacement must remain visible');

    const acknowledged = {
      ...replacement, status: 'acknowledged' as const, acknowledgedAt: 1_750_000_000_040,
      acknowledgedRevision: 3, acknowledgedPayloadHash: replacement.payloadHash,
    };
    await rawPut(databaseName, 'outbox_operations', [acknowledged]);
    details = await repository.getCloudOutboxDetails(actor.localIdentityId, 'group-a');
    assert.equal(details.pendingCount, 0);
    assert.equal(details.failedCount, 0);
    assert.equal(details.byGroup['group-a'].detailedState, 'synchronized');
    assert.equal(await repository.prepareManualOutboxRetry('group-a'), 0);
    assert.equal((await rawGet<OutboxOperation>(databaseName, 'outbox_operations', rejected.id))?.status, 'rejected');

    await rawPut(databaseName, 'outbox_operations', [{ ...acknowledged, parentOperationIds: ['unrelated-head'] }]);
    details = await repository.getCloudOutboxDetails(actor.localIdentityId, 'group-a');
    assert.equal(details.failedCount, 1, 'an unrelated acknowledged edit cannot clear the historical failure');
    await rawPut(databaseName, 'outbox_operations', [acknowledged]);

    await rawPut(databaseName, 'repository_conflicts', [{ ...resolved, resolvedAt: undefined }]);
    details = await repository.getCloudOutboxDetails(actor.localIdentityId, 'group-a');
    assert.equal(details.byGroup['group-a'].detailedState, 'conflicted');
    assert.equal(details.failedCount, 1);

    await rawPut(databaseName, 'repository_conflicts', [{ ...resolved, resolutionOperationId: 'missing-replacement' }]);
    details = await repository.getCloudOutboxDetails(actor.localIdentityId, 'group-a');
    assert.equal(details.failedCount, 1, 'an explicit replacement ID must not fall back to another acknowledgement');

    await rawPut(databaseName, 'repository_conflicts', [{ ...resolved, resolutionOperationId: acknowledged.id }]);
    details = await repository.getCloudOutboxDetails(actor.localIdentityId, 'group-a');
    assert.equal(details.failedCount, 0, 'the exact acknowledged replacement completes the resolution');

    await rawPut(databaseName, 'repository_conflicts', [{ ...resolved, resolutionChoice: 'accept_remote' }]);
    details = await repository.getCloudOutboxDetails(actor.localIdentityId, 'group-a');
    assert.equal(details.failedCount, 0);
  });

  it('preserves complete expense branches when concurrent updates race and persists the conflict', async () => {
    const repository = createRepository();
    await repository.initialize(); await seedGroupAndMembers(repository);
    const created = await repository.createExpense(expenseWrite('race', 500), actor);
    const attempts = await Promise.allSettled([
      repository.updateExpense('race', { title: 'A' }, created.payers, created.splits, { ...actor, createdAt: 11 }),
      repository.updateExpense('race', { title: 'B' }, created.payers, created.splits, { ...actor, createdAt: 12 }),
    ]);
    assert.equal(attempts.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal(attempts.filter((x) => x.status === 'rejected').length, 1);
    const conflict = (await repository.listConflicts('group-a', { limit: 10 })).items[0];
    const local = conflict.localValue as { entity: Expense; payers: ExpensePayer[]; splits: ExpenseSplit[] };
    const attempted = conflict.remoteValue as { entity: Expense; payers: ExpensePayer[]; splits: ExpenseSplit[] };
    assert.ok(local.entity.payloadHash && attempted.entity.payloadHash);
    assert.equal(local.payers.length, 1); assert.equal(local.splits.length, 1);
    assert.equal(attempted.payers.length, 1); assert.equal(attempted.splits.length, 1);
    assert.ok(conflict.sourceOperationIds?.local.length && conflict.sourceOperationIds.remote.length);
    assert.ok(conflict.revisions?.local && conflict.payloadHashes?.remote);
  });

  it('fails the losing race if durable conflict persistence aborts', async () => {
    let fail = false;
    const repository = createRepository({ faultInjector: (stage) => { if (fail && stage === 'during_conflict_write') throw Error('injected'); } });
    await repository.initialize(); await seedGroupAndMembers(repository);
    const created = await repository.createExpense(expenseWrite('race-abort', 700), actor);
    fail = true;
    const results = await Promise.allSettled([
      repository.updateExpense('race-abort', { title: 'A' }, created.payers, created.splits, { ...actor, createdAt: 13 }),
      repository.updateExpense('race-abort', { title: 'B' }, created.payers, created.splits, { ...actor, createdAt: 14 }),
    ]);
    fail = false;
    assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal(results.filter((x) => x.status === 'rejected').length, 1);
    assert.equal((await repository.listConflicts('group-a', { limit: 10 })).items.length, 0);
    assert.equal((await repository.getExpenseDetails('race-abort'))?.expense.revision, 2);
  });

  it('rolls back expense, children, activity, outbox and conflict resolution marker together', async () => {
    let failResolution = false;
    const repository = createRepository({ faultInjector: (stage) => { if (failResolution && stage === 'after_activity') throw Error('injected'); } });
    await repository.initialize(); await seedGroupAndMembers(repository);
    const local = await repository.createExpense(expenseWrite('resolve-rollback', 300), actor);
    await assert.rejects(repository.applyRemoteRecord({ kind: 'expense', operationId: 'remote-rb', value: {
      expense: { ...local.expense, title: 'Remote', revision: 2, payloadHash: 'remote-rb', causalHeadOperationIds: ['remote-rb'], syncStatus: 'synced' },
      payers: [{ id: 'rp', groupId: 'group-a', expenseId: 'resolve-rollback', memberId: 'member-b', displayName: 'B', amountPaise: 300 }],
      splits: [{ id: 'rs', groupId: 'group-a', expenseId: 'resolve-rollback', memberId: 'member-b', displayName: 'B', amountPaise: 300 }],
    } }));
    const conflict = (await repository.listConflicts('group-a', { limit: 10 })).items[0];
    const before = await repository.getExpenseDetails('resolve-rollback');
    const countOutbox = (await repository.listPendingOutbox({ limit: 50 })).items.length;
    const countActivity = (await repository.listActivity('group-a', { limit: 50 })).items.length;
    failResolution = true;
    await assert.rejects(repository.resolveConflict(conflict.id, {
      choice: 'keep_local', expectedRevision: local.expense.revision, actor: { ...actor, createdAt: 19 },
    }));
    failResolution = false;
    assert.deepEqual(await repository.getExpenseDetails('resolve-rollback'), before);
    assert.equal((await repository.listPendingOutbox({ limit: 50 })).items.length, countOutbox);
    assert.equal((await repository.listActivity('group-a', { limit: 50 })).items.length, countActivity);
    assert.equal((await repository.listConflicts('group-a', { limit: 10 })).items[0].resolvedAt, undefined);
  });

  it('retains concurrent remote branches and ignores a known causal ancestor without overwriting', async () => {
    const name = `test-finsync-causal-${crypto.randomUUID()}`;
    const repository = createRepository({ databaseName: name });
    await repository.initialize(); await seedGroupAndMembers(repository);
    const local = await repository.createExpense(expenseWrite('causal-expense', 1000, 'local'), actor);
    await assert.rejects(repository.applyRemoteRecord({ kind: 'expense', operationId: 'concurrent-cloud-op', value: {
      expense: { ...local.expense, title: 'remote concurrent', revision: 2, payloadHash: 'cloud-hash', causalHeadOperationIds: ['concurrent-cloud-op'], syncStatus: 'synced' },
      payers: [{ id: 'cp', groupId: 'group-a', expenseId: 'causal-expense', memberId: 'member-b', displayName: 'B', amountPaise: 1000 }],
      splits: [{ id: 'cs', groupId: 'group-a', expenseId: 'causal-expense', memberId: 'member-b', displayName: 'B', amountPaise: 1000 }],
    } }));
    assert.equal((await repository.getExpenseDetails('causal-expense'))?.expense.title, 'local');
    const conflict = (await repository.listConflicts('group-a', { limit: 10 })).items[0];
    const remoteBranch = conflict.remoteValue as { payers: ExpensePayer[]; splits: ExpenseSplit[] };
    assert.equal(remoteBranch.payers[0].memberId, 'member-b'); assert.equal(remoteBranch.splits[0].memberId, 'member-b');

    const second = await repository.createExpense(expenseWrite('causal-linear', 1200, 'one'), { ...actor, createdAt: 21 });
    const opOne = (await repository.listPendingOutbox({ limit: 100 })).items.find((op) => op.entityId === second.expense.id)!;
    const versionOne = opOne.payload as { entity: Expense; payers: ExpensePayer[]; splits: ExpenseSplit[] };
    const updated = await repository.updateExpense(second.expense.id, { title: 'two' }, second.payers, second.splits, { ...actor, createdAt: 22 });
    const opTwo = (await repository.listPendingOutbox({ limit: 100 })).items.find((op) => op.resultRevision === updated.expense.revision)!;
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const mark = db.transaction('expenses', 'readwrite'); const stored = mark.objectStore('expenses').get(second.expense.id);
    stored.onsuccess = () => mark.objectStore('expenses').put({ ...stored.result, syncStatus: 'synced' });
    await new Promise<void>((resolve, reject) => { mark.oncomplete = () => resolve(); mark.onabort = () => reject(mark.error); }); db.close();
    await repository.applyRemoteRecord({ kind: 'expense', operationId: opOne.id, parentOperationIds: [], value: {
      expense: { ...versionOne.entity, syncStatus: 'synced' }, payers: versionOne.payers, splits: versionOne.splits,
    } });
    assert.equal((await repository.getExpenseDetails(second.expense.id))?.expense.title, 'two');
    assert.ok(opTwo);
  });

  it('deduplicates same-key mutations and rejects same-key payload changes', async () => {
    const repository = createRepository(); await repository.initialize();
    const keyedActor = { ...actor, idempotencyKey: 'one-logical-create' };
    const input = groupInput('idempotent');
    const first = await repository.createGroup(input, keyedActor);
    const repeat = await repository.createGroup(input, keyedActor);
    assert.equal(repeat.causalHeadOperationIds[0], first.causalHeadOperationIds[0]);
    assert.equal((await repository.listPendingOutbox({ limit: 10 })).items.length, 1);
    assert.equal((await repository.listActivity('idempotent', { limit: 10 })).items.length, 1);
    await assert.rejects(repository.createGroup({ ...input, name: 'different' }, keyedActor),
      (error: unknown) => error instanceof RepositoryStorageError && error.code === 'conflict');
  });

  it('leases, recovers, acknowledges and permanently rejects outbox operations without deleting them', async () => {
    let now = Date.now();
    const repository = createRepository({ clock: () => now }); await repository.initialize();
    const first = await repository.createGroup(groupInput('lease-a'), actor);
    const second = await repository.createGroup(groupInput('lease-b'), { ...actor, createdAt: actor.createdAt! + 1 });
    const firstId = first.causalHeadOperationIds[0]; const secondId = second.causalHeadOperationIds[0];
    const claimed = await repository.claimOutboxOperations({ owner: 'worker-a', leaseMs: 1000, limit: 10 });
    assert.deepEqual(new Set(claimed.claimed.map((op) => op.id)), new Set([firstId, secondId]));
    now += 999;
    assert.equal(await repository.recoverExpiredOutboxLeases(), 0);
    now += 2;
    assert.equal(await repository.recoverExpiredOutboxLeases(), 2);
    now += 1;
    const reclaimed = await repository.claimOutboxOperations({ owner: 'worker-b', leaseMs: 1000, limit: 10 });
    const firstLease = reclaimed.claimed.find((op) => op.id === firstId)!;
    const secondLease = reclaimed.claimed.find((op) => op.id === secondId)!;
    assert.ok(firstLease.leaseToken);
    assert.ok(secondLease.leaseToken);
    const retry = await repository.recordOutboxRetryableFailure({
      operationId: secondId, leaseOwner: 'worker-b', leaseToken: secondLease.leaseToken!,
      error: 'temporary offline', nextAttemptAt: now + 998,
    });
    assert.equal(retry.status, 'pending'); assert.equal(retry.attemptCount, 1);
    assert.equal((await repository.acknowledgeOutboxOperation({ operationId: firstId, acknowledgementId: 'server-ack', leaseOwner: 'worker-b', leaseToken: firstLease.leaseToken! })).status, 'acknowledged');
    now += 999;
    const retryClaim = await repository.claimOutboxOperations({ owner: 'worker-c', leaseMs: 1000, limit: 10 });
    const retryLease = retryClaim.claimed.find((op) => op.id === secondId)!;
    assert.equal((await repository.recordOutboxPermanentRejection({
      operationId: secondId, leaseOwner: 'worker-c', leaseToken: retryLease.leaseToken!,
      code: 'denied', message: 'security rules',
    })).status, 'rejected');
    await assert.rejects(repository.recordOutboxRetryableFailure({
      operationId: firstId, leaseOwner: 'worker-b', leaseToken: firstLease.leaseToken!,
      error: 'late retry', nextAttemptAt: now + 1000,
    }));
    const dbName = (repository as unknown as { databaseName: string }).databaseName;
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open(dbName); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const tx = db.transaction('outbox_operations', 'readonly');
    const rows = await new Promise<OutboxOperation[]>((resolve, reject) => { const r = tx.objectStore('outbox_operations').getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    db.close();
    assert.ok(rows.some((op) => op.id === firstId && op.status === 'acknowledged'));
    assert.ok(rows.some((op) => op.id === secondId && op.status === 'rejected'));
  });

  it('aborts a non-cloneable IndexedDB write and reports the storage failure', async () => {
    const repository = createRepository(); await repository.initialize();
    const invalid = { ...groupInput('clone-failure'), name: () => 'not cloneable' } as unknown as ReturnType<typeof groupInput>;
    await assert.rejects(repository.createGroup(invalid, actor));
    assert.equal(await repository.getGroup('clone-failure'), undefined);
    assert.equal((await repository.listPendingOutbox({ limit: 10 })).items.length, 0);
  });

  it('supports accepting a complete remote branch and a validated explicit merged branch', async () => {
    const repository = createRepository(); await repository.initialize(); await seedGroupAndMembers(repository);
    const first = await repository.createExpense(expenseWrite('accept-remote', 400), actor);
    const remoteAcceptPayers = [{ id: 'remote-payer-a', groupId: 'group-a', expenseId: first.expense.id, memberId: 'member-b', displayName: 'B', amountPaise: 400 }];
    const remoteAcceptSplits = [{ id: 'remote-split-a', groupId: 'group-a', expenseId: first.expense.id, memberId: 'member-b', displayName: 'B', amountPaise: 400 }];
    const remoteAcceptExpense = { ...first.expense, title: 'remote version', revision: 2, causalHeadOperationIds: ['remote-accept'], syncStatus: 'synced' as const, snapshotHashVersion: 2 as const };
    remoteAcceptExpense.payloadHash = await hashExpenseSnapshot({ expense: remoteAcceptExpense, payers: remoteAcceptPayers, splits: remoteAcceptSplits });
    await assert.rejects(repository.applyRemoteRecord({ kind: 'expense', operationId: 'remote-accept', value: {
      expense: remoteAcceptExpense,
      payers: remoteAcceptPayers,
      splits: remoteAcceptSplits,
    } }));
    let conflict = (await repository.listConflicts('group-a', { limit: 10 })).items[0];
    const accepted = await repository.resolveConflict(conflict.id, {
      choice: 'accept_remote', expectedRevision: first.expense.revision, actor: { ...actor, createdAt: 30 },
    });
    assert.equal(accepted.resolutionChoice, 'accept_remote');
    assert.equal((await repository.getExpenseDetails(first.expense.id))?.payers[0].memberId, 'member-b');

    const second = await repository.createExpense(expenseWrite('merge-expense', 600), { ...actor, createdAt: 31 });
    await assert.rejects(repository.applyRemoteRecord({ kind: 'expense', operationId: 'remote-merge', value: {
      expense: { ...second.expense, title: 'remote copy', revision: 2, payloadHash: 'remote-merge', causalHeadOperationIds: ['remote-merge'], syncStatus: 'synced' },
      payers: second.payers, splits: second.splits,
    } }));
    conflict = (await repository.listConflicts('group-a', { limit: 10 })).items.find((item) => item.entityId === second.expense.id)!;
    const mergedExpense = { ...second.expense, title: 'resolved merge', amountPaise: 600 };
    const merged = await repository.resolveConflict(conflict.id, {
      choice: 'merged', expectedRevision: second.expense.revision, actor: { ...actor, createdAt: 32 },
      value: { expense: mergedExpense, payers: second.payers, splits: second.splits },
    });
    assert.equal(merged.resolutionChoice, 'merged');
    assert.equal((await repository.getExpenseDetails(second.expense.id))?.expense.title, 'resolved merge');
  });

  it('resolves every unresolved conflict for one expense in one explicit resolution operation', async () => {
    const repository = createRepository(); await repository.initialize(); await seedGroupAndMembers(repository);
    const local = await repository.createExpense(expenseWrite('multi-conflict', 500), actor);
    const remote = (operationId: string, title: string, suffix: string) => ({
      kind: 'expense' as const, operationId,
      value: {
        expense: { ...local.expense, title, revision: 2, payloadHash: operationId, causalHeadOperationIds: [operationId], syncStatus: 'synced' as const },
        payers: [{ id: `payer-${suffix}`, groupId: 'group-a', expenseId: local.expense.id, memberId: 'member-b', displayName: 'B', amountPaise: 500 }],
        splits: [{ id: `split-${suffix}`, groupId: 'group-a', expenseId: local.expense.id, memberId: 'member-b', displayName: 'B', amountPaise: 500 }],
      },
    });
    await assert.rejects(repository.applyRemoteRecord(remote('remote-branch-a', 'A', 'a')));
    await assert.rejects(repository.applyRemoteRecord(remote('remote-branch-b', 'B', 'b')));
    const conflicts = (await repository.listConflicts('group-a', { limit: 20 })).items.filter((item) => item.entityId === local.expense.id && !item.resolvedAt);
    assert.equal(conflicts.length, 2);
    const resolved = await repository.resolveConflict(conflicts[0].id, {
      choice: 'keep_local', expectedRevision: local.expense.revision, actor: { ...actor, createdAt: 101 },
    });
    const after = (await repository.listConflicts('group-a', { limit: 20 })).items.filter((item) => item.entityId === local.expense.id);
    assert.ok(after.every((item) => item.resolvedAt && item.resolutionOperationId === resolved.resolutionOperationId));
    const operation = (await repository.listPendingOutbox({ limit: 50 })).items.find((item) => item.id === resolved.resolutionOperationId)!;
    assert.deepEqual((operation.payload as { includedConflictIds: string[] }).includedConflictIds.sort(), conflicts.map((item) => item.id).sort());
    assert.ok((operation.payload as { sourceOperationIds: string[] }).sourceOperationIds.includes('remote-branch-a'));
    assert.ok((operation.payload as { sourceOperationIds: string[] }).sourceOperationIds.includes('remote-branch-b'));
  });

  it('aborts conflict resolution if a new unresolved branch appears after preflight', async () => {
    const repository = createRepository(); await repository.initialize(); await seedGroupAndMembers(repository);
    const local = await repository.createExpense(expenseWrite('late-conflict', 250), actor);
    await assert.rejects(repository.applyRemoteRecord({ kind: 'expense', operationId: 'remote-first', value: {
      expense: { ...local.expense, revision: 2, payloadHash: 'remote-first', causalHeadOperationIds: ['remote-first'], syncStatus: 'synced' },
      payers: [{ id: 'remote-first-p', groupId: 'group-a', expenseId: local.expense.id, memberId: 'member-b', displayName: 'B', amountPaise: 250 }],
      splits: [{ id: 'remote-first-s', groupId: 'group-a', expenseId: local.expense.id, memberId: 'member-b', displayName: 'B', amountPaise: 250 }],
    } }));
    const conflict = (await repository.listConflicts('group-a', { limit: 20 })).items[0];
    const internals = repository as unknown as { getUnresolvedExpenseConflicts: (id: string) => Promise<Array<Record<string, unknown>>> };
    const original = internals.getUnresolvedExpenseConflicts.bind(repository);
    internals.getUnresolvedExpenseConflicts = async (expenseId) => {
      const rows = await original(expenseId);
      await rawPut((repository as unknown as { databaseName: string }).databaseName, 'repository_conflicts', [{
        ...rows[0], id: 'late-conflict-branch', operationIds: ['remote-late'], createdAt: 200,
      }]);
      return rows;
    };
    await assert.rejects(repository.resolveConflict(conflict.id, {
      choice: 'keep_local', expectedRevision: local.expense.revision, actor: { ...actor, createdAt: 102 },
    }));
    const rows = (await repository.listConflicts('group-a', { limit: 20 })).items.filter((item) => item.entityId === local.expense.id);
    assert.ok(rows.every((item) => !item.resolvedAt));
    assert.equal((await repository.getExpenseDetails(local.expense.id))?.expense.title, local.expense.title);
  });

  it('rejects malformed remote expense relationships, members, totals and child ID collisions atomically', async () => {
    const repository = createRepository(); await repository.initialize(); await seedGroupAndMembers(repository);
    const local = await repository.createExpense(expenseWrite('remote-validation', 100), actor);
    const valid = (op: string) => ({
      kind: 'expense' as const, operationId: op,
      value: {
        expense: { ...local.expense, title: op, revision: 2, payloadHash: op, causalHeadOperationIds: [op], syncStatus: 'synced' as const },
        payers: [{ id: `p-${op}`, groupId: 'group-a', expenseId: local.expense.id, memberId: 'member-b', displayName: 'B', amountPaise: 100 }],
        splits: [{ id: `s-${op}`, groupId: 'group-a', expenseId: local.expense.id, memberId: 'member-b', displayName: 'B', amountPaise: 100 }],
      },
    });
    const badCases = [
      { ...valid('wrong-expense'), value: { ...valid('wrong-expense').value, payers: [{ ...valid('wrong-expense').value.payers[0], expenseId: 'other-expense' }] } },
      { ...valid('wrong-group'), value: { ...valid('wrong-group').value, splits: [{ ...valid('wrong-group').value.splits[0], groupId: 'other-group' }] } },
      { ...valid('unknown-member'), value: { ...valid('unknown-member').value, payers: [{ ...valid('unknown-member').value.payers[0], memberId: 'missing-member' }] } },
      { ...valid('bad-total'), value: { ...valid('bad-total').value, splits: [{ ...valid('bad-total').value.splits[0], amountPaise: 99 }] } },
    ];
    for (const record of badCases) await assert.rejects(repository.applyRemoteRecord(record));
    await repository.createExpense({ ...expenseWrite('other-expense', 100), payers: [{ id: 'colliding-payer', memberId: 'member-a', displayName: 'A', amountPaise: 100 }] }, actor);
    const collision = valid('child-collision');
    collision.value.payers[0] = { ...collision.value.payers[0], id: 'colliding-payer' };
    await assert.rejects(repository.applyRemoteRecord(collision));
    const current = await repository.getExpenseDetails(local.expense.id);
    assert.equal(current?.expense.title, local.expense.title);
    assert.equal(current?.payers[0].id, local.payers[0].id);
    assert.equal((await repository.listConflicts('group-a', { limit: 50 })).items.filter((item) => item.entityId === local.expense.id).length, 0);
  });

  it('requires local group and member parent operations to be acknowledged before claiming child operations', async () => {
    const repository = createRepository(); await repository.initialize(); await seedGroupAndMembers(repository);
    const expense = await repository.createExpense(expenseWrite('dependency-expense', 80), actor);
    const dbName = (repository as unknown as { databaseName: string }).databaseName;
    const claimTime = Date.now();
    let batch = await repository.claimOutboxOperations({ owner: 'dep-worker', now: claimTime, leaseMs: 100_000, limit: 50 });
    const groupOp = batch.claimed.find((item) => item.operationKind === 'group.create')!;
    assert.ok(groupOp);
    assert.ok(batch.blocked.some((item) => item.operation.entityKind === 'member' && item.reason === 'waiting'));
    await repository.acknowledgeOutboxOperation({ operationId: groupOp.id, acknowledgementId: 'group-ack', leaseOwner: 'dep-worker', leaseToken: groupOp.leaseToken! });
    batch = await repository.claimOutboxOperations({ owner: 'dep-worker-2', now: Date.now(), leaseMs: 100_000, limit: 50 });
    const members = batch.claimed.filter((item) => item.entityKind === 'member');
    assert.equal(members.length, 2);
    assert.ok(batch.blocked.some((item) => item.operation.entityId === expense.expense.id && item.reason === 'waiting'));
    for (const member of members) await repository.acknowledgeOutboxOperation({ operationId: member.id, acknowledgementId: `ack-${member.id}`, leaseOwner: 'dep-worker-2', leaseToken: member.leaseToken! });
    batch = await repository.claimOutboxOperations({ owner: 'dep-worker-3', now: Date.now(), leaseMs: 100_000, limit: 50 });
    assert.ok(batch.claimed.some((item) => item.entityId === expense.expense.id));
    assert.equal(dbName.length > 0, true);
  });

  it('aborts entity, activity and outbox writes when an IndexedDB request errors', async () => {
    const repository = createRepository(); await repository.initialize();
    const created = await repository.createGroup(groupInput('request-error'), actor);
    const existingOperationId = created.causalHeadOperationIds[0];
    const originalPut = IDBObjectStore.prototype.put;
    let injected = false;
    IDBObjectStore.prototype.put = function(value: unknown, key?: IDBValidKey) {
      if (!injected && this.name === 'outbox_operations' && (value as { operationKind?: string })?.operationKind === 'group.update') {
        injected = true;
        return this.add({ ...(value as Record<string, unknown>), id: existingOperationId }) as IDBRequest<IDBValidKey>;
      }
      return originalPut.call(this, value, key);
    };
    try {
      await assert.rejects(repository.updateGroup(created.id, { name: 'must roll back' }, { ...actor, createdAt: 2 }));
    } finally {
      IDBObjectStore.prototype.put = originalPut;
    }
    assert.equal(injected, true);
    assert.equal((await repository.getGroup(created.id))?.name, 'Trip');
    assert.equal((await repository.listPendingOutbox({ limit: 20 })).items.length, 1);
    assert.equal((await repository.listActivity(created.id, { limit: 20 })).items.length, 1);
  });

  it('reports missing dependencies and dependency cycles instead of silently claiming them', async () => {
    const repository = createRepository(); await repository.initialize();
    await repository.createGroup(groupInput('raw-group'), actor);
    const base = (id: string, dependencyOperationIds: string[]): OutboxOperation => ({
      id, groupId: 'raw-group', entityKind: 'group', entityId: 'raw-group', operationKind: 'group.update',
      parentOperationIds: [], dependencyOperationIds, baseRevision: 1, resultRevision: 2, localIdentityId: 'local-a',
      deviceId: 'device-a', createdAt: 1, payloadHash: 'hash', payload: {}, status: 'pending', attemptCount: 0,
    });
    const dbName = (repository as unknown as { databaseName: string }).databaseName;
    await rawPut(dbName, 'outbox_operations', [base('cycle-a', ['cycle-b']), base('cycle-b', ['cycle-a']), base('missing-a', ['absent-parent'])]);
    const result = await repository.claimOutboxOperations({ owner: 'cycle-worker', now: 10, leaseMs: 100, limit: 20 });
    assert.ok(result.blocked.some((item) => item.operation.id === 'cycle-a' && item.reason === 'dependency_cycle'));
    assert.ok(result.blocked.some((item) => item.operation.id === 'missing-a' && item.reason === 'missing_dependency'));
  });

  it('prevents simultaneous workers from claiming the same operation', async () => {
    const repository = createRepository(); await repository.initialize();
    await repository.createGroup(groupInput('lease-race-a'), actor);
    await repository.createGroup(groupInput('lease-race-b'), { ...actor, createdAt: 2 });
    const [left, right] = await Promise.all([
      repository.claimOutboxOperations({ owner: 'left', now: 10, leaseMs: 100, limit: 10 }),
      repository.claimOutboxOperations({ owner: 'right', now: 10, leaseMs: 100, limit: 10 }),
    ]);
    const all = [...left.claimed, ...right.claimed];
    assert.equal(new Set(all.map((item) => item.id)).size, all.length);
    assert.equal(all.length, 2);
  });

  it('rejects stale lease acknowledgements and never marks a newer entity revision synced', async () => {
    const repository = createRepository(); await repository.initialize();
    const created = await repository.createGroup(groupInput('late-ack'), actor);
    const claim = await repository.claimOutboxOperations({ owner: 'worker', now: Date.now(), leaseMs: 100_000, limit: 10 });
    const original = claim.claimed.find((item) => item.id === created.causalHeadOperationIds[0])!;
    await assert.rejects(repository.acknowledgeOutboxOperation({ operationId: original.id, acknowledgementId: 'bad-owner', leaseOwner: 'other', leaseToken: original.leaseToken! }));
    await repository.updateGroup(created.id, { name: 'newer local edit' }, { ...actor, createdAt: 2 });
    await repository.acknowledgeOutboxOperation({ operationId: original.id, acknowledgementId: 'old-revision-ack', leaseOwner: 'worker', leaseToken: original.leaseToken! });
    const after = await repository.getGroup(created.id);
    assert.equal(after?.name, 'newer local edit');
    assert.equal(after?.syncStatus, 'pending');
    assert.equal(after?.lastSyncedRevision, undefined);
  });

  it('deduplicates concurrent idempotency calls and preserves the mapping after reopen', async () => {
    const repository = createRepository(); await repository.initialize();
    const keyActor = { ...actor, idempotencyKey: 'same-logical-group' };
    const input = groupInput('idempotency-race');
    const [one, two] = await Promise.all([repository.createGroup(input, keyActor), repository.createGroup(input, keyActor)]);
    assert.equal(one.causalHeadOperationIds[0], two.causalHeadOperationIds[0]);
    assert.equal((await repository.listPendingOutbox({ limit: 20 })).items.length, 1);
    const dbName = (repository as unknown as { databaseName: string }).databaseName;
    repository.close();
    const reopened = new IndexedDbGroupExpenseRepository({ databaseName: dbName }); openRepositories.push(reopened);
    await reopened.initialize();
    const three = await reopened.createGroup(input, keyActor);
    assert.equal(three.causalHeadOperationIds[0], one.causalHeadOperationIds[0]);
    assert.equal((await reopened.listActivity(input.id, { limit: 20 })).items.length, 1);
  });

  it('reports blocked schema upgrades and permits a retry after closing the blocking connection', async () => {
    const name = `test-finsync-blocked-${crypto.randomUUID()}`; testDatabaseNames.push(name);
    const old = new IndexedDbGroupExpenseRepository({ databaseName: name, schemaVersion: 1 }); openRepositories.push(old);
    await old.initialize();
    const held = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const blocked = new IndexedDbGroupExpenseRepository({ databaseName: name, schemaVersion: 3 });
    await assert.rejects(blocked.initialize(), (error: unknown) => error instanceof RepositoryStorageError && error.code === 'unavailable');
    held.close(); old.close();
    const retry = new IndexedDbGroupExpenseRepository({ databaseName: name, schemaVersion: 3 }); openRepositories.push(retry);
    await retry.initialize();
    assert.equal(await retry.getGroup('group-a'), undefined);
  });

  it('rejects local payer/split ID collisions and invalid totals without deleting other expenses children', async () => {
    const repository = createRepository(); await repository.initialize(); await seedGroupAndMembers(repository);
    const first = await repository.createExpense({
      ...expenseWrite('child-owner-a', 100),
      payers: [{ id: 'payer-shared', memberId: 'member-a', displayName: 'A', amountPaise: 100 }],
      splits: [{ id: 'split-shared', memberId: 'member-a', displayName: 'A', amountPaise: 100 }],
    }, actor);
    const second = await repository.createExpense({
      ...expenseWrite('child-owner-b', 100),
      payers: [{ id: 'split-shared', memberId: 'member-a', displayName: 'A', amountPaise: 100 }],
      splits: [{ id: 'split-owner-b', memberId: 'member-a', displayName: 'A', amountPaise: 100 }],
    }, actor);
    const outboxCount = (await repository.listPendingOutbox({ limit: 100 })).items.length;
    await assert.rejects(repository.updateExpense(first.expense.id, {}, [
      { id: 'split-shared', memberId: 'member-a', displayName: 'A', amountPaise: 100 },
    ], [{ id: 'new-split', memberId: 'member-a', displayName: 'A', amountPaise: 100 }], actor));
    await assert.rejects(repository.updateExpense(first.expense.id, {}, [
      { id: 'new-payer', memberId: 'member-a', displayName: 'A', amountPaise: 100 },
    ], [{ id: 'split-owner-b', memberId: 'member-a', displayName: 'A', amountPaise: 100 }], actor));
    await assert.rejects(repository.updateExpense(first.expense.id, {}, [
      { memberId: 'member-a', displayName: 'A', amountPaise: 99 },
    ], [{ memberId: 'member-a', displayName: 'A', amountPaise: 100 }], actor));
    await assert.rejects(repository.updateExpense(first.expense.id, {}, [
      { memberId: 'member-a', displayName: 'A', amountPaise: 100 },
    ], [{ memberId: 'member-a', displayName: 'A', amountPaise: Number.MAX_SAFE_INTEGER + 1 }], actor));
    await repository.updateExpense(first.expense.id, {}, [
      { id: 'new-payer', memberId: 'member-a', displayName: 'A', amountPaise: 100 },
    ], [{ id: 'new-split', memberId: 'member-a', displayName: 'A', amountPaise: 100 }], actor);
    assert.equal((await repository.getExpenseDetails(second.expense.id))?.payers[0].id, 'split-shared');
    assert.equal((await repository.getExpenseDetails(second.expense.id))?.splits[0].id, 'split-owner-b');
    assert.equal((await repository.getExpenseDetails(first.expense.id))?.payers[0].id, 'new-payer');
    assert.equal((await repository.listPendingOutbox({ limit: 100 })).items.length, outboxCount + 1);
  });

  it('preserves divergent conflict payloads sharing an operation ID and resolves all branches together', async () => {
    const repository = createRepository(); await repository.initialize(); await seedGroupAndMembers(repository);
    const local = await repository.createExpense(expenseWrite('collision-conflicts', 500), actor);
    const remote = (title: string, payerMemberId = 'member-a', splitMemberId = 'member-a') => ({
      kind: 'expense' as const, operationId: 'reused-remote-operation',
      value: {
        expense: { ...local.expense, title, payloadHash: 'claimed-same-hash', causalHeadOperationIds: ['reused-remote-operation'], syncStatus: 'synced' as const },
        payers: [{ ...local.payers[0], id: 'remote-payer', memberId: payerMemberId }],
        splits: [{ ...local.splits[0], id: 'remote-split', memberId: splitMemberId }],
      },
    });
    await assert.rejects(repository.applyRemoteRecord(remote('remote-one')));
    await assert.rejects(repository.applyRemoteRecord(remote('remote-one')));
    await assert.rejects(repository.applyRemoteRecord(remote('remote-two')));
    await assert.rejects(repository.applyRemoteRecord(remote('remote-one', 'member-b')));
    await assert.rejects(repository.applyRemoteRecord(remote('remote-one', 'member-a', 'member-b')));
    const conflicts = (await repository.listConflicts('group-a', { limit: 50 })).items.filter((item) => item.entityId === local.expense.id && !item.resolvedAt);
    assert.equal(conflicts.length, 4);
    assert.ok(new Set(conflicts.map((item) => item.id)).size === 4);
    assert.ok(conflicts.some((item) => (item.remoteValue as { payers: ExpensePayer[] }).payers[0].memberId === 'member-b'));
    assert.ok(conflicts.some((item) => (item.remoteValue as { splits: ExpenseSplit[] }).splits[0].memberId === 'member-b'));
    const result = await repository.resolveConflict(conflicts[0].id, {
      choice: 'keep_local', expectedRevision: local.expense.revision, actor: { ...actor, createdAt: 60 },
    });
    const all = (await repository.listConflicts('group-a', { limit: 50 })).items.filter((item) => item.entityId === local.expense.id);
    assert.ok(all.every((item) => item.resolvedAt && item.resolutionOperationId === result.resolutionOperationId));
  });

  it('aborts remote conflict preservation transaction when conflict storage fails', async () => {
    let fail = false;
    const repository = createRepository({ faultInjector: (stage) => { if (fail && stage === 'during_conflict_write') throw new Error('injected'); } });
    await repository.initialize(); await seedGroupAndMembers(repository);
    const local = await repository.createExpense(expenseWrite('conflict-abort', 90), actor);
    fail = true;
    await assert.rejects(repository.applyRemoteRecord({
      kind: 'expense', operationId: 'remote-failure',
      value: {
        expense: { ...local.expense, title: 'remote', payloadHash: 'not-a-valid-v2-hash', causalHeadOperationIds: ['remote-failure'] },
        payers: local.payers, splits: local.splits,
      },
    }));
    fail = false;
    assert.equal((await repository.listConflicts('group-a', { limit: 20 })).items.length, 0);
    assert.equal((await repository.getExpenseDetails(local.expense.id))?.expense.title, local.expense.title);
  });

  it('rejects expired and stale lease tokens for acknowledgement and both failure paths', async () => {
    const repository = createRepository(); await repository.initialize();
    const created = await repository.createGroup(groupInput('fencing'), actor);
    const operationId = created.causalHeadOperationIds[0];
    const claimTime = Date.now();
    const stale = (await repository.claimOutboxOperations({ owner: 'worker-a', now: claimTime, leaseMs: 10, limit: 1 })).claimed[0];
    await new Promise((resolve) => setTimeout(resolve, 15));
    await assert.rejects(repository.acknowledgeOutboxOperation({ operationId, acknowledgementId: 'expired', leaseOwner: 'worker-a', leaseToken: stale.leaseToken! }));
    await assert.rejects(repository.recordOutboxRetryableFailure({ operationId, leaseOwner: 'worker-a', leaseToken: stale.leaseToken!, error: 'expired' }));
    await assert.rejects(repository.recordOutboxPermanentRejection({ operationId, leaseOwner: 'worker-a', leaseToken: stale.leaseToken!, code: 'expired', message: 'expired' }));
    const current = (await repository.claimOutboxOperations({ owner: 'worker-b', now: Date.now(), leaseMs: 1000, limit: 1 })).claimed[0];
    await assert.rejects(repository.recordOutboxRetryableFailure({ operationId, leaseOwner: 'worker-a', leaseToken: stale.leaseToken!, error: 'stale' }));
    await assert.rejects(repository.recordOutboxPermanentRejection({ operationId, leaseOwner: 'worker-a', leaseToken: stale.leaseToken!, code: 'stale', message: 'stale' }));
    await assert.rejects(repository.acknowledgeOutboxOperation({ operationId, acknowledgementId: 'stale', leaseOwner: 'worker-a', leaseToken: stale.leaseToken! }));
    assert.equal((await repository.acknowledgeOutboxOperation({ operationId, acknowledgementId: 'valid', leaseOwner: 'worker-b', leaseToken: current.leaseToken! })).status, 'acknowledged');
  });

  it('separates actor idempotency namespaces across shared devices and survives reopen', async () => {
    const repository = createRepository(); await repository.initialize();
    const actorA = { ...actor, idempotencyKey: 'shared-device-key' };
    const actorB = { ...actor, actorMemberId: 'member-b', idempotencyKey: 'shared-device-key' };
    const [a, b] = await Promise.all([
      repository.createGroup(groupInput('actor-a-group'), actorA),
      repository.createGroup(groupInput('actor-b-group'), actorB),
    ]);
    assert.notEqual(a.causalHeadOperationIds[0], b.causalHeadOperationIds[0]);
    await assert.rejects(repository.createGroup(groupInput('unattributed-idempotency'), {
      localIdentityId: actor.localIdentityId, deviceId: actor.deviceId, idempotencyKey: 'unsafe-unattributed-key',
    }));
    assert.equal(await repository.getGroup('unattributed-idempotency'), undefined);
    const dbName = (repository as unknown as { databaseName: string }).databaseName;
    repository.close();
    const reopened = new IndexedDbGroupExpenseRepository({ databaseName: dbName }); openRepositories.push(reopened);
    await reopened.initialize();
    assert.equal((await reopened.createGroup(groupInput('actor-a-group'), actorA)).causalHeadOperationIds[0], a.causalHeadOperationIds[0]);
  });

  it('verifies complete version-2 expense hashes before same-version reconciliation and preserves legacy hashes', async () => {
    const repository = createRepository(); await repository.initialize(); await seedGroupAndMembers(repository);
    const details = await repository.createExpense(expenseWrite('integrity-v2', 300), actor);
    const reordered: Expense = Object.fromEntries(Object.entries(details.expense).reverse()) as unknown as Expense;
    await repository.applyRemoteRecord({ kind: 'expense', operationId: details.expense.causalHeadOperationIds[0], value: {
      expense: reordered, payers: [...details.payers].reverse(), splits: [...details.splits].reverse(),
    } });
    assert.equal((await repository.listConflicts('group-a', { limit: 20 })).items.length, 0);

    const variants = [
      { expense: details.expense, payers: [{ ...details.payers[0], displayName: 'tampered payer' }], splits: details.splits },
      { expense: details.expense, payers: details.payers, splits: [{ ...details.splits[0], displayName: 'tampered split' }] },
      { expense: { ...details.expense, title: 'tampered parent' }, payers: details.payers, splits: details.splits },
      { expense: { ...details.expense, payloadHash: 'invalid-claimed-hash' }, payers: details.payers, splits: details.splits },
    ];
    for (const value of variants) await assert.rejects(repository.applyRemoteRecord({
      kind: 'expense', operationId: details.expense.causalHeadOperationIds[0], value,
    }));
    assert.equal((await repository.listConflicts('group-a', { limit: 20 })).items.length, variants.length);
    assert.equal((await repository.getExpenseDetails(details.expense.id))?.expense.title, details.expense.title);

    const legacy = { ...details.expense, snapshotHashVersion: undefined };
    await rawPut((repository as unknown as { databaseName: string }).databaseName, 'expenses', [legacy]);
    await assert.rejects(repository.applyRemoteRecord({
      kind: 'expense', operationId: legacy.causalHeadOperationIds[0], value: {
        expense: legacy, payers: details.payers, splits: details.splits,
      },
    }));
    assert.equal((await repository.getExpenseDetails(details.expense.id))?.expense.payloadHash, legacy.payloadHash);
  });

  it('rejects unversioned and unsupported remote expenses while accepting verified v2 snapshots', async () => {
    const source = createRepository(); await source.initialize(); await seedGroupAndMembers(source);
    const canonical = await source.createExpense(expenseWrite('remote-v2', 200), actor);
    const targetRepo = createRepository(); await targetRepo.initialize(); await seedGroupAndMembers(targetRepo);
    const record = { kind: 'expense' as const, operationId: canonical.expense.causalHeadOperationIds[0], value: canonical };
    await assert.rejects(targetRepo.applyRemoteRecord({ ...record, value: { ...canonical, expense: { ...canonical.expense, snapshotHashVersion: undefined } } }));
    await assert.rejects(targetRepo.applyRemoteRecord({ ...record, value: { ...canonical, expense: { ...canonical.expense, snapshotHashVersion: 9 as 2 } } }));
    assert.equal(await targetRepo.getExpenseDetails('remote-v2'), undefined);
    await targetRepo.quarantineLegacyRecord({ importAttemptId: 'legacy-before-v2', originalEntityId: 'remote-v2', originalGroupId: 'group-a', sourceStore: 'legacy_expenses', sourceRecordKey: 'old-v2-row', originalEntityPayload: { id: 'remote-v2', amount: 200 }, validationErrors: [{ code: 'legacy_unverified', message: 'Legacy record has no versioned snapshot hash.' }] });
    await targetRepo.applyRemoteRecord(record);
    assert.equal((await targetRepo.getExpenseDetails('remote-v2'))?.expense.title, canonical.expense.title);
    await assert.rejects(targetRepo.applyRemoteRecord({ ...record, value: { ...canonical, expense: { ...canonical.expense, snapshotHashVersion: undefined } } }));
    await assert.rejects(targetRepo.applyRemoteRecord({ ...record, value: { ...canonical, expense: { ...canonical.expense, snapshotHashVersion: 7 as 2 } } }));
    assert.equal((await targetRepo.getExpenseDetails('remote-v2'))?.expense.title, canonical.expense.title);
  });

  it('uses one member-scoped idempotency mapping across offline and authenticated retries', async () => {
    const repository = createRepository(); await repository.initialize();
    const offline = { ...actor, idempotencyKey: 'offline-auth-retry' };
    const signedIn = { ...offline, authenticatedUploaderUid: 'google-uid-a', createdAt: 2 };
    const input = groupInput('offline-auth-group');
    const [first, retry] = await Promise.all([repository.createGroup(input, offline), repository.createGroup(input, signedIn)]);
    assert.deepEqual(first.causalHeadOperationIds, retry.causalHeadOperationIds);
    assert.equal((await repository.listPendingOutbox({ limit: 20 })).items.length, 1);
    assert.equal((await repository.listActivity(input.id, { limit: 20 })).items.length, 1);
    const dbName = (repository as unknown as { databaseName: string }).databaseName;
    repository.close();
    const reopened = new IndexedDbGroupExpenseRepository({ databaseName: dbName }); openRepositories.push(reopened);
    await reopened.initialize();
    const again = await reopened.createGroup(input, signedIn);
    assert.deepEqual(again.causalHeadOperationIds, first.causalHeadOperationIds);
  });

  it('recovers a pre-hardening authenticated member idempotency mapping', async () => {
    const repository = createRepository(); await repository.initialize();
    const signedIn = { ...actor, authenticatedUploaderUid: 'uid-before-hardening', idempotencyKey: 'old-member-key' };
    const input = groupInput('old-member-mapping');
    const original = await repository.createGroup(input, signedIn);
    const dbName = (repository as unknown as { databaseName: string }).databaseName;
    const db = await openTestDatabase(dbName);
    const tx = db.transaction('mutation_idempotency', 'readwrite');
    const store = tx.objectStore('mutation_idempotency');
    const currentKey = JSON.stringify([2, actor.localIdentityId, actor.deviceId, ['member', actor.actorMemberId], 'old-member-key']);
    const priorKey = JSON.stringify([2, actor.localIdentityId, actor.deviceId, ['member', actor.actorMemberId, 'uid-before-hardening'], 'old-member-key']);
    const get = store.get(currentKey);
    get.onsuccess = () => { const mapping = get.result; store.delete(currentKey); store.put({ ...mapping, key: priorKey }); };
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); }); db.close();
    const retried = await repository.createGroup(input, signedIn);
    assert.deepEqual(retried.causalHeadOperationIds, original.causalHeadOperationIds);
    assert.equal((await repository.listPendingOutbox({ limit: 20 })).items.length, 1);
  });

  it('rejects invalid lease inputs without changing any outbox lease', async () => {
    let currentNow = 1;
    const repository = createRepository({ clock: () => currentNow }); await repository.initialize();
    await repository.createGroup(groupInput('invalid-lease'), actor);
    const invalidInputs = [
      { owner: 'bad-worker', leaseMs: 0, limit: 1 },
      { owner: 'bad-worker', leaseMs: -1, limit: 1 },
      { owner: 'bad-worker', leaseMs: Number.NaN, limit: 1 },
      { owner: 'bad-worker', leaseMs: Number.POSITIVE_INFINITY, limit: 1 },
      { owner: 'bad-worker', leaseMs: 1, limit: 0 },
      { owner: 'bad-worker', leaseMs: 1, limit: 1.5 },
      { owner: '   ', leaseMs: 1, limit: 1 },
    ];
    for (const input of invalidInputs) await assert.rejects(repository.claimOutboxOperations(input));
    for (const badNow of [Number.NaN, Number.POSITIVE_INFINITY]) {
      currentNow = badNow;
      await assert.rejects(repository.claimOutboxOperations({ owner: 'bad-worker', leaseMs: 1, limit: 1 }));
    }
    currentNow = Number.MAX_VALUE;
    await assert.rejects(repository.claimOutboxOperations({ owner: 'bad-worker', leaseMs: Number.MAX_VALUE, limit: 1 }));
    currentNow = 1;
    const stored = (await repository.listPendingOutbox({ limit: 10 })).items[0];
    assert.equal(stored.status, 'pending');
    assert.equal(stored.leaseToken, undefined);
    const valid = await repository.claimOutboxOperations({ owner: 'good-worker', leaseMs: 1, limit: 1 });
    assert.equal(valid.claimed.length, 1);
    assert.equal(valid.claimed[0].leaseExpiresAt, 2);
  });

  it('aborts local and remote expense replacement when existing child ownership is malformed', async () => {
    const repository = createRepository(); await repository.initialize(); await seedGroupAndMembers(repository);
    const expense = await repository.createExpense(expenseWrite('malformed-existing-child', 100), actor);
    const dbName = (repository as unknown as { databaseName: string }).databaseName;
    const existingPayer = { ...expense.payers[0], groupId: 'wrong-group' };
    await rawPut(dbName, 'expense_payers', [existingPayer]);
    await assert.rejects(repository.updateExpense(expense.expense.id, { title: 'must not replace' }, expense.payers, expense.splits, actor));
    await assert.rejects(repository.applyRemoteRecord({ kind: 'expense', operationId: expense.expense.causalHeadOperationIds[0], value: expense }));
    const after = await repository.getExpenseDetails(expense.expense.id);
    assert.equal(after?.expense.title, expense.expense.title);
    assert.equal(after?.payers[0].groupId, 'wrong-group');
    assert.equal(after?.splits[0].expenseId, expense.expense.id);
  });

  it('quarantines exact duplicate-ID legacy sources independently and keeps originals after repair', async () => {
    const repository = createRepository(); await repository.initialize(); await seedGroupAndMembers(repository);
    const canonical = await repository.createExpense(expenseWrite('duplicate-legacy-id', 300), actor);
    const rawEntity = { id: 'duplicate-legacy-id', groupId: 'group-a', amountPaise: 301, legacyNote: 'unchanged' };
    const sourceChildren = [{ id: 'same-payer-id', expenseId: 'duplicate-legacy-id', groupId: 'wrong-group', amountPaise: 301 }];
    const input = {
      importAttemptId: 'attempt-a', originalEntityId: 'duplicate-legacy-id', originalGroupId: 'group-a',
      sourceStore: 'legacy_expenses', sourceRecordKey: 'legacy-row-7', originalEntityPayload: rawEntity,
      originalPayers: sourceChildren, originalSplits: [], validationErrors: [{ code: 'payer_total_mismatch', message: 'payer total differs' }],
    };
    const first = await repository.quarantineLegacyRecord(input);
    const second = await repository.quarantineLegacyRecord({ ...input, sourceRecordKey: 'legacy-row-8' });
    assert.notEqual(first.id, second.id);
    const page = await repository.listQuarantinedRecordsByAttempt('attempt-a', { limit: 10 });
    assert.equal(page.items.length, 2);
    assert.deepEqual(page.items[0].originalEntityPayload, rawEntity);
    assert.deepEqual(page.items[0].originalPayers, sourceChildren);
    assert.ok(page.items.every((item) => item.sourcePayloadHash));
    await repository.markQuarantineReviewed(first.id);
    const repaired = await repository.markQuarantineRepaired(first.id, canonical);
    assert.equal(repaired.repairStatus, 'repaired');
    assert.deepEqual(repaired.originalEntityPayload, rawEntity);
    assert.deepEqual((await repository.getQuarantinedRecord(first.id))?.originalPayers, sourceChildren);
    await assert.rejects(repository.quarantineLegacyRecord({ ...input, id: first.id }));
    assert.equal((await repository.listQuarantinedRecordsByEntity('duplicate-legacy-id', { limit: 10 })).items.length, 2);
  });

  it('migrates an existing v3 repository additively to v4 quarantine storage', async () => {
    const name = `test-finsync-v3-v4-${crypto.randomUUID()}`; testDatabaseNames.push(name);
    const v3 = new IndexedDbGroupExpenseRepository({ databaseName: name, schemaVersion: 3 }); openRepositories.push(v3);
    await v3.initialize();
    const created = await v3.createGroup(groupInput('v3-preserved'), actor);
    await seedGroupAndMembers(v3);
    const expense = await v3.createExpense(expenseWrite('v3-expense-preserved', 123), actor);
    v3.close();
    const v4 = new IndexedDbGroupExpenseRepository({ databaseName: name }); openRepositories.push(v4);
    await v4.initialize();
    assert.equal((await v4.getGroup(created.id))?.name, 'Trip');
    assert.ok((await v4.listPendingOutbox({ limit: 20 })).items.some((operation) => operation.id === created.causalHeadOperationIds[0]));
    const migratedExpense = await v4.getExpenseDetails(expense.expense.id);
    assert.deepEqual(migratedExpense?.payers.map((row) => row.id), expense.payers.map((row) => row.id));
    assert.deepEqual(migratedExpense?.splits.map((row) => row.id), expense.splits.map((row) => row.id));
    const db = await openTestDatabase(name);
    assert.equal(db.version, 8);
    assert.ok(db.objectStoreNames.contains('group_financial_sync_checkpoints'));
    assert.ok(db.objectStoreNames.contains('legacy_quarantine'));
    assert.ok(db.objectStoreNames.contains('group_tombstones'));
    assert.ok(db.objectStoreNames.contains('deletion_journal'));
    assert.ok(db.objectStoreNames.contains('cloud_delete_queue'));
    db.close();
  });

  it('ignores a known ancestor during a pending resolution but preserves a new incomparable branch', async () => {
    const localRepository = createRepository(); await localRepository.initialize(); await seedGroupAndMembers(localRepository);
    const local = await localRepository.createExpense(expenseWrite('ancestor-pending-resolution', 400, 'local'), actor);
    const remoteRepository = createRepository(); await remoteRepository.initialize(); await seedGroupAndMembers(remoteRepository);
    const remote = await remoteRepository.createExpense(expenseWrite('ancestor-pending-resolution', 400, 'remote'), actor);
    await assert.rejects(localRepository.applyRemoteRecord({ kind: 'expense', operationId: remote.expense.causalHeadOperationIds[0], value: remote }));
    const conflict = (await localRepository.listConflicts('group-a', { limit: 10 })).items.find((item) => item.entityId === local.expense.id)!;
    const resolved = await localRepository.resolveConflict(conflict.id, { choice: 'keep_local', expectedRevision: local.expense.revision, actor: { ...actor, createdAt: 3 } });
    await localRepository.applyRemoteRecord({ kind: 'expense', operationId: local.expense.causalHeadOperationIds[0], value: local });
    assert.equal((await localRepository.listConflicts('group-a', { limit: 20 })).items.filter((item) => item.entityId === local.expense.id && !item.resolvedAt).length, 0);
    assert.equal((await localRepository.getExpenseDetails(local.expense.id))?.expense.causalHeadOperationIds[0], resolved.resolutionOperationId);
    const freshRepository = createRepository(); await freshRepository.initialize(); await seedGroupAndMembers(freshRepository);
    const fresh = await freshRepository.createExpense(expenseWrite('ancestor-pending-resolution', 400, 'new independent branch'), actor);
    await assert.rejects(localRepository.applyRemoteRecord({ kind: 'expense', operationId: fresh.expense.causalHeadOperationIds[0], value: fresh }));
    assert.equal((await localRepository.listConflicts('group-a', { limit: 20 })).items.filter((item) => item.entityId === local.expense.id && !item.resolvedAt).length, 1);
  });

  it('preserves former members for remote history but rejects them for new local expenses', async () => {
    const authActor: ActorContext = { ...actor, authenticatedUploaderUid: 'alice' };
    const repository = createRepository(); await repository.initialize();
    await repository.createGroup(groupInput(), authActor);
    await repository.createMember({
      id: 'member-a', groupId: 'group-a', displayName: 'A', role: 'admin', status: 'active', accountUid: 'alice',
      createdAt: 1_700_000_000_001, updatedAt: 1_700_000_000_001,
    }, authActor);
    await repository.createMember({
      id: 'member-b', groupId: 'group-a', displayName: 'B', role: 'member', status: 'active', accountUid: 'bob',
      createdAt: 1_700_000_000_001, updatedAt: 1_700_000_000_001,
    }, authActor);
    const pendingOps = (await repository.listPendingOutbox({ limit: 10 })).items;
    const memberAOp = pendingOps.find((op) => op.entityKind === 'member' && op.entityId === 'member-a')!;
    const orderedOps = [
      ...pendingOps.filter((op) => op.entityKind === 'group'),
      ...pendingOps.filter((op) => op.entityKind === 'member'),
    ];
    for (const op of orderedOps) {
      const claim = await repository.claimOutboxOperations({ owner: 'test', leaseMs: 10_000, limit: 1, operationId: op.id });
      await repository.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: `ack-${op.id}`, leaseOwner: 'test', leaseToken: claim.claimed[0].leaseToken! });
    }
    const historical = await repository.createExpense(expenseWrite('former-member-history', 90), authActor);
    await repository.updateMember('group-a', 'member-a', { status: 'left' }, authActor);
    const historicalRecord = {
      kind: 'expense' as const,
      operationId: historical.expense.causalHeadOperationIds[0],
      parentOperationIds: [],
      causalEnvelopeVersion: 1 as const,
      requireVerifiedCausality: true as const,
      historicalMemberReceipts: [{
        operationId: memberAOp.id, groupId: 'group-a', entityId: 'member-a', entityType: 'member' as const,
        operationType: 'member.create' as const, authenticatedUploaderUid: 'alice',
        payloadHash: memberAOp.payloadHash, appliedAt: 1_700_000_000_005,
      }],
      value: historical,
    };
    const causalEnvelopeHash = await hashRemoteCausalEnvelope(historicalRecord);
    await assert.rejects(repository.applyRemoteRecord({ kind: 'expense', operationId: historical.expense.causalHeadOperationIds[0], value: historical }));
    await repository.applyRemoteRecord({ ...historicalRecord, causalEnvelopeHash });
    await assert.rejects(repository.createExpense(expenseWrite('new-expense-after-leave', 50), authActor));
    assert.equal((await repository.getExpenseDetails(historical.expense.id))?.payers[0].memberId, 'member-a');
  });
});
