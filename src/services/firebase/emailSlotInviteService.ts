/**
 * FinSync - Targeted Email Slot Invitations Service
 * Supports Spark-compatible authenticated invitation discovery via verified Google account email
 * (/emailSlotInvites/{groupId}__{memberId}) without any public email directory.
 */

import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteField,
  doc,
  getDocFromServer,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import type { EmailSlotInvite, SharedGroup } from '../../types/groupExpense';
import { getGlobalGroupRepository } from '../../groupExpenseRepository/indexedDbRepository';
import { getFirestoreDB } from './firebaseConfig';
import { getCurrentUID, requireSharedGroupSession, type GroupAuthUser } from './authService';
import { persistVerifiedInvitationJoin } from './sharedInvitationClaim';
import { hashNormalizedEmail } from './sharedInvitationClaim';
import { loadRegisteredProfileCache } from './userRegistration';
import { isValidIndianMobile } from '../../utils/phoneUtils';

const EMAIL_INVITES_COLLECTION = 'emailSlotInvites';

export function emailSlotInviteDocId(groupId: string, memberId: string): string {
  return `${groupId}__${memberId}`;
}

function toTimestampMs(value: unknown): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    const ms = (value as { toMillis: () => number }).toMillis();
    if (Number.isSafeInteger(ms) && ms >= 0) return ms;
  }
  return Date.now();
}

