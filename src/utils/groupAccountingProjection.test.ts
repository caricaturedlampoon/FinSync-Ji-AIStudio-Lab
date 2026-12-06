import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IndexedDbGroupExpenseRepository } from '../groupExpenseRepository/indexedDbRepository';
import type { ActorContext } from '../groupExpenseRepository/domain';
import { getGroupSettlementActor, readGroupExpenseUi } from '../hooks/groupExpenseUiRepository';
import { decodeExpenseDocument, encodeExpenseDocument } from '../services/firebase/expenseWire';
import { readGroupPosting } from './groupAccountingProjection';
import { deriveGroupDebtOverview } from './groupDebtSummary';
import { getDebtContactSummary, SYSTEM_DEBT_ACCOUNT_ID } from './formatters';
import {
  DEFAULT_SYSTEM_DEBT_ACCOUNT, attributeGroupSettlementToLocalAccountInLedgerState,
  linkGroupSettlementToExistingTransactionInLedgerState,
  syncGroupExpenseToLedgerState, syncGroupSettlementToLedgerState,
  type LedgerStateInput,
} from './groupPassbookSync';

const day = '2026-11-25';
const now = Date.parse(day);
const groupId = 'projection-group';
const group = { id: groupId, name: 'Trip', currency: 'INR', createdAt: now, updatedAt: now };
const actor = (uid: string): ActorContext => ({
  authenticatedUploaderUid: uid, localIdentityId: uid, deviceId: uid, createdAt: now,
});
const member = (id: string) => ({
  id, groupId, displayName: id === 'A' ? 'Owner' : 'Same name',
  accountUid: 'uid-' + id, role: id === 'A' ? 'admin' as const : 'member' as const,
  status: 'active' as const, createdAt: now, updatedAt: now,
});
const initial = (): LedgerStateInput => ({
  accounts: [DEFAULT_SYSTEM_DEBT_ACCOUNT, {
    ...DEFAULT_SYSTEM_DEBT_ACCOUNT, id: 'cash', name: 'Cash', type: 'cash',
    isSystemDebtAccount: false, initialBalance: 5_000, balance: 5_000,
  }],
  debts: [], transactions: [], groupExpenses: [],
});
const change = (id: string, entityKind = 'expense') => ({ groupId, entityId: id, entityKind });

async function repository(t: { after: (fn: () => void) => void }) {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  t.after(() => repo.close());
  await repo.createGroup(group, actor('uid-A'));
  for (const id of ['A', 'B', 'C']) await repo.createMember(member(id), actor('uid-A'));
  return repo;
}

function expense(id: string, payer = 'A', total = 300_000) {
  return {
    expense: { id, groupId, title: 'Meal', amountPaise: total, date: day, currency: 'INR',
      createdAt: now, updatedAt: now, splitMode: 'exact' as const },
    payers: [{ memberId: payer, displayName: payer, amountPaise: total }],
    splits: ['A', 'B', 'C'].map(memberId => ({ memberId, displayName: 'Same name', amountPaise: total / 3 })),
  };
}

async function applyExpense(repo: IndexedDbGroupExpenseRepository, uid: string, id: string, state = initial()) {
  const posting = await readGroupPosting(repo, uid, change(id));
  assert.ok(posting && 'expense' in posting);
  const out = syncGroupExpenseToLedgerState(posting.expense, state);
  return { accounts: out.nextAccounts, debts: out.nextDebts,
    transactions: out.nextTransactions, groupExpenses: out.nextGroupExpenses };
}

async function derivedNets(repo: IndexedDbGroupExpenseRepository, selfMemberId: string) {
  const snap = await readGroupExpenseUi(repo, groupId);
  assert.ok(snap.group);
  const overview = deriveGroupDebtOverview({
    group: snap.group,
    members: snap.members,
    expenses: snap.expenses,
    settlements: snap.settlements,
    selfMemberId,
  });
  return overview.counterparties
    .map(c => c.simplifiedNetPaise / 100)
    .filter(Boolean)
    .sort((a, b) => a - b);
}

