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
import { claimConstantInvitation } from '../../../src/services/firebase/constantInvitation';
import { persistVerifiedInvitationJoin } from '../../../src/services/firebase/sharedInvitationClaim';
import { publishGroupRelatedOperation } from '../../../src/services/firebase/groupPublication';
import { publishExpenseOperation } from '../../../src/services/firebase/expensePublication';
import { runOutboxCycle } from '../../../src/services/firebase/outboxWorker';
import { reconcileGroupFromServer } from '../../../src/services/firebase/groupRevisionReconciliation';
import { synchronizeGroupManually, type ProcessOutboxResult } from '../../../src/services/firebase/manualGroupSync';
import {
  assertNoPendingLocalMutationsForCloudDeletion,
  initiateLastMemberCloudClosure,
  verifyServerGroupFinancialZero,
} from '../../../src/services/firebase/cloudGroupDeletion';
import { executeSequencedGroupClosure } from '../../../src/groupExpenseRepository/groupDeletion';
import type { SharedInvitationClaim } from '../../../src/types/groupExpense';

const PROJECT_ID = 'demo-finsync-task001a-ge002';
const AUTH_HOST = '127.0.0.1';
const FIRESTORE_HOST = '127.0.0.1';
const AUTH_PORT = 9099;
const FIRESTORE_PORT = 8085;
const DATE = '2026-12-05';
const NOW = Date.parse(DATE);
const ENABLED = { __testOverrideFlags: { deletionEnabled: true, cleanupEnabled: true } } as const;

if (
  process.env.GCLOUD_PROJECT !== PROJECT_ID ||
  process.env.FIREBASE_AUTH_EMULATOR_HOST !== AUTH_HOST + ':' + AUTH_PORT ||
  process.env.FIRESTORE_EMULATOR_HOST !== FIRESTORE_HOST + ':' + FIRESTORE_PORT
) {
  throw new Error('Run with the isolated GE-002 demo project and loopback Auth/Firestore emulators.');
}

type Label = 'A' | 'B';
type Platform = 'Android' | 'Web';
type ScenarioSpec = {
  id: string;
  creator: Label;
  departing: Label;
  history: 'empty' | 'settled';
};

type Client = {
  label: Label;
  platform: Platform;
  uid: string;
  email: string;
  auth: Auth;
  db: Firestore;
  app: ReturnType<typeof initializeApp>;
  repo: IndexedDbGroupExpenseRepository;
  databaseName: string;
};

const apps: Client[] = [];
const repos: IndexedDbGroupExpenseRepository[] = [];

const actor = (client: Client, memberId: Label): ActorContext => ({
  localIdentityId: client.uid,
  authenticatedUploaderUid: client.uid,
  actorMemberId: memberId,
  deviceId: 'task001a-ge002-' + client.label,
});

const groupRef = (db: Firestore, groupId: string) => doc(db, 'groups', groupId);
const memberRef = (db: Firestore, groupId: string, memberId: Label) => doc(db, 'groups', groupId, 'members', memberId);

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : 'unknown';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function allPages<T>(read: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>) {
  const rows: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    rows.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return rows;
}

async function makeClient(label: Label, suffix: string): Promise<Client> {
  const platform: Platform = label === 'A' ? 'Android' : 'Web';
  const email = label.toLowerCase() + '.ge002.' + suffix + '@example.test';
  const app = initializeApp(
    { projectId: PROJECT_ID, apiKey: 'emulator-only', appId: '1:ge002:' + label + ':' + suffix },
    'task001a-ge002-' + label + '-' + suffix,
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://' + AUTH_HOST + ':' + AUTH_PORT, { disableWarnings: true });
  const db = getFirestore(app, '(default)');
  connectFirestoreEmulator(db, FIRESTORE_HOST, FIRESTORE_PORT);
  const signedIn = await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({
    sub: 'ge002-' + label + '-' + suffix,
    email,
    email_verified: true,
    name: platform + ' user ' + label,
  })));
  assert.equal(signedIn.user.emailVerified, true);
  const uid = signedIn.user.uid;
  await import('firebase/firestore').then(({ setDoc }) => setDoc(doc(db, 'users', uid), {
    uid, email, emailVerified: true, displayName: platform + ' user ' + label,
    mobile: label === 'A' ? '9876543201' : '9876543202', registrationCompleted: true,
  }));
  const databaseName = 'task001a-ge002-' + label + '-' + suffix;
  const repo = new IndexedDbGroupExpenseRepository({ databaseName });
  const client = { label, platform, uid, email, auth, db, app, repo, databaseName };
  apps.push(client);
  repos.push(repo);
  return client;
}

