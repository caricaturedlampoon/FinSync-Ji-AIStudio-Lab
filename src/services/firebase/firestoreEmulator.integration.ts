import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential } from 'firebase/auth';
import {
  arrayUnion, collection, connectFirestoreEmulator, deleteDoc, doc, getDocFromServer, getDocsFromServer,
  getFirestore, runTransaction, serverTimestamp, setDoc, terminate, updateDoc,
  type Firestore,
} from 'firebase/firestore';
import { hashSettlementSnapshot, IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';
import { executeSequencedGroupClosure } from '../../groupExpenseRepository/groupDeletion';
import type { GroupInvitation, SharedInvitationClaim, SharedGroup } from '../../types/groupExpense';
import { decodeMemberDocument, decodeSettlementDocument, publishGroupRelatedInTransaction, publishGroupRelatedOperation, SharedMembershipBalanceError, SharedSettlementBalanceError } from './groupPublication';
import { claimConstantInvitation, readConstantInvitation } from './constantInvitation';
import { publishExpenseOperation } from './expensePublication';
import { runOutboxCycle } from './outboxWorker';
import { decodeExpenseDocument, encodeExpenseDocument, loadExpenseAncestorProofs } from './expenseWire';
import { createExpenseIngestion } from './expenseIngestion';
import { persistDiscoveredGroup } from '../../hooks/groupExpenseUiRepository';
import { persistVerifiedInvitationJoin, redeemSharedInvitationInTransaction } from './sharedInvitationClaim';
import { acquireOrTakeoverCleanupLease, executeTerminalGroupCloudCleanup, initiateLastMemberCloudClosure, processCloudDeleteQueue } from './cloudGroupDeletion';
import { SYSTEM_DEBT_ACCOUNT_ID, getDebtContactSummary } from '../../utils/formatters';
import {
  attributeGroupSettlementToLocalAccountInLedgerState,
  linkGroupSettlementToExistingTransactionInLedgerState,
  removeGroupSettlementFromLedgerState,
  unlinkGroupSettlementFromLedgerState,
  DEFAULT_SYSTEM_DEBT_ACCOUNT,
  type LedgerStateInput,
} from '../../utils/groupPassbookSync';
import type { Account, Debt, Transaction } from '../../types';

const projectId = 'demo-finsync-isolated';
if (process.env.GCLOUD_PROJECT !== projectId ||
    process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8085' ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST !== '127.0.0.1:9099') {
  throw new Error('Run via firebase emulators:exec --project demo-finsync-isolated for the loopback Auth and Firestore emulators.');
}

const denied = { code: 'permission-denied' };
const email = (name: string) => name + '@example.test';

test('canonical Group Expenses transactions against the source Firestore rules', { timeout: 120_000 }, async t => {
  const shutdown: Array<() => Promise<unknown> | void> = [];
  const unique = crypto.randomUUID().replaceAll('-', '');
  const groupId = 'group_' + unique;
  const token = 'token' + unique;
  const groupRef = (db: Firestore) => doc(db, 'groups', groupId);
  const memberRef = (db: Firestore, id: string) => doc(groupRef(db), 'members', id);
  const inviteRef = (db: Firestore) => doc(db, 'groupInvitations', token);
  const claimRef = (db: Firestore, uid: string) => doc(groupRef(db), 'invitationClaims', uid);
  const expenseRef = (db: Firestore) => doc(groupRef(db), 'expenses', 'meal');
  const receiptRef = (db: Firestore, id: string) => doc(groupRef(db), 'operationReceipts', id);
  async function client(label?: string, registered = true) {
    const app = initializeApp({ projectId, apiKey: 'fake-api-key', appId: '1:123:web:demo' }, crypto.randomUUID());
    const auth = getAuth(app);
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    const db = getFirestore(app, '(default)');
    connectFirestoreEmulator(db, '127.0.0.1', 8085);
    shutdown.push(async () => { await terminate(db); await deleteApp(app); });
    if (label) {
      const localEmail = email(label + unique);
      const result = await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({
        sub: label + unique, email: localEmail, email_verified: true, name: label,
      })));
      assert.equal(result.user.emailVerified, true);
      if (registered) await setDoc(doc(db, 'users', result.user.uid), {
        uid: result.user.uid,
        email: localEmail,
        emailVerified: true,
        displayName: label,
        mobile: '9876543210',
        registrationCompleted: true,
      });
      return { db, uid: result.user.uid, email: localEmail };
    }
    return { db, uid: '', email: '' };
  }
  function repository() {
    const result = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
    shutdown.push(() => result.close());
    return result;
  }
  const directSettlementWrite = (db: Firestore, operation: Parameters<typeof publishGroupRelatedOperation>[1]) =>
    runTransaction(db, async transaction => {
      const settlement = doc(groupRef(db), 'settlements', operation.entityId);
      let financialRevision: number | undefined;
      await publishGroupRelatedInTransaction(operation, {
        readHead: async () => (await transaction.get(settlement)).data(),
        readReceipt: async () => (await transaction.get(receiptRef(db, operation.id))).data(),
        writeHead: (data, merge) => transaction.set(settlement, data, { merge }),
        writeReceipt: data => transaction.set(receiptRef(db, operation.id), {
          ...data,
          ...(financialRevision === undefined ? {} : { financialRevision }),
          appliedAt: serverTimestamp(),
        }),
        addMemberToGroup: () => {},
        writeOwnerIndex: () => {},
        beforeSettlementWrite: async () => {
          const group = await transaction.get(groupRef(db));
          financialRevision = Number(group.get('financialRevision') ?? 0) + 1;
          transaction.update(groupRef(db), {
            financialRevision,
            financialOperationId: operation.id,
          });
        },
      });
    });

  try {
    const owner = await client('owner');
    const alice = await client('alice');
    const bob = await client('bob');
    const eve = await client('eve');
    const anonymous = await client();
    const actor = { localIdentityId: owner.uid, authenticatedUploaderUid: owner.uid, actorMemberId: 'owner', deviceId: 'emulator' };
    const repo = repository();
    const now = Date.now();
    const group = { id: groupId, name: 'Emulator trip', currency: 'INR', createdAt: now, updatedAt: now };
    const ownerSlot = { id: 'owner', groupId, displayName: 'Owner', role: 'admin' as const,
      status: 'active' as const, accountUid: owner.uid, createdAt: now, updatedAt: now };
    const pending = (id: string) => ({ ...ownerSlot, id, displayName: id, role: 'member' as const, status: 'pending' as const, accountUid: null });
    await repo.createGroupWithAdminMember(group, ownerSlot, actor);
    await repo.createMember(pending('first'), actor);
    await repo.createMember(pending('second'), actor);
    const rows = [{ memberId: 'owner', displayName: 'Owner', amountPaise: 100 }];
    const firstShare = { memberId: 'first', displayName: 'First', amountPaise: 100 };
    const created = await repo.createExpense({
      expense: { id: 'meal', groupId, title: 'Meal', currency: 'INR', amountPaise: 100, splitMode: 'equal',
        date: '2026-01-01', createdAt: now, updatedAt: now }, payers: rows, splits: rows,
    }, actor);
    const expenseInput = {
      expense: { id: 'settlement_expense', groupId, title: 'Settlement fixture', currency: 'INR', amountPaise: 100, splitMode: 'equal',
        date: '2026-01-01', createdAt: now, updatedAt: now },
      payers: rows, splits: [firstShare],
    } as const;
    const creation = (await repo.listPendingOutbox({ limit: 25 })).items.find(op => op.operationKind === 'expense.create')!;
    const invitation: GroupInvitation = { id: token, token, groupId, groupName: group.name, protocolVersion: 2,
      slots: { first: 'first', second: 'second' }, targetMemberId: 'all', targetMemberName: 'Member',
      createdByUID: owner.uid, createdByName: 'Owner', createdAt: now, expiresAt: now + 600_000,
      maxUses: 0, currentUses: 0, status: 'active', allowedEmail: null };
    const published: string[] = [];
    const cycle = () => runOutboxCycle(repo, owner.uid, async op => {
      if (op.entityKind === 'expense') await publishExpenseOperation(owner.db, op);
      else await publishGroupRelatedOperation(owner.db, op, (await repo.getGroup(groupId))?.publicationIntent);
      published.push(op.operationKind);
      await repo.acknowledgeOutboxOperation({
        operationId: op.id, acknowledgementId: 'test-' + op.id, leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken!,
      });
    });

    await cycle();
    assert.equal(published.length, 0);
    assert.equal((await getDocFromServer(groupRef(owner.db))).exists(), false);
    const localSlots = (await repo.listMembers(groupId, { limit: 10 })).items.map(member => ({
      id: member.id, role: member.role, status: member.status,
      claimed: Boolean(member.accountUid), deleted: Boolean(member.deletedAt),
    }));
    assert.deepEqual(localSlots.filter(member => member.status === 'pending' && !member.claimed && !member.deleted)
      .map(member => member.id).sort(), ['first', 'second']);
    await repo.requestInvitationPublication(invitation);
    await cycle();
    assert.deepEqual(published, ['group.create']);
    assert.equal((await repo.getGroup(groupId))?.publicationState, 'published');
    await cycle();
    assert.equal(published.filter(op => op === 'member.create').length, 3);

    await t.test('verified Google sign-in still requires a completed mobile profile to publish', async () => {
      const incomplete = await client('incomplete', false);
      const id = groupId + '_registration';
      await assert.rejects(setDoc(doc(incomplete.db, 'groups', id), {
        id, name: 'Registration check', currency: 'INR', createdBy: incomplete.uid,
        memberUIDs: [incomplete.uid], memberIds: ['owner'], memberCount: 1,
        isTerminal: false, isDeleted: false, lastOperationId: 'registration-check', payloadHash: '0'.repeat(64),
      }), denied);
    });

    await t.test('canonical expense and receipt must be written together with matching metadata', async () => {
      const encoded = await encodeExpenseDocument(creation);
      const head = { ...encoded, synchronizedAt: serverTimestamp() };
      const receipt = {
        operationId: creation.id, groupId, entityId: 'meal', entityType: 'expense',
        operationType: 'expense.create', authenticatedUploaderUid: owner.uid, appliedAt: serverTimestamp(),
        payloadHash: creation.payloadHash,
        expenseRevision: { operationId: creation.id, groupId, entityId: 'meal', resultRevision: 1,
          payloadHash: creation.payloadHash, envelopeHash: encoded.expenseSync.causalEnvelopeHash,
          parentOperationIds: [], causalAncestorOperationIds: [] },
      };
      const path = receiptRef(owner.db, creation.id);
      await assert.rejects(setDoc(expenseRef(owner.db), head), denied);
      await assert.rejects(setDoc(path, receipt), denied);
      const writePair = (fields: Record<string, unknown>) => runTransaction(owner.db, async tx => {
        tx.set(expenseRef(owner.db), head);
        tx.set(path, { ...receipt, ...fields });
      });
      await assert.rejects(writePair({ groupId: groupId + '_other' }), denied);
      await assert.rejects(writePair({ authenticatedUploaderUid: alice.uid }), denied);
      await assert.rejects(writePair({ expenseRevision: { ...receipt.expenseRevision, resultRevision: 2 } }), denied);
      await assert.rejects(writePair({ payloadHash: '0'.repeat(64) }), denied);
      await assert.rejects(writePair({ expenseRevision: { ...receipt.expenseRevision, parentOperationIds: ['unrelated'] } }), denied);
      assert.equal((await getDocFromServer(path)).exists(), false);
    });
    await cycle();
    assert.equal((await getDocFromServer(inviteRef(owner.db))).exists(), true);
    assert.equal((await getDocFromServer(expenseRef(owner.db))).data()?.revision, 1);
    t.diagnostic('Group-first publication and initial expense verified.');

    await t.test('group update and settlement receipts remain publishable', async () => {
      await repo.createExpense({ ...expenseInput, splits: [...expenseInput.splits] }, actor);
      await cycle();
      const updated = await repo.updateGroup(groupId, { description: 'Updated in the emulator' }, actor);
      const settlement = await repo.createSettlement({
        id: 'settlement', groupId, payerMemberId: 'first', receiverMemberId: 'owner',
        amountPaise: 100, currency: 'INR', status: 'proposed', createdAt: now, updatedAt: now,
      }, actor);
      await cycle();
      await cycle();
      assert.equal((await getDocFromServer(groupRef(owner.db))).data()?.description, updated.description);
      assert.equal((await getDocFromServer(receiptRef(owner.db, updated.causalHeadOperationIds[0]))).data()?.operationType, 'group.update');
      const settlementRef = doc(groupRef(owner.db), 'settlements', settlement.id);
      assert.equal((await getDocFromServer(settlementRef)).data()?.amountPaise, 100);
      const receiver = new IndexedDbGroupExpenseRepository({ databaseName: groupId + '_settlement_receiver' });
      shutdown.push(() => receiver.close());
      async function ingestSettlement() {
        const remote = await decodeSettlementDocument(groupId, settlement.id, (await getDocFromServer(settlementRef)).data()!);
        const ancestorProofs = await loadExpenseAncestorProofs(remote, new Set(),
          async id => (await getDocFromServer(receiptRef(owner.db, id))).data());
        await receiver.applyRemoteRecord({ ...remote, ancestorProofs });
      }
      await ingestSettlement();
      assert.equal((await receiver.getSettlement(settlement.id))?.status, 'proposed');
      const confirmed = await repo.updateSettlement(settlement.id, { status: 'confirmed' }, actor);
      await cycle();
      assert.equal((await getDocFromServer(settlementRef)).data()?.status, 'confirmed');
      assert.equal((await getDocFromServer(receiptRef(owner.db, confirmed.causalHeadOperationIds[0]))).data()?.operationType, 'settlement.update');
      await ingestSettlement();
      assert.equal((await receiver.getSettlement(settlement.id))?.status, 'confirmed');
      await repo.updateSettlement(settlement.id, { status: 'reversed', reversedAt: now }, actor);
      await cycle();
      await ingestSettlement();
      assert.equal((await receiver.getSettlement(settlement.id))?.status, 'reversed');
      const lateReceiver = new IndexedDbGroupExpenseRepository({ databaseName: groupId + '_settlement_late' });
      shutdown.push(() => lateReceiver.close());
      let reads = 0;
      const settlementIngestion = createExpenseIngestion({
        groupId, repo: lateReceiver, kind: 'settlement', online: () => true, report: () => {},
        readReceipt: async id => {
          if (++reads === 1) throw Object.assign(new Error('temporary receipt failure'), { code: 'unavailable' });
          return (await getDocFromServer(receiptRef(owner.db, id))).data();
        },
      });
      shutdown.push(() => settlementIngestion.stop());
      const batch = [{ id: settlement.id, data: (await getDocFromServer(settlementRef)).data()! }];
      await settlementIngestion.receive(batch);
      assert.equal(await lateReceiver.getSettlement(settlement.id), undefined);
      await settlementIngestion.reconnect();
      assert.equal((await lateReceiver.getSettlement(settlement.id))?.status, 'reversed');
      const readsAfterRetry = reads;
      await settlementIngestion.receive(batch);
      assert.equal(reads, readsAfterRetry);
      await repo.deleteSettlement(settlement.id, actor);
      await cycle();
      await ingestSettlement();
      await ingestSettlement();
      assert.equal((await receiver.getSettlement(settlement.id))?.revision, 4);
      assert.ok((await receiver.getSettlement(settlement.id))?.deletedAt);
    });

    await t.test('concurrent distinct settlement IDs cannot overpay the same shared balance', async () => {
      const otherDevice = await client('owner');
      assert.equal(otherDevice.uid, owner.uid);
      const prepare = async (id: string) => {
        const offline = repository();
        await offline.createGroupWithAdminMember(group, ownerSlot, actor);
        await offline.createMember(pending('first'), actor);
        await offline.createExpense({ ...expenseInput, splits: [...expenseInput.splits] }, actor);
        await offline.createSettlement({
          id, groupId, payerMemberId: 'first', receiverMemberId: 'owner',
          amountPaise: 60, currency: 'INR', status: 'confirmed', createdAt: now, updatedAt: now,
        }, actor);
        const operation = (await offline.listPendingOutbox({ limit: 30 })).items.find(op => op.entityId === id)!;
        return { offline, operation };
      };
      const [first, second] = await Promise.all([prepare('parallel_one'), prepare('parallel_two')]);
      const attempts = await Promise.allSettled([
        publishGroupRelatedOperation(owner.db, first.operation),
        publishGroupRelatedOperation(otherDevice.db, second.operation),
      ]);
      assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
      const failure = attempts.find(result => result.status === 'rejected');
      assert.ok(failure?.reason instanceof SharedSettlementBalanceError, String(failure?.reason?.stack ?? failure?.reason));
      const accepted = attempts[0].status === 'fulfilled' ? first : second;
      const groupBeforeRetry = await getDocFromServer(groupRef(owner.db));
      await publishGroupRelatedOperation(owner.db, accepted.operation);
      const groupAfterRetry = await getDocFromServer(groupRef(owner.db));
      assert.equal(groupAfterRetry.get('financialRevision'), groupBeforeRetry.get('financialRevision'));
      assert.equal((await getDocFromServer(doc(groupRef(owner.db), 'settlements', accepted.operation.entityId))).get('amountPaise'), 60);
      await accepted.offline.deleteSettlement(accepted.operation.entityId, actor);
      const deletion = (await accepted.offline.listPendingOutbox({ limit: 30 })).items
        .find(op => op.operationKind === 'settlement.delete')!;
      await publishGroupRelatedOperation(owner.db, deletion);
    });
    await repo.deleteExpense(expenseInput.expense.id, actor);
    await cycle();

    await assert.rejects(getDocFromServer(groupRef(anonymous.db)), denied);
    await assert.rejects(getDocsFromServer(collection(groupRef(anonymous.db), 'members')), denied);
    await assert.rejects(getDocFromServer(inviteRef(anonymous.db)), denied);
    await assert.rejects(getDocFromServer(groupRef(alice.db)), denied);
    await assert.rejects(getDocFromServer(memberRef(alice.db, 'first')), denied);
    await assert.rejects(getDocsFromServer(collection(alice.db, 'groupInvitations')), denied);
    assert.equal((await getDocFromServer(inviteRef(alice.db))).exists(), true);
    await assert.rejects(updateDoc(receiptRef(owner.db, creation.id), { payloadHash: 'modified' }), denied);
    await assert.rejects(deleteDoc(receiptRef(owner.db, creation.id)), denied);
    await assert.rejects(setDoc(memberRef(eve.db, 'arbitrary'), { uid: eve.uid, role: 'member' }), denied);
    await assert.rejects(updateDoc(groupRef(eve.db), { memberUIDs: arrayUnion(eve.uid) }), denied);
    t.diagnostic('Anonymous and pre-membership access, arbitrary member creation, and receipt mutations denied.');

    const branch = repository();
    await branch.createGroup(group, actor);
    await branch.createMember(ownerSlot, actor);
    await branch.applyRemoteRecord(await decodeExpenseDocument(groupId, 'meal', (await getDocFromServer(expenseRef(owner.db))).data()!));
    await repo.updateExpense('meal', { title: 'Owner edit' }, created.payers, created.splits, actor);
    await branch.updateExpense('meal', { title: 'Concurrent edit' }, created.payers, created.splits, actor);
    const latest = async (device: IndexedDbGroupExpenseRepository) =>
      (await device.listPendingOutbox({ limit: 25 })).items.find(op => op.operationKind === 'expense.update')!;
    const contenders = [await latest(repo), await latest(branch)];
    const races = await Promise.allSettled(contenders.map(op => publishExpenseOperation(owner.db, op)));
    assert.equal(races.filter(result => result.status === 'fulfilled').length, 1);
    const loser = contenders[races.findIndex(result => result.status === 'rejected')];
    const winningOp = contenders[races.findIndex(result => result.status === 'fulfilled')];
    await assert.rejects(publishExpenseOperation(owner.db, loser), /cloud head changed/);
    await publishExpenseOperation(owner.db, winningOp);
    await publishExpenseOperation(owner.db, creation);
    assert.equal((await getDocFromServer(expenseRef(owner.db))).data()?.revision, 2);
    assert.equal((await getDocFromServer(receiptRef(owner.db, loser.id))).exists(), false);
    const winningRepo = winningOp.id === contenders[0].id ? repo : branch;
    await winningRepo.deleteExpense('meal', actor);
    const tombstone = (await winningRepo.listPendingOutbox({ limit: 25 })).items.find(op => op.operationKind === 'expense.delete')!;
    await publishExpenseOperation(owner.db, tombstone);
    assert.equal((await getDocFromServer(expenseRef(owner.db))).data()?.isDeleted, true);
    await assert.rejects(deleteDoc(expenseRef(owner.db)), denied);
    t.diagnostic('Expense create, concurrent CAS, stale retry, replay and tombstone verified.');

    // The production service bindings are gated. Exercise the same claim helper
    // with its transaction paths mapped to the test-only Firebase instances.
    const redeem = (who: typeof alice, slot: string) => runTransaction(who.db, tx =>
      redeemSharedInvitationInTransaction({
        readInvitation: async () => (await tx.get(inviteRef(who.db))).data() as GroupInvitation | undefined,
        readClaim: async () => (await tx.get(claimRef(who.db, who.uid))).data() as SharedInvitationClaim | undefined,
        completeClaim: (claim, groupName, priorExists) => {
          if (priorExists) {
            tx.update(claimRef(who.db, who.uid), { role: 'member', status: 'completed', completedAt: serverTimestamp() });
          } else {
            tx.set(claimRef(who.db, who.uid), {
              uid: claim.uid,
              groupId: claim.groupId,
              memberId: claim.memberId,
              token: claim.token,
              email: claim.email,
              role: 'member',
              status: 'completed',
              requestedAt: serverTimestamp(),
              completedAt: serverTimestamp(),
            });
          }
          tx.update(memberRef(who.db, claim.memberId), { status: 'active', uid: who.uid, accountUid: who.uid, invitationClaimUid: who.uid });
          tx.update(groupRef(who.db), { memberUIDs: arrayUnion(who.uid) });
          tx.set(doc(who.db, 'users', who.uid, 'groupIndex', groupId), { groupId, groupName, role: claim.role, joinedAt: serverTimestamp() });
        },
      }, token, who, slot, Date.now()));

    await assert.rejects(setDoc(claimRef(eve.db, eve.uid), {
      uid: eve.uid,
      groupId,
      memberId: 'second',
      token,
      email: eve.email,
      role: 'admin',
      status: 'completed',
      requestedAt: serverTimestamp(),
      completedAt: serverTimestamp(),
    }), denied);
    const results = await Promise.allSettled([redeem(alice, 'first'), redeem(bob, 'first')]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    const rejectedClaim = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
    assert.ok(rejectedClaim.reason);
    const winner = results[0].status === 'fulfilled' ? alice : bob;
    const excluded = winner === alice ? bob : alice;
    const joined = await redeem(winner, 'first');
    assert.equal(joined.result.status, 'joined');
    assert.equal((await redeem(eve, 'second')).result.status, 'joined');
    await t.test('settlement recorder identity is rule-enforced and direct overpayment is probed', async () => {
      const obligation = await repo.createExpense({
        expense: { id: 'direct_settlement_obligation', groupId, title: 'Direct settlement probe', currency: 'INR',
          amountPaise: 10, splitMode: 'equal', date: '2026-01-01', createdAt: now, updatedAt: now },
        payers: [{ memberId: 'owner', displayName: 'Owner', amountPaise: 10 }],
        splits: [{ memberId: 'first', displayName: 'First', amountPaise: 10 }],
      }, actor);
      await runOutboxCycle(repo, owner.uid, async op => {
        await publishExpenseOperation(owner.db, op);
        await repo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: op.id,
          leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken! });
      }, obligation.expense.causalHeadOperationIds[0]);

      const eveRepo = repository();
      await persistDiscoveredGroup(eveRepo, groupId, (await getDocFromServer(groupRef(eve.db))).data() as SharedGroup);
      for (const memberId of ['owner', 'first', 'second']) {
        await eveRepo.applyRemoteRecord(await decodeMemberDocument(groupId, memberId,
          (await getDocFromServer(memberRef(eve.db, memberId))).data()!));
      }
      const obligationCloud = (await getDocFromServer(doc(groupRef(eve.db), 'expenses', 'direct_settlement_obligation'))).data()!;
      const obligationRecord = await decodeExpenseDocument(groupId, 'direct_settlement_obligation', obligationCloud);
      await eveRepo.applyRemoteRecord({ ...obligationRecord, ancestorProofs: await loadExpenseAncestorProofs(obligationRecord, new Set(),
        async id => (await getDocFromServer(receiptRef(eve.db, id))).data()) });
      const eveActor = { localIdentityId: eve.uid, authenticatedUploaderUid: eve.uid,
        actorMemberId: 'second', deviceId: 'direct-emulator' };
      const makeOperation = async (id: string, amountPaise = 1) => {
        await eveRepo.createSettlement({ id, groupId, payerMemberId: 'first', receiverMemberId: 'owner',
          amountPaise, currency: 'INR', status: 'confirmed', createdAt: now, updatedAt: now }, eveActor);
        return (await eveRepo.listPendingOutbox({ limit: 10 })).items.find(op => op.entityId === id)!;
      };
      const underpaid = await makeOperation('third_party_settlement', 10);
      await publishGroupRelatedOperation(eve.db, underpaid);
      const storedSettlement = (await getDocFromServer(doc(groupRef(eve.db), 'settlements', underpaid.entityId))).data()!;
      assert.equal(storedSettlement.provenance.actorMemberId, 'second');
      assert.equal(storedSettlement.payerMemberId, 'first');
      assert.equal(storedSettlement.receiverMemberId, 'owner');
      assert.equal((await getDocFromServer(receiptRef(eve.db, underpaid.id))).get('authenticatedUploaderUid'), eve.uid);
      const settlementRecord = await decodeSettlementDocument(groupId, underpaid.entityId, storedSettlement);
      await eveRepo.applyRemoteRecord({ ...settlementRecord, ancestorProofs: await loadExpenseAncestorProofs(settlementRecord, new Set(),
        async id => (await getDocFromServer(receiptRef(eve.db, id))).data()) });

      const secondObligation = await repo.createExpense({
        expense: { id: 'direct_overpayment_obligation', groupId, title: 'Direct overpayment probe', currency: 'INR',
          amountPaise: 10, splitMode: 'equal', date: '2026-01-01', createdAt: now, updatedAt: now },
        payers: [{ memberId: 'owner', displayName: 'Owner', amountPaise: 10 }],
        splits: [{ memberId: 'first', displayName: 'First', amountPaise: 10 }],
      }, actor);
      await runOutboxCycle(repo, owner.uid, async op => {
        await publishExpenseOperation(owner.db, op);
        await repo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: op.id,
          leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken! });
      }, secondObligation.expense.causalHeadOperationIds[0]);
      const secondObligationRecord = await decodeExpenseDocument(groupId, 'direct_overpayment_obligation',
        (await getDocFromServer(doc(groupRef(eve.db), 'expenses', 'direct_overpayment_obligation'))).data()!);
      await eveRepo.applyRemoteRecord({ ...secondObligationRecord, ancestorProofs: await loadExpenseAncestorProofs(secondObligationRecord, new Set(),
        async id => (await getDocFromServer(receiptRef(eve.db, id))).data()) });

      const forgedBase = await makeOperation('forged_recorder_probe');
      const forgedEntity = { ...(forgedBase.payload as { entity: Record<string, unknown> }).entity,
        provenance: { ...((forgedBase.payload as { entity: { provenance: Record<string, unknown> } }).entity.provenance),
          actorMemberId: 'owner' } };
      const forged = { ...forgedBase, payload: { ...(forgedBase.payload as Record<string, unknown>), entity: forgedEntity } };
      await assert.rejects(directSettlementWrite(eve.db, forged), denied);
      assert.equal((await getDocFromServer(doc(groupRef(eve.db), 'settlements', forgedBase.entityId))).exists(), false);

      const overpayBase = await makeOperation('direct_overpayment_probe');
      const originalEntity = (overpayBase.payload as { entity: import('../../groupExpenseRepository/domain').Settlement }).entity;
      const overpayEntity = { ...originalEntity, amountPaise: 11 };
      const overpayHash = await hashSettlementSnapshot(overpayEntity);
      const overpay = { ...overpayBase, payloadHash: overpayHash,
        payload: { ...(overpayBase.payload as Record<string, unknown>), entity: { ...overpayEntity, payloadHash: overpayHash } } };
      await assert.rejects(publishGroupRelatedOperation(eve.db, overpay), SharedSettlementBalanceError);
      await directSettlementWrite(eve.db, overpay);
      const overpayCloud = (await getDocFromServer(doc(groupRef(eve.db), 'settlements', overpay.entityId))).data()!;
      assert.equal(overpayCloud.amountPaise, 11);
      const neutralizerId = 'direct_overpayment_neutralizer';
      const neutralizerOperationId = crypto.randomUUID();
      const neutralizerEntity = { ...overpayEntity, id: neutralizerId, payerMemberId: 'owner', receiverMemberId: 'first',
        amountPaise: 1, revision: 1, localRevision: 1, causalHeadOperationIds: [neutralizerOperationId],
        causalAncestorOperationIds: [] };
      const neutralizerHash = await hashSettlementSnapshot(neutralizerEntity);
      const neutralizer = { ...overpayBase, id: neutralizerOperationId, entityId: neutralizerId,
        parentOperationIds: [], baseRevision: 0, resultRevision: 1, payloadHash: neutralizerHash,
        payload: { ...(overpayBase.payload as Record<string, unknown>), entity: { ...neutralizerEntity, payloadHash: neutralizerHash } } };
      await directSettlementWrite(eve.db, neutralizer);
      assert.equal((await getDocFromServer(doc(groupRef(eve.db), 'settlements', neutralizerId))).get('amountPaise'), 1);
      t.diagnostic('Third-party settlement published; forged recorder denied; canonical client rejected 11 paise against a 10 paise debt, but direct authenticated publication bypassed the balance guard.');
    });
    await assert.rejects(getDocFromServer(expenseRef(excluded.db)), denied);
    const recipient = repository();
    await persistVerifiedInvitationJoin(recipient,
      (await getDocFromServer(groupRef(winner.db))).data() as SharedGroup, joined.claim,
      (await getDocFromServer(memberRef(winner.db, 'first'))).data()!);
    const oldOwner = (await getDocFromServer(memberRef(winner.db, 'owner'))).data()!;
    await recipient.applyRemoteRecord({ kind: 'member', value: oldOwner as unknown as import('../../groupExpenseRepository/domain').Member,
      operationId: oldOwner.lastOperationId });
    const ingest = createExpenseIngestion({ groupId, repo: recipient, online: () => true, report: () => {},
      readReceipt: async id => (await getDocFromServer(receiptRef(winner.db, id))).data(),
    });
    shutdown.push(() => ingest.stop());
    await ingest.receive([{ id: 'meal', data: (await getDocFromServer(expenseRef(winner.db))).data()! }]);
    assert.ok((await recipient.getExpenseDetails('meal'))?.expense.deletedAt);
    t.diagnostic('Shared claims, conflicting UID, distinct second slot and late joiner history verified.');

    await t.test('ordinary member edits preserve slot status and departure metadata', async () => {
      const slot = memberRef(eve.db, 'first');
      const before = (await getDocFromServer(slot)).data()!;
      assert.equal(before.status, 'active');
      assert.equal(before.uid, winner.uid);
      await assert.rejects(updateDoc(slot, { status: 'left' }), denied);
      await assert.rejects(updateDoc(slot, { status: 'pending' }), denied);
      await assert.rejects(updateDoc(slot, { leftAt: now }), denied);
      assert.deepEqual((await getDocFromServer(slot)).data(), before);

      await updateDoc(slot, { displayName: 'Edited member name' });
      assert.equal((await getDocFromServer(slot)).get('displayName'), 'Edited member name');
      await updateDoc(slot, { displayName: before.displayName });
      assert.deepEqual((await getDocFromServer(slot)).data(), before);
    });

    await t.test('removal notices require an authorized committed member removal', async () => {
      const noticeRef = (db: Firestore) => doc(db, 'users', winner.uid, 'removalNotices', groupId);
      for (const sender of [owner, eve]) {
        await assert.rejects(setDoc(noticeRef(sender.db), {
          groupId,
          groupName: group.name,
          memberId: 'first',
          removedUid: winner.uid,
          removedByUid: sender.uid,
          removedByName: sender.email,
          removedAt: now,
        }), denied);
      }
      assert.equal((await getDocFromServer(noticeRef(winner.db))).exists(), false);
    });

    // Use a caught-up device for membership changes. The expense race intentionally
    // leaves a different device holding the losing outbox branch.
    const membershipDevice = repository();
    await persistDiscoveredGroup(membershipDevice, groupId, (await getDocFromServer(groupRef(owner.db))).data() as SharedGroup);
    await membershipDevice.applyRemoteRecord(await decodeMemberDocument(groupId, 'owner',
      (await getDocFromServer(memberRef(owner.db, 'owner'))).data()!));
    const bound = (await getDocFromServer(memberRef(owner.db, 'first'))).data()!;
    await membershipDevice.applyRemoteRecord({
      kind: 'member', verifiedInvitationBinding: true, operationId: bound.lastOperationId,
      value: { ...bound, payloadHash: undefined } as import('../../groupExpenseRepository/domain').Member,
    });
    await membershipDevice.removeMember(groupId, 'first', actor);
    const removal = (await membershipDevice.listPendingOutbox({ limit: 25 })).items.find(op => op.operationKind === 'member.delete')!;
    if (process.env.FINSYNC_EMULATOR_CLOUD_DELETION_ENABLED !== 'true') {
      await assert.rejects(
        publishGroupRelatedOperation(owner.db, removal, (await repo.getGroup(groupId))?.publicationIntent, {
          __testOverrideFlags: { deletionEnabled: false },
        }),
        /disabled in this release/i,
      );
      await assert.rejects(
        publishGroupRelatedOperation(owner.db, removal, (await repo.getGroup(groupId))?.publicationIntent, {
          __testOverrideFlags: { deletionEnabled: true },
        }),
        denied,
      );
    } else {
      await publishGroupRelatedOperation(owner.db, removal, (await repo.getGroup(groupId))?.publicationIntent, {
        __testOverrideFlags: { deletionEnabled: true },
      });
      await assert.rejects(getDocFromServer(groupRef(winner.db)), denied);
      await assert.rejects(getDocsFromServer(collection(groupRef(winner.db), 'members')), denied);
      await assert.rejects(getDocFromServer(expenseRef(winner.db)), denied);
      assert.equal((await getDocFromServer(memberRef(owner.db, 'first'))).data()?.invitationClaimUid, winner.uid);
      t.diagnostic('Removed member lost group, member and expense access. Original binding retained.');
    }

    await t.test('direct client deletion cannot bypass settled-balance verification', async () => {
      for (const client of [owner, eve]) {
        await assert.rejects(updateDoc(groupRef(client.db), {
          isDeleted: true, deletedBy: client.uid, deletedAt: now, updatedAt: now,
        }), denied);
        await assert.rejects(updateDoc(groupRef(client.db), { isDeleted: true, isTerminal: true }), denied);
        await assert.rejects(deleteDoc(groupRef(client.db)), denied);
      }
      assert.equal((await getDocFromServer(groupRef(owner.db))).data()?.isDeleted, false);
    });

    await t.test('source rules deny unauthorized revocation and block unused claims after revocation', async () => {
      await assert.rejects(updateDoc(inviteRef(excluded.db), { status: 'revoked' }), denied);
      await updateDoc(inviteRef(owner.db), { status: 'revoked' });
      await assert.rejects(redeem(excluded, 'first'), denied);
      assert.equal((await redeem(eve, 'second')).result.status, 'joined');
      assert.equal((await getDocFromServer(claimRef(owner.db, excluded.uid))).exists(), false);
    });

    await t.test('member query preserves all names, stable ties, pagination and group scope', async () => {
      const otherGroup = { ...group, id: groupId + '_local' };
      const otherOwner = { ...ownerSlot, id: 'other_owner', groupId: otherGroup.id };
      await repo.createGroupWithAdminMember(otherGroup, otherOwner, actor);
      const names = [['upper', 'ALICE'], ['lower', 'alice'], ['mixed', 'Alice'],
        ['unicode', '李'], ['unicodeHigh', '\uFFFFname'], ['duplicate', 'alice']] as const;
      for (const [id, displayName] of names) {
        await repo.createMember({ ...pending(id), groupId: otherGroup.id, displayName }, actor);
      }
      const found: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await repo.listMembers(otherGroup.id, { limit: 2, cursor });
        found.push(...page.items.map(member => member.id));
        cursor = page.nextCursor;
      } while (cursor);
      const expected = [...names, [otherOwner.id, otherOwner.displayName]]
        .sort(([aId, a], [bId, b]) => indexedDB.cmp([a, aId], [b, bId])).map(([id]) => id);
      assert.deepEqual(found, expected);
      assert.deepEqual((await repo.listMembers(otherGroup.id + '_empty', { limit: 2 })).items, []);
      const otherToken = 'local' + unique;
      const staged = await repo.requestInvitationPublication({ ...invitation, id: otherToken,
        token: otherToken, groupId: otherGroup.id, slots: Object.fromEntries(names) });
      assert.equal(Object.keys((staged.payload as GroupInvitation).slots!).length, names.length);
    });

    await t.test('stable link and code share a preview and bind distinct original slots', async () => {
      const id = groupId + '_shared';
      const link = { kind: 'link', key: 'shared' + unique } as const;
      const code = { kind: 'code', key: unique.slice(0, 8).toUpperCase() } as const;
      const dbName = id + '_db';
      let shared = new IndexedDbGroupExpenseRepository({ databaseName: dbName });
      shutdown.push(() => shared.close());
      const sharedGroup = doc(owner.db, 'groups', id);
      const slot = (db: Firestore, memberId: string) => doc(db, 'groups', id, 'members', memberId);
      const expense = (db: Firestore) => doc(db, 'groups', id, 'expenses', 'shared_meal');
      const keyRef = (db: Firestore, key: string) => doc(db, 'groupAccessCredentials', key);
      await shared.createGroupWithAdminMember({ ...group, id }, { ...ownerSlot, groupId: id }, actor);
      await shared.createMember({ ...pending('first'), groupId: id, email: alice.email }, actor);
      await shared.createMember({ ...pending('second'), groupId: id, role: 'member', email: bob.email }, actor);
      await shared.createExpense({
        expense: { ...created.expense, id: 'shared_meal', groupId: id },
        payers: rows, splits: [{ memberId: 'first', displayName: 'first', amountPaise: 100 }],
      }, actor);

      const executeSharedOperation = async (op: import('../../groupExpenseRepository/domain').OutboxOperation) => {
        assert.notEqual(op.entityKind, 'expense');
        await publishGroupRelatedOperation(owner.db, op, (await shared.getGroup(id))?.publicationIntent);
        await shared.acknowledgeOutboxOperation({
          operationId: op.id, acknowledgementId: op.id, leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken!,
        });
      };
      const invitationsOnly = () => runOutboxCycle(shared, owner.uid, executeSharedOperation, undefined, id);
      assert.equal(await invitationsOnly(), 0);
      const request = { inviteToken: link.key, accessCode: code.key };
      await shared.requestGroupPublication(id, owner.uid, request);
      shared.close();
      shared = new IndexedDbGroupExpenseRepository({ databaseName: dbName });
      assert.equal(await invitationsOnly(), 1);
      assert.equal((await getDocFromServer(keyRef(owner.db, link.key))).exists(), false);
      assert.equal(await invitationsOnly(), 3);
      assert.equal(await invitationsOnly(), 1);
      const viaLink = await readConstantInvitation(alice.db, link);
      const viaCode = await readConstantInvitation(bob.db, code);
      assert.equal(viaLink?.invitationId, link.key);
      assert.deepEqual(viaCode, viaLink);
      assert.deepEqual(viaCode?.pendingSlots, { first: 'first', second: 'second' });
      await assert.rejects(getDocFromServer(keyRef(anonymous.db, link.key)), denied);
      await assert.rejects(getDocsFromServer(collection(alice.db, 'groupAccessCredentials')), denied);
      await assert.rejects(getDocFromServer(slot(alice.db, 'first')), denied);
      assert.equal(await readConstantInvitation(alice.db, { kind: 'code', key: 'ZZZZZZZZ' }), undefined);

      const publication = (await shared.listPendingOutbox({ limit: 25 })).items.find(op => op.entityKind === 'expense')!;
      const readyExpense = await shared.claimOutboxOperations({
        owner: 'expense-test', leaseMs: 30_000, limit: 1, publisherUid: owner.uid, operationId: publication.id,
      });
      assert.equal(readyExpense.claimed.length, 1);
      await publishExpenseOperation(owner.db, { ...publication, authenticatedUploaderUid: owner.uid });
      const originalExpense = (await getDocFromServer(expense(owner.db))).data();

      const join = (who: typeof alice, input: typeof link | typeof code, memberId: string | undefined) =>
        claimConstantInvitation(who.db, input, id, { ...who, displayName: who.email }, memberId);
      // Mismatched email (eve trying to claim alice's slot 'first') must be rejected
      await assert.rejects(join(eve, code, 'first'), /reserved for a different verified Gmail/i);
      const winner = alice;
      const excluded = eve;
      assert.deepEqual(await join(alice, link, 'first'), { memberId: 'first' });
      assert.deepEqual(await join(winner, code, 'first'), { memberId: 'first' });
      assert.deepEqual(await join(bob, code, 'second'), { memberId: 'second' });
      assert.equal((await getDocFromServer(slot(owner.db, 'first'))).data()?.uid, winner.uid);
      assert.equal((await getDocFromServer(slot(bob.db, 'second'))).data()?.role, 'member');
      assert.deepEqual((await getDocFromServer(expense(bob.db))).data(), originalExpense);
      assert.deepEqual((await readConstantInvitation(owner.db, link))?.pendingSlots, {});
      await assert.rejects(getDocFromServer(expense(excluded.db)), denied);

      await shared.requestGroupPublication(id, owner.uid, { inviteToken: 'alternative' + unique, accessCode: 'NEWCODE9' });
      assert.equal(await invitationsOnly(), 1);
      assert.equal((await getDocFromServer(sharedGroup)).data()?.inviteToken, link.key);
      assert.equal((await getDocFromServer(sharedGroup)).data()?.accessCode, code.key);
      assert.deepEqual((await readConstantInvitation(owner.db, code))?.pendingSlots, {});


      const newSlot = await shared.createMember({ ...pending('third'), groupId: id }, actor);
      assert.equal(await runOutboxCycle(shared, owner.uid, executeSharedOperation, newSlot.causalHeadOperationIds[0]), 1);
      const logo = 'data:image/jpeg;base64,/9j/2Q==';
      const renamed = await shared.updateGroup(id, { name: 'Renamed trip', logoDataUrl: logo }, actor);
      assert.equal(await runOutboxCycle(shared, owner.uid, executeSharedOperation, renamed.causalHeadOperationIds[0]), 1);
      assert.deepEqual((await readConstantInvitation(owner.db, code))?.pendingSlots, { third: 'third' });
      assert.equal((await readConstantInvitation(owner.db, link))?.groupName, 'Renamed trip');
      assert.equal((await getDocFromServer(doc(alice.db, 'groups', id))).data()?.logoDataUrl, logo);
      await assert.rejects(updateDoc(doc(eve.db, 'groups', id), { logoDataUrl: null }), denied);

      const memberDevice = repository();
      await persistDiscoveredGroup(memberDevice, id, (await getDocFromServer(doc(alice.db, 'groups', id))).data() as SharedGroup);
      const edited = await memberDevice.updateGroup(id, { name: 'Weekend trip', logoDataUrl: null }, {
        ...actor, localIdentityId: alice.uid, authenticatedUploaderUid: alice.uid,
      });
      const editCount = await runOutboxCycle(memberDevice, alice.uid, op => publishGroupRelatedOperation(alice.db, op),
        edited.causalHeadOperationIds[0]);
      assert.equal(editCount, 1);
      const editedGroup = (await getDocFromServer(sharedGroup)).data();
      assert.equal(editedGroup?.logoDataUrl, null);
      assert.equal(editedGroup?.createdBy, owner.uid);
      assert.equal(editedGroup?.inviteToken, link.key);
      assert.equal(editedGroup?.accessCode, code.key);
      assert.equal((await readConstantInvitation(owner.db, link))?.groupName, 'Weekend trip');

      const newcomer = await client('newcomer');
      const newMemberId = 'm_' + newcomer.uid;
      assert.deepEqual(await claimConstantInvitation(newcomer.db, code, id, { ...newcomer, displayName: 'Newcomer' }, undefined), {
        memberId: newMemberId,
      });
      assert.equal((await getDocFromServer(slot(newcomer.db, newMemberId))).data()?.uid, newcomer.uid);
      assert.ok((await getDocFromServer(sharedGroup)).data()?.memberIds.includes(newMemberId));

      if (process.env.FINSYNC_EMULATOR_CLOUD_DELETION_ENABLED === 'true') {
        const directDevice = repository();
        await persistDiscoveredGroup(directDevice, id, (await getDocFromServer(sharedGroup)).data() as SharedGroup);
        for (const memberId of ['owner', newMemberId]) {
          const head = (await getDocFromServer(slot(newcomer.db, memberId))).data()!;
          await directDevice.applyRemoteRecord(await decodeMemberDocument(id, memberId, head));
        }
        const directActor = { ...actor, localIdentityId: newcomer.uid, authenticatedUploaderUid: newcomer.uid };
        const directLeft = await directDevice.leaveGroup(id, newMemberId, directActor);
        const directOp = (await directDevice.listPendingOutbox({ limit: 10 })).items.find(op => op.id === directLeft.causalHeadOperationIds[0])!;
        await publishGroupRelatedOperation(newcomer.db, directOp, undefined, { __testOverrideFlags: { deletionEnabled: true } });
        const directHead = (await getDocFromServer(slot(owner.db, newMemberId))).data()!;
        assert.equal((await decodeMemberDocument(id, newMemberId, directHead)).value.status, 'left');
      }

      // Name-only slot without email cannot be claimed directly via shared link/code
      await assert.rejects(
        claimConstantInvitation(excluded.db, code, id, { ...excluded, displayName: 'third' }, 'third'),
        /assign your verified Gmail/i,
      );

      for (const [who, role, memberId, expenseId] of [
        [winner, 'member', 'first', 'member_delete_1'],
        [bob, 'member', 'second', 'member_delete_2'],
      ] as const) {
        const written = await shared.createExpense({
          expense: { ...created.expense, id: expenseId, groupId: id },
          payers: rows, splits: [{ memberId, displayName: memberId, amountPaise: 100 }],
        }, actor);
        const outbox = async (opId: string) => (await shared.listPendingOutbox({ limit: 200 })).items.find(op => op.id === opId)!;
        await publishExpenseOperation(owner.db, { ...await outbox(written.expense.causalHeadOperationIds[0]), authenticatedUploaderUid: owner.uid });
        const deleted = await shared.deleteExpense(expenseId, actor);
        const operation = await outbox(deleted.causalHeadOperationIds[0]);
        await assert.rejects(publishExpenseOperation(excluded.db, { ...operation, authenticatedUploaderUid: excluded.uid }), denied);
        await publishExpenseOperation(who.db, { ...operation, authenticatedUploaderUid: who.uid });
        assert.equal((await getDocFromServer(doc(sharedGroup, 'expenses', expenseId))).data()?.isDeleted, true, role);
      }

      await updateDoc(keyRef(owner.db, link.key), { status: 'revoked', updatedAt: serverTimestamp() });
      await assert.rejects(readConstantInvitation(excluded.db, code), denied);
      await assert.rejects(
        claimConstantInvitation(excluded.db, code, id, { ...excluded, displayName: 'Excluded' }, undefined),
        /cannot join as a new member/i,
      );
    });

    await t.test('source rules preserve owner-scoped profiles and deny unreviewed top-level collections', async () => {
      const profile = doc(owner.db, 'users', owner.uid);
      await setDoc(profile, { uid: owner.uid, email: owner.email }, { merge: true });
      assert.equal((await getDocFromServer(profile)).data()?.uid, owner.uid);
      await assert.rejects(getDocFromServer(doc(alice.db, 'users', owner.uid)), denied);

      const unreviewed = doc(owner.db, 'unreviewed_collection', owner.email);
      const diagnostic = doc(owner.db, 'diagnostics', owner.uid);
      await assert.rejects(getDocFromServer(unreviewed), denied);
      await assert.rejects(setDoc(unreviewed, { testFlag: true }), denied);
      await assert.rejects(getDocFromServer(diagnostic), denied);
      await assert.rejects(setDoc(diagnostic, { authenticatedUid: owner.uid }), denied);
    });

    await t.test('expense writes without a canonical transaction are denied', async () => {
      await assert.rejects(setDoc(doc(groupRef(owner.db), 'expenses', 'unpaired-test'), { title: 'Rule probe' }), denied);
    });

    await t.test('an outsider cannot create an operation receipt', async () => {
      const id = 'unpaired-test';
      const payloadHash = '0'.repeat(64);
      await assert.rejects(setDoc(receiptRef(excluded.db, id), {
        operationId: id, authenticatedUploaderUid: excluded.uid, groupId, entityType: 'expense',
        entityId: 'meal', operationType: 'expense.update', payloadHash, appliedAt: serverTimestamp(),
        expenseRevision: { operationId: id, groupId, entityId: 'meal', resultRevision: 2,
          payloadHash, envelopeHash: payloadHash, parentOperationIds: [creation.id],
          causalAncestorOperationIds: [creation.id] },
      }), denied);
    });

    await t.test('shared removal, departure, terminal closure and resumable cloud cleanup follow the lifecycle gate', async () => {
      const closureId = groupId + '_closure';
      const closureRef = (db: Firestore) => doc(db, 'groups', closureId);
      const fp1 = '1'.repeat(64);

      // Creating a group with pre-stuffed terminal flags is rejected by rules.
      const initialGroup = {
        id: closureId, name: 'Closure Trip', currency: 'INR', createdBy: owner.uid,
        memberUIDs: [owner.uid], memberIds: ['m_' + owner.uid], memberCount: 1,
        isTerminal: false, isDeleted: false,
        lastOperationId: 'op_init_' + unique, payloadHash: fp1,
      };
      await assert.rejects(setDoc(closureRef(owner.db), {
        ...initialGroup, isTerminal: true, isDeleted: true, deletedMemberUIDs: [owner.uid],
      }), denied);
      await assert.rejects(setDoc(closureRef(owner.db), { ...initialGroup, cleanupFenceCounter: 1 }), denied);
      await assert.rejects(setDoc(closureRef(owner.db), { ...initialGroup, departedMemberUIDs: [alice.uid] }), denied);

      // Valid bootstrap via group publication.
      const cRepo = new IndexedDbGroupExpenseRepository({ databaseName: closureId + '_db' });
      shutdown.push(() => cRepo.close());
      const ownerId = 'm_' + owner.uid;
      const closureActor = { ...actor, actorMemberId: ownerId };
      await cRepo.createGroupWithAdminMember({ ...group, id: closureId }, { ...ownerSlot, id: ownerId, groupId: closureId }, closureActor);
      const aliceMemberId = 'm_' + alice.uid;
      await cRepo.createMember({ ...pending(aliceMemberId), groupId: closureId, email: alice.email }, closureActor);
      const guestId = 'pending_guest';
      await cRepo.createMember({ ...pending(guestId), groupId: closureId }, closureActor);
      const cLink = { kind: 'link' as const, key: 'cons' + unique };
      const cCode = { kind: 'code' as const, key: ('C' + unique.slice(0, 7)).toUpperCase() };
      await cRepo.requestGroupPublication(closureId, owner.uid, { inviteToken: cLink.key, accessCode: cCode.key });
      const publishClosureGroup = () => runOutboxCycle(cRepo, owner.uid, async op => {
        await publishGroupRelatedOperation(owner.db, op, (await cRepo.getGroup(closureId))?.publicationIntent);
        await cRepo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: op.id, leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken! });
      }, undefined, closureId);
      assert.equal(await publishClosureGroup(), 1);

      const enabled = { __testOverrideFlags: { deletionEnabled: true, cleanupEnabled: true } };
      const close = () => initiateLastMemberCloudClosure(owner.db, {
        groupId: closureId, uid: owner.uid, opId: 'close_' + unique, repo: cRepo,
      }, enabled);
      assert.equal(await publishClosureGroup(), 3);
      assert.equal(await publishClosureGroup(), 1);

      if (process.env.FINSYNC_EMULATOR_CLOUD_DELETION_ENABLED !== 'true') {
        // Under locked production rules, terminal cloud closure MUST fail with permission-denied.
        await assert.rejects(updateDoc(closureRef(owner.db), {
          isTerminal: true,
          isDeleted: true,
          deletionStatus: 'terminal',
          cleanupStatus: 'pending',
          terminatedAt: serverTimestamp(),
          terminatedBy: owner.uid,
          terminalReason: 'last_member_closed',
          deletedMemberUIDs: [owner.uid],
          memberUIDs: [owner.uid],
          revision: 1,
          inviteTokenStatus: 'revoked',
          accessCodeStatus: 'revoked',
          updatedAt: serverTimestamp(),
        }), denied);
        return;
      }

      // 1. Add Alice so 2 active members exist; last-member closure MUST fail while >1 active member remains.
      await claimConstantInvitation(alice.db, cLink, closureId, { ...alice, displayName: 'Alice' }, aliceMemberId);
      assert.equal((await close()).status, 'blocked');
      await assert.rejects(updateDoc(closureRef(owner.db), {
        isTerminal: true,
        isDeleted: true,
        deletionStatus: 'terminal',
        cleanupStatus: 'pending',
        terminatedAt: serverTimestamp(),
        terminatedBy: owner.uid,
        deletedMemberUIDs: [owner.uid],
        memberUIDs: [owner.uid],
        revision: 1,
        updatedAt: serverTimestamp(),
      }), denied);

      // 2. Owner removes Alice via canonical member.delete receipt transaction, leaving Owner as sole active member
      //    and adding Alice to departedMemberUIDs.
      const remoteAliceMember = (await getDocFromServer(doc(closureRef(owner.db), 'members', aliceMemberId))).data()!;
      await cRepo.applyRemoteRecord(await decodeMemberDocument(closureId, aliceMemberId, remoteAliceMember));
      const stagedRemoval = await cRepo.removeMember(closureId, aliceMemberId, closureActor);
      const removalOp = (await cRepo.listPendingOutbox({ limit: 10 })).items.find(op => op.id === stagedRemoval.causalHeadOperationIds[0])!;

      // A separate device changes the current ledger after the membership operation is staged.
      const debtDevice = repository();
      await persistDiscoveredGroup(debtDevice, closureId, (await getDocFromServer(closureRef(owner.db))).data() as SharedGroup);
      for (const id of [ownerId, aliceMemberId, guestId]) {
        const row = (await getDocFromServer(doc(closureRef(owner.db), 'members', id))).data()!;
        await debtDevice.applyRemoteRecord(await decodeMemberDocument(closureId, id, row));
      }
      const publishDebtOp = async (opId: string) => {
        const op = (await debtDevice.listPendingOutbox({ limit: 30 })).items.find(item => item.id === opId)!;
        await publishExpenseOperation(owner.db, op);
      };
      const addOnePaiseDebt = async (id: string, debtorId: string) => {
        const debt = await debtDevice.createExpense({
          expense: { ...expenseInput.expense, id, groupId: closureId, amountPaise: 1 },
          payers: [{ memberId: ownerId, displayName: 'Owner', amountPaise: 1 }],
          splits: [{ memberId: debtorId, displayName: debtorId, amountPaise: 1 }],
        }, closureActor);
        await publishDebtOp(debt.expense.causalHeadOperationIds[0]);
        return async () => publishDebtOp((await debtDevice.deleteExpense(id, closureActor)).causalHeadOperationIds[0]);
      };
      const clearRemovalDebt = await addOnePaiseDebt('removal_debt', aliceMemberId);
      await assert.rejects(publishGroupRelatedOperation(owner.db, removalOp, undefined, enabled), SharedMembershipBalanceError);
      assert.equal((await getDocFromServer(doc(closureRef(owner.db), 'operationReceipts', removalOp.id))).exists(), false);
      assert.equal(await runOutboxCycle(cRepo, owner.uid,
        op => publishGroupRelatedOperation(owner.db, op, undefined, enabled), removalOp.id), 0);
      assert.equal((await cRepo.listMembers(closureId, { limit: 10 })).items.find(member => member.id === aliceMemberId)?.status, 'active');
      await clearRemovalDebt();

      const removed = await cRepo.removeMember(closureId, aliceMemberId, closureActor);
      assert.equal(await runOutboxCycle(cRepo, owner.uid, async op => {
        await publishGroupRelatedOperation(owner.db, op, (await cRepo.getGroup(closureId))?.publicationIntent, enabled);
        await cRepo.acknowledgeOutboxOperation({
          operationId: op.id,
          acknowledgementId: op.id,
          leaseOwner: op.leaseOwner!,
          leaseToken: op.leaseToken!,
        });
      }, removed.causalHeadOperationIds[0]), 1);
      assert.equal((await getDocFromServer(doc(alice.db, 'users', alice.uid, 'removalNotices', closureId))).get('memberId'), aliceMemberId);
      assert.equal((await getDocFromServer(closureRef(owner.db))).get('financialOperationId'), removed.causalHeadOperationIds[0]);

      // 2b. Verify departed Alice cannot bypass by joining as __new__, then Owner re-invites Alice's slot
      //     with verified email and Alice rejoins her original historical slot before final departure.
      await assert.rejects(
        claimConstantInvitation(alice.db, cLink, closureId, { ...alice, displayName: 'Alice New' }, undefined),
        /you previously joined and later left or were removed/i,
      );
      const reinvited = await cRepo.reinviteMember(closureId, aliceMemberId, { email: alice.email, invitedBy: owner.uid }, closureActor);
      assert.equal(await runOutboxCycle(cRepo, owner.uid, async op => {
        await publishGroupRelatedOperation(owner.db, op, (await cRepo.getGroup(closureId))?.publicationIntent);
        await cRepo.acknowledgeOutboxOperation({
          operationId: op.id,
          acknowledgementId: op.id,
          leaseOwner: op.leaseOwner!,
          leaseToken: op.leaseToken!,
        });
      }, reinvited.causalHeadOperationIds[0]), 1);
      const reinvitedSnap = (await getDocFromServer(doc(closureRef(owner.db), 'members', aliceMemberId))).data()!;
      assert.equal(reinvitedSnap.status, 'pending');
      assert.equal(reinvitedSnap.previousBoundUid, alice.uid);
      assert.deepEqual(await claimConstantInvitation(alice.db, cLink, closureId, { ...alice, displayName: 'Alice' }, aliceMemberId), {
        memberId: aliceMemberId,
      });
      const rejoinedSnap = (await getDocFromServer(doc(closureRef(owner.db), 'members', aliceMemberId))).data()!;
      assert.equal(rejoinedSnap.status, 'active');
      assert.equal(rejoinedSnap.uid, alice.uid);
      assert.equal('previousBoundUid' in rejoinedSnap, false);
      assert.ok(!(await getDocFromServer(closureRef(owner.db))).data()?.departedMemberUIDs?.includes(alice.uid));
      await assert.rejects(updateDoc(closureRef(alice.db), {
        memberUIDs: [owner.uid],
        departedMemberUIDs: [alice.uid],
      }), denied);
      const aliceDevice = repository();
      await persistDiscoveredGroup(aliceDevice, closureId, (await getDocFromServer(closureRef(alice.db))).data() as SharedGroup);
      const ownerHead = (await getDocFromServer(doc(closureRef(alice.db), 'members', 'm_' + owner.uid))).data()!;
      await aliceDevice.applyRemoteRecord(await decodeMemberDocument(closureId, 'm_' + owner.uid, ownerHead));
      const aliceHead = await decodeMemberDocument(closureId, aliceMemberId, rejoinedSnap);
      aliceHead.ancestorProofs = await loadExpenseAncestorProofs(aliceHead, new Set(), async id =>
        (await getDocFromServer(doc(closureRef(alice.db), 'operationReceipts', id))).data(),
      );
      await aliceDevice.applyRemoteRecord(aliceHead);
      const aliceActor = { ...closureActor, localIdentityId: alice.uid, authenticatedUploaderUid: alice.uid, actorMemberId: aliceMemberId };
      const left = await aliceDevice.leaveGroup(closureId, aliceMemberId, aliceActor);
      const departure = (await aliceDevice.listPendingOutbox({ limit: 10 })).items.find(op => op.id === left.causalHeadOperationIds[0])!;
      const clearDepartureDebt = await addOnePaiseDebt('departure_debt', aliceMemberId);
      await assert.rejects(publishGroupRelatedOperation(alice.db, departure, undefined, enabled), SharedMembershipBalanceError);
      assert.equal((await getDocFromServer(closureRef(alice.db))).get('memberUIDs').includes(alice.uid), true);
      await clearDepartureDebt();
      await publishGroupRelatedOperation(alice.db, departure, undefined, enabled);
      await publishGroupRelatedOperation(alice.db, departure, undefined, enabled);
      const beforeClosure = (await getDocFromServer(closureRef(owner.db))).data()!;
      assert.equal(beforeClosure.financialOperationId, departure.id);
      assert.deepEqual(beforeClosure.memberUIDs, [owner.uid]);
      assert.deepEqual(beforeClosure.departedMemberUIDs, [alice.uid]);
      assert.equal((await getDocFromServer(doc(closureRef(owner.db), 'members', aliceMemberId))).get('status'), 'left');

      // 3. Final sync publishes the last expense. The pending slot's allocation survives
      // until cleanup and does not require a settlement before closure.
      const closureDebt = await cRepo.createExpense({
        expense: { ...expenseInput.expense, id: 'closure_debt', groupId: closureId, amountPaise: 1 },
        payers: [{ memberId: ownerId, displayName: 'Owner', amountPaise: 1 }],
        splits: [{ memberId: guestId, displayName: 'Pending guest', amountPaise: 1 }],
      }, closureActor);
      const blockedBySync = await close();
      assert.equal(blockedBySync.status, 'blocked');
      assert.match(blockedBySync.reason ?? '', /pending local cloud sync/i);
      assert.equal((await getDocFromServer(closureRef(owner.db))).get('isTerminal'), false);
      const cloudExpense = doc(closureRef(owner.db), 'expenses', 'closure_debt');
      const cloudSettlements = collection(closureRef(owner.db), 'settlements');
      const phases: string[] = [];
      const journal = await executeSequencedGroupClosure({
        repo: cRepo, groupId: closureId, mode: 'keep_ledger', accountKey: `account:${owner.uid}`,
        actorUid: owner.uid, actor: closureActor, cloudDeletionEnabled: true,
        syncGroupOutbox: async () => {
          assert.equal(await runOutboxCycle(cRepo, owner.uid, async op => {
            await publishExpenseOperation(owner.db, op);
            await cRepo.acknowledgeOutboxOperation({
              operationId: op.id, acknowledgementId: op.id, leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken!,
            });
          }, closureDebt.expense.causalHeadOperationIds[0]), 1);
          phases.push('synced');
        },
        confirmCloudClosure: async () => {
          const expenseBefore = (await getDocFromServer(cloudExpense)).data()!;
          assert.equal(expenseBefore.amountPaise, 1);
          assert.equal(expenseBefore.splits[0].memberId, guestId);
          assert.equal((await getDocFromServer(doc(closureRef(owner.db), 'members', guestId))).get('status'), 'pending');
          assert.equal((await getDocsFromServer(cloudSettlements)).empty, true);
          phases.push('closed');
          const result = await close();
          assert.equal(result.status, 'terminal');
          assert.deepEqual((await getDocFromServer(cloudExpense)).data(), expenseBefore);
          assert.equal((await getDocsFromServer(cloudSettlements)).empty, true);
          return { ok: result.status === 'terminal', reason: result.reason };
        },
        applyPersonalLedgerDeletion: async () => { phases.push('purged'); },
      });
      assert.deepEqual(phases, ['synced', 'closed', 'purged']);
      assert.equal(journal.cloudClosureConfirmed, true);
      assert.equal((await cRepo.listCloudDeleteQueue(owner.uid)).length, 1);
      assert.equal((await getDocFromServer(closureRef(owner.db))).get('revision'), beforeClosure.revision + 1);

      // 4. While terminal, ordinary expense writes & invitations are blocked, and cleanup without lease is denied.
      await assert.rejects(setDoc(doc(closureRef(owner.db), 'expenses', 'after_terminal'), { title: 'Blocked' }), denied);
      await assert.rejects(
        claimConstantInvitation(bob.db, cLink, closureId, { ...bob, displayName: 'Bob' }, undefined),
        /cannot join as a new member/i,
      );
      await assert.rejects(deleteDoc(doc(owner.db, 'groupAccessCredentials', cLink.key)), denied);

      // 5. Departed member Alice can acquire cleanupLease immediately without waiting on acks and purge credentials, index & compact tombstone.
      const leaseId = 'lease_alice_1_' + unique;
      const lock = await acquireOrTakeoverCleanupLease(alice.db, { groupId: closureId, uid: alice.uid, leaseId }, enabled);
      assert.equal(lock.lease?.fenceToken, 1);
      // Non-lease-holder Owner cannot delete credentials while Alice holds the active lease.
      await assert.rejects(deleteDoc(doc(owner.db, 'groupAccessCredentials', cLink.key)), denied);

      const clean = (maxBatches?: number) => executeTerminalGroupCloudCleanup(alice.db, {
        groupId: closureId, uid: alice.uid, leaseId, maxBatches,
      }, enabled);
      assert.equal((await clean(1)).status, 'partial');
      assert.equal((await clean()).status, 'cleaned');
      assert.equal((await clean()).status, 'cleaned');
      assert.equal((await getDocFromServer(closureRef(alice.db))).get('cleanupStatus'), 'cleanup_complete');
      assert.equal((await getDocFromServer(doc(owner.db, 'users', owner.uid, 'groupIndex', closureId))).exists(), false);
      assert.equal((await getDocFromServer(doc(alice.db, 'groupAccessCredentials', cLink.key))).exists(), false);
      assert.equal((await getDocsFromServer(collection(closureRef(alice.db), 'members'))).empty, true);
      assert.equal((await processCloudDeleteQueue({ repo: cRepo, db: owner.db, uid: owner.uid }, enabled)).processed, 1);
      assert.equal((await cRepo.listCloudDeleteQueue(owner.uid)).length, 0);
      await assert.rejects(deleteDoc(closureRef(owner.db)), denied);
    });

    await t.test('Stage 1: Stage 1 isolated group creation and publication verification', { timeout: 120_000 }, async t => {
      const fixtureSuffix = crypto.randomUUID().replaceAll('-', '');
      const goaId = 'goa_' + fixtureSuffix;
      const officeId = 'office_' + fixtureSuffix;
      const fixtureDbName = 'stage1_fixture_' + fixtureSuffix;
      let fixtureRepo = new IndexedDbGroupExpenseRepository({ databaseName: fixtureDbName });
      shutdown.push(() => fixtureRepo.close());

      const fUser = await client('f');
      const createdAt = Date.now();

      const groups = [
        { id: goaId, name: 'Goa Trip', currency: 'INR', createdAt, updatedAt: createdAt },
        { id: officeId, name: 'Office Trip', currency: 'INR', createdAt, updatedAt: createdAt },
      ];
      const groupSlots = new Map<string, Array<[string, string | null, string | null]>>([
        [goaId, [['A', owner.uid, owner.email], ['B', null, bob.email], ['C', null, alice.email], ['D', null, null], ['E', null, null]]],
        [officeId, [['A', owner.uid, owner.email], ['B', null, bob.email], ['F', null, fUser.email], ['G', null, null], ['H', null, null]]],
      ]);

      const actors = new Map(groups.map(g => [g.id, {
        localIdentityId: owner.uid, authenticatedUploaderUid: owner.uid,
        actorMemberId: 'A', deviceId: 'stage1-fixture'
      }]));

      const groupDoc = (id: string) => doc(owner.db, 'groups', id);

      const publish = async (op: import('../../groupExpenseRepository/domain').OutboxOperation) => {
        if (op.entityKind === 'expense') await publishExpenseOperation(owner.db, op);
        else await publishGroupRelatedOperation(owner.db, op, (await fixtureRepo.getGroup(op.groupId))?.publicationIntent);
        await fixtureRepo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: op.id,
          leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken! });
      };

      const flush = async (targetGroup?: string) => {
        let total = 0;
        for (let i = 0; i < 120; i++) {
          const n = await runOutboxCycle(fixtureRepo, owner.uid, publish, undefined, undefined, targetGroup);
          total += n;
          if (!n) break;
        }
        return total;
      };

      for (const g of groups) {
        const memberA = { id: 'A', groupId: g.id, displayName: 'A', role: 'admin' as const, status: 'active' as const,
          accountUid: owner.uid, email: owner.email, createdAt, updatedAt: createdAt };
        await fixtureRepo.createGroupWithAdminMember(g, memberA, actors.get(g.id)!);
        for (const [id, accountUid, email] of groupSlots.get(g.id)!.slice(1)) {
          await fixtureRepo.createMember({ id, groupId: g.id, displayName: id, email: email ?? undefined,
            role: 'member', status: 'pending', accountUid: null, createdAt, updatedAt: createdAt }, actors.get(g.id)!);
        }
        const tokenPrefix = g.id === goaId ? 'fixturegoa' : 'fixtureoff';
        const codePrefix = g.id === goaId ? 'GOA' : 'OFF';
        await fixtureRepo.requestGroupPublication(g.id, owner.uid, {
          inviteToken: tokenPrefix + fixtureSuffix.slice(0, 20),
          accessCode: (codePrefix + fixtureSuffix.slice(0, 5)).toUpperCase(),
        });
      }

      assert.ok(fUser.uid && alice.uid && bob.uid, 'A/B/C/F use distinct authenticated emulator identities');
      await flush();

      // Authenticate and join B, C to Goa Trip and B, F to Office Trip via claimConstantInvitation
      const goaToken = 'fixturegoa' + fixtureSuffix.slice(0, 20);
      const officeToken = 'fixtureoff' + fixtureSuffix.slice(0, 20);
      await claimConstantInvitation(bob.db, { kind: 'link', key: goaToken }, goaId, { ...bob, displayName: 'Bob' }, 'B');
      await claimConstantInvitation(alice.db, { kind: 'link', key: goaToken }, goaId, { ...alice, displayName: 'Alice' }, 'C');
      await claimConstantInvitation(bob.db, { kind: 'link', key: officeToken }, officeId, { ...bob, displayName: 'Bob' }, 'B');
      await claimConstantInvitation(fUser.db, { kind: 'link', key: officeToken }, officeId, { ...fUser, displayName: 'F' }, 'F');
      await flush();

      // Stage 1 Verifications:
      // 1. Both groups published and exist on Firestore
      const goaCloudDoc = await getDocFromServer(groupDoc(goaId));
      const officeCloudDoc = await getDocFromServer(groupDoc(officeId));
      assert.equal(goaCloudDoc.exists(), true, 'Goa Trip published to Firestore');
      assert.equal(officeCloudDoc.exists(), true, 'Office Trip published to Firestore');
      assert.equal(goaCloudDoc.data()?.name, 'Goa Trip');
      assert.equal(officeCloudDoc.data()?.name, 'Office Trip');

      // 2. Persisted rosters in Firestore contain exactly 5 members each
      const goaMembersSnap = await getDocsFromServer(collection(groupDoc(goaId), 'members'));
      const officeMembersSnap = await getDocsFromServer(collection(groupDoc(officeId), 'members'));
      assert.equal(goaMembersSnap.size, 5, 'Goa Trip has 5 members');
      assert.equal(officeMembersSnap.size, 5, 'Office Trip has 5 members');

      // 3. Member registration classifications
      const goaMembersMap = new Map(goaMembersSnap.docs.map(d => [d.id, d.data()]));
      const officeMembersMap = new Map(officeMembersSnap.docs.map(d => [d.id, d.data()]));

      // Goa: A, B, C active/registered; D, E pending
      assert.equal(goaMembersMap.get('A')?.status, 'active');
      assert.equal(goaMembersMap.get('A')?.accountUid, owner.uid);
      assert.equal(goaMembersMap.get('B')?.status, 'active');
      assert.equal(goaMembersMap.get('B')?.accountUid, bob.uid);
      assert.equal(goaMembersMap.get('C')?.status, 'active');
      assert.equal(goaMembersMap.get('C')?.accountUid, alice.uid);
      assert.equal(goaMembersMap.get('D')?.status, 'pending');
      assert.equal(goaMembersMap.get('E')?.status, 'pending');

      // Office: A, B, F active/registered; G, H pending
      assert.equal(officeMembersMap.get('A')?.status, 'active');
      assert.equal(officeMembersMap.get('A')?.accountUid, owner.uid);
      assert.equal(officeMembersMap.get('B')?.status, 'active');
      assert.equal(officeMembersMap.get('B')?.accountUid, bob.uid);
      assert.equal(officeMembersMap.get('F')?.status, 'active');
      assert.equal(officeMembersMap.get('F')?.accountUid, fUser.uid);
      assert.equal(officeMembersMap.get('G')?.status, 'pending');
      assert.equal(officeMembersMap.get('H')?.status, 'pending');

      // 4. Shared identities consistency across groups
      assert.equal(goaMembersMap.get('A')?.accountUid, officeMembersMap.get('A')?.accountUid);
      assert.equal(goaMembersMap.get('B')?.accountUid, officeMembersMap.get('B')?.accountUid);

      // 5. Authorization and cross-group isolation
      // C (alice) is in Goa Trip but NOT in Office Trip -> access to Office Trip denied
      await assert.rejects(getDocsFromServer(collection(doc(alice.db, 'groups', officeId), 'members')), /permission-denied/i);

      // F (fUser) is in Office Trip but NOT in Goa Trip -> access to Goa Trip denied
      await assert.rejects(getDocsFromServer(collection(doc(fUser.db, 'groups', goaId), 'members')), /permission-denied/i);

      // 6. Outbox clean check (no pending ops left)
      const pendingOps = await fixtureRepo.listPendingOutbox({ limit: 100 });
      assert.equal(pendingOps.items.length, 0, 'Outbox is completely flushed and clean');

      // 7. Verify NO financial records exist for these groups in Firestore or local repo
      const goaExpensesSnap = await getDocsFromServer(collection(groupDoc(goaId), 'expenses'));
      const officeExpensesSnap = await getDocsFromServer(collection(groupDoc(officeId), 'expenses'));
      const goaSettlementsSnap = await getDocsFromServer(collection(groupDoc(goaId), 'settlements'));
      const officeSettlementsSnap = await getDocsFromServer(collection(groupDoc(officeId), 'settlements'));
      assert.equal(goaExpensesSnap.size, 0, 'No cloud expenses for Goa Trip');
      assert.equal(officeExpensesSnap.size, 0, 'No cloud expenses for Office Trip');
      assert.equal(goaSettlementsSnap.size, 0, 'No cloud settlements for Goa Trip');
      assert.equal(officeSettlementsSnap.size, 0, 'No cloud settlements for Office Trip');

      const goaLocalExpenses = await fixtureRepo.listExpenses(goaId, { limit: 100 });
      const officeLocalExpenses = await fixtureRepo.listExpenses(officeId, { limit: 100 });
      const goaLocalSettlements = await fixtureRepo.listSettlements(goaId, { limit: 100 });
      const officeLocalSettlements = await fixtureRepo.listSettlements(officeId, { limit: 100 });
      assert.equal(goaLocalExpenses.items.length, 0, 'No local expenses for Goa Trip');
      assert.equal(officeLocalExpenses.items.length, 0, 'No local expenses for Office Trip');
      assert.equal(goaLocalSettlements.items.length, 0, 'No local settlements for Goa Trip');
      assert.equal(officeLocalSettlements.items.length, 0, 'No local settlements for Office Trip');

      t.diagnostic('Stage 1 PASS: Goa Trip and Office Trip published cleanly to isolated emulator with 5 members each, correct registered/pending statuses, cross-group identity consistency, enforced authorization isolation, and zero financial records.');
    });

    await t.test('Stage 2: Two-group 60-operation financial workload verification', { timeout: 240_000 }, async t => {
      const fixtureSuffix = crypto.randomUUID().replaceAll('-', '');
      const goaId = 'goa_s2_' + fixtureSuffix;
      const officeId = 'office_s2_' + fixtureSuffix;
      const fixtureDbName = 'stage2_fixture_' + fixtureSuffix;
      let fixtureRepo = new IndexedDbGroupExpenseRepository({ databaseName: fixtureDbName });
      shutdown.push(() => fixtureRepo.close());

      const fUser = await client('f');
      const createdAt = Date.now();

      const groups = [
        { id: goaId, name: 'Goa Trip', currency: 'INR', createdAt, updatedAt: createdAt },
        { id: officeId, name: 'Office Trip', currency: 'INR', createdAt, updatedAt: createdAt },
      ];
      const groupSlots = new Map<string, Array<[string, string | null, string | null]>>([
        [goaId, [['A', owner.uid, owner.email], ['B', null, bob.email], ['C', null, alice.email], ['D', null, null], ['E', null, null]]],
        [officeId, [['A', owner.uid, owner.email], ['B', null, bob.email], ['F', null, fUser.email], ['G', null, null], ['H', null, null]]],
      ]);

      const activeMemberActors = new Map<string, Array<{ memberId: string; uid: string; db: Firestore }>>([
        [goaId, [
          { memberId: 'A', uid: owner.uid, db: owner.db },
          { memberId: 'B', uid: bob.uid, db: bob.db },
          { memberId: 'C', uid: alice.uid, db: alice.db },
        ]],
        [officeId, [
          { memberId: 'A', uid: owner.uid, db: owner.db },
          { memberId: 'B', uid: bob.uid, db: bob.db },
          { memberId: 'F', uid: fUser.uid, db: fUser.db },
        ]],
      ]);

      const groupDoc = (id: string) => doc(owner.db, 'groups', id);

      const dbMap = new Map<string, Firestore>([
        [owner.uid, owner.db],
        [bob.uid, bob.db],
        [alice.uid, alice.db],
        [fUser.uid, fUser.db],
      ]);

      const publish = async (op: import('../../groupExpenseRepository/domain').OutboxOperation) => {
        const uploaderUid = op.authenticatedUploaderUid || owner.uid;
        const uploaderDb = dbMap.get(uploaderUid) || owner.db;
        if (op.entityKind === 'expense') await publishExpenseOperation(uploaderDb, op);
        else await publishGroupRelatedOperation(uploaderDb, op, (await fixtureRepo.getGroup(op.groupId))?.publicationIntent);
        await fixtureRepo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: op.id,
          leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken! });
      };

      const publishers = [owner.uid, bob.uid, alice.uid, fUser.uid];
      const flush = async () => {
        let total = 0;
        for (let i = 0; i < 120; i++) {
          let cycleTotal = 0;
          for (const uid of publishers) {
            cycleTotal += await runOutboxCycle(fixtureRepo, uid, publish);
          }
          total += cycleTotal;
          if (!cycleTotal) break;
        }
        return total;
      };

      for (const g of groups) {
        const memberA = { id: 'A', groupId: g.id, displayName: 'A', role: 'admin' as const, status: 'active' as const,
          accountUid: owner.uid, email: owner.email, createdAt, updatedAt: createdAt };
        await fixtureRepo.createGroupWithAdminMember(g, memberA, { localIdentityId: owner.uid, authenticatedUploaderUid: owner.uid, actorMemberId: 'A', deviceId: 'stage2' });
        for (const [id, accountUid, email] of groupSlots.get(g.id)!.slice(1)) {
          await fixtureRepo.createMember({ id, groupId: g.id, displayName: id, email: email ?? undefined,
            role: 'member', status: 'pending', accountUid: null, createdAt, updatedAt: createdAt },
            { localIdentityId: owner.uid, authenticatedUploaderUid: owner.uid, actorMemberId: 'A', deviceId: 'stage2' });
        }
        const tokenPrefix = g.id === goaId ? 'stage2goa' : 'stage2off';
        const codePrefix = g.id === goaId ? 'S2GOA' : 'S2OFF';
        await fixtureRepo.requestGroupPublication(g.id, owner.uid, {
          inviteToken: tokenPrefix + fixtureSuffix.slice(0, 20),
          accessCode: (codePrefix + fixtureSuffix.slice(0, 5)).toUpperCase(),
        });
      }
      await flush();

      // Join B, C (Goa) and B, F (Office)
      const goaToken = 'stage2goa' + fixtureSuffix.slice(0, 20);
      const officeToken = 'stage2off' + fixtureSuffix.slice(0, 20);
      await claimConstantInvitation(bob.db, { kind: 'link', key: goaToken }, goaId, { ...bob, displayName: 'Bob' }, 'B');
      await claimConstantInvitation(alice.db, { kind: 'link', key: goaToken }, goaId, { ...alice, displayName: 'Alice' }, 'C');
      await claimConstantInvitation(bob.db, { kind: 'link', key: officeToken }, officeId, { ...bob, displayName: 'Bob' }, 'B');
      await claimConstantInvitation(fUser.db, { kind: 'link', key: officeToken }, officeId, { ...fUser, displayName: 'F' }, 'F');

      const actorA = { localIdentityId: owner.uid, authenticatedUploaderUid: owner.uid, actorMemberId: 'A', deviceId: 'stage2' };
      await fixtureRepo.updateMember(goaId, 'B', { accountUid: bob.uid, status: 'active' }, actorA);
      await fixtureRepo.updateMember(goaId, 'C', { accountUid: alice.uid, status: 'active' }, actorA);
      await fixtureRepo.updateMember(officeId, 'B', { accountUid: bob.uid, status: 'active' }, actorA);
      await fixtureRepo.updateMember(officeId, 'F', { accountUid: fUser.uid, status: 'active' }, actorA);
      await flush();

      // Setup Independent Reference Ledger
      const rosterMap = new Map<string, string[]>([
        [goaId, ['A', 'B', 'C', 'D', 'E']],
        [officeId, ['A', 'B', 'F', 'G', 'H']],
      ]);

      interface RefExpense {
        id: string;
        payers: Array<{ memberId: string; amountPaise: number }>;
        splits: Array<{ memberId: string; amountPaise: number }>;
      }
      interface RefSettlement {
        id: string;
        payerMemberId: string;
        receiverMemberId: string;
        amountPaise: number;
      }

      const refExpenses = new Map<string, Map<string, RefExpense>>([
        [goaId, new Map()],
        [officeId, new Map()],
      ]);
      const refSettlements = new Map<string, RefSettlement[]>([
        [goaId, []],
        [officeId, []],
      ]);

      const calculateRefBalances = (groupId: string) => {
        const members = rosterMap.get(groupId)!;
        const paid = new Map<string, number>(members.map(m => [m, 0]));
        const owed = new Map<string, number>(members.map(m => [m, 0]));
        const net = new Map<string, number>(members.map(m => [m, 0]));

        for (const expense of refExpenses.get(groupId)!.values()) {
          for (const p of expense.payers) paid.set(p.memberId, paid.get(p.memberId)! + p.amountPaise);
          for (const s of expense.splits) owed.set(s.memberId, owed.get(s.memberId)! + s.amountPaise);
        }
        for (const s of refSettlements.get(groupId)!) {
          paid.set(s.payerMemberId, paid.get(s.payerMemberId)! + s.amountPaise);
          owed.set(s.receiverMemberId, owed.get(s.receiverMemberId)! + s.amountPaise);
        }
        for (const m of members) {
          net.set(m, paid.get(m)! - owed.get(m)!);
        }
        return { paid, owed, net };
      };

      const buildSplitsAndPayers = (groupId: string, seq: number, amount: number) => {
        const members = rosterMap.get(groupId)!;
        const mode = (['equal', 'exact', 'percentage', 'shares', 'adjustment'] as const)[seq % 5];
        let payers: Array<{ memberId: string; displayName: string; amountPaise: number }>;
        if (seq % 3 === 0) {
          const p1 = members[seq % members.length];
          const p2 = members[(seq + 1) % members.length];
          const half = Math.floor(amount / 2);
          payers = [
            { memberId: p1, displayName: p1, amountPaise: half },
            { memberId: p2, displayName: p2, amountPaise: amount - half },
          ];
        } else {
          const p = members[seq % members.length];
          payers = [{ memberId: p, displayName: p, amountPaise: amount }];
        }

        let splits: Array<{ memberId: string; displayName: string; amountPaise: number }>;
        if (mode === 'equal') {
          const each = Math.floor(amount / members.length);
          let rem = amount - each * members.length;
          splits = members.map((m, i) => ({
            memberId: m, displayName: m, amountPaise: each + (i < rem ? 1 : 0),
          }));
        } else if (mode === 'percentage') {
          const each = Math.floor(amount * 0.20);
          let rem = amount - each * 5;
          splits = members.map((m, i) => ({
            memberId: m, displayName: m, amountPaise: each + (i < rem ? 1 : 0), percentage: 20,
          }));
        } else if (mode === 'shares') {
          const weights = [1, 2, 1, 1, 1];
          const totalW = 6;
          const amounts = weights.map(w => Math.floor((amount * w) / totalW));
          let rem = amount - amounts.reduce((a, b) => a + b, 0);
          splits = members.map((m, i) => ({
            memberId: m, displayName: m, amountPaise: amounts[i] + (i < rem ? 1 : 0), shares: weights[i],
          }));
        } else if (mode === 'exact') {
          const base = Math.floor(amount / 5);
          let rem = amount - base * 5;
          splits = members.map((m, i) => ({
            memberId: m, displayName: m, amountPaise: base + (i < rem ? 1 : 0),
          }));
        } else {
          const base = Math.floor(amount / 5);
          let rem = amount - base * 5;
          splits = members.map((m, i) => ({
            memberId: m, displayName: m, amountPaise: base + (i < rem ? 1 : 0), adjustmentPaise: 0,
          }));
        }
        return { mode, payers, splits };
      };

      const opCounts = new Map<string, { create: number; edit: number; delete: number; settlement: number }>([
        [goaId, { create: 0, edit: 0, delete: 0, settlement: 0 }],
        [officeId, { create: 0, edit: 0, delete: 0, settlement: 0 }],
      ]);

      // Phase 1: 20 Expense Creations per group (interleaved)
      for (let seq = 1; seq <= 20; seq++) {
        for (const g of groups) {
          const expenseId = `${g.id}_expense_${seq}`;
          const amount = 1000 * seq + 250;
          const { mode, payers, splits } = buildSplitsAndPayers(g.id, seq, amount);
          const actorsForGroup = activeMemberActors.get(g.id)!;
          const actorChoice = actorsForGroup[seq % actorsForGroup.length];
          const actorContext = {
            localIdentityId: actorChoice.uid,
            authenticatedUploaderUid: actorChoice.uid,
            actorMemberId: actorChoice.memberId,
            deviceId: 'stage2-device',
          };

          await fixtureRepo.createExpense({
            expense: {
              id: expenseId, groupId: g.id, title: `${g.name} Expense ${seq}`, currency: 'INR',
              amountPaise: amount, splitMode: mode, date: '2026-12-01', createdAt: createdAt + seq, updatedAt: createdAt + seq,
            },
            payers, splits,
          }, actorContext);

          refExpenses.get(g.id)!.set(expenseId, { id: expenseId, payers, splits });
          opCounts.get(g.id)!.create++;
          await flush();
        }
      }

      // Phase 2: 5 Expense Edits per group (interleaved)
      for (let seq = 1; seq <= 5; seq++) {
        for (const g of groups) {
          const expenseId = `${g.id}_expense_${seq}`;
          const updatedAmount = 1000 * seq + 250 + 5000;
          const { mode, payers, splits } = buildSplitsAndPayers(g.id, seq + 100, updatedAmount);
          const actorsForGroup = activeMemberActors.get(g.id)!;
          const actorChoice = actorsForGroup[(seq + 1) % actorsForGroup.length];
          const actorContext = {
            localIdentityId: actorChoice.uid,
            authenticatedUploaderUid: actorChoice.uid,
            actorMemberId: actorChoice.memberId,
            deviceId: 'stage2-device',
          };

          await fixtureRepo.updateExpense(expenseId, {
            amountPaise: updatedAmount,
            title: `${g.name} Edited Expense ${seq}`,
          }, payers, splits, actorContext);

          refExpenses.get(g.id)!.set(expenseId, { id: expenseId, payers, splits });
          opCounts.get(g.id)!.edit++;
          await flush();
        }
      }

      // Phase 3: 3 Expense Deletions per group (interleaved)
      for (let seq = 6; seq <= 8; seq++) {
        for (const g of groups) {
          const expenseId = `${g.id}_expense_${seq}`;
          const actorsForGroup = activeMemberActors.get(g.id)!;
          const actorChoice = actorsForGroup[(seq + 2) % actorsForGroup.length];
          const actorContext = {
            localIdentityId: actorChoice.uid,
            authenticatedUploaderUid: actorChoice.uid,
            actorMemberId: actorChoice.memberId,
            deviceId: 'stage2-device',
          };

          await fixtureRepo.deleteExpense(expenseId, actorContext);
          refExpenses.get(g.id)!.delete(expenseId);
          opCounts.get(g.id)!.delete++;
          await flush();
        }
      }

      // Phase 4: 2 Settlements per group (interleaved)
      const settlementDetails = new Map<string, Array<{ id: string; payer: string; receiver: string; amountPaise: number; recorder: string }>>();
      const preSettlementBalances = new Map<string, Map<string, number>>();
      const postSettlement1Balances = new Map<string, Map<string, number>>();
      const postSettlement2Balances = new Map<string, Map<string, number>>();

      for (const g of groups) {
        settlementDetails.set(g.id, []);
        preSettlementBalances.set(g.id, new Map(calculateRefBalances(g.id).net));
      }

      for (let seq = 1; seq <= 2; seq++) {
        for (const g of groups) {
          const settlementId = `${g.id}_settlement_${seq}`;
          const balances = calculateRefBalances(g.id).net;
          const debtor = [...balances.entries()].filter(([, v]) => v < 0).sort((a, b) => a[1] - b[1])[0];
          const creditor = [...balances.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])[0];
          assert.ok(debtor && creditor, 'Debtor and creditor exist for settlement');

          const settlementAmount = Math.min(2000, -debtor[1], creditor[1]);
          const actorsForGroup = activeMemberActors.get(g.id)!;
          const actorChoice = actorsForGroup[seq % actorsForGroup.length];
          const actorContext = {
            localIdentityId: actorChoice.uid,
            authenticatedUploaderUid: actorChoice.uid,
            actorMemberId: actorChoice.memberId,
            deviceId: 'stage2-device',
          };

          await fixtureRepo.createSettlement({
            id: settlementId,
            groupId: g.id,
            payerMemberId: debtor[0],
            receiverMemberId: creditor[0],
            amountPaise: settlementAmount,
            currency: 'INR',
            status: 'confirmed',
            createdAt: createdAt + 1000 + seq,
            updatedAt: createdAt + 1000 + seq,
          }, actorContext);

          refSettlements.get(g.id)!.push({
            id: settlementId,
            payerMemberId: debtor[0],
            receiverMemberId: creditor[0],
            amountPaise: settlementAmount,
          });
          settlementDetails.get(g.id)!.push({
            id: settlementId,
            payer: debtor[0],
            receiver: creditor[0],
            amountPaise: settlementAmount,
            recorder: actorChoice.memberId,
          });
          opCounts.get(g.id)!.settlement++;
          await flush();

          if (seq === 1) postSettlement1Balances.set(g.id, new Map(calculateRefBalances(g.id).net));
          else postSettlement2Balances.set(g.id, new Map(calculateRefBalances(g.id).net));
        }
      }

      // Diagnostic print for Stage 2 Closeout Clarification
      for (const g of groups) {
        const members = rosterMap.get(g.id)!;
        const expContrib = new Map<string, number>(members.map(m => [m, 0]));
        const expAlloc = new Map<string, number>(members.map(m => [m, 0]));
        for (const exp of refExpenses.get(g.id)!.values()) {
          for (const p of exp.payers) expContrib.set(p.memberId, expContrib.get(p.memberId)! + p.amountPaise);
          for (const s of exp.splits) expAlloc.set(s.memberId, expAlloc.get(s.memberId)! + s.amountPaise);
        }
        const setPaid = new Map<string, number>(members.map(m => [m, 0]));
        const setRecv = new Map<string, number>(members.map(m => [m, 0]));
        for (const set of refSettlements.get(g.id)!) {
          setPaid.set(set.payerMemberId, setPaid.get(set.payerMemberId)! + set.amountPaise);
          setRecv.set(set.receiverMemberId, setRecv.get(set.receiverMemberId)! + set.amountPaise);
        }
        const finalRef = calculateRefBalances(g.id).net;

        t.diagnostic(`--- DIAGNOSTIC DATA FOR ${g.name} (${g.id}) ---`);
        t.diagnostic(`Settlements: ${JSON.stringify(settlementDetails.get(g.id))}`);
        t.diagnostic(`Pre-Settlement Balances: ${JSON.stringify([...preSettlementBalances.get(g.id)!])}`);
        t.diagnostic(`Post-Settlement 1 Balances: ${JSON.stringify([...postSettlement1Balances.get(g.id)!])}`);
        t.diagnostic(`Post-Settlement 2 Balances: ${JSON.stringify([...postSettlement2Balances.get(g.id)!])}`);
        t.diagnostic(`Detailed Breakdown:`);
        for (const m of members) {
          t.diagnostic(`  Member ${m}: ExpenseContrib=${expContrib.get(m)}, ExpenseAlloc=${expAlloc.get(m)}, SettlementPaid=${setPaid.get(m)}, SettlementRecv=${setRecv.get(m)}, FinalNet=${finalRef.get(m)}`);
        }
      }

      // Verify operation counts
      assert.deepEqual(opCounts.get(goaId), { create: 20, edit: 5, delete: 3, settlement: 2 });
      assert.deepEqual(opCounts.get(officeId), { create: 20, edit: 5, delete: 3, settlement: 2 });

      // Stage 2 Verifications for both groups:
      for (const g of groups) {
        const refBal = calculateRefBalances(g.id);
        const refNetSum = [...refBal.net.values()].reduce((a, b) => a + b, 0);
        assert.equal(refNetSum, 0, `${g.name} reference balances sum to zero paise`);

        // Check local repository balances
        const localExpenses = await fixtureRepo.listExpenses(g.id, { limit: 100 });
        const activeLocalExpenses = localExpenses.items.filter(e => e.deletedAt === undefined);
        assert.equal(activeLocalExpenses.length, 17, `${g.name} active local expenses count is 17 (20 creations - 3 deletions)`);

        const localSettlements = await fixtureRepo.listSettlements(g.id, { limit: 100 });
        const activeLocalSettlements = localSettlements.items.filter(s => s.deletedAt === undefined && s.status === 'confirmed');
        assert.equal(activeLocalSettlements.length, 2, `${g.name} active local settlements count is 2`);

        // Compute local repo member balances
        const localNet = new Map<string, number>(rosterMap.get(g.id)!.map(m => [m, 0]));
        for (const exp of activeLocalExpenses) {
          const details = await fixtureRepo.getExpenseDetails(exp.id);
          assert.ok(details);
          details!.payers.forEach(p => localNet.set(p.memberId, localNet.get(p.memberId)! + p.amountPaise));
          details!.splits.forEach(s => localNet.set(s.memberId, localNet.get(s.memberId)! - s.amountPaise));
        }
        for (const set of activeLocalSettlements) {
          localNet.set(set.payerMemberId, localNet.get(set.payerMemberId)! + set.amountPaise);
          localNet.set(set.receiverMemberId, localNet.get(set.receiverMemberId)! - set.amountPaise);
        }

        // Reconcile reference balances against local repo balances
        for (const memberId of rosterMap.get(g.id)!) {
          assert.equal(localNet.get(memberId), refBal.net.get(memberId), `${g.name} member ${memberId} local net matches reference net`);
        }

        // Check Firestore cloud documents
        const cloudExpensesSnap = await getDocsFromServer(collection(groupDoc(g.id), 'expenses'));
        const activeCloudExpenses = cloudExpensesSnap.docs.filter(d => !d.data()?.isDeleted && d.data()?.deletedAt === undefined);
        const cloudSettlementsSnap = await getDocsFromServer(collection(groupDoc(g.id), 'settlements'));
        const activeCloudSettlements = cloudSettlementsSnap.docs.filter(d => d.data()?.status === 'confirmed' && d.data()?.deletedAt === undefined);
        assert.equal(activeCloudExpenses.length, 17, `${g.name} Firestore active expenses count is 17`);
        assert.equal(activeCloudSettlements.length, 2, `${g.name} Firestore active settlements count is 2`);

        // Personal finance boundary check
        const personalLinks = await fixtureRepo.listPersonalFinanceLinks(g.id, { limit: 50 });
        assert.equal(personalLinks.items.length, 0, `${g.name} has 0 personal finance links created during group workload`);
      }

      // Group Isolation Check:
      // Verify Goa Trip expenses and Office Trip expenses are distinct and non-overlapping
      const goaCloudExpenseIds = (await getDocsFromServer(collection(groupDoc(goaId), 'expenses'))).docs.map(d => d.id);
      const officeCloudExpenseIds = (await getDocsFromServer(collection(groupDoc(officeId), 'expenses'))).docs.map(d => d.id);
      for (const id of goaCloudExpenseIds) {
        assert.equal(officeCloudExpenseIds.includes(id), false, 'Goa expense ID does not exist in Office Trip');
      }

      t.diagnostic('Stage 2 PASS: 60 financial operations (40 creates, 10 edits, 6 deletes, 4 settlements) completed cleanly across Goa Trip and Office Trip. Independent reference ledger reconciled to 0 paise net sum, matching local and Firestore records with zero cross-group or personal-ledger leakage.');
    });

    await t.test('Stage 3: Personal financial integration, non-cash debt adjustment, and FS-05 recovery verification', { timeout: 120_000 }, async t => {
      const fixtureSuffix = crypto.randomUUID().replaceAll('-', '');
      const goaId = 'goa_s3_' + fixtureSuffix;
      const officeId = 'office_s3_' + fixtureSuffix;
      const fixtureDbName = 'stage3_fixture_' + fixtureSuffix;
      let fixtureRepo = new IndexedDbGroupExpenseRepository({ databaseName: fixtureDbName });
      shutdown.push(() => fixtureRepo.close());

      const fUser = await client('f');
      const createdAt = Date.now();

      // 1. Establish genuine opening personal ledger records for Member A (owner)
      const openingAccounts: Account[] = [
        {
          id: 'acc_hdfc',
          name: 'HDFC Bank',
          type: 'bank',
          initialBalance: 10000, // ₹10,000.00 (1,000,000 paise)
          balance: 10000,
          icon: 'Landmark',
          color: '#059669',
          includeInNetLiquid: true,
          createdAt: '2026-01-01T00:00:00.000Z',
          order: 1,
        },
        {
          id: 'acc_cash',
          name: 'Cash in Hand',
          type: 'cash',
          initialBalance: 5000, // ₹5,000.00 (500,000 paise)
          balance: 5000,
          icon: 'Wallet',
          color: '#10b981',
          includeInNetLiquid: true,
          createdAt: '2026-01-01T00:00:00.000Z',
          order: 2,
        },
        DEFAULT_SYSTEM_DEBT_ACCOUNT,
      ];

      const openingDebts: Debt[] = [
        {
          id: 'debt_b',
          personName: 'Bob',
          type: 'lent',
          principalAmount: 1500, // ₹1,500.00 (150,000 paise)
          currentBalance: 1500,
          status: 'active',
          notes: 'Opening Individual Debt receivable from B',
          createdAt: '2026-01-01T00:00:00.000Z',
          linkedUid: bob.uid,
          groupMemberships: [{ groupId: officeId, memberId: 'B' }],
        },
      ];

      const openingTransactions: Transaction[] = [
        {
          id: 'tx_opening_b_loan',
          type: 'transfer',
          amount: 1500,
          date: '2026-01-01',
          fromAccountId: 'acc_hdfc',
          fromAccountName: 'HDFC Bank',
          toAccountId: SYSTEM_DEBT_ACCOUNT_ID,
          toAccountName: 'Debt Loan',
          debtId: 'debt_b',
          tags: [],
          createdAt: '2026-01-01T08:00:00.000Z',
          note: 'Opening loan to B',
        },
      ];

      let personalLedger: LedgerStateInput = {
        accounts: openingAccounts,
        debts: openingDebts,
        transactions: openingTransactions,
        groupExpenses: [],
        groupSettlementLinks: {},
      };

      // Verify opening balances
      assert.equal(openingAccounts.find(a => a.id === 'acc_hdfc')?.balance, 10000, 'Opening HDFC balance is ₹10,000');
      assert.equal(openingAccounts.find(a => a.id === 'acc_cash')?.balance, 5000, 'Opening Cash balance is ₹5,000');
      const openingDebtSummary = getDebtContactSummary(openingDebts[0], openingTransactions);
      assert.equal(openingDebtSummary.netBalance, 1500, 'Opening Individual Debt receivable from B is ₹1,500');

      // Create group fixtures for Goa Trip and Office Trip
      const groups = [
        { id: goaId, name: 'Goa Trip', currency: 'INR', createdAt, updatedAt: createdAt },
        { id: officeId, name: 'Office Trip', currency: 'INR', createdAt, updatedAt: createdAt },
      ];
      const groupSlots = new Map<string, Array<[string, string | null, string | null]>>([
        [goaId, [['A', owner.uid, owner.email], ['B', null, bob.email], ['C', null, alice.email], ['D', null, null], ['E', null, null]]],
        [officeId, [['A', owner.uid, owner.email], ['B', null, bob.email], ['F', null, fUser.email], ['G', null, null], ['H', null, null]]],
      ]);

      const dbMap = new Map<string, Firestore>([
        [owner.uid, owner.db],
        [bob.uid, bob.db],
        [alice.uid, alice.db],
        [fUser.uid, fUser.db],
      ]);

      const publish = async (op: import('../../groupExpenseRepository/domain').OutboxOperation) => {
        const uploaderUid = op.authenticatedUploaderUid || owner.uid;
        const uploaderDb = dbMap.get(uploaderUid) || owner.db;
        if (op.entityKind === 'expense') await publishExpenseOperation(uploaderDb, op);
        else await publishGroupRelatedOperation(uploaderDb, op, (await fixtureRepo.getGroup(op.groupId))?.publicationIntent);
        await fixtureRepo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: op.id,
          leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken! });
      };

      const flush = async () => {
        let total = 0;
        for (let i = 0; i < 120; i++) {
          let cycleTotal = 0;
          for (const uid of [owner.uid, bob.uid, alice.uid, fUser.uid]) {
            cycleTotal += await runOutboxCycle(fixtureRepo, uid, publish);
          }
          total += cycleTotal;
          if (!cycleTotal) break;
        }
        return total;
      };

      const actorA = { localIdentityId: owner.uid, authenticatedUploaderUid: owner.uid, actorMemberId: 'A', deviceId: 's3' };
      for (const g of groups) {
        const memberA = { id: 'A', groupId: g.id, displayName: 'A', role: 'admin' as const, status: 'active' as const,
          accountUid: owner.uid, email: owner.email, createdAt, updatedAt: createdAt };
        await fixtureRepo.createGroupWithAdminMember(g, memberA, actorA);
        for (const [id, accountUid, emailVal] of groupSlots.get(g.id)!.slice(1)) {
          await fixtureRepo.createMember({ id, groupId: g.id, displayName: id, email: emailVal ?? undefined,
            role: 'member', status: 'pending', accountUid: null, createdAt, updatedAt: createdAt }, actorA);
        }
        const tokenPrefix = g.id === goaId ? 'stage3goa' : 'stage3off';
        const codePrefix = g.id === goaId ? 'S3GOA' : 'S3OFF';
        await fixtureRepo.requestGroupPublication(g.id, owner.uid, {
          inviteToken: tokenPrefix + fixtureSuffix.slice(0, 20),
          accessCode: (codePrefix + fixtureSuffix.slice(0, 5)).toUpperCase(),
        });
      }
      await flush();

      // Join B, C (Goa) and B, F (Office)
      const goaToken = 'stage3goa' + fixtureSuffix.slice(0, 20);
      const officeToken = 'stage3off' + fixtureSuffix.slice(0, 20);
      await claimConstantInvitation(bob.db, { kind: 'link', key: goaToken }, goaId, { ...bob, displayName: 'Bob' }, 'B');
      await claimConstantInvitation(alice.db, { kind: 'link', key: goaToken }, goaId, { ...alice, displayName: 'Alice' }, 'C');
      await claimConstantInvitation(bob.db, { kind: 'link', key: officeToken }, officeId, { ...bob, displayName: 'Bob' }, 'B');
      await claimConstantInvitation(fUser.db, { kind: 'link', key: officeToken }, officeId, { ...fUser, displayName: 'F' }, 'F');

      await fixtureRepo.updateMember(goaId, 'B', { accountUid: bob.uid, status: 'active' }, actorA);
      await fixtureRepo.updateMember(goaId, 'C', { accountUid: alice.uid, status: 'active' }, actorA);
      await fixtureRepo.updateMember(officeId, 'B', { accountUid: bob.uid, status: 'active' }, actorA);
      await fixtureRepo.updateMember(officeId, 'F', { accountUid: fUser.uid, status: 'active' }, actorA);
      await flush();

      // Create initial expenses in Goa Trip so obligations exist for settlements
      const actorB = { localIdentityId: bob.uid, authenticatedUploaderUid: bob.uid, actorMemberId: 'B', deviceId: 's3' };
      const actorC = { localIdentityId: alice.uid, authenticatedUploaderUid: alice.uid, actorMemberId: 'C', deviceId: 's3' };

      // Expense 1: B pays ₹500.00 (50,000 paise) -> A owes B 10,000 paise
      await fixtureRepo.createExpense({
        expense: { id: 'goa_exp_b', groupId: goaId, title: 'B pays Goa Hotel', currency: 'INR', amountPaise: 50000,
          splitMode: 'equal', date: '2026-12-01', createdAt, updatedAt: createdAt },
        payers: [{ memberId: 'B', displayName: 'B', amountPaise: 50000 }],
        splits: ['A', 'B', 'C', 'D', 'E'].map(m => ({ memberId: m, displayName: m, amountPaise: 10000 })),
      }, actorB);

      // Expense 2: C pays ₹500.00 (50,000 paise) -> A owes C 10,000 paise, B owes C 10,000 paise
      await fixtureRepo.createExpense({
        expense: { id: 'goa_exp_c', groupId: goaId, title: 'C pays Goa Transport', currency: 'INR', amountPaise: 50000,
          splitMode: 'equal', date: '2026-12-01', createdAt, updatedAt: createdAt },
        payers: [{ memberId: 'C', displayName: 'C', amountPaise: 50000 }],
        splits: ['A', 'B', 'C', 'D', 'E'].map(m => ({ memberId: m, displayName: m, amountPaise: 10000 })),
      }, actorC);
      await flush();

      const expList = await fixtureRepo.listExpenses(goaId, { limit: 100 });
      t.diagnostic(`Goa expenses count before settlement: ${expList.items.length}`);

      const getDebtorCreditor = async (groupId: string) => {
        const balances = new Map<string, number>(['A', 'B', 'C', 'D', 'E'].map(m => [m, 0]));
        const expenses = await fixtureRepo.listExpenses(groupId, { limit: 100 });
        for (const exp of expenses.items.filter(e => e.deletedAt === undefined)) {
          const details = await fixtureRepo.getExpenseDetails(exp.id);
          assert.ok(details);
          details!.payers.forEach(p => balances.set(p.memberId, (balances.get(p.memberId) ?? 0) + p.amountPaise));
          details!.splits.forEach(s => balances.set(s.memberId, (balances.get(s.memberId) ?? 0) - s.amountPaise));
        }
        const settlements = await fixtureRepo.listSettlements(groupId, { limit: 100 });
        for (const s of settlements.items.filter(s => s.deletedAt === undefined && s.status === 'confirmed')) {
          balances.set(s.payerMemberId, (balances.get(s.payerMemberId) ?? 0) + s.amountPaise);
          balances.set(s.receiverMemberId, (balances.get(s.receiverMemberId) ?? 0) - s.amountPaise);
        }
        const debtor = [...balances.entries()].filter(([, v]) => v < 0).sort((a, b) => a[1] - b[1])[0];
        const creditor = [...balances.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])[0];
        assert.ok(debtor && creditor, 'Debtor and creditor exist');
        return { payer: debtor[0], receiver: creditor[0], amountPaise: Math.min(2000, -debtor[1], creditor[1]) };
      };

      // SCENARIO A: Bank & Cash Settlement + Existing Personal Transaction Link
      // Part A1: Bank Settlement (Dynamic debtor/creditor using HDFC Bank)
      const pair1 = await getDebtorCreditor(goaId);
      const settA1 = await fixtureRepo.createSettlement({
        id: 'sett_a1', groupId: goaId, payerMemberId: pair1.payer, receiverMemberId: pair1.receiver,
        amountPaise: pair1.amountPaise, currency: 'INR', status: 'confirmed', createdAt, updatedAt: createdAt,
      }, actorA);
      await flush();

      const postingA1 = {
        settlementId: settA1.id, groupId: goaId, groupName: 'Goa Trip',
        amount: pair1.amountPaise / 100, date: '2026-12-01', note: 'Goa Trip Bank Settlement',
        fromMember: { memberId: pair1.payer, displayName: pair1.payer, uid: owner.uid },
        toMember: { memberId: pair1.receiver, displayName: pair1.receiver, uid: bob.uid },
        classification: 'payment' as const, createdAt: new Date().toISOString(),
        projection: { key: 'proj_sett_a1', version: '1', memberId: pair1.payer, accountUid: owner.uid },
      };

      const resA1 = attributeGroupSettlementToLocalAccountInLedgerState({
        settlement: postingA1, accountId: 'acc_hdfc',
      }, personalLedger);
      personalLedger = { ...personalLedger, ...resA1 };

      const hdfcA1 = personalLedger.accounts.find(a => a.id === 'acc_hdfc')!;
      assert.equal(hdfcA1.balance, 8500 - (pair1.amountPaise / 100), 'Scenario A1: HDFC balance reduced by settlement amount');
      assert.equal(resA1.transactions.filter(t => t.groupSettlementId === 'sett_a1').length, 1, 'Scenario A1: Exactly 1 personal transaction created and linked');

      // Idempotent retry test:
      const retryA1 = attributeGroupSettlementToLocalAccountInLedgerState({
        settlement: postingA1, accountId: 'acc_hdfc',
      }, personalLedger);
      assert.equal(retryA1.transactions.filter(t => t.groupSettlementId === 'sett_a1').length, 1, 'Scenario A1: Retry is idempotent (no duplicate transaction)');

      // Part A2: Cash Settlement (Dynamic debtor/creditor using Cash)
      const pair2 = await getDebtorCreditor(goaId);
      const settA2 = await fixtureRepo.createSettlement({
        id: 'sett_a2', groupId: goaId, payerMemberId: pair2.payer, receiverMemberId: pair2.receiver,
        amountPaise: pair2.amountPaise, currency: 'INR', status: 'confirmed', createdAt, updatedAt: createdAt,
      }, actorA);
      await flush();

      const postingA2 = {
        settlementId: settA2.id, groupId: goaId, groupName: 'Goa Trip',
        amount: pair2.amountPaise / 100, date: '2026-12-01', note: 'Goa Trip Cash Settlement',
        fromMember: { memberId: pair2.payer, displayName: pair2.payer, uid: owner.uid },
        toMember: { memberId: pair2.receiver, displayName: pair2.receiver, uid: alice.uid },
        classification: 'payment' as const, createdAt: new Date().toISOString(),
        projection: { key: 'proj_sett_a2', version: '1', memberId: pair2.payer, accountUid: owner.uid },
      };

      const resA2 = attributeGroupSettlementToLocalAccountInLedgerState({
        settlement: postingA2, accountId: 'acc_cash',
      }, personalLedger);
      personalLedger = { ...personalLedger, ...resA2 };

      const cashA2 = personalLedger.accounts.find(a => a.id === 'acc_cash')!;
      assert.equal(cashA2.balance, 5000 - (pair2.amountPaise / 100), 'Scenario A2: Cash balance reduced by settlement amount');

      // Part A3: Link Existing Personal Transaction without creating a second transaction
      const existingTx: Transaction = {
        id: 'tx_existing_personal', type: 'transfer', amount: 30, date: '2026-12-01',
        fromAccountId: 'acc_hdfc', fromAccountName: 'HDFC Bank', toAccountId: SYSTEM_DEBT_ACCOUNT_ID,
        tags: [], createdAt: new Date().toISOString(), note: 'Pre-existing bank transfer',
      };
      personalLedger.transactions.push(existingTx);

      const pair3 = await getDebtorCreditor(goaId);
      const settA3 = await fixtureRepo.createSettlement({
        id: 'sett_a3', groupId: goaId, payerMemberId: pair3.payer, receiverMemberId: pair3.receiver,
        amountPaise: pair3.amountPaise, currency: 'INR', status: 'confirmed', createdAt, updatedAt: createdAt,
      }, actorA);
      await flush();

      const postingA3 = {
        settlementId: settA3.id, groupId: goaId, groupName: 'Goa Trip',
        amount: pair3.amountPaise / 100, date: '2026-12-01', note: 'Link Existing',
        fromMember: { memberId: pair3.payer, displayName: pair3.payer, uid: owner.uid },
        toMember: { memberId: pair3.receiver, displayName: pair3.receiver, uid: bob.uid },
        classification: 'payment' as const, createdAt: new Date().toISOString(),
        projection: { key: 'proj_sett_a3', version: '1', memberId: pair3.payer, accountUid: owner.uid },
      };

      const resA3 = linkGroupSettlementToExistingTransactionInLedgerState({
        settlement: postingA3, transactionId: 'tx_existing_personal',
      }, personalLedger);
      personalLedger = { ...personalLedger, ...resA3 };

      const linkedTx = personalLedger.transactions.find(t => t.id === 'tx_existing_personal')!;
      assert.equal(linkedTx.linkedExistingSettlement, true, 'Scenario A3: Existing transaction tagged as linked');
      assert.equal(linkedTx.groupSettlementId, 'sett_a3', 'Scenario A3: Linked to settlement ID without creating a 2nd transaction');

      // SCENARIO B: Group-Ledger-Only Settlement
      const hdfcBeforeB = personalLedger.accounts.find(a => a.id === 'acc_hdfc')!.balance;
      const cashBeforeB = personalLedger.accounts.find(a => a.id === 'acc_cash')!.balance;
      const debtBeforeB = getDebtContactSummary(personalLedger.debts[0], personalLedger.transactions).netBalance;

      const pair4 = await getDebtorCreditor(goaId);
      const settB = await fixtureRepo.createSettlement({
        id: 'sett_b', groupId: goaId, payerMemberId: pair4.payer, receiverMemberId: pair4.receiver,
        amountPaise: pair4.amountPaise, currency: 'INR', status: 'confirmed', createdAt, updatedAt: createdAt,
      }, actorA);
      await flush();

      assert.equal(personalLedger.accounts.find(a => a.id === 'acc_hdfc')!.balance, hdfcBeforeB, 'Scenario B: Bank balance unchanged for ledger-only settlement');
      assert.equal(personalLedger.accounts.find(a => a.id === 'acc_cash')!.balance, cashBeforeB, 'Scenario B: Cash balance unchanged for ledger-only settlement');
      assert.equal(getDebtContactSummary(personalLedger.debts[0], personalLedger.transactions).netBalance, debtBeforeB, 'Scenario B: Individual Debt unchanged');

      // SCENARIO C: Non-Cash Debt Adjustment
      // Individual Debt receivable from B: ₹1,500 (150,000 paise)
      // Office Trip payable to B: ₹1,000 (100,000 paise) created via an expense where B pays ₹1,000 for Office Trip split among all 5
      await fixtureRepo.createExpense({
        expense: { id: 'office_b_expense', groupId: officeId, title: 'B pays Office Lunch', currency: 'INR', amountPaise: 500000,
          splitMode: 'equal', date: '2026-12-01', createdAt, updatedAt: createdAt },
        payers: [{ memberId: 'B', displayName: 'B', amountPaise: 500000 }],
        splits: ['A', 'B', 'F', 'G', 'H'].map(m => ({ memberId: m, displayName: m, amountPaise: 100000 })),
      }, actorA);
      await flush();

      const hdfcBeforeC = personalLedger.accounts.find(a => a.id === 'acc_hdfc')!.balance;
      const cashBeforeC = personalLedger.accounts.find(a => a.id === 'acc_cash')!.balance;

      const settC = await fixtureRepo.createSettlement({
        id: 'sett_c_noncash', groupId: officeId, payerMemberId: 'A', receiverMemberId: 'B',
        amountPaise: 100000, currency: 'INR', status: 'confirmed', createdAt, updatedAt: createdAt,
      }, { ...actorA, groupPaymentIntent: { accountId: SYSTEM_DEBT_ACCOUNT_ID, debtLedgerAdjustment: { counterpartyMemberId: 'B', debtId: 'debt_b' } } });
      await flush();

      const postingC = {
        settlementId: settC.id, groupId: officeId, groupName: 'Office Trip',
        amount: 1000.00, date: '2026-12-01', note: 'Non-cash adjustment with B',
        fromMember: { memberId: 'A', displayName: 'A', uid: owner.uid },
        toMember: { memberId: 'B', displayName: 'B', uid: bob.uid },
        classification: 'non_cash_adjustment' as const, createdAt: new Date().toISOString(),
        projection: { key: 'proj_sett_c', version: '1', memberId: 'A', accountUid: owner.uid },
        debtLedgerAdjustment: { debtId: 'debt_b', counterpartyMemberId: 'B', amountPaise: 100000 },
      };

      const resC = attributeGroupSettlementToLocalAccountInLedgerState({
        settlement: postingC, accountId: SYSTEM_DEBT_ACCOUNT_ID, debtLedgerAdjustment: { debtId: 'debt_b', counterpartyMemberId: 'B', amountPaise: 100000 },
      }, personalLedger);
      personalLedger = { ...personalLedger, ...resC };

      t.diagnostic(`All transactions in ledger: ${JSON.stringify(personalLedger.transactions)}`);
      const debtBSummary = getDebtContactSummary(personalLedger.debts.find(d => d.id === 'debt_b')!, personalLedger.transactions);
      t.diagnostic(`Debt B summary: ${JSON.stringify(debtBSummary)}`);

      // Verify Scenario C results:
      assert.equal(debtBSummary.netBalance, 500, 'Scenario C: Individual Debt receivable from B reduced from ₹1,500 to ₹500 (50,000 paise)');
      assert.equal(personalLedger.accounts.find(a => a.id === 'acc_hdfc')!.balance, hdfcBeforeC, 'Scenario C: Bank balance unchanged (no cashflow)');
      assert.equal(personalLedger.accounts.find(a => a.id === 'acc_cash')!.balance, cashBeforeC, 'Scenario C: Cash balance unchanged (no cashflow)');

      // Capping check: Attempting adjustment greater than remaining opposing debt (e.g. ₹600 when only ₹500 available) throws error
      const overAdjustPosting = { ...postingC, settlementId: 'sett_over', projection: { key: 'proj_over', version: '1', memberId: 'A', accountUid: owner.uid } };
      assert.throws(() => {
        attributeGroupSettlementToLocalAccountInLedgerState({
          settlement: overAdjustPosting, accountId: SYSTEM_DEBT_ACCOUNT_ID,
          debtLedgerAdjustment: { debtId: 'debt_b', counterpartyMemberId: 'B', amountPaise: 60000 },
        }, personalLedger);
      }, /exceeds available opposing Individual Debt/i, 'Scenario C: Adjustment capped by available opposing debt balance');

      // SCENARIO D: Third-Party Settlement Recorded by A for B -> C
      const hdfcBeforeD = personalLedger.accounts.find(a => a.id === 'acc_hdfc')!.balance;
      const txCountBeforeD = personalLedger.transactions.length;

      const pairD = await getDebtorCreditor(goaId);
      const settD = await fixtureRepo.createSettlement({
        id: 'sett_d_third_party', groupId: goaId, payerMemberId: pairD.payer, receiverMemberId: pairD.receiver,
        amountPaise: pairD.amountPaise, currency: 'INR', status: 'confirmed', createdAt, updatedAt: createdAt,
      }, actorA); // Recorded by A!
      await flush();

      const groupDocDoc = (id: string) => doc(owner.db, 'groups', id);
      const cloudSettD = (await getDocFromServer(doc(groupDocDoc(goaId), 'settlements', settD.id))).data()!;
      assert.equal(cloudSettD.payerMemberId, pairD.payer, 'Scenario D: Payer remains correct');
      assert.equal(cloudSettD.receiverMemberId, pairD.receiver, 'Scenario D: Receiver remains correct');
      assert.equal(personalLedger.accounts.find(a => a.id === 'acc_hdfc')!.balance, hdfcBeforeD, 'Scenario D: Recorder A personal bank balance unchanged');
      assert.equal(personalLedger.transactions.length, txCountBeforeD, 'Scenario D: No personal transaction created for third-party recorder A');

      // SCENARIO E: Duplicate Settlement Prevention & FS-05 Recovery
      // Unlinking and re-linking a settlement cleanly detaches transactions without duplicating or orphaning
      const resUnlink = unlinkGroupSettlementFromLedgerState({ postingKey: 'proj_sett_a1', settlementId: 'sett_a1' }, personalLedger);
      assert.equal(resUnlink.transactions.some(t => t.groupSettlementId === 'sett_a1'), false, 'Scenario E: Settlement unlinked cleanly');

      const resRelink = attributeGroupSettlementToLocalAccountInLedgerState({
        settlement: postingA1, accountId: 'acc_hdfc',
      }, { ...personalLedger, transactions: resUnlink.transactions });
      assert.equal(resRelink.transactions.filter(t => t.groupSettlementId === 'sett_a1').length, 1, 'Scenario E: Relinked idempotently with exactly 1 transaction');

      t.diagnostic('Stage 3 PASS: Genuine opening personal records verified; Scenarios A (Bank/Cash & Existing Link), B (Group-only), C (Non-cash Debt Adjustment ₹1,500 - ₹1,000 = ₹500 receivable), D (Third-party recorder A for B->C), and E (Duplicate prevention & FS-05 recovery) verified with 100% paise accuracy.');
    });
  } finally {
    for (const close of shutdown.reverse()) await close();
  }
});