test('accepted remote history produces the same ledger for every creator and payer; replay and edit preserve IDs', async t => {
  const sender = await repository(t);
  const receiver = await repository(t);
  for (const payer of ['A', 'B', 'C']) {
    for (const creator of ['A', 'B', 'C']) {
      const id = payer + creator;
      await sender.createExpense(expense(id, payer), actor('uid-' + creator));
      const op = (await sender.listPendingOutbox({ limit: 200 })).items.find(row => row.entityId === id)!;
      const record = await decodeExpenseDocument(groupId, id, await encodeExpenseDocument(op));
      await receiver.applyRemoteRecord(record);
      await receiver.applyRemoteRecord(record);
      for (const self of ['A', 'B', 'C']) {
        const local = await applyExpense(sender, 'uid-' + self, id);
        const state = await applyExpense(receiver, 'uid-' + self, id);
        assert.equal(state.debts.length, 0);
        assert.equal(local.debts.length, 0);
        assert.deepEqual(state.transactions, local.transactions);
        assert.equal(state.accounts.find(account => account.id === 'cash')?.balance, 5_000);
        assert.ok(state.transactions.some(tx => tx.fromAccountId === SYSTEM_DEBT_ACCOUNT_ID));
        assert.ok(state.transactions.every(tx => !tx.debtId));
        assert.deepEqual(await applyExpense(receiver, 'uid-' + self, id, state), state);
      }
    }
  }
  assert.deepEqual(await derivedNets(receiver, 'A'), [0].filter(Boolean));
  const before = await applyExpense(receiver, 'uid-A', 'AA');
  const edited = expense('AA', 'A', 360_000);
  await sender.updateExpense('AA', { amountPaise: 360_000 }, edited.payers, edited.splits, actor('uid-A'));
  const edit = (await sender.listPendingOutbox({ limit: 200 })).items.find(op =>
    op.entityId === 'AA' && op.operationKind === 'expense.update')!;
  await receiver.applyRemoteRecord(await decodeExpenseDocument(groupId, 'AA', await encodeExpenseDocument(edit)));
  const after = await applyExpense(receiver, 'uid-A', 'AA', before);
  assert.equal(after.debts.length, 0);
  assert.equal(after.transactions.find(tx => tx.groupExpenseId === 'AA')?.amount, 1_200);
  assert.deepEqual(after.transactions.map(tx => [tx.id, tx.createdAt]), before.transactions.map(tx => [tx.id, tx.createdAt]));
});

test('member tombstone preserves settlement cash, leaves reverse debt and replays safely', async t => {
  const repo = await repository(t);
  const first = {
    expense: { id: 'meal', groupId, title: 'Meal', amountPaise: 200_000, date: day, currency: 'INR',
      createdAt: now, updatedAt: now, splitMode: 'exact' as const },
    payers: [{ memberId: 'A', displayName: 'A', amountPaise: 200_000 }],
    splits: [
      { memberId: 'A', displayName: 'Owner', amountPaise: 100_000 },
      { memberId: 'B', displayName: 'Same name', amountPaise: 100_000 },
    ],
  };
  await repo.createExpense(first, actor('uid-A'));
  let state = await applyExpense(repo, 'uid-B', 'meal');
  await repo.createSettlement({
    id: 'paid', groupId, payerMemberId: 'B', receiverMemberId: 'A', amountPaise: 60_000,
    status: 'proposed', date: day, note: 'Cash payment', createdAt: now, updatedAt: now, currency: 'INR',
  }, actor('uid-A'));
  const settle = async (input: LedgerStateInput, accountId?: string) => {
    const posting = await readGroupPosting(repo, 'uid-B', change('paid', 'settlement'));
    assert.ok(posting && 'settlement' in posting);
    return { ...input, ...syncGroupSettlementToLedgerState({ ...posting.settlement, accountId }, input) };
  };
  await settle(state);
  assert.deepEqual(await derivedNets(repo, 'B'), [-1_000]);
  await repo.updateSettlement('paid', { status: 'rejected' }, actor('uid-A'));
  await settle(state);
  assert.deepEqual(await derivedNets(repo, 'B'), [-1_000]);
  await repo.updateSettlement('paid', { status: 'confirmed' }, actor('uid-A'));
  state = await settle(state, 'cash');
  assert.deepEqual(await derivedNets(repo, 'B'), [-400]);
  assert.equal(state.debts.length, 0);
  assert.equal(state.accounts.find(account => account.id === 'cash')?.balance, 4_400);
  assert.deepEqual(await settle(state, 'cash'), state);
  await assert.rejects(repo.deleteExpense('meal', actor('outsider')), /active group member/);
  await repo.removeMember(groupId, 'C', actor('uid-A'));
  await assert.rejects(repo.deleteExpense('meal', actor('uid-C')), /active group member/);
  await repo.deleteExpense('meal', actor('uid-B'));
  state = await applyExpense(repo, 'uid-B', 'meal', state);
  assert.deepEqual(await derivedNets(repo, 'B'), [600]);
  assert.deepEqual(await applyExpense(repo, 'uid-B', 'meal', state), state);
  await repo.updateSettlement('paid', { status: 'reversed' }, actor('uid-A'));
  state = await settle(state, 'cash');
  assert.deepEqual(await derivedNets(repo, 'B'), []);
  assert.equal(state.debts.length, 0);
  assert.equal(state.accounts.find(account => account.id === 'cash')?.balance, 4_400);
  const payments = state.transactions.filter(tx => tx.isHistoricalGroupPayment);
  assert.equal(payments.length, 1);
  assert.ok(payments[0].tags.includes('SharedSettlementDiffers'));
});

