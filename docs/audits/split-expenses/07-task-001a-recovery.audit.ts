import 'fake-indexeddb/auto';

import assert from 'node:assert/strict';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential } from 'firebase/auth';
import {
  collection,
  connectFirestoreEmulator,
  deleteDoc,
  doc,
  getDocFromServer,
  getDocsFromServer,
  getFirestore,
  setDoc,
  terminate,
  type Firestore,
} from 'firebase/firestore';

import { IndexedDbGroupExpenseRepository } from '../../../src/groupExpenseRepository/indexedDbRepository';
import type { ActorContext } from '../../../src/groupExpenseRepository/domain';
import { reconcileRestoredGroupsWithCloud } from '../../../src/services/backupGroupReconciliation';
import { publishGroupRelatedOperation } from '../../../src/services/firebase/groupPublication';
import { claimConstantInvitation } from '../../../src/services/firebase/constantInvitation';
import { runOutboxCycle } from '../../../src/services/firebase/outboxWorker';
import { initiateLastMemberCloudClosure } from '../../../src/services/firebase/cloudGroupDeletion';
import {
  attributeGroupSettlementToLocalAccountInLedgerState,
  linkGroupSettlementToExistingTransactionInLedgerState,
  removeGroupSettlementFromLedgerState,
  unlinkGroupSettlementFromLedgerState,
  type LedgerStateInput,
} from '../../../src/utils/groupPassbookSync';
import type { GroupSettlementPosting } from '../../../src/utils/groupAccountingProjection';
import type { Account, Transaction } from '../../../src/types';
import { FirestoreDelete } from 'firebase-tools/lib/firestore/delete.js';

const PROJECT_ID = 'demo-finsync-task001a-recovery';
const AUTH_HOST = '127.0.0.1';
const AUTH_PORT = 9099;
const FIRESTORE_HOST = '127.0.0.1';
const FIRESTORE_PORT = 8085;
const GROUP_ID = 'task001a_recovery_hard_delete';
const OWNER_EMAIL = 'owner.recovery@example.test';
const BOB_EMAIL = 'bob.recovery@example.test';
const OWNER_MEMBER = 'A';
const BOB_MEMBER = 'B';
const INVITED_MEMBERS = ['C', 'D', 'E'] as const;
const CREATED_AT = 1764547200000;
const ENABLED = { __testOverrideFlags: { deletionEnabled: true, cleanupEnabled: true } } as const;

if (
  process.env.GCLOUD_PROJECT !== PROJECT_ID ||
  process.env.FIRESTORE_EMULATOR_HOST !== FIRESTORE_HOST + ':' + FIRESTORE_PORT ||
  process.env.FIREBASE_AUTH_EMULATOR_HOST !== AUTH_HOST + ':' + AUTH_PORT
) {
  throw new Error('Run only with the isolated Task 001A recovery project and loopback emulators.');
}

type Client = { app: ReturnType<typeof initializeApp>; db: Firestore; uid: string; email: string };
type CloudLookup =
  | { status: 'found'; data: Record<string, unknown> }
  | { status: 'not_found' }
  | { status: 'permission_denied'; code: string }
  | { status: 'network_error'; code: string };

const clients: Client[] = [];
const repositories: IndexedDbGroupExpenseRepository[] = [];
const groupRef = (db: Firestore) => doc(db, 'groups', GROUP_ID);
const collectionRef = (db: Firestore, name: string) => collection(groupRef(db), name);
const indexRef = (db: Firestore, uid: string) => doc(db, 'users', uid, 'groupIndex', GROUP_ID);

function actor(uid: string, memberId: string): ActorContext {
  return { localIdentityId: uid, authenticatedUploaderUid: uid, actorMemberId: memberId, deviceId: 'task001a-recovery' };
}

function repository(name: string) {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: name });
  repositories.push(repo);
  return repo;
}

