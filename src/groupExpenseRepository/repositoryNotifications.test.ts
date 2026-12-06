import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IndexedDbGroupExpenseRepository } from './indexedDbRepository';

const actor = { localIdentityId: 'alice', deviceId: 'test', authenticatedUploaderUid: 'alice' };

test('global notifications cover committed group, member, expense and settlement changes', async () => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  const seen: string[] = [];
  const stop = repo.subscribeAll(change => seen.push(`${change.source}:${change.entityKind}:${change.entityId}`));
  try {
    await repo.createGroup({ id: 'trip', name: 'Trip', currency: 'INR', createdAt: 1, updatedAt: 1 }, actor);
    for (const id of ['alice', 'bob']) {
      await repo.createMember({ id, groupId: 'trip', accountUid: id, displayName: id, role: 'member', status: 'active', createdAt: 1, updatedAt: 1 }, actor);
    }
    await repo.createExpense({
      expense: { id: 'tea', groupId: 'trip', title: 'Tea', amountPaise: 101, currency: 'INR', splitMode: 'exact', date: '2026-01-01', createdAt: 2, updatedAt: 2 },
      payers: [{ memberId: 'alice', displayName: 'alice', amountPaise: 101 }],
      splits: [{ memberId: 'bob', displayName: 'bob', amountPaise: 101 }],
    }, actor);
    await repo.createSettlement({
      id: 'payment', groupId: 'trip', payerMemberId: 'bob', receiverMemberId: 'alice',
      amountPaise: 101, currency: 'INR', status: 'confirmed', createdAt: 3, updatedAt: 3,
    }, actor);
    assert.deepEqual(seen.map(item => item.split(':')[1]), ['group', 'member', 'member', 'expense', 'settlement']);
    stop();
    await repo.updateGroup('trip', { name: 'Trip 2' }, actor);
    assert.equal(seen.length, 5);
  } finally {
    stop();
    repo.close();
  }
});
