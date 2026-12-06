import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getGroupSettlementActor, readGroupExpenseUi } from '../hooks/groupExpenseUiRepository';
import { IndexedDbGroupExpenseRepository } from '../groupExpenseRepository/indexedDbRepository';
import type { ActorContext } from '../groupExpenseRepository/domain';
import type { Debt, Transaction } from '../types';
import type { GroupMember, SharedGroup } from '../types/groupExpense';
import { getGroupContactMemberId, linkGroupMember, reconcileGroupContacts, resolveGroupDebtContact } from './groupDebtContact';
import { deriveGroupDebtOverviews, getUnifiedDebtTotals, mergeDebtLedgerContacts } from './groupDebtSummary';
import { DEFAULT_SYSTEM_DEBT_ACCOUNT, removeGroupFromLedgerState } from './groupPassbookSync';

const day = '2026-11-29';
const time = Date.parse(day);
const guest: ActorContext = { localIdentityId: 'user_me', deviceId: 'test-device' };
const owner: ActorContext = { ...guest, localIdentityId: 'uid-owner', authenticatedUploaderUid: 'uid-owner' };
const dates = { createdAt: time, updatedAt: time };
const debt: Debt = {
  id: 'private-debt-id', personName: 'My local label', notes: 'Keep my notes', phone: '9999999999',
  type: 'lent', principalAmount: 0, currentBalance: 0, status: 'settled', createdAt: day,
};
const self: GroupMember = { memberId: 'self', uid: 'user_me', displayName: 'You', role: 'admin', status: 'active', joinedAt: time };
const makeMember = (memberId: string, uid: string | null = null): GroupMember => ({
  memberId, uid, displayName: 'Same Name', role: 'member', status: uid ? 'active' : 'pending', joinedAt: time,
});

test('explicit contact selection retains a private ID across independent group member IDs and name matches', () => {
  const linked = linkGroupMember(linkGroupMember(debt, 'g1', 'opaque-a'), 'g2', 'opaque-b');
  assert.equal(getGroupContactMemberId(linkGroupMember(linked, 'g1', 'new-member'), 'g1'), 'opaque-a');
  assert.equal(getGroupContactMemberId(linked, 'g2'), 'opaque-b');
  const members = [self, makeMember('opaque-a'), makeMember('different-person')];
  const contacts = reconcileGroupContacts([linked], 'g1', members, 'self');
  assert.equal(contacts.length, 2);
  assert.equal(resolveGroupDebtContact('g1', members[1], contacts).id, debt.id);
  assert.notEqual(resolveGroupDebtContact('g1', members[2], contacts).id, debt.id);
  assert.equal(resolveGroupDebtContact('g2', makeMember('opaque-b'), contacts).id, debt.id);
  assert.equal(contacts[0], linked);
  assert.equal(reconcileGroupContacts(contacts, 'g1', members, 'self'), contacts);
});

test('incoming contacts survive restart, later registration and name or phone collisions', () => {
  const invited = makeMember('invite');
  const first = reconcileGroupContacts([debt], 'g1', [self, { ...invited, phone: debt.phone }], 'self');
  assert.equal(first.length, 2);
  const [original, local] = first;
  assert.equal(original, debt);
  const renamed = { ...local, personName: 'Personal nickname', notes: 'Private' };
  const restored = JSON.parse(JSON.stringify([original, renamed])) as Debt[];
  const registered = makeMember(invited.memberId, 'new-uid');
  const linked = reconcileGroupContacts(restored, 'g1', [self, registered], 'self');
  assert.equal(linked.length, 2);
  assert.equal(linked[1].id, local.id);
  assert.equal(linked[1].linkedUid, 'new-uid');
  assert.equal(linked[1].personName, 'Personal nickname');
  assert.equal(linked[1].notes, 'Private');
  const otherGroup = reconcileGroupContacts(linked, 'g2', [self, makeMember('other-slot', 'new-uid')], 'self');
  assert.equal(otherGroup.length, 2);
  assert.equal(resolveGroupDebtContact('g2', makeMember('other-slot', 'new-uid'), otherGroup).id, local.id);
  const replacement = makeMember(invited.memberId, 'corrected-uid');
  const corrected = reconcileGroupContacts(otherGroup, 'g1', [self, replacement], 'self');
  assert.equal(corrected.length, 3);
  assert.notEqual(resolveGroupDebtContact('g1', replacement, corrected).id, local.id);
  assert.equal(corrected[1].linkedUid, 'new-uid');
  assert.equal(corrected[1].notes, 'Private');
  assert.equal(reconcileGroupContacts(corrected, 'g1', [self, replacement], 'self'), corrected);
});