async function publishOperation(op: OutboxOperation, publisher: Client, repo: IndexedDbGroupExpenseRepository, groupId: string) {
  if (op.entityKind === 'expense') {
    await publishExpenseOperation(publisher.db, op);
  } else {
    await publishGroupRelatedOperation(publisher.db, op, (await repo.getGroup(groupId))?.publicationIntent, ENABLED);
  }
}

async function flushRepo(repo: IndexedDbGroupExpenseRepository, clients: Client[], groupId: string) {
  let pushed = 0;
  for (let pass = 0; pass < 100; pass++) {
    let count = 0;
    count += await runOutboxCycle(repo, clients[0].uid, async op => {
      const publisher = clients.find(client => client.uid === op.authenticatedUploaderUid) ?? clients[0];
      await publishOperation(op, publisher, repo, groupId);
      await repo.acknowledgeOutboxOperation({
        operationId: op.id,
        acknowledgementId: 'task001a-ge002-ack-' + op.id,
        leaseOwner: op.leaseOwner!,
        leaseToken: op.leaseToken!,
      });
    }, undefined, undefined, groupId);
    count += await runOutboxCycle(repo, clients[1].uid, async op => {
      const publisher = clients.find(client => client.uid === op.authenticatedUploaderUid) ?? clients[1];
      await publishOperation(op, publisher, repo, groupId);
      await repo.acknowledgeOutboxOperation({
        operationId: op.id,
        acknowledgementId: 'task001a-ge002-ack-' + op.id,
        leaseOwner: op.leaseOwner!,
        leaseToken: op.leaseToken!,
      });
    }, undefined, undefined, groupId);
    pushed += count;
    if (count === 0) break;
  }
  const details = await repo.getCloudOutboxDetails(undefined, groupId);
  return { pushed, pending: details.pendingCount, failed: details.failedCount, lastError: details.lastError };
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

async function manualSync(client: Client, groupId: string, peers: Client[]): Promise<ProcessOutboxResult> {
  return synchronizeGroupManually(
    groupId,
    client.uid,
    async () => {
      const result = await flushRepo(client.repo, peers, groupId);
      return {
        ok: result.pending === 0 && result.failed === 0,
        reason: result.failed > 0 ? 'partial_failure' : undefined,
        pushedCount: result.pushed,
        pendingCount: result.pending,
        failedCount: result.failed,
        lastError: result.lastError,
        message: result.failed > 0 ? 'GE-002 outbound sync failed.' : 'GE-002 outbound sync complete.',
      };
    },
    syncDependencies(client),
  );
}

async function pendingOperations(client: Client, groupId: string) {
  const rows = await client.repo.listPendingOutbox({ limit: 200 });
  return rows.items
    .filter(op => op.groupId === groupId)
    .map(op => ({
      id: op.id,
      type: op.operationKind,
      entityKind: op.entityKind,
      entityId: op.entityId,
      originatingUid: op.authenticatedUploaderUid ?? op.localIdentityId,
      status: op.status,
      error: op.lastError ?? op.rejectionCode ?? null,
    }));
}

function decodeRestValue(value: any): any {
  if (!value) return undefined;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.integerValue !== undefined) return Number(value.integerValue);
  if (value.doubleValue !== undefined) return Number(value.doubleValue);
  if (value.booleanValue !== undefined) return value.booleanValue;
  if (value.timestampValue !== undefined) return value.timestampValue;
  if (value.arrayValue) return (value.arrayValue.values ?? []).map(decodeRestValue);
  if (value.mapValue) return Object.fromEntries(Object.entries(value.mapValue.fields ?? {}).map(([key, item]) => [key, decodeRestValue(item)]));
  return undefined;
}

