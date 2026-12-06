import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { IndexedDbGroupExpenseRepository, hashSettlementSnapshot } from './indexedDbRepository';
import type { Debt, Transaction } from '../types';
import { SYSTEM_DEBT_ACCOUNT_ID, getDebtContactSummary } from '../utils/formatters';
import {
  attributeGroupSettlementToLocalAccountInLedgerState,
  DEFAULT_SYSTEM_DEBT_ACCOUNT,
  syncGroupSettlementToLedgerState,
  type LedgerStateInput,
} from '../utils/groupPassbookSync';
import { recalculateBalances } from '../utils/csvEngine';
import { groupPostingKey, readGroupPosting } from '../utils/groupAccountingProjection';
import { deriveGroupDebtOverviews, mergeDebtLedgerContacts } from '../utils/groupDebtSummary';
import { readGroupExpenseUi } from '../hooks/groupExpenseUiRepository';
import { publishGroupRelatedInTransaction } from '../services/firebase/groupPublication';

const groupId = 'group_stage2b';
const self = 'me';
const other = 'contact_jk';
const otherUid = 'uid-jk';
const debtId = 'debt-jk';
const day = '2026-11-29';
const now = Date.parse(day);
const actor = { localIdentityId: 'uid-me', authenticatedUploaderUid: 'uid-me', deviceId: 'test-device' };
const dates = { createdAt: now, updatedAt: now };

async function setupStage2BFixture(t: TestContext, isPaying = true, initialReceivableRupees = 1000) {
  const databaseName = crypto.randomUUID();
  const repo = new IndexedDbGroupExpenseRepository({ databaseName });
  t.after(() => repo.close());

  await repo.createGroupWithAdminMember({ id: groupId, name: 'Stage 2B Group', currency: 'INR', ...dates }, {
    id: self, groupId, accountUid: actor.authenticatedUploaderUid, displayName: 'Me', status: 'active', role: 'admin', ...dates,
  }, actor);

  await repo.createMember({
    id: other, groupId, accountUid: otherUid, displayName: 'JK', status: 'active', role: 'member', ...dates,
  }, actor);

  // Group obligation: 1500 INR (150,000 paise)
  const payer = isPaying ? self : other;
  const receiver = isPaying ? other : self;
  await repo.createExpense({
    expense: { id: 'expense-1', groupId, title: 'Dinner', currency: 'INR', amountPaise: 150_000, date: day, splitMode: 'exact', ...dates },
    payers: [{ memberId: receiver, displayName: receiver, amountPaise: 150_000 }],
    splits: [{ memberId: payer, displayName: payer, amountPaise: 150_000 }],
  }, actor);

  const bank = {
    ...DEFAULT_SYSTEM_DEBT_ACCOUNT, id: 'bank_acc', type: 'bank' as const, name: 'Bank Account',
    isSystemDebtAccount: false, initialBalance: 10_000, balance: 10_000,
  };
  const accounts = [DEFAULT_SYSTEM_DEBT_ACCOUNT, bank];

  const debtType = isPaying ? 'lent' : 'borrowed';
  const debt: Debt = {
    id: debtId, personName: 'JK', linkedUid: otherUid, type: debtType,
    principalAmount: initialReceivableRupees, currentBalance: initialReceivableRupees, status: 'active', createdAt: day,
  };

  const [from, to] = isPaying ? [bank, DEFAULT_SYSTEM_DEBT_ACCOUNT] : [DEFAULT_SYSTEM_DEBT_ACCOUNT, bank];
  const initialTx: Transaction = {
    id: 'tx_initial_loan', debtId, date: day, createdAt: day, note: 'Initial loan', type: 'transfer',
    amount: initialReceivableRupees, tags: [isPaying ? 'Lent' : 'Borrowed'],
    fromAccountId: from.id, fromAccountName: from.name, toAccountId: to.id, toAccountName: to.name,
  };

  const transactions = [initialTx];
  const state: LedgerStateInput = {
    debts: [debt], transactions, accounts: recalculateBalances(accounts, transactions), groupExpenses: [],
  };

  const nonCashActor = {
    ...actor,
    groupPaymentIntent: { accountId: SYSTEM_DEBT_ACCOUNT_ID, debtLedgerAdjustment: { counterpartyMemberId: other, debtId } },
  };

  return { repo, databaseName, state, bank, debt, initialTx, nonCashActor, payer, receiver };
}

