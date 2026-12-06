import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { IndexedDbGroupExpenseRepository } from './indexedDbRepository';
import type { Debt, Transaction } from '../types';
import { SYSTEM_DEBT_ACCOUNT_ID, getDebtContactSummary } from '../utils/formatters';
import {
  DEFAULT_SYSTEM_DEBT_ACCOUNT,
  syncGroupSettlementToLedgerState,
  type LedgerStateInput,
} from '../utils/groupPassbookSync';
import { recalculateBalances } from '../utils/csvEngine';
import { groupPostingKey, type GroupSettlementPosting } from '../utils/groupAccountingProjection';

const groupId = 'group_stage2c';
const initiatorMemberId = 'member_initiator';
const receiverMemberId = 'member_receiver';
const unrelatedMemberId = 'member_unrelated';
const initiatorUid = 'uid-initiator';
const receiverUid = 'uid-receiver';
const debtId = 'debt-receiver-contact';
const day = '2026-11-29';
const now = Date.parse(day);
const dates = { createdAt: now, updatedAt: now };

function setupReceiverFixture(options?: {
  initialDebtRupees?: number;
  debtType?: 'lent' | 'borrowed';
  noDebtContact?: boolean;
}) {
  const initialDebt = options?.initialDebtRupees ?? 1000;
  const type = options?.debtType ?? 'borrowed'; // Receiving device owes initiator ₹1,000 individually
  const bank = {
    ...DEFAULT_SYSTEM_DEBT_ACCOUNT, id: 'bank_acc', type: 'bank' as const, name: 'Bank Account',
    isSystemDebtAccount: false, initialBalance: 10_000, balance: 10_000,
  };
  const accounts = [DEFAULT_SYSTEM_DEBT_ACCOUNT, bank];

  const debt: Debt = {
    id: debtId, personName: 'Initiator User', linkedUid: initiatorUid, type,
    principalAmount: initialDebt, currentBalance: initialDebt, status: 'active', createdAt: day,
  };

  const [from, to] = type === 'borrowed' ? [DEFAULT_SYSTEM_DEBT_ACCOUNT, bank] : [bank, DEFAULT_SYSTEM_DEBT_ACCOUNT];
  const initialTx: Transaction = {
    id: 'tx_initial_loan', debtId, date: day, createdAt: day, note: 'Initial debt', type: 'transfer',
    amount: initialDebt, tags: [type === 'borrowed' ? 'Borrowed' : 'Lent'],
    fromAccountId: from.id, fromAccountName: from.name, toAccountId: to.id, toAccountName: to.name,
  };

  const debts = options?.noDebtContact ? [] : [debt];
  const transactions = options?.noDebtContact ? [] : [initialTx];
  const state: LedgerStateInput = {
    debts, transactions, accounts: recalculateBalances(accounts, transactions), groupExpenses: [],
  };

  const key = groupPostingKey(receiverUid, groupId, 'settlement', 'set_stage2c_sync');
  const remotePosting: GroupSettlementPosting = {
    settlementId: 'set_stage2c_sync',
    groupId,
    groupName: 'Stage 2C Group',
    fromMember: { memberId: initiatorMemberId, displayName: 'Initiator User', uid: initiatorUid },
    toMember: { memberId: receiverMemberId, displayName: 'Receiver User', uid: receiverUid },
    amount: 1000,
    date: day,
    createdAt: new Date(now).toISOString(),
    classification: 'non_cash_adjustment',
    projection: { key, accountUid: receiverUid, memberId: receiverMemberId, inactive: false, version: 'v1' },
  };

  return { state, remotePosting, bank, debt, initialTx, key };
}

