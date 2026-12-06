import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { discoverSuggestedGroupsWithReaders } from './suggestedGroups';

describe('suggestedGroups — targeted UID & verified email group discovery', () => {
  it('returns active non-terminal groups matched via UID index or verified email and excludes departed, terminal, tombstoned, and existing groups', async () => {
    const cloudGroups: Record<string, Record<string, unknown>> = {
      g_uid_open: {
        id: 'g_uid_open',
        name: 'Goa Villa',
        memberUIDs: ['u_me', 'u_other'],
        departedMemberUIDs: [],
        isDeleted: false,
        isTerminal: false,
        deletionStatus: 'active',
        updatedAt: 5000,
      },
      g_email_invite: {
        id: 'g_email_invite',
        name: 'Office Lunch',
        memberUIDs: ['u_other'],
        departedMemberUIDs: [],
        isDeleted: false,
        isTerminal: false,
        deletionStatus: 'active',
        updatedAt: 4000,
      },
      g_terminal: {
        id: 'g_terminal',
        name: 'Old Closed Trip',
        memberUIDs: ['u_me'],
        isDeleted: true,
        isTerminal: true,
        deletionStatus: 'terminal',
      },
      g_departed: {
        id: 'g_departed',
        name: 'Left Group',
        memberUIDs: ['u_other'],
        departedMemberUIDs: ['u_me'],
        isDeleted: false,
        isTerminal: false,
        deletionStatus: 'active',
      },
      g_tombstoned: {
        id: 'g_tombstoned',
        name: 'Mode B Removed Group',
        memberUIDs: ['u_me'],
        isDeleted: false,
        isTerminal: false,
        deletionStatus: 'active',
      },
      g_existing: {
        id: 'g_existing',
        name: 'Already Local',
        memberUIDs: ['u_me'],
        isDeleted: false,
        isTerminal: false,
        deletionStatus: 'active',
      },
    };

    const results = await discoverSuggestedGroupsWithReaders({
      uid: 'u_me',
      email: 'me@gmail.com',
      emailVerified: true,
      existingLocalGroupIds: new Set(['g_existing']),
      blockedTombstoneGroupIds: new Set(['g_tombstoned']),
      readUidGroupIndex: async () => [
        { groupId: 'g_uid_open', groupName: 'Goa Villa', role: 'member', joinedAt: 2000 },
        { groupId: 'g_terminal', groupName: 'Old Closed Trip', role: 'member' },
        { groupId: 'g_departed', groupName: 'Left Group', role: 'member' },
        { groupId: 'g_tombstoned', groupName: 'Mode B Removed Group', role: 'member' },
        { groupId: 'g_existing', groupName: 'Already Local', role: 'member' },
      ],
      readEmailSlotInvites: async () => [
        {
          id: 'g_email_invite__m_me',
          groupId: 'g_email_invite',
          groupName: 'Office Lunch',
          memberId: 'm_me',
          email: 'me@gmail.com',
          displayName: 'Me',
          invitedByUid: 'u_other',
          invitedByName: 'Other',
          status: 'active',
          createdAt: 3000,
          updatedAt: 3500,
        },
        {
          id: 'g_departed__m_me',
          groupId: 'g_departed',
          groupName: 'Left Group',
          memberId: 'm_me',
          email: 'me@gmail.com',
          displayName: 'Me',
          invitedByUid: 'u_other',
          invitedByName: 'Other',
          status: 'active',
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
      readGroupDoc: async (groupId) => cloudGroups[groupId] ?? null,
    });

    assert.deepEqual(
      results.map((r) => ({ id: r.groupId, source: r.source })),
      [
        { id: 'g_uid_open', source: 'uid_index' },
        { id: 'g_email_invite', source: 'email_invite' },
      ],
    );
  });

  it('skips email-based discovery when emailVerified is false', async () => {
    let emailQueried = false;
    const results = await discoverSuggestedGroupsWithReaders({
      uid: 'u_me',
      email: 'unverified@gmail.com',
      emailVerified: false,
      existingLocalGroupIds: new Set(),
      blockedTombstoneGroupIds: new Set(),
      readUidGroupIndex: async () => [],
      readEmailSlotInvites: async () => {
        emailQueried = true;
        return [];
      },
      readGroupDoc: async () => null,
    });
    assert.equal(emailQueried, false);
    assert.deepEqual(results, []);
  });
});
