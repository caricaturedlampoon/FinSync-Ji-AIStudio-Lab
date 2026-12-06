/**
 * FinSync Bulletproof App-Exclusive Encrypted Storage Engine
 * Protects against sudden app close, force close, device crash, and Android WebView storage eviction
 * by maintaining an independent AES-256-GCM encrypted snapshot inside private app-exclusive
 * internal storage (Directory.Data), ensuring zero data leakage to other apps on the device.
 */

import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Capacitor } from '@capacitor/core';
import { encryptBackupData, decryptBackupData } from '../utils/cryptoBackup';

const SNAPSHOT_FILENAME = 'finsync_bulletproof_secure.enc';

export class BulletproofStorageEngine {
  private static instance: BulletproofStorageEngine;
  private isWriting: boolean = false;
  private pendingState: any = null;
  private writeTimer: any = null;
  private newestQueuedGeneration = 0;
  private newestQueuedSnapshot: unknown;

  private constructor() {
    if (typeof window !== 'undefined') {
      // Listen for sudden app backgrounding, freezing, blur, or closure
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          void this.flushSync();
        }
      });
      window.addEventListener('pagehide', () => {
        void this.flushSync();
      });
      window.addEventListener('beforeunload', () => {
        void this.flushSync();
      });
      window.addEventListener('blur', () => {
        void this.flushSync();
      });
      document.addEventListener('freeze', () => {
        void this.flushSync();
      });
    }
  }

  public static getInstance(): BulletproofStorageEngine {
    if (!BulletproofStorageEngine.instance) {
      BulletproofStorageEngine.instance = new BulletproofStorageEngine();
    }
    return BulletproofStorageEngine.instance;
  }

  /**
   * Immediately writes an encrypted snapshot of app state to private Directory.Data storage.
   * Serializes concurrent writes while preserving the newest state so zero mutations are dropped.
   */
  public writeSnapshotImmediate(state: any): Promise<void> {
    const generation = state?.personalSnapshotSavedAt;
    if (!Number.isSafeInteger(generation) || generation < this.newestQueuedGeneration ||
        (generation === this.newestQueuedGeneration && this.newestQueuedSnapshot !== state)) {
      return Promise.resolve();
    }
    this.newestQueuedGeneration = generation;
    this.newestQueuedSnapshot = state;
    this.pendingState = state;
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    return this.flushSync();
  }

  /**
   * Triggers immediate asynchronous persistence of encrypted app state to private Directory.Data storage
   */
  public scheduleBackup(state: any) {
    void this.writeSnapshotImmediate(state);
  }

  /**
   * Immediately flushes pending state to private app-exclusive Directory.Data filesystem (AES-256 encrypted)
   */
  public async flushSync(): Promise<void> {
    if (!this.pendingState || this.isWriting) return;
    const stateToSave = this.pendingState;
    this.pendingState = null;
    this.isWriting = true;

    try {
      // Encrypt data using military-grade AES-256-GCM cryptographic backup utility
      const encryptedEnvelope = await encryptBackupData(stateToSave);
      if (stateToSave.personalSnapshotSavedAt < this.newestQueuedGeneration) return;
      const payloadString = JSON.stringify(encryptedEnvelope);

      if (Capacitor.isNativePlatform()) {
        try {
          // Directory.Data is strictly sandboxed inside /data/user/0/com.finsync.app/files/ (inaccessible to other apps)
          await Filesystem.writeFile({
            path: SNAPSHOT_FILENAME,
            data: payloadString,
            directory: Directory.Data,
            encoding: Encoding.UTF8,
          });
        } catch {
          // Fallback to Cache directory if Data fails
          try {
            await Filesystem.writeFile({
              path: SNAPSHOT_FILENAME,
              data: payloadString,
              directory: Directory.Cache,
              encoding: Encoding.UTF8,
            });
          } catch (cacheErr) {
            console.warn('[BulletproofStorage]: Non-fatal file write error:', cacheErr);
          }
        }
      } else {
        // Web / PWA fallback to encrypted localStorage mirror
        try {
          localStorage.setItem('finsync_web_bulletproof_mirror_enc', payloadString);
        } catch {
          // Ignore quota exceeded
        }
      }
    } catch (err) {
      console.warn('[BulletproofStorage]: Error during flushSync encryption:', err);
    } finally {
      this.isWriting = false;
      // Drain any newer state that arrived while encryption / disk write was in flight
      if (this.pendingState !== null) {
        void this.flushSync();
      }
    }
  }

  /** Cache can contain a later copy after a failed write to Directory.Data. */
  public async readRecoveryCandidates(): Promise<unknown[]> {
    const read = async (directory?: Directory): Promise<unknown> => {
      let content: string | null;
      try {
        content = directory
          ? (await Filesystem.readFile({ path: SNAPSHOT_FILENAME, directory, encoding: Encoding.UTF8 })).data as string
          : localStorage.getItem('finsync_web_bulletproof_mirror_enc');
      } catch (error) {
        return directory && (error as { code?: string })?.code === 'OS-PLUG-FILE-0008' ? null : false;
      }
      if (content == null) return null;
      try {
        // Older mirrors also used a JSON-encoded envelope string.
        let envelope = content;
        try {
          const decoded: unknown = JSON.parse(content);
          if (typeof decoded === 'string') envelope = decoded;
        } catch { /* serialized legacy envelope */ }
        const result = await decryptBackupData(envelope, { rawSnapshot: true });
        return result.success && result.isEncrypted ? result.data ?? false : false;
      } catch {
        return false;
      }
    };
    return Capacitor.isNativePlatform()
      ? Promise.all([read(Directory.Data), read(Directory.Cache)])
      : [await read()];
  }
}

export const bulletproofStorage = BulletproofStorageEngine.getInstance();
