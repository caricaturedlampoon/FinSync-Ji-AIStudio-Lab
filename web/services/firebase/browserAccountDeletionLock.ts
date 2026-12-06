import { isAccountDeletionInProgress, loadAccountDeletionJournal } from '@src/services/firebase/accountLifecycle';

const prefix = 'finsync_web_account_deletion:';
const journalPrefix = 'finsync_account_deletion_journal:';
const changeEvent = 'finsync:browser-account-deletion-changed';
const completed = new Set<string>();

function marker(uid: string) {
  try { return localStorage.getItem(prefix + uid); } catch { return null; }
}

export function isBrowserAccountDeletionPaused(uid: string): boolean {
  return completed.has(uid) || Boolean(marker(uid)) || isAccountDeletionInProgress(uid);
}

export function subscribeToBrowserAccountDeletion(onChange: (uid: string, completed?: boolean) => void) {
  const onLocal = (event: Event) => onChange((event as CustomEvent<string>).detail);
  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith(prefix)) {
      const uid = event.key.slice(prefix.length);
      if (event.newValue === 'completed') completed.add(uid);
      onChange(uid, event.newValue === 'completed');
    } else if (event.key?.startsWith(journalPrefix)) {
      onChange(event.key.slice(journalPrefix.length));
    }
  };
  window.addEventListener(changeEvent, onLocal);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(changeEvent, onLocal);
    window.removeEventListener('storage', onStorage);
  };
}

function notify(uid: string) {
  window.dispatchEvent(new CustomEvent(changeEvent, { detail: uid }));
}

export function browserCanCoordinateAccountDeletion() {
  return typeof navigator !== 'undefined' && Boolean(navigator.locks);
}

export async function releaseInterruptedDeletionMarker(uid: string) {
  if (!marker(uid) || !browserCanCoordinateAccountDeletion()) return;
  // A crashed tab loses its Web Lock. The shared journal still controls whether work can resume.
  await navigator.locks.request(prefix + uid, { ifAvailable: true }, lock => {
    if (lock) {
      if (marker(uid) === 'completed') completed.add(uid);
      localStorage.removeItem(prefix + uid);
      notify(uid);
    }
  });
}

export async function withBrowserProfileWrite<T>(uid: string, write: () => Promise<T>): Promise<T> {
  const guardedWrite = () => {
    // Even an early journal can mean the profile delete succeeded just before a crash.
    if (isBrowserAccountDeletionPaused(uid) || loadAccountDeletionJournal(uid)) {
      throw new Error('Open Delete My Account to finish account deletion before updating this profile.');
    }
    return write();
  };
  if (!browserCanCoordinateAccountDeletion()) return guardedWrite();
  return navigator.locks.request(prefix + uid, { ifAvailable: true }, lock => {
    if (!lock) throw new Error('This account is busy in another tab. Try again when the operation finishes.');
    return guardedWrite();
  });
}

export async function withBrowserAccountDeletion<T extends { stage: 'completed' }>(
  uid: string,
  run: () => Promise<T>,
): Promise<T> {
  if (!browserCanCoordinateAccountDeletion()) {
    throw new Error('Use a browser with cross-tab locking on a secure connection, or request deletion assistance.');
  }
  return navigator.locks.request(prefix + uid, { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('An account operation is already running. Wait for it to finish in the other window.');
    if (completed.has(uid)) throw new Error('This FinSync Ji account has already been deleted.');
    const key = prefix + uid;
    localStorage.setItem(key, 'running');
    notify(uid);
    try {
      const result = await run();
      completed.add(uid);
      // Notify stale tabs before removing the temporary marker. Keep only an in-memory guard.
      try { localStorage.setItem(key, 'completed'); } catch { /* Auth deletion already succeeded. */ }
      return result;
    } finally {
      try { localStorage.removeItem(key); } catch { /* Recovery can remove it when storage is available. */ }
      notify(uid);
    }
  });
}
