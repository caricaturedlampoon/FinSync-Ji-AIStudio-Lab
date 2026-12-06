import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { IndexedDbGroupExpenseRepository } from './indexedDbRepository';
import {
  abortGroupDeletionOperations,
  DeletionCrashSimulationError,
  executeDurableGroupDeletion,
  executeSequencedGroupClosure,
  getGroupDeletionEpoch,
  registerGroupAbortController,
  resumePendingDeletionJournals,
} from './groupDeletion';
import type { ActorContext } from './domain';

const openRepositories: IndexedDbGroupExpenseRepository[] = [];
const testDatabaseNames: string[] = [];

afterEach(async () => {
  for (const repository of openRepositories.splice(0)) repository.close();
  await Promise.all(
    testDatabaseNames.splice(0).map(
      (name) =>
        new Promise<void>((resolve) => {
          const request = indexedDB.deleteDatabase(name);
          request.onsuccess = () => resolve();
          request.onerror = () => resolve();
          request.onblocked = () => resolve();
        }),
    ),
  );
});

function createRepository(options: ConstructorParameters<typeof IndexedDbGroupExpenseRepository>[0] = {}) {
  const name = options?.databaseName ?? `test-finsync-deletion-engine-${crypto.randomUUID()}`;
  testDatabaseNames.push(name);
  const repository = new IndexedDbGroupExpenseRepository({ ...options, databaseName: name });
  openRepositories.push(repository);
  return repository;
}

const aliceActor: ActorContext = {
  localIdentityId: 'u_alice',
  deviceId: 'device_alice',
  authenticatedUploaderUid: 'u_alice',
};

const bobActor: ActorContext = {
  localIdentityId: 'u_bob',
  deviceId: 'device_bob',
  authenticatedUploaderUid: 'u_bob',
};

