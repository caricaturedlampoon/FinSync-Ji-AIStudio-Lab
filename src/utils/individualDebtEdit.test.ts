import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Account, Debt, GroupExpense, GroupSettlementLocalLink, InvestmentHolding, Transaction } from '../types';
import { getDebtContactSummary } from './formatters';
import { DEFAULT_SYSTEM_DEBT_ACCOUNT } from './groupPassbookSync';
import { applyIndividualDebtEdit, getRemovedDebtRepaymentIds, type IndividualDebtEditResult } from './individualDebtEdit';
import { DebouncedStorageWriter } from './storageEngine';
import { getTransactionDeletionBlock, getTransactionEditPolicy, planTransactionEdit, preparePersonalTransactionRestore } from './transactionIntegrity';

const debtAccount = DEFAULT_SYSTEM_DEBT_ACCOUNT;
const bank: Account = { ...debtAccount, id: 'bank', name: 'Bank', type: 'bank', initialBalance: 1000, balance: 1000, isSystemDebtAccount: false };
const cash: Account = { ...bank, id: 'cash', name: 'Cash', type: 'cash', initialBalance: 0, balance: 0 };
const firstDay = '2026-10-01';
const secondDay = '2026-10-03';

function fixture(type: Debt['type'] = 'lent') {
  const lent = type === 'lent';
  const contact: Debt = {
    id: 'rahul', personName: 'Rahul', type, principalAmount: 100, currentBalance: 70,
    status: 'active', createdAt: firstDay, initialTransactionId: 'principal', accountId: bank.id,
  };
  const from = lent ? bank : debtAccount;
  const to = lent ? debtAccount : bank;
  const principal: Transaction = {
    id: 'principal', debtId: contact.id, type: 'transfer', amount: 100,
    fromAccountId: from.id, fromAccountName: from.name, toAccountId: to.id, toAccountName: to.name,
    date: firstDay, createdAt: firstDay + 'T10:00:00Z', note: 'Opening loan', tags: ['Debt', lent ? 'Lent' : 'Borrowed'],
  };
  const repayment: Transaction = {
    ...principal, id: 'repayment', amount: 30, date: secondDay, createdAt: secondDay + 'T10:00:00Z',
    note: 'First payment', tags: ['Debt', lent ? 'Received' : 'Paid'],
    fromAccountId: to.id, fromAccountName: to.name, toAccountId: from.id, toAccountName: from.name,
  };
  return {
    accounts: [{ ...bank, balance: lent ? 930 : 1070 }, cash, { ...debtAccount, balance: lent ? 70 : -70 }],
    debts: [contact], transactions: [repayment, principal],
    categories: [{ id: 'food', name: 'Food', type: 'expense' as const, icon: 'Tag', color: '#10b981' }],
    groupExpenses: [] as GroupExpense[],
    groupSettlementLinks: {} as Record<string, GroupSettlementLocalLink>,
  };
}

function edited(result: IndividualDebtEditResult) {
  if (!result.ok || !result.changed) assert.fail(JSON.stringify(result));
  return result.ledger;
}

function rejection(result: IndividualDebtEditResult, reason: RegExp) {
  if (result.ok !== false) assert.fail('Expected the edit to be rejected');
  assert.match(result.reason, reason);
}

test('replaces a loan given in place and moves its one passbook transfer to cash', () => {
  const state = fixture();
  const edit = { amount: 120.25, date: '2026-10-02', note: ' Corrected loan ', accountId: cash.id };
  const next = edited(applyIndividualDebtEdit(state, 'principal', edit));
  const [repayment, principal] = next.transactions;
  assert.equal(repayment, state.transactions[0]);
  assert.deepEqual(principal, {
    ...state.transactions[1], amount: 120.25, date: '2026-10-02', note: 'Corrected loan',
    fromAccountId: cash.id, fromAccountName: cash.name,
  });
  assert.deepEqual(next.accounts.map(({ balance }) => balance), [1030, -120.25, 90.25]);
  assert.equal(next.debts[0].id, state.debts[0].id);
  assert.equal(next.debts[0].initialTransactionId, principal.id);
  assert.equal(next.debts[0].accountId, cash.id);
  assert.equal(next.debts[0].currentBalance, 90.25);
  assert.equal(getDebtContactSummary(next.debts[0], next.transactions).netBalance, 90.25);
  assert.equal(state.transactions[1].amount, 100);
  assert.equal(state.accounts[0].balance, 930);
  assert.deepEqual(applyIndividualDebtEdit(next, 'principal', edit), { ok: true, changed: false });
});

