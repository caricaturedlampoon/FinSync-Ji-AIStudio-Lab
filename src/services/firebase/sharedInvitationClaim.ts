import type { GroupInvitation, SharedInvitationClaim, SharedGroup } from '../../types/groupExpense';
import type { GroupExpenseRepository } from '../../groupExpenseRepository/repository';
import { persistDiscoveredGroup } from '../../hooks/groupExpenseUiRepository';

export type SharedInviteResult = { status: 'joined'; groupId: string; groupName: string };

export interface InvitationClaimTransaction {
  readInvitation(): Promise<GroupInvitation | undefined>;
  readClaim(groupId: string): Promise<SharedInvitationClaim | undefined>;
  completeClaim(claim: SharedInvitationClaim, groupName: string, priorExists?: boolean): void;
}

export function validInvitationToken(token: string): boolean {
  return /^[A-Za-z0-9]{20,64}$/.test(token);
}

export function validateSharedInvitation(invite: GroupInvitation | undefined, token: string): GroupInvitation {
  if (!invite || invite.protocolVersion !== 2 || invite.token !== token ||
      !invite.groupId || invite.groupId.includes('/') || !invite.slots || !Number.isSafeInteger(invite.expiresAt)) {
    throw new Error('This invitation is invalid or uses an older format. Ask the group creator for a new link.');
  }
  return invite;
}

export function checkActiveInvitation(invite: GroupInvitation, now: number): void {
  if (invite.status !== 'active') throw new Error('This invitation is no longer active.');
  if (invite.expiresAt <= now) throw new Error('This invitation has expired.');
}

export function selectInvitationSlot(slots: Record<string, string>, displayName: string): string {
  const entries = Object.entries(slots);
  if (entries.length === 1) return entries[0][0];
  const normalized = displayName.trim().toLowerCase();
  const matches = normalized ? entries.filter(([, label]) => label.trim().toLowerCase() === normalized) : [];
  return matches.length === 1 ? matches[0][0] : '';
}

export async function hashNormalizedEmail(email: string | null | undefined): Promise<string> {
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalized) return '';
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Secure email hashing is unavailable in this runtime.');
  const bytes = new TextEncoder().encode(normalized);
  const digest = await subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Matches a pending slot on a shared link/code ONLY when its hashed assigned email matches
 * the SHA-256 hash of the signed-in user's verified Google email. Never matches by displayName.
 */
export function selectEmailMatchedConstantJoinSlot(
  slots: Record<string, string> | undefined,
  emailHashes: Record<string, string> | undefined,
  userEmailHash: string,
): string {
  if (!slots || !emailHashes || !userEmailHash) return '';
  const normalizedHash = userEmailHash.trim().toLowerCase();
  const matches = Object.keys(slots).filter(
    memberId => typeof emailHashes[memberId] === 'string' && emailHashes[memberId].toLowerCase() === normalizedHash,
  );
  return matches.length === 1 ? matches[0] : '';
}

export async function redeemSharedInvitationInTransaction(
  tx: InvitationClaimTransaction, token: string, account: { uid: string; email: string }, selectedMemberId: string, now: number,
  options?: { allowCompletedClaimRejoin?: boolean },
): Promise<{ result: SharedInviteResult; claim: SharedInvitationClaim }> {
  const invite = validateSharedInvitation(await tx.readInvitation(), token);
  const prior = await tx.readClaim(invite.groupId);
  const joined = { status: 'joined', groupId: invite.groupId, groupName: invite.groupName } as const;
  const isDepartedRejoin = Boolean(options?.allowCompletedClaimRejoin && prior?.status === 'completed');
  if (prior && !isDepartedRejoin) {
    if (prior.uid !== account.uid || prior.groupId !== invite.groupId || prior.token !== token ||
        (selectedMemberId && prior.memberId !== selectedMemberId)) {
      throw new Error('This account already has a different request for this group.');
    }
    if (prior.status === 'completed') return { result: joined, claim: prior };
  }

  checkActiveInvitation(invite, now);
  if (invite.allowedEmail && invite.allowedEmail.toLowerCase() !== account.email.toLowerCase()) {
    throw new Error('This invitation is restricted to another verified Google account.');
  }
  if (prior?.status === 'rejected') throw new Error('The membership request for this group was declined.');
  if (prior && (prior.status === 'pending' || prior.status === 'approved')) {
    if (prior.role && prior.role !== 'member') throw new Error('The membership role is invalid.');
    const completedClaim: SharedInvitationClaim = {
      ...prior,
      role: 'member',
      status: 'completed',
    };
    tx.completeClaim(completedClaim, invite.groupName, true);
    return { result: joined, claim: completedClaim };
  }

  if (!selectedMemberId || !Object.hasOwn(invite.slots!, selectedMemberId) ||
      (invite.targetMemberId !== 'all' && invite.targetMemberId !== selectedMemberId)) {
    throw new Error('Select a membership slot listed on this invitation.');
  }
  const claim: SharedInvitationClaim = {
    uid: account.uid,
    email: account.email,
    groupId: invite.groupId,
    token,
    memberId: selectedMemberId,
    role: 'member',
    status: 'completed',
  };
  tx.completeClaim(claim, invite.groupName, isDepartedRejoin);
  return { result: joined, claim };
}

function readTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    const ms = (value as { toMillis: () => number }).toMillis();
    if (Number.isSafeInteger(ms) && ms >= 0) return ms;
  }
  return undefined;
}

export async function persistVerifiedInvitationJoin(
  repo: GroupExpenseRepository,
  cloud: Partial<SharedGroup> & { isTerminal?: boolean },
  claim: SharedInvitationClaim,
  member: Record<string, unknown>,
  options?: { accountKey?: string; allowExplicitRejoin?: boolean },
): Promise<void> {
  const createdAt = member.createdAt;
  const revision = member.revision;
  if (cloud.isTerminal === true || cloud.isDeleted === true || !cloud.memberUIDs?.includes(claim.uid) ||
      member.id !== claim.memberId || member.groupId !== claim.groupId || member.invitationClaimUid !== claim.uid ||
      member.uid !== claim.uid || member.accountUid !== claim.uid || member.status !== 'active' ||
      member.role !== claim.role || typeof member.displayName !== 'string' ||
      typeof createdAt !== 'number' || !Number.isSafeInteger(createdAt) || createdAt < 0 ||
      typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1 ||
      typeof member.lastOperationId !== 'string') {
    throw new Error('The server has not confirmed this membership.');
  }
  const updatedAt = readTimestampMs(member.updatedAt) ?? createdAt;
  const reinvitedAt = readTimestampMs(member.reinvitedAt);
  const localRevision =
    typeof member.localRevision === 'number' && Number.isSafeInteger(member.localRevision) && member.localRevision >= 1
      ? member.localRevision
      : revision;
  const causalAncestorOperationIds = Array.isArray(member.causalAncestorOperationIds)
    ? member.causalAncestorOperationIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : undefined;
  await persistDiscoveredGroup(repo, claim.groupId, cloud, options?.accountKey, {
    allowExplicitRejoin: options?.allowExplicitRejoin,
  });
  await repo.applyRemoteRecord({
    kind: 'member', verifiedInvitationBinding: true, operationId: member.lastOperationId,
    value: {
      id: claim.memberId, groupId: claim.groupId, accountUid: claim.uid, role: claim.role!,
      displayName: member.displayName,
      ...(typeof member.email === 'string' && member.email ? { email: member.email } : {}),
      ...(typeof member.phone === 'string' && member.phone ? { phone: member.phone } : {}),
      ...(typeof member.upiId === 'string' && member.upiId ? { upiId: member.upiId } : {}),
      ...(typeof member.photoURL === 'string' && member.photoURL ? { photoURL: member.photoURL } : {}),
      ...(typeof member.invitedBy === 'string' && member.invitedBy ? { invitedBy: member.invitedBy } : {}),
      ...(reinvitedAt !== undefined ? { reinvitedAt } : {}),
      ...(typeof member.reinvitedBy === 'string' && member.reinvitedBy ? { reinvitedBy: member.reinvitedBy } : {}),
      ...(typeof member.payloadHash === 'string' && member.payloadHash ? { payloadHash: member.payloadHash } : {}),
      status: 'active', createdAt, updatedAt,
      revision, localRevision, syncStatus: 'synced',
      provenance: { kind: 'remote', localIdentityId: 'cloud', deviceId: 'server', authenticatedUploaderUid: claim.uid },
      causalHeadOperationIds: [member.lastOperationId],
      ...(causalAncestorOperationIds !== undefined ? { causalAncestorOperationIds } : {}),
    },
  });
}
