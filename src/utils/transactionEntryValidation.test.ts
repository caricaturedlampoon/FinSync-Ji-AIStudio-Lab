import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Account, Category, Loan, Transaction } from '../types';
import { recalculateBalances } from './csvEngine';
import { generateHistoricalEmiCatchup } from './loanAmortizationEngine';
import { getOrdinaryTransactionCreationIssue, getOrdinaryTransactionIssue, planTransactionEdit } from './transactionIntegrity';

const cash: Account = {
  id: 'cash', name: 'Cash', type: 'cash', icon: 'Wallet', color: '', initialBalance: 100,
  balance: 100, includeInNetLiquid: true, createdAt: '2026-01-01',
};
const demat: Account = { ...cash, id: 'demat', name: 'Demat', type: 'demat' };
const ledger = {
  accounts: [
    cash, demat, { ...cash, id: 'archived', isArchived: true },
    { ...cash, id: 'debt', type: 'debt' as const },
    { ...cash, id: 'system', isSystemDebtAccount: true },
    { ...cash, id: 'loan', isSystemLoanAccount: true }, { ...cash, id: 'locked', isLocked: true },
  ],
  categories: [
    { id: 'food', name: 'Food', type: 'expense', icon: 'Tag', color: '' },
    { id: 'salary', name: 'Salary', type: 'income', icon: 'Tag', color: '' },
  ] satisfies Category[],
  debts: [], groupExpenses: [],
};
const expense: Transaction = {
  id: 'tx1', date: '2024-02-29', time: '08:40 PM', type: 'expense', amount: 99.99,
  categoryId: 'food', fromAccountId: cash.id, fromAccountName: cash.name,
  note: '', tags: [], createdAt: '2024-02-29T01:45:00Z',
};
const transfer: Transaction = {
  ...expense, type: 'transfer', toAccountId: demat.id, categoryId: undefined, isInvestmentTransfer: true,
};

test('ordinary creates and edit plans reject nonpositive, nonfinite and fractional-paise amounts', () => {
  for (const amount of [0, -10, NaN, Infinity]) {
    assert.equal(getOrdinaryTransactionIssue(ledger, { ...expense, amount }), 'Please enter an amount greater than ₹0.');
    assert.deepEqual(planTransactionEdit({ ...ledger, transactions: [expense] }, expense.id, { amount }), {
      kind: 'reject', reason: 'Please enter an amount greater than ₹0.',
    });
  }
  assert.equal(getOrdinaryTransactionIssue(ledger, { ...expense, amount: Number.MAX_SAFE_INTEGER }), 'Enter an amount with at most two decimal places.');
  assert.equal(getOrdinaryTransactionIssue(ledger, { ...expense, amount: 1.001 }), 'Enter an amount with at most two decimal places.');
  assert.deepEqual(planTransactionEdit({ ...ledger, transactions: [expense] }, expense.id, { amount: 1.001 }), {
    kind: 'reject', reason: 'Enter an amount with at most two decimal places.',
  });
  assert.equal(getOrdinaryTransactionIssue(ledger, expense), undefined);
});

test('ordinary saves require a real calendar date and an in-range time', () => {
  for (const date of ['2026-02-29', '2026-04-31', '2026-13-01', '2026-12-03T00:00:00Z', '']) {
    assert.match(getOrdinaryTransactionIssue(ledger, { ...expense, date })!, /valid transaction date/);
  }
  for (const time of [undefined, '24:00', '10:60 AM', '00:01 AM', '13:00 PM', '12:30:99 PM', '08:40 PM extra']) {
    assert.match(getOrdinaryTransactionIssue(ledger, { ...expense, time })!, /valid transaction time/);
  }
  for (const time of ['00:00', '12:00 AM', '12:00 PM', '23:59', '2:30 pm', '14:30:15']) {
    assert.equal(getOrdinaryTransactionIssue(ledger, { ...expense, time }), undefined);
  }
});

test('requires eligible selections and categories for the current type', () => {
  for (const id of ['', 'deleted', 'archived', 'debt', 'system', 'loan', 'locked']) {
    assert.match(getOrdinaryTransactionIssue(ledger, { ...expense, fromAccountId: id })!, /eligible account/);
  }
  for (const categoryId of [undefined, 'deleted', 'salary']) {
    assert.match(getOrdinaryTransactionIssue(ledger, { ...expense, categoryId })!, /expense category/);
  }
  assert.match(getOrdinaryTransactionIssue(ledger, { ...expense, type: 'income' })!, /income category/);
  assert.equal(getOrdinaryTransactionIssue(ledger, { ...expense, type: 'income', categoryId: 'salary' }), undefined);
});

test('requires two distinct eligible transfer accounts in both creation and independent edits', () => {
  for (const toAccountId of [undefined, '', 'deleted', 'archived', 'debt', 'locked', cash.id]) {
    const issue = getOrdinaryTransactionIssue(ledger, { ...transfer, toAccountId });
    assert.match(issue!, toAccountId === cash.id ? /different From and To/ : /eligible To/);
    assert.deepEqual(planTransactionEdit({ ...ledger, transactions: [transfer] }, transfer.id, { toAccountId }), {
      kind: 'reject', reason: issue,
    });
  }
  assert.equal(getOrdinaryTransactionIssue(ledger, transfer), undefined);
  assert.deepEqual(planTransactionEdit({ ...ledger, transactions: [transfer] }, transfer.id, { note: 'Investment funding' }), {
    kind: 'update', transaction: { ...transfer, note: 'Investment funding' },
  });
});

