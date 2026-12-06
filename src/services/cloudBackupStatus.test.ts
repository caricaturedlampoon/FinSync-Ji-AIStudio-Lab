import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  beginCloudBackupListRequest,
  getCloudBackupStatus,
  formatAvailableCloudBackup,
  getLastSuccessfulCloudBackupTimestamp,
  markCloudBackupListFailed,
  reconcileAvailableCloudBackups,
  recordDeletedCloudBackup,
  recordSuccessfulCloudBackup,
} from './cloudBackupStatus';
import type { DriveBackupFile } from './googleDriveService';

function withStorage<T>(run: () => T): T {
  const values = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
  try { return run(); } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
}

test('cloud backup status is UID-scoped and keeps the newest confirmed completion', () => withStorage(() => {
  assert.equal(getLastSuccessfulCloudBackupTimestamp('uid-a'), null);
  recordSuccessfulCloudBackup('uid-a', 2000);
  recordSuccessfulCloudBackup('uid-b', 5000);
  recordSuccessfulCloudBackup('uid-a', 1000);
  assert.equal(getLastSuccessfulCloudBackupTimestamp('uid-a'), 2000);
  assert.equal(getLastSuccessfulCloudBackupTimestamp('uid-b'), 5000);
}));

test('invalid or missing backup status does not create a timestamp', () => withStorage(() => {
  assert.equal(recordSuccessfulCloudBackup('', 2000), null);
  assert.equal(recordSuccessfulCloudBackup('uid-a', 'not-a-date'), null);
  assert.equal(getLastSuccessfulCloudBackupTimestamp('uid-a'), null);
}));

function backup(id: string, createdTime: string, modifiedTime?: string): DriveBackupFile {
  return {
    id,
    name: `${id}.finsync.enc`,
    createdTime,
    modifiedTime,
  };
}

test('Profile formats stored Drive instants in India local time across midnight', () => withStorage(() => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'Asia/Kolkata';
  try {
    const uid = 'timestamp-format';
    const first = backup('first', '2026-12-02T18:05:59.123Z');
    const second = backup('second', '2026-12-02T18:15:01.456Z', '2026-12-02T18:34:15.987Z');
    recordSuccessfulCloudBackup(uid, first);
    recordSuccessfulCloudBackup(uid, second);
    const persisted = getCloudBackupStatus(uid);
    assert.equal(persisted.latestAvailableTimestamp, Date.parse(second.modifiedTime!));
    assert.equal(formatAvailableCloudBackup(persisted), '03/12/2026 00:04');
    assert.equal(formatAvailableCloudBackup(recordDeletedCloudBackup(uid, 'second')), '02/12/2026 23:35');
    recordSuccessfulCloudBackup(uid, backup('third', '2026-12-02T18:12:00Z'));
    assert.equal(formatAvailableCloudBackup(getCloudBackupStatus(uid)), '02/12/2026 23:42');
  } finally {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  }
}));

test('day-only and malformed Drive dates preserve file availability without inventing a time', () => withStorage(() => {
  const uid = 'incomplete-metadata';
  const dated = backup('dated', '2026-12-03');
  const undated = { ...backup('undated', '2026-12-04T09:15:00Z', 'invalid'), createdTimeIsFallback: true };
  reconcileAvailableCloudBackups(uid, [dated, undated]);
  assert.equal(formatAvailableCloudBackup(getCloudBackupStatus(uid)), '03/12/2026 · Time unavailable');
  const fallback = recordDeletedCloudBackup(uid, 'dated');
  assert.equal(fallback.listState, 'success-nonempty');
  assert.equal(formatAvailableCloudBackup(fallback), 'Backup available · Date and time unavailable');
  assert.equal(formatAvailableCloudBackup(getCloudBackupStatus('other-metadata-account')), 'No cloud backup available');
}));

test('latest available status uses overwrite time, then selects the next backup after deletion', () => withStorage(() => {
  const uid = 'available-overwrite';
  const old = backup('old', '2026-12-01T10:00:00.000Z');
  const latest = backup('latest', '2026-12-02T10:00:00.000Z');
  reconcileAvailableCloudBackups(uid, [old, latest], beginCloudBackupListRequest(uid));
  assert.equal(getLastSuccessfulCloudBackupTimestamp(uid), Date.parse(latest.createdTime));

  // Drive keeps createdTime when a file is overwritten; modifiedTime is the
  // timestamp the Profile must show for the new available content.
  recordSuccessfulCloudBackup(uid, backup('latest', latest.createdTime, '2026-12-03T10:00:00.000Z'));
  assert.equal(getLastSuccessfulCloudBackupTimestamp(uid), Date.parse('2026-12-03T10:00:00.000Z'));

  recordDeletedCloudBackup(uid, 'latest');
  assert.equal(getLastSuccessfulCloudBackupTimestamp(uid), Date.parse(old.createdTime));
  assert.equal(getCloudBackupStatus(uid).latestAvailableFileId, 'old');
}));

test('successful empty list clears availability, while a failed list preserves it', () => withStorage(() => {
  const uid = 'empty-and-failed';
  const file = backup('only', '2026-12-03T12:00:00.000Z');
  reconcileAvailableCloudBackups(uid, [file], beginCloudBackupListRequest(uid));
  reconcileAvailableCloudBackups(uid, [], beginCloudBackupListRequest(uid));
  assert.equal(getCloudBackupStatus(uid).listState, 'success-empty');
  assert.equal(getLastSuccessfulCloudBackupTimestamp(uid), null);

  recordSuccessfulCloudBackup(uid, file);
  markCloudBackupListFailed(uid);
  assert.equal(getCloudBackupStatus(uid).listState, 'failed');
  assert.equal(getLastSuccessfulCloudBackupTimestamp(uid), Date.parse(file.createdTime));
}));

test('a successful list reconciles external deletion and can reach the neutral state', () => withStorage(() => {
  const uid = 'external-delete';
  const first = backup('first', '2026-12-01T10:00:00.000Z');
  const second = backup('second', '2026-12-02T10:00:00.000Z');
  reconcileAvailableCloudBackups(uid, [first, second], beginCloudBackupListRequest(uid));
  reconcileAvailableCloudBackups(uid, [first], beginCloudBackupListRequest(uid));
  assert.equal(getLastSuccessfulCloudBackupTimestamp(uid), Date.parse(first.createdTime));
  reconcileAvailableCloudBackups(uid, [], beginCloudBackupListRequest(uid));
  assert.equal(getLastSuccessfulCloudBackupTimestamp(uid), null);
  assert.equal(getCloudBackupStatus(uid).listState, 'success-empty');
}));

test('out-of-order or pre-mutation list responses cannot resurrect stale status or cross accounts', () => withStorage(() => {
  const uid = 'ordered';
  const old = backup('old', '2026-12-01T10:00:00.000Z');
  const newer = backup('newer', '2026-12-03T10:00:00.000Z');
  const first = beginCloudBackupListRequest(uid);
  const second = beginCloudBackupListRequest(uid);
  reconcileAvailableCloudBackups(uid, [newer], second);
  reconcileAvailableCloudBackups(uid, [old], first);
  assert.equal(getLastSuccessfulCloudBackupTimestamp(uid), Date.parse(newer.createdTime));

  const beforeUpload = beginCloudBackupListRequest(uid);
  recordSuccessfulCloudBackup(uid, newer);
  reconcileAvailableCloudBackups(uid, [], beforeUpload);
  assert.equal(getLastSuccessfulCloudBackupTimestamp(uid), Date.parse(newer.createdTime));

  assert.equal(getLastSuccessfulCloudBackupTimestamp('different-account'), null);
}));
