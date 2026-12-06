import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commitCoordinatedBackupRestore, resumeCoordinatedBackupRestore } from './coordinatedBackupRestore';

test('failed durable personal persistence leaves a prepared checkpoint and recovers idempotently', async () => {
  type Checkpoint = { status: 'prepared' | 'completed'; payload?: { accountBalance: number } };
  let stored: Checkpoint | undefined;
  const groupRows = new Map([['group-a', { id: 'group-a' }]]);
  let restoreRuns = 0;
  const prepared: Checkpoint = { status: 'prepared', payload: { accountBalance: 1250 } };
  const completed: Checkpoint = { status: 'completed' };
  const baseHooks = {
    preparedCheckpoint: prepared,
    completedCheckpoint: completed,
    writeCheckpoint: async (checkpoint: Checkpoint) => { stored = checkpoint; return true; },
    clearCheckpoint: async () => { stored = undefined; },
    restoreGroupData: async () => {
      restoreRuns += 1;
      groupRows.set('group-a', { id: 'group-a' });
    },
  };

  await assert.rejects(commitCoordinatedBackupRestore({
    ...baseHooks,
    persistPersonalData: async () => false,
  }), /not durably persisted/);
  assert.equal(stored?.status, 'prepared');
  assert.equal(restoreRuns, 1);

  await resumeCoordinatedBackupRestore({
    ...baseHooks,
    persistPersonalData: async () => true,
  });
  assert.equal(stored, undefined);
  assert.equal(groupRows.size, 1);
  assert.equal(restoreRuns, 2);
});

test('checkpoint persistence failure stops before destructive group restoration', async () => {
  let restoreStarted = false;
  await assert.rejects(commitCoordinatedBackupRestore({
    preparedCheckpoint: { status: 'prepared' },
    completedCheckpoint: { status: 'completed' },
    writeCheckpoint: async () => false,
    clearCheckpoint: async () => {},
    restoreGroupData: async () => { restoreStarted = true; },
    persistPersonalData: async () => true,
  }), /No backup data was replaced/);
  assert.equal(restoreStarted, false);
});

test('group-store failures retain the durable prepared checkpoint for retry', async () => {
  let stored: { status: 'prepared' | 'completed' } | undefined;
  await assert.rejects(commitCoordinatedBackupRestore({
    preparedCheckpoint: { status: 'prepared' as const },
    completedCheckpoint: { status: 'completed' as const },
    writeCheckpoint: async checkpoint => { stored = checkpoint; return true; },
    clearCheckpoint: async () => { stored = undefined; },
    restoreGroupData: async () => { throw new Error('interrupted group restore'); },
    persistPersonalData: async () => true,
  }), /interrupted group restore/);
  assert.deepEqual(stored, { status: 'prepared' });
});
