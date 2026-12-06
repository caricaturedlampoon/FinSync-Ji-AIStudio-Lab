import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IndexedDbGroupExpenseRepository } from '../groupExpenseRepository/indexedDbRepository';
import type { ActorContext } from '../groupExpenseRepository/domain';
import type { GroupExpense } from '../types';
import type { GroupMember, SettlementRecord, SharedExpense } from '../types/groupExpense';
import {
  calculateExpenseSplitsPaise,
  calculateSimplifiedSettlements,
  computeGroupBalanceSummary,
  createGroupMemberIdResolver,
  normalizeExpensePayers,
  parseGroupRupeesToPaise,
  validateMemberRemoval,
} from './groupBalanceEngine';
import { calculateGroupBalances } from './groupExpenseEngine';

const group = { id: 'trip', memberIds: ['m_alice', 'm_bob', 'm_charlie'] };
const members: GroupMember[] = [
  { memberId: 'm_alice', uid: 'alice-google', displayName: 'Alice', role: 'admin', status: 'active', joinedAt: 1 },
  { memberId: 'm_bob', uid: null, displayName: 'Bob', role: 'member', status: 'pending', joinedAt: 1 },
  { memberId: 'm_charlie', uid: 'charlie-google', displayName: 'Charlie', role: 'member', status: 'left', joinedAt: 1 },
];
const bill: SharedExpense = {
  id: 'dinner', groupId: group.id, title: 'Dinner', amountPaise: 1001, currency: 'INR',
  payers: [
    { uid: 'alice-google', displayName: 'Alice', amountPaise: 600 },
    { uid: 'm_bob', displayName: 'Bob', amountPaise: 401 },
  ],
  splits: [
    { uid: 'm_alice', displayName: 'Alice', amountPaise: 333 },
    { uid: 'm_bob', displayName: 'Bob', amountPaise: 334 },
    { uid: 'm_charlie', displayName: 'Charlie', amountPaise: 334 },
  ],
  splitMode: 'exact', date: '2026-01-01', createdBy: 'charlie-google', createdAt: 1, updatedAt: 1, isDeleted: false,
};
const payment: SettlementRecord = {
  id: 'payment', groupId: group.id, payerUID: 'charlie-google', payerName: 'Charlie',
  receiverUID: 'm_alice', receiverName: 'Alice', amountPaise: 1,
  currency: 'INR', status: 'confirmed', date: '2026-01-01', createdBy: 'alice-google', createdAt: 1, updatedAt: 1,
};

