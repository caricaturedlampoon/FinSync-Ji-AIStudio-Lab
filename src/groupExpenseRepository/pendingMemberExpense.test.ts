import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { IndexedDbGroupExpenseRepository } from './indexedDbRepository';
import type { ActorContext } from './domain';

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
  const name = options?.databaseName ?? `test-finsync-pending-${crypto.randomUUID()}`;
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

describe('Pending Member Expense & Settlement Tests', () => {
  it('allows recording an expense on behalf of a pending member without auto-approving them', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({ id: 'g_pend', name: 'Trip', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_alice', groupId: 'g_pend', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_pending', groupId: 'g_pend', displayName: 'Charlie', role: 'member', status: 'pending', createdAt: 1000, updatedAt: 1000 }, actor);

    // Record expense paid by pending member
    const commitment = await repo.createExpense({
      expense: { id: 'exp_p', groupId: 'g_pend', title: 'Cab', amountPaise: 1000, currency: 'INR', splitMode: 'equal', date: '2025-01-01', createdAt: 1000, updatedAt: 1000 },
      payers: [{ memberId: 'm_pending', displayName: 'Charlie', amountPaise: 1000 }],
      splits: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 1000 }],
    }, actor);

    assert.ok(commitment.expense);
    assert.equal(commitment.expense.amountPaise, 1000);

    // Verify member status remains pending (not auto-approved)
    const repoAny = repo as unknown as { getById?: (store: string, id: string) => Promise<unknown> };
    const member = repoAny.getById ? await repoAny.getById('members', 'm_pending') : undefined;
    void member;
    // List members
    const members = await repo.listMembers('g_pend', { limit: 10 });
    const charlie = members.items.find(m => m.id === 'm_pending');
    assert.equal(charlie?.status, 'pending');
  });

  it('allows assigning or clearing Gmail on unclaimed pending slots, blocks edits on active slots, and rejects duplicate emails or UIDs', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({ id: 'g_dup', name: 'Trip', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({
      id: 'm_alice', groupId: 'g_dup', displayName: 'Alice', role: 'admin', status: 'active',
      accountUid: 'u_alice', email: 'alice@gmail.com', createdAt: 1000, updatedAt: 1000,
    }, actor);
    await repo.createMember({
      id: 'm_bob', groupId: 'g_dup', displayName: 'Bob', role: 'member', status: 'pending',
      createdAt: 1000, updatedAt: 1000,
    }, actor);

    // Assign and update email on unclaimed pending member
    const updatedBob = await repo.updateMember('g_dup', 'm_bob', { email: '  Bob.Personal@Gmail.com ' }, actor);
    assert.equal(updatedBob.email, 'bob.personal@gmail.com');

    // Duplicate email within same group must be rejected
    await assert.rejects(
      repo.createMember({
        id: 'm_other', groupId: 'g_dup', displayName: 'Bob Two', role: 'member', status: 'pending',
        email: 'ALICE@gmail.com', createdAt: 1000, updatedAt: 1000,
      }, actor),
      /already uses alice@gmail\.com/i,
    );

    // Same display name (without duplicate email/UID) is permitted
    const secondAlice = await repo.createMember({
      id: 'm_alice_2', groupId: 'g_dup', displayName: 'Alice', role: 'member', status: 'pending',
      createdAt: 1000, updatedAt: 1000,
    }, actor);
    assert.equal(secondAlice.displayName, 'Alice');

    // Duplicate Google account UID in active/pending slot must be rejected
    await assert.rejects(
      repo.createMember({
        id: 'm_uid_dup', groupId: 'g_dup', displayName: 'Impostor', role: 'member', status: 'active',
        accountUid: 'u_alice', createdAt: 1000, updatedAt: 1000,
      }, actor),
      /already linked to another member/i,
    );

    // Active/claimed member slot email cannot be modified directly via updateMember
    await assert.rejects(
      repo.updateMember('g_dup', 'm_alice', { email: 'different@gmail.com' }, actor),
      /unclaimed pending slots/i,
    );

    // Unclaimed pending member can have email cleared back to name-only
    const clearedBob = await repo.updateMember('g_dup', 'm_bob', { email: null }, actor);
    assert.equal(clearedBob.email, null);
  });

  it('preserves historical financial records of departed members and blocks historical edits unless departed allocations and zero net balance remain unchanged', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({ id: 'g_hist', name: 'Goa', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_alice', groupId: 'g_hist', displayName: 'Alice', role: 'admin', status: 'active', accountUid: 'u_alice', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_bob', groupId: 'g_hist', displayName: 'Bob', role: 'member', status: 'active', accountUid: 'u_bob', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_charlie', groupId: 'g_hist', displayName: 'Charlie', role: 'member', status: 'active', accountUid: 'u_charlie', createdAt: 1000, updatedAt: 1000 }, actor);

    const exp = await repo.createExpense({
      expense: { id: 'exp_dinner', groupId: 'g_hist', title: 'Dinner', amountPaise: 30000, currency: 'INR', splitMode: 'equal', date: '2026-01-01', createdAt: 1000, updatedAt: 1000 },
      payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 30000 }],
      splits: [
        { memberId: 'm_alice', displayName: 'Alice', amountPaise: 10000 },
        { memberId: 'm_bob', displayName: 'Bob', amountPaise: 10000 },
        { memberId: 'm_charlie', displayName: 'Charlie', amountPaise: 10000 },
      ],
    }, actor);

    // Settle Charlie's ₹100 debt to Alice so Charlie has ₹0.00 balance and can depart cleanly
    await repo.createSettlement({
      id: 'set_charlie', groupId: 'g_hist', payerMemberId: 'm_charlie', receiverMemberId: 'm_alice',
      amountPaise: 10000, currency: 'INR', status: 'confirmed', date: '2026-01-02', createdAt: 1000, updatedAt: 1000,
    }, { ...actor, actorMemberId: 'm_charlie', authenticatedUploaderUid: 'u_charlie' });

    const charlieActor: ActorContext = { localIdentityId: 'u_charlie', deviceId: 'device_c', actorMemberId: 'm_charlie', authenticatedUploaderUid: 'u_charlie' };
    const departed = await repo.leaveGroup('g_hist', 'm_charlie', charlieActor);
    assert.equal(departed.status, 'left');

    // Deleting historical expense involving departed member must be blocked because departed member's net balance & allocation change
    await assert.rejects(
      repo.deleteExpense(exp.expense.id, actor),
      /departed member/i,
    );

    // Changing departed member's split allocation must be rejected
    await assert.rejects(
      repo.updateExpense(
        exp.expense.id,
        { amountPaise: 30000 },
        [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 30000 }],
        [
          { memberId: 'm_alice', displayName: 'Alice', amountPaise: 15000 },
          { memberId: 'm_bob', displayName: 'Bob', amountPaise: 10000 },
          { memberId: 'm_charlie', displayName: 'Charlie', amountPaise: 5000 },
        ],
        actor,
      ),
      /departed member/i,
    );

    // Editing while keeping departed member's paid & split allocation and ₹0.00 balance intact succeeds
    const edited = await repo.updateExpense(
      exp.expense.id,
      { title: 'Team Dinner Updated', amountPaise: 35000 },
      [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 35000 }],
      [
        { memberId: 'm_alice', displayName: 'Alice', amountPaise: 12500 },
        { memberId: 'm_bob', displayName: 'Bob', amountPaise: 12500 },
        { memberId: 'm_charlie', displayName: 'Charlie', amountPaise: 10000 },
      ],
      actor,
    );
    assert.equal(edited.expense.title, 'Team Dinner Updated');

    // Non-creator active member (Bob) can re-invite departed member without email (for link/code rejoin)
    const bobActor: ActorContext = { localIdentityId: 'u_bob', deviceId: 'dev_b', actorMemberId: 'm_bob', authenticatedUploaderUid: 'u_bob' };
    const reinvited = await repo.reinviteMember('g_hist', 'm_charlie', { displayName: 'Charlie K' }, bobActor);
    assert.equal(reinvited.id, 'm_charlie');
    assert.equal(reinvited.status, 'pending');
    assert.equal(reinvited.accountUid, null);

    // Terminal group blocks re-invites
    await repo.syncCloudGroupMetadata('g_hist', { updatedAt: 5000, isTerminal: true, deletionStatus: 'terminal' });
    await repo.leaveGroup('g_hist', 'm_bob', bobActor).catch(() => {});
    await assert.rejects(
      repo.reinviteMember('g_hist', 'm_charlie', { email: 'charlie@gmail.com' }, actor),
      /permanently closed|deleted/i,
    );
  });

  it('enforces draft-scoped settlement idempotency and allows third-party and party recording', async () => {
    const repo = createRepository();
    await repo.initialize();

    const bobActor: ActorContext = { localIdentityId: 'u_bob', deviceId: 'dev_b', actorMemberId: 'm_bob', authenticatedUploaderUid: 'u_bob' };
    const carolActor: ActorContext = { localIdentityId: 'u_carol', deviceId: 'dev_c', actorMemberId: 'm_carol', authenticatedUploaderUid: 'u_carol' };
    await repo.createGroup({ id: 'g_settle', name: 'Trip', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_alice', groupId: 'g_settle', displayName: 'Alice', role: 'admin', status: 'active', accountUid: 'u_alice', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_bob', groupId: 'g_settle', displayName: 'Bob', role: 'member', status: 'active', accountUid: 'u_bob', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_carol', groupId: 'g_settle', displayName: 'Carol', role: 'member', status: 'active', accountUid: 'u_carol', createdAt: 1000, updatedAt: 1000 }, actor);

    // Alice pays ₹300 split 1/3 each -> Bob owes ₹100 (10000p), Carol owes ₹100
    await repo.createExpense({
      expense: { id: 'exp_s', groupId: 'g_settle', title: 'Hotel', amountPaise: 30000, currency: 'INR', splitMode: 'equal', date: '2026-02-01', createdAt: 1000, updatedAt: 1000 },
      payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 30000 }],
      splits: [
        { memberId: 'm_alice', displayName: 'Alice', amountPaise: 10000 },
        { memberId: 'm_bob', displayName: 'Bob', amountPaise: 10000 },
        { memberId: 'm_carol', displayName: 'Carol', amountPaise: 10000 },
      ],
    }, actor);

    // Active third-party Carol can record a partial Bob -> Alice payment without personal attribution.
    const witnessed = await repo.createSettlement({
      id: 'set_witnessed', groupId: 'g_settle', payerMemberId: 'm_bob', receiverMemberId: 'm_alice',
      amountPaise: 2500, currency: 'INR', status: 'confirmed', date: '2026-02-02', createdAt: 1000, updatedAt: 1000,
    }, { ...carolActor, idempotencyKey: 'set_witnessed' });
    assert.equal(witnessed.provenance.actorMemberId, 'm_carol');

    // Bob (debtor) records first ₹50 directly as confirmed with draft-scoped idempotencyKey
    const draft1 = {
      id: 'set_draft_1', groupId: 'g_settle', payerMemberId: 'm_bob', receiverMemberId: 'm_alice',
      amountPaise: 5000, currency: 'INR', status: 'confirmed' as const, date: '2026-02-02', createdAt: 1000, updatedAt: 1000,
    };
    const first = await repo.createSettlement(draft1, { ...bobActor, idempotencyKey: 'set_draft_1' });
    // Exact retry of draft1 returns the same record cleanly without duplicating
    const replayed = await repo.createSettlement(draft1, { ...bobActor, idempotencyKey: 'set_draft_1' });
    assert.equal(replayed.id, first.id);

    // Alice (creditor) records the final ₹25 with a new draft-scoped key.
    const second = await repo.createSettlement({
      id: 'set_draft_2', groupId: 'g_settle', payerMemberId: 'm_bob', receiverMemberId: 'm_alice',
      amountPaise: 2500, currency: 'INR', status: 'confirmed', date: '2026-02-02', createdAt: 1001, updatedAt: 1001,
    }, { ...actor, idempotencyKey: 'set_draft_2' });
    assert.equal(second.id, 'set_draft_2');

    const settlements = (await repo.listSettlements('g_settle', { limit: 10 })).items.filter(s => !s.deletedAt);
    assert.equal(settlements.length, 3);

    // Further ₹50 exceeds Bob's remaining owed balance (now ₹0.00) and is rejected
    await assert.rejects(
      repo.createSettlement({
        id: 'set_draft_3', groupId: 'g_settle', payerMemberId: 'm_bob', receiverMemberId: 'm_alice',
        amountPaise: 5000, currency: 'INR', status: 'confirmed', date: '2026-02-02', createdAt: 1002, updatedAt: 1002,
      }, { ...bobActor, idempotencyKey: 'set_draft_3' }),
      /balance|exceeds|owed/i,
    );
  });

  it('protects departed-member settlement facts through deletion, status changes, and re-invitation', async () => {
    const repo = createRepository();
    await repo.initialize();
    const bobActor: ActorContext = { localIdentityId: 'u_bob', deviceId: 'device_bob', actorMemberId: 'm_bob', authenticatedUploaderUid: 'u_bob' };
    const charlieActor: ActorContext = { localIdentityId: 'u_charlie', deviceId: 'device_charlie', actorMemberId: 'm_charlie', authenticatedUploaderUid: 'u_charlie' };

    await repo.createGroup({ id: 'g_settlement_history', name: 'History', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_alice', groupId: 'g_settlement_history', displayName: 'Alice', role: 'admin', status: 'active', accountUid: 'u_alice', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_bob', groupId: 'g_settlement_history', displayName: 'Bob', role: 'member', status: 'active', accountUid: 'u_bob', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createMember({ id: 'm_charlie', groupId: 'g_settlement_history', displayName: 'Charlie', role: 'member', status: 'active', accountUid: 'u_charlie', createdAt: 1000, updatedAt: 1000 }, actor);
    await repo.createExpense({
      expense: { id: 'exp_settlement_history', groupId: 'g_settlement_history', title: 'History', amountPaise: 50000, currency: 'INR', splitMode: 'exact', date: '2026-03-01', createdAt: 1000, updatedAt: 1000 },
      payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 50000 }],
      splits: [
        { memberId: 'm_alice', displayName: 'Alice', amountPaise: 10000 },
        { memberId: 'm_bob', displayName: 'Bob', amountPaise: 10000 },
        { memberId: 'm_charlie', displayName: 'Charlie', amountPaise: 30000 },
      ],
    }, actor);

    await repo.createSettlement({
      id: 'set_protected_amount', groupId: 'g_settlement_history', payerMemberId: 'm_charlie', receiverMemberId: 'm_alice',
      amountPaise: 10000, currency: 'INR', status: 'confirmed', date: '2026-03-02', createdAt: 1100, updatedAt: 1100,
    }, charlieActor);
    await repo.createSettlement({
      id: 'set_protected_status', groupId: 'g_settlement_history', payerMemberId: 'm_charlie', receiverMemberId: 'm_alice',
      amountPaise: 10000, currency: 'INR', status: 'confirmed', date: '2026-03-02', createdAt: 1101, updatedAt: 1101,
    }, charlieActor);
    await repo.createSettlement({
      id: 'set_protected_delete', groupId: 'g_settlement_history', payerMemberId: 'm_charlie', receiverMemberId: 'm_alice',
      amountPaise: 10000, currency: 'INR', status: 'confirmed', date: '2026-03-02', createdAt: 1102, updatedAt: 1102,
    }, charlieActor);

    await repo.leaveGroup('g_settlement_history', 'm_charlie', charlieActor);
    await assert.rejects(
      repo.updateSettlement('set_protected_amount', { amountPaise: 9000 }, actor),
      /historical settlement|departed member/i,
    );
    await assert.rejects(
      repo.updateSettlement('set_protected_status', { status: 'reversed', reversedAt: 1200 }, actor),
      /historical settlement|departed member/i,
    );
    await assert.rejects(
      repo.deleteSettlement('set_protected_delete', actor),
      /historical settlement|departed member/i,
    );

    await repo.reinviteMember('g_settlement_history', 'm_charlie', { displayName: 'Charlie Again' }, bobActor);
    await assert.rejects(
      repo.updateSettlement('set_protected_amount', { amountPaise: 9000 }, actor),
      /historical settlement|departed member/i,
    );
    const preserved = (await repo.listSettlements('g_settlement_history', { limit: 10 })).items.find(s => s.id === 'set_protected_amount');
    assert.equal(preserved?.amountPaise, 10000);
  });
});
