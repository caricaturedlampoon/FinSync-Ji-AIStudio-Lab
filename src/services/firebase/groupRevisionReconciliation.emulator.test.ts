import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential } from 'firebase/auth';
import {
  collection, connectFirestoreEmulator, disableNetwork, doc, enableNetwork, getDocFromServer, getDocsFromServer,
  getFirestore, setDoc, terminate, updateDoc, type Firestore,
} from 'firebase/firestore';
import { IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';
import type { OutboxOperation } from '../../groupExpenseRepository/domain';
import { persistDiscoveredGroup } from '../../hooks/groupExpenseUiRepository';
import { claimConstantInvitation } from './constantInvitation';
import { decodeMemberDocument } from './groupPublication';
import { publishExpenseOperation } from './expensePublication';
import { publishGroupRelatedOperation } from './groupPublication';
import { runOutboxCycle } from './outboxWorker';
import { reconcileGroupFromServer } from './groupRevisionReconciliation';
import { synchronizeGroupManually } from './manualGroupSync';
import { loadExpenseAncestorProofs } from './expenseWire';
import { discoverRegisteredMemberExact } from './memberDiscovery';

const projectId = 'demo-finsync-isolated';
if (process.env.GCLOUD_PROJECT !== projectId || process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8085' ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST !== '127.0.0.1:9099') {
  throw new Error('Emulator-only guard: run with demo-finsync-isolated and loopback Auth/Firestore emulators.');
}

test('two authenticated clients reconcile financial revisions; manual sync works with an empty receiver outbox', { timeout: 120_000 }, async t => {
  const suffix = crypto.randomUUID().replaceAll('-', '');
  const groupId = `revision_verify_${suffix}`;
  const inviteToken = `fixturegoa${suffix.slice(0, 20)}`;
  const apps: Array<ReturnType<typeof initializeApp>> = [];
  const dbs: Firestore[] = [];
  const repos: IndexedDbGroupExpenseRepository[] = [];
  const makeClient = async (label: string) => {
    const app = initializeApp({ projectId, apiKey: 'fake-api-key', appId: '1:123:web:revision-test' }, `revision-${label}-${crypto.randomUUID()}`);
    apps.push(app);
    const auth = getAuth(app);
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    const db = getFirestore(app);
    connectFirestoreEmulator(db, '127.0.0.1', 8085);
    dbs.push(db);
    const email = `${label}.${suffix}@example.test`;
    const result = await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({
      sub: `${label}.${suffix}`, email, email_verified: true, name: label,
    })));
    await setDoc(doc(db, 'users', result.user.uid), {
      uid: result.user.uid, email, emailVerified: true, displayName: label,
      mobile: '9876543210', registrationCompleted: true,
    });
    const repo = new IndexedDbGroupExpenseRepository({ databaseName: `revision-${label}-${suffix}` });
    repos.push(repo);
    await repo.initialize();
    repo.setActiveAccountKey(`account:${result.user.uid}`);
    return { app, auth, db, uid: result.user.uid, email, repo, name: label };
  };
  const dependencies = (client: Awaited<ReturnType<typeof makeClient>>) => ({
    db: client.db,
    repo: client.repo,
    currentUid: () => client.auth.currentUser?.uid ?? null,
    online: () => true,
    validateSession: async (uid: string) => {
      assert.equal(client.auth.currentUser?.uid, uid);
      const profile = await getDocFromServer(doc(client.db, 'users', uid));
      assert.equal(profile.get('registrationCompleted'), true);
      assert.equal(profile.get('emailVerified'), true);
    },
  });
  const flush = async (client: Awaited<ReturnType<typeof makeClient>>) => {
    let pushed = 0;
    const publish = async (operation: OutboxOperation) => {
      if (operation.entityKind === 'expense') await publishExpenseOperation(client.db, operation);
      else await publishGroupRelatedOperation(client.db, operation, (await client.repo.getGroup(groupId))?.publicationIntent);
      await client.repo.acknowledgeOutboxOperation({
        operationId: operation.id, acknowledgementId: `ack-${operation.id}`,
        leaseOwner: operation.leaseOwner!, leaseToken: operation.leaseToken!,
      });
    };
    for (let attempt = 0; attempt < 80; attempt++) {
      const count = await runOutboxCycle(client.repo, client.uid, publish, undefined, undefined, groupId);
      pushed += count;
      if (!count) return pushed;
    }
    throw new Error('Emulator outbox did not drain.');
  };
  const expense = async (client: Awaited<ReturnType<typeof makeClient>>, id: string, otherMemberId: string, otherName: string) => {
    const self = client.name === 'owner' ? { memberId: 'A', displayName: 'Owner' } : { memberId: 'B', displayName: 'Bob' };
    return client.repo.createExpense({
      expense: { id, groupId, title: id, amountPaise: 137, currency: 'INR', splitMode: 'exact', date: '2026-12-02', createdAt: Date.now(), updatedAt: Date.now() },
      payers: [{ ...self, amountPaise: 137 }],
      splits: [{ memberId: otherMemberId, displayName: otherName, amountPaise: 137 }],
    }, { localIdentityId: client.uid, authenticatedUploaderUid: client.uid, actorMemberId: self.memberId, deviceId: `emulator-${client.name}`, createdAt: Date.now() });
  };

  try {
    const owner = await makeClient('owner');
    const bob = await makeClient('bob');
    const ownerReplica = await makeClient('owner');
    assert.equal(ownerReplica.uid, owner.uid, 'two independent Auth instances use the same UID');
    assert.notEqual(ownerReplica.repo, owner.repo);
    assert.notEqual(ownerReplica.db, owner.db);

    const createdAt = Date.now();
    const ownerActor = { localIdentityId: owner.uid, authenticatedUploaderUid: owner.uid, actorMemberId: 'A', deviceId: 'emulator-owner', createdAt };
    await owner.repo.createGroupWithAdminMember(
      { id: groupId, name: 'Revision verification', currency: 'INR', createdAt, updatedAt: createdAt },
      { id: 'A', groupId, displayName: 'Owner', role: 'admin', status: 'active', accountUid: owner.uid, email: owner.email, createdAt, updatedAt: createdAt },
      ownerActor,
    );
    await owner.repo.createMember({
      id: 'B', groupId, displayName: 'Bob', email: bob.email, phone: '9123456789', role: 'member', status: 'pending', accountUid: null,
      createdAt, updatedAt: createdAt,
    }, ownerActor);
    await owner.repo.requestGroupPublication(groupId, owner.uid, { inviteToken, accessCode: `REV${suffix.slice(0, 5).toUpperCase()}` });
    assert.ok(await flush(owner) > 0, 'group and invitation publish through the existing outbox worker');
    const publishedRoot = await getDocFromServer(doc(owner.db, 'groups', groupId));
    t.diagnostic(`Published root token/status: ${String(publishedRoot.get('inviteToken'))}/${String(publishedRoot.get('inviteTokenStatus'))}; pending outbox: ${JSON.stringify((await owner.repo.listPendingOutbox({ limit: 50 })).items.map(op => ({ kind: op.operationKind, status: op.status, error: op.lastError })))}`);
    assert.equal(publishedRoot.get('inviteToken'), inviteToken, 'the published group exposes the selected invite token');
    assert.equal((await getDocFromServer(doc(owner.db, 'groupAccessCredentials', inviteToken))).exists(), true,
      'the existing outbox worker published the matching active credential');
    await persistDiscoveredGroup(ownerReplica.repo, groupId, { ...publishedRoot.data(), id: groupId }, `account:${ownerReplica.uid}`);
    for (const row of (await getDocsFromServer(collection(doc(ownerReplica.db, 'groups', groupId), 'members'))).docs) {
      await ownerReplica.repo.applyRemoteRecord({
        ...await decodeMemberDocument(groupId, row.id, row.data()), acceptVerifiedSharedHead: true,
      });
    }
    await ownerReplica.repo.setFinancialSyncCheckpoint(groupId, 0, `account:${ownerReplica.uid}`);
    assert.equal((await ownerReplica.repo.listMembers(groupId, { limit: 10 })).items.find(row => row.id === 'B')?.status, 'pending');
    await claimConstantInvitation(bob.db, { kind: 'link', key: inviteToken }, groupId, {
      uid: bob.uid, email: bob.email, displayName: 'Bob', mobile: '9876543210',
    }, 'B');
    const claimedHead = (await getDocFromServer(doc(bob.db, 'groups', groupId, 'members', 'B'))).data()!;
    assert.equal(claimedHead.phone, '9123456789', 'binding preserves the digest-covered pending phone');
    assert.equal(claimedHead.uid, bob.uid);
    assert.equal(claimedHead.accountUid, bob.uid);
    assert.equal((await getDocFromServer(doc(bob.db, 'users', bob.uid))).get('mobile'), '9876543210',
      'registered profile mobile remains separate from the shared member slot');
    assert.equal((await decodeMemberDocument(groupId, 'B', claimedHead)).verifiedInvitationBinding, true);
    const discovered = discoverRegisteredMemberExact({
      query: '9123456789', contacts: [], members: [{
        memberId: 'B', uid: bob.uid, displayName: 'Bob', email: bob.email, phone: claimedHead.phone,
        role: 'member', status: 'active', joinedAt: createdAt,
      }],
    });
    assert.equal(discovered.status, 'matched');
    if (discovered.status === 'matched') assert.equal(discovered.candidate.uid, bob.uid);

    const hydrateMembers = async (client: Awaited<ReturnType<typeof makeClient>>) => {
      const root = await getDocFromServer(doc(client.db, 'groups', groupId));
      await persistDiscoveredGroup(client.repo, groupId, { ...root.data(), id: groupId }, `account:${client.uid}`);
      const memberRows = await getDocsFromServer(collection(doc(client.db, 'groups', groupId), 'members'));
      for (const row of memberRows.docs) {
        const record = await decodeMemberDocument(groupId, row.id, row.data());
        if (record.requireVerifiedCausality && record.parentOperationIds?.length) {
          const known = await client.repo.getFinancialKnownOperationIds(groupId, row.id, 'member');
          record.ancestorProofs = await loadExpenseAncestorProofs(record, known, async operationId =>
            (await getDocFromServer(doc(client.db, 'groups', groupId, 'operationReceipts', operationId))).data());
        }
        await client.repo.applyRemoteRecord({ ...record, acceptVerifiedSharedHead: true });
      }
    };
    await hydrateMembers(owner);
    await hydrateMembers(bob);
    for (const client of [owner, bob, ownerReplica]) {
      const initial = await reconcileGroupFromServer(groupId, client.uid, dependencies(client));
      assert.ok(initial.status === 'synchronized' || initial.status === 'already_synced');
      assert.equal(await client.repo.getFinancialSyncCheckpoint(groupId), 0);
    }
    const caughtUp = (await ownerReplica.repo.listMembers(groupId, { limit: 10 })).items.find(row => row.id === 'B');
    assert.equal(caughtUp?.status, 'active', 'unchanged financial revision still recovers the missed binding');
    assert.equal(caughtUp?.accountUid, bob.uid);

    const baseRevision = (await getDocFromServer(doc(owner.db, 'groups', groupId))).get('financialRevision') ?? 0;
    await expense(owner, 'owner_expense', 'B', 'Bob');
    assert.equal(await flush(owner), 1);
    const firstRoot = await getDocFromServer(doc(owner.db, 'groups', groupId));
    assert.equal(firstRoot.get('financialRevision'), baseRevision + 1);
    const firstReceipt = (await getDocsFromServer(collection(doc(owner.db, 'groups', groupId), 'operationReceipts'))).docs
      .map(row => row.data()).find(row => row.entityId === 'owner_expense');
    assert.equal(firstReceipt?.financialRevision, baseRevision + 1);
    assert.equal((await bob.repo.listPendingOutbox({ limit: 20 })).items.length, 0, 'receiver outbox is empty');

    const manualInbound = await synchronizeGroupManually(groupId, bob.uid, async () => ({
      ok: true, pushedCount: 0, pendingCount: 0, failedCount: 0, message: 'Outbound queue checked.',
    }), dependencies(bob));
    assert.equal(manualInbound.ok, true);
    assert.equal((await bob.repo.getExpenseDetails('owner_expense'))?.expense.title, 'owner_expense');
    assert.equal(await bob.repo.getFinancialSyncCheckpoint(groupId), baseRevision + 1);

    await expense(bob, 'bob_expense', 'A', 'Owner');
    const manualOutboundAndVerify = await synchronizeGroupManually(groupId, bob.uid, async (_id, uid) => {
      assert.equal(uid, bob.uid);
      const count = await flush(bob);
      return { ok: true, pushedCount: count, pendingCount: 0, failedCount: 0, message: `Published ${count}.` };
    }, dependencies(bob));
    assert.equal(manualOutboundAndVerify.ok, true);
    const secondRoot = await getDocFromServer(doc(owner.db, 'groups', groupId));
    assert.equal(secondRoot.get('financialRevision'), baseRevision + 2);

    for (const client of [owner, ownerReplica]) {
      const result = await reconcileGroupFromServer(groupId, client.uid, dependencies(client));
      assert.ok(result.status === 'synchronized' || result.status === 'already_synced');
      assert.equal((await client.repo.getExpenseDetails('owner_expense'))?.expense.title, 'owner_expense');
      assert.equal((await client.repo.getExpenseDetails('bob_expense'))?.expense.title, 'bob_expense');
      assert.equal(await client.repo.getFinancialSyncCheckpoint(groupId), baseRevision + 2);
    }
    await assert.rejects(updateDoc(doc(owner.db, 'groups', groupId), { financialRevision: baseRevision + 3 }),
      { code: 'permission-denied' }, 'clients cannot advance the group revision without an atomic financial publication');
    assert.equal((await getDocFromServer(doc(owner.db, 'groups', groupId))).get('financialRevision'), baseRevision + 2);
    const firstReceiptId = String(firstReceipt?.operationId ?? '');
    assert.ok(firstReceiptId);
    await assert.rejects(updateDoc(doc(owner.db, 'groups', groupId, 'operationReceipts', firstReceiptId), {
      financialRevision: baseRevision + 3,
    }), { code: 'permission-denied' }, 'published revision receipts cannot be forged or restamped');

    // Exercise revision reconciliation for edits, deletion, both settlement classes, and removal.
    // OwnerReplica is an independent local cache with the same authenticated UID.
    let expectedRevision = baseRevision + 2;
    const publishRevision = async (operationId: string, entityId: string, client = owner) => {
      const before = expectedRevision;
      assert.equal(await flush(client), 1);
      expectedRevision++;
      const root = await getDocFromServer(doc(owner.db, 'groups', groupId));
      assert.equal(root.get('financialRevision'), expectedRevision, `${operationId} advances the root once`);
      const receipt = await getDocFromServer(doc(owner.db, 'groups', groupId, 'operationReceipts', operationId));
      assert.equal(receipt.get('financialRevision'), expectedRevision);
      assert.equal(receipt.get('entityId'), entityId);
      assert.equal(receipt.get('operationId'), operationId);
      return before;
    };
    const catchUp = async (previous: number) => {
      const result = await reconcileGroupFromServer(groupId, ownerReplica.uid, dependencies(ownerReplica));
      assert.equal(result.status, 'synchronized');
      assert.equal(result.localRevision, expectedRevision);
      assert.equal(await ownerReplica.repo.getFinancialSyncCheckpoint(groupId), expectedRevision);
      assert.ok(expectedRevision > previous);
    };

    const edited = await owner.repo.updateExpense('owner_expense', { title: 'Edited expense', amountPaise: 140 },
      [{ memberId: 'A', displayName: 'Owner', amountPaise: 140 }],
      [{ memberId: 'B', displayName: 'Bob', amountPaise: 140 }], { ...ownerActor, createdAt: Date.now() });
    let previous = await publishRevision(edited.expense.causalHeadOperationIds[0], 'owner_expense');
    await catchUp(previous);
    assert.equal((await ownerReplica.repo.getExpenseDetails('owner_expense'))?.expense.title, 'Edited expense');
    assert.equal((await ownerReplica.repo.getExpenseDetails('owner_expense'))?.expense.amountPaise, 140);

    const deleted = await owner.repo.deleteExpense('owner_expense', { ...ownerActor, createdAt: Date.now() });
    previous = await publishRevision(deleted.causalHeadOperationIds[0], 'owner_expense');
    await catchUp(previous);
    assert.ok((await ownerReplica.repo.getExpenseDetails('owner_expense'))?.expense.deletedAt);
    assert.equal((await ownerReplica.repo.listExpenses(groupId, { limit: 20 })).items.filter(row => row.id === 'owner_expense').length, 1,
      'deletion is represented by one tombstoned financial head');

    const cash = await owner.repo.createSettlement({
      id: 'cash_revision', groupId, payerMemberId: 'A', receiverMemberId: 'B', amountPaise: 1,
      currency: 'INR', status: 'confirmed', createdAt: Date.now(), updatedAt: Date.now(),
    }, { ...ownerActor, createdAt: Date.now() });
    previous = await publishRevision(cash.causalHeadOperationIds[0], cash.id);
    await catchUp(previous);
    assert.equal((await ownerReplica.repo.getSettlement(cash.id))?.status, 'confirmed');

    const nonCash = await owner.repo.createSettlement({
      id: 'noncash_revision', groupId, payerMemberId: 'A', receiverMemberId: 'B', amountPaise: 136,
      currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment',
      createdAt: Date.now(), updatedAt: Date.now(),
    }, { ...ownerActor, createdAt: Date.now(), groupPaymentIntent: {
      accountId: 'acc_debt_ledger', debtLedgerAdjustment: { counterpartyMemberId: 'B', debtId: 'revision-debt' },
    } });
    previous = await publishRevision(nonCash.causalHeadOperationIds[0], nonCash.id);
    await catchUp(previous);
    assert.equal((await ownerReplica.repo.getSettlement(nonCash.id))?.classification, 'non_cash_adjustment');
    assert.equal((await ownerReplica.repo.getSettlement(nonCash.id))?.amountPaise, 136);

    const removal = await owner.repo.removeMember(groupId, 'B', { ...ownerActor, createdAt: Date.now() });
    previous = await publishRevision(removal.causalHeadOperationIds[0], 'B');
    await catchUp(previous);
    assert.equal((await ownerReplica.repo.listMembers(groupId, { limit: 20 })).items.find(row => row.id === 'B')?.status, 'removed');

    // A Firestore disconnect leaves the mutation durably in IndexedDB; reconnect and retry publishes once.
    await disableNetwork(owner.db);
    const offlineExpense = await owner.repo.createExpense({
      expense: { id: 'offline_revision', groupId, title: 'Queued offline', amountPaise: 5, currency: 'INR',
        splitMode: 'exact', date: '2026-12-02', createdAt: Date.now(), updatedAt: Date.now() },
      payers: [{ memberId: 'A', displayName: 'Owner', amountPaise: 5 }],
      splits: [{ memberId: 'A', displayName: 'Owner', amountPaise: 5 }],
    }, ownerActor);
    const offlineOperationId = offlineExpense.expense.causalHeadOperationIds[0];
    try {
      assert.ok((await owner.repo.listPendingOutbox({ limit: 20 })).items.some(op => op.id === offlineOperationId),
        'offline mutation remains durably queued');
      assert.equal((await getDocFromServer(doc(ownerReplica.db, 'groups', groupId))).get('financialRevision'), expectedRevision,
        'a disconnected Firestore client did not publish the operation');
    } finally { await enableNetwork(owner.db); }
    previous = expectedRevision;
    await publishRevision(offlineOperationId, 'offline_revision');
    await catchUp(previous);
    assert.equal((await ownerReplica.repo.getExpenseDetails('offline_revision'))?.expense.title, 'Queued offline');

    // Inject a local persistence interruption: checkpoint must stay put; retry converges idempotently.
    const retryExpense = await expense(owner, 'retry_revision', 'A', 'Owner');
    previous = expectedRevision;
    await publishRevision(retryExpense.expense.causalHeadOperationIds[0], 'retry_revision');
    const checkpointBeforeInterrupt = await ownerReplica.repo.getFinancialSyncCheckpoint(groupId);
    const applyRemote = ownerReplica.repo.applyRemoteRecord.bind(ownerReplica.repo);
    let interrupted = false;
    ownerReplica.repo.applyRemoteRecord = async (...args: Parameters<typeof ownerReplica.repo.applyRemoteRecord>) => {
      if (!interrupted) { interrupted = true; throw new Error('injected local reconciliation interruption'); }
      return applyRemote(...args);
    };
    const failedRecovery = await reconcileGroupFromServer(groupId, ownerReplica.uid, dependencies(ownerReplica));
    assert.equal(failedRecovery.status, 'failed');
    assert.equal(await ownerReplica.repo.getFinancialSyncCheckpoint(groupId), checkpointBeforeInterrupt,
      'failed local persistence never advances the checkpoint');
    ownerReplica.repo.applyRemoteRecord = applyRemote;
    await catchUp(previous);
    const alreadyCaughtUp = await reconcileGroupFromServer(groupId, ownerReplica.uid, dependencies(ownerReplica));
    assert.equal(alreadyCaughtUp.status, 'already_synced', 'retry after successful persistence does not reapply financial changes');
    assert.equal(await ownerReplica.repo.getFinancialSyncCheckpoint(groupId), expectedRevision);
    assert.equal((await ownerReplica.repo.getExpenseDetails('retry_revision'))?.expense.title, 'retry_revision');
    assert.equal((await ownerReplica.repo.listExpenses(groupId, { limit: 50 })).items.filter(row => row.id === 'retry_revision').length, 1,
      'retry after interruption leaves one local financial entity');

    // Publish during a local apply. The first pass must detect the moved root and retry to the new head.
    const concurrentTrigger = await expense(owner, 'concurrent_revision', 'A', 'Owner');
    const concurrentId = concurrentTrigger.expense.causalHeadOperationIds[0];
    await publishRevision(concurrentId, 'concurrent_revision');
    const late = await expense(owner, 'late_revision', 'A', 'Owner');
    const lateId = late.expense.causalHeadOperationIds[0];
    const normalApply = ownerReplica.repo.applyRemoteRecord.bind(ownerReplica.repo);
    let concurrentPublished = false;
    ownerReplica.repo.applyRemoteRecord = async (...args: Parameters<typeof ownerReplica.repo.applyRemoteRecord>) => {
      if (!concurrentPublished) {
        concurrentPublished = true;
        await flush(owner);
        expectedRevision++;
      }
      return normalApply(...args);
    };
    const beforeConcurrentCatchup = expectedRevision;
    // The pending `late_revision` was not yet published when target was captured; publish from the apply hook.
    const resultDuringWrite = await reconcileGroupFromServer(groupId, ownerReplica.uid, dependencies(ownerReplica));
    ownerReplica.repo.applyRemoteRecord = normalApply;
    assert.equal(resultDuringWrite.status, 'synchronized');
    assert.equal(concurrentPublished, true);
    assert.equal((await getDocFromServer(doc(owner.db, 'groups', groupId, 'operationReceipts', lateId))).get('financialRevision'), expectedRevision);
    assert.equal(await ownerReplica.repo.getFinancialSyncCheckpoint(groupId), expectedRevision);
    assert.ok(expectedRevision > beforeConcurrentCatchup);
    assert.equal((await ownerReplica.repo.getExpenseDetails('late_revision'))?.expense.title, 'late_revision');

    t.diagnostic(`Emulator-only project ${projectId}; distinct UIDs and a same-UID independent repository converged across expense edits/deletions, cash/non-cash settlements, member removal, offline queue/reconnect, interrupted retry and concurrent publication.`);
  } finally {
    for (const repo of repos.reverse()) repo.close();
    for (const db of dbs.reverse()) await terminate(db).catch(() => {});
    for (const app of apps.reverse()) await deleteApp(app).catch(() => {});
  }
});
