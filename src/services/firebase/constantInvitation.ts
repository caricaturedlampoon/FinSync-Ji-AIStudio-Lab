import {
  arrayRemove, arrayUnion, collection, deleteField, doc, getDocFromServer, getDocsFromServer, query, runTransaction,
  serverTimestamp, where, type Firestore, type Transaction,
} from 'firebase/firestore';
import type { OutboxOperation } from '../../groupExpenseRepository/domain';
import type { GroupAccessCredential } from '../../types/groupExpense';
import type { JoinCredential } from '../invitationLinks';
import { hashNormalizedEmail } from './sharedInvitationClaim';
import { isValidIndianMobile } from '../../utils/phoneUtils';

const credentialsCollection = 'groupAccessCredentials';
const maxSlots = 100;
const unavailable = 'This group link or joining code is no longer active.';
const unavailableSlot = 'That member slot is unavailable. Go back and verify the invitation again.';

function accessRef(db: Firestore, key: string) {
  return doc(db, credentialsCollection, key);
}

function activeGroup(group: Record<string, unknown>) {
  const deletionStatus = typeof group.deletionStatus === 'string' ? group.deletionStatus : 'active';
  return group.isDeleted !== true && group.isTerminal !== true && group.isArchived !== true &&
    deletionStatus === 'active' &&
    group.inviteTokenStatus !== 'revoked' && group.accessCodeStatus !== 'revoked';
}

function pendingSlot(member: Record<string, unknown> | undefined): member is Record<string, unknown> & {
  displayName: string; role: 'member'; email?: string | null;
} {
  return !!member && member.status === 'pending' && member.uid == null && member.accountUid == null &&
    member.invitationClaimUid == null && member.deletedAt == null &&
    typeof member.displayName === 'string' && member.role === 'member';
}

function matchesCredential(data: GroupAccessCredential | undefined, key: string, type: 'link' | 'code', groupId: string) {
  return data?.credentialKey === key && data.credentialType === type && data.groupId === groupId;
}

export async function publishConstantInvitation(db: Firestore, op: OutboxOperation): Promise<void> {
  const payload = op.payload as { groupId: string; inviteToken: string; accessCode: string };
  const uid = op.authenticatedUploaderUid;
  if (op.operationKind !== 'invitation.credentials' || op.entityId !== op.groupId ||
      payload.groupId !== op.groupId || !uid || !op.payloadHash ||
      !/^[A-Za-z0-9]{20,64}$/.test(payload.inviteToken) || !/^[A-Z0-9]{6,16}$/.test(payload.accessCode)) {
    throw new Error('The invitation publication is invalid.');
  }

  const groupRef = doc(db, 'groups', op.groupId);
  const receiptRef = doc(groupRef, 'operationReceipts', op.id);
  await runTransaction(db, async tx => {
    const [groupSnap, receiptSnap] = await Promise.all([tx.get(groupRef), tx.get(receiptRef)]);
    if (receiptSnap.exists()) {
      const receipt = receiptSnap.data();
      if (receipt.operationId !== op.id || receipt.operationType !== op.operationKind ||
          receipt.payloadHash !== op.payloadHash || receipt.authenticatedUploaderUid !== uid) {
        throw new Error('The invitation publication receipt does not match.');
      }
      return;
    }
    const group = groupSnap.data();
    const isActiveMember = Boolean(
      group &&
      ((Array.isArray(group.memberUIDs) && group.memberUIDs.includes(uid)) || group.createdBy === uid),
    );
    if (!group || !isActiveMember || !activeGroup(group)) throw new Error(unavailable);
    const inviteToken: string = group.inviteToken || payload.inviteToken;
    const accessCode: string = group.accessCode || payload.accessCode;
    const linkRef = accessRef(db, inviteToken);
    const codeRef = accessRef(db, accessCode);
    const [link, code] = await Promise.all([tx.get(linkRef), tx.get(codeRef)]);
    for (const [snapshot, type] of [[link, 'link'], [code, 'code']] as const) {
      const previous = snapshot.data() as GroupAccessCredential | undefined;
      if (previous && (!matchesCredential(previous, snapshot.id, type, op.groupId) ||
          previous.status !== 'active' || (previous.invitationId && previous.invitationId !== inviteToken))) {
        throw new Error('The stored invitation is unavailable or belongs to another group.');
      }
    }

    // Re-read each candidate in the transaction so a concurrent claim cannot restore its slot.
    const candidates = await getDocsFromServer(query(collection(groupRef, 'members'), where('status', '==', 'pending')));
    const slots = await Promise.all(candidates.docs.filter(candidate => pendingSlot(candidate.data()))
      .slice(0, maxSlots).map(candidate => tx.get(candidate.ref)));
    const entries = await Promise.all(slots.flatMap(slot => {
      const data = slot.data();
      if (!pendingSlot(data)) return [];
      return [hashNormalizedEmail(typeof data.email === 'string' ? data.email : undefined).then(emailHash => ({
        id: slot.id,
        name: data.displayName,
        emailHash,
      }))];
    }));
    const pendingSlots = Object.fromEntries(entries.map(slot => [slot.id, slot.name]));
    const pendingSlotEmailHashes = Object.fromEntries(
      entries.filter(slot => slot.emailHash.length > 0).map(slot => [slot.id, slot.emailHash]),
    );

    if (!group.inviteToken || !group.accessCode) {
      tx.update(groupRef, {
        ...(!group.inviteToken ? { inviteToken, inviteTokenStatus: 'active' } : {}),
        ...(!group.accessCode ? { accessCode, accessCodeStatus: 'active' } : {}),
      });
    }
    for (const [snapshot, credentialType] of [[link, 'link'], [code, 'code']] as const) {
      const metadata = {
        invitationId: inviteToken,
        groupName: group.name,
        updatedAt: serverTimestamp(),
        pendingSlots: credentialType === 'link' ? pendingSlots : {},
        pendingSlotEmailHashes: credentialType === 'link' ? pendingSlotEmailHashes : {},
      };
      if (snapshot.data() !== undefined) {
        tx.update(snapshot.ref, metadata);
      } else {
        tx.set(snapshot.ref, {
          ...metadata, credentialKey: snapshot.id, credentialType, groupId: op.groupId,
          createdByUID: uid, status: 'active', createdAt: serverTimestamp(),
        });
      }
    }
    tx.set(receiptRef, {
      operationId: op.id, groupId: op.groupId, entityId: op.groupId, entityType: op.entityKind,
      operationType: op.operationKind, authenticatedUploaderUid: uid, payloadHash: op.payloadHash,
      appliedAt: serverTimestamp(),
    });
  });
}

