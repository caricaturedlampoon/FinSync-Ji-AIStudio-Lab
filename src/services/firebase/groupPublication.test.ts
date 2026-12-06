import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';
import type { Group, OutboxOperation } from '../../groupExpenseRepository/domain';
import { publishGroupRelatedInTransaction } from './groupPublication';
import { buildCloudMetadataSyncPatch, runOutboxCycle } from './outboxWorker';
import { persistDiscoveredGroup, readGroupExpenseUi, readUiGroups } from '../../hooks/groupExpenseUiRepository';
import type { SharedGroup } from '../../types/groupExpense';

const uid = 'creator';
const actor = { localIdentityId: uid, authenticatedUploaderUid: uid, deviceId: 'test-device' };
const groupId = 'group-1';
const creatorMemberId = 'm_creator';
const pendingMemberId = 'm_pending';
const timestamp = Date.now();
const group = { id: groupId, name: 'Trip', currency: 'INR', createdAt: timestamp, updatedAt: timestamp };
const creator = {
  id: creatorMemberId, groupId, displayName: 'Creator', accountUid: uid,
  role: 'admin' as const, status: 'active' as const, createdAt: timestamp, updatedAt: timestamp,
};
const invitation = (token: string, createdByUID = uid, targetMemberId = pendingMemberId) => ({
  id: token, token, groupId, targetMemberId, createdByUID, status: 'active', expiresAt: timestamp + 60_000,
  protocolVersion: 2 as const, slots: targetMemberId === 'all' ? {} : { [targetMemberId]: 'Pending member' },
});

function mockFirestore() {
  type Fields = Record<string, unknown>;
  const heads = new Map<string, Fields>();
  const receipts = new Map<string, Fields>();
  const ownerIndex = new Map<string, string>();
  return {
    heads, receipts, ownerIndex,
    async publish(
      op: OutboxOperation,
      intent: Group['publicationIntent'],
      options?: { __testOverrideFlags?: { deletionEnabled?: boolean } },
    ) {
      const writes: Array<() => void> = [];
      await publishGroupRelatedInTransaction(op, {
        readHead: async () => heads.get(op.entityId),
        readReceipt: async () => {
          assert.ok(heads.has(op.groupId), 'The source rules cannot read receipts before group membership exists');
          return receipts.get(op.id);
        },
        writeHead: (data, merge) => writes.push(() => {
          const next: Fields = { ...(merge ? heads.get(op.entityId) : {}) };
          for (const [key, value] of Object.entries(data)) {
            if (value && typeof value === 'object' && (value as { _methodName?: string })._methodName === 'deleteField') {
              delete next[key];
            } else {
              next[key] = value;
            }
          }
          heads.set(op.entityId, next);
        }),
        writeReceipt: data => writes.push(() => {
          assert.equal(receipts.has(op.id), false);
          assert.equal(data.authenticatedUploaderUid, op.authenticatedUploaderUid);
          receipts.set(op.id, data);
        }),
        addMemberToGroup: () => {},
        removeMemberFromGroup: (targetUid, removeOpts) => writes.push(() => {
          const groupHead = heads.get(op.groupId)!;
          const prevDeparted = Array.isArray(groupHead.departedMemberUIDs) ? (groupHead.departedMemberUIDs as string[]) : [];
          heads.set(op.groupId, {
            ...groupHead,
            memberUIDs: (groupHead.memberUIDs as string[]).filter(member => member !== targetUid),
            ...(removeOpts?.markDeparted
              ? { departedMemberUIDs: Array.from(new Set([...prevDeparted, targetUid])) }
              : {}),
          });
        }),
        writeOwnerIndex: name => writes.push(() => ownerIndex.set(op.groupId, name)),
      }, intent, options);
      writes.forEach(write => write());
    },
  };
}

