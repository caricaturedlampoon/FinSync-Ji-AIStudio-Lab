import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { IndexedDbGroupExpenseRepository } from '../groupExpenseRepository/indexedDbRepository';
import { idbGet, idbSet } from '../utils/storageEngine';
import { isAndroidAppResetRequested, setAndroidAppResetRequested } from './androidAppResetState';

let platform = 'android';
const existingClient = {};
let firestore: typeof existingClient | null = null;
const getInitializedFirestoreDB = mock.fn(() => firestore);
const disableNetwork = mock.fn(async (_client: typeof existingClient) => {});
const enableNetwork = mock.fn(async (_client: typeof existingClient) => {});
const requestClearAppData = mock.fn(async () => {});
const registerPlugin = mock.fn((name: string) => {
  assert.equal(name, 'FinSyncAppReset');
  return { requestClearAppData };
});

mock.module('@capacitor/core', { namedExports: { Capacitor: { getPlatform: () => platform }, registerPlugin } });
mock.module('firebase/firestore', { namedExports: { disableNetwork, enableNetwork } });
mock.module('./firebase/firebaseConfig', { namedExports: { getInitializedFirestoreDB } });
const { canResetAndroidApp, requestAndroidAppReset } = await import('./androidAppReset');

afterEach(() => {
  platform = 'android';
  firestore = null;
  setAndroidAppResetRequested(false);
  getInitializedFirestoreDB.mock.resetCalls();
  disableNetwork.mock.resetCalls();
  enableNetwork.mock.resetCalls();
  requestClearAppData.mock.resetCalls();
});

test('the browser cannot request Android app data clearing', async () => {
  platform = 'web';
  assert.equal(canResetAndroidApp(), false);
  await assert.rejects(requestAndroidAppReset(), /Android app/);
  assert.equal(registerPlugin.mock.callCount(), 0);
  assert.equal(getInitializedFirestoreDB.mock.callCount(), 0);
});

test('Android can request Clear App Data without an initialized Firestore client', async () => {
  assert.equal(canResetAndroidApp(), true);
  await requestAndroidAppReset();
  assert.equal(requestClearAppData.mock.callCount(), 1);
  assert.equal(disableNetwork.mock.callCount(), 0);
  assert.equal(enableNetwork.mock.callCount(), 0);
  assert.equal(isAndroidAppResetRequested(), true);
});

test('Android hands off with local and shared groups, balances, queued changes and recovery state intact', async t => {
  firestore = existingClient;
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { indexedDB } });
  const databaseName = `db17-${crypto.randomUUID()}`;
  const repo = new IndexedDbGroupExpenseRepository({ databaseName });
  t.after(() => {
    repo.close();
    indexedDB.deleteDatabase(databaseName);
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  const actor = { authenticatedUploaderUid: 'alice', localIdentityId: 'user_me', deviceId: 'test-device' };
  const time = { createdAt: 1000, updatedAt: 1000 };
  await repo.createGroup({ id: 'local', name: 'Local', currency: 'INR', ...time }, actor);
  await repo.createGroup({ id: 'shared', name: 'Shared', currency: 'INR', publicationState: 'published', ...time }, actor);
  await repo.createMember({
    id: 'alice', groupId: 'shared', accountUid: 'alice', displayName: 'Alice', role: 'admin', status: 'active', ...time,
  }, actor);
  await repo.createMember({
    id: 'bob', groupId: 'shared', displayName: 'Bob', role: 'member', status: 'pending', ...time,
  }, actor);
  await repo.createExpense({
    expense: { id: 'meal', groupId: 'shared', title: 'Meal', amountPaise: 1000, currency: 'INR',
      splitMode: 'exact', date: '2026-12-04', ...time },
    payers: [{ memberId: 'alice', displayName: 'Alice', amountPaise: 1000 }],
    splits: [{ memberId: 'bob', displayName: 'Bob', amountPaise: 1000 }],
  }, actor);
  const journal = {
    groupId: 'shared', groupName: 'Shared', accountKey: 'account:alice', actorUid: 'alice',
    mode: 'keep_ledger', stage: 'INTENT_RECORDED', status: 'in_progress', startedAt: 2000, updatedAt: 2000,
    knownExpenseIds: ['meal'], knownSettlementIds: [],
  } as const;
  await repo.putDeletionJournal({ ...journal, knownExpenseIds: ['meal'], knownSettlementIds: [] });
  const checkpoint = { version: 1, status: 'prepared' };
  const checkpointKey = `${databaseName}-restore-checkpoint`;
  assert.equal(await idbSet(checkpointKey, checkpoint), true);

  const queue = await repo.listPendingOutbox({ limit: 10 });
  assert.ok(queue.items.length > 0);
  requestClearAppData.mock.mockImplementationOnce(async () => {
    assert.equal(disableNetwork.mock.callCount(), 1);
    assert.equal(isAndroidAppResetRequested(), true);
    assert.ok(await repo.getGroup('local'));
    assert.equal((await repo.getGroup('shared'))?.publicationState, 'published');
    assert.equal((await repo.listExpenses('shared', { limit: 10 })).items[0]?.amountPaise, 1000);
    assert.deepEqual(await repo.listPendingOutbox({ limit: 10 }), queue);
    assert.equal((await repo.getDeletionJournal('shared', 'account:alice'))?.status, 'in_progress');
    assert.deepEqual(await idbGet(checkpointKey, { fresh: true }), checkpoint);
  });

  await requestAndroidAppReset();
  await assert.rejects(requestAndroidAppReset(), /already been requested/);
  assert.equal(requestClearAppData.mock.callCount(), 1);
  assert.equal(enableNetwork.mock.callCount(), 0);
});

test('an unavailable Firestore transport does not veto the Android reset', async () => {
  firestore = existingClient;
  disableNetwork.mock.mockImplementationOnce(async () => { throw new Error('offline client'); });
  await requestAndroidAppReset();
  assert.equal(requestClearAppData.mock.callCount(), 1);
});

test('bridge refusal releases the reset guard and restores Firestore transport for retry', async () => {
  firestore = existingClient;
  requestClearAppData.mock.mockImplementationOnce(async () => { throw new Error('Android refused'); });
  await assert.rejects(requestAndroidAppReset(), /Android refused/);
  assert.equal(isAndroidAppResetRequested(), false);
  assert.equal(enableNetwork.mock.callCount(), 1);
  await requestAndroidAppReset();
  assert.equal(requestClearAppData.mock.callCount(), 2);
});
