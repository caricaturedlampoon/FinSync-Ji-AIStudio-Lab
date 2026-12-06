import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectAuthEmulator, deleteUser, getAuth, GoogleAuthProvider, reauthenticateWithCredential, signInWithCredential } from 'firebase/auth';
import { collection, connectFirestoreEmulator, doc, getDocFromServer, getDocsFromServer, getFirestore, limit, query, setDoc, terminate } from 'firebase/firestore';
import { IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';
import { executeSequencedGroupClosure } from '../../groupExpenseRepository/groupDeletion';
import { executeResumableAccountDeletion, loadAccountDeletionJournal, type StorageLike } from './accountLifecycle';
import { initiateLastMemberCloudClosure } from './cloudGroupDeletion';
import { publishExpenseOperation } from './expensePublication';
import { publishGroupRelatedOperation } from './groupPublication';
import { runOutboxCycle } from './outboxWorker';

const projectId = 'demo-finsync-account-deletion';
if (process.env.GCLOUD_PROJECT !== projectId ||
    process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8085' ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST !== '127.0.0.1:9099') {
  throw new Error('Run this test only against the isolated FinSync account deletion emulators.');
}

test('in-app deletion closes a last-member shared group, clears owned Firestore data and deletes only the current Auth user', { timeout: 70_000 }, async t => {
  async function newAccount(label: string) {
    const key = crypto.randomUUID();
    const app = initializeApp({ projectId, apiKey: 'emulator-only', appId: '1:123:web:demo' }, key);
    const auth = getAuth(app);
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    const db = getFirestore(app);
    connectFirestoreEmulator(db, '127.0.0.1', 8085);
    t.after(async () => { await terminate(db); await deleteApp(app); });
    const email = label + '@example.test';
    const credential = GoogleAuthProvider.credential(JSON.stringify({
      sub: key, email, email_verified: true, name: label,
    }));
    const { user } = await signInWithCredential(auth, credential);
    const profile = doc(db, 'users', user.uid);
    await setDoc(profile, {
      uid: user.uid, email, emailVerified: true, displayName: label,
      mobile: '9876543210', registrationCompleted: true,
    });
    const personalRecord = doc(profile, 'transactions', 'owned-transaction');
    await setDoc(personalRecord, { amount: 50 });
    return { auth, db, user, credential, profile, personalRecord };
  }

  const owner = await newAccount('deleting-owner');
  const other = await newAccount('remaining-user');
  const { user, db, auth } = owner;
  const uid = user.uid;
  const personalCollections = ['accounts', 'categories', 'transactions', 'holdings', 'debts', 'recurring', 'budget'];
  const permissionDenied = { code: 'permission-denied' };
  for (const sub of personalCollections) {
    const child = collection(owner.profile, sub);
    await setDoc(doc(child, 'fixture'), { amount: 50 });
    assert.ok((await getDocsFromServer(query(child, limit(100)))).size > 0);
    await assert.rejects(
      getDocsFromServer(query(collection(other.db, 'users', uid, sub), limit(100))),
      permissionDenied,
    );
  }
  await assert.rejects(getDocsFromServer(collection(owner.profile, 'transactions')), permissionDenied);
  await assert.rejects(getDocsFromServer(query(collection(owner.profile, 'transactions'), limit(101))), permissionDenied);
  const accountKey = `account:${uid}`;
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  t.after(() => repo.close());
  repo.setActiveAccountKey(accountKey);
  const groupId = 'deletion_' + crypto.randomUUID().replaceAll('-', '');
  const groupRef = doc(db, 'groups', groupId);
  const now = Date.now();
  const actor = { localIdentityId: uid, authenticatedUploaderUid: uid, deviceId: 'emulator' };
  const ownerId = 'm_' + uid;
  await repo.createGroupWithAdminMember(
    { id: groupId, name: 'Account closure trip', currency: 'INR', createdAt: now, updatedAt: now },
    { id: ownerId, groupId, displayName: 'Owner', role: 'admin', status: 'active', accountUid: uid, createdAt: now, updatedAt: now },
    actor,
  );
  await repo.createMember({
    id: 'pending_guest', groupId, displayName: 'Pending guest', role: 'member',
    status: 'pending', accountUid: null, createdAt: now, updatedAt: now,
  }, actor);
  await repo.requestGroupPublication(groupId, uid, {
    inviteToken: 'token' + groupId.replaceAll('_', ''), accessCode: 'F' + groupId.slice(-7).toUpperCase(),
  });
  const flush = async () => {
    while (await runOutboxCycle(repo, uid, async op => {
      if (op.entityKind === 'expense') await publishExpenseOperation(db, op);
      else await publishGroupRelatedOperation(db, op, (await repo.getGroup(groupId))?.publicationIntent);
      await repo.acknowledgeOutboxOperation({
        operationId: op.id, acknowledgementId: op.id, leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken!,
      });
    }, undefined, undefined, groupId)) { /* Flush all applicable operations. */ }
    const outbox = await repo.getCloudOutboxDetails(uid, groupId);
    assert.equal(outbox.pendingCount + outbox.failedCount, 0, outbox.lastError);
  };
  await flush();
  assert.deepEqual((await getDocFromServer(groupRef)).get('memberUIDs'), [uid]);
  await repo.createExpense({
    expense: { id: 'outstanding', groupId, title: 'Unpaid allocation', currency: 'INR', amountPaise: 300,
      splitMode: 'equal', date: '2026-11-27', createdAt: now, updatedAt: now },
    payers: [{ memberId: ownerId, displayName: 'Owner', amountPaise: 300 }],
    splits: [{ memberId: 'pending_guest', displayName: 'Pending guest', amountPaise: 300 }],
  }, actor);
  const storageMap = new Map<string, string>();
  const storage: StorageLike = {
    getItem: key => storageMap.get(key) ?? null,
    setItem: (key, value) => { storageMap.set(key, value); },
    removeItem: key => { storageMap.delete(key); },
  };
  const phases: string[] = [];
  const result = await executeResumableAccountDeletion({
    repo, uid, accountKey, auth, db, storage, confirmation: 'DELETE',
    clearLocalState: async () => { phases.push('local'); },
    completeSharedGroup: async id => {
      assert.equal(id, groupId);
      await executeSequencedGroupClosure({
        repo, groupId, accountKey, actorUid: uid, actor, accountUid: uid, mode: 'keep_ledger',
        cloudDeletionEnabled: true,
        syncGroupOutbox: flush,
        confirmCloudClosure: async () => {
          assert.equal((await getDocFromServer(doc(groupRef, 'expenses', 'outstanding'))).get('amountPaise'), 300);
          assert.equal((await getDocsFromServer(collection(groupRef, 'settlements'))).empty, true);
          const closed = await initiateLastMemberCloudClosure(db, { groupId, uid, opId: groupId, repo });
          return { ok: closed.status === 'terminal', reason: closed.reason };
        },
        applyPersonalLedgerDeletion: async ({ mode }) => { assert.equal(mode, 'keep_ledger'); },
      });
      phases.push('closed');
    },
    deps: {
      reauthenticate: async current => {
        const result = await reauthenticateWithCredential(current, owner.credential);
        assert.equal(result.user.uid, uid);
        phases.push('reauth');
      },
      flushSharedGroup: async id => { assert.equal(id, groupId); await flush(); },
      syncSharedGroup: async id => {
        const group = await getDocFromServer(doc(db, 'groups', id));
        assert.deepEqual(group.get('memberUIDs'), [uid]);
        assert.equal((await repo.getCloudOutboxDetails(uid, id)).pendingCount, 0);
      },
      deleteAuthAccount: async current => {
        assert.equal((await getDocFromServer(owner.profile)).exists(), false);
        assert.equal((await getDocFromServer(owner.personalRecord)).exists(), false);
        for (const sub of personalCollections) {
          assert.equal((await getDocsFromServer(query(collection(owner.profile, sub), limit(100)))).empty, true);
        }
        assert.equal((await getDocFromServer(groupRef)).get('cleanupStatus'), 'cleanup_complete');
        await deleteUser(current);
        phases.push('auth');
      },
    },
  });
  assert.equal(result.stage, 'completed');
  assert.equal(auth.currentUser, null);
  assert.equal(other.auth.currentUser?.uid, other.user.uid);
  assert.equal((await getDocFromServer(other.personalRecord)).exists(), true);
  assert.equal((await getDocFromServer(other.profile)).exists(), true);
  assert.equal(loadAccountDeletionJournal(uid, storage), null);
  assert.deepEqual(phases, ['reauth', 'closed', 'local', 'auth']);
});
