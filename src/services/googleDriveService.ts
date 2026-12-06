/**
 * Google Drive Backup & Firebase Auth Service
 * Strictly client-side authentication using Firebase Auth and in-memory access tokens.
 * Handles encrypted backup uploads, queries, and downloads via Google Drive API v3.
 */

import {
  reauthenticateWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  GoogleAuthProvider,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import {
  bindDriveAccessToken, clearDriveAccessToken, getDriveAccessToken,
  getDriveAuthorizationGeneration, GOOGLE_DRIVE_SCOPE,
} from './googleAuthService';
import { authorizeNativeDrive, isNativeAndroid } from './nativeGoogle';
import { signInGoogleUser, signOutGroupAuth, verifyGoogleSession } from './firebase/authService';
import { getFirebaseAuth } from './firebase/firebaseConfig';
import { isAndroidAppResetRequested } from './androidAppResetState';

export { GOOGLE_DRIVE_SCOPE } from './googleAuthService';

export const auth = getFirebaseAuth();

const provider = new GoogleAuthProvider();
provider.addScope(GOOGLE_DRIVE_SCOPE);
provider.setCustomParameters({
  prompt: 'select_account',
});

export function isAuthPopupCancelledError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: string; message?: string; isCancelled?: boolean };
  if (errObj.isCancelled) return true;
  const code = String(errObj.code || '');
  const msg = String(errObj.message || '');
  return (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    msg.includes('popup-closed-by-user') ||
    msg.includes('cancelled-popup-request')
  );
}

export interface DriveBackupFile {
  id: string;
  name: string;
  createdTime: string;
  /** Local upload completion used for retention ordering when Drive omits creation metadata. */
  createdTimeIsFallback?: boolean;
  /** Latest Drive content write; differs from createdTime after an overwrite. */
  modifiedTime?: string;
  size?: string;
}

export const getLastKnownAuthEmail = (): string => {
  try {
    return localStorage.getItem('finsync_last_auth_email') || localStorage.getItem('expmgr_last_auth_email') || '';
  } catch {
    return '';
  }
};

export const initGoogleAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void,
) => {
  const activeAuth = auth ?? getFirebaseAuth();
  if (!activeAuth) {
    onAuthFailure?.();
    return () => {};
  }
  let previous: User | null | undefined;
  return onAuthStateChanged(activeAuth, user => {
    if (previous && previous !== user) clearDriveAccessToken();
    previous = user;
    if (user) {
      if (user.email) {
        try { localStorage.setItem('finsync_last_auth_email', user.email.trim().toLowerCase()); } catch {}
      }
      onAuthSuccess?.(user, getDriveAccessToken(user));
    } else {
      clearDriveAccessToken();
      onAuthFailure?.();
    }
  });
};

let pendingDriveSignIn: Promise<{ user: User; accessToken: string }> | undefined;

export const signInWithGoogle = (): Promise<{ user: User; accessToken: string }> => {
  pendingDriveSignIn ??= (async () => {
    const user = await signInGoogleUser();
    const accessToken = await getOrRefreshDriveToken().catch(() => '');
    if ((auth ?? getFirebaseAuth())?.currentUser !== user) {
      throw new Error('The signed-in account changed during Google authorization.');
    }
    return { user, accessToken };
  })().finally(() => { pendingDriveSignIn = undefined; });
  return pendingDriveSignIn;
};

/**
 * Sign in with standard email and password credentials.
 */
export const signInWithEmail = async (email: string, pass: string): Promise<User> => {
  const cleanEmail = email.toLowerCase().trim();
  const activeAuth = auth ?? getFirebaseAuth();
  if (!activeAuth) {
    throw new Error('Firebase Auth is not available.');
  }
  try {
    clearDriveAccessToken();
    const cred = await signInWithEmailAndPassword(activeAuth, cleanEmail, pass);
    if (cred.user?.email) {
      try {
        localStorage.setItem('finsync_last_auth_email', cred.user.email.toLowerCase().trim());
      } catch {}
    }
    return cred.user;
  } catch (error) {
    throw error;
  }
};