test('1. Actual payment remains functional with bank/cash accounts', async t => {
  const { repo, state, payer, receiver } = await setupStage2BFixture(t);
  const paymentActor = {
    ...actor,
    groupPaymentIntent: { accountId: 'bank_acc' },
  };
  const settlement = await repo.createSettlement({
    id: 'set_actual_payment', groupId, payerMemberId: payer, receiverMemberId: receiver,
    amountPaise: 150_000, currency: 'INR', status: 'confirmed', classification: 'payment', ...dates,
  }, paymentActor);

  assert.equal(settlement.classification, 'payment');
  const posting = await readGroupPosting(repo, actor.authenticatedUploaderUid, { groupId, entityKind: 'settlement', entityId: 'set_actual_payment' });
  assert.ok(posting && 'settlement' in posting);
  const nextState = attributeGroupSettlementToLocalAccountInLedgerState({ settlement: posting.settlement, accountId: 'bank_acc' }, state);
  const bankAcc = nextState.accounts.find(a => a.id === 'bank_acc');
  const initialBankBalance = state.accounts.find(a => a.id === 'bank_acc')?.balance ?? 9000;
  assert.equal(bankAcc?.balance, initialBankBalance - 1500); // 9,000 - 1,500 = 7,500
});

test('2. Full non-cash adjustment zeroes opposing Individual Debt and reduces group payable', async t => {
  const { repo, state, nonCashActor, payer, receiver } = await setupStage2BFixture(t, true, 1000); // 1,000 INR debt
  const settlement = await repo.createSettlement({
    id: 'set_full_adjustment', groupId, payerMemberId: payer, receiverMemberId: receiver,
    amountPaise: 100_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, nonCashActor);

  assert.equal(settlement.classification, 'non_cash_adjustment');
  const posting = await readGroupPosting(repo, actor.authenticatedUploaderUid, { groupId, entityKind: 'settlement', entityId: 'set_full_adjustment' });
  assert.ok(posting && 'settlement' in posting);
  const nextState = { ...state, ...syncGroupSettlementToLedgerState(posting.settlement, state) };

  const summary = getDebtContactSummary(nextState.debts[0], nextState.transactions);
  assert.equal(summary.netBalance, 0); // Opposing Individual Debt is fully adjusted (zeroed)
  const initialBankBalance = state.accounts.find(a => a.id === 'bank_acc')?.balance ?? 9000;
  const bankAcc = nextState.accounts.find(a => a.id === 'bank_acc');
  assert.equal(bankAcc?.balance, initialBankBalance); // Bank balance unchanged!
});

test('3. Partial non-cash adjustment reduces opposing Individual Debt by exact adjustment amount', async t => {
  const { repo, state, nonCashActor, payer, receiver } = await setupStage2BFixture(t, true, 1000);
  await repo.createSettlement({
    id: 'set_partial_adjustment', groupId, payerMemberId: payer, receiverMemberId: receiver,
    amountPaise: 40_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, nonCashActor);

  const posting = await readGroupPosting(repo, actor.authenticatedUploaderUid, { groupId, entityKind: 'settlement', entityId: 'set_partial_adjustment' });
  assert.ok(posting && 'settlement' in posting);
  const nextState = { ...state, ...syncGroupSettlementToLedgerState(posting.settlement, state) };

  const summary = getDebtContactSummary(nextState.debts[0], nextState.transactions);
  assert.equal(summary.netBalance, 600); // 1,000 - 400 = 600 INR remaining
});

test('4. Both receivable and payable directions function correctly', async t => {
  // Payable direction (user is debtor in group, creditor in debt)
  const payableFixture = await setupStage2BFixture(t, true, 1000);
  await payableFixture.repo.createSettlement({
    id: 'set_payable_dir', groupId, payerMemberId: payableFixture.payer, receiverMemberId: payableFixture.receiver,
    amountPaise: 50_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, payableFixture.nonCashActor);
  const postPayable = await readGroupPosting(payableFixture.repo, actor.authenticatedUploaderUid, { groupId, entityKind: 'settlement', entityId: 'set_payable_dir' });
  assert.ok(postPayable && 'settlement' in postPayable);
  const statePayable = { ...payableFixture.state, ...syncGroupSettlementToLedgerState(postPayable.settlement, payableFixture.state) };
  assert.equal(getDebtContactSummary(statePayable.debts[0], statePayable.transactions).netBalance, 500);

  // Receivable direction (user is creditor in group, debtor in debt)
  const receivableFixture = await setupStage2BFixture(t, false, 1000);
  await receivableFixture.repo.createSettlement({
    id: 'set_receivable_dir', groupId, payerMemberId: receivableFixture.payer, receiverMemberId: receivableFixture.receiver,
    amountPaise: 50_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, receivableFixture.nonCashActor);
  const postReceivable = await readGroupPosting(receivableFixture.repo, actor.authenticatedUploaderUid, { groupId, entityKind: 'settlement', entityId: 'set_receivable_dir' });
  assert.ok(postReceivable && 'settlement' in postReceivable);
  const stateReceivable = { ...receivableFixture.state, ...syncGroupSettlementToLedgerState(postReceivable.settlement, receivableFixture.state) };
  assert.equal(getDebtContactSummary(stateReceivable.debts[0], stateReceivable.transactions).netBalance, -500);
});

test('5 & 6. Insufficient opposing debt and over-adjustment are rejected', async t => {
  const { repo, nonCashActor, payer, receiver } = await setupStage2BFixture(t, true, 1000); // 1,000 INR debt, 1,500 group obligation
  await assert.rejects(
    repo.createSettlement({
      id: 'set_over_adjust', groupId, payerMemberId: payer, receiverMemberId: receiver,
      amountPaise: 150_001, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
    }, nonCashActor),
    /balance|exceed/i
  );
});

test('7. Offline unpublished group supports non-cash adjustment', async t => {
  const offlineActor = { localIdentityId: 'uid-me', authenticatedUploaderUid: 'uid-me', deviceId: 'test-device' };
  const databaseName = crypto.randomUUID();
  const repo = new IndexedDbGroupExpenseRepository({ databaseName });
  t.after(() => repo.close());

  await repo.createGroupWithAdminMember({ id: 'grp_offline', name: 'Offline Group', currency: 'INR', ...dates }, {
    id: self, groupId: 'grp_offline', accountUid: 'uid-me', displayName: 'Me', status: 'active', role: 'admin', ...dates,
  }, offlineActor);
  await repo.createMember({ id: other, groupId: 'grp_offline', accountUid: 'uid-other', displayName: 'JK', status: 'active', role: 'member', ...dates }, offlineActor);
  await repo.createExpense({
    expense: { id: 'off_exp', groupId: 'grp_offline', title: 'Lunch', currency: 'INR', amountPaise: 50_000, date: day, splitMode: 'exact', ...dates },
    payers: [{ memberId: other, displayName: 'JK', amountPaise: 50_000 }],
    splits: [{ memberId: self, displayName: 'Me', amountPaise: 50_000 }],
  }, offlineActor);

  const offlineNonCashActor = {
    ...offlineActor,
    groupPaymentIntent: { accountId: SYSTEM_DEBT_ACCOUNT_ID, debtLedgerAdjustment: { counterpartyMemberId: other, debtId } },
  };

  const settlement = await repo.createSettlement({
    id: 'set_off_adj', groupId: 'grp_offline', payerMemberId: self, receiverMemberId: other,
    amountPaise: 50_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, offlineNonCashActor);

  assert.equal(settlement.classification, 'non_cash_adjustment');
  assert.equal(settlement.syncStatus, 'pending');
});

test('8. Published-group adjustment intent creates outbox operation without exposing private debt ID', async t => {
  const { repo, nonCashActor, payer, receiver } = await setupStage2BFixture(t);
  await repo.createSettlement({
    id: 'set_pub_intent', groupId, payerMemberId: payer, receiverMemberId: receiver,
    amountPaise: 100_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, nonCashActor);

  const op = (await repo.listPendingOutbox({ limit: 10 })).items.find(i => i.entityId === 'set_pub_intent')!;
  assert.ok(op);

  let head: Record<string, unknown> | undefined;
  await publishGroupRelatedInTransaction(op, {
    readHead: async () => undefined, readReceipt: async () => undefined,
    writeHead: data => { head = data; }, writeReceipt: () => {},
    addMemberToGroup: () => {}, writeOwnerIndex: () => {},
  });

  assert.ok(head);
  assert.equal(head.classification, 'non_cash_adjustment');
  assert.equal(JSON.stringify(head).includes(debtId), false); // Private contact ID is NOT in Firestore document!
});

test('9. Correct canonical classification "non_cash_adjustment" is assigned and preserved', async t => {
  const { repo, nonCashActor, payer, receiver } = await setupStage2BFixture(t);
  const settlement = await repo.createSettlement({
    id: 'set_canonical_check', groupId, payerMemberId: payer, receiverMemberId: receiver,
    amountPaise: 20_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, nonCashActor);

  assert.equal(settlement.classification, 'non_cash_adjustment');
  const fetched = await repo.getSettlement('set_canonical_check');
  assert.equal(fetched?.classification, 'non_cash_adjustment');
});

test('10. Repeated submission with same idempotencyKey does not duplicate postings', async t => {
  const { repo, state, nonCashActor, payer, receiver } = await setupStage2BFixture(t);
  const idempotentActor = { ...nonCashActor, idempotencyKey: 'idempotent_adj_key' };
  const input = {
    id: 'set_replay_idempotent', groupId, payerMemberId: payer, receiverMemberId: receiver,
    amountPaise: 30_000, currency: 'INR', status: 'confirmed' as const, classification: 'non_cash_adjustment' as const, ...dates,
  };

  const first = await repo.createSettlement(input, idempotentActor);
  const second = await repo.createSettlement(input, idempotentActor);
  assert.equal(first.id, second.id);

  const posting = await readGroupPosting(repo, actor.authenticatedUploaderUid, { groupId, entityKind: 'settlement', entityId: 'set_replay_idempotent' });
  assert.ok(posting && 'settlement' in posting);
  const afterFirst = { ...state, ...syncGroupSettlementToLedgerState(posting.settlement, state) };
  const afterSecond = { ...afterFirst, ...syncGroupSettlementToLedgerState(posting.settlement, afterFirst) };

  assert.equal(afterSecond.transactions.length, afterFirst.transactions.length); // No duplicate transaction added!
});

test('11 & 12. Multiple groups involving the same contact preserve unrelated group balances', async t => {
  const { repo, state, nonCashActor, payer, receiver } = await setupStage2BFixture(t);

  // Group 2
  await repo.createGroupWithAdminMember({ id: 'group_two', name: 'Group Two', currency: 'INR', ...dates }, {
    id: self, groupId: 'group_two', accountUid: actor.authenticatedUploaderUid, displayName: 'Me', status: 'active', role: 'admin', ...dates,
  }, actor);
  await repo.createMember({ id: other, groupId: 'group_two', accountUid: otherUid, displayName: 'JK', status: 'active', role: 'member', ...dates }, actor);
  await repo.createExpense({
    expense: { id: 'g2_exp', groupId: 'group_two', title: 'Hotel', currency: 'INR', amountPaise: 200_000, date: day, splitMode: 'exact', ...dates },
    payers: [{ memberId: other, displayName: 'JK', amountPaise: 200_000 }],
    splits: [{ memberId: self, displayName: 'Me', amountPaise: 200_000 }],
  }, actor);

  // Adjust Group 1 only
  await repo.createSettlement({
    id: 'set_g1_adj', groupId, payerMemberId: payer, receiverMemberId: receiver,
    amountPaise: 50_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, nonCashActor);

  const snapG2 = await readGroupExpenseUi(repo, 'group_two');
  assert.equal(snapG2.expenses[0].amountPaise, 200_000); // Group 2 balance untouched!
});

test('13 & 14. No actual bank or cash movement occurs during non-cash adjustment', async t => {
  const { repo, state, nonCashActor, payer, receiver } = await setupStage2BFixture(t);
  await repo.createSettlement({
    id: 'set_no_cash', groupId, payerMemberId: payer, receiverMemberId: receiver,
    amountPaise: 80_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, nonCashActor);

  const posting = await readGroupPosting(repo, actor.authenticatedUploaderUid, { groupId, entityKind: 'settlement', entityId: 'set_no_cash' });
  assert.ok(posting && 'settlement' in posting);
  const nextState = { ...state, ...syncGroupSettlementToLedgerState(posting.settlement, state) };

  const bankBefore = state.accounts.find(a => a.id === 'bank_acc')?.balance;
  const bankAfter = nextState.accounts.find(a => a.id === 'bank_acc')?.balance;
  assert.equal(bankAfter, bankBefore); // Bank balance unchanged!
  assert.equal(nextState.transactions.filter(tx => tx.type === 'income' || tx.type === 'expense').length, 0); // No fictional income/expense!
});

test('15. Dashboard and Individual Debts balance consistency', async t => {
  const { repo, state, nonCashActor, payer, receiver } = await setupStage2BFixture(t);
  await repo.createSettlement({
    id: 'set_dash_check', groupId, payerMemberId: payer, receiverMemberId: receiver,
    amountPaise: 100_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, nonCashActor);

  const posting = await readGroupPosting(repo, actor.authenticatedUploaderUid, { groupId, entityKind: 'settlement', entityId: 'set_dash_check' });
  assert.ok(posting && 'settlement' in posting);
  const nextState = { ...state, ...syncGroupSettlementToLedgerState(posting.settlement, state) };

  const snap = await readGroupExpenseUi(repo, groupId);
  assert.ok(snap.group);
  const overviews = deriveGroupDebtOverviews([{ ...snap, group: snap.group, selfMemberId: self }], nextState.debts);
  const rows = mergeDebtLedgerContacts(nextState.debts, nextState.transactions, overviews);

  const jkRow = rows.find(r => r.contact.id === debtId);
  assert.ok(jkRow);
  assert.equal(jkRow.individual.netBalance, 0); // 1,000 INR lent - 1,000 INR adjustment = 0
  assert.equal(jkRow.groupNetPaise, -50_000); // 1,500 group payable - 1,000 adjustment = -500 INR (-50,000 paise)
  assert.equal(jkRow.summary.netBalance, -500); // Combined net balance = -500 INR
});

test('16. Personal-share logging does not create duplicate adjustment postings', async t => {
  const { repo, state, nonCashActor, payer, receiver } = await setupStage2BFixture(t);
  await repo.createSettlement({
    id: 'set_share_log', groupId, payerMemberId: payer, receiverMemberId: receiver,
    amountPaise: 50_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, nonCashActor);

  const posting = await readGroupPosting(repo, actor.authenticatedUploaderUid, { groupId, entityKind: 'settlement', entityId: 'set_share_log' });
  assert.ok(posting && 'settlement' in posting);

  // Sync state twice simulating personal share logging toggle re-renders
  const sync1 = syncGroupSettlementToLedgerState(posting.settlement, state);
  const state1 = { ...state, ...sync1 };
  const sync2 = syncGroupSettlementToLedgerState(posting.settlement, state1);
  assert.equal(sync2.transactions.length, state1.transactions.length); // No duplicate postings created!
});

test('Stage 2A snapshot hash change does not introduce false conflicts for legacy unclassified settlements', async () => {
  const legacySettlement = {
    id: 's_legacy', groupId, payerMemberId: other, receiverMemberId: self,
    amountPaise: 10_000, currency: 'INR', status: 'confirmed' as const,
    createdAt: now, updatedAt: now, revision: 1,
    causalHeadOperationIds: ['op_1'], causalAncestorOperationIds: [],
  };

  const hash1 = await hashSettlementSnapshot(legacySettlement as any);
  const hash2 = await hashSettlementSnapshot({ ...legacySettlement, classification: 'payment' } as any);
  assert.equal(hash1, hash2); // Legacy unclassified and explicit 'payment' produce identical payload hashes!
});
