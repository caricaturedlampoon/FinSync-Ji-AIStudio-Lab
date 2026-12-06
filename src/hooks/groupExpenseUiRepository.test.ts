import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IndexedDbGroupExpenseRepository, hashRemoteCausalEnvelope } from '../groupExpenseRepository/indexedDbRepository';
import type { RemoteRecord } from '../groupExpenseRepository/repository';
import { createLatestRefresh, getGroupHistoricalViewerMember, getGroupViewerMember, persistDiscoveredGroup, readGroupExpenseUi, readUiGroups } from './groupExpenseUiRepository';

const actor = { localIdentityId: 'alice', deviceId: 'test' };
const cloud = { id: 'trip', name: 'Trip', currency: 'INR', createdAt: 1, updatedAt: 1, isArchived: true };

test('join discovery validates and persists a group before it appears in the UI list', async () => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  try {
    await assert.rejects(persistDiscoveredGroup(repo, 'trip', { ...cloud, id: 'other' }));
    assert.deepEqual(await readUiGroups(repo, 'local:user_me'), []);
    await persistDiscoveredGroup(repo, 'trip', cloud);
    assert.equal((await repo.getGroup('trip'))?.name, 'Trip');
    assert.equal((await readUiGroups(repo, 'local:user_me'))[0].isArchived, true);
    assert.deepEqual((await readGroupExpenseUi(repo, 'trip')).expenses, []);
    await persistDiscoveredGroup(repo, 'trip', { ...cloud, name: 'Stale' });
    assert.equal((await repo.getGroup('trip'))?.name, 'Trip');
  } finally { repo.close(); }
});

test('historical viewer resolution retains a departed stable member identity for local ledger workflows', () => {
  const group = { id: 'trip', publicationState: 'published' } as import('../types/groupExpense').SharedGroup;
  const members = [
    { memberId: 'm_left', uid: 'alice', displayName: 'Alice', status: 'left' },
    { memberId: 'm_active', uid: 'bob', displayName: 'Bob', status: 'active' },
  ] as import('../types/groupExpense').GroupMember[];
  assert.equal(getGroupHistoricalViewerMember(group, members, 'alice')?.memberId, 'm_left');
  assert.equal(getGroupHistoricalViewerMember(group, members, 'bob')?.memberId, 'm_active');
  assert.equal(getGroupHistoricalViewerMember(group, members, 'missing'), undefined);
  assert.equal(getGroupViewerMember(group, members, 'alice'), undefined);
  assert.equal(getGroupHistoricalViewerMember(group, [
    ...members,
    { memberId: 'm_left_2', uid: 'alice', displayName: 'Alice (old)', role: 'member', joinedAt: 1, status: 'left' },
  ], 'alice'), undefined);
});

test('commits update the expense projection and rejected remote records preserve offline edits and tombstones', async () => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  const sender = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  const read = () => readGroupExpenseUi(repo, 'trip');
  let resolveNext: ((value: Awaited<ReturnType<typeof read>>) => void) | undefined;
  const refresh = createLatestRefresh(read, value => resolveNext?.(value), error => { throw error; });
  const next = () => new Promise<Awaited<ReturnType<typeof read>>>(resolve => { resolveNext = resolve; });
  const stop = repo.subscribe('trip', change => { if (change.entityKind === 'expense') refresh.schedule(); });
  const row = { memberId: 'alice', displayName: 'Alice', amountPaise: 101 };
  const input = {
    expense: { id: 'tea', groupId: 'trip', title: 'Tea', amountPaise: 101, currency: 'INR',
      splitMode: 'exact' as const, date: '2026-01-01', createdAt: 2, updatedAt: 2 },
    payers: [row], splits: [row],
  };
  try {
    for (const db of [repo, sender]) {
      await persistDiscoveredGroup(db, 'trip', cloud);
      await db.createMember({ id: 'alice', groupId: 'trip', displayName: 'Alice', role: 'admin', status: 'active', accountUid: 'alice', createdAt: 1, updatedAt: 1 }, actor);
    }
    let projected = next();
    const saved = await repo.createExpense(input, actor);
    assert.equal((await projected).expenses[0].title, 'Tea');
    projected = next();
    await repo.updateExpense('tea', { title: 'Offline edit' }, saved.payers, saved.splits, actor);
    assert.equal((await projected).expenses[0].title, 'Offline edit');
    const remote = await sender.createExpense({ ...input, expense: { ...input.expense, id: 'snack' } }, actor);
    const record: Extract<RemoteRecord, {kind: 'expense'}> = {
      kind: 'expense', value: remote, operationId: remote.expense.causalHeadOperationIds[0],
      causalEnvelopeVersion: 1, requireVerifiedCausality: true,
    };
    record.causalEnvelopeHash = await hashRemoteCausalEnvelope(record);
    projected = next();
    await repo.applyRemoteRecord(record);
    assert.equal((await projected).expenses.length, 2);
    const stale: Extract<RemoteRecord, {kind: 'expense'}> = {
      ...record, value: saved, operationId: saved.expense.causalHeadOperationIds[0],
    };
    stale.causalEnvelopeHash = await hashRemoteCausalEnvelope(stale);
    await repo.applyRemoteRecord(stale);
    await assert.rejects(repo.applyRemoteRecord({ ...stale, value: {
      ...saved, expense: { ...saved.expense, title: 'Rejected' },
    } }));
    const edited = (await read()).expenses.find(expense => expense.id === 'tea');
    assert.equal(edited?.title, 'Offline edit');
    assert.equal(edited?.syncStatus, 'pending');
    projected = next();
    await repo.deleteExpense('tea', actor);
    assert.deepEqual((await projected).expenses.filter(expense => !expense.isDeleted).map(expense => expense.id), ['snack']);
    assert.equal((await readUiGroups(repo, 'local:user_me'))[0].totalExpensesPaise, 101);
    await repo.applyRemoteRecord(stale);
    assert.equal((await read()).expenses.find(expense => expense.id === 'tea')?.isDeleted, true);
  } finally { stop(); refresh.stop(); repo.close(); sender.close(); }
});