function generateNonce(): string {
  return `n_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function publishOrUpdateEmailSlotInvite(
  db: Firestore,
  params: {
    groupId: string;
    groupName: string;
    memberId: string;
    displayName: string;
    email?: string | null;
    invitedByUid: string;
    invitedByName: string;
    isReinvite?: boolean;
  },
): Promise<void> {
  const normalizedEmail = typeof params.email === 'string' ? params.email.trim().toLowerCase() : '';
  if (!normalizedEmail) {
    await revokeEmailSlotInviteForSlot(db, params.groupId, params.memberId);
    return;
  }
  const id = emailSlotInviteDocId(params.groupId, params.memberId);
  const ref = doc(db, EMAIL_INVITES_COLLECTION, id);
  await setDoc(ref, {
    id,
    groupId: params.groupId,
    groupName: params.groupName || 'Group',
    memberId: params.memberId,
    email: normalizedEmail,
    displayName: params.displayName || 'Member',
    invitedByUid: params.invitedByUid,
    invitedByName: params.invitedByName?.trim() || 'Group Organizer',
    status: 'active',
    isReinvite: Boolean(params.isReinvite),
    nonce: generateNonce(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    claimedByUid: null,
    claimedAt: null,
    declinedByUid: null,
    declinedAt: null,
  });
}

export async function revokeEmailSlotInviteForSlot(
  db: Firestore,
  groupId: string,
  memberId: string,
): Promise<void> {
  const id = emailSlotInviteDocId(groupId, memberId);
  const ref = doc(db, EMAIL_INVITES_COLLECTION, id);
  const snap = await getDocFromServer(ref).catch(() => null);
  if (!snap || !snap.exists()) return;
  const data = snap.data();
  if (data?.status === 'active') {
    await updateDoc(ref, { status: 'revoked', updatedAt: serverTimestamp() });
  }
}

export function subscribePendingEmailInvites(
  email: string | null | undefined,
  onInvites: (invites: EmailSlotInvite[]) => void,
): () => void {
  const db = getFirestoreDB();
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!db || !normalized) {
    onInvites([]);
    return () => {};
  }
  const q = query(
    collection(db, EMAIL_INVITES_COLLECTION),
    where('email', '==', normalized),
    where('status', '==', 'active'),
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const list: EmailSlotInvite[] = snapshot.docs.map((row) => {
        const d = row.data() as Record<string, unknown>;
        return {
          id: String(d.id || row.id),
          groupId: String(d.groupId || ''),
          groupName: typeof d.groupName === 'string' ? d.groupName : 'Shared Group',
          memberId: String(d.memberId || ''),
          email: String(d.email || normalized),
          displayName: String(d.displayName || 'Member'),
          invitedByUid: String(d.invitedByUid || ''),
          invitedByName: typeof d.invitedByName === 'string' && d.invitedByName.trim() ? d.invitedByName : 'Group Organizer',
          status: (d.status as EmailSlotInvite['status']) || 'active',
          isReinvite: Boolean(d.isReinvite),
          nonce: typeof d.nonce === 'string' ? d.nonce : undefined,
          createdAt: toTimestampMs(d.createdAt),
          updatedAt: toTimestampMs(d.updatedAt),
        };
      });
      list.sort((a, b) => b.updatedAt - a.updatedAt);
      onInvites(list);
    },
    () => {
      onInvites([]);
    },
  );
}

export async function acceptEmailSlotInvite(
  inviteId: string,
  user: GroupAuthUser,
): Promise<{ groupId: string; groupName: string; memberId: string }> {
  user = await requireSharedGroupSession(user.uid);
  const db = getFirestoreDB();
  const uid = user.uid;
  const normalizedEmail = user.email?.trim().toLowerCase() || '';
  if (!db || !normalizedEmail) {
    throw new Error('Sign in with a verified Google account to accept this group invitation.');
  }
  const cachedProfile = loadRegisteredProfileCache(uid);
  const registeredMobile = cachedProfile?.mobile && isValidIndianMobile(cachedProfile.mobile)
    ? cachedProfile.mobile
    : undefined;

  const inviteRef = doc(db, EMAIL_INVITES_COLLECTION, inviteId);
  const preSnap = await getDocFromServer(inviteRef).catch(() => null);
  const preData = preSnap?.data() as Record<string, unknown> | undefined;
  const preGroupId = typeof preData?.groupId === 'string' ? preData.groupId : '';
  const preMemberId = typeof preData?.memberId === 'string' ? preData.memberId : '';

  const accountKey = `account:${uid}`;
  const repo = getGlobalGroupRepository();
  await repo.initialize();
  repo.setActiveAccountKey(accountKey);
  if (preGroupId) {
    const tombstone = await repo.getGroupTombstone(preGroupId, accountKey);
    if (tombstone && tombstone.clearedAt === undefined && tombstone.deletionMode === 'remove_ledger') {
      throw new Error('This group was permanently deleted with its personal ledger entries removed and cannot be rejoined on this account.');
    }
    const existingGroupSnap = await getDocFromServer(doc(db, 'groups', preGroupId)).catch(() => null);
    const existingGroupData = existingGroupSnap?.data() as (SharedGroup & { isTerminal?: boolean }) | undefined;
    if (existingGroupData && Array.isArray(existingGroupData.memberUIDs) && existingGroupData.memberUIDs.includes(uid)) {
      if (preMemberId) {
        const existingMemberSnap = await getDocFromServer(doc(db, 'groups', preGroupId, 'members', preMemberId)).catch(() => null);
        const existingMember = existingMemberSnap?.data();
        if (existingMember?.uid === uid && existingMember?.status === 'active') {
          await persistVerifiedInvitationJoin(
            repo,
            { ...existingGroupData, id: preGroupId },
            { uid, email: normalizedEmail, groupId: preGroupId, token: inviteId, memberId: preMemberId, role: 'member', status: 'completed' },
            existingMember,
            { accountKey, allowExplicitRejoin: true },
          );
          return {
            groupId: preGroupId,
            groupName: String(existingGroupData.name || preData?.groupName || 'Shared Group'),
            memberId: preMemberId,
          };
        }
      }
      throw new Error('Your Google account is already an active member of another slot in this group.');
    }
  }

  const userEmailHash = await hashNormalizedEmail(normalizedEmail);
  let joinOutcome: { groupId: string; groupName: string; memberId: string };
  try {
    joinOutcome = await runTransaction(db, async (tx) => {
      const inviteSnap = await tx.get(inviteRef);
      const invite = inviteSnap.data() as Record<string, unknown> | undefined;
      if (!inviteSnap.exists() || !invite || invite.status !== 'active') {
        throw new Error('This invitation is no longer active or was superseded.');
      }
      if (String(invite.email || '').trim().toLowerCase() !== normalizedEmail) {
        throw new Error('This invitation was sent to a different verified Gmail address.');
      }
      const gid = String(invite.groupId || '');
      const mid = String(invite.memberId || '');
      if (!gid || !mid) throw new Error('Invalid group invitation payload.');

      const groupRef = doc(db, 'groups', gid);
      const memberRef = doc(groupRef, 'members', mid);
      const indexRef = doc(db, 'users', uid, 'groupIndex', gid);
      const receiptRef = doc(groupRef, 'joinReceipts', uid);
      const gName = String(invite.groupName || 'Shared Group');
      const displayName = String(invite.displayName || user.displayName || normalizedEmail.split('@')[0] || 'Member').slice(0, 100);

      tx.set(receiptRef, {
        uid,
        groupId: gid,
        memberId: mid,
        credentialKey: inviteId,
        credentialType: 'email_invite',
        displayName,
        email: normalizedEmail,
        joinedAt: serverTimestamp(),
      });
      tx.update(inviteRef, {
        status: 'claimed',
        claimedByUid: uid,
        claimedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.update(memberRef, {
        status: 'active',
        uid,
        accountUid: uid,
        invitationClaimUid: uid,
        previousBoundUid: deleteField(),
      });
      tx.update(groupRef, {
        memberUIDs: arrayUnion(uid),
        departedMemberUIDs: arrayRemove(uid),
      });
      tx.set(indexRef, {
        groupId: gid,
        groupName: gName,
        role: 'member',
        joinedAt: serverTimestamp(),
      });
      return { groupId: gid, groupName: gName, memberId: mid };
    });
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === 'permission-denied') {
      throw new Error(
        'This email invitation can no longer be accepted. The group may be closed, the slot may have changed, or a departed account requires a fresh re-invite from an active member.',
      );
    }
    throw err;
  }

  const { groupId, groupName, memberId } = joinOutcome;
  const groupRef = doc(db, 'groups', groupId);
  const [groupSnap, memberSnap] = await Promise.all([
    getDocFromServer(groupRef),
    getDocFromServer(doc(groupRef, 'members', memberId)),
  ]);
  const cloudGroup = groupSnap.data() as (SharedGroup & { isTerminal?: boolean; inviteToken?: string }) | undefined;
  const memberData = memberSnap.data();
  if (!cloudGroup || !memberData || memberData.uid !== uid || memberData.status !== 'active') {
    throw new Error('Could not verify your membership with the server.');
  }
  if (typeof cloudGroup.inviteToken === 'string' && cloudGroup.inviteToken) {
    const credRef = doc(db, 'groupAccessCredentials', cloudGroup.inviteToken);
    const credSnap = await getDocFromServer(credRef).catch(() => null);
    if (credSnap?.exists()) {
      const cred = credSnap.data() as Record<string, unknown>;
      const pendingSlots = { ...((cred.pendingSlots as Record<string, string> | undefined) ?? {}) };
      const pendingSlotEmailHashes = { ...((cred.pendingSlotEmailHashes as Record<string, string> | undefined) ?? {}) };
      if (Object.hasOwn(pendingSlots, memberId) || pendingSlotEmailHashes[memberId] === userEmailHash) {
        delete pendingSlots[memberId];
        delete pendingSlotEmailHashes[memberId];
        await updateDoc(credRef, {
          pendingSlots,
          pendingSlotEmailHashes,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    }
  }
  await persistVerifiedInvitationJoin(
    repo,
    { ...cloudGroup, id: groupId },
    { uid, email: normalizedEmail, groupId, token: inviteId, memberId, role: 'member', status: 'completed' },
    memberData,
    { accountKey, allowExplicitRejoin: true },
  );
  return { groupId, groupName: cloudGroup.name || groupName, memberId };
}

export async function declineEmailSlotInvite(inviteId: string, user: GroupAuthUser): Promise<void> {
  user = await requireSharedGroupSession(user.uid);
  const db = getFirestoreDB();
  const uid = getCurrentUID();
  if (!db || !uid || uid !== user.uid || !user.email) {
    throw new Error('Sign in with Google to decline this invitation.');
  }
  const ref = doc(db, EMAIL_INVITES_COLLECTION, inviteId);
  await updateDoc(ref, {
    status: 'declined',
    declinedByUid: uid,
    declinedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
}