describe('Durable Group Deletion Engine, Eligibility & Account-Scoped Tombstones', () => {
  it('allows multi-member leave when actor balance is zero even if others remain non-zero, while blocking local_only unregistered debt', async () => {
    const repo = createRepository();
    const groupId = 'g_elig';
    await repo.createGroupWithAdminMember(
      { id: groupId, name: 'Weekend Trip', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_alice', groupId, accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.createMember(
      { id: 'm_pending_guest', groupId, displayName: 'Pending Guest', role: 'member', status: 'pending', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.createExpense(
      {
        expense: { id: 'e_taxi', groupId, title: 'Taxi', amountPaise: 200, currency: 'INR', splitMode: 'equal', date: '2026-02-01', createdAt: 1000, updatedAt: 1000 },
        payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 200 }],
        splits: [
          { memberId: 'm_alice', displayName: 'Alice', amountPaise: 100 },
          { memberId: 'm_pending_guest', displayName: 'Pending Guest', amountPaise: 100 },
        ],
      },
      aliceActor,
    );

    // Local-only group with only one active authenticated member closes as terminal_close (discards local-only pending guest debt)
    const localCloseEligible = await repo.evaluateGroupDeletionEligibility(groupId, 'account:u_alice', 'u_alice');
    assert.equal(localCloseEligible.eligible, true);
    assert.equal(localCloseEligible.actionType, 'terminal_close');
    assert.equal(localCloseEligible.willCloseGroupPermanently, true);
    assert.equal(localCloseEligible.discardedBalancesCount, 2);

    // Adding a second active authenticated member switches deletion to 'leave' path -> actor's own non-zero balance blocks departure
    await repo.createMember(
      { id: 'm_bob', groupId, accountUid: 'u_bob', displayName: 'Bob', role: 'member', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    const aliceBlockedLeave = await repo.evaluateGroupDeletionEligibility(groupId, 'account:u_alice', 'u_alice');
    assert.equal(aliceBlockedLeave.eligible, false);
    assert.equal(aliceBlockedLeave.actionType, 'leave');
    assert.ok(aliceBlockedLeave.nonZeroMembers.some((m) => m.memberId === 'm_alice'));

    // Bob has ₹0 balance -> Bob CAN leave even though Alice and Pending Guest still owe/are owed money!
    const bobEligibleLeave = await repo.evaluateGroupDeletionEligibility(groupId, 'account:u_bob', 'u_bob');
    assert.equal(bobEligibleLeave.eligible, true);
    assert.equal(bobEligibleLeave.actionType, 'leave');
    assert.equal(bobEligibleLeave.willCloseGroupPermanently, false);

    // Settle pending guest balance with Alice so Alice also reaches ₹0, then request publication -> outbox blocks until synced
    await repo.createSettlement(
      {
        id: 's_pending',
        groupId,
        payerMemberId: 'm_pending_guest',
        receiverMemberId: 'm_alice',
        amountPaise: 100,
        currency: 'INR',
        status: 'confirmed',
        date: '2026-02-02',
        createdAt: 1500,
        updatedAt: 1500,
      },
      aliceActor,
    );
    const settledLeave = await repo.evaluateGroupDeletionEligibility(groupId, 'account:u_alice', 'u_alice');
    assert.equal(settledLeave.eligible, true);
    assert.equal(settledLeave.publicationState, 'local_only');

    await repo.requestGroupPublication(groupId, 'u_alice');
    const outboxBlocked = await repo.evaluateGroupDeletionEligibility(groupId, 'account:u_alice', 'u_alice');
    assert.equal(outboxBlocked.eligible, false);
    assert.ok(outboxBlocked.pendingCloudOutboxCount > 0);
  });

  it('allows any active member (including creator) to leave, blocks departed members from removal/allocations, preserves historical ₹0 slot, and supports re-invite', async () => {
    const repo = createRepository();
    const groupId = 'g_lifecycle';
    await repo.createGroupWithAdminMember(
      { id: groupId, name: 'Trip Split', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_alice', groupId, accountUid: 'u_alice', email: 'alice@example.com', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.createMember(
      { id: 'm_bob', groupId, accountUid: 'u_bob', email: 'bob@example.com', displayName: 'Bob', role: 'member', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.createMember(
      { id: 'm_carol', groupId, accountUid: 'u_carol', email: 'carol@example.com', displayName: 'Carol', role: 'member', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );

    // Expense 1: Alice paid ₹200 split between Alice & Bob, then Bob settles ₹100 so Alice & Bob are ₹0
    await repo.createExpense(
      {
        expense: { id: 'e_hist', groupId, title: 'Snacks', amountPaise: 200, currency: 'INR', splitMode: 'equal', date: '2026-02-01', createdAt: 1100, updatedAt: 1100 },
        payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 200 }],
        splits: [
          { memberId: 'm_alice', displayName: 'Alice', amountPaise: 100 },
          { memberId: 'm_bob', displayName: 'Bob', amountPaise: 100 },
        ],
      },
      aliceActor,
    );
    await repo.createSettlement(
      {
        id: 's_hist',
        groupId,
        payerMemberId: 'm_bob',
        receiverMemberId: 'm_alice',
        amountPaise: 100,
        currency: 'INR',
        status: 'confirmed',
        date: '2026-02-02',
        createdAt: 1200,
        updatedAt: 1200,
      },
      bobActor,
    );

    // Creator Alice permanently leaves while Bob & Carol remain active
    const leftAlice = await repo.leaveGroup(groupId, 'm_alice', aliceActor);
    assert.equal(leftAlice.status, 'left');
    assert.ok(leftAlice.leftAt);

    // Any remaining active member (Bob, non-owner) can remove zero-balance Carol
    const removedCarol = await repo.removeMember(groupId, 'm_carol', bobActor);
    assert.equal(removedCarol.status, 'removed');

    // A departed member (Alice) cannot remove another member
    await repo.reinviteMember(groupId, 'm_carol', { email: 'carol@example.com', invitedBy: 'u_bob' }, bobActor);
    await repo.updateMember(groupId, 'm_carol', { status: 'active', accountUid: 'u_carol' }, bobActor);
    await assert.rejects(
      repo.removeMember(groupId, 'm_carol', aliceActor),
      /Only an active group member/i,
    );

    // New expenses and settlements CANNOT allocate to departed member Alice
    await assert.rejects(
      repo.createExpense(
        {
          expense: { id: 'e_bad_split', groupId, title: 'Bad Split', amountPaise: 100, currency: 'INR', splitMode: 'equal', date: '2026-02-03', createdAt: 1300, updatedAt: 1300 },
          payers: [{ memberId: 'm_bob', displayName: 'Bob', amountPaise: 100 }],
          splits: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 100 }],
        },
        bobActor,
      ),
      /active or pending group member|departed or removed members/i,
    );
    await assert.rejects(
      repo.createSettlement(
        {
          id: 's_bad_left',
          groupId,
          payerMemberId: 'm_bob',
          receiverMemberId: 'm_alice',
          amountPaise: 50,
          currency: 'INR',
          status: 'confirmed',
          date: '2026-02-03',
          createdAt: 1300,
          updatedAt: 1300,
        },
        bobActor,
      ),
      /active or pending group member|removed or departed member/i,
    );

    // Historical slot & records for Alice remain intact with ₹0 balance
    const preservedMembers = (await repo.listMembers(groupId, { limit: 50 })).items;
    const preservedAlice = preservedMembers.find((m) => m.id === 'm_alice');
    assert.equal(preservedAlice?.id, 'm_alice');
    assert.equal(preservedAlice?.status, 'left');
    const postLeaveElig = await repo.evaluateGroupDeletionEligibility(groupId, 'account:u_bob', 'u_bob');
    assert.equal(postLeaveElig.nonZeroMembers.some((m) => m.memberId === 'm_alice'), false);

    // Re-inviting departed creator Alice preserves m_alice slot and resets role to 'member'
    const reinvitedAlice = await repo.reinviteMember(groupId, 'm_alice', { email: 'alice@example.com', invitedBy: 'u_bob' }, bobActor);
    assert.equal(reinvitedAlice.id, 'm_alice');
    assert.equal(reinvitedAlice.status, 'pending');
    assert.equal(reinvitedAlice.role, 'member');
    assert.equal(reinvitedAlice.accountUid, null);
  });

  it('allows last active member to close group permanently discarding outstanding balances without fictitious settlements', async () => {
    const repo = createRepository();
    const groupId = 'g_last_close';
    await repo.createGroupWithAdminMember(
      { id: groupId, name: 'Last Close', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_alice', groupId, accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.createMember(
      { id: 'm_pending', groupId, displayName: 'Unregistered Friend', role: 'member', status: 'pending', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.createExpense(
      {
        expense: { id: 'e_unsettled', groupId, title: 'Dinner', amountPaise: 500, currency: 'INR', splitMode: 'equal', date: '2026-02-01', createdAt: 1100, updatedAt: 1100 },
        payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 500 }],
        splits: [
          { memberId: 'm_alice', displayName: 'Alice', amountPaise: 250 },
          { memberId: 'm_pending', displayName: 'Unregistered Friend', amountPaise: 250 },
        ],
      },
      aliceActor,
    );

    const eligibility = await repo.evaluateGroupDeletionEligibility(groupId, 'account:u_alice', 'u_alice');
    assert.equal(eligibility.eligible, true);
    assert.equal(eligibility.actionType, 'terminal_close');
    assert.equal(eligibility.willCloseGroupPermanently, true);
    assert.equal(eligibility.discardedBalancesCount, 2);

    const settlementsBefore = await repo.listSettlements(groupId, { limit: 50 });
    assert.equal(settlementsBefore.items.length, 0);

    const result = await executeDurableGroupDeletion({
      repo,
      groupId,
      mode: 'keep_ledger',
      accountKey: 'account:u_alice',
      actorUid: 'u_alice',
      accountUid: 'u_alice',
      applyPersonalLedgerDeletion: async () => {},
    });
    assert.equal(result.actionType, 'terminal_close');
    assert.equal(await repo.getGroup(groupId), undefined);
    // Zero fictitious settlements were created
    assert.equal((await repo.listSettlements(groupId, { limit: 50 })).items.length, 0);
  });

  it('treats offline removed member local deletion as local_remove without blocking on balances or queueing cloud closure', async () => {
    const repo = createRepository();
    repo.setActiveAccountKey('account:u_bob');
    const groupId = 'g_offline_removed';
    await repo.createGroupWithAdminMember(
      { id: groupId, name: 'Offline Removed', currency: 'INR', publicationState: 'published', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_alice', groupId, accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.createMember(
      { id: 'm_bob', groupId, accountUid: 'u_bob', displayName: 'Bob', role: 'member', status: 'removed', deletedAt: 1100, removedAt: 1100, createdAt: 1000, updatedAt: 1100 },
      aliceActor,
    );
    await repo.requestGroupPublication(groupId, 'u_alice');
    const claim = await repo.claimOutboxOperations({ owner: 'w', leaseMs: 10_000, limit: 20 });
    for (const op of claim.claimed) {
      await repo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: `ack_${op.id}`, leaseOwner: 'w', leaseToken: op.leaseToken! });
    }

    const eligibility = await repo.evaluateGroupDeletionEligibility(groupId, 'account:u_bob', 'u_bob');
    assert.equal(eligibility.eligible, true);
    assert.equal(eligibility.actionType, 'local_remove');

    await executeDurableGroupDeletion({
      repo,
      groupId,
      mode: 'keep_ledger',
      accountKey: 'account:u_bob',
      actorUid: 'u_bob',
      accountUid: 'u_bob',
      unresolvedOperationDiscardConsent: true,
      unresolvedOperationDiscardReason: 'Confirmed departed-member local removal.',
      applyPersonalLedgerDeletion: async () => {},
    });

    assert.equal(await repo.getGroup(groupId), undefined);
    assert.equal(await repo.isGroupTombstoned(groupId, 'account:u_bob'), true);
    assert.equal((await repo.listCloudDeleteQueue('u_bob')).length, 0);
  });

  it('recovers a verified missing-cloud group locally without cloud publication or ordinary closure', async () => {
    const repo = createRepository();
    const groupId = 'g_missing_cloud_recovery';
    await repo.createGroupWithAdminMember(
      { id: groupId, name: 'Missing Cloud', currency: 'INR', publicationState: 'published', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_alice', groupId, accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.requestGroupPublication(groupId, 'u_alice');

    const eligibility = await repo.evaluateGroupDeletionEligibility(
      groupId,
      'account:u_alice',
      'u_alice',
      { verifiedCloudAbsence: true, cloudRecoveryStatus: 'not_found' },
    );
    assert.equal(eligibility.eligible, true);
    assert.equal(eligibility.actionType, 'local_remove');
    assert.equal(eligibility.localRemovalReason, 'missing_cloud');
    assert.equal(eligibility.cloudRecoveryStatus, 'not_found');

    assert.ok(eligibility.unresolvedOperations?.length);
    await assert.rejects(
      executeSequencedGroupClosure({
        repo,
        groupId,
        mode: 'keep_ledger',
        accountKey: 'account:u_alice',
        actorUid: 'u_alice',
        accountUid: 'u_alice',
        actor: aliceActor,
        cloudDeletionEnabled: true,
        cloudAbsenceStatus: 'not_found',
        applyPersonalLedgerDeletion: async () => { throw new Error('ledger callback must not run before discard consent'); },
      }),
      /explicit discard confirmation/i,
    );
    const pendingAfterCancel = await repo.claimOutboxOperations({ owner: 'audit-cancel', leaseMs: 1000, limit: 100 });
    assert.ok(pendingAfterCancel.claimed.length);

    const journal = await executeSequencedGroupClosure({
      repo,
      groupId,
      mode: 'keep_ledger',
      accountKey: 'account:u_alice',
      actorUid: 'u_alice',
      accountUid: 'u_alice',
      actor: aliceActor,
      cloudDeletionEnabled: true,
      cloudAbsenceStatus: 'not_found',
      unresolvedOperationDiscardConsent: true,
      unresolvedOperationDiscardReason: 'Owner confirmed missing-cloud local recovery.',
      applyPersonalLedgerDeletion: async () => {},
    });

    assert.equal(journal.status, 'completed');
    assert.equal(journal.cloudRecoveryStatus, 'not_found');
    assert.ok(journal.unresolvedOperationIds?.length);
    assert.equal(journal.unresolvedOperationDisposition, 'discarded_non_publishable');
    assert.equal(journal.unresolvedOperationDiscardConsent, true);
    assert.equal(journal.unresolvedOperationDiscardReason, 'Owner confirmed missing-cloud local recovery.');
    assert.equal(await repo.getGroup(groupId), undefined);
    assert.equal(await repo.isGroupTombstoned(groupId, 'account:u_alice'), true);
    const tombstone = await repo.getGroupTombstone(groupId, 'account:u_alice');
    assert.deepEqual(tombstone?.unresolvedOperationIds, journal.unresolvedOperationIds);
    assert.deepEqual(tombstone?.unresolvedOperationOriginalStatuses, journal.unresolvedOperationOriginalStatuses);
    assert.equal(tombstone?.unresolvedOperationDisposition, 'discarded_non_publishable');
    assert.equal(tombstone?.unresolvedOperationDiscardConsent, true);
    assert.deepEqual((await repo.listCloudDeleteQueue('u_alice')), []);
    assert.equal((await repo.listCloudDeleteQueue('u_alice')).length, 0);
  });

  it('allows any non-owner financial member to delete an eligible group offline and recovers across simulated crashes', async () => {
    const repo = createRepository();
    const groupId = 'g_crash_resume';
    await repo.createGroupWithAdminMember(
      { id: groupId, name: 'Roommates', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_alice', groupId, accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.createMember(
      { id: 'm_bob', groupId, accountUid: 'u_bob', displayName: 'Bob', role: 'member', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );

    let ledgerApplyCalls = 0;
    let bridgeStopped = false;

    // Bob (non-owner) initiates Mode B deletion and crashes right after PERSONAL_LEDGER_APPLIED
    await assert.rejects(
      executeDurableGroupDeletion({
        repo,
        groupId,
        mode: 'remove_ledger',
        accountKey: 'account:u_bob',
        actorUid: 'u_bob',
        accountUid: 'u_bob',
        expectedFingerprint: 'fp_1',
        computeFingerprint: () => 'fp_1',
        stopSyncBridge: () => {
          bridgeStopped = true;
        },
        applyPersonalLedgerDeletion: async () => {
          ledgerApplyCalls++;
        },
        verifyPersonalLedgerBalances: async () => ({ ok: true }),
        simulateCrashAfterStage: 'PERSONAL_LEDGER_APPLIED',
      }),
      DeletionCrashSimulationError,
    );

    assert.equal(bridgeStopped, true);
    assert.equal(ledgerApplyCalls, 1);

    const midJournal = await repo.getDeletionJournal(groupId, 'account:u_bob');
    assert.equal(midJournal?.status, 'in_progress');
    assert.equal(midJournal?.stage, 'PERSONAL_LEDGER_APPLIED');

    // Resume on reboot without calling applyPersonalLedgerDeletion a second time
    const resumed = await resumePendingDeletionJournals({
      repo,
      accountKey: 'account:u_bob',
      actorUid: 'u_bob',
      accountUid: 'u_bob',
      applyPersonalLedgerDeletion: async () => {
        ledgerApplyCalls++;
      },
      verifyPersonalLedgerBalances: async () => ({ ok: true }),
    });

    assert.equal(resumed.length, 1);
    assert.equal(resumed[0].status, 'completed');
    assert.equal(resumed[0].stage, 'COMPLETED');
    assert.equal(ledgerApplyCalls, 1);
    assert.equal(await repo.getGroup(groupId), undefined);
    assert.equal(await repo.isGroupTombstoned(groupId, 'account:u_bob'), true);
    // Account-scoped tombstone isolation: Alice is NOT tombstoned by Bob's local deletion
    assert.equal(await repo.isGroupTombstoned(groupId, 'account:u_alice'), false);
  });

  it('aborts Mode B deletion safely if stale fingerprint does not match', async () => {
    const repo = createRepository();
    const groupId = 'g_stale_fp';
    await repo.createGroupWithAdminMember(
      { id: groupId, name: 'Coffee Club', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_alice', groupId, accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );

    let ledgerCalled = false;
    await assert.rejects(
      executeDurableGroupDeletion({
        repo,
        groupId,
        mode: 'remove_ledger',
        accountKey: 'account:u_alice',
        actorUid: 'u_alice',
        expectedFingerprint: 'old_fp',
        computeFingerprint: () => 'fresh_fp',
        applyPersonalLedgerDeletion: async () => {
          ledgerCalled = true;
        },
        verifyPersonalLedgerBalances: async () => ({ ok: true }),
      }),
      /Balances or transactions changed/,
    );
    assert.equal(ledgerCalled, false);
    assert.ok(await repo.getGroup(groupId));
  });

  it('blocks remote resurrection after permanent deletion regardless of updatedAt until explicit rejoin', async () => {
    const repo = createRepository();
    const groupId = 'g_tombstone_barrier';
    repo.setActiveAccountKey('account:u_alice');

    await repo.createGroupWithAdminMember(
      { id: groupId, name: 'Remote Group', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_alice', groupId, accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );

    await executeDurableGroupDeletion({
      repo,
      groupId,
      mode: 'keep_ledger',
      accountKey: 'account:u_alice',
      actorUid: 'u_alice',
      accountUid: 'u_alice',
      applyPersonalLedgerDeletion: async () => {},
    });

    assert.equal(await repo.isGroupTombstoned(groupId, 'account:u_alice'), true);

    // Attempt stale/newer remote update -> must NOT resurrect group in IDB
    await repo.applyRemoteRecord({
      kind: 'group',
      value: {
        id: groupId,
        name: 'Remote Group',
        currency: 'INR',
        createdAt: 1000,
        updatedAt: 9999999999,
        revision: 99,
        localRevision: 99,
        syncStatus: 'synced',
        causalHeadOperationIds: ['op_future'],
        provenance: { kind: 'remote', localIdentityId: 'cloud', deviceId: 'server' },
      },
      operationId: 'op_future',
      parentOperationIds: [],
    });

    assert.equal(await repo.getGroup(groupId), undefined);

    // Explicit rejoin clears the tombstone for this account
    await repo.clearTombstoneForExplicitRejoin(groupId, 'account:u_alice');
    assert.equal(await repo.isGroupTombstoned(groupId, 'account:u_alice'), false);
  });

  it('bumps per-group deletion epoch and fires abort signals for inflight sync shutdown', () => {
    const beforeEpoch = getGroupDeletionEpoch('g_abort');
    const controller = new AbortController();
    const unregister = registerGroupAbortController('g_abort', controller);
    assert.equal(controller.signal.aborted, false);
    const nextEpoch = abortGroupDeletionOperations('g_abort');
    assert.equal(nextEpoch, beforeEpoch + 1);
    assert.equal(controller.signal.aborted, true);
    unregister();
  });

  it('upgrades an existing v6 IDB database to v7 non-destructively preserving all existing records', async () => {
    const dbName = `test-finsync-v6-upgrade-${crypto.randomUUID()}`;
    testDatabaseNames.push(dbName);

    // Seed a schema v6 IndexedDB database with legacy data before opening v7 repository
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open(dbName, 6);
      req.onupgradeneeded = () => {
        const db = req.result;
        const groups = db.createObjectStore('groups', { keyPath: 'id' });
        groups.createIndex('by_updatedAt', 'updatedAt');
        db.createObjectStore('members', { keyPath: 'id' }).createIndex('by_group', 'groupId');
        db.createObjectStore('expenses', { keyPath: 'id' }).createIndex('by_group', 'groupId');
        db.createObjectStore('expense_payers', { keyPath: 'id' }).createIndex('by_expense', 'expenseId');
        db.createObjectStore('expense_splits', { keyPath: 'id' }).createIndex('by_expense', 'expenseId');
        db.createObjectStore('settlements', { keyPath: 'id' }).createIndex('by_group', 'groupId');
        db.createObjectStore('activity', { keyPath: 'id' }).createIndex('by_group', 'groupId');
        db.createObjectStore('outbox', { keyPath: 'id' }).createIndex('by_group', 'groupId');
        db.createObjectStore('conflicts', { keyPath: 'id' }).createIndex('by_group', 'groupId');
        db.createObjectStore('personal_finance_links', { keyPath: 'id' }).createIndex('by_group', 'groupId');
        db.createObjectStore('migration_metadata', { keyPath: 'key' });
        db.createObjectStore('legacy_quarantine', { keyPath: 'id' }).createIndex('by_importAttemptId', 'importAttemptId');
        db.createObjectStore('remote_operation_history', { keyPath: 'recordKey' }).createIndex('by_group', 'groupId');
        db.createObjectStore('sync_checkpoints', { keyPath: 'groupId' });
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('groups', 'readwrite');
        tx.objectStore('groups').put({
          id: 'g_legacy_v6',
          name: 'Legacy Preserved Group',
          currency: 'INR',
          createdAt: 1000,
          updatedAt: 2000,
          revision: 1,
          localRevision: 1,
          syncStatus: 'synced',
          causalHeadOperationIds: ['op_1'],
          provenance: { kind: 'local', localIdentityId: 'u_bob', deviceId: 'dev_1' },
        });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });

    const repo = createRepository({ databaseName: dbName });
    await repo.initialize();
    const preserved = await repo.getGroup('g_legacy_v6');
    assert.ok(preserved);
    assert.equal(preserved?.name, 'Legacy Preserved Group');

    // New v7 stores are usable immediately
    await repo.putDeletionJournal({
      accountKey: 'account:u_bob',
      groupId: 'g_legacy_v6',
      groupName: 'Legacy Preserved Group',
      mode: 'keep_ledger',
      stage: 'INTENT_RECORDED',
      status: 'in_progress',
      actorUid: bobActor.localIdentityId,
      startedAt: 3000,
      updatedAt: 3000,
      knownExpenseIds: [],
      knownSettlementIds: [],
    });
    const journal = await repo.getDeletionJournal('g_legacy_v6', 'account:u_bob');
    assert.equal(journal?.stage, 'INTENT_RECORDED');
  });

  it('enforces departed-member financial invariant on soft-delete (blocks zero-net departed allocation delete, allows non-participating delete)', async () => {
    const repo = createRepository();
    const groupId = 'g_departed_soft_del';
    await repo.createGroupWithAdminMember(
      { id: groupId, name: 'Departed Guard', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_alice', groupId, accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.createMember(
      { id: 'm_bob', groupId, accountUid: 'u_bob', displayName: 'Bob', role: 'member', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );

    // Expense 1: Bob paid ₹500 and split ₹500 (exact ₹0 net contribution for Bob, yet non-zero historical participation)
    await repo.createExpense(
      {
        expense: { id: 'e_bob_zero_net', groupId, title: 'Bob Self Lunch', amountPaise: 50_000, currency: 'INR', splitMode: 'exact', date: '2026-02-01', createdAt: 1100, updatedAt: 1100 },
        payers: [{ memberId: 'm_bob', displayName: 'Bob', amountPaise: 50_000 }],
        splits: [{ memberId: 'm_bob', displayName: 'Bob', amountPaise: 50_000 }],
      },
      bobActor,
    );
    // Expense 2: Alice paid ₹200 and split ₹200 (Bob did not participate at all)
    await repo.createExpense(
      {
        expense: { id: 'e_alice_only', groupId, title: 'Alice Coffee', amountPaise: 20_000, currency: 'INR', splitMode: 'equal', date: '2026-02-01', createdAt: 1200, updatedAt: 1200 },
        payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 20_000 }],
        splits: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 20_000 }],
      },
      aliceActor,
    );

    // Bob leaves at ₹0 balance
    await repo.leaveGroup(groupId, 'm_bob', bobActor);

    // Soft-deleting e_bob_zero_net MUST be rejected even though net delta on Bob is 0
    await assert.rejects(
      repo.deleteExpense('e_bob_zero_net', aliceActor),
      /departed member/i,
    );

    // Soft-deleting e_alice_only (Bob had ₹0 paid & ₹0 split) succeeds cleanly
    const deletedAliceOnly = await repo.deleteExpense('e_alice_only', aliceActor);
    assert.ok(deletedAliceOnly.deletedAt);
  });

  it('sequences non-last published member closure: blocks without cloud sync, keeps eligibility as leave on unconfirmed leave, and purges only after confirmed leave sync', async () => {
    const repo = createRepository();
    repo.setActiveAccountKey('account:u_bob');
    const groupId = 'g_seq_close';
    await repo.createGroupWithAdminMember(
      { id: groupId, name: 'Shared Trip', currency: 'INR', publicationState: 'published', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_alice', groupId, accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.createMember(
      { id: 'm_bob', groupId, accountUid: 'u_bob', displayName: 'Bob', role: 'member', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.requestGroupPublication(groupId, 'u_alice');
    while (true) {
      const claim = await repo.claimOutboxOperations({ owner: 'w', leaseMs: 10_000, limit: 20 });
      if (!claim.claimed.length) break;
      for (const op of claim.claimed) {
        await repo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: `ack_${op.id}`, leaseOwner: 'w', leaseToken: op.leaseToken! });
      }
    }

    let purgeCalled = false;
    // 1. Disabled cloud deletion flag blocks without deleting local group
    await assert.rejects(
      executeSequencedGroupClosure({
        repo,
        groupId,
        mode: 'keep_ledger',
        accountKey: 'account:u_bob',
        actorUid: 'u_bob',
        accountUid: 'u_bob',
        actor: bobActor,
        cloudDeletionEnabled: false,
        applyPersonalLedgerDeletion: async () => {
          purgeCalled = true;
        },
      }),
      /disabled|cloud departure/i,
    );
    assert.equal(purgeCalled, false);
    assert.ok(await repo.getGroup(groupId));

    // 2. Enabled flag, but leave sync fails to acknowledge -> group/data retained & eligibility stays 'leave' (never downgraded to 'local_remove')
    await assert.rejects(
      executeSequencedGroupClosure({
        repo,
        groupId,
        mode: 'keep_ledger',
        accountKey: 'account:u_bob',
        actorUid: 'u_bob',
        accountUid: 'u_bob',
        actor: bobActor,
        cloudDeletionEnabled: true,
        syncGroupOutbox: async () => {
          // Simulate offline failure: leave op stays unacknowledged in outbox
        },
        applyPersonalLedgerDeletion: async () => {
          purgeCalled = true;
        },
      }),
      /could not be confirmed/i,
    );
    assert.equal(purgeCalled, false);
    assert.ok(await repo.getGroup(groupId));
    const midElig = await repo.evaluateGroupDeletionEligibility(groupId, 'account:u_bob', 'u_bob');
    assert.equal(midElig.actionType, 'leave');

    // 3. Retry succeeds once leave sync confirms -> purges locally without queueing duplicate 'leave' cloudDeleteQueue item
    const journal = await executeSequencedGroupClosure({
      repo,
      groupId,
      mode: 'keep_ledger',
      accountKey: 'account:u_bob',
      actorUid: 'u_bob',
      accountUid: 'u_bob',
      actor: bobActor,
      cloudDeletionEnabled: true,
      syncGroupOutbox: async () => {
        while (true) {
          const claim = await repo.claimOutboxOperations({ owner: 'w2', leaseMs: 10_000, limit: 20 });
          if (!claim.claimed.length) break;
          for (const op of claim.claimed) {
            await repo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: `ack_${op.id}`, leaseOwner: 'w2', leaseToken: op.leaseToken! });
          }
        }
      },
      applyPersonalLedgerDeletion: async () => {
        purgeCalled = true;
      },
    });
    assert.equal(purgeCalled, true);
    assert.equal(journal.status, 'completed');
    assert.equal(await repo.getGroup(groupId), undefined);
    assert.equal(await repo.isGroupTombstoned(groupId, 'account:u_bob'), true);
    assert.equal((await repo.listCloudDeleteQueue('u_bob')).length, 0);
  });

  it('resolves user_me actorMemberId when removing a zero-balance member', async () => {
    const repo = createRepository();
    const groupId = 'g_remove_user_me';
    await repo.createGroupWithAdminMember(
      { id: groupId, name: 'Local Actor Remove', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { id: 'user_me', groupId, accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.createMember(
      { id: 'm_guest', groupId, displayName: 'Guest', role: 'member', status: 'pending', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    const removed = await repo.removeMember(groupId, 'm_guest', aliceActor);
    assert.equal(removed.status, 'removed');
  });

  it('rejects outsider and pending actors in removeMember while preserving local-only user_me removal', async () => {
    const repo = createRepository();
    const groupId = 'g_remove_actor_hardened';
    const localMeActor: ActorContext = { localIdentityId: 'user_me', deviceId: 'dev_local' };
    await repo.createGroupWithAdminMember(
      { id: groupId, name: 'Local Hardened', currency: 'INR', publicationState: 'local_only', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_user_me', groupId, accountUid: null, displayName: 'Me', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      localMeActor,
    );
    await repo.createMember(
      { id: 'm_pending_actor', groupId, accountUid: 'u_pending', displayName: 'Pending User', role: 'member', status: 'pending', createdAt: 1000, updatedAt: 1000 },
      localMeActor,
    );
    await repo.createMember(
      { id: 'm_guest_1', groupId, displayName: 'Guest 1', role: 'member', status: 'pending', createdAt: 1000, updatedAt: 1000 },
      localMeActor,
    );

    const outsiderActor: ActorContext = { localIdentityId: 'u_outsider', deviceId: 'dev_outsider', authenticatedUploaderUid: 'u_outsider' };
    await assert.rejects(
      repo.removeMember(groupId, 'm_guest_1', outsiderActor),
      /Only an active group member/i,
    );

    const pendingActor: ActorContext = { localIdentityId: 'u_pending', deviceId: 'dev_pending', authenticatedUploaderUid: 'u_pending' };
    await assert.rejects(
      repo.removeMember(groupId, 'm_guest_1', pendingActor),
      /Only an active group member/i,
    );

    const removed = await repo.removeMember(groupId, 'm_guest_1', localMeActor);
    assert.equal(removed.status, 'removed');
  });
});


