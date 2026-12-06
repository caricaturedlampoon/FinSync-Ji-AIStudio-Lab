import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Debt } from '../types';
import type { GroupMember } from '../types/groupExpense';
import { getLocalGroupMemberDisplayName, getMemberDisplayName } from './groupExpenseEngine';

const contact: Debt = {
  id: 'contact-1', personName: 'Local alias', type: 'lent', principalAmount: 0, currentBalance: 0,
  status: 'settled', createdAt: '2026-01-01', groupMemberships: [{ groupId: 'g1', memberId: 'member-1' }],
};
const member = (status: GroupMember['status'], uid: string | null = null): GroupMember => ({
  memberId: 'member-1', uid, displayName: status === 'removed' ? 'Historical name' : 'Cloud name',
  role: 'member', status, joinedAt: 1,
});

test('active member names resolve by member ID and historical departed names remain available', () => {
  assert.equal(getMemberDisplayName('member-1', [], 'You', [member('active', 'uid-1')]), 'Cloud name');
  assert.equal(getMemberDisplayName('member-1', [], 'You', [member('removed')]), 'Historical name');
});

test('private contact renames affect only linked unregistered group display names', () => {
  assert.equal(getLocalGroupMemberDisplayName('g1', member('pending'), [contact]), 'Local alias');
  assert.equal(getLocalGroupMemberDisplayName('g1', member('active', 'uid-1'), [contact]), 'Cloud name');
  assert.equal(getLocalGroupMemberDisplayName('g1', member('left'), [contact]), 'Cloud name');
});
