import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import type { User } from 'firebase/auth';
import type { DriveBackupFile } from './googleDriveService';

function demoUser(uid: string): User {
  return {
    uid, email: uid + '@example.test', emailVerified: true,
    getIdTokenResult: async () => ({
      signInProvider: 'google.com', claims: { email_verified: true, email: uid + '@example.test' },
    }),
  } as unknown as User;
}
const fakeAuth = { currentUser: null as User | null };
const firebaseConfig = await import('./firebase/firebaseConfig');
mock.module('./firebase/firebaseConfig', {
  namedExports: { ...firebaseConfig, getFirebaseAuth: () => fakeAuth },
});
const {
  MAX_AUTO_DRIVE_BACKUPS,
  selectBackupsToDelete,
  uploadEncryptedBackupToDrive,
} = await import('./googleDriveService');
const { bindDriveAccessToken, clearDriveAccessToken, getDriveAuthorizationGeneration } = await import('./googleAuthService');
const {
  checkAndExecuteAutoBackup,
  listLocalSnapshots,
  MANUAL_BACKUP_SUBFOLDER,
} = await import('./autoBackupEngine');

function useDriveToken(token: string) {
  fakeAuth.currentUser = demoUser('owner');
  bindDriveAccessToken(fakeAuth.currentUser, token, getDriveAuthorizationGeneration());
}

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  fakeAuth.currentUser = null;
  clearDriveAccessToken();
});

