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
  terminate,
  type Firestore,
} from 'firebase/firestore';

import { IndexedDbGroupExpenseRepository } from '../../../src/groupExpenseRepository/indexedDbRepository';
import type { ActorContext, OutboxOperation, Transaction } from '../../../src/groupExpenseRepository/domain';
import { executeSequencedGroupClosure, DeletionCrashSimulationError } from '../../../src/groupExpenseRepository/groupDeletion';
import { deduplicateRestoredGroupTransactions, getUnpublishedGroupsAbsentFromBackup, reconcileRestoredGroupsWithCloud } from '../../../src/services/backupGroupReconciliation';
import { decodeMemberDocument, publishGroupRelatedOperation } from '../../../src/services/firebase/groupPublication';
import { claimConstantInvitation } from '../../../src/services/firebase/constantInvitation';
import { decodeExpenseDocument, loadExpenseAncestorProofs } from '../../../src/services/firebase/expenseWire';
import { publishExpenseOperation } from '../../../src/services/firebase/expensePublication';
import { runOutboxCycle } from '../../../src/services/firebase/outboxWorker';
import {
  acquireOrTakeoverCleanupLease,
  executeTerminalGroupCloudCleanup,
  initiateLastMemberCloudClosure,
  processCloudDeleteQueue,
} from '../../../src/services/firebase/cloudGroupDeletion';
import { persistDiscoveredGroup } from '../../../src/hooks/groupExpenseUiRepository';
import type { SharedGroup } from '../../../src/types/groupExpense';

const PROJECT_ID = 'demo-finsync-task001a-exact';
const AUTH_HOST = '127.0.0.1';
const FIRESTORE_HOST = '127.0.0.1';
const FIRESTORE_PORT = 8085;
const AUTH_PORT = 9099;
const OWNER_UID = 'owner-task001a-exact';
const BOB_UID = 'bob-task001a-exact';
const OWNER_EMAIL = 'owner.task001a@example.test';
const BOB_EMAIL = 'bob.task001a@example.test';
const OWNER = 'A';
const BOB = 'B';
const INVITED = ['C', 'D', 'E'] as const;
const GROUPS = [
  { id: 'task001a_exact_goa', name: 'Task 001A Goa' },
  { id: 'task001a_exact_office', name: 'Task 001A Office' },
] as const;
const CREATED_AT = 1764547200000;
const ENABLED = { __testOverrideFlags: { deletionEnabled: true, cleanupEnabled: true } } as const;

if (
  process.env.GCLOUD_PROJECT !== PROJECT_ID ||
  process.env.FIRESTORE_EMULATOR_HOST !== `${FIRESTORE_HOST}:${FIRESTORE_PORT}` ||
  process.env.FIREBASE_AUTH_EMULATOR_HOST !== `${AUTH_HOST}:${AUTH_PORT}`
) {
  throw new Error('Run with the isolated demo project and loopback Auth/Firestore emulators required by Task 001A.');
}

type Client = { app: ReturnType<typeof initializeApp>; db: Firestore; uid: string; email: string };
type FixtureRow = { id: string; payer: string; amountPaise: number; splitPaise: number };
type FixtureReference = { groupId: string; members: string[]; rows: FixtureRow[]; settlements: Array<{ id: string; payer: string; receiver: string; amountPaise: number }> };

const clients: Client[] = [];
const repositories: IndexedDbGroupExpenseRepository[] = [];
const groupRef = (db: Firestore, groupId: string) => doc(db, 'groups', groupId);
const memberRef = (db: Firestore, groupId: string, memberId: string) => doc(groupRef(db, groupId), 'members', memberId);
const collectionRef = (db: Firestore, groupId: string, name: string) => collection(groupRef(db, groupId), name);

