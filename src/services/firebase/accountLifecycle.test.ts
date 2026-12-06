import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Auth, User } from 'firebase/auth';
import { IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';
import type { ActorContext, Group, Member } from '../../groupExpenseRepository/domain';
import { executeSequencedGroupClosure } from '../../groupExpenseRepository/groupDeletion';
import {
  ACCOUNT_DELETION_REQUEST_URL,
  buildExternalAccountDeletionRequest,
  evaluateAccountDeletionEligibility,
  executeResumableAccountDeletion,
  loadAccountDeletionJournal,
  validateAccountDeletionRequestUrl,
  type FirestoreAccountCleanupDeps,
  type StorageLike,
} from './accountLifecycle';

const NOW = Date.parse('2026-11-27T09:00:00.000Z');
const uid = 'uid-a';
const accountKey = 'account:uid-a';
const actor: ActorContext = { authenticatedUploaderUid: uid, localIdentityId: uid, deviceId: 'test', createdAt: NOW };

function fixture() {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  repo.setActiveAccountKey(accountKey);
  const user = { uid } as User;
  const auth = { currentUser: user } as Auth;
  const map = new Map<string, string>();
  const storage: StorageLike = {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: key => { map.delete(key); },
  };
  const active = new Set<string>();
  const calls: string[] = [];
  const deps: FirestoreAccountCleanupDeps = {
    reauthenticate: async current => { assert.equal(current, user); calls.push('reauth'); },
    getActiveSharedGroupIds: async current => { assert.equal(current, uid); return [...active]; },
    flushSharedGroup: async groupId => { calls.push('flush:' + groupId); await ack(repo, groupId); },
    syncSharedGroup: async groupId => { calls.push('download:' + groupId); },
    deleteUserOwnedDocs: async current => { assert.equal(current, uid); calls.push('firestore'); },
    completeTerminalCleanup: async () => {
      calls.push('cleanup');
      for (const entry of await repo.listCloudDeleteQueue(uid)) {
        await repo.removeCloudDeleteQueueRecord(uid, entry.groupId);
      }
    },
    clearCredentials: async () => { calls.push('credentials'); },
    deleteAuthAccount: async current => { assert.equal(current, user); calls.push('auth'); },
  };
  const params = {
    repo, auth, db: null, uid, accountKey, storage, confirmation: 'DELETE', deps,
    clearLocalState: async (current: string) => { assert.equal(current, uid); calls.push('local'); },
    completeSharedGroup: async (groupId: string) => {
      calls.push('transition:' + groupId);
      await executeSequencedGroupClosure({
        repo, groupId, mode: 'keep_ledger', accountKey, actorUid: uid, accountUid: uid, actor,
        cloudDeletionEnabled: true,
        syncGroupOutbox: async id => {
          if ((await ack(repo, id)).includes('group.leave')) active.delete(id);
        },
        confirmCloudClosure: async id => { active.delete(id); return { ok: true }; },
        applyPersonalLedgerDeletion: async ({ mode }) => { assert.equal(mode, 'keep_ledger'); },
      });
    },
  };
  return { repo, user, auth, storage, active, calls, deps, params };
}

async function ack(repo: IndexedDbGroupExpenseRepository, groupId: string) {
  const operations: string[] = [];
  const owner = 'worker';
  for (;;) {
    const { claimed } = await repo.claimOutboxOperations({ groupId, owner, leaseMs: 10_000, limit: 50 });
    if (!claimed.length) return operations;
    for (const op of claimed) {
      operations.push(op.operationKind);
      await repo.acknowledgeOutboxOperation({
        operationId: op.id, leaseOwner: owner, leaseToken: op.leaseToken!, acknowledgementId: op.id,
      });
    }
  }
}

async function createGroup(repo: IndexedDbGroupExpenseRepository, id: string,
  roster: Array<[string, string | null, Member['status']]>,
  publicationState: Group['publicationState'] = 'published',
) {
  await repo.createGroup({ id, name: id, currency: 'INR', publicationState, createdAt: NOW, updatedAt: NOW }, actor);
  for (const [index, [memberId, accountUid, status]] of roster.entries()) {
    await repo.createMember({
      id: id + '-' + memberId, groupId: id, displayName: memberId, accountUid, status,
      role: index === 0 ? 'admin' : 'member', createdAt: NOW, updatedAt: NOW,
    }, actor);
  }
}

async function expense(repo: IndexedDbGroupExpenseRepository, groupId: string, payer: string, receiver: string, amountPaise: number,
  expenseActor = actor,
) {
  return repo.createExpense({
    expense: { id: groupId + '-expense', groupId, title: 'Meal', amountPaise, currency: 'INR',
      splitMode: 'equal', date: '2026-11-27', createdAt: NOW, updatedAt: NOW },
    payers: [{ memberId: groupId + '-' + payer, displayName: payer, amountPaise }],
    splits: [{ memberId: groupId + '-' + receiver, displayName: receiver, amountPaise }],
  }, expenseActor);
}

test('only the account holder’s exact balance in a shared departure can block on money', async t => {
  const { repo } = fixture();
  t.after(() => repo.close());
  await createGroup(repo, 'others_owe', [['self', uid, 'active'], ['bob', 'uid-b', 'active'], ['charu', 'uid-c', 'active']]);
  await expense(repo, 'others_owe', 'bob', 'charu', 5_001);
  await createGroup(repo, 'last_active', [['self', uid, 'active'], ['pending', null, 'pending']]);
  await expense(repo, 'last_active', 'self', 'pending', 750);
  await createGroup(repo, 'local_only', [['self', uid, 'active'], ['bob', 'uid-b', 'active']], 'local_only');
  await expense(repo, 'local_only', 'bob', 'self', 201);
  await createGroup(repo, 'not_joined', [['bob', 'uid-b', 'active'], ['self', uid, 'pending']]);
  await expense(repo, 'not_joined', 'bob', 'self', 200,
    { ...actor, authenticatedUploaderUid: 'uid-b', localIdentityId: 'uid-b' });
  await createGroup(repo, 'closed', [['self', uid, 'active'], ['pending', null, 'pending']]);
  await expense(repo, 'closed', 'self', 'pending', 1);
  await repo.syncCloudGroupMetadata('closed', { isTerminal: true, deletionStatus: 'terminal', updatedAt: NOW + 1 });
  await createGroup(repo, 'departed', [['bob', 'uid-b', 'active'], ['self', uid, 'left']]);
  for (const id of ['others_owe', 'last_active', 'departed']) await ack(repo, id);

  const eligible = await evaluateAccountDeletionEligibility({ repo, uid, accountKey });
  assert.equal(eligible.eligible, true);
  assert.deepEqual(eligible.unsettledGroups, []);
  assert.equal(eligible.pendingOutboxCount, 0);

  await createGroup(repo, 'one_paise', [['self', uid, 'active'], ['bob', 'uid-b', 'active']]);
  await expense(repo, 'one_paise', 'bob', 'self', 1);
  const blocked = await evaluateAccountDeletionEligibility({ repo, uid, accountKey });
  assert.equal(blocked.eligible, false);
  assert.equal(blocked.unsettledGroups[0].selfNetPaise, -1);
  assert.ok(blocked.pendingOutboxCount > 0);
  await ack(repo, 'one_paise');
  const synchronized = await evaluateAccountDeletionEligibility({ repo, uid, accountKey });
  assert.equal(synchronized.pendingOutboxCount, 0);
  assert.equal(synchronized.eligible, false);
});

test('settled departure and terminal cleanup are confirmed before account records are deleted', async t => {
  const { repo, params, active, calls, storage } = fixture();
  t.after(() => repo.close());
  await createGroup(repo, 'with_others', [['self', uid, 'active'], ['bob', 'uid-b', 'active'], ['charu', 'uid-c', 'active']]);
  await expense(repo, 'with_others', 'bob', 'charu', 500);
  await createGroup(repo, 'last_active', [['self', uid, 'active'], ['pending', null, 'pending']]);
  await expense(repo, 'last_active', 'self', 'pending', 600);
  await createGroup(repo, 'local_work', [['self', uid, 'active']], 'local_only');
  await createGroup(repo, 'other_account', [['bob', 'uid-b', 'active']]);
  active.add('with_others');
  active.add('last_active');

  const result = await executeResumableAccountDeletion(params);
  assert.equal(result.stage, 'completed');
  assert.equal(ACCOUNT_DELETION_REQUEST_URL, null);
  assert.deepEqual(calls, ['reauth', 'flush:with_others', 'flush:last_active', 'download:with_others', 'download:last_active',
    'transition:with_others', 'transition:last_active', 'cleanup', 'firestore', 'local', 'credentials', 'auth']);
  assert.equal(active.size, 0);
  assert.equal(await repo.getGroup('with_others'), undefined);
  assert.equal(await repo.getGroup('last_active'), undefined);
  assert.ok(await repo.getGroup('local_work'));
  assert.ok(await repo.getGroup('other_account'));
  assert.ok(await repo.isGroupTombstoned('last_active', accountKey));
  assert.equal(loadAccountDeletionJournal(uid, storage), null);
});

test('unresolved shared conflicts block deletion only while the membership is active', async t => {
  const { repo } = fixture();
  t.after(() => repo.close());
  await createGroup(repo, 'with_conflict', [['self', uid, 'active'], ['guest', null, 'pending']]);
  const saved = await expense(repo, 'with_conflict', 'self', 'guest', 414);
  await ack(repo, 'with_conflict');
  await assert.rejects(repo.applyRemoteRecord({
    kind: 'expense', operationId: 'conflicting_operation',
    value: {
      expense: {
        ...saved.expense, title: 'Conflicting meal', revision: 2, syncStatus: 'synced',
        payloadHash: '0'.repeat(64), causalHeadOperationIds: ['conflicting_operation'],
      },
      payers: saved.payers, splits: saved.splits,
    },
  }), { code: 'conflict' });
  const blocked = await evaluateAccountDeletionEligibility({ repo, uid, accountKey });
  assert.equal(blocked.eligible, false);
  assert.equal(blocked.unresolvedConflictsCount, 1);
  assert.deepEqual(blocked.unsettledGroups, []);
  await repo.syncCloudGroupMetadata('with_conflict', { isTerminal: true, deletionStatus: 'terminal', updatedAt: NOW + 1 });
  assert.equal((await evaluateAccountDeletionEligibility({ repo, uid, accountKey })).eligible, true);
});

test('confirmation, auth identity and reauthentication precede cleanup', async t => {
  const { repo, params, deps, calls } = fixture();
  t.after(() => repo.close());
  await assert.rejects(executeResumableAccountDeletion({ ...params, confirmation: 'cancel' }), { code: 'not-eligible' });
  await assert.rejects(executeResumableAccountDeletion({ ...params, accountKey: 'account:other' }), { code: 'not-authenticated' });
  await assert.rejects(executeResumableAccountDeletion({
    ...params, deps: { ...deps, reauthenticate: async () => { throw new Error('Google account mismatch'); } },
  }), /Google account mismatch/);
  assert.deepEqual(calls, []);
});

test('unverified cloud memberships, identity changes and unwritable journals stop deletion', async t => {
  const { repo, params, deps, active, calls, auth, user } = fixture();
  t.after(() => repo.close());
  active.add('remote_membership');
  await assert.rejects(executeResumableAccountDeletion(params), /could not be verified locally/i);
  assert.deepEqual(calls, ['reauth', 'flush:remote_membership', 'download:remote_membership']);
  active.clear();
  await assert.rejects(executeResumableAccountDeletion({
    ...params, deps: { ...deps, getActiveSharedGroupIds: async () => {
      Object.assign(auth, { currentUser: { uid: 'another-uid' } });
      return [];
    } },
  }), { code: 'not-authenticated' });
  Object.assign(auth, { currentUser: user });
  await assert.rejects(executeResumableAccountDeletion({ ...params, storage: null }), /progress could not be saved/i);
  assert.ok(!calls.includes('firestore'));
});

test('an interrupted terminal cleanup and a recent-login failure resume without repeating confirmed group transitions', async t => {
  const { repo, params, deps, active, calls, storage } = fixture();
  t.after(() => repo.close());
  await createGroup(repo, 'last_active', [['self', uid, 'active'], ['pending', null, 'pending']]);
  active.add('last_active');
  await assert.rejects(executeResumableAccountDeletion({
    ...params, deps: { ...deps, completeTerminalCleanup: async () => {} },
  }), /cloud cleanup needs to finish/i);
  assert.deepEqual(loadAccountDeletionJournal(uid, storage)?.groupIds, ['last_active']);
  assert.ok(!calls.includes('firestore'));
  await assert.rejects(executeResumableAccountDeletion({
    ...params, deps: { ...deps, deleteAuthAccount: async () => { throw { code: 'auth/requires-recent-login' }; } },
  }), { code: 'requires-recent-login' });
  assert.equal(loadAccountDeletionJournal(uid, storage)?.stage, 'local_cleaned');
  await executeResumableAccountDeletion(params);
  assert.equal(calls.filter(call => call === 'transition:last_active').length, 1);
  assert.equal(calls.filter(call => call === 'local').length, 1);
  assert.equal(calls.filter(call => call === 'reauth').length, 3);
  assert.equal(loadAccountDeletionJournal(uid, storage), null);
});

test('cloud cleanup failure retains the journal and leaves local data and Auth alone', async t => {
  const { repo, params, deps, calls, storage } = fixture();
  t.after(() => repo.close());
  await assert.rejects(executeResumableAccountDeletion({
    ...params, deps: { ...deps, deleteUserOwnedDocs: async () => { throw new Error('Could not read personal transactions'); } },
  }), { code: 'cleanup-failed' });
  assert.equal(loadAccountDeletionJournal(uid, storage)?.stage, 'eligible');
  assert.deepEqual(calls, ['reauth']);
});

test('optional external deletion support uses validated HTTPS and explicit email configuration', () => {
  assert.equal(validateAccountDeletionRequestUrl(' https://example.invalid/delete-account '), 'https://example.invalid/delete-account');
  for (const bad of ['', '/delete-account', 'http://example.invalid', 'javascript:alert(1)', 'https://name:secret@example.invalid']) {
    assert.equal(validateAccountDeletionRequestUrl(bad), null);
  }
  const details = { uid, email: 'user@example.invalid', displayName: 'Test User' };
  assert.equal(buildExternalAccountDeletionRequest({ ...details, supportEmail: null }).mailtoUrl, null);
  assert.ok(buildExternalAccountDeletionRequest({ ...details, supportEmail: 'privacy@example.invalid' }).mailtoUrl?.startsWith('mailto:privacy@example.invalid?'));
});