/** Project an authorized group or member mutation into the shared preview in the same transaction. */
export async function prepareInvitationPreviewUpdate(db: Firestore, tx: Transaction, op: OutboxOperation) {
  if (op.operationKind === 'group.leave') return;
  const group = (await tx.get(doc(db, 'groups', op.groupId))).data();
  if (!group || typeof group.inviteToken !== 'string' || !activeGroup(group)) return;
  const ref = accessRef(db, group.inviteToken);
  const invite = (await tx.get(ref)).data() as GroupAccessCredential | undefined;
  if (!invite || invite.invitationId !== ref.id || invite.groupId !== op.groupId || invite.status !== 'active') return;

  const entity = (op.payload as { entity?: Record<string, unknown> }).entity;
  if (op.operationKind === 'group.update') {
    const groupName = entity?.name;
    if (typeof groupName === 'string' && groupName !== invite.groupName) {
      return () => tx.update(ref, { groupName, updatedAt: serverTimestamp() });
    }
    return;
  }

  const slots = { ...(invite.pendingSlots ?? {}) };
  const emailHashes = { ...(invite.pendingSlotEmailHashes ?? {}) };
  const previousName = Object.hasOwn(slots, op.entityId) ? slots[op.entityId] : undefined;
  const previousHash = Object.hasOwn(emailHashes, op.entityId) ? emailHashes[op.entityId] : undefined;
  if (op.operationKind !== 'member.delete' && pendingSlot(entity) &&
      (previousName !== undefined || Object.keys(slots).length < maxSlots)) {
    slots[op.entityId] = entity.displayName;
    const nextHash = await hashNormalizedEmail(typeof entity.email === 'string' ? entity.email : undefined);
    if (nextHash) emailHashes[op.entityId] = nextHash;
    else delete emailHashes[op.entityId];
  } else {
    delete slots[op.entityId];
    delete emailHashes[op.entityId];
  }
  const nextName = Object.hasOwn(slots, op.entityId) ? slots[op.entityId] : undefined;
  const nextHash = Object.hasOwn(emailHashes, op.entityId) ? emailHashes[op.entityId] : undefined;
  if (nextName === previousName && nextHash === previousHash) return;
  return () => tx.update(ref, {
    pendingSlots: slots,
    pendingSlotEmailHashes: emailHashes,
    updatedAt: serverTimestamp(),
  });
}

async function resolvePreview(
  db: Firestore, input: JoinCredential,
  read: (ref: ReturnType<typeof accessRef>) => Promise<GroupAccessCredential | undefined>,
): Promise<GroupAccessCredential | undefined> {
  const entry = await read(accessRef(db, input.key));
  if (!entry) return undefined;
  if (entry.credentialKey !== input.key || entry.credentialType !== input.kind || entry.status !== 'active') {
    throw new Error(unavailable);
  }
  if (!entry.invitationId || input.kind === 'link') return entry;
  if (!/^[A-Za-z0-9]{20,64}$/.test(entry.invitationId)) throw new Error(unavailable);
  const canonical = await read(accessRef(db, entry.invitationId));
  if (!canonical || !matchesCredential(canonical, entry.invitationId, 'link', entry.groupId) ||
      canonical.invitationId !== entry.invitationId || canonical.status !== 'active') throw new Error(unavailable);
  return canonical;
}

