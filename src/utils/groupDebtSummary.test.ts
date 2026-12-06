import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IndexedDbGroupExpenseRepository } from '../groupExpenseRepository/indexedDbRepository';
import type { ActorContext } from '../groupExpenseRepository/domain';
import type { Account, Debt, Transaction } from '../types';
import type { GroupMember, SettlementRecord, SharedExpense, SharedGroup } from '../types/groupExpense';
import { normalizeBackupData } from './cryptoBackup';
import { compileDebtsReportData } from './debtsReportEngine';
import { calculateExpenseSplitsPaise, validateDirectSettlement } from './groupBalanceEngine';
import {
  deriveGroupDebtOverview,
  deriveGroupDebtOverviews,
  matchUidConfirmedDebtContact,
} from './groupDebtSummary';
import {
  attributeGroupSettlementToLocalAccountInLedgerState,
  DEFAULT_SYSTEM_DEBT_ACCOUNT,
  linkGroupSettlementToExistingTransactionInLedgerState,
  removeGroupFromLedgerState,
  removeGroupSettlementFromLedgerState,
  syncGroupSettlementToLedgerState,
  unlinkGroupSettlementFromLedgerState,
  type LedgerStateInput,
} from './groupPassbookSync';
import { groupPostingKey, readGroupPosting } from './groupAccountingProjection';

const NOW = Date.parse('2026-11-26T10:00:00.000Z');
const DAY = '2026-11-26';

const makeGroup = (id: string, name = 'Trip'): SharedGroup => ({
  id,
  name,
  currency: 'INR',
  createdBy: 'uid-a',
  createdAt: NOW,
  updatedAt: NOW,
  memberUIDs: ['uid-a', 'uid-b', 'uid-c'],
  memberCount: 3,
  totalExpensesPaise: 0,
  isArchived: false,
  isDeleted: false,
  syncStatus: 'synced',
});

const makeMember = (
  memberId: string,
  displayName: string,
  uid: string | null = `uid-${memberId}`,
  status: GroupMember['status'] = 'active',
): GroupMember => ({
  memberId,
  uid,
  displayName,
  role: memberId === 'a' ? 'admin' : 'member',
  status,
  joinedAt: NOW,
});

const makeExpense = (params: {
  id: string;
  groupId: string;
  title: string;
  amountPaise: number;
  payers: SharedExpense['payers'];
  splits: SharedExpense['splits'];
  splitMode?: SharedExpense['splitMode'];
}): SharedExpense => ({
  id: params.id,
  groupId: params.groupId,
  title: params.title,
  amountPaise: params.amountPaise,
  currency: 'INR',
  payers: params.payers,
  splits: params.splits,
  splitMode: params.splitMode ?? 'exact',
  date: DAY,
  createdBy: 'uid-a',
  createdAt: NOW,
  updatedAt: NOW,
  isDeleted: false,
});

