import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import {
  finishBudgetMigration, getBudgetForMonth, readLegacyBudgetSource, restoredMonthlyBudgets,
  startupMonthlyBudgets, updateMonthlyBudget, type MonthlyBudgets,
} from './monthlyBudgetState';
import { clearResetMonthlyBudgets, createResetToZeroSnapshot } from './resetToZeroState';
import { commitCoordinatedBackupRestore } from '../services/coordinatedBackupRestore';
import type { GroupExpenseRepositorySnapshot } from '../groupExpenseRepository/repository';

const files = new Map<string, string>();
const mirror = new Map<string, string>();
let mirrorFails = false;
const localStorage = {
  getItem: (key: string) => mirror.get(key) ?? null,
  setItem: (key: string, value: string) => {
    if (mirrorFails) throw new Error('Storage quota exceeded');
    mirror.set(key, value);
  },
  removeItem: (key: string) => { mirror.delete(key); },
};
mock.module('@capacitor/core', { namedExports: { Capacitor: { isNativePlatform: () => true } } });
mock.module('@capacitor/filesystem', {
  namedExports: {
    Directory: { Data: 'DATA', Cache: 'CACHE' },
    Encoding: { UTF8: 'utf8' },
    Filesystem: {
      readFile: async ({ directory }: { directory: string }) => {
        const data = files.get(directory);
        if (data === undefined) throw Object.assign(new Error('Missing'), { code: 'OS-PLUG-FILE-0008' });
        return { data };
      },
      writeFile: async ({ directory, data }: { directory: string; data: string }) => { files.set(directory, data); },
    },
  },
});
const { DebouncedStorageWriter, idbDelete, idbGet, idbSet, loadPersistedState } = await import('./storageEngine');
const { encryptBackupData, decryptBackupData } = await import('../utils/cryptoBackup');
const { bulletproofStorage } = await import('../services/bulletproofStorageEngine');

type BulletproofTestState = {
  isWriting: boolean;
  pendingState: unknown;
  writeTimer: ReturnType<typeof setTimeout> | null;
  newestQueuedGeneration: number;
  newestQueuedSnapshot: unknown;
};

// Each test replaces the mocked native filesystem. Reset the singleton's
// process-local queue so a prior test cannot reject a later equal-generation
// snapshot before it reaches the replacement mirror.
function resetBulletproofFixture() {
  const state = bulletproofStorage as unknown as BulletproofTestState;
  if (state.writeTimer) clearTimeout(state.writeTimer);
  state.isWriting = false;
  state.pendingState = null;
  state.writeTimer = null;
  state.newestQueuedGeneration = 0;
  state.newestQueuedSnapshot = undefined;
}

const key = 'finsync_store_v1';
const ledger = (balance: number, generation?: number) => ({
  schemaVersion: 4,
  accounts: [{ id: 'bank', balance }],
  transactions: [{ id: 'deposit', amount: balance, fromAccountId: 'bank', type: 'income' }],
  ...(generation === undefined ? {} : { personalSnapshotSavedAt: generation }),
});
type Ledger = ReturnType<typeof ledger> & { monthlyBudgets?: MonthlyBudgets; resetToZeroVersion?: number };
const read = () => loadPersistedState<Ledger | null>(key, null);
const persisted = () => idbGet<Ledger>(key, { fresh: true });
async function putNative(value: unknown, directory = 'DATA') {
  files.set(directory, JSON.stringify(await encryptBackupData(value)));
}
function assertLedger(value: Ledger | null, balance: number) {
  assert.deepEqual(value?.accounts, ledger(balance).accounts);
  assert.deepEqual(value?.transactions, ledger(balance).transactions);
}
async function repair(value: Ledger | null) {
  assert.ok(value);
  const writer = new DebouncedStorageWriter<Ledger>(key, 1000);
  writer.adoptPersistedGeneration(value);
  writer.scheduleSave(value);
  assert.equal(await writer.flushDurable(), true);
}

beforeEach(async () => {
  resetBulletproofFixture();
  Object.defineProperty(globalThis, 'localStorage', { value: localStorage, configurable: true });
  Object.defineProperty(globalThis, 'window', {
    value: { indexedDB, localStorage, addEventListener: () => {} }, configurable: true,
  });
  files.clear();
  mirror.clear();
  mirrorFails = false;
  await idbDelete(key);
  await idbDelete('expense_manager_store_v1');
});