test('reduces a borrowed principal and updates a repayment without reversing either transfer', () => {
  const state = fixture('borrowed');
  const smaller = edited(applyIndividualDebtEdit(state, 'principal', { amount: 80, date: firstDay, accountId: cash.id }));
  assert.equal(smaller.transactions[1].toAccountId, cash.id);
  assert.equal(smaller.debts[0].currentBalance, 50);
  assert.deepEqual(smaller.accounts.map(({ balance }) => balance), [970, 80, -50]);
  const paid = edited(applyIndividualDebtEdit(smaller, 'repayment', { amount: 80, date: secondDay, note: '' }));
  assert.equal(paid.transactions[0].note, '');
  assert.equal(paid.transactions[0].fromAccountId, bank.id);
  assert.equal(paid.transactions[0].toAccountId, debtAccount.id);
  assert.deepEqual(paid.accounts.map(({ balance }) => balance), [920, 80, 0]);
  assert.equal(paid.debts[0].status, 'settled');
});

test('rejects edits that make a repayment underfunded or move it ahead of the debt', () => {
  for (const type of ['lent', 'borrowed'] as const) {
    const state = fixture(type);
    rejection(applyIndividualDebtEdit(state, 'principal', { amount: 29.99, date: firstDay }), /repayment/);
    rejection(applyIndividualDebtEdit(state, 'principal', { amount: 100, date: '2026-10-04' }), /repayment/);
    rejection(applyIndividualDebtEdit(state, 'repayment', { amount: 100.01, date: secondDay }), /repayment/);
    rejection(applyIndividualDebtEdit(state, 'repayment', { amount: 30, date: '2026-09-30' }), /repayment/);
    assert.deepEqual(state, fixture(type));
  }
});

test('a repayment that was already underfunded can be corrected and cannot be made worse', () => {
  const state = fixture();
  state.transactions[0] = { ...state.transactions[0], debtActionType: 'settle', amount: 120 };
  rejection(applyIndividualDebtEdit(state, 'repayment', { amount: 121, date: secondDay }), /repayment/);
  const next = edited(applyIndividualDebtEdit(state, 'repayment', { amount: 100, date: secondDay }));
  assert.equal(next.transactions[0].debtActionType, 'settle');
  assert.equal(next.debts[0].status, 'settled');
});

test('increasing an early repayment cannot consume the balance needed for a later repayment', () => {
  const state = fixture();
  state.transactions.unshift({
    ...state.transactions[0], id: 'later-repayment', date: '2026-10-04', amount: 60,
  });
  rejection(applyIndividualDebtEdit(state, 'repayment', { amount: 40.01, date: secondDay }), /repayment/);
  const next = edited(applyIndividualDebtEdit(state, 'repayment', { amount: 40, date: secondDay }));
  assert.equal(next.debts[0].status, 'settled');
  assert.equal(next.transactions[0], state.transactions[0]);
});

test('preserves an explicit opening balance when validating and projecting a repayment', () => {
  const state = fixture();
  state.transactions.pop();
  state.debts[0] = { ...state.debts[0], openingBalancePaise: 10_000, initialTransactionId: undefined };
  rejection(applyIndividualDebtEdit(state, 'repayment', { amount: 100.01, date: secondDay }), /repayment/);
  const next = edited(applyIndividualDebtEdit(state, 'repayment', { amount: 30.01, date: secondDay }));
  assert.equal(next.debts[0].openingBalancePaise, 10_000);
  assert.equal(next.debts[0].currentBalance, 69.99);
});