test('group rename and cropped logo sync across devices without changing ownership or rolling back a pending edit', async () => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  const otherDevice = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  const cloud = mockFirestore();
  const logo = 'data:image/jpeg;base64,/9j/2Q==';
  const editor = { ...actor, localIdentityId: 'editor', authenticatedUploaderUid: 'editor' };
  const credentials = { inviteToken: 'abcdefghijklmnopqrstuvwx', accessCode: 'TRIP1234' };
  const readHead = () => cloud.heads.get(groupId)!;
  const findUpdate = async (db: IndexedDbGroupExpenseRepository) => {
    const op = (await db.listPendingOutbox({ limit: 20 })).items.find(item => item.operationKind === 'group.update');
    assert.ok(op);
    return op;
  };
  try {
    await repo.createGroupWithAdminMember({ ...group, ...credentials }, creator, actor);
    await assert.rejects(repo.updateGroup(groupId, { name: ' ' }, actor), /group name/);
    await assert.rejects(repo.updateGroup(groupId, { logoDataUrl: 'https://example.test/avatar' }, actor), /cropped image/);
    await repo.requestGroupPublication(groupId, uid);
    const publish = async (op: OutboxOperation) => {
      await cloud.publish(op, (await repo.getGroup(groupId))?.publicationIntent);
    };
    await runOutboxCycle(repo, uid, publish);
    cloud.heads.set(groupId, { ...readHead(), memberUIDs: [uid, editor.authenticatedUploaderUid] });

    const before = readHead();
    await persistDiscoveredGroup(otherDevice, groupId, before as Partial<SharedGroup>);
    await otherDevice.updateGroup(groupId, { name: 'Weekend trip', logoDataUrl: logo }, editor);
    await otherDevice.syncCloudGroupMetadata(groupId, buildCloudMetadataSyncPatch(before));
    const [draft] = await readUiGroups(otherDevice, 'account:editor');
    assert.equal(draft.name, 'Weekend trip');
    assert.equal(draft.logoDataUrl, logo);
    assert.equal(draft.createdBy, uid);

    await publish(await findUpdate(otherDevice));
    assert.equal(readHead().name, 'Weekend trip');
    assert.equal(readHead().logoDataUrl, logo);
    assert.equal(readHead().createdBy, uid);
    assert.equal(readHead().inviteToken, credentials.inviteToken);
    assert.equal(readHead().accessCode, credentials.accessCode);
    assert.deepEqual(readHead().memberUIDs, [uid, editor.authenticatedUploaderUid]);
    await repo.syncCloudGroupMetadata(groupId, buildCloudMetadataSyncPatch(readHead()));
    assert.equal((await readUiGroups(repo, 'account:creator'))[0].logoDataUrl, logo);

    await repo.updateGroup(groupId, { logoDataUrl: null }, actor);
    await publish(await findUpdate(repo));
    assert.equal(readHead().logoDataUrl, null);
    assert.equal(readHead().name, 'Weekend trip');
  } finally {
    repo.close();
    otherDevice.close();
  }
});

test('atomically creates a local group and holds targeted claims and all dependent operations', async () => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: 'publication-hold' });
  try {
    const initial = await repo.createGroupWithAdminMember(group, creator, actor);
    assert.equal((await repo.listMembers(groupId, { limit: 10 })).items[0].id, creatorMemberId);
    await repo.createGroupWithAdminMember({ ...group, id: 'other-group' }, { ...creator, groupId: 'other-group' }, actor);
    assert.equal((await repo.listMembers('other-group', { limit: 10 })).items[0].id, creatorMemberId);
    const member = await repo.createMember({
      ...creator, id: pendingMemberId, role: 'member', status: 'pending', accountUid: null,
    }, actor);
    const expense = await repo.createExpense({
      expense: { id: 'expense', groupId, title: 'Lunch', amountPaise: 100, currency: 'INR', splitMode: 'equal', date: '2026-01-02', createdAt: timestamp, updatedAt: timestamp },
      payers: [{ memberId: creatorMemberId, displayName: 'Creator', amountPaise: 100 }],
      splits: [{ memberId: pendingMemberId, displayName: 'Pending', amountPaise: 100 }],
    }, actor);
    await repo.createSettlement({
      id: 'settlement', groupId, payerMemberId: member.id, receiverMemberId: creatorMemberId,
      amountPaise: 100, currency: 'INR', status: 'confirmed', createdAt: timestamp, updatedAt: timestamp,
    }, actor);
    assert.equal((await repo.getGroup(groupId))?.publicationState, 'local_only');
    const lease = { owner: 'test', publisherUid: uid, leaseMs: 1_000, limit: 10 };
    assert.equal((await repo.claimOutboxOperations({ ...lease, operationId: initial.group.causalHeadOperationIds[0] })).claimed.length, 0);
    assert.deepEqual(new Set((await repo.claimOutboxOperations(lease)).blocked.map(row => row.operation.entityKind)),
      new Set(['group', 'member', 'expense', 'settlement']));
    await assert.rejects(repo.requestInvitationPublication(invitation('wrong', 'other-account')), /active group member/);
    const invite = await repo.requestInvitationPublication(invitation('targeted'));
    assert.equal((await repo.claimOutboxOperations({ ...lease, publisherUid: 'other-account' })).claimed.length, 0);
    const root = (await repo.claimOutboxOperations(lease)).claimed;
    assert.deepEqual(root.map(op => op.operationKind), ['group.create']);
    const ack = (op: OutboxOperation) => repo.acknowledgeOutboxOperation({
      operationId: op.id, acknowledgementId: 'ack-' + op.id, leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken!,
    });
    await ack(root[0]);
    const members = (await repo.claimOutboxOperations(lease)).claimed;
    assert.deepEqual(new Set(members.map(op => op.entityId)), new Set([creatorMemberId, pendingMemberId]));
    for (const op of members) await ack(op);
    const children = (await repo.claimOutboxOperations(lease)).claimed;
    assert.deepEqual(new Set(children.map(op => op.entityId)), new Set([expense.expense.id, 'settlement', invite.entityId]));
  } finally {
    repo.close();
  }
});