/**
 * Register a new user account with email and password.
 */
export const signUpWithEmail = async (
  email: string,
  pass: string,
  displayName?: string
): Promise<User> => {
  const cleanEmail = email.toLowerCase().trim();
  const activeAuth = auth ?? getFirebaseAuth();
  if (!activeAuth) {
    throw new Error('Firebase Auth is not available.');
  }
  try {
    clearDriveAccessToken();
    const cred = await createUserWithEmailAndPassword(activeAuth, cleanEmail, pass);
    if (displayName && cred.user) {
      try {
        await updateProfile(cred.user, { displayName: displayName.trim() });
      } catch (e) {
        console.warn('Could not set user display name', e);
      }
    }
    if (cred.user?.email) {
      try {
        localStorage.setItem('finsync_last_auth_email', cred.user.email.toLowerCase().trim());
      } catch {}
    }
    return cred.user;
  } catch (error) {
    throw error;
  }
};

export const getGoogleAccessToken = (): string => getDriveAccessToken();

export const signOutGoogle = async (): Promise<void> => {
  clearDriveAccessToken();
  try {
    localStorage.removeItem('finsync_last_auth_email');
    localStorage.removeItem('finsync_active_sync_user');
    localStorage.removeItem('finsync_google_access_token');
  } catch {}
  await signOutGroupAuth();
};

const currentUser = () => (auth ?? getFirebaseAuth())?.currentUser;

async function resolveDriveToken(user: User, force: boolean, interactive: boolean): Promise<string> {
  const generation = getDriveAuthorizationGeneration();
  const email = user.email;
  if (!await verifyGoogleSession(user) || currentUser() !== user) return '';
  const cached = getDriveAccessToken(user);
  if (cached && !force) return cached;

  let token = '';
  if (isNativeAndroid()) {
    if (!email) return '';
    token = (await authorizeNativeDrive(email, interactive, force ? cached || undefined : undefined)).accessToken ?? '';
  } else if (interactive) {
    const result = await reauthenticateWithPopup(user, provider);
    token = GoogleAuthProvider.credentialFromResult(result)?.accessToken ?? '';
  }
  return user.email === email ? bindDriveAccessToken(user, token, generation) : '';
}

export const getOrRefreshDriveToken = async (force = false, interactive = false): Promise<string> => {
  const user = currentUser();
  return user ? resolveDriveToken(user, force, interactive) : '';
};

async function createDriveRequest(token?: string) {
  const user = currentUser();
  const generation = getDriveAuthorizationGeneration();
  if (!user) throw new Error('Sign in with Google to access Drive backups.');
  const assertSession = () => {
    if (currentUser() !== user || getDriveAuthorizationGeneration() !== generation) {
      throw new Error('The Google Drive account changed during the operation.');
    }
  };

  let activeToken = await resolveDriveToken(user, false, false);
  assertSession();
  if (!activeToken || (token && token !== activeToken)) {
    throw new Error('Authorize Drive file access for the current Google account.');
  }
  return {
    token: () => activeToken,
    assertSession,
    request: async (url: string, init: RequestInit = {}) => {
      const send = async () => {
        assertSession();
        const headers = new Headers(init.headers);
        headers.set('Authorization', 'Bearer ' + activeToken);
        const response = await fetch(url, { ...init, headers });
        assertSession();
        return response;
      };
      let response = await send();
      if (response.status === 401 || response.status === 403) {
        const refreshed = await resolveDriveToken(user, true, false).catch(() => '');
        assertSession();
        if (refreshed) {
          activeToken = refreshed;
          response = await send();
        }
      }
      return response;
    },
  };
}

/**
 * Upload an encrypted backup file to Google Drive using multipart upload.
 */