test('rejects invalid inputs, duplicate identity, and ineligible replacement accounts', () => {
  const state = fixture();
  const edit = { amount: 100, date: firstDay };
  for (const amount of [0, -1, 0.001, 1.001, Infinity, NaN, Number.MAX_SAFE_INTEGER]) {
    rejection(applyIndividualDebtEdit(state, 'principal', { ...edit, amount }), /positive amount/);
  }
  rejection(applyIndividualDebtEdit(state, 'principal', { ...edit, date: '2026-02-30' }), /valid transaction date/);
  rejection(applyIndividualDebtEdit(state, 'principal', { ...edit, accountId: debtAccount.id }), /active bank or cash/);
  state.accounts.push({ ...cash, id: 'archived', isArchived: true }, { ...bank, id: 'credit', type: 'credit' });
  for (const accountId of ['archived', 'credit', 'unknown']) {
    rejection(applyIndividualDebtEdit(state, 'principal', { ...edit, accountId }), /active bank or cash/);
  }
  state.transactions.push(state.transactions[1]);
  rejection(applyIndividualDebtEdit(state, 'principal', edit), /identity is ambiguous/);
});

test('protects group records, non-cash adjustments and independent companion postings', () => {
  const edit = { amount: 100, date: firstDay, note: 'Changed' };
  const groupMarkers: Partial<Transaction>[] = [
    { groupExpenseId: 'expense' }, { groupSettlementId: 'settlement' },
    { groupSettlementAdjustmentPaise: -10_000 }, { unlinkedFromGroupId: 'closed-group' },
  ];
  for (const markers of groupMarkers) {
    const state = fixture();
    state.transactions[1] = { ...state.transactions[1], ...markers };
    rejection(applyIndividualDebtEdit(state, 'principal', edit), /group record/);
  }
  const state = fixture();
  state.transactions[1].isBalanceAdjustment = true;
  rejection(applyIndividualDebtEdit(state, 'principal', edit), /adjustment/);
  state.transactions[1].isBalanceAdjustment = false;
  state.transactions[0].parentTransactionId = 'principal';
  rejection(applyIndividualDebtEdit(state, 'principal', edit), /posting linked/);
});

test('locks the amount and date with an existing non-cash settlement and protects linked cash payments', () => {
  const state = fixture();
  const adjustment: Transaction = {
    ...state.transactions[0], id: 'adjustment', groupSettlementAdjustmentPaise: -1000,
    groupSettlementId: 'settlement', amount: 10, fromAccountId: debtAccount.id, toAccountId: debtAccount.id,
  };
  state.transactions.push(adjustment);
  rejection(applyIndividualDebtEdit(state, 'principal', { amount: 99, date: firstDay }), /linked settlement/);
  rejection(applyIndividualDebtEdit(state, 'principal', { amount: 100, date: '2026-10-02' }), /linked settlement/);
  const next = edited(applyIndividualDebtEdit(state, 'principal', { amount: 100, date: firstDay, note: 'Fixed note', accountId: cash.id }));
  assert.equal(next.transactions[2], adjustment);
  assert.equal(next.debts[0].currentBalance, 60);
  state.groupSettlementLinks.existing = {
    groupId: 'group', settlementId: 'settlement', postingKey: 'existing',
    mode: 'existing_tx', transactionId: 'principal', linkedAt: firstDay,
  };
  rejection(applyIndividualDebtEdit(state, 'principal', { amount: 100, date: firstDay, note: 'Fixed note' }), /group record/);
});

function submitGeneralDebtEdit(state: ReturnType<typeof fixture>, id: string, patch: Partial<Transaction>) {
  const plan = planTransactionEdit(state, id, patch);
  if (plan.kind !== 'debt') assert.fail(JSON.stringify(plan));
  return applyIndividualDebtEdit(state, id, plan.edit);
}

