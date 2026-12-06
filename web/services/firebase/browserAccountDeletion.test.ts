import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mock, test } from 'node:test';
import type { Auth, User } from 'firebase/auth';
import { parseWebRoute, isSplitRoute } from '../../utils/webRoutes';

const deletingUid = 'browser-user-a';
const otherUid = 'browser-user-b';
const ownerEmail = 'a@example.test';
const actions: string[] = [];
const profiles = new Map<string, object>();
const docs = new Set<string>();
let popupUser: User;
let popupError: Error | undefined;
let reauthError: Error | undefined;
let reauthUser: User | undefined;
let authDeleteError: Error | undefined;
let cloudDeleteError: Error | undefined;
const connection = {} as Auth;
const setUser = (user: User | null) => Object.assign(connection, { currentUser: user });

function googleUser(uid: string, email: string) {
  return {
    uid, email, emailVerified: true,
    getIdTokenResult: async () => ({ signInProvider: 'google.com', claims: { email, email_verified: true } }),
  } as unknown as User;
}

const authExports = await import('firebase/auth');
const firestoreExports = await import('firebase/firestore');
mock.module('firebase/auth', {
  namedExports: {
    ...authExports,
    signInWithPopup: async () => {
      actions.push('sign-in');
      if (popupError) throw popupError;
      setUser(popupUser);
      return { user: popupUser };
    },
    reauthenticateWithPopup: async (user: User) => {
      actions.push('reauthenticate');
      if (reauthError) throw reauthError;
      return { user: reauthUser ?? user };
    },
    signOut: async () => { actions.push('sign-out'); setUser(null); },
    deleteUser: async (user: User) => {
      assert.equal(user, connection.currentUser);
      actions.push('auth-delete');
      if (authDeleteError) throw authDeleteError;
      setUser(null);
    },
  },
});
mock.module('firebase/firestore', {
  namedExports: {
    ...firestoreExports,
    doc: (_db: object, ...path: string[]) => path.join('/'),
    collection: (_db: object, ...path: string[]) => path.join('/'),
    query: (path: string) => path,
    getDocFromServer: async (path: string) => {
      actions.push('read:' + path);
      return { data: () => profiles.get(path), metadata: { hasPendingWrites: false } };
    },
    getDocsFromServer: async (path: string) => {
      if (path === 'groups') return { docs: [...activeGroups].map(id => ({ id, get: () => false })) };
      const rows = [...docs].filter(key => key.startsWith(path + '/')).map(ref => ({ ref }));
      return { docs: rows, empty: rows.length === 0 };
    },
    deleteDoc: async (path: string) => {
      actions.push('delete:' + path);
      if (cloudDeleteError) throw cloudDeleteError;
      profiles.delete(path);
      docs.delete(path);
    },
  },
});
mock.module('../../../src/services/firebase/firebaseConfig.ts', {
  namedExports: {
    getFirebaseAuth: () => connection,
    getFirestoreDB: () => ({}),
    initFirebase: () => null,
  },
});

const activeGroups = new Set<string>();
type GroupRepository = import('../../../src/groupExpenseRepository/repository').GroupExpenseRepository;
const syncExports = await import('../../../src/services/firebase/groupSyncBridge');
const outboxExports = await import('../../../src/services/firebase/outboxWorker');
const deletionExports = await import('../../../src/services/firebase/cloudGroupDeletion');
mock.module('../../../src/services/firebase/groupSyncBridge.ts', {
  namedExports: {
    ...syncExports,
    waitForSharedGroupServerSync: async (groupId: string) => { actions.push('server-sync:' + groupId); },
  },
});
mock.module('../../../src/services/firebase/outboxWorker.ts', {
  namedExports: {
    ...outboxExports,
    processOutboxQueue: async ({ groupId, expectedUid }: { groupId: string; expectedUid: string }) => {
      assert.equal(expectedUid, connection.currentUser?.uid);
      actions.push('outbox:' + groupId);
      const repo = getGlobalGroupRepository();
      for (;;) {
        const { claimed } = await repo.claimOutboxOperations({ groupId, owner: 'browser-outbox', leaseMs: 10_000, limit: 50 });
        if (!claimed.length) break;
        for (const op of claimed) {
          if (op.operationKind === 'group.leave') {
            actions.push('departed:' + groupId);
            activeGroups.delete(groupId);
          }
          await repo.acknowledgeOutboxOperation({ operationId: op.id, leaseOwner: 'browser-outbox',
            leaseToken: op.leaseToken!, acknowledgementId: op.id });
        }
      }
      return { ok: true };
    },
  },
});
mock.module('../../../src/services/firebase/cloudGroupDeletion.ts', {
  namedExports: {
    ...deletionExports,
    confirmSharedGroupClosure: async (_repo: GroupRepository, groupId: string, uid: string) => {
      assert.equal(uid, connection.currentUser?.uid);
      assert.ok(activeGroups.delete(groupId));
      actions.push('closed:' + groupId);
      return { ok: true };
    },
    processCloudDeleteQueue: async ({ repo, uid }: { repo: GroupRepository; uid: string }) => {
      for (const item of await repo.listCloudDeleteQueue(uid)) {
        actions.push('terminal-cleanup:' + item.groupId);
        await repo.removeCloudDeleteQueueRecord(uid, item.groupId);
      }
    },
  },
});

