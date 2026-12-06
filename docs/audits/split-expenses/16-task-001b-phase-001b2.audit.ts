import 'fake-indexeddb/auto';

import assert from 'node:assert/strict';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential } from 'firebase/auth';
import {
  collection,
  connectFirestoreEmulator,
  doc,
  getDocFromServer,
  getDocsFromServer,
  getFirestore,
  setDoc,
  serverTimestamp,
  writeBatch,
  type DocumentData,
  type Firestore,
} from 'firebase/firestore';
import { hashRemoteCausalEnvelope, hashSettlementSnapshot, IndexedDbGroupExpenseRepository } from '../../../src/groupExpenseRepository/indexedDbRepository';
import type { ActorContext, OutboxOperation, Settlement } from '../../../src/groupExpenseRepository/domain';
import { claimConstantInvitation } from '../../../src/services/firebase/constantInvitation';
import { decodeExpenseDocument } from '../../../src/services/firebase/expenseWire';
import { publishExpenseOperation } from '../../../src/services/firebase/expensePublication';
import { decodeSettlementDocument, publishGroupRelatedOperation } from '../../../src/services/firebase/groupPublication';
import { runOutboxCycle } from '../../../src/services/firebase/outboxWorker';
import { computeGroupBalanceSummary } from '../../../src/utils/groupBalanceEngine';

const PROJECT_ID = 'demo-finsync-task001b2';
const AUTH_HOST = '127.0.0.1';
const FIRESTORE_HOST = '127.0.0.1';
const AUTH_PORT = 9099;
const FIRESTORE_PORT = 8085;
const ENABLED = { __testOverrideFlags: { deletionEnabled: true, cleanupEnabled: true } } as const;

if (
  process.env.GCLOUD_PROJECT !== PROJECT_ID ||
  process.env.FIRESTORE_EMULATOR_HOST !== `${FIRESTORE_HOST}:${FIRESTORE_PORT}` ||
  process.env.FIREBASE_AUTH_EMULATOR_HOST !== `${AUTH_HOST}:${AUTH_PORT}`
) {
  throw new Error('Run only against the isolated demo-* Auth and Firestore emulators.');
}

type Client = { app: ReturnType<typeof initializeApp>; db: Firestore; uid: string; email: string };

const clients: Client[] = [];
const repositories: IndexedDbGroupExpenseRepository[] = [];

