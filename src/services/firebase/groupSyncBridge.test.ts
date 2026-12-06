import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  IndexedDbGroupExpenseRepository,
  hashMemberSnapshot,
  hashRemoteCausalEnvelope,
} from '../../groupExpenseRepository/indexedDbRepository';
import { ExpenseIngestionError } from '../../groupExpenseRepository/repository';
import type { ActorContext, OutboxOperation } from '../../groupExpenseRepository/domain';
import { decodeMemberDocument, decodeSettlementDocument, publishGroupRelatedInTransaction } from './groupPublication';
import {
  canGroupAttachCloudSyncBridge,
  isLocalOnlyGroupRecord,
  startGroupSyncBridge,
} from './groupSyncBridge';
import { groupToUi, readGroupExpenseUi } from '../../hooks/groupExpenseUiRepository';
import { calculateGroupBalancesPaise } from '../../utils/groupBalanceEngine';

const openRepositories: IndexedDbGroupExpenseRepository[] = [];
const testDatabaseNames: string[] = [];

afterEach(async () => {
  for (const repository of openRepositories.splice(0)) repository.close();
  await Promise.all(testDatabaseNames.splice(0).map((name) => new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  })));
});

function createRepository(options: ConstructorParameters<typeof IndexedDbGroupExpenseRepository>[0] = {}) {
  const name = options?.databaseName ?? `test-finsync-bridge-${crypto.randomUUID()}`;
  testDatabaseNames.push(name);
  const repository = new IndexedDbGroupExpenseRepository({ ...options, databaseName: name });
  openRepositories.push(repository);
  return repository;
}

const actor: ActorContext = {
  localIdentityId: 'user_alice',
  deviceId: 'device_alice',
  authenticatedUploaderUid: 'u_alice',
};

