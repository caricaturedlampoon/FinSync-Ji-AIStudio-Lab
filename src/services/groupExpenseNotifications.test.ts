import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { GroupExpenseRepository } from '../groupExpenseRepository/repository';
import {
  getGroupExpenseNotificationPreferences,
  isGroupExpenseNotificationsMuted,
  notifyReconciledGroupExpenses,
  peekGroupNotificationNavigation,
  queueGroupNotificationNavigation,
  setGroupExpenseNotificationAccountUid,
  setGroupExpenseNotificationsEnabled,
  setGroupExpenseNotificationsMuted,
  takeGroupNotificationNavigation,
} from './groupExpenseNotifications';
import { getStoredNotifications, setNotificationAccountUid } from './offlineNotificationEngine';

test('an older membership check cannot consume a newer group tap', t => {
  t.after(() => setGroupExpenseNotificationAccountUid(null));
  setGroupExpenseNotificationAccountUid('resume-account');
  queueGroupNotificationNavigation('resume-account', 'older', ['expense-1']);
  const older = peekGroupNotificationNavigation('resume-account');
  assert.ok(older);
  queueGroupNotificationNavigation('resume-account', 'newer', ['expense-2']);
  assert.equal(takeGroupNotificationNavigation('resume-account', older), undefined);
  assert.deepEqual(takeGroupNotificationNavigation('resume-account'), { groupId: 'newer', expenseIds: ['expense-2'] });
});
function withLocalStorage(t: TestContext) {
  const values = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
    setNotificationAccountUid(null);
    setGroupExpenseNotificationAccountUid(null);
  });
}

function fixtureRepo(options: { group?: Record<string, unknown>; members?: Array<Record<string, unknown>>; expenses?: Record<string, Record<string, unknown>> } = {}) {
  const group = options.group ?? { id: 'g1', name: 'Trip', publicationState: 'published' };
  const members = options.members ?? [{ accountUid: 'viewer', status: 'active' }];
  const expenses = options.expenses ?? { e1: { expense: { id: 'e1', groupId: 'g1' } } };
  return {
    getGroup: async () => group,
    listMembers: async () => ({ items: members, nextCursor: undefined }),
    getExpenseDetails: async (id: string) => expenses[id],
  } as unknown as GroupExpenseRepository;
}

function receipt(operationId: string, entityId: string, operationType = 'expense.create', uploader = 'member') {
  return { operationId, data: {
    operationType, entityType: 'expense', groupId: 'g1', entityId,
    authenticatedUploaderUid: uploader,
  } };
}

test('group expense preference defaults on and is account-scoped with per-group mute', t => {
  withLocalStorage(t);
  assert.equal(getGroupExpenseNotificationPreferences('viewer').enabled, true);
  setGroupExpenseNotificationsEnabled('viewer', false);
  setGroupExpenseNotificationsMuted('viewer', 'g1', true);
  assert.equal(getGroupExpenseNotificationPreferences('viewer').enabled, false);
  assert.equal(isGroupExpenseNotificationsMuted('viewer', 'g1'), true);
  assert.equal(getGroupExpenseNotificationPreferences('other').enabled, true);
  assert.equal(isGroupExpenseNotificationsMuted('other', 'g1'), false);
});

test('only confirmed expense.create receipts for another active member produce one coalesced alert', async t => {
  withLocalStorage(t);
  setNotificationAccountUid('viewer');
  setGroupExpenseNotificationAccountUid('viewer');
  const repo = fixtureRepo({ expenses: {
    e1: { expense: { id: 'e1', groupId: 'g1' } },
    e2: { expense: { id: 'e2', groupId: 'g1' } },
  } });
  await notifyReconciledGroupExpenses({ uid: 'viewer', groupId: 'g1', repo, receipts: [
    receipt('op1', 'e1'), receipt('op2', 'e2'), receipt('own', 'e1', 'expense.create', 'viewer'),
    receipt('update', 'e1', 'expense.update'),
  ] });
  const notifications = getStoredNotifications();
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'group_expense');
  assert.equal(notifications[0].actionType, 'view_group');
  assert.deepEqual(notifications[0].extra?.expenseIds, ['e1', 'e2']);
  await notifyReconciledGroupExpenses({ uid: 'viewer', groupId: 'g1', repo, receipts: [receipt('op1', 'e1')] });
  assert.equal(getStoredNotifications().length, 1);
});

test('mute, missing author, deleted expense, and inactive membership suppress delivery', async t => {
  withLocalStorage(t);
  setNotificationAccountUid('viewer');
  setGroupExpenseNotificationAccountUid('viewer');
  const repo = fixtureRepo({ members: [{ accountUid: 'viewer', status: 'left' }], expenses: {
    e1: { expense: { id: 'e1', groupId: 'g1' } },
  } });
  await notifyReconciledGroupExpenses({ uid: 'viewer', groupId: 'g1', repo, receipts: [receipt('op1', 'e1')] });
  assert.equal(getStoredNotifications().length, 0);
  setGroupExpenseNotificationsMuted('viewer', 'g1', true);
  const activeRepo = fixtureRepo({ expenses: { e1: { expense: { id: 'e1', groupId: 'g1', deletedAt: 1 } } } });
  await notifyReconciledGroupExpenses({ uid: 'viewer', groupId: 'g1', repo: activeRepo, receipts: [receipt('op2', 'e1')] });
  assert.equal(getStoredNotifications().length, 0);
});

test('group tap navigation stays account-scoped and consumable once', t => {
  withLocalStorage(t);
  setGroupExpenseNotificationAccountUid('viewer');
  queueGroupNotificationNavigation('viewer', 'g1', ['e1']);
  assert.deepEqual(takeGroupNotificationNavigation('other'), undefined);
  assert.deepEqual(peekGroupNotificationNavigation('viewer'), { groupId: 'g1', expenseIds: ['e1'] });
  queueGroupNotificationNavigation('viewer', 'g1', ['e1']);
  assert.deepEqual(takeGroupNotificationNavigation('viewer'), { groupId: 'g1', expenseIds: ['e1'] });
  assert.equal(takeGroupNotificationNavigation('viewer'), undefined);
});

test('group tap can be queued before auth readiness and remains until the matching account consumes it', t => {
  withLocalStorage(t);
  setGroupExpenseNotificationAccountUid(null);
  queueGroupNotificationNavigation('cold-account', 'g-cold', []);
  assert.equal(peekGroupNotificationNavigation('cold-account'), undefined);
  setGroupExpenseNotificationAccountUid('cold-account');
  assert.deepEqual(peekGroupNotificationNavigation('cold-account'), { groupId: 'g-cold', expenseIds: [] });
  assert.deepEqual(takeGroupNotificationNavigation('cold-account'), { groupId: 'g-cold', expenseIds: [] });
});