export const uploadEncryptedBackupToDrive = async (
  fileName: string,
  encryptedContent: string,
  token?: string,
  options?: { isAutoBackup?: boolean; onConfirmedUpload?: (file: DriveBackupFile) => void }
): Promise<DriveBackupFile> => {
  const drive = await createDriveRequest(token);

  const metadata = {
    name: fileName,
    mimeType: 'application/octet-stream',
    description: 'FinSync Encrypted Financial Backup',
  };

  const boundary = '-------314159265358979323846';
  const delimiter = `\r\n--${boundary}\r\n`;
  const closeDelimiter = `\r\n--${boundary}--`;

  const multipartRequestBody =
    delimiter +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) +
    delimiter +
    'Content-Type: application/octet-stream\r\n\r\n' +
    encryptedContent +
    closeDelimiter;

  const fields = encodeURIComponent('id,name,createdTime,modifiedTime,size');
  const res = await drive.request(`https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=${fields}`, {
    method: 'POST',
    headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
    body: multipartRequestBody,
  });

  if (!res.ok) {
    const errorText = await res.text();
    if (res.status === 403) {
      throw new Error(`Google Drive permission error (403): Insufficient permission. Please sign out and sign in again to grant Google Drive permissions.`);
    }
    throw new Error(`Failed to upload to Google Drive (${res.status}): ${errorText}`);
  }

  const uploadedFile: unknown = await res.json();
  drive.assertSession();
  if (!uploadedFile || typeof uploadedFile !== 'object' ||
      typeof (uploadedFile as { id?: unknown }).id !== 'string' ||
      !(uploadedFile as { id: string }).id.trim()) {
    throw new Error('Google Drive returned incomplete backup file metadata.');
  }
  const metadataResult = uploadedFile as {
    id: string;
    name?: unknown;
    createdTime?: unknown;
    modifiedTime?: unknown;
    size?: unknown;
  };
  const responseCreatedTime = typeof metadataResult.createdTime === 'string' &&
    Number.isFinite(new Date(metadataResult.createdTime).getTime())
    ? metadataResult.createdTime
    : undefined;
  const responseModifiedTime = typeof metadataResult.modifiedTime === 'string' &&
    Number.isFinite(new Date(metadataResult.modifiedTime).getTime())
    ? metadataResult.modifiedTime
    : undefined;
  const resultFile: DriveBackupFile = {
    id: metadataResult.id,
    name: typeof metadataResult.name === 'string' && metadataResult.name ? metadataResult.name : fileName,
    createdTime: responseCreatedTime ?? new Date().toISOString(),
    ...(responseCreatedTime ? {} : { createdTimeIsFallback: true }),
    modifiedTime: responseModifiedTime,
    size: typeof metadataResult.size === 'string' ? metadataResult.size : undefined,
  };

  try {
    options?.onConfirmedUpload?.(resultFile);
  } catch (callbackError) {
    console.warn('[GoogleDrive]: Backup status persistence warning:', callbackError);
  }

  // Strictly enforce max 10 automatic backups on Google Drive (if 11th arrives, delete the 1st/oldest one)
  const isAutoBackup = options?.isAutoBackup ?? fileName.startsWith('FinSync_Auto_');
  if (isAutoBackup && !isAndroidAppResetRequested()) {
    try {
      await pruneOldDriveBackups(MAX_AUTO_DRIVE_BACKUPS, drive.token(), resultFile, true);
    } catch (err) {
      console.warn('[GoogleDrive]: Automatic Drive backup retention prune warning:', err);
    }
  }

  return resultFile;
};

export const MAX_AUTO_DRIVE_BACKUPS = 10; // Keep at most 10 automatic Drive backups
export const MAX_DRIVE_BACKUPS = MAX_AUTO_DRIVE_BACKUPS;

/**
 * Pure helper returning backups to delete (oldest first) so at most `keepCount` newest remain.
 */
export function selectBackupsToDelete<T extends { id: string; createdTime: string }>(
  files: T[],
  keepCount = MAX_AUTO_DRIVE_BACKUPS,
  newlyUploadedFile?: T
): T[] {
  const combined = [...files];
  if (newlyUploadedFile && !combined.some((f) => f.id === newlyUploadedFile.id)) {
    combined.unshift(newlyUploadedFile);
  }
  const sortedNewestFirst = combined.sort(
    (a, b) => new Date(b.createdTime).getTime() - new Date(a.createdTime).getTime()
  );
  if (sortedNewestFirst.length <= keepCount) {
    return [];
  }
  // Return oldest-first so the 1st/oldest backup is deleted first
  return sortedNewestFirst.slice(keepCount).reverse();
}

