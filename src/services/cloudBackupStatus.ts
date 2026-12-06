import type { DriveBackupFile } from './googleDriveService';
import { formatDate, formatDateTimeHHMM, parseLocalCalendarDate } from '../utils/formatters';

const STORAGE_PREFIX = 'finsync_last_successful_cloud_backup_v1:';
export const CLOUD_BACKUP_STATUS_UPDATED = 'finsync_cloud_backup_status_updated';

export type CloudBackupListState = 'unknown' | 'success-empty' | 'success-nonempty' | 'failed';

export interface CloudBackupStatus {
  /** The latest timestamp among currently known compatible Drive backups. */
  latestAvailableTimestamp: number | null;
  latestAvailableDateOnly: string | null;
  latestAvailableFileId: string | null;
  /** A successful upload boundary, retained separately from current availability. */
  lastSuccessfulUploadTimestamp: number | null;
  listState: CloudBackupListState;
}

export interface CloudBackupListRequest {
  requestId: number;
  mutationRevision: number;
}

interface KnownBackup {
  id: string;
  name?: string;
  createdTime?: string;
  createdTimeIsFallback?: boolean;
  modifiedTime?: string;
  timestamp: number | null;
  dateOnly: string | null;
  size?: string;
}

interface PersistedCloudBackupStatus extends CloudBackupStatus {
  knownBackups: Record<string, KnownBackup>;
}

const listRequestCounters = new Map<string, number>();
const latestListRequests = new Map<string, CloudBackupListRequest>();
const mutationRevisions = new Map<string, number>();