const makeLedger = (): LedgerStateInput => {
  const hdfc: Account = {
    id: 'acc_hdfc',
    name: 'HDFC Bank',
    type: 'bank',
    initialBalance: 10_000,
    balance: 10_000,
    icon: 'Landmark',
    color: '#2563eb',
    includeInNetLiquid: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const cash: Account = {
    id: 'acc_cash',
    name: 'Cash Wallet',
    type: 'cash',
    initialBalance: 2_000,
    balance: 2_000,
    icon: 'Wallet',
    color: '#16a34a',
    includeInNetLiquid: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  return {
    accounts: [DEFAULT_SYSTEM_DEBT_ACCOUNT, hdfc, cash],
    transactions: [],
    debts: [],
    groupExpenses: [],
    holdings: [],
    groupSettlementLinks: {},
  };
};

test('Batch 3: simplified debt summaries handle changing counterparties and emit adjustment only when needed', () => {
  const group = makeGroup('g_chain', 'Chain Trip');
  const members = [
    makeMember('a', 'Alice', 'uid-a'),
    makeMember('b', 'Bob', 'uid-b'),
    makeMember('c', 'Charlie', 'uid-c'),
  ];

  // Step 1: A owes B ₹100 (B paid ₹200 split A ₹100, B ₹100); A settles ₹60 with B
  const baseExpense = makeExpense({
    id: 'exp_1',
    groupId: group.id,
    title: 'Dinner',
    amountPaise: 20_000,
    payers: [{ uid: 'b', displayName: 'Bob', amountPaise: 20_000 }],
    splits: [
      { uid: 'a', displayName: 'Alice', amountPaise: 10_000 },
      { uid: 'b', displayName: 'Bob', amountPaise: 10_000 },
    ],
  });
  const partialSettlement: SettlementRecord = {
    id: 'set_ab',
    groupId: group.id,
    payerUID: 'a',
    payerName: 'Alice',
    receiverUID: 'b',
    receiverName: 'Bob',
    amountPaise: 6_000,
    currency: 'INR',
    status: 'confirmed',
    date: DAY,
    createdBy: 'uid-a',
    createdAt: NOW + 1000,
    updatedAt: NOW + 1000,
  };

  // Without C paying on behalf of B: strictly 2 derived entries (no simplification adjustment needed)
  const beforeC = deriveGroupDebtOverview({
    group,
    members,
    expenses: [baseExpense],
    settlements: [partialSettlement],
    selfMemberId: 'a',
  });
  assert.equal(beforeC.isReconciled, true);
  assert.equal(beforeC.selfNetBalancePaise, -4_000);
  const bRowBefore = beforeC.counterparties.find(c => c.counterpartyMemberId === 'b')!;
  assert.equal(bRowBefore.simplifiedNetPaise, -4_000);
  assert.equal(bRowBefore.simplificationAdjustmentPaise, 0);
  assert.deepEqual(
    bRowBefore.entries.map(e => e.kind),
    ['expense_obligation', 'settlement_net'],
  );

  // Step 2: C subsequently pays ₹100 on behalf of B -> A owes C ₹40, B owes C ₹60
  const cPaysForB = makeExpense({
    id: 'exp_2',
    groupId: group.id,
    title: 'Hotel Deposit for Bob',
    amountPaise: 10_000,
    payers: [{ uid: 'c', displayName: 'Charlie', amountPaise: 10_000 }],
    splits: [{ uid: 'b', displayName: 'Bob', amountPaise: 10_000 }],
  });

  const viewA = deriveGroupDebtOverview({
    group,
    members,
    expenses: [baseExpense, cPaysForB],
    settlements: [partialSettlement],
    selfMemberId: 'a',
  });
  assert.equal(viewA.isReconciled, true);
  assert.equal(viewA.selfNetBalancePaise, -4_000);
  const aOwesC = viewA.counterparties.find(c => c.counterpartyMemberId === 'c')!;
  const aWithB = viewA.counterparties.find(c => c.counterpartyMemberId === 'b')!;
  assert.equal(aOwesC.simplifiedNetPaise, -4_000, 'A must owe C ₹40');
  assert.equal(aOwesC.direction, 'you_owe');
  assert.equal(aOwesC.entries[0]?.kind, 'simplification_adjustment');
  assert.equal(aWithB.simplifiedNetPaise, 0, 'A must NOT owe B after simplification');
  assert.equal(aWithB.simplificationAdjustmentPaise, 4_000);

  const viewB = deriveGroupDebtOverview({
    group,
    members,
    expenses: [baseExpense, cPaysForB],
    settlements: [partialSettlement],
    selfMemberId: 'b',
  });
  const bOwesC = viewB.counterparties.find(c => c.counterpartyMemberId === 'c')!;
  const bWithA = viewB.counterparties.find(c => c.counterpartyMemberId === 'a')!;
  assert.equal(bOwesC.simplifiedNetPaise, -6_000, 'B must owe C ₹60');
  assert.equal(bWithA.simplifiedNetPaise, 0, 'B must NOT show A owing B anymore');

  const viewC = deriveGroupDebtOverview({
    group,
    members,
    expenses: [baseExpense, cPaysForB],
    settlements: [partialSettlement],
    selfMemberId: 'c',
  });
  assert.equal(viewC.selfNetBalancePaise, 10_000);
  assert.equal(viewC.counterparties.find(c => c.counterpartyMemberId === 'a')?.simplifiedNetPaise, 4_000);
  assert.equal(viewC.counterparties.find(c => c.counterpartyMemberId === 'b')?.simplifiedNetPaise, 6_000);
});

test('Batch 3: multi-payer & all 5 split modes produce exact paise allocations and derived obligations', () => {
  const equal = calculateExpenseSplitsPaise(10_000, 'equal', [
    { uid: 'a' },
    { uid: 'b' },
    { uid: 'c' },
  ]);
  assert.equal([...equal.values()].reduce((s, v) => s + v, 0), 10_000);

  const exact = calculateExpenseSplitsPaise(10_000, 'exact', [
    { uid: 'a', amountPaise: 2_500 },
    { uid: 'b', amountPaise: 7_500 },
  ]);
  assert.equal(exact.get('a'), 2_500);
  assert.equal(exact.get('b'), 7_500);

  const percentage = calculateExpenseSplitsPaise(10_001, 'percentage', [
    { uid: 'a', percentage: 33.33 },
    { uid: 'b', percentage: 66.67 },
  ]);
  assert.equal([...percentage.values()].reduce((s, v) => s + v, 0), 10_001);

  const shares = calculateExpenseSplitsPaise(10_000, 'shares', [
    { uid: 'a', shares: 1 },
    { uid: 'b', shares: 3 },
  ]);
  assert.deepEqual([shares.get('a'), shares.get('b')], [2_500, 7_500]);

  const adjustment = calculateExpenseSplitsPaise(10_000, 'adjustment', [
    { uid: 'a', adjustmentPaise: 2_000 },
    { uid: 'b', adjustmentPaise: 0 },
  ]);
  assert.deepEqual([adjustment.get('a'), adjustment.get('b')], [6_000, 4_000]);

  // Multi-payer shared expense -> exact derived obligations
  const group = makeGroup('g_modes', 'Modes');
  const members = [makeMember('a', 'Alice'), makeMember('b', 'Bob'), makeMember('c', 'Charlie')];
  const aSplit = percentage.get('a')!;
  const bSplit = percentage.get('b')!;
  const multiPayerExp = makeExpense({
    id: 'exp_multi',
    groupId: group.id,
    title: 'Roadtrip',
    amountPaise: 10_001,
    splitMode: 'percentage',
    payers: [
      { uid: 'a', displayName: 'Alice', amountPaise: 6_001 },
      { uid: 'b', displayName: 'Bob', amountPaise: 4_000 },
    ],
    splits: [
      { uid: 'a', displayName: 'Alice', amountPaise: aSplit, percentage: 33.33 },
      { uid: 'b', displayName: 'Bob', amountPaise: bSplit, percentage: 66.67 },
    ],
  });
  const overviewA = deriveGroupDebtOverview({
    group,
    members,
    expenses: [multiPayerExp],
    settlements: [],
    selfMemberId: 'a',
  });
  assert.equal(overviewA.isReconciled, true);
  assert.equal(overviewA.selfNetBalancePaise, 6_001 - aSplit);
});

test('Batch 3: strict financial separation, UID-only contact matching, and zero cross-group netting', () => {
  const personalRahul: Debt = {
    id: 'debt_personal_rahul',
    personName: 'Rahul',
    phone: '9999999999',
    email: 'rahul@example.com',
    type: 'lent',
    principalAmount: 500,
    currentBalance: 500,
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    linkedUid: 'uid-rahul-verified',
  };
  const unlinkedSameName: Debt = {
    id: 'debt_unlinked',
    personName: 'Priya',
    phone: '8888888888',
    type: 'borrowed',
    principalAmount: 200,
    currentBalance: 200,
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  // Same name/phone without matching linkedUid must NEVER link
  assert.equal(matchUidConfirmedDebtContact(null, [personalRahul, unlinkedSameName]), undefined);
  assert.equal(matchUidConfirmedDebtContact('user_me', [personalRahul, unlinkedSameName]), undefined);
  assert.equal(matchUidConfirmedDebtContact('uid-different', [personalRahul, unlinkedSameName]), undefined);
  assert.equal(matchUidConfirmedDebtContact('uid-rahul-verified', [personalRahul, unlinkedSameName])?.id, 'debt_personal_rahul');

  // Two separate groups with opposite balances must NEVER net across groups
  const g1 = makeGroup('g1', 'Goa');
  const g2 = makeGroup('g2', 'Manali');
  const members1 = [makeMember('me', 'Me', 'uid-me'), makeMember('rahul', 'Rahul', 'uid-rahul-verified')];
  const members2 = [makeMember('me2', 'Me', 'uid-me'), makeMember('rahul2', 'Rahul', 'uid-rahul-verified')];
  const e1 = makeExpense({
    id: 'e1',
    groupId: 'g1',
    title: 'G1',
    amountPaise: 20_000,
    splitMode: 'equal',
    payers: [{ uid: 'me', displayName: 'Me', amountPaise: 20_000 }],
    splits: [{ uid: 'me', displayName: 'Me', amountPaise: 10_000 }, { uid: 'rahul', displayName: 'Rahul', amountPaise: 10_000 }],
  });
  const e2 = makeExpense({
    id: 'e2',
    groupId: 'g2',
    title: 'G2',
    amountPaise: 8_000,
    splitMode: 'equal',
    payers: [{ uid: 'rahul2', displayName: 'Rahul', amountPaise: 8_000 }],
    splits: [{ uid: 'me2', displayName: 'Me', amountPaise: 4_000 }, { uid: 'rahul2', displayName: 'Rahul', amountPaise: 4_000 }],
  });
  const overviews = deriveGroupDebtOverviews(
    [
      { group: g1, members: members1, expenses: [e1], settlements: [], selfMemberId: 'me' },
      { group: g2, members: members2, expenses: [e2], settlements: [], selfMemberId: 'me2' },
    ],
    [personalRahul, unlinkedSameName],
  );
  assert.equal(overviews.length, 2);
  assert.equal(overviews[0].counterparties[0].matchedDebtId, 'debt_personal_rahul');
  assert.equal(overviews[0].counterparties[0].simplifiedNetPaise, 10_000);
  assert.equal(overviews[1].counterparties[0].simplifiedNetPaise, -4_000);

  // compileDebtsReportData only counts Individual Debts (500 receivable - 200 payable = +300 netPosition), zero duplication from groups
  const debtReport = compileDebtsReportData({
    debts: [personalRahul, unlinkedSameName],
    transactions: [],
  });
  assert.equal(debtReport.totalReceivable, 500);
  assert.equal(debtReport.totalPayable, 200);
  assert.equal(debtReport.netPosition, 300);
});

test('Batch 3: canonical settlement validation blocks overpayment, warns duplicates, and supports idempotent direct confirmation', async t => {
  const members = [makeMember('a', 'Alice'), makeMember('b', 'Bob')];
  const expenses: SharedExpense[] = [makeExpense({
    id: 'e1',
    groupId: 'g_settle',
    title: 'Stay',
    amountPaise: 20_000,
    splitMode: 'equal',
    payers: [{ uid: 'b', displayName: 'Bob', amountPaise: 20_000 }],
    splits: [{ uid: 'a', displayName: 'Alice', amountPaise: 10_000 }, { uid: 'b', displayName: 'Bob', amountPaise: 10_000 }],
  })];
  const existing: SettlementRecord = {
    id: 's_prev', groupId: 'g_settle', payerUID: 'a', payerName: 'Alice', receiverUID: 'b', receiverName: 'Bob',
    amountPaise: 4_000, currency: 'INR', status: 'confirmed', date: DAY, createdBy: 'uid-a', createdAt: NOW, updatedAt: NOW,
  };

  // Overpayment strictly blocked (remaining = ₹60 = 6000p, attempting ₹60.01 = 6001p)
  const over = validateDirectSettlement({
    groupId: 'g_settle', memberUIDs: ['a', 'b'], members, expenses, settlements: [existing],
    payerMemberId: 'a', receiverMemberId: 'b', amountPaise: 6_001, date: DAY,
  });
  assert.equal(over.valid, false);
  assert.equal(over.maxAllowedPaise, 6_000);

  // Same-day same-amount duplicate warning triggers (while valid so user can confirm distinct or link existing)
  const dup = validateDirectSettlement({
    groupId: 'g_settle', memberUIDs: ['a', 'b'], members, expenses, settlements: [existing],
    payerMemberId: 'a', receiverMemberId: 'b', amountPaise: 4_000, date: DAY,
  });
  assert.equal(dup.valid, true);
  assert.equal(dup.possibleDuplicate, true);
  assert.equal(dup.maxAllowedPaise, 6_000);

  // Idempotent direct settlement in repository without mandatory counterparty confirmation
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  t.after(() => repo.close());
  const actorA: ActorContext = { authenticatedUploaderUid: 'uid-a', localIdentityId: 'uid-a', deviceId: 'dev-a', createdAt: NOW };
  await repo.createGroup({ id: 'g_settle', name: 'Trip', currency: 'INR', createdAt: NOW, updatedAt: NOW }, actorA);
  await repo.createMember({ id: 'a', groupId: 'g_settle', displayName: 'Alice', accountUid: 'uid-a', role: 'admin', status: 'active', createdAt: NOW, updatedAt: NOW }, actorA);
  await repo.createMember({ id: 'b', groupId: 'g_settle', displayName: 'Bob', accountUid: 'uid-b', role: 'member', status: 'active', createdAt: NOW, updatedAt: NOW }, actorA);
  await repo.createExpense({
    expense: { id: 'e1', groupId: 'g_settle', title: 'Stay', amountPaise: 20_000, date: DAY, currency: 'INR', splitMode: 'equal', createdAt: NOW, updatedAt: NOW },
    payers: [{ memberId: 'b', displayName: 'Bob', amountPaise: 20_000 }],
    splits: [{ memberId: 'a', displayName: 'Alice', amountPaise: 10_000 }, { memberId: 'b', displayName: 'Bob', amountPaise: 10_000 }],
  }, actorA);

  const s1 = await repo.createSettlement({
    id: 's_direct', groupId: 'g_settle', payerMemberId: 'a', receiverMemberId: 'b',
    amountPaise: 4_000, status: 'confirmed', date: DAY, currency: 'INR', createdAt: NOW, updatedAt: NOW,
  }, { ...actorA, idempotencyKey: 'idem-direct-1' });
  const s2 = await repo.createSettlement({
    id: 's_direct', groupId: 'g_settle', payerMemberId: 'a', receiverMemberId: 'b',
    amountPaise: 4_000, status: 'confirmed', date: DAY, currency: 'INR', createdAt: NOW + 10, updatedAt: NOW + 10,
  }, { ...actorA, idempotencyKey: 'idem-direct-1' });
  assert.equal(s1.status, 'confirmed');
  assert.equal(s2.id, s1.id);
  assert.deepEqual(s2.causalHeadOperationIds, s1.causalHeadOperationIds);

  // Overpayment blocked at repository commit boundary too
  await assert.rejects(
    repo.createSettlement({
      id: 's_overpay', groupId: 'g_settle', payerMemberId: 'a', receiverMemberId: 'b',
      amountPaise: 6_001, status: 'confirmed', date: DAY, currency: 'INR', createdAt: NOW + 20, updatedAt: NOW + 20,
    }, actorA),
    /exceeds/,
  );
});

test('Batch 3: personal Passbook settlement attribution, existing-tx linking, switching, and deletion integrity', async t => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  t.after(() => repo.close());
  const actorA: ActorContext = { authenticatedUploaderUid: 'uid-a', localIdentityId: 'uid-a', deviceId: 'dev-a', createdAt: NOW };
  const actorB: ActorContext = { authenticatedUploaderUid: 'uid-b', localIdentityId: 'uid-b', deviceId: 'dev-b', createdAt: NOW };
  await repo.createGroup({ id: 'g_pb', name: 'PB Trip', currency: 'INR', createdAt: NOW, updatedAt: NOW }, actorA);
  await repo.createMember({ id: 'a', groupId: 'g_pb', displayName: 'Alice', accountUid: 'uid-a', role: 'admin', status: 'active', createdAt: NOW, updatedAt: NOW }, actorA);
  await repo.createMember({ id: 'b', groupId: 'g_pb', displayName: 'Bob', accountUid: 'uid-b', role: 'member', status: 'active', createdAt: NOW, updatedAt: NOW }, actorA);
  await repo.createExpense({
    expense: { id: 'e_pb_seed', groupId: 'g_pb', title: 'Dinner', amountPaise: 120_000, date: DAY, currency: 'INR', splitMode: 'equal', createdAt: NOW, updatedAt: NOW },
    payers: [{ memberId: 'b', displayName: 'Bob', amountPaise: 120_000 }],
    splits: [{ memberId: 'a', displayName: 'Alice', amountPaise: 60_000 }, { memberId: 'b', displayName: 'Bob', amountPaise: 60_000 }],
  }, actorB);
  await repo.createSettlement({
    id: 'set_remote', groupId: 'g_pb', payerMemberId: 'a', receiverMemberId: 'b',
    amountPaise: 50_000, status: 'confirmed', date: DAY, currency: 'INR', note: 'UPI transfer',
    createdAt: NOW, updatedAt: NOW,
  }, actorB);

  const posting = await readGroupPosting(repo, 'uid-a', { groupId: 'g_pb', entityKind: 'settlement', entityId: 'set_remote' });
  assert.ok(posting && 'settlement' in posting);

  // 1. Remote settlement creates ZERO bank movements initially
  let state = makeLedger();
  const initialSync = syncGroupSettlementToLedgerState(posting.settlement, state);
  state = { ...state, ...initialSync };
  assert.equal(state.transactions.length, 0);
  assert.equal(state.accounts.find(a => a.id === 'acc_hdfc')?.balance, 10_000);

  // 2. User selects HDFC account -> creates at most 1 transaction (-₹500 from HDFC -> +₹500 Debt Loan)
  const attrHdfc = attributeGroupSettlementToLocalAccountInLedgerState({
    settlement: posting.settlement, accountId: 'acc_hdfc',
  }, state);
  state = {
    ...state,
    transactions: attrHdfc.transactions,
    accounts: attrHdfc.accounts,
    debts: attrHdfc.debts,
    groupSettlementLinks: attrHdfc.nextGroupSettlementLinks,
  };
  assert.equal(state.transactions.length, 1);
  assert.equal(state.accounts.find(a => a.id === 'acc_hdfc')?.balance, 9_500);

  // 3. Switching to Cash replaces HDFC link cleanly without leaving duplicates
  const attrCash = attributeGroupSettlementToLocalAccountInLedgerState({
    settlement: posting.settlement, accountId: 'acc_cash',
  }, state);
  state = {
    ...state,
    transactions: attrCash.transactions,
    accounts: attrCash.accounts,
    debts: attrCash.debts,
    groupSettlementLinks: attrCash.nextGroupSettlementLinks,
  };
  assert.equal(state.transactions.length, 1);
  assert.equal(state.accounts.find(a => a.id === 'acc_hdfc')?.balance, 10_000);
  assert.equal(state.accounts.find(a => a.id === 'acc_cash')?.balance, 1_500);

  // 4. Linking to an existing personal transaction removes generated :payment and creates ZERO new bank txs
  const userExistingTx: Transaction = {
    id: 'tx_user_existing',
    date: DAY,
    amount: 500,
    type: 'transfer',
    fromAccountId: 'acc_hdfc',
    fromAccountName: 'HDFC Bank',
    toAccountId: 'acc_cash',
    toAccountName: 'Cash Wallet',
    note: 'Already logged transfer',
    tags: [],
    createdAt: '2026-11-26T10:05:00.000Z',
  };
  state = {
    ...state,
    transactions: [...state.transactions, userExistingTx],
  };
  const linked = linkGroupSettlementToExistingTransactionInLedgerState({
    settlement: posting.settlement, transactionId: 'tx_user_existing',
  }, state);
  state = {
    ...state,
    transactions: linked.transactions,
    accounts: linked.accounts,
    debts: linked.debts,
    groupSettlementLinks: linked.nextGroupSettlementLinks,
  };
  assert.equal(state.transactions.length, 1, 'Generated :payment tx must be removed when linked to existing tx');
  const linkedTx = state.transactions[0];
  assert.equal(linkedTx.id, 'tx_user_existing');
  assert.equal(linkedTx.linkedExistingSettlement, true);
  assert.equal(linkedTx.groupPostingKey, groupPostingKey('uid-a', 'g_pb', 'settlement', 'set_remote'));
  assert.equal(state.accounts.find(a => a.id === 'acc_hdfc')?.balance, 9_500);
  assert.equal(state.accounts.find(a => a.id === 'acc_cash')?.balance, 2_500);

  // 5. Re-syncing after remote settlement edits preserves linkage & flags SharedSettlementDiffers when amount diverges
  await repo.updateSettlement('set_remote', { amountPaise: 60_000 }, actorB);
  const editedPosting = await readGroupPosting(repo, 'uid-a', { groupId: 'g_pb', entityKind: 'settlement', entityId: 'set_remote' });
  assert.ok(editedPosting && 'settlement' in editedPosting);
  const resync = syncGroupSettlementToLedgerState(editedPosting.settlement, state);
  assert.equal(resync.transactions.length, 1);
  assert.ok(resync.transactions[0].tags.includes('SharedSettlementDiffers'));

  // 6. Backup restore / normalize preserves groupSettlementLinks
  const restored = normalizeBackupData({
    version: 1,
    timestamp: new Date(NOW).toISOString(),
    accounts: state.accounts,
    transactions: resync.transactions,
    categories: [],
    groupSettlementLinks: state.groupSettlementLinks,
  });
  assert.ok(restored.groupSettlementLinks?.[posting.settlement.projection.key]);

  // 7. Settlement delete / unlink / Mode B group delete detaches pre-existing user tx without deleting it
  const afterSettlementRemove = removeGroupSettlementFromLedgerState('set_remote', {
    ...state,
    transactions: resync.transactions,
  });
  assert.equal(afterSettlementRemove.removedTransactions.length, 0);
  assert.equal(afterSettlementRemove.nextTransactions.length, 1);
  assert.equal(afterSettlementRemove.nextTransactions[0].id, 'tx_user_existing');
  assert.equal(afterSettlementRemove.nextTransactions[0].linkedExistingSettlement, undefined);
  assert.equal(afterSettlementRemove.nextTransactions[0].groupPostingKey, undefined);

  // Re-link and test Mode B complete group deletion + explicit unlink
  const relinked = linkGroupSettlementToExistingTransactionInLedgerState({
    settlement: posting.settlement, transactionId: 'tx_user_existing',
  }, { ...state, transactions: afterSettlementRemove.nextTransactions, groupSettlementLinks: state.groupSettlementLinks });
  const modeBPurge = removeGroupFromLedgerState('g_pb', {
    ...state,
    transactions: relinked.transactions,
    groupSettlementLinks: relinked.nextGroupSettlementLinks,
  });
  assert.equal(modeBPurge.removedTransactionsCount, 0);
  assert.equal(modeBPurge.nextTransactions.length, 1);
  assert.equal(modeBPurge.nextTransactions[0].groupId, undefined);
  assert.deepEqual(modeBPurge.nextGroupSettlementLinks, {});

  const explicitUnlink = unlinkGroupSettlementFromLedgerState({
    postingKey: posting.settlement.projection.key,
    settlementId: 'set_remote',
  }, {
    ...state,
    transactions: relinked.transactions,
    groupSettlementLinks: relinked.nextGroupSettlementLinks,
  });
  assert.equal(explicitUnlink.transactions[0].linkedExistingSettlement, undefined);
  assert.deepEqual(explicitUnlink.nextGroupSettlementLinks, {});
});

test('Batch 3: finalized membership closure rules enforce sync/zero-balance for non-last member and allow pending members in terminal close', async t => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  t.after(() => repo.close());
  const actorA: ActorContext = { authenticatedUploaderUid: 'uid-a', localIdentityId: 'uid-a', deviceId: 'dev-a', createdAt: NOW };
  const actorB: ActorContext = { authenticatedUploaderUid: 'uid-b', localIdentityId: 'uid-b', deviceId: 'dev-b', createdAt: NOW };
  const worker = { owner: 'sync-worker', leaseMs: 10_000, limit: 100 };
  const ackAll = async () => {
    while (true) {
      const { claimed } = await repo.claimOutboxOperations(worker);
      if (!claimed.length) break;
      for (const op of claimed) {
        await repo.acknowledgeOutboxOperation({
          operationId: op.id, leaseOwner: worker.owner, leaseToken: op.leaseToken!, acknowledgementId: op.id,
        });
      }
    }
  };

  await repo.createGroup({ id: 'g_close', name: 'Published Closure', currency: 'INR', publicationState: 'published', createdAt: NOW, updatedAt: NOW }, actorA);
  await repo.createMember({ id: 'a', groupId: 'g_close', displayName: 'Alice', accountUid: 'uid-a', role: 'admin', status: 'active', createdAt: NOW, updatedAt: NOW }, actorA);
  await repo.createMember({ id: 'b', groupId: 'g_close', displayName: 'Bob', accountUid: 'uid-b', role: 'member', status: 'active', createdAt: NOW, updatedAt: NOW }, actorA);
  await repo.createMember({ id: 'c_pending', groupId: 'g_close', displayName: 'Pending Guest', role: 'member', status: 'pending', createdAt: NOW, updatedAt: NOW }, actorA);
  await ackAll();

  // Add expense (B owes A ₹100) AND leave outbox unacknowledged first
  await repo.createExpense({
    expense: { id: 'e_bal', groupId: 'g_close', title: 'Cab', amountPaise: 20_000, date: DAY, currency: 'INR', splitMode: 'equal', createdAt: NOW, updatedAt: NOW },
    payers: [{ memberId: 'a', displayName: 'Alice', amountPaise: 20_000 }],
    splits: [{ memberId: 'a', displayName: 'Alice', amountPaise: 10_000 }, { memberId: 'b', displayName: 'Bob', amountPaise: 10_000 }],
  }, actorA);

  // Blocked while outbox has pending operations on published group
  await assert.rejects(repo.removeMember('g_close', 'b', actorA), /pending|synchronized|balance/i);

  // Ack outbox -> now blocked purely by non-zero balance
  await ackAll();
  await assert.rejects(repo.removeMember('g_close', 'b', actorA), /balance|Settle/i);
  await assert.rejects(repo.leaveGroup('g_close', 'b', actorB), /balance|Settle/i);

  // Settle B to exact ₹0 and ack -> non-last-member leave succeeds and preserves historical expense/settlement records
  await repo.createSettlement({
    id: 's_clear_b', groupId: 'g_close', payerMemberId: 'b', receiverMemberId: 'a',
    amountPaise: 10_000, status: 'confirmed', date: DAY, currency: 'INR', createdAt: NOW, updatedAt: NOW,
  }, actorB);
  await ackAll();

  const bDeparted = await repo.leaveGroup('g_close', 'b', actorB);
  assert.equal(bDeparted.status, 'left');
  assert.ok((await repo.getExpenseDetails('e_bal'))?.expense);
  assert.ok(await repo.getSettlement('s_clear_b'));

  // Remaining member A is now the LAST active member (even though c_pending is pending AND even with a new non-zero balance against c_pending)
  await repo.createExpense({
    expense: { id: 'e_pending_leftover', groupId: 'g_close', title: 'Leftover', amountPaise: 5_000, date: DAY, currency: 'INR', splitMode: 'exact', createdAt: NOW, updatedAt: NOW },
    payers: [{ memberId: 'a', displayName: 'Alice', amountPaise: 5_000 }],
    splits: [{ memberId: 'c_pending', displayName: 'Pending Guest', amountPaise: 5_000 }],
  }, actorA);
  await ackAll();

  const eligibility = await repo.evaluateGroupDeletionEligibility('g_close', 'account:uid-a', 'uid-a');
  assert.equal(eligibility.eligible, true);
  assert.equal(eligibility.actionType, 'terminal_close');
  assert.equal(eligibility.isLastActiveAuthenticatedMember, true);
  assert.equal(eligibility.willCloseGroupPermanently, true);
  assert.equal(eligibility.unclaimedNonZeroMembers?.length, 1);
  assert.equal(eligibility.discardedBalancesCount, 2);
});

test('Batch 4 Verification: derives consolidated group debt summaries cleanly for name-only, unregistered (uid: null), and local-only members', () => {
  const localGroup: SharedGroup = {
    ...makeGroup('g_local_only', 'Flatmate Local'),
    publicationState: 'local_only',
    memberUIDs: [],
    memberCount: 3,
  };
  const members: GroupMember[] = [
    makeMember('m_me', 'You', null, 'active'),
    makeMember('m_name_only', 'Ramesh (Local)', null, 'active'),
    makeMember('m_pending', 'Priya (Unclaimed)', null, 'pending'),
  ];
  const expenses: SharedExpense[] = [
    makeExpense({
      id: 'e_loc_1',
      groupId: 'g_local_only',
      title: 'Electricity Bill',
      amountPaise: 30_000,
      payers: [{ uid: 'm_me', displayName: 'You', amountPaise: 30_000 }],
      splits: [
        { uid: 'm_me', displayName: 'You', amountPaise: 10_000 },
        { uid: 'm_name_only', displayName: 'Ramesh (Local)', amountPaise: 10_000 },
        { uid: 'm_pending', displayName: 'Priya (Unclaimed)', amountPaise: 10_000 },
      ],
    }),
  ];
  const debts: Debt[] = [
    {
      id: 'd_local_ramesh',
      personName: 'Ramesh (Local)',
      principalAmount: 500,
      currentBalance: 500,
      type: 'lent',
      status: 'active',
      createdAt: '2026-11-27T08:00:00.000Z',
      linkedUid: undefined, // Name-only local contact must NOT auto-link without UID confirmation
    },
  ];

  const overviews = deriveGroupDebtOverviews(
    [{ group: localGroup, members, expenses, settlements: [], selfMemberId: 'm_me' }],
    debts,
  );

  assert.equal(overviews.length, 1);
  assert.equal(overviews[0].counterparties.length, 2);
  for (const cp of overviews[0].counterparties) {
    assert.equal(cp.counterpartyUid, null);
    assert.equal(cp.matchedDebtId, undefined);
    assert.equal(cp.simplifiedNetPaise, 10_000);
    assert.equal(cp.entries[0]?.label, 'Consolidated expense obligation');
  }
});

test('Batch 4 Verification: syncGroupSettlementToLedgerState prevents duplication by settlementId even when postingKey UID prefix changes and preserves personal tx on edit/remove', () => {
  const baseAccounts: Account[] = [
    DEFAULT_SYSTEM_DEBT_ACCOUNT,
    {
      id: 'acc_hdfc',
      name: 'HDFC',
      type: 'bank',
      initialBalance: 10_000,
      balance: 10_000,
      includeInNetLiquid: true,
      icon: 'Landmark',
      color: '#0f172a',
      createdAt: '2026-11-27T08:00:00.000Z',
    },
  ];
  const memberA = { memberId: 'm_a', uid: 'uid-a', displayName: 'Alice' };
  const memberB = { memberId: 'm_b', uid: 'uid-b', displayName: 'Bob' };

  const genuinePersonalTx: Transaction = {
    id: 'tx_personal_upi_1',
    date: DAY,
    amount: 400,
    type: 'transfer',
    fromAccountId: 'acc_hdfc',
    fromAccountName: 'HDFC',
    toAccountId: 'acc_debt_ledger',
    toAccountName: 'Debt Loan',
    note: 'Paid Bob via UPI',
    tags: [],
    createdAt: '2026-11-27T08:00:00.000Z',
  };

  const guestKey = groupPostingKey('user_me', 'g1', 'settlement', 'set_99');
  const linked = linkGroupSettlementToExistingTransactionInLedgerState(
    {
      settlement: {
        settlementId: 'set_99',
        groupId: 'g1',
        groupName: 'Trip',
        fromMember: memberA,
        toMember: memberB,
        amount: 400,
        date: DAY,
        createdAt: '2026-11-27T08:00:00.000Z',
        projection: {
          key: guestKey,
          version: '1',
          memberId: 'm_a',
          accountUid: 'user_me',
          inactive: false,
        },
      },
      transactionId: 'tx_personal_upi_1',
    },
    { accounts: baseAccounts, transactions: [genuinePersonalTx], debts: [], holdings: [], groupExpenses: [] },
  );

  // Sync after sign-in using UID-scoped postingKey for the same settlementId -> MUST NOT duplicate or overwrite genuine tx
  const uidKey = groupPostingKey('uid-a', 'g1', 'settlement', 'set_99');
  const afterSignInSync = syncGroupSettlementToLedgerState(
    {
      settlementId: 'set_99',
      groupId: 'g1',
      groupName: 'Trip',
      fromMember: memberA,
      toMember: memberB,
      amount: 550, // Edited on another device
      date: DAY,
      createdAt: '2026-11-27T08:00:00.000Z',
      accountId: 'acc_hdfc',
      projection: {
        key: uidKey,
        version: '1',
        memberId: 'm_a',
        accountUid: 'uid-a',
        inactive: false,
      },
    },
    {
      accounts: linked.accounts,
      transactions: linked.transactions,
      debts: linked.debts,
      holdings: [],
      groupExpenses: [],
      groupSettlementLinks: linked.nextGroupSettlementLinks,
    },
  );

  assert.equal(afterSignInSync.transactions.length, 1);
  assert.equal(afterSignInSync.transactions[0].id, 'tx_personal_upi_1');
  assert.equal(afterSignInSync.transactions[0].amount, 400);
  assert.equal(afterSignInSync.transactions[0].tags.includes('SharedSettlementDiffers'), true);

  // If shared settlement is removed later, the genuine personal transaction remains preserved cleanly
  const afterRemoteDelete = removeGroupSettlementFromLedgerState('set_99', {
    accounts: afterSignInSync.accounts,
    transactions: afterSignInSync.transactions,
    debts: afterSignInSync.debts,
    holdings: [],
    groupExpenses: [],
  });
  assert.equal(afterRemoteDelete.nextTransactions.length, 1);
  assert.equal(afterRemoteDelete.nextTransactions[0].id, 'tx_personal_upi_1');
  assert.equal(afterRemoteDelete.nextTransactions[0].linkedExistingSettlement, undefined);
});