test('the shared general editor dispatches an in-place edit to the canonical debt action', () => {
  for (const type of ['lent', 'borrowed'] as const) {
    const state = fixture(type);
    const original = state.transactions[1];
    const accountPatch = type === 'lent' ? { fromAccountId: cash.id } : { toAccountId: cash.id };
    const next = edited(submitGeneralDebtEdit(state, original.id, { amount: 125, date: '2026-10-02', note: ' Corrected ', ...accountPatch }));
    assert.equal(next.transactions.length, 2);
    assert.equal(next.transactions[0], state.transactions[0]);
    assert.equal(next.transactions[1].id, original.id);
    assert.equal(next.transactions[1].debtId, original.debtId);
    assert.deepEqual(next.transactions[1].tags, original.tags);
    assert.equal(next.transactions[1].note, 'Corrected');
    assert.equal(next.debts[0].initialTransactionId, original.id);
    assert.equal(next.debts[0].currentBalance, 95);
    assert.deepEqual(next.accounts.map(account => account.balance), type === 'lent' ? [1030, -125, 95] : [970, 125, -95]);
  }
});

test('direct general action requests cannot rewrite debt identity, chronology, or settlement dependencies', () => {
  const state = fixture();
  const original = state.transactions[1];
  for (const patch of [
    { id: 'different' }, { debtId: 'different' }, { type: 'income' as const },
    { debtActionType: 'settle' }, { toAccountId: cash.id }, { fromAccountId: undefined },
    { time: '03:15 PM' }, { tags: ['Borrowed'] },
  ]) {
    assert.equal(planTransactionEdit(state, original.id, patch).kind, 'reject');
  }
  rejection(submitGeneralDebtEdit(state, original.id, { amount: 29.99 }), /repayment/);
  rejection(submitGeneralDebtEdit(state, original.id, { date: '2026-10-04' }), /repayment/);
  state.groupSettlementLinks.existing = {
    groupId: 'group', settlementId: 'settlement', postingKey: 'existing',
    mode: 'existing_tx', transactionId: 'repayment', linkedAt: firstDay,
  };
  rejection(submitGeneralDebtEdit(state, original.id, { amount: 110 }), /linked settlement/);
  rejection(submitGeneralDebtEdit(state, original.id, { date: '2026-10-02' }), /linked settlement/);
  const edit = edited(submitGeneralDebtEdit(state, original.id, { note: 'New note', fromAccountId: cash.id }));
  assert.equal(edit.transactions[1].fromAccountId, cash.id);
  assert.equal(edit.transactions[0], state.transactions[0]);
  assert.equal(planTransactionEdit(state, 'repayment', { date: firstDay }).kind, 'reject');
  assert.match(getTransactionDeletionBlock(state, [original], [state.transactions[0]]) ?? '', /linked settlement/);
  assert.match(getTransactionDeletionBlock(state, [state.transactions[0]], [original]) ?? '', /Split Expenses/);
});