async function makeClient(label: 'owner' | 'bob', email: string): Promise<Client> {
  const app = initializeApp({ projectId: PROJECT_ID, apiKey: 'fake-api-key', appId: `1:001a:web:${label}` }, `task001a-${label}`);
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${AUTH_HOST}:${AUTH_PORT}`, { disableWarnings: true });
  const db = getFirestore(app, '(default)');
  connectFirestoreEmulator(db, FIRESTORE_HOST, FIRESTORE_PORT);
  const signedIn = await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({
    sub: `${label}-task001a-exact`, email, email_verified: true, name: label,
  })));
  assert.equal(signedIn.user.emailVerified, true);
  const uid = signedIn.user.uid;
  await setDoc(doc(db, 'users', uid), {
    uid, email, emailVerified: true, displayName: label, mobile: '9876543210', registrationCompleted: true,
  });
  const result = { app, db, uid, email };
  clients.push(result);
  return result;
}

function newRepository(name: string) {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: name });
  repositories.push(repo);
  return repo;
}

function actor(uid: string, memberId: string): ActorContext {
  return { localIdentityId: uid, authenticatedUploaderUid: uid, actorMemberId: memberId, deviceId: 'task001a-exact' };
}

async function allPages<T>(read: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

function balanceFromRows(rows: FixtureRow[], settlements: FixtureReference['settlements'] = []) {
  const balances = new Map<string, number>([OWNER, BOB, ...INVITED].map(id => [id, 0]));
  for (const row of rows) {
    balances.set(row.payer, (balances.get(row.payer) ?? 0) + row.amountPaise);
    for (const member of [OWNER, BOB, ...INVITED]) {
      balances.set(member, (balances.get(member) ?? 0) - row.splitPaise);
    }
  }
  for (const settlement of settlements) {
    balances.set(settlement.payer, (balances.get(settlement.payer) ?? 0) + settlement.amountPaise);
    balances.set(settlement.receiver, (balances.get(settlement.receiver) ?? 0) - settlement.amountPaise);
  }
  return balances;
}

async function localBalances(repo: IndexedDbGroupExpenseRepository, groupId: string) {
  const rows = await allPages(cursor => repo.listExpenses(groupId, { limit: 200, cursor }));
  const balances = new Map<string, number>([OWNER, BOB, ...INVITED].map(id => [id, 0]));
  for (const row of rows.filter(item => item.deletedAt === undefined)) {
    const details = await repo.getExpenseDetails(row.id);
    assert.ok(details);
    for (const payer of details!.payers) balances.set(payer.memberId, (balances.get(payer.memberId) ?? 0) + payer.amountPaise);
    for (const split of details!.splits) balances.set(split.memberId, (balances.get(split.memberId) ?? 0) - split.amountPaise);
  }
  for (const settlement of (await allPages(cursor => repo.listSettlements(groupId, { limit: 200, cursor }))).filter(item => item.deletedAt === undefined && item.status === 'confirmed')) {
    balances.set(settlement.payerMemberId, (balances.get(settlement.payerMemberId) ?? 0) + settlement.amountPaise);
    balances.set(settlement.receiverMemberId, (balances.get(settlement.receiverMemberId) ?? 0) - settlement.amountPaise);
  }
  return balances;
}

async function cloudBalances(db: Firestore, groupId: string) {
  const expenses = await getDocsFromServer(collectionRef(db, groupId, 'expenses'));
  const settlements = await getDocsFromServer(collectionRef(db, groupId, 'settlements'));
  const balances = new Map<string, number>([OWNER, BOB, ...INVITED].map(id => [id, 0]));
  for (const row of expenses.docs.filter(item => item.data().isDeleted !== true && item.data().deletedAt === undefined)) {
    for (const payer of row.data().payers ?? []) balances.set(payer.memberId, (balances.get(payer.memberId) ?? 0) + payer.amountPaise);
    for (const split of row.data().splits ?? []) balances.set(split.memberId, (balances.get(split.memberId) ?? 0) - split.amountPaise);
  }
  for (const row of settlements.docs.filter(item => item.data().isDeleted !== true && item.data().deletedAt === undefined && item.data().status === 'confirmed')) {
    balances.set(row.data().payerMemberId, (balances.get(row.data().payerMemberId) ?? 0) + row.data().amountPaise);
    balances.set(row.data().receiverMemberId, (balances.get(row.data().receiverMemberId) ?? 0) - row.data().amountPaise);
  }
  return balances;
}

async function main() {
  const report: Record<string, unknown> = {
    run: { project: PROJECT_ID, auth: `${AUTH_HOST}:${AUTH_PORT}`, firestore: `${FIRESTORE_HOST}:${FIRESTORE_PORT}`, fixture: 'task001a-exact-v1' },
    fixture: { members: [], groups: [], transactions: {} },
    lifecycle: {},
    findings: [],
  };
  const finding = (value: Record<string, unknown>) => (report.findings as unknown[]).push(value);

  const owner = await makeClient('owner', OWNER_EMAIL);
  const bob = await makeClient('bob', BOB_EMAIL);
  const ownerRepo = newRepository('task001a-exact-owner');
  const bobRepo = newRepository('task001a-exact-bob');
  const references = new Map<string, FixtureReference>();
  const publishedOperations: Array<Record<string, unknown>> = [];
  let firstPublishedExpense: OutboxOperation | undefined;

  const publish = async (op: OutboxOperation) => {
    const db = op.authenticatedUploaderUid === bob.uid ? bob.db : owner.db;
    const repo = ownerRepo;
    if (op.entityKind === 'expense') {
      await publishExpenseOperation(db, op);
      if (op.operationKind === 'expense.create') {
        firstPublishedExpense ??= op;
        publishedOperations.push({
          operationId: op.id,
          groupId: op.groupId,
          transactionId: op.entityId,
          revision: op.resultRevision,
          parentOperationIds: op.parentOperationIds,
          authenticatedUploaderUid: op.authenticatedUploaderUid,
        });
      }
    } else {
      await publishGroupRelatedOperation(db, op, (await repo.getGroup(op.groupId))?.publicationIntent, ENABLED);
    }
    await repo.acknowledgeOutboxOperation({
      operationId: op.id,
      acknowledgementId: `task001a-ack-${op.id}`,
      leaseOwner: op.leaseOwner!,
      leaseToken: op.leaseToken!,
    });
  };

  const flush = async (groupId?: string) => {
    let count = 0;
    for (let pass = 0; pass < 120; pass++) {
      let passCount = 0;
      for (const uid of [owner.uid, bob.uid]) {
        passCount += await runOutboxCycle(ownerRepo, uid, publish, undefined, undefined, groupId);
      }
      count += passCount;
      if (passCount === 0) break;
    }
    return count;
  };

  const groups = GROUPS.map((item) => ({
    id: item.id,
    name: item.name,
    currency: 'INR',
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  }));

  for (const group of groups) {
    const ownerMember = {
      id: OWNER,
      groupId: group.id,
      displayName: 'Owner',
      role: 'admin' as const,
      status: 'active' as const,
      accountUid: owner.uid,
      email: owner.email,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    };
    await ownerRepo.createGroupWithAdminMember(group, ownerMember, actor(owner.uid, OWNER));
    await ownerRepo.createMember({ ...ownerMember, id: BOB, displayName: 'Bob', role: 'member', status: 'pending', accountUid: null, email: bob.email }, actor(owner.uid, OWNER));
    for (const memberId of INVITED) {
      await ownerRepo.createMember({ ...ownerMember, id: memberId, displayName: memberId, role: 'member', status: 'pending', accountUid: null, email: null }, actor(owner.uid, OWNER));
    }
    await ownerRepo.requestGroupPublication(group.id, owner.uid, {
      inviteToken: group.id === GROUPS[0].id ? 'Task001aGoaInvite2026' : 'Task001aOfficeInvite26',
      accessCode: group.id === GROUPS[0].id ? 'T1GOA26' : 'T1OFF26',
    });
  }
  await flush();

  for (const group of groups) {
    const token = group.id === GROUPS[0].id ? 'Task001aGoaInvite2026' : 'Task001aOfficeInvite26';
    await claimConstantInvitation(bob.db, { kind: 'link', key: token }, group.id, { uid: bob.uid, email: bob.email, displayName: 'Bob' }, BOB);
    await ownerRepo.updateMember(group.id, BOB, { accountUid: bob.uid, status: 'active' }, actor(owner.uid, OWNER));
  }
  await flush();

  const fixtureMembers: Array<Record<string, unknown>> = [];
  for (const group of groups) {
    const cloudMembers = await getDocsFromServer(collectionRef(owner.db, group.id, 'members'));
    assert.equal(cloudMembers.size, 5);
    const memberRows = cloudMembers.docs.map(item => ({ id: item.id, status: item.data().status, accountUid: item.data().accountUid ?? null }));
    assert.deepEqual(memberRows.map(item => item.id).sort(), [OWNER, BOB, ...INVITED].sort());
    assert.equal(memberRows.filter(item => item.status === 'active').length, 2);
    assert.equal(memberRows.filter(item => item.status === 'pending').length, 3);
    assert.equal(memberRows.find(item => item.id === OWNER)?.accountUid, owner.uid);
    assert.equal(memberRows.find(item => item.id === BOB)?.accountUid, bob.uid);
    fixtureMembers.push({ groupId: group.id, members: memberRows, published: (await getDocFromServer(groupRef(owner.db, group.id))).exists() });
  }
  report.fixture = {
    members: fixtureMembers,
    groups: groups.map(group => ({ id: group.id, published: true, participantIds: [OWNER, BOB, ...INVITED] })),
    transactionCountsBeforeLifecycle: { [GROUPS[0].id]: 0, [GROUPS[1].id]: 0 },
  };

  assert.equal(fixtureMembers.length, 2);
  assert.ok(fixtureMembers.every(item => item.published));
  assert.deepEqual(fixtureMembers.map(item => (item.members as Array<{ id: string }>).length), [5, 5]);

  for (const group of groups) {
    references.set(group.id, { groupId: group.id, members: [OWNER, BOB, ...INVITED], rows: [], settlements: [] });
    for (let index = 1; index <= 25; index++) {
      const amountPaise = (index + 5) * 1000;
      const splitPaise = amountPaise / 5;
      const payer = index % 2 === 1 ? OWNER : BOB;
      const transactionId = `${group.id}_tx_${String(index).padStart(2, '0')}`;
      const details = await ownerRepo.createExpense({
        expense: {
          id: transactionId,
          groupId: group.id,
          title: `Task 001A ${group.name} ${index}`,
          currency: 'INR',
          amountPaise,
          splitMode: 'equal',
          date: '2026-01-01',
          createdAt: CREATED_AT + index,
          updatedAt: CREATED_AT + index,
        },
        payers: [{ memberId: payer, displayName: payer, amountPaise }],
        splits: [OWNER, BOB, ...INVITED].map(memberId => ({
          memberId,
          displayName: memberId,
          amountPaise: splitPaise,
        })),
      }, actor(payer === OWNER ? owner.uid : bob.uid, payer));
      references.get(group.id)!.rows.push({ id: transactionId, payer, amountPaise, splitPaise });
      assert.equal(details.expense.revision, 1);
      await flush(group.id);
    }
  }

  const initialTransactionManifest: Record<string, unknown> = {};
  for (const group of groups) {
    const local = await allPages(cursor => ownerRepo.listExpenses(group.id, { limit: 200, cursor }));
    const cloud = await getDocsFromServer(collectionRef(owner.db, group.id, 'expenses'));
    assert.equal(local.filter(row => row.deletedAt === undefined).length, 25);
    assert.equal(cloud.docs.filter(row => row.data().isDeleted !== true && row.data().deletedAt === undefined).length, 25);
    const rows = references.get(group.id)!.rows;
    assert.equal(rows.length, 25);
    const opRows = publishedOperations.filter(row => row.groupId === group.id);
    assert.equal(opRows.length, 25);
    const receiptRows = await getDocsFromServer(collectionRef(owner.db, group.id, 'operationReceipts'));
    const receiptIds = new Set(receiptRows.docs.map(row => row.id));
    assert.ok(opRows.every(row => receiptIds.has(row.operationId as string)));
    const refBalances = balanceFromRows(rows);
    const localBalance = await localBalances(ownerRepo, group.id);
    const cloudBalance = await cloudBalances(owner.db, group.id);
    assert.deepEqual([...localBalance.entries()], [...refBalances.entries()]);
    assert.deepEqual([...cloudBalance.entries()], [...refBalances.entries()]);
    assert.equal([...refBalances.values()].reduce((sum, value) => sum + value, 0), 0);
    initialTransactionManifest[group.id] = {
      transactionIds: rows.map(row => row.id),
      operationIds: opRows.map(row => row.operationId),
      payerTotalsPaise: Object.fromEntries([OWNER, BOB, ...INVITED].map(member => [
        member,
        rows.filter(row => row.payer === member).reduce((sum, row) => sum + row.amountPaise, 0),
      ])),
      splitTotalsPaise: Object.fromEntries([OWNER, BOB, ...INVITED].map(member => [member, rows.reduce((sum, row) => sum + row.splitPaise, 0)])),
      netBalancesPaise: Object.fromEntries(refBalances),
      financialRevision: (await getDocFromServer(groupRef(owner.db, group.id))).data()?.financialRevision ?? null,
      ownerCheckpoint: await ownerRepo.getFinancialSyncCheckpoint(group.id, `account:${owner.uid}`),
    };
  }
  report.fixture = { ...report.fixture as Record<string, unknown>, transactionCountsBeforeLifecycle: Object.fromEntries(groups.map(group => [group.id, 25])), transactions: initialTransactionManifest };

  assert.ok(firstPublishedExpense);
  const firstCloudBefore = (await getDocFromServer(doc(groupRef(owner.db, groups[0].id), 'expenses', publishedOperations[0].transactionId as string))).data();
  await publishExpenseOperation(owner.db, firstPublishedExpense!);
  const firstCloudAfter = (await getDocFromServer(doc(groupRef(owner.db, groups[0].id), 'expenses', publishedOperations[0].transactionId as string))).data();
  assert.equal(firstCloudAfter?.revision, firstCloudBefore?.revision);
  finding({ category: 'idempotency', status: 'PASS', operationId: publishedOperations[0].operationId, revision: firstCloudAfter?.revision });

  for (const group of groups) {
    const cloudGroup = (await getDocFromServer(groupRef(owner.db, group.id))).data()!;
    await persistDiscoveredGroup(bobRepo, group.id, { ...cloudGroup, id: group.id } as SharedGroup, `account:${bob.uid}`);
    const memberDocs = await getDocsFromServer(collectionRef(bob.db, group.id, 'members'));
    for (const memberDoc of memberDocs.docs) {
      const memberRecord = await decodeMemberDocument(group.id, memberDoc.id, memberDoc.data());
      if ((memberRecord.parentOperationIds ?? []).length) {
        memberRecord.ancestorProofs = await loadExpenseAncestorProofs(memberRecord, new Set(), async operationId => {
          const receipt = await getDocFromServer(doc(groupRef(owner.db, group.id), 'operationReceipts', operationId));
          return receipt.exists() ? receipt.data() : undefined;
        });
      }
      await bobRepo.applyRemoteRecord(memberRecord);
    }
    const expenseDocs = await getDocsFromServer(collectionRef(bob.db, group.id, 'expenses'));
    for (const expenseDoc of expenseDocs.docs) {
      const expenseRecord = await decodeExpenseDocument(group.id, expenseDoc.id, expenseDoc.data());
      if ((expenseRecord.parentOperationIds ?? []).length) {
        expenseRecord.ancestorProofs = await loadExpenseAncestorProofs(expenseRecord, new Set(), async operationId => {
          const receipt = await getDocFromServer(doc(groupRef(owner.db, group.id), 'operationReceipts', operationId));
          return receipt.exists() ? receipt.data() : undefined;
        });
      }
      await bobRepo.applyRemoteRecord(expenseRecord);
    }
    const bobCount = (await allPages(cursor => bobRepo.listExpenses(group.id, { limit: 200, cursor }))).filter(row => row.deletedAt === undefined).length;
    assert.equal(bobCount, 25);
    assert.deepEqual([...await localBalances(bobRepo, group.id)], [...await localBalances(ownerRepo, group.id)]);
  }
  finding({ category: 'two-client-convergence', status: 'PASS', clients: [owner.uid, bob.uid], groupCounts: [25, 25] });

  const backupGroupId = 'task001a_backup_obsolete';
  await ownerRepo.createGroupWithAdminMember(
    { id: backupGroupId, name: 'Obsolete backup local group', currency: 'INR', createdAt: CREATED_AT, updatedAt: CREATED_AT },
    { id: OWNER, groupId: backupGroupId, displayName: 'Owner', role: 'admin', status: 'active', accountUid: owner.uid, createdAt: CREATED_AT, updatedAt: CREATED_AT },
    actor(owner.uid, OWNER),
  );
  const backupExpense = await ownerRepo.createExpense({
    expense: { id: `${backupGroupId}_historical`, groupId: backupGroupId, title: 'Historical backup expense', currency: 'INR', amountPaise: 1000, splitMode: 'equal', date: '2026-01-01', createdAt: CREATED_AT, updatedAt: CREATED_AT },
    payers: [{ memberId: OWNER, displayName: OWNER, amountPaise: 1000 }],
    splits: [{ memberId: OWNER, displayName: OWNER, amountPaise: 1000 }],
  }, actor(owner.uid, OWNER));
  const olderBackup = await ownerRepo.exportBackupSnapshot(`account:${owner.uid}`);
  const currentGroups = (await ownerRepo.listGroups({ limit: 200 })).items;
  const absent = getUnpublishedGroupsAbsentFromBackup(currentGroups, currentGroups.filter(group => group.id !== backupGroupId), `account:${owner.uid}`);
  assert.ok(absent.has(backupGroupId));
  await ownerRepo.purgeGroupStoresAndRecordTombstone({
    groupId: backupGroupId,
    accountKey: `account:${owner.uid}`,
    deletedBy: owner.uid,
    mode: 'keep_ledger',
    deletedAt: CREATED_AT + 100,
    enqueueCloudNotification: false,
    notify: false,
  });
  const tombstones = await ownerRepo.listGroupTombstones(`account:${owner.uid}`);
  assert.ok(tombstones.some(tombstone => tombstone.groupId === backupGroupId));
  const backupRestore = await ownerRepo.restoreBackupSnapshot({
    snapshot: olderBackup,
    deletedGroupIds: new Set([backupGroupId]),
    accountKey: `account:${owner.uid}`,
    tombstonesToApply: tombstones,
    restoreId: 'task001a-older-backup',
    notify: false,
  });
  const backupRestoreRepeat = await ownerRepo.restoreBackupSnapshot({
    snapshot: olderBackup,
    deletedGroupIds: new Set([backupGroupId]),
    accountKey: `account:${owner.uid}`,
    tombstonesToApply: tombstones,
    restoreId: 'task001a-older-backup-repeat',
    notify: false,
  });
  assert.ok(backupRestore.skippedDeletedGroupIds.includes(backupGroupId));
  assert.ok(backupRestoreRepeat.skippedDeletedGroupIds.includes(backupGroupId));
  assert.equal(await ownerRepo.isGroupTombstoned(backupGroupId, `account:${owner.uid}`), true);
  const unrelated: Transaction = { id: 'personal-unrelated', type: 'transfer', amount: 77, date: '2026-01-01', fromAccountId: 'cash', fromAccountName: 'Cash', toAccountId: 'bank', toAccountName: 'Bank', tags: [], createdAt: '2026-01-01T00:00:00.000Z' };
  const restoredRows = deduplicateRestoredGroupTransactions([
    unrelated,
    unrelated,
    { ...unrelated, id: `${backupGroupId}:payment`, groupId: backupGroupId, groupSettlementId: 'old-settlement', isHistoricalGroupPayment: true } as Transaction,
    { ...unrelated, id: `${backupGroupId}:payment-duplicate`, groupId: backupGroupId, groupSettlementId: 'old-settlement', isHistoricalGroupPayment: true } as Transaction,
  ], new Set([backupGroupId]));
  assert.deepEqual(restoredRows.map(row => row.id), ['personal-unrelated']);
  assert.ok(backupExpense.expense.id);
  finding({ category: 'obsolete-backup-restoration', status: 'PASS', tombstonePreserved: true, repeatedRestore: 'stable', unrelatedPersonalRecordPreserved: true, historicalGroupRowsRemoved: true });

  const office = GROUPS[1];
  const officeRef = references.get(office.id)!;
  officeRef.settlements.push(
    { id: `${office.id}_settlement_01`, payer: 'C', receiver: 'A', amountPaise: 90000 },
    { id: `${office.id}_settlement_02`, payer: 'D', receiver: 'A', amountPaise: 54000 },
    { id: `${office.id}_settlement_03`, payer: 'D', receiver: 'B', amountPaise: 36000 },
    { id: `${office.id}_settlement_04`, payer: 'E', receiver: 'B', amountPaise: 90000 },
  );
  for (const settlement of officeRef.settlements) {
    await ownerRepo.createSettlement({
      id: settlement.id,
      groupId: office.id,
      payerMemberId: settlement.payer,
      receiverMemberId: settlement.receiver,
      amountPaise: settlement.amountPaise,
      currency: 'INR',
      status: 'confirmed',
      createdAt: CREATED_AT + 1000,
      updatedAt: CREATED_AT + 1000,
    }, actor(owner.uid, OWNER));
    await flush(office.id);
  }
  assert.deepEqual([...await cloudBalances(owner.db, office.id)], [...balanceFromRows(officeRef.rows, officeRef.settlements)]);
  assert.deepEqual([...await cloudBalances(owner.db, office.id)], [[OWNER, 0], [BOB, 0], ['C', 0], ['D', 0], ['E', 0]]);

  const removed = await ownerRepo.removeMember(office.id, BOB, actor(owner.uid, OWNER));
  await flush(office.id);
  const officeCloudAfterRemoval = (await getDocFromServer(groupRef(owner.db, office.id))).data()!;
  assert.deepEqual(officeCloudAfterRemoval.memberUIDs, [owner.uid]);
  assert.equal((await getDocFromServer(memberRef(owner.db, office.id, BOB))).data()?.status, 'removed');

  const blocker = await ownerRepo.createExpense({
    expense: { id: `${office.id}_sync_blocker`, groupId: office.id, title: 'Pending sync blocker', currency: 'INR', amountPaise: 5000, splitMode: 'equal', date: '2026-01-01', createdAt: CREATED_AT + 2000, updatedAt: CREATED_AT + 2000 },
    payers: [{ memberId: OWNER, displayName: OWNER, amountPaise: 5000 }],
    splits: [{ memberId: OWNER, displayName: OWNER, amountPaise: 5000 }],
  }, actor(owner.uid, OWNER));
  const blockedClose = await initiateLastMemberCloudClosure(owner.db, { groupId: office.id, uid: owner.uid, opId: 'task001a-blocked-close', repo: ownerRepo }, ENABLED);
  assert.equal(blockedClose.status, 'blocked');
  assert.match(blockedClose.reason ?? '', /pending local cloud sync/i);
  await ownerRepo.deleteExpense(blocker.expense.id, actor(owner.uid, OWNER));
  await flush(office.id);
  const beforeCrashJournal = await ownerRepo.getDeletionJournal(office.id, `account:${owner.uid}`);
  assert.equal(beforeCrashJournal, undefined);

  const closureParams = {
    repo: ownerRepo,
    groupId: office.id,
    mode: 'keep_ledger' as const,
    accountKey: `account:${owner.uid}`,
    actorUid: owner.uid,
    actor: actor(owner.uid, OWNER),
    cloudDeletionEnabled: true,
    syncGroupOutbox: async () => { await flush(office.id); },
    confirmCloudClosure: async () => {
      const result = await initiateLastMemberCloudClosure(owner.db, { groupId: office.id, uid: owner.uid, opId: 'task001a-final-close', repo: ownerRepo }, ENABLED);
      return { ok: result.status === 'terminal', reason: result.reason };
    },
    applyPersonalLedgerDeletion: async () => {},
  } as const;
  let crashed = false;
  try {
    await executeSequencedGroupClosure({ ...closureParams, simulateCrashAfterStage: 'SYNC_SHUTDOWN' });
  } catch (error) {
    assert.ok(error instanceof DeletionCrashSimulationError);
    crashed = true;
  }
  assert.equal(crashed, true);
  const journalAfterCrash = await ownerRepo.getDeletionJournal(office.id, `account:${owner.uid}`);
  assert.equal(journalAfterCrash?.stage, 'SYNC_SHUTDOWN');
  const completedJournal = await executeSequencedGroupClosure(closureParams);
  assert.equal(completedJournal.status, 'completed');
  assert.equal(completedJournal.stage, 'COMPLETED');

  const queueBeforeCleanup = await ownerRepo.listCloudDeleteQueue(owner.uid);
  assert.equal(queueBeforeCleanup.length, 1);
  const lease = await acquireOrTakeoverCleanupLease(owner.db, { groupId: office.id, uid: owner.uid, leaseId: 'task001a-cleanup' }, ENABLED);
  assert.equal(lease.status, 'acquired');
  const partial = await executeTerminalGroupCloudCleanup(owner.db, { groupId: office.id, uid: owner.uid, leaseId: 'task001a-cleanup', maxBatches: 1 }, ENABLED);
  assert.ok(partial.status === 'partial' || partial.status === 'cleaned');
  const cleaned = await executeTerminalGroupCloudCleanup(owner.db, { groupId: office.id, uid: owner.uid, leaseId: 'task001a-cleanup' }, ENABLED);
  assert.equal(cleaned.status, 'cleaned');
  const compacted = (await getDocFromServer(groupRef(owner.db, office.id))).data()!;
  assert.equal(compacted.cleanupStatus, 'cleanup_complete');
  assert.deepEqual(compacted.memberUIDs, []);
  assert.equal((await getDocsFromServer(collectionRef(owner.db, office.id, 'members'))).empty, true);
  assert.equal((await getDocsFromServer(collectionRef(owner.db, office.id, 'expenses'))).empty, true);
  assert.equal((await getDocsFromServer(collectionRef(owner.db, office.id, 'settlements'))).empty, true);
  const processed = await processCloudDeleteQueue({ repo: ownerRepo, db: owner.db, uid: owner.uid }, ENABLED);
  assert.equal(processed.processed, 1);
  assert.equal((await ownerRepo.listCloudDeleteQueue(owner.uid)).length, 0);
  finding({
    category: 'last-member-closure-and-administrative-deletion',
    status: 'PASS',
    blockedByPendingOutbox: true,
    durableJournalRecovery: true,
    compactedCloudTombstone: true,
    subcollectionsPurged: true,
    queueProcessed: processed.processed,
  });

  const goaAfterCleanup = await getDocsFromServer(collectionRef(owner.db, GROUPS[0].id, 'expenses'));
  assert.equal(goaAfterCleanup.docs.filter(row => row.data().isDeleted !== true && row.data().deletedAt === undefined).length, 25);
  finding({ category: 'historical-record-preservation', status: 'PASS', unaffectedGroup: GROUPS[0].id, activeExpenseCount: 25 });

  const missingGroupId = 'task001a_missing_cloud';
  const missingGroup = {
    id: missingGroupId,
    name: 'Missing cloud restored copy',
    currency: 'INR',
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    revision: 1,
    localRevision: 1,
    syncStatus: 'synced' as const,
    publicationState: 'published' as const,
    provenance: { kind: 'remote' as const, localIdentityId: 'cloud', deviceId: 'server', authenticatedUploaderUid: owner.uid },
    causalHeadOperationIds: ['missing-group-op'],
  };
  await ownerRepo.applyRemoteRecord({ kind: 'group', value: missingGroup, operationId: 'missing-group-op', parentOperationIds: [] });
  const missingReport = await reconcileRestoredGroupsWithCloud({
    repo: ownerRepo,
    uid: owner.uid,
    accountKey: `account:${owner.uid}`,
    fetchCloudGroup: async (groupId: string) => groupId === missingGroupId ? { status: 'not_found' } : { status: 'found', data: { isDeleted: false, isTerminal: false, deletionStatus: 'active', updatedAt: CREATED_AT } },
    cleanupIndex: async () => {},
  });
  const missingRepeat = await reconcileRestoredGroupsWithCloud({
    repo: ownerRepo,
    uid: owner.uid,
    accountKey: `account:${owner.uid}`,
    fetchCloudGroup: async (groupId: string) => groupId === missingGroupId ? { status: 'not_found' } : { status: 'found', data: { isDeleted: false, isTerminal: false, deletionStatus: 'active', updatedAt: CREATED_AT } },
    cleanupIndex: async () => {},
  });
  assert.equal(missingReport.notFoundOnServerCount, 1);
  assert.equal(missingRepeat.notFoundOnServerCount, 1);
  finding({
    category: 'missing-cloud-group-recovery',
    status: 'NOT EVIDENCED',
    observed: 'authoritative cloud lookup returned not_found; the application cleans the user index and does not recreate the group',
    repeatedRun: 'stable refusal/cleanup behavior',
    disposition: 'No recovery behavior was demonstrated; this remains an implementation limitation requiring owner disposition.',
  });

  report.lifecycle = {
    normalMembership: 'PASS',
    lastMemberClosure: 'PASS',
    obsoleteBackupRestoration: 'PASS',
    synchronizationBlockedDeletion: 'PASS',
    administrativeCloudDeletion: 'PASS',
    missingCloudRecovery: 'NOT EVIDENCED',
  };
  console.log(JSON.stringify({ ...report, publishedOperationCount: publishedOperations.length }, null, 2));
}

try {
  await main();
} finally {
  for (const repo of repositories.reverse()) repo.close();
  for (const client of clients.reverse()) {
    await terminate(client.db).catch(() => {});
    await deleteApp(client.app).catch(() => {});
  }
}