test('offline share taps coalesce, failed bootstrap keeps children pending, and crash recovery reuses the receipt', async () => {
  let now = Date.now();
  const databaseName = 'publication-crash';
  const open = () => new IndexedDbGroupExpenseRepository({ databaseName, clock: () => now });
  let repo = open();
  const cloud = mockFirestore();
  try {
    await repo.createGroupWithAdminMember(group, creator, actor);
    const requests = await Promise.all([
      repo.requestInvitationPublication(invitation('first', uid, 'all')),
      repo.requestInvitationPublication(invitation('second', uid, 'all')),
    ]);
    assert.equal(requests[0].id, requests[1].id);
    assert.equal(requests[0].status, 'pending');
    repo.close();
    repo = open();
    assert.equal((await repo.getGroup(groupId))?.publicationState, 'publication_pending');

    let attempts = 0;
    await runOutboxCycle(repo, uid, async op => {
      attempts++;
      assert.equal(op.operationKind, 'group.create');
      throw Object.assign(new Error('network interrupted'), { code: 'unavailable' });
    });
    const pending = (await repo.listPendingOutbox({ limit: 10 })).items;
    const root = pending.find(op => op.operationKind === 'group.create')!;
    assert.equal(root.attemptCount, 1);
    assert.ok(pending.some(op => op.id === requests[0].id));
    await runOutboxCycle(repo, uid, async () => { attempts++; }, root.id);
    assert.equal(attempts, 1, 'Targeted processing must honor backoff');

    now = root.nextAttemptAt! + 1;
    const publish = async (op: OutboxOperation, acknowledge = true) => {
      await cloud.publish(op, (await repo.getGroup(groupId))?.publicationIntent);
      if (acknowledge) await repo.acknowledgeOutboxOperation({
        operationId: op.id, acknowledgementId: 'ack-' + op.id, leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken!,
      });
    };
    await runOutboxCycle(repo, uid, op => publish(op, false));
    assert.equal(cloud.receipts.size, 1);
    assert.equal((await repo.getGroup(groupId))?.publicationState, 'publication_pending');
    await repo.updateGroup(groupId, { name: 'Trip renamed offline' }, actor);
    const duringLease = await repo.claimOutboxOperations({ owner: 'other', publisherUid: uid, leaseMs: 1000, limit: 10 });
    assert.deepEqual(duringLease.claimed, []);
    assert.ok(duringLease.blocked.some(row => row.operation.id === requests[0].id));
    repo.close();
    repo = open();
    now += 30_001;
    await runOutboxCycle(repo, uid, op => publish(op));
    const head = cloud.heads.get(groupId)!;
    assert.equal(head.createdBy, uid);
    assert.deepEqual(head.memberUIDs, [uid]);
    assert.deepEqual(head.memberIds, [creatorMemberId]);
    assert.equal(head.isTerminal, false);
    assert.equal(head.isDeleted, false);
    assert.equal(head.revision, 1);
    assert.equal(head.payloadHash, root.payloadHash);
    assert.equal(head.lastOperationId, root.id);
    assert.equal(cloud.ownerIndex.get(groupId), 'Trip');
    assert.equal(cloud.receipts.size, 1);
    assert.equal((await repo.getGroup(groupId))?.publicationState, 'published');
    assert.equal((await repo.getGroup(groupId))?.name, 'Trip renamed offline');
    assert.equal((await repo.getGroup(groupId))?.syncStatus, 'pending');
    await runOutboxCycle(repo, uid, op => publish(op));
    assert.equal(cloud.heads.get(groupId)?.name, 'Trip renamed offline');
    assert.equal((await repo.requestInvitationPublication(invitation('third', uid, 'all'))).status, 'pending');
    await runOutboxCycle(repo, uid, op => publish(op));
    const ready = await repo.requestInvitationPublication(invitation('fourth', uid, 'all'));
    assert.equal(ready.id, requests[0].id);
    assert.equal(ready.status, 'acknowledged');
    assert.equal(cloud.receipts.size, 4);
  } finally {
    repo.close();
  }
});

