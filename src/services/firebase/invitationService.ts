/** Stable group invitations and redemption of previously issued slot invitations. */

import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  serverTimestamp,
  updateDoc,
  query,
  where,
  getDocs,
  runTransaction,
  arrayRemove,
  arrayUnion,
  type Firestore,
} from 'firebase/firestore';
import { getFirestoreDB } from './firebaseConfig';
import {
  extractJoinCredential,
  formatJoiningCode,
  generateInvitationURL,
  generateJoiningCode,
  generateSecretInviteToken,
  type JoinCredential,
} from '../invitationLinks';

export { extractTokenFromURL, extractJoinCredential, formatJoiningCode, generateInvitationURL } from '../invitationLinks';
import { getCurrentUID, requireSharedGroupSession, type GroupAuthUser } from './authService';
import { getGlobalGroupRepository } from '../../groupExpenseRepository/indexedDbRepository';
import { persistDiscoveredGroup } from '../../hooks/groupExpenseUiRepository';
import { processOutboxQueue } from './outboxWorker';
import { claimConstantInvitation, readConstantInvitation } from './constantInvitation';
import { checkActiveInvitation, persistVerifiedInvitationJoin, redeemSharedInvitationInTransaction,
  validInvitationToken, validateSharedInvitation, type SharedInviteResult } from './sharedInvitationClaim';
import { loadRegisteredProfileCache } from './userRegistration';
import { isValidIndianMobile } from '../../utils/phoneUtils';
import {
  GroupAccessCredential,
  GroupInvitation,
  InvitationStatus,
  SharedInvitationClaim,
  SharedGroup,
} from '../../types/groupExpense';

const INVITATIONS_COLLECTION = 'groupInvitations';
const GROUPS_COLLECTION = 'groups';
const MEMBERS_COLLECTION = 'members';

export interface ConstantGroupJoinCredentials {
  groupId: string;
  groupName: string;
  inviteToken: string;
  accessCode: string;
  formattedCode: string;
  inviteUrl: string;
}

export type JoinTargetPreview =
  | { mode: 'active_member'; groupId: string }
  | {
      mode: 'constant';
      credentialKey: string;
      credentialType: 'link' | 'code';
      credential: GroupAccessCredential;
    }
  | {
      mode: 'slot_invitation';
      token: string;
      invitation: GroupInvitation;
      claim?: SharedInvitationClaim;
    };

/** Returns only credentials whose two server lookups resolve to the same active invitation. */
export async function ensureConstantGroupJoinCredentials(
  groupId: string,
  fallbackGroupName: string,
): Promise<ConstantGroupJoinCredentials> {
  const { uid } = await requireSharedGroupSession();
  const db = getFirestoreDB();
  if (!db) throw new Error('Cloud sharing is unavailable right now.');

  const repo = getGlobalGroupRepository();
  await repo.initialize();
  const local = await repo.getGroup(groupId);
  if (!local || local.deletedAt || local.archivedAt || local.isTerminal ||
      (local.deletionStatus && local.deletionStatus !== 'active')) {
    throw new Error('Only an active group can be shared.');
  }

  const groupRef = doc(db, GROUPS_COLLECTION, groupId);
  const verify = async (): Promise<ConstantGroupJoinCredentials | undefined> => {
    const group = (await getDocFromServer(groupRef)).data();
    if (!group) return undefined;
    if (getCurrentUID() !== uid || !group.memberUIDs?.includes(uid)) throw new Error('Sign in as a group member to share this invitation.');
    if (group.isDeleted || group.isTerminal || group.isArchived ||
        (typeof group.deletionStatus === 'string' && group.deletionStatus !== 'active') ||
        group.inviteTokenStatus === 'revoked' || group.accessCodeStatus === 'revoked') {
      throw new Error('The group invitation is no longer active.');
    }
    const { inviteToken, accessCode } = group;
    if (typeof inviteToken !== 'string' || typeof accessCode !== 'string') return undefined;
    const [link, code] = await Promise.all([
      readConstantInvitation(db, { kind: 'link', key: inviteToken }),
      readConstantInvitation(db, { kind: 'code', key: accessCode }),
    ]);
    if (link?.groupId !== groupId || code?.groupId !== groupId ||
        link.invitationId !== inviteToken || code.invitationId !== inviteToken) return undefined;
    return {
      groupId,
      groupName: group.name || fallbackGroupName,
      inviteToken,
      accessCode,
      formattedCode: formatJoiningCode(accessCode),
      inviteUrl: generateInvitationURL(inviteToken),
    };
  };

  if (local.publicationState !== 'local_only' && local.publicationState !== 'publication_pending') {
    const ready = await verify();
    if (ready) return ready;
  }

  await repo.requestGroupPublication(groupId, uid, {
    inviteToken: local.inviteToken || generateSecretInviteToken(28),
    accessCode: local.accessCode || generateJoiningCode(8),
  });
  const sync = await processOutboxQueue({ groupId, invitationOnly: true });
  if (sync.reason === 'offline' || sync.reason === 'firebase_unavailable' || sync.reason === 'unauthenticated') {
    throw new Error(sync.message);
  }
  const ready = await verify();
  if (!ready) {
    throw new Error(sync.lastError || 'Invitation publication is pending. Try again after cloud sync.');
  }
  return ready;
}

