import {
  arrayRemove,
  arrayUnion,
  deleteField,
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  runTransaction,
  serverTimestamp,
  type Firestore,
  type Transaction,
} from 'firebase/firestore';
import type { Group, Member, OutboxOperation, Settlement } from '../../groupExpenseRepository/domain';
import {
  hashExpenseRevisionProof,
  hashMemberSnapshot,
  hashRemoteCausalEnvelope,
  hashSettlementSnapshot,
} from '../../groupExpenseRepository/indexedDbRepository';
import { FinancialHeadConflict, type ExpenseRevisionProof, type RemoteRecord } from '../../groupExpenseRepository/repository';
import { prepareInvitationPreviewUpdate, publishConstantInvitation } from './constantInvitation';
import { publishOrUpdateEmailSlotInvite, revokeEmailSlotInviteForSlot } from './emailSlotInviteService';
import { publishMemberRemovalNotice } from './removalNoticeService';
import { getCurrentGroupUser } from './authService';
import { CLOUD_GROUP_DELETION_ENABLED, verifyServerGroupFinancialZero } from './cloudGroupDeletion';
import { runFinancialTransaction, type FinancialRevisionCommit } from './financialRevision';
import { decodeExpenseDocument } from './expenseWire';
import { validateDirectSettlement } from '../../utils/groupBalanceEngine';
import {
  captureMemberProtection,
  protectionManifestForCommit,
  type MemberProtectionCapture,
} from './memberProtection';

type Fields = Record<string, unknown>;

function toTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    const ms = (value as { toMillis: () => number }).toMillis();
    if (Number.isSafeInteger(ms) && ms >= 0) return ms;
  }
  return undefined;
}

function stripUndefinedFields<T extends Fields>(record: T): Fields {
  const clean: Fields = {};
  for (const [k, v] of Object.entries(record)) {
    if (v !== undefined) clean[k] = v;
  }
  return clean;
}