test('a signed-in creator can explicitly bind a guest group without changing its member ID', async () => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: 'publication-guest' });
  try {
    const guestMember = { ...creator, accountUid: 'user_me' };
    await repo.createGroupWithAdminMember(group, guestMember, { localIdentityId: 'user_me', deviceId: 'test-device' });
    await repo.requestInvitationPublication(invitation('guest-share', uid, 'all'));
    const projected = await readGroupExpenseUi(repo, groupId);
    assert.equal(projected.members[0].uid, uid);
    assert.equal(projected.members[0].memberId, creatorMemberId);
    assert.equal((await repo.listMembers(groupId, { limit: 10 })).items[0].accountUid, 'user_me');
    const cloud = mockFirestore();
    await runOutboxCycle(repo, uid, async op => cloud.publish(op, (await repo.getGroup(groupId))?.publicationIntent));
    assert.deepEqual(cloud.heads.get(groupId)?.memberIds, [creatorMemberId]);
    assert.deepEqual(cloud.heads.get(groupId)?.memberUIDs, [uid]);
  } finally {
    repo.close();
  }
});

test('bootstrap refuses an existing group without a matching receipt', async () => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: 'publication-collision' });
  try {
    const cloud = mockFirestore();
    cloud.heads.set(groupId, { createdBy: 'another-account' });
    await repo.createGroupWithAdminMember(group, creator, actor);
    await repo.requestInvitationPublication(invitation('collision', uid, 'all'));
    await runOutboxCycle(repo, uid, async op => {
      await assert.rejects(cloud.publish(op, (await repo.getGroup(groupId))?.publicationIntent), /overwrite/);
      throw new Error('collision');
    });
    assert.equal(cloud.heads.get(groupId)?.createdBy, 'another-account');
    assert.equal(cloud.receipts.size, 0);
    assert.equal((await repo.getGroup(groupId))?.publicationState, 'publication_pending');
  } finally {
    repo.close();
  }
});


test('obsolete invitations stay on disk while the canonical queue publishes the current invitation', async () => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: 'retired-publication-operations' });
  try {
    await repo.createGroupWithAdminMember(group, creator, actor);
    assert.equal((await repo.getCloudOutboxStatus(uid)).pendingCount, 0);
    await repo.createMember({
      ...creator, id: pendingMemberId, role: 'member', status: 'pending', accountUid: null,
    }, actor);
    const { protocolVersion, slots, ...legacy } = invitation('legacy');
    const old = await repo.requestInvitationPublication(legacy);
    const current = await repo.requestInvitationPublication(invitation('current'));
    const cloud = mockFirestore();
    for (let cycle = 0; cycle < 3; cycle++) {
      await runOutboxCycle(repo, uid, async op => {
        await cloud.publish(op, (await repo.getGroup(groupId))?.publicationIntent);
        await repo.acknowledgeOutboxOperation({
          operationId: op.id, acknowledgementId: 'ack-' + op.id, leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken!,
        });
      });
    }
    assert.ok(cloud.receipts.has(current.id));
    assert.equal(cloud.receipts.has(old.id), false);
    assert.ok((await repo.listPendingOutbox({ limit: 10 })).items.some(operation => operation.id === old.id));
    assert.deepEqual(await repo.getCloudOutboxStatus(uid), { pendingCount: 0, failedCount: 0, isAllSynced: true });
  } finally {
    repo.close();
  }
});

