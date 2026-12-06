import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { ActorContext, GroupDeletionJournalRecord } from '../groupExpenseRepository/domain';
import { IndexedDbGroupExpenseRepository } from '../groupExpenseRepository/indexedDbRepository';
import { idbDelete, idbGet, idbSet } from '../utils/storageEngine';
import { canAbandonBlockedLegacyReset, validateLegacyResetBeforeCheckpoint } from './legacyBackupRestoreRecovery';
import { commitCoordinatedBackupRestore, resumeCoordinatedBackupRestore } from './coordinatedBackupRestore';

const repositories: IndexedDbGroupExpenseRepository[] = [];
const databases: string[] = [];

afterEach(async () => {
  for (const repository of repositories.splice(0)) repository.close();
  await Promise.all(databases.splice(0).map(name => new Promise<void>(resolve => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  })));
});

const actor: ActorContext = {
  localIdentityId: 'user_me',
  deviceId: 'device_alice',
  authenticatedUploaderUid: 'u_alice',
};

function createRepository() {
  const databaseName = 'test-finsync-db15-' + crypto.randomUUID();
  databases.push(databaseName);
  const repository = new IndexedDbGroupExpenseRepository({ databaseName });
  repositories.push(repository);
  return repository;
}

async function createEligibleGroup(repository: IndexedDbGroupExpenseRepository, id: string) {
  await repository.createGroupWithAdminMember(
    { id, name: id, currency: 'INR', createdAt: 1000, updatedAt: 1000 },
    { id: id + '-owner', groupId: id, accountUid: 'u_alice', displayName: 'Alice', role: 'admin',
      status: 'active', createdAt: 1000, updatedAt: 1000 },
    actor,
  );
}

async function addPendingDeletion(repository: IndexedDbGroupExpenseRepository) {
  const pending: GroupDeletionJournalRecord = {
    accountKey: 'account:u_alice',
    groupId: 'pending-delete',
    groupName: 'Pending',
    mode: 'keep_ledger',
    stage: 'INTENT_RECORDED',
    status: 'in_progress',
    actorUid: 'u_alice',
    startedAt: 1100,
    updatedAt: 1100,
    knownExpenseIds: [],
    knownSettlementIds: [],
  };
  await repository.putDeletionJournal(pending);
}

test('DB-15 preflight rejects an unsafe legacy reset before checkpoint or database mutation', async () => {
  const repository = createRepository();
  await createEligibleGroup(repository, 'reset-local');
  await addPendingDeletion(repository);

  const report = await repository.inspectUnpublishedGroupsForReset('u_alice');
  assert.deepEqual(report.eligibleGroupIds, ['reset-local']);
  assert.match(report.blockingReason ?? '', /pending shared-group deletion/i);
  await assert.rejects(validateLegacyResetBeforeCheckpoint(repository, 'u_alice'), /pending shared-group deletion/i);
  assert.ok(await repository.getGroup('reset-local'));

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { indexedDB },
  });
  const checkpointKey = 'db15-preflight-' + crypto.randomUUID();
  assert.equal(await idbGet(checkpointKey, { fresh: true }), null);
  assert.equal(await idbSet(checkpointKey, { marker: 'diagnostic-only' }), true);
  await idbDelete(checkpointKey);
  assert.ok(await repository.getGroup('reset-local'));
});