export async function decodeMemberDocument(
  groupId: string,
  memberId: string,
  data: Fields,
): Promise<Extract<RemoteRecord, { kind: 'member' }>> {
  const isDigest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const createdAt = toTimestampMs(data.createdAt) ?? toTimestampMs(data.joinedAt) ?? Date.now();
  const updatedAt = toTimestampMs(data.updatedAt) ?? createdAt;
  const leftAt = toTimestampMs(data.leftAt);
  const removedAt = toTimestampMs(data.removedAt);
  const cloudDeletionConsentAt = toTimestampMs(data.cloudDeletionConsentAt);
  const reinvitedAt = toTimestampMs(data.reinvitedAt);
  const deletedAt = toTimestampMs(data.deletedAt);
  const causalHeadOperationIds = Array.isArray(data.causalHeadOperationIds)
    ? data.causalHeadOperationIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  const causalAncestorOperationIds = Array.isArray(data.causalAncestorOperationIds)
    ? data.causalAncestorOperationIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : undefined;
  const revision = Number.isSafeInteger(data.revision) && Number(data.revision) >= 1 ? Number(data.revision) : 1;
  const localRevision = Number.isSafeInteger(data.localRevision) && Number(data.localRevision) >= 1 ? Number(data.localRevision) : revision;
  const accountUid = typeof data.accountUid === 'string'
    ? data.accountUid
    : typeof data.uid === 'string'
      ? data.uid
      : null;

  const member: Member = {
    id: typeof data.id === 'string' ? data.id : memberId,
    groupId: typeof data.groupId === 'string' ? data.groupId : groupId,
    displayName: typeof data.displayName === 'string' && data.displayName ? data.displayName : 'Member',
    role: data.role === 'admin' ? 'admin' : 'member',
    status: (data.status === 'active' || data.status === 'pending' || data.status === 'removed' || data.status === 'left')
      ? data.status
      : 'active',
    accountUid,
    ...(typeof data.email === 'string' && data.email ? { email: data.email } : data.email === null ? { email: null } : {}),
    ...(typeof data.phone === 'string' && data.phone ? { phone: data.phone } : data.phone === null ? { phone: null } : {}),
    ...(typeof data.upiId === 'string' && data.upiId ? { upiId: data.upiId } : data.upiId === null ? { upiId: null } : {}),
    ...(typeof data.photoURL === 'string' && data.photoURL ? { photoURL: data.photoURL } : data.photoURL === null ? { photoURL: null } : {}),
    ...(typeof data.invitedBy === 'string' && data.invitedBy ? { invitedBy: data.invitedBy } : {}),
    ...(leftAt !== undefined ? { leftAt } : {}),
    ...(removedAt !== undefined ? { removedAt } : {}),
    ...(cloudDeletionConsentAt !== undefined ? { cloudDeletionConsentAt } : {}),
    ...(reinvitedAt !== undefined ? { reinvitedAt } : {}),
    ...(typeof data.reinvitedBy === 'string' && data.reinvitedBy ? { reinvitedBy: data.reinvitedBy } : {}),
    ...(Number.isSafeInteger(data.membershipGeneration) && Number(data.membershipGeneration) >= 1
      ? { membershipGeneration: Number(data.membershipGeneration) } : {}),
    ...(typeof data.protectionId === 'string' && data.protectionId ? { protectionId: data.protectionId } : {}),
    ...(deletedAt !== undefined ? { deletedAt } : {}),
    ...(typeof data.payloadHash === 'string' ? { payloadHash: data.payloadHash } : {}),
    createdAt,
    updatedAt,
    revision,
    localRevision,
    syncStatus: 'synced',
    provenance: {
      kind: 'remote',
      localIdentityId: 'cloud',
      deviceId: 'server',
      authenticatedUploaderUid: typeof data.uid === 'string' ? data.uid : undefined,
    },
    causalHeadOperationIds,
    ...(causalAncestorOperationIds !== undefined ? { causalAncestorOperationIds } : {}),
  };

  const isVerifiedInvitationBinding = Boolean(
    data.invitationClaimUid &&
    data.invitationClaimUid === data.uid &&
    data.uid === data.accountUid &&
    data.status === 'active',
  );

  // Identity correction rules update uid/accountUid/email/revision in-place without writing a new operation receipt.
  if (typeof data.lastIdentityCorrectionId === 'string' && data.lastIdentityCorrectionId.length > 0) {
    member.payloadHash = await hashMemberSnapshot(member);
    return {
      kind: 'member',
      value: member,
      verifiedIdentityCorrectionId: data.lastIdentityCorrectionId,
      operationId: typeof data.lastOperationId === 'string' && data.lastOperationId
        ? data.lastOperationId
        : `op_identity_${memberId}`,
      parentOperationIds: [],
    };
  }

  const proof = data.memberRevision as ExpenseRevisionProof | undefined;
  if (proof) {
    if (
      member.id !== memberId ||
      member.groupId !== groupId ||
      proof.operationId !== data.lastOperationId ||
      proof.groupId !== groupId ||
      proof.entityId !== memberId ||
      proof.resultRevision !== member.revision ||
      !Array.isArray(proof.parentOperationIds) ||
      proof.parentOperationIds.length !== (member.revision === 1 ? 0 : 1) ||
      !Array.isArray(proof.causalAncestorOperationIds) ||
      JSON.stringify(proof.causalAncestorOperationIds) !== JSON.stringify(member.causalAncestorOperationIds ?? []) ||
      member.causalHeadOperationIds.length !== 1 ||
      member.causalHeadOperationIds[0] !== proof.operationId ||
      !isDigest(proof.envelopeHash) ||
      !isDigest(proof.payloadHash) ||
      proof.payloadHash !== data.payloadHash ||
      await hashExpenseRevisionProof(proof, 'member') !== proof.envelopeHash
    ) {
      throw new Error('Invalid member snapshot or causal revision proof.');
    }

    const directDigest = await hashMemberSnapshot(member);
    const bindingDigest = isVerifiedInvitationBinding
      ? await hashMemberSnapshot({ ...member, status: 'pending', accountUid: null })
      : undefined;
    // Invitation claims may add the joiner's registered phone without advancing the
    // member revision. Recover only the pre-claim null-phone snapshot whose digest
    // exactly matches the signed member revision proof.
    const nullPhoneBindingDigest = isVerifiedInvitationBinding && bindingDigest !== proof.payloadHash
      ? await hashMemberSnapshot({ ...member, status: 'pending', accountUid: null, phone: null })
      : undefined;
    if (directDigest !== proof.payloadHash && bindingDigest !== proof.payloadHash &&
        nullPhoneBindingDigest !== proof.payloadHash) {
      throw new Error('Invalid member snapshot digest.');
    }

    const record: Extract<RemoteRecord, { kind: 'member' }> = {
      kind: 'member',
      value: member,
      ...(isVerifiedInvitationBinding ? { verifiedInvitationBinding: true as const } : {}),
      ...(nullPhoneBindingDigest === proof.payloadHash && bindingDigest !== proof.payloadHash
        ? { verifiedInvitationOriginalPhone: null } : {}),
      operationId: proof.operationId,
      parentOperationIds: proof.parentOperationIds,
      ancestorProofs: undefined,
      causalEnvelopeVersion: 1,
      causalEnvelopeHash: proof.envelopeHash,
      requireVerifiedCausality: true,
    };
    if (await hashRemoteCausalEnvelope(record) !== proof.envelopeHash) {
      throw new Error('Invalid member causal envelope hash.');
    }
    return record;
  }

  // Legacy member slot without memberRevision proof or direct self-join (`join_<uid>`).
  if (revision === 1 && accountUid && data.lastOperationId === `join_${accountUid}`) {
    member.causalHeadOperationIds = [data.lastOperationId];
  }
  member.payloadHash = await hashMemberSnapshot(member);
  return {
    kind: 'member',
    value: member,
    ...(isVerifiedInvitationBinding ? { verifiedInvitationBinding: true as const } : {}),
    operationId: typeof data.lastOperationId === 'string' && data.lastOperationId
      ? data.lastOperationId
      : `op_remote_member_${memberId}`,
    parentOperationIds: [],
  };
}

