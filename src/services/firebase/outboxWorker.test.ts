import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { getGlobalGroupRepository, IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';
import { processOutboxQueue } from './outboxWorker';
import type { ActorContext } from '../../groupExpenseRepository/domain';

const openRepositories: IndexedDbGroupExpenseRepository[] = [];
const testDatabaseNames: string[] = [];

afterEach(async () => {
  for (const repository of openRepositories.splice(0)) repository.close();
  await Promise.all(testDatabaseNames.splice(0).map((name) => new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  })));
});

function createRepository(options: ConstructorParameters<typeof IndexedDbGroupExpenseRepository>[0] = {}) {
  const name = options?.databaseName ?? `test-finsync-outbox-${crypto.randomUUID()}`;
  testDatabaseNames.push(name);
  const repository = new IndexedDbGroupExpenseRepository({ ...options, databaseName: name });
  openRepositories.push(repository);
  return repository;
}

const actor: ActorContext = {
  localIdentityId: 'user_alice',
  deviceId: 'device_alice',
  authenticatedUploaderUid: 'u_alice',
};

describe('OutboxWorker Integration Tests', () => {
  it('manual sync leaves local-only groups unpublished before consulting Firebase', async t => {
    const repo = getGlobalGroupRepository();
    await repo.initialize();
    openRepositories.push(repo);
    const id = 'local_' + crypto.randomUUID();
    await repo.createGroupWithAdminMember(
      { id, name: 'Local', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_alice', groupId: id, displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      actor,
    );
    const publish = t.mock.method(repo, 'requestGroupPublication');
    assert.equal((await processOutboxQueue({ groupId: id, manual: true })).reason, 'local_only');
    assert.equal(publish.mock.callCount(), 0);
    assert.equal((await repo.getGroup(id))?.publicationState, 'local_only');
  });
  it('1. Targeted outbox claiming and fencing token enforcement', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({ id: 'g_outbox', name: 'Outbox Test', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    const pending = await repo.listPendingOutbox({ limit: 10 });
    assert.ok(pending.items.length > 0);

    const claimResult = await repo.claimOutboxOperations({ owner: 'worker_1', leaseMs: 30000, limit: 1, operationId: pending.items[0].id });
    assert.equal(claimResult.claimed.length, 1);
    assert.equal(claimResult.claimed[0].status, 'leased');
    assert.ok(claimResult.claimed[0].leaseToken);
  });

  it('2. Retryable failure and exponential backoff scheduling', async () => {
    const repo = createRepository();
    await repo.initialize();

    await repo.createGroup({ id: 'g_retry', name: 'Retry Test', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, actor);
    const pending = await repo.listPendingOutbox({ limit: 10 });
    const claim = await repo.claimOutboxOperations({ owner: 'worker_1', leaseMs: 30000, limit: 1, operationId: pending.items[0].id });
    const claimedOp = claim.claimed[0];

    const failed = await repo.recordOutboxRetryableFailure({
      operationId: claimedOp.id,
      leaseOwner: 'worker_1',
      leaseToken: claimedOp.leaseToken!,
      error: 'Timeout',
      nextAttemptAt: Date.now() + 5000,
    });
    assert.equal(failed.status, 'pending');
    assert.equal(failed.attemptCount, 1);
  });

  it('3. Manual retry preparation clears backoff & rejected state and reports per-group outbox details', async () => {
    const repo = createRepository();
    await repo.initialize();

    const { group } = await repo.createGroupWithAdminMember(
      { id: 'g_manual', name: 'Manual Sync', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_alice', groupId: 'g_manual', displayName: 'Alice', role: 'admin', status: 'active', accountUid: 'u_alice', createdAt: 1000, updatedAt: 1000 },
      actor,
    );
    await repo.requestGroupPublication(group.id, 'u_alice');

    const claim = await repo.claimOutboxOperations({ owner: 'worker_1', leaseMs: 30000, limit: 1, publisherUid: 'u_alice' });
    assert.equal(claim.claimed.length, 1);
    const rootOp = claim.claimed[0];

    await repo.recordOutboxRetryableFailure({
      operationId: rootOp.id,
      leaseOwner: 'worker_1',
      leaseToken: rootOp.leaseToken!,
      error: 'Temporary offline failure',
      nextAttemptAt: Date.now() + 60_000,
    });

    const detailsBefore = await repo.getCloudOutboxDetails('u_alice');
    assert.equal(detailsBefore.isAllSynced, false);
    assert.equal(detailsBefore.byGroup['g_manual']?.pendingCount, 2);
    assert.equal(detailsBefore.byGroup['g_manual']?.lastError, 'Temporary offline failure');

    // Before manual reset, rootOp is held by backoff
    const blockedByBackoff = await repo.claimOutboxOperations({ owner: 'worker_1', leaseMs: 30000, limit: 1, publisherUid: 'u_alice' });
    assert.equal(blockedByBackoff.claimed.length, 0);

    // Manual retry clears backoff immediately
    const resetCount = await repo.prepareManualOutboxRetry('g_manual');
    assert.equal(resetCount, 1);

    const claimedNow = await repo.claimOutboxOperations({ owner: 'worker_1', leaseMs: 30000, limit: 1, publisherUid: 'u_alice' });
    assert.equal(claimedNow.claimed.length, 1);

    // Permanent rejection can also be retried manually
    await repo.recordOutboxPermanentRejection({
      operationId: claimedNow.claimed[0].id,
      leaseOwner: 'worker_1',
      leaseToken: claimedNow.claimed[0].leaseToken!,
      code: 'unavailable',
      message: 'Backend unavailable',
    });
    const failedDetails = await repo.getCloudOutboxDetails('u_alice', 'g_manual');
    assert.equal(failedDetails.failedCount, 1);
    assert.equal(failedDetails.byGroup['g_manual']?.failedCount, 1);

    await repo.prepareManualOutboxRetry('g_manual');
    const detailsAfterReset = await repo.getCloudOutboxDetails('u_alice', 'g_manual');
    assert.equal(detailsAfterReset.failedCount, 0);
    assert.equal(detailsAfterReset.pendingCount, 2);
  });
});
