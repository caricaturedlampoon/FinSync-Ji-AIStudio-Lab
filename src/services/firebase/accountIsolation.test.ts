import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';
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
  const name = options?.databaseName ?? `test-finsync-isolation-${crypto.randomUUID()}`;
  testDatabaseNames.push(name);
  const repository = new IndexedDbGroupExpenseRepository({ ...options, databaseName: name });
  openRepositories.push(repository);
  return repository;
}

describe('Account Isolation & Multi-Account Tests', () => {
  it('1. Strict account isolation between Alice and Bob', async () => {
    const repo = createRepository();
    await repo.initialize();

    const aliceActor: ActorContext = { localIdentityId: 'alice_id', deviceId: 'dev', authenticatedUploaderUid: 'u_alice' };
    const bobActor: ActorContext = { localIdentityId: 'bob_id', deviceId: 'dev', authenticatedUploaderUid: 'u_bob' };

    await repo.createGroup({ id: 'g_alice', name: 'Alice Group', currency: 'INR', createdAt: 1000, updatedAt: 1000 }, aliceActor);
    await repo.retainGroupLocallyForAccount('g_alice', 'account:u_alice');

    const groupAlice = await repo.getGroup('g_alice');
    assert.ok(groupAlice?.localRetainedBy?.['account:u_alice']);
    assert.equal(groupAlice?.localRetainedBy?.['account:u_bob'], undefined);
  });
});