export async function decodeSettlementDocument(groupId: string, settlementId: string, data: Fields) {
  const settlement = data as unknown as Settlement;
  const proof = data.settlementRevision as ExpenseRevisionProof | undefined;
  const isDigest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (!proof || settlement.id !== settlementId || settlement.groupId !== groupId ||
      proof.operationId !== data.lastOperationId || proof.groupId !== groupId || proof.entityId !== settlementId ||
      proof.resultRevision !== settlement.revision || !Number.isSafeInteger(settlement.revision) || settlement.revision < 1 ||
      !Array.isArray(proof.parentOperationIds) || proof.parentOperationIds.length !== (settlement.revision === 1 ? 0 : 1) ||
      !Array.isArray(proof.causalAncestorOperationIds) || !Array.isArray(settlement.causalAncestorOperationIds) ||
      JSON.stringify(proof.causalAncestorOperationIds) !== JSON.stringify(settlement.causalAncestorOperationIds) ||
      !Array.isArray(settlement.causalHeadOperationIds) || settlement.causalHeadOperationIds.length !== 1 ||
      settlement.causalHeadOperationIds[0] !== proof.operationId ||
      !isDigest(proof.envelopeHash) || !isDigest(proof.payloadHash) || proof.payloadHash !== settlement.payloadHash ||
      typeof settlement.payerMemberId !== 'string' || typeof settlement.receiverMemberId !== 'string' ||
      settlement.payerMemberId === settlement.receiverMemberId || !Number.isSafeInteger(settlement.amountPaise) ||
      settlement.amountPaise <= 0 || !['confirmed', 'proposed', 'rejected', 'reversed'].includes(settlement.status) ||
      (settlement.classification !== undefined && !['payment', 'non_cash_adjustment'].includes(settlement.classification)) ||
      !Number.isSafeInteger(settlement.createdAt) || !Number.isSafeInteger(settlement.updatedAt) ||
      await hashSettlementSnapshot(settlement) !== settlement.payloadHash) {
    throw new Error('Invalid settlement snapshot or revision proof.');
  }
  const { settlementRevision: _proof, lastOperationId: _head, ...value } = data;
  const record = {
    kind: 'settlement', value: { ...value, syncStatus: 'synced' } as unknown as Settlement,
    operationId: proof.operationId, parentOperationIds: proof.parentOperationIds,
    ancestorProofs: undefined as ExpenseRevisionProof[] | undefined,
    causalEnvelopeVersion: 1, causalEnvelopeHash: proof.envelopeHash, requireVerifiedCausality: true,
  } satisfies Extract<RemoteRecord, { kind: 'settlement' }>;
  if (await hashRemoteCausalEnvelope(record) !== proof.envelopeHash) throw new Error('Invalid settlement causal hash.');
  return record;
}
type PublicationIntent = NonNullable<Group['publicationIntent']>;

export class SharedSettlementBalanceError extends Error {
  readonly code = 'settlement-balance-changed';
}

export class SharedMembershipBalanceError extends Error {
  readonly code = 'membership-balance-changed';
}