function decodeRestDocument(document: any): Record<string, unknown> {
  return Object.fromEntries(Object.entries(document?.fields ?? {}).map(([key, value]) => [key, decodeRestValue(value)]));
}

async function adminCloudState(groupId: string) {
  const base = 'http://' + FIRESTORE_HOST + ':' + FIRESTORE_PORT + '/v1/projects/' + PROJECT_ID + '/databases/(default)/documents';
  const adminHeaders = { Authorization: 'Bearer owner' };
  const rootResponse = await fetch(base + '/groups/' + groupId, { headers: adminHeaders });
  if (rootResponse.status === 404) return { exists: false, root: null, members: [] as Array<Record<string, unknown>> };
  assert.equal(rootResponse.ok, true, 'emulator admin root read: ' + rootResponse.status);
  const rootDocument = await rootResponse.json() as any;
  const memberResponse = await fetch(base + '/groups/' + groupId + '/members?pageSize=50', { headers: adminHeaders });
  assert.equal(memberResponse.ok, true, 'emulator admin member read: ' + memberResponse.status);
  const memberDocuments = await memberResponse.json() as any;
  return {
    exists: true,
    root: decodeRestDocument(rootDocument),
    members: (memberDocuments.documents ?? []).map((document: any) => ({ id: String(document.name).split('/').pop(), ...decodeRestDocument(document) }))
      .sort((a: any, b: any) => String(a.id).localeCompare(String(b.id))),
  };
}

async function cloudState(client: Client, groupId: string) {
  try {
    const root = await getDocFromServer(groupRef(client.db, groupId));
    if (!root.exists()) return { exists: false, access: { status: 'not_found' as const }, root: null, members: [] as Array<Record<string, unknown>> };
    const members = await getDocsFromServer(collection(client.db, 'groups', groupId, 'members'));
    return {
      exists: true,
      access: { status: 'allowed' as const },
      root: root.data() as Record<string, unknown>,
      members: members.docs.map(row => ({ id: row.id, ...row.data() })).sort((a, b) => String(a.id).localeCompare(String(b.id))),
    };
  } catch (error) {
    const admin = await adminCloudState(groupId);
    return { ...admin, access: { status: errorCode(error), message: errorMessage(error) } };
  }
}

async function localState(client: Client, groupId: string) {
  const group = await client.repo.getGroup(groupId);
  const members = await allPages(cursor => client.repo.listMembers(groupId, { limit: 50, ...(cursor ? { cursor } : {}) }));
  const accountKey = 'account:' + client.uid;
  const details = await client.repo.getCloudOutboxDetails(client.uid, groupId);
  return {
    platform: client.platform,
    client: client.label,
    uid: client.uid,
    group: group ? {
      publicationState: group.publicationState,
      revision: group.revision,
      memberUIDs: group.memberUIDs,
      deletionStatus: group.deletionStatus,
    } : null,
    members: members.map(member => ({
      id: member.id,
      uid: member.accountUid,
      status: member.status,
      syncStatus: member.syncStatus,
      revision: member.revision,
      lastError: member.lastError ?? null,
    })).sort((a, b) => a.id.localeCompare(b.id)),
    financialCheckpoint: await client.repo.getFinancialSyncCheckpoint(groupId, accountKey),
    outbox: {
      pendingCount: details.pendingCount,
      failedCount: details.failedCount,
      lastError: details.lastError ?? null,
      operations: await pendingOperations(client, groupId),
    },
  };
}