describe('FinSync expense allocation in paise', () => {
  it('parses decimal rupee input through the safe-integer boundary', () => {
    assert.equal(parseGroupRupeesToPaise('1250.50'), 125050);
    assert.equal(parseGroupRupeesToPaise('.01'), 1);
    assert.equal(parseGroupRupeesToPaise(0.29), 29);
    assert.equal(parseGroupRupeesToPaise('90071992547409.91'), Number.MAX_SAFE_INTEGER);
    for (const invalid of ['90071992547409.92', '1.005', '12oops', -0.01, NaN, Infinity]) {
      assert.throws(() => parseGroupRupeesToPaise(invalid));
    }
  });

  it('gives equal-split remainder paise to stable IDs regardless of form row order', () => {
    const rows = [{ uid: 'c' }, { uid: 'b' }, { uid: 'a' }];
    const expected = { a: 1, b: 1, c: 0 };
    assert.deepEqual(Object.fromEntries(calculateExpenseSplitsPaise(2, 'equal', rows)), expected);
    assert.deepEqual(Object.fromEntries(calculateExpenseSplitsPaise(2, 'equal', [...rows].reverse())), expected);
    assert.throws(() => calculateExpenseSplitsPaise(2, 'equal', [{ uid: 'a' }, { uid: 'a' }]), /distinct/);
  });

  it('uses exact percentage products, including values beyond safe Number multiplication', () => {
    const rows = [
      { uid: 'c', percentage: 33.34 },
      { uid: 'b', percentage: 33.33 },
      { uid: 'a', percentage: 33.33 },
      { uid: 'excluded', percentage: 0 },
    ];
    const allocation = calculateExpenseSplitsPaise(Number.MAX_SAFE_INTEGER, 'percentage', rows);
    assert.deepEqual(Object.fromEntries(allocation), {
      a: 3002099511605172, b: 3002099511605172, c: 3003000231530647, excluded: 0,
    });
    assert.equal([...allocation.values()].reduce((sum, amount) => sum + amount, 0), Number.MAX_SAFE_INTEGER);
    assert.throws(() => calculateExpenseSplitsPaise(1000, 'percentage', rows.slice(1)), /100%/);
    assert.throws(() => calculateExpenseSplitsPaise(1000, 'percentage', [{ uid: 'a', percentage: 100.001 }]), /decimal/);
    assert.deepEqual(Object.fromEntries(calculateExpenseSplitsPaise(2, 'percentage', [
      { uid: 'c', percentage: 30 }, { uid: 'b', percentage: 35 }, { uid: 'a', percentage: 35 },
    ])), { a: 1, b: 1, c: 0 });
  });

  it('requires exact allocations to match to one paise and preserves shares mode', () => {
    assert.deepEqual(Object.fromEntries(calculateExpenseSplitsPaise(1001, 'exact', bill.splits)),
      { m_alice: 333, m_bob: 334, m_charlie: 334 });
    assert.throws(() => calculateExpenseSplitsPaise(1000, 'exact', bill.splits), /don't match/);
    assert.throws(() => calculateExpenseSplitsPaise(1000, 'exact', [{ uid: 'a', amountPaise: -1 }]), /whole paise/);
    assert.deepEqual(Object.fromEntries(calculateExpenseSplitsPaise(101, 'shares', [
      { uid: 'b', shares: 1.5 }, { uid: 'a', shares: 0.5 }, { uid: 'c', shares: 0 },
    ])), { a: 25, b: 76, c: 0 });
  });

  it('checks multiple payer contributions and rejects duplicate or ambiguous identities', () => {
    const resolve = createGroupMemberIdResolver(members);
    const payers = bill.payers.map(payer => ({ ...payer, uid: resolve(payer.uid) }));
    assert.deepEqual(normalizeExpensePayers(1001, [...payers, { uid: 'm_charlie', amountPaise: 0, displayName: '' }]), payers);
    assert.throws(() => normalizeExpensePayers(1002, payers), /don't match/);
    assert.throws(() => normalizeExpensePayers(1001, [{ uid: 'm_bob', amountPaise: 1001.5 }]), /whole paise/);
    assert.throws(() => normalizeExpensePayers(1001, [...payers, { uid: resolve('alice-google'), amountPaise: 0, displayName: '' }]), /distinct/);
    assert.equal(createGroupMemberIdResolver([...members, { ...members[0], memberId: 'alice-google', uid: null }])('alice-google'), 'alice-google');
    assert.equal(createGroupMemberIdResolver([...members, { ...members[0], memberId: 'm_other' }])('alice-google'), 'alice-google');
  });
});

describe('FinSync group balance and settlement accounting', () => {
  it('includes all payers and former members, applies confirmed payments, and retains a one-paise debt', () => {
    const expenses = [bill, { ...bill, id: 'deleted', isDeleted: true }, { ...bill, id: 'foreign', groupId: 'another' }];
    const settlements: SettlementRecord[] = [
      payment,
      { ...payment, id: 'proposed', amountPaise: 100, status: 'proposed' },
      { ...payment, id: 'rejected', amountPaise: 100, status: 'rejected' },
      { ...payment, id: 'foreign-payment', amountPaise: 100, groupId: 'another' },
    ];
    const summary = computeGroupBalanceSummary(group.id, group.memberIds, members.slice(0, 2), expenses, settlements.map(row =>
      row.id === payment.id ? { ...row, payerUID: 'm_charlie' } : row));
    assert.equal(summary.totalExpensesPaise, 1001);
    assert.equal(summary.isReconciled, true);
    assert.deepEqual(Object.fromEntries(summary.memberBalances.map(row => [row.uid, row.netBalancePaise])),
      { m_alice: 266, m_bob: 67, m_charlie: -333 });
    assert.deepEqual(summary.suggestedSettlements.map(({ toUID, amountPaise }) => [toUID, amountPaise]),
      [['m_alice', 266], ['m_bob', 67]]);

    const restored = computeGroupBalanceSummary(group.id, group.memberIds, members, [bill], [
      { ...payment, amountPaise: 266 },
      { ...payment, id: 'payment-bob', receiverUID: 'm_bob', receiverName: 'Bob', amountPaise: 67 },
    ]);
    assert.deepEqual(restored.suggestedSettlements.map(row => row.amountPaise), [1]);
  });

  it('uses the same ledger for legacy rupee records and shared expenses without folding identities by name', () => {
    const legacy: GroupExpense = {
      id: 'legacy', groupId: group.id, title: 'Parking', totalAmount: 0.02,
      paidBy: 'user_me', splitType: 'EQUAL', date: '2026-01-01', createdAt: '2026-01-01',
      splits: [{ memberId: 'user_me', amount: 0.01 }, { memberId: 'm_bob', amount: 0.01 }],
    };
    const result = calculateGroupBalances(group, [bill, legacy], [], 'Alice', members, [payment], 'm_alice');
    assert.equal(result.totalSpent, 10.03);
    assert.equal(result.userNetBalance, 2.67);
    assert.equal(result.memberBalances.length, 3);
    assert.equal(result.isReconciled, true);
    assert.equal(result.suggestedSettlements.reduce((sum, row) => sum + parseGroupRupeesToPaise(row.amount), 0), 333);
    const invalid = calculateGroupBalances(group, [{ ...legacy, splits: [{ memberId: 'm_bob', amount: 0.01 }] }], []);
    assert.equal(invalid.isReconciled, false);
    assert.deepEqual(invalid.suggestedSettlements, []);
  });

  it('adds members referenced only by confirmed settlement history', () => {
    const result = computeGroupBalanceSummary(group.id, [], [], [], [payment]);
    assert.deepEqual(result.memberBalances.map(member => [member.uid, member.netBalancePaise]), [
      ['charlie-google', 1], ['m_alice', -1],
    ]);
  });

  it('pairs exact debts first and produces stable transfers preserving every member balance', () => {
    const rows = [
      ['c-a', 900], ['c-b', 700], ['c-c', 400], ['d-a', -700], ['d-b', -650], ['d-c', -650],
    ].map(([id, net]) => ({ uid: String(id), displayName: String(id), netBalancePaise: Number(net) }));
    const transfers = calculateSimplifiedSettlements(rows);
    assert.deepEqual(transfers.map(row => [row.fromUID, row.toUID, row.amountPaise]), [
      ['d-a', 'c-b', 700], ['d-b', 'c-a', 650], ['d-c', 'c-c', 400], ['d-c', 'c-a', 250],
    ]);
    assert.deepEqual(calculateSimplifiedSettlements([...rows].reverse()), transfers);
    const outstanding = new Map(rows.map(row => [row.uid, row.netBalancePaise]));
    for (const row of transfers) {
      outstanding.set(row.fromUID, outstanding.get(row.fromUID)! + row.amountPaise);
      outstanding.set(row.toUID, outstanding.get(row.toUID)! - row.amountPaise);
    }
    assert.ok([...outstanding.values()].every(value => value === 0));
    assert.deepEqual(calculateSimplifiedSettlements(rows.slice(1)), []);
  });
});

it('commits a multi-payer expense locally, preserves allocations on edit, and restores it with its outbox records', async () => {
  const databaseName = `phase-1-financial-core-${crypto.randomUUID()}`;
  const repo = new IndexedDbGroupExpenseRepository({ databaseName });
  const reopened = new IndexedDbGroupExpenseRepository({ databaseName });
  const actor: ActorContext = { localIdentityId: 'alice', deviceId: 'offline-test', actorMemberId: 'm_alice' };
  try {
    await repo.initialize();
    await repo.createGroup({ id: group.id, name: 'Trip', currency: 'INR', createdAt: 1, updatedAt: 1 }, actor);
    for (const member of members.slice(0, 2)) {
      await repo.createMember({
        id: member.memberId, groupId: group.id, displayName: member.displayName, role: member.role,
        status: member.status, accountUid: member.uid, createdAt: 1, updatedAt: 1,
      }, actor);
    }

    const total = parseGroupRupeesToPaise('10.01');
    const payers = normalizeExpensePayers(total, [
      { uid: 'm_alice', displayName: 'Alice', amountPaise: parseGroupRupeesToPaise('6.00') },
      { uid: 'm_bob', displayName: 'Bob', amountPaise: parseGroupRupeesToPaise('4.01') },
    ]);
    const allocation = calculateExpenseSplitsPaise(total, 'percentage', [
      { uid: 'm_bob', percentage: 50 }, { uid: 'm_alice', percentage: 50 },
    ]);
    const details = await repo.createExpense({
      expense: {
        id: bill.id, groupId: group.id, title: bill.title, amountPaise: total, currency: bill.currency,
        splitMode: 'percentage', date: bill.date, createdAt: 1, updatedAt: 1,
      },
      payers: payers.map(({ uid, ...payer }) => ({ memberId: uid, ...payer })),
      splits: members.slice(0, 2).map(member => ({
        memberId: member.memberId, displayName: member.displayName, amountPaise: allocation.get(member.memberId)!, percentage: 50,
      })),
    }, actor);
    await repo.updateExpense(details.expense.id, { title: 'Dinner and drinks' }, details.payers, details.splits, actor);
    repo.close();

    const restored = await reopened.getExpenseDetails(details.expense.id);
    assert.ok(restored);
    assert.equal(restored.expense.title, 'Dinner and drinks');
    assert.deepEqual(restored.payers.map(row => row.amountPaise), [600, 401]);
    assert.deepEqual(restored.splits.map(row => row.amountPaise), [501, 500]);
    const { items: operations } = await reopened.listPendingOutbox({ limit: 20 });
    assert.deepEqual(operations.filter(operation => operation.entityId === bill.id)
      .map(operation => operation.operationKind).sort(), ['expense.create', 'expense.update']);
  } finally {
    repo.close();
    reopened.close();
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(databaseName);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }
});

describe('validateMemberRemoval actor and eligibility hardening', () => {
  const removalMembers = [
    { memberId: 'm_alice', displayName: 'Alice', uid: 'u_alice', status: 'active' },
    { memberId: 'm_bob', displayName: 'Bob', uid: 'u_bob', status: 'active' },
    { memberId: 'm_pending', displayName: 'Pending', uid: null, status: 'pending' },
    { memberId: 'm_left', displayName: 'Left', uid: 'u_left', status: 'left' },
    { memberId: 'm_removed', displayName: 'Removed', uid: 'u_removed', status: 'removed' },
    { memberId: 'm_target_pending', displayName: 'Guest', uid: null, status: 'pending' },
  ];
  const zeroBalances = removalMembers.map(m => ({
    uid: m.memberId,
    displayName: m.displayName,
    totalPaidPaise: 0,
    totalOwedPaise: 0,
    settledOutgoingPaise: 0,
    settledIncomingPaise: 0,
    netBalancePaise: 0,
  }));

  it('rejects missing, empty, unresolved, pending, and departed actor identities', () => {
    for (const actorMemberId of [undefined, '', '   ', 'm_outsider', 'u_alice', 'm_pending', 'm_left', 'm_removed']) {
      const res = validateMemberRemoval({
        targetMemberId: 'm_target_pending',
        actorMemberId,
        members: removalMembers,
        memberBalances: zeroBalances,
      });
      assert.equal(res.valid, false, `Expected actorMemberId=${String(actorMemberId)} to be rejected`);
      assert.match(res.error ?? '', /Only an active group member/i);
    }
  });

  it('allows any active non-owner member to remove another financially eligible member', () => {
    const res = validateMemberRemoval({
      targetMemberId: 'm_bob',
      actorMemberId: 'm_alice',
      members: removalMembers,
      memberBalances: zeroBalances,
    });
    assert.deepEqual(res, { valid: true });

    const pendingTargetRes = validateMemberRemoval({
      targetMemberId: 'm_target_pending',
      actorMemberId: 'm_bob',
      members: removalMembers,
      memberBalances: zeroBalances,
    });
    assert.deepEqual(pendingTargetRes, { valid: true });
  });

  it('preserves valid local-only user_me identity resolution while blocking self-removal and uid spoofing', () => {
    const localMembers = [
      { memberId: 'm_user_me', displayName: 'Me', uid: null, status: 'active' },
      { memberId: 'm_guest', displayName: 'Guest', uid: null, status: 'pending' },
    ];
    const localBalances = localMembers.map(m => ({
      uid: m.memberId,
      displayName: m.displayName,
      totalPaidPaise: 0,
      totalOwedPaise: 0,
      settledOutgoingPaise: 0,
      settledIncomingPaise: 0,
      netBalancePaise: 0,
    }));

    assert.deepEqual(
      validateMemberRemoval({
        targetMemberId: 'm_guest',
        actorMemberId: 'user_me',
        members: localMembers,
        memberBalances: localBalances,
      }),
      { valid: true },
    );

    const selfRemoval = validateMemberRemoval({
      targetMemberId: 'm_user_me',
      actorMemberId: 'user_me',
      members: localMembers,
      memberBalances: localBalances,
    });
    assert.equal(selfRemoval.valid, false);
    assert.match(selfRemoval.error ?? '', /removing yourself/i);

    const uidAssignedMembers = [
      { memberId: 'm_user_me', displayName: 'Alice', uid: 'u_real_firebase_uid', status: 'active' },
      { memberId: 'm_guest', displayName: 'Guest', uid: null, status: 'pending' },
    ];
    const spoofed = validateMemberRemoval({
      targetMemberId: 'm_guest',
      actorMemberId: 'user_me',
      members: uidAssignedMembers,
      memberBalances: localBalances,
    });
    assert.equal(spoofed.valid, false);
    assert.match(spoofed.error ?? '', /Only an active group member/i);
  });
});