test('a unique confirmed UID reuses its contact across groups despite a legacy slot contact', () => {
  const primary = { ...debt, id: 'registered', linkedUid: 'uid-same', personName: 'Abhishek Singh',
    groupMemberships: [{ groupId: 'goa', memberId: 'goa-slot' }] };
  const legacy = { ...debt, id: 'legacy', personName: 'Abhishek',
    groupMemberships: [{ groupId: 'office', memberId: 'office-slot' }] };
  const member = { ...makeMember('office-slot', 'uid-same'), displayName: 'Abhishek' };
  const next = reconcileGroupContacts([primary, legacy], 'office', [self, member], 'self');
  assert.equal(resolveGroupDebtContact('office', member, next).id, primary.id);
  assert.deepEqual(next.find(c => c.id === primary.id)?.groupMemberships?.map(s => s.groupId), ['goa', 'office']);
  assert.equal(next.find(c => c.id === legacy.id)?.groupMemberships?.length, 0);
});

test('published settlement requires authentication and membership; guests keep a single scope in local groups', () => {
  const members = [self, makeMember('someone'), { ...makeMember('owner', 'uid-owner'), role: 'admin' as const }];
  const group = { publicationState: 'local_only' } as SharedGroup;
  const actor = getGroupSettlementActor(group, members.slice(0, 2), guest, 'self', 'someone');
  assert.deepEqual(actor, { ...guest, authenticatedUploaderUid: undefined, actorMemberId: 'self' });
  assert.deepEqual(getGroupSettlementActor(group, members.slice(0, 2), owner, 'self', 'someone'), actor);
  const published = { ...group, publicationState: 'published' as const };
  assert.throws(() => getGroupSettlementActor(published, members, guest, 'self', 'someone'), /active group member/);
  assert.throws(() => getGroupSettlementActor(published, members, { ...guest, localIdentityId: 'uid-owner' }, 'owner', 'someone'), /active group member/);
  assert.equal(getGroupSettlementActor(published, members, owner, 'self', 'someone').actorMemberId, 'owner');
  assert.equal(getGroupSettlementActor(published, members, owner, 'owner', 'someone').actorMemberId, 'owner');
});

