/**
 * Registered Identity Management for FinSync Ji
 *
 * Firebase Auth UID is the sole authoritative registered identity.
 * Complete registration requires:
 *  - display name
 *  - verified Google email
 *  - mandatory 10-digit Indian mobile string (no OTP, no country-code input)
 *
 * Duplicate mobile numbers are permitted and disambiguated via verified email.
 * One registered profile is maintained per UID and cached locally under UID-scoped key.
 */

import type { UserProfile } from '../../types';
import { INDIAN_MOBILE_REGEX, isValidIndianMobile } from '../../utils/phoneUtils';

export interface RegisteredProfileRecord {
  uid: string;
  name: string;
  email: string;
  mobile: string; // strict 10-digit Indian mobile string
  emailVerified: boolean;
  registrationCompleted: boolean;
  registeredAt: string;
  updatedAt?: string;
}

export interface RegistrationValidationResult {
  valid: boolean;
  error?: string;
  normalized?: {
    uid: string;
    name: string;
    email: string;
    mobile: string;
  };
}

const CACHE_KEY_PREFIX = 'finsync_registered_profile_v1:';
const memoryProfileCache = new Map<string, RegisteredProfileRecord>();

function normalizeEmail(email?: string | null): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function cacheKeyForUid(uid: string): string {
  return `${CACHE_KEY_PREFIX}${uid}`;
}

/**
 * Validate complete registration input (no OTP, no country code input).
 */
export function validateRegistrationInput(input: {
  uid?: string | null;
  name?: string | null;
  email?: string | null;
  mobile?: string | null;
  emailVerified?: boolean | null;
}): RegistrationValidationResult {
  const uid = typeof input.uid === 'string' ? input.uid.trim() : '';
  if (!uid || uid === 'user_me') {
    return {
      valid: false,
      error: 'Please sign in with Google before completing registration.',
    };
  }

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 100) {
    return {
      valid: false,
      error: 'Please enter a valid full name (1 to 100 characters).',
    };
  }

  const email = normalizeEmail(input.email);
  if (!email || !email.includes('@')) {
    return {
      valid: false,
      error: 'A verified Google email address is required.',
    };
  }

  if (input.emailVerified === false) {
    return {
      valid: false,
      error: 'Your Google email address must be verified before using shared groups.',
    };
  }

  const rawMobile = typeof input.mobile === 'string' ? input.mobile.trim() : '';
  if (!rawMobile) {
    return {
      valid: false,
      error: 'Please enter your 10-digit Indian mobile number.',
    };
  }

  if (!INDIAN_MOBILE_REGEX.test(rawMobile)) {
    return {
      valid: false,
      error: 'Enter a valid 10-digit Indian mobile number (digits 6-9 start, no +91 or 0).',
    };
  }

  return {
    valid: true,
    normalized: {
      uid,
      name,
      email,
      mobile: rawMobile,
    },
  };
}

/**
 * Save a single registered profile record locally, keyed strictly by Firebase UID.
 */
export function saveRegisteredProfileCache(record: RegisteredProfileRecord): void {
  const uid = record.uid?.trim();
  if (!uid || uid === 'user_me') return;
  const cleanRecord: RegisteredProfileRecord = {
    uid,
    name: record.name.trim(),
    email: normalizeEmail(record.email),
    mobile: isValidIndianMobile(record.mobile) ? record.mobile.trim() : '',
    emailVerified: Boolean(record.emailVerified),
    registrationCompleted:
      Boolean(record.registrationCompleted) &&
      Boolean(record.name.trim()) &&
      Boolean(normalizeEmail(record.email)) &&
      Boolean(record.emailVerified) &&
      isValidIndianMobile(record.mobile),
    registeredAt: record.registeredAt || new Date().toISOString(),
    updatedAt: record.updatedAt || new Date().toISOString(),
  };

  memoryProfileCache.set(uid, cleanRecord);

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(cacheKeyForUid(uid), JSON.stringify(cleanRecord));
    }
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('finsync:profile-registration-updated', { detail: { uid } }));
    }
  } catch {
    // Non-fatal in private mode or constrained WebViews
  }
}

/**
 * Load the locally cached registered profile for a Firebase UID.
 */
export function loadRegisteredProfileCache(uid?: string | null): RegisteredProfileRecord | null {
  const trimmed = typeof uid === 'string' ? uid.trim() : '';
  if (!trimmed || trimmed === 'user_me') return null;

  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(cacheKeyForUid(trimmed));
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<RegisteredProfileRecord>;
        if (parsed && parsed.uid === trimmed) {
          const normalized: RegisteredProfileRecord = {
            uid: trimmed,
            name: typeof parsed.name === 'string' ? parsed.name.trim() : '',
            email: normalizeEmail(parsed.email),
            mobile: isValidIndianMobile(parsed.mobile) ? parsed.mobile!.trim() : '',
            emailVerified: parsed.emailVerified !== false && Boolean(parsed.email),
            registrationCompleted:
              Boolean(parsed.registrationCompleted) &&
              Boolean(parsed.name?.trim()) &&
              Boolean(normalizeEmail(parsed.email)) &&
              parsed.emailVerified !== false &&
              isValidIndianMobile(parsed.mobile),
            registeredAt: parsed.registeredAt || '',
            updatedAt: parsed.updatedAt,
          };
          memoryProfileCache.set(trimmed, normalized);
          return normalized;
        }
      }
    }
  } catch {
    // Fall back to in-memory cache
  }

  return memoryProfileCache.get(trimmed) ?? null;
}

export function getConfirmedRegisteredProfile(uid?: string | null, email?: string | null): RegisteredProfileRecord | null {
  const profile = loadRegisteredProfileCache(uid);
  return profile?.registrationCompleted && profile.email === normalizeEmail(email) ? profile : null;
}

