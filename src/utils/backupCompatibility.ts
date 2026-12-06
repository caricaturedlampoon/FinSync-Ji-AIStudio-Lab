import { CURRENT_SCHEMA_VERSION } from '../services/schemaMigration';

/** Payload marker written by backups that participate in coordinated restore. */
export const COORDINATED_BACKUP_FORMAT = 'finsync-coordinated-v1' as const;

/** Explicit marker for a personal-only backup payload. */
export const PERSONAL_BACKUP_FORMAT = 'finsync-personal-v1' as const;

export type BackupCompatibility =
  | { kind: 'modern-coordinated'; snapshot: Record<string, unknown> }
  | { kind: 'legacy-personal' }
  | { kind: 'incomplete-modern'; message: string }
  | { kind: 'corrupted'; message: string }
  | { kind: 'unsupported'; message: string };

const GROUP_SNAPSHOT_ARRAYS = [
  'groups',
  'members',
  'expenses',
  'payers',
  'splits',
  'settlements',
  'activity',
  'links',
] as const;

function hasValidRows(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.every(row => Boolean(row) && typeof row === 'object');
}

export function isValidGroupExpenseBackupSnapshot(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const snapshot = value as Record<string, unknown>;
  if (snapshot.version !== 1 || !Number.isSafeInteger(snapshot.exportedAt)) return false;
  return GROUP_SNAPSHOT_ARRAYS.every(key => hasValidRows(snapshot[key]));
}

export function isValidPersonalBackupSnapshot(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const snapshot = value as Record<string, unknown>;
  const accounts = snapshot.accounts;
  const transactions = snapshot.transactions;
  if (!Array.isArray(accounts) || !Array.isArray(transactions)) return false;
  if (!accounts.every(row => row && typeof row === 'object' && typeof (row as { id?: unknown }).id === 'string')) {
    return false;
  }
  if (!transactions.every(row => row && typeof row === 'object' && typeof (row as { id?: unknown }).id === 'string')) {
    return false;
  }
  const schemaVersion = snapshot.schemaVersion;
  return schemaVersion === undefined || (
    Number.isInteger(schemaVersion) &&
    Number(schemaVersion) > 0 &&
    Number(schemaVersion) <= CURRENT_SCHEMA_VERSION
  );
}

/**
 * Decides which restore contract applies after decryption and normalization.
 * An absent marker is retained for historically supported personal-only files,
 * while a present coordinated marker is never downgraded to legacy mode.
 */
export function classifyBackupCompatibility(data: unknown): BackupCompatibility {
  if (!isValidPersonalBackupSnapshot(data)) {
    return { kind: 'corrupted', message: 'Invalid backup structure: missing or malformed personal finance data.' };
  }

  const payload = data as Record<string, unknown>;
  const format = payload.backupFormat;
  const hasSnapshotField = Object.prototype.hasOwnProperty.call(payload, 'groupExpenseRepoSnapshot');
  const groupSnapshot = payload.groupExpenseRepoSnapshot;

  if (format !== undefined && format !== COORDINATED_BACKUP_FORMAT && format !== PERSONAL_BACKUP_FORMAT) {
    return { kind: 'unsupported', message: 'This backup was created by an unsupported FinSync backup format.' };
  }

  if (format === COORDINATED_BACKUP_FORMAT) {
    if (!hasSnapshotField || groupSnapshot === undefined) {
      return {
        kind: 'incomplete-modern',
        message: 'This coordinated backup is incomplete because its Group Expenses snapshot is missing.',
      };
    }
    if (!isValidGroupExpenseBackupSnapshot(groupSnapshot)) {
      return { kind: 'corrupted', message: 'This coordinated backup contains an invalid Group Expenses snapshot.' };
    }
    return { kind: 'modern-coordinated', snapshot: groupSnapshot };
  }

  if (format === PERSONAL_BACKUP_FORMAT) {
    if (hasSnapshotField && groupSnapshot !== undefined && !isValidGroupExpenseBackupSnapshot(groupSnapshot)) {
      return { kind: 'corrupted', message: 'This personal backup contains malformed Group Expenses data.' };
    }
    if (hasSnapshotField && groupSnapshot !== undefined) {
      return { kind: 'unsupported', message: 'This backup declares personal-only format but contains coordinated data.' };
    }
    return { kind: 'legacy-personal' };
  }

  // Older files predate the marker. A valid snapshot identifies the modern
  // coordinated contract; a valid personal payload without one is legacy.
  if (hasSnapshotField) {
    if (!isValidGroupExpenseBackupSnapshot(groupSnapshot)) {
      return { kind: 'corrupted', message: 'This backup contains malformed Group Expenses data.' };
    }
    return { kind: 'modern-coordinated', snapshot: groupSnapshot };
  }
  return { kind: 'legacy-personal' };
}
