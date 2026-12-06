/**
 * Automatic Backup Vault & Scheduler
 * Manages local IndexedDB encrypted snapshots and automated Google Drive sync.
 * Supports Daily and Weekly schedules.
 */

import { encryptBackupData, BackupUserInfo } from '../utils/cryptoBackup';
import {
  getGoogleAccessToken,
  getOrRefreshDriveToken,
  uploadEncryptedBackupToDrive,
  type DriveBackupFile,
} from './googleDriveService';
import { fileService } from './fileService';
import { isAndroidAppResetRequested } from './androidAppResetState';

export interface LocalAutoSnapshot {
  id: string;
  timestamp: number;
  dateFormatted: string;
  fileName: string;
  encryptedContent: string;
  sizeBytes: number;
  target: 'local' | 'google_drive' | 'both';
  googleDriveFileId?: string;
  note?: string;
}

export interface AutoBackupResult {
  executed: boolean;
  localSucceeded: boolean;
  driveSucceeded: boolean;
  timestamp: number;
  message?: string;
}

export const MANUAL_BACKUP_SUBFOLDER = 'FinSync Backups';

const DB_NAME = 'FinSync_AutoBackups';
const DB_VERSION = 1;
const STORE_NAME = 'snapshots';
const MAX_LOCAL_SNAPSHOTS = 14; // Keep 2 weeks of daily snapshots

function openSnapshotDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e: any) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('timestamp', 'timestamp', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Save an encrypted snapshot to the local IndexedDB vault and prune older ones.
 */
export async function saveLocalSnapshot(snapshot: LocalAutoSnapshot): Promise<void> {
  const db = await openSnapshotDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(snapshot);

    tx.oncomplete = async () => {
      // Prune snapshots beyond MAX_LOCAL_SNAPSHOTS
      try {
        await pruneOldSnapshots(MAX_LOCAL_SNAPSHOTS);
      } catch (e) {
        console.warn('Snapshot pruning error:', e);
      }
      resolve();
    };
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Retrieve all local encrypted snapshots from the vault ordered newest first.
 */
export async function listLocalSnapshots(): Promise<LocalAutoSnapshot[]> {
  const db = await openSnapshotDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const index = store.index('timestamp');
    const req = index.openCursor(null, 'prev');
    const list: LocalAutoSnapshot[] = [];

    req.onsuccess = (e: any) => {
      const cursor = e.target.result;
      if (cursor) {
        list.push(cursor.value);
        cursor.continue();
      } else {
        resolve(list);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Delete a local snapshot by ID.
 */
export async function deleteLocalSnapshot(id: string): Promise<void> {
  const db = await openSnapshotDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Prune snapshots to keep only the newest N items.
 */
async function pruneOldSnapshots(keepCount: number): Promise<void> {
  const all = await listLocalSnapshots();
  if (all.length > keepCount) {
    const toDelete = all.slice(keepCount);
    const db = await openSnapshotDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    toDelete.forEach((snap) => store.delete(snap.id));
  }
}

/**
 * Download or share a local snapshot as a .finsync.enc file to user device in dedicated folder outside app storage.
 */
export async function downloadSnapshotFile(snapshotOrId: LocalAutoSnapshot | string): Promise<void> {
  let snapshot: LocalAutoSnapshot | undefined;
  if (typeof snapshotOrId === 'string') {
    const all = await listLocalSnapshots();
    snapshot = all.find((s) => s.id === snapshotOrId);
  } else {
    snapshot = snapshotOrId;
  }

  if (!snapshot) {
    throw new Error('Snapshot file not found in local vault.');
  }

  const result = await fileService.exportAndShare({
    filename: snapshot.fileName,
    content: snapshot.encryptedContent,
    mimeType: 'application/octet-stream',
    title: 'FinSync Auto-Backup',
    dialogTitle: 'Share / Save Backup',
    subfolder: MANUAL_BACKUP_SUBFOLDER,
  });
  if (!result.success) throw new Error('The backup file could not be saved.');
}

/**
 * Create an on-demand encrypted snapshot and store it directly in the local IndexedDB vault.
 */
export async function createLocalEncryptedSnapshot(
  currentAppState: any,
  label?: string,
  user?: BackupUserInfo | null
): Promise<LocalAutoSnapshot> {
  const now = Date.now();
  const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeLabel = label ? `_${label.replace(/[^a-zA-Z0-9_-]/g, '')}` : '';
  const fileName = `FinSync_Snapshot${safeLabel}_${dateStr}.finsync.enc`;

  const encryptedContent = await encryptBackupData(currentAppState, { user: user || null });
  const snapshot: LocalAutoSnapshot = {
    id: `snap_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    timestamp: now,
    dateFormatted: new Date().toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
    fileName,
    encryptedContent,
    sizeBytes: new Blob([encryptedContent]).size,
    target: 'local',
    note: label || 'Manual Snapshot',
  };

  await saveLocalSnapshot(snapshot);
  return snapshot;
}

/**
 * Runs scheduled automatic backup if configured and threshold has passed.
 * Tracks local and Google Drive intervals independently so an offline local backup
 * never blocks a scheduled Google Drive upload once connectivity/auth is ready.
 */
export async function checkAndExecuteAutoBackup(
  currentAppState: any,
  settings: {
    autoBackupSchedule?: 'off' | 'daily' | 'weekly';
    autoBackupTarget?: 'local' | 'google_drive' | 'both';
    lastAutoBackupTimestamp?: number;
    lastAutoLocalBackupTimestamp?: number;
    lastAutoDriveBackupTimestamp?: number;
  },
  onBackupSuccess?: ((msg: string, isDrive: boolean, result?: AutoBackupResult) => void) | {
    user?: BackupUserInfo | null;
    onBackupResult?: (result: AutoBackupResult) => void;
    /** Invoked immediately after a confirmed Drive upload, before local work. */
    onDriveBackupSuccess?: (file: DriveBackupFile) => void;
  }
): Promise<AutoBackupResult> {
  const now = Date.now();
  const emptyResult: AutoBackupResult = {
    executed: false,
    localSucceeded: false,
    driveSucceeded: false,
    timestamp: now,
  };

  const schedule = settings.autoBackupSchedule || 'daily';
  if (schedule === 'off') return emptyResult;

  const target = settings.autoBackupTarget || 'both';
  const oneDayMs = 24 * 60 * 60 * 1000;
  const intervalMs = schedule === 'weekly' ? 7 * oneDayMs : oneDayMs;

  const lastLocalTime =
    settings.lastAutoLocalBackupTimestamp ?? settings.lastAutoBackupTimestamp ?? 0;
  const lastDriveTime = settings.lastAutoDriveBackupTimestamp ?? 0;

  const wantsLocal = target === 'local' || target === 'both';
  const wantsDrive = target === 'google_drive' || target === 'both';

  const needsLocal = wantsLocal && now - lastLocalTime >= intervalMs;
  const needsDrive = wantsDrive && now - lastDriveTime >= intervalMs;

  if (!needsLocal && !needsDrive) {
    return emptyResult;
  }

  const opts = typeof onBackupSuccess === 'object' && onBackupSuccess !== null ? onBackupSuccess : {};
  const legacyCallback = typeof onBackupSuccess === 'function' ? onBackupSuccess : undefined;

  try {
    const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const fileName = `FinSync_Auto_${dateStr}.finsync.enc`;

    // Resolve Drive token before heavy encryption if Drive backup isn't ready and local isn't needed
    let token: string | null = null;
    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (needsDrive && isOnline) {
      token = getGoogleAccessToken();
      if (!token) {
        try {
          token = await getOrRefreshDriveToken();
        } catch {}
      }
    }

    // If only Drive was due and no token/network is available yet, exit cleanly without blocking
    if (!needsLocal && (!needsDrive || !token || !isOnline)) {
      return emptyResult;
    }

    // 1. Encrypt using device + user account wrapping (never read or persist plaintext backup passwords)
    const encryptedContent = await encryptBackupData(currentAppState, {
      user: opts.user || null,
    });
    if (isAndroidAppResetRequested()) return emptyResult;

    // 2. Upload to Google Drive if requested & authorized (enforces max 10 automatic Drive backups)
    let driveFileId: string | undefined;
    let driveSucceeded = false;

    if (needsDrive && token && isOnline) {
      try {
        const driveRes = await uploadEncryptedBackupToDrive(fileName, encryptedContent, token, {
          isAutoBackup: true,
          onConfirmedUpload: opts.onDriveBackupSuccess,
        });
        driveFileId = driveRes.id;
        driveSucceeded = true;
      } catch (driveErr) {
        console.warn('Auto backup to Google Drive failed:', driveErr);
      }
    }

    // 3. Save to local IndexedDB vault if local/both is due (or Drive-only fallback when local interval elapsed)
    let localSucceeded = false;
    const shouldSaveLocal = needsLocal || (!driveSucceeded && now - lastLocalTime >= intervalMs);
    if (shouldSaveLocal && !isAndroidAppResetRequested()) {
      const snapshot: LocalAutoSnapshot = {
        id: `snap_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        timestamp: now,
        dateFormatted: new Date().toLocaleString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }),
        fileName,
        encryptedContent,
        sizeBytes: new Blob([encryptedContent]).size,
        target,
        googleDriveFileId: driveFileId,
        note: 'Automatic Snapshot',
      };

      try {
        await saveLocalSnapshot(snapshot);
        localSucceeded = true;
      } catch (localErr) {
        // A confirmed Drive upload remains a successful cloud backup even if
        // the optional local vault write fails afterwards.
        console.warn('Automatic local backup failed after cloud upload:', localErr);
      }
    }

    const executed = localSucceeded || driveSucceeded;
    let message: string | undefined;
    if (executed) {
      const destText =
        localSucceeded && driveSucceeded
          ? 'Local Vault & Google Drive'
          : driveSucceeded
          ? 'Google Drive'
          : 'Local Vault';
      message = `Automatic encrypted backup saved to ${destText}`;
    }

    const result: AutoBackupResult = {
      executed,
      localSucceeded,
      driveSucceeded,
      timestamp: now,
      message,
    };

    if (executed && message) {
      if (legacyCallback) {
        legacyCallback(message, driveSucceeded, result);
      }
      if (opts.onBackupResult) {
        opts.onBackupResult(result);
      }
    }

    return result;
  } catch (err) {
    console.error('Error during scheduled auto-backup:', err);
    return emptyResult;
  }
}