async function openActiveInvitationGroup(
  db: Firestore, groupId: string, uid: string, credential?: JoinCredential,
): Promise<JoinTargetPreview | null> {
  const groupSnap = await getDocFromServer(doc(db, GROUPS_COLLECTION, groupId)).catch(error => {
    // Firestore deliberately withholds the group document from new invitees.
    if ((error as { code?: string })?.code === 'permission-denied') return null;
    throw error;
  });
  const group = groupSnap?.data() as SharedGroup | undefined;
  if (getCurrentUID() !== uid) throw new Error('The signed-in account changed. Open the invitation again.');
  if (groupSnap?.metadata.hasPendingWrites) throw new Error('Wait for group synchronization and retry the invitation.');
  if (!group || !group.memberUIDs?.includes(uid)) return null;
  if (group.isDeleted || group.isArchived || group.isTerminal ||
      (group.deletionStatus && group.deletionStatus !== 'active') ||
      group.inviteTokenStatus === 'revoked' || group.accessCodeStatus === 'revoked' ||
      (credential && (credential.kind === 'link' ? group.inviteToken : group.accessCode) !== credential.key)) {
    throw new Error('This group invitation is no longer active.');
  }
  const accountKey = `account:${uid}`;
  const repo = getGlobalGroupRepository();
  await repo.initialize();
  if (getCurrentUID() !== uid) throw new Error('The signed-in account changed. Open the invitation again.');
  repo.setActiveAccountKey(accountKey);
  await persistDiscoveredGroup(repo, groupId, { ...group, id: groupId }, accountKey, { allowExplicitRejoin: true });
  if (await repo.isGroupTombstoned(groupId, accountKey)) {
    throw new Error('Finish the local group operation before reopening this invitation.');
  }
  if (getCurrentUID() !== uid) throw new Error('The signed-in account changed. Open the invitation again.');
  return { mode: 'active_member', groupId };
}

/** Opens confirmed memberships directly or returns the eligible join flow. */
export async function loadJoinTarget(input: string, expectedUid?: string): Promise<JoinTargetPreview> {
  const { uid } = await requireSharedGroupSession(expectedUid);
  const db = getFirestoreDB();
  if (!db) throw new Error('Connect to Firebase to open the invitation.');

  const parsed = extractJoinCredential(input);
  if (!parsed) {
    throw new Error('Enter a valid group secret link or joining code.');
  }

  const credential = await readConstantInvitation(db, parsed).catch(error => {
    if ((error as { code?: string })?.code === 'permission-denied') {
      throw new Error('This invitation is unavailable for your Google account. Ask a group member for the current link or code.');
    }
    throw error;
  });
  if (credential) {
    const active = await openActiveInvitationGroup(db, credential.groupId, uid, parsed);
    if (active) return active;
    return {
      mode: 'constant',
      credentialKey: parsed.key,
      credentialType: parsed.kind,
      credential,
    };
  }

  if (parsed.kind === 'link' && validInvitationToken(parsed.key)) {
    const legacy = await loadInvitationForJoin(parsed.key, uid);
    const active = await openActiveInvitationGroup(db, legacy.invitation.groupId, uid);
    if (active) return active;
    return {
      mode: 'slot_invitation',
      token: parsed.key,
      invitation: legacy.invitation,
      claim: legacy.claim,
    };
  }

  throw new Error('Invalid or expired secret link / joining code. Ask any group member to verify and share it again.');
}

