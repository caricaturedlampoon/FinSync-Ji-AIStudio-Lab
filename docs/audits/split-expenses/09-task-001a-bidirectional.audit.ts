import 'fake-indexeddb/auto';

import assert from 'node:assert/strict';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential, type Auth } from 'firebase/auth';
import {
  collection,
  connectFirestoreEmulator,
  doc,
  getDocFromServer,
  getDocsFromServer,
  getFirestore,
  type Firestore,
} from 'firebase/firestore';

import { IndexedDbGroupExpenseRepository } from '../../../src/groupExpenseRepository/indexedDbRepository';
import type { ActorContext, OutboxOperation } from '../../../src/groupExpenseRepository/domain';
import type { SharedInvitationClaim } from '../../../src/types/groupExpense';
import { claimConstantInvitation } from '../../../src/services/firebase/constantInvitation';
import { persistVerifiedInvitationJoin } from '../../../src/services/firebase/sharedInvitationClaim';
import { publishExpenseOperation } from '../../../src/services/firebase/expensePublication';
import { publishGroupRelatedOperation } from '../../../src/services/firebase/groupPublication';
import { runOutboxCycle, type ProcessOutboxResult } from '../../../src/services/firebase/outboxWorker';
import { reconcileGroupFromServer } from '../../../src/services/firebase/groupRevisionReconciliation';
import { synchronizeGroupManually } from '../../../src/services/firebase/manualGroupSync';

const PROJECT_ID = 'demo-finsync-task001a-bidirectional';
const AUTH_HOST = '127.0.0.1';
const FIRESTORE_HOST = '127.0.0.1';
const AUTH_PORT = 9099;
const FIRESTORE_PORT = 8085;
const MEMBERS = ['A', 'B', 'C', 'D', 'E'] as const;
const GROUP_ID = 'task001a_bidirectional_main';
const CONTROL_GROUP_ID = 'task001a_bidirectional_control';

if (
  process.env.GCLOUD_PROJECT !== PROJECT_ID ||
  process.env.FIREBASE_AUTH_EMULATOR_HOST !== `${AUTH_HOST}:${AUTH_PORT}` ||
  process.env.FIRESTORE_EMULATOR_HOST !== `${FIRESTORE_HOST}:${FIRESTORE_PORT}`
) {
  throw new Error('Run with the isolated bidirectional demo project and loopback Auth/Firestore emulators.');
}

type Client = {
  label: 'A' | 'B';
  uid: string;
  email: string;
  auth: Auth;
  db: Firestore;
  app: ReturnType<typeof initializeApp>;
  repo: IndexedDbGroupExpenseRepository;
  databaseName: string;
};

type ExpenseSpec = {
  id: string;
  title: string;
  amountPaise: number;
  payer: 'A' | 'B';
};

const apps: Client[] = [];
const offlineConnections: Array<{ app: ReturnType<typeof initializeApp>; db: Firestore }> = [];
const groupRef = (db: Firestore, groupId: string) => doc(db, 'groups', groupId);
const memberRef = (db: Firestore, groupId: string, memberId: string) => doc(groupRef(db, groupId), 'members', memberId);
const expenseRef = (db: Firestore, groupId: string, id: string) => doc(groupRef(db, groupId), 'expenses', id);
const receiptRef = (db: Firestore, groupId: string, id: string) => doc(groupRef(db, groupId), 'operationReceipts', id);
const collectionRef = (db: Firestore, groupId: string, name: string) => collection(groupRef(db, groupId), name);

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