test('canonical Demat remains eligible for ordinary transfers, expenses and income', () => {
  assert.equal(getOrdinaryTransactionIssue(ledger, { ...expense, fromAccountId: demat.id }), undefined);
  assert.equal(getOrdinaryTransactionIssue(ledger, { ...expense, type: 'income', categoryId: 'salary', fromAccountId: demat.id }), undefined);
  assert.equal(getOrdinaryTransactionIssue(ledger, { ...transfer, fromAccountId: demat.id, toAccountId: cash.id }), undefined);
});

test('historical edits retain absent time and transaction identity without letting new records omit time', () => {
  const existing = { ...expense, time: undefined };
  const editLedger = { ...ledger, transactions: [existing] };
  assert.deepEqual(planTransactionEdit(editLedger, existing.id, { note: 'Edited' }), {
    kind: 'update', transaction: { ...existing, note: 'Edited' },
  });
  assert.equal(planTransactionEdit({ ...ledger, transactions: [expense] }, expense.id, { time: undefined }).kind, 'reject');
  assert.equal(planTransactionEdit(editLedger, existing.id, { categoryId: 'deleted' }).kind, 'reject');
});

test('ordinary creation cannot use caller-supplied linkage or balance-adjustment flags', () => {
  const { id, createdAt, ...ordinary } = expense;
  assert.equal(getOrdinaryTransactionCreationIssue(ledger, ordinary), undefined);
  for (const flag of [
    { debtId: 'debt' }, { loanId: 'loan' }, { isBalanceAdjustment: true },
    { groupSettlementAdjustmentPaise: 100 }, { tags: ['GroupSettlement'] },
  ]) {
    assert.match(getOrdinaryTransactionCreationIssue(ledger, { ...ordinary, ...flag })!, /original workflow/);
  }
});

test('canonical loan catch-up postings keep the system liability account, categories and balance projection', () => {
  const fundingAccount = { ...cash, initialBalance: 5000 };
  const loanAccount: Account = {
    ...cash, id: 'loan', type: 'debt', initialBalance: -1000, isLocked: true, isSystemLoanAccount: true,
  };
  const loan: Loan = {
    id: 'loan1', name: 'Loan', totalAmount: 1000, emiAmount: 510, interestRate: 12,
    startDate: '2024-01-15', paymentDay: 15, fundingAccountId: cash.id, loanAccountId: loanAccount.id,
    isActive: true, createdAt: '2024-01-15',
  };
  const transactions = generateHistoricalEmiCatchup({
    loan, fundingAccount, loanAccount, interestCategory: { id: 'interest', name: 'Interest Paid' },
  }).transactions.map((row, index): Transaction => ({ ...row, id: `tx_loan_123_${index}` }));
  const loanLedger = { ...ledger, accounts: [fundingAccount, loanAccount], transactions };
  assert.equal(transactions.length, 4);
  assert.deepEqual(recalculateBalances(loanLedger.accounts, transactions).map(account => account.balance), [3985, 0]);
  for (const row of transactions) {
    if (row.type === 'transfer') {
      assert.equal(row.toAccountId, loanAccount.id);
      assert.equal(row.categoryId, undefined);
    } else {
      assert.equal(row.categoryId, 'interest');
    }
    assert.deepEqual(planTransactionEdit(loanLedger, row.id, { note: 'Linked loan posting' }), {
      kind: 'metadata', transaction: { ...row, note: 'Linked loan posting' },
    });
    assert.equal(planTransactionEdit(loanLedger, row.id, { amount: 1 }).kind, 'reject');
  }
});

test('a canonical credit card bill payment keeps its transfer direction, bill label and accounting', () => {
  const card: Account = { ...cash, id: 'card', type: 'credit', name: 'Card', initialBalance: -80 };
  const bill: Transaction = {
    ...transfer, id: 'tx_cc_pay_123', toAccountId: card.id, toAccountName: card.name,
    time: undefined, categoryName: 'Bill Payment', tags: ['CreditCardPayment', 'Bill'], isInvestmentTransfer: undefined,
  };
  const billLedger = { ...ledger, accounts: [...ledger.accounts, card], transactions: [bill] };
  assert.deepEqual(planTransactionEdit(billLedger, bill.id, { note: 'Paid statement' }), {
    kind: 'metadata', transaction: { ...bill, note: 'Paid statement' },
  });
  const plan = planTransactionEdit(billLedger, bill.id, { amount: 50 });
  assert.deepEqual(plan, { kind: 'update', transaction: { ...bill, amount: 50 } });
  if (plan.kind !== 'update') assert.fail('Expected editable bill amount');
  const balances = recalculateBalances([cash, card], [plan.transaction]).map(account => account.balance);
  assert.deepEqual(balances, [50, -30]);
  for (const patch of [{ type: 'income' as const }, { toAccountId: demat.id }, { fromAccountId: 'system' }, { tags: ['Bill'] }]) {
    assert.equal(planTransactionEdit(billLedger, bill.id, patch).kind, 'reject');
  }
});