async function capture(client: Client, groupId: string, phase: string, peer: Client, includeEligibility = true) {
  const [local, cloud] = await Promise.all([localState(client, groupId), cloudState(client, groupId)]);
  const eligibility = includeEligibility && local.group
    ? await client.repo.evaluateGroupDeletionEligibility(groupId, 'account:' + client.uid, client.uid)
    : null;
  return {
    phase,
    actor: client.label,
    platform: client.platform,
    local,
    cloud,
    financialRevision: cloud.root?.financialRevision ?? null,
    synchronizationCheckpoint: local.financialCheckpoint ?? null,
    deletionEligibility: eligibility ? {
      eligible: eligibility.eligible,
      actionType: eligibility.actionType,
      selfMemberId: eligibility.selfMemberId ?? null,
      selfNetBalancePaise: eligibility.selfNetBalancePaise ?? null,
      activeAuthenticatedCount: eligibility.activeAuthenticatedCount ?? null,
      pendingCloudOutboxCount: eligibility.pendingCloudOutboxCount,
      rejectedCloudOutboxCount: eligibility.rejectedCloudOutboxCount,
      unresolvedConflictCount: eligibility.unresolvedConflictCount,
      isReconciled: eligibility.isReconciled,
      reasons: eligibility.reasons,
      isLastActiveAuthenticatedMember: eligibility.isLastActiveAuthenticatedMember ?? null,
    } : null,
    observedAt: new Date().toISOString(),
    peer: peer.label,
  };
}

async function setupScenario(spec: ScenarioSpec, clients: Client[], groupId: string) {
  const creator = clients.find(client => client.label === spec.creator)!;
  const other = clients.find(client => client.label !== spec.creator)!;
  const creatorMemberId = spec.creator;
  const otherMemberId = other.label;
  const creatorActor = actor(creator, creatorMemberId);
  const createdAt = NOW;

  await creator.repo.createGroupWithAdminMember(
    { id: groupId, name: 'GE-002 ' + spec.id, currency: 'INR', createdAt, updatedAt: createdAt },
    {
      id: creatorMemberId, groupId, displayName: creatorMemberId, role: 'admin', status: 'active',
      accountUid: creator.uid, email: creator.email, createdAt, updatedAt: createdAt,
    },
    creatorActor,
  );
  await creator.repo.createMember({
    id: otherMemberId, groupId, displayName: otherMemberId, role: 'member', status: 'pending',
    accountUid: null, email: other.email, createdAt, updatedAt: createdAt,
  }, creatorActor);
  const inviteToken = 'GE002' + crypto.randomUUID().replaceAll('-', '').slice(0, 24);
  const accessCode = 'G2' + crypto.randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
  await creator.repo.requestGroupPublication(groupId, creator.uid, { inviteToken, accessCode });
  const published = await flushRepo(creator.repo, clients, groupId);
  assert.equal(published.failed, 0);
  const joined = await claimConstantInvitation(
    other.db,
    { kind: 'link', key: inviteToken },
    groupId,
    { uid: other.uid, email: other.email, displayName: other.platform + ' user ' + other.label },
    otherMemberId,
  );
  assert.equal(joined.memberId, otherMemberId);
  const root = await getDocFromServer(groupRef(other.db, groupId));
  const claimedMember = await getDocFromServer(memberRef(other.db, groupId, otherMemberId));
  const claimReceipt = await getDocFromServer(doc(groupRef(other.db, groupId), 'joinReceipts', other.uid));
  assert.ok(root.exists() && claimedMember.exists() && claimReceipt.exists());
  const claim = { ...(claimReceipt.data() as SharedInvitationClaim), role: 'member' as const, status: 'completed' as const };
  await persistVerifiedInvitationJoin(
    other.repo,
    { ...root.data(), id: groupId },
    claim,
    { ...claimedMember.data(), id: otherMemberId, groupId },
    { accountKey: 'account:' + other.uid },
  );
  assert.ok((await manualSync(creator, groupId, clients)).ok);
  assert.ok((await manualSync(other, groupId, clients)).ok);

  if (spec.history === 'settled') {
    const payer = otherMemberId;
    await creator.repo.createExpense({
      expense: {
        id: groupId + '_expense', groupId, title: 'Settled history', currency: 'INR',
        amountPaise: 10000, date: DATE, createdAt: NOW, updatedAt: NOW, splitMode: 'exact',
      },
      payers: [{ memberId: payer, displayName: payer, amountPaise: 10000 }],
      splits: [
        { memberId: 'A', displayName: 'A', amountPaise: 5000 },
        { memberId: 'B', displayName: 'B', amountPaise: 5000 },
      ],
    }, creatorActor);
    assert.equal((await flushRepo(creator.repo, clients, groupId)).failed, 0);
    assert.ok((await manualSync(other, groupId, clients)).ok);
    const settlement = {
      id: groupId + '_settlement', groupId, payerMemberId: creatorMemberId, receiverMemberId: otherMemberId,
      amountPaise: 5000, currency: 'INR', status: 'confirmed' as const, date: DATE, createdAt: NOW, updatedAt: NOW,
    };
    await creator.repo.createSettlement(settlement, creatorActor);
    assert.equal((await flushRepo(creator.repo, clients, groupId)).failed, 0);
    assert.ok((await manualSync(other, groupId, clients)).ok);
    assert.ok((await manualSync(creator, groupId, clients)).ok);
  }

  await flushRepo(creator.repo, clients, groupId);
  await flushRepo(other.repo, clients, groupId);
  for (const client of clients) {
    const state = await capture(client, groupId, 'synchronized-before-departure', other, true);
    assert.equal(state.local.outbox.pendingCount, 0, spec.id + ': clean pending outbox ' + client.label + ' ' + JSON.stringify(state.local.outbox));
    assert.equal(state.local.outbox.failedCount, 0, spec.id + ': clean failed outbox ' + client.label + ' ' + JSON.stringify(state.local.outbox));
    assert.equal(state.deletionEligibility?.isReconciled, true, spec.id + ': reconciled ' + client.label);
    assert.equal(state.deletionEligibility?.selfNetBalancePaise, 0, spec.id + ': zero balance ' + client.label);
  }
}

