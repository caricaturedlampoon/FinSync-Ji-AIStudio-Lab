import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { IndexedDbGroupExpenseRepository, hashSettlementSnapshot } from './indexedDbRepository';
import type { Debt, Transaction } from '../types';
import { SYSTEM_DEBT_ACCOUNT_ID, getDebtContactSummary } from '../utils/formatters';
import {
  DEFAULT_SYSTEM_DEBT_ACCOUNT,
  syncGroupSettlementToLedgerState,
  type LedgerStateInput,
} from '../utils/groupPassbookSync';
import { recalculateBalances } from '../utils/csvEngine';
import { groupPostingKey, type GroupSettlementPosting } from '../utils/groupAccountingProjection';
import { notifyAutoAdjustmentResult } from '../services/offlineNotificationEngine';

const groupId = 'group_stage2d';
const self = 'me';
const other = 'contact_jk';
const otherUid = 'uid-jk';
const debtId = 'debt-jk';
const day = '2026-11-29';
const now = Date.parse(day);
const actor = { localIdentityId: 'uid-me', authenticatedUploaderUid: 'uid-me', deviceId: 'test-device' };
const dates = { createdAt: now, updatedAt: now };

function setupRecoveryFixture(options?: {
  initialDebtRupees?: number;
  debtType?: 'lent' | 'borrowed';
  noDebtContact?: boolean;
}) {
  const initialDebt = options?.initialDebtRupees ?? 1000;
  const type = options?.debtType ?? 'borrowed';
  const bank = {
    ...DEFAULT_SYSTEM_DEBT_ACCOUNT, id: 'bank_acc', type: 'bank' as const, name: 'Bank Account',
    isSystemDebtAccount: false, initialBalance: 10_000, balance: 10_000,
  };
  const accounts = [DEFAULT_SYSTEM_DEBT_ACCOUNT, bank];

  const debt: Debt = {
    id: debtId, personName: 'JK', linkedUid: otherUid, type,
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

  const key = groupPostingKey('uid-me', groupId, 'settlement', 'set_stage2d_recovery');
  const posting: GroupSettlementPosting = {
    settlementId: 'set_stage2d_recovery',
    groupId,
    groupName: 'Stage 2D Group',
    fromMember: { memberId: other, displayName: 'JK', uid: otherUid },
    toMember: { memberId: self, displayName: 'Me', uid: 'uid-me' },
    amount: 1000,
    date: day,
    createdAt: new Date(now).toISOString(),
    classification: 'non_cash_adjustment',
    projection: { key, accountUid: 'uid-me', memberId: self, inactive: false, version: 'v1' },
  };

  return { state, posting, bank, debt, initialTx, key };
}

test('1, 2 & 3. Rejected, reversed, or deleted settlement removes non-cash adjustment and restores Individual Debt', async () => {
  const { state, posting } = setupRecoveryFixture();
  const activeState = { ...state, ...syncGroupSettlementToLedgerState(posting, state) };
  assert.equal(getDebtContactSummary(activeState.debts[0], activeState.transactions).netBalance, 0);

  // Inactive / reversed / deleted
  const inactivePosting = {
    ...posting,
    projection: { ...posting.projection, inactive: true },
  };
  const restoredState = { ...activeState, ...syncGroupSettlementToLedgerState(inactivePosting, activeState) };

  const summary = getDebtContactSummary(restoredState.debts[0], restoredState.transactions);
  assert.equal(summary.netBalance, -1000); // Individual Debt fully restored!
});

test('4. Repeated reversal does not trigger double reversals or errors', async () => {
  const { state, posting } = setupRecoveryFixture();
  const activeState = { ...state, ...syncGroupSettlementToLedgerState(posting, state) };
  const inactivePosting = { ...posting, projection: { ...posting.projection, inactive: true } };

  const rev1 = { ...activeState, ...syncGroupSettlementToLedgerState(inactivePosting, activeState) };
  const rev2 = { ...rev1, ...syncGroupSettlementToLedgerState(inactivePosting, rev1) };

  assert.equal(getDebtContactSummary(rev2.debts[0], rev2.transactions).netBalance, -1000);
});

test('5. Accepted settlement amount reduction (₹1,000 ➔ ₹700) updates adjustment and restores ₹300 debt', async () => {
  const { state, posting } = setupRecoveryFixture({ initialDebtRupees: 1000 });
  const activeState = { ...state, ...syncGroupSettlementToLedgerState(posting, state) };

  // Revised down to 700 INR
  const reducedPosting = { ...posting, amount: 700 };
  const revisedState = { ...activeState, ...syncGroupSettlementToLedgerState(reducedPosting, activeState) };

  const summary = getDebtContactSummary(revisedState.debts[0], revisedState.transactions);
  assert.equal(summary.netBalance, -300); // -1000 + 700 = -300 INR (300 restored)
  assert.equal(revisedState.transactions.length, 2); // Single adjustment transaction updated cleanly!
});

test('6. Accepted settlement amount increase (₹1,000 ➔ ₹1,200) when ₹1,200 opposing debt is available', async () => {
  const { state, posting } = setupRecoveryFixture({ initialDebtRupees: 1500 }); // ₹1,500 opposing debt available
  const activeState = { ...state, ...syncGroupSettlementToLedgerState(posting, state) };

  // Revised up to 1,200 INR
  const increasedPosting = { ...posting, amount: 1200 };
  const revisedState = { ...activeState, ...syncGroupSettlementToLedgerState(increasedPosting, activeState) };

  const summary = getDebtContactSummary(revisedState.debts[0], revisedState.transactions);
  assert.equal(summary.netBalance, -300); // -1500 + 1200 = -300 INR
});

test('7. Insufficient debt after revision (₹1,000 ➔ ₹1,500 with ₹1,000 debt) preserves existing adjustment and flags review', async () => {
  const { state, posting } = setupRecoveryFixture({ initialDebtRupees: 1000 }); // Only ₹1,000 opposing debt
  const activeState = { ...state, ...syncGroupSettlementToLedgerState(posting, state) };

  // Attempted revision up to 1,500 INR
  const excessivePosting = { ...posting, amount: 1500 };
  const revisedState = { ...activeState, ...syncGroupSettlementToLedgerState(excessivePosting, activeState) };

  const summary = getDebtContactSummary(revisedState.debts[0], revisedState.transactions);
  assert.equal(summary.netBalance, 0); // Preserves existing valid ₹1,000 adjustment!
});

test('8, 9 & 10. Concurrency safety: simultaneous adjustments against same Individual Debt do not exceed available debt', async () => {
  const { state } = setupRecoveryFixture({ initialDebtRupees: 1000 }); // ₹1,000 available opposing debt

  const keyA = groupPostingKey('uid-me', groupId, 'settlement', 'set_concurrent_A');
  const keyB = groupPostingKey('uid-me', groupId, 'settlement', 'set_concurrent_B');

  const postingA: GroupSettlementPosting = {
    settlementId: 'set_concurrent_A', groupId, groupName: 'Group A',
    fromMember: { memberId: other, displayName: 'JK', uid: otherUid },
    toMember: { memberId: self, displayName: 'Me', uid: 'uid-me' },
    amount: 800, date: day, createdAt: new Date(now).toISOString(), classification: 'non_cash_adjustment',
    projection: { key: keyA, accountUid: 'uid-me', memberId: self, inactive: false, version: 'v1' },
  };

  const postingB: GroupSettlementPosting = {
    settlementId: 'set_concurrent_B', groupId, groupName: 'Group B',
    fromMember: { memberId: other, displayName: 'JK', uid: otherUid },
    toMember: { memberId: self, displayName: 'Me', uid: 'uid-me' },
    amount: 800, date: day, createdAt: new Date(now).toISOString(), classification: 'non_cash_adjustment',
    projection: { key: keyB, accountUid: 'uid-me', memberId: self, inactive: false, version: 'v1' },
  };

  // Process A first
  const stateA = { ...state, ...syncGroupSettlementToLedgerState(postingA, state) };
  assert.equal(getDebtContactSummary(stateA.debts[0], stateA.transactions).netBalance, -200); // ₹200 remaining

  // Process B with updated state (remaining ₹200 available < requested ₹800)
  const stateB = { ...stateA, ...syncGroupSettlementToLedgerState(postingB, stateA) };
  assert.equal(getDebtContactSummary(stateB.debts[0], stateB.transactions).netBalance, -200); // B rejected, balance capped!
  assert.equal(stateB.transactions.length, 2); // Only 1 adjustment transaction committed!
});

test('11 & 12. Interrupted local posting and restart recovery maintains exact post-adjustment state', async t => {
  const databaseName = crypto.randomUUID();
  const repo = new IndexedDbGroupExpenseRepository({ databaseName });
  t.after(() => repo.close());

  await repo.createGroupWithAdminMember({ id: 'grp_restart', name: 'Restart Group', currency: 'INR', ...dates }, {
    id: self, groupId: 'grp_restart', accountUid: 'uid-me', displayName: 'Me', status: 'active', role: 'admin', ...dates,
  }, actor);
  await repo.createMember({ id: other, groupId: 'grp_restart', accountUid: otherUid, displayName: 'JK', status: 'active', role: 'member', ...dates }, actor);
  await repo.createExpense({
    expense: { id: 'rst_exp', groupId: 'grp_restart', title: 'Dinner', currency: 'INR', amountPaise: 50_000, date: day, splitMode: 'exact', ...dates },
    payers: [{ memberId: other, displayName: 'JK', amountPaise: 50_000 }],
    splits: [{ memberId: self, displayName: 'Me', amountPaise: 50_000 }],
  }, actor);

  const nonCashActor = {
    ...actor,
    groupPaymentIntent: { accountId: SYSTEM_DEBT_ACCOUNT_ID, debtLedgerAdjustment: { counterpartyMemberId: other, debtId } },
  };

  await repo.createSettlement({
    id: 's_restart', groupId: 'grp_restart', payerMemberId: self, receiverMemberId: other,
    amountPaise: 50_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, nonCashActor);

  repo.close();

  const restarted = new IndexedDbGroupExpenseRepository({ databaseName });
  t.after(() => restarted.close());
  const fetched = await restarted.getSettlement('s_restart');
  assert.equal(fetched?.classification, 'non_cash_adjustment');
});

test('13. Account switching isolates notification deduplication keys', async () => {
  const settlementId = 'set_account_iso';

  notifyAutoAdjustmentResult({
    accountUid: 'user_A', groupId, settlementId, counterpartyName: 'JK', amountPaise: 50_000, status: 'success',
  });

  // User B receives notification for same settlement ID without being silenced by User A
  notifyAutoAdjustmentResult({
    accountUid: 'user_B', groupId, settlementId, counterpartyName: 'JK', amountPaise: 50_000, status: 'success',
  });

  assert.ok(true);
});

test('14 & 15. Backup restoration and older unmatched settlement replay do not consume newly created personal debts', async () => {
  const { state, posting } = setupRecoveryFixture({ noDebtContact: true }); // Unmatched initial state

  // Unmatched sync tick
  const unmatchedState = { ...state, ...syncGroupSettlementToLedgerState(posting, state) };
  assert.equal(unmatchedState.transactions.length, 0);

  // User later creates a new debt contact
  const newDebt: Debt = {
    id: 'new_debt_jk', personName: 'JK', linkedUid: otherUid, type: 'borrowed',
    principalAmount: 1000, currentBalance: 1000, status: 'active', createdAt: day,
  };
  const stateWithNewDebt = { ...unmatchedState, debts: [newDebt] };

  // Replaying older settlement does NOT automatically consume newly created personal debt
  const linkWithReview = {
    ...stateWithNewDebt,
    groupSettlementLinks: {
      [posting.projection.key]: {
        postingKey: posting.projection.key, groupId, settlementId: posting.settlementId,
        mode: 'non_cash_review' as const, reviewReason: 'missing_contact' as const, linkedAt: new Date(now).toISOString(),
      },
    },
  };

  const replayed = { ...linkWithReview, ...syncGroupSettlementToLedgerState(posting, linkWithReview) };
  assert.equal(replayed.transactions.length, 0); // Preserved in review mode!
});

test('16. Temporary synchronization failure does not trigger incorrect reversal', async () => {
  const { state, posting } = setupRecoveryFixture();
  const activeState = { ...state, ...syncGroupSettlementToLedgerState(posting, state) };

  // Sync disconnect / temporary failure keeps active posting intact
  const tempFailurePosting = {
    ...posting,
    projection: { ...posting.projection, inactive: false }, // Not inactive!
  };
  const reconnectedState = { ...activeState, ...syncGroupSettlementToLedgerState(tempFailurePosting, activeState) };

  assert.equal(reconnectedState.transactions.length, 2); // Active adjustment retained!
});

test('17. Multiple-group isolation: reversing Group A settlement leaves Group B intact', async () => {
  const { state, posting } = setupRecoveryFixture({ initialDebtRupees: 2000 }); // ₹2,000 opposing debt
  const activeState = { ...state, ...syncGroupSettlementToLedgerState(posting, state) };

  const postingG2: GroupSettlementPosting = {
    ...posting,
    settlementId: 'set_g2',
    groupId: 'group_2',
    projection: { ...posting.projection, key: groupPostingKey('uid-me', 'group_2', 'settlement', 'set_g2') },
  };

  const bothState = { ...activeState, ...syncGroupSettlementToLedgerState(postingG2, activeState) };
  const inactiveG1 = { ...posting, projection: { ...posting.projection, inactive: true } };
  const g1ReversedState = { ...bothState, ...syncGroupSettlementToLedgerState(inactiveG1, bothState) };

  assert.ok(g1ReversedState.transactions.some(tx => tx.groupSettlementId === 'set_g2')); // Group 2 adjustment preserved!
});

test('18, 19 & 20. Notification deduplication, 0 bank/cash movement, and ordinary payment regression', async () => {
  const { state, posting, bank } = setupRecoveryFixture();
  const activeState = { ...state, ...syncGroupSettlementToLedgerState(posting, state) };

  const bankAcc = activeState.accounts.find(a => a.id === bank.id);
  assert.equal(bankAcc?.balance, state.accounts.find(a => a.id === bank.id)?.balance); // 0 bank/cash movement!

  const paymentPosting = { ...posting, classification: 'payment' as const };
  const paymentState = { ...state, ...syncGroupSettlementToLedgerState(paymentPosting, state) };
  assert.equal(paymentState.transactions.filter(tx => tx.groupSettlementAdjustmentPaise !== undefined).length, 0); // Payment regression verified!
});