describe('GroupSyncBridge & Remote Ingestion Tests', () => {
  it('publishes, applies and idempotently recovers a group-ledger-only settlement', async () => {
    const sender = createRepository();
    const receiver = createRepository();
    const groupId = 'g_ledger_only_settlement';
    const senderActor: ActorContext = { ...actor, actorMemberId: 'm_alice' };
    const members = [
      { id: 'm_alice', groupId, displayName: 'Alice', role: 'admin' as const, status: 'active' as const, accountUid: 'u_alice', createdAt: 10, updatedAt: 10 },
      { id: 'm_bob', groupId, displayName: 'Bob', role: 'member' as const, status: 'active' as const, accountUid: 'u_bob', createdAt: 10, updatedAt: 10 },
    ];
    for (const repo of [sender, receiver]) {
      await repo.createGroup({ id: groupId, name: 'Ledger only', currency: 'INR', createdAt: 10, updatedAt: 10 }, senderActor);
      for (const member of members) await repo.createMember(member, senderActor);
      await repo.createExpense({
        expense: { id: 'ledger_only_expense', groupId, title: 'Lunch', amountPaise: 2500, currency: 'INR',
          splitMode: 'equal', date: '2026-12-02', createdAt: 15, updatedAt: 15 },
        payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 2500 }],
        splits: [
          { memberId: 'm_alice', displayName: 'Alice', amountPaise: 1250 },
          { memberId: 'm_bob', displayName: 'Bob', amountPaise: 1250 },
        ],
      }, senderActor);
    }

    const before = await readGroupExpenseUi(sender, groupId);
    const localBalancesBefore = calculateGroupBalancesPaise(
      before.members.map(member => member.memberId), before.members, before.expenses, before.settlements,
    );
    assert.equal(localBalancesBefore.find(balance => balance.uid === 'm_bob')?.netBalancePaise, -1250);
    const settlement = await sender.createSettlement({
      id: 'ledger_only_payment', groupId, payerMemberId: 'm_bob', receiverMemberId: 'm_alice',
      amountPaise: 1250, currency: 'INR', status: 'confirmed', classification: 'payment',
      createdAt: 20, updatedAt: 20,
    }, senderActor);
    const localAfter = await readGroupExpenseUi(sender, groupId);
    const localBalancesAfter = calculateGroupBalancesPaise(
      localAfter.members.map(member => member.memberId), localAfter.members, localAfter.expenses, localAfter.settlements,
    );
    assert.equal(localBalancesAfter.find(balance => balance.uid === 'm_bob')?.netBalancePaise, 0);
    assert.equal(localBalancesAfter.find(balance => balance.uid === 'm_alice')?.netBalancePaise, 0);
    const operation = (await sender.listPendingOutbox({ limit: 20 })).items
      .find(item => item.entityKind === 'settlement' && item.entityId === settlement.id)!;
    assert.ok(operation, 'group-only settlement is durably queued without a personal payment intent');
    assert.equal(operation.groupPaymentIntent, undefined);

    const cloudHeads = new Map<string, Record<string, unknown>>();
    const cloudReceipts = new Map<string, Record<string, unknown>>();
    let headWrites = 0;
    const transaction = {
      readHead: async () => cloudHeads.get(settlement.id),
      readReceipt: async () => cloudReceipts.get(operation.id),
      writeHead: (data: Record<string, unknown>) => { headWrites++; cloudHeads.set(settlement.id, data); },
      writeReceipt: (data: Record<string, unknown>) => { cloudReceipts.set(operation.id, data); },
      addMemberToGroup: () => {},
      writeOwnerIndex: () => {},
    };
    await publishGroupRelatedInTransaction(operation, transaction);
    await publishGroupRelatedInTransaction(operation, transaction);
    assert.equal(headWrites, 1, 'a matching operation receipt makes publication retries idempotent');
    assert.equal(cloudReceipts.get(operation.id)?.entityType, 'settlement');

    const remote = await decodeSettlementDocument(groupId, settlement.id, cloudHeads.get(settlement.id)!);
    await receiver.applyRemoteRecord({ ...remote, acceptVerifiedSharedHead: true });
    await receiver.applyRemoteRecord({ ...remote, acceptVerifiedSharedHead: true });
    const after = await readGroupExpenseUi(receiver, groupId);
    const remoteBalances = calculateGroupBalancesPaise(
      after.members.map(member => member.memberId), after.members, after.expenses, after.settlements,
    );
    assert.equal(after.settlements.length, 1, 'replaying the remote head does not duplicate the settlement');
    assert.equal(remoteBalances.find(balance => balance.uid === 'm_bob')?.netBalancePaise, 0);
    assert.equal(remoteBalances.find(balance => balance.uid === 'm_alice')?.netBalancePaise, 0);
  });

  it('1. Remote expense, payer, and split ingestion with integrity hash and causal envelope', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({ id: 'g_remote', name: 'Remote Group', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_1', groupId: 'g_remote', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 }, actor);

    const localCommit = await repo.createExpense({
      expense: { id: 'exp_remote_1', groupId: 'g_remote', title: 'Dinner', amountPaise: 2000, currency: 'INR', splitMode: 'equal', date: '2025-01-01', createdAt: 1000, updatedAt: 1000 },
      payers: [{ memberId: 'm_1', displayName: 'Alice', amountPaise: 2000 }],
      splits: [{ memberId: 'm_1', displayName: 'Alice', amountPaise: 2000 }]
    }, actor);

    const remoteRecord = {
      kind: 'expense' as const,
      value: localCommit,
      operationId: localCommit.expense.causalHeadOperationIds[0],
      parentOperationIds: [],
      causalEnvelopeVersion: 1 as const,
      causalEnvelopeHash: await hashRemoteCausalEnvelope({
        kind: 'expense',
        value: localCommit,
        operationId: localCommit.expense.causalHeadOperationIds[0],
        parentOperationIds: [],
        causalEnvelopeVersion: 1,
      }),
      causalAncestorOperationIds: [],
    };

    await repo.applyRemoteRecord(remoteRecord);

    const details = await repo.getExpenseDetails('exp_remote_1');
    assert.ok(details);
    assert.equal(details?.expense.amountPaise, 2000);
    assert.equal(details?.payers.length, 1);
    assert.equal(details?.splits.length, 1);
  });

  it('2. Publishes and verifies memberRevision proofs, invitation claim binding, and missing-ancestor recovery', async () => {
    const repo = createRepository();
    await repo.initialize();
    const t0 = 10_000;
    const { group, member: admin } = await repo.createGroupWithAdminMember(
      { id: 'g_mem', name: 'Trip', currency: 'INR', createdAt: t0, updatedAt: t0 },
      { id: 'm_admin', groupId: 'g_mem', displayName: 'Alice', role: 'admin', status: 'active', accountUid: 'u_alice', createdAt: t0, updatedAt: t0 },
      actor,
    );
    const pending = await repo.createMember({
      id: 'm_bob', groupId: 'g_mem', displayName: 'Bob', role: 'member', status: 'pending', accountUid: null, createdAt: t0, updatedAt: t0,
    }, actor);
    await repo.requestGroupPublication(group.id, 'u_alice');

    const heads = new Map<string, Record<string, unknown>>();
    const receipts = new Map<string, Record<string, unknown>>();
    const publishOp = async (op: OutboxOperation) => {
      const writes: Array<() => void> = [];
      await publishGroupRelatedInTransaction(op, {
        readHead: async () => heads.get(op.entityId),
        readReceipt: async () => receipts.get(op.id),
        writeHead: (data, merge) => writes.push(() => heads.set(op.entityId, { ...(merge ? heads.get(op.entityId) : {}), ...data })),
        writeReceipt: data => writes.push(() => receipts.set(op.id, data)),
        addMemberToGroup: () => {},
        removeMemberFromGroup: () => {},
        writeOwnerIndex: () => {},
      }, (await repo.getGroup(group.id))?.publicationIntent);
      writes.forEach(w => w());
      await repo.acknowledgeOutboxOperation({
        operationId: op.id,
        acknowledgementId: `ack-${op.id}`,
        leaseOwner: op.leaseOwner!,
        leaseToken: op.leaseToken!,
      });
    };

    // Claim & publish root group, admin member, and pending member
    for (let round = 0; round < 3; round++) {
      const claimed = (await repo.claimOutboxOperations({ owner: 'w', publisherUid: 'u_alice', leaseMs: 1000, limit: 10 })).claimed;
      for (const op of claimed) await publishOp(op);
    }

    const publishedPending = heads.get('m_bob')!;
    assert.ok(publishedPending?.memberRevision);
    assert.ok(receipts.get(pending.causalHeadOperationIds[0])?.memberRevision);

    // Decode valid pending member doc
    const decodedPending = await decodeMemberDocument('g_mem', 'm_bob', publishedPending);
    assert.equal(decodedPending.requireVerifiedCausality, true);
    assert.equal(decodedPending.value.displayName, 'Bob');

    // Simulate slot claim in cloud without rewriting memberRevision (slotBinding sets status=active, uid/accountUid/invitationClaimUid)
    const claimedSlotDoc = {
      ...publishedPending,
      uid: 'u_bob',
      accountUid: 'u_bob',
      invitationClaimUid: 'u_bob',
      status: 'active',
    };
    const decodedClaimed = await decodeMemberDocument('g_mem', 'm_bob', claimedSlotDoc);
    assert.equal(decodedClaimed.verifiedInvitationBinding, true);
    assert.equal(decodedClaimed.requireVerifiedCausality, true);

    // Older invitation claims could add a registered phone to a pending slot
    // without updating its member revision proof. Recover only when the exact
    // pre-claim null-phone snapshot still matches the published digest.
    const claimedWithPhone = { ...claimedSlotDoc, phone: '9876543210' };
    const decodedWithPhone = await decodeMemberDocument('g_mem', 'm_bob', claimedWithPhone);
    assert.equal(decodedWithPhone.verifiedInvitationOriginalPhone, null);
    const recoveredRepo = createRepository();
    await recoveredRepo.initialize();
    await recoveredRepo.applyRemoteRecord({ ...decodedWithPhone, acceptVerifiedSharedHead: true });
    const recovered = (await recoveredRepo.listMembers('g_mem', { limit: 10 })).items.find(m => m.id === 'm_bob');
    assert.equal(recovered?.status, 'active');
    assert.equal(recovered?.accountUid, 'u_bob');
    assert.equal(recovered?.phone, '9876543210');
    await assert.rejects(
      decodeMemberDocument('g_mem', 'm_bob', { ...claimedWithPhone, displayName: 'Tampered Bob' }),
      /Invalid member snapshot digest/,
    );

    // Apply claimed remote record on creator repo (same causal head, preserves pending->active transition)
    await repo.applyRemoteRecord(decodedClaimed);
    const afterClaim = (await repo.listMembers('g_mem', { limit: 10 })).items.find(m => m.id === 'm_bob')!;
    assert.equal(afterClaim.accountUid, 'u_bob');
    assert.equal(afterClaim.status, 'active');

    // Reject tampered digest on member doc
    await assert.rejects(
      decodeMemberDocument('g_mem', 'm_bob', { ...publishedPending, displayName: 'Tampered Bob' }),
      /Invalid member snapshot digest/,
    );

    // Fresh device missing rev1 ancestor rejects until ancestorProof is supplied
    const repo2 = createRepository();
    await repo2.initialize();
    await repo2.createGroupWithAdminMember(
      { id: 'g_mem', name: 'Trip', currency: 'INR', createdAt: t0, updatedAt: t0 },
      { id: admin.id, groupId: admin.groupId, displayName: admin.displayName, role: admin.role, status: admin.status, accountUid: admin.accountUid, createdAt: t0, updatedAt: t0 },
      actor,
    );
    const updated = await repo.updateMember('g_mem', 'm_bob', { displayName: 'Bobby' }, actor);
    const updateClaim = (await repo.claimOutboxOperations({ owner: 'w', publisherUid: 'u_alice', leaseMs: 1000, limit: 10 })).claimed;
    for (const op of updateClaim) await publishOp(op);

    const rev2Doc = heads.get('m_bob')!;
    const decodedRev2 = await decodeMemberDocument('g_mem', 'm_bob', rev2Doc);
    await assert.rejects(
      repo2.applyRemoteRecord({ ...decodedRev2, acceptVerifiedSharedHead: true }),
      (err: unknown) => err instanceof ExpenseIngestionError && (err.kind === 'missing-ancestor' || err.kind === 'legacy-ancestry'),
    );

    await repo2.applyRemoteRecord({
      ...decodedRev2,
      acceptVerifiedSharedHead: true,
      ancestorProofs: [publishedPending.memberRevision as Parameters<typeof repo2.applyRemoteRecord>[0] extends { ancestorProofs?: Array<infer P> } ? P : never],
    });
    const repo2Bob = (await repo2.listMembers('g_mem', { limit: 10 })).items.find(m => m.id === 'm_bob')!;
    assert.equal(repo2Bob.revision, updated.revision);
    assert.equal(repo2Bob.displayName, 'Bobby');
    assert.equal(await hashMemberSnapshot(repo2Bob), repo2Bob.payloadHash);
  });

  it('3. Classifies all 7 DetailedSyncState states in getCloudOutboxDetails and resolves non-expense conflicts', async () => {
    const repo = createRepository();
    await repo.initialize();
    const t0 = 20_000;

    // Group 1: local_only -> saved_locally
    await repo.createGroupWithAdminMember(
      { id: 'g_local', name: 'Local Only', currency: 'INR', createdAt: t0, updatedAt: t0 },
      { id: 'm_l', groupId: 'g_local', displayName: 'Alice', role: 'admin', status: 'active', accountUid: 'u_alice', createdAt: t0, updatedAt: t0 },
      actor,
    );

    // Group 2: publication_pending -> pending_sync
    await repo.createGroupWithAdminMember(
      { id: 'g_pending', name: 'Pending Group', currency: 'INR', createdAt: t0, updatedAt: t0 },
      { id: 'm_p', groupId: 'g_pending', displayName: 'Alice', role: 'admin', status: 'active', accountUid: 'u_alice', createdAt: t0, updatedAt: t0 },
      actor,
    );
    await repo.requestGroupPublication('g_pending', 'u_alice');

    let details = await repo.getCloudOutboxDetails('u_alice');
    assert.equal(details.byGroup['g_local'].detailedState, 'saved_locally');
    assert.equal(details.byGroup['g_pending'].detailedState, 'pending_sync');

    // Lease g_pending op -> synchronizing
    const lease = await repo.claimOutboxOperations({ owner: 'w', publisherUid: 'u_alice', leaseMs: 10_000, limit: 10 });
    const gPendingOp = lease.claimed.find(o => o.groupId === 'g_pending')!;
    details = await repo.getCloudOutboxDetails('u_alice');
    assert.equal(details.byGroup['g_pending'].detailedState, 'synchronizing');

    // Record retryable failure -> temporarily_failed
    await repo.recordOutboxRetryableFailure({
      operationId: gPendingOp.id,
      leaseOwner: 'w',
      leaseToken: gPendingOp.leaseToken!,
      nextAttemptAt: t0 + 1,
      error: 'Network timeout',
    });
    details = await repo.getCloudOutboxDetails('u_alice');
    assert.equal(details.byGroup['g_pending'].detailedState, 'temporarily_failed');

    // Lease again (once retryable) -> permanently reject -> rejected
    const lease2 = await repo.claimOutboxOperations({ owner: 'w', publisherUid: 'u_alice', leaseMs: 10_000, limit: 10 });
    const gPendingOp2 = lease2.claimed.find(o => o.groupId === 'g_pending')!;
    await repo.recordOutboxPermanentRejection({
      operationId: gPendingOp2.id,
      leaseOwner: 'w',
      leaseToken: gPendingOp2.leaseToken!,
      code: 'permission-denied',
      message: 'Blocked by rules',
    });
    details = await repo.getCloudOutboxDetails('u_alice');
    assert.equal(details.byGroup['g_pending'].detailedState, 'rejected');

    // Group 3: published and fully acked -> synchronized -> then member conflict -> conflicted -> resolved
    const { member: m3 } = await repo.createGroupWithAdminMember(
      { id: 'g_sync', name: 'Synced', currency: 'INR', createdAt: t0, updatedAt: t0 },
      { id: 'm_s', groupId: 'g_sync', displayName: 'Alice', role: 'admin', status: 'active', accountUid: 'u_alice', createdAt: t0, updatedAt: t0 },
      actor,
    );
    await repo.requestGroupPublication('g_sync', 'u_alice');
    for (let i = 0; i < 2; i++) {
      const c = await repo.claimOutboxOperations({ owner: 'w', publisherUid: 'u_alice', leaseMs: 10_000, limit: 10 });
      for (const op of c.claimed.filter(o => o.groupId === 'g_sync')) {
        await repo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: `ack-${op.id}`, leaseOwner: 'w', leaseToken: op.leaseToken! });
      }
    }
    details = await repo.getCloudOutboxDetails('u_alice');
    assert.equal(details.byGroup['g_sync'].detailedState, 'synchronized');

    // Create a local edit to member, then simulate remote divergent member edit -> conflicted
    await repo.updateMember('g_sync', m3.id, { displayName: 'Alice Local' }, actor);
    await assert.rejects(repo.applyRemoteRecord({
      kind: 'member',
      operationId: 'remote-member-op',
      value: { ...m3, displayName: 'Alice Remote', revision: 2, causalHeadOperationIds: ['remote-member-op'], syncStatus: 'synced' },
    }), /conflict/i);

    details = await repo.getCloudOutboxDetails('u_alice');
    assert.equal(details.byGroup['g_sync'].detailedState, 'conflicted');

    const conflicts = (await repo.listConflicts('g_sync', { limit: 10 })).items.filter(c => !c.resolvedAt);
    assert.equal(conflicts.length, 1);
    const localMember = (await repo.listMembers('g_sync', { limit: 10 })).items.find(m => m.id === m3.id)!;
    const resolved = await repo.resolveConflict(conflicts[0].id, {
      choice: 'keep_local',
      expectedRevision: localMember.revision,
      actor,
    });
    assert.ok(resolved.resolvedAt);
    const resolvedConflicts = (await repo.listConflicts('g_sync', { limit: 10 })).items.filter(c => !c.resolvedAt);
    assert.equal(resolvedConflicts.length, 0);
  });

  it('4. Isolates local-only & unauthenticated groups from Firestore sync bridge and enables bridge upon publication transition', async () => {
    const repo = createRepository();
    await repo.initialize();
    const t0 = 30_000;

    // Unauthenticated / local user must never attach cloud bridge
    assert.deepEqual(canGroupAttachCloudSyncBridge({ uid: null }), { allowed: false, reason: 'unauthenticated' });
    assert.deepEqual(canGroupAttachCloudSyncBridge({ uid: 'user_me' }), { allowed: false, reason: 'unauthenticated' });

    // Local-only group created in IDB stays blocked from Firestore listeners
    const { group } = await repo.createGroupWithAdminMember(
      { id: 'g_local_only', name: 'Local Trip', currency: 'INR', createdAt: t0, updatedAt: t0 },
      { id: 'm_1', groupId: 'g_local_only', displayName: 'Alice', role: 'admin', status: 'active', accountUid: 'u_alice', createdAt: t0, updatedAt: t0 },
      actor,
    );
    assert.equal(group.publicationState, 'local_only');
    assert.equal(isLocalOnlyGroupRecord(group), true);
    assert.deepEqual(
      canGroupAttachCloudSyncBridge({ uid: 'u_alice', group }),
      { allowed: false, reason: 'local_only' },
    );

    // Tombstoned or terminal groups are also isolated
    assert.deepEqual(
      canGroupAttachCloudSyncBridge({ uid: 'u_alice', group: { ...group, publicationState: 'published' }, tombstoned: true }),
      { allowed: false, reason: 'tombstoned' },
    );
    assert.deepEqual(
      canGroupAttachCloudSyncBridge({ uid: 'u_alice', group: { ...group, publicationState: 'published', isTerminal: true } }),
      { allowed: false, reason: 'terminal' },
    );

    // Calling startGroupSyncBridge while unauthenticated returns a safe no-op without throwing
    const stopNoop = startGroupSyncBridge('g_local_only');
    assert.equal(typeof stopNoop, 'function');
    stopNoop();

    // Sharing / publishing transitions local_only -> publication_pending and unlocks cloud listener attachment
    const pendingGroup = await repo.requestGroupPublication('g_local_only', 'u_alice', {
      inviteToken: 'tok_abcdefghijklmnopqr',
      accessCode: 'K7M9P2QR',
    });
    assert.equal(pendingGroup.publicationState, 'publication_pending');
    assert.equal(isLocalOnlyGroupRecord(pendingGroup), false);
    assert.equal(groupToUi(pendingGroup, 1).publicationState, 'publication_pending');
    assert.deepEqual(canGroupAttachCloudSyncBridge({ uid: 'u_alice', group: pendingGroup }), { allowed: true });
  });

  it('5. Surfaces authoritative IndexedDB payment attribution on SharedExpense without legacy groupExpenses state', async () => {
    const repo = createRepository();
    await repo.initialize();
    const t0 = 40_000;

    await repo.createGroupWithAdminMember(
      { id: 'g_meta', name: 'Home', currency: 'INR', createdAt: t0, updatedAt: t0 },
      { id: 'm_1', groupId: 'g_meta', displayName: 'Alice', role: 'admin', status: 'active', accountUid: 'u_alice', createdAt: t0, updatedAt: t0 },
      actor,
    );
    await repo.createExpense(
      {
        expense: {
          id: 'exp_meta_1',
          groupId: 'g_meta',
          title: 'Broadband',
          amountPaise: 99_900,
          currency: 'INR',
          splitMode: 'equal',
          date: '2026-11-27',
          createdAt: t0,
          updatedAt: t0,
        },
        payers: [{ memberId: 'm_1', displayName: 'Alice', amountPaise: 99_900 }],
        splits: [{ memberId: 'm_1', displayName: 'Alice', amountPaise: 99_900 }],
      },
      { ...actor, groupPaymentIntent: { accountId: 'acc_hdfc_1', includeMyShareInPersonal: false } },
    );

    const ui = await readGroupExpenseUi(repo, 'g_meta', { accountKey: 'account:u_alice' });
    assert.equal(ui.expenses.length, 1);
    assert.equal(ui.expenses[0].accountId, 'acc_hdfc_1');
    assert.equal(ui.expenses[0].includeMyShareInPersonal, false);
  });
});

