/**
 * FinSync User Tracker & Registered Profile Provisioning
 * Manages Google authenticated user profiles stored at: users/{uid}
 *
 * One registered profile per Firebase Auth UID, containing:
 * - uid (authoritative identity)
 * - displayName
 * - email (verified Google email)
 * - emailVerified
 * - mobile (mandatory 10-digit Indian mobile string without country code)
 * - registrationCompleted
 * - registeredAt
 */

import { doc, setDoc, getDoc, serverTimestamp } from 'firebase/firestore';
import { getFirebaseAuth, getFirestoreDB } from './firebaseConfig';
import { isValidIndianMobile } from '../../utils/phoneUtils';
import {
  getConfirmedRegisteredProfile,
  loadRegisteredProfileCache,
  validateRegistrationInput,
  saveRegisteredProfileCache,
  type RegisteredProfileRecord,
} from './userRegistration';

const USERS_COLLECTION = 'users';

export interface TrackedUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  phoneNumber?: string | null;
  mobile?: string | null;
  emailVerified?: boolean;
  registrationCompleted?: boolean;
  registeredAt?: any;
  provider: string; // 'google.com'
  isAnonymous: boolean;
  createdAt: any;
  lastSignInAt: any;
  signInCount: number;
  accountStatus: string;
  platform: string;
}

/**
 * Track and provision Google User Profile in Firestore (users/{uid})
 * and hydrate local UID-scoped registration cache.
 */
export async function trackUserSignIn(params: {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL?: string | null;
  phoneNumber?: string | null;
  emailVerified?: boolean;
  mobile?: string | null;
  provider?: string;
  isAnonymous?: boolean;
}): Promise<RegisteredProfileRecord | null> {
  const cached = loadRegisteredProfileCache(params.uid);
  try {
    const db = getFirestoreDB();
    if (!db) return cached;

    const userRef = doc(db, USERS_COLLECTION, params.uid);
    const existing = await getDoc(userRef);

    const isNative =
      typeof (window as any)?.Capacitor !== 'undefined' &&
      Boolean((window as any)?.Capacitor?.isNativePlatform?.());

    const existingData = existing.exists() ? existing.data() : {};
    const resolvedEmail = (params.email || existingData.email || '').trim().toLowerCase();
    const resolvedDisplayName = (params.displayName || existingData.displayName || '').trim();
    const rawMobile = (params.mobile || existingData.mobile || cached?.mobile || '').trim();
    const validMobile = isValidIndianMobile(rawMobile) ? rawMobile : '';
    const resolvedEmailVerified = params.emailVerified ?? existingData.emailVerified ?? Boolean(resolvedEmail);
    const isComplete = Boolean(
      existingData.registrationCompleted === true && !existing.metadata.hasPendingWrites &&
        existingData.email?.trim().toLowerCase() === resolvedEmail &&
        resolvedDisplayName && resolvedEmail && resolvedEmailVerified && validMobile,
    );
    const resolvedRegisteredAt = isComplete && typeof existingData.registeredAt === 'string'
      ? existingData.registeredAt : '';

    if (existing.exists()) {
      await setDoc(
        userRef,
        {
          uid: params.uid,
          email: resolvedEmail || null,
          emailVerified: resolvedEmailVerified,
          displayName: resolvedDisplayName || null,
          photoURL: params.photoURL || existingData.photoURL || null,
          phoneNumber: params.phoneNumber || existingData.phoneNumber || null,
          mobile: validMobile || existingData.mobile || null,
          provider: 'google.com',
          isAnonymous: false,
          lastSignInAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          signInCount: (existingData.signInCount || 0) + 1,
          accountStatus: 'active',
          platform: isNative ? 'android' : 'web',
        },
        { merge: true },
      );
    } else {
      await setDoc(userRef, {
        uid: params.uid,
        email: resolvedEmail || null,
        emailVerified: resolvedEmailVerified,
        displayName: resolvedDisplayName || null,
        photoURL: params.photoURL || null,
        phoneNumber: params.phoneNumber || null,
        mobile: validMobile || null,
        provider: 'google.com',
        isAnonymous: false,
        createdAt: serverTimestamp(),
        lastSignInAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        signInCount: 1,
        accountStatus: 'active',
        platform: isNative ? 'android' : 'web',
      }, { merge: true });
    }

    if (resolvedEmail) {
      const latest = loadRegisteredProfileCache(params.uid);
      if (latest?.registrationCompleted && latest.email === resolvedEmail &&
          (existing.metadata.hasPendingWrites || latest.updatedAt !== cached?.updatedAt)) return latest;
      const record: RegisteredProfileRecord = {
        uid: params.uid,
        name: resolvedDisplayName || resolvedEmail.split('@')[0],
        email: resolvedEmail,
        mobile: validMobile,
        emailVerified: Boolean(resolvedEmailVerified),
        registrationCompleted: isComplete,
        registeredAt: resolvedRegisteredAt,
        updatedAt: new Date().toISOString(),
      };
      saveRegisteredProfileCache(record);
      return record;
    }

    return cached;
  } catch (err) {
    console.warn('[UserTracker] Non-critical user profile sync warning:', err);
    return cached;
  }
}