async function validateSharedSettlement(
  db: Firestore, tx: Transaction, settlement: Settlement, uid: string,
): Promise<void> {
  const { groupId, payerMemberId, receiverMemberId } = settlement;
  const readParty = async (id: string) => (await tx.get(doc(db, 'groups', groupId, 'members', id))).data();
  const [payer, receiver, members, expenses, settlements] = await Promise.all([
    readParty(payerMemberId),
    readParty(receiverMemberId),
    getDocsFromServer(collection(db, 'groups', groupId, 'members')),
    getDocsFromServer(collection(db, 'groups', groupId, 'expenses')),
    getDocsFromServer(collection(db, 'groups', groupId, 'settlements')),
  ]);
  const eligible = (party: Fields | undefined) =>
    party && party.deletedAt === undefined && (party.status === 'active' || party.status === 'pending');
  if (!eligible(payer) || !eligible(receiver)) {
    throw new SharedSettlementBalanceError('Both settlement parties must be eligible members of this group.');
  }
  const roster = await Promise.all(members.docs.map(async row => {
    const { value } = await decodeMemberDocument(groupId, row.id, row.data());
    return { memberId: value.id, uid: value.accountUid, displayName: value.displayName, status: value.status };
  }));
  const recorders = roster.filter(member => member.status === 'active' && member.uid === uid &&
    settlement.provenance.authenticatedUploaderUid === uid && settlement.provenance.actorMemberId === member.memberId);
  if (recorders.length !== 1) {
    throw new SharedSettlementBalanceError('An authorized active group member must record this payment.');
  }
  const expenseAmounts = await Promise.all(expenses.docs.map(async row => {
    const { value } = await decodeExpenseDocument(groupId, row.id, row.data());
    const toAmount = ({ memberId, displayName, amountPaise }: typeof value.payers[number]) =>
      ({ uid: memberId, displayName, amountPaise });
    return {
      groupId, amountPaise: value.expense.amountPaise, isDeleted: value.expense.deletedAt !== undefined,
      payers: value.payers.map(toAmount), splits: value.splits.map(toAmount),
    };
  }));
  const settlementAmounts = await Promise.all(settlements.docs.map(async row => {
    const { value } = await decodeSettlementDocument(groupId, row.id, row.data());
    if (value.deletedAt !== undefined) return null;
    return {
      id: value.id, groupId, amountPaise: value.amountPaise, currency: value.currency, status: value.status,
      createdAt: value.createdAt, updatedAt: value.updatedAt, payerUID: value.payerMemberId,
      receiverUID: value.receiverMemberId, payerName: '', receiverName: '', date: value.date ?? '',
      createdBy: value.provenance.localIdentityId,
    };
  }));
  const validation = validateDirectSettlement({
    groupId, payerMemberId, receiverMemberId, amountPaise: settlement.amountPaise,
    memberUIDs: roster.map(member => member.memberId), members: roster, expenses: expenseAmounts,
    settlements: settlementAmounts.filter(row => row !== null), excludeSettlementId: settlement.id,
  });
  if (!validation.valid) {
    throw new SharedSettlementBalanceError(validation.error ?? 'The shared settlement balance changed.');
  }
}

interface PublicationTransaction {
  readHead(): Promise<Fields | undefined>;
  readReceipt(): Promise<Fields | undefined>;
  writeHead(data: Fields, merge: boolean): void;
  writeReceipt(data: Fields): void;
  addMemberToGroup(memberId: string): void;
  removeMemberFromGroup?(uid: string, options?: { markDeparted?: boolean; clearDeparted?: boolean }): void;
  writeOwnerIndex(groupName: string): void;
  deleteSelfGroupIndex?(uid: string): void;
  beforeSettlementWrite?(settlement: Settlement): Promise<void>;
  beforeMembershipWrite?(memberId: string, targetUid?: string): Promise<void>;
  writeProtectionFinalization?(): void;
  writeRemovalNotice?(): void;
  onPostCommit?: (info: { removedUid?: string }) => void;
}

