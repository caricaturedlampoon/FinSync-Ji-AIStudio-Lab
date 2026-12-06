import test from 'node:test';
import assert from 'node:assert/strict';
import { filterGroupHistory, inDateRange, sortByDateAmount, timelineToDateRange } from './transactionList';

test('transaction list helpers sort without mutation and match dates', () => {
  const rows = [
    { id: 'a', date: '2026-01-02', amount: 100 },
    { id: 'b', date: '2026-01-01', amount: 100 },
    { id: 'c', date: '2026-01-03', amount: 250 },
  ];
  assert.deepEqual(sortByDateAmount(rows, 'highest').map(r => r.id), ['c', 'a', 'b']);
  assert.deepEqual(rows.map(r => r.id), ['a', 'b', 'c']);
  assert.equal(inDateRange('2026-01-02', { from: '2026-01-02', to: '2026-01-02' }), true);
  assert.equal(inDateRange('2026-01-03', { from: '2026-01-02', to: '2026-01-02' }), false);
});

test('group history combines displayed-name search, type, member, date and sort filters', () => {
  const rows = [
    { id: 'expense-1', date: '2026-01-03', amount: 300, type: 'expense' as const, searchText: 'Dinner · paid by Alice · Bob', memberIds: ['alice', 'bob'] },
    { id: 'settlement-1', date: '2026-01-02', amount: 150, type: 'settlement' as const, searchText: 'Alice paid Bob', memberIds: ['alice', 'bob'] },
    { id: 'expense-2', date: '2026-01-01', amount: 500, type: 'expense' as const, searchText: 'Taxi · paid by Carol · Alice', memberIds: ['carol', 'alice'] },
  ];
  assert.deepEqual(filterGroupHistory(rows, { query: 'alice', memberId: 'alice', type: 'expense', from: '2026-01-01', to: '2026-01-03', sort: 'highest' }).map(row => row.id), ['expense-2', 'expense-1']);
  assert.deepEqual(filterGroupHistory(rows, { type: 'settlement', sort: 'oldest' }).map(row => row.id), ['settlement-1']);
});

test('timeline filters produce local inclusive ranges for themed date controls', () => {
  const now = new Date(2026, 5, 17);
  assert.deepEqual(timelineToDateRange('week', '', '', now), { from: '2026-06-11', to: '2026-06-17' });
  assert.deepEqual(timelineToDateRange('month', '', '', now), { from: '2026-06-01', to: '2026-06-17' });
  assert.deepEqual(timelineToDateRange('year', '', '', now), { from: '2026-01-01', to: '2026-06-17' });
  assert.deepEqual(timelineToDateRange('month_2026_05', '', '', now), { from: '2026-05-01', to: '2026-05-31' });
  assert.deepEqual(timelineToDateRange('year_2025', '', '', now), { from: '2025-01-01', to: '2025-12-31' });
  assert.deepEqual(timelineToDateRange('custom', '2026-05-01', '2026-05-03', now), { from: '2026-05-01', to: '2026-05-03' });
});