/**
 * Automatically prunes older backups on Google Drive beyond `keepCount` (oldest deleted first).
 */
export const pruneOldDriveBackups = async (
  keepCount = MAX_AUTO_DRIVE_BACKUPS,
  token?: string,
  newlyUploadedFile?: DriveBackupFile,
  autoOnly = true
): Promise<number> => {
  let deletedCount = 0;
  try {
    const files = await listDriveBackups(token, { autoOnly });
    const toDelete = selectBackupsToDelete(files, keepCount, newlyUploadedFile);
    for (const f of toDelete) {
      if (isAndroidAppResetRequested()) break;
      try {
        await deleteDriveBackup(f.id, token);
        deletedCount++;
      } catch (e) {
        console.warn(`[GoogleDrive]: Failed to delete old backup ${f.id} (${f.name}) during retention prune:`, e);
      }
    }
  } catch (err) {
    console.warn('[GoogleDrive]: pruneOldDriveBackups warning:', err);
  }
  return deletedCount;
};

/**
 * List encrypted backups created in Google Drive (sorted newest first).
 */
export const listDriveBackups = async (
  token?: string,
  options?: { autoOnly?: boolean }
): Promise<DriveBackupFile[]> => {
  const drive = await createDriveRequest(token);

  const rawQuery = options?.autoOnly
    ? "name contains 'FinSync_Auto_' and name contains 'finsync.enc' and trashed = false"
    : "name contains 'finsync.enc' and trashed = false";
  const query = encodeURIComponent(rawQuery);
  const fields = encodeURIComponent('nextPageToken, files(id, name, createdTime, modifiedTime, size)');

  const allFiles: DriveBackupFile[] = [];
  let pageToken: string | undefined;

  do {
    const pageParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const url = `https://www.googleapis.com/drive/v3/files?q=${query}&fields=${fields}&orderBy=createdTime desc&pageSize=100${pageParam}`;

    const res = await drive.request(url);

    if (!res.ok) {
      const errorText = await res.text();
      if (res.status === 403) {
        throw new Error(`Google Drive permission error (403): Insufficient permission. Please sign out and sign in again to grant Google Drive permissions.`);
      }
      throw new Error(`Failed to list backups from Google Drive (${res.status}): ${errorText}`);
    }

    const data = await res.json();
    drive.assertSession();
    if (Array.isArray(data.files)) {
      allFiles.push(...data.files);
    }
    pageToken = data.nextPageToken;
  } while (pageToken && allFiles.length < 500);

  return allFiles.sort(
    (a, b) => new Date(b.createdTime).getTime() - new Date(a.createdTime).getTime()
  );
};

/**
 * Download an encrypted backup file content from Google Drive by fileId.
 */
export const downloadDriveBackup = async (fileId: string, token?: string): Promise<string> => {
  const drive = await createDriveRequest(token);

  const res = await drive.request('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?alt=media');

  if (!res.ok) {
    const errorText = await res.text();
    if (res.status === 403) {
      throw new Error(`Google Drive permission error (403): Insufficient permission. Please sign out and sign in again to grant Google Drive permissions.`);
    }
    throw new Error(`Failed to download backup from Google Drive (${res.status}): ${errorText}`);
  }

  const content = await res.text();
  drive.assertSession();
  return content;
};

/**
 * Delete an old backup file from Google Drive.
 */
export const deleteDriveBackup = async (fileId: string, token?: string): Promise<void> => {
  const drive = await createDriveRequest(token);

  const res = await drive.request('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId), { method: 'DELETE' });

  if (!res.ok && res.status !== 404) {
    const errorText = await res.text();
    if (res.status === 403) {
      throw new Error(`Google Drive permission error (403): Insufficient permission. Please sign out and sign in again to grant Google Drive permissions.`);
    }
    throw new Error(`Failed to delete backup from Google Drive: ${errorText}`);
  }
  drive.assertSession();
};