test('local canonical ledger preserves two obligations, supports partial/full payment and replays once after reopen', async t => {
  const databaseName = crypto.randomUUID();
  let repo = new IndexedDbGroupExpenseRepository({ databaseName });
  t.after(() => repo.close());
  const groupId = 'offline';
  const otherId = 'opaque-group-member';
  await repo.createGroupWithAdminMember({ id: groupId, name: 'Weekend trip', currency: 'INR', ...dates }, {
    id: self.memberId, groupId, accountUid: 'user_me', displayName: 'You', status: 'active', role: 'admin', ...dates,
  }, guest);
  await repo.createMember({ id: otherId, groupId, displayName: 'Same Name', accountUid: null,
    status: 'pending', role: 'member', ...dates }, guest);
  await repo.createExpense({
    expense: { id: 'meal', groupId, title: 'Dinner', currency: 'INR', amountPaise: 150000, date: day, splitMode: 'exact', ...dates },
    payers: [{ memberId: otherId, displayName: 'Same Name', amountPaise: 150000 }],
    splits: [{ memberId: self.memberId, displayName: 'You', amountPaise: 150000 }],
  }, guest);
  let contacts: Debt[] = [];
  const ledger = DEFAULT_SYSTEM_DEBT_ACCOUNT;
  const read = async (transactions: Transaction[]) => {
    const snapshot = await readGroupExpenseUi(repo, groupId, { accountKey: 'local:user_me' });
    assert.ok(snapshot.group);
    contacts = reconcileGroupContacts(contacts, groupId, snapshot.members, self.memberId);
    const rows = mergeDebtLedgerContacts(contacts, transactions,
      deriveGroupDebtOverviews([{ ...snapshot, group: snapshot.group, selfMemberId: self.memberId }], contacts));
    return { snapshot, rows };
  };
  const origin = await read([]);
  assert.equal(origin.rows.length, 1);
  assert.equal(origin.rows[0].isPersonalContact, true);
  const id = contacts[0].id;
  const direct: Transaction = { id: 'loan', debtId: id, type: 'transfer', amount: 1000, date: day,
    createdAt: day, fromAccountId: 'bank', fromAccountName: 'Bank', toAccountId: ledger.id, note: 'Original loan', tags: ['Lent'] };
  const original = await read([direct]);
  const [row] = original.rows;
  assert.equal(row.contact.id, id);
  assert.equal(row.individual.netBalance, 1000);
  assert.equal(row.groupNetPaise, -150000);
  assert.equal(row.summary.netBalance, -500);
  assert.equal(row.transactionCount, 2);
  assert.equal(row.displayedTransactions[0], direct);
  assert.equal(row.obligations[0].overview.groupName, 'Weekend trip');
  assert.equal(row.obligations[0].counterparty.expenseObligations[0].title, 'Dinner');
  assert.deepEqual(getUnifiedDebtTotals(original.rows), { totalReceivable: 0, totalPayable: 500 });
  assert.ok(original.snapshot.group);
  const actor = getGroupSettlementActor(original.snapshot.group, original.snapshot.members, guest, self.memberId, otherId);
  const settle = (id: string, amountPaise: number) => repo.createSettlement({
    id, groupId, payerMemberId: self.memberId, receiverMemberId: otherId, amountPaise,
    currency: 'INR', status: 'confirmed', date: day, ...dates,
  }, { ...actor, idempotencyKey: id });
  const partial = await settle('part', 40000);
  const afterPartial = (await read([direct])).rows[0];
  assert.equal(afterPartial.groupNetPaise, -110000);
  assert.equal(afterPartial.summary.netBalance, -100);
  assert.equal(afterPartial.transactionCount, 3);
  await assert.rejects(settle('overpay', 110001), /balance|exceed/i);
  repo.close();
  repo = new IndexedDbGroupExpenseRepository({ databaseName });
  contacts = JSON.parse(JSON.stringify(contacts));
  const replay = await settle('part', 40000);
  assert.deepEqual(replay.causalHeadOperationIds, partial.causalHeadOperationIds);
  const remaining = await settle('final', 110000);
  const after = await read([direct]);
  assert.equal(after.rows.length, 1);
  assert.equal(after.rows[0].contact.id, id);
  assert.equal(after.rows[0].groupNetPaise, 0);
  assert.equal(after.rows[0].summary.netBalance, 1000);
  assert.equal(after.rows[0].transactionCount, 4);
  assert.equal(after.snapshot.settlements.length, 2);
  assert.equal(await repo.getSettlement(remaining.id).then(x => x?.amountPaise), 110000);
  const legacy = linkGroupMember({ ...debt, id: 'debt_group_' + JSON.stringify(['uid-owner', groupId, 'legacy']) }, groupId, 'legacy');
  const retained = removeGroupFromLedgerState(groupId, {
    debts: [...contacts, legacy], accounts: [ledger], transactions: [], groupExpenses: [], holdings: [],
  });
  assert.deepEqual(retained.nextDebts.map(contact => contact.id), [id, legacy.id]);
});