test('a cached expense waits for verified membership and is recoverable after reopening IndexedDB', async t => {
  const repo = await repository(t);
  await repo.createExpense(expense('history'), actor('uid-A'));
  await repo.updateMember(groupId, 'B', { status: 'pending' }, actor('uid-A'));
  assert.equal(await readGroupPosting(repo, 'uid-B', change('history')), undefined);
  await repo.updateMember(groupId, 'B', { status: 'active' }, actor('uid-A'));
  repo.close();
  await repo.initialize();
  const state = await applyExpense(repo, 'uid-B', 'history');
  assert.equal(state.debts.length, 0);
  assert.equal(state.transactions.length, 1);
  assert.deepEqual(await derivedNets(repo, 'B'), [-1_000]);
});

test('remote unequal multi-payer allocations use the same exact debtor-creditor pairings', async t => {
  const repo = await repository(t);
  const input = expense('multiple');
  await repo.createExpense({
    ...input,
    payers: [
      { memberId: 'A', displayName: 'A', amountPaise: 130_001 },
      { memberId: 'B', displayName: 'Same name', amountPaise: 169_999 },
    ],
    splits: [
      { memberId: 'A', displayName: 'A', amountPaise: 100_000 },
      { memberId: 'B', displayName: 'Same name', amountPaise: 100_000 },
      { memberId: 'C', displayName: 'Same name', amountPaise: 100_000 },
    ],
  }, actor('uid-C'));
  const state = await applyExpense(repo, 'uid-C', 'multiple');
  assert.equal(state.debts.length, 0);
  assert.equal(state.transactions.length, 1);
  assert.equal(state.transactions[0].amount, 1_000);
  assert.deepEqual(await derivedNets(repo, 'C'), [-699.99, -300.01]);
});

test('rejected optimistic tombstone restores obligations and retains the verified expense payment', async t => {
  const repo = await repository(t);
  await repo.createExpense(expense('reject'), {
    ...actor('uid-A'), groupPaymentIntent: { accountId: 'cash' },
  });
  const worker = { owner: 'test', leaseMs: 10_000, limit: 100 };
  while (true) {
    const batch = await repo.claimOutboxOperations(worker);
    if (!batch.claimed.length) break;
    for (const op of batch.claimed) await repo.acknowledgeOutboxOperation({
      operationId: op.id, leaseOwner: worker.owner, leaseToken: op.leaseToken!, acknowledgementId: op.id,
    });
  }
  const tombstone = await repo.deleteExpense('reject', actor('uid-B'));
  let state = await applyExpense(repo, 'uid-A', 'reject');
  assert.deepEqual(await derivedNets(repo, 'A'), []);
  assert.equal(state.accounts.find(account => account.id === 'cash')?.balance, 2_000,
    'first reconciliation after the tombstone still preserves the original local payment');
  const { claimed: [op] } = await repo.claimOutboxOperations({ ...worker, operationId: tombstone.causalHeadOperationIds[0] });
  await repo.recordOutboxPermanentRejection({
    operationId: op.id, leaseOwner: worker.owner, leaseToken: op.leaseToken!, code: 'permission-denied',
  });
  state = await applyExpense(repo, 'uid-A', 'reject', state);
  assert.deepEqual(await derivedNets(repo, 'A'), [1_000, 1_000]);
  assert.equal(state.debts.length, 0);
  assert.equal(state.accounts.find(account => account.id === 'cash')?.balance, 2_000);
});