async function makeClient(label: 'owner' | 'bob', email: string): Promise<Client> {
  const app = initializeApp(
    { projectId: PROJECT_ID, apiKey: 'fake-api-key', appId: `1:001a:recovery:${label}` },
    `task001a-recovery-${label}`,
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://' + AUTH_HOST + ':' + AUTH_PORT, { disableWarnings: true });
  const db = getFirestore(app, '(default)');
  connectFirestoreEmulator(db, FIRESTORE_HOST, FIRESTORE_PORT);
  const signedIn = await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({
    sub: label + '-task001a-recovery',
    email,
    email_verified: true,
    name: label,
  })));
  assert.equal(signedIn.user.emailVerified, true);
  const uid = signedIn.user.uid;
  await setDoc(doc(db, 'users', uid), {
    uid,
    email,
    emailVerified: true,
    displayName: label,
    mobile: label === 'owner' ? '9876543210' : '9876543211',
    registrationCompleted: true,
  });
  const client = { app, db, uid, email };
  clients.push(client);
  return client;
}

async function flush(repo: IndexedDbGroupExpenseRepository, owner: Client, bob: Client, groupId = GROUP_ID) {
  const publish = async (op: any) => {
    const db = op.authenticatedUploaderUid === bob.uid ? bob.db : owner.db;
    await publishGroupRelatedOperation(db, op, (await repo.getGroup(groupId))?.publicationIntent, ENABLED);
    await repo.acknowledgeOutboxOperation({
      operationId: op.id,
      acknowledgementId: `task001a-recovery-ack-${op.id}`,
      leaseOwner: op.leaseOwner!,
      leaseToken: op.leaseToken!,
    });
  };
  let total = 0;
  for (let pass = 0; pass < 80; pass++) {
    let count = 0;
    for (const uid of [owner.uid, bob.uid]) count += await runOutboxCycle(repo, uid, publish, undefined, undefined, groupId);
    total += count;
    if (count === 0) break;
  }
  return total;
}

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : 'unknown';
}

async function actualCloudLookup(db: Firestore): Promise<CloudLookup> {
  try {
    const snapshot = await getDocFromServer(groupRef(db));
    return snapshot.exists() ? { status: 'found', data: snapshot.data() as Record<string, unknown> } : { status: 'not_found' };
  } catch (error) {
    const code = errorCode(error);
    return code === 'permission-denied'
      ? { status: 'permission_denied', code }
      : { status: 'network_error', code };
  }
}

async function emulatorAdminDelete(relativePath: string) {
  const deletion = new FirestoreDelete(PROJECT_ID, relativePath, {
    recursive: true,
    databaseId: '(default)',
    urlPrefix: 'http://' + FIRESTORE_HOST + ':' + FIRESTORE_PORT,
  });
  await deletion.execute();
}

async function adminHardDeleteGroup(groupId: string, inviteToken: string, accessCode: string) {
  await emulatorAdminDelete('groups/' + groupId);
  await emulatorAdminDelete('groupInvitations/' + inviteToken);
  await emulatorAdminDelete('groupAccessCredentials/' + inviteToken);
  await emulatorAdminDelete('groupAccessCredentials/' + accessCode);
}