/** Redeems either credential through the same server-checked, idempotent join. */
export async function redeemConstantJoinCredential(
  credentialKey: string,
  user: GroupAuthUser,
  selectedPendingMemberId?: string,
): Promise<{ status: 'joined'; groupId: string; groupName: string }> {
  user = await requireSharedGroupSession(user.uid);
  const db = getFirestoreDB();
  const uid = user.uid;
  if (!db || !user.email) {
    throw new Error('Sign in with Google to join a group.');
  }

  const credential = extractJoinCredential(credentialKey);
  const preview = credential && await readConstantInvitation(db, credential);
  if (!credential || !preview) throw new Error('Invalid group link or joining code.');
  const { groupId, groupName } = preview;
  const accountKey = `account:${uid}`;
  const repo = getGlobalGroupRepository();
  await repo.initialize();
  repo.setActiveAccountKey(accountKey);
  const existingTombstone = await repo.getGroupTombstone(groupId, accountKey);
  if (existingTombstone && existingTombstone.clearedAt === undefined && existingTombstone.deletionMode === 'remove_ledger') {
    throw new Error('This group was permanently deleted with its personal ledger entries removed and cannot be rejoined on this account.');
  }

  const cachedProfile = loadRegisteredProfileCache(uid);
  const registeredMobile = cachedProfile?.mobile && isValidIndianMobile(cachedProfile.mobile)
    ? cachedProfile.mobile
    : undefined;
  const selected = selectedPendingMemberId === '__new__' ? undefined : selectedPendingMemberId;
  const displayName = (cachedProfile?.name || user.displayName || user.email.split('@')[0]).trim().slice(0, 60) || 'Member';
  const account = { uid, email: user.email, displayName, mobile: registeredMobile };

  const membership = await claimConstantInvitation(db, credential, groupId, account, selected);

  const groupRef = doc(db, GROUPS_COLLECTION, groupId);
  const [groupSnap, memberSnap] = await Promise.all([
    getDocFromServer(groupRef),
    membership.memberId ? getDocFromServer(doc(groupRef, MEMBERS_COLLECTION, membership.memberId)) : undefined,
  ]);
  const cloud = groupSnap.data() as (SharedGroup & { isTerminal?: boolean }) | undefined;
  if (getCurrentUID() !== uid || !cloud?.memberUIDs?.includes(uid) || cloud.isDeleted || cloud.isTerminal === true ||
      (cloud.deletionStatus && cloud.deletionStatus !== 'active')) {
    throw new Error('The server could not confirm active membership.');
  }

  const member = memberSnap?.data();
  if (membership.memberId) {
    if (!member || member.uid !== uid || member.accountUid !== uid || member.status !== 'active' ||
        member.id !== membership.memberId || member.groupId !== groupId ||
        member.role !== 'member') {
      throw new Error('The server could not confirm your member slot.');
    }
    if (member.invitationClaimUid === uid) {
      await persistVerifiedInvitationJoin(repo, cloud, {
        uid, email: user.email, groupId, token: credential.key, memberId: membership.memberId,
        role: member.role, status: 'completed',
      }, member, { accountKey, allowExplicitRejoin: true });
    } else {
      const operationId = `join_${uid}`;
      if (membership.memberId !== `m_${uid}` || member.lastOperationId !== operationId ||
          member.revision !== 1 || member.role !== 'member') {
        throw new Error('The server could not verify your membership record.');
      }
      const joinedAt = member.joinedAt?.toMillis?.();
      if (!Number.isSafeInteger(joinedAt)) throw new Error('The server did not confirm your join time.');
      await persistDiscoveredGroup(repo, groupId, cloud, accountKey, { allowExplicitRejoin: true });
      await repo.applyRemoteRecord({
        kind: 'member', operationId, value: {
          id: membership.memberId, groupId, accountUid: uid, role: 'member', status: 'active',
          displayName: member.displayName,
          ...(typeof member.email === 'string' && member.email ? { email: member.email } : { email: user.email.trim().toLowerCase() }),
          ...(typeof member.phone === 'string' && member.phone ? { phone: member.phone } : registeredMobile ? { phone: registeredMobile } : {}),
          createdAt: joinedAt, updatedAt: joinedAt,
          revision: 1, localRevision: 1, syncStatus: 'synced',
          provenance: { kind: 'remote', localIdentityId: 'cloud', deviceId: 'server', authenticatedUploaderUid: uid },
          causalHeadOperationIds: [operationId],
        },
      });
    }
  } else {
    await persistDiscoveredGroup(repo, groupId, cloud, accountKey, { allowExplicitRejoin: true });
  }
  return { status: 'joined', groupId, groupName: cloud.name || groupName };
}



