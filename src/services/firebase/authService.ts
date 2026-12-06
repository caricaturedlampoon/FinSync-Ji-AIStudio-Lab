/**
 * FinSync Group Expenses - Authentication Service
 * Strictly uses Firebase Authentication with Google Sign-In.
 * NO Anonymous Auth, NO Guest Accounts, NO Password Auth, NO OTP/SMS.
 * Firebase UID is the permanent, unique user identity throughout FinSync.
 */

import {
  GoogleAuthProvider,
  signInWithCredential,
  signInWithPopup,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  onIdTokenChanged,
  signOut as firebaseSignOut,
  User,
  UserCredential,
  updateProfile,
  Unsubscribe,
} from 'firebase/auth';
import { getFirebaseAuth } from './firebaseConfig';
import { syncRegisteredUserProfile, trackUserSignIn } from './userTracker';
import { getRegistrationBlockReason, getConfirmedRegisteredProfile, validateRegistrationInput } from './userRegistration';
import { clearNativeGoogleCredential, isNativeAndroid, nativeGoogleIdToken } from '../nativeGoogle';
import { clearDriveAccessToken } from '../googleAuthService';

export interface GroupAuthUser {
  uid: string;
  displayName: string;
  email: string | null;
  emailVerified?: boolean;
  photoURL: string | null;
  phoneNumber?: string | null;
  providerData: Array<{ providerId: string }>;
}

/**
 * Convert Firebase User to GroupAuthUser
 */
function toGroupAuthUser(user: User): GroupAuthUser {
  return {
    uid: user.uid,
    displayName: user.displayName || user.email?.split('@')[0] || 'FinSync User',
    email: user.email,
    emailVerified: user.emailVerified,
    photoURL: user.photoURL,
    phoneNumber: user.phoneNumber || null,
    providerData: user.providerData.map((p) => ({ providerId: p.providerId })),
  };
}

export async function verifyGoogleSession(user: User | null | undefined): Promise<User | null> {
  if (!user?.email || !user.emailVerified) return null;
  const token = await user.getIdTokenResult();
  return token.signInProvider === 'google.com' && token.claims.email_verified === true &&
    typeof token.claims.email === 'string' &&
    token.claims.email.trim().toLowerCase() === user.email.trim().toLowerCase() ? user : null;
}

export async function confirmGoogleRegistration(
  uid: string,
  fields: { name: string; mobile: string; legalAccepted: boolean },
) {
  const auth = getFirebaseAuth();
  const user = await verifyGoogleSession(auth?.currentUser);
  if (!user?.email || user.uid !== uid || auth?.currentUser !== user) {
    throw new Error('Sign in with the same verified Google account to complete registration.');
  }
  const result = validateRegistrationInput({ uid, name: fields.name, email: user.email,
    emailVerified: user.emailVerified, mobile: fields.mobile });
  if (!result.normalized) throw new Error(result.error || 'Check your registration details.');
  return syncRegisteredUserProfile({
    uid, displayName: result.normalized.name, email: result.normalized.email, mobile: result.normalized.mobile,
    emailVerified: user.emailVerified, registeredAt: getConfirmedRegisteredProfile(uid, user.email)?.registeredAt,
  }, { requireServerConfirmation: true, legalAccepted: fields.legalAccepted });
}

export async function requireSharedGroupSession(expectedUid?: string): Promise<GroupAuthUser> {
  const auth = getFirebaseAuth();
  const user = await verifyGoogleSession(auth?.currentUser);
  if (!user || auth?.currentUser !== user || (expectedUid && expectedUid !== user.uid)) {
    throw new Error('Sign in with your verified Google account to use shared groups.');
  }
  const account = toGroupAuthUser(user);
  const reason = sharedRegistrationBlockReason(account);
  if (reason) throw new Error(reason);
  return account;
}

export function sharedRegistrationBlockReason(account: GroupAuthUser | null): string | null {
  return getRegistrationBlockReason({
    uid: account?.uid, email: account?.email, emailVerified: account?.emailVerified, name: account?.displayName,
  });
}

/**
 * Get the current authenticated user (if any)
 */
export function getCurrentGroupUser(): GroupAuthUser | null {
  const auth = getFirebaseAuth();
  if (!auth || !auth.currentUser) return null;
  return toGroupAuthUser(auth.currentUser);
}

/**
 * Get the current Firebase UID (or null)
 */
export function getCurrentUID(): string | null {
  const auth = getFirebaseAuth();
  return auth?.currentUser?.uid ?? null;
}

/**
 * Listen to auth state changes (returns unsubscribe function)
 */
export function onGroupAuthStateChanged(
  callback: (user: GroupAuthUser | null) => void
): Unsubscribe | null {
  const auth = getFirebaseAuth();
  if (!auth) {
    callback(null);
    return null;
  }
  let revision = 0;
  const unsubscribe = onIdTokenChanged(auth, (firebaseUser) => {
    const current = ++revision;
    void verifyGoogleSession(firebaseUser).catch(() => null).then(user => {
      if (current === revision && auth.currentUser === firebaseUser) {
        callback(user ? toGroupAuthUser(user) : null);
      }
    });
  });
  return () => { revision++; unsubscribe(); };
}

