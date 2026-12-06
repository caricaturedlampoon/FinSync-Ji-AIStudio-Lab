/**
 * High-Performance IndexedDB Storage Engine with LocalStorage Fallback
 * Designed to handle enterprise-scale datasets (up to 500,000+ transactions / 100MB+)
 * without running into localStorage 5MB quota limits or freezing the UI.
 */

import { bulletproofStorage } from '../services/bulletproofStorageEngine';

const DB_NAME = 'finsync_db_v1';
const DB_VERSION = 1;
const STORE_NAME = 'keyval_store';

let idbInstance: IDBDatabase | null = null;
let idbPromise: Promise<IDBDatabase> | null = null;

/**
 * Open or retrieve the IndexedDB instance
 */
function getDB(): Promise<IDBDatabase> {
  if (idbInstance) {
    return Promise.resolve(idbInstance);
  }
  if (idbPromise) {
    return idbPromise;
  }

  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.reject(new Error('IndexedDB not supported'));
  }
  idbPromise = new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event: IDBVersionChangeEvent) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };

    request.onsuccess = (event: Event) => {
      idbInstance = (event.target as IDBOpenDBRequest).result;
      idbInstance.onclose = () => {
        idbInstance = null;
        idbPromise = null;
      };
      resolve(idbInstance);
    };

    request.onerror = (event: Event) => {
      idbPromise = null;
      reject((event.target as IDBOpenDBRequest).error);
    };
  });

  return idbPromise;
}

const inMemoryCache = new Map<string, any>();

/**
 * Retrieve item from IndexedDB with fast in-memory caching
 */
export async function idbGet<T>(key: string, options?: { fresh?: boolean }): Promise<T | null> {
  if (!options?.fresh && inMemoryCache.has(key)) {
    return inMemoryCache.get(key) as T;
  }
  try {
    const db = await getDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);

      req.onsuccess = () => {
        const result = req.result !== undefined ? req.result : null;
        if (result !== null) {
          inMemoryCache.set(key, result);
        }
        resolve(result);
      };
      req.onerror = () => {
        if (options?.fresh) { reject(req.error); return; }
        resolve(null);
      };
    });
  } catch (error) {
    if (options?.fresh && typeof window !== 'undefined' && window.indexedDB) throw error;
    return null;
  }
}

/**
 * Set item in IndexedDB and sync in-memory cache
 */
export async function idbSet<T>(key: string, value: T): Promise<boolean> {
  try {
    const db = await getDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      let accepted = false;
      tx.oncomplete = () => {
        if (accepted) inMemoryCache.set(key, value);
        resolve(accepted);
      };
      tx.onabort = () => resolve(false);
      const store = tx.objectStore(STORE_NAME);
      const generation = snapshotGeneration(value);
      const put = () => { store.put(value, key); accepted = true; };
      if (!generation) {
        put();
      } else {
        // Compare within the write transaction, including on delayed retries.
        const current = store.get(key);
        current.onsuccess = () => {
          const stored = current.result;
          if (key === 'finsync_store_v1' && requiresNewerVersion(stored)) return;
          if (snapshotGeneration(stored) < generation ||
              (key === 'finsync_store_v1' && !isCompatiblePersonalSnapshot(stored))) put();
        };
      }
    });
  } catch {
    return false;
  }
}

/**
 * Delete item from IndexedDB
 */
export async function idbDelete(key: string): Promise<boolean> {
  inMemoryCache.delete(key);
  try {
    const db = await getDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onabort = () => resolve(false);
    });
  } catch {
    return false;
  }
}

/**
 * Clear all data from store
 */
export async function idbClear(): Promise<boolean> {
  inMemoryCache.clear();
  try {
    const db = await getDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.clear();

      req.onsuccess = () => {
        resolve(true);
      };
      req.onerror = () => {
        resolve(false);
      };
    });
  } catch {
    return false;
  }
}

import { CURRENT_SCHEMA_VERSION, migrateSnapshotToLatest, type AppSnapshot } from '../services/schemaMigration';

function snapshotGeneration(data: unknown): number {
  const value = (data as { personalSnapshotSavedAt?: number } | null)?.personalSnapshotSavedAt;
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 &&
    value < Number.MAX_SAFE_INTEGER - 1 ? value : 0;
}

function requiresNewerVersion(candidate: unknown): boolean {
  const snapshot = candidate as AppSnapshot | null;
  return Array.isArray(snapshot?.accounts) && Array.isArray(snapshot?.transactions) &&
    typeof snapshot.schemaVersion === 'number' && Number.isInteger(snapshot.schemaVersion) &&
    snapshot.schemaVersion > CURRENT_SCHEMA_VERSION;
}