export async function loadInvitationForJoin(token: string, expectedUid?: string): Promise<{ invitation: GroupInvitation; claim?: SharedInvitationClaim }> {
  const { uid } = await requireSharedGroupSession(expectedUid);
  const db = getFirestoreDB();
  if (!db) throw new Error('Connect to Firebase to open the invitation.');
  if (!validInvitationToken(token)) throw new Error('Invalid invitation link.');
  const snap = await getDocFromServer(doc(db, INVITATIONS_COLLECTION, token)).catch(() => {
    throw new Error('The invitation is unavailable or you are not authorized to open it.');
  });
  const invitation = validateSharedInvitation(snap.data() as GroupInvitation | undefined, token);
  const claimSnap = await getDocFromServer(doc(db, GROUPS_COLLECTION, invitation.groupId, 'invitationClaims', uid));
  const claim = claimSnap.data() as SharedInvitationClaim | undefined;
  if (claim && claim.token !== token) {
    // Allow departed members who completed an earlier claim to open a fresh re-invitation link.
    const preGroupSnap = await getDocFromServer(doc(db, GROUPS_COLLECTION, invitation.groupId)).catch(() => null);
    const isCurrentlyActive = Boolean(
      preGroupSnap?.exists() &&
      Array.isArray(preGroupSnap.data()?.memberUIDs) &&
      preGroupSnap.data()?.memberUIDs.includes(uid),
    );
    if (isCurrentlyActive || claim.status !== 'completed') {
      throw new Error('Open the original invitation used for your membership request.');
    }
    checkActiveInvitation(invitation, Date.now());
    return { invitation, claim: undefined };
  }
  if (claim?.status !== 'completed') checkActiveInvitation(invitation, Date.now());
  return { invitation, claim };
}

export async function validateInvitation(token: string): Promise<GroupInvitation> {
  return (await loadInvitationForJoin(token)).invitation;
}