let pendingGroupAuthSignIn: Promise<User> | null = null;

/**
 * Sign in with Google (Web Popup or Android Capacitor Native Google Auth)
 */
export async function signInGoogleUser(): Promise<User> {
  if (pendingGroupAuthSignIn) {
    return pendingGroupAuthSignIn;
  }

  pendingGroupAuthSignIn = (async () => {
    try {
      const auth = getFirebaseAuth();
      if (!auth) throw new Error('Firebase Auth is not available');

      clearDriveAccessToken();
      let userCredential: UserCredential;

      if (isNativeAndroid()) {
        const credential = GoogleAuthProvider.credential(await nativeGoogleIdToken());
        userCredential = await signInWithCredential(auth, credential);
      } else {
        const provider = new GoogleAuthProvider();
        provider.addScope('email');
        provider.addScope('profile');
        userCredential = await signInWithPopup(auth, provider);
      }

      const user = userCredential.user;
      if (!await verifyGoogleSession(user) || auth.currentUser !== user) {
        throw new Error('Google sign-in did not return a verified session.');
      }

      // Track / provision user profile in Firestore: users/{uid}
      await trackUserSignIn({
        uid: user.uid,
        email: user.email,
        displayName: user.displayName,
        photoURL: user.photoURL,
        emailVerified: user.emailVerified,
        provider: 'google.com',
        isAnonymous: false,
      });

      return user;
    } catch (error: any) {
      const code = String(error?.code || '');
      const msg = String(error?.message || '');
      if (
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        msg.includes('popup-closed-by-user') ||
        msg.includes('cancelled-popup-request')
      ) {
        const cancelErr = new Error('Google sign-in was cancelled. Tap Sign In to try again.') as Error & {
          code?: string;
          isCancelled?: boolean;
        };
        cancelErr.code = code || 'auth/popup-closed-by-user';
        cancelErr.isCancelled = true;
        throw cancelErr;
      }
      throw error;
    } finally {
      pendingGroupAuthSignIn = null;
    }
  })();

  return pendingGroupAuthSignIn;
}

export async function signInWithGoogle(): Promise<GroupAuthUser> {
  return toGroupAuthUser(await signInGoogleUser());
}

export async function reauthenticateGoogleUser(user: User, auth = getFirebaseAuth()): Promise<void> {
  if (auth?.currentUser !== user || !await verifyGoogleSession(user)) {
    throw new Error('Sign in with the Google account you want to delete.');
  }
  if (auth.currentUser !== user) throw new Error('The signed-in account changed.');
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account', login_hint: user.email ?? '' });
  const result = isNativeAndroid()
    ? await reauthenticateWithCredential(user, GoogleAuthProvider.credential(await nativeGoogleIdToken()))
    : await reauthenticateWithPopup(user, provider);
  if (result.user.uid !== user.uid || auth.currentUser !== user || !await verifyGoogleSession(user)) {
    throw new Error('Choose the same Google account to continue.');
  }
}

/**
 * Sign out from Google Group Auth
 */
export async function signOutGroupAuth(): Promise<void> {
  clearDriveAccessToken();
  const auth = getFirebaseAuth();
  if (auth) await firebaseSignOut(auth);
  await clearNativeGoogleCredential().catch(() => {});
}

/**
 * Update display name of current Google user
 */
export async function updateGroupUserDisplayName(displayName: string): Promise<void> {
  const auth = getFirebaseAuth();
  if (!auth?.currentUser) throw new Error('No authenticated user');
  await updateProfile(auth.currentUser, { displayName });
}

/**
 * Wait for Firebase Auth initialization (up to 500ms for fast-path local responsiveness)
 */
export function waitForAuthInit(timeoutMs = 500): Promise<GroupAuthUser | null> {
  const auth = getFirebaseAuth();
  if (!auth) return Promise.resolve(null);
  if (auth.currentUser) {
    return Promise.resolve(toGroupAuthUser(auth.currentUser));
  }

  return new Promise((resolve) => {
    let unsub: Unsubscribe | null = null;
    const timer = setTimeout(() => {
      if (unsub) unsub();
      resolve(getCurrentGroupUser());
    }, timeoutMs);

    unsub = onIdTokenChanged(auth, (firebaseUser) => {
      clearTimeout(timer);
      if (unsub) unsub();
      resolve(firebaseUser ? toGroupAuthUser(firebaseUser) : null);
    });
  });
}

/**
 * Ensure user is authenticated with Google. Returns current GroupAuthUser or throws error.
 */
export async function ensureAuthenticated(): Promise<GroupAuthUser> {
  await waitForAuthInit();
  return requireSharedGroupSession();
}

/**
 * Initialize Firebase Auth on app startup
 */
export async function initFirebaseAuth(): Promise<GroupAuthUser | null> {
  const auth = getFirebaseAuth();
  if (!auth) return null;
  if (auth.currentUser) {
    return toGroupAuthUser(auth.currentUser);
  }
  return waitForAuthInit();
}