test('successful persistence is reopened with both financial projections intact', async () => {
  await repair(ledger(80));
  assertLedger(await persisted(), 80);
  assertLedger(await read(), 80);
});

test('startup repairs an aborted IndexedDB write from the surviving native ledger', async t => {
  await repair(ledger(80));
  const older = await persisted();
  assert.ok(older);
  mirror.clear();
  mirrorFails = true;
  const writer = new DebouncedStorageWriter<Ledger>(key, 1000);
  writer.adoptPersistedGeneration(older);
  const realPut = IDBObjectStore.prototype.put;
  const abort = t.mock.method(IDBObjectStore.prototype, 'put', function (this: IDBObjectStore, value: unknown, storageKey?: IDBValidKey) {
    const request = realPut.call(this, value, storageKey);
    if (storageKey === key) request.addEventListener('success', () => request.transaction!.abort());
    return request;
  });
  writer.scheduleSave(ledger(125));
  assert.equal(await writer.flushDurable(), false);
  assertLedger(await persisted(), 80);
  assert.equal(mirror.has(key), false);
  assertLedger((await decryptBackupData(JSON.parse(files.get('DATA')!))).data, 125);
  abort.mock.restore();

  // Use a fresh writer, with no retry from the interrupted session.
  const surviving = await read();
  assertLedger(surviving, 125);
  await repair(surviving);
  assertLedger(await persisted(), 125);
  assertLedger(await read(), 125);
  await repair(await read());
  assertLedger(await persisted(), 125);
});

test('a newer native Cache generation beats both older Data and IndexedDB', async () => {
  assert.equal(await idbSet(key, ledger(80, 10)), true);
  await putNative(ledger(100, 11));
  await putNative(ledger(125, 12), 'CACHE');
  await repair(await read());
  assertLedger(await persisted(), 125);
});

test('a newer IndexedDB generation beats the native and synchronous mirrors', async () => {
  await putNative(ledger(90, 10));
  mirror.set(key, JSON.stringify(ledger(80, 11)));
  assert.equal(await idbSet(key, ledger(125, 12)), true);
  await repair(await read());
  assertLedger(await persisted(), 125);
});

test('invalid metadata, malformed ledgers and unreadable ciphertext cannot win', async () => {
  assert.equal(await idbSet(key, ledger(80, 10)), true);
  await putNative(ledger(125, 12.5));
  mirror.set(key, JSON.stringify({ ...ledger(150, 14), transactions: [null] }));
  files.set('CACHE', 'invalid encrypted backup');
  await repair(await read());
  assertLedger(await persisted(), 80);
});

test('legacy snapshots migrate and equivalent generations can be repaired', async () => {
  assert.equal(await idbSet('expense_manager_store_v1', ledger(80)), true);
  await repair(await read());
  assertLedger(await persisted(), 80);
  const current = await persisted();
  assert.ok(current);
  mirror.set(key, JSON.stringify(Object.fromEntries(Object.entries(current).reverse())));
  await repair(await read());
  assertLedger(await persisted(), 80);
});

test('a legacy encrypted native copy keeps fields outside the manual import shape', async () => {
  const nativeSnapshot = { ...ledger(80), resetToZeroVersion: 1, groupDeletionJournal: { group: 'retained' } };
  files.set('CACHE', await encryptBackupData(nativeSnapshot));
  const recovered = await loadPersistedState<typeof nativeSnapshot | null>(key, null);
  assert.deepEqual(recovered, nativeSnapshot);
  await repair(recovered);
  assert.deepEqual((await idbGet<typeof nativeSnapshot>(key, { fresh: true }))?.groupDeletionJournal,
    nativeSnapshot.groupDeletionJournal);
});

test('conflicting equal generations preserve both original copies', async () => {
  assert.equal(await idbSet(key, ledger(80, 10)), true);
  await putNative(ledger(125, 10));
  await assert.rejects(read, /disagree at the same generation/);
  assertLedger(await persisted(), 80);
  assertLedger((await decryptBackupData(JSON.parse(files.get('DATA')!))).data, 125);
});

test('a newer-schema ledger survives a startup attempt by an older app', async () => {
  const newerSchema = { ...ledger(125, 12), schemaVersion: 99 };
  assert.equal(await idbSet(key, ledger(80, 10)), true);
  await putNative(newerSchema);
  await assert.rejects(read, /requires a newer app version/);
  assertLedger(await persisted(), 80);
  const result = await decryptBackupData(JSON.parse(files.get('DATA')!), { rawSnapshot: true });
  assert.deepEqual(result.data, newerSchema);
});