describe('Google Drive automatic backup 10-file retention', () => {
  it('retains up to 10 backups without deleting any', () => {
    const files: DriveBackupFile[] = Array.from({ length: 10 }, (_, idx) => ({
      id: `drive_${idx + 1}`,
      name: `FinSync_Auto_2026-11-${String(idx + 1).padStart(2, '0')}T10-00-00.finsync.enc`,
      createdTime: new Date(2026, 10, idx + 1, 10, 0, 0).toISOString(),
    }));

    const toDelete = selectBackupsToDelete(files, MAX_AUTO_DRIVE_BACKUPS);
    assert.equal(toDelete.length, 0);
  });

  it('deletes the 1st (oldest) backup when the 11th automatic backup is uploaded', () => {
    const existing10: DriveBackupFile[] = Array.from({ length: 10 }, (_, idx) => ({
      id: `drive_${idx + 1}`,
      name: `FinSync_Auto_2026-11-${String(idx + 1).padStart(2, '0')}T10-00-00.finsync.enc`,
      createdTime: new Date(2026, 10, idx + 1, 10, 0, 0).toISOString(),
    }));

    const eleventh: DriveBackupFile = {
      id: 'drive_11',
      name: 'FinSync_Auto_2026-11-11T10-00-00.finsync.enc',
      createdTime: new Date(2026, 10, 11, 10, 0, 0).toISOString(),
    };

    // Case 1: Drive search already includes the 11th file
    const toDeleteWithNew = selectBackupsToDelete([...existing10, eleventh], MAX_AUTO_DRIVE_BACKUPS, eleventh);
    assert.deepEqual(
      toDeleteWithNew.map((f) => f.id),
      ['drive_1']
    );

    // Case 2: Drive search lags behind and only lists the prior 10 files
    const toDeleteWithLag = selectBackupsToDelete(existing10, MAX_AUTO_DRIVE_BACKUPS, eleventh);
    assert.deepEqual(
      toDeleteWithLag.map((f) => f.id),
      ['drive_1']
    );
  });

  it('uploadEncryptedBackupToDrive awaits pruning and deletes the oldest automatic backup on 11th upload', async () => {
    useDriveToken('test-access-token');
    const existing10: DriveBackupFile[] = Array.from({ length: 10 }, (_, idx) => ({
      id: `auto_${idx + 1}`,
      name: `FinSync_Auto_2026-11-${String(idx + 1).padStart(2, '0')}T08-00-00.finsync.enc`,
      createdTime: new Date(2026, 10, idx + 1, 8, 0, 0).toISOString(),
    }));

    const deletedIds: string[] = [];
    const events: string[] = [];
    const eleventh: DriveBackupFile = {
      id: 'auto_11',
      name: 'FinSync_Auto_2026-11-11T08-00-00.finsync.enc',
      createdTime: new Date(2026, 10, 11, 8, 0, 0).toISOString(),
      modifiedTime: new Date(2026, 10, 11, 9, 30, 0).toISOString(),
    };

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';

      if (url.includes('/upload/drive/v3/files') && method === 'POST') {
        events.push('upload');
        return new Response(JSON.stringify(eleventh), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/drive/v3/files?') && method === 'GET') {
        assert.deepEqual(events, ['upload', 'callback']);
        events.push('prune');
        // Verify automatic query filters to FinSync_Auto_
        assert.match(decodeURIComponent(url), /FinSync_Auto_/);
        return new Response(JSON.stringify({ files: [...existing10, eleventh].reverse() }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/drive/v3/files/') && method === 'DELETE') {
        const id = url.split('/').pop()!;
        deletedIds.push(id);
        return new Response(null, { status: 204 });
      }

      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const uploaded = await uploadEncryptedBackupToDrive(
      eleventh.name,
      'encrypted-payload',
      'test-access-token',
      { isAutoBackup: true, onConfirmedUpload: () => events.push('callback') }
    );

    assert.equal(uploaded.id, 'auto_11');
    assert.equal(uploaded.modifiedTime, eleventh.modifiedTime);
    assert.deepEqual(deletedIds, ['auto_1']);
    assert.deepEqual(events, ['upload', 'callback', 'prune']);
  });

  it('rejects incomplete Drive metadata without invoking the success boundary', async () => {
    useDriveToken('metadata-token');
    let callbacks = 0;
    globalThis.fetch = (async () => new Response(JSON.stringify({ name: 'missing-id' }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
    await assert.rejects(
      uploadEncryptedBackupToDrive('backup.finsync.enc', 'encrypted-payload', 'metadata-token', {
        onConfirmedUpload: () => { callbacks++; },
      }),
      /incomplete backup file metadata/,
    );
    assert.equal(callbacks, 0);
  });

  it('rejects a previous account token without making a Drive request', async () => {
    useDriveToken('previous-account-token');
    const previous = fakeAuth.currentUser!;
    const generation = getDriveAuthorizationGeneration();
    fakeAuth.currentUser = demoUser('second');
    assert.equal(bindDriveAccessToken(previous, 'late-token', generation), '');
    let requests = 0;
    globalThis.fetch = async () => { requests++; return new Response(null); };
    await assert.rejects(uploadEncryptedBackupToDrive('backup', 'encrypted-data', 'previous-account-token'), /Authorize Drive/);
    assert.equal(requests, 0);
  });
});

describe('Automatic local & Drive backup scheduling', () => {
  it('executes local backup by default when schedule is omitted, then runs Drive backup once token is ready', async () => {
    const sampleState = {
      accounts: [{ id: 'acc_1', name: 'Primary', type: 'bank', initialBalance: 1000, balance: 1000 }],
      transactions: [],
      categories: [],
      holdings: [],
      debts: [],
    };

    // Step 1: No Drive token yet -> local snapshot still runs
    const localOnlyResult = await checkAndExecuteAutoBackup(sampleState, {});
    assert.equal(localOnlyResult.executed, true);
    assert.equal(localOnlyResult.localSucceeded, true);
    assert.equal(localOnlyResult.driveSucceeded, false);

    const snapshots = await listLocalSnapshots();
    assert.ok(snapshots.length >= 1);

    // Step 2: Token becomes available -> Drive backup runs immediately even though local just succeeded
    useDriveToken('drive-token-ready');
    const uploadedNames: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';

      if (url.includes('/upload/drive/v3/files') && method === 'POST') {
        const file: DriveBackupFile = {
          id: 'auto_new_1',
          name: 'FinSync_Auto_2026-11-24T04-00-00.finsync.enc',
          createdTime: new Date().toISOString(),
        };
        uploadedNames.push(file.name);
        return new Response(JSON.stringify(file), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/drive/v3/files?') && method === 'GET') {
        return new Response(JSON.stringify({ files: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(null, { status: 204 });
    }) as typeof fetch;

    const driveResult = await checkAndExecuteAutoBackup(sampleState, {
      autoBackupSchedule: 'daily',
      autoBackupTarget: 'both',
      lastAutoLocalBackupTimestamp: localOnlyResult.timestamp,
      lastAutoDriveBackupTimestamp: 0,
    }, {
      onDriveBackupSuccess: (file) => uploadedNames.push(file.id),
    });

    assert.equal(driveResult.executed, true);
    assert.equal(driveResult.localSucceeded, false);
    assert.equal(driveResult.driveSucceeded, true);
    assert.equal(uploadedNames.length, 2);
    assert.equal(uploadedNames[1], 'auto_new_1');
    assert.equal(MANUAL_BACKUP_SUBFOLDER, 'FinSync Backups');
  });
});