test('member removal updates the existing slot and revokes group access without erasing the claim', async () => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: 'canonical-member-removal' });
  try {
    await repo.createGroupWithAdminMember(group, creator, actor);
    const pending = await repo.createMember({
      ...creator, id: pendingMemberId, role: 'member', status: 'pending', accountUid: null,
    }, actor);
    await repo.requestInvitationPublication(invitation('invite'));
    const cloud = mockFirestore();
    const publish = async (op: OutboxOperation) => {
      await cloud.publish(op, (await repo.getGroup(groupId))?.publicationIntent);
      await repo.acknowledgeOutboxOperation({
        operationId: op.id, acknowledgementId: 'ack-' + op.id, leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken!,
      });
    };
    await runOutboxCycle(repo, uid, publish);
    await runOutboxCycle(repo, uid, publish);
    await runOutboxCycle(repo, uid, publish);
    const cloudGroup = cloud.heads.get(groupId)!;
    const cloudMember = cloud.heads.get(pendingMemberId)!;
    cloud.heads.set(groupId, { ...cloudGroup, memberUIDs: [uid, 'recipient'] });
    cloud.heads.set(pendingMemberId, {
      ...cloudMember, uid: 'recipient', accountUid: 'recipient', invitationClaimUid: 'recipient', status: 'active',
    });
    await repo.applyRemoteRecord({
      kind: 'member', verifiedInvitationBinding: true, operationId: pending.causalHeadOperationIds[0],
      value: { ...pending, payloadHash: undefined, accountUid: 'recipient', status: 'active', syncStatus: 'synced' },
    });
    const publishWithTestDeletionEnabled = async (op: OutboxOperation) => {
      await cloud.publish(op, (await repo.getGroup(groupId))?.publicationIntent, {
        __testOverrideFlags: { deletionEnabled: true },
      });
      await repo.acknowledgeOutboxOperation({
        operationId: op.id, acknowledgementId: 'ack-' + op.id, leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken!,
      });
    };
    const removed = await repo.removeMember(groupId, pendingMemberId, actor);
    assert.equal(removed.status, 'removed');
    // The locked variant fails closed.
    const pendingRemoveOp = (await repo.listPendingOutbox({ limit: 20 })).items.find(op => op.operationKind === 'member.delete')!;
    await assert.rejects(
      cloud.publish(pendingRemoveOp, (await repo.getGroup(groupId))?.publicationIntent, {
        __testOverrideFlags: { deletionEnabled: false },
      }),
      /disabled in this release/i,
    );
    await runOutboxCycle(repo, uid, publishWithTestDeletionEnabled);
    assert.deepEqual(cloud.heads.get(groupId)?.memberUIDs, [uid]);
    const published = cloud.heads.get(pendingMemberId)!;
    assert.equal(published.status, 'removed');
    assert.equal(published.uid, 'recipient');
    assert.equal(published.invitationClaimUid, 'recipient');
    assert.equal(published.lastOperationId, removed.causalHeadOperationIds[0]);
    assert.ok(cloud.receipts.has(removed.causalHeadOperationIds[0]));

    // Re-inviting the removed slot preserves previousBoundUid and immutable departure
    // provenance, clears active binding/tombstone fields, does not mutate group indexes,
    // and blocks self-reinvite.
    const reinvited = await repo.reinviteMember(
      groupId,
      pendingMemberId,
      { email: 'recipient@example.com', invitedBy: uid },
      actor,
    );
    await runOutboxCycle(repo, uid, publish);
    const reinvitedCloud = cloud.heads.get(pendingMemberId)!;
    assert.equal(reinvitedCloud.status, 'pending');
    assert.equal(reinvitedCloud.uid, null);
    assert.equal(reinvitedCloud.accountUid, null);
    assert.equal(reinvitedCloud.previousBoundUid, 'recipient');
    assert.equal('deletedAt' in reinvitedCloud, false);
    assert.equal(typeof reinvitedCloud.removedAt, 'number');
    assert.equal('leftAt' in reinvitedCloud, false);
    assert.equal('invitationClaimUid' in reinvitedCloud, false);
    assert.deepEqual(cloud.heads.get(groupId)?.memberUIDs, [uid]);
    assert.deepEqual(cloud.heads.get(groupId)?.departedMemberUIDs, ['recipient']);
    assert.equal(reinvitedCloud.lastOperationId, reinvited.causalHeadOperationIds[0]);
    assert.ok(cloud.receipts.has(reinvited.causalHeadOperationIds[0]));

    // Publishing a repeat member.reinvite when uid is already null and previousBoundUid is set preserves previousBoundUid
    await publishGroupRelatedInTransaction(
      {
        ...pendingRemoveOp,
        id: 'op_repeat_reinvite',
        operationKind: 'member.reinvite',
        baseRevision: reinvited.revision,
        resultRevision: reinvited.revision + 1,
        parentOperationIds: reinvited.causalHeadOperationIds,
        payload: {
          entity: {
            ...reinvited,
            email: 'recipient-new@example.com',
            revision: reinvited.revision + 1,
          },
        },
      },
      {
        readHead: async () => cloud.heads.get(pendingMemberId),
        readReceipt: async () => undefined,
        writeHead: (data, merge) => {
          const next = { ...(merge ? cloud.heads.get(pendingMemberId) : {}), ...data };
          cloud.heads.set(pendingMemberId, next);
        },
        writeReceipt: data => { cloud.receipts.set('op_repeat_reinvite', data); },
        addMemberToGroup: () => {},
        removeMemberFromGroup: () => {},
        writeOwnerIndex: () => {},
      },
      (await repo.getGroup(groupId))?.publicationIntent,
    );
    assert.equal(cloud.heads.get(pendingMemberId)?.previousBoundUid, 'recipient');
  } finally {
    repo.close();
  }
});

