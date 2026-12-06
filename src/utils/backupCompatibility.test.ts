import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyBackupCompatibility,
  COORDINATED_BACKUP_FORMAT,
  PERSONAL_BACKUP_FORMAT,
  isValidGroupExpenseBackupSnapshot,
} from './backupCompatibility';
import { decryptBackupData, encryptBackupData } from './cryptoBackup';

const personal = (extra: Record<string, unknown> = {}) => ({
  accounts: [{ id: 'bank' }],
  transactions: [{ id: 'tx-1', amount: 100, type: 'income' }],
  ...extra,
});

const groupSnapshot = () => ({
  version: 1,
  exportedAt: 1_735_000_000_000,
  groups: [],
  members: [],
  expenses: [],
  payers: [],
  splits: [],
  settlements: [],
  activity: [],
  links: [],
});

test('backup compatibility keeps valid coordinated and unmarked modern snapshots coordinated', () => {
  const modern = classifyBackupCompatibility(personal({
    backupFormat: COORDINATED_BACKUP_FORMAT,
    groupExpenseRepoSnapshot: groupSnapshot(),
  }));
  assert.equal(modern.kind, 'modern-coordinated');
  assert.equal(classifyBackupCompatibility(personal({ groupExpenseRepoSnapshot: groupSnapshot() })).kind, 'modern-coordinated');
  assert.equal(isValidGroupExpenseBackupSnapshot(groupSnapshot()), true);
});

test('backup compatibility recognizes explicit and historical personal-only files', () => {
  assert.equal(classifyBackupCompatibility(personal()).kind, 'legacy-personal');
  assert.equal(classifyBackupCompatibility(personal({ backupFormat: PERSONAL_BACKUP_FORMAT })).kind, 'legacy-personal');
});

test('backup compatibility rejects incomplete, malformed, unsupported, and contradictory formats', () => {
  assert.equal(classifyBackupCompatibility(personal({ backupFormat: COORDINATED_BACKUP_FORMAT })).kind, 'incomplete-modern');
  assert.equal(classifyBackupCompatibility(personal({
    backupFormat: COORDINATED_BACKUP_FORMAT,
    groupExpenseRepoSnapshot: { ...groupSnapshot(), groups: 'bad' },
  })).kind, 'corrupted');
  assert.equal(classifyBackupCompatibility(personal({ backupFormat: 'finsync-future-v9' })).kind, 'unsupported');
  assert.equal(classifyBackupCompatibility(personal({
    backupFormat: PERSONAL_BACKUP_FORMAT,
    groupExpenseRepoSnapshot: groupSnapshot(),
  })).kind, 'unsupported');
  assert.equal(classifyBackupCompatibility({ accounts: [], transactions: [{ amount: 4 }] }).kind, 'corrupted');
});

test('encrypted personal-only payloads round-trip without inventing a Group Expenses snapshot', async () => {
  const encrypted = await encryptBackupData(personal({ schemaVersion: 4 }), { customPassword: 'legacy-fixture-pass' });
  const decrypted = await decryptBackupData(encrypted, { password: 'legacy-fixture-pass' });
  assert.equal(decrypted.success, true);
  assert.equal(Object.prototype.hasOwnProperty.call(decrypted.data, 'groupExpenseRepoSnapshot'), false);
  assert.equal(classifyBackupCompatibility(decrypted.data).kind, 'legacy-personal');
});

test('encrypted coordinated metadata without a snapshot is not downgraded to legacy mode', async () => {
  const encrypted = await encryptBackupData(personal({ backupFormat: COORDINATED_BACKUP_FORMAT }), { customPassword: 'incomplete-fixture-pass' });
  const decrypted = await decryptBackupData(encrypted, { password: 'incomplete-fixture-pass' });
  assert.equal(decrypted.success, true);
  assert.equal(classifyBackupCompatibility(decrypted.data).kind, 'incomplete-modern');
});

test('wrong passwords stay in the decryptor password path and never reach restore classification', async () => {
  const encrypted = await encryptBackupData(personal(), { customPassword: 'correct-fixture-pass' });
  const decrypted = await decryptBackupData(encrypted, { password: 'wrong-fixture-pass' });
  assert.equal(decrypted.success, false);
  assert.equal(decrypted.requiresPassword, true);
});