test('remote notifications produce actual personal postings and reconcile a repeated tombstone', async t => {
  const sender = await repository(t);
  const receiver = await repository(t);
  await sender.createExpense(expense('notified'), actor('uid-A'));
  await sender.deleteExpense('notified', actor('uid-B'));
  const operations = (await sender.listPendingOutbox({ limit: 100 })).items.filter(op => op.entityId === 'notified')
    .sort((a, b) => a.resultRevision - b.resultRevision);
  let state = initial();
  let updates = 0;
  let pending = Promise.resolve();
  const unsubscribe = receiver.subscribeAll(event => {
    if (event.entityKind !== 'expense') return;
    pending = pending.then(async () => {
      state = await applyExpense(receiver, 'uid-B', event.entityId, state);
      updates++;
    });
  });
  t.after(unsubscribe);
  for (const [index, op] of operations.entries()) {
    const record = await decodeExpenseDocument(groupId, 'notified', await encodeExpenseDocument(op));
    await receiver.applyRemoteRecord(record);
    await pending;
    assert.deepEqual(await derivedNets(receiver, 'B'), index === 0 ? [-1_000] : []);
    assert.equal(state.debts.length, 0);
    assert.equal(state.transactions.length, index === 0 ? 1 : 0);
    await receiver.applyRemoteRecord(record);
    await pending;
    assert.equal(updates, index + 1);
  }
});

test('FS-05 replaces generated expense postings in place and replays an accepted deletion', async t => {
  const repo = await repository(t);
  const expenseId = 'cash-expense';
  const twoWay = (amountPaise: number) => {
    const row = expense(expenseId, 'A', amountPaise);
    return { ...row, splits: row.splits.slice(0, 2).map(part => ({ ...part, amountPaise: amountPaise / 2 })) };
  };
  const initialState = initial();
  initialState.accounts.push({ ...initialState.accounts[1], id: 'bank', name: 'Other Bank', type: 'bank' });
  const paidWith = (accountId: string) => ({ ...actor('uid-A'), groupPaymentIntent: { accountId } });
  await repo.createExpense(twoWay(50_100), paidWith('cash'));
  const original = await applyExpense(repo, 'uid-A', expenseId, initialState);
  const bankRows = (state: LedgerStateInput) => state.transactions.filter(tx => tx.isHistoricalGroupPayment);
  const ids = bankRows(original).map(tx => tx.id);
  assert.deepEqual(bankRows(original).map(tx => tx.amount), [250.50, 250.50]);

  const edited = twoWay(60_100);
  await repo.updateExpense(expenseId, { amountPaise: 60_100 }, edited.payers, edited.splits, paidWith('cash'));
  const updated = await applyExpense(repo, 'uid-A', expenseId, original);
  assert.deepEqual(bankRows(updated).map(tx => tx.amount), [300.50, 300.50]);
  assert.deepEqual(bankRows(updated).map(tx => tx.id), ids);
  assert.equal(updated.accounts.find(a => a.id === 'cash')?.balance, 4_399);
  assert.deepEqual(await derivedNets(repo, 'A'), [300.50]);

  await repo.updateExpense(expenseId, { amountPaise: 60_100 }, edited.payers, edited.splits, paidWith('bank'));
  const switched = await applyExpense(repo, 'uid-A', expenseId, updated);
  assert.deepEqual(bankRows(switched).map(tx => tx.id), ids);
  assert.ok(bankRows(switched).every(tx => tx.fromAccountId === 'bank'));
  assert.equal(switched.accounts.find(a => a.id === 'cash')?.balance, 5_000);
  assert.equal(switched.accounts.find(a => a.id === 'bank')?.balance, 4_399);

  // Another member's edit changes the group obligation, while the recorded local payment is flagged.
  const otherEdit = twoWay(70_100);
  await repo.updateExpense(expenseId, { amountPaise: 70_100 }, otherEdit.payers, otherEdit.splits, actor('uid-B'));
  const discrepant = await applyExpense(repo, 'uid-A', expenseId, switched);
  assert.deepEqual(bankRows(discrepant).map(tx => tx.amount), [300.50, 300.50]);
  assert.ok(bankRows(discrepant).every(tx => tx.tags.includes('SharedExpenseDiffers')));

  await repo.deleteExpense(expenseId, actor('uid-A'));
  repo.close(); // Interrupt after the group commit, before saving the personal projection.
  const deleted = await applyExpense(repo, 'uid-A', expenseId, discrepant);
  assert.deepEqual(deleted.transactions, []);
  assert.equal(deleted.accounts.find(a => a.id === 'bank')?.balance, 5_000);
  assert.deepEqual(await derivedNets(repo, 'A'), []);
  assert.deepEqual(await applyExpense(repo, 'uid-A', expenseId, deleted), deleted);
  assert.deepEqual((await applyExpense(repo, 'uid-A', expenseId, initialState)).transactions, []);
});

