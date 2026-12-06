import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { IndexedDbGroupExpenseRepository } from '../groupExpenseRepository/indexedDbRepository';
import { readGroupExpenseUi } from '../hooks/groupExpenseUiRepository';
import { decodeSettlementDocument, publishGroupRelatedInTransaction } from '../services/firebase/groupPublication';
import type { Debt, Transaction } from '../types';
import { SYSTEM_DEBT_ACCOUNT_ID } from './formatters';
import { groupPostingKey, readGroupPosting } from './groupAccountingProjection';
import { resolveGroupDebtContact } from './groupDebtContact';
import { deriveGroupDebtOverviews, mergeDebtLedgerContacts } from './groupDebtSummary';
import {
  attributeGroupSettlementToLocalAccountInLedgerState, DEFAULT_SYSTEM_DEBT_ACCOUNT,
  syncGroupSettlementToLedgerState, type LedgerStateInput,
} from './groupPassbookSync';
import { recalculateBalances } from './csvEngine';
import { generateContactStatementHTML } from './debtsReportEngine';
import { getOrdinaryTransactionIssue, planTransactionEdit } from './transactionIntegrity';

const groupId = 'food';
const self = 'me';
const other = 'jk';
const day = '2026-11-26';
const now = Date.parse(day);
const actor = { localIdentityId: 'uid-me', authenticatedUploaderUid: 'uid-me', deviceId: 'test' };
const otherUid = 'uid-jk';
const debtId = 'contact-jk';
const dates = { createdAt: now, updatedAt: now };
const postingChange = { groupId, entityKind: 'settlement', entityId: 'settlement' } as const;
const worker = { owner: 'test-worker', leaseMs: 30_000, limit: 100 };

async function fixture(t: TestContext, isPaying = true, legacy = false) {
  const databaseName = crypto.randomUUID();
  const repo = new IndexedDbGroupExpenseRepository({ databaseName });
  t.after(() => repo.close());
  await repo.createGroupWithAdminMember({ id: groupId, name: 'Group Food', currency: 'INR', ...dates }, {
    id: self, groupId, accountUid: actor.authenticatedUploaderUid, displayName: 'Me', status: 'active', role: 'admin', ...dates,
  }, actor);
  await repo.createMember({
    id: other, groupId, accountUid: otherUid, displayName: 'JK', status: 'active', role: 'member', ...dates,
  }, actor);
  const payer = isPaying ? self : other;
  const receiver = isPaying ? other : self;
  await repo.createExpense({
    expense: { id: 'food-expense', groupId, title: 'Dinner', currency: 'INR', amountPaise: 150_000, date: day, splitMode: 'exact', ...dates },
    payers: [{ memberId: receiver, displayName: receiver, amountPaise: 150_000 }],
    splits: [{ memberId: payer, displayName: payer, amountPaise: 150_000 }],
  }, actor);
  const debt: Debt = {
    id: debtId, personName: 'JK', linkedUid: otherUid, type: isPaying ? 'lent' : 'borrowed',
    principalAmount: 1_000, currentBalance: 1_000, status: 'active', createdAt: day,
  };
  const bank = { ...DEFAULT_SYSTEM_DEBT_ACCOUNT, id: 'bank', type: 'bank' as const, name: 'Bank',
    isSystemDebtAccount: false, initialBalance: 10_000, balance: 10_000 };
  const accounts = [DEFAULT_SYSTEM_DEBT_ACCOUNT, bank];
  const [from, to] = isPaying ? [bank, DEFAULT_SYSTEM_DEBT_ACCOUNT] : [DEFAULT_SYSTEM_DEBT_ACCOUNT, bank];
  const original: Transaction = {
    id: 'original', debtId, date: day, createdAt: day, note: 'Original loan', type: 'transfer', amount: 1_000,
    tags: [isPaying ? 'Lent' : 'Borrowed'], fromAccountId: from.id, fromAccountName: from.name,
    toAccountId: to.id, toAccountName: to.name,
  };
  const transactions = legacy ? [] : [original];
  const state: LedgerStateInput = { debts: [debt], transactions, accounts: recalculateBalances(accounts, transactions), groupExpenses: [] };
  const paymentActor = {
    ...actor, idempotencyKey: postingChange.entityId,
    groupPaymentIntent: { accountId: SYSTEM_DEBT_ACCOUNT_ID, debtLedgerAdjustment: { counterpartyMemberId: other, debtId } },
  };
  const settlement = (amountPaise: number) => ({
    id: postingChange.entityId, groupId, payerMemberId: payer, receiverMemberId: receiver,
    amountPaise, currency: 'INR', status: 'confirmed' as const, date: day, ...dates,
  });
  return { repo, databaseName, state, original, paymentActor, settlement };
}

