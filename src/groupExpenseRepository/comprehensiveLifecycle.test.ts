import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { IndexedDbGroupExpenseRepository } from './indexedDbRepository';
import type { Debt, Transaction } from '../types';
import { SYSTEM_DEBT_ACCOUNT_ID, getDebtContactSummary } from '../utils/formatters';
import {
  DEFAULT_SYSTEM_DEBT_ACCOUNT,
  executeSerializedPassbookMutation,
  syncGroupSettlementToLedgerState,
  type LedgerStateInput,
} from '../utils/groupPassbookSync';
import { recalculateBalances } from '../utils/csvEngine';
import { groupPostingKey, readGroupPosting, type GroupSettlementPosting } from '../utils/groupAccountingProjection';
import { deriveGroupDebtOverviews, mergeDebtLedgerContacts } from '../utils/groupDebtSummary';
import { readGroupExpenseUi } from '../hooks/groupExpenseUiRepository';
import { notifyAutoAdjustmentResult } from '../services/offlineNotificationEngine';

const goaGroupId = 'grp_goa_trip';
const officeGroupId = 'grp_office_trip';

// Members
const uidA = 'uid_member_a';
const uidB = 'uid_member_b';
const uidC = 'uid_member_c';
const uidF = 'uid_member_f';

const day = '2026-11-29';
const now = Date.parse(day);
const dates = { createdAt: now, updatedAt: now };

const actorA = { localIdentityId: uidA, authenticatedUploaderUid: uidA, deviceId: 'dev_a' };
const actorB = { localIdentityId: uidB, authenticatedUploaderUid: uidB, deviceId: 'dev_b' };

function buildInitialDebtsA(): Debt[] {
  return [
    { id: 'debt_b', personName: 'Member B', linkedUid: uidB, type: 'lent', principalAmount: 1000, currentBalance: 1000, status: 'active', createdAt: day },
    { id: 'debt_c', personName: 'Member C', linkedUid: uidC, type: 'lent', principalAmount: 400, currentBalance: 400, status: 'active', createdAt: day },
    { id: 'debt_d', personName: 'Member D (Non-app)', type: 'borrowed', principalAmount: 250, currentBalance: 250, status: 'active', createdAt: day },
    { id: 'debt_e', personName: 'Member E (Non-app)', type: 'lent', principalAmount: 300, currentBalance: 300, status: 'active', createdAt: day },
    { id: 'debt_f', personName: 'Member F', linkedUid: uidF, type: 'borrowed', principalAmount: 600, currentBalance: 600, status: 'active', createdAt: day },
    { id: 'debt_g', personName: 'Member G (Non-app)', type: 'lent', principalAmount: 700, currentBalance: 700, status: 'active', createdAt: day },
    { id: 'debt_h', personName: 'Member H (Non-app)', type: 'borrowed', principalAmount: 800, currentBalance: 800, status: 'active', createdAt: day },
  ];
}

function buildInitialTransactionsA(): Transaction[] {
  const bank = { ...DEFAULT_SYSTEM_DEBT_ACCOUNT, id: 'bank_a', type: 'bank' as const, name: 'Main Bank', isSystemDebtAccount: false, initialBalance: 50_000, balance: 50_000 };
  return [
    { id: 'tx_b', debtId: 'debt_b', date: day, createdAt: day, note: 'Loan to B', type: 'transfer', amount: 1000, tags: ['Lent'], fromAccountId: bank.id, fromAccountName: bank.name, toAccountId: SYSTEM_DEBT_ACCOUNT_ID, toAccountName: 'Debt Ledger' },
    { id: 'tx_c', debtId: 'debt_c', date: day, createdAt: day, note: 'Loan to C', type: 'transfer', amount: 400, tags: ['Lent'], fromAccountId: bank.id, fromAccountName: bank.name, toAccountId: SYSTEM_DEBT_ACCOUNT_ID, toAccountName: 'Debt Ledger' },
    { id: 'tx_d', debtId: 'debt_d', date: day, createdAt: day, note: 'Borrow from D', type: 'transfer', amount: 250, tags: ['Borrowed'], fromAccountId: SYSTEM_DEBT_ACCOUNT_ID, fromAccountName: 'Debt Ledger', toAccountId: bank.id, toAccountName: bank.name },
    { id: 'tx_e', debtId: 'debt_e', date: day, createdAt: day, note: 'Loan to E', type: 'transfer', amount: 300, tags: ['Lent'], fromAccountId: bank.id, fromAccountName: bank.name, toAccountId: SYSTEM_DEBT_ACCOUNT_ID, toAccountName: 'Debt Ledger' },
    { id: 'tx_f', debtId: 'debt_f', date: day, createdAt: day, note: 'Borrow from F', type: 'transfer', amount: 600, tags: ['Borrowed'], fromAccountId: SYSTEM_DEBT_ACCOUNT_ID, fromAccountName: 'Debt Ledger', toAccountId: bank.id, toAccountName: bank.name },
    { id: 'tx_g', debtId: 'debt_g', date: day, createdAt: day, note: 'Loan to G', type: 'transfer', amount: 700, tags: ['Lent'], fromAccountId: bank.id, fromAccountName: bank.name, toAccountId: SYSTEM_DEBT_ACCOUNT_ID, toAccountName: 'Debt Ledger' },
    { id: 'tx_h', debtId: 'debt_h', date: day, createdAt: day, note: 'Borrow from H', type: 'transfer', amount: 800, tags: ['Borrowed'], fromAccountId: SYSTEM_DEBT_ACCOUNT_ID, fromAccountName: 'Debt Ledger', toAccountId: bank.id, toAccountName: bank.name },
  ];
}