async function departAndObserve(spec: ScenarioSpec, clients: Client[], groupId: string, log: Array<Record<string, unknown>>) {
  const departing = clients.find(client => client.label === spec.departing)!;
  const remaining = clients.find(client => client.label !== spec.departing)!;
  const departingMemberId = spec.departing;
  const preflight = await assertNoPendingLocalMutationsForCloudDeletion(departing.repo, departing.uid, groupId);
  assert.equal(preflight.ok, true, spec.id + ': departure preflight');
  const serverZero = await verifyServerGroupFinancialZero(departing.db, groupId, { targetMemberId: departingMemberId, targetUid: departing.uid });
  assert.equal(serverZero.ok, true, spec.id + ': server zero preflight');

  log.push(await capture(departing, groupId, 'departure-preflight', remaining, true));
  await departing.repo.leaveGroup(groupId, departingMemberId, actor(departing, departingMemberId));
  log.push(await capture(departing, groupId, 'departure-local-committed-pending', remaining, true));
  const departureOp = (await pendingOperations(departing, groupId)).find(op => op.type === 'group.leave');
  assert.ok(departureOp, spec.id + ': missing group.leave outbox operation');
  const published = await flushRepo(departing.repo, clients, groupId);
  assert.equal(published.failed, 0, spec.id + ': departure publication');
  log.push(await capture(departing, groupId, 'departure-published', remaining, true));

  const beforeReceive = await capture(remaining, groupId, 'remaining-before-membership-reconciliation', departing, true);
  const inbound = await reconcileGroupFromServer(groupId, remaining.uid, syncDependencies(remaining));
  log.push({ phase: 'remaining-membership-reconciliation', result: inbound });
  const afterInbound = await capture(remaining, groupId, 'remaining-after-membership-reconciliation-before-outbound', departing, true);
  const generatedAfterReceive = afterInbound.local.outbox.operations;
  log.push({ phase: 'remaining-received-departure-outbound-delta', operations: generatedAfterReceive });
  const manual = await manualSync(remaining, groupId, clients);
  log.push({ phase: 'remaining-manual-sync-after-departure', result: manual });
  const afterSync = await capture(remaining, groupId, 'remaining-after-manual-sync', departing, true);

  const eligibility = afterSync.deletionEligibility!;
  const outcome: Record<string, unknown> = { eligibility };
  if (eligibility.eligible) {
    let cleanupCallbackCalls = 0;
    const journal = await executeSequencedGroupClosure({
      repo: remaining.repo,
      groupId,
      mode: 'keep_ledger',
      accountKey: 'account:' + remaining.uid,
      actorUid: remaining.uid,
      accountUid: remaining.uid,
      actor: actor(remaining, remaining.label),
      cloudDeletionEnabled: true,
      syncGroupOutbox: async gid => {
        const result = await flushRepo(remaining.repo, clients, gid);
        assert.equal(result.failed, 0);
      },
      confirmCloudClosure: async gid => {
        const result = await initiateLastMemberCloudClosure(
          remaining.db,
          { groupId: gid, uid: remaining.uid, opId: 'ge002-close-' + spec.id, repo: remaining.repo },
          ENABLED,
        );
        return { ok: result.status === 'terminal', reason: result.reason };
      },
      onBeforeLocalPurge: () => {},
      stopSyncBridge: () => {},
      applyPersonalLedgerDeletion: async input => {
        cleanupCallbackCalls += 1;
        assert.equal(input.groupId, groupId);
        assert.equal(input.mode, 'keep_ledger');
        assert.equal(input.knownExpenseIds.length, spec.history === 'settled' ? 1 : 0);
        assert.equal(input.knownSettlementIds.length, spec.history === 'settled' ? 1 : 0);
      },
      verifyPersonalLedgerBalances: async () => ({ ok: true }),
    });
    outcome.deletion = {
      status: 'PASS',
      journal: { stage: journal.stage, status: journal.status, actionType: journal.actionType, cloudClosureConfirmed: journal.cloudClosureConfirmed },
      cleanupCallbackCalls,
      localGroupAfter: Boolean(await remaining.repo.getGroup(groupId)),
      tombstones: await remaining.repo.listGroupTombstones('account:' + remaining.uid),
      cloudAfter: await cloudState(remaining, groupId),
    };
  } else {
    outcome.deletion = { status: 'BLOCKED', reasons: eligibility.reasons };
  }
  log.push({ phase: 'remaining-deletion-attempt', ...outcome });
  return { departing, remaining, departureOp, beforeReceive, afterInbound, afterSync, outcome };
}

