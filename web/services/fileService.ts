/**
 * Browser File Download & Web Share Service
 * Clean standalone browser implementation without Capacitor or offline notification dependencies.
 */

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
  public async canShare(): Promise<boolean> {
    return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  }

  public async blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        const base64 = result.includes(',') ? result.split(',')[1] : result;
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  public async exportAndShare(params: ExportFileParams): Promise<{ success: boolean; uri?: string; shared: boolean; path?: string }> {
    const { filename, content, mimeType } = params;
    const blob = typeof content === 'string' ? new Blob([content], { type: mimeType }) : content;
    try {
      this.downloadBlob(blob, filename);
      return { success: true, shared: false };
    } catch (dlErr) {
      console.warn('[FileService]: downloadBlob failed', dlErr);
      return { success: false, shared: false };
    }
  }

  public async openOrViewFile(fileUri?: string, _filename?: string, _mimeType?: string, blobUrl?: string): Promise<void> {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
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

  public downloadBlob(blob: Blob, filename: string): void {
    if (typeof document === 'undefined') throw new Error('Downloads require a browser.');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    try {
      link.href = url;
      link.download = filename;
      link.rel = 'noopener';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    } finally {
      link.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  public async pickAndReadTextFile(options: PickFileOptions = {}): Promise<{ filename: string; content: string } | null> {
    if (typeof document === 'undefined') return null;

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

  public asyncStringify(data: unknown, space?: number): Promise<string> {
    return Promise.resolve(JSON.stringify(data, null, space));
  }

  public asyncParse<T = unknown>(jsonString: string): Promise<T> {
    return Promise.resolve(JSON.parse(jsonString) as T);
  }
}

export const fileService = new FileService();