test('delayed stale writes cannot replace a newer saved generation', async () => {
  const generation = Date.now() + 10000;
  const old = ledger(80, generation - 1);
  const newer = ledger(125, generation);
  assert.equal(await idbSet(key, newer), true);
  await bulletproofStorage.writeSnapshotImmediate(newer);
  assert.equal(await idbSet(key, old), false);
  await bulletproofStorage.writeSnapshotImmediate(old);
  assertLedger(await persisted(), 125);
  assertLedger((await decryptBackupData(JSON.parse(files.get('DATA')!))).data, 125);
  assertLedger(await read(), 125);
});

const legacyBudgetKey = 'finsync_monthly_budgets_v1';
const october = '2026-10';
const november = '2026-11';
const updatedAt = '2026-11-02T10:00:00.000Z';
const groupExpenseRepoSnapshot: GroupExpenseRepositorySnapshot = {
  version: 1, exportedAt: 1, groups: [], members: [], expenses: [], payers: [], splits: [],
  settlements: [], activity: [], links: [],
};
const originalBudgets = () => updateMonthlyBudget(
  updateMonthlyBudget({}, october, () => ({
    totalSpendCap: 12000,
    categoryBudgets: { groceries: 4500, travel: 2500 },
    selectedCategoryIds: ['groceries'],
  }), updatedAt),
  november,
  () => ({ totalSpendCap: 14500, categoryBudgets: { travel: 3500 }, selectedCategoryIds: ['travel'] }),
  updatedAt,
);

async function migrateBudgetOnOpen() {
  const selected = await read();
  assert.ok(selected);
  const legacy = readLegacyBudgetSource();
  const snapshot = { ...selected, monthlyBudgets: startupMonthlyBudgets(selected, legacy) };
  const saved = await finishBudgetMigration(snapshot, legacy, async migrated => {
    const writer = new DebouncedStorageWriter<Ledger>(key, 1000);
    writer.adoptPersistedGeneration(selected);
    writer.scheduleSave(migrated);
    return writer.flushDurable();
  });
  return { snapshot, saved };
}

async function restoreBudgetBackup(content: string, password?: string) {
  const decoded = await decryptBackupData(content, { password });
  assert.ok(decoded.success && decoded.data?.groupExpenseRepoSnapshot);
  const active = await read();
  const snapshot: Ledger = {
    ...decoded.data,
    schemaVersion: 4,
    monthlyBudgets: restoredMonthlyBudgets(decoded.data, active?.monthlyBudgets),
  };
  const checkpointKey = 'test-budget-restore-checkpoint';
  await commitCoordinatedBackupRestore({
    preparedCheckpoint: { status: 'prepared', personalData: snapshot } as { status: string; personalData?: Ledger },
    completedCheckpoint: { status: 'completed' },
    writeCheckpoint: value => idbSet(checkpointKey, value),
    clearCheckpoint: async () => { await idbDelete(checkpointKey); },
    restoreGroupData: async () => {
      assert.equal((await idbGet(checkpointKey, { fresh: true }) as { status: string }).status, 'prepared');
    },
    persistPersonalData: async () => {
      const writer = new DebouncedStorageWriter<Ledger>(key, 1000);
      writer.adoptPersistedGeneration(active);
      writer.scheduleSave(snapshot);
      return writer.flushDurable();
    },
  });
  assert.equal(await idbGet(checkpointKey, { fresh: true }), null);
  return read();
}

test('budget limits and category selections persist across reopening and later month edits', async () => {
  const budgets = originalBudgets();
  await repair({ ...ledger(125), monthlyBudgets: budgets });
  const initial = await read();
  assert.ok(initial?.monthlyBudgets);
  assert.deepEqual(initial.monthlyBudgets, budgets);
  const next = updateMonthlyBudget(initial.monthlyBudgets, october, current => ({
    categoryBudgets: { ...current.categoryBudgets, groceries: 5000 },
    selectedCategoryIds: ['travel', 'groceries'],
  }), updatedAt);
  await repair({ ...initial, monthlyBudgets: next });
  const reopened = await read();
  assert.deepEqual(reopened?.monthlyBudgets, next);
  assert.deepEqual(reopened?.monthlyBudgets?.[november], budgets[november]);
  assert.equal(budgets[october].categoryBudgets.groceries, 4500);
  assertLedger(reopened, 125);
});

