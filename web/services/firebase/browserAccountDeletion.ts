import { GoogleAuthProvider, signInWithPopup, signOut, type Auth, type User } from 'firebase/auth';
import { doc, getDocFromServer } from 'firebase/firestore';
import { getGlobalGroupRepository } from '@src/groupExpenseRepository/indexedDbRepository';
import { executeSequencedGroupClosure } from '@src/groupExpenseRepository/groupDeletion';
import {
  AccountDeletionError, evaluateAccountDeletionEligibility, executeResumableAccountDeletion, loadAccountDeletionJournal,
} from '@src/services/firebase/accountLifecycle';
import { reauthenticateGoogleUser, verifyGoogleSession } from '@src/services/firebase/authService';
import { CLOUD_GROUP_DELETION_ENABLED, confirmSharedGroupClosure } from '@src/services/firebase/cloudGroupDeletion';
import { getFirestoreDB } from '@src/services/firebase/firebaseConfig';
import { stopAccountGroupSyncBridges, stopGroupSyncBridgeNow } from '@src/services/firebase/groupSyncBridge';
import { processOutboxQueue } from '@src/services/firebase/outboxWorker';
import { saveRegisteredProfileCache, validateRegistrationInput, type RegisteredProfileRecord } from '@src/services/firebase/userRegistration';
import { withBrowserAccountDeletion } from './browserAccountDeletionLock';

export type BrowserDeletionAccount = {
  user: User;
  profile: RegisteredProfileRecord | null;
};

const accountKeyFor = (uid: string) => `account:${uid}`;

function assertAccount(auth: Auth, user: User) {
  if (auth.currentUser !== user) {
    throw new AccountDeletionError('not-authenticated', 'The signed-in account changed. Verify the account again to continue.');
  }
}

class NoRegisteredAccount extends Error {}

export async function verifyBrowserDeletionAccount(auth: Auth, user: User): Promise<BrowserDeletionAccount> {
  assertAccount(auth, user);
  if (!await verifyGoogleSession(user)) {
    throw new NoRegisteredAccount('Sign in with the verified Google account registered with FinSync Ji.');
  }
  assertAccount(auth, user);
  const db = getFirestoreDB();
  if (!db) throw new Error('A Firebase connection is required for online account deletion.');
  const snap = await getDocFromServer(doc(db, 'users', user.uid));
  assertAccount(auth, user);
  if (snap.metadata.hasPendingWrites) throw new Error('The FinSync Ji profile is awaiting synchronization. Retry when it is synced.');
  const data = snap.data();
  if (!data && loadAccountDeletionJournal(user.uid)) return { user, profile: null };
  const registration = validateRegistrationInput({
    uid: user.uid, name: data?.displayName, email: data?.email, mobile: data?.mobile, emailVerified: data?.emailVerified,
  });
  if (data?.registrationCompleted !== true || !registration.normalized ||
      registration.normalized.email !== user.email?.trim().toLowerCase()) {
    throw new NoRegisteredAccount('No registered FinSync Ji account was found for this Google account. Choose the account you originally registered or request assistance.');
  }
  const { name, email, mobile } = registration.normalized;
  return {
    user, profile: {
      uid: user.uid, name, email, mobile, emailVerified: true, registrationCompleted: true,
      registeredAt: typeof data.registeredAt === 'string' ? data.registeredAt : '',
    },
  };
}

export async function signInForBrowserDeletion(auth: Auth): Promise<BrowserDeletionAccount> {
  if (auth.currentUser) throw new Error('Sign out before choosing a different Google account.');
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const { user } = await signInWithPopup(auth, provider);
  try {
    return await verifyBrowserDeletionAccount(auth, user);
  } catch (error) {
    // This path never tracks sign-in or provisions a FinSync profile.
    if (error instanceof NoRegisteredAccount && auth.currentUser === user) await signOut(auth);
    throw error;
  }
}