function isCompatiblePersonalSnapshot(data: unknown): data is AppSnapshot {
  if (!data || typeof data !== 'object') return false;
  const snapshot = data as AppSnapshot;
  const validRows = (rows: unknown) => Array.isArray(rows) &&
    rows.every(row => row && typeof row.id === 'string' && row.id.length > 0);
  return validRows(snapshot.accounts) && validRows(snapshot.transactions) &&
    (snapshot.schemaVersion === undefined || (Number.isInteger(snapshot.schemaVersion) &&
      snapshot.schemaVersion > 0 && snapshot.schemaVersion <= CURRENT_SCHEMA_VERSION)) &&
    (snapshot.personalSnapshotSavedAt === undefined || snapshotGeneration(snapshot) > 0);
}

function sameSnapshot(a: AppSnapshot, b: AppSnapshot): boolean {
  const canonicalize = (_key: string, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0));
  };
  return JSON.stringify(a, canonicalize) === JSON.stringify(b, canonicalize);
}

/** Reconcile the existing copies before any startup persistence, without migrating a losing copy. */
export async function loadPersistedState<T>(storageKey: string, defaultValue: T): Promise<T> {
  const personal = storageKey === 'finsync_store_v1';
  const readMirror = (key: string): unknown => {
    try {
      const raw = typeof window === 'undefined' ? null : window.localStorage?.getItem(key);
      return raw == null ? null : JSON.parse(raw);
    } catch { return false; }
  };
  const readIdb = (key: string) => idbGet<unknown>(key, { fresh: true }).catch(() => false);
  const [indexed, mirror, recovery] = await Promise.all([
    readIdb(storageKey),
    readMirror(storageKey),
    personal ? bulletproofStorage.readRecoveryCandidates() : [],
  ]);
  const candidates = [indexed, mirror, ...recovery];
  let valid = candidates.filter(isCompatiblePersonalSnapshot);
  // Previous application keys only participate if the current stores have no compatible copy.
  if (personal && !valid.length) {
    const legacy = await Promise.all([
      readIdb('expense_manager_store_v1'),
      readMirror('expense_manager_store_v1'),
      readMirror('expense_manager_v2'),
    ]);
    candidates.push(...legacy);
    valid = legacy.filter(isCompatiblePersonalSnapshot);
  }
  if (candidates.some(requiresNewerVersion)) {
    throw new Error('A personal ledger copy requires a newer app version. Existing copies were preserved.');
  }
  if (!valid.length) {
    if (candidates.some(candidate => candidate != null)) {
      throw new Error('No compatible personal ledger snapshot could be loaded. Existing copies were preserved.');
    }
    return defaultValue;
  }
  const generation = Math.max(...valid.map(snapshotGeneration));
  const newest = valid.filter(snapshot => snapshotGeneration(snapshot) === generation);
  const [selected, ...ties] = newest.map(migrateSnapshotToLatest);
  if (ties.some(snapshot => !sameSnapshot(selected, snapshot))) {
    throw new Error('Personal ledger copies disagree at the same generation. Existing copies were preserved.');
  }
  return selected as T;
}

const LOCAL_MIRROR_MAX_BYTES = 4 * 1024 * 1024;
const LOCAL_MIRROR_MAX_TX_THRESHOLD = 25000;
let persistentStorageRequested = false;

export function requestPersistentHardStorage(): void {
  if (persistentStorageRequested) return;
  persistentStorageRequested = true;
  try {
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
      void navigator.storage.persist().catch(() => {});
    }
  } catch {
    // Ignore unsupported runtime
  }
}

/**
 * Instant Hard-Storage Persistence Engine:
 * - Commits synchronous fast-mirror to localStorage (when under 4MB) on every mutation
 * - Immediately initiates IndexedDB transaction (0ms delay by default)
 * - Immediately updates encrypted native Directory.Data bulletproof snapshot
 * - Serializes rapid sequential updates without losing the latest committed state
 */
export class DebouncedStorageWriter<T> {
  private key: string;
  private pendingData: T | null = null;
  private lastFlushedData: T | null = null;
  private lastIdbFlushedData: T | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private activeFlushPromise: Promise<void> | null = null;
  private delayMs: number;
  private lastSyncMirroredData: T | null = null;
  private lastMirrorText: string | null = null;
  private savedAt = 0;