test('budget migration preserves every legacy month and retires the raw key after the durable write', async () => {
  await idbSet(key, ledger(125, 12));
  mirror.set(legacyBudgetKey, JSON.stringify(originalBudgets()));
  const migrated = await migrateBudgetOnOpen();
  assert.equal(migrated.saved, true);
  assert.equal(mirror.has(legacyBudgetKey), false);
  const stored = await persisted();
  assert.deepEqual(stored?.monthlyBudgets, originalBudgets());
  assert.deepEqual((await read())?.monthlyBudgets, originalBudgets());
  assert.ok((stored?.personalSnapshotSavedAt ?? 0) > 12);
  assertLedger(stored, 125);
});

test('budget migration never overlays a newer map or an intentional empty map with legacy data', async () => {
  for (const authoritative of [originalBudgets(), {}]) {
    await repair({ ...ledger(125), monthlyBudgets: authoritative });
    mirror.set(legacyBudgetKey, JSON.stringify({ ...originalBudgets(), [october]: { totalSpendCap: 100 } }));
    assert.equal((await migrateBudgetOnOpen()).saved, true);
    assert.deepEqual((await read())?.monthlyBudgets, authoritative);
    assert.equal((await migrateBudgetOnOpen()).saved, false);
  }
  assertLedger(await persisted(), 125);
});

test('failed budget migration preserves the legacy source and a restart promotes the surviving native generation', async t => {
  await idbSet(key, ledger(125, 12));
  mirror.set(legacyBudgetKey, JSON.stringify(originalBudgets()));
  mirrorFails = true;
  const realPut = IDBObjectStore.prototype.put;
  const abort = t.mock.method(IDBObjectStore.prototype, 'put', function (this: IDBObjectStore, value: unknown, storageKey?: IDBValidKey) {
    const request = realPut.call(this, value, storageKey);
    if (storageKey === key) request.addEventListener('success', () => request.transaction!.abort());
    return request;
  });
  assert.equal((await migrateBudgetOnOpen()).saved, false);
  assert.equal(mirror.has(legacyBudgetKey), true);
  assert.equal((await persisted())?.monthlyBudgets, undefined);
  assert.deepEqual((await read())?.monthlyBudgets, originalBudgets());
  abort.mock.restore();
  mirrorFails = false;
  assert.equal((await migrateBudgetOnOpen()).saved, true);
  assert.deepEqual((await persisted())?.monthlyBudgets, originalBudgets());
  assert.equal(mirror.has(legacyBudgetKey), false);
  assertLedger(await persisted(), 125);
});

test('budget migration tolerates corrupt legacy months and an unreadable legacy store', async () => {
  const budgets = originalBudgets();
  await idbSet(key, ledger(125, 12));
  mirror.set(legacyBudgetKey, JSON.stringify({
    ...budgets,
    [november]: { ...budgets[november], totalSpendCap: 'invalid', categoryBudgets: { travel: 3500, other: -1 } },
    '2026-13': { totalSpendCap: 500 },
    '2026-12': null,
  }));
  assert.equal(startupMonthlyBudgets(await read(), readLegacyBudgetSource(() => { throw new Error('unavailable'); })), undefined);
  assert.equal((await migrateBudgetOnOpen()).saved, true);
  const reopened = await read();
  assert.deepEqual(reopened?.monthlyBudgets, {
    ...budgets,
    [november]: { ...budgets[november], totalSpendCap: 0, categoryBudgets: { travel: 3500 } },
  });
  assertLedger(reopened, 125);
});

test('custom-password budget backup restores a populated configuration to a clean ledger', async () => {
  const source = { ...ledger(125), monthlyBudgets: originalBudgets(), groupExpenseRepoSnapshot };
  const encrypted = await encryptBackupData(source, { customPassword: 'test-only-budget-password' });
  assert.equal(await read(), null);
  const restored = await restoreBudgetBackup(encrypted, 'test-only-budget-password');
  assert.deepEqual(restored?.monthlyBudgets, source.monthlyBudgets);
  assert.deepEqual((await persisted())?.monthlyBudgets, source.monthlyBudgets);
  assertLedger(restored, 125);
});