function linkedLedgerFixture(): { state: LedgerStateInput; posting: GroupSettlementPosting; existingId: string } {
  const bank: Account = {
    id: 'account-bank',
    name: 'Bank',
    type: 'bank',
    initialBalance: 1000,
    balance: 1000,
    icon: 'Landmark',
    color: '#2563eb',
    includeInNetLiquid: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    order: 1,
  };
  const existingId = 'personal-existing-settlement-cashflow';
  const existing: Transaction = {
    id: existingId,
    type: 'expense',
    amount: 12.5,
    date: '2026-01-01',
    fromAccountId: bank.id,
    fromAccountName: bank.name,
    categoryId: 'cat_food',
    categoryName: 'Food',
    note: 'Unrelated personal cashflow',
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const state: LedgerStateInput = {
    accounts: [bank],
    transactions: [existing],
    debts: [],
    groupExpenses: [],
    groupSettlementLinks: {},
  };
  const posting: GroupSettlementPosting = {
    settlementId: 'recovery_settlement_existing',
    groupId: GROUP_ID,
    groupName: 'Recovery hard-delete group',
    fromMember: { memberId: OWNER_MEMBER, displayName: 'Owner', uid: 'owner' },
    toMember: { memberId: BOB_MEMBER, displayName: 'Bob', uid: 'bob' },
    amount: 12.5,
    date: '2026-01-01',
    createdAt: '2026-01-01T00:00:00.000Z',
    note: 'Actual linked settlement path',
    projection: {
      key: 'recovery-settlement-projection',
      version: '1',
      memberId: OWNER_MEMBER,
      accountUid: 'owner',
    },
  };
  return { state, posting, existingId };
}

async function main() {
  const owner = await makeClient('owner', OWNER_EMAIL);
  const bob = await makeClient('bob', BOB_EMAIL);
  const ownerRepo = repository('task001a-recovery-owner');
  const recoveryRepo = repository('task001a-recovery-restored');
  const findings: Array<Record<string, unknown>> = [];
  const finding = (value: Record<string, unknown>) => findings.push(value);

  const inviteToken = 'Task001aRecoveryInvite2026X';
  const accessCode = 'T1REC26';
  const group = { id: GROUP_ID, name: 'Recovery hard-delete group', currency: 'INR', createdAt: CREATED_AT, updatedAt: CREATED_AT };
  const ownerMember = {
    id: OWNER_MEMBER,
    groupId: GROUP_ID,
    displayName: 'Owner',
    role: 'admin' as const,
    status: 'active' as const,
    accountUid: owner.uid,
    email: owner.email,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  };
  await ownerRepo.createGroupWithAdminMember(group, ownerMember, actor(owner.uid, OWNER_MEMBER));
  await ownerRepo.createMember({ ...ownerMember, id: BOB_MEMBER, displayName: 'Bob', role: 'member', status: 'pending', accountUid: null, email: bob.email }, actor(owner.uid, OWNER_MEMBER));
  for (const memberId of INVITED_MEMBERS) {
    await ownerRepo.createMember({ ...ownerMember, id: memberId, displayName: memberId, role: 'member', status: 'pending', accountUid: null, email: null }, actor(owner.uid, OWNER_MEMBER));
  }
  await ownerRepo.requestGroupPublication(GROUP_ID, owner.uid, { inviteToken, accessCode });
  await flush(ownerRepo, owner, bob);
  await claimConstantInvitation(bob.db, { kind: 'link', key: inviteToken }, GROUP_ID, { uid: bob.uid, email: bob.email, displayName: 'Bob' }, BOB_MEMBER);
  await ownerRepo.updateMember(GROUP_ID, BOB_MEMBER, { accountUid: bob.uid, status: 'active' }, actor(owner.uid, OWNER_MEMBER));
  await flush(ownerRepo, owner, bob);

  const cloudMembersBefore = await getDocsFromServer(collectionRef(owner.db, 'members'));
  const groupBefore = (await getDocFromServer(groupRef(owner.db))).data()!;
  assert.equal(cloudMembersBefore.size, 5);
  assert.equal(cloudMembersBefore.docs.filter(row => row.data().status === 'active').length, 2);
  assert.equal(cloudMembersBefore.docs.filter(row => row.data().status === 'pending').length, 3);
  assert.deepEqual(groupBefore.memberUIDs, [owner.uid, bob.uid]);
  assert.equal((await getDocFromServer(indexRef(owner.db, owner.uid))).exists(), true);
  assert.equal((await getDocFromServer(indexRef(bob.db, bob.uid))).exists(), true);
  finding({ category: 'fixture-precondition', status: 'PASS', members: 5, authenticated: 2, invitedOnly: 3, published: true, indexes: 'owner+bob present' });

  const olderBackup = await ownerRepo.exportBackupSnapshot('account:' + owner.uid);

  const blockedBeforeRemoval = await initiateLastMemberCloudClosure(
    owner.db,
    { groupId: GROUP_ID, uid: owner.uid, opId: 'task001a-recovery-before-last-member', repo: ownerRepo },
    ENABLED,
  );
  assert.equal(blockedBeforeRemoval.status, 'blocked');
  assert.match(blockedBeforeRemoval.reason ?? '', /last remaining|active member/i);
  finding({ category: 'last-member-closure-guard', status: 'PASS', result: blockedBeforeRemoval.status, reason: blockedBeforeRemoval.reason });

  await ownerRepo.removeMember(GROUP_ID, BOB_MEMBER, actor(owner.uid, OWNER_MEMBER));
  await flush(ownerRepo, owner, bob);
  const revokedLookup = await actualCloudLookup(bob.db);
  assert.equal(revokedLookup.status, 'permission_denied');
  finding({ category: 'revoked-membership-vs-permission-denied', status: 'PASS', statusObserved: revokedLookup.status, code: revokedLookup.status === 'permission_denied' ? revokedLookup.code : undefined });

  const terminal = await initiateLastMemberCloudClosure(
    owner.db,
    { groupId: GROUP_ID, uid: owner.uid, opId: 'task001a-recovery-terminal-tombstone', repo: ownerRepo },
    ENABLED,
  );
  assert.equal(terminal.status, 'terminal');
  const terminalRoot = (await getDocFromServer(groupRef(owner.db))).data()!;
  assert.equal(terminalRoot.isTerminal, true);
  assert.equal(terminalRoot.isDeleted, true);
  finding({ category: 'normal-terminal-closure-before-admin-delete', status: 'PASS', terminalRoot: true, memberUIDs: terminalRoot.memberUIDs });

  await adminHardDeleteGroup(GROUP_ID, inviteToken, accessCode);
  assert.equal((await getDocFromServer(groupRef(owner.db))).exists(), false);
  finding({
    category: 'administrative-hard-delete',
    status: 'PASS',
    authenticatedApplicationPublication: true,
    rootDocumentDeleted: true,
    terminalTombstoneDeleted: true,
    subcollectionsDeletedByRecursiveAdminDelete: true,
    productionTouched: false,
  });

  await recoveryRepo.restoreBackupSnapshot({
    snapshot: olderBackup,
    deletedGroupIds: new Set(),
    accountKey: 'account:' + owner.uid,
    tombstonesToApply: [],
    restoreId: 'task001a-recovery-older-backup',
    notify: false,
  });
  assert.ok(await recoveryRepo.getGroup(GROUP_ID));
  finding({ category: 'obsolete-backup-restore', status: 'PASS', restoredPublishedGroup: true, source: 'pre-hard-delete backup' });

  assert.equal((await getDocFromServer(indexRef(owner.db, owner.uid))).exists(), true);
  const missingReport = await reconcileRestoredGroupsWithCloud({
    repo: recoveryRepo,
    uid: owner.uid,
    accountKey: 'account:' + owner.uid,
    fetchCloudGroup: async () => actualCloudLookup(owner.db),
    cleanupIndex: async (uid, groupId) => { await deleteDoc(doc(owner.db, 'users', uid, 'groupIndex', groupId)); },
  });
  assert.equal(missingReport.notFoundOnServerCount, 1);
  assert.equal((await getDocFromServer(indexRef(owner.db, owner.uid))).exists(), false);
  assert.equal((await getDocFromServer(groupRef(owner.db))).exists(), false);
  finding({ category: 'missing-cloud-reconciliation', status: 'PASS', notFoundOnServer: true, actualIndexCleanup: true, republished: false });

  const restoredGroup = await recoveryRepo.getGroup(GROUP_ID);
  assert.ok(restoredGroup);
  await recoveryRepo.removeMember(GROUP_ID, BOB_MEMBER, actor(owner.uid, OWNER_MEMBER));
  const pendingBeforeBlock = await recoveryRepo.getCloudOutboxDetails(owner.uid, GROUP_ID);
  assert.ok(pendingBeforeBlock.pendingCount > 0 || pendingBeforeBlock.failedCount > 0);
  const blockedAgain = await initiateLastMemberCloudClosure(
    owner.db,
    { groupId: GROUP_ID, uid: owner.uid, opId: 'task001a-recovery-persistent-block', repo: recoveryRepo },
    ENABLED,
  );
  const blockedRepeat = await initiateLastMemberCloudClosure(
    owner.db,
    { groupId: GROUP_ID, uid: owner.uid, opId: 'task001a-recovery-persistent-block-repeat', repo: recoveryRepo },
    ENABLED,
  );
  assert.equal(blockedAgain.status, 'blocked');
  assert.equal(blockedRepeat.status, 'blocked');
  assert.match(blockedAgain.reason ?? '', /pending local cloud sync|failed cloud/i);
  assert.equal((await recoveryRepo.getCloudOutboxDetails(owner.uid, GROUP_ID)).pendingCount, pendingBeforeBlock.pendingCount);
  finding({
    category: 'persistent-synchronization-blocked-deletion',
    status: 'PASS',
    first: blockedAgain.status,
    repeat: blockedRepeat.status,
    pendingCountStable: true,
    cloudRootStillMissing: true,
    noRepublishAttempted: true,
  });

  await recoveryRepo.purgeGroupStoresAndRecordTombstone({
    groupId: GROUP_ID,
    accountKey: 'account:' + owner.uid,
    deletedBy: owner.uid,
    mode: 'keep_ledger',
    deletedAt: CREATED_AT + 1000,
    enqueueCloudNotification: false,
    notify: false,
  });
  assert.equal(await recoveryRepo.getGroup(GROUP_ID), undefined);
  assert.equal(await recoveryRepo.isGroupTombstoned(GROUP_ID, 'account:' + owner.uid), true);
  finding({ category: 'local-removal-after-confirmed-missing-cloud', status: 'PASS', localGroupPurged: true, localTombstoneRetained: true, cloudRootStillMissing: true });

  const ledger = linkedLedgerFixture();
  const generated = attributeGroupSettlementToLocalAccountInLedgerState(
    { settlement: ledger.posting, accountId: 'account-bank', nowIso: '2026-01-02T00:00:00.000Z' },
    ledger.state,
  );
  assert.ok(generated.transactions.some(tx => tx.groupSettlementId === ledger.posting.settlementId));
  const linked = linkGroupSettlementToExistingTransactionInLedgerState(
    { settlement: ledger.posting, transactionId: ledger.existingId, nowIso: '2026-01-02T00:00:00.000Z' },
    ledger.state,
  );
  assert.ok(linked.transactions.some(tx => tx.id === ledger.existingId && tx.linkedExistingSettlement === true));
  const unlinked = unlinkGroupSettlementFromLedgerState(
    { postingKey: ledger.posting.projection.key, settlementId: ledger.posting.settlementId },
    { ...ledger.state, transactions: linked.transactions, accounts: linked.accounts, debts: linked.debts, groupSettlementLinks: linked.nextGroupSettlementLinks },
  );
  const preserved = unlinked.transactions.find(tx => tx.id === ledger.existingId);
  assert.ok(preserved);
  assert.equal(preserved?.groupSettlementId, undefined);
  const removedGenerated = removeGroupSettlementFromLedgerState(
    ledger.posting.settlementId,
    { ...ledger.state, transactions: generated.transactions, accounts: generated.accounts, debts: generated.debts, groupSettlementLinks: generated.nextGroupSettlementLinks },
  );
  assert.ok(removedGenerated.removedTransactions.length >= 1);
  finding({ category: 'linked-personal-ledger-preservation', status: 'PASS', actualAttributePath: true, actualExistingTransactionLinkPath: true, generatedPostingRemoval: true, existingPersonalTransactionRetained: true });

  const offlineApp = initializeApp({ projectId: PROJECT_ID, apiKey: 'fake-api-key', appId: '1:001a:recovery:offline' }, 'task001a-recovery-offline');
  const offlineDb = getFirestore(offlineApp, '(default)');
  connectFirestoreEmulator(offlineDb, FIRESTORE_HOST, 6553);
  const connectivity = await actualCloudLookup(offlineDb);
  assert.equal(connectivity.status, 'network_error');
  finding({ category: 'temporary-connectivity-vs-missing', status: 'PASS', missingStatus: 'not_found', temporaryStatus: connectivity.status, temporaryErrorCode: connectivity.status === 'network_error' ? connectivity.code : undefined });
  await terminate(offlineDb).catch(() => {});
  await deleteApp(offlineApp).catch(() => {});

  console.log(JSON.stringify({
    run: { project: PROJECT_ID, auth: AUTH_HOST + ':' + AUTH_PORT, firestore: FIRESTORE_HOST + ':' + FIRESTORE_PORT, fixture: 'task001a-recovery-v1' },
    findings,
    lifecycle: {
      normalMembership: 'PASS',
      lastMemberClosureGuard: 'PASS',
      administrativeHardDelete: 'PASS',
      obsoleteBackupRestoration: 'PASS',
      missingCloudRecovery: 'PASS',
      persistentSynchronizationBlockedDeletion: 'PASS',
      linkedPersonalLedgerPreservation: 'PASS',
    },
    gaps: {
      splitMethodDiversity: 'NOT RUN: recovery workload has no expenses; exact 50-expense fixture used equal splits only.',
      bidirectionalSynchronization: 'NOT RUN: no independent Bob-originated financial mutation was published in this focused recovery audit.',
      localRemovalOrchestration: 'PARTIAL: direct repository purge was verified after real missing-cloud reconciliation; sequenced deletion remained blocked by durable pending sync.',
    },
  }, null, 2));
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