async function makeClient(label: 'A' | 'B', suffix: string): Promise<Client> {
  const app = initializeApp(
    { projectId: PROJECT_ID, apiKey: 'fake-api-key', appId: `1:001a:web:bidirectional-${label}` },
    `task001a-bidirectional-${label}-${suffix}`,
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${AUTH_HOST}:${AUTH_PORT}`, { disableWarnings: true });
  const db = getFirestore(app, '(default)');
  connectFirestoreEmulator(db, FIRESTORE_HOST, FIRESTORE_PORT);
  const email = `${label.toLowerCase()}.${suffix}@example.test`;
  const credential = GoogleAuthProvider.credential(JSON.stringify({
    sub: `${label}-${suffix}`, email, email_verified: true, name: label,
  }));
  const signedIn = await signInWithCredential(auth, credential);
  assert.equal(signedIn.user.emailVerified, true);
  await import('firebase/firestore').then(({ setDoc }) => setDoc(doc(db, 'users', signedIn.user.uid), {
    uid: signedIn.user.uid, email, emailVerified: true, displayName: label,
    mobile: label === 'A' ? '9876543210' : '9123456789', registrationCompleted: true,
  }));
  const databaseName = `task001a-bidirectional-${label}-${suffix}`;
  const repo = new IndexedDbGroupExpenseRepository({ databaseName });
  await repo.initialize();
  repo.setActiveAccountKey(`account:${signedIn.user.uid}`);
  const client: Client = {
    label, uid: signedIn.user.uid, email, auth, db, app, repo, databaseName,
  };
  apps.push(client);
  return client;
}

function actor(client: Client): ActorContext {
  return {
    localIdentityId: client.uid,
    authenticatedUploaderUid: client.uid,
    actorMemberId: client.label,
    deviceId: `task001a-device-${client.label}`,
    createdAt: Date.now(),
  };
}

function splitRows(amountPaise: number) {
  assert.equal(amountPaise % MEMBERS.length, 0, 'fixture amounts must reconcile to integer paise per member');
  const splitPaise = amountPaise / MEMBERS.length;
  return MEMBERS.map(memberId => ({ memberId, displayName: memberId, amountPaise: splitPaise }));
}

async function publishFor(client: Client, operation: OutboxOperation, db = client.db): Promise<void> {
  if (operation.entityKind === 'expense') {
    await publishExpenseOperation(db, operation);
  } else {
    await publishGroupRelatedOperation(
      db,
      operation,
      (await client.repo.getGroup(operation.groupId))?.publicationIntent,
    );
  }
}

async function flush(client: Client, db = client.db): Promise<{
  pushed: number;
  pending: number;
  failed: number;
  lastError?: string;
}> {
  let pushed = 0;
  for (let attempt = 0; attempt < 80; attempt++) {
    const count = await runOutboxCycle(
      client.repo,
      client.uid,
      async operation => {
        await publishFor(client, operation, db);
        await client.repo.acknowledgeOutboxOperation({
          operationId: operation.id,
          acknowledgementId: `task001a-bidir-ack-${operation.id}`,
          leaseOwner: operation.leaseOwner!,
          leaseToken: operation.leaseToken!,
        });
      },
      undefined,
      undefined,
      undefined,
    );
    pushed += count;
    if (count === 0) break;
  }
  const details = await client.repo.getCloudOutboxDetails(client.uid);
  return {
    pushed,
    pending: details.pendingCount,
    failed: details.failedCount,
    lastError: details.lastError,
  };
}

function syncDependencies(client: Client) {
  return {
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
  };
}

async function manualSync(client: Client, groupId: string): Promise<ProcessOutboxResult> {
  return synchronizeGroupManually(
    groupId,
    client.uid,
    async (id, uid) => {
      assert.equal(id, groupId);
      assert.equal(uid, client.uid);
      const result = await flush(client);
      return {
        ok: result.pending === 0 && result.failed === 0,
        reason: result.failed > 0 ? 'partial_failure' : undefined,
        pushedCount: result.pushed,
        pendingCount: result.pending,
        failedCount: result.failed,
        lastError: result.lastError,
        message: result.failed > 0 ? 'Bidirectional audit outbound sync failed.' : 'Bidirectional audit outbound sync complete.',
      };
    },
    syncDependencies(client),
  );
}

async function createOfflineConnection(client: Client, suffix: string) {
  const app = initializeApp(
    { projectId: PROJECT_ID, apiKey: 'fake-api-key', appId: `1:001a:web:bidirectional-offline-${client.label}` },
    `task001a-bidirectional-offline-${client.label}-${suffix}`,
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${AUTH_HOST}:${AUTH_PORT}`, { disableWarnings: true });
  await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({
    sub: `${client.label}-${suffix}`, email: client.email, email_verified: true, name: client.label,
  })));
  const db = getFirestore(app, '(default)');
  connectFirestoreEmulator(db, FIRESTORE_HOST, 6553);
  offlineConnections.push({ app, db });
  return db;
}