export function readConstantInvitation(db: Firestore, input: JoinCredential) {
  return resolvePreview(db, input, async ref => (await getDocFromServer(ref)).data() as GroupAccessCredential | undefined);
}

export async function claimConstantInvitation(
  db: Firestore, credential: JoinCredential, groupId: string, account: { uid: string; email: string; displayName: string; mobile?: string | null },
  selectedMemberId: string | undefined,
): Promise<{ memberId?: string }> {
  const { uid, email, displayName, mobile } = account;
  const validMobile = isValidIndianMobile(mobile) ? mobile!.trim() : undefined;
  const userEmailHash = await hashNormalizedEmail(email);
  const groupRef = doc(db, 'groups', groupId);
  const receiptRef = doc(groupRef, 'joinReceipts', uid);
  const indexRef = doc(db, 'users', uid, 'groupIndex', groupId);

  // Only active members can read groups/{groupId}. Pre-check before writing so re-taps return idempotently
  // without leaking non-member reads inside the atomic join transaction.
  const preGroupSnap = await getDocFromServer(groupRef).catch(() => null);
  if (preGroupSnap?.exists()) {
    const preGroup = preGroupSnap.data();
    if (!activeGroup(preGroup)) throw new Error(unavailable);
    if (Array.isArray(preGroup.memberUIDs) && preGroup.memberUIDs.includes(uid)) {
      const priorSnap = await getDocFromServer(receiptRef).catch(() => null);
      if (priorSnap?.exists()) {
        const prior = priorSnap.data();
        if (prior.uid !== uid || prior.groupId !== groupId || typeof prior.memberId !== 'string') {
          throw new Error('The server could not confirm your previous membership.');
        }
        return { memberId: prior.memberId };
      }
      return {};
    }
  }

  try {
    return await runTransaction(db, async tx => {
      const [receipt, invite] = await Promise.all([
        tx.get(receiptRef),
        resolvePreview(db, credential, async ref => (await tx.get(ref)).data() as GroupAccessCredential | undefined),
      ]);
      if (!invite || invite.groupId !== groupId) throw new Error(unavailable);

      // If a previous join receipt exists while the caller is no longer in memberUIDs,
      // they previously left or were removed and must rejoin via their freshly re-invited historical slot.
      if (receipt.exists() && !selectedMemberId) {
        throw new Error(
          'You previously joined and later left or were removed from this group. Ask an active member to re-invite your historical member slot, then select that slot to rejoin.',
        );
      }

      if (selectedMemberId) {
        if (!Object.hasOwn(invite.pendingSlots ?? {}, selectedMemberId)) throw new Error(unavailableSlot);
        const expectedEmailHash = invite.pendingSlotEmailHashes?.[selectedMemberId];
        if (!expectedEmailHash) {
          throw new Error('This name-only slot requires an active group member to assign your verified Gmail address before linking.');
        }
        if (!userEmailHash || expectedEmailHash.toLowerCase() !== userEmailHash.toLowerCase()) {
          throw new Error('This member slot is reserved for a different verified Gmail address.');
        }
      }

      const memberId = selectedMemberId ?? `m_${uid}`;
      const memberRef = doc(groupRef, 'members', memberId);
      const role = 'member' as const;
      tx.set(receiptRef, {
        uid, groupId, memberId, credentialKey: credential.key, credentialType: credential.kind,
        displayName, email, joinedAt: serverTimestamp(),
      });
      if (selectedMemberId) {
        tx.update(memberRef, {
          status: 'active', uid, accountUid: uid, invitationClaimUid: uid,
          previousBoundUid: deleteField(),
        });
        tx.update(groupRef, {
          memberUIDs: arrayUnion(uid),
          departedMemberUIDs: arrayRemove(uid),
        });
        const remaining = { ...invite.pendingSlots };
        const remainingHashes = { ...(invite.pendingSlotEmailHashes ?? {}) };
        delete remaining[memberId];
        delete remainingHashes[memberId];
        tx.update(accessRef(db, invite.credentialKey), {
          pendingSlots: remaining,
          pendingSlotEmailHashes: remainingHashes,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(memberRef, {
          id: memberId, memberId, groupId, displayName, role, status: 'active', uid, accountUid: uid,
          email: email.trim().toLowerCase(),
          ...(validMobile ? { phone: validMobile } : {}),
          joinedAt: serverTimestamp(), revision: 1, localRevision: 1, lastOperationId: `join_${uid}`,
        });
        tx.update(groupRef, { memberUIDs: arrayUnion(uid), memberIds: arrayUnion(memberId) });
      }
      tx.set(indexRef, { groupId, groupName: invite.groupName, role, joinedAt: serverTimestamp() });
      return { memberId };
    });
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === 'permission-denied') {
      throw new Error(
        selectedMemberId
          ? 'This member slot is not eligible to be claimed by your Google account. If you previously left or were removed, ensure an active member has re-invited your original slot.'
          : 'You cannot join as a new member here. If you previously left or were removed from this group, ask an active member to re-invite your historical slot with your verified Gmail and select that slot when rejoining.',
      );
    }
    throw err;
  }
}