  constructor(key: string, delayMs: number = 0) {
    this.key = key;
    this.delayMs = delayMs;

    if (typeof window !== 'undefined') {
      requestPersistentHardStorage();
      // Immediate flush on Android pagehide, freeze, blur, visibilitychange, and beforeunload
      window.addEventListener('pagehide', () => {
        this.flushImmediate();
      });
      window.addEventListener('beforeunload', () => {
        this.flushImmediate();
      });
      window.addEventListener('blur', () => {
        this.flushImmediate();
      });
      window.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          this.flushImmediate();
        }
      });
      if (typeof document !== 'undefined') {
        document.addEventListener('freeze', () => {
          this.flushImmediate();
        });
      }
    }
  }

  private persistLocalMirrorSync(dataToFlush: T): boolean {
    if (this.lastSyncMirroredData === dataToFlush) return true;
    try {
      if (typeof window === 'undefined' || !window.localStorage) return false;
      const maybeObj = dataToFlush as unknown as { transactions?: unknown[] };
      if (Array.isArray(maybeObj?.transactions) && maybeObj.transactions.length > LOCAL_MIRROR_MAX_TX_THRESHOLD) {
        // Large enterprise datasets skip synchronous JSON localStorage mirror to keep UI 60fps; IndexedDB + native FS handle them immediately
        return false;
      }
      const serialized = JSON.stringify(dataToFlush);
      if (serialized.length < LOCAL_MIRROR_MAX_BYTES) {
        const previous = window.localStorage.getItem?.(this.key);
        if (previous && previous !== this.lastMirrorText) {
          let current: unknown;
          try { current = JSON.parse(previous); } catch { /* replace an invalid mirror */ }
          if (this.key === 'finsync_store_v1' && requiresNewerVersion(current)) return false;
          if (previous !== serialized && snapshotGeneration(current) >= snapshotGeneration(dataToFlush) &&
              (this.key !== 'finsync_store_v1' || isCompatiblePersonalSnapshot(current))) return false;
        }
        window.localStorage.setItem(this.key, serialized);
        this.lastMirrorText = serialized;
        this.lastSyncMirroredData = dataToFlush;
        return true;
      }
    } catch {
      // Ignore quota exceeded on localStorage emergency mirror; IndexedDB + Directory.Data remain active
    }
    return false;
  }

  public scheduleSave(data: T): void {
    this.savedAt = Math.max(Date.now(), this.savedAt + 1);
    this.pendingData = { ...data, personalSnapshotSavedAt: this.savedAt };
    this.persistLocalMirrorSync(this.pendingData);

    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (this.delayMs <= 0) {
      void this.flush();
      return;
    }

    this.timer = setTimeout(() => {
      void this.flush();
    }, this.delayMs);
  }

  /** Seed the writer before assigning a generation to newly hydrated or restored state. */
  public adoptPersistedGeneration(snapshot: unknown): void {
    this.savedAt = Math.max(this.savedAt, snapshotGeneration(snapshot));
  }

  public async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.activeFlushPromise) {
      await this.activeFlushPromise;
      if (this.pendingData !== null && this.pendingData !== this.lastIdbFlushedData && this.pendingData !== this.lastFlushedData) {
        await this.flush();
      }
      return;
    }
    const idbSupported = typeof window !== 'undefined' && Boolean(window.indexedDB);
    if (
      this.pendingData === null ||
      (idbSupported ? this.pendingData === this.lastIdbFlushedData : this.pendingData === this.lastFlushedData)
    ) {
      return;
    }
    const snapshot = this.pendingData;
    const mirrored = this.persistLocalMirrorSync(snapshot);
    const run = (async () => {
      const [saved] = await Promise.all([
        idbSet(this.key, snapshot),
        bulletproofStorage.writeSnapshotImmediate(snapshot).catch(() => false),
      ]);
      if (saved) this.lastIdbFlushedData = snapshot;
      if (saved || mirrored) this.lastFlushedData = snapshot;
    })();
    this.activeFlushPromise = run;
    try {
      await run;
    } finally {
      this.activeFlushPromise = null;
      if (this.pendingData !== snapshot) await this.flush();
      else if (idbSupported ? this.lastIdbFlushedData !== snapshot : this.lastFlushedData !== snapshot) {
        this.timer = setTimeout(() => { void this.flush(); }, 2000);
      }
    }
  }

  /**
   * Flushes all queued changes and verifies that IndexedDB (or mirror in non-IDB runtimes)
   * actually persisted the latest scheduled snapshot.
   */
  public async flushDurable(): Promise<boolean> {
    if (this.pendingData === null) return true;
    await this.flush();
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const idbSupported = typeof window !== 'undefined' && Boolean(window.indexedDB);
    if (idbSupported) {
      return this.pendingData === this.lastIdbFlushedData;
    }
    return this.pendingData === this.lastFlushedData;
  }

  public flushImmediate(): void {
    if (this.pendingData === null || this.pendingData === this.lastFlushedData) return;
    this.persistLocalMirrorSync(this.pendingData);
    void this.flush();
  }
}