async function makeClient(label: 'alice' | 'bob'): Promise<Client> {
  const app = initializeApp(
    { projectId: PROJECT_ID, apiKey: 'fake-api-key', appId: `1:001b2:web:${label}` },
    `task001b2-${label}`,
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${AUTH_HOST}:${AUTH_PORT}`, { disableWarnings: true });
  const db = getFirestore(app);
  connectFirestoreEmulator(db, FIRESTORE_HOST, FIRESTORE_PORT);
  const email = `${label}.task001b2@example.test`;
  const signedIn = await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({
    sub: `${label}-task001b2`, email, email_verified: true, name: label,
  })));
  await setDoc(doc(db, 'users', signedIn.user.uid), {
    uid: signedIn.user.uid, email, emailVerified: true, displayName: label,
    mobile: label === 'alice' ? '9876543210' : '9123456789', registrationCompleted: true,
  });
  const client = { app, db, uid: signedIn.user.uid, email };
  clients.push(client);
  return client;
}

function actor(client: Client, memberId: string): ActorContext {
  return {
    localIdentityId: client.uid,
    authenticatedUploaderUid: client.uid,
    actorMemberId: memberId,
    deviceId: `task001b2-${client.uid}`,
  };
}


const BASE_TIME = 1764547200000;
const RUN_ID = Date.now().toString(36);
const OPEN = { m_alice: 10000, m_bob: -10000, m_carol: 0 };
const SETTLED = { m_alice: 0, m_bob: 0, m_carol: 0 };

async function setupFixture(alice: Client, bob: Client, sequence: number) {
  const groupId = 'task001b2_' + RUN_ID + '_' + sequence;
  const expenseId = 'expense_' + groupId;
  const settlementId = 'settlement_' + groupId;
  const token = 'Task001B2AuditInvite' + RUN_ID + sequence;
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: groupId });
  repositories.push(repo);
  await repo.initialize();

  const actors = { alice: actor(alice, 'm_alice'), bob: actor(bob, 'm_bob') };
  const published = new Map<string, OutboxOperation>();
  const flush = async () => {
    for (let pass = 0; pass < 12; pass += 1) {
      let processed = 0;
      for (const client of [alice, bob]) {
        processed += await runOutboxCycle(repo, client.uid, async operation => {
          if (operation.entityKind === 'expense') {
            await publishExpenseOperation(client.db, operation);
          } else {
            await publishGroupRelatedOperation(client.db, operation, (await repo.getGroup(groupId))?.publicationIntent, ENABLED);
          }
          const acknowledged = await repo.acknowledgeOutboxOperation({
            operationId: operation.id,
            acknowledgementId: 'audit-ack-' + operation.id,
            leaseOwner: operation.leaseOwner!,
            leaseToken: operation.leaseToken!,
          });
          published.set(operation.id, acknowledged);
        }, undefined, undefined, groupId);
      }
      if (processed === 0) break;
    }
    assert.deepEqual((await repo.listPendingOutbox({ limit: 100 })).items, [], 'Fixture outbox did not drain');
  };

  await repo.createGroupWithAdminMember(
    { id: groupId, name: 'Settlement authorization audit', currency: 'INR', createdAt: BASE_TIME, updatedAt: BASE_TIME },
    {
      id: 'm_alice', groupId, displayName: 'Alice', role: 'admin', status: 'active',
      accountUid: alice.uid, email: alice.email, createdAt: BASE_TIME, updatedAt: BASE_TIME,
    },
    actors.alice,
  );
  await repo.createMember({
    id: 'm_bob', groupId, displayName: 'Bob', role: 'member', status: 'pending',
    accountUid: null, email: bob.email, createdAt: BASE_TIME, updatedAt: BASE_TIME,
  }, actors.alice);
  await repo.createMember({
    id: 'm_carol', groupId, displayName: 'Carol', role: 'member', status: 'pending',
    accountUid: null, createdAt: BASE_TIME, updatedAt: BASE_TIME,
  }, actors.alice);
  await repo.requestGroupPublication(groupId, alice.uid, { inviteToken: token, accessCode: ('Z' + RUN_ID + sequence).toUpperCase() });
  await flush();

  const claim = () => claimConstantInvitation(
    bob.db, { kind: 'link', key: token }, groupId,
    { uid: bob.uid, email: bob.email, displayName: 'Bob' }, 'm_bob',
  );
  await claim();
  await repo.updateMember(groupId, 'm_bob', { accountUid: bob.uid, status: 'active' }, actors.alice);
  await flush();

  await repo.createExpense({
    expense: {
      id: expenseId, groupId, title: 'Dinner', amountPaise: 10000, currency: 'INR',
      splitMode: 'exact', date: '2026-03-01', createdAt: BASE_TIME + 1, updatedAt: BASE_TIME + 1,
    },
    payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 10000 }],
    splits: [{ memberId: 'm_bob', displayName: 'Bob', amountPaise: 10000 }],
  }, actors.alice);
  await flush();

  const groupRef = doc(alice.db, 'groups', groupId);
  const headRef = (id: string) => doc(alice.db, 'groups', groupId, 'settlements', id);
  const receiptRef = (id: string) => doc(alice.db, 'groups', groupId, 'operationReceipts', id);
  const readGroup = async () => {
    const data = (await getDocFromServer(groupRef)).data();
    assert.ok(data && Number.isSafeInteger(data.financialRevision));
    return data as DocumentData & { financialRevision: number };
  };

  const projectBalances = (details: NonNullable<Awaited<ReturnType<typeof repo.getExpenseDetails>>>, settlements: Settlement[]) => {
    const ids = ['m_alice', 'm_bob', 'm_carol'];
    const rows = computeGroupBalanceSummary(
      groupId, ids, ids.map(id => ({ memberId: id, uid: id, displayName: id })),
      [{
        groupId, amountPaise: details.expense.amountPaise, isDeleted: details.expense.deletedAt !== undefined,
        payers: details.payers.map(row => ({ uid: row.memberId, displayName: row.displayName, amountPaise: row.amountPaise })),
        splits: details.splits.map(row => ({ uid: row.memberId, displayName: row.displayName, amountPaise: row.amountPaise })),
      }],
      settlements.filter(value => value.deletedAt === undefined).map(value => ({
        id: value.id, groupId, payerUID: value.payerMemberId, payerName: value.payerMemberId,
        receiverUID: value.receiverMemberId, receiverName: value.receiverMemberId, amountPaise: value.amountPaise,
        currency: value.currency, status: value.status, date: value.date ?? '',
        createdBy: value.provenance.localIdentityId, createdAt: value.createdAt, updatedAt: value.updatedAt,
      })),
    ).memberBalances;
    assert.equal(rows.reduce((sum, row) => sum + row.netBalancePaise, 0), 0);
    return Object.fromEntries(rows.map(row => [row.uid, row.netBalancePaise]));
  };

  const assertBalances = async (expected: Record<string, number>) => {
    const localExpense = await repo.getExpenseDetails(expenseId);
    assert.ok(localExpense);
    assert.deepEqual(projectBalances(localExpense, (await repo.listSettlements(groupId, { limit: 100 })).items), expected);
    const cloudExpense = (await getDocFromServer(doc(alice.db, 'groups', groupId, 'expenses', expenseId))).data();
    assert.ok(cloudExpense);
    const cloudHeads = await getDocsFromServer(collection(alice.db, 'groups', groupId, 'settlements'));
    const cloudSettlements = await Promise.all(cloudHeads.docs.map(async row =>
      (await decodeSettlementDocument(groupId, row.id, row.data())).value,
    ));
    const expense = await decodeExpenseDocument(groupId, expenseId, cloudExpense);
    assert.deepEqual(projectBalances(expense.value, cloudSettlements), expected);
  };

  const verifyPublication = async (value: Settlement, financialRevisionBefore: number, type: string) => {
    const operationId = value.causalHeadOperationIds[0];
    const operation = published.get(operationId);
    assert.equal(operation?.status, 'acknowledged', 'Outbox operation did not publish and acknowledge');
    assert.ok(operation);
    const [head, receipt, group, local] = await Promise.all([
      getDocFromServer(headRef(value.id)), getDocFromServer(receiptRef(operationId)),
      readGroup(), repo.getSettlement(value.id),
    ]);
    const data = head.data();
    assert.ok(data && local);
    await decodeSettlementDocument(groupId, value.id, data);
    const committedReceipt = receipt.data();
    assert.ok(committedReceipt);
    assert.equal(data.revision, value.revision);
    assert.equal(data.status, value.status);
    assert.equal(data.amountPaise, value.amountPaise);
    assert.equal(data.deletedAt, value.deletedAt);
    assert.equal(data.createdAt, value.createdAt);
    assert.equal(data.lastOperationId, operationId);
    assert.equal(data.payloadHash, value.payloadHash);
    assert.equal(local.revision, value.revision);
    assert.equal(local.syncStatus, 'synced');
    assert.equal(group.financialOperationId, operationId);
    assert.equal(group.financialRevision, financialRevisionBefore + 1);
    assert.equal(committedReceipt.operationType, type);
    assert.equal(committedReceipt.operationId, operationId);
    assert.equal(committedReceipt.entityId, value.id);
    assert.equal(committedReceipt.authenticatedUploaderUid, operation.authenticatedUploaderUid);
    assert.equal(committedReceipt.financialRevision, group.financialRevision);
    assert.equal(committedReceipt.payloadHash, value.payloadHash);
    assert.deepEqual(committedReceipt.settlementRevision, data.settlementRevision);
    return operation;
  };

  const create = async (status: Settlement['status'], id = settlementId, payer = 'm_bob', who = actors.bob) => {
    const before = await readGroup();
    const value = await repo.createSettlement({
      id, groupId, payerMemberId: payer, receiverMemberId: 'm_alice', amountPaise: 10000,
      currency: 'INR', status, date: '2026-03-02', createdAt: BASE_TIME + 2, updatedAt: BASE_TIME + 2,
    }, who);
    await flush();
    await verifyPublication(value, before.financialRevision, 'settlement.create');
    return value;
  };

  const change = async (id: string, patch: Parameters<typeof repo.updateSettlement>[1], who = actors.bob) => {
    const before = await readGroup();
    const value = await repo.updateSettlement(id, patch, who);
    await flush();
    return { value, operation: await verifyPublication(value, before.financialRevision, 'settlement.update') };
  };

  const depart = async (kind: 'left' | 'removed') => {
    if (kind === 'left') await repo.leaveGroup(groupId, 'm_bob', actors.bob);
    else await repo.removeMember(groupId, 'm_bob', actors.alice);
    await flush();
    const slot = (await getDocFromServer(doc(alice.db, 'groups', groupId, 'members', 'm_bob'))).data();
    assert.equal(slot?.status, kind);
    return slot;
  };

  const rejoin = async () => {
    await repo.reinviteMember(groupId, 'm_bob', { email: bob.email, invitedBy: alice.uid }, actors.alice);
    await flush();
    const ref = doc(alice.db, 'groups', groupId, 'members', 'm_bob');
    const pending = (await getDocFromServer(ref)).data();
    assert.ok(pending && pending.status === 'pending' && pending.previousBoundUid === bob.uid);
    assert.ok(Number.isSafeInteger(pending.leftAt) && pending.reinvitedAt > pending.leftAt);
    await claim();
    const active = (await getDocFromServer(ref)).data();
    assert.ok(active && active.status === 'active' && active.uid === bob.uid);
    assert.equal(active.leftAt, pending.leftAt);
    assert.equal(active.reinvitedAt, pending.reinvitedAt);
    assert.ok(!Object.hasOwn(active, 'previousBoundUid'));
  };

  return {
    repo, groupId, settlementId, actors, groupRef, headRef, receiptRef, readGroup, assertBalances,
    create, change, depart, rejoin, flush, verifyPublication, published,
  };
}

type Fixture = Awaited<ReturnType<typeof setupFixture>>;
type ProbeWrites = { head: DocumentData; receipt: DocumentData; group: DocumentData };
type Probe = {
  create?: boolean;
  facts?: Partial<Settlement>;
  modify?: (writes: ProbeWrites, value: Settlement) => void | Promise<void>;
  include?: Array<keyof ProbeWrites>;
};

async function denyAtomic(f: Fixture, label: string, probe: Probe, balance = OPEN) {
  const entityId = probe.create ? 'new_' + f.settlementId : f.settlementId;
  const before = await f.readGroup();
  const beforeHead = (await getDocFromServer(f.headRef(entityId))).data();
  const source = (await getDocFromServer(f.headRef(f.settlementId))).data();
  assert.ok(source && Boolean(beforeHead) !== Boolean(probe.create));
  const operationId = 'audit_' + label + '_' + f.groupId;
  const parentOperationIds: string[] = beforeHead ? [beforeHead.lastOperationId] : [];
  const previous = (await decodeSettlementDocument(f.groupId, f.settlementId, source)).value;
  const value: Settlement = {
    ...previous,
    id: entityId,
    revision: beforeHead ? previous.revision + 1 : 1,
    updatedAt: Date.now(),
    note: 'Audit control',
    causalHeadOperationIds: [operationId],
    causalAncestorOperationIds: beforeHead ? [...(previous.causalAncestorOperationIds ?? []), ...parentOperationIds] : [],
    provenance: {
      ...previous.provenance, localIdentityId: f.actors.alice.localIdentityId, deviceId: f.actors.alice.deviceId,
      actorMemberId: 'm_alice', authenticatedUploaderUid: f.actors.alice.authenticatedUploaderUid,
    },
    ...probe.facts,
  };
  value.localRevision = value.revision;
  value.payloadHash = await hashSettlementSnapshot(value);
  const proof = {
    operationId, groupId: f.groupId, entityId, resultRevision: value.revision,
    parentOperationIds, causalAncestorOperationIds: value.causalAncestorOperationIds,
    payloadHash: value.payloadHash,
    envelopeHash: await hashRemoteCausalEnvelope({ kind: 'settlement', value, operationId, parentOperationIds, causalEnvelopeVersion: 1 }),
  };
  const next = before.financialRevision + 1;
  const writes: ProbeWrites = {
    head: { ...JSON.parse(JSON.stringify(value)), lastOperationId: operationId, settlementRevision: proof },
    receipt: {
      operationId, groupId: f.groupId, entityId, entityType: 'settlement',
      operationType: probe.create ? 'settlement.create' : 'settlement.update',
      authenticatedUploaderUid: f.actors.alice.authenticatedUploaderUid,
      payloadHash: value.payloadHash, settlementRevision: proof, financialRevision: next, appliedAt: serverTimestamp(),
    },
    group: { financialRevision: next, financialOperationId: operationId },
  };
  await decodeSettlementDocument(f.groupId, entityId, writes.head);
  assert.equal(writes.head.revision, (beforeHead?.revision ?? 0) + 1);
  assert.deepEqual(proof.parentOperationIds, beforeHead ? [beforeHead.lastOperationId] : []);
  assert.equal(proof.payloadHash, writes.receipt.payloadHash);
  assert.equal(writes.receipt.financialRevision, writes.group.financialRevision);
  assert.equal((await getDocFromServer(f.receiptRef(operationId))).exists(), false);
  await f.assertBalances(balance);

  await probe.modify?.(writes, value);
  const batch = writeBatch(f.groupRef.firestore);
  const include = probe.include ?? ['group', 'head', 'receipt'];
  if (include.includes('group')) batch.update(f.groupRef, writes.group);
  if (include.includes('head')) batch.set(f.headRef(entityId), writes.head);
  if (include.includes('receipt')) batch.set(f.receiptRef(operationId), writes.receipt);
  await expectRulesDenial(label, () => batch.commit());
  assert.deepEqual(await f.readGroup(), before);
  assert.deepEqual((await getDocFromServer(f.headRef(entityId))).data(), beforeHead);
  assert.equal((await getDocFromServer(f.receiptRef(operationId))).exists(), false);
  assert.deepEqual((await f.repo.listPendingOutbox({ limit: 100 })).items, []);
  await f.assertBalances(balance);
}

async function expectRulesDenial(label: string, apply: () => Promise<unknown>) {
  await assert.rejects(apply, (error: unknown) => {
    const problem = error as { code?: string; message?: string };
    assert.equal(problem.code, 'permission-denied', label);
    assert.doesNotMatch(problem.message ?? '', /maximum of 1000 expressions|too many document access/i, label);
    return true;
  });
}

type Scenario = [string, (fixture: Fixture) => Promise<void>];

const incompleteWrites: Array<Array<keyof ProbeWrites>> = [
  ['head'], ['receipt'], ['group'], ['head', 'receipt'], ['receipt', 'group'], ['head', 'group'],
];

async function main() {
  const alice = await makeClient('alice');
  const bob = await makeClient('bob');
  const cases: Scenario[] = [
    ['create and duplicate delivery', async f => {
      const value = await f.create('confirmed');
      const before = await f.readGroup();
      const operation = f.published.get(value.causalHeadOperationIds[0]);
      assert.ok(operation);
      assert.equal(operation.status, 'acknowledged');
      await publishGroupRelatedOperation(bob.db, operation, (await f.repo.getGroup(f.groupId))?.publicationIntent, ENABLED);
      assert.deepEqual(await f.readGroup(), before);
      const receipt = (await getDocFromServer(f.receiptRef(operation.id))).data();
      assert.ok(receipt);
      const head = (await getDocFromServer(f.headRef(value.id))).data();
      assert.ok(head);
      const replay = writeBatch(bob.db);
      replay.update(doc(bob.db, f.groupRef.path), { financialRevision: before.financialRevision + 1, financialOperationId: operation.id });
      replay.set(doc(bob.db, f.headRef(value.id).path), head);
      replay.set(doc(bob.db, f.receiptRef(operation.id).path), { ...receipt, financialRevision: before.financialRevision + 1, appliedAt: serverTimestamp() });
      await expectRulesDenial('duplicate receipt write', () => replay.commit());
      assert.deepEqual(await f.readGroup(), before);
      assert.deepEqual((await getDocFromServer(f.headRef(value.id))).data(), head);
      assert.deepEqual((await getDocFromServer(f.receiptRef(operation.id))).data(), receipt);
      await f.assertBalances(SETTLED);
    }],
    ['permitted update', async f => {
      const value = await f.create('confirmed');
      const changed = (await f.change(value.id, { note: 'Approved edit', date: '2026-03-03' })).value;
      const head = (await getDocFromServer(f.headRef(value.id))).data();
      assert.equal(changed.revision, 2);
      assert.equal(head?.note, 'Approved edit');
      assert.equal(head?.date, '2026-03-03');
      await f.assertBalances(SETTLED);
    }],
    ['confirmation', async f => {
      const value = await f.create('proposed');
      await f.assertBalances(OPEN);
      await f.change(value.id, { status: 'confirmed', confirmedAt: BASE_TIME + 3 });
      await f.assertBalances(SETTLED);
    }],
    ['rejection', async f => {
      const value = await f.create('proposed');
      await f.change(value.id, { status: 'rejected', rejectedAt: BASE_TIME + 3 });
      await f.assertBalances(OPEN);
    }],
    ['reversal', async f => {
      const value = await f.create('confirmed');
      await f.assertBalances(SETTLED);
      await f.change(value.id, { status: 'reversed', reversedAt: BASE_TIME + 3 });
      await f.assertBalances(OPEN);
    }],
    ['soft deletion', async f => {
      const value = await f.create('confirmed');
      const before = await f.readGroup();
      const deleted = await f.repo.deleteSettlement(value.id, f.actors.bob);
      assert.ok(deleted.deletedAt);
      await f.flush();
      await f.verifyPublication(deleted, before.financialRevision, 'settlement.delete');
      await f.assertBalances(OPEN);
    }],
    ['eligible mutation with departed member', async f => {
      await f.create('confirmed');
      await f.depart('left');
      const other = await f.create('proposed', 'eligible_' + f.settlementId, 'm_carol', f.actors.alice);
      await f.change(other.id, { status: 'rejected', rejectedAt: BASE_TIME + 3 }, f.actors.alice);
      await f.assertBalances(SETTLED);
    }],
    ['protected departed-member amount', async f => {
      await f.create('confirmed');
      await f.depart('left');
      await assert.rejects(f.repo.updateSettlement(f.settlementId, { amountPaise: 9999 }, f.actors.alice), /Historical settlement facts involving departed members/);
      await denyAtomic(f, 'protected_amount', { facts: { amountPaise: 9999 } }, SETTLED);
    }],
    ['historical createdAt', async f => {
      await f.create('confirmed');
      await f.depart('left');
      await denyAtomic(f, 'timestamp', { facts: { createdAt: BASE_TIME + 9999 } }, SETTLED);
    }],
    ['re-invitation, claim and historical boundary', async f => {
      await f.create('confirmed');
      await f.depart('left');
      await f.rejoin();
      await denyAtomic(f, 'rejoined_amount', { facts: { amountPaise: 9999 } }, SETTLED);
    }],
    ['participant reassignment', async f => {
      await f.create('proposed');
      await denyAtomic(f, 'participants', { facts: { payerMemberId: 'm_carol' } });
    }],
    ...(['left', 'removed'] as const).map((kind): Scenario => ['new participation by ' + kind + ' member', async f => {
      await f.create('confirmed');
      await f.depart(kind);
      await denyAtomic(f, 'new_' + kind, { create: true, facts: { status: 'proposed' } }, SETTLED);
    }]),
    ...incompleteWrites.map((include): Scenario => [include.join(' + ') + ' without full atomic write', async f => {
      await f.create('proposed');
      await denyAtomic(f, 'partial_' + include.join('_'), { include });
    }]),
    ['invalid predecessor', async f => {
      await f.create('proposed');
      await denyAtomic(f, 'predecessor', { modify: async ({ head, receipt }, value) => {
        const parentOperationIds = ['stale_predecessor'];
        const envelopeHash = await hashRemoteCausalEnvelope({
          kind: 'settlement', value, operationId: head.lastOperationId, parentOperationIds, causalEnvelopeVersion: 1,
        });
        const proof = { ...head.settlementRevision, parentOperationIds, envelopeHash };
        head.settlementRevision = proof;
        receipt.settlementRevision = proof;
        await decodeSettlementDocument(f.groupId, value.id, head);
      } });
    }],
    ['stale group revision', async f => {
      await f.create('proposed');
      await denyAtomic(f, 'stale_revision', { modify: ({ receipt, group }) => {
        group.financialRevision -= 1;
        receipt.financialRevision = group.financialRevision;
      } });
    }],
    ['mismatched receipt', async f => {
      await f.create('proposed');
      await denyAtomic(f, 'receipt_mismatch', { modify: ({ receipt }) => { receipt.payloadHash = '0'.repeat(64); } });
    }],
  ];

  const requested = process.argv.slice(2);
  for (const name of requested) {
    assert.ok(cases.some(([scenario]) => scenario === name), 'Unknown audit scenario: ' + name);
  }
  const selected = requested.length ? cases.filter(([name]) => requested.includes(name)) : cases;
  let failures = 0;
  for (const [index, [name, run]] of selected.entries()) {
    try {
      await run(await setupFixture(alice, bob, index));
      console.log('PASS ' + name);
    } catch (error) {
      failures += 1;
      console.error('FAIL ' + name, error);
    }
  }
  console.log((selected.length - failures) + '/' + selected.length + ' independent settlement authorization scenarios passed');
  assert.equal(failures, 0);
}

try {
  await main();
} finally {
  for (const repository of repositories) repository.close();
  for (const client of clients) await deleteApp(client.app).catch(() => {});
}