test('rapid notifications discard an older read and publish the latest data once', async () => {
  const reads: Array<(value: string) => void> = [];
  const seen: string[] = [];
  const refresh = createLatestRefresh(() => new Promise<string>(resolve => reads.push(resolve)),
    value => seen.push(value), error => { throw error; });
  refresh.schedule();
  refresh.schedule();
  refresh.schedule();
  reads[0]('old');
  await Promise.resolve();
  reads[1]('current');
  await Promise.resolve();
  assert.deepEqual(seen, ['current']);
  refresh.stop();
});

test('readUiGroups reflects pending syncStatus when an expense in a synced group is unsynced and flips to synced on ack', async () => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  try {
    await persistDiscoveredGroup(repo, 'trip', cloud);
    const member = await repo.createMember(
      { id: 'alice', groupId: 'trip', displayName: 'Alice', role: 'admin', status: 'active', accountUid: 'alice', createdAt: 1, updatedAt: 1 },
      { ...actor, authenticatedUploaderUid: 'alice' },
    );
    // Acknowledge member creation first
    const memberClaim = await repo.claimOutboxOperations({ owner: 'w', leaseMs: 10000, limit: 5, publisherUid: 'alice' });
    assert.equal(memberClaim.claimed.length, 1);
    await repo.acknowledgeOutboxOperation({
      operationId: memberClaim.claimed[0].id,
      acknowledgementId: 'ack-m',
      leaseOwner: 'w',
      leaseToken: memberClaim.claimed[0].leaseToken!,
    });
    assert.equal((await readUiGroups(repo, 'local:user_me'))[0].syncStatus, 'synced');

    // Create a local expense -> group syncStatus in UI must become 'pending'
    const row = { memberId: member.id, displayName: 'Alice', amountPaise: 500 };
    await repo.createExpense({
      expense: { id: 'dinner', groupId: 'trip', title: 'Dinner', amountPaise: 500, currency: 'INR', splitMode: 'equal', date: '2026-01-02', createdAt: 2, updatedAt: 2 },
      payers: [row],
      splits: [row],
    }, { ...actor, authenticatedUploaderUid: 'alice' });
    assert.equal((await readUiGroups(repo, 'local:user_me'))[0].syncStatus, 'pending');

    // Acknowledge expense -> group syncStatus in UI must flip back to 'synced'
    const expClaim = await repo.claimOutboxOperations({ owner: 'w', leaseMs: 10000, limit: 5, publisherUid: 'alice' });
    assert.equal(expClaim.claimed.length, 1);
    await repo.acknowledgeOutboxOperation({
      operationId: expClaim.claimed[0].id,
      acknowledgementId: 'ack-e',
      leaseOwner: 'w',
      leaseToken: expClaim.claimed[0].leaseToken!,
    });
    assert.equal((await readUiGroups(repo, 'local:user_me'))[0].syncStatus, 'synced');
  } finally {
    repo.close();
  }
});
