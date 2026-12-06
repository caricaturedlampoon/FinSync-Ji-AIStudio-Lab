/**
 * GroupExpenseContext - Standalone React Context Provider for Multi-User Group Expenses
 * Decoupled from personal finance AppContext & passbook projections.
 */

import React, { createContext, useContext, useState, useEffect } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { useGroupExpenses, UseGroupExpensesReturn } from '@src/hooks/useGroupExpenses';
import { getGlobalGroupRepository, initializeRepositorySingleton } from '@src/groupExpenseRepository/indexedDbRepository';
import { startOutboxWorker } from '@src/services/firebase/outboxWorker';
import { initFirebase } from '@src/services/firebase/firebaseConfig';
import { firebaseEnvironmentDiagnostic, getRuntimeFirebaseEnvironment } from '@src/services/firebase/firebaseEnvironment';

import { resumePendingDeletionJournals } from '@src/groupExpenseRepository/groupDeletion';
import { CLOUD_GROUP_DELETION_ENABLED, confirmSharedGroupClosure } from '@src/services/firebase/cloudGroupDeletion';
import { stopAccountGroupSyncBridges, stopGroupSyncBridgeNow } from '@src/services/firebase/groupSyncBridge';
import { getCurrentUID, verifyGoogleSession } from '@src/services/firebase/authService';
import { getFirebaseAuth } from '@src/services/firebase/firebaseConfig';
import { clearRegisteredProfileCache, loadRegisteredProfileCache } from '@src/services/firebase/userRegistration';
import { fetchRegisteredUserProfile } from '@src/services/firebase/userTracker';
import { finishBrowserGoogleRedirect } from '../services/firebase/browserGoogleAuth';
import {
  isBrowserAccountDeletionPaused, releaseInterruptedDeletionMarker, subscribeToBrowserAccountDeletion,
} from '../services/firebase/browserAccountDeletionLock';

const GroupExpenseContext = createContext<UseGroupExpensesReturn | null>(null);

export function GroupExpenseProvider({ children }: { children: React.ReactNode }) {
  const [auth] = useState(getFirebaseAuth);
  const [ready, setReady] = useState(!auth);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (!auth) return;
    const update = () => {
      const uid = auth.currentUser?.uid;
      const pause = Boolean(uid && isBrowserAccountDeletionPaused(uid));
      if (uid && pause) stopAccountGroupSyncBridges(uid);
      setPaused(pause);
    };
    const stopChanges = subscribeToBrowserAccountDeletion((uid, completed) => {
      if (completed) clearRegisteredProfileCache(uid);
      if (auth.currentUser?.uid === uid) update();
    });
    const stopAuth = onAuthStateChanged(auth, user => {
      update();
      setReady(true);
      if (user) void releaseInterruptedDeletionMarker(user.uid).catch(() => {});
    });
    return () => { stopChanges(); stopAuth(); };
  }, [auth]);

  if (!ready) return <p role="status" className="p-6">Loading Split Expenses…</p>;
  if (paused) return (
    <main className="mx-auto max-w-lg space-y-3 p-6">
      <h1 className="text-xl font-bold">Account deletion in progress</h1>
      <p>Open account deletion to check your progress or resume after an interruption.</p>
      <a className="font-semibold underline" href="/delete-account?start=1">Open account deletion</a>
    </main>
  );
  return <ActiveGroupExpenseProvider>{children}</ActiveGroupExpenseProvider>;
}

const ActiveGroupExpenseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isMigrated, setIsMigrated] = useState(false);
  const [migrationError, setMigrationError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    let stopWorker: (() => void) | undefined;
    (async () => {
      try {
        const environment = getRuntimeFirebaseEnvironment();
        await initializeRepositorySingleton();
        if (!mounted) return;
        if (!environment.verified) {
          console.info('[FinSync:Firebase]', firebaseEnvironmentDiagnostic(environment), environment.reason);
          if (mounted) setIsMigrated(true);
          return;
        }
        if (!initFirebase()) {
          if (mounted) setMigrationError('Firebase application identity mismatch; cloud synchronization blocked.');
          return;
        }
        void finishBrowserGoogleRedirect().catch(error => {
          console.warn('[FinSync] Google redirect did not complete', error);
        });
        setIsMigrated(true);
        stopWorker = startOutboxWorker();
      } catch (err: any) {
        if (mounted) {
          setMigrationError(err?.message || 'Group storage initialization failed');
        }
      }
    })();
    return () => { mounted = false; stopWorker?.(); };
  }, []);

  const groupExpenses = useGroupExpenses();

  const uid = groupExpenses.groupUser?.uid ?? 'user_me';
  const { isGroupAuthReady, refreshGroups } = groupExpenses;

  useEffect(() => {
    if (!isGroupAuthReady || uid === 'user_me') return;
    let current = true;
    const stillCurrent = () => current && getCurrentUID() === uid && !isBrowserAccountDeletionPaused(uid);
    void verifyGoogleSession(getFirebaseAuth()?.currentUser).then(user => {
      if (user?.uid !== uid || !stillCurrent()) return;
      const profileAtStart = loadRegisteredProfileCache(uid)?.updatedAt;
      return fetchRegisteredUserProfile(uid, () =>
        stillCurrent() && loadRegisteredProfileCache(uid)?.updatedAt === profileAtStart);
    }).catch(error => console.warn('[FinSync] Could not load the registered profile', error));
    return () => { current = false; };
  }, [isGroupAuthReady, uid]);

  useEffect(() => {
    if (!isMigrated || !isGroupAuthReady) return;
    let current = true;
    const repo = getGlobalGroupRepository();
    const accountKey = uid === 'user_me' ? 'local:user_me' : 'account:' + uid;
    const assertAccount = () => {
      if (!current || (getCurrentUID() ?? 'user_me') !== uid || isBrowserAccountDeletionPaused(uid)) {
        throw new Error('Group account changed or account deletion started.');
      }
    };
    void resumePendingDeletionJournals({
      repo, accountKey, actorUid: uid, accountUid: uid === 'user_me' ? undefined : uid,
      confirmCloudClosure: CLOUD_GROUP_DELETION_ENABLED ? groupId => {
        assertAccount();
        return confirmSharedGroupClosure(repo, groupId, uid);
      } : undefined,
      stopSyncBridge: stopGroupSyncBridgeNow,
      applyPersonalLedgerDeletion: async ({ mode }) => {
        assertAccount();
        if (mode === 'remove_ledger') throw new Error('Resume this personal-ledger operation in the Android app.');
      },
    }).then(resumed => {
      if (current && resumed.length) return refreshGroups();
    }).catch(error => console.warn('[FinSync] Group deletion recovery failed', error));
    return () => { current = false; };
  }, [isMigrated, isGroupAuthReady, uid, refreshGroups]);

  return (
    <GroupExpenseContext.Provider value={{ ...groupExpenses, isMigrated, migrationError }}>
      {children}
    </GroupExpenseContext.Provider>
  );
};

export function useGroupExpenseContext(): UseGroupExpensesReturn {
  const ctx = useContext(GroupExpenseContext);
  if (!ctx) {
    throw new Error('useGroupExpenseContext must be used within GroupExpenseProvider');
  }
  return ctx;
}
