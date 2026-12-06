/**
 * Member Discovery Service (FinSync Ji - Firebase Spark Safe)
 *
 * Spark Architecture & Privacy Constraints:
 * - GLOBAL_USER_DIRECTORY_DISCOVERY_ENABLED stays FALSE on Firebase Spark without Cloud Functions.
 *   Unauthenticated or unrestricted reads on `users/*` would expose user PII and allow user enumeration.
 *   Hashing emails or 10-digit Indian mobile numbers client-side provides NO meaningful privacy protection
 *   (the 10-digit Indian mobile space ~4e9 numbers is trivially brute-forceable offline).
 * - Instead, exact registered-member discovery operates strictly over:
 *   1) Cached local Debt contacts (`debts`)
 *   2) Authorized shared-group member records (`GroupMember`) visible to co-members
 * - Duplicate mobile numbers are permitted and disambiguated deterministically via verified email.
 * - Unverified mobile numbers NEVER authorize membership or prove identity.
 */

import type { Debt } from '../../types';
import type { GroupMember } from '../../types/groupExpense';
import { normalizeIndianMobile } from '../../utils/phoneUtils';
import { resolveDuplicateMobileAmbiguity } from './userRegistration';

/**
 * Disabled on Firebase Spark: no Cloud Functions backend exists to perform authenticated,
 * rate-limited, exact-match directory lookup without exposing `users/*` or brute-forceable hashes.
 */
export const GLOBAL_USER_DIRECTORY_DISCOVERY_ENABLED = false as const;

export const GLOBAL_DIRECTORY_LIMITATION_REASON =
  'Arbitrary global user directory lookup is disabled on Firebase Spark because there are no Cloud Functions to enforce rate-limited, privacy-preserving exact lookup, and client-side email/mobile hashing does not protect low-entropy 10-digit mobile numbers.';

export interface DiscoveredMemberCandidate {
  uid?: string;
  memberId?: string;
  debtId?: string;
  displayName: string;
  email?: string;
  mobile?: string;
  source: 'shared_group' | 'local_contact';
  hasConfirmedUid: boolean;
}

export type MemberDiscoveryResult =
  | {
      status: 'matched';
      queryType: 'email' | 'mobile';
      candidate: DiscoveredMemberCandidate;
    }
  | {
      status: 'ambiguous';
      queryType: 'mobile';
      candidates: DiscoveredMemberCandidate[];
      message: string;
    }
  | {
      status: 'not_found';
      queryType: 'email' | 'mobile' | 'unknown';
      globalDirectoryDisabled: boolean;
      message: string;
    };

/**
 * Discover registered or known members using an exact email or 10-digit Indian mobile match
 * across authorized shared-group member records and cached local contacts (zero extra Firestore reads).
 */