/**
 * Targeted single-document read for the signed-in user's registered profile (users/{uid}).
 */
export async function fetchRegisteredUserProfile(uid: string, canCache = () => true): Promise<RegisteredProfileRecord | null> {
  const cached = loadRegisteredProfileCache(uid);
  try {
    const db = getFirestoreDB();
    if (!db || !uid) return cached;

    const snap = await getDoc(doc(db, USERS_COLLECTION, uid));
    if (!snap.exists()) return cached;

    const data = snap.data();
    const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : (cached?.email || '');
    const name = typeof data.displayName === 'string' ? data.displayName.trim() : (cached?.name || '');
    const mobileRaw = typeof data.mobile === 'string' ? data.mobile.trim() : (cached?.mobile || '');
    const mobile = isValidIndianMobile(mobileRaw) ? mobileRaw : '';
    const emailVerified = data.emailVerified !== false && Boolean(email);
    const registrationCompleted = Boolean(name && email && emailVerified && mobile &&
      (snap.metadata.hasPendingWrites
        ? cached?.registrationCompleted && cached.email === email
        : data.registrationCompleted === true));

    const record: RegisteredProfileRecord = {
      uid,
      name,
      email,
      mobile,
      emailVerified,
      registrationCompleted,
      registeredAt:
        typeof data.registeredAt === 'string' && data.registeredAt
          ? data.registeredAt
          : cached?.registeredAt || '',
      updatedAt: new Date().toISOString(),
    };
    if (canCache()) saveRegisteredProfileCache(record);
    return record;
  } catch {
    return cached;
  }
}

/**
 * Persist completed or updated registered identity fields for the current authenticated UID.
 */
export async function syncRegisteredUserProfile(params: {
  uid: string;
  displayName: string;
  email: string;
  mobile: string;
  emailVerified: boolean;
  registeredAt?: string;
}, options?: { requireServerConfirmation?: boolean; legalAccepted?: boolean }): Promise<RegisteredProfileRecord> {
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanName = params.displayName.trim();
  const cleanMobile = params.mobile.trim();
  const validMobile = isValidIndianMobile(cleanMobile) ? cleanMobile : '';
  const confirmed = getConfirmedRegisteredProfile(params.uid, cleanEmail);
  if (!confirmed && options?.legalAccepted !== true) {
    throw new Error('Agree to the Terms of Service and acknowledge the Privacy Policy to complete registration.');
  }
  const requireServerConfirmation = !confirmed || options?.requireServerConfirmation === true;
  const isComplete = validateRegistrationInput({
    uid: params.uid, name: cleanName, email: cleanEmail, mobile: validMobile, emailVerified: params.emailVerified,
  }).valid;
  const nowIso = new Date().toISOString();
  const registeredAt = params.registeredAt || (isComplete ? nowIso : '');

  const record: RegisteredProfileRecord = {
    uid: params.uid,
    name: cleanName,
    email: cleanEmail,
    mobile: validMobile,
    emailVerified: Boolean(params.emailVerified),
    registrationCompleted: isComplete,
    registeredAt,
    updatedAt: nowIso,
  };
  const auth = requireServerConfirmation ? getFirebaseAuth() : null;
  const user = auth?.currentUser;
  if (requireServerConfirmation && (!isComplete || user?.uid !== params.uid ||
      user.email?.trim().toLowerCase() !== cleanEmail || !user.emailVerified)) {
    throw new Error('Sign in with the same verified Google account to complete registration.');
  }
  if (!requireServerConfirmation) saveRegisteredProfileCache(record);

  try {
    const db = getFirestoreDB();
    if (!db && requireServerConfirmation) throw new Error('Connect to Firebase to complete registration.');
    if (db && params.uid) {
      await setDoc(
        doc(db, USERS_COLLECTION, params.uid),
        {
          uid: params.uid,
          displayName: cleanName,
          email: cleanEmail,
          emailVerified: Boolean(params.emailVerified),
          mobile: validMobile || null,
          registrationCompleted: isComplete,
          registeredAt: registeredAt || null,
          accountStatus: 'active',
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
    }
  } catch (err) {
    if (requireServerConfirmation) throw err;
    console.warn('[UserTracker] Failed to persist registered profile to Firestore (cached locally):', err);
  }

  if (requireServerConfirmation) {
    if (auth?.currentUser !== user) throw new Error('The signed-in account changed before registration completed.');
    saveRegisteredProfileCache(record);
  }
  return record;
}