export async function publishGroupRelatedOperation(
  db: Firestore,
  op: OutboxOperation,
  intent?: PublicationIntent,
  options?: { __testOverrideFlags?: { deletionEnabled?: boolean } },
): Promise<void> {
  if (op.operationKind === 'invitation.credentials') return publishConstantInvitation(db, op);
  const group = doc(db, 'groups', op.groupId);
  const head = op.entityKind === 'group' ? group :
    op.entityKind === 'member' ? doc(db, 'groups', op.groupId, 'members', op.entityId) :
    op.entityKind === 'settlement' ? doc(db, 'groups', op.groupId, 'settlements', op.entityId) :
    doc(db, 'groupInvitations', op.entityId);
  const receipt = doc(db, 'groups', op.groupId, 'operationReceipts', op.id);
  const isDeparture = op.operationKind === 'member.delete' || op.operationKind === 'group.leave';
  if (isDeparture &&
      !(options?.__testOverrideFlags?.deletionEnabled ?? CLOUD_GROUP_DELETION_ENABLED)) {
    throw new Error('Shared cloud departure and member removal are disabled in this release.');
  }
  let removedUidForNotice: string | undefined;
  let assignedFinancialRevision: number | undefined;
  let protectionCapture: MemberProtectionCapture | undefined;
  if (op.operationKind === 'member.delete') {
    const payload = JSON.parse(JSON.stringify(op.payload)) as Fields;
    const entity = payload.entity as Fields | undefined;
    const removedUid = typeof entity?.accountUid === 'string' && entity.accountUid
      ? entity.accountUid
      : (typeof entity?.uid === 'string' ? entity.uid : '');
    if (!removedUid) throw new Error('Member removal has no authenticated target UID.');
    protectionCapture = await captureMemberProtection(db, {
      groupId: op.groupId,
      memberId: op.entityId,
      removedUid,
      operationId: op.id,
    });
  }
  const execute = async (tx: Transaction, prepareRevision?: () => Promise<FinancialRevisionCommit>) => {
    const projectPreview = op.entityKind === 'member' || op.operationKind === 'group.update'
      ? await prepareInvitationPreviewUpdate(db, tx, op) : undefined;
    try {
      await publishGroupRelatedInTransaction(op, {
        readHead: async () => (await tx.get(head)).data(),
        readReceipt: async () => (await tx.get(receipt)).data(),
        writeHead: (data, merge) => {
          tx.set(head, data, { merge });
          projectPreview?.();
        },
        writeReceipt: data => tx.set(receipt, { ...data, ...(assignedFinancialRevision === undefined ? {} : { financialRevision: assignedFinancialRevision }), appliedAt: serverTimestamp() }),
        beforeSettlementWrite: async settlement => {
          if (!prepareRevision) throw new Error('Settlement publication requires a financial revision.');
          const commitRevision = await prepareRevision();
          assignedFinancialRevision = commitRevision.financialRevision;
          if (settlement.deletedAt === undefined && settlement.status === 'confirmed') {
            await validateSharedSettlement(db, tx, settlement, op.authenticatedUploaderUid!);
          }
          commitRevision();
        },
        addMemberToGroup: memberId => tx.update(group, { memberIds: arrayUnion(memberId) }),
        beforeMembershipWrite: async (memberId, targetUid) => {
          if (!prepareRevision) throw new Error('Shared membership changes require a financial revision.');
          const commitRevision = await prepareRevision();
          assignedFinancialRevision = commitRevision.financialRevision;
          if (protectionCapture &&
              protectionCapture.manifest.captureFinancialRevision !== commitRevision.financialRevision - 1) {
            throw new SharedMembershipBalanceError('Protection capture is stale; retry from the current financial revision.');
          }
          if (protectionCapture) {
            const staged = await tx.get(protectionCapture.protectionRef);
            if (!staged.exists() || staged.data()?.state !== 'staging' ||
                staged.data()?.removalOperationId !== op.id ||
                staged.data()?.protectedDigest !== protectionCapture.manifest.protectedDigest) {
              throw new SharedMembershipBalanceError('Protection capture is incomplete or was replaced.');
            }
          }
          const financial = await verifyServerGroupFinancialZero(db, op.groupId, { targetMemberId: memberId });
          if (!financial.ok) throw new SharedMembershipBalanceError(financial.reason ?? 'The member balance changed.');
          commitRevision(targetUid ? {
            memberUIDs: arrayRemove(targetUid),
            departedMemberUIDs: arrayUnion(targetUid),
            departedMemberIds: arrayUnion(memberId),
          } : undefined);
        },
        writeProtectionFinalization: () => {
          if (!protectionCapture) return;
          tx.set(protectionCapture.protectionRef, {
            ...protectionManifestForCommit(protectionCapture, serverTimestamp()),
            removalBoundaryFinancialRevision: assignedFinancialRevision,
          }, { merge: false });
        },
        writeRemovalNotice: () => {
          if (!protectionCapture) return;
          const manifest = protectionCapture.manifest;
          tx.set(doc(db, 'users', manifest.removedUid, 'removalNotices', op.groupId), {
            groupId: op.groupId,
            groupName: 'Shared Group',
            memberId: manifest.memberId,
            removedUid: manifest.removedUid,
            removedByUid: op.authenticatedUploaderUid,
            removedByName: op.actorMemberId ?? 'Group Member',
            removedAt: (() => {
              const entity = (JSON.parse(JSON.stringify(op.payload)) as Fields).entity as Fields | undefined;
              return typeof entity?.removedAt === 'number' ? entity.removedAt
                : (typeof entity?.deletedAt === 'number' ? entity.deletedAt : Date.now());
            })(),
            membershipGeneration: manifest.membershipGeneration,
            protectionId: manifest.protectionId,
            protectedDigest: manifest.protectedDigest,
            removalOperationId: op.id,
            removalBoundaryFinancialRevision: assignedFinancialRevision,
          }, { merge: false });
        },
        writeOwnerIndex: groupName => tx.set(doc(db, 'users', op.authenticatedUploaderUid!, 'groupIndex', op.groupId), {
          groupId: op.groupId, groupName, role: 'admin', joinedAt: serverTimestamp(),
        }, { merge: true }),
        deleteSelfGroupIndex: uid => tx.delete(doc(db, 'users', uid, 'groupIndex', op.groupId)),
        onPostCommit: info => {
          if (info.removedUid) removedUidForNotice = info.removedUid;
        },
      }, intent, options);
      return null;
    } catch (error) {
      // A read-only transaction still verifies the revision. Retry validation if another write won.
      if (error instanceof SharedSettlementBalanceError || error instanceof SharedMembershipBalanceError) return error;
      throw error;
    }
  };
  const rejection = op.entityKind === 'settlement' || isDeparture
    ? await runFinancialTransaction(db, op.groupId, op.id, execute)
    : await runTransaction(db, tx => execute(tx));
  if (rejection) throw rejection;

  // Post-commit best-effort Spark notifications & email slot invites (never block or fail core commit)
  if (op.entityKind === 'member') {
    const payload = JSON.parse(JSON.stringify(op.payload)) as Fields;
    const entity = payload.entity as (Partial<Member> & Fields) | undefined;
    const uploaderUid = op.authenticatedUploaderUid;
    if (entity && uploaderUid) {
      const resolveActorName = async (): Promise<string> => {
        const currentUser = getCurrentGroupUser();
        if (currentUser?.uid === uploaderUid && currentUser.displayName?.trim()) {
          return currentUser.displayName.trim();
        }
        if (op.actorMemberId) {
          const actorMemberSnap = await getDocFromServer(
            doc(db, 'groups', op.groupId, 'members', op.actorMemberId),
          ).catch(() => null);
          const memberName = actorMemberSnap?.data()?.displayName;
          if (typeof memberName === 'string' && memberName.trim()) {
            return memberName.trim();
          }
        }
        if (currentUser?.uid === uploaderUid && currentUser.email?.trim()) {
          return currentUser.email.split('@')[0];
        }
        return 'Group Member';
      };

      if (op.operationKind === 'member.delete' && !protectionCapture) {
        await revokeEmailSlotInviteForSlot(db, op.groupId, op.entityId).catch(() => {});
        if (removedUidForNotice) {
          const [groupSnap, actorName] = await Promise.all([
            getDocFromServer(group).catch(() => null),
            resolveActorName(),
          ]);
          const groupName = (groupSnap?.data()?.name as string | undefined) || 'Shared Group';
          await publishMemberRemovalNotice(db, {
            groupId: op.groupId,
            groupName,
            memberId: op.entityId,
            removedUid: removedUidForNotice,
            removedByUid: uploaderUid,
            removedByName: actorName,
            removedAt: entity.removedAt ?? entity.deletedAt ?? Date.now(),
          }).catch(() => {});
        }
      } else if (op.operationKind === 'member.create' || op.operationKind === 'member.update' || op.operationKind === 'member.reinvite') {
        if (entity.status === 'pending') {
          const [groupSnap, actorName] = await Promise.all([
            getDocFromServer(group).catch(() => null),
            resolveActorName(),
          ]);
          const groupName = (groupSnap?.data()?.name as string | undefined) || 'Shared Group';
          const email = typeof entity.email === 'string' ? entity.email.trim().toLowerCase() : '';
          if (email) {
            await publishOrUpdateEmailSlotInvite(db, {
              groupId: op.groupId,
              groupName,
              memberId: op.entityId,
              displayName: String(entity.displayName || 'Member'),
              email,
              invitedByUid: uploaderUid,
              invitedByName: actorName,
              isReinvite: op.operationKind === 'member.reinvite',
            }).catch(() => {});
          } else {
            await revokeEmailSlotInviteForSlot(db, op.groupId, op.entityId).catch(() => {});
          }
        }
      }
    }
  }
}