test('FS-05 accepted remote expense deletion removes a generated local bank payment', async t => {
  const local = await repository(t);
  const remote = await repository(t);
  const id = 'remote-deletion';
  const readOperation = async (repo: IndexedDbGroupExpenseRepository) =>
    (await repo.listPendingOutbox({ limit: 100 })).items.find(op => op.entityId === id)!;

  await local.createExpense(expense(id), { ...actor('uid-A'), groupPaymentIntent: { accountId: 'cash' } });
  const create = await readOperation(local);
  await remote.applyRemoteRecord(await decodeExpenseDocument(groupId, id, await encodeExpenseDocument(create)));
  const before = await applyExpense(local, 'uid-A', id);
  assert.equal(before.accounts.find(account => account.id === 'cash')?.balance, 2_000);

  await remote.deleteExpense(id, actor('uid-B'));
  const deletion = await readOperation(remote);
  const record = await decodeExpenseDocument(groupId, id, await encodeExpenseDocument(deletion));
  const accepted = { ...record, acceptVerifiedSharedHead: true as const };
  await local.applyRemoteRecord(accepted);
  await local.applyRemoteRecord(accepted);
  const after = await applyExpense(local, 'uid-A', id, before);
  assert.deepEqual(after.transactions, []);
  assert.equal(after.accounts.find(account => account.id === 'cash')?.balance, 5_000);
  assert.deepEqual(await applyExpense(local, 'uid-A', id, after), after);
});