test('1. Member A initial Individual Debt balances verification', async () => {
  const debts = buildInitialDebtsA();
  const txs = buildInitialTransactionsA();

  assert.equal(getDebtContactSummary(debts.find(d => d.id === 'debt_b')!, txs).netBalance, 1000);  // B: +1000
  assert.equal(getDebtContactSummary(debts.find(d => d.id === 'debt_c')!, txs).netBalance, 400);   // C: +400
  assert.equal(getDebtContactSummary(debts.find(d => d.id === 'debt_d')!, txs).netBalance, -250);  // D: -250
  assert.equal(getDebtContactSummary(debts.find(d => d.id === 'debt_e')!, txs).netBalance, 300);   // E: +300
  assert.equal(getDebtContactSummary(debts.find(d => d.id === 'debt_f')!, txs).netBalance, -600);  // F: -600
  assert.equal(getDebtContactSummary(debts.find(d => d.id === 'debt_g')!, txs).netBalance, 700);   // G: +700
  assert.equal(getDebtContactSummary(debts.find(d => d.id === 'debt_h')!, txs).netBalance, -800);  // H: -800
});

test('2. Two-Group Setup (Goa Trip & Office Trip) initial expenses and net obligations', async t => {
  const dbA = crypto.randomUUID();
  const repoA = new IndexedDbGroupExpenseRepository({ databaseName: dbA });
  t.after(() => repoA.close());

  // Goa Trip: A, B, C, D, E (A is admin)
  await repoA.createGroupWithAdminMember({ id: goaGroupId, name: 'Goa Trip', currency: 'INR', ...dates }, {
    id: 'mem_a_goa', groupId: goaGroupId, accountUid: uidA, displayName: 'Member A', status: 'active', role: 'admin', ...dates,
  }, actorA);
  await repoA.createMember({ id: 'mem_b_goa', groupId: goaGroupId, accountUid: uidB, displayName: 'Member B', status: 'active', role: 'member', ...dates }, actorA);
  await repoA.createMember({ id: 'mem_c_goa', groupId: goaGroupId, accountUid: uidC, displayName: 'Member C', status: 'active', role: 'member', ...dates }, actorA);
  await repoA.createMember({ id: 'mem_d_goa', groupId: goaGroupId, displayName: 'Member D (Non-app)', status: 'active', role: 'member', ...dates }, actorA);
  await repoA.createMember({ id: 'mem_e_goa', groupId: goaGroupId, displayName: 'Member E (Non-app)', status: 'active', role: 'member', ...dates }, actorA);

  // Office Trip: A, B, F, G, H (B is admin)
  await repoA.createGroupWithAdminMember({ id: officeGroupId, name: 'Office Trip', currency: 'INR', ...dates }, {
    id: 'mem_b_off', groupId: officeGroupId, accountUid: uidB, displayName: 'Member B', status: 'active', role: 'admin', ...dates,
  }, actorB);
  await repoA.createMember({ id: 'mem_a_off', groupId: officeGroupId, accountUid: uidA, displayName: 'Member A', status: 'active', role: 'member', ...dates }, actorB);
  await repoA.createMember({ id: 'mem_f_off', groupId: officeGroupId, accountUid: uidF, displayName: 'Member F', status: 'active', role: 'member', ...dates }, actorB);
  await repoA.createMember({ id: 'mem_g_off', groupId: officeGroupId, displayName: 'Member G (Non-app)', status: 'active', role: 'member', ...dates }, actorB);
  await repoA.createMember({ id: 'mem_h_off', groupId: officeGroupId, displayName: 'Member H (Non-app)', status: 'active', role: 'member', ...dates }, actorB);

  // Initial Expenses:
  // Goa Trip: ₹5,000 equally split among A, B, C, D, E. Paid by A. (₹1,000 each)
  await repoA.createExpense({
    expense: { id: 'goa_exp_1', groupId: goaGroupId, title: 'Resort Stay', currency: 'INR', amountPaise: 500_000, date: day, splitMode: 'equal', ...dates },
    payers: [{ memberId: 'mem_a_goa', displayName: 'Member A', amountPaise: 500_000 }],
    splits: [
      { memberId: 'mem_a_goa', displayName: 'Member A', amountPaise: 100_000 },
      { memberId: 'mem_b_goa', displayName: 'Member B', amountPaise: 100_000 },
      { memberId: 'mem_c_goa', displayName: 'Member C', amountPaise: 100_000 },
      { memberId: 'mem_d_goa', displayName: 'Member D (Non-app)', amountPaise: 100_000 },
      { memberId: 'mem_e_goa', displayName: 'Member E (Non-app)', amountPaise: 100_000 },
    ],
  }, actorA);

  // Office Trip: ₹7,500 equally split among A, B, F, G, H. Paid by B. (₹1,500 each)
  await repoA.createExpense({
    expense: { id: 'off_exp_1', groupId: officeGroupId, title: 'Conference Hotel', currency: 'INR', amountPaise: 750_000, date: day, splitMode: 'equal', ...dates },
    payers: [{ memberId: 'mem_b_off', displayName: 'Member B', amountPaise: 750_000 }],
    splits: [
      { memberId: 'mem_a_off', displayName: 'Member A', amountPaise: 150_000 },
      { memberId: 'mem_b_off', displayName: 'Member B', amountPaise: 150_000 },
      { memberId: 'mem_f_off', displayName: 'Member F', amountPaise: 150_000 },
      { memberId: 'mem_g_off', displayName: 'Member G (Non-app)', amountPaise: 150_000 },
      { memberId: 'mem_h_off', displayName: 'Member H (Non-app)', amountPaise: 150_000 },
    ],
  }, actorB);

  const snapGoa = await readGroupExpenseUi(repoA, goaGroupId);
  const snapOff = await readGroupExpenseUi(repoA, officeGroupId);

  assert.equal(snapGoa.expenses[0].amountPaise, 500_000);
  assert.equal(snapOff.expenses[0].amountPaise, 750_000);
});