test('member.reinvite rejects self-reinvite when the actor previously bound the slot', async () => {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: 'reinvite-self-guard' });
  try {
    await repo.createGroupWithAdminMember(group, creator, actor);
    const pending = await repo.createMember({
      ...creator, id: pendingMemberId, role: 'member', status: 'pending', accountUid: null,
    }, actor);
    await repo.requestInvitationPublication(invitation('self-guard'));
    const cloud = mockFirestore();
    const publish = async (op: OutboxOperation) => {
      await cloud.publish(op, (await repo.getGroup(groupId))?.publicationIntent);
      await repo.acknowledgeOutboxOperation({
        operationId: op.id, acknowledgementId: 'ack-' + op.id, leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken!,
      });
    };
    await runOutboxCycle(repo, uid, publish);
    await runOutboxCycle(repo, uid, publish);
    await runOutboxCycle(repo, uid, publish);

    await repo.removeMember(groupId, pendingMemberId, actor);
    await runOutboxCycle(repo, uid, async op => {
      await cloud.publish(op, (await repo.getGroup(groupId))?.publicationIntent, {
        __testOverrideFlags: { deletionEnabled: true },
      });
      await repo.acknowledgeOutboxOperation({
        operationId: op.id, acknowledgementId: 'ack-' + op.id, leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken!,
      });
    });

    // Force remote state showing slot previously bound to the current actor uid
    cloud.heads.set(pendingMemberId, {
      ...cloud.heads.get(pendingMemberId),
      status: 'removed',
      uid: null,
      previousBoundUid: uid,
    });
    const reinvited = await repo.reinviteMember(groupId, pendingMemberId, { email: 'self@example.com' }, actor);
    await assert.rejects(
      cloud.publish(
        (await repo.listPendingOutbox({ limit: 10 })).items.find(op => op.id === reinvited.causalHeadOperationIds[0])!,
        (await repo.getGroup(groupId))?.publicationIntent,
      ),
      /Cannot re-invite your own active or previously bound slot/i,
    );
  } finally {
    repo.close();
  }
});

