import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getCalculatedSeedData } from '../data/seedData';
import { createResetToZeroSnapshot } from './resetToZeroState';
import 'fake-indexeddb/auto';
import { idbDelete, idbSet, loadPersistedState } from './storageEngine';

test('Reset to Zero clears personal records and links while preserving registration and backup-independent identity', () => {
  const current = getCalculatedSeedData();
  const profile = { name: 'Registered user', uid: 'verified-uid', email: 'user@example.com',
    mobile: '9876543210', emailVerified: true, registrationCompleted: true, avatarUrl: '', tagline: '' };
  const existing = { ...current, settings: { ...current.settings, userProfile: profile },
    groupPostingHeads: { '["verified-uid","group","expense","one"]': 'v1' },
    groupSettlementLinks: { old: { transactionId: 'tx-old' } } };
  const reset = createResetToZeroSnapshot(existing);
  assert.deepEqual(reset.accounts, []);
  assert.deepEqual(reset.transactions, []);
  assert.deepEqual(reset.holdings, []);
  assert.deepEqual(reset.debts, []);
  assert.deepEqual(reset.groups, []);
  assert.deepEqual(reset.groupExpenses, []);
  assert.deepEqual(reset.groupSettlementLinks, {});
  assert.equal('groupPostingHeads' in reset, false);
  assert.equal(reset.resetToZeroVersion, 1);
  assert.deepEqual(reset.settings.userProfile, profile);
  assert.deepEqual(JSON.parse(JSON.stringify(reset)).accounts, []);
});

test('personal IndexedDB loads the cleared snapshot after a fresh storage read', async () => {
  const priorWindow = (globalThis as any).window;
  const mirror = new Map<string, string>();
  (globalThis as any).window = {
    indexedDB,
    localStorage: { getItem: (key: string) => mirror.get(key) ?? null,
      setItem: (key: string, value: string) => { mirror.set(key, value); } },
  };
  const key = `test-reset-${crypto.randomUUID()}`;
  try {
    const old = getCalculatedSeedData();
    assert.equal(await idbSet(key, old), true);
    const cleared = createResetToZeroSnapshot({ settings: old.settings });
    assert.equal(await idbSet(key, cleared), true);
    const reloaded = await loadPersistedState(key, null) as typeof cleared | null;
    assert.deepEqual(reloaded?.accounts, []);
    assert.deepEqual(reloaded?.transactions, []);
    assert.deepEqual(reloaded?.debts, []);
    assert.equal(reloaded?.resetToZeroVersion, 1);
  } finally {
    await idbDelete(key);
    (globalThis as any).window = priorWindow;
  }
});