async function ledgerRow(repo: IndexedDbGroupExpenseRepository, state: LedgerStateInput) {
  const snap = await readGroupExpenseUi(repo, groupId);
  assert.ok(snap.group);
  return mergeDebtLedgerContacts(state.debts, state.transactions, deriveGroupDebtOverviews([{
    ...snap, group: snap.group, selfMemberId: self,
  }], state.debts)).find(row => row.contact.id === debtId)!;
}

async function applyAdjustment(repo: IndexedDbGroupExpenseRepository, state: LedgerStateInput, uid = actor.authenticatedUploaderUid) {
  const posting = await readGroupPosting(repo, uid, postingChange);
  assert.ok(posting && 'settlement' in posting);
  return { ...state, ...syncGroupSettlementToLedgerState(posting.settlement, state) };
}

for (const { title, isPaying, amountPaise, individual, group, net } of [
  { title: '₹1,000 / ₹1,500 example', isPaying: true, amountPaise: 150_000, individual: -500, group: 0, net: -500 },
  { title: 'partial payable settlement', isPaying: true, amountPaise: 40_025, individual: 599.75, group: -109_975, net: -500 },
  { title: 'full receivable settlement', isPaying: false, amountPaise: 150_000, individual: 500, group: 0, net: 500 },
  { title: 'partial receivable settlement', isPaying: false, amountPaise: 125_075, individual: 250.75, group: 24_925, net: 500 },
]) {
  test(`Debt Ledger settlement: ${title} preserves combined net worth and bank balances`, async t => {
    const { repo, state, original, settlement, paymentActor } = await fixture(t, isPaying);
    assert.equal((await ledgerRow(repo, state)).summary.netBalance, net);
    await repo.createSettlement(settlement(amountPaise), paymentActor);
    const after = await applyAdjustment(repo, state);
    const row = await ledgerRow(repo, after);
    assert.equal(row.individual.netBalance, individual);
    assert.equal(row.groupNetPaise, group);
    assert.equal(row.summary.netBalance, net);
    assert.deepEqual(after.accounts, state.accounts);
    assert.equal(after.transactions.length, 2);
    assert.deepEqual(after.transactions.find(tx => tx.id === original.id), original);
    const adjustment = after.transactions.find(tx => tx.groupSettlementAdjustmentPaise !== undefined)!;
    assert.equal(adjustment.amount, amountPaise / 100);
    assert.equal(adjustment.type, 'transfer');
    assert.equal(adjustment.fromAccountId, SYSTEM_DEBT_ACCOUNT_ID);
    assert.equal(adjustment.toAccountId, SYSTEM_DEBT_ACCOUNT_ID);
    assert.equal(adjustment.groupPostingKey, groupPostingKey(actor.authenticatedUploaderUid, groupId, 'settlement', postingChange.entityId));
    assert.equal(adjustment.categoryId, undefined);
    const editLedger = { ...after, groupExpenses: after.groupExpenses ?? [], categories: [] };
    assert.match(getOrdinaryTransactionIssue(editLedger, { ...adjustment, time: '10:00 AM' })!, /eligible From/);
    assert.deepEqual(planTransactionEdit(editLedger, adjustment.id, { note: 'Non-cash settlement' }), {
      kind: 'metadata', transaction: { ...adjustment, note: 'Non-cash settlement' },
    });
    assert.equal(planTransactionEdit(editLedger, adjustment.id, { amount: 1 }).kind, 'reject');
    if (isPaying && group === 0) {
      const statement = generateContactStatementHTML(row.contact, after.transactions, after.accounts);
      assert.match(statement, /Group Settlement Adjustment \(Non-cash\)/);
      assert.match(statement, /You Owe[^<]*500\.00/);
    }
    assert.deepEqual(await applyAdjustment(repo, after), after);
    assert.deepEqual(await applyAdjustment(repo, state, otherUid), state);
  });
}