export async function redeemInvitation(token: string, user: GroupAuthUser, selectedMemberId = ''): Promise<SharedInviteResult> {
  user = await requireSharedGroupSession(user.uid);
  const db = getFirestoreDB();
  const uid = user.uid;
  if (!db || !user.email || !validInvitationToken(token)) {
    throw new Error('Sign in with Google and open a valid invitation link.');
  }
  const cachedProfile = loadRegisteredProfileCache(uid);
  const registeredMobile = cachedProfile?.mobile && isValidIndianMobile(cachedProfile.mobile)
    ? cachedProfile.mobile
    : undefined;
  const inviteRef = doc(db, INVITATIONS_COLLECTION, token);
  const accountKey = `account:${uid}`;
  const repo = getGlobalGroupRepository();
  await repo.initialize();
  repo.setActiveAccountKey(accountKey);
  const activeTombstones = new Map(
    (await repo.listGroupTombstones(accountKey))
      .filter((row) => row.clearedAt === undefined)
      .map((row) => [row.groupId, row]),
  );
  const preInvite = (await getDocFromServer(inviteRef).catch(() => undefined))?.data() as GroupInvitation | undefined;
  if (preInvite?.groupId && activeTombstones.get(preInvite.groupId)?.deletionMode === 'remove_ledger') {
    throw new Error('This group was permanently deleted with its personal ledger entries removed and cannot be rejoined on this account.');
  }
  const preGroupSnap = preInvite?.groupId
    ? await getDocFromServer(doc(db, GROUPS_COLLECTION, preInvite.groupId)).catch(() => null)
    : null;
  const isAlreadyActiveInCloud = Boolean(
    preGroupSnap?.exists() &&
    Array.isArray(preGroupSnap.data()?.memberUIDs) &&
    preGroupSnap.data()?.memberUIDs.includes(uid),
  );
  try {
    const { result, claim } = await runTransaction(db, async transaction => {
      const claimRef = (groupId: string) => doc(db, GROUPS_COLLECTION, groupId, 'invitationClaims', uid);
      const account = { uid, email: user.email! };
      let priorClaimStatus: SharedInvitationClaim['status'] | undefined;
      return redeemSharedInvitationInTransaction({
        readInvitation: async () => (await transaction.get(inviteRef)).data() as GroupInvitation | undefined,
        readClaim: async groupId => {
          if (activeTombstones.get(groupId)?.deletionMode === 'remove_ledger') {
            throw new Error('This group was permanently deleted with its personal ledger entries removed and cannot be rejoined on this account.');
          }
          const claimSnap = await transaction.get(claimRef(groupId));
          const prior = claimSnap.data() as SharedInvitationClaim | undefined;
          priorClaimStatus = prior?.status;
          return prior;
        },
        completeClaim: (data, groupName, priorExists) => {
          const groupRef = doc(db, GROUPS_COLLECTION, data.groupId);
          if (priorExists) {
            transaction.update(claimRef(data.groupId), {
              status: 'completed',
              role: 'member',
              completedAt: serverTimestamp(),
              ...(priorClaimStatus === 'completed'
                ? {
                    token: data.token,
                    memberId: data.memberId,
                    email: data.email,
                    requestedAt: serverTimestamp(),
                  }
                : {}),
            });
          } else {
            transaction.set(claimRef(data.groupId), {
              uid: data.uid,
              groupId: data.groupId,
              memberId: data.memberId,
              token: data.token,
              email: data.email,
              role: 'member',
              status: 'completed',
              requestedAt: serverTimestamp(),
              completedAt: serverTimestamp(),
            });
          }
          transaction.update(doc(groupRef, MEMBERS_COLLECTION, data.memberId), {
            status: 'active',
            uid,
            accountUid: uid,
            invitationClaimUid: uid,
            previousBoundUid: deleteField(),
          });
          transaction.update(groupRef, {
            memberUIDs: arrayUnion(uid),
            departedMemberUIDs: arrayRemove(uid),
          });
          transaction.set(doc(db, 'users', uid, 'groupIndex', data.groupId), {
            groupId: data.groupId, groupName, role: 'member', joinedAt: serverTimestamp(),
          });
        },
      }, token, account, selectedMemberId, Date.now(), {
        allowCompletedClaimRejoin: !isAlreadyActiveInCloud,
      });
    });
    if (result.status === 'joined') {
      const existingTombstone = await repo.getGroupTombstone(claim.groupId, accountKey);
      if (existingTombstone && existingTombstone.clearedAt === undefined && existingTombstone.deletionMode === 'remove_ledger') {
        throw new Error('This group was permanently deleted with its personal ledger entries removed and cannot be rejoined on this account.');
      }
      const groupRef = doc(db, GROUPS_COLLECTION, claim.groupId);
      const [groupSnap, memberSnap] = await Promise.all([
        getDocFromServer(groupRef), getDocFromServer(doc(groupRef, MEMBERS_COLLECTION, claim.memberId)),
      ]);
      if (getCurrentUID() !== uid || !groupSnap.exists() || !memberSnap.exists()) {
        throw new Error('Could not confirm your membership. Open the invitation again to resume.');
      }
      const cloudGroupData = groupSnap.data() as SharedGroup & { isTerminal?: boolean };
      if (cloudGroupData.isTerminal === true || cloudGroupData.isDeleted === true ||
          (cloudGroupData.deletionStatus && cloudGroupData.deletionStatus !== 'active')) {
        throw new Error('This group is closed or deleted and can no longer be joined.');
      }
      await persistVerifiedInvitationJoin(repo,
        { ...cloudGroupData, id: groupSnap.id } as SharedGroup, claim, memberSnap.data(), {
          accountKey,
          allowExplicitRejoin: true,
        });
    }
    return result;
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === 'permission-denied') throw new Error('The invitation or membership slot is no longer available for this account.');
    if (code) throw new Error('Could not confirm the request. Open the same invitation again to resume.');
    throw error;
  }
}

/**
 * Revoke an invitation (Admin only)
 */
export async function revokeInvitation(token: string): Promise<void> {
  await requireSharedGroupSession();
  const db = getFirestoreDB();
  if (!db) throw new Error('Firestore is not available');

  const uid = getCurrentUID();
  if (!uid) throw new Error('Must be authenticated');

  const docRef = doc(db, INVITATIONS_COLLECTION, token);
  const docSnap = await getDoc(docRef);

  if (!docSnap.exists()) throw new Error('Invitation not found');

  const data = docSnap.data() as GroupInvitation;
  if (data.createdByUID !== uid) {
    const groupSnap = await getDoc(doc(db, GROUPS_COLLECTION, data.groupId));
    const groupData = groupSnap.data() as { memberUIDs?: string[] } | undefined;
    if (!groupData?.memberUIDs?.includes(uid)) {
      throw new Error('Only an active group member can revoke this invitation');
    }
  }

  await updateDoc(docRef, {
    status: 'revoked' as InvitationStatus,
  });
}

/**
 * List all invitations for a group
 */
export async function listGroupInvitations(groupId: string): Promise<GroupInvitation[]> {
  await requireSharedGroupSession();
  const db = getFirestoreDB();
  if (!db) return [];

  const q = query(
    collection(db, INVITATIONS_COLLECTION),
    where('groupId', '==', groupId)
  );

  const snapshot = await getDocs(q);
  return snapshot.docs.map((d) => {
    const data = d.data() as GroupInvitation;
    return { ...data, id: d.id };
  });
}


