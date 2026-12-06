import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';

const uid = 'restore-owner';
const groupId = 'restore-group';
const groupPath = `groups/${groupId}`;
const indexPath = `users/${uid}/groupIndex/${groupId}`;
const actor = { localIdentityId: uid, authenticatedUploaderUid: uid, deviceId: 'test-device' };

test('cloud restore reports failures without publishing or partially restoring the group', async (t) => {
  const reads = new Map<string, Record<string, unknown> | Error>();
  const committed = new Map<string, Record<string, unknown>>();
  let commitError: Error | undefined;
  const commit = t.mock.fn(async (writes: Map<string, Record<string, unknown>>) => {
    if (commitError) throw commitError;
    for (const [path, fields] of writes) committed.set(path, fields);
  });
  t.mock.module('firebase/firestore', {
    namedExports: {
      doc: (_db: unknown, ...segments: string[]) => segments.join('/'),
      getDocFromServer: async (ref: string) => {
        const data = reads.get(ref);
        if (data instanceof Error) throw data;
        return { ref, exists: () => !!data, data: () => data };
      },
      deleteField: () => Symbol('delete field'),
      serverTimestamp: () => Symbol('server timestamp'),
      writeBatch: () => {
        const writes = new Map<string, Record<string, unknown>>();
        const stage = (ref: string, fields: Record<string, unknown>) => writes.set(ref, fields);
        return { update: stage, set: stage, commit: () => commit(writes) };
      },
      collection: () => assert.fail('Unexpected collection read'),
      deleteDoc: () => assert.fail('Unexpected deletion'),
      getDocsFromServer: () => assert.fail('Unexpected collection fetch'),
      updateDoc: () => assert.fail('Restore must stage writes in its batch'),
    },
  });
  t.mock.module(new URL('./authService.ts', import.meta.url), {
    namedExports: { requireSharedGroupSession: async (expectedUid: string) => assert.equal(expectedUid, uid) },
  });
  t.mock.module(new URL('./firebaseConfig.ts', import.meta.url), { namedExports: { getFirestoreDB: () => ({}) } });
  const { restoreGroupInCloud } = await import('./groupRepository');

  const repo = new IndexedDbGroupExpenseRepository({ databaseName: `test-restore-${crypto.randomUUID()}` });
  t.after(() => repo.close());
  const timestamps = { createdAt: 1000, updatedAt: 1000 };
  await repo.createGroupWithAdminMember(
    { ...timestamps, id: groupId, name: 'Trip', currency: 'INR' },
    { ...timestamps, id: 'owner', groupId, displayName: 'Owner', accountUid: uid, role: 'admin', status: 'active' },
    actor,
  );
  const publication = t.mock.method(repo, 'requestGroupPublication');
  const restore = () => restoreGroupInCloud(repo, groupId, uid);
  const deletedCloudGroup = { name: 'Trip', createdBy: uid, isDeleted: true };

  await t.test('failed group read prevents writes and a new publication intent', async () => {
    const unavailable = new Error('server read unavailable');
    reads.set(groupPath, unavailable);
    await assert.rejects(restore(), unavailable);
    assert.equal(publication.mock.callCount(), 0);
    assert.equal(commit.mock.callCount(), 0);
    assert.equal((await repo.getGroup(groupId))?.publicationState, 'local_only');
  });

  await t.test('verified missing and terminal groups cannot be recreated', async () => {
    reads.delete(groupPath);
    await assert.rejects(restore(), /not found on the server/);
    reads.set(groupPath, { ...deletedCloudGroup, isTerminal: true });
    await assert.rejects(restore(), /permanently (closed|terminated)/);
    assert.equal(publication.mock.callCount(), 0);
    assert.equal(commit.mock.callCount(), 0);
  });

  await t.test('failed index read is reported before any cloud write', async () => {
    reads.set(groupPath, deletedCloudGroup);
    const denied = new Error('index read denied');
    reads.set(indexPath, denied);
    await assert.rejects(restore(), denied);
    assert.equal(commit.mock.callCount(), 0);
  });

  await t.test('rejected cloud writes are reported and the same restore can be retried', async () => {
    reads.delete(indexPath);
    commitError = new Error('index write denied');
    await assert.rejects(restore(), commitError);
    assert.equal(committed.size, 0);

    commitError = undefined;
    await restore();
    assert.equal(committed.get(groupPath)?.isDeleted, false);
    assert.equal(committed.get(indexPath)?.role, 'admin');
    assert.equal(publication.mock.callCount(), 0);
  });
});