function storageKey(uid: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(uid)}`;
}

function emptyStatus(): PersistedCloudBackupStatus {
  return {
    latestAvailableTimestamp: null,
    latestAvailableDateOnly: null,
    latestAvailableFileId: null,
    lastSuccessfulUploadTimestamp: null,
    listState: 'unknown',
    knownBackups: {},
  };
}

function isValidTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 8.64e15;
}

function parseTimestamp(value: unknown): number | null {
  if (isValidTimestamp(value)) return value;
  if (typeof value === 'string') {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
    if (!parseLocalCalendarDate(value.slice(0, 10))) return null;
    const parsed = new Date(value).getTime();
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  if (value instanceof Date) {
    const parsed = value.getTime();
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function dateOnly(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && parseLocalCalendarDate(value) ? value : null;
}

function backupTiming(file: Partial<DriveBackupFile>): Pick<KnownBackup, 'timestamp' | 'dateOnly'> {
  for (const value of [file.modifiedTime, file.createdTimeIsFallback ? undefined : file.createdTime]) {
    const timestamp = parseTimestamp(value);
    const date = dateOnly(value);
    if (timestamp !== null || date) return { timestamp, dateOnly: date };
  }
  return { timestamp: null, dateOnly: null };
}

function backupOrder(backup: KnownBackup): number {
  return backup.timestamp ?? (backup.dateOnly ? Date.parse(backup.dateOnly) : 0);
}

export function formatAvailableCloudBackup(status: CloudBackupStatus): string {
  if (status.latestAvailableTimestamp !== null) {
    const savedAt = new Date(status.latestAvailableTimestamp);
    return formatDateTimeHHMM(savedAt, null, savedAt.toISOString());
  }
  if (status.latestAvailableDateOnly) return `${formatDate(status.latestAvailableDateOnly)} · Time unavailable`;
  return status.latestAvailableFileId ? 'Backup available · Date and time unavailable' : 'No cloud backup available';
}

function readStatus(uid: string): PersistedCloudBackupStatus {
  const fallback = emptyStatus();
  if (!uid) return fallback;
  try {
    const raw = localStorage.getItem(storageKey(uid));
    if (!raw) return fallback;

    // Migrate the previous scalar timestamp without treating it as a
    // confirmed list result. It remains useful until the next Drive list.
    if (!raw.trim().startsWith('{')) {
      const legacyTimestamp = parseTimestamp(Number(raw));
      return legacyTimestamp === null
        ? fallback
        : {
            ...fallback,
            latestAvailableTimestamp: legacyTimestamp,
            lastSuccessfulUploadTimestamp: legacyTimestamp,
          };
    }

    const parsed = JSON.parse(raw) as Partial<PersistedCloudBackupStatus>;
    const knownBackups: Record<string, KnownBackup> = {};
    if (parsed.knownBackups && typeof parsed.knownBackups === 'object') {
      for (const [id, value] of Object.entries(parsed.knownBackups)) {
        if (!value || typeof value !== 'object') continue;
        const timing = value.modifiedTime || value.createdTime
          ? backupTiming(value)
          : { timestamp: parseTimestamp(value.timestamp), dateOnly: dateOnly(value.dateOnly) };
        knownBackups[id] = { ...value, ...timing, id };
      }
    }
    const status: PersistedCloudBackupStatus = {
      latestAvailableTimestamp: parseTimestamp(parsed.latestAvailableTimestamp),
      latestAvailableDateOnly: dateOnly(parsed.latestAvailableDateOnly),
      latestAvailableFileId: typeof parsed.latestAvailableFileId === 'string' ? parsed.latestAvailableFileId : null,
      lastSuccessfulUploadTimestamp: parseTimestamp(parsed.lastSuccessfulUploadTimestamp),
      listState:
        parsed.listState === 'success-empty' ||
        parsed.listState === 'success-nonempty' ||
        parsed.listState === 'failed'
          ? parsed.listState
          : 'unknown',
      knownBackups,
    };
    if (Object.keys(knownBackups).length > 0 && (status.latestAvailableFileId || status.latestAvailableTimestamp === null)) recomputeLatest(status);
    return status;
  } catch {
    return fallback;
  }
}

function writeStatus(uid: string, status: PersistedCloudBackupStatus): void {
  try {
    localStorage.setItem(storageKey(uid), JSON.stringify(status));
  } catch {
    // Supplementary UI metadata must never turn a confirmed Drive operation
    // into a failed backup when local storage is unavailable.
  }
}

function publish(uid: string, status: PersistedCloudBackupStatus): void {
  writeStatus(uid, status);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CLOUD_BACKUP_STATUS_UPDATED, {
      detail: {
        uid,
        timestamp: status.latestAvailableTimestamp,
        fileId: status.latestAvailableFileId,
        listState: status.listState,
      },
    }));
  }
}

function incrementMutationRevision(uid: string): number {
  const next = (mutationRevisions.get(uid) ?? 0) + 1;
  mutationRevisions.set(uid, next);
  return next;
}

function currentMutationRevision(uid: string): number {
  return mutationRevisions.get(uid) ?? 0;
}

function isCompatibleBackup(file: Partial<DriveBackupFile> | null | undefined): file is DriveBackupFile {
  return Boolean(
    file &&
      typeof file.id === 'string' &&
      file.id.trim() &&
      typeof file.name === 'string' &&
      /\.finsync\.enc$/i.test(file.name),
  );
}

function recomputeLatest(status: PersistedCloudBackupStatus): void {
  let latest: KnownBackup | undefined;
  for (const backup of Object.values(status.knownBackups)) {
    if (!latest || backupOrder(backup) > backupOrder(latest)
      || (backupOrder(backup) === backupOrder(latest) && latest.timestamp === null && backup.timestamp !== null)) latest = backup;
  }
  status.latestAvailableTimestamp = latest?.timestamp ?? null;
  status.latestAvailableDateOnly = latest?.dateOnly ?? null;
  status.latestAvailableFileId = latest?.id ?? null;
}

/** Read the latest available compatible Drive backup for one signed-in UID. */
export function getCloudBackupStatus(uid: string | null | undefined): CloudBackupStatus {
  if (!uid) return emptyStatus();
  const status = readStatus(uid);
  return {
    latestAvailableTimestamp: status.latestAvailableTimestamp,
    latestAvailableDateOnly: status.latestAvailableDateOnly,
    latestAvailableFileId: status.latestAvailableFileId,
    lastSuccessfulUploadTimestamp: status.lastSuccessfulUploadTimestamp,
    listState: status.listState,
  };
}

/**
 * The Profile card's legacy accessor now intentionally reports availability,
 * not an unbounded upload-attempt history.
 */
export function getLastSuccessfulCloudBackupTimestamp(uid: string | null | undefined): number | null {
  return uid ? getCloudBackupStatus(uid).latestAvailableTimestamp : null;
}

/** Start an existing Drive-list request and capture its ordering boundary. */
export function beginCloudBackupListRequest(uid: string): CloudBackupListRequest {
  const requestId = (listRequestCounters.get(uid) ?? 0) + 1;
  listRequestCounters.set(uid, requestId);
  const request = { requestId, mutationRevision: currentMutationRevision(uid) };
  latestListRequests.set(uid, request);
  return request;
}

/**
 * Reconcile the cached availability from a successful Drive list response.
 * Older responses and responses started before a local upload/delete are
 * ignored so an out-of-order request cannot resurrect stale state.
 */
export function reconcileAvailableCloudBackups(
  uid: string | null | undefined,
  files: DriveBackupFile[],
  request?: CloudBackupListRequest,
): CloudBackupStatus {
  if (!uid) return emptyStatus();
  const latestRequest = latestListRequests.get(uid);
  if (
    request &&
    latestRequest &&
    (request.requestId !== latestRequest.requestId || request.mutationRevision < currentMutationRevision(uid))
  ) {
    return getCloudBackupStatus(uid);
  }

  const status = readStatus(uid);
  status.knownBackups = {};
  for (const file of files) {
    if (!isCompatibleBackup(file)) continue;
    status.knownBackups[file.id] = {
      id: file.id,
      name: file.name,
      createdTime: file.createdTime,
      createdTimeIsFallback: file.createdTimeIsFallback,
      modifiedTime: file.modifiedTime,
      ...backupTiming(file),
      size: file.size,
    };
  }
  recomputeLatest(status);
  status.listState = Object.keys(status.knownBackups).length > 0 ? 'success-nonempty' : 'success-empty';
  publish(uid, status);
  return getCloudBackupStatus(uid);
}

/** Preserve the last known availability while recording a failed list. */
export function markCloudBackupListFailed(uid: string | null | undefined): CloudBackupStatus {
  if (!uid) return emptyStatus();
  const status = readStatus(uid);
  status.listState = 'failed';
  publish(uid, status);
  return getCloudBackupStatus(uid);
}

/**
 * Record only after Drive returned a successful response and the session was
 * still valid. Passing the returned file preserves overwrite timestamps via
 * modifiedTime; the scalar form remains for compatibility with older callers.
 */
export function recordSuccessfulCloudBackup(
  uid: string | null | undefined,
  fileOrTimestamp: DriveBackupFile | number | string | Date,
): number | null {
  if (!uid) return null;
  const status = readStatus(uid);
  const file = typeof fileOrTimestamp === 'object' && fileOrTimestamp !== null && !(fileOrTimestamp instanceof Date)
    ? fileOrTimestamp as DriveBackupFile
    : null;
  const timing = file ? backupTiming(file) : { timestamp: parseTimestamp(fileOrTimestamp), dateOnly: null };
  const candidate = timing.timestamp;
  if (candidate === null && !isCompatibleBackup(file)) return status.latestAvailableTimestamp;

  incrementMutationRevision(uid);
  if (candidate !== null) status.lastSuccessfulUploadTimestamp = Math.max(status.lastSuccessfulUploadTimestamp ?? 0, candidate);
  if (file && isCompatibleBackup(file)) {
    const previous = status.knownBackups[file.id];
    const backup = { ...file, ...timing };
    if (!previous || backupOrder(backup) >= backupOrder(previous)) status.knownBackups[file.id] = backup;
    recomputeLatest(status);
    status.listState = 'success-nonempty';
  } else if (candidate !== null && (status.latestAvailableTimestamp === null || candidate > status.latestAvailableTimestamp)) {
    // A legacy scalar has no Drive file identity. Keep it until a real list
    // response can replace it, but never let an older callback move it back.
    status.latestAvailableTimestamp = candidate;
    status.latestAvailableDateOnly = null;
    status.latestAvailableFileId = null;
  }
  publish(uid, status);
  return status.latestAvailableTimestamp;
}

/** Apply a confirmed manual/retention deletion to the cached known set. */
export function recordDeletedCloudBackup(uid: string | null | undefined, fileId: string): CloudBackupStatus {
  if (!uid) return emptyStatus();
  const status = readStatus(uid);
  incrementMutationRevision(uid);
  delete status.knownBackups[fileId];
  if (Object.keys(status.knownBackups).length > 0) {
    recomputeLatest(status);
    status.listState = 'success-nonempty';
  } else if (status.latestAvailableFileId === fileId || status.listState === 'success-nonempty') {
    status.latestAvailableTimestamp = null;
    status.latestAvailableDateOnly = null;
    status.latestAvailableFileId = null;
    status.listState = 'success-empty';
  }
  publish(uid, status);
  return getCloudBackupStatus(uid);
}