test('forward links, holding back-links and linked fee companions restrict editing to the passbook note', () => {
  const state = fixture();
  const base = { ...state.transactions[1], debtId: undefined, type: 'expense' as const, toAccountId: undefined, toAccountName: undefined, tags: ['Trade'] };
  const rows = [
    { ...base, id: 'forward', investmentTransactionId: 'trade' },
    { ...base, id: 'cash-link' },
    { ...base, id: 'fee-link' },
    { ...base, id: 'companion', parentTransactionId: 'cash-link' },
  ];
  const holding: InvestmentHolding = {
    id: 'holding', symbol: 'SYMBOL', name: 'Test holding', assetType: 'stock', dematAccountId: 'demat',
    quantity: 2, averageBuyPrice: 50, currentPrice: 51, lastPriceUpdate: firstDay,
    transactions: [{
      id: 'trade', holdingId: 'holding', type: 'buy', date: firstDay, quantity: 2, price: 50,
      totalAmount: 100, linkedTransactionId: 'cash-link', linkedFeeTransactionId: 'fee-link',
    }],
  };
  const ledger = { ...state, transactions: rows, holdings: [holding] };
  for (const row of rows) {
    assert.equal(getTransactionEditPolicy(ledger, row).kind, 'investment');
    for (const patch of [{ amount: 1 }, { date: secondDay }, { fromAccountId: cash.id }, { tags: [] }]) {
      const plan = planTransactionEdit(ledger, row.id, patch);
      if (plan.kind !== 'reject') assert.fail(JSON.stringify(plan));
      assert.match(plan.reason, /Investments/);
    }
    const plan = planTransactionEdit(ledger, row.id, { note: 'Passbook annotation' });
    if (plan.kind !== 'metadata') assert.fail(JSON.stringify(plan));
    assert.deepEqual(plan.transaction, { ...row, note: 'Passbook annotation' });
    assert.match(getTransactionDeletionBlock(ledger, [row], rows.filter(tx => tx.id !== row.id)) ?? '', /Investments/);
  }
  assert.equal(holding.transactions?.[0].totalAmount, 100);
});

test('deleting a principal cannot leave a legacy or explicit repayment unsupported', () => {
  for (const type of ['lent', 'borrowed'] as const) {
    const state = fixture(type);
    const [repayment, principal] = state.transactions;
    assert.match(getTransactionDeletionBlock(state, [principal], [repayment]) ?? '', /repayment/);
    const explicit = { ...repayment, debtActionType: 'settle' };
    assert.match(getTransactionDeletionBlock({ ...state, transactions: [explicit, principal] }, [principal], [explicit]) ?? '', /repayment/);
    assert.equal(getTransactionDeletionBlock(state, [repayment], [principal]), undefined);
    assert.deepEqual(state.transactions, [repayment, principal]);
  }
});

test('Bin restore validates repayment chronology and retains transaction and contact identity', () => {
  const state = fixture();
  const [repayment, principal] = state.transactions;
  const empty = { ...state, transactions: [] };
  for (const candidate of [repayment, { ...repayment, debtActionType: 'settle' }]) {
    const attempt = preparePersonalTransactionRestore(empty, [candidate]);
    if (attempt.ok) assert.fail('Restore must leave an unsupported repayment in the Bin');
    assert.match(attempt.reason, /repayment/);
  }
  const future = { ...principal, date: '2026-10-04' };
  assert.equal(preparePersonalTransactionRestore({ ...state, transactions: [future] }, [repayment]).ok, false);
  assert.equal(preparePersonalTransactionRestore({ ...empty, debts: [] }, [principal]).ok, false);
  assert.equal(preparePersonalTransactionRestore({ ...empty, accounts: [bank] }, [principal]).ok, false);
  const next = preparePersonalTransactionRestore(empty, [repayment, principal, repayment]);
  if (!next.ok) assert.fail(next.reason);
  assert.deepEqual(next.ledger.transactions, state.transactions);
  assert.equal(next.ledger.debts[0].id, state.debts[0].id);
  assert.equal(next.ledger.debts[0].currentBalance, 70);
  assert.deepEqual(next.ledger.accounts.map(account => account.balance), state.accounts.map(account => account.balance));
  const repeat = preparePersonalTransactionRestore({ ...state, ...next.ledger }, [repayment]);
  assert.deepEqual(repeat, next);
});

test('a deleted legacy repayment keeps its classification if the active ledger changes before restore', () => {
  const original = fixture();
  const [repayment] = original.transactions;
  const repaymentIds = getRemovedDebtRepaymentIds(original, [repayment]);
  assert.deepEqual(repaymentIds, [repayment.id]);
  const borrowed = fixture('borrowed');
  const laterState = { ...borrowed, transactions: [borrowed.transactions[1]] };
  const result = preparePersonalTransactionRestore(laterState, [repayment], laterState.debts, laterState.accounts, repaymentIds);
  if (result.ok) assert.fail('The recorded repayment must not be restored as new principal');
  assert.match(result.reason, /repayment/);
});