test('an app-managed backup with an explicit empty budget map clears the active configuration', async () => {
  await repair({ ...ledger(80), monthlyBudgets: originalBudgets() });
  const encrypted = await encryptBackupData({ ...ledger(125), monthlyBudgets: {}, groupExpenseRepoSnapshot });
  const restored = await restoreBudgetBackup(encrypted);
  assert.deepEqual(restored?.monthlyBudgets, {});
  assert.deepEqual((await persisted())?.monthlyBudgets, {});
  assertLedger(restored, 125);
});

test('a legacy backup without a budget field preserves active budgets or starts empty on a clean installation', async () => {
  const encrypted = await encryptBackupData({ ...ledger(125), groupExpenseRepoSnapshot });
  const decoded = await decryptBackupData(encrypted);
  assert.equal(Object.hasOwn(decoded.data, 'monthlyBudgets'), false);
  assert.deepEqual((await restoreBudgetBackup(encrypted))?.monthlyBudgets, {});
  await repair({ ...ledger(80), monthlyBudgets: originalBudgets() });
  const restored = await restoreBudgetBackup(encrypted);
  assert.deepEqual(restored?.monthlyBudgets, originalBudgets());
  assertLedger(restored, 125);
});

test('Reset to Zero saves explicit empty budgets and preserves personal registration after restart', async () => {
  const existing = { ...ledger(125), monthlyBudgets: originalBudgets() };
  await repair(existing);
  mirror.set(legacyBudgetKey, JSON.stringify(existing.monthlyBudgets));
  const profile = { name: 'Test user', uid: 'test', email: 'test@example.com', mobile: '9876543210', avatarUrl: '', tagline: '' };
  const reset = createResetToZeroSnapshot({
    settings: { userProfile: profile, lastAutoLocalBackupTimestamp: 100, autoBackupSchedule: 'off' } as Parameters<typeof createResetToZeroSnapshot>[0]['settings'],
  });
  const writer = new DebouncedStorageWriter(key, 1000);
  writer.adoptPersistedGeneration(await read());
  writer.scheduleSave(reset);
  assert.equal(await writer.flushDurable(), true);
  const reopened = await loadPersistedState<typeof reset | null>(key, null);
  assert.deepEqual(reopened?.monthlyBudgets, {});
  assert.deepEqual(reopened?.settings.userProfile, profile);
  assert.equal(reopened?.settings.lastAutoLocalBackupTimestamp, 100);
  assert.equal(reopened?.settings.autoBackupSchedule, 'off');
  assert.deepEqual(reopened?.transactions, []);
  assert.deepEqual((await migrateBudgetOnOpen()).snapshot.monthlyBudgets, {});
});

test('an interrupted older reset checkpoint clears budgets before persistence and blocks legacy resurrection', async () => {
  await repair({ ...ledger(125), monthlyBudgets: originalBudgets() });
  mirror.set(legacyBudgetKey, JSON.stringify(originalBudgets()));
  const { monthlyBudgets: _absentInOlderCheckpoint, ...oldReset } = createResetToZeroSnapshot({});
  const resetKey = 'test-budget-reset-checkpoint';
  assert.equal(await idbSet(resetKey, { status: 'prepared', personalData: oldReset }), true);
  const checkpoint = await idbGet<{ status: string; personalData: typeof oldReset }>(resetKey, { fresh: true });
  assert.equal(checkpoint?.status, 'prepared');
  assert.deepEqual(startupMonthlyBudgets(oldReset, readLegacyBudgetSource()), {});
  const writer = new DebouncedStorageWriter(key, 1000);
  writer.adoptPersistedGeneration(await read());
  writer.scheduleSave(clearResetMonthlyBudgets(checkpoint!.personalData));
  assert.equal(await writer.flushDurable(), true);
  assert.equal(await idbDelete(resetKey), true);
  assert.deepEqual((await read())?.monthlyBudgets, {});
  assert.deepEqual((await migrateBudgetOnOpen()).snapshot.monthlyBudgets, {});
  assert.equal(mirror.has(legacyBudgetKey), false);
});

