import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Debt } from '../types';
import type { SharedExpense, SharedGroup, GroupMember, SettlementRecord } from '../types/groupExpense';
import { encryptBackupData, decryptBackupData } from './cryptoBackup';
import { archiveClosedGroupHistory, buildClosedGroupHistory } from './closedGroupHistory';
import { getUnifiedDebtTotals, mergeDebtLedgerContacts } from './groupDebtSummary';

const group: SharedGroup = {
  id: 'closed-trip', name: 'Coastal trip', currency: 'INR', createdBy: 'uid-a',
  createdAt: 100, updatedAt: 100, memberUIDs: ['uid-a', 'uid-b'], memberCount: 2,
  totalExpensesPaise: 0, isArchived: false, isDeleted: false,
};
const members: GroupMember[] = [
  { memberId: 'a', uid: 'uid-a', displayName: 'Asha', role: 'admin', status: 'active', joinedAt: 100 },
  { memberId: 'b', uid: 'uid-b', displayName: 'Balu', role: 'member', status: 'active', joinedAt: 100 },
];
const expense: SharedExpense = {
  id: 'exp-1', groupId: group.id, title: 'Train', description: 'Return train tickets',
  amountPaise: 20_000, currency: 'INR', payers: [{ uid: 'a', displayName: 'Asha', amountPaise: 20_000 }],
  splits: [{ uid: 'a', displayName: 'Asha', amountPaise: 10_000 }, { uid: 'b', displayName: 'Balu', amountPaise: 10_000 }],
  splitMode: 'exact', date: '2026-10-01', createdBy: 'uid-a', createdAt: 100, updatedAt: 100, isDeleted: false,
};
const settlement: SettlementRecord = {
  id: 'set-1', groupId: group.id, payerUID: 'b', payerName: 'Balu', receiverUID: 'a', receiverName: 'Asha',
  amountPaise: 4_000, currency: 'INR', status: 'confirmed', date: '2026-10-05', note: 'Cash repayment',
  createdBy: 'uid-b', createdAt: 200, updatedAt: 200,
};
const captured = () => buildClosedGroupHistory({
  group, members, expenses: [expense], settlements: [settlement], selfMemberId: 'a',
});

test('Keep Ledger captures dated, source-linked expense and settlement history per stable contact', () => {
  const history = captured();
  assert.equal(history.length, 2);
  assert.deepEqual(history.map(entry => entry.kind), ['expense', 'settlement']);
  assert.equal(history[0].date, expense.date);
  assert.equal(history[0].description, expense.description);
  assert.equal(history[0].amountPaise, 10_000);
  assert.equal(history[0].direction, 'owes_you');
  assert.equal(history[0].sourceEntityId, expense.id);
  assert.deepEqual(history[0].memberIds, ['a', 'b']);
  assert.equal(history[1].direction, 'you_received');
  assert.equal(history[1].amountPaise, settlement.amountPaise);
  assert.equal(history[1].sourceEntityId, settlement.id);
  assert.equal(history[1].groupName, group.name);
});

test('archived obligations are read-only history and do not change active debt totals', () => {
  const archived = archiveClosedGroupHistory([], captured());
  const restored = archiveClosedGroupHistory(archived, captured());
  assert.equal(restored.length, 1);
  assert.equal(restored[0].closedGroupHistory?.length, 2);
  assert.equal(restored[0].currentBalance, 0);
  assert.equal(restored[0].status, 'settled');
  const contacts = mergeDebtLedgerContacts(restored, [], []);
  assert.equal(contacts[0].closedGroupHistory.length, 2);
  assert.equal(contacts[0].transactionCount, 2);
  assert.deepEqual(getUnifiedDebtTotals(contacts), { totalReceivable: 0, totalPayable: 0 });
});

test('closed history survives encrypted backup restoration without duplicate source entries', async () => {
  const debts = archiveClosedGroupHistory([], captured());
  const encrypted = await encryptBackupData({ accounts: [], transactions: [], debts }, { customPassword: 'closed-history-test-password' });
  const decrypted = await decryptBackupData(encrypted, { password: 'closed-history-test-password' });
  assert.equal(decrypted.success, true);
  const restoredDebts = (decrypted.data as { debts: Debt[] }).debts;
  const restoredAgain = archiveClosedGroupHistory(restoredDebts, captured());
  assert.deepEqual(restoredAgain[0].closedGroupHistory?.map(entry => entry.id), debts[0].closedGroupHistory?.map(entry => entry.id));
});