test('independent transactions retain general editing, deletion and idempotent restore', () => {
  const state = fixture();
  const ordinary: Transaction = {
    id: 'ordinary', type: 'expense', amount: 10, date: firstDay, createdAt: firstDay,
    fromAccountId: bank.id, fromAccountName: bank.name, categoryId: 'food', categoryName: 'Food', note: 'Lunch', tags: [],
  };
  const ledger = { ...state, transactions: [...state.transactions, ordinary] };
  const edit = planTransactionEdit(ledger, ordinary.id, { amount: 15, date: secondDay, tags: ['Food'] });
  if (edit.kind !== 'update') assert.fail(JSON.stringify(edit));
  assert.deepEqual(edit.transaction, { ...ordinary, amount: 15, date: secondDay, tags: ['Food'] });
  assert.equal(planTransactionEdit(ledger, ordinary.id, { debtId: 'rahul' }).kind, 'reject');
  assert.equal(getTransactionDeletionBlock(ledger, [ordinary], state.transactions), undefined);
  const restored = preparePersonalTransactionRestore(state, [edit.transaction, edit.transaction]);
  if (!restored.ok) assert.fail(restored.reason);
  assert.deepEqual(restored.ledger.transactions, [edit.transaction, ...state.transactions]);
  assert.deepEqual(restored.ledger.debts, state.debts);
  assert.equal(restored.ledger.accounts[0].balance, 915);
});

test('the general editor projection stays whole after an IndexedDB abort, retry and reopening', async () => {
  const key = 'test-individual-debt-edit';
  const previousWindow = globalThis.window;
  const originalPut = IDBObjectStore.prototype.put;
  const state = fixture();
  const update = edited(submitGeneralDebtEdit(state, 'principal', { amount: 120, date: firstDay, fromAccountId: cash.id }));
  globalThis.window = {
    indexedDB,
    addEventListener: () => {},
    localStorage: { setItem: () => { throw new Error('Storage quota exceeded'); } },
  } as unknown as Window & typeof globalThis;
  const reopen = () => new Promise<typeof state>((resolve, reject) => {
    const open = indexedDB.open('finsync_db_v1');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('keyval_store', 'readonly');
      const request = tx.objectStore('keyval_store').get(key);
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.oncomplete = () => { db.close(); resolve(request.result); };
    };
  });
  try {
    const writer = new DebouncedStorageWriter<typeof state>(key, 1000);
    writer.scheduleSave(state);
    assert.equal(await writer.flushDurable(), true);
    IDBObjectStore.prototype.put = function(value: unknown, localKey?: IDBValidKey) {
      const request = originalPut.call(this, value, localKey);
      if (localKey === key) request.addEventListener('success', () => request.transaction?.abort());
      return request;
    };
    writer.scheduleSave({ ...state, ...update });
    assert.equal(await writer.flushDurable(), false);
    const previous = await reopen();
    assert.deepEqual(previous.transactions, state.transactions);
    assert.deepEqual(previous.accounts, state.accounts);
    assert.deepEqual(previous.debts, state.debts);

    IDBObjectStore.prototype.put = originalPut;
    assert.equal(await writer.flushDurable(), true);
    const persisted = await reopen();
    assert.deepEqual(persisted.transactions, update.transactions);
    assert.deepEqual(persisted.accounts, update.accounts);
    assert.deepEqual(persisted.debts, update.debts);
    assert.deepEqual(applyIndividualDebtEdit(persisted, 'principal', { amount: 120, date: firstDay, accountId: cash.id }), { ok: true, changed: false });
  } finally {
    IDBObjectStore.prototype.put = originalPut;
    globalThis.window = previousWindow;
  }
});