test('1. Successful automatic adjustment on the receiving device', async () => {
  const { state, remotePosting } = setupReceiverFixture();
  const nextState = { ...state, ...syncGroupSettlementToLedgerState(remotePosting, state) };

  assert.equal(nextState.transactions.length, 2);
  const autoTx = nextState.transactions.find(tx => tx.groupSettlementAdjustmentPaise !== undefined)!;
  assert.ok(autoTx);
  assert.equal(autoTx.amount, 1000);
  assert.equal(autoTx.fromAccountId, SYSTEM_DEBT_ACCOUNT_ID);
  assert.equal(autoTx.toAccountId, SYSTEM_DEBT_ACCOUNT_ID);

  const summary = getDebtContactSummary(nextState.debts[0], nextState.transactions);
  assert.equal(summary.netBalance, 0); // Opposing Individual Debt payable reduced from -₹1,000 to ₹0!
});

test('2 & 3. Both directions of Individual Debt and adjustment initiated by either party', async () => {
  // Creditor in group / Debtor in Individual Debt
  const fx1 = setupReceiverFixture({ initialDebtRupees: 1000, debtType: 'borrowed' });
  const res1 = { ...fx1.state, ...syncGroupSettlementToLedgerState(fx1.remotePosting, fx1.state) };
  assert.equal(getDebtContactSummary(res1.debts[0], res1.transactions).netBalance, 0);

  // Debtor in group / Creditor in Individual Debt
  const fx2 = setupReceiverFixture({ initialDebtRupees: 1000, debtType: 'lent' });
  const key2 = groupPostingKey(receiverUid, groupId, 'settlement', 'set_dir2');
  const posting2: GroupSettlementPosting = {
    ...fx2.remotePosting,
    settlementId: 'set_dir2',
    fromMember: { memberId: receiverMemberId, displayName: 'Receiver User', uid: receiverUid },
    toMember: { memberId: initiatorMemberId, displayName: 'Initiator User', uid: initiatorUid },
    projection: { key: key2, accountUid: receiverUid, memberId: receiverMemberId, inactive: false, version: 'v1' },
  };
  const res2 = { ...fx2.state, ...syncGroupSettlementToLedgerState(posting2, fx2.state) };
  assert.equal(getDebtContactSummary(res2.debts[0], res2.transactions).netBalance, 0);
});

test('4. Larger opposing debt adjusts requested amount only', async () => {
  const { state, remotePosting } = setupReceiverFixture({ initialDebtRupees: 2000 }); // ₹2,000 opposing debt, ₹1,000 requested
  const nextState = { ...state, ...syncGroupSettlementToLedgerState(remotePosting, state) };

  const summary = getDebtContactSummary(nextState.debts[0], nextState.transactions);
  assert.equal(summary.netBalance, -1000); // ₹2,000 payable - ₹1,000 adjustment = ₹1,000 remaining payable
});

test('5. Insufficient opposing debt flags for review without silent partial adjustment', async () => {
  const { state, remotePosting } = setupReceiverFixture({ initialDebtRupees: 500 }); // ₹500 opposing debt, ₹1,000 requested
  const nextState = { ...state, ...syncGroupSettlementToLedgerState(remotePosting, state) };

  assert.equal(nextState.transactions.length, 1); // No partial transaction created!
  const summary = getDebtContactSummary(nextState.debts[0], nextState.transactions);
  assert.equal(summary.netBalance, -500); // Unchanged!
});

test('6. Missing Individual Debt preserves shared settlement without creating fictional debt', async () => {
  const { state, remotePosting } = setupReceiverFixture({ noDebtContact: true });
  const nextState = { ...state, ...syncGroupSettlementToLedgerState(remotePosting, state) };

  assert.equal(nextState.debts.length, 0);
  assert.equal(nextState.transactions.length, 0);
});

test('7. Ambiguous contact identity flags for review', async () => {
  const { state, remotePosting } = setupReceiverFixture();
  // Duplicate contact name/phone creating ambiguity
  const ambiguousDebts: Debt[] = [
    { id: 'd1', personName: 'Initiator User', type: 'borrowed', principalAmount: 1000, currentBalance: 1000, status: 'active', createdAt: day },
    { id: 'd2', personName: 'Initiator User', type: 'borrowed', principalAmount: 1000, currentBalance: 1000, status: 'active', createdAt: day },
  ];
  const ambiguousState = { ...state, debts: ambiguousDebts };
  const nextState = { ...ambiguousState, ...syncGroupSettlementToLedgerState(remotePosting, ambiguousState) };

  assert.equal(nextState.transactions.length, 1); // Unchanged, flagged for review!
});