test('Debt Ledger settlement enforces confirmation, participant binding and exact cap and replays once', async t => {
  const { repo, state, paymentActor, settlement } = await fixture(t);
  await assert.rejects(repo.createSettlement(settlement(150_001), paymentActor), /balance|exceed/i);
  await assert.rejects(repo.createSettlement(settlement(150_000), {
    ...paymentActor, groupPaymentIntent: { accountId: SYSTEM_DEBT_ACCOUNT_ID },
  }), /confirm/i);
  await assert.rejects(repo.createSettlement(settlement(150_000), {
    ...paymentActor, groupPaymentIntent: { accountId: SYSTEM_DEBT_ACCOUNT_ID, debtLedgerAdjustment: { debtId, counterpartyMemberId: self } },
  }), /other settlement party/i);
  const once = await repo.createSettlement(settlement(150_000), paymentActor);
  const twice = await repo.createSettlement(settlement(150_000), paymentActor);
  assert.deepEqual(once.causalHeadOperationIds, twice.causalHeadOperationIds);
  await assert.rejects(repo.createSettlement(settlement(149_999), paymentActor), /idempotency|different/i);
  await assert.rejects(repo.createSettlement({ ...settlement(1), id: 'another' }, {
    ...paymentActor, idempotencyKey: 'another',
  }), /balance|exceed/i);
  const row = await readGroupPosting(repo, actor.authenticatedUploaderUid, postingChange);
  assert.ok(row && 'settlement' in row);
  assert.throws(() => attributeGroupSettlementToLocalAccountInLedgerState({ settlement: row.settlement, accountId: 'bank' }, state),
    /non-cash/i);
});

test('retryable sync keeps both sides, reopening replays once, and permanent rejection rolls both sides back', async t => {
  const { repo, databaseName, state, paymentActor, settlement } = await fixture(t, true, true);
  await repo.requestGroupPublication(groupId, actor.authenticatedUploaderUid);
  const acknowledge = (operation: { id: string; leaseToken?: string }) => repo.acknowledgeOutboxOperation({
    operationId: operation.id, leaseOwner: worker.owner, leaseToken: operation.leaseToken!, acknowledgementId: operation.id,
  });
  while (true) {
    const { claimed } = await repo.claimOutboxOperations(worker);
    if (!claimed.length) break;
    for (const op of claimed) await acknowledge(op);
  }
  const saved = await repo.createSettlement(settlement(150_000), paymentActor);
  const operationId = saved.causalHeadOperationIds[0];
  const { claimed: [first] } = await repo.claimOutboxOperations({ ...worker, operationId });
  assert.ok(first);
  await repo.recordOutboxRetryableFailure({ operationId, leaseOwner: worker.owner, leaseToken: first.leaseToken!, nextAttemptAt: 1 });
  assert.equal((await ledgerRow(repo, await applyAdjustment(repo, state))).individual.netBalance, -500);
  repo.close();
  const reopened = new IndexedDbGroupExpenseRepository({ databaseName });
  t.after(() => reopened.close());
  const projected = await applyAdjustment(reopened, state);
  assert.deepEqual(await applyAdjustment(reopened, projected), projected);
  const { claimed: [retry] } = await reopened.claimOutboxOperations({ ...worker, operationId });
  await reopened.recordOutboxPermanentRejection({ operationId, leaseOwner: worker.owner, leaseToken: retry.leaseToken!,
    code: 'permission-denied' });
  assert.equal(await reopened.prepareManualOutboxRetry(groupId), 0);
  const rolledBack = await applyAdjustment(reopened, projected);
  const balance = await ledgerRow(reopened, rolledBack);
  assert.equal(balance.individual.netBalance, 1_000);
  assert.equal(balance.groupNetPaise, -150_000);
  assert.equal(balance.summary.netBalance, -500);
  assert.deepEqual(rolledBack.accounts, state.accounts);
  assert.deepEqual(rolledBack.transactions, []);
});