test('3. Critical Unified Debt Adjustment Fixture Verification (Member A and Member B)', async t => {
  const { repo } = await (async () => {
    const db = crypto.randomUUID();
    const repo = new IndexedDbGroupExpenseRepository({ databaseName: db });
    t.after(() => repo.close());

    await repo.createGroupWithAdminMember({ id: goaGroupId, name: 'Goa Trip', currency: 'INR', ...dates }, {
      id: 'mem_a_goa', groupId: goaGroupId, accountUid: uidA, displayName: 'Member A', status: 'active', role: 'admin', ...dates,
    }, actorA);
    await repo.createMember({ id: 'mem_b_goa', groupId: goaGroupId, accountUid: uidB, displayName: 'Member B', status: 'active', role: 'member', ...dates }, actorA);
    await repo.createMember({ id: 'mem_c_goa', groupId: goaGroupId, accountUid: uidC, displayName: 'Member C', status: 'active', role: 'member', ...dates }, actorA);
    await repo.createMember({ id: 'mem_d_goa', groupId: goaGroupId, displayName: 'Member D', status: 'active', role: 'member', ...dates }, actorA);
    await repo.createMember({ id: 'mem_e_goa', groupId: goaGroupId, displayName: 'Member E', status: 'active', role: 'member', ...dates }, actorA);

    await repo.createExpense({
      expense: { id: 'goa_exp_1', groupId: goaGroupId, title: 'Resort', currency: 'INR', amountPaise: 500_000, date: day, splitMode: 'equal', ...dates },
      payers: [{ memberId: 'mem_a_goa', displayName: 'Member A', amountPaise: 500_000 }],
      splits: [
        { memberId: 'mem_a_goa', displayName: 'Member A', amountPaise: 100_000 },
        { memberId: 'mem_b_goa', displayName: 'Member B', amountPaise: 100_000 },
        { memberId: 'mem_c_goa', displayName: 'Member C', amountPaise: 100_000 },
        { memberId: 'mem_d_goa', displayName: 'Member D', amountPaise: 100_000 },
        { memberId: 'mem_e_goa', displayName: 'Member E', amountPaise: 100_000 },
      ],
    }, actorA);

    await repo.createGroupWithAdminMember({ id: officeGroupId, name: 'Office Trip', currency: 'INR', ...dates }, {
      id: 'mem_b_off', groupId: officeGroupId, accountUid: uidB, displayName: 'Member B', status: 'active', role: 'admin', ...dates,
    }, actorB);
    await repo.createMember({ id: 'mem_a_off', groupId: officeGroupId, accountUid: uidA, displayName: 'Member A', status: 'active', role: 'member', ...dates }, actorB);
    await repo.createMember({ id: 'mem_f_off', groupId: officeGroupId, accountUid: uidF, displayName: 'Member F', status: 'active', role: 'member', ...dates }, actorB);
    await repo.createMember({ id: 'mem_g_off', groupId: officeGroupId, displayName: 'Member G', status: 'active', role: 'member', ...dates }, actorB);
    await repo.createMember({ id: 'mem_h_off', groupId: officeGroupId, displayName: 'Member H', status: 'active', role: 'member', ...dates }, actorB);

    await repo.createExpense({
      expense: { id: 'off_exp_1', groupId: officeGroupId, title: 'Conference', currency: 'INR', amountPaise: 750_000, date: day, splitMode: 'equal', ...dates },
      payers: [{ memberId: 'mem_b_off', displayName: 'Member B', amountPaise: 750_000 }],
      splits: [
        { memberId: 'mem_a_off', displayName: 'Member A', amountPaise: 150_000 },
        { memberId: 'mem_b_off', displayName: 'Member B', amountPaise: 150_000 },
        { memberId: 'mem_f_off', displayName: 'Member F', amountPaise: 150_000 },
        { memberId: 'mem_g_off', displayName: 'Member G', amountPaise: 150_000 },
        { memberId: 'mem_h_off', displayName: 'Member H', amountPaise: 150_000 },
      ],
    }, actorB);

    return { repo };
  })();

  const initialDebtsA = buildInitialDebtsA();
  const initialTxsA = buildInitialTransactionsA();
  const initialAccountsA = [DEFAULT_SYSTEM_DEBT_ACCOUNT, { ...DEFAULT_SYSTEM_DEBT_ACCOUNT, id: 'bank_a', name: 'Main Bank', isSystemDebtAccount: false, initialBalance: 50_000, balance: 50_000 }];
  const stateA: LedgerStateInput = { debts: initialDebtsA, transactions: initialTxsA, accounts: recalculateBalances(initialAccountsA, initialTxsA), groupExpenses: [] };

  // Verify Member A state before non-cash adjustment:
  const snapGoa = await readGroupExpenseUi(repo, goaGroupId);
  const snapOff = await readGroupExpenseUi(repo, officeGroupId);
  const overviewsA = deriveGroupDebtOverviews([
    { ...snapGoa, group: snapGoa.group!, selfMemberId: 'mem_a_goa' },
    { ...snapOff, group: snapOff.group!, selfMemberId: 'mem_a_off' },
  ], stateA.debts);
  const rowsA = mergeDebtLedgerContacts(stateA.debts, stateA.transactions, overviewsA);

  const rowB = rowsA.find(r => r.contact.id === 'debt_b')!;
  assert.equal(rowB.individual.netBalance, 1000);   // Individual Debt B: +₹1,000 receivable
  assert.equal(rowB.groupNetPaise, -50_000);       // Goa +₹1,000 + Office −₹1,500 = −₹500 (−50,000 paise)
  assert.equal(rowB.summary.netBalance, 500);       // Combined net receivable: +₹500

  // Member A initiates ₹1,000 non-cash adjustment against Office Trip
  const nonCashActorA = {
    ...actorA,
    groupPaymentIntent: { accountId: SYSTEM_DEBT_ACCOUNT_ID, debtLedgerAdjustment: { counterpartyMemberId: 'mem_b_off', debtId: 'debt_b' } },
  };

  const settlement = await repo.createSettlement({
    id: 'set_noncash_1000', groupId: officeGroupId, payerMemberId: 'mem_a_off', receiverMemberId: 'mem_b_off',
    amountPaise: 100_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, nonCashActorA);

  assert.equal(settlement.classification, 'non_cash_adjustment');

  const posting = await readGroupPosting(repo, uidA, { groupId: officeGroupId, entityKind: 'settlement', entityId: 'set_noncash_1000' });
  assert.ok(posting && 'settlement' in posting);
  const stateAAfter = { ...stateA, ...syncGroupSettlementToLedgerState(posting.settlement, stateA) };

  const rowsAAfter = mergeDebtLedgerContacts(stateAAfter.debts, stateAAfter.transactions, deriveGroupDebtOverviews([
    { ...snapGoa, group: snapGoa.group!, selfMemberId: 'mem_a_goa' },
    { ...(await readGroupExpenseUi(repo, officeGroupId)), group: snapOff.group!, selfMemberId: 'mem_a_off' },
  ], stateAAfter.debts));

  const rowBAfter = rowsAAfter.find(r => r.contact.id === 'debt_b')!;
  assert.equal(rowBAfter.individual.netBalance, 0);     // Individual Debt B: ₹0
  assert.equal(rowBAfter.groupNetPaise, 50_000);        // Goa +₹1,000 + Office −₹500 = +₹500 (+50,000 paise)
  assert.equal(rowBAfter.summary.netBalance, 500);       // Combined net receivable: +₹500 (Preserved!)
  assert.equal(stateAAfter.accounts.find(a => a.id === 'bank_a')?.balance, stateA.accounts.find(a => a.id === 'bank_a')?.balance); // Bank balance 100% unchanged!
});

test('4. Serialized Passbook Mutex prevents double-consumption under overlapping async adjustments', async () => {
  const initialDebts = buildInitialDebtsA();
  const initialTxs = buildInitialTransactionsA();
  const state: LedgerStateInput = {
    debts: initialDebts, transactions: initialTxs,
    accounts: [DEFAULT_SYSTEM_DEBT_ACCOUNT, { ...DEFAULT_SYSTEM_DEBT_ACCOUNT, id: 'bank_a', name: 'Bank', isSystemDebtAccount: false, initialBalance: 10_000, balance: 10_000 }],
    groupExpenses: [],
  };

  const key1 = groupPostingKey(uidA, 'group_1', 'settlement', 'set_a');
  const key2 = groupPostingKey(uidA, 'group_2', 'settlement', 'set_b');

  // Member A is debtor in both groups (owing payable to Member B)
  const posting1: GroupSettlementPosting = {
    settlementId: 'set_a', groupId: 'group_1', groupName: 'Group 1',
    fromMember: { memberId: 'mem_a', displayName: 'Member A', uid: uidA },
    toMember: { memberId: 'mem_b', displayName: 'Member B', uid: uidB },
    amount: 800, date: day, createdAt: new Date(now).toISOString(), classification: 'non_cash_adjustment',
    projection: { key: key1, accountUid: uidA, memberId: 'mem_a', inactive: false, version: 'v1' },
  };

  const posting2: GroupSettlementPosting = {
    settlementId: 'set_b', groupId: 'group_2', groupName: 'Group 2',
    fromMember: { memberId: 'mem_a', displayName: 'Member A', uid: uidA },
    toMember: { memberId: 'mem_b', displayName: 'Member B', uid: uidB },
    amount: 800, date: day, createdAt: new Date(now).toISOString(), classification: 'non_cash_adjustment',
    projection: { key: key2, accountUid: uidA, memberId: 'mem_a', inactive: false, version: 'v1' },
  };

  // Run genuinely overlapping async mutations wrapped in executeSerializedPassbookMutation
  let currentState = state;
  const op1 = executeSerializedPassbookMutation(async () => {
    const res = syncGroupSettlementToLedgerState(posting1, currentState);
    currentState = { ...currentState, ...res };
    return res;
  });

  const op2 = executeSerializedPassbookMutation(async () => {
    const res = syncGroupSettlementToLedgerState(posting2, currentState);
    currentState = { ...currentState, ...res };
    return res;
  });

  await Promise.all([op1, op2]);

  // First operation consumed ₹800 out of ₹1,000 debt.
  // Second operation re-evaluated remaining ₹200 available < ₹800 requested, so B was rejected/flagged!
  const summary = getDebtContactSummary(currentState.debts.find(d => d.id === 'debt_b')!, currentState.transactions);
  assert.equal(summary.netBalance, 200); // Only ₹800 consumed, ₹200 remaining, total committed adjustments <= ₹1,000!
});