export async function publishGroupRelatedInTransaction(
  op: OutboxOperation,
  tx: PublicationTransaction,
  intent?: PublicationIntent,
  options?: { __testOverrideFlags?: { deletionEnabled?: boolean } },
): Promise<void> {
  const uid = op.authenticatedUploaderUid;
  if (!uid || uid === 'user_me' || !op.payloadHash) throw new Error('Publication requires an authenticated uploader.');
  if (
    (op.operationKind === 'member.delete' || op.operationKind === 'group.leave') &&
    !(options?.__testOverrideFlags?.deletionEnabled ?? CLOUD_GROUP_DELETION_ENABLED)
  ) {
    throw new Error(
      'Shared cloud departure and member removal are disabled in this release.',
    );
  }
  const bootstrap = op.operationKind === 'group.create';
  if (bootstrap && (op.groupId !== op.entityId || intent?.groupOperationId !== op.id ||
      intent.ownerUid !== uid || !intent.creatorMemberId)) {
    throw new Error('Group creation has no matching publication intent.');
  }

  // Receipts are readable only after membership exists. Bootstrap reads the
  // head first and skips the receipt read entirely when the group is absent.
  const current = bootstrap ? await tx.readHead() : undefined;
  const receipt = !bootstrap || current ? await tx.readReceipt() : undefined;
  if (receipt) {
    if (receipt.operationId !== op.id || receipt.payloadHash !== op.payloadHash || receipt.groupId !== op.groupId ||
        receipt.entityId !== op.entityId || receipt.entityType !== op.entityKind ||
        receipt.operationType !== op.operationKind || receipt.authenticatedUploaderUid !== uid) {
      throw new Error('Publication receipt does not match the pending operation.');
    }
    if (bootstrap && (current?.createdBy !== uid || current?.isTerminal === true || current?.isDeleted === true ||
        !Array.isArray(current?.memberUIDs) || !current.memberUIDs.includes(uid))) {
      throw new Error('The previously published group is no longer active for this owner.');
    }
    return;
  }

  // Invitation rules allow creation and status-only revocation. A token collision rejects the receipt transaction.
  const head = bootstrap ? current : op.operationKind === 'invitation.create' ? undefined : await tx.readHead();
  const payload = JSON.parse(JSON.stringify(op.payload)) as Fields;
  const entity = payload.entity as Fields | undefined;
  const isCreate = op.operationKind.endsWith('.create');
  if (isCreate && head) throw new Error('Publication would overwrite an existing document without a matching receipt.');
  if (!isCreate && (!head || head.revision !== op.baseRevision ||
      typeof head.lastOperationId !== 'string' || !op.parentOperationIds.includes(head.lastOperationId))) {
    if (op.entityKind === 'settlement' && head) {
      throw new FinancialHeadConflict(head.deletedAt !== undefined ? 'terminal-tombstone' : 'stale-base', head);
    }
    throw new Error('The cloud entity revision has changed.');
  }

  let settlementRevision: ExpenseRevisionProof | undefined;
  let memberRevision: ExpenseRevisionProof | undefined;
  const buildMemberProof = async (value: Member): Promise<ExpenseRevisionProof | undefined> => {
    // A direct join has a join receipt rather than a member operation receipt as its parent.
    if (op.parentOperationIds.some(parent => parent.startsWith('join_'))) return undefined;
    return {
      operationId: op.id,
      groupId: op.groupId,
      entityId: op.entityId,
      resultRevision: op.resultRevision,
      parentOperationIds: op.parentOperationIds,
      causalAncestorOperationIds: value.causalAncestorOperationIds ?? [],
      payloadHash: op.payloadHash,
      envelopeHash: await hashRemoteCausalEnvelope({
        kind: 'member',
        value,
        operationId: op.id,
        parentOperationIds: op.parentOperationIds,
        causalEnvelopeVersion: 1,
      }),
    };
  };
  if (op.entityKind === 'group' && entity?.id === op.groupId && typeof entity.name === 'string') {
    const { publicationState, publicationIntent, localRetainedBy, locallyArchivedBy, ...data } = entity;
    tx.writeHead(stripUndefinedFields({
      ...data, lastOperationId: op.id, isArchived: Boolean(data.archivedAt),
      ...(bootstrap ? {
        createdBy: uid, memberUIDs: [uid], memberIds: [intent!.creatorMemberId],
        memberCount: 1, isTerminal: false, isDeleted: false,
      } : {}),
    }), !bootstrap);
    if (bootstrap) tx.writeOwnerIndex(entity.name);
  } else if (op.entityKind === 'member' && entity?.id === op.entityId && entity.groupId === op.groupId) {
    const member = entity as unknown as Member;
    if (op.operationKind === 'member.delete') {
      const boundUid = head?.uid;
      if (boundUid === uid) throw new Error('Use Leave Group instead of removing yourself.');
      const targetUid = typeof boundUid === 'string' && boundUid ? boundUid : undefined;
      await tx.beforeMembershipWrite?.(member.id, targetUid);
      tx.writeProtectionFinalization?.();
      if (member.revision === op.resultRevision && member.payloadHash === op.payloadHash &&
          await hashMemberSnapshot(member) === op.payloadHash) {
        memberRevision = await buildMemberProof(member);
      }
      // Preserve the server binding and claim marker. The tombstone retires the slot and revokes group access.
      tx.writeHead(stripUndefinedFields({
        status: 'removed',
        removedAt: member.removedAt ?? member.deletedAt,
        deletedAt: member.deletedAt,
        updatedAt: member.updatedAt,
        revision: member.revision,
        localRevision: member.localRevision,
        payloadHash: op.payloadHash,
        membershipGeneration: member.membershipGeneration ?? 1,
        protectionId: member.protectionId ?? `${member.id}:g${member.membershipGeneration ?? 1}`,
        causalHeadOperationIds: [op.id],
        causalAncestorOperationIds: member.causalAncestorOperationIds ?? [],
        lastOperationId: op.id,
        ...(memberRevision ? { memberRevision } : {}),
      }), true);
      if (targetUid) {
        if (!tx.beforeMembershipWrite) tx.removeMemberFromGroup?.(targetUid, { markDeparted: true });
        if (tx.writeRemovalNotice) tx.writeRemovalNotice();
        else tx.onPostCommit?.({ removedUid: targetUid });
      }
    } else if (op.operationKind === 'member.reinvite') {
      const prevBoundUid = typeof head?.uid === 'string' && head.uid
        ? head.uid
        : (typeof head?.previousBoundUid === 'string' && head.previousBoundUid ? head.previousBoundUid : undefined);
      if (prevBoundUid === uid) throw new Error('Cannot re-invite your own active or previously bound slot.');
      const { deletedAt: _d, ...restEntity } = entity;
      const reinviteSnapshot: Member = {
        ...(restEntity as unknown as Member),
        role: 'member',
        status: 'pending',
        accountUid: null,
      };
      if (reinviteSnapshot.revision === op.resultRevision && reinviteSnapshot.payloadHash === op.payloadHash &&
          await hashMemberSnapshot(reinviteSnapshot) === op.payloadHash) {
        memberRevision = await buildMemberProof(reinviteSnapshot);
      }
      tx.writeHead({
        ...stripUndefinedFields(restEntity),
        role: 'member',
        status: 'pending',
        accountUid: null,
        uid: null,
        ...(prevBoundUid ? { previousBoundUid: prevBoundUid } : {}),
        invitationClaimUid: deleteField(),
        deletedAt: deleteField(),
        protectionId: deleteField(),
        // Preserve the prior departure timestamps as historical provenance.
        memberId: member.id,
        joinedAt: member.createdAt,
        lastOperationId: op.id,
        ...(memberRevision ? { memberRevision } : {}),
      }, true);
    } else if (op.operationKind === 'group.leave') {
      const boundUid = head?.uid;
      if (boundUid !== uid || head?.status !== 'active') {
        throw new Error('Only an active group member can leave this group.');
      }
      await tx.beforeMembershipWrite?.(member.id, uid);
      if (member.revision === op.resultRevision && member.payloadHash === op.payloadHash &&
          await hashMemberSnapshot(member) === op.payloadHash) {
        memberRevision = await buildMemberProof(member);
      }
      tx.writeHead(stripUndefinedFields({
        status: 'left',
        leftAt: member.leftAt ?? member.updatedAt,
        updatedAt: member.updatedAt,
        revision: member.revision,
        localRevision: member.localRevision,
        payloadHash: op.payloadHash,
        causalHeadOperationIds: [op.id],
        causalAncestorOperationIds: member.causalAncestorOperationIds ?? [],
        lastOperationId: op.id,
        ...(memberRevision ? { memberRevision } : {}),
      }), true);
      if (!tx.beforeMembershipWrite) tx.removeMemberFromGroup?.(uid, { markDeparted: true });
      tx.deleteSelfGroupIndex?.(uid);
    } else {
      const accountUid = member.id === intent?.creatorMemberId ? intent.ownerUid : member.accountUid ?? null;
      if ((member.accountUid ?? null) === accountUid &&
          member.revision === op.resultRevision && member.payloadHash === op.payloadHash &&
          await hashMemberSnapshot(member) === op.payloadHash) {
        memberRevision = await buildMemberProof(member);
      }
      tx.writeHead({
        ...stripUndefinedFields(entity),
        accountUid,
        uid: accountUid,
        memberId: member.id,
        joinedAt: member.createdAt,
        lastOperationId: op.id,
        ...(memberRevision ? { memberRevision } : {}),
      }, !isCreate);
      if (isCreate) tx.addMemberToGroup(member.id);
    }
  } else if (op.entityKind === 'settlement' && entity?.id === op.entityId && entity.groupId === op.groupId) {
    const value = entity as unknown as Settlement;
    if (op.resultRevision !== op.baseRevision + 1 || value.revision !== op.resultRevision ||
        value.payloadHash !== op.payloadHash || await hashSettlementSnapshot(value) !== op.payloadHash ||
        (op.operationKind === 'settlement.delete') !== (value.deletedAt !== undefined) || head?.deletedAt !== undefined) {
      throw new Error('Settlement operation does not match its committed revision.');
    }
    settlementRevision = {
      operationId: op.id, groupId: op.groupId, entityId: op.entityId,
      resultRevision: op.resultRevision, parentOperationIds: op.parentOperationIds,
      causalAncestorOperationIds: value.causalAncestorOperationIds ?? [], payloadHash: op.payloadHash,
      envelopeHash: await hashRemoteCausalEnvelope({
        kind: 'settlement', value, operationId: op.id, parentOperationIds: op.parentOperationIds, causalEnvelopeVersion: 1,
      }),
    };
    await tx.beforeSettlementWrite?.(value);
    tx.writeHead({ ...stripUndefinedFields(entity), lastOperationId: op.id, settlementRevision }, false);
  } else if (op.operationKind === 'invitation.create' && payload.id === op.entityId &&
      payload.token === op.entityId && payload.groupId === op.groupId && payload.createdByUID === uid && payload.status === 'active') {
    tx.writeHead({ ...stripUndefinedFields(payload), lastOperationId: op.id }, false);
  } else {
    throw new Error('The publication payload does not match its operation.');
  }
  tx.writeReceipt({
    operationId: op.id, groupId: op.groupId, entityId: op.entityId, entityType: op.entityKind,
    operationType: op.operationKind, authenticatedUploaderUid: uid, payloadHash: op.payloadHash,
    ...(settlementRevision ? { settlementRevision } : {}),
    ...(memberRevision ? { memberRevision } : {}),
  });
}