test('shared settlement publishes its canonical record without sending the private adjustment or contact ID', async t => {
  const { repo, state, paymentActor, settlement } = await fixture(t);
  await repo.createSettlement(settlement(150_000), paymentActor);
  const op = (await repo.listPendingOutbox({ limit: 50 })).items.find(item => item.entityId === postingChange.entityId)!;
  let head: Record<string, unknown> | undefined;
  let receipt: Record<string, unknown> | undefined;
  await publishGroupRelatedInTransaction(op, {
    readHead: async () => undefined, readReceipt: async () => undefined,
    writeHead: data => { head = data; }, writeReceipt: data => { receipt = data; },
    addMemberToGroup: () => {}, writeOwnerIndex: () => {},
  });
  assert.ok(head && receipt);
  assert.equal(head.amountPaise, 150_000);
  assert.equal(JSON.stringify({ head, receipt }).includes(debtId), false);
  assert.equal(JSON.stringify({ head, receipt }).includes('debtLedgerAdjustment'), false);
  const remote = await fixture(t);
  const decoded = await decodeSettlementDocument(groupId, postingChange.entityId, head);
  await remote.repo.applyRemoteRecord(decoded);
  assert.deepEqual(await applyAdjustment(remote.repo, state), state);
});

test('an adjustment for a group-only contact creates one private contact and reverses with its group settlement', async t => {
  const { repo, state, paymentActor, settlement } = await fixture(t);
  const emptyLedger = { ...state, debts: [], transactions: [] };
  const target = resolveGroupDebtContact(groupId, { memberId: other, uid: otherUid }, []);
  await repo.createSettlement(settlement(150_000), {
    ...paymentActor, groupPaymentIntent: { accountId: SYSTEM_DEBT_ACCOUNT_ID,
      debtLedgerAdjustment: { counterpartyMemberId: other, debtId: target.id } },
  });
  const posted = await applyAdjustment(repo, emptyLedger);
  assert.equal(posted.debts.length, 1);
  assert.equal(posted.debts[0].id, target.id);
  assert.equal(posted.debts[0].linkedUid, otherUid);
  assert.equal(posted.debts[0].currentBalance, 1_500);
  assert.equal(posted.debts[0].type, 'borrowed');
  assert.deepEqual(await applyAdjustment(repo, posted), posted);
  await repo.deleteSettlement(postingChange.entityId, actor);
  const reversed = await applyAdjustment(repo, posted);
  assert.equal(reversed.debts[0].currentBalance, 0);
  assert.deepEqual(reversed.transactions, []);
  assert.deepEqual(reversed.accounts, emptyLedger.accounts);
});

test('group-only contacts combine by verified UID or explicit slot and same-name unverified slots stay separate', async t => {
  const { repo, state } = await fixture(t);
  const snapshot = await readGroupExpenseUi(repo, groupId);
  assert.ok(snapshot.group);
  const input = { ...snapshot, group: snapshot.group, selfMemberId: self };
  const clone = (id: string, uid: string | null) => ({
    ...input,
    group: { ...input.group, id },
    members: input.members.map(member => member.memberId === other ? { ...member, uid } : member),
    expenses: input.expenses.map(expense => ({ ...expense, groupId: id })),
  });
  const views = deriveGroupDebtOverviews([input, clone('second-group', otherUid), clone('pending', null)]);
  const rows = mergeDebtLedgerContacts([], [], views);
  assert.equal(rows.length, 2);
  assert.equal(rows.find(row => row.contact.linkedUid === otherUid)?.groupNetPaise, -300_000);
  assert.equal(rows.find(row => !row.contact.linkedUid)?.groupNetPaise, -150_000);
  assert.equal(resolveGroupDebtContact(groupId, { memberId: debtId, uid: null }, state.debts).id, debtId);
  assert.equal(resolveGroupDebtContact(groupId, { memberId: debtId, uid: 'someone-else' }, state.debts).contact, undefined);
});
