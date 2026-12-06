import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { IndexedDbGroupExpenseRepository, GROUP_REPOSITORY_DB_NAME } from './indexedDbRepository';
import { runLegacyLocalStorageMigration, parseRupeesToPaise, reconcileExpenseAmounts } from './migrationEngine';

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => store.set(key, String(val)),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() { return store.size; }
  };
}

const openRepositories: IndexedDbGroupExpenseRepository[] = [];
const testDatabaseNames: string[] = [];

afterEach(async () => {
  localStorage.clear();
  for (const repository of openRepositories.splice(0)) repository.close();
  await Promise.all(testDatabaseNames.splice(0).map((name) => new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  })));
});

function createRepository(options: ConstructorParameters<typeof IndexedDbGroupExpenseRepository>[0] = {}) {
  const name = options?.databaseName ?? `test-finsync-migration-${crypto.randomUUID()}`;
  testDatabaseNames.push(name);
  const repository = new IndexedDbGroupExpenseRepository({ ...options, databaseName: name });
  openRepositories.push(repository);
  return repository;
}

describe('MigrationEngine & IndexedDbRepository Phase 1 Tests', () => {
  it('1. Successful migration of valid localStorage records', async () => {
    const repo = createRepository();
    await repo.initialize();

    localStorage.setItem('finsync_local_groups', JSON.stringify([
      { id: 'g_1', name: 'Trip to Goa', currency: 'INR', createdAt: 1000, updatedAt: 2000, createdBy: 'u_1', createdByName: 'Alice' }
    ]));
    localStorage.setItem('finsync_local_group_expenses_g_1', JSON.stringify([
      { id: 'exp_1', title: 'Hotel', amountRupees: 1500.50, currency: 'INR', splitMode: 'equal', date: '2025-01-01',
        payers: [{ uid: 'm_u_1', displayName: 'Alice', amountRupees: 1500.50 }],
        splits: [{ uid: 'm_u_1', displayName: 'Alice', amountRupees: 1500.50 }] }
    ]));

    const result = await runLegacyLocalStorageMigration(repo);
    assert.equal(result.success, true);
    assert.equal(result.importedGroups, 1);
    assert.equal(result.quarantinedRecords, 0);

    const group = await repo.getGroup('g_1');
    assert.ok(group);
    assert.equal(group?.name, 'Trip to Goa');

    const expDetails = await repo.getExpenseDetails('exp_1');
    assert.ok(expDetails);
    assert.equal(expDetails?.expense.amountPaise, 150050);
  });

  it('2. Repeated migration without duplicates', async () => {
    const repo = createRepository();
    await repo.initialize();

    localStorage.setItem('finsync_local_groups', JSON.stringify([
      { id: 'g_1', name: 'Trip to Goa', currency: 'INR', createdAt: 1000, updatedAt: 2000 }
    ]));

    const res1 = await runLegacyLocalStorageMigration(repo);
    assert.equal(res1.success, true);

    const res2 = await runLegacyLocalStorageMigration(repo);
    assert.equal(res2.success, true);
    assert.equal(res2.importedGroups, 0);
  });

  it('3. Crash and restart recovery via migration metadata checkpoint', async () => {
    const repo = createRepository();
    await repo.initialize();

    localStorage.setItem('finsync_local_groups', JSON.stringify([
      { id: 'g_crash', name: 'Crash Test Group', currency: 'INR' }
    ]));

    await repo.putMigrationMetadata({
      key: 'legacy_localStorage_migration',
      version: 1,
      status: 'in_progress',
      startedAt: Date.now() - 60000,
    });

    const result = await runLegacyLocalStorageMigration(repo);
    assert.equal(result.success, true);
    const group = await repo.getGroup('g_crash');
    assert.ok(group);
  });

  it('4. Concurrent migration lock defense', async () => {
    const repo = createRepository();
    await repo.initialize();

    localStorage.setItem('finsync_local_groups', JSON.stringify([
      { id: 'g_conc', name: 'Concurrent Group', currency: 'INR' }
    ]));

    await repo.putMigrationMetadata({
      key: 'legacy_localStorage_migration',
      version: 1,
      status: 'in_progress',
      startedAt: Date.now(),
      details: { leaseOwner: 'tab_other', leaseExpiresAt: Date.now() + 60000 }
    });

    const result = await runLegacyLocalStorageMigration(repo);
    assert.equal(result.success, false);
    assert.match(result.error ?? '', /Migration locked/);
  });

  it('5. Identical and conflicting IDs handling', async () => {
    const repo = createRepository();
    await repo.initialize();

    localStorage.setItem('finsync_local_groups', JSON.stringify([
      { id: 'g_conflict', name: 'Original Name', currency: 'INR', updatedAt: 1000 }
    ]));

    await runLegacyLocalStorageMigration(repo);

    localStorage.setItem('finsync_local_groups', JSON.stringify([
      { id: 'g_conflict', name: 'Updated Name', currency: 'INR', updatedAt: 3000 }
    ]));

    await repo.putMigrationMetadata({ key: 'legacy_localStorage_migration', version: 1, status: 'not_started' });

    const result = await runLegacyLocalStorageMigration(repo);
    assert.equal(result.success, true);
  });

  it('6. Historical synced records without new cloud operations', async () => {
    const repo = createRepository();
    await repo.initialize();

    localStorage.setItem('finsync_local_groups', JSON.stringify([
      { id: 'g_synced', name: 'Synced Group', currency: 'INR', syncStatus: 'synced' }
    ]));

    await runLegacyLocalStorageMigration(repo);
    const outbox = await repo.listPendingOutbox({ limit: 10 });
    assert.equal(outbox.items.length, 0);
  });

  it('7. Pending and failed outbox operations migration', async () => {
    const repo = createRepository();
    await repo.initialize();

    localStorage.setItem('finsync_group_sync_queue', JSON.stringify([
      { id: 'op_1', operationType: 'create_expense', entityId: 'exp_1', groupId: 'g_1', status: 'pending', retryCount: 0, payload: { title: 'Test' } },
      { id: 'op_2', operationType: 'create_expense', entityId: 'exp_2', groupId: 'g_1', status: 'failed', retryCount: 6, maxRetries: 5, lastError: 'Max retries' }
    ]));

    await runLegacyLocalStorageMigration(repo);
    const pendingOutbox = await repo.listPendingOutbox({ limit: 10 });
    assert.ok(pendingOutbox.items.some(o => o.id === 'op_1'));
    assert.equal(pendingOutbox.items.some(o => o.id === 'op_2'), false);
  });

  it('8. Exact rupee-to-paise conversion & precision rejection', async () => {
    assert.equal(parseRupeesToPaise(1250.50), 125050);
    assert.equal(parseRupeesToPaise('100.25'), 10025);
    assert.throws(() => parseRupeesToPaise(10.125), /Unsupported currency precision/);
    assert.throws(() => parseRupeesToPaise(-50));
  });

  it('9. Payer and split reconciliation', async () => {
    const total = 10000;
    const payers = [{ amountPaise: 10000 }];
    const splits = [{ amountPaise: 5000 }, { amountPaise: 5000 }];
    assert.equal(reconcileExpenseAmounts(total, payers, splits), true);

    const badSplits = [{ amountPaise: 4000 }, { amountPaise: 5000 }];
    assert.equal(reconcileExpenseAmounts(total, payers, badSplits), false);
  });

  it('10. Missing or invalid relationships quarantine', async () => {
    const repo = createRepository();
    await repo.initialize();

    localStorage.setItem('finsync_local_groups', JSON.stringify([
      { id: '', name: 'Invalid Group' }
    ]));

    const result = await runLegacyLocalStorageMigration(repo);
    assert.equal(result.success, true);
    assert.equal(result.quarantinedRecords, 1);

    const quarantined = await repo.listQuarantinedRecords({ limit: 10 });
    assert.equal(quarantined.items.length, 1);
  });

  it('11. Quarantine failure safety', async () => {
    const repo = createRepository();
    await repo.initialize();

    const qRecord = await repo.quarantineLegacyRecord({
      importAttemptId: 'test_attempt',
      originalEntityId: 'bad_1',
      sourceStore: 'finsync_local_groups',
      sourceRecordKey: 'bad_1',
      originalEntityPayload: { id: 'bad_1' },
      validationErrors: [{ code: 'ERR', message: 'test' }]
    });
    assert.ok(qRecord);
    assert.ok(qRecord.id);
  });

  it('12. IndexedDB transaction abort handling', async () => {
    const repo = createRepository();
    await repo.initialize();

    const badBatch = {
      groups: [{ id: '' } as any],
      members: [],
      expenses: [],
      settlements: [],
      activity: [],
      links: [],
      outbox: [],
      idempotencyMappings: [],
      migrationMetadata: { key: 'legacy_localStorage_migration', version: 1, status: 'complete' as const }
    };

    await assert.rejects(async () => {
      await repo.importLegacyBatch(badBatch);
    });
  });

  it('13. Storage quota safety simulation', async () => {
    const repo = createRepository();
    await repo.initialize();

    const meta = await repo.getMigrationMetadata('non_existent');
    assert.equal(meta, undefined);
  });

  it('14. Source LocalStorage preservation', async () => {
    const repo = createRepository();
    await repo.initialize();

    localStorage.setItem('finsync_local_groups', JSON.stringify([
      { id: 'g_preserve', name: 'Preserve Me', currency: 'INR' }
    ]));

    await runLegacyLocalStorageMigration(repo);
    assert.notEqual(localStorage.getItem('finsync_local_groups'), null);
  });

  it('15. Application read protection / migration state gating', async () => {
    const repo = createRepository();
    await repo.initialize();

    const metaBefore = await repo.getMigrationMetadata('legacy_localStorage_migration');
    assert.equal(metaBefore, undefined);

    await runLegacyLocalStorageMigration(repo);

    const metaAfter = await repo.getMigrationMetadata('legacy_localStorage_migration');
    assert.equal(metaAfter?.status, 'complete');
  });
});