/**
 * Clear a UID-scoped local cache record (used in tests or explicit cache reset).
 */
export function clearRegisteredProfileCache(uid?: string | null, options?: { requireStorageRemoval?: boolean }): void {
  const trimmed = typeof uid === 'string' ? uid.trim() : '';
  if (!trimmed) {
    memoryProfileCache.clear();
    return;
  }
  memoryProfileCache.delete(trimmed);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(cacheKeyForUid(trimmed));
    }
  } catch (error) {
    if (options?.requireStorageRemoval) throw error;
  }
}

/**
 * Check whether an authenticated Firebase user has completed registered identity setup.
 * Combines explicit profile values (if provided) with the UID-scoped local cache.
 */
export function isRegisteredIdentityComplete(params: {
  uid?: string | null;
  email?: string | null;
  emailVerified?: boolean | null;
  name?: string | null;
  profile?: Partial<UserProfile> | RegisteredProfileRecord | null;
}): boolean {
  const uid = typeof params.uid === 'string' ? params.uid.trim() : '';
  if (!uid || uid === 'user_me') return false;

  const cached = loadRegisteredProfileCache(uid);
  const email = normalizeEmail(params.email || params.profile?.email || cached?.email);
  if (!email || !email.includes('@') || !cached?.registrationCompleted || cached.email !== email) return false;

  const emailVerified =
    params.emailVerified !== undefined && params.emailVerified !== null
      ? Boolean(params.emailVerified)
      : params.profile?.emailVerified !== undefined
      ? Boolean(params.profile.emailVerified)
      : Boolean(cached?.emailVerified);
  if (!emailVerified) return false;

  const name = (
    params.profile?.name ||
    params.name ||
    cached?.name ||
    ''
  ).trim();
  if (!name) return false;

  const mobile = (
    params.profile?.mobile ||
    cached?.mobile ||
    ''
  ).trim();
  if (!isValidIndianMobile(mobile)) return false;

  return true;
}

/**
 * Return a human-readable registration block reason for shared-group actions, or null if complete.
 */
export function getRegistrationBlockReason(params: {
  uid?: string | null;
  email?: string | null;
  emailVerified?: boolean | null;
  name?: string | null;
  profile?: Partial<UserProfile> | RegisteredProfileRecord | null;
}): string | null {
  const uid = typeof params.uid === 'string' ? params.uid.trim() : '';
  if (!uid || uid === 'user_me') {
    return 'Sign in with Google and complete your profile registration (name, verified email, and 10-digit Indian mobile) to use shared groups.';
  }

  const cached = loadRegisteredProfileCache(uid);
  const email = normalizeEmail(params.email || params.profile?.email || cached?.email);
  if (!email) {
    return 'A verified Google email address is required to use shared groups.';
  }

  const emailVerified =
    params.emailVerified !== undefined && params.emailVerified !== null
      ? Boolean(params.emailVerified)
      : params.profile?.emailVerified !== undefined
      ? Boolean(params.profile.emailVerified)
      : Boolean(cached?.emailVerified);
  if (!emailVerified) {
    return 'Your Google email must be verified before participating in shared groups.';
  }

  const name = (params.profile?.name || params.name || cached?.name || '').trim();
  if (!name) {
    return 'Complete your display name in Profile before using shared groups.';
  }

  const mobile = (params.profile?.mobile || cached?.mobile || '').trim();
  if (!isValidIndianMobile(mobile)) {
    return 'Add your 10-digit Indian mobile number in Profile to finish registration before using shared groups.';
  }

  if (!cached?.registrationCompleted || cached.email !== email) {
    return 'Complete registration in Profile for the current Google account.';
  }
  return null;
}

export interface MobileAmbiguityCandidate {
  uid?: string;
  email?: string | null;
  mobile?: string | null;
  name?: string;
}

export type DuplicateMobileResolution<T extends MobileAmbiguityCandidate> =
  | { status: 'resolved'; match: T; reason: 'uid' | 'verified_email' | 'unique_mobile' }
  | { status: 'ambiguous'; candidates: T[]; reason: 'duplicate_mobile_requires_verified_email' }
  | { status: 'none'; reason: 'not_found' };

/**
 * Permit duplicate mobile numbers across contacts/profiles and resolve ambiguity
 * deterministically using verified email (or exact UID when already known).
 */
export function resolveDuplicateMobileAmbiguity<T extends MobileAmbiguityCandidate>(
  candidates: readonly T[],
  verifiedEmail?: string | null,
  preferredUid?: string | null,
): DuplicateMobileResolution<T> {
  if (!candidates.length) {
    return { status: 'none', reason: 'not_found' };
  }

  const cleanUid = typeof preferredUid === 'string' ? preferredUid.trim() : '';
  if (cleanUid) {
    const uidMatch = candidates.find((c) => c.uid === cleanUid);
    if (uidMatch) {
      return { status: 'resolved', match: uidMatch, reason: 'uid' };
    }
  }

  const cleanEmail = normalizeEmail(verifiedEmail);
  if (cleanEmail) {
    const emailMatches = candidates.filter((c) => normalizeEmail(c.email) === cleanEmail);
    if (emailMatches.length === 1) {
      return { status: 'resolved', match: emailMatches[0], reason: 'verified_email' };
    }
  }

  if (candidates.length === 1) {
    return { status: 'resolved', match: candidates[0], reason: 'unique_mobile' };
  }

  return {
    status: 'ambiguous',
    candidates: [...candidates],
    reason: 'duplicate_mobile_requires_verified_email',
  };
}