test('local vault and automatic Drive backup payloads contain budgets and remain independent of Reset to Zero', async t => {
  const uploads: string[] = [];
  t.mock.module('../services/googleDriveService.ts', { namedExports: {
    getGoogleAccessToken: () => 'test-drive-token',
    getOrRefreshDriveToken: async () => 'test-drive-token',
    uploadEncryptedBackupToDrive: async (_name: string, content: string) => {
      uploads.push(content);
      return { id: 'test-backup-id' };
    },
  } });
  t.mock.module('../services/fileService.ts', { namedExports: { fileService: {} } });
  const { checkAndExecuteAutoBackup, createLocalEncryptedSnapshot, listLocalSnapshots } = await import('../services/autoBackupEngine');
  const source = { ...ledger(125), monthlyBudgets: originalBudgets(), groupExpenseRepoSnapshot };
  await repair(source);
  const vault = await createLocalEncryptedSnapshot(source, 'F07 test');
  const exported = await encryptBackupData(source, { customPassword: 'independent-test-password' });
  const automatic = await checkAndExecuteAutoBackup(source, { autoBackupTarget: 'both' });
  assert.equal(automatic.driveSucceeded, true);
  assert.equal(automatic.localSucceeded, true);
  assert.equal(uploads.length, 1);
  for (const content of [vault.encryptedContent, uploads[0]]) {
    assert.deepEqual((await decryptBackupData(content)).data.monthlyBudgets, source.monthlyBudgets);
  }
  const vaultBefore = await listLocalSnapshots();
  assert.equal(vaultBefore.length, 2);
  const reset = createResetToZeroSnapshot({
    settings: {
      autoBackupSchedule: 'daily', autoBackupTarget: 'both', lastAutoLocalBackupTimestamp: automatic.timestamp,
      lastAutoDriveBackupTimestamp: automatic.timestamp,
    } as Parameters<typeof createResetToZeroSnapshot>[0]['settings'],
  });
  const writer = new DebouncedStorageWriter(key, 1000);
  writer.adoptPersistedGeneration(await read());
  writer.scheduleSave(reset);
  assert.equal(await writer.flushDurable(), true);
  assert.deepEqual((await read())?.monthlyBudgets, {});
  assert.equal((await checkAndExecuteAutoBackup(reset, reset.settings)).executed, false);
  assert.deepEqual(await listLocalSnapshots(), vaultBefore);
  assert.equal(uploads.length, 1);
  assert.deepEqual((await decryptBackupData(exported, { password: 'independent-test-password' })).data.monthlyBudgets, source.monthlyBudgets);
  assert.deepEqual((await restoreBudgetBackup(vault.encryptedContent))?.monthlyBudgets, source.monthlyBudgets);
});

test('budget overview still derives total and category spending from the unchanged transaction ledger', async t => {
  t.mock.module('../services/offlineNotificationEngine.ts', {
    namedExports: {
      dispatchLocalNotification: async () => {},
      getStoredNotificationSettings: () => ({}),
    },
  });
  const { computeMonthlyBudgetOverview, copyBudgetFromPreviousMonth } = await import('../services/budgetEngine');
  const budgets = originalBudgets();
  const transactions = [
    { id: 'one', amount: 4000, type: 'expense' as const, categoryId: 'groceries', date: '2026-10-06' },
    { id: 'two', amount: 100, type: 'expense' as const, categoryId: 'travel', date: '2026-10-07' },
    { id: 'three', amount: 3000, type: 'income' as const, categoryId: 'groceries', date: '2026-10-09' },
    { id: 'four', amount: 500, type: 'expense' as const, categoryId: 'groceries', date: '2026-11-06' },
  ].map(tx => ({ ...tx, fromAccountId: 'bank', fromAccountName: 'Bank', note: '', tags: [], createdAt: tx.date }));
  const copy = copyBudgetFromPreviousMonth(budgets, november);
  const overview = computeMonthlyBudgetOverview(getBudgetForMonth(budgets, october), transactions, []);
  assert.equal(overview.totalSpent, 4100);
  assert.equal(overview.totalLeft, 7900);
  assert.equal(overview.overallHealth, 'green');
  assert.equal(overview.categoryProgress.length, 1);
  assert.equal(overview.categoryProgress[0].spent, 4000);
  assert.equal(overview.categoryProgress[0].health, 'orange');
  assert.deepEqual(copy?.selectedCategoryIds, ['groceries']);
  assert.deepEqual(copy?.categoryBudgets, budgets[october].categoryBudgets);
  assert.equal(Object.hasOwn(budgets[october], 'totalSpent'), false);
});
