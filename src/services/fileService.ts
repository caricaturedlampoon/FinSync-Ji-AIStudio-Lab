/**
 * Cross-Platform File Abstraction & Native Storage / Share Service
 * Full native Android file system support via @capacitor/filesystem and @capacitor/share,
 * with seamless Web / PWA fallback (Blob download and window saving).
 */

import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Capacitor, registerPlugin } from '@capacitor/core';

export interface FileOpenerPluginInterface {
  openFile(options: { filePath?: string; fileUri?: string; mimeType?: string }): Promise<{ success: boolean; opened?: boolean }>;
  saveToDownloads(options: { filename: string; base64Data: string; mimeType: string; subfolder?: string }): Promise<{ success: boolean; fileUri?: string; path?: string }>;
  pickBackupFile(): Promise<{ cancelled?: boolean; filename?: string; content?: string }>;
  printHtml(options: { html: string; title?: string }): Promise<void>;
  openExternalUrl(options: { url: string; fallbackUrl?: string }): Promise<{ opened: boolean; usedFallback?: boolean }>;
}

export const NativeFileOpener = registerPlugin<FileOpenerPluginInterface>('FileOpener');
export const FILE_EXPORT_FAILED_EVENT = 'finsync:file-export-failed';

export interface ExportFileParams {
  filename: string;
  content: string | Blob;
  mimeType: string;
  title?: string;
  dialogTitle?: string;
  subfolder?: string;
}

export interface PickFileOptions {
  accept?: string;
}