test('FS-05 automatically posts signed-in guest settlements after restart and reverses generated debits', async t => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  t.after(() => repo.close());
  const guest: ActorContext = { localIdentityId: 'user_me', deviceId: 'local', createdAt: now };
  await repo.createGroupWithAdminMember(group, { ...member('A'), accountUid: 'user_me' }, guest);
  await repo.createMember(member('B'), guest);
  await repo.createExpense({
    ...expense('amount-owed', 'B', 250_000),
    splits: [{ memberId: 'A', displayName: 'Owner', amountPaise: 250_000 }],
  }, guest);
  const snapshot = await readGroupExpenseUi(repo, groupId);
  assert.ok(snapshot.group);
  const settlementActor = getGroupSettlementActor(snapshot.group, snapshot.members, actor('signed-in'), 'A', 'B');
  assert.equal(settlementActor.localIdentityId, 'user_me');

  const start = initial();
  start.debts.push({
    id: 'independent-debt', personName: 'Unrelated contact', type: 'lent', status: 'active',
    principalAmount: 200, currentBalance: 200, openingBalancePaise: 20_000, createdAt: new Date(now).toISOString(),
  });
  const bankBalance = (state: LedgerStateInput) => state.accounts.find(a => a.id === 'cash')!.balance;
  const withinLedgerNetWorth = async (state: LedgerStateInput) => bankBalance(state) +
    (await derivedNets(repo, 'A')).reduce((sum, value) => sum + value, 0) +
    getDebtContactSummary(state.debts[0], state.transactions).netBalance;
  const startingWorth = await withinLedgerNetWorth(start);
  const save = async (id: string, amountPaise: number, bankLinked = true) => {
    const input = { id, groupId, payerMemberId: 'A', receiverMemberId: 'B',
      amountPaise, currency: 'INR', status: 'confirmed' as const, date: day, createdAt: now, updatedAt: now };
    const writer = { ...settlementActor, idempotencyKey: id,
      ...(bankLinked ? { groupPaymentIntent: { accountId: 'cash' } } : {}) };
    const first = await repo.createSettlement(input, writer);
    assert.equal((await repo.createSettlement(input, writer)).causalHeadOperationIds[0], first.causalHeadOperationIds[0]);
  };
  const projection = async (id: string, uid = 'signed-in') => {
    const posting = await readGroupPosting(repo, uid, change(id, 'settlement'));
    assert.ok(posting && 'settlement' in posting);
    return posting.settlement;
  };
  const replay = async (id: string, state: LedgerStateInput, uid?: string) => ({
    ...state, ...syncGroupSettlementToLedgerState(await projection(id, uid), state),
  });

  await save('auto-1750', 175_000);
  repo.close(); // No personal posting was saved before restart.
  let state = await replay('auto-1750', start);
  assert.deepEqual(state.transactions.map(tx => [tx.amount, tx.fromAccountId]), [[1_750, 'cash']]);
  assert.equal(bankBalance(state), 3_250);
  assert.equal(await withinLedgerNetWorth(state), startingWorth);
  assert.deepEqual(await replay('auto-1750', state), state);

  const secondBank = { ...start.accounts[1], id: 'other-bank', name: 'Other Bank', type: 'bank' as const };
  const alternate = attributeGroupSettlementToLocalAccountInLedgerState({
    settlement: await projection('auto-1750'), accountId: secondBank.id,
  }, { ...state, accounts: [...state.accounts, secondBank] });
  const replayedOverride = await replay('auto-1750', {
    ...start, accounts: [...start.accounts, secondBank], groupSettlementLinks: alternate.nextGroupSettlementLinks,
  });
  assert.deepEqual(replayedOverride.transactions.map(tx => [tx.amount, tx.fromAccountId]), [[1_750, secondBank.id]]);

  await save('delete-275', 27_550);
  // A guest posting already present when sign-in changes must remain the same physical transaction.
  state = await replay('delete-275', state, 'user_me');
  const guestPayment = state.transactions.find(tx => tx.groupSettlementId === 'delete-275')!;
  state = await replay('delete-275', state);
  assert.equal(state.transactions.filter(tx => tx.groupSettlementId === 'delete-275').length, 1);
  assert.equal(state.transactions.find(tx => tx.groupSettlementId === 'delete-275')?.id, guestPayment.id);
  await repo.deleteSettlement('delete-275', guest);
  repo.close();
  state = await replay('delete-275', state);
  assert.deepEqual(state.transactions.map(tx => tx.amount), [1_750]);
  assert.equal(bankBalance(state), 3_250);
  assert.deepEqual(await derivedNets(repo, 'A'), [-750]);
  assert.equal(await withinLedgerNetWorth(state), startingWorth);
  assert.deepEqual(state.debts, start.debts);

  await save('linked-existing', 50_000, false);
  const independent = {
    id: 'bank-transfer', type: 'transfer' as const, amount: 500, fromAccountId: 'cash', fromAccountName: 'Cash',
    toAccountId: SYSTEM_DEBT_ACCOUNT_ID, date: day, createdAt: new Date(now).toISOString(), note: 'Independent payment', tags: [],
  };
  const linked = linkGroupSettlementToExistingTransactionInLedgerState({
    settlement: await projection('linked-existing'), transactionId: independent.id,
  }, { ...state, transactions: [independent, ...state.transactions] });
  state = { ...state, ...linked, groupSettlementLinks: linked.nextGroupSettlementLinks };
  await repo.deleteSettlement('linked-existing', guest);
  state = await replay('linked-existing', state);
  const preserved = state.transactions.find(tx => tx.id === independent.id);
  assert.ok(preserved);
  assert.equal(preserved.amount, independent.amount);
  assert.equal(preserved.fromAccountId, independent.fromAccountId);
  assert.equal(preserved.groupSettlementId, undefined);
  assert.equal(preserved.groupPostingKey, undefined);
  assert.equal(bankBalance(state), 2_750);
  assert.deepEqual(await replay('linked-existing', state), state);
});