export async function previewBrowserAccountDeletion(auth: Auth, { user }: BrowserDeletionAccount) {
  assertAccount(auth, user);
  const repo = getGlobalGroupRepository();
  const uid = user.uid;
  const accountKey = accountKeyFor(uid);
  repo.setActiveAccountKey(accountKey);
  const eligibility = await evaluateAccountDeletionEligibility({ repo, uid, accountKey });
  assertAccount(auth, user);
  return eligibility;
}

export function browserDeletionErrorMessage(error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  if (code === 'auth/user-mismatch' || code === 'auth/credential-already-in-use') {
    return 'Choose the same Google account shown on this page. Deletion did not continue.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Google verification was cancelled. Retry when you are ready.';
  }
  if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
    return 'Google verification could not open a popup. Allow pop-ups for FinSync Ji or try a supported browser.';
  }
  if (code === 'auth/user-token-expired' || code === 'auth/invalid-user-token' || code === 'auth/user-disabled') {
    return 'This Google session is unavailable. Sign out, then sign in with the same registered account to retry.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'Google verification is unavailable on this domain. Use the official FinSync Ji website or request assistance.';
  }
  if (code === 'auth/network-request-failed' || code === 'unavailable') {
    return 'A reliable connection is required. Reconnect and retry account deletion.';
  }
  return error instanceof Error ? error.message : 'Account deletion could not continue.';
}

export async function deleteBrowserAccount(auth: Auth, account: BrowserDeletionAccount, confirmation: string) {
  const { user, profile } = account;
  const uid = user.uid;
  const accountKey = accountKeyFor(uid);
  return withBrowserAccountDeletion(uid, async () => {
    assertAccount(auth, user);
    const repo = getGlobalGroupRepository();
    const db = getFirestoreDB();
    repo.setActiveAccountKey(accountKey);
    return executeResumableAccountDeletion({
      repo, uid, accountKey, auth, db, confirmation,
      deps: {
        async reauthenticate(currentUser) {
          try { await reauthenticateGoogleUser(currentUser, auth); }
          catch (error) {
            if ((error as { code?: string } | null)?.code === 'auth/requires-recent-login') throw error;
            throw new Error(browserDeletionErrorMessage(error));
          }
          assertAccount(auth, user);
          const journal = loadAccountDeletionJournal(uid);
          if (profile && (!journal || journal.stage === 'eligible')) saveRegisteredProfileCache(profile);
        },
      },
      async completeSharedGroup(groupId) {
        assertAccount(auth, user);
        const journal = await repo.getDeletionJournal(groupId, accountKey);
        if (journal?.status === 'in_progress' && journal.mode === 'remove_ledger') {
          throw new Error('Resume the pending personal-ledger operation in the Android app before deleting your account.');
        }
        assertAccount(auth, user);
        await executeSequencedGroupClosure({
          repo, groupId, mode: 'keep_ledger', accountKey, accountUid: uid, actorUid: uid,
          actor: { localIdentityId: uid, authenticatedUploaderUid: uid, deviceId: 'device_default' },
          cloudDeletionEnabled: CLOUD_GROUP_DELETION_ENABLED,
          async syncGroupOutbox(target) {
            assertAccount(auth, user);
            const result = await processOutboxQueue({ groupId: target, expectedUid: uid });
            if (!result.ok) throw new Error(result.lastError || result.message || 'Final group synchronization did not complete.');
          },
          confirmCloudClosure: CLOUD_GROUP_DELETION_ENABLED ? target => {
            assertAccount(auth, user);
            return confirmSharedGroupClosure(repo, target, uid);
          } : undefined,
          stopSyncBridge: stopGroupSyncBridgeNow,
          async applyPersonalLedgerDeletion({ mode }) {
            assertAccount(auth, user);
            if (mode !== 'keep_ledger') throw new Error('Resume this personal-ledger operation in the Android app.');
          },
        });
      },
      async clearLocalState(targetUid) {
        assertAccount(auth, user);
        if (targetUid !== uid) throw new Error('Browser cleanup requires the original account.');
        // Shared cleanup removes the UID's profile cache and group data. The browser has
        // no personal-ledger store or durable invitation inbox; do not erase other users' data.
        stopAccountGroupSyncBridges(uid);
        repo.setActiveAccountKey('local:user_me');
      },
    });
  });
}