const { deleteBrowserAccount, previewBrowserAccountDeletion, verifyBrowserDeletionAccount,
  signInForBrowserDeletion, browserDeletionErrorMessage } = await import('./browserAccountDeletion');
const { isBrowserAccountDeletionPaused, withBrowserProfileWrite, withBrowserAccountDeletion,
  releaseInterruptedDeletionMarker, subscribeToBrowserAccountDeletion } = await import('./browserAccountDeletionLock');
const { loadAccountDeletionJournal } = await import('../../../src/services/firebase/accountLifecycle');
const { getGlobalGroupRepository } = await import('../../../src/groupExpenseRepository/indexedDbRepository');
const { loadRegisteredProfileCache, saveRegisteredProfileCache, clearRegisteredProfileCache } =
  await import('../../../src/services/firebase/userRegistration');

const local = new Map<string, string>();
const session = new Map<string, string>();
const storage = (data: Map<string, string>) => ({
  getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => data.set(key, String(value)),
  removeItem: (key: string) => data.delete(key),
});
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage(local) });
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage(session) });
Object.defineProperty(globalThis, 'window', { configurable: true, value: new EventTarget() });
const heldLocks = new Set<string>();
Object.defineProperty(navigator, 'locks', { configurable: true, value: {
  async request(name: string, options: { ifAvailable: boolean }, action: (lock: object | null) => unknown) {
    assert.equal(options.ifAvailable, true);
    if (heldLocks.has(name)) return action(null);
    heldLocks.add(name);
    try { return await action({ name }); } finally { heldLocks.delete(name); }
  },
} });

const ownerPath = 'users/' + deletingUid;
const otherPath = 'users/' + otherUid;
const otherProfile = {
  uid: otherUid, name: 'Another account', email: 'b@example.test', mobile: '9876543210',
  emailVerified: true, registrationCompleted: true, registeredAt: '2026-11-27',
};
function reset() {
  clearRegisteredProfileCache();
  local.clear();
  session.clear();
  profiles.clear();
  docs.clear();
  activeGroups.clear();
  actions.length = 0;
  popupError = reauthError = authDeleteError = cloudDeleteError = undefined;
  reauthUser = undefined;
  const owner = googleUser(deletingUid, ownerEmail);
  popupUser = owner;
  setUser(owner);
  profiles.set(ownerPath, { displayName: 'Owner', mobile: '9876543210', email: ownerEmail,
    emailVerified: true, registrationCompleted: true });
  profiles.set(otherPath, otherProfile);
  return owner;
}
const codedError = (code: string) => Object.assign(new Error(code), { code });

test('public deletion remains accessible and routes directly to the opted-in account flow', async () => {
  assert.deepEqual(parseWebRoute('/delete-account'), { route: 'delete_account' });
  const optedIn = parseWebRoute('/delete-account', '?start=1');
  assert.deepEqual(optedIn, { route: 'delete_account', start: true });
  assert.equal(isSplitRoute(optedIn), false);
  const page = await readFile('web/pages/PublicSupportPage.tsx', 'utf8');
  assert.match(page, /lazy\(\(\) => import\('\.\.\/components\/profile\/BrowserAccountDeletionPanel'\)\)/);
  assert.match(page, /mailto:/);
  assert.match(page, /caricaturedlampoon@gmail\.com/);
  const panel = await readFile('web/components/profile/BrowserAccountDeletionPanel.tsx', 'utf8');
  assert.match(panel, /await deleteBrowserAccount[\s\S]+if \(result\.stage === 'completed'\)[\s\S]+showToast[\s\S]+navigateTo\('\/', true\)/);
});