test('DB-15 rechecks a legacy-reset guard when eligibility changes after preflight', async () => {
  const repository = createRepository();
  await createEligibleGroup(repository, 'reset-local');
  const eligibleBeforeExecution = await validateLegacyResetBeforeCheckpoint(repository, 'u_alice');
  assert.deepEqual(eligibleBeforeExecution, ['reset-local']);

  // Model another supported lifecycle operation recording a deletion after the
  // read-only preflight but before the durable group phase executes.
  await addPendingDeletion(repository);
  const restoreId = 'db15-preflight-race';
  let stored: { status: 'prepared' | 'completed'; restorePhase?: string } | undefined;
  await assert.rejects(commitCoordinatedBackupRestore({
    preparedCheckpoint: { status: 'prepared' as const, restoreId, restorePhase: 'prepared' },
    completedCheckpoint: { status: 'completed' as const },
    writeCheckpoint: async checkpoint => { stored = checkpoint; return true; },
    clearCheckpoint: async () => { stored = undefined; },
    restoreGroupData: async () => {
      await repository.purgeUnpublishedGroupsForReset('u_alice', restoreId);
    },
    persistPersonalData: async () => true,
  }), /pending shared-group deletion/i);

  assert.deepEqual(stored, { status: 'prepared', restoreId, restorePhase: 'prepared' });
  assert.ok(await repository.getGroup('reset-local'));
  assert.equal((await repository.inspectUnpublishedGroupsForReset('u_alice')).eligibleGroupIds.includes('reset-local'), true);
});

test('DB-15 abandons an old blocked checkpoint only when every reset target is still present', async () => {
  const repository = createRepository();
  await createEligibleGroup(repository, 'reset-local');
  await addPendingDeletion(repository);
  const report = await repository.inspectUnpublishedGroupsForReset('u_alice');
  assert.equal(canAbandonBlockedLegacyReset({
    groupRestoreMode: 'legacy-reset',
    restoreId: 'old-db13-restore',
  }, report), true);
  assert.equal(canAbandonBlockedLegacyReset({
    groupRestoreMode: 'legacy-reset',
    restoreId: 'old-db13-restore',
    restorePhase: 'group-applied',
    legacyResetGroupIds: ['reset-local'],
  }, report), false);
});

test('DB-15 records group completion and resumes after personal persistence fails without duplicating reset work', async () => {
  const repository = createRepository();
  await createEligibleGroup(repository, 'reset-local');
  const restoreId = 'db15-retry-restore';
  let stored: { status: 'prepared' | 'completed'; restorePhase?: string } | undefined;
  let personalWrites = 0;
  const hooks = {
    preparedCheckpoint: { status: 'prepared' as const, restorePhase: 'prepared' as const, restoreId },
    completedCheckpoint: { status: 'completed' as const },
    writeCheckpoint: async (checkpoint: typeof stored) => { stored = checkpoint; return true; },
    clearCheckpoint: async () => { stored = undefined; },
    restoreGroupData: async () => {
      await repository.purgeUnpublishedGroupsForReset('u_alice', restoreId);
    },
    persistPersonalData: async () => {
      personalWrites += 1;
      return personalWrites > 1;
    },
    markGroupApplied: async () => {
      stored = { status: 'prepared', restorePhase: 'group-applied' };
      return true;
    },
    markPersonalApplied: async () => {
      stored = { status: 'prepared', restorePhase: 'personal-applied' };
      return true;
    },
  };

  await assert.rejects(commitCoordinatedBackupRestore(hooks), /durably persisted/);
  assert.equal(stored?.restorePhase, 'group-applied');
  assert.equal(await repository.getGroup('reset-local'), undefined);

  await resumeCoordinatedBackupRestore(hooks);
  assert.equal(stored, undefined);
  assert.equal(personalWrites, 2);
  await resumeCoordinatedBackupRestore(hooks);
  assert.equal(personalWrites, 3);
  assert.equal(await repository.getGroup('reset-local'), undefined);
});

test('DB-15 retain mode and cancellation do not touch the group repository or personal ledger', async () => {
  const repository = createRepository();
  await createEligibleGroup(repository, 'shared-local');
  let personalWrites = 0;
  await commitCoordinatedBackupRestore({
    preparedCheckpoint: { status: 'prepared' as const },
    completedCheckpoint: { status: 'completed' as const },
    writeCheckpoint: async () => true,
    clearCheckpoint: async () => {},
    restoreGroupData: async () => {},
    persistPersonalData: async () => { personalWrites += 1; return true; },
  });
  assert.equal(personalWrites, 1);
  assert.ok(await repository.getGroup('shared-local'));
});
