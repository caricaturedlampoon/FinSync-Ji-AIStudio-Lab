import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';
import { test } from 'node:test';
import {
  hashNormalizedEmail,
  persistVerifiedInvitationJoin,
  redeemSharedInvitationInTransaction,
  selectEmailMatchedConstantJoinSlot,
  selectInvitationSlot,
} from './sharedInvitationClaim';
import type { GroupInvitation, SharedInvitationClaim } from '../../types/groupExpense';

const token = 'abcdefghijklmnopqrstuvwx';
const invite: GroupInvitation = {
  protocolVersion: 2, id: token, token, groupId: 'group', groupName: 'Trip', targetMemberId: 'all',
  targetMemberName: 'Member', createdByUID: 'owner', createdByName: 'Owner', createdAt: 0,
  expiresAt: 100, status: 'active', maxUses: 0, currentUses: 0, slots: { first: 'Sam', second: 'Sam' },
};
const account = (uid: string) => ({ uid, email: uid + '@example.test' });

function fixture() {
  const claims = new Map<string, SharedInvitationClaim>();
  const assignments = new Map<string, string>();
  const redeem = (uid: string, slot: string, document?: GroupInvitation, now = 10) =>
    redeemSharedInvitationInTransaction({
      readInvitation: async () => document,
      readClaim: async () => claims.get(uid),
      completeClaim: claim => {
        if (assignments.has(claim.memberId)) throw Object.assign(new Error('Slot already bound'), { code: 'permission-denied' });
        assignments.set(claim.memberId, uid);
        claims.set(uid, { ...claim, status: 'completed' });
      },
    }, token, account(uid), slot, now);
  return { claims, assignments, redeem };
}

test('display names only suggest choices and valid invitations complete immediately for distinct Google UIDs without creator approval', async () => {
  assert.equal(selectInvitationSlot(invite.slots!, 'Sam'), '');
  assert.equal(selectInvitationSlot(invite.slots!, 'Different name'), '');
  const f = fixture();
  assert.equal((await f.redeem('alice', 'first', invite)).result.status, 'joined');
  assert.equal((await f.redeem('bob', 'second', invite)).result.status, 'joined');
  assert.equal(f.assignments.size, 2);
  await assert.rejects(f.redeem('alice', 'second', invite), /different request/);
  assert.equal((await f.redeem('alice', 'first', { ...invite, status: 'revoked' }, 200)).result.status, 'joined');
});

test('unlisted, expired, revoked and restricted invitations cannot create claims', async () => {
  const f = fixture();
  await assert.rejects(f.redeem('alice', 'first'), /invalid/);
  await assert.rejects(f.redeem('alice', 'other', invite), /listed/);
  await assert.rejects(f.redeem('alice', 'second', { ...invite, targetMemberId: 'first' }), /listed/);
  await assert.rejects(f.redeem('alice', 'first', invite, 100), /expired/);
  await assert.rejects(f.redeem('alice', 'first', { ...invite, status: 'revoked' }), /no longer active/);
  await assert.rejects(f.redeem('alice', 'first', { ...invite, allowedEmail: 'bob@example.test' }), /restricted/);
  assert.equal(f.claims.size, 0);
});

test('verified membership is committed locally and survives a retry', async () => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: 'verified-join-test' });
  const cloud = { id: 'group', name: 'Trip', currency: 'INR', createdAt: 1, updatedAt: 2, memberUIDs: ['alice'] };
  const claim: SharedInvitationClaim = {
    uid: 'alice', email: 'alice@example.test', groupId: 'group', memberId: 'first', token, status: 'completed', role: 'member',
  };
  const member = { id: 'first', groupId: 'group', uid: 'alice', accountUid: 'alice', invitationClaimUid: 'alice',
    displayName: 'Sam', status: 'active', role: 'member', createdAt: 1, revision: 1, lastOperationId: 'member/create' };
  try {
    await assert.rejects(persistVerifiedInvitationJoin(repo, cloud, claim, { ...member, uid: 'other' }), /not confirmed/);
    assert.equal(await repo.getGroup('group'), undefined);
    await persistVerifiedInvitationJoin(repo, cloud, claim, member);
    await persistVerifiedInvitationJoin(repo, cloud, claim, member);
    assert.equal((await repo.getGroup('group'))?.name, 'Trip');
    assert.equal((await repo.listMembers('group', { limit: 10 })).items[0].accountUid, 'alice');
  } finally {
    repo.close();
  }
});

test('competing Google UIDs cannot replace the first slot binding', async () => {
  const f = fixture();
  const results = await Promise.allSettled(['alice', 'bob'].map(uid => f.redeem(uid, 'first', invite)));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(f.assignments.size, 1);
});

test('selectEmailMatchedConstantJoinSlot matches only unique normalized Gmail SHA-256 hashes and rejects name-only slots', async () => {
  const rahulHash = await hashNormalizedEmail('  Rahul.Sharma@Gmail.com ');
  const amanHash = await hashNormalizedEmail('aman@gmail.com');
  assert.equal(rahulHash.length, 64);

  // Name-only slot (no email hash) or mismatched email must NOT be matched
  assert.equal(selectEmailMatchedConstantJoinSlot({ m_rahul: 'Rahul Sharma' }, undefined, rahulHash), '');
  assert.equal(selectEmailMatchedConstantJoinSlot({ m_aman: 'Aman' }, { m_aman: amanHash }, rahulHash), '');

  // Unique verified email hash match returns slot ID even when display names are identical
  assert.equal(
    selectEmailMatchedConstantJoinSlot(
      { m_rahul: 'Sam', m_aman: 'Sam' },
      { m_rahul: rahulHash, m_aman: amanHash },
      await hashNormalizedEmail('rahul.sharma@gmail.com'),
    ),
    'm_rahul',
  );

  // Duplicate hashes or empty hash return ''
  assert.equal(selectEmailMatchedConstantJoinSlot({ m_1: 'A', m_2: 'B' }, { m_1: rahulHash, m_2: rahulHash }, rahulHash), '');
  assert.equal(selectEmailMatchedConstantJoinSlot({ m_1: 'A' }, { m_1: rahulHash }, ''), '');
  assert.equal(selectEmailMatchedConstantJoinSlot(undefined, { m_1: rahulHash }, rahulHash), '');
});

