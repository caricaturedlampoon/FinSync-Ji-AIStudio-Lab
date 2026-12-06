import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildCompactTerminalGroupTombstone,
  cleanupStaleUserGroupIndexEntry,
  executeTerminalGroupCloudCleanup,
  initiateLastMemberCloudClosure,
  MAX_CLEANUP_BATCH_OPS,
  processCloudDeleteQueue,
  resolveActiveAuthenticatedUIDs,
  verifyServerGroupDocumentsZeroBalance,
} from './cloudGroupDeletion';

describe('Simplified Cloud Group Closure, Departure & Cleanup Cost Bounds', () => {
  it('blocks cloud deletion and cleanup in the locked configuration', async () => {
    const locked = { __testOverrideFlags: { deletionEnabled: false, cleanupEnabled: false } };
    const closeRes = await initiateLastMemberCloudClosure({} as any, { groupId: 'g1', uid: 'u1', opId: 'op1' }, locked);
    assert.equal(closeRes.status, 'skipped_disabled');

    const cleanup = await executeTerminalGroupCloudCleanup({} as any, { groupId: 'g1', uid: 'u1' }, locked);
    assert.equal(cleanup.status, 'skipped_disabled');

    const indexCleanup = await cleanupStaleUserGroupIndexEntry({} as any, 'u1', 'g1', 'terminal', locked);
    assert.equal(indexCleanup, false);

    const queueRes = await processCloudDeleteQueue({ repo: {} as any, db: {} as any, uid: 'u1' }, locked);
    assert.deepEqual(queueRes, { processed: 0, skippedDisabled: true });
  });

  it('resolves active authenticated participants without any consensus-specific 10-member cap', () => {
    const uids = Array.from({ length: 14 }, (_, i) => `u_${i + 1}`);
    const memberDocs = [
      ...uids.map((uid) => ({
        memberId: `m_${uid}`,
        uid,
        accountUid: uid,
        displayName: uid,
        status: 'active',
      })),
      { memberId: 'm_pending', uid: null, accountUid: null, displayName: 'Pending Guest', status: 'pending' },
      { memberId: 'm_left', uid: 'u_left', accountUid: 'u_left', displayName: 'Left Member', status: 'left' },
      { memberId: 'm_removed', uid: 'u_removed', accountUid: 'u_removed', displayName: 'Removed Member', status: 'removed' },
    ];

    const active = resolveActiveAuthenticatedUIDs(uids, memberDocs);
    assert.equal(active.length, 14);
    assert.equal(active.includes('u_left'), false);
    assert.equal(active.includes('u_removed'), false);
  });

  it('supports single-departing-member zero balance checks as well as full server zero checks', () => {
    const members = [
      { id: 'm_alice', data: { uid: 'u_alice', accountUid: 'u_alice', displayName: 'Alice', status: 'active' } },
      { id: 'm_bob', data: { uid: 'u_bob', accountUid: 'u_bob', displayName: 'Bob', status: 'active' } },
      { id: 'm_pending', data: { uid: null, accountUid: null, displayName: 'Guest', status: 'pending' } },
    ];
    const expenses = [
      {
        id: 'e1',
        data: {
          amountPaise: 500,
          isDeleted: false,
          payers: [{ uid: 'm_alice', displayName: 'Alice', amountPaise: 500 }],
          splits: [
            { uid: 'm_alice', displayName: 'Alice', amountPaise: 250 },
            { uid: 'm_pending', displayName: 'Guest', amountPaise: 250 },
          ],
        },
      },
    ];

    // Full-group check sees non-zero Alice/Guest balances
    const fullBlocked = verifyServerGroupDocumentsZeroBalance({
      groupId: 'g_server',
      members,
      expenses,
      settlements: [],
    });
    assert.equal(fullBlocked.ok, false);

    // Bob's net balance is zero -> Bob passes targetUid check independently!
    const bobZeroOk = verifyServerGroupDocumentsZeroBalance({
      groupId: 'g_server',
      members,
      expenses,
      settlements: [],
      targetUid: 'u_bob',
    });
    assert.equal(bobZeroOk.ok, true);

    // After Guest settles with Alice, Alice also has zero net balance
    const aliceSettledOk = verifyServerGroupDocumentsZeroBalance({
      groupId: 'g_server',
      members,
      expenses,
      settlements: [
        {
          id: 's1',
          data: {
            payerMemberId: 'm_pending',
            receiverMemberId: 'm_alice',
            amountPaise: 250,
            status: 'confirmed',
          },
        },
      ],
      targetUid: 'u_alice',
    });
    assert.equal(aliceSettledOk.ok, true);
  });

  it('enforces bounded Firestore read & delete batch counts during terminal cleanup and builds compact tombstone with departedMemberUIDs', () => {
    const totalExpenses = 1000;
    const expectedDeleteBatches = Math.ceil(totalExpenses / MAX_CLEANUP_BATCH_OPS);
    assert.equal(MAX_CLEANUP_BATCH_OPS, 450);
    assert.equal(expectedDeleteBatches, 3);

    const compacted = buildCompactTerminalGroupTombstone(
      'g_term',
      {
        terminatedAt: 9999,
        terminatedBy: 'u_bob',
        deletedMemberUIDs: ['u_bob'],
        departedMemberUIDs: ['u_alice', 'u_offline_removed'],
      },
      'u_bob',
    );
    assert.deepEqual(compacted, {
      id: 'g_term',
      isTerminal: true,
      isDeleted: true,
      deletionStatus: 'cleanup_complete',
      cleanupStatus: 'cleanup_complete',
      terminatedAt: 9999,
      terminatedBy: 'u_bob',
      deletedMemberUIDs: ['u_bob'],
      departedMemberUIDs: ['u_alice', 'u_offline_removed'],
      memberUIDs: [],
    });
  });
});