async function createExpense(client: Client, groupId: string, spec: ExpenseSpec) {
  return client.repo.createExpense({
    expense: {
      id: spec.id,
      groupId,
      title: spec.title,
      amountPaise: spec.amountPaise,
      currency: 'INR',
      splitMode: 'equal',
      date: '2026-12-05',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
    payers: [{ memberId: spec.payer, displayName: spec.payer, amountPaise: spec.amountPaise }],
    splits: splitRows(spec.amountPaise),
  }, actor(client));
}

async function updateExpense(client: Client, id: string, title: string, amountPaise: number, payer: 'A' | 'B') {
  return client.repo.updateExpense(
    id,
    { title, amountPaise },
    [{ memberId: payer, displayName: payer, amountPaise }],
    splitRows(amountPaise),
    actor(client),
  );
}

async function localFinancialSummary(client: Client, groupId: string) {
  const rows = await allPages(cursor => client.repo.listExpenses(groupId, { limit: 200, cursor }));
  return Promise.all(rows.map(async row => {
    const details = await client.repo.getExpenseDetails(row.id);
    assert.ok(details);
    return {
      id: row.id,
      title: row.title,
      amountPaise: row.amountPaise,
      revision: row.revision,
      deleted: row.deletedAt !== undefined,
      payers: details!.payers.map(item => [item.memberId, item.amountPaise]),
      splits: details!.splits.map(item => [item.memberId, item.amountPaise]),
    };
  })).then(items => items.sort((a, b) => a.id.localeCompare(b.id)));
}

async function cloudFinancialSummary(db: Firestore, groupId: string) {
  const rows = (await getDocsFromServer(collectionRef(db, groupId, 'expenses'))).docs;
  return rows.map(row => {
    const data = row.data();
    return {
      id: row.id,
      title: String(data.title),
      amountPaise: Number(data.amountPaise),
      revision: Number(data.revision),
      deleted: data.deletedAt !== undefined || data.isDeleted === true,
      payers: (data.payers ?? []).map((item: { memberId: string; amountPaise: number }) => [item.memberId, item.amountPaise]),
      splits: (data.splits ?? []).map((item: { memberId: string; amountPaise: number }) => [item.memberId, item.amountPaise]),
    };
  }).sort((a, b) => a.id.localeCompare(b.id));
}

async function financialBalances(summary: Awaited<ReturnType<typeof localFinancialSummary>>) {
  const balances = new Map<string, number>(MEMBERS.map(member => [member, 0]));
  for (const row of summary.filter(item => !item.deleted)) {
    for (const [member, amount] of row.payers) balances.set(member, (balances.get(member) ?? 0) + amount);
    for (const [member, amount] of row.splits) balances.set(member, (balances.get(member) ?? 0) - amount);
  }
  return Object.fromEntries([...balances.entries()].sort());
}

async function setupGroup(owner: Client, member: Client, groupId: string, token: string) {
  const createdAt = Date.now();
  const ownerActor = actor(owner);
  await owner.repo.createGroupWithAdminMember(
    { id: groupId, name: groupId, currency: 'INR', createdAt, updatedAt: createdAt },
    { id: 'A', groupId, displayName: 'A', role: 'admin', status: 'active', accountUid: owner.uid, email: owner.email, createdAt, updatedAt: createdAt },
    ownerActor,
  );
  for (const id of MEMBERS.slice(1)) {
    await owner.repo.createMember({
      id, groupId, displayName: id, role: 'member', status: 'pending',
      accountUid: id === 'B' ? null : null,
      email: id === 'B' ? member.email : null,
      createdAt, updatedAt: createdAt,
    }, ownerActor);
  }
  await owner.repo.requestGroupPublication(groupId, owner.uid, {
    inviteToken: token,
    accessCode: `BIDIR${groupId.slice(-4).toUpperCase()}`,
  });
  const published = await flush(owner);
  assert.equal(published.failed, 0);
  assert.ok(published.pushed > 0);

  const joined = await claimConstantInvitation(
    member.db,
    { kind: 'link', key: token },
    groupId,
    { uid: member.uid, email: member.email, displayName: 'B' },
    'B',
  );
  assert.equal(joined.memberId, 'B');
  const root = await getDocFromServer(groupRef(member.db, groupId));
  const claimed = await getDocFromServer(memberRef(member.db, groupId, 'B'));
  const claimReceipt = await getDocFromServer(doc(groupRef(member.db, groupId), 'joinReceipts', member.uid));
  assert.ok(root.exists() && claimed.exists() && claimReceipt.exists());
  const claim = {
    ...(claimReceipt.data() as SharedInvitationClaim),
    role: 'member' as const,
    status: 'completed' as const,
  };
  await persistVerifiedInvitationJoin(
    member.repo,
    { ...root.data(), id: groupId },
    claim,
    { ...claimed.data(), id: 'B', groupId },
    { accountKey: `account:${member.uid}` },
  );

  const ownerSync = await manualSync(owner, groupId);
  const memberSync = await manualSync(member, groupId);
  assert.ok(ownerSync.ok, `owner setup sync failed: ${ownerSync.message}`);
  assert.ok(memberSync.ok, `member setup sync failed: ${memberSync.message}`);
  assert.equal((await member.repo.getGroup(groupId))?.publicationState, 'published');
  const members = await allPages(cursor => member.repo.listMembers(groupId, { limit: 50, cursor }));
  assert.deepEqual(members.map(item => item.id).sort(), [...MEMBERS].sort());
  assert.equal(members.filter(item => item.status === 'active').length, 2);
  assert.equal(members.filter(item => item.status === 'pending').length, 3);
}

async function main() {
  const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
  const owner = await makeClient('A', suffix);
  const member = await makeClient('B', suffix);
  assert.notEqual(owner.databaseName, member.databaseName);
  assert.notEqual(owner.app, member.app);
  assert.notEqual(owner.db, member.db);
  assert.notEqual(owner.repo, member.repo);

  const report: Record<string, unknown> = {
    run: {
      project: PROJECT_ID,
      auth: `${AUTH_HOST}:${AUTH_PORT}`,
      firestore: `${FIRESTORE_HOST}:${FIRESTORE_PORT}`,
      authenticatedUsers: { A: owner.uid, B: member.uid },
      independentRepositories: { A: owner.databaseName, B: member.databaseName },
    },
    fixture: {
      groups: [GROUP_ID, CONTROL_GROUP_ID],
      members: MEMBERS,
      authenticatedMembers: ['A', 'B'],
      invitedOnlyMembers: ['C', 'D', 'E'],
    },
    operations: [],
    findings: [],
  };
  const operationLog = report.operations as Array<Record<string, unknown>>;
  const finding = (value: Record<string, unknown>) => (report.findings as unknown[]).push(value);

  await setupGroup(owner, member, GROUP_ID, `BidirMain${suffix}Invite2026`);
  await setupGroup(owner, member, CONTROL_GROUP_ID, `BidirCtrl${suffix}Invite2026`);

  const control = await createExpense(owner, CONTROL_GROUP_ID, { id: 'control_only', title: 'Control group only', amountPaise: 5000, payer: 'A' });
  const controlOp = (await owner.repo.listPendingOutbox({ limit: 50 })).items.find(op => op.entityId === control.expense.id);
  assert.ok(controlOp);
  const controlFlush = await flush(owner);
  assert.equal(controlFlush.failed, 0);
  await manualSync(member, CONTROL_GROUP_ID);
  assert.equal((await member.repo.getExpenseDetails(control.expense.id))?.expense.title, 'Control group only');
  assert.equal((await member.repo.getExpenseDetails(control.expense.id))?.expense.groupId, CONTROL_GROUP_ID);

  const shared = await createExpense(owner, GROUP_ID, { id: 'shared_expense', title: 'Shared base', amountPaise: 5000, payer: 'A' });
  const sharedOp = (await owner.repo.listPendingOutbox({ limit: 50 })).items.find(op => op.entityId === shared.expense.id);
  assert.ok(sharedOp);
  await flush(owner);
  await manualSync(member, GROUP_ID);
  assert.equal((await member.repo.getExpenseDetails(shared.expense.id))?.expense.revision, 1);

  const aCreated = await createExpense(owner, GROUP_ID, { id: 'a_created', title: 'Created by A', amountPaise: 10000, payer: 'A' });
  const bCreated = await createExpense(member, GROUP_ID, { id: 'b_created', title: 'Created by B', amountPaise: 12000, payer: 'B' });
  const [concurrentCreateA, concurrentCreateB] = await Promise.all([flush(owner), flush(member)]);
  assert.equal(concurrentCreateA.failed, 0);
  assert.equal(concurrentCreateB.failed, 0);
  await Promise.all([manualSync(owner, GROUP_ID), manualSync(member, GROUP_ID)]);

  const aEdited = await updateExpense(owner, aCreated.expense.id, 'Edited by A', 15000, 'A');
  const bEdited = await updateExpense(member, bCreated.expense.id, 'Edited by B', 18000, 'B');
  assert.equal(aEdited.expense.revision, 2);
  assert.equal(bEdited.expense.revision, 2);
  await Promise.all([flush(owner), flush(member)]);
  await Promise.all([manualSync(owner, GROUP_ID), manualSync(member, GROUP_ID)]);

  const aDeleted = await owner.repo.deleteExpense(aCreated.expense.id, actor(owner));
  const bDeleted = await member.repo.deleteExpense(bCreated.expense.id, actor(member));
  assert.equal(aDeleted.deletedAt !== undefined, true);
  assert.equal(bDeleted.deletedAt !== undefined, true);
  await Promise.all([flush(owner), flush(member)]);
  await Promise.all([manualSync(owner, GROUP_ID), manualSync(member, GROUP_ID)]);

  const aConcurrent = await updateExpense(owner, shared.expense.id, 'Concurrent A', 5500, 'A');
  const bConcurrent = await updateExpense(member, shared.expense.id, 'Concurrent B', 6000, 'A');
  assert.equal(aConcurrent.expense.revision, 2);
  assert.equal(bConcurrent.expense.revision, 2);
  const aConcurrentFlush = await flush(owner);
  assert.equal(aConcurrentFlush.failed, 0);
  const bConflictFlush = await flush(member);
  const conflicts = (await member.repo.listConflicts(GROUP_ID, { limit: 20 })).items.filter(item => !item.resolvedAt);
  assert.ok(
    conflicts.length > 0 || bConflictFlush.failed > 0 || bConflictFlush.lastError,
    'B stale concurrent edit must remain visible as a conflict or durable outbox rejection',
  );
  finding({
    category: 'revision_conflict',
    status: 'PASS',
    losingActor: 'B',
    winningActor: 'A',
    conflictIds: conflicts.map(item => item.id),
    rejectedOutbox: bConflictFlush.failed,
    lastError: bConflictFlush.lastError,
  });

  let resolutionOpId: string | undefined;
  let resolutionChoice: string;
  if (conflicts.length > 0) {
    const conflict = conflicts[0];
    const currentMemberExpense = await member.repo.getExpenseDetails(shared.expense.id);
    const expectedRevision = conflict.revisions?.local ?? currentMemberExpense?.expense.revision ?? 2;
    const resolution = await member.repo.resolveConflict(conflict.id, {
      choice: 'keep_local',
      expectedRevision,
      actor: actor(member),
    });
    resolutionOpId = resolution.resolutionOperationId;
    resolutionChoice = resolution.resolutionChoice;
  } else {
    await member.repo.clearRejectedOutboxErrors(GROUP_ID);
    const recovered = await manualSync(member, GROUP_ID);
    assert.equal(recovered.ok, true, recovered.message);
    const retried = await updateExpense(member, shared.expense.id, 'Concurrent B', 6000, 'A');
    resolutionOpId = retried.expense.causalHeadOperationIds[0];
    resolutionChoice = 'retry_after_server_head_reconciliation';
  }
  const resolutionFlush = await flush(member);
  assert.equal(resolutionFlush.failed, 0, resolutionFlush.lastError);
  await manualSync(owner, GROUP_ID);
  assert.equal((await owner.repo.getExpenseDetails(shared.expense.id))?.expense.title, 'Concurrent B');
  assert.equal((await owner.repo.getExpenseDetails(shared.expense.id))?.expense.amountPaise, 6000);
  finding({
    category: 'conflict_resolution',
    status: 'PASS',
    resolution: resolutionChoice,
    operationId: resolutionOpId,
  });

  const offlineA = await createExpense(owner, GROUP_ID, { id: 'offline_a', title: 'Offline A', amountPaise: 2100, payer: 'A' });
  const offlineAOp = (await owner.repo.listPendingOutbox({ limit: 50 })).items.find(op => op.entityId === offlineA.expense.id);
  assert.ok(offlineAOp);
  const revisionBeforeOfflineA = (await getDocFromServer(groupRef(member.db, GROUP_ID))).get('financialRevision') as number;
  const offlineADb = await createOfflineConnection(owner, suffix);
  const offlineAResult = await flush(owner, offlineADb);
  assert.equal(offlineAResult.pushed, 0);
  assert.equal((await getDocFromServer(groupRef(member.db, GROUP_ID))).get('financialRevision'), revisionBeforeOfflineA);
  const resetA = await owner.repo.prepareManualOutboxRetry(GROUP_ID);
  assert.ok(resetA > 0, 'A offline operation remained durably retryable after reconnect');
  const reconnectA = await flush(owner);
  assert.equal(reconnectA.failed, 0);
  await manualSync(member, GROUP_ID);

  const offlineB = await createExpense(member, GROUP_ID, { id: 'offline_b', title: 'Offline B', amountPaise: 3100, payer: 'B' });
  const offlineBOp = (await member.repo.listPendingOutbox({ limit: 50 })).items.find(op => op.entityId === offlineB.expense.id);
  assert.ok(offlineBOp);
  const revisionBeforeOfflineB = (await getDocFromServer(groupRef(owner.db, GROUP_ID))).get('financialRevision') as number;
  const offlineBDb = await createOfflineConnection(member, suffix);
  const offlineBResult = await flush(member, offlineBDb);
  assert.equal(offlineBResult.pushed, 0);
  assert.equal((await getDocFromServer(groupRef(owner.db, GROUP_ID))).get('financialRevision'), revisionBeforeOfflineB);
  const resetB = await member.repo.prepareManualOutboxRetry(GROUP_ID);
  assert.ok(resetB > 0, 'B offline operation remained durably retryable after reconnect');
  const reconnectB = await flush(member);
  assert.equal(reconnectB.failed, 0);
  await manualSync(owner, GROUP_ID);

  const duplicateOp = (await owner.repo.listPendingOutbox({ limit: 50 })).items.find(op => op.entityId === offlineA.expense.id);
  assert.equal(duplicateOp, undefined, 'successfully acknowledged duplicate candidate is no longer pending');
  const cloudBeforeDuplicate = await getDocFromServer(expenseRef(owner.db, GROUP_ID, offlineA.expense.id));
  const revisionBeforeDuplicate = cloudBeforeDuplicate.get('revision') as number;
  await publishExpenseOperation(owner.db, offlineAOp!);
  const cloudAfterDuplicate = await getDocFromServer(expenseRef(owner.db, GROUP_ID, offlineA.expense.id));
  assert.equal(cloudAfterDuplicate.get('revision'), revisionBeforeDuplicate);
  assert.equal(cloudAfterDuplicate.get('lastOperationId'), offlineAOp!.id);
  finding({ category: 'duplicate_delivery', status: 'PASS', operationId: offlineAOp!.id, revision: revisionBeforeDuplicate });

  const finalA = await manualSync(owner, GROUP_ID);
  const finalB = await manualSync(member, GROUP_ID);
  assert.equal(finalA.ok, true, finalA.message);
  assert.equal(finalB.ok, true, finalB.message);

  const [summaryA, summaryB, summaryCloud] = await Promise.all([
    localFinancialSummary(owner, GROUP_ID),
    localFinancialSummary(member, GROUP_ID),
    cloudFinancialSummary(owner.db, GROUP_ID),
  ]);
  assert.deepEqual(summaryA, summaryB);
  assert.deepEqual(summaryA, summaryCloud);
  const balancesA = await financialBalances(summaryA);
  const balancesB = await financialBalances(summaryB);
  const balancesCloud = await financialBalances(summaryCloud);
  assert.deepEqual(balancesA, balancesB);
  assert.deepEqual(balancesA, balancesCloud);
  assert.deepEqual(balancesA, { A: 5860, B: 860, C: -2240, D: -2240, E: -2240 });
  assert.equal(Object.values(balancesA).reduce((sum, value) => sum + value, 0), 0);

  const root = await getDocFromServer(groupRef(owner.db, GROUP_ID));
  const financialRevision = root.get('financialRevision') as number;
  assert.ok(Number.isSafeInteger(financialRevision) && financialRevision > 0);
  assert.equal(await owner.repo.getFinancialSyncCheckpoint(GROUP_ID, `account:${owner.uid}`), financialRevision);
  assert.equal(await member.repo.getFinancialSyncCheckpoint(GROUP_ID, `account:${member.uid}`), financialRevision);
  for (const client of [owner, member]) {
    const details = await client.repo.getCloudOutboxDetails(client.uid, GROUP_ID);
    assert.equal(details.pendingCount, 0);
    assert.equal(details.failedCount, 0);
    assert.equal((await client.repo.listConflicts(GROUP_ID, { limit: 50 })).items.filter(item => !item.resolvedAt).length, 0);
  }

  const receipts = (await getDocsFromServer(collectionRef(owner.db, GROUP_ID, 'operationReceipts'))).docs
    .map(row => ({ id: row.id, data: row.data() }))
    .filter(row => Number.isSafeInteger(row.data.financialRevision));
  const revisions = receipts.map(row => Number(row.data.financialRevision)).sort((a, b) => a - b);
  assert.deepEqual(revisions, Array.from({ length: financialRevision }, (_, index) => index + 1));
  assert.ok(receipts.every(row => typeof row.data.operationId === 'string' && row.data.groupId === GROUP_ID));
  assert.ok(receipts.every(row => typeof row.data.payloadHash === 'string' && row.data.payloadHash.length > 0));
  assert.equal((await getDocsFromServer(collectionRef(owner.db, CONTROL_GROUP_ID, 'expenses'))).docs.length, 1);
  assert.equal((await getDocsFromServer(collectionRef(owner.db, GROUP_ID, 'expenses'))).docs.some(row => row.id === 'control_only'), false);
  assert.equal((await member.repo.getExpenseDetails('control_only'))?.expense.groupId, CONTROL_GROUP_ID);
  assert.equal((await owner.repo.getExpenseDetails('control_only'))?.expense.groupId, CONTROL_GROUP_ID);

  finding({
    category: 'convergence',
    status: 'PASS',
    transactionCount: summaryA.length,
    activeTransactionCount: summaryA.filter(row => !row.deleted).length,
    financialRevision,
    receipts: receipts.length,
    balancesPaise: balancesA,
    groupIsolation: 'PASS',
  });

  report.operations = {
    mainGroup: [
      'A: shared_expense create, a_created create/update/delete, shared_expense concurrent update, offline_a create',
      'B: b_created create/update/delete, shared_expense concurrent update/conflict resolution, offline_b create',
    ],
    controlGroup: 'A-created control_only; B reconciled it without main-group contamination',
  };
  finding({
    category: 'outbox_integrity',
    status: 'PASS',
    finalA: await owner.repo.getCloudOutboxDetails(owner.uid, GROUP_ID),
    finalB: await member.repo.getCloudOutboxDetails(member.uid, GROUP_ID),
    unresolvedConflictsA: (await owner.repo.listConflicts(GROUP_ID, { limit: 50 })).items.filter(item => !item.resolvedAt).length,
    unresolvedConflictsB: (await member.repo.listConflicts(GROUP_ID, { limit: 50 })).items.filter(item => !item.resolvedAt).length,
  });

  console.log(JSON.stringify(report, null, 2));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  for (const connection of offlineConnections.reverse()) {
    await deleteApp(connection.app).catch(() => {});
  }
  for (const client of apps.reverse()) {
    client.repo.close();
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    await deleteApp(client.app).catch(() => {});
  }
});