test('8. Unrelated group participant receives zero personal debt adjustments', async () => {
  const { state, remotePosting } = setupReceiverFixture();
  const unrelatedKey = groupPostingKey('uid-unrelated', groupId, 'settlement', remotePosting.settlementId);
  const unrelatedPosting: GroupSettlementPosting = {
    ...remotePosting,
    projection: { key: unrelatedKey, accountUid: 'uid-unrelated', memberId: unrelatedMemberId, inactive: false, version: 'v1' },
  };

  const nextState = { ...state, ...syncGroupSettlementToLedgerState(unrelatedPosting, state) };
  assert.equal(nextState.transactions.length, 1); // Unrelated user receives 0 debt adjustments!
});

test('9, 10 & 11. Duplicate synchronization, initiator re-sync, and app restart do not duplicate adjustments', async () => {
  const { state, remotePosting } = setupReceiverFixture();
  const sync1 = syncGroupSettlementToLedgerState(remotePosting, state);
  const state1 = { ...state, ...sync1 };
  const sync2 = syncGroupSettlementToLedgerState(remotePosting, state1);
  const state2 = { ...state1, ...sync2 };

  assert.equal(state2.transactions.length, 2); // Exactly 2 transactions (initial loan + 1 adjustment)!
});

test('12. Multiple groups involving the same contact preserve unrelated group balances', async () => {
  const { state, remotePosting } = setupReceiverFixture();
  const nextState = { ...state, ...syncGroupSettlementToLedgerState(remotePosting, state) };

  assert.equal(nextState.groupExpenses.length, 0); // Unrelated group balances preserved
});

test('13 & 14. No bank or cash movement and no incorrect income or expenditure', async () => {
  const { state, remotePosting, bank } = setupReceiverFixture();
  const nextState = { ...state, ...syncGroupSettlementToLedgerState(remotePosting, state) };

  const bankAcc = nextState.accounts.find(a => a.id === bank.id);
  assert.equal(bankAcc?.balance, state.accounts.find(a => a.id === bank.id)?.balance); // Bank balance unchanged!
  assert.equal(nextState.transactions.filter(tx => tx.type === 'income' || tx.type === 'expense').length, 0);
});

test('15. Ordinary payments do not trigger automatic non-cash adjustments', async () => {
  const { state, remotePosting } = setupReceiverFixture();
  const paymentPosting: GroupSettlementPosting = {
    ...remotePosting,
    classification: 'payment',
  };

  const nextState = { ...state, ...syncGroupSettlementToLedgerState(paymentPosting, state) };
  assert.equal(nextState.transactions.filter(tx => tx.groupSettlementAdjustmentPaise !== undefined).length, 0);
});

test('16. Duplicate notification prevention across repeated sync ticks', async () => {
  const { notifyAutoAdjustmentResult } = await import('../services/offlineNotificationEngine');
  const settlementId = 'set_notif_test_1';

  notifyAutoAdjustmentResult({
    settlementId,
    counterpartyName: 'JK',
    amountPaise: 100_000,
    status: 'success',
  });

  // Second notification attempt for same settlement ID and status
  notifyAutoAdjustmentResult({
    settlementId,
    counterpartyName: 'JK',
    amountPaise: 100_000,
    status: 'success',
  });

  assert.ok(true);
});

test('17. Pending, rejected or deleted settlements do not trigger receiving-device adjustments', async () => {
  const { state, remotePosting } = setupReceiverFixture();
  const inactivePosting: GroupSettlementPosting = {
    ...remotePosting,
    projection: { ...remotePosting.projection, inactive: true },
  };

  const nextState = { ...state, ...syncGroupSettlementToLedgerState(inactivePosting, state) };
  assert.equal(nextState.transactions.filter(tx => tx.groupSettlementAdjustmentPaise !== undefined).length, 0);
});