test('deletion-only sign-in checks the existing registration without provisioning or navigating to Profile', async () => {
  const owner = reset();
  setUser(null);
  assert.equal((await signInForBrowserDeletion(connection)).user, owner);
  assert.deepEqual(actions, ['sign-in', 'read:' + ownerPath]);
  assert.equal(loadRegisteredProfileCache(deletingUid), null);
  setUser(null);
  popupUser = googleUser('unregistered', 'new@example.test');
  await assert.rejects(signInForBrowserDeletion(connection), /No registered FinSync Ji account/);
  assert.equal(connection.currentUser, null);
  assert.deepEqual(actions.slice(2), ['sign-in', 'read:users/unregistered', 'sign-out']);
  assert.equal(profiles.has('users/unregistered'), false);

  popupError = codedError('auth/popup-blocked');
  await assert.rejects(signInForBrowserDeletion(connection), error => /Allow pop-ups/.test(browserDeletionErrorMessage(error)));
});

test('incorrect or cancelled Google reauthentication does not enter destructive stages', async () => {
  const owner = reset();
  const account = await verifyBrowserDeletionAccount(connection, owner);
  assert.equal((await previewBrowserAccountDeletion(connection, account)).eligible, true);
  await assert.rejects(deleteBrowserAccount(connection, account, 'WRONG'), /Type DELETE/);
  reauthUser = googleUser(otherUid, otherProfile.email);
  await assert.rejects(deleteBrowserAccount(connection, account, 'DELETE'), /same Google account/);
  reauthUser = undefined;
  reauthError = codedError('auth/popup-closed-by-user');
  await assert.rejects(deleteBrowserAccount(connection, account, 'DELETE'), /verification was cancelled/);
  assert.deepEqual(actions, ['read:' + ownerPath, 'reauthenticate', 'reauthenticate']);
  assert.equal(loadAccountDeletionJournal(deletingUid), null);
});


test('browser eligibility reports pending changes, exact paise obligations and unresolved conflicts', async t => {
  const owner = reset();
  const account = await verifyBrowserDeletionAccount(connection, owner);
  const repo = getGlobalGroupRepository();
  t.after(() => repo.close());
  const now = Date.now();
  const ownerActor = { localIdentityId: deletingUid, authenticatedUploaderUid: deletingUid, deviceId: 'test' };
  const groupId = 'browser-eligibility';
  const selfId = 'self-member';
  const otherId = 'other-member';
  repo.setActiveAccountKey('account:' + deletingUid);
  await repo.createGroup({ id: groupId, name: groupId, currency: 'INR', publicationState: 'published',
    createdAt: now, updatedAt: now }, ownerActor);
  for (const [id, uid] of [[selfId, deletingUid], [otherId, otherUid]]) {
    await repo.createMember({ id, groupId, displayName: id, accountUid: uid, status: 'active',
      role: uid === deletingUid ? 'admin' : 'member', createdAt: now, updatedAt: now }, ownerActor);
  }
  const saved = await repo.createExpense({
    expense: { id: 'browser-expense', groupId, title: 'Meal', amountPaise: 1, currency: 'INR', splitMode: 'equal',
      date: '2026-11-27', createdAt: now, updatedAt: now },
    payers: [{ memberId: otherId, displayName: 'Other member', amountPaise: 1 }],
    splits: [{ memberId: selfId, displayName: 'Me', amountPaise: 1 }],
  }, ownerActor);
  let eligibility = await previewBrowserAccountDeletion(connection, account);
  assert.equal(eligibility.eligible, false);
  assert.ok(eligibility.pendingOutboxCount > 0);
  assert.deepEqual(eligibility.unsettledGroups.map(group => group.selfNetPaise), [-1]);
  for (;;) {
    const { claimed } = await repo.claimOutboxOperations({ groupId, owner: 'browser-test', leaseMs: 10_000, limit: 50 });
    if (!claimed.length) break;
    for (const operation of claimed) {
      await repo.acknowledgeOutboxOperation({ operationId: operation.id, leaseOwner: 'browser-test',
        leaseToken: operation.leaseToken!, acknowledgementId: operation.id });
    }
  }
  await assert.rejects(repo.applyRemoteRecord({
    kind: 'expense', operationId: 'browser-conflict',
    value: {
      expense: { ...saved.expense, title: 'Conflicting meal', revision: 2, syncStatus: 'synced',
        payloadHash: '0'.repeat(64), causalHeadOperationIds: ['browser-conflict'] },
      payers: saved.payers, splits: saved.splits,
    },
  }), { code: 'conflict' });
  eligibility = await previewBrowserAccountDeletion(connection, account);
  assert.equal(eligibility.pendingOutboxCount, 0);
  assert.equal(eligibility.unresolvedConflictsCount, 1);
  assert.equal(eligibility.eligible, false);
  await repo.syncCloudGroupMetadata(groupId, { isTerminal: true, deletionStatus: 'terminal', updatedAt: now + 1 });
});