class FileService {
  /**
   * Check if native or web sharing is supported on this device
   */
  public async canShare(): Promise<boolean> {
    try {
      if (Capacitor.isNativePlatform()) {
        const shareResult = await Share.canShare();
        return Boolean(shareResult.value);
      }
    } catch {
      // Fallback check
    }

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      return true;
    }
    return false;
  }

  /**
   * Converts a Blob or string into base64 format for Filesystem storage & native sharing
   */
  public async blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        // Strip data:mime;base64, prefix if present
        const base64 = result.includes(',') ? result.split(',')[1] : result;
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  /**
   * Export content as a file:
   * 1. On Android/Capacitor:
   *    - Saves directly to Android Device Public Downloads (or Downloads/<subfolder>) via NativeFileOpener.saveToDownloads.
   *    - Falls back to Public Directory.Documents/<subfolder>/<filename> if MediaStore saveToDownloads fails.
   *    - Both locations reside in public device storage outside app-private data so backups survive app data deletion.
   * 2. On Web/Browser: Triggers standard file download to browser Downloads directory.
   */
  public async exportAndShare(params: ExportFileParams): Promise<{ success: boolean; uri?: string; shared: boolean; path?: string }> {
    const {
      filename,
      content,
      mimeType,
      subfolder,
    } = params;

    const blob = typeof content === 'string' ? new Blob([content], { type: mimeType }) : content;
    const cleanSubfolder = subfolder
      ? subfolder.trim().replace(/[^a-zA-Z0-9 _-]/g, '_').replace(/^[._]+/, '').trim()
      : undefined;

    // A. NATIVE CAPACITOR (ANDROID / IOS) FLOW - SAVE TO PUBLIC DEVICE STORAGE OUTSIDE APP DATA
    if (Capacitor.isNativePlatform()) {
      try {
        const base64Data = await this.blobToBase64(blob);

        // 1. Save to Public Downloads/<subfolder> via native MediaStore plugin
        try {
          const downloadResult = await NativeFileOpener.saveToDownloads({
            filename,
            base64Data,
            mimeType,
            ...(cleanSubfolder ? { subfolder: cleanSubfolder } : {}),
          });
          if (downloadResult?.success && downloadResult.fileUri) {
            return { success: true, uri: downloadResult.fileUri, path: downloadResult.path, shared: false };
          }
        } catch (nativeDlErr) {
          console.warn('[FileService]: NativeFileOpener.saveToDownloads failed, trying public Documents fallback:', nativeDlErr);
        }

        // 2. Fallback: write to Public Directory.Documents/<subfolder>/<filename> (survives app data clear)
        try {
          const docPath = cleanSubfolder ? `${cleanSubfolder}/${filename}` : filename;
          const writeRes = await Filesystem.writeFile({
            path: docPath,
            data: typeof content === 'string' ? content : base64Data,
            directory: Directory.Documents,
            ...(typeof content === 'string' ? { encoding: Encoding.UTF8 } : {}),
            recursive: true,
          });
          const stat = await Filesystem.stat({ path: docPath, directory: Directory.Documents });
          if (writeRes.uri && stat.type === 'file' && stat.size === blob.size) {
            return { success: true, uri: writeRes.uri, path: docPath, shared: false };
          }
        } catch (docErr) {
          console.warn('[FileService]: Public Documents fallback failed:', docErr);
        }

      } catch (nativeErr) {
        console.error('[FileService]: Could not prepare native file export', nativeErr);
      }
      return this.reportExportFailure('Could not save the file to Downloads or Documents.');
    }

    // B. WEB / BROWSER / PWA FLOW
    try {
      this.downloadBlob(blob, filename);
      return { success: true, shared: false };
    } catch (dlErr) {
      console.warn('[FileService]: downloadBlob failed', dlErr);
      return this.reportExportFailure('Could not start the browser download.');
    }
  }

  private reportExportFailure(message: string): { success: false; shared: false } {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(FILE_EXPORT_FAILED_EVENT, { detail: message }));
    }
    return { success: false, shared: false };
  }

  /**
   * Open or view a file when the user taps the download successful notification
   * Handled natively via FileOpenerPlugin with Android Intent.ACTION_VIEW and FileProvider URI mapping,
   * completely bypassing the system share sheet.
   */
  public async openOrViewFile(fileUri?: string, filename?: string, mimeType?: string, blobUrl?: string): Promise<void> {
    const effectiveMimeType = mimeType || (filename?.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream');

    if (Capacitor.isNativePlatform()) {
      let uriToOpen = fileUri;
      if (!uriToOpen && filename) {
        try {
          const cacheUri = await Filesystem.getUri({
            path: filename,
            directory: Directory.Cache,
          });
          uriToOpen = cacheUri?.uri;
        } catch {
          try {
            const docUri = await Filesystem.getUri({
              path: filename,
              directory: Directory.Documents,
            });
            uriToOpen = docUri?.uri;
          } catch {}
        }
      }

      if (uriToOpen) {
        try {
          await NativeFileOpener.openFile({
            fileUri: uriToOpen,
            filePath: uriToOpen,
            mimeType: effectiveMimeType,
          });
          return;
        } catch (nativeOpenerErr) {
          console.warn('[FileService]: Native FileOpener intent failed, fallback to share sheet:', nativeOpenerErr);
          try {
            await Share.share({
              title: filename || 'View Report',
              text: `Viewing ${filename || 'Report'}`,
              url: uriToOpen,
              dialogTitle: `View ${filename || 'Report'}`,
            });
          } catch (shareErr: any) {
            if (shareErr?.name !== 'AbortError' && !shareErr?.message?.includes('canceled')) {
              console.warn('[FileService]: Error opening file via fallback share sheet', shareErr);
            }
          }
          return;
        }
      }
    }

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      try {
        const targetUrl = blobUrl || fileUri;
        if (targetUrl) {
          const anchor = document.createElement('a');
          anchor.href = targetUrl;
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
          anchor.style.display = 'none';
          document.body.appendChild(anchor);
          anchor.click();
          setTimeout(() => {
            if (document.body.contains(anchor)) {
              document.body.removeChild(anchor);
            }
          }, 500);
        }
      } catch (e) {
        console.warn('[FileService]: Web file open fallback failed', e);
      }
    }
  }

  /**
   * Direct download fallback via an anchor tag with Blob URL
   */
  public downloadBlob(blob: Blob, filename: string): void {
    if (typeof window === 'undefined') throw new Error('Browser download unavailable.');

    try {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.setAttribute('download', filename);
      link.rel = 'noopener';
      link.target = '_blank';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();

      // Keep object URL active for 120 seconds so mobile browsers / webview downloads don't abort
      setTimeout(() => {
        try {
          if (document.body.contains(link)) {
            document.body.removeChild(link);
          }
          URL.revokeObjectURL(url);
        } catch {}
      }, 120000);

      console.log(`[FileService]: Triggered direct file download for "${filename}"`);
    } catch (e) {
      console.error('[FileService]: downloadBlob encountered error', e);
      throw e;
    }
  }

  /**
   * Pick and read a file as text with user file-picker prompt
   */
  public async pickAndReadTextFile(options: PickFileOptions = {}): Promise<{ filename: string; content: string } | null> {
    if (typeof document === 'undefined') return null;

    if (Capacitor.isNativePlatform()) {
      const picked = await NativeFileOpener.pickBackupFile();
      if (picked.cancelled || !picked.filename || typeof picked.content !== 'string') return null;
      return { filename: picked.filename, content: picked.content };
    }

    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = options.accept || '*/*';
      input.style.display = 'none';

      input.onchange = async (e: Event) => {
        const target = e.target as HTMLInputElement;
        const file = target.files?.[0];
        if (!file) {
          resolve(null);
          return;
        }

        try {
          const content = await file.text();
          resolve({ filename: file.name, content });
        } catch (err) {
          reject(err);
        } finally {
          if (document.body.contains(input)) {
            document.body.removeChild(input);
          }
        }
      };

      input.oncancel = () => {
        if (document.body.contains(input)) {
          document.body.removeChild(input);
        }
        resolve(null);
      };

      document.body.appendChild(input);
      input.click();
    });
  }

  /**
   * Non-blocking JSON stringification to prevent Android ANR
   */
  public asyncStringify(data: any, space?: number): Promise<string> {
    return new Promise((resolve, reject) => {
      if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
        (window as any).requestIdleCallback(() => {
          try {
            resolve(JSON.stringify(data, null, space));
          } catch (e) {
            reject(e);
          }
        });
      } else {
        setTimeout(() => {
          try {
            resolve(JSON.stringify(data, null, space));
          } catch (e) {
            reject(e);
          }
        }, 0);
      }
    });
  }

  /**
   * Non-blocking JSON parsing to prevent UI thread freezing during backup restorations
   */
  public asyncParse<T = any>(jsonString: string): Promise<T> {
    return new Promise((resolve, reject) => {
      if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
        (window as any).requestIdleCallback(() => {
          try {
            resolve(JSON.parse(jsonString));
          } catch (e) {
            reject(e);
          }
        });
      } else {
        setTimeout(() => {
          try {
            resolve(JSON.parse(jsonString));
          } catch (e) {
            reject(e);
          }
        }, 0);
      }
    });
  }
}

export const fileService = new FileService();
