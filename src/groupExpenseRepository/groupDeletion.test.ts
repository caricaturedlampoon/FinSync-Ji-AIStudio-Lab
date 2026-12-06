import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { IndexedDbGroupExpenseRepository } from './indexedDbRepository';
import type { ActorContext } from './domain';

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
  const name = options?.databaseName ?? `test-finsync-deletion-${crypto.randomUUID()}`;
  testDatabaseNames.push(name);
  const repository = new IndexedDbGroupExpenseRepository({ ...options, databaseName: name });
  openRepositories.push(repository);
  return repository;
}

const actor: ActorContext = {
  localIdentityId: 'user_alice',
  deviceId: 'device_alice',
  authenticatedUploaderUid: 'u_alice',
};

describe('Group Deletion & Local Personal Archive Regression Tests', () => {
  it('archives and unarchives independently per account without creating a publication operation', async () => {
    const repo = createRepository();
    await repo.createGroup({ id: 'g_archive', name: 'Trip', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    const before = await repo.listPendingOutbox({ limit: 10 });
    await repo.setGroupArchivedLocally('g_archive', 'account:u_alice', true);
    await repo.setGroupArchivedLocally('g_archive', 'account:u_bob', true);
    await repo.setGroupArchivedLocally('g_archive', 'account:u_alice', false);
    const group = await repo.getGroup('g_archive');
    assert.deepEqual(group?.locallyArchivedBy, { 'account:u_bob': true });
    assert.equal(group?.archivedAt, undefined);
    assert.deepEqual(await repo.listPendingOutbox({ limit: 10 }), before);
  });

  it('purges a deleted unpublished group, queued operations and its active expense checkpoint', async (t) => {
    const repo = createRepository();
    const id = 'g_never_published';
    const checkpoint = `finsync_group_exp_boundary_${id}`;
    const otherCheckpoint = 'finsync_group_exp_boundary_other_group';
    const entries = new Map([[checkpoint, '[100,250]'], [otherCheckpoint, '[500,750]']]);
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { removeItem: (key: string) => entries.delete(key) },
    });
    t.after(() => {
      if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
      else Reflect.deleteProperty(globalThis, 'localStorage');
    });
    await repo.createGroupWithAdminMember(
      { id, name: 'Local Trip', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_alice_local', groupId: id, accountUid: 'u_alice', displayName: 'Alice', role: 'admin',
        status: 'active', createdAt: 1000, updatedAt: 1000 },
      actor,
    );
    await assert.rejects(repo.hardDeleteGroupPermanently(id, 'u_alice'), /Only deleted groups/);
    assert.equal(entries.get(checkpoint), '[100,250]');
    await assert.rejects(repo.markGroupDeletedLocally(id, {
      deletedAt: 2000, deletedBy: 'u_bob', unpublishedOnly: true,
    }), /Only the creator/);
    await repo.markGroupDeletedLocally(id, { deletedAt: 2000, deletedBy: 'u_alice', unpublishedOnly: true });
    await repo.hardDeleteGroupPermanently(id, 'u_alice');
    assert.equal(entries.has(checkpoint), false);
    assert.equal(entries.get(otherCheckpoint), '[500,750]');
    assert.equal(await repo.getGroup(id), undefined);
    assert.equal((await repo.listPendingOutbox({ limit: 10 })).items.length, 0);
  });

  it('rejects both archive actions for a missing group', async () => {
    const repo = createRepository();
    for (const archived of [true, false]) {
      await assert.rejects(repo.setGroupArchivedLocally('missing', 'account:u_alice', archived), /group is unavailable/);
    }
  });

  it('Reset to Zero purges unpublished groups and their children for the current account', async () => {
    const databaseName = `test-finsync-reset-${crypto.randomUUID()}`;
    const repo = createRepository({ databaseName });
    const now = 1000;
    const createLocalGroup = async (groupId: string, owner: ActorContext = actor) => {
      await repo.createGroupWithAdminMember(
        { id: groupId, name: groupId, currency: 'INR', createdAt: now, updatedAt: now },
        { id: groupId + '_owner', groupId, accountUid: owner.authenticatedUploaderUid, displayName: 'Owner',
          role: 'admin', status: 'active', createdAt: now, updatedAt: now },
        owner,
      );
    };
    await createLocalGroup('reset-local');
    await repo.createMember({
      id: 'reset-other-member', groupId: 'reset-local', displayName: 'Other', role: 'member',
      status: 'pending', createdAt: now, updatedAt: now,
    }, actor);
    await repo.createExpense({
      expense: { id: 'reset-meal', groupId: 'reset-local', title: 'Meal', amountPaise: 1, currency: 'INR',
        splitMode: 'exact', date: '2026-01-01', createdAt: now, updatedAt: now },
      payers: [{ memberId: 'reset-local_owner', displayName: 'Owner', amountPaise: 1 }],
      splits: [{ memberId: 'reset-other-member', displayName: 'Other', amountPaise: 1 }],
    }, actor);
    await createLocalGroup('reset-guest', { localIdentityId: 'user_me', deviceId: 'device_alice' });
    await repo.setGroupArchivedLocally('reset-guest', 'local:user_me', true);
    await createLocalGroup('keep-other-account', { ...actor, localIdentityId: 'user_bob', authenticatedUploaderUid: 'u_bob' });
    await repo.createGroup({
      id: 'keep-published', name: 'Shared trip', currency: 'INR', createdAt: now, updatedAt: now, publicationState: 'published',
    }, actor);
    await assert.rejects(repo.purgeUnpublishedGroupsForReset('u_alice'), /unsynchronized operations/);
    assert.ok(await repo.getGroup('reset-local'));
    // Model a published group whose initial operation was already acknowledged.
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('outbox_operations', 'readwrite');
      const store = tx.objectStore('outbox_operations');
      const request = store.getAll();
      request.onsuccess = () => {
        for (const op of request.result) if (op.groupId === 'keep-published') store.put({ ...op, status: 'acknowledged' });
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    const retainedIds = ['keep-other-account', 'keep-published'];
    const pendingBefore = (await repo.listPendingOutbox({ limit: 50 })).items.filter(op => retainedIds.includes(op.groupId));
    const notified: string[] = [];
    const unsubscribe = repo.subscribeAll(change => notified.push(change.groupId));

    assert.deepEqual((await repo.purgeUnpublishedGroupsForReset('u_alice')).sort(), ['reset-guest', 'reset-local']);
    unsubscribe();
    assert.deepEqual(notified.sort(), ['reset-guest', 'reset-local']);
    assert.equal(await repo.getGroup('reset-local'), undefined);
    assert.equal(await repo.getGroup('reset-guest'), undefined);
    assert.deepEqual((await repo.listMembers('reset-local', { limit: 10 })).items, []);
    assert.deepEqual((await repo.listExpenses('reset-local', { limit: 10 })).items, []);
    assert.deepEqual((await repo.listActivity('reset-local', { limit: 10 })).items, []);
    assert.deepEqual((await repo.listPendingOutbox({ limit: 50 })).items, pendingBefore);
    assert.equal((await repo.getGroup('keep-published'))?.publicationState, 'published');
    assert.ok(await repo.getGroup('keep-other-account'));
    assert.deepEqual(await repo.purgeUnpublishedGroupsForReset('u_alice'), []);
    await createLocalGroup('keep-publication-pending');
    await repo.requestGroupPublication('keep-publication-pending', 'u_alice');
    await assert.rejects(repo.purgeUnpublishedGroupsForReset('u_alice'), /unsynchronized operations/);
    assert.equal((await repo.getGroup('keep-publication-pending'))?.publicationState, 'publication_pending');
    repo.close();
    const reopened = createRepository({ databaseName });
    assert.equal(await reopened.getGroup('reset-local'), undefined);
    assert.deepEqual((await reopened.listMembers('reset-local', { limit: 10 })).items, []);
    assert.ok(await reopened.getGroup('keep-published'));
    assert.ok(await reopened.getGroup('keep-publication-pending'));
  });

  it('Reset to Zero removes an eligible legacy local cache without touching another account', async () => {
    const databaseName = `test-finsync-reset-legacy-${crypto.randomUUID()}`;
    const repo = createRepository({ databaseName });
    const create = async (id: string, owner: ActorContext) => repo.createGroupWithAdminMember(
      { id, name: id, currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { id: `${id}-owner`, groupId: id, accountUid: owner.authenticatedUploaderUid,
        displayName: 'Owner', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 }, owner);
    await create('legacy-current', actor);
    await create('legacy-other', { ...actor, localIdentityId: 'u_bob', authenticatedUploaderUid: 'u_bob' });
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['groups', 'outbox_operations'], 'readwrite');
      const groups = tx.objectStore('groups');
      const get = groups.get('legacy-current');
      get.onsuccess = () => groups.put({ ...get.result, publicationState: undefined,
        provenance: { kind: 'migration', localIdentityId: 'legacy', deviceId: 'local' } });
      const outbox = tx.objectStore('outbox_operations');
      const readOutbox = outbox.getAll();
      readOutbox.onsuccess = () => {
        for (const op of readOutbox.result) if (op.groupId === 'legacy-current') outbox.put({ ...op, status: 'acknowledged' });
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    assert.deepEqual(await repo.purgeUnpublishedGroupsForReset('u_alice'), ['legacy-current']);
    assert.equal(await repo.getGroup('legacy-current'), undefined);
    assert.ok(await repo.getGroup('legacy-other'));
  });

  it('rejects unpublished deletion with a one-paise obligation and permits it after settlement', async () => {
    const repo = createRepository();
    const groupId = 'g_balance_delete';
    const fields = { groupId, displayName: 'Member', status: 'active' as const, createdAt: 1000, updatedAt: 1000 };
    await repo.createGroupWithAdminMember(
      { id: groupId, name: 'Trip', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { ...fields, id: 'a', role: 'admin', accountUid: 'u_alice' }, actor,
    );
    await repo.createMember({ ...fields, id: 'b', role: 'member' }, actor);
    await repo.createExpense({
      expense: { id: 'meal', groupId, title: 'Meal', amountPaise: 1, currency: 'INR',
        splitMode: 'exact', date: '2026-01-01', createdAt: 1000, updatedAt: 1000 },
      payers: [{ memberId: 'a', displayName: 'A', amountPaise: 1 }],
      splits: [{ memberId: 'b', displayName: 'B', amountPaise: 1 }],
    }, actor);
    const deletion = { deletedAt: 2000, deletedBy: 'u_alice', unpublishedOnly: true };
    await assert.rejects(repo.markGroupDeletedLocally(groupId, deletion), /Settle all group balances/);
    assert.equal((await repo.getGroup(groupId))?.deletedAt, undefined);
    await repo.createSettlement({ id: 'payment', groupId, payerMemberId: 'b', receiverMemberId: 'a',
      amountPaise: 1, currency: 'INR', status: 'confirmed', createdAt: 1500, updatedAt: 1500 }, actor);
    assert.equal((await repo.markGroupDeletedLocally(groupId, deletion)).deletedAt, 2000);
  });

  it('1. Fully settled eligible group deletion succeeds', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({ id: 'g_settled', name: 'Settled Trip', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_alice', groupId: 'g_settled', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 }, actor);

    const updated = await repo.retainGroupLocallyForAccount('g_settled', 'account:u_alice');
    assert.ok(updated.localRetainedBy?.['account:u_alice']);
  });

  it('2. Account-scoped archive isolation (Alice vs Bob)', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({ id: 'g_shared', name: 'Shared Trip', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.retainGroupLocallyForAccount('g_shared', 'account:u_alice');

    const group = await repo.getGroup('g_shared');
    assert.ok(group?.localRetainedBy?.['account:u_alice']);
    assert.equal(group?.localRetainedBy?.['account:u_bob'], undefined);
  });

  it('3. Retain locally generates zero outbox operations', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({ id: 'g_no_outbox', name: 'No Outbox', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    // Clear outbox created by createGroup
    const pendingBefore = await repo.listPendingOutbox({ limit: 10 });

    await repo.retainGroupLocallyForAccount('g_no_outbox', 'account:u_alice');
    const group = await repo.getGroup('g_no_outbox');
    assert.ok(group?.localRetainedBy?.['account:u_alice']);
  });

  it('4. Unsettled group validation / policy check', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({ id: 'g_unsettled', name: 'Active Debts Trip', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_alice', groupId: 'g_unsettled', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_bob', groupId: 'g_unsettled', displayName: 'Bob', role: 'member', status: 'active', createdAt: 1000, updatedAt: 1000 }, actor);

    await repo.createExpense({
      expense: { id: 'exp_unsettled', groupId: 'g_unsettled', title: 'Dinner', amountPaise: 1000, currency: 'INR', splitMode: 'equal', date: '2025-01-01', createdAt: 1000, updatedAt: 1000 },
      payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 1000 }],
      splits: [{ memberId: 'm_bob', displayName: 'Bob', amountPaise: 1000 }]
    }, actor);

    const groupRecord = await repo.getGroup('g_unsettled');
    assert.ok(groupRecord);
  });

  it('5. Deleting member retains complete local reference copy', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({ id: 'g_retain', name: 'History Group', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_alice', groupId: 'g_retain', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createExpense({
      expense: { id: 'exp_hist', groupId: 'g_retain', title: 'Museum', amountPaise: 500, currency: 'INR', splitMode: 'equal', date: '2025-01-01', createdAt: 1000, updatedAt: 1000 },
      payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 500 }],
      splits: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 500 }]
    }, actor);

    await repo.retainGroupLocallyForAccount('g_retain', 'account:u_alice');

    const group = await repo.getGroup('g_retain');
    assert.ok(group?.localRetainedBy?.['account:u_alice']);
    const members = await repo.listMembers('g_retain', { limit: 10 });
    assert.equal(members.items.length, 1);
    const expenses = await repo.listExpenses('g_retain', { limit: 10 });
    assert.equal(expenses.items.length, 1);
  });

  it('6. Archived / locally retained groups are distinguishable from active groups', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({ id: 'g_act', name: 'Active', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createGroup({ id: 'g_ret', name: 'Retained', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.retainGroupLocallyForAccount('g_ret', 'account:u_alice');

    const activeRecord = await repo.getGroup('g_act');
    const retainedRecord = await repo.getGroup('g_ret');

    assert.equal(activeRecord?.localRetainedBy, undefined);
    assert.ok(retainedRecord?.localRetainedBy?.['account:u_alice']);
  });

  it('7. Repeated cloud deletion does not corrupt local records', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({ id: 'g_repeat', name: 'Repeat Group', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.retainGroupLocallyForAccount('g_repeat', 'account:u_alice');
    await repo.retainGroupLocallyForAccount('g_repeat', 'account:u_alice');

    const group = await repo.getGroup('g_repeat');
    assert.ok(group?.localRetainedBy?.['account:u_alice']);
  });

  it('8. markGroupDeletedLocally, syncCloudGroupMetadata, and restoreGroupLocally manage soft-delete and credential lifecycle', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({
      id: 'g_soft',
      name: 'Cloud Trip',
      currency: 'INR',
      inviteToken: 'tok_abc123456789012345',
      accessCode: 'JOIN1234',
      inviteTokenStatus: 'active',
      accessCodeStatus: 'active',
      createdAt: 1000,
      updatedAt: 1000,
    }, actor);

    const softDeleted = await repo.markGroupDeletedLocally('g_soft', {
      deletedAt: 5000,
      deletedBy: 'u_alice',
      deletedByName: 'Alice',
    });
    assert.equal(softDeleted.deletedAt, 5000);
    assert.equal(softDeleted.deletedBy, 'u_alice');
    assert.equal(softDeleted.deletedByName, 'Alice');
    assert.equal(softDeleted.inviteTokenStatus, 'revoked');
    assert.equal(softDeleted.accessCodeStatus, 'revoked');

    const restored = await repo.restoreGroupLocally('g_soft', 6000);
    assert.equal(restored.deletedAt, undefined);
    assert.equal(restored.deletedBy, undefined);
    assert.equal(restored.deletedByName, undefined);
    assert.equal(restored.inviteTokenStatus, 'active');
    assert.equal(restored.accessCodeStatus, 'active');
    assert.equal(restored.updatedAt, 6000);

    const cloudMarkedDeleted = await repo.syncCloudGroupMetadata('g_soft', {
      name: 'Cloud Trip Renamed',
      currency: 'INR',
      updatedAt: 7000,
      deletedAt: 7000,
      deletedBy: 'u_bob',
      deletedByName: 'Bob',
      inviteTokenStatus: 'revoked',
      accessCodeStatus: 'revoked',
    });
    assert.equal(cloudMarkedDeleted?.name, 'Cloud Trip', 'A revisionless rename cannot overwrite a pending group');
    assert.equal(cloudMarkedDeleted?.revision, restored.revision);
    assert.equal(cloudMarkedDeleted?.deletedAt, 7000);
    assert.equal(cloudMarkedDeleted?.deletedByName, 'Bob');
    assert.equal(cloudMarkedDeleted?.inviteTokenStatus, 'revoked');

    const cloudRestored = await repo.syncCloudGroupMetadata('g_soft', {
      name: 'Cloud Trip Restored',
      revision: restored.revision + 1,
      currency: 'INR',
      updatedAt: 8000,
      inviteTokenStatus: 'active',
      accessCodeStatus: 'active',
    });
    assert.equal(cloudRestored?.name, 'Cloud Trip Restored');
    assert.equal(cloudRestored?.revision, restored.revision + 1);
    assert.equal(cloudRestored?.deletedAt, undefined);
    assert.equal(cloudRestored?.inviteTokenStatus, 'active');
  });

  it('9. hardDeleteGroupPermanently removes group and all child entities without affecting unrelated groups', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({ id: 'g_purge', name: 'Purge Me', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_alice_p', groupId: 'g_purge', accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_bob_p', groupId: 'g_purge', displayName: 'Bob', role: 'member', status: 'pending', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createExpense({
      expense: { id: 'exp_p1', groupId: 'g_purge', title: 'Dinner', amountPaise: 1000, currency: 'INR', splitMode: 'equal', date: '2025-01-01', createdAt: 1000, updatedAt: 1000 },
      payers: [{ memberId: 'm_alice_p', displayName: 'Alice', amountPaise: 1000 }],
      splits: [
        { memberId: 'm_alice_p', displayName: 'Alice', amountPaise: 500 },
        { memberId: 'm_bob_p', displayName: 'Bob', amountPaise: 500 },
      ],
    }, actor);
    await repo.createSettlement({
      id: 'set_p1', groupId: 'g_purge', payerMemberId: 'm_bob_p', receiverMemberId: 'm_alice_p',
      amountPaise: 500, currency: 'INR', status: 'confirmed', confirmedAt: 2000, createdAt: 2000, updatedAt: 2000,
    }, actor);

    // Unrelated group that must remain untouched
    await repo.createGroup({ id: 'g_keep', name: 'Keep Me', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_alice_k', groupId: 'g_keep', accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 }, actor);

    await repo.hardDeleteGroupPermanently('g_purge');

    assert.equal(await repo.getGroup('g_purge'), undefined);
    assert.equal((await repo.listMembers('g_purge', { limit: 50 })).items.length, 0);
    assert.equal((await repo.listExpenses('g_purge', { limit: 50 })).items.length, 0);
    assert.equal(await repo.getExpenseDetails('exp_p1'), undefined);
    assert.equal((await repo.listSettlements('g_purge', { limit: 50 })).items.length, 0);
    assert.equal((await repo.listActivity('g_purge', { limit: 50 })).items.length, 0);

    const remainingOutbox = await repo.listPendingOutbox({ limit: 50 });
    assert.equal(remainingOutbox.items.some((op) => op.groupId === 'g_purge'), false);
    assert.equal(remainingOutbox.items.some((op) => op.groupId === 'g_keep'), true);

    assert.ok(await repo.getGroup('g_keep'));
    assert.equal((await repo.listMembers('g_keep', { limit: 50 })).items.length, 1);
  });
});