test('an eligible deletion can resume after cloud and Auth failures and clears only the target browser data', async () => {
  const owner = reset();
  const repo = getGlobalGroupRepository();
  const account = await verifyBrowserDeletionAccount(connection, owner);
  assert.ok(account.profile);
  saveRegisteredProfileCache(account.profile);
  saveRegisteredProfileCache(otherProfile);
  const browserTheme = 'finsync_web_theme_v1';
  local.set(browserTheme, 'dark');
  session.set('unrelated-invitation', 'do not erase');
  const otherJournal = JSON.stringify({ uid: otherUid, accountKey: 'account:' + otherUid, stage: 'local_cleaned' });
  local.set('finsync_account_deletion_journal:' + otherUid, otherJournal);
  docs.add(ownerPath + '/transactions/owned');
  docs.add(otherPath + '/transactions/other');
  const now = Date.now();
  repo.setActiveAccountKey('local:user_me');
  await repo.createGroup({ id: 'unrelated-offline-group', name: 'Offline', currency: 'INR', publicationState: 'local_only',
    createdAt: now, updatedAt: now }, { localIdentityId: 'user_me', deviceId: 'test' });

  cloudDeleteError = new Error('Firestore delete failed');
  await assert.rejects(deleteBrowserAccount(connection, account, 'DELETE'), /Firestore delete failed/);
  assert.equal(loadAccountDeletionJournal(deletingUid)?.stage, 'eligible');
  await assert.rejects(withBrowserProfileWrite(deletingUid, async () => profiles.set(ownerPath, {})), /finish account deletion/);
  assert.equal(actions.includes('auth-delete'), false);
  assert.ok(loadRegisteredProfileCache(deletingUid));

  cloudDeleteError = undefined;
  authDeleteError = codedError('auth/requires-recent-login');
  await assert.rejects(deleteBrowserAccount(connection, account, 'DELETE'), /fresh authentication/);
  assert.equal(loadAccountDeletionJournal(deletingUid)?.stage, 'local_cleaned');
  assert.equal(connection.currentUser, owner);
  assert.equal(profiles.has(ownerPath), false);
  assert.equal(loadRegisteredProfileCache(deletingUid), null);
  await assert.rejects(withBrowserProfileWrite(deletingUid, async () => profiles.set(ownerPath, {})), /finish account deletion/);

  setUser(null);
  const resumed = await signInForBrowserDeletion(connection);
  assert.equal(resumed.profile, null);
  authDeleteError = undefined;
  assert.equal((await deleteBrowserAccount(connection, resumed, 'DELETE')).stage, 'completed');
  assert.equal(connection.currentUser, null);
  assert.equal(profiles.has(ownerPath), false);
  assert.equal(docs.has(ownerPath + '/transactions/owned'), false);
  assert.equal(loadAccountDeletionJournal(deletingUid), null);
  assert.equal(isBrowserAccountDeletionPaused(deletingUid), true);
  assert.equal(await repo.getGroup('unrelated-offline-group').then(group => group?.name), 'Offline');
  assert.equal(profiles.get(otherPath), otherProfile);
  assert.ok(docs.has(otherPath + '/transactions/other'));
  assert.equal(local.get('finsync_account_deletion_journal:' + otherUid), otherJournal);
  assert.equal(local.get(browserTheme), 'dark');
  assert.equal(session.get('unrelated-invitation'), 'do not erase');
  assert.equal(loadRegisteredProfileCache(otherUid)?.email, otherProfile.email);
  assert.ok(actions.indexOf('delete:' + ownerPath) < actions.indexOf('auth-delete'));
  await repo.close();
});

