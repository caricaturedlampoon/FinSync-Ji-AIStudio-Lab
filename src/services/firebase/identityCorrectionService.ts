/**
 * FinSync - Identity Correction Service
 * Safely corrects mislinked Google accounts or mutual member-account swaps
 * while preserving immutable internal member IDs and historical financial records.
 */

import {
  collection,
  doc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import type { IdentityCorrectionRequest } from '../../types/groupExpense';
import type { GroupExpenseRepository } from '../../groupExpenseRepository/repository';
import type { ActorContext, Member } from '../../groupExpenseRepository/domain';
import { getFirestoreDB } from './firebaseConfig';
import { requireSharedGroupSession, type GroupAuthUser } from './authService';

function toTimestampMs(value: unknown): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    const ms = (value as { toMillis: () => number }).toMillis();
    if (Number.isSafeInteger(ms) && ms >= 0) return ms;
  }
  return Date.now();
}

function readAllPages<T>(readPage: (req: { limit: number; cursor?: string }) => Promise<{ items: T[]; nextCursor?: string }>): Promise<T[]> {
  return (async () => {
    const items: T[] = [];
    let cursor: string | undefined;
    do {
      const page = await readPage({ limit: 200, cursor });
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  })();
}

export function subscribeIdentityCorrectionRequests(
  groupId: string,
  onRequests: (requests: IdentityCorrectionRequest[]) => void,
): () => void {
  const db = getFirestoreDB();
  if (!db || !groupId) {
    onRequests([]);
    return () => {};
  }
  const colRef = collection(db, 'groups', groupId, 'identityCorrectionRequests');
  return onSnapshot(
    colRef,
    (snapshot) => {
      const requests: IdentityCorrectionRequest[] = snapshot.docs.map((row) => {
        const d = row.data() as Record<string, unknown>;
        return {
          id: String(d.id || row.id),
          groupId: String(d.groupId || groupId),
          mode: d.mode === 'swap' ? 'swap' : 'transfer',
          sourceMemberId: String(d.sourceMemberId || ''),
          sourceDisplayName: String(d.sourceDisplayName || 'Member'),
          sourceUid: typeof d.sourceUid === 'string' ? d.sourceUid : null,
          sourceEmail: typeof d.sourceEmail === 'string' ? d.sourceEmail : null,
          targetMemberId: typeof d.targetMemberId === 'string' ? d.targetMemberId : null,
          targetUid: typeof d.targetUid === 'string' ? d.targetUid : null,
          targetEmail: String(d.targetEmail || ''),
          targetDisplayName: typeof d.targetDisplayName === 'string' ? d.targetDisplayName : undefined,
          requestedByUid: String(d.requestedByUid || ''),
          requestedByMemberId: String(d.requestedByMemberId || ''),
          requiresApproval: Boolean(d.requiresApproval),
          approvedByUid: typeof d.approvedByUid === 'string' ? d.approvedByUid : null,
          approvedByMemberId: typeof d.approvedByMemberId === 'string' ? d.approvedByMemberId : null,
          approvedByUids: Array.isArray(d.approvedByUids) ? d.approvedByUids.filter((u): u is string => typeof u === 'string') : [],
          status: (d.status as IdentityCorrectionRequest['status']) || 'pending',
          hasFinancialHistory: Boolean(d.hasFinancialHistory),
          baseFinancialRevision: Number(d.baseFinancialRevision || 1),
          baseMembershipRevision: Number(d.baseMembershipRevision || 1),
          createdAt: toTimestampMs(d.createdAt),
          updatedAt: toTimestampMs(d.updatedAt),
          completedAt: d.completedAt ? toTimestampMs(d.completedAt) : undefined,
          completedByUid: typeof d.completedByUid === 'string' ? d.completedByUid : null,
          rejectionReason: typeof d.rejectionReason === 'string' ? d.rejectionReason : undefined,
        };
      });
      requests.sort((a, b) => b.createdAt - a.createdAt);
      onRequests(requests);
    },
    () => {
      onRequests([]);
    },
  );
}

/**
 * Creates a request either to transfer a member slot to an intended verified Gmail (`mode: 'transfer'`)
 * or to swap two active members who claimed each other's slots (`mode: 'swap'`).
 */
export async function createIdentityCorrectionRequest(
  repo: GroupExpenseRepository,
  params: {
    groupId: string;
    mode: 'transfer' | 'swap';
    sourceMemberId: string;
    targetMemberId?: string;
    targetEmail?: string;
  },
  actorUser: GroupAuthUser,
): Promise<IdentityCorrectionRequest> {
  const db = getFirestoreDB();
  const { uid } = await requireSharedGroupSession(actorUser.uid);
  if (!db) {
    throw new Error('Sign in with Google before requesting member identity correction.');
  }

  await repo.initialize();
  const [group, members, expenses, settlements, conflicts, outbox] = await Promise.all([
    repo.getGroup(params.groupId),
    readAllPages((page) => repo.listMembers(params.groupId, page)),
    readAllPages((page) => repo.listExpenses(params.groupId, page)),
    readAllPages((page) => repo.listSettlements(params.groupId, page)),
    readAllPages((page) => repo.listConflicts(params.groupId, page)),
    repo.listPendingOutbox({ limit: 50 }),
  ]);

  if (!group || group.deletedAt || group.isTerminal ||
      (group.deletionStatus && group.deletionStatus !== 'active')) {
    throw new Error('Group is closed, deleted, or unavailable.');
  }
  if (group.publicationState !== 'published') {
    throw new Error('Share or sync this group to cloud before creating an identity correction request.');
  }
  if (conflicts.some(c => !c.resolvedAt)) {
    throw new Error('Resolve all sync conflicts before requesting identity correction.');
  }
  if (outbox.items.some(op => op.groupId === params.groupId && (op.status === 'pending' || op.status === 'leased'))) {
    throw new Error('Wait for pending cloud sync operations to complete first.');
  }

  const source = members.find(m => m.id === params.sourceMemberId && m.deletedAt === undefined);
  if (!source) throw new Error('Source member slot does not exist.');
  if (source.role === 'admin' || source.accountUid === group.publicationIntent?.ownerUid) {
    throw new Error('The group creator/admin identity cannot be reassigned.');
  }
  const actorMember = members.find(m => m.accountUid === uid && m.status === 'active');
  if (!actorMember) throw new Error('Only active group members or the group creator can initiate identity correction.');

  const requestId = `icr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const hasFinancialHistory = expenses.length > 0 || settlements.length > 0;
  const baseMembershipRevision = members.reduce((sum, m) => sum + (m.revision || 1), 0);

  if (params.mode === 'swap') {
    if (!params.targetMemberId || params.targetMemberId === params.sourceMemberId) {
      throw new Error('Select a second active member slot to swap accounts.');
    }
    const target = members.find(m => m.id === params.targetMemberId && m.deletedAt === undefined);
    if (!target || target.role === 'admin') {
      throw new Error('The second swap member must be a non-admin member.');
    }
    if (source.status !== 'active' || !source.accountUid || target.status !== 'active' || !target.accountUid) {
      throw new Error('Both members must currently be linked to active Google accounts for a mutual swap.');
    }
    if (source.accountUid === target.accountUid) {
      throw new Error('Both slots reference the same account UID.');
    }

    const reqDoc: IdentityCorrectionRequest = {
      id: requestId,
      groupId: params.groupId,
      mode: 'swap',
      sourceMemberId: source.id,
      sourceDisplayName: source.displayName,
      sourceUid: source.accountUid,
      sourceEmail: source.email ?? null,
      targetMemberId: target.id,
      targetUid: target.accountUid,
      targetEmail: target.email || '',
      targetDisplayName: target.displayName,
      requestedByUid: uid,
      requestedByMemberId: actorMember.id,
      requiresApproval: true,
      approvedByUids: [uid],
      status: 'pending',
      hasFinancialHistory,
      baseFinancialRevision: group.revision || 1,
      baseMembershipRevision,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await setDoc(doc(db, 'groups', params.groupId, 'identityCorrectionRequests', requestId), {
      ...reqDoc,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return reqDoc;
  }

  // Transfer mode: move sourceMemberId from wrong account to targetEmail
  const normalizedTargetEmail = params.targetEmail?.trim().toLowerCase() || '';
  if (!normalizedTargetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedTargetEmail)) {
    throw new Error('Enter a valid intended Gmail address for identity transfer.');
  }
  const duplicateEmailMember = members.find(
    m => m.id !== source.id && m.deletedAt === undefined && m.email?.trim().toLowerCase() === normalizedTargetEmail,
  );
  if (duplicateEmailMember) {
    throw new Error(`Email ${normalizedTargetEmail} is already assigned to ${duplicateEmailMember.displayName} in this group.`);
  }

  const isOwnerInitiated = actorMember.role === 'admin';
  if (!isOwnerInitiated && source.accountUid !== uid) {
    throw new Error('You can only initiate identity transfer for your own linked account or ask the group creator.');
  }

  const reqDoc: IdentityCorrectionRequest = {
    id: requestId,
    groupId: params.groupId,
    mode: 'transfer',
    sourceMemberId: source.id,
    sourceDisplayName: source.displayName,
    sourceUid: source.accountUid ?? null,
    sourceEmail: source.email ?? null,
    targetMemberId: null,
    targetUid: null,
    targetEmail: normalizedTargetEmail,
    requestedByUid: uid,
    requestedByMemberId: actorMember.id,
    requiresApproval: true,
    approvedByUids: [uid],
    status: 'pending',
    hasFinancialHistory,
    baseFinancialRevision: group.revision || 1,
    baseMembershipRevision,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  await setDoc(doc(db, 'groups', params.groupId, 'identityCorrectionRequests', requestId), {
    ...reqDoc,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return reqDoc;
}

/**
 * Approves a swap/transfer request, or executes it atomically once required confirmations are met.
 * Preserves immutable member IDs and all existing expenses/settlements.
 */
export async function approveOrExecuteIdentityCorrection(
  repo: GroupExpenseRepository,
  groupId: string,
  requestId: string,
  actorUser: GroupAuthUser,
): Promise<{ status: 'approved' | 'completed'; localUpdated?: Member[] }> {
  const db = getFirestoreDB();
  const account = await requireSharedGroupSession(actorUser.uid);
  const { uid } = account;
  const normalizedActorEmail = account.email?.trim().toLowerCase() || '';
  if (!db || !normalizedActorEmail) {
    throw new Error('Sign in with Google to confirm this identity correction.');
  }

  const groupRef = doc(db, 'groups', groupId);
  const reqRef = doc(groupRef, 'identityCorrectionRequests', requestId);

  const outcome = await runTransaction(db, async (tx) => {
    const [groupSnap, reqSnap] = await Promise.all([tx.get(groupRef), tx.get(reqRef)]);
    const groupData = groupSnap.data() as Record<string, unknown> | undefined;
    const reqData = reqSnap.data() as Record<string, unknown> | undefined;
    if (!groupData || groupData.isDeleted || groupData.isTerminal ||
        (typeof groupData.deletionStatus === 'string' && groupData.deletionStatus !== 'active')) {
      throw new Error('This group is closed or inactive.');
    }
    if (!reqData || (reqData.status !== 'pending' && reqData.status !== 'approved')) {
      throw new Error('This identity correction request is no longer pending.');
    }

    const mode = reqData.mode === 'swap' ? 'swap' : 'transfer';
    const approvals = new Set<string>(
      Array.isArray(reqData.approvedByUids) ? reqData.approvedByUids.filter((u): u is string => typeof u === 'string') : [],
    );

    if (mode === 'swap') {
      const sourceMemberId = String(reqData.sourceMemberId || '');
      const targetMemberId = String(reqData.targetMemberId || '');
      const sourceMemberRef = doc(groupRef, 'members', sourceMemberId);
      const targetMemberRef = doc(groupRef, 'members', targetMemberId);
      const [sourceSnap, targetSnap] = await Promise.all([tx.get(sourceMemberRef), tx.get(targetMemberRef)]);
      const sourceDoc = sourceSnap.data() as Record<string, unknown> | undefined;
      const targetDoc = targetSnap.data() as Record<string, unknown> | undefined;
      if (!sourceDoc || !targetDoc || sourceDoc.role === 'admin' || targetDoc.role === 'admin') {
        throw new Error('Invalid member slots for swap.');
      }
      const sUid = typeof sourceDoc.uid === 'string' ? sourceDoc.uid : '';
      const tUid = typeof targetDoc.uid === 'string' ? targetDoc.uid : '';
      if (!sUid || !tUid || sUid !== reqData.sourceUid || tUid !== reqData.targetUid) {
        throw new Error('Member account bindings changed since the swap was requested.');
      }
      if (uid !== sUid && uid !== tUid && uid !== groupData.createdBy) {
        throw new Error('You are not authorized to approve this member swap.');
      }
      approvals.add(uid);

      const readyToExecute = approvals.has(sUid) && approvals.has(tUid);
      if (!readyToExecute) {
        tx.update(reqRef, {
          approvedByUids: Array.from(approvals),
          updatedAt: serverTimestamp(),
        });
        return { executed: false as const, patches: [] };
      }

      const nextSourceEmail = typeof targetDoc.email === 'string' ? targetDoc.email : (reqData.targetEmail as string | null) || null;
      const nextTargetEmail = typeof sourceDoc.email === 'string' ? sourceDoc.email : (reqData.sourceEmail as string | null) || null;
      const nextSourceRev = (Number(sourceDoc.revision) || 1) + 1;
      const nextTargetRev = (Number(targetDoc.revision) || 1) + 1;

      tx.update(sourceMemberRef, {
        uid: tUid,
        accountUid: tUid,
        invitationClaimUid: tUid,
        email: nextSourceEmail,
        lastIdentityCorrectionId: requestId,
        revision: nextSourceRev,
        localRevision: nextSourceRev,
        updatedAt: Date.now(),
      });
      tx.update(targetMemberRef, {
        uid: sUid,
        accountUid: sUid,
        invitationClaimUid: sUid,
        email: nextTargetEmail,
        lastIdentityCorrectionId: requestId,
        revision: nextTargetRev,
        localRevision: nextTargetRev,
        updatedAt: Date.now(),
      });
      tx.update(reqRef, {
        status: 'completed',
        approvedByUids: Array.from(approvals),
        completedAt: serverTimestamp(),
        completedByUid: uid,
        updatedAt: serverTimestamp(),
      });
      return {
        executed: true as const,
        patches: [
          { memberId: sourceMemberId, status: 'active' as const, accountUid: tUid, email: nextSourceEmail },
          { memberId: targetMemberId, status: 'active' as const, accountUid: sUid, email: nextTargetEmail },
        ],
      };
    }

    // mode === 'transfer'
    const sourceMemberId = String(reqData.sourceMemberId || '');
    const sourceMemberRef = doc(groupRef, 'members', sourceMemberId);
    const sourceSnap = await tx.get(sourceMemberRef);
    const sourceDoc = sourceSnap.data() as Record<string, unknown> | undefined;
    if (!sourceDoc || sourceDoc.role === 'admin' || sourceDoc.uid === groupData.createdBy) {
      throw new Error('Group creator slot cannot be transferred.');
    }
    const targetEmail = String(reqData.targetEmail || '').trim().toLowerCase();
    const isTargetRecipient = normalizedActorEmail === targetEmail;
    const isOwner = uid === groupData.createdBy;
    const isCurrentHolder = sourceDoc.uid === uid;
    if (!isTargetRecipient && !isOwner && !isCurrentHolder) {
      throw new Error('Only the intended Gmail recipient, linked holder, or group creator can confirm this transfer.');
    }

    if (!isTargetRecipient) {
      approvals.add(uid);
      tx.update(reqRef, {
        approvedByUids: Array.from(approvals),
        status: 'approved',
        approvedByUid: uid,
        updatedAt: serverTimestamp(),
      });
      return { executed: false as const, patches: [] };
    }

    // Recipient verified email matches targetEmail -> verify approval requirement and execute atomically
    const hasAuthority = approvals.has(String(groupData.createdBy || '')) ||
      (typeof sourceDoc.uid === 'string' && approvals.has(sourceDoc.uid));
    if (reqData.requiresApproval && !hasAuthority) {
      throw new Error('The group creator or current linked account must approve before transfer.');
    }

    const currentMemberUIDs = Array.isArray(groupData.memberUIDs) ? [...(groupData.memberUIDs as string[])] : [];
    const oldUid = typeof sourceDoc.uid === 'string' ? sourceDoc.uid : null;
    if (currentMemberUIDs.includes(uid) && oldUid !== uid) {
      throw new Error('Your Google account is already linked to another member slot in this group.');
    }
    const nextMemberUIDs = Array.from(
      new Set([...currentMemberUIDs.filter(u => u !== oldUid), uid]),
    );
    const nextRev = (Number(sourceDoc.revision) || 1) + 1;

    tx.set(doc(groupRef, 'joinReceipts', uid), {
      uid,
      groupId,
      memberId: sourceMemberId,
      credentialKey: requestId,
      credentialType: 'identity_transfer',
      displayName: String(sourceDoc.displayName || actorUser.displayName || normalizedActorEmail.split('@')[0] || 'Member').slice(0, 100),
      email: normalizedActorEmail,
      joinedAt: serverTimestamp(),
    });
    tx.update(sourceMemberRef, {
      status: 'active',
      uid,
      accountUid: uid,
      invitationClaimUid: uid,
      email: targetEmail,
      lastIdentityCorrectionId: requestId,
      revision: nextRev,
      localRevision: nextRev,
      updatedAt: Date.now(),
    });
    tx.update(groupRef, {
      memberUIDs: nextMemberUIDs,
      updatedAt: Date.now(),
    });
    tx.set(doc(db, 'users', uid, 'groupIndex', groupId), {
      groupId,
      groupName: String(groupData.name || 'Shared Group'),
      role: 'member',
      joinedAt: serverTimestamp(),
    });
    tx.update(reqRef, {
      status: 'completed',
      targetUid: uid,
      approvedByUids: Array.from(new Set([...approvals, uid])),
      completedAt: serverTimestamp(),
      completedByUid: uid,
      updatedAt: serverTimestamp(),
    });
    return {
      executed: true as const,
      patches: [
        { memberId: sourceMemberId, status: 'active' as const, accountUid: uid, email: targetEmail },
      ],
    };
  });

  if (!outcome.executed) {
    return { status: 'approved' };
  }

  // Ensure local repository reflects the corrected bindings cleanly.
  const localGroup = await repo.getGroup(groupId);
  if (localGroup) {
    const actor: ActorContext = {
      localIdentityId: uid,
      deviceId: 'device_default',
      authenticatedUploaderUid: uid,
    };
    const updated = await repo.applyIdentityCorrectionLocally(groupId, outcome.patches, actor).catch(() => []);
    return { status: 'completed', localUpdated: updated };
  }
  return { status: 'completed' };
}

export async function cancelOrRejectIdentityCorrection(
  groupId: string,
  requestId: string,
  action: 'cancelled' | 'rejected',
  reason?: string,
): Promise<void> {
  const db = getFirestoreDB();
  await requireSharedGroupSession();
  if (!db) throw new Error('Cloud synchronization is unavailable.');
  await updateDoc(doc(db, 'groups', groupId, 'identityCorrectionRequests', requestId), {
    status: action,
    ...(reason ? { rejectionReason: reason } : {}),
    updatedAt: serverTimestamp(),
  });
}