async function runScenario(spec: ScenarioSpec, clients: Client[], suffix: string) {
  const groupId = 'ge002_' + spec.id + '_' + suffix;
  const log: Array<Record<string, unknown>> = [];
  await setupScenario(spec, clients, groupId);
  const result = await departAndObserve(spec, clients, groupId, log);
  return {
    scenario: spec,
    groupId,
    departureOperation: result.departureOp,
    transitions: log,
    final: result.outcome,
  };
}

async function main() {
  const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 10);
  const specs: ScenarioSpec[] = [
    { id: 'creatorA_departA_empty', creator: 'A', departing: 'A', history: 'empty' },
    { id: 'creatorA_departB_empty', creator: 'A', departing: 'B', history: 'empty' },
    { id: 'creatorB_departA_empty', creator: 'B', departing: 'A', history: 'empty' },
    { id: 'creatorB_departB_empty', creator: 'B', departing: 'B', history: 'empty' },
    { id: 'creatorA_departA_settled', creator: 'A', departing: 'A', history: 'settled' },
    { id: 'creatorA_departB_settled', creator: 'A', departing: 'B', history: 'settled' },
    { id: 'creatorB_departA_settled', creator: 'B', departing: 'A', history: 'settled' },
    { id: 'creatorB_departB_settled', creator: 'B', departing: 'B', history: 'settled' },
  ];

  const results: Array<Record<string, unknown>> = [];
  for (const [index, spec] of specs.entries()) {
    const clients = [await makeClient('A', suffix + index), await makeClient('B', suffix + index)];
    const result = await runScenario(spec, clients, suffix + index);
    results.push(result);
  }

  assert.equal(results.length, 8, 'GE-002 requires four empty and four settled scenarios.');
  assert.equal(results.every(row => (row.final as any).deletion?.status === 'PASS'), true, 'GE-002 requires PASS deletion in all eight scenarios.');
  const summary = {
    scenarioCount: results.length,
    cleanRemainingReceiveOutboundOperations: results.flatMap(row => {
      const transitions = row.transitions as Array<Record<string, unknown>>;
      return transitions.filter(item => item.phase === 'remaining-received-departure-outbound-delta');
    }),
    findings: {
      departureDirectionCoverage: 'PASS',
      creatorRoleCoverage: 'PASS',
      emptyScenarios: results.filter(row => (row.scenario as ScenarioSpec).history === 'empty').every(row => (row.final as any).deletion.status === 'PASS'),
      settledScenarios: results.filter(row => (row.scenario as ScenarioSpec).history === 'settled').every(row => (row.final as any).deletion.status === 'PASS'),
      receivingDepartureOutboundGeneration: 'RECORDED',
      platformDifference: 'RECORDED',
    },
    run: { project: PROJECT_ID, auth: AUTH_HOST + ':' + AUTH_PORT, firestore: FIRESTORE_HOST + ':' + FIRESTORE_PORT, suffix },
  };
  const scenarioDigest = results.map(row => {
    const transitions = row.transitions as Array<Record<string, any>>;
    return {
      scenario: row.scenario,
      groupId: row.groupId,
      departureOperation: row.departureOperation,
      transitions: transitions.map(item => {
        if (!item.local) return item;
        const local = item.local;
        const cloud = item.cloud;
        return {
          phase: item.phase,
          actor: item.actor,
          platform: item.platform,
          pendingOperations: local.outbox.operations,
          pendingCount: local.outbox.pendingCount,
          failedCount: local.outbox.failedCount,
          localGroup: local.group ? {
            publicationState: local.group.publicationState,
            revision: local.group.revision,
            deletionStatus: local.group.deletionStatus ?? null,
          } : null,
          localMembers: local.members.map((member: any) => ({ id: member.id, uid: member.uid, status: member.status, syncStatus: member.syncStatus, revision: member.revision, lastError: member.lastError })),
          cloudAccess: cloud.access,
          cloudRoot: cloud.root ? {
            memberUIDs: cloud.root.memberUIDs ?? [],
            departedMemberUIDs: cloud.root.departedMemberUIDs ?? [],
            financialRevision: cloud.root.financialRevision ?? null,
            isTerminal: cloud.root.isTerminal ?? false,
            isDeleted: cloud.root.isDeleted ?? false,
            deletionStatus: cloud.root.deletionStatus ?? null,
          } : null,
          cloudMembers: cloud.members.map((member: any) => ({ id: member.id, uid: member.accountUid ?? member.uid ?? null, status: member.status, revision: member.revision })),
          financialRevision: item.financialRevision,
          synchronizationCheckpoint: item.synchronizationCheckpoint,
          deletionEligibility: item.deletionEligibility,
        };
      }),
      final: {
        eligibility: row.final.eligibility,
        deletion: row.final.deletion ? {
          status: row.final.deletion.status,
          journal: row.final.deletion.journal,
          cleanupCallbackCalls: row.final.deletion.cleanupCallbackCalls,
          localGroupAfter: row.final.deletion.localGroupAfter,
          tombstoneCount: Array.isArray(row.final.deletion.tombstones) ? row.final.deletion.tombstones.length : null,
          cloudAfter: row.final.deletion.cloudAfter ? {
            exists: row.final.deletion.cloudAfter.exists,
            access: row.final.deletion.cloudAfter.access,
            root: row.final.deletion.cloudAfter.root ? {
              isTerminal: row.final.deletion.cloudAfter.root.isTerminal ?? false,
              isDeleted: row.final.deletion.cloudAfter.root.isDeleted ?? false,
              deletionStatus: row.final.deletion.cloudAfter.root.deletionStatus ?? null,
              memberUIDs: row.final.deletion.cloudAfter.root.memberUIDs ?? [],
              departedMemberUIDs: row.final.deletion.cloudAfter.root.departedMemberUIDs ?? [],
              financialRevision: row.final.deletion.cloudAfter.root.financialRevision ?? null,
            } : null,
          } : null,
        } : null,
      },
    };
  });
  console.log(JSON.stringify({ run: summary.run, scenarios: scenarioDigest, summary }, null, 2));
}

main()
  .catch(error => {
    console.error(error instanceof Error ? error.stack : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const repo of repos) repo.close();
    for (const client of apps) await deleteApp(client.app).catch(() => {});
  });