test('the per-account lock rejects duplicate submissions and serializes conflicting profile writes', async () => {
  const uid = 'duplicate-operation-user';
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  const changes: string[] = [];
  const unsubscribe = subscribeToBrowserAccountDeletion(changed => { changes.push(changed); });
  const run = withBrowserAccountDeletion(uid, async () => {
    assert.equal(isBrowserAccountDeletionPaused(uid), true);
    await waiting;
    throw new Error('cancelled');
  });
  await assert.rejects(withBrowserAccountDeletion(uid, async () => ({ stage: 'completed' })), /already running/);
  await assert.rejects(withBrowserProfileWrite(uid, async () => 'wrote'), /another tab/);
  assert.equal(await withBrowserProfileWrite('unaffected-user', async () => 'wrote'), 'wrote');
  finish();
  await assert.rejects(run, /cancelled/);
  assert.equal(isBrowserAccountDeletionPaused(uid), false);
  assert.deepEqual(changes, [uid, uid]);

  storage(local).setItem('finsync_web_account_deletion:' + uid, 'running');
  assert.equal(isBrowserAccountDeletionPaused(uid), true);
  await releaseInterruptedDeletionMarker(uid);
  assert.equal(isBrowserAccountDeletionPaused(uid), false);
  unsubscribe();
});

test('browser execution awaits a settled individual departure and a last-member closure before deleting the profile', async t => {
  reset();
  const uid = 'browser-group-owner';
  const owner = googleUser(uid, ownerEmail);
  setUser(owner);
  const path = 'users/' + uid;
  profiles.set(path, profiles.get(ownerPath)!);
  const account = await verifyBrowserDeletionAccount(connection, owner);
  const repo = getGlobalGroupRepository();
  t.after(() => repo.close());
  const now = Date.now();
  repo.setActiveAccountKey('account:' + uid);
  const actor = { localIdentityId: uid, authenticatedUploaderUid: uid, deviceId: 'test' };
  const departure = 'browser-shared-departure';
  const closure = 'browser-last-closure';

  for (const groupId of [departure, closure]) {
    await repo.createGroup({ id: groupId, name: groupId, currency: 'INR', publicationState: 'published',
      createdAt: now, updatedAt: now }, actor);
    const roster = groupId === departure
      ? [{ member: 'b', uid: otherUid }, { member: 'c', uid: 'browser-group-peer' }]
      : [{ member: 'b', uid: null }];
    for (const entry of [{ member: 'self', uid }, ...roster]) {
      await repo.createMember({ id: groupId + '-' + entry.member, groupId, displayName: entry.member,
        role: entry.member === 'self' ? 'admin' : 'member', status: entry.uid ? 'active' : 'pending',
        accountUid: entry.uid, createdAt: now, updatedAt: now }, actor);
    }
    const payer = groupId === departure ? 'b' : 'self';
    const debtor = groupId === departure ? 'c' : 'b';
    await repo.createExpense({
      expense: { id: groupId + '-expense', groupId, title: 'Meal', amountPaise: 801, currency: 'INR',
        splitMode: 'equal', date: '2026-11-27', createdAt: now, updatedAt: now },
      payers: [{ memberId: groupId + '-' + payer, displayName: payer, amountPaise: 801 }],
      splits: [{ memberId: groupId + '-' + debtor, displayName: debtor, amountPaise: 801 }],
    }, actor);
    activeGroups.add(groupId);
  }
  assert.equal((await deleteBrowserAccount(connection, account, 'DELETE')).stage, 'completed');
  assert.equal(connection.currentUser, null);
  assert.deepEqual(actions.filter(action => /^(departed|closed|terminal-cleanup|delete:users\/browser-group-owner|auth-delete)/.test(action)),
    ['departed:' + departure, 'closed:' + closure, 'terminal-cleanup:' + closure, 'delete:' + path, 'auth-delete']);
  assert.equal(activeGroups.size, 0);
  assert.ok(await repo.isGroupTombstoned(closure, 'account:' + uid));
});
