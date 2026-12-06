import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Debt } from '../../types';
import type { GroupMember } from '../../types/groupExpense';
import {
  GLOBAL_DIRECTORY_LIMITATION_REASON,
  GLOBAL_USER_DIRECTORY_DISCOVERY_ENABLED,
  discoverRegisteredMemberExact,
} from './memberDiscovery';

describe('memberDiscovery — Spark-safe exact member lookup', () => {
  it('keeps arbitrary global user directory discovery disabled on Firebase Spark', () => {
    assert.equal(GLOBAL_USER_DIRECTORY_DISCOVERY_ENABLED, false);
    assert.match(GLOBAL_DIRECTORY_LIMITATION_REASON, /Spark/i);
    assert.match(GLOBAL_DIRECTORY_LIMITATION_REASON, /Cloud Functions/i);
  });

  it('matches co-members by exact email and resolves duplicate mobiles using verified email hint', () => {
    const members: GroupMember[] = [
      {
        memberId: 'm_1',
        uid: 'u_rohan_1',
        displayName: 'Rohan Work',
        email: 'rohan.work@gmail.com',
        phone: '9876543210',
        role: 'member',
        status: 'active',
        joinedAt: 1000,
      },
      {
        memberId: 'm_2',
        uid: 'u_rohan_2',
        displayName: 'Rohan Personal',
        email: 'rohan.personal@gmail.com',
        phone: '9876543210',
        role: 'member',
        status: 'active',
        joinedAt: 2000,
      },
    ];

    const contacts: Debt[] = [
      {
        id: 'd_meera',
        personName: 'Meera',
        email: 'meera@gmail.com',
        phone: '9988776655',
        linkedUid: 'u_meera',
        type: 'lent',
        principalAmount: 0,
        currentBalance: 0,
        status: 'settled',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    const emailMatch = discoverRegisteredMemberExact({
      query: 'MEERA@GMAIL.COM',
      contacts,
      members,
    });
    assert.equal(emailMatch.status, 'matched');
    if (emailMatch.status === 'matched') {
      assert.equal(emailMatch.candidate.uid, 'u_meera');
    }

    const ambiguous = discoverRegisteredMemberExact({
      query: '+91 98765 43210',
      contacts,
      members,
    });
    assert.equal(ambiguous.status, 'ambiguous');

    const disambiguated = discoverRegisteredMemberExact({
      query: '9876543210',
      verifiedEmailHint: 'rohan.personal@gmail.com',
      contacts,
      members,
    });
    assert.equal(disambiguated.status, 'matched');
    if (disambiguated.status === 'matched') {
      assert.equal(disambiguated.candidate.uid, 'u_rohan_2');
    }

    const notFound = discoverRegisteredMemberExact({
      query: 'stranger@gmail.com',
      contacts,
      members,
    });
    assert.equal(notFound.status, 'not_found');
    if (notFound.status === 'not_found') {
      assert.equal(notFound.globalDirectoryDisabled, true);
    }
  });
});
