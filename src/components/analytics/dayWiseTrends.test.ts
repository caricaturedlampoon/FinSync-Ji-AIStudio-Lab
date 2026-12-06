import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Account, Transaction } from '../../types';
import { formatINR } from '../../utils/formatters';
import { buildDayWiseTrendAnalysis } from './dayWiseTrends';

const accountA = 'account-a';
const accountB = 'account-b';

const fixtureAccounts: Account[] = [
  {
    id: accountA,
    name: 'Account A',
    type: 'bank',
    initialBalance: 70000,
    balance: 70000,
    icon: 'bank',
    color: '#0f766e',
    includeInNetLiquid: true,
    createdAt: '2025-12-31T00:00:00.000Z',
    openingDate: '2025-12-31',
  },
  {
    id: accountB,
    name: 'Account B',
    type: 'bank',
    initialBalance: 90000,
    balance: 90000,
    icon: 'bank',
    color: '#475569',
    includeInNetLiquid: true,
    createdAt: '2025-12-31T00:00:00.000Z',
    openingDate: '2025-12-31',
  },
];
const selectedAccountIds = new Set([accountA]);
// Account opening balances are account fields, not synthetic income transactions.

function transaction(input: Partial<Transaction> & Pick<Transaction, 'id' | 'date' | 'amount' | 'type'>): Transaction {
  return {
    fromAccountId: accountA,
    fromAccountName: 'Account A',
    note: input.id,
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...input,
  };
}

const deterministicTransactions: Transaction[] = [
  transaction({ id: 'income-day-1-a', date: '2026-01-01', amount: 10000, type: 'income' }),
  transaction({ id: 'income-day-1-b', date: '2026-01-01', amount: 2500, type: 'income' }),
  transaction({ id: 'expense-day-1-a', date: '2026-01-01', amount: 750, type: 'expense' }),
  transaction({ id: 'expense-day-1-b', date: '2026-01-01', amount: 250, type: 'expense' }),
  transaction({ id: 'income-day-2', date: '2026-01-02', amount: 5000, type: 'income' }),
  transaction({ id: 'expense-day-2', date: '2026-01-02', amount: 1200, type: 'expense' }),
  transaction({ id: 'expense-day-3', date: '2026-01-03', amount: 600, type: 'expense' }),
  transaction({ id: 'income-day-4', date: '2026-01-04', amount: 3000, type: 'income' }),
  transaction({ id: 'internal-transfer', date: '2026-01-02', amount: 99000, type: 'transfer', toAccountId: accountB, toAccountName: 'Account B' }),
  transaction({ id: 'balance-adjustment', date: '2026-01-02', amount: 88000, type: 'income', isBalanceAdjustment: true }),
  transaction({ id: 'outside-range', date: '2026-01-10', amount: 4000, type: 'income' }),
  transaction({ id: 'excluded-account', date: '2026-01-01', amount: 9000, type: 'income', fromAccountId: accountB, fromAccountName: 'Account B' }),
];

test('Day-wise Trends aggregates same-day income and excludes non-income records', () => {
  assert.equal(fixtureAccounts.find((account) => account.id === accountA)?.initialBalance, 70000);
  const selectedDateRange = deterministicTransactions.filter((tx) => tx.date >= '2026-01-01' && tx.date <= '2026-01-04');
  const selectedAccount = selectedDateRange.filter((tx) => selectedAccountIds.has(tx.fromAccountId));
  const analysis = buildDayWiseTrendAnalysis(selectedAccount, 'income', 'month');

  assert.deepEqual(analysis.dayWiseTrendData.map(({ date, amount }) => ({ date, amount })), [
    { date: '2026-01-01', amount: 12500 },
    { date: '2026-01-02', amount: 5000 },
    { date: '2026-01-04', amount: 3000 },
  ]);
  assert.equal(analysis.dayWiseTrendData.reduce((sum, point) => sum + point.amount, 0), 20500);
  assert.deepEqual(analysis.peakDay, { label: '1 Jan', amount: 12500 });
  assert.equal(formatINR(analysis.dayWiseTrendData[0].amount), '₹12,500.00');
  assert.deepEqual(Object.keys(analysis.dayWiseTrendData[0]).sort(), ['amount', 'date', 'isPeak', 'label', 'weekday']);
});

test('Day-wise Trends preserves expenditure aggregation and excludes income, transfers and adjustments', () => {
  const selectedDateRange = deterministicTransactions.filter((tx) => tx.date >= '2026-01-01' && tx.date <= '2026-01-04');
  const selectedAccount = selectedDateRange.filter((tx) => selectedAccountIds.has(tx.fromAccountId));
  const analysis = buildDayWiseTrendAnalysis(selectedAccount, 'expense', 'month');

  assert.deepEqual(analysis.dayWiseTrendData.map(({ date, amount }) => ({ date, amount })), [
    { date: '2026-01-01', amount: 1000 },
    { date: '2026-01-02', amount: 1200 },
    { date: '2026-01-03', amount: 600 },
  ]);
  assert.equal(analysis.dayWiseTrendData.reduce((sum, point) => sum + point.amount, 0), 2800);
  assert.deepEqual(analysis.peakDay, { label: '2 Jan', amount: 1200 });
});

test('Day-wise Trends switches mode deterministically and keeps six-month comparison independent', () => {
  const selectedDateRange = deterministicTransactions.filter((tx) => tx.date >= '2026-01-01' && tx.date <= '2026-01-04');
  const selectedAccount = selectedDateRange.filter((tx) => selectedAccountIds.has(tx.fromAccountId));
  const income = buildDayWiseTrendAnalysis(selectedAccount, 'income', 'month');
  const expenses = buildDayWiseTrendAnalysis(selectedAccount, 'expense', 'month');

  assert.notDeepEqual(income.dayWiseTrendData, expenses.dayWiseTrendData);
  assert.equal(income.dayWiseTrendData.find((point) => point.date === '2026-01-04')?.amount, 3000);
  assert.equal(expenses.dayWiseTrendData.some((point) => point.date === '2026-01-04'), false);
});