export function discoverRegisteredMemberExact(params: {
  query: string;
  verifiedEmailHint?: string | null;
  contacts: readonly Debt[];
  members: readonly GroupMember[];
  excludeUid?: string | null;
}): MemberDiscoveryResult {
  const rawQuery = params.query.trim();
  if (!rawQuery) {
    return {
      status: 'not_found',
      queryType: 'unknown',
      globalDirectoryDisabled: !GLOBAL_USER_DIRECTORY_DISCOVERY_ENABLED,
      message: 'Enter an exact email address or 10-digit mobile number to search.',
    };
  }

  const isEmailQuery = rawQuery.includes('@');
  const normalizedEmail = isEmailQuery ? rawQuery.toLowerCase() : '';
  const normalizedMobile = !isEmailQuery ? normalizeIndianMobile(rawQuery) : '';
  const queryType: 'email' | 'mobile' | 'unknown' = isEmailQuery
    ? 'email'
    : normalizedMobile
    ? 'mobile'
    : 'unknown';

  if (queryType === 'unknown') {
    return {
      status: 'not_found',
      queryType: 'unknown',
      globalDirectoryDisabled: !GLOBAL_USER_DIRECTORY_DISCOVERY_ENABLED,
      message: 'Enter a complete email address or 10-digit Indian mobile number.',
    };
  }

  const candidatesByIdentity = new Map<string, DiscoveredMemberCandidate>();

  const registerCandidate = (candidate: DiscoveredMemberCandidate) => {
    if (params.excludeUid && candidate.uid && candidate.uid === params.excludeUid) {
      return;
    }
    const key = candidate.uid
      ? `uid:${candidate.uid}`
      : candidate.email
      ? `email:${candidate.email}`
      : candidate.debtId
      ? `debt:${candidate.debtId}`
      : `member:${candidate.memberId || candidate.displayName}`;

    const existing = candidatesByIdentity.get(key);
    if (!existing) {
      candidatesByIdentity.set(key, candidate);
      return;
    }
    // Prefer authorized shared-group record over local-only metadata while merging missing fields
    candidatesByIdentity.set(key, {
      ...existing,
      ...candidate,
      uid: existing.uid || candidate.uid,
      email: existing.email || candidate.email,
      mobile: existing.mobile || candidate.mobile,
      debtId: existing.debtId || candidate.debtId,
      memberId: existing.memberId || candidate.memberId,
      hasConfirmedUid: existing.hasConfirmedUid || candidate.hasConfirmedUid,
      source: existing.source === 'shared_group' ? 'shared_group' : candidate.source,
    });
  };

  for (const member of params.members) {
    if (!member) continue;
    const memberEmail = member.email?.trim().toLowerCase() || undefined;
    const memberMobile = normalizeIndianMobile(member.phone) || undefined;
    const memberUid =
      member.uid && member.uid !== 'user_me' ? member.uid.trim() : undefined;

    const matches =
      queryType === 'email'
        ? Boolean(memberEmail && memberEmail === normalizedEmail)
        : Boolean(memberMobile && memberMobile === normalizedMobile);

    if (!matches) continue;
    registerCandidate({
      uid: memberUid,
      memberId: member.memberId,
      displayName: member.displayName,
      email: memberEmail,
      mobile: memberMobile,
      source: 'shared_group',
      hasConfirmedUid: Boolean(memberUid),
    });
  }

  for (const debt of params.contacts) {
    if (!debt || debt.isArchived) continue;
    const debtEmail = debt.email?.trim().toLowerCase() || undefined;
    const debtMobile = normalizeIndianMobile(debt.phone) || undefined;
    const debtUid =
      debt.linkedUid && debt.linkedUid !== 'user_me'
        ? debt.linkedUid.trim()
        : undefined;

    const matches =
      queryType === 'email'
        ? Boolean(debtEmail && debtEmail === normalizedEmail)
        : Boolean(debtMobile && debtMobile === normalizedMobile);

    if (!matches) continue;
    registerCandidate({
      uid: debtUid,
      debtId: debt.id,
      displayName: debt.personName,
      email: debtEmail,
      mobile: debtMobile,
      source: 'local_contact',
      hasConfirmedUid: Boolean(debtUid),
    });
  }

  const allCandidates = Array.from(candidatesByIdentity.values());
  if (allCandidates.length === 0) {
    return {
      status: 'not_found',
      queryType,
      globalDirectoryDisabled: !GLOBAL_USER_DIRECTORY_DISCOVERY_ENABLED,
      message:
        'No matching contact or co-member was found locally. Global directory search is disabled on Spark to protect user privacy — add the member and share your group invite link or code.',
    };
  }

  if (queryType === 'email') {
    const confirmedMatch = allCandidates.find((c) => c.hasConfirmedUid) || allCandidates[0];
    return {
      status: 'matched',
      queryType: 'email',
      candidate: confirmedMatch,
    };
  }

  const resolution = resolveDuplicateMobileAmbiguity(
    allCandidates.map((c) => ({ ...c, name: c.displayName })),
    params.verifiedEmailHint,
  );

  if (resolution.status === 'resolved') {
    return {
      status: 'matched',
      queryType: 'mobile',
      candidate: resolution.match,
    };
  }

  return {
    status: 'ambiguous',
    queryType: 'mobile',
    candidates: allCandidates,
    message:
      'Multiple contacts share this 10-digit mobile number. Select the verified email address to disambiguate.',
  };
}
