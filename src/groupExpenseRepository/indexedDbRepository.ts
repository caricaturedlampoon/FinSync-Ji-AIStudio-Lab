import type {
  Activity, ActorContext, CloudDeleteQueueRecord, EntityKind, Expense, ExpensePayer, ExpenseSplit, ExpenseWrite, Group,
  GroupDeletionEligibilityResult, GroupDeletionJournalRecord, GroupDeletionMode, GroupTombstoneRecord,
  LegacyQuarantineRecord, Member, MigrationMetadata, OutboxOperation, Page, PageRequest, PersonalFinanceLink,
  Provenance, RemoteOperationHistoryRecord, RepositoryConflict, Settlement, SettlementClassification,
} from './domain';
import type {
  CloudGroupMetadataPatch, ConflictResolution, ExpenseDetails, GroupExpenseRepository, GroupExpenseRepositorySnapshot,
  HistoricalMemberReceipt, InvitationPublicationRequest, OutboxLeaseRequest, RemoteRecord, RepositoryChange,
} from './repository';
import { ExpenseIngestionError, RepositoryStorageError } from './repository';
import { resetExpenseSyncCursor } from './expenseSyncCheckpoint';
import {
  computeGroupBalanceSummary,
  validateDirectSettlement,
  validateHistoricalDepartedMemberInvariant,
  validateHistoricalDepartedSettlementInvariant,
  validateMemberLeave,
  validateMemberRemoval,
} from '../utils/groupBalanceEngine';
import { getGroupRepositoryDatabaseName, getRuntimeFirebaseEnvironment } from '../services/firebase/firebaseEnvironment';
import { readGroupLogo } from '../utils/groupLogo';
import { SYSTEM_DEBT_ACCOUNT_ID } from '../utils/formatters';

export const GROUP_REPOSITORY_DB_NAME = 'finsync_group_repository';
export const GROUP_REPOSITORY_SCHEMA_VERSION = 8;

const stores = {
  groups: 'groups',
  members: 'members',
  expenses: 'expenses',
  payers: 'expense_payers',
  splits: 'expense_splits',
  settlements: 'settlements',
  activity: 'activity',
  outbox: 'outbox_operations',
  conflicts: 'repository_conflicts',
  migration: 'migration_metadata',
  links: 'personal_finance_links',
  idempotency: 'mutation_idempotency',
  quarantine: 'legacy_quarantine',
  remoteOperationHistory: 'remote_operation_history',
  groupTombstones: 'group_tombstones',
  deletionJournal: 'deletion_journal',
  cloudDeleteQueue: 'cloud_delete_queue',
  groupSyncCheckpoints: 'group_financial_sync_checkpoints',
} as const;

export interface GroupFinancialSyncCheckpoint { accountKey: string; groupId: string; lastReconciledFinancialRevision: number; updatedAt: number }

type StoreName = typeof stores[keyof typeof stores];
type TrackedEntity = Group | Member | Expense | Settlement | PersonalFinanceLink;
const entityTimestamp = (entity: TrackedEntity | undefined): number | undefined => {
  if (!entity) return undefined;
  return 'updatedAt' in entity ? entity.updatedAt : entity.linkedAt;
};

function isCurrentlyDepartedMember(member: Member): boolean {
  return member.deletedAt !== undefined || member.status === 'removed' || member.status === 'left';
}

/**
 * Re-invitation starts a new membership period, but the existing slot keeps its
 * departure boundary until the membership-generation model in Phase 001B.3 is
 * available. Older financial records therefore remain protected locally.
 */
function isHistoricalDepartedMemberForRecord(member: Member, recordCreatedAt: number): boolean {
  return isCurrentlyDepartedMember(member) || (
    member.reinvitedAt !== undefined &&
    recordCreatedAt < member.reinvitedAt &&
    (member.leftAt !== undefined || member.removedAt !== undefined)
  );
}

function operationPayloadRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function summarizeUnresolvedOperation(operation: OutboxOperation): {
  id: string;
  operationKind: OutboxOperation['operationKind'];
  status: OutboxOperation['status'];
  description?: string;
  amountPaise?: number;
} {
  const payload = operationPayloadRecord(operation.payload);
  const entity = operationPayloadRecord(payload?.entity) ?? payload;
  const description = [entity?.title, entity?.description, entity?.note, entity?.displayName]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
  const amountPaise = typeof entity?.amountPaise === 'number' && Number.isSafeInteger(entity.amountPaise)
    ? entity.amountPaise
    : undefined;
  return {
    id: operation.id,
    operationKind: operation.operationKind,
    status: operation.status,
    ...(description ? { description } : {}),
    ...(amountPaise !== undefined ? { amountPaise } : {}),
  };
}

type WriteInput = Record<string, unknown> & { id: string; groupId: string; createdAt?: number; updatedAt?: number };
/** Retained indefinitely in this phase so retries can resolve to the original immutable operation. */
interface IdempotencyMapping {
  key: string; payloadHash: string; operationId: string; resultSnapshot: unknown; createdAt: number;
  entityKind?: EntityKind; entityId?: string;
  localIdentityId?: string; deviceId?: string; actorMemberId?: string; authenticatedUploaderUid?: string;
}
type FaultStage = 'after_entity' | 'after_children' | 'after_activity' | 'before_outbox' | 'during_conflict_write' | 'during_quarantine_write';
export interface IndexedDbRepositoryOptions {
  databaseName?: string;
  schemaVersion?: number;
  faultInjector?: (stage: FaultStage) => void;
  /** Repository-owned clock used consistently for lease creation, expiry, recovery and fencing. */
  clock?: () => number;
}
export interface RepositoryStorageDiagnostics {
  persistentStorageRequested: boolean;
  persistentStorageGranted?: boolean;
  transactionDurability: 'strict' | 'default';
}
const channelName = 'finsync-group-repository-changes';

export function isGroupFrozenOrTerminal(
  group: Pick<Group, 'deletedAt' | 'isTerminal' | 'deletionStatus'> | undefined,
): boolean {
  if (!group) return false;
  return Boolean(
    group.deletedAt !== undefined ||
    group.isTerminal === true ||
    group.deletionStatus === 'terminal' ||
    group.deletionStatus === 'cleanup_in_progress' ||
    group.deletionStatus === 'cleanup_complete',
  );
}

function mayPublishOutboxOperation(
  operation: OutboxOperation,
  group: Group | undefined,
  publisherUid: string,
  blockedByDeletion = false,
): boolean {
  if (blockedByDeletion || !group || group.deletedAt !== undefined || group.isTerminal === true || group.publicationState === 'local_only' || group.provenance.kind === 'migration') return false;
  const intent = group.publicationIntent;
  const uploader = operation.authenticatedUploaderUid ??
    (operation.localIdentityId === 'user_me' ? intent?.ownerUid : undefined);
  if (uploader !== publisherUid) return false;
  if (operation.entityKind === 'personal_finance_link' || operation.operationKind === 'group.delete') return false;
  if (operation.entityKind === 'invitation') {
    return operation.baseRevision === 0 &&
      (operation.operationKind === 'invitation.credentials' ||
        (operation.operationKind === 'invitation.create' &&
          (operation.payload as InvitationPublicationRequest | undefined)?.protocolVersion === 2));
  }
  return operation.operationKind !== 'group.create' || intent?.ownerUid === publisherUid;
}

function isResolvedHistoricalRejection(
  operation: OutboxOperation,
  conflicts: RepositoryConflict[],
  outboxById: Map<string, OutboxOperation>,
  acknowledged: OutboxOperation[],
): boolean {
  if (operation.status !== 'rejected' || operation.rejectionCode !== 'stale-base' ||
    (operation.entityKind !== 'expense' && operation.entityKind !== 'settlement')) return false;
  const matches = conflicts.filter(conflict =>
    conflict.groupId === operation.groupId && conflict.entityKind === operation.entityKind &&
    conflict.entityId === operation.entityId &&
    (conflict.sourceOperationIds?.local.includes(operation.id) || conflict.operationIds.includes(operation.id)));
  if (!matches.length || matches.some(conflict => !conflict.resolvedAt)) return false;
  return matches.every(conflict => {
    if (!conflict.adoptedSharedHead) return false;
    if (conflict.resolutionChoice === 'accept_remote') return true;
    if (conflict.resolutionChoice !== 'keep_local' && conflict.resolutionChoice !== 'merged') return false;
    const remoteHeads = conflict.sourceOperationIds?.remote ?? [];
    if (!remoteHeads.length) return false;
    const isAcknowledgedReplacement = (candidate: OutboxOperation) =>
      candidate.groupId === operation.groupId && candidate.entityKind === operation.entityKind &&
      candidate.entityId === operation.entityId && candidate.status === 'acknowledged' &&
      candidate.acknowledgedRevision === candidate.resultRevision &&
      candidate.acknowledgedPayloadHash === candidate.payloadHash &&
      candidate.parentOperationIds.some(id => remoteHeads.includes(id));
    if (conflict.resolutionOperationId) {
      const replacement = outboxById.get(conflict.resolutionOperationId);
      return Boolean(replacement && isAcknowledgedReplacement(replacement));
    }
    // Older adopted-head reviews did not store the replacement ID. Their reapply
    // operation is causally based on the accepted remote head of this conflict.
    return acknowledged.some(candidate =>
      isAcknowledgedReplacement(candidate) && candidate.id !== operation.id &&
      candidate.createdAt >= conflict.createdAt &&
      candidate.resultRevision > (conflict.revisions?.remote ?? operation.resultRevision));
  });
}
type CausalDescriptor = Pick<RemoteOperationHistoryRecord, 'operationId' | 'groupId' | 'entityKind' | 'entityId' | 'parentOperationIds' | 'resultRevision' | 'payloadHash'> & { envelopeHash?: string; conflictBranchIds?: string[] };

function canonicalIdbKey(key: IDBValidKey): unknown {
  if (key instanceof Date) return { type: 'date', value: key.getTime() };
  if (typeof key === 'string' || typeof key === 'number') return { type: typeof key, value: key };
  if (Array.isArray(key)) return { type: 'array', value: key.map((item) => canonicalIdbKey(item)) };
  if (key instanceof ArrayBuffer) return { type: 'binary', value: Array.from(new Uint8Array(key)) };
  if (ArrayBuffer.isView(key)) return { type: 'binary', value: Array.from(new Uint8Array(key.buffer, key.byteOffset, key.byteLength)) };
  throw new RepositoryStorageError('conflict', 'Unsupported IndexedDB source record key.');
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}

function cloneAndFreeze<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function conflictContent(conflict: RepositoryConflict): string {
  const { id: _id, createdAt: _createdAt, ...canonical } = conflict;
  return stableStringify(canonical);
}

async function hashPayload(value: unknown): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new RepositoryStorageError('unavailable', 'Secure payload hashing is unavailable in this runtime.');
  const bytes = new TextEncoder().encode(stableStringify(value));
  const digest = await subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function canonicalExpenseSnapshot(details: { expense: Expense; payers: ExpensePayer[]; splits: ExpenseSplit[] }): unknown {
  const {
    payloadHash: _payloadHash, lastSyncedHash: _lastSyncedHash, lastSyncedRevision: _lastSyncedRevision,
    localRevision: _localRevision, syncStatus: _syncStatus, provenance: _provenance,
    causalHeadOperationIds: _heads, causalAncestorOperationIds: _ancestors,
    snapshotHashVersion: _version, ...businessExpense
  } = details.expense;
  return {
    format: 2,
    expense: businessExpense,
    payers: [...details.payers].sort((a, b) => a.id.localeCompare(b.id)),
    splits: [...details.splits].sort((a, b) => a.id.localeCompare(b.id)),
  };
}

export async function hashExpenseSnapshot(details: { expense: Expense; payers: ExpensePayer[]; splits: ExpenseSplit[] }): Promise<string> {
  return hashPayload(canonicalExpenseSnapshot(details));
}

export function hashSettlementSnapshot(settlement: Settlement): Promise<string> {
  const { id, groupId, payerMemberId, receiverMemberId, amountPaise, currency, status, date, note, createdAt,
    updatedAt, revision, confirmedAt, rejectedAt, reversedAt, deletedAt, classification } = settlement;
  return hashPayload({ id, groupId, payerMemberId, receiverMemberId, amountPaise, currency, status, date, note,
    createdAt, updatedAt, revision, confirmedAt, rejectedAt, reversedAt, deletedAt,
    classification: classification ?? 'payment' });
}

export function hashMemberSnapshot(member: Member): Promise<string> {
  return hashPayload({
    id: member.id,
    groupId: member.groupId,
    displayName: member.displayName,
    role: member.role,
    status: member.status,
    accountUid: member.accountUid ?? null,
    email: member.email ?? null,
    phone: member.phone ?? null,
    upiId: member.upiId ?? null,
    photoURL: member.photoURL ?? null,
    invitedBy: member.invitedBy ?? null,
    leftAt: member.leftAt ?? null,
    removedAt: member.removedAt ?? null,
    cloudDeletionConsentAt: member.cloudDeletionConsentAt ?? null,
    reinvitedAt: member.reinvitedAt ?? null,
    reinvitedBy: member.reinvitedBy ?? null,
    ...(member.membershipGeneration === undefined ? {} : { membershipGeneration: member.membershipGeneration }),
    ...(member.protectionId === undefined ? {} : { protectionId: member.protectionId }),
    createdAt: member.createdAt,
    updatedAt: member.updatedAt,
    deletedAt: member.deletedAt ?? null,
    revision: member.revision,
  });
}

function remoteCausalEnvelope(record: RemoteRecord): Record<string, unknown> {
  const entity = record.kind === 'expense' ? record.value.expense : record.value;
  const groupId = record.kind === 'group' ? entity.id : (entity as { groupId: string }).groupId;
  const entityId = entity.id;
  const headIds = [...new Set(entity.causalHeadOperationIds ?? [])].sort();
  const recordAncestors = [...new Set([
    ...(record.causalAncestorOperationIds ?? []),
    ...(entity.causalAncestorOperationIds ?? []),
  ])].sort();
  return {
    format: 1,
    operationId: record.operationId ?? null,
    groupId,
    entityKind: record.kind,
    entityId,
    parentOperationIds: [...new Set(record.parentOperationIds ?? [])].sort(),
    causalAncestorOperationIds: recordAncestors,
    causalHeadOperationIds: headIds,
    resurrectionOfOperationIds: record.kind === 'expense' ? [...new Set(record.resurrectionOfOperationIds ?? [])].sort() : [],
    resultRevision: entity.revision,
    payloadHash: entity.payloadHash ?? null,
  };
}

/** Hashes the causal envelope separately from the v2 financial snapshot. It is an integrity check, not a signature. */
export async function hashRemoteCausalEnvelope(record: RemoteRecord): Promise<string> {
  return hashPayload(remoteCausalEnvelope(record));
}

export function hashExpenseRevisionProof(
  proof: import('./repository').ExpenseRevisionProof,
  entityKind: 'expense' | 'settlement' | 'member' = 'expense',
): Promise<string> {
  return hashPayload({
    format: 1,
    operationId: proof.operationId,
    groupId: proof.groupId,
    entityKind,
    entityId: proof.entityId,
    parentOperationIds: [...new Set(proof.parentOperationIds)].sort(),
    causalAncestorOperationIds: [...new Set(proof.causalAncestorOperationIds)].sort(),
    causalHeadOperationIds: [proof.operationId],
    resurrectionOfOperationIds: [],
    resultRevision: proof.resultRevision,
    payloadHash: proof.payloadHash,
  });
}

function descriptorForOperation(operation: OutboxOperation): CausalDescriptor {
  const conflictBranchIds = operation.operationKind === 'expense.resolve_conflict'
    ? ((operation.payload as { sourceOperationIds?: string[] } | undefined)?.sourceOperationIds ?? [])
    : undefined;
  return {
    operationId: operation.id, groupId: operation.groupId, entityKind: operation.entityKind,
    entityId: operation.entityId, parentOperationIds: [...(operation.parentOperationIds ?? [])],
    resultRevision: operation.resultRevision, payloadHash: operation.payloadHash,
    ...(conflictBranchIds?.length ? { conflictBranchIds } : {}),
  };
}

function ambiguousCausalVariants(variants: CausalDescriptor[]): boolean {
  if (variants.some((variant) => !sameCausalDescriptor(variants[0], variant))) return true;
  const envelopeHashes = new Set(variants.map((variant) => variant.envelopeHash).filter((hash): hash is string => Boolean(hash)));
  return envelopeHashes.size > 1;
}

function sameCausalDescriptor(left: CausalDescriptor, right: CausalDescriptor): boolean {
  return stableStringify({
    operationId: left.operationId, groupId: left.groupId, entityKind: left.entityKind, entityId: left.entityId,
    parentOperationIds: [...left.parentOperationIds].sort(), resultRevision: left.resultRevision, payloadHash: left.payloadHash,
  }) === stableStringify({
    operationId: right.operationId, groupId: right.groupId, entityKind: right.entityKind, entityId: right.entityId,
    parentOperationIds: [...right.parentOperationIds].sort(), resultRevision: right.resultRevision, payloadHash: right.payloadHash,
  });
}

function verifyCausalGraph(
  record: RemoteRecord,
  envelopeHash: string | undefined,
  outbox: OutboxOperation[],
  history: RemoteOperationHistoryRecord[],
): { verified: boolean; descriptor?: CausalDescriptor; ancestors: Set<string> } {
  const empty = { verified: false, ancestors: new Set<string>() };
  if (record.causalEnvelopeVersion !== 1 || !record.operationId || !envelopeHash) return empty;
  const entity = record.kind === 'expense' ? record.value.expense : record.value;
  const headIds = [...new Set(entity.causalHeadOperationIds ?? [])];
  if (headIds.length !== 1 || headIds[0] !== record.operationId) return empty;
  const incoming: CausalDescriptor = {
    operationId: record.operationId, groupId: record.kind === 'group' ? entity.id : (entity as { groupId: string }).groupId, entityKind: record.kind, entityId: entity.id,
    parentOperationIds: [...new Set(record.parentOperationIds ?? [])], resultRevision: entity.revision,
    payloadHash: entity.payloadHash ?? '', envelopeHash,
  };
  const known = new Map<string, CausalDescriptor[]>();
  for (const operation of outbox) {
    const descriptor = descriptorForOperation(operation);
    known.set(descriptor.operationId, [...(known.get(descriptor.operationId) ?? []), descriptor]);
  }
  for (const item of history) {
    const descriptor: CausalDescriptor = {
      operationId: item.operationId, groupId: item.groupId, entityKind: item.entityKind,
      entityId: item.entityId, parentOperationIds: item.parentOperationIds,
      resultRevision: item.resultRevision, payloadHash: item.payloadHash, envelopeHash: item.envelopeHash,
    };
    known.set(descriptor.operationId, [...(known.get(descriptor.operationId) ?? []), descriptor]);
  }
  const existingVariants = known.get(incoming.operationId) ?? [];
  if (ambiguousCausalVariants(existingVariants) || existingVariants.some((variant) => !sameCausalDescriptor(variant, incoming) ||
    (variant.envelopeHash !== undefined && variant.envelopeHash !== envelopeHash))) return empty;
  if (!existingVariants.length) known.set(incoming.operationId, [incoming]);
  const visiting = new Set<string>();
  const visited = new Map<string, Set<string>>();
  const walk = (operationId: string, expected: CausalDescriptor): Set<string> | undefined => {
    const cached = visited.get(operationId);
    if (cached) return new Set(cached);
    if (visiting.has(operationId)) return undefined;
    const variants = known.get(operationId) ?? [];
    if (!variants.length || ambiguousCausalVariants(variants)) return undefined;
    const current = variants[0];
    if (current.groupId !== expected.groupId || current.entityKind !== expected.entityKind || current.entityId !== expected.entityId) return undefined;
    if (current.entityKind === 'settlement' && current.parentOperationIds.length !== (current.resultRevision === 1 ? 0 : 1)) return undefined;
    visiting.add(operationId);
    const ancestors = new Set<string>();
    for (const parentId of current.parentOperationIds) {
      const parentVariants = known.get(parentId) ?? [];
      if (!parentVariants.length || ambiguousCausalVariants(parentVariants)) {
        visiting.delete(operationId);
        return undefined;
      }
      const parent = parentVariants[0];
      if (parent.groupId !== current.groupId || parent.entityKind !== current.entityKind || parent.entityId !== current.entityId) {
        visiting.delete(operationId);
        return undefined;
      }
      if (current.entityKind === 'settlement' && parent.resultRevision !== current.resultRevision - 1) {
        visiting.delete(operationId);
        return undefined;
      }
      const parentAncestors = walk(parentId, current);
      if (!parentAncestors) { visiting.delete(operationId); return undefined; }
      ancestors.add(parentId);
      parentAncestors.forEach((ancestor) => ancestors.add(ancestor));
    }
    visiting.delete(operationId);
    visited.set(operationId, new Set(ancestors));
    return ancestors;
  };
  const ancestors = walk(incoming.operationId, incoming);
  if (!ancestors) return empty;
  const claimed = new Set([
    ...(record.causalAncestorOperationIds ?? []),
    ...(entity.causalAncestorOperationIds ?? []),
  ]);
  if ([...claimed].some((id) => !ancestors.has(id))) return empty;
  return { verified: true, descriptor: incoming, ancestors };
}

function knownAncestorSet(
  headIds: string[], groupId: string, entityKind: EntityKind, entityId: string,
  outbox: OutboxOperation[], history: RemoteOperationHistoryRecord[],
): Set<string> | undefined {
  const known = new Map<string, CausalDescriptor[]>();
  for (const operation of outbox) {
    const descriptor = descriptorForOperation(operation);
    known.set(descriptor.operationId, [...(known.get(descriptor.operationId) ?? []), descriptor]);
  }
  for (const item of history) {
    const descriptor: CausalDescriptor = {
      operationId: item.operationId, groupId: item.groupId, entityKind: item.entityKind,
      entityId: item.entityId, parentOperationIds: item.parentOperationIds,
      resultRevision: item.resultRevision, payloadHash: item.payloadHash, envelopeHash: item.envelopeHash,
    };
    known.set(descriptor.operationId, [...(known.get(descriptor.operationId) ?? []), descriptor]);
  }
  const visiting = new Set<string>();
  const visited = new Map<string, Set<string>>();
  const walk = (operationId: string): Set<string> | undefined => {
    if (visited.has(operationId)) return new Set(visited.get(operationId)!);
    if (visiting.has(operationId)) return undefined;
    const variants = known.get(operationId) ?? [];
    if (!variants.length || ambiguousCausalVariants(variants)) return undefined;
    const current = variants[0];
    if (current.groupId !== groupId || current.entityKind !== entityKind || current.entityId !== entityId) return undefined;
    visiting.add(operationId);
    const ancestors = new Set<string>();
    const conflictBranches = new Set(current.conflictBranchIds ?? []);
    for (const parentId of current.parentOperationIds) {
      const parentVariants = known.get(parentId) ?? [];
      if (!parentVariants.length) {
        if (conflictBranches.has(parentId)) continue;
        visiting.delete(operationId); return undefined;
      }
      if (ambiguousCausalVariants(parentVariants)) {
        visiting.delete(operationId); return undefined;
      }
      const parent = parentVariants[0];
      if (parent.groupId !== groupId || parent.entityKind !== entityKind || parent.entityId !== entityId) {
        visiting.delete(operationId); return undefined;
      }
      const parentAncestors = walk(parentId);
      if (!parentAncestors) { visiting.delete(operationId); return undefined; }
      ancestors.add(parentId);
      parentAncestors.forEach((ancestor) => ancestors.add(ancestor));
    }
    visiting.delete(operationId);
    visited.set(operationId, new Set(ancestors));
    return ancestors;
  };
  const result = new Set<string>();
  for (const headId of headIds) {
    const ancestors = walk(headId);
    if (!ancestors) return undefined;
    result.add(headId);
    ancestors.forEach((ancestor) => result.add(ancestor));
  }
  return result;
}

function mutationIdempotencyKeys(actor: ActorContext): { current?: string; legacy?: string } {
  if (!actor.idempotencyKey) return {};
  const actorScope = actor.actorMemberId
    ? ['member', actor.actorMemberId]
    : actor.authenticatedUploaderUid
      ? ['uid', actor.authenticatedUploaderUid]
      : undefined;
  if (!actorScope) throw new RepositoryStorageError('conflict', 'An idempotency key requires a stable local member or authenticated user identity.');
  return {
    current: JSON.stringify([2, actor.localIdentityId, actor.deviceId, actorScope, actor.idempotencyKey]),
    legacy: JSON.stringify([actor.localIdentityId, actor.deviceId, actor.idempotencyKey]),
  };
}

function isPriorMemberScopedKey(key: string, actor: ActorContext): boolean {
  if (!actor.actorMemberId || !actor.idempotencyKey) return false;
  try {
    const parsed = JSON.parse(key) as unknown[];
    const scope = parsed[3] as unknown[] | undefined;
    return parsed[0] === 2 && parsed[1] === actor.localIdentityId && parsed[2] === actor.deviceId &&
      parsed[4] === actor.idempotencyKey && Array.isArray(scope) && scope[0] === 'member' && scope[1] === actor.actorMemberId;
  } catch { return false; }
}

function mappingBelongsToActor(mapping: IdempotencyMapping, actor: ActorContext): boolean {
  if (mapping.localIdentityId !== undefined || mapping.deviceId !== undefined || mapping.actorMemberId !== undefined || mapping.authenticatedUploaderUid !== undefined) {
    return mapping.localIdentityId === actor.localIdentityId && mapping.deviceId === actor.deviceId &&
      (actor.actorMemberId ? mapping.actorMemberId === actor.actorMemberId : mapping.authenticatedUploaderUid === actor.authenticatedUploaderUid) &&
      (Boolean(actor.actorMemberId) || !mapping.authenticatedUploaderUid || !actor.authenticatedUploaderUid || mapping.authenticatedUploaderUid === actor.authenticatedUploaderUid);
  }
  const snapshot = mapping.resultSnapshot as { entity?: TrackedEntity; localValue?: { entity?: TrackedEntity } | TrackedEntity };
  const localValue = snapshot?.localValue as { entity?: TrackedEntity } | TrackedEntity | undefined;
  const entity = snapshot?.entity ?? (localValue && 'entity' in localValue ? localValue.entity : localValue as TrackedEntity | undefined);
  const provenance = entity?.provenance;
  return provenance?.localIdentityId === actor.localIdentityId && provenance?.deviceId === actor.deviceId &&
    (actor.actorMemberId ? provenance.actorMemberId === actor.actorMemberId : provenance.authenticatedUploaderUid === actor.authenticatedUploaderUid);
}

function outboxOperationBelongsToActor(operation: OutboxOperation | undefined, actor: ActorContext): boolean {
  return Boolean(operation && operation.localIdentityId === actor.localIdentityId && operation.deviceId === actor.deviceId &&
    (actor.actorMemberId ? operation.actorMemberId === actor.actorMemberId :
      operation.actorMemberId === undefined && operation.localIdentityId === actor.localIdentityId &&
      operation.deviceId === actor.deviceId) &&
    (!operation.authenticatedUploaderUid || !actor.authenticatedUploaderUid ||
      operation.authenticatedUploaderUid === actor.authenticatedUploaderUid));
}

function newId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  if (!globalThis.crypto?.getRandomValues) throw new RepositoryStorageError('unavailable', 'Secure ID generation is unavailable.');
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function classifyError(error: unknown): RepositoryStorageError {
  if (error instanceof RepositoryStorageError) return error;
  const name = error instanceof DOMException ? error.name : (error as { name?: string } | null)?.name;
  if (name === 'QuotaExceededError') return new RepositoryStorageError('quota_exceeded', 'Local repository storage quota was exceeded. No mutation was committed.', error);
  if (name === 'AbortError' || name === 'TransactionInactiveError' || name === 'InvalidStateError') {
    return new RepositoryStorageError('transaction_aborted', 'The local repository transaction aborted. No mutation was committed.', error);
  }
  if (name === 'SecurityError' || name === 'NotAllowedError' || name === 'UnknownError') {
    return new RepositoryStorageError('unavailable', 'Local repository storage is unavailable. No legacy-storage fallback was used.', error);
  }
  return new RepositoryStorageError('unknown', 'The local repository operation failed. No successful mutation was reported.', error);
}

function paise(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RepositoryStorageError('unknown', `${label} must be a non-negative safe integer number of paise.`);
  }
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(classifyError(request.error ?? new Error('IndexedDB request failed.')));
  });
}

function createStore(db: IDBDatabase, name: StoreName, keyPath: string | string[], indices: Array<[string, string | string[]]>): void {
  if (db.objectStoreNames.contains(name)) return;
  const store = db.createObjectStore(name, { keyPath });
  for (const [indexName, path] of indices) store.createIndex(indexName, path);
}

function createV1Stores(db: IDBDatabase): void {
  createStore(db, stores.groups, 'id', [['by_created', ['createdAt', 'id']]]);
  createStore(db, stores.members, ['groupId', 'id'], [['by_group', 'groupId']]);
  createStore(db, stores.expenses, 'id', [['by_group', 'groupId']]);
  createStore(db, stores.payers, 'id', [['by_expense', 'expenseId']]);
  createStore(db, stores.splits, 'id', [['by_expense', 'expenseId']]);
  createStore(db, stores.settlements, 'id', [['by_group', 'groupId']]);
  createStore(db, stores.activity, 'id', [['by_group', 'groupId'], ['by_operation', 'operationId']]);
  createStore(db, stores.outbox, 'id', [['by_status', 'status'], ['by_group', 'groupId'], ['by_entity', ['entityKind', 'entityId']]]);
  createStore(db, stores.conflicts, 'id', [['by_group', 'groupId'], ['by_entity', ['entityKind', 'entityId']]]);
  createStore(db, stores.migration, 'key', [['by_status', ['status', 'key']]]);
  createStore(db, stores.links, 'id', [['by_group', 'groupId'], ['by_personal_transaction', 'personalTransactionId']]);
}

function addV2Indices(tx: IDBTransaction): void {
  const ensure = (name: StoreName, indexName: string, path: string | string[]) => {
    const store = tx.objectStore(name);
    if (store && !store.indexNames.contains(indexName)) store.createIndex(indexName, path);
  };
  ensure(stores.members, 'by_group_name', ['groupId', 'displayName', 'id']);
  ensure(stores.members, 'by_group_revision', ['groupId', 'revision', 'id']);
  ensure(stores.expenses, 'by_group_created', ['groupId', 'createdAt', 'id']);
  ensure(stores.expenses, 'by_group_date', ['groupId', 'date', 'id']);
  ensure(stores.expenses, 'by_group_revision', ['groupId', 'revision', 'id']);
  ensure(stores.payers, 'by_group_member', ['groupId', 'memberId', 'id']);
  ensure(stores.splits, 'by_group_member', ['groupId', 'memberId', 'id']);
  ensure(stores.settlements, 'by_group_created', ['groupId', 'createdAt', 'id']);
  ensure(stores.settlements, 'by_group_status', ['groupId', 'status', 'createdAt', 'id']);
  ensure(stores.activity, 'by_group_created', ['groupId', 'createdAt', 'id']);
  ensure(stores.outbox, 'by_status_created', ['status', 'createdAt', 'id']);
  ensure(stores.outbox, 'by_group_created', ['groupId', 'createdAt', 'id']);
  ensure(stores.conflicts, 'by_group_created', ['groupId', 'createdAt', 'id']);
  ensure(stores.conflicts, 'by_entity_created', ['entityKind', 'entityId', 'createdAt', 'id']);
  ensure(stores.links, 'by_group_created', ['groupId', 'linkedAt', 'id']);
  ensure(stores.groups, 'by_revision', ['revision', 'id']);
}

function openDatabase(name: string, version: number): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new RepositoryStorageError('unavailable', 'IndexedDB is unavailable.'));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    let blocked = false;
    request.onupgradeneeded = (event) => {
      const db = request.result;
      const tx = request.transaction;
      if (!tx) {
        reject(new RepositoryStorageError('unavailable', 'IndexedDB schema upgrade did not provide a transaction.'));
        return;
      }
      if (event.oldVersion < 1) createV1Stores(db);
      if (event.oldVersion < 6 && version >= 6 && tx.objectStore(stores.members).keyPath === 'id') {
        // Only the disposable shared member cache used the old key.
        db.deleteObjectStore(stores.members);
        createStore(db, stores.members, ['groupId', 'id'], [['by_group', 'groupId']]);
        addV2Indices(tx);
      }
      if (event.oldVersion < 2 && version >= 2) addV2Indices(tx);
      if (event.oldVersion < 3 && version >= 3) {
        if (!db.objectStoreNames.contains(stores.idempotency)) {
          const store = db.createObjectStore(stores.idempotency, { keyPath: 'key' });
          store.createIndex('by_operation', 'operationId');
        }
        const outbox = tx.objectStore(stores.outbox);
        if (!outbox.indexNames.contains('by_lease_expiry')) {
          outbox.createIndex('by_lease_expiry', ['status', 'leaseExpiresAt', 'createdAt', 'id']);
        }
      }
      if (event.oldVersion < 4 && version >= 4) {
        const quarantine = db.createObjectStore(stores.quarantine, { keyPath: 'id' });
        quarantine.createIndex('by_attempt_created', ['importAttemptId', 'quarantinedAt', 'id']);
        quarantine.createIndex('by_entity_created', ['originalEntityId', 'quarantinedAt', 'id']);
        quarantine.createIndex('by_status_created', ['repairStatus', 'quarantinedAt', 'id']);
        quarantine.createIndex('by_created', ['quarantinedAt', 'id']);
      }
      if (event.oldVersion < 5 && version >= 5) {
        const quarantine = tx.objectStore(stores.quarantine);
        if (!quarantine.indexNames.contains('by_source_record')) {
          quarantine.createIndex('by_source_record', ['sourceStore', 'sourceRecordKey']);
        }
        const history = db.createObjectStore(stores.remoteOperationHistory, { keyPath: 'recordKey' });
        history.createIndex('by_operation', 'operationId');
        history.createIndex('by_group_entity', ['groupId', 'entityKind', 'entityId', 'recordedAt', 'recordKey']);
      }
      if (event.oldVersion < 7 && version >= 7) {
        createStore(db, stores.groupTombstones, ['accountKey', 'groupId'], [
          ['by_account', 'accountKey'],
          ['by_group', 'groupId'],
        ]);
        createStore(db, stores.deletionJournal, ['accountKey', 'groupId'], [
          ['by_account', 'accountKey'],
          ['by_status', 'status'],
        ]);
        createStore(db, stores.cloudDeleteQueue, ['accountUid', 'groupId'], [
          ['by_uid', 'accountUid'],
          ['by_status', 'status'],
        ]);
      }
      if (event.oldVersion < 8 && version >= 8) {
        createStore(db, stores.groupSyncCheckpoints, ['accountKey', 'groupId'], [['by_account', 'accountKey'], ['by_group', 'groupId']]);
      }
    };
    request.onblocked = () => {
      blocked = true;
      reject(new RepositoryStorageError('unavailable', 'Repository schema upgrade is blocked by another open connection.'));
    };
    request.onerror = () => reject(classifyError(request.error));
    request.onsuccess = () => {
      if (blocked) {
        request.result.close();
        return;
      }
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

function makeRange(index: string, prefix: IDBValidKey[], cursor?: string): IDBKeyRange {
  // Every index using this helper has scalar suffix keys. In IndexedDB key order,
  // the array sentinel sorts after all scalar keys, including every Unicode string.
  const upper: IDBValidKey[] = [...prefix, []];
  if (cursor) {
    let parsed: { version?: number; index?: string; prefix?: IDBValidKey[]; lastKey?: IDBValidKey[] };
    try { parsed = JSON.parse(cursor) as typeof parsed; } catch {
      throw new RepositoryStorageError('conflict', 'Pagination cursor is malformed.');
    }
    if (parsed.version !== 1 || parsed.index !== index || !Array.isArray(parsed.prefix) ||
      stableStringify(parsed.prefix) !== stableStringify(prefix) || !Array.isArray(parsed.lastKey) ||
      parsed.lastKey.length <= prefix.length ||
      stableStringify(parsed.lastKey.slice(0, prefix.length)) !== stableStringify(prefix)) {
      throw new RepositoryStorageError('conflict', 'Pagination cursor belongs to a different index or query prefix.');
    }
    return IDBKeyRange.bound(parsed.lastKey, upper, true, true);
  }
  return IDBKeyRange.bound(prefix, upper, true, true);
}

function encodePageCursor(index: string, prefix: IDBValidKey[], lastKey: IDBValidKey[]): string {
  return JSON.stringify({ version: 1, index, prefix, lastKey });
}

export class IndexedDbGroupExpenseRepository implements GroupExpenseRepository {
  private readonly databaseName: string;
  private readonly schemaVersion: number;
  private readonly faultInjector?: IndexedDbRepositoryOptions['faultInjector'];
  private readonly clock: () => number;
  private database?: IDBDatabase;
  private opening?: Promise<void>;
  private readonly listeners = new Map<string, Set<(change: RepositoryChange) => void>>();
  private readonly allListeners = new Set<(change: RepositoryChange) => void>();
  private channel?: BroadcastChannel;
  private strictDurability = true;
  private activeAccountKey = 'local:user_me';
  readonly diagnostics: RepositoryStorageDiagnostics = { persistentStorageRequested: false, transactionDurability: 'strict' };

  constructor(options: IndexedDbRepositoryOptions = {}) {
    this.databaseName = options.databaseName ?? GROUP_REPOSITORY_DB_NAME;
    this.schemaVersion = options.schemaVersion ?? GROUP_REPOSITORY_SCHEMA_VERSION;
    this.faultInjector = options.faultInjector;
    this.clock = options.clock ?? Date.now;
  }

  setActiveAccountKey(accountKey: string): void {
    this.activeAccountKey = accountKey || 'local:user_me';
  }

  private clockNow(): number {
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now < 0 || now > 8_640_000_000_000_000) {
      throw new RepositoryStorageError('conflict', 'Repository clock returned an invalid timestamp.');
    }
    return now;
  }

  async initialize(): Promise<void> {
    if (this.database) return;
    if (this.opening) return this.opening;
    this.opening = (async () => {
      this.database = await openDatabase(this.databaseName, this.schemaVersion);
      this.attachChannel();
      const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
      if (storage?.persist) {
        this.diagnostics.persistentStorageRequested = true;
        try {
          this.diagnostics.persistentStorageGranted = await storage.persist();
        } catch {
          this.diagnostics.persistentStorageGranted = false;
        }
      }
    })();
    try {
      await this.opening;
    } catch (error) {
      this.opening = undefined;
      throw classifyError(error);
    }
  }

  close(): void {
    this.database?.close();
    this.database = undefined;
    this.opening = undefined;
    this.channel?.close();
    this.channel = undefined;
  }

  subscribe(groupId: string, listener: (change: RepositoryChange) => void): () => void {
    const bucket = this.listeners.get(groupId) ?? new Set();
    bucket.add(listener);
    this.listeners.set(groupId, bucket);
    return () => {
      bucket.delete(listener);
      if (bucket.size === 0) this.listeners.delete(groupId);
    };
  }

  subscribeAll(listener: (change: RepositoryChange) => void): () => void {
    this.allListeners.add(listener);
    return () => { this.allListeners.delete(listener); };
  }

  getGroup(id: string): Promise<Group | undefined> { return this.getById(stores.groups, id); }
  listGroups(page: PageRequest): Promise<Page<Group>> {
    return this.page(stores.groups, 'by_created', [], page);
  }
  listMembers(groupId: string, page: PageRequest): Promise<Page<Member>> {
    return this.page(stores.members, 'by_group_name', [groupId], page);
  }
  listExpenses(groupId: string, page: PageRequest): Promise<Page<Expense>> {
    return this.page(stores.expenses, 'by_group_created', [groupId], page);
  }
  listSettlements(groupId: string, page: PageRequest): Promise<Page<Settlement>> {
    return this.page(stores.settlements, 'by_group_created', [groupId], page);
  }
  listActivity(groupId: string, page: PageRequest): Promise<Page<Activity>> {
    return this.page(stores.activity, 'by_group_created', [groupId], page);
  }
  listPendingOutbox(page: PageRequest): Promise<Page<OutboxOperation>> {
    return this.page(stores.outbox, 'by_status_created', ['pending'], page);
  }

  async getCloudOutboxStatus(publisherUid: string | undefined): Promise<{ pendingCount: number; failedCount: number; isAllSynced: boolean }> {
    const details = await this.getCloudOutboxDetails(publisherUid);
    return {
      pendingCount: details.pendingCount,
      failedCount: details.failedCount,
      isAllSynced: details.isAllSynced,
    };
  }

  async getCloudOutboxDetails(
    publisherUid: string | undefined,
    groupId?: string,
  ): Promise<{
    pendingCount: number;
    failedCount: number;
    isAllSynced: boolean;
    lastError?: string;
    byGroup: Record<string, {
      pendingCount: number;
      failedCount: number;
      lastError?: string;
      synchronizingCount?: number;
      temporaryFailureCount?: number;
      rejectedCount?: number;
      conflictCount?: number;
      publicationState?: Group['publicationState'];
      detailedState?: import('../types/groupExpense').DetailedSyncState;
    }>;
  }> {
    await this.initialize();
    const txStores: StoreName[] = [stores.outbox, stores.groups, stores.conflicts];
    if (this.hasDeletionStores()) txStores.push(stores.deletionJournal);
    const tx = this.createTransaction(txStores, 'readonly');
    const index = tx.objectStore(stores.outbox).index('by_status_created');
    const [pending, leased, rejected, acknowledged, groups, conflicts, journals] = await Promise.all([
      requestResult(index.getAll(makeRange('by_status_created', ['pending']))) as Promise<OutboxOperation[]>,
      requestResult(index.getAll(makeRange('by_status_created', ['leased']))) as Promise<OutboxOperation[]>,
      requestResult(index.getAll(makeRange('by_status_created', ['rejected']))) as Promise<OutboxOperation[]>,
      requestResult(index.getAll(makeRange('by_status_created', ['acknowledged']))) as Promise<OutboxOperation[]>,
      requestResult(tx.objectStore(stores.groups).getAll()) as Promise<Group[]>,
      requestResult(tx.objectStore(stores.conflicts).getAll()) as Promise<RepositoryConflict[]>,
      this.hasDeletionStores()
        ? (requestResult(tx.objectStore(stores.deletionJournal).getAll()) as Promise<GroupDeletionJournalRecord[]>)
        : Promise.resolve([] as GroupDeletionJournalRecord[]),
    ]);
    await this.transactionCompletion(tx);

    const deletingGroupIds = new Set(journals.filter(j => j.status === 'in_progress').map(j => j.groupId));
    const byId = new Map(groups.map(group => [group.id, group]));
    const outboxById = new Map([...rejected, ...acknowledged].map(operation => [operation.id, operation]));
    type GroupOutboxStats = {
      pendingCount: number;
      failedCount: number;
      lastError?: string;
      synchronizingCount: number;
      temporaryFailureCount: number;
      rejectedCount: number;
      conflictCount: number;
      publicationState?: Group['publicationState'];
      detailedState: import('../types/groupExpense').DetailedSyncState;
    };
    const byGroup: Record<string, GroupOutboxStats> = {};
    const ensureGroupBucket = (gid: string): GroupOutboxStats => {
      if (!byGroup[gid]) {
        const g = byId.get(gid);
        byGroup[gid] = {
          pendingCount: 0,
          failedCount: 0,
          synchronizingCount: 0,
          temporaryFailureCount: 0,
          rejectedCount: 0,
          conflictCount: 0,
          publicationState: g?.publicationState,
          detailedState: g?.publicationState === 'local_only' || !publisherUid ? 'saved_locally' : 'synchronized',
        };
      }
      return byGroup[gid];
    };

    for (const g of groups) {
      if (g.deletedAt !== undefined) continue;
      if (groupId && g.id !== groupId) continue;
      ensureGroupBucket(g.id);
    }

    for (const conflict of conflicts) {
      if (conflict.resolvedAt) continue;
      if (groupId && conflict.groupId !== groupId) continue;
      const bucket = ensureGroupBucket(conflict.groupId);
      bucket.conflictCount += 1;
    }

    let pendingCount = 0;
    let failedCount = 0;
    let lastError: string | undefined;

    if (publisherUid) {
      const visible = (operation: OutboxOperation) =>
        (!groupId || operation.groupId === groupId) &&
        mayPublishOutboxOperation(operation, byId.get(operation.groupId), publisherUid, deletingGroupIds.has(operation.groupId));

      for (const op of [...pending, ...leased]) {
        if (!visible(op)) continue;
        pendingCount += 1;
        const bucket = ensureGroupBucket(op.groupId);
        bucket.pendingCount += 1;
        if (op.status === 'leased') {
          bucket.synchronizingCount += 1;
        } else if (op.attemptCount > 0 || Boolean(op.lastError)) {
          bucket.temporaryFailureCount += 1;
        }
        const msg = op.lastError || op.rejectionMessage;
        if (msg) {
          bucket.lastError = msg;
          lastError = msg;
        }
      }
      for (const op of rejected) {
        if (!visible(op) || op.rejectionCode === 'membership-balance-changed' ||
          isResolvedHistoricalRejection(op, conflicts, outboxById, acknowledged)) continue;
        failedCount += 1;
        const bucket = ensureGroupBucket(op.groupId);
        bucket.failedCount += 1;
        bucket.rejectedCount += 1;
        const msg = op.rejectionMessage || op.lastError;
        if (msg) {
          bucket.lastError = msg;
          lastError = msg;
        }
      }
    }

    for (const [gid, bucket] of Object.entries(byGroup)) {
      const g = byId.get(gid);
      if (bucket.conflictCount > 0) {
        bucket.detailedState = 'conflicted';
      } else if (bucket.rejectedCount > 0) {
        bucket.detailedState = 'rejected';
      } else if (bucket.temporaryFailureCount > 0) {
        bucket.detailedState = 'temporarily_failed';
      } else if (bucket.synchronizingCount > 0) {
        bucket.detailedState = 'synchronizing';
      } else if (bucket.pendingCount > 0 || g?.publicationState === 'publication_pending') {
        bucket.detailedState = 'pending_sync';
      } else if (!publisherUid || g?.publicationState === 'local_only') {
        bucket.detailedState = 'saved_locally';
      } else {
        bucket.detailedState = 'synchronized';
      }
    }

    if (!publisherUid) {
      return { pendingCount: 0, failedCount: 0, isAllSynced: true, byGroup };
    }

    return {
      pendingCount,
      failedCount,
      isAllSynced: pendingCount === 0 && failedCount === 0,
      lastError,
      byGroup,
    };
  }

  async prepareManualOutboxRetry(groupId?: string): Promise<number> {
    await this.initialize();
    const tx = this.createTransaction([stores.outbox, stores.groups, stores.conflicts]);
    const store = tx.objectStore(stores.outbox);
    const [all, groups, conflicts] = await Promise.all([
      requestResult(store.getAll()) as Promise<OutboxOperation[]>,
      requestResult(tx.objectStore(stores.groups).getAll()) as Promise<Group[]>,
      requestResult(tx.objectStore(stores.conflicts).getAll()) as Promise<RepositoryConflict[]>,
    ]);
    const groupById = new Map(groups.map(g => [g.id, g]));
    const outboxById = new Map(all.map(operation => [operation.id, operation]));
    const acknowledged = all.filter(operation => operation.status === 'acknowledged');
    let resetCount = 0;
    for (const op of all) {
      if (groupId && op.groupId !== groupId) continue;
      if (op.status === 'pending' && op.nextAttemptAt !== undefined) {
        store.put({
          ...op,
          nextAttemptAt: undefined,
        });
        resetCount += 1;
      } else if (op.status === 'rejected') {
        if (isResolvedHistoricalRejection(op, conflicts, outboxById, acknowledged)) continue;
        const nonRetryableCode =
          Boolean(op.groupPaymentIntent?.debtLedgerAdjustment) ||
          op.rejectionCode === 'group-terminal' ||
          op.rejectionCode === 'group-frozen' ||
          op.rejectionCode === 'settlement-balance-changed' ||
          op.rejectionCode === 'membership-balance-changed' ||
          op.rejectionCode === 'rejected-ancestor';
        if (nonRetryableCode || isGroupFrozenOrTerminal(groupById.get(op.groupId))) {
          continue;
        }
        store.put({
          ...op,
          status: 'pending',
          attemptCount: 0,
          nextAttemptAt: undefined,
          leaseOwner: undefined,
          leaseToken: undefined,
          leaseExpiresAt: undefined,
        });
        resetCount += 1;
      }
    }
    await this.transactionCompletion(tx);
    return resetCount;
  }

  async clearRejectedOutboxErrors(groupId: string): Promise<number> {
    await this.initialize();
    const tx = this.createTransaction([stores.outbox]);
    const store = tx.objectStore(stores.outbox);
    const ops = await requestResult(store.index('by_group').getAll(groupId)) as OutboxOperation[];
    let cleared = 0;
    for (const op of ops) {
      if (op.status === 'rejected') {
        store.delete(op.id);
        cleared += 1;
      }
    }
    await this.transactionCompletion(tx);
    if (cleared > 0) this.notify({ groupId, source: 'local', entityKind: 'group', entityId: groupId });
    return cleared;
  }

  async requestInvitationPublication<T extends InvitationPublicationRequest>(invitation: T): Promise<OutboxOperation> {
    await this.initialize();
    const now = this.clockNow();
    const uid = invitation.createdByUID;
    if (!uid || uid === 'user_me' || invitation.id !== invitation.token || invitation.expiresAt <= now) {
      throw new RepositoryStorageError('conflict', 'An authenticated account and a valid invitation are required.');
    }
    const payloadHash = await hashPayload(invitation);
    const tx = this.createTransaction([stores.groups, stores.members, stores.outbox, stores.deletionJournal, stores.groupTombstones]);
    const completion = this.transactionCompletion(tx);
    const groups = tx.objectStore(stores.groups);
    const outbox = tx.objectStore(stores.outbox);
    try {
      const [group, members, operations, journal, tombstone] = await Promise.all([
        requestResult(groups.get(invitation.groupId)) as Promise<Group | undefined>,
        requestResult(tx.objectStore(stores.members).index('by_group_name').getAll(makeRange('by_group_name', [invitation.groupId]))) as Promise<Member[]>,
        requestResult(outbox.index('by_group_created').getAll(makeRange('by_group_created', [invitation.groupId]))) as Promise<OutboxOperation[]>,
        requestResult(tx.objectStore(stores.deletionJournal).get([this.activeAccountKey, invitation.groupId])) as Promise<GroupDeletionJournalRecord | undefined>,
        requestResult(tx.objectStore(stores.groupTombstones).get([this.activeAccountKey, invitation.groupId])) as Promise<GroupTombstoneRecord | undefined>,
      ]);
      if (journal?.status === 'in_progress' || (tombstone && tombstone.clearedAt === undefined)) {
        throw new RepositoryStorageError('conflict', 'Group deletion is in progress or already completed.');
      }
      if (!group || group.deletedAt || group.archivedAt || isGroupFrozenOrTerminal(group)) {
        throw new RepositoryStorageError('conflict', 'Only an active, unfrozen local group can be shared.');
      }
      const root = operations.find(op => op.operationKind === 'group.create' && op.entityId === group.id);
      const needsPublication = group.publicationState === 'local_only' || group.publicationState === 'publication_pending' ||
        (group.publicationState !== 'published' && root?.status !== 'acknowledged' && group.provenance.kind !== 'remote');
      const activeMembers = members.filter(member => member.status === 'active' && !member.deletedAt);
      const activeMember = activeMembers.find(member => member.accountUid === uid);
      const localGuestCreator = needsPublication && root?.localIdentityId === 'user_me' && !root.authenticatedUploaderUid
        ? activeMembers.find(member => member.accountUid === 'user_me' &&
            (root.actorMemberId ? member.id === root.actorMemberId : member.id === 'm_user_me'))
        : undefined;
      const creator = activeMember ?? localGuestCreator;
      if ((needsPublication && (!root || !creator ||
          (root.authenticatedUploaderUid && root.authenticatedUploaderUid !== uid) ||
          (group.publicationIntent && group.publicationIntent.ownerUid !== uid))) ||
          (!needsPublication && !activeMember && group.publicationIntent?.ownerUid !== uid)) {
        throw new RepositoryStorageError('conflict', 'Only an active group member can prepare an invitation.');
      }
      const target = invitation.targetMemberId === 'all' ? undefined :
        members.find(member => member.id === invitation.targetMemberId && member.status === 'pending' && !member.deletedAt);
      if (invitation.targetMemberId !== 'all' && !target) {
        throw new RepositoryStorageError('conflict', 'The selected member is no longer pending.');
      }
      if (target && (target.accountUid || target.email?.trim())) {
        throw new RepositoryStorageError(
          'conflict',
          'Member-specific invitations are only needed when neither UID nor verified email identification is available for this slot.',
        );
      }
      const slotIds = Object.keys(invitation.slots ?? {});
      if (invitation.protocolVersion === 2 && (
        slotIds.length > 100 || (target && (slotIds.length !== 1 || slotIds[0] !== target.id)) ||
        slotIds.some(id => !members.some(member => member.id === id && member.status === 'pending' &&
          !member.accountUid && !member.deletedAt && (member.role === 'member' || member.role === 'admin')))
      )) {
        throw new RepositoryStorageError('conflict', 'Invitation choices must refer to pre-created, unclaimed members.');
      }
      const existing = operations.find(op => {
        if (op.operationKind !== 'invitation.create' || op.baseRevision !== 0 || op.authenticatedUploaderUid !== uid) return false;
        const prior = op.payload as InvitationPublicationRequest;
        return prior.protocolVersion === invitation.protocolVersion && prior.targetMemberId === invitation.targetMemberId &&
          stableStringify(prior.slots ?? {}) === stableStringify(invitation.slots ?? {}) &&
          (prior.allowedEmail ?? null) === (invitation.allowedEmail ?? null) && prior.expiresAt > now;
      });
      let operation = existing;
      if (!operation) {
        const memberIds = new Set([creator?.id, target?.id, ...slotIds]);
        const dependencies = operations.filter(op => op.operationKind === 'member.create' && memberIds.has(op.entityId));
        const indexId = `op_inv_${invitation.token}`;
        operation = {
          id: indexId, groupId: group.id, entityKind: 'invitation', entityId: invitation.token,
          operationKind: 'invitation.create', parentOperationIds: [],
          dependencyOperationIds: [...(root ? [root.id] : []), ...dependencies.map(op => op.id)],
          baseRevision: 0, resultRevision: 1, authenticatedUploaderUid: uid,
          localIdentityId: uid, deviceId: 'device_default', createdAt: now,
          payloadHash, payload: invitation, status: 'pending', attemptCount: 0,
        };
        outbox.add(operation);
      }
      if (needsPublication && !group.publicationIntent) {
        groups.put({
          ...group, publicationState: 'publication_pending',
          publicationIntent: { ownerUid: uid, creatorMemberId: creator!.id, groupOperationId: root!.id },
        } satisfies Group);
      }
      await completion;
      if (!existing) this.notify({ groupId: group.id, source: 'local', entityKind: 'group', entityId: group.id });
      return operation;
    } catch (error) {
      try { tx.abort(); } catch { /* transaction already ended */ }
      await completion.catch(() => {});
      throw error;
    }
  }

  async requestGroupPublication(groupId: string, uid: string, credentials?: { inviteToken: string; accessCode: string }): Promise<Group> {
    if (!uid || uid === 'user_me') {
      throw new RepositoryStorageError('conflict', 'Sign in with Google to share this group.');
    }
    await this.initialize();
    const payloadHash = credentials ? await hashPayload({ groupId, ...credentials }) : undefined;
    const tx = this.createTransaction([stores.groups, stores.members, stores.outbox, stores.deletionJournal, stores.groupTombstones]);
    const completion = this.transactionCompletion(tx);
    const groups = tx.objectStore(stores.groups);
    const outbox = tx.objectStore(stores.outbox);
    try {
      const [group, members, operations, journal, tombstone] = await Promise.all([
        requestResult(groups.get(groupId)) as Promise<Group | undefined>,
        requestResult(tx.objectStore(stores.members).index('by_group_name').getAll(makeRange('by_group_name', [groupId]))) as Promise<Member[]>,
        requestResult(outbox.index('by_group_created').getAll(makeRange('by_group_created', [groupId]))) as Promise<OutboxOperation[]>,
        requestResult(tx.objectStore(stores.deletionJournal).get([this.activeAccountKey, groupId])) as Promise<GroupDeletionJournalRecord | undefined>,
        requestResult(tx.objectStore(stores.groupTombstones).get([this.activeAccountKey, groupId])) as Promise<GroupTombstoneRecord | undefined>,
      ]);
      if (journal?.status === 'in_progress' || (tombstone && tombstone.clearedAt === undefined)) {
        throw new RepositoryStorageError('conflict', 'Group deletion is in progress or already completed.');
      }
      if (!group || group.deletedAt || group.archivedAt || isGroupFrozenOrTerminal(group)) {
        throw new RepositoryStorageError('conflict', 'Only an active, unfrozen group can be shared.');
      }
      const root = operations.find(op => op.operationKind === 'group.create' && op.entityId === group.id);
      const needsPublication = group.publicationState === 'local_only' || group.publicationState === 'publication_pending' ||
        (group.publicationState !== 'published' && root?.status !== 'acknowledged' && group.provenance.kind !== 'remote');
      if (!needsPublication && !credentials) {
        await completion;
        return group;
      }
      const activeMembers = members.filter(member => member.status === 'active' && !member.deletedAt);
      const activeMember = activeMembers.find(member => member.accountUid === uid);
      const localGuestCreator = root?.localIdentityId === 'user_me' && !root.authenticatedUploaderUid
        ? activeMembers.find(member => member.accountUid === 'user_me' &&
            (root.actorMemberId ? member.id === root.actorMemberId : member.id === 'm_user_me'))
        : undefined;
      const creator = activeMember ?? localGuestCreator;
      if ((needsPublication && (!root || !creator ||
          (root.authenticatedUploaderUid && root.authenticatedUploaderUid !== uid) ||
          (group.publicationIntent && group.publicationIntent.ownerUid !== uid))) ||
          (!needsPublication && !activeMember && group.publicationIntent?.ownerUid !== uid)) {
        throw new RepositoryStorageError('conflict', needsPublication
          ? 'Only the group creator can publish a local group for the first time.'
          : 'Only an active group member can publish group credentials.');
      }
      let nextGroup = group;
      if (needsPublication && (!group.publicationIntent || group.publicationState === 'local_only')) {
        nextGroup = {
          ...group,
          publicationState: 'publication_pending',
          publicationIntent: group.publicationIntent ?? { ownerUid: uid, creatorMemberId: creator!.id, groupOperationId: root!.id },
        };
        groups.put(nextGroup);
      }
      if (credentials && payloadHash && !operations.some(op => op.operationKind === 'invitation.credentials' &&
          op.authenticatedUploaderUid === uid && (op.status === 'pending' || op.status === 'leased'))) {
        const slots = new Set(members.filter(member => member.status === 'pending' && !member.deletedAt).map(member => member.id));
        if (creator) slots.add(creator.id);
        const dependencies = operations.filter(op => op.status !== 'acknowledged' &&
          (op.operationKind === 'group.update' || (op.entityKind === 'member' && slots.has(op.entityId) &&
            (op.operationKind === 'member.create' || op.operationKind === 'member.update'))));
        outbox.add({
          id: newId(), groupId, entityKind: 'invitation', entityId: groupId,
          operationKind: 'invitation.credentials', baseRevision: 0, resultRevision: 1,
          parentOperationIds: [], dependencyOperationIds: dependencies.map(op => op.id),
          localIdentityId: uid, authenticatedUploaderUid: uid, deviceId: 'device_default',
          createdAt: this.clockNow(), payload: { groupId, ...credentials }, payloadHash,
          status: 'pending', attemptCount: 0,
        } satisfies OutboxOperation);
      }
      await completion;
      this.notify({ groupId: group.id, source: 'local', entityKind: 'group', entityId: group.id });
      return nextGroup;
    } catch (error) {
      try { tx.abort(); } catch { /* transaction already ended */ }
      await completion.catch(() => {});
      throw error;
    }
  }

  async cacheGroupJoinCredentials(
    groupId: string,
    credentials: { inviteToken?: string; accessCode?: string },
  ): Promise<Group | undefined> {
    await this.initialize();
    const tx = this.createTransaction([stores.groups, stores.groupTombstones, stores.deletionJournal]);
    let updated: Group | undefined;
    const [current, tombstone, journal] = await Promise.all([
      requestResult(tx.objectStore(stores.groups).get(groupId)) as Promise<Group | undefined>,
      requestResult(tx.objectStore(stores.groupTombstones).get([this.activeAccountKey, groupId])) as Promise<GroupTombstoneRecord | undefined>,
      requestResult(tx.objectStore(stores.deletionJournal).get([this.activeAccountKey, groupId])) as Promise<GroupDeletionJournalRecord | undefined>,
    ]);
    if (current && (!tombstone || tombstone.clearedAt !== undefined) && journal?.status !== 'in_progress') {
      const nextToken = current.inviteToken || credentials.inviteToken;
      const nextCode = current.accessCode || credentials.accessCode;
      if (nextToken === current.inviteToken && nextCode === current.accessCode) {
        updated = current;
      } else {
        updated = {
          ...current,
          ...(nextToken ? { inviteToken: nextToken, inviteTokenStatus: 'active' as const } : {}),
          ...(nextCode ? { accessCode: nextCode, accessCodeStatus: 'active' as const } : {}),
        };
        tx.objectStore(stores.groups).put(updated);
      }
    }
    await this.transactionCompletion(tx);
    if (updated) this.notify({ groupId, source: 'local', entityKind: 'group', entityId: groupId });
    return updated;
  }

  async claimOutboxOperations(request: OutboxLeaseRequest): Promise<import('./repository').OutboxClaimResult> {
    const now = this.clockNow();
    const expiry = now + request.leaseMs;
    const maxDate = 8_640_000_000_000_000;
    if (typeof request.owner !== 'string' || !request.owner.trim() ||
      !Number.isFinite(request.leaseMs) || request.leaseMs <= 0 || !Number.isSafeInteger(expiry) || expiry <= now || expiry > maxDate ||
      !Number.isInteger(request.limit) || request.limit < 1 || request.limit > 250) {
      throw new RepositoryStorageError('conflict', 'Lease owner, positive lease duration, repository-clock expiry, and claim limit must be valid before claiming.');
    }
    await this.initialize();
    const tx = this.createTransaction([stores.outbox, stores.groups, stores.deletionJournal, stores.groupTombstones]);
    const completion = this.transactionCompletion(tx);
    const store = tx.objectStore(stores.outbox);
    try {
      const [all, groupRows, journalRows, tombstoneRows] = await Promise.all([
        requestResult(store.getAll()) as Promise<OutboxOperation[]>,
        requestResult(tx.objectStore(stores.groups).getAll()) as Promise<Group[]>,
        requestResult(tx.objectStore(stores.deletionJournal).getAll()) as Promise<GroupDeletionJournalRecord[]>,
        requestResult(tx.objectStore(stores.groupTombstones).getAll()) as Promise<GroupTombstoneRecord[]>,
      ]);
      const deletedOrTombstonedGroupIds = new Set<string>([
        ...journalRows.filter(j => j.accountKey === this.activeAccountKey && j.status === 'in_progress').map(j => j.groupId),
        ...tombstoneRows.filter(t => t.accountKey === this.activeAccountKey && t.clearedAt === undefined).map(t => t.groupId),
      ]);
      const groups = new Map(groupRows.map(group => [group.id, group]));
      const rootsByGroup = new Map(all.filter(op => op.operationKind === 'group.create').map(op => [op.groupId, op]));
      const byId = new Map(all.map((operation) => [operation.id, operation]));
      const priorityIds = new Set<string>();
      if (request.publisherUid) {
        for (const operation of all) {
          if (operation.operationKind !== 'invitation.credentials' ||
              !mayPublishOutboxOperation(operation, groups.get(operation.groupId), request.publisherUid, deletedOrTombstonedGroupIds.has(operation.groupId)) ||
              !(operation.status === 'pending' || operation.status === 'leased') ||
              (request.invitationGroupId && operation.groupId !== request.invitationGroupId)) continue;
          priorityIds.add(operation.id);
          const root = rootsByGroup.get(operation.groupId);
          if (root) priorityIds.add(root.id);
          for (const id of operation.dependencyOperationIds ?? []) priorityIds.add(id);
        }
      }
      const candidates = all.filter(item =>
        (!request.groupId || item.groupId === request.groupId) &&
        (!request.invitationGroupId || priorityIds.has(item.id)) &&
        (!request.operationId || item.id === request.operationId) &&
        ((item.status === 'pending' && (item.nextAttemptAt ?? 0) <= now) ||
         (item.status === 'leased' && (item.leaseExpiresAt ?? 0) <= now)))
        .sort((a, b) => Number(priorityIds.has(b.id)) - Number(priorityIds.has(a.id)) ||
          a.createdAt - b.createdAt || a.id.localeCompare(b.id));
      const eligible: OutboxOperation[] = [];
      const blocked: import('./repository').OutboxClaimResult['blocked'] = [];
      for (const operation of candidates) {
        const group = groups.get(operation.groupId);
        const root = rootsByGroup.get(operation.groupId);
        const intent = group?.publicationIntent;
        const blockedByDeletion = deletedOrTombstonedGroupIds.has(operation.groupId) || group?.deletedAt !== undefined;
        const blockedPublication = blockedByDeletion || group?.publicationState === 'local_only' ||
          (group?.publicationState === 'publication_pending' && (!intent || root?.id !== intent.groupOperationId)) ||
          (request.publisherUid !== undefined && !mayPublishOutboxOperation(operation, group, request.publisherUid, blockedByDeletion));
        if (blockedPublication) {
          blocked.push({ operation, reason: 'publication_not_authorized', dependencyIds: [] });
          continue;
        }
        const deps = new Set(operation.dependencyOperationIds ?? []);
        if (root && operation.id !== root.id) deps.add(root.id);
        const missing: string[] = []; const waiting: string[] = []; const cycles: string[] = [];
        const visiting = new Set<string>(); const visited = new Set<string>();
        const walk = (id: string, path: string[]) => {
          if (visiting.has(id)) { cycles.push(...path.slice(path.indexOf(id)), id); return; }
          if (visited.has(id)) return;
          const dependency = byId.get(id);
          if (!dependency) { missing.push(id); return; }
          if (dependency.status === 'rejected') { waiting.push(id); return; }
          if (dependency.status !== 'acknowledged') waiting.push(id);
          visiting.add(id);
          for (const ancestor of dependency.dependencyOperationIds ?? []) walk(ancestor, [...path, id]);
          visiting.delete(id); visited.add(id);
        };
        for (const dependencyId of deps) walk(dependencyId, [operation.id]);
        if (cycles.length) blocked.push({ operation, reason: 'dependency_cycle', dependencyIds: [...new Set(cycles)] });
        else if (missing.length) blocked.push({ operation, reason: 'missing_dependency', dependencyIds: [...new Set(missing)] });
        else if (waiting.length) blocked.push({ operation, reason: 'waiting', dependencyIds: [...new Set(waiting)] });
        else eligible.push(operation);
      }
      const claimed = eligible.slice(0, request.limit).map((item) => ({ ...item, status: 'leased' as const, leaseOwner: request.owner,
        leaseToken: newId(), leaseExpiresAt: expiry }));
      for (const operation of claimed) store.put(operation);
      await completion;
      return { claimed, blocked, permanentlyRejected: all.filter(item => item.status === 'rejected') };
    } catch (error) {
      try { tx.abort(); } catch { /* transaction already ended */ }
      await completion.catch(() => {});
      throw error;
    }
  }

  /** Acknowledgement is accepted only for the exact currently leased operation and fencing token. */
  async acknowledgeOutboxOperation(input: import('./repository').OutboxAcknowledgement): Promise<OutboxOperation> {
    const now = this.clockNow();
    await this.initialize();
    const hasV7Stores = this.hasDeletionStores();
    const tx = this.createTransaction([
      stores.outbox, stores.groups, stores.members, stores.expenses, stores.settlements, stores.links,
      ...(hasV7Stores ? [stores.deletionJournal, stores.groupTombstones] : []),
    ]);
    let result: OutboxOperation | undefined; let failure: unknown;
    let entityChanged = false;
    const request = tx.objectStore(stores.outbox).get(input.operationId);
    request.onsuccess = () => {
      const operation = request.result as OutboxOperation | undefined;
      if (!operation) { failure = new RepositoryStorageError('unknown', 'Outbox operation does not exist.'); return; }
      const duplicateAck = operation.status === 'acknowledged' && operation.acknowledgementId === input.acknowledgementId &&
        operation.leaseOwner === input.leaseOwner && operation.leaseToken === input.leaseToken;
      if (!duplicateAck && (operation.status !== 'leased' || operation.leaseOwner !== input.leaseOwner ||
        operation.leaseToken !== input.leaseToken || (operation.leaseExpiresAt ?? 0) <= now)) {
        failure = new RepositoryStorageError('conflict', 'Acknowledgement does not match an unexpired active lease owner and fencing token.'); return;
      }
      if (operation.status === 'rejected') { failure = new RepositoryStorageError('conflict', 'A permanently rejected operation cannot be acknowledged.'); return; }
      const commitAck = () => {
        const acknowledged = duplicateAck ? operation : { ...operation, status: 'acknowledged' as const,
          acknowledgedAt: input.acknowledgedAt ?? now, acknowledgementId: input.acknowledgementId,
          acknowledgedRevision: operation.resultRevision, acknowledgedPayloadHash: operation.payloadHash };
        tx.objectStore(stores.outbox).put(acknowledged); result = acknowledged;
        if (operation.entityKind === 'invitation') {
          entityChanged = !duplicateAck;
          return;
        }
        const entityStore = this.storeForEntityKind(operation.entityKind);
        const entityRequest = tx.objectStore(entityStore).get(operation.entityKind === 'member' ? [operation.groupId, operation.entityId] : operation.entityId);
        entityRequest.onsuccess = () => {
          const entity = entityRequest.result as TrackedEntity | undefined;
          if (!entity) return;
          const group = operation.operationKind === 'group.create' ? entity as Group : undefined;
          const published = group?.publicationState === 'publication_pending' &&
            group.publicationIntent?.groupOperationId === operation.id;
          const sameRevision = entity.revision === operation.resultRevision && entity.payloadHash === operation.payloadHash;
          if (published || sameRevision) {
            entityChanged = published || entity.syncStatus !== 'synced';
            tx.objectStore(entityStore).put({
              ...entity,
              ...(sameRevision ? { syncStatus: 'synced', lastSyncedRevision: operation.resultRevision, lastSyncedHash: operation.payloadHash } : {}),
              ...(published ? { publicationState: 'published' } : {}),
            });
          }
        };
      };
      if (duplicateAck || !hasV7Stores) {
        commitAck();
        return;
      }
      const journalReq = tx.objectStore(stores.deletionJournal).get([this.activeAccountKey, operation.groupId]);
      const tombReq = tx.objectStore(stores.groupTombstones).get([this.activeAccountKey, operation.groupId]);
      let barrierReads = 0;
      const onBarrierRead = () => {
        if (++barrierReads < 2) return;
        const j = journalReq.result as GroupDeletionJournalRecord | undefined;
        const t = tombReq.result as GroupTombstoneRecord | undefined;
        if (j?.status === 'in_progress' || (t && t.clearedAt === undefined)) {
          failure = new RepositoryStorageError('conflict', 'Group deletion is in progress or finalized; outbox acknowledgement rejected.');
          return;
        }
        commitAck();
      };
      journalReq.onsuccess = onBarrierRead;
      tombReq.onsuccess = onBarrierRead;
    };
    await this.transactionCompletion(tx);
    if (failure) throw failure;
    if (!result) throw new RepositoryStorageError('transaction_aborted', 'Acknowledgement transaction completed without updating its operation.');
    if (entityChanged) this.notify({ groupId: result.groupId, source: 'local', entityKind: result.entityKind, entityId: result.entityId });
    return result;
  }

  async recordOutboxRetryableFailure(input: import('./repository').OutboxLeaseMutation): Promise<OutboxOperation> {
    return this.updateOutbox(input.operationId, (operation) => {
      const now = this.clockNow();
      if (operation.status === 'rejected' && operation.rejectionCode === 'stale-base') return operation;
      this.requireCurrentLease(operation, input.leaseOwner, input.leaseToken, now);
      return { ...operation, status: 'pending', attemptCount: operation.attemptCount + 1,
        lastError: input.error ?? 'Retryable synchronization failure', nextAttemptAt: input.nextAttemptAt ?? now,
        leaseOwner: undefined, leaseToken: undefined, leaseExpiresAt: undefined };
    });
  }

  async recordOutboxPermanentRejection(input: import('./repository').OutboxLeaseMutation): Promise<OutboxOperation> {
    return this.updateOutbox(input.operationId, (operation) => {
      const now = this.clockNow();
      if (operation.status === 'rejected' && operation.rejectionCode === 'stale-base') return operation;
      this.requireCurrentLease(operation, input.leaseOwner, input.leaseToken, now);
      return { ...operation, status: 'rejected', rejectedAt: now,
        rejectionCode: input.code ?? 'permanent_rejection', rejectionMessage: input.message ?? 'Operation rejected',
        leaseOwner: undefined, leaseToken: undefined, leaseExpiresAt: undefined };
    }, true);
  }

  private requireCurrentLease(operation: OutboxOperation, owner: string, token: string, now: number): void {
    if (operation.status !== 'leased' || operation.leaseOwner !== owner || operation.leaseToken !== token ||
      (operation.leaseExpiresAt ?? 0) <= now) {
      throw new RepositoryStorageError('conflict', 'Outbox lease is expired or its owner/fencing token is stale.');
    }
  }

  async recoverExpiredOutboxLeases(_callerNow?: number): Promise<number> {
    const now = this.clockNow();
    await this.initialize();
    const tx = this.createTransaction([stores.outbox]);
    const store = tx.objectStore(stores.outbox);
    let recovered = 0;
    const request = store.index('by_lease_expiry').openCursor(IDBKeyRange.bound(['leased', 0, 0, ''], ['leased', now, Number.MAX_SAFE_INTEGER, '\\uffff']));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const operation = cursor.value as OutboxOperation;
      cursor.update({ ...operation, status: 'pending', leaseOwner: undefined, leaseToken: undefined, leaseExpiresAt: undefined });
      recovered += 1;
      cursor.continue();
    };
    await this.transactionCompletion(tx);
    return recovered;
  }

  private async updateOutbox(id: string, update: (operation: OutboxOperation) => OutboxOperation,
    restoreRejectedFinancialRecord = false): Promise<OutboxOperation> {
    await this.initialize();
    const tx = this.createTransaction(restoreRejectedFinancialRecord
      ? [stores.outbox, stores.expenses, stores.payers, stores.splits, stores.settlements, stores.members] : [stores.outbox]);
    let restored = false;
    let result: OutboxOperation | undefined;
    let updateError: unknown;
    const request = tx.objectStore(stores.outbox).get(id);
    request.onsuccess = () => {
      const existing = request.result as OutboxOperation | undefined;
      if (!existing) { updateError = new RepositoryStorageError('unknown', 'Outbox operation does not exist.'); return; }
      try {
        result = update(existing);
        tx.objectStore(stores.outbox).put(result);
        const restoreSnapshot = (storeName: StoreName, snapshot: Expense | Settlement) => {
          const priorId = snapshot.causalHeadOperationIds[0];
          const lookup = tx.objectStore(stores.outbox).get(priorId);
          lookup.onsuccess = () => {
            const prior = lookup.result as OutboxOperation | undefined;
            tx.objectStore(storeName).put(prior?.status === 'acknowledged'
              ? { ...snapshot, syncStatus: 'synced', lastSyncedRevision: snapshot.revision, lastSyncedHash: snapshot.payloadHash }
              : snapshot);
          };
        };
        const previous = restoreRejectedFinancialRecord ? existing.previousExpense : undefined;
        if (previous) {
          const head = tx.objectStore(stores.expenses).get(existing.entityId);
          head.onsuccess = () => {
            const current = head.result as Expense | undefined;
            if (current?.groupId !== existing.groupId || current.syncStatus === 'synced' ||
                ![...current.causalHeadOperationIds, ...(current.causalAncestorOperationIds ?? [])].includes(existing.id)) return;
            restoreSnapshot(stores.expenses, previous.expense);
            this.replaceExpenseChildren(tx, existing.entityId, previous);
            restored = true;
            this.retireFinancialBranch(tx, existing, [existing.id], 'rejected-ancestor');
          };
        } else if (restoreRejectedFinancialRecord && existing.entityKind === 'expense') {
          const head = tx.objectStore(stores.expenses).get(existing.entityId);
          head.onsuccess = () => {
            const current = head.result as Expense | undefined;
            if (current?.groupId !== existing.groupId || current.syncStatus === 'synced' ||
                ![...current.causalHeadOperationIds, ...(current.causalAncestorOperationIds ?? [])].includes(existing.id)) return;
            tx.objectStore(stores.expenses).put({ ...current, deletedAt: result!.rejectedAt, syncStatus: 'synced' });
            this.retireFinancialBranch(tx, existing, [existing.id], 'rejected-ancestor');
            restored = true;
          };
        } else if (restoreRejectedFinancialRecord && existing.entityKind === 'settlement') {
          const store = tx.objectStore(stores.settlements);
          const head = store.get(existing.entityId);
          head.onsuccess = () => {
            const current = head.result as Settlement | undefined;
            if (current?.groupId !== existing.groupId || current.syncStatus === 'synced' ||
                ![...current.causalHeadOperationIds, ...(current.causalAncestorOperationIds ?? [])].includes(existing.id)) return;
            const original = (existing.payload as { entity: Settlement }).entity;
            if (existing.previousSettlement) restoreSnapshot(stores.settlements, existing.previousSettlement);
            else store.put({ ...original, deletedAt: result!.rejectedAt, syncStatus: 'synced' });
            this.retireFinancialBranch(tx, existing, [existing.id], 'rejected-ancestor');
            restored = true;
          };
        } else if (restoreRejectedFinancialRecord && result.rejectionCode === 'membership-balance-changed' && existing.previousMember) {
          const previousMember = existing.previousMember;
          const members = tx.objectStore(stores.members);
          const head = members.get([existing.groupId, existing.entityId]);
          head.onsuccess = () => {
            const current = head.result as Member | undefined;
            if (!current?.causalHeadOperationIds.includes(existing.id)) return;
            members.put(previousMember);
            restored = true;
          };
        }
      } catch (error) { updateError = error; tx.abort(); }
    };
    await this.transactionCompletion(tx);
    if (updateError) throw updateError;
    if (!result) throw new RepositoryStorageError('transaction_aborted', 'Outbox update completed without a result.');
    if (restored) this.notify({ groupId: result.groupId, entityKind: result.entityKind, entityId: result.entityId, source: 'local' });
    return result;
  }
  private retireFinancialBranch(tx: IDBTransaction, entity: Pick<OutboxOperation, 'groupId' | 'entityId' | 'entityKind'>,
    roots: string[], code: string): void {
    const store = tx.objectStore(stores.outbox);
    const request = store.index('by_entity').getAll([entity.entityKind, entity.entityId]);
    request.onsuccess = () => {
      const operations = (request.result as OutboxOperation[]).filter(op => op.groupId === entity.groupId);
      const retired = new Set(roots);
      let size: number;
      do {
        size = retired.size;
        for (const op of operations) {
          if ([...op.parentOperationIds, ...(op.dependencyOperationIds ?? [])].some(id => retired.has(id))) retired.add(op.id);
        }
      } while (retired.size !== size);
      for (const op of operations) {
        if (!retired.has(op.id) || op.status === 'acknowledged' || op.status === 'rejected') continue;
        store.put({ ...op, status: 'rejected', rejectionCode: code, rejectedAt: this.clockNow(),
          leaseOwner: undefined, leaseToken: undefined, leaseExpiresAt: undefined });
      }
    };
  }

  listConflicts(groupId: string, page: PageRequest): Promise<Page<RepositoryConflict>> {
    return this.page(stores.conflicts, 'by_group_created', [groupId], page);
  }
  getMigrationMetadata(key: string): Promise<MigrationMetadata | undefined> { return this.getById(stores.migration, key); }
  listMigrationMetadata(page: PageRequest): Promise<Page<MigrationMetadata>> {
    return this.page(stores.migration, 'by_status', [], page);
  }

  async quarantineLegacyRecord(input: Omit<LegacyQuarantineRecord, 'id' | 'quarantinedAt' | 'sourcePayloadHash' | 'sourcePayloadHashVersion' | 'repairStatus' | 'repairHistory'> & { id?: string; quarantinedAt?: number }): Promise<LegacyQuarantineRecord> {
    // Snapshot caller-owned data before the first await so retries and concurrent callers cannot mutate it.
    const source = structuredClone(input);
    const maxDate = 8_640_000_000_000_000;
    if (!source.importAttemptId || !source.originalEntityId || !source.sourceStore || source.sourceRecordKey === undefined ||
      !Array.isArray(source.validationErrors) || source.validationErrors.length === 0 ||
      source.validationErrors.some((error) => !error.code || !error.message) ||
      (source.quarantinedAt !== undefined && (!Number.isSafeInteger(source.quarantinedAt) || source.quarantinedAt < 0 || source.quarantinedAt > maxDate))) {
      throw new RepositoryStorageError('conflict', 'Quarantine requires source identity, validation errors and a valid timestamp.');
    }
    const presence: NonNullable<LegacyQuarantineRecord['sourceFieldPresence']> = {
      entityPayload: source.sourceFieldPresence?.entityPayload ?? (source.originalEntityPayload !== undefined ? 'present' : 'not_captured'),
      payers: source.sourceFieldPresence?.payers ?? (source.originalPayers !== undefined ? 'present' : 'not_captured'),
      splits: source.sourceFieldPresence?.splits ?? (source.originalSplits !== undefined ? 'present' : 'not_captured'),
      settlements: source.sourceFieldPresence?.settlements ?? (source.originalSettlements !== undefined ? 'present' : 'not_captured'),
      activityReferences: source.sourceFieldPresence?.activityReferences ?? (source.originalActivityReferences !== undefined ? 'present' : 'not_captured'),
    };
    const suppliedFields: Array<[string, string, unknown]> = [
      ['entityPayload', presence.entityPayload!, source.originalEntityPayload],
      ['payers', presence.payers!, source.originalPayers], ['splits', presence.splits!, source.originalSplits],
      ['settlements', presence.settlements!, source.originalSettlements],
      ['activityReferences', presence.activityReferences!, source.originalActivityReferences],
    ];
    for (const [name, state, value] of suppliedFields) {
      if (!['present', 'absent', 'not_captured'].includes(state) ||
        (state === 'present' && value === undefined) || (state === 'absent' && value !== undefined) ||
        (state === 'not_captured' && value !== undefined)) {
        throw new RepositoryStorageError('conflict', `Quarantine source field ${name} has contradictory presence metadata.`);
      }
    }
    const sourceField = (state: string, value: unknown) => ({ presence: state, value: state === 'present' ? structuredClone(value) : null });
    const sourceRecordKey = structuredClone(source.sourceRecordKey);
    const sourceValues = {
      entityPayload: sourceField(presence.entityPayload!, source.originalEntityPayload),
      payers: sourceField(presence.payers!, source.originalPayers),
      splits: sourceField(presence.splits!, source.originalSplits),
      settlements: sourceField(presence.settlements!, source.originalSettlements),
      activityReferences: sourceField(presence.activityReferences!, source.originalActivityReferences),
    };
    const sourcePayloadHash = await hashPayload({
      format: 2, sourceStore: source.sourceStore, sourceRecordKey: canonicalIdbKey(sourceRecordKey),
      importAttemptId: source.importAttemptId, originalEntityId: source.originalEntityId,
      originalGroupId: source.originalGroupId ?? null, provenance: source.provenance ?? null,
      validationErrors: source.validationErrors, sourceFieldPresence: presence, sourceValues,
    });
    const legacySourceHash = await hashPayload({
      originalEntityPayload: source.originalEntityPayload,
      originalPayers: source.originalPayers ?? [], originalSplits: source.originalSplits ?? [],
      originalSettlements: source.originalSettlements ?? [], originalActivityReferences: source.originalActivityReferences ?? [],
      sourceStore: source.sourceStore, sourceRecordKey,
    });
    const deterministicId = `quarantine:v2:${await hashPayload({ sourceStore: source.sourceStore, sourceRecordKey: canonicalIdbKey(sourceRecordKey), sourcePayloadHash })}`;
    const record: LegacyQuarantineRecord = {
      ...source, sourceRecordKey, sourceFieldPresence: presence, id: source.id ?? deterministicId,
      quarantinedAt: source.quarantinedAt ?? this.clockNow(), sourcePayloadHash, sourcePayloadHashVersion: 2,
      repairStatus: 'unreviewed',
    };
    await this.initialize();
    const tx = this.createTransaction([stores.quarantine]);
    const store = tx.objectStore(stores.quarantine);
    let result: LegacyQuarantineRecord | undefined;
    let failure: unknown;
    const existingRequest = store.index('by_source_record').getAll([source.sourceStore, sourceRecordKey]);
    existingRequest.onsuccess = () => {
      const existingRows = existingRequest.result as LegacyQuarantineRecord[];
      const exact = existingRows.find((item) => item.sourcePayloadHashVersion === 2 && item.sourcePayloadHash === sourcePayloadHash);
      if (exact) {
        if (exact.repairStatus !== 'unreviewed' && source.id !== undefined) {
          failure = new RepositoryStorageError('conflict', 'Quarantine ID already belongs to a reviewed or repaired snapshot.');
          return;
        }
        if (source.id === undefined || exact.id === source.id) {
          result = exact;
          return;
        }
      }
      const legacyExact = existingRows.find((item) => item.sourcePayloadHashVersion !== 2 && item.sourcePayloadHash === legacySourceHash &&
        item.importAttemptId === source.importAttemptId && item.originalEntityId === source.originalEntityId &&
        item.originalGroupId === source.originalGroupId && stableStringify(item.provenance ?? null) === stableStringify(source.provenance ?? null) &&
        stableStringify(item.validationErrors) === stableStringify(source.validationErrors) && source.sourceFieldPresence === undefined);
      if (legacyExact) { result = legacyExact; return; }
      const keyRequest = store.get(record.id);
      keyRequest.onsuccess = () => {
        const sameId = keyRequest.result as LegacyQuarantineRecord | undefined;
        if (sameId) {
          if (sameId.sourcePayloadHash === sourcePayloadHash && sameId.repairStatus === 'unreviewed' && source.id === undefined) result = sameId;
          else failure = new RepositoryStorageError('conflict', 'Quarantine ID already belongs to a different or finalized source snapshot.');
          return;
        }
        try {
          this.faultInjector?.('during_quarantine_write');
          const add = store.add(record);
          add.onsuccess = () => { result = record; };
        } catch (error) { failure = error; try { tx.abort(); } catch { /* transaction already aborting */ } }
      };
    };
    await this.transactionCompletion(tx);
    if (failure) throw failure;
    if (!result) throw new RepositoryStorageError('transaction_aborted', 'Quarantine transaction completed without storing or finding the exact source snapshot.');
    return result;
  }

  getQuarantinedRecord(id: string): Promise<LegacyQuarantineRecord | undefined> { return this.getById(stores.quarantine, id); }
  listQuarantinedRecordsByAttempt(attemptId: string, page: PageRequest): Promise<Page<LegacyQuarantineRecord>> { return this.page(stores.quarantine, 'by_attempt_created', [attemptId], page); }
  listQuarantinedRecordsByEntity(entityId: string, page: PageRequest): Promise<Page<LegacyQuarantineRecord>> { return this.page(stores.quarantine, 'by_entity_created', [entityId], page); }
  listQuarantinedRecords(page: PageRequest): Promise<Page<LegacyQuarantineRecord>> { return this.page(stores.quarantine, 'by_created', [], page); }

  private async updateQuarantine(id: string, update: (record: LegacyQuarantineRecord) => LegacyQuarantineRecord): Promise<LegacyQuarantineRecord> {
    await this.initialize();
    const tx = this.createTransaction([stores.quarantine]);
    let result: LegacyQuarantineRecord | undefined; let failure: unknown;
    const request = tx.objectStore(stores.quarantine).get(id);
    request.onsuccess = () => {
      const current = request.result as LegacyQuarantineRecord | undefined;
      if (!current) { failure = new RepositoryStorageError('unknown', 'Quarantine record does not exist.'); return; }
      try { result = update(current); tx.objectStore(stores.quarantine).put(result); } catch (error) { failure = error; }
    };
    await this.transactionCompletion(tx);
    if (failure) throw failure;
    if (!result) throw new RepositoryStorageError('transaction_aborted', 'Quarantine update completed without a record.');
    return result;
  }
  markQuarantineReviewed(id: string): Promise<LegacyQuarantineRecord> {
    return this.updateQuarantine(id, (record) => ({ ...record, repairStatus: record.repairStatus === 'repaired' ? 'repaired' : 'reviewed' }));
  }
  async markQuarantineRepaired(id: string, repairedCanonical: unknown): Promise<LegacyQuarantineRecord> {
    const candidate = cloneAndFreeze(repairedCanonical as ExpenseDetails);
    if (!candidate?.expense || !Array.isArray(candidate.payers) || !Array.isArray(candidate.splits) ||
      candidate.expense.snapshotHashVersion !== 2 || typeof candidate.expense.payloadHash !== 'string') {
      throw new RepositoryStorageError('conflict', 'Repair must provide a version-2 canonical expense with payer and split records.');
    }
    this.validateExpenseSnapshot(candidate);
    const candidateHash = await hashExpenseSnapshot(candidate);
    if (candidateHash !== candidate.expense.payloadHash) throw new RepositoryStorageError('conflict', 'Repair snapshot integrity hash is invalid.');
    await this.initialize();
    const tx = this.createTransaction([stores.quarantine, stores.groups, stores.members, stores.payers, stores.splits]);
    const quarantineRequest = tx.objectStore(stores.quarantine).get(id);
    const groupRequest = tx.objectStore(stores.groups).get(candidate.expense.groupId);
    const membersRequest = tx.objectStore(stores.members).index('by_group').getAll(candidate.expense.groupId);
    const childChecks = [
      ...candidate.payers.map((row) => ({ store: stores.payers, row })),
      ...candidate.splits.map((row) => ({ store: stores.splits, row })),
    ];
    let remaining = 3 + childChecks.length;
    let original: LegacyQuarantineRecord | undefined;
    let group: Group | undefined;
    let members: Member[] | undefined;
    const collisions: Array<{ row: ExpensePayer | ExpenseSplit; existing?: ExpensePayer | ExpenseSplit }> = [];
    let failure: unknown;
    let result: LegacyQuarantineRecord | undefined;
    const complete = () => {
      if (--remaining !== 0 || failure) return;
      if (!original) { failure = new RepositoryStorageError('unknown', 'Quarantine record does not exist.'); return; }
      try {
        this.validateExpenseSnapshot(candidate);
        if (candidate.expense.snapshotHashVersion !== 2 || candidate.expense.payloadHash !== candidateHash) {
          throw new RepositoryStorageError('conflict', 'Repair candidate changed or no longer has a verified v2 hash.');
        }
      } catch (error) { failure = error; return; }
      if (candidate.expense.id !== original.originalEntityId || (original.originalGroupId && candidate.expense.groupId !== original.originalGroupId)) {
        failure = new RepositoryStorageError('conflict', 'Repaired canonical expense must retain the quarantined entity and group identity.'); return;
      }
      if (!group || group.deletedAt || group.id !== candidate.expense.groupId) {
        failure = new RepositoryStorageError('conflict', 'Repair requires an existing, valid canonical group.'); return;
      }
      const memberById = new Map((members ?? []).map((member) => [member.id, member]));
      for (const row of [...candidate.payers, ...candidate.splits]) {
        const member = memberById.get(row.memberId);
        if (!member || member.deletedAt || member.status === 'pending') {
          failure = new RepositoryStorageError('conflict', `Repair references missing or pending member ${row.memberId}.`); return;
        }
      }
      if (collisions.some(({ row, existing }) => existing && (existing.expenseId !== candidate.expense.id || existing.groupId !== candidate.expense.groupId))) {
        failure = new RepositoryStorageError('conflict', 'Repair child ID collides with an unrelated canonical child.'); return;
      }
      const repairedAt = this.clockNow();
      const repairHistory = [...(original.repairHistory ?? [])];
      if (original.repairedCanonical !== undefined && original.repairedAt !== undefined) {
        const priorHash = (original.repairedCanonical as ExpenseDetails)?.expense?.payloadHash;
        if (!repairHistory.some((entry) => entry.repairedAt === original!.repairedAt && entry.payloadHash === priorHash)) {
          repairHistory.push({ repairedAt: original.repairedAt, payloadHash: typeof priorHash === 'string' ? priorHash : 'legacy-unverified', canonical: structuredClone(original.repairedCanonical) });
        }
      }
      repairHistory.push({ repairedAt, payloadHash: candidateHash, canonical: structuredClone(candidate) });
      result = { ...original, repairStatus: 'repaired', repairedAt, repairedCanonical: structuredClone(candidate), repairHistory };
      tx.objectStore(stores.quarantine).put(result);
    };
    quarantineRequest.onsuccess = () => { original = quarantineRequest.result as LegacyQuarantineRecord | undefined; complete(); };
    groupRequest.onsuccess = () => { group = groupRequest.result as Group | undefined; complete(); };
    membersRequest.onsuccess = () => { members = membersRequest.result as Member[]; complete(); };
    childChecks.forEach((check, index) => {
      const request = tx.objectStore(check.store).get(check.row.id);
      request.onsuccess = () => { collisions[index] = { row: check.row, existing: request.result as ExpensePayer | ExpenseSplit | undefined }; complete(); };
    });
    await this.transactionCompletion(tx);
    if (failure) throw failure;
    if (!result) throw new RepositoryStorageError('transaction_aborted', 'Repair transaction completed without persisting its canonical snapshot.');
    return result;
  }
  listPersonalFinanceLinks(groupId: string, page: PageRequest): Promise<Page<PersonalFinanceLink>> {
    return this.page(stores.links, 'by_group_created', [groupId], page);
  }

  async getExpenseDetails(id: string): Promise<ExpenseDetails | undefined> {
    await this.initialize();
    const tx = this.createTransaction([stores.expenses, stores.payers, stores.splits], 'readonly');
    const [expense, payers, splits] = await Promise.all([
      requestResult(tx.objectStore(stores.expenses).get(id)),
      requestResult(tx.objectStore(stores.payers).index('by_expense').getAll(id)),
      requestResult(tx.objectStore(stores.splits).index('by_expense').getAll(id)),
      this.transactionCompletion(tx),
    ]);
    return expense ? { expense, payers, splits } : undefined;
  }

  async readGroupPaymentOperations(operationIds: string[]): Promise<OutboxOperation[]> {
    if (!operationIds.length) return [];
    await this.initialize();
    const tx = this.createTransaction([stores.outbox], 'readonly');
    const [rows] = await Promise.all([
      Promise.all(operationIds.map(id => requestResult(tx.objectStore(stores.outbox).get(id)) as Promise<OutboxOperation | undefined>)),
      this.transactionCompletion(tx),
    ]);
    return rows.filter((row): row is OutboxOperation => Boolean(row?.groupPaymentIntent && (row.status !== 'rejected' || row.operationKind === 'settlement.create')));
  }

  getSettlement(id: string): Promise<Settlement | undefined> {
    return this.getById<Settlement>(stores.settlements, id);
  }

  async createGroup(input: Omit<Group, 'revision' | 'localRevision' | 'lastSyncedRevision' | 'payloadHash' | 'lastSyncedHash' | 'causalHeadOperationIds' | 'syncStatus' | 'provenance'>, actor: ActorContext): Promise<Group> {
    return this.commitEntity({ kind: 'group', operation: 'group.create', store: stores.groups, input: input as unknown as WriteInput, actor, activityType: 'group_created' }) as Promise<Group>;
  }

  async createGroupWithAdminMember(
    groupInput: Omit<Group, 'revision' | 'localRevision' | 'lastSyncedRevision' | 'payloadHash' | 'lastSyncedHash' | 'causalHeadOperationIds' | 'syncStatus' | 'provenance'>,
    memberInput: Omit<Member, 'revision' | 'localRevision' | 'lastSyncedRevision' | 'payloadHash' | 'lastSyncedHash' | 'causalHeadOperationIds' | 'syncStatus' | 'provenance'>,
    actor: ActorContext
  ): Promise<{ group: Group; member: Member }> {
    if (memberInput.groupId !== groupInput.id || memberInput.role !== 'admin' || memberInput.status !== 'active') {
      throw new RepositoryStorageError('conflict', 'Group creation requires its own active creator member.');
    }
    await this.initialize();
    const now = actor.createdAt ?? Date.now();
    const groupOpId = newId();
    const memberOpId = newId();
    const provenance: Provenance = {
      kind: 'local', localIdentityId: actor.localIdentityId, deviceId: actor.deviceId,
      actorMemberId: actor.actorMemberId, authenticatedUploaderUid: actor.authenticatedUploaderUid,
    };

    const groupEntity: Group = {
      ...groupInput,
      revision: 1,
      localRevision: 1,
      causalHeadOperationIds: [groupOpId],
      syncStatus: 'pending',
      provenance,
      publicationState: 'local_only',
      lastMutationAt: now,
      createdAt: groupInput.createdAt || now,
      updatedAt: groupInput.updatedAt || now,
    };
    const groupPayloadHash = await hashPayload({ entity: groupEntity });
    const trackedGroup = { ...groupEntity, payloadHash: groupPayloadHash };

    const memberEntity: Member = {
      ...memberInput,
      revision: 1,
      localRevision: 1,
      causalHeadOperationIds: [memberOpId],
      causalAncestorOperationIds: [],
      syncStatus: 'pending',
      provenance,
      createdAt: memberInput.createdAt || now,
      updatedAt: memberInput.updatedAt || now,
    };
    const memberPayloadHash = await hashMemberSnapshot(memberEntity);
    const trackedMember = { ...memberEntity, payloadHash: memberPayloadHash };

    const groupActivity: Activity = {
      id: groupOpId, groupId: groupInput.id, operationId: groupOpId, actorMemberId: actor.actorMemberId,
      localIdentityId: actor.localIdentityId, deviceId: actor.deviceId, type: 'group_created',
      entityKind: 'group', entityId: groupInput.id, description: 'group created', createdAt: now, source: 'local',
    };
    const memberActivity: Activity = {
      id: memberOpId, groupId: groupInput.id, operationId: memberOpId, actorMemberId: actor.actorMemberId,
      localIdentityId: actor.localIdentityId, deviceId: actor.deviceId, type: 'member_added',
      entityKind: 'member', entityId: memberInput.id, description: 'member added', createdAt: now, source: 'local',
    };

    const groupOutbox: OutboxOperation = {
      id: groupOpId, groupId: groupInput.id, entityKind: 'group', entityId: groupInput.id, operationKind: 'group.create',
      parentOperationIds: [], dependencyOperationIds: [], baseRevision: 0, resultRevision: 1,
      actorMemberId: memberInput.id, authenticatedUploaderUid: actor.authenticatedUploaderUid,
      localIdentityId: actor.localIdentityId, deviceId: actor.deviceId, createdAt: now,
      payloadHash: groupPayloadHash, payload: { entity: trackedGroup }, status: 'pending', attemptCount: 0,
    };
    const memberOutbox: OutboxOperation = {
      id: memberOpId, groupId: groupInput.id, entityKind: 'member', entityId: memberInput.id, operationKind: 'member.create',
      parentOperationIds: [], dependencyOperationIds: [groupOpId], baseRevision: 0, resultRevision: 1,
      actorMemberId: actor.actorMemberId, authenticatedUploaderUid: actor.authenticatedUploaderUid,
      localIdentityId: actor.localIdentityId, deviceId: actor.deviceId, createdAt: now,
      payloadHash: memberPayloadHash, payload: { entity: trackedMember }, status: 'pending', attemptCount: 0,
    };

    const hasV7Stores = this.hasDeletionStores();
    const tx = this.createTransaction([
      stores.groups, stores.members, stores.activity, stores.outbox,
      ...(hasV7Stores ? [stores.deletionJournal, stores.groupTombstones] : []),
    ]);
    const completion = this.transactionCompletion(tx);
    try {
      if (hasV7Stores) {
        const [activeJournal, activeTomb] = await Promise.all([
          requestResult(tx.objectStore(stores.deletionJournal).get([this.activeAccountKey, groupInput.id])) as Promise<GroupDeletionJournalRecord | undefined>,
          requestResult(tx.objectStore(stores.groupTombstones).get([this.activeAccountKey, groupInput.id])) as Promise<GroupTombstoneRecord | undefined>,
        ]);
        if (activeJournal?.status === 'in_progress' || (activeTomb && activeTomb.clearedAt === undefined)) {
          throw new RepositoryStorageError('conflict', 'Group deletion is in progress or finalized for this account.');
        }
      }
      tx.objectStore(stores.groups).add(trackedGroup);
      tx.objectStore(stores.members).add(trackedMember);
      tx.objectStore(stores.activity).put(groupActivity);
      tx.objectStore(stores.activity).put(memberActivity);
      tx.objectStore(stores.outbox).put(groupOutbox);
      tx.objectStore(stores.outbox).put(memberOutbox);
      await completion;
    } catch (error) {
      try { tx.abort(); } catch {}
      await completion.catch(() => {});
      if (error instanceof RepositoryStorageError) throw error;
      throw classifyError(error);
    }
    this.notify({ groupId: groupInput.id, source: 'local', entityKind: 'group', entityId: groupInput.id });
    this.notify({ groupId: groupInput.id, source: 'local', entityKind: 'member', entityId: memberInput.id });
    return { group: trackedGroup, member: trackedMember };
  }
  async updateGroup(id: string, patch: Parameters<GroupExpenseRepository['updateGroup']>[1], actor: ActorContext): Promise<Group> {
    if (patch.name !== undefined && (!patch.name.trim() || patch.name.length > 200)) {
      throw new RepositoryStorageError('unknown', 'Enter a group name between 1 and 200 characters.');
    }
    if (patch.logoDataUrl != null && !readGroupLogo(patch.logoDataUrl)) {
      throw new RepositoryStorageError('unknown', 'Use a cropped image for the group logo.');
    }
    return this.updateEntity<Group>(stores.groups, 'group', id, 'group.update', patch, actor, 'group_updated');
  }

  async retainGroupLocally(id: string): Promise<Group> {
    await this.initialize();
    const tx = this.createTransaction([stores.groups]);
    let result: Group | undefined;
    let error: unknown;
    const request = tx.objectStore(stores.groups).get(id);
    request.onsuccess = () => {
      const current = request.result as Group | undefined;
      if (!current) {
        error = new RepositoryStorageError('unknown', 'Group does not exist.');
        return;
      }
      result = { ...current, localRetainedAt: this.clockNow(), updatedAt: this.clockNow() };
      tx.objectStore(stores.groups).put(result);
    };
    await this.transactionCompletion(tx);
    if (error) throw error;
    if (!result) throw new RepositoryStorageError('transaction_aborted', 'Failed to retain group locally.');
    return result;
  }

  async setGroupArchivedLocally(groupId: string, accountId: string, archived: boolean): Promise<void> {
    await this.initialize();
    const tx = this.createTransaction([stores.groups, stores.deletionJournal, stores.groupTombstones, stores.groupSyncCheckpoints]);
    const done = this.transactionCompletion(tx);
    const groups = tx.objectStore(stores.groups);
    const [group, journal, tombstone] = await Promise.all([
      requestResult(groups.get(groupId)) as Promise<Group | undefined>,
      requestResult(tx.objectStore(stores.deletionJournal).get([accountId, groupId])) as Promise<GroupDeletionJournalRecord | undefined>,
      requestResult(tx.objectStore(stores.groupTombstones).get([accountId, groupId])) as Promise<GroupTombstoneRecord | undefined>,
    ]);
    if (journal?.status === 'in_progress' || (tombstone && tombstone.clearedAt === undefined)) {
      await done;
      throw new RepositoryStorageError('conflict', 'Group deletion is in progress or finalized.');
    }
    if (!group || group.deletedAt) {
      await done;
      throw new RepositoryStorageError('unknown', 'This group is unavailable.');
    }
    const locallyArchivedBy = { ...group.locallyArchivedBy };
    if (archived) locallyArchivedBy[accountId] = true;
    else delete locallyArchivedBy[accountId];
    groups.put({ ...group, locallyArchivedBy });
    await done;
    this.notify({ groupId, source: 'local', entityKind: 'group', entityId: groupId });
  }

  async retainGroupLocallyForAccount(groupId: string, accountId: string): Promise<Group> {
    await this.initialize();
    const tx = this.createTransaction([stores.groups]);
    let result: Group | undefined;
    let error: unknown;
    const request = tx.objectStore(stores.groups).get(groupId);
    request.onsuccess = () => {
      const current = request.result as Group | undefined;
      if (!current) {
        error = new RepositoryStorageError('unknown', 'Group does not exist.');
        return;
      }
      const existingRetained = current.localRetainedBy ?? {};
      const updatedRetained = { ...existingRetained, [accountId]: this.clockNow() };
      result = { ...current, localRetainedBy: updatedRetained, updatedAt: this.clockNow() };
      tx.objectStore(stores.groups).put(result);
    };
    await this.transactionCompletion(tx);
    if (error) throw error;
    if (!result) throw new RepositoryStorageError('transaction_aborted', 'Failed to retain group locally for account.');
    return result;
  }
  async deleteGroup(id: string, actor: ActorContext): Promise<Group> {
    return this.softDelete<Group>(stores.groups, 'group', id, 'group.delete', actor, 'group_deleted');
  }

  async syncCloudGroupMetadata(groupId: string, patch: CloudGroupMetadataPatch): Promise<Group | undefined> {
    await this.initialize();
    const tx = this.createTransaction([stores.groups, stores.groupTombstones, stores.deletionJournal]);
    let result: Group | undefined;
    let changed = false;
    const [current, tombstone, journal] = await Promise.all([
      requestResult(tx.objectStore(stores.groups).get(groupId)) as Promise<Group | undefined>,
      requestResult(tx.objectStore(stores.groupTombstones).get([this.activeAccountKey, groupId])) as Promise<GroupTombstoneRecord | undefined>,
      requestResult(tx.objectStore(stores.deletionJournal).get([this.activeAccountKey, groupId])) as Promise<GroupDeletionJournalRecord | undefined>,
    ]);
    if (current && (!tombstone || tombstone.clearedAt !== undefined) && journal?.status !== 'in_progress') {
      const nextIsTerminal = current.isTerminal === true || patch.isTerminal === true;
      const nextDeletionStatus = current.isTerminal === true
        ? (patch.deletionStatus === 'cleanup_in_progress' || patch.deletionStatus === 'cleanup_complete'
            ? patch.deletionStatus
            : (current.deletionStatus ?? 'terminal'))
        : patch.deletionStatus;
      const applyGroupEdit = patch.revision === undefined
        ? current.syncStatus !== 'pending'
        : patch.revision > current.revision ||
          (patch.revision === current.revision &&
            (current.syncStatus !== 'pending' ||
              (patch.lastOperationId !== undefined && current.causalHeadOperationIds.includes(patch.lastOperationId))));
      const next: Group = {
        ...current,
        name: applyGroupEdit && patch.name !== undefined ? patch.name : current.name,
        ...(applyGroupEdit && patch.logoDataUrl !== undefined ? { logoDataUrl: patch.logoDataUrl } : {}),
        ...(applyGroupEdit && patch.lastOperationId ? { causalHeadOperationIds: [patch.lastOperationId] } : {}),
        ...('description' in patch ? { description: patch.description } : {}),
        currency: patch.currency !== undefined ? patch.currency : current.currency,
        updatedAt: Math.max(current.updatedAt, patch.updatedAt),
        revision: Math.max(current.revision, patch.revision ?? current.revision),
        ...(patch.inviteToken !== undefined ? { inviteToken: patch.inviteToken } : {}),
        ...(nextIsTerminal
          ? (current.inviteToken || patch.inviteToken ? { inviteTokenStatus: 'revoked' as const } : {})
          : (patch.inviteTokenStatus !== undefined ? { inviteTokenStatus: patch.inviteTokenStatus } : {})),
        ...(patch.accessCode !== undefined ? { accessCode: patch.accessCode } : {}),
        ...(nextIsTerminal
          ? (current.accessCode || patch.accessCode ? { accessCodeStatus: 'revoked' as const } : {})
          : (patch.accessCodeStatus !== undefined ? { accessCodeStatus: patch.accessCodeStatus } : {})),
        ...(patch.cloudDeletedMemberUIDs !== undefined ? { cloudDeletedMemberUIDs: patch.cloudDeletedMemberUIDs } : {}),
        ...(patch.departedMemberUIDs !== undefined ? { departedMemberUIDs: patch.departedMemberUIDs } : {}),
        ...(patch.departedMemberIds !== undefined ? { departedMemberIds: patch.departedMemberIds } : {}),
        ...(nextIsTerminal ? { isTerminal: true } : patch.isTerminal !== undefined ? { isTerminal: patch.isTerminal } : {}),
        ...(patch.terminalClosedAt !== undefined ? { terminalClosedAt: patch.terminalClosedAt } : {}),
        ...(patch.terminalClosedBy !== undefined ? { terminalClosedBy: patch.terminalClosedBy } : {}),
        ...(patch.terminalReason !== undefined ? { terminalReason: patch.terminalReason } : {}),
        ...(nextDeletionStatus !== undefined ? { deletionStatus: nextDeletionStatus } : {}),
        ...(patch.cleanupStatus !== undefined ? { cleanupStatus: patch.cleanupStatus } : {}),
        syncStatus: current.syncStatus === 'pending' ? 'pending' : 'synced',
      };
      if (patch.cleanupLease === null) delete next.cleanupLease;
      else if (patch.cleanupLease !== undefined) next.cleanupLease = patch.cleanupLease;
      if (patch.archivedAt !== undefined) next.archivedAt = patch.archivedAt;
      else delete next.archivedAt;
      if (patch.deletedAt !== undefined) {
        next.deletedAt = patch.deletedAt;
        if (patch.deletedBy !== undefined) next.deletedBy = patch.deletedBy;
        if (patch.deletedByName !== undefined) next.deletedByName = patch.deletedByName;
      } else {
        delete next.deletedAt;
        delete next.deletedBy;
        delete next.deletedByName;
      }
      if (stableStringify(current) !== stableStringify(next)) {
        tx.objectStore(stores.groups).put(next);
        changed = true;
      }
      result = next;
    }
    await this.transactionCompletion(tx);
    if (changed) this.notify({ groupId, source: 'remote', entityKind: 'group', entityId: groupId });
    return result;
  }

  async markGroupDeletedLocally(
    groupId: string,
    info: { deletedAt: number; deletedBy?: string; deletedByName?: string; unpublishedOnly?: boolean },
  ): Promise<Group> {
    await this.initialize();
    const tx = this.createTransaction(info.unpublishedOnly
      ? [stores.groups, stores.members, stores.expenses, stores.payers, stores.splits, stores.settlements, stores.conflicts, stores.deletionJournal, stores.groupTombstones]
      : [stores.groups, stores.conflicts, stores.deletionJournal, stores.groupTombstones]);
    let result: Group | undefined;
    let error: unknown;
    const request = tx.objectStore(stores.groups).get(groupId);
    const conflictsReq = tx.objectStore(stores.conflicts).index('by_group').getAll(groupId);
    const journalReq = tx.objectStore(stores.deletionJournal).get([this.activeAccountKey, groupId]);
    const tombReq = tx.objectStore(stores.groupTombstones).get([this.activeAccountKey, groupId]);
    let initReads = 0;
    const onInitRead = () => {
      if (++initReads < 4) return;
      const journal = journalReq.result as GroupDeletionJournalRecord | undefined;
      const tombstone = tombReq.result as GroupTombstoneRecord | undefined;
      if (journal?.status === 'in_progress' || (tombstone && tombstone.clearedAt === undefined)) {
        error = new RepositoryStorageError('conflict', 'Group deletion is in progress or finalized.');
        return;
      }
      const conflicts = (conflictsReq.result as RepositoryConflict[] | undefined) ?? [];
      if (conflicts.some(c => c.resolvedAt === undefined)) {
        error = new RepositoryStorageError('conflict', 'Resolve all unresolved sync conflicts before deleting this group.');
        return;
      }
      const current = request.result as Group | undefined;
      if (!current) {
        error = new RepositoryStorageError('unknown', 'Group does not exist.');
        return;
      }
      if (info.unpublishedOnly && (current.publicationState !== 'local_only' || current.publicationIntent ||
          current.provenance.kind !== 'local' ||
          (current.provenance.localIdentityId !== 'user_me' && current.provenance.localIdentityId !== info.deletedBy &&
            current.provenance.authenticatedUploaderUid !== info.deletedBy))) {
        error = new RepositoryStorageError('conflict', 'Only the creator can delete a group that has never been queued for publication.');
        return;
      }
      const markDeleted = () => {
        result = {
          ...current,
          deletedAt: info.deletedAt,
          ...(info.deletedBy !== undefined ? { deletedBy: info.deletedBy } : {}),
          ...(info.deletedByName !== undefined ? { deletedByName: info.deletedByName } : {}),
          ...(current.inviteToken ? { inviteTokenStatus: 'revoked' as const } : {}),
          ...(current.accessCode ? { accessCodeStatus: 'revoked' as const } : {}),
          updatedAt: Math.max(current.updatedAt, info.deletedAt),
        };
        tx.objectStore(stores.groups).put(result);
      };
      if (!info.unpublishedOnly) {
        markDeleted();
        return;
      }
      const prefix = IDBKeyRange.bound([groupId], [groupId, []]);
      void Promise.all([
        requestResult(tx.objectStore(stores.members).index('by_group').getAll(groupId)) as Promise<Member[]>,
        requestResult(tx.objectStore(stores.expenses).index('by_group').getAll(groupId)) as Promise<Expense[]>,
        requestResult(tx.objectStore(stores.payers).index('by_group_member').getAll(prefix)) as Promise<ExpensePayer[]>,
        requestResult(tx.objectStore(stores.splits).index('by_group_member').getAll(prefix)) as Promise<ExpenseSplit[]>,
        requestResult(tx.objectStore(stores.settlements).index('by_group').getAll(groupId)) as Promise<Settlement[]>,
      ]).then(([members, expenses, payers, splits, settlements]) => {
        const roster = members.map(member => ({
          memberId: member.id, displayName: member.displayName, uid: member.accountUid ?? null,
        }));
        const allocations = (rows: (ExpensePayer | ExpenseSplit)[]) => {
          const byExpense = new Map<string, { uid: string; displayName: string; amountPaise: number }[]>();
          for (const row of rows) {
            const list = byExpense.get(row.expenseId) ?? [];
            list.push({ uid: row.memberId, displayName: row.displayName, amountPaise: row.amountPaise });
            byExpense.set(row.expenseId, list);
          }
          return byExpense;
        };
        const payerRows = allocations(payers);
        const splitRows = allocations(splits);
        const summary = computeGroupBalanceSummary(groupId, roster.map(member => member.memberId), roster,
          expenses.map(expense => ({
            groupId, amountPaise: expense.amountPaise, isDeleted: expense.deletedAt !== undefined,
            payers: payerRows.get(expense.id) ?? [], splits: splitRows.get(expense.id) ?? [],
          })),
          settlements.filter(row => row.deletedAt === undefined).map(row => ({
            id: row.id, groupId, amountPaise: row.amountPaise, currency: row.currency, status: row.status,
            createdAt: row.createdAt, updatedAt: row.updatedAt,
            payerUID: row.payerMemberId, receiverUID: row.receiverMemberId,
            payerName: '', receiverName: '', date: row.date ?? '',
            createdBy: row.provenance.localIdentityId,
          })));
        if (!summary.isReconciled ||
            summary.memberBalances.some(member => member.netBalancePaise !== 0 &&
              members.find(m => m.id === member.uid)?.status !== 'pending')) {
          error = new RepositoryStorageError('conflict', 'Settle all group balances before deleting this group.');
          return;
        }
        markDeleted();
      }).catch(cause => {
        error = cause;
        try { tx.abort(); } catch { /* The transaction may already have aborted. */ }
      });
    };
    request.onsuccess = onInitRead;
    conflictsReq.onsuccess = onInitRead;
    journalReq.onsuccess = onInitRead;
    tombReq.onsuccess = onInitRead;
    await this.transactionCompletion(tx);
    if (error) throw error;
    if (!result) throw new RepositoryStorageError('transaction_aborted', 'Failed to mark group as deleted.');
    this.notify({ groupId, source: 'local', entityKind: 'group', entityId: groupId });
    return result;
  }

  async restoreGroupLocally(groupId: string, updatedAt?: number): Promise<Group> {
    await this.initialize();
    const now = updatedAt ?? this.clockNow();
    const tx = this.createTransaction([stores.groups, stores.deletionJournal, stores.groupTombstones, stores.groupSyncCheckpoints]);
    let result: Group | undefined;
    let error: unknown;
    const request = tx.objectStore(stores.groups).get(groupId);
    const journalReq = tx.objectStore(stores.deletionJournal).get([this.activeAccountKey, groupId]);
    const tombReq = tx.objectStore(stores.groupTombstones).get([this.activeAccountKey, groupId]);
    let restoreReads = 0;
    const onRestoreRead = () => {
      if (++restoreReads < 3) return;
      const journal = journalReq.result as GroupDeletionJournalRecord | undefined;
      const tombstone = tombReq.result as GroupTombstoneRecord | undefined;
      if (journal?.status === 'in_progress' || (tombstone && tombstone.clearedAt === undefined)) {
        error = new RepositoryStorageError('conflict', 'Group deletion is in progress or finalized.');
        return;
      }
      const current = request.result as Group | undefined;
      if (!current) {
        error = new RepositoryStorageError('unknown', 'Group does not exist.');
        return;
      }
      const isCloudTerminal = Boolean(
        current.isTerminal === true ||
        (current.deletionStatus !== undefined && current.deletionStatus !== 'active'),
      );
      if (isCloudTerminal) {
        error = new RepositoryStorageError('conflict', 'This group is permanently terminated and cannot be restored.');
        return;
      }
      const restored: Group = {
        ...current,
        updatedAt: Math.max(current.updatedAt, now),
        ...(current.inviteToken ? { inviteTokenStatus: 'active' as const } : {}),
        ...(current.accessCode ? { accessCodeStatus: 'active' as const } : {}),
      };
      delete restored.deletedAt;
      delete restored.deletedBy;
      delete restored.deletedByName;
      delete restored.archivedAt;
      delete restored.localRetainedAt;
      delete restored.localRetainedBy;
      result = restored;
      tx.objectStore(stores.groups).put(restored);
      tx.objectStore(stores.groupSyncCheckpoints).delete([this.activeAccountKey, groupId]);
    };
    request.onsuccess = onRestoreRead;
    journalReq.onsuccess = onRestoreRead;
    tombReq.onsuccess = onRestoreRead;
    await this.transactionCompletion(tx);
    if (error) throw error;
    if (!result) throw new RepositoryStorageError('transaction_aborted', 'Failed to restore group locally.');
    this.notify({ groupId, source: 'local', entityKind: 'group', entityId: groupId });
    return result;
  }

  async hardDeleteGroupPermanently(groupId: string, unpublishedOwnerUid?: string): Promise<void> {
    await this.initialize();
    const storeList: StoreName[] = [
      stores.groups, stores.members, stores.expenses, stores.payers, stores.splits,
      stores.settlements, stores.activity, stores.outbox, stores.conflicts, stores.links,
      stores.idempotency, stores.quarantine, stores.remoteOperationHistory, stores.groupTombstones,
      stores.groupSyncCheckpoints,
    ];
    const tx = this.createTransaction(storeList);
    const completion = this.transactionCompletion(tx);
    let groupSnapshot: Group | undefined;
    if (unpublishedOwnerUid !== undefined) {
      groupSnapshot = await requestResult(tx.objectStore(stores.groups).get(groupId)) as Group | undefined;
      const isLocalGuestOwnerTransition =
        groupSnapshot?.deletedBy === 'user_me' && groupSnapshot?.provenance.localIdentityId === 'user_me';
      if (!groupSnapshot?.deletedAt || groupSnapshot.publicationState !== 'local_only' || groupSnapshot.publicationIntent ||
          groupSnapshot.provenance.kind !== 'local' ||
          (!isLocalGuestOwnerTransition && groupSnapshot.deletedBy !== unpublishedOwnerUid)) {
        await completion;
        throw new RepositoryStorageError('conflict', 'Only deleted groups that were never queued for publication can be purged here.');
      }
    }

    await this.purgeGroupEntitiesInTransaction(tx, groupId);

    const tombstone: GroupTombstoneRecord = {
      accountKey: this.activeAccountKey,
      groupId,
      deletedAt: this.clockNow(),
      deletedBy: unpublishedOwnerUid ?? groupSnapshot?.deletedBy ?? 'user_me',
      deletionMode: 'keep_ledger',
      originRevision: groupSnapshot?.revision,
    };
    tx.objectStore(stores.groupTombstones).put(tombstone);

    await completion;
    resetExpenseSyncCursor(groupId);
    this.notify({ groupId, source: 'local', entityKind: 'group', entityId: groupId });
  }

  private async readResetEligibility(
    tx: IDBTransaction,
    ownerUid: string,
  ): Promise<{ eligibleGroupIds: string[]; blockingReason?: string }> {
    const accountKey = ownerUid === 'user_me' ? 'local:user_me' : 'account:' + ownerUid;
    const [groups, members, outbox, conflicts, journals, cloudDeleteQueue] = await Promise.all([
      requestResult(tx.objectStore(stores.groups).getAll()) as Promise<Group[]>,
      requestResult(tx.objectStore(stores.members).getAll()) as Promise<Member[]>,
      requestResult(tx.objectStore(stores.outbox).getAll()) as Promise<OutboxOperation[]>,
      requestResult(tx.objectStore(stores.conflicts).getAll()) as Promise<RepositoryConflict[]>,
      requestResult(tx.objectStore(stores.deletionJournal).getAll()) as Promise<GroupDeletionJournalRecord[]>,
      requestResult(tx.objectStore(stores.cloudDeleteQueue).getAll()) as Promise<CloudDeleteQueueRecord[]>,
    ]);
    let blockingReason = journals.some(row => row.accountKey === accountKey && row.status === 'in_progress') ||
      cloudDeleteQueue.some(row => row.accountUid === ownerUid && row.status !== 'cleaned')
      ? 'Finish the pending shared-group deletion before resetting local data.'
      : undefined;

    const membersByGroup = new Map<string, Member[]>();
    for (const member of members) {
      const list = membersByGroup.get(member.groupId) ?? [];
      list.push(member);
      membersByGroup.set(member.groupId, list);
    }
    const eligibleGroupIds: string[] = [];
    for (const group of groups) {
      const groupMembers = membersByGroup.get(group.id) ?? [];
      const localOwner = group.provenance?.localIdentityId === ownerUid ||
        group.provenance?.authenticatedUploaderUid === ownerUid ||
        group.provenance?.localIdentityId === 'user_me';
      const memberOwner = groupMembers.some(member => member.accountUid === ownerUid);
      const retained = Boolean(group.localRetainedBy?.[accountKey] || group.locallyArchivedBy?.[accountKey]);
      if (!localOwner && !memberOwner && !retained) continue;
      const unpublished = group.publicationState === 'local_only' && !group.publicationIntent &&
        group.lastSyncedRevision === undefined;
      const legacyLocalCache = group.publicationState === undefined && !group.publicationIntent &&
        group.lastSyncedRevision === undefined && group.provenance?.kind === 'migration' &&
        !outbox.some(op => op.groupId === group.id && op.status !== 'acknowledged') &&
        !conflicts.some(conflict => conflict.groupId === group.id && !conflict.resolvedAt);
      if (unpublished || legacyLocalCache) {
        if (!Object.keys(group.localRetainedBy ?? {}).some(key => key !== accountKey && key !== 'local:user_me')) {
          eligibleGroupIds.push(group.id);
        }
        continue;
      }
      if (group.publicationState === 'publication_pending' ||
          outbox.some(op => op.groupId === group.id && op.status !== 'acknowledged') ||
          conflicts.some(conflict => conflict.groupId === group.id && !conflict.resolvedAt)) {
        blockingReason ??= 'A shared group has unsynchronized operations or an unresolved conflict. Sync or resolve it before Reset to Zero.';
      }
    }
    return { eligibleGroupIds, ...(blockingReason ? { blockingReason } : {}) };
  }

  async inspectUnpublishedGroupsForReset(ownerUid: string): Promise<{
    eligibleGroupIds: string[];
    blockingReason?: string;
  }> {
    await this.initialize();
    const tx = this.createTransaction([
      stores.groups, stores.members, stores.outbox, stores.conflicts, stores.deletionJournal, stores.cloudDeleteQueue,
    ], 'readonly');
    try {
      const result = await this.readResetEligibility(tx, ownerUid);
      await this.transactionCompletion(tx);
      return result;
    } catch (error) {
      try { tx.abort(); } catch { /* transaction already ended */ }
      await this.transactionCompletion(tx).catch(() => undefined);
      throw classifyError(error);
    }
  }

  async purgeUnpublishedGroupsForReset(ownerUid: string, restoreId?: string): Promise<string[]> {
    await this.initialize();
    const tx = this.createTransaction([
      stores.groups, stores.members, stores.expenses, stores.payers, stores.splits,
      stores.settlements, stores.activity, stores.outbox, stores.conflicts, stores.links,
      stores.idempotency, stores.quarantine, stores.remoteOperationHistory, stores.deletionJournal,
      stores.groupSyncCheckpoints, stores.cloudDeleteQueue, ...(restoreId ? [stores.migration] : []),
    ]);
    const completion = this.transactionCompletion(tx);
    const accountKey = ownerUid === 'user_me' ? 'local:user_me' : 'account:' + ownerUid;
    const receiptKey = `legacy-backup-reset:${accountKey}`;
    let clearedIds: string[];
    try {
      if (restoreId) {
        const receipt = await requestResult(tx.objectStore(stores.migration).get(receiptKey));
        if (receipt?.restoreId === restoreId) {
          await completion;
          return Array.isArray(receipt.clearedGroupIds) ? receipt.clearedGroupIds : [];
        }
      }
      // Re-read the guard and perform the purge in one transaction so sharing cannot race the reset.
      const eligibility = await this.readResetEligibility(tx, ownerUid);
      if (eligibility.blockingReason) {
        throw new RepositoryStorageError('conflict', eligibility.blockingReason);
      }
      clearedIds = eligibility.eligibleGroupIds;
      for (const groupId of clearedIds) {
        const journal = tx.objectStore(stores.deletionJournal);
        for (const key of new Set([accountKey, 'local:user_me'])) {
          journal.delete([key, groupId]);
        }
        await this.purgeGroupEntitiesInTransaction(tx, groupId);
      }
      if (restoreId) {
        // A retry must know which personal mirrors to strip even after the group rows are gone.
        tx.objectStore(stores.migration).put({ key: receiptKey, restoreId, clearedGroupIds: clearedIds });
      }
      await completion;
    } catch (error) {
      try { tx.abort(); } catch { /* transaction already ended */ }
      await completion.catch(() => undefined);
      throw classifyError(error);
    }

    for (const groupId of clearedIds) {
      resetExpenseSyncCursor(groupId);
      this.notify({ groupId, source: 'local', entityKind: 'group', entityId: groupId });
    }
    return clearedIds;
  }

  private purgeGroupEntitiesInTransaction(tx: IDBTransaction, groupId: string): Promise<void> {
    const tasks: Array<Promise<void>> = [];

    const deleteByIndexRange = (storeName: StoreName, indexName: string, range: IDBValidKey | IDBKeyRange) => {
      tasks.push(
        new Promise<void>((resolve, reject) => {
          const req = tx.objectStore(storeName).index(indexName).openCursor(range);
          req.onsuccess = () => {
            const cursor = req.result;
            if (cursor) {
              cursor.delete();
              cursor.continue();
            } else {
              resolve();
            }
          };
          req.onerror = () => reject(classifyError(req.error ?? new Error(`Failed to purge ${storeName}`)));
        }),
      );
    };

    tasks.push(requestResult(tx.objectStore(stores.groups).delete(groupId)).then(() => undefined));
    if (tx.objectStoreNames.contains(stores.groupSyncCheckpoints)) {
      tasks.push(new Promise<void>((resolve, reject) => {
        const request = tx.objectStore(stores.groupSyncCheckpoints).index('by_group').openCursor(groupId);
        request.onsuccess = () => {
          const cursor = request.result;
          if (cursor) { cursor.delete(); cursor.continue(); } else resolve();
        };
        request.onerror = () => reject(classifyError(request.error));
      }));
    }

    for (const storeName of [
      stores.members, stores.expenses, stores.settlements,
      stores.activity, stores.outbox, stores.conflicts, stores.links,
    ]) {
      deleteByIndexRange(storeName, 'by_group', groupId);
    }

    const prefixRange = IDBKeyRange.bound([groupId], [groupId, []]);
    deleteByIndexRange(stores.payers, 'by_group_member', prefixRange);
    deleteByIndexRange(stores.splits, 'by_group_member', prefixRange);
    deleteByIndexRange(stores.remoteOperationHistory, 'by_group_entity', prefixRange);

    tasks.push(
      new Promise<void>((resolve, reject) => {
        const idemReq = tx.objectStore(stores.idempotency).openCursor();
        idemReq.onsuccess = () => {
          const cursor = idemReq.result;
          if (!cursor) {
            resolve();
            return;
          }
          const item = cursor.value as IdempotencyMapping;
          const snap = item.resultSnapshot as { entity?: { id?: string; groupId?: string }; expense?: { groupId?: string } } | undefined;
          if (
            item.entityId === groupId ||
            snap?.entity?.id === groupId ||
            snap?.entity?.groupId === groupId ||
            snap?.expense?.groupId === groupId
          ) {
            cursor.delete();
          }
          cursor.continue();
        };
        idemReq.onerror = () => reject(classifyError(idemReq.error ?? new Error('Failed to purge idempotency records')));
      }),
    );

    tasks.push(
      new Promise<void>((resolve, reject) => {
        const quarReq = tx.objectStore(stores.quarantine).openCursor();
        quarReq.onsuccess = () => {
          const cursor = quarReq.result;
          if (!cursor) {
            resolve();
            return;
          }
          const item = cursor.value as LegacyQuarantineRecord;
          if (item.originalGroupId === groupId || item.originalEntityId === groupId) {
            cursor.delete();
          }
          cursor.continue();
        };
        quarReq.onerror = () => reject(classifyError(quarReq.error ?? new Error('Failed to purge quarantine records')));
      }),
    );

    return Promise.all(tasks).then(() => undefined);
  }

  async isGroupTombstoned(groupId: string, accountKey = this.activeAccountKey): Promise<boolean> {
    const tombstone = await this.getGroupTombstone(groupId, accountKey);
    return Boolean(tombstone && tombstone.clearedAt === undefined);
  }

  async getGroupTombstone(groupId: string, accountKey = this.activeAccountKey): Promise<GroupTombstoneRecord | undefined> {
    await this.initialize();
    const tx = this.createTransaction([stores.groupTombstones], 'readonly');
    const record = await requestResult(tx.objectStore(stores.groupTombstones).get([accountKey, groupId])) as GroupTombstoneRecord | undefined;
    await this.transactionCompletion(tx);
    return record;
  }

  async getFinancialSyncCheckpoint(groupId: string, accountKey = this.activeAccountKey): Promise<number | undefined> {
    await this.initialize();
    const tx = this.createTransaction([stores.groupSyncCheckpoints], 'readonly');
    const row = await requestResult(tx.objectStore(stores.groupSyncCheckpoints).get([accountKey, groupId])) as GroupFinancialSyncCheckpoint | undefined;
    await this.transactionCompletion(tx);
    return row && Number.isSafeInteger(row.lastReconciledFinancialRevision) && row.lastReconciledFinancialRevision >= 0
      ? row.lastReconciledFinancialRevision : undefined;
  }

  async setFinancialSyncCheckpoint(groupId: string, revision: number, accountKey = this.activeAccountKey): Promise<void> {
    if (!Number.isSafeInteger(revision) || revision < 0) throw new RepositoryStorageError('conflict', 'Invalid financial synchronization checkpoint.');
    await this.initialize();
    const tx = this.createTransaction([stores.groupSyncCheckpoints]);
    tx.objectStore(stores.groupSyncCheckpoints).put({ accountKey, groupId, lastReconciledFinancialRevision: revision, updatedAt: this.clockNow() } satisfies GroupFinancialSyncCheckpoint);
    await this.transactionCompletion(tx);
  }

  async clearFinancialSyncCheckpoint(groupId: string, accountKey = this.activeAccountKey): Promise<void> {
    await this.initialize();
    const tx = this.createTransaction([stores.groupSyncCheckpoints]);
    tx.objectStore(stores.groupSyncCheckpoints).delete([accountKey, groupId]);
    await this.transactionCompletion(tx);
  }

  async listGroupTombstones(accountKey?: string): Promise<GroupTombstoneRecord[]> {
    await this.initialize();
    const tx = this.createTransaction([stores.groupTombstones], 'readonly');
    const store = tx.objectStore(stores.groupTombstones);
    const rows = accountKey
      ? await requestResult(store.index('by_account').getAll(accountKey)) as GroupTombstoneRecord[]
      : await requestResult(store.getAll()) as GroupTombstoneRecord[];
    await this.transactionCompletion(tx);
    return rows;
  }

  async clearTombstoneForExplicitRejoin(groupId: string, accountKey: string): Promise<void> {
    await this.initialize();
    const tx = this.createTransaction([stores.groupTombstones]);
    const store = tx.objectStore(stores.groupTombstones);
    const existing = await requestResult(store.get([accountKey, groupId])) as GroupTombstoneRecord | undefined;
    if (existing && existing.clearedAt === undefined && existing.deletionMode !== 'remove_ledger') {
      store.put({ ...existing, clearedAt: this.clockNow() });
    }
    await this.transactionCompletion(tx);
  }

  async listDeletionJournals(accountKey?: string): Promise<GroupDeletionJournalRecord[]> {
    await this.initialize();
    const tx = this.createTransaction([stores.deletionJournal], 'readonly');
    const store = tx.objectStore(stores.deletionJournal);
    const rows = accountKey
      ? await requestResult(store.index('by_account').getAll(accountKey)) as GroupDeletionJournalRecord[]
      : await requestResult(store.getAll()) as GroupDeletionJournalRecord[];
    await this.transactionCompletion(tx);
    return rows;
  }

  async getDeletionJournal(groupId: string, accountKey: string): Promise<GroupDeletionJournalRecord | undefined> {
    await this.initialize();
    const tx = this.createTransaction([stores.deletionJournal], 'readonly');
    const record = await requestResult(tx.objectStore(stores.deletionJournal).get([accountKey, groupId])) as GroupDeletionJournalRecord | undefined;
    await this.transactionCompletion(tx);
    return record;
  }

  async putDeletionJournal(record: GroupDeletionJournalRecord): Promise<void> {
    await this.initialize();
    const tx = this.createTransaction([stores.deletionJournal]);
    tx.objectStore(stores.deletionJournal).put(record);
    await this.transactionCompletion(tx);
  }

  async compactCompletedDeletionJournal(
    groupId: string,
    accountKey: string,
    completedAt = this.clockNow(),
  ): Promise<void> {
    await this.initialize();
    const tx = this.createTransaction([stores.deletionJournal]);
    const store = tx.objectStore(stores.deletionJournal);
    const existing = await requestResult(store.get([accountKey, groupId])) as GroupDeletionJournalRecord | undefined;
    if (existing) {
      store.put({
        ...existing,
        knownExpenseIds: [],
        knownSettlementIds: [],
        cloudCleanupCompletedAt: existing.cloudCleanupCompletedAt ?? completedAt,
        updatedAt: Math.max(existing.updatedAt, completedAt),
      });
    }
    await this.transactionCompletion(tx);
  }

  async listCloudDeleteQueue(accountUid?: string): Promise<CloudDeleteQueueRecord[]> {
    await this.initialize();
    const tx = this.createTransaction([stores.cloudDeleteQueue], 'readonly');
    const store = tx.objectStore(stores.cloudDeleteQueue);
    const rows = accountUid
      ? await requestResult(store.index('by_uid').getAll(accountUid)) as CloudDeleteQueueRecord[]
      : await requestResult(store.getAll()) as CloudDeleteQueueRecord[];
    await this.transactionCompletion(tx);
    return rows;
  }

  async putCloudDeleteQueueRecord(record: CloudDeleteQueueRecord): Promise<void> {
    await this.initialize();
    const tx = this.createTransaction([stores.cloudDeleteQueue]);
    tx.objectStore(stores.cloudDeleteQueue).put(record);
    await this.transactionCompletion(tx);
  }

  async removeCloudDeleteQueueRecord(accountUid: string, groupId: string): Promise<void> {
    await this.initialize();
    const tx = this.createTransaction([stores.cloudDeleteQueue]);
    tx.objectStore(stores.cloudDeleteQueue).delete([accountUid, groupId]);
    await this.transactionCompletion(tx);
  }

  private async computeEligibilityFromTransaction(
    tx: IDBTransaction,
    groupId: string,
    accountKey: string,
    actorUid?: string,
    options?: { verifiedCloudAbsence?: boolean; cloudRecoveryStatus?: 'not_found' },
  ): Promise<{
    eligibility: GroupDeletionEligibilityResult;
    group?: Group;
    knownExpenseIds: string[];
    knownSettlementIds: string[];
    unresolvedOperationIds: string[];
    unresolvedOperationOriginalStatuses: Record<string, OutboxOperation['status']>;
    unresolvedOperations: Array<{
      id: string;
      operationKind: OutboxOperation['operationKind'];
      status: OutboxOperation['status'];
      description?: string;
      amountPaise?: number;
    }>;
    journal?: GroupDeletionJournalRecord;
  }> {
    const prefix = IDBKeyRange.bound([groupId], [groupId, []]);
    const [group, members, expenses, payers, splits, settlements, conflicts, outboxOps, journal] = await Promise.all([
      requestResult(tx.objectStore(stores.groups).get(groupId)) as Promise<Group | undefined>,
      requestResult(tx.objectStore(stores.members).index('by_group').getAll(groupId)) as Promise<Member[]>,
      requestResult(tx.objectStore(stores.expenses).index('by_group').getAll(groupId)) as Promise<Expense[]>,
      requestResult(tx.objectStore(stores.payers).index('by_group_member').getAll(prefix)) as Promise<ExpensePayer[]>,
      requestResult(tx.objectStore(stores.splits).index('by_group_member').getAll(prefix)) as Promise<ExpenseSplit[]>,
      requestResult(tx.objectStore(stores.settlements).index('by_group').getAll(groupId)) as Promise<Settlement[]>,
      requestResult(tx.objectStore(stores.conflicts).index('by_group').getAll(groupId)) as Promise<RepositoryConflict[]>,
      requestResult(tx.objectStore(stores.outbox).index('by_group').getAll(groupId)) as Promise<OutboxOperation[]>,
      requestResult(tx.objectStore(stores.deletionJournal).get([accountKey, groupId])) as Promise<GroupDeletionJournalRecord | undefined>,
    ]);

    const knownExpenseIds = expenses.map(e => e.id);
    const knownSettlementIds = settlements.map(s => s.id);
    const unresolvedOperations = outboxOps
      .filter(op => op.status !== 'acknowledged')
      .map(summarizeUnresolvedOperation);
    const unresolvedOperationIds = unresolvedOperations.map(op => op.id);
    const unresolvedOperationOriginalStatuses = Object.fromEntries(
      unresolvedOperations.map(op => [op.id, op.status]),
    ) as Record<string, OutboxOperation['status']>;

    if (!group) {
      return {
        eligibility: {
          groupId,
          eligible: false,
          reasons: ['Group is no longer present locally.'],
          nonZeroMembers: [],
          suggestedSettlementCount: 0,
          unresolvedConflictCount: 0,
          pendingCloudOutboxCount: 0,
          rejectedCloudOutboxCount: 0,
          isReconciled: false,
          publicationState: undefined,
          activeDeletionJournalStage: journal?.status === 'in_progress' ? journal.stage : undefined,
        },
        knownExpenseIds,
        knownSettlementIds,
        unresolvedOperationIds,
        unresolvedOperationOriginalStatuses,
        unresolvedOperations,
        journal,
      };
    }

    const roster = members.map(member => ({
      memberId: member.id,
      displayName: member.displayName,
      uid: member.accountUid ?? null,
    }));
    const memberStatusMap = new Map(members.map(m => [m.id, m.status]));

    const allocations = (rows: (ExpensePayer | ExpenseSplit)[]) => {
      const byExpense = new Map<string, { uid: string; displayName: string; amountPaise: number }[]>();
      for (const row of rows) {
        const list = byExpense.get(row.expenseId) ?? [];
        list.push({ uid: row.memberId, displayName: row.displayName, amountPaise: row.amountPaise });
        byExpense.set(row.expenseId, list);
      }
      return byExpense;
    };
    const payerRows = allocations(payers);
    const splitRows = allocations(splits);

    const summary = computeGroupBalanceSummary(
      groupId,
      roster.map(member => member.memberId),
      roster,
      expenses.map(expense => ({
        groupId,
        amountPaise: expense.amountPaise,
        isDeleted: expense.deletedAt !== undefined,
        payers: payerRows.get(expense.id) ?? [],
        splits: splitRows.get(expense.id) ?? [],
      })),
      settlements.filter(row => row.deletedAt === undefined).map(row => ({
        id: row.id,
        groupId,
        amountPaise: row.amountPaise,
        currency: row.currency,
        status: row.status,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        payerUID: row.payerMemberId,
        receiverUID: row.receiverMemberId,
        payerName: '',
        receiverName: '',
        date: row.date ?? '',
        createdBy: row.provenance.localIdentityId,
      })),
    );

    const nonZeroMembers = summary.memberBalances
      .filter(mb => mb.netBalancePaise !== 0)
      .map(mb => ({
        memberId: mb.uid,
        displayName: mb.displayName,
        status: memberStatusMap.get(mb.uid) ?? 'active',
        netBalancePaise: mb.netBalancePaise,
      }));

    const effectiveUid = actorUid
      ?? (accountKey.startsWith('account:') ? accountKey.slice('account:'.length)
        : accountKey.startsWith('local:') ? 'user_me'
        : accountKey);
    const effectiveUidFor = (m: Member) =>
      group.publicationIntent?.creatorMemberId === m.id ? group.publicationIntent.ownerUid : (m.accountUid ?? null);

    const activeAuthenticatedMembers = members.filter(
      m => !m.deletedAt && m.status === 'active' && Boolean(effectiveUidFor(m)) && effectiveUidFor(m) !== 'user_me',
    );
    const selfActiveMember = members.find(
      m => !m.deletedAt && m.status === 'active' && effectiveUidFor(m) === effectiveUid,
    );
    const selfAnyMember = selfActiveMember ?? members.find(m => effectiveUidFor(m) === effectiveUid);
    const hasUnconfirmedLeave = Boolean(
      selfAnyMember &&
      selfAnyMember.status === 'left' &&
      (group.publicationState === 'published' || group.publicationState === 'publication_pending' || Boolean(group.publicationIntent)) &&
      (selfAnyMember.syncStatus !== 'synced' ||
        outboxOps.some(
          op => op.operationKind === 'group.leave' && op.entityId === selfAnyMember.id && (op.status === 'pending' || op.status === 'leased' || op.status === 'rejected'),
        )),
    );
    const isOfflineDepartedMember = Boolean(
      selfAnyMember &&
      !hasUnconfirmedLeave &&
      (selfAnyMember.status === 'removed' || selfAnyMember.status === 'left' || selfAnyMember.deletedAt !== undefined),
    );
    const isPublishedOrPublishing = group.publicationState === 'published' ||
      group.publicationState === 'publication_pending' || Boolean(group.publicationIntent);
    const isMissingCloudRecovery = Boolean(
      options?.verifiedCloudAbsence && isPublishedOrPublishing,
    );
    const otherActiveAuthenticatedCount = selfActiveMember
      ? activeAuthenticatedMembers.filter(m => m.id !== selfActiveMember.id).length
      : activeAuthenticatedMembers.filter(m => m.id !== selfAnyMember?.id).length;
    const isLastActiveAuthenticatedMember = !isOfflineDepartedMember && !hasUnconfirmedLeave && otherActiveAuthenticatedCount === 0;
    const actionType: 'leave' | 'terminal_close' | 'local_remove' = isOfflineDepartedMember || isMissingCloudRecovery
      ? 'local_remove'
      : hasUnconfirmedLeave || otherActiveAuthenticatedCount > 0
        ? 'leave'
        : 'terminal_close';
    const localRemovalReason = isOfflineDepartedMember
      ? 'departed_member' as const
      : isMissingCloudRecovery
        ? 'missing_cloud' as const
        : undefined;
    const willCloseGroupPermanently = actionType === 'terminal_close';
    const selfNetBalancePaise = selfAnyMember
      ? (summary.memberBalances.find(mb => mb.uid === selfAnyMember.id)?.netBalancePaise ?? 0)
      : undefined;
    const unclaimedNonZeroMembers = nonZeroMembers.filter(m => m.status === 'pending');

    const unresolvedConflictCount = conflicts.filter(c => c.resolvedAt === undefined).length;
    const cloudOutboxOps = isPublishedOrPublishing
      ? outboxOps.filter(op => op.entityKind !== 'personal_finance_link' && op.operationKind !== 'group.delete')
      : [];
    const pendingCloudOutboxCount = cloudOutboxOps.filter(op => op.status === 'pending' || op.status === 'leased').length;
    const rejectedCloudOutboxCount = cloudOutboxOps.filter(op => op.status === 'rejected' &&
      op.rejectionCode !== 'membership-balance-changed').length;

    const reasons: string[] = [];
    if (actionType === 'leave') {
      if (selfAnyMember) {
        if ((selfNetBalancePaise ?? 0) !== 0) {
          reasons.push('Your group balance is not settled (non-zero balance remaining). Settle your obligations before leaving or deleting this group.');
        }
      } else if (nonZeroMembers.some(m => m.status !== 'pending')) {
        reasons.push(`${nonZeroMembers.length} member${nonZeroMembers.length === 1 ? ' has' : 's have'} a non-zero balance remaining.`);
      }
      if (hasUnconfirmedLeave && pendingCloudOutboxCount === 0 && rejectedCloudOutboxCount === 0) {
        reasons.push('Your cloud departure sync has not been confirmed yet. Complete synchronization before deleting locally.');
      }
    }
    const recoveryWarnings: string[] = [];
    if (!summary.isReconciled && actionType !== 'local_remove') {
      reasons.push('Group ledger reconciliation check failed; resolve discrepancies before deleting.');
    } else if (!summary.isReconciled) {
      recoveryWarnings.push('Local recovery is proceeding with an incomplete local financial history; unresolved records remain preserved in the deletion journal.');
    }
    if (actionType !== 'local_remove') {
      if (unresolvedConflictCount > 0) {
        reasons.push(`${unresolvedConflictCount} unresolved sync conflict${unresolvedConflictCount === 1 ? '' : 's'} must be reviewed first.`);
      }
      if (pendingCloudOutboxCount > 0) {
        reasons.push(`${pendingCloudOutboxCount} pending cloud sync operation${pendingCloudOutboxCount === 1 ? ' is' : 's are'} still waiting to upload.`);
      }
      if (rejectedCloudOutboxCount > 0) {
        reasons.push(`${rejectedCloudOutboxCount} failed cloud sync operation${rejectedCloudOutboxCount === 1 ? '' : 's'} must be resolved or retried before deleting.`);
      }
    }

    return {
      eligibility: {
        groupId,
        eligible: reasons.length === 0,
        reasons,
        nonZeroMembers,
        selfMemberId: selfAnyMember?.id,
        selfNetBalancePaise,
        hasActiveOrUnconfirmedMembership: Boolean(selfActiveMember || hasUnconfirmedLeave),
        actionType,
        ...(localRemovalReason ? { localRemovalReason } : {}),
        ...(options?.cloudRecoveryStatus ? { cloudRecoveryStatus: options.cloudRecoveryStatus } : {}),
        ...(recoveryWarnings.length ? { recoveryWarnings } : {}),
        willCloseGroupPermanently,
        activeAuthenticatedCount: activeAuthenticatedMembers.length,
        discardedBalancesCount: willCloseGroupPermanently ? nonZeroMembers.length : 0,
        isLastActiveAuthenticatedMember,
        otherActiveAuthenticatedCount,
        unclaimedNonZeroMembers,
        suggestedSettlementCount: summary.suggestedSettlements.length,
        unresolvedConflictCount,
        ...(unresolvedOperations.length ? { unresolvedOperations } : {}),
        pendingCloudOutboxCount,
        rejectedCloudOutboxCount,
        isReconciled: summary.isReconciled,
        publicationState: group.publicationState,
        activeDeletionJournalStage: journal?.status === 'in_progress' ? journal.stage : undefined,
        deletionStatus: group.deletionStatus,
      },
      group,
      knownExpenseIds,
      knownSettlementIds,
      unresolvedOperationIds,
      unresolvedOperationOriginalStatuses,
      unresolvedOperations,
      journal,
    };
  }

  async evaluateGroupDeletionEligibility(
    groupId: string,
    accountKey = this.activeAccountKey,
    actorUid?: string,
    options?: { verifiedCloudAbsence?: boolean; cloudRecoveryStatus?: 'not_found' },
  ): Promise<GroupDeletionEligibilityResult> {
    await this.initialize();
    const tx = this.createTransaction(
      [stores.groups, stores.members, stores.expenses, stores.payers, stores.splits, stores.settlements, stores.conflicts, stores.outbox, stores.deletionJournal],
      'readonly',
    );
    const snapshot = await this.computeEligibilityFromTransaction(tx, groupId, accountKey, actorUid, options);
    await this.transactionCompletion(tx);
    return snapshot.eligibility;
  }

  async verifyEligibilityAndRecordDeletionIntent(params: {
    groupId: string;
    accountKey: string;
    mode: GroupDeletionMode;
    actorUid: string;
    startedAt: number;
    requireCloudClosure?: boolean;
    expectedFingerprint?: string;
    computeFingerprint?: (input: {
      groupId: string;
      knownExpenseIds: string[];
      knownSettlementIds: string[];
    }) => string;
    cloudRecoveryStatus?: 'not_found';
    unresolvedOperationDiscardConsent?: boolean;
    unresolvedOperationDiscardReason?: string;
  }): Promise<{
    eligibility: GroupDeletionEligibilityResult;
    group: Group;
    knownExpenseIds: string[];
    knownSettlementIds: string[];
    unresolvedOperationIds: string[];
    unresolvedOperationOriginalStatuses: Record<string, OutboxOperation['status']>;
    journal: GroupDeletionJournalRecord;
  }> {
    await this.initialize();
    const tx = this.createTransaction([
      stores.groups, stores.members, stores.expenses, stores.payers, stores.splits,
      stores.settlements, stores.conflicts, stores.outbox, stores.deletionJournal, stores.groupTombstones,
    ]);
    const completion = this.transactionCompletion(tx);
    try {
      const [snapshot, tombstone] = await Promise.all([
        this.computeEligibilityFromTransaction(tx, params.groupId, params.accountKey, params.actorUid,
          params.cloudRecoveryStatus === 'not_found'
            ? { verifiedCloudAbsence: true, cloudRecoveryStatus: 'not_found' }
            : undefined),
        requestResult(tx.objectStore(stores.groupTombstones).get([params.accountKey, params.groupId])) as Promise<GroupTombstoneRecord | undefined>,
      ]);
      if (snapshot.journal?.status === 'in_progress') {
        throw new RepositoryStorageError('conflict', 'A deletion is already in progress for this group.');
      }
      if (snapshot.journal?.status === 'completed' || (tombstone && tombstone.clearedAt === undefined)) {
        throw new RepositoryStorageError('conflict', 'This group has already been deleted on this account.');
      }
      if (!snapshot.group) {
        throw new RepositoryStorageError('unknown', 'This group is no longer present locally.');
      }
      if (!snapshot.eligibility.eligible) {
        throw new RepositoryStorageError('conflict', snapshot.eligibility.reasons[0] || 'This group is not eligible for deletion.');
      }
      if (params.requireCloudClosure && snapshot.eligibility.actionType !== 'terminal_close') {
        throw new RepositoryStorageError('conflict', 'Shared terminal closure requires the last active member.');
      }
      const exceptionalLocalRemoval = snapshot.eligibility.actionType === 'local_remove';
      if (snapshot.unresolvedOperationIds.length && exceptionalLocalRemoval && params.unresolvedOperationDiscardConsent !== true) {
        throw new RepositoryStorageError(
          'conflict',
          'Explicit discard confirmation is required for unresolved local operations before local removal.',
        );
      }
      if (params.mode === 'remove_ledger' && params.expectedFingerprint && params.computeFingerprint) {
        const currentFingerprint = params.computeFingerprint({
          groupId: params.groupId,
          knownExpenseIds: snapshot.knownExpenseIds,
          knownSettlementIds: snapshot.knownSettlementIds,
        });
        if (currentFingerprint !== params.expectedFingerprint) {
          throw new RepositoryStorageError(
            'conflict',
            'Balances or transactions changed since the preview was generated. Please review the updated preview and confirm again.',
          );
        }
      }
      const journal: GroupDeletionJournalRecord = {
        accountKey: params.accountKey,
        groupId: params.groupId,
        groupName: snapshot.group.name || 'Group',
        mode: params.mode,
        stage: 'INTENT_RECORDED',
        status: 'in_progress',
        actorUid: params.actorUid,
        startedAt: params.startedAt,
        updatedAt: params.startedAt,
        publicationState: snapshot.group.publicationState,
        knownExpenseIds: snapshot.knownExpenseIds,
        knownSettlementIds: snapshot.knownSettlementIds,
        snapshotFingerprint: params.expectedFingerprint,
        actionType: snapshot.eligibility.actionType,
        ...(params.requireCloudClosure ? { cloudClosureRequired: true } : {}),
        ...(params.cloudRecoveryStatus === 'not_found'
          ? { cloudRecoveryStatus: 'not_found' as const, cloudRecoveryCheckedAt: params.startedAt }
          : {}),
        ...(snapshot.unresolvedOperationIds.length
          ? {
              unresolvedOperationIds: snapshot.unresolvedOperationIds,
              unresolvedOperationOriginalStatuses: snapshot.unresolvedOperationOriginalStatuses,
              unresolvedOperationDisposition: 'discarded_non_publishable' as const,
              unresolvedOperationDiscardConsent: true,
              unresolvedOperationDiscardReason: params.unresolvedOperationDiscardReason ?? 'Explicit user discard during exceptional local removal.',
            }
          : {}),
      };
      tx.objectStore(stores.deletionJournal).put(journal);
      await completion;
      return {
        eligibility: snapshot.eligibility,
        group: snapshot.group,
        knownExpenseIds: snapshot.knownExpenseIds,
        knownSettlementIds: snapshot.knownSettlementIds,
        unresolvedOperationIds: snapshot.unresolvedOperationIds,
        unresolvedOperationOriginalStatuses: snapshot.unresolvedOperationOriginalStatuses,
        journal,
      };
    } catch (error) {
      try { tx.abort(); } catch { /* already ended */ }
      await completion.catch(() => {});
      throw error;
    }
  }

  async purgeGroupStoresAndRecordTombstone(params: {
    groupId: string;
    accountKey: string;
    deletedBy: string;
    mode: GroupDeletionMode;
    deletedAt: number;
    enqueueCloudNotification?: boolean;
    notify?: boolean;
    financialRevision?: number;
    accountUid?: string;
    opId?: string;
    cloudAction?: 'leave' | 'terminal_close';
    memberId?: string;
    unresolvedOperationIds?: string[];
    unresolvedOperationOriginalStatuses?: Record<string, OutboxOperation['status']>;
    unresolvedOperationDisposition?: 'discarded_non_publishable';
    unresolvedOperationDiscardConsent?: boolean;
    unresolvedOperationDiscardReason?: string;
  }): Promise<void> {
    await this.initialize();
    const storeList: StoreName[] = [
      stores.groups, stores.members, stores.expenses, stores.payers, stores.splits,
      stores.settlements, stores.activity, stores.outbox, stores.conflicts, stores.links,
      stores.idempotency, stores.quarantine, stores.remoteOperationHistory,
      stores.groupTombstones, stores.cloudDeleteQueue, stores.groupSyncCheckpoints,
    ];
    const tx = this.createTransaction(storeList);
    const completion = this.transactionCompletion(tx);

    const [existingGroup, groupTombstones] = await Promise.all([
      requestResult(tx.objectStore(stores.groups).get(params.groupId)) as Promise<Group | undefined>,
      requestResult(tx.objectStore(stores.groupTombstones).index('by_group').getAll(params.groupId)) as Promise<GroupTombstoneRecord[]>,
    ]);

    const otherActiveTombstoneMap = new Map(
      groupTombstones.map((row) => [row.accountKey, row.clearedAt === undefined]),
    );
    const otherRetainedAccounts = Object.keys(existingGroup?.localRetainedBy ?? {}).filter(
      (key) => key !== params.accountKey && !otherActiveTombstoneMap.get(key),
    );

    if (existingGroup && otherRetainedAccounts.length > 0) {
      // Multi-account device isolation: another account still holds this group locally.
      // Detach only this account's retention/archive flags and write only this account's tombstone.
      const nextRetainedBy = { ...(existingGroup.localRetainedBy ?? {}) };
      delete nextRetainedBy[params.accountKey];
      const nextArchivedBy = existingGroup.locallyArchivedBy ? { ...existingGroup.locallyArchivedBy } : undefined;
      if (nextArchivedBy) delete nextArchivedBy[params.accountKey];
      tx.objectStore(stores.groups).put({
        ...existingGroup,
        localRetainedBy: nextRetainedBy,
        ...(nextArchivedBy ? { locallyArchivedBy: nextArchivedBy } : {}),
      });
      tx.objectStore(stores.groupSyncCheckpoints).delete([params.accountKey, params.groupId]);
    } else {
      await this.purgeGroupEntitiesInTransaction(tx, params.groupId);
    }

    const tombstone: GroupTombstoneRecord = {
      accountKey: params.accountKey,
      groupId: params.groupId,
      deletedAt: params.deletedAt,
      deletedBy: params.deletedBy,
      deletionMode: params.mode,
      originRevision: params.financialRevision ?? existingGroup?.revision,
      ...(params.unresolvedOperationIds?.length && params.unresolvedOperationDiscardConsent === true
        ? {
            unresolvedOperationIds: params.unresolvedOperationIds,
            unresolvedOperationOriginalStatuses: params.unresolvedOperationOriginalStatuses,
            unresolvedOperationDisposition: 'discarded_non_publishable' as const,
            unresolvedOperationDiscardConsent: true,
            unresolvedOperationDiscardReason: params.unresolvedOperationDiscardReason,
          }
        : {}),
    };
    tx.objectStore(stores.groupTombstones).put(tombstone);

    if (params.enqueueCloudNotification && params.accountUid && params.accountUid !== 'user_me') {
      const existingQueue = await requestResult(tx.objectStore(stores.cloudDeleteQueue).get([params.accountUid, params.groupId])) as CloudDeleteQueueRecord | undefined;
      if (!existingQueue || existingQueue.status === 'failed') {
        const now = this.clockNow();
        const queueRecord: CloudDeleteQueueRecord = {
          accountUid: params.accountUid,
          groupId: params.groupId,
          opId: params.opId ?? newId(),
          ...(params.cloudAction ? { action: params.cloudAction } : {}),
          ...(params.memberId ? { memberId: params.memberId } : {}),
          financialRevision: params.financialRevision ?? existingGroup?.revision ?? 0,
          status: 'pending',
          attemptCount: 0,
          createdAt: existingQueue?.createdAt ?? now,
          updatedAt: now,
        };
        tx.objectStore(stores.cloudDeleteQueue).put(queueRecord);
      }
    }

    await completion;
    if (!existingGroup || otherRetainedAccounts.length === 0) {
      resetExpenseSyncCursor(params.groupId);
    }
    if (params.notify !== false) this.notify({ groupId: params.groupId, source: 'local', entityKind: 'group', entityId: params.groupId });
  }

  async enqueueCloudDeletionNotification(params: {
    groupId: string;
    accountUid: string;
    financialRevision: number;
    opId?: string;
    action?: 'leave' | 'terminal_close';
    memberId?: string;
  }): Promise<void> {
    if (!params.accountUid || params.accountUid === 'user_me') return;
    await this.initialize();
    const tx = this.createTransaction([stores.cloudDeleteQueue]);
    const store = tx.objectStore(stores.cloudDeleteQueue);
    const existingQueue = await requestResult(store.get([params.accountUid, params.groupId])) as CloudDeleteQueueRecord | undefined;
    if (!existingQueue || existingQueue.status === 'failed') {
      const now = this.clockNow();
      store.put({
        accountUid: params.accountUid,
        groupId: params.groupId,
        opId: params.opId ?? newId(),
        ...(params.action ? { action: params.action } : {}),
        ...(params.memberId ? { memberId: params.memberId } : {}),
        financialRevision: params.financialRevision,
        status: 'pending',
        attemptCount: 0,
        createdAt: existingQueue?.createdAt ?? now,
        updatedAt: now,
      } satisfies CloudDeleteQueueRecord);
    }
    await this.transactionCompletion(tx);
  }

  async createMember(input: Omit<Member, 'revision' | 'localRevision' | 'lastSyncedRevision' | 'payloadHash' | 'lastSyncedHash' | 'causalHeadOperationIds' | 'syncStatus' | 'provenance'>, actor: ActorContext): Promise<Member> {
    await this.requireGroup(input.groupId);
    const normalizedEmail = input.email !== undefined ? (input.email?.trim().toLowerCase() || null) : undefined;
    const normalizedUpi = input.upiId !== undefined ? (input.upiId?.trim() || null) : undefined;
    const cleanInput = {
      ...input,
      membershipGeneration: input.membershipGeneration ?? 1,
      ...(normalizedEmail !== undefined ? { email: normalizedEmail } : {}),
      ...(normalizedUpi !== undefined ? { upiId: normalizedUpi } : {}),
    };
    const dependencyOperationIds = await this.getDependencyHeads(input.groupId, []);
    return this.commitEntity({ kind: 'member', operation: 'member.create', store: stores.members, input: cleanInput as WriteInput, actor, activityType: 'member_added', dependencyOperationIds }) as Promise<Member>;
  }
  async updateMember(groupId: string, id: string, patch: Partial<Pick<Member, 'displayName' | 'role' | 'status' | 'accountUid' | 'email' | 'phone' | 'upiId' | 'photoURL' | 'leftAt' | 'removedAt' | 'cloudDeletionConsentAt' | 'reinvitedAt' | 'reinvitedBy'>>, actor: ActorContext): Promise<Member> {
    const cleanPatch = { ...patch };
    if ('email' in cleanPatch) {
      cleanPatch.email = cleanPatch.email?.trim().toLowerCase() || null;
    }
    if ('upiId' in cleanPatch) {
      cleanPatch.upiId = cleanPatch.upiId?.trim() || null;
    }
    return this.updateEntity<Member>(stores.members, 'member', id, 'member.update', cleanPatch, actor, 'member_updated', { groupId });
  }
  async removeMember(groupId: string, id: string, actor: ActorContext): Promise<Member> {
    const current = await this.getById<Member>(stores.members, [groupId, id]);
    if (!current || (current.deletedAt !== undefined && (current.status === 'removed' || current.status === 'left'))) {
      throw new RepositoryStorageError('unknown', 'member does not exist or is already removed.');
    }
    const now = actor.createdAt ?? Date.now();
    const membershipGeneration = current.membershipGeneration ?? 1;
    const input = {
      ...current,
      deletedAt: now,
      removedAt: now,
      updatedAt: now,
      status: 'removed' as const,
      membershipGeneration,
      protectionId: current.protectionId ?? `${id}:g${membershipGeneration}`,
    } as unknown as WriteInput;
    return this.commitEntity({
      kind: 'member', operation: 'member.delete', store: stores.members, input, actor, activityType: 'member_removed',
      expected: current, requestPayload: { id },
    }) as Promise<Member>;
  }

  async leaveGroup(groupId: string, id: string, actor: ActorContext): Promise<Member> {
    const current = await this.getById<Member>(stores.members, [groupId, id]);
    if (!current || current.deletedAt !== undefined || current.status !== 'active') {
      throw new RepositoryStorageError('conflict', 'Only an active group member can leave the group.');
    }
    const now = actor.createdAt ?? Date.now();
    const input = { ...current, status: 'left' as const, leftAt: now, updatedAt: now } as unknown as WriteInput;
    return this.commitEntity({
      kind: 'member',
      operation: 'group.leave',
      store: stores.members,
      input,
      actor,
      activityType: 'member_left',
      expected: current,
      requestPayload: { id },
    }) as Promise<Member>;
  }

  async reinviteMember(
    groupId: string,
    id: string,
    params: { email?: string | null; displayName?: string; invitedBy?: string },
    actor: ActorContext,
  ): Promise<Member> {
    await this.initialize();
    const rawEmail = typeof params.email === 'string' ? params.email.trim().toLowerCase() : '';
    if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      throw new RepositoryStorageError('conflict', 'Enter a valid Gmail/email address or leave email blank to re-invite via link or code.');
    }
    const [group, current] = await Promise.all([
      this.getById<Group>(stores.groups, groupId),
      this.getById<Member>(stores.members, [groupId, id]),
    ]);
    if (!group || group.deletedAt !== undefined || isGroupFrozenOrTerminal(group)) {
      throw new RepositoryStorageError('conflict', 'Cannot re-invite members in a deleted or permanently closed group.');
    }
    if (!current || (current.status !== 'removed' && current.status !== 'left' && current.deletedAt === undefined)) {
      throw new RepositoryStorageError('conflict', 'Only a previously removed or departed member can be re-invited.');
    }
    const memTx = this.createTransaction([stores.members], 'readonly');
    const allMembers = await requestResult(memTx.objectStore(stores.members).index('by_group').getAll(groupId)) as Member[];
    await this.transactionCompletion(memTx);
    const actorIdentity = actor.authenticatedUploaderUid ?? actor.localIdentityId;
    const activeActor = allMembers.find(
      m => m.status === 'active' && m.deletedAt === undefined &&
        (m.id === actor.actorMemberId || (actorIdentity ? m.accountUid === actorIdentity : false)),
    );
    if (!activeActor) {
      throw new RepositoryStorageError('conflict', 'Only an active group member can re-invite a departed member.');
    }
    if (current.id === activeActor.id || (actor.authenticatedUploaderUid && current.accountUid === actor.authenticatedUploaderUid)) {
      throw new RepositoryStorageError('conflict', 'You cannot re-invite your own active membership slot.');
    }
    const resolvedEmail = params.email === null ? null : (rawEmail || current.email || null);
    if (resolvedEmail) {
      const emailConflict = allMembers.some(
        m => m.id !== id && m.status === 'active' && m.deletedAt === undefined &&
          m.email?.trim().toLowerCase() === resolvedEmail,
      );
      if (emailConflict) {
        throw new RepositoryStorageError('conflict', 'Another active member already uses this email address.');
      }
    }
    if (current.accountUid) {
      const uidConflict = allMembers.some(
        m => m.id !== id && m.status === 'active' && m.deletedAt === undefined && m.accountUid === current.accountUid,
      );
      if (uidConflict) {
        throw new RepositoryStorageError('conflict', 'This member identity is already active on another slot in the group.');
      }
    }
    const now = actor.createdAt ?? Date.now();
    const nextInput = {
      ...current,
      displayName: params.displayName?.trim() || current.displayName,
      role: 'member' as const,
      status: 'pending' as const,
      accountUid: null,
      email: resolvedEmail,
      reinvitedAt: now,
      reinvitedBy: params.invitedBy ?? actor.authenticatedUploaderUid ?? actor.localIdentityId,
      membershipGeneration: (current.membershipGeneration ?? 1) + 1,
      protectionId: undefined,
      updatedAt: now,
    } as Record<string, unknown>;
    delete nextInput.deletedAt;
    // Keep the prior departure boundary and protection id as historical provenance.
    // A re-invitation creates a new generation and cannot rewrite the prior record.
    return this.commitEntity({
      kind: 'member',
      operation: 'member.reinvite',
      store: stores.members,
      input: nextInput as WriteInput,
      actor,
      activityType: 'member_reinvited',
      expected: current,
      requestPayload: {
        id,
        ...(resolvedEmail ? { email: resolvedEmail } : {}),
        displayName: nextInput.displayName,
      },
    }) as Promise<Member>;
  }

  async applyIdentityCorrectionLocally(
    groupId: string,
    patches: Array<{ memberId: string; status: Member['status']; accountUid: string | null; email: string | null; photoURL?: string | null }>,
    actor: ActorContext,
  ): Promise<Member[]> {
    await this.initialize();
    const now = actor.createdAt ?? this.clockNow();
    const preReadTx = this.createTransaction([stores.members], 'readonly');
    const preMembers = await requestResult(preReadTx.objectStore(stores.members).index('by_group').getAll(groupId)) as Member[];
    await this.transactionCompletion(preReadTx);

    const patchById = new Map(patches.map(p => [p.memberId, p]));
    const preExpectedRevisions = new Map(preMembers.map(m => [m.id, m.revision]));
    const preHashedById = new Map<string, Member>();
    for (const m of preMembers) {
      const p = patchById.get(m.id);
      if (!p) continue;
      const nextMember: Member = {
        ...m,
        status: p.status,
        accountUid: p.accountUid,
        email: p.email?.trim().toLowerCase() || null,
        ...(p.photoURL !== undefined ? { photoURL: p.photoURL } : {}),
        updatedAt: now,
        revision: m.revision + 1,
        localRevision: m.localRevision + 1,
        syncStatus: 'synced' as const,
      };
      nextMember.payloadHash = await hashMemberSnapshot(nextMember);
      preHashedById.set(m.id, nextMember);
    }

    const tx = this.createTransaction([stores.groups, stores.members, stores.conflicts, stores.outbox, stores.activity]);
    const completion = this.transactionCompletion(tx);
    try {
      const [group, members, conflicts, outbox] = await Promise.all([
        requestResult(tx.objectStore(stores.groups).get(groupId)) as Promise<Group | undefined>,
        requestResult(tx.objectStore(stores.members).index('by_group').getAll(groupId)) as Promise<Member[]>,
        requestResult(tx.objectStore(stores.conflicts).index('by_group').getAll(groupId)) as Promise<RepositoryConflict[]>,
        requestResult(tx.objectStore(stores.outbox).index('by_group').getAll(groupId)) as Promise<OutboxOperation[]>,
      ]);
      if (!group || isGroupFrozenOrTerminal(group)) {
        throw new RepositoryStorageError('conflict', 'Cannot correct identity linking on a frozen or terminated group.');
      }
      if (conflicts.some(c => !c.resolvedAt)) {
        throw new RepositoryStorageError('conflict', 'Resolve all sync conflicts before correcting member identity linking.');
      }
      if (outbox.some(op => op.groupId === groupId && (op.status === 'pending' || op.status === 'leased'))) {
        throw new RepositoryStorageError('conflict', 'Wait for pending cloud sync operations to finish before correcting member identity linking.');
      }
      for (const m of members) {
        if (patchById.has(m.id) && preExpectedRevisions.get(m.id) !== m.revision) {
          throw new RepositoryStorageError('conflict', 'Member revision changed during identity linking.');
        }
      }

      const nextMembers = members.map(m => preHashedById.get(m.id) ?? m);

      const activeEmails = new Set<string>();
      const activeUids = new Set<string>();
      for (const m of nextMembers) {
        if (m.deletedAt !== undefined) continue;
        if (m.email) {
          const normalized = m.email.trim().toLowerCase();
          if (activeEmails.has(normalized)) {
            throw new RepositoryStorageError('conflict', `Duplicate email ${normalized} within group.`);
          }
          activeEmails.add(normalized);
        }
        if ((m.status === 'active' || m.status === 'pending') && m.accountUid) {
          if (activeUids.has(m.accountUid)) {
            throw new RepositoryStorageError('conflict', `Account UID ${m.accountUid} cannot occupy multiple slots in the same group.`);
          }
          activeUids.add(m.accountUid);
        }
      }

      const updated: Member[] = [];
      for (const m of nextMembers) {
        if (patchById.has(m.id)) {
          tx.objectStore(stores.members).put(m);
          updated.push(m);
        }
      }
      const opId = newId();
      tx.objectStore(stores.activity).put({
        id: opId,
        groupId,
        operationId: opId,
        actorMemberId: actor.actorMemberId,
        localIdentityId: actor.localIdentityId,
        deviceId: actor.deviceId,
        type: 'identity_corrected',
        entityKind: 'member',
        entityId: patches[0]?.memberId ?? groupId,
        description: 'Corrected member account linking',
        createdAt: now,
        source: 'local',
      } satisfies Activity);
      await completion;
      for (const m of updated) {
        this.notify({ groupId, source: 'local', entityKind: 'member', entityId: m.id });
      }
      return updated;
    } catch (error) {
      try { tx.abort(); } catch { /* already aborting */ }
      await completion.catch(() => {});
      throw error;
    }
  }

  async createExpense(input: ExpenseWrite, actor: ActorContext): Promise<ExpenseDetails> {
    this.validateExpense(input);
    await this.requireGroup(input.expense.groupId);
    const memberIds = [...input.payers, ...input.splits].map((row) => row.memberId);
    await this.requireMembers(input.expense.groupId, memberIds);
    const dependencyOperationIds = await this.getDependencyHeads(input.expense.groupId, memberIds);
    const prepared = this.prepareExpenseParts(input.expense, input.payers, input.splits);
    const expense = await this.commitEntity({
      kind: 'expense', operation: 'expense.create', store: stores.expenses, input: input.expense as WriteInput,
      actor, activityType: 'expense_created', children: prepared, childrenStores: [stores.payers, stores.splits],
      requestPayload: { expense: input.expense, payers: input.payers, splits: input.splits }, dependencyOperationIds,
    }) as Expense;
    return { expense, payers: prepared.payers, splits: prepared.splits };
  }

  async updateExpense(
    id: string,
    patch: Partial<Pick<Expense, 'title' | 'amountPaise' | 'currency' | 'splitMode' | 'date' | 'time' | 'categoryId' | 'description'>>,
    payersInput: ExpenseWrite['payers'],
    splitsInput: ExpenseWrite['splits'],
    actor: ActorContext,
  ): Promise<ExpenseDetails> {
    const previousExpense = await this.getExpenseDetails(id);
    const current = previousExpense?.expense;
    if (!current || current.deletedAt) throw new RepositoryStorageError('unknown', 'Expense does not exist or is deleted.');
    const merged = { ...current, ...patch };
    this.validateExpense({
      expense: { ...merged, id, groupId: current.groupId } as Omit<Expense, keyof import('./domain').RevisionMetadata>,
      payers: payersInput,
      splits: splitsInput,
    });
    const prepared = this.prepareExpenseParts({ ...merged, id, groupId: current.groupId }, payersInput, splitsInput);
    const previousMemberIds = new Set([
      ...previousExpense.payers.map(r => r.memberId),
      ...previousExpense.splits.map(r => r.memberId),
    ]);
    const memberIds = [...prepared.payers, ...prepared.splits].map((row) => row.memberId);
    await this.requireMembers(current.groupId, memberIds, previousMemberIds);
    const dependencyOperationIds = await this.getDependencyHeads(current.groupId, memberIds);
    const expense = await this.commitEntity({
      kind: 'expense', operation: 'expense.update', store: stores.expenses,
      input: { ...current, ...patch, id, groupId: current.groupId, updatedAt: actor.createdAt ?? Date.now() } as unknown as WriteInput,
      actor, activityType: 'expense_updated', expected: current, children: prepared, previousExpense,
      childrenStores: [stores.payers, stores.splits],
      requestPayload: { expenseId: id, patch, payers: payersInput, splits: splitsInput },
      legacyRequestPayload: { patch, payers: payersInput, splits: splitsInput }, dependencyOperationIds,
    }) as Expense;
    return { expense, payers: prepared.payers, splits: prepared.splits };
  }

  async deleteExpense(id: string, actor: ActorContext): Promise<Expense> {
    return this.softDelete<Expense>(stores.expenses, 'expense', id, 'expense.delete', actor, 'expense_deleted');
  }

  async createSettlement(input: Omit<Settlement, 'revision' | 'localRevision' | 'lastSyncedRevision' | 'payloadHash' | 'lastSyncedHash' | 'causalHeadOperationIds' | 'syncStatus' | 'provenance'>, actor: ActorContext): Promise<Settlement> {
    paise(input.amountPaise, 'Settlement amount');
    if (input.amountPaise === 0 || input.payerMemberId === input.receiverMemberId) throw new RepositoryStorageError('unknown', 'A settlement needs a positive amount and two distinct members.');
    if (input.classification !== undefined && !['payment', 'non_cash_adjustment'].includes(input.classification)) {
      throw new RepositoryStorageError('unknown', 'Invalid settlement classification.');
    }
    await this.requireGroup(input.groupId);
    const memberIds = [input.payerMemberId, input.receiverMemberId];
    const adjustment = actor.groupPaymentIntent?.debtLedgerAdjustment;
    if (Boolean(adjustment) !== (actor.groupPaymentIntent?.accountId === SYSTEM_DEBT_ACCOUNT_ID) ||
        (adjustment && (input.status !== 'confirmed' || !adjustment.debtId || !memberIds.includes(adjustment.counterpartyMemberId)))) {
      throw new RepositoryStorageError('conflict', 'Confirm the non-cash Debt Ledger adjustment for this settlement.');
    }
    const classification: SettlementClassification = input.classification ?? (adjustment ? 'non_cash_adjustment' : 'payment');
    if (adjustment && classification !== 'non_cash_adjustment') {
      throw new RepositoryStorageError('conflict', 'A non-cash Debt Ledger adjustment settlement must have classification "non_cash_adjustment".');
    }
    await this.requireMembers(input.groupId, memberIds);
    const dependencyOperationIds = await this.getDependencyHeads(input.groupId, memberIds);
    const settlementInput = { ...input, classification };
    const { createdAt: _createdAt, updatedAt: _updatedAt, ...payment } = settlementInput;
    return this.commitEntity({ kind: 'settlement', operation: 'settlement.create', store: stores.settlements,
      input: settlementInput as WriteInput, actor, activityType: 'settlement_created', dependencyOperationIds,
      requestPayload: adjustment ? { ...payment, debtLedgerAdjustment: adjustment } : payment,
    }) as Promise<Settlement>;
  }
  async updateSettlement(id: string, patch: Partial<Pick<Settlement, 'status' | 'confirmedAt' | 'rejectedAt' | 'reversedAt' | 'amountPaise' | 'date' | 'note' | 'payerMemberId' | 'receiverMemberId' | 'classification'>>, actor: ActorContext): Promise<Settlement> {
    if (patch.classification !== undefined) {
      if (!['payment', 'non_cash_adjustment'].includes(patch.classification)) {
        throw new RepositoryStorageError('unknown', 'Invalid settlement classification.');
      }
      const existing = await this.getById<Settlement>(stores.settlements, id);
      if (existing) {
        const existingClass = existing.classification ?? 'payment';
        if (patch.classification !== existingClass) {
          throw new RepositoryStorageError('conflict', 'Settlement classification cannot be modified.');
        }
      }
    }
    if (patch.amountPaise !== undefined) {
      paise(patch.amountPaise, 'Settlement amount');
      if (patch.amountPaise === 0) throw new RepositoryStorageError('conflict', 'Settlement amount must be greater than ₹0.00.');
    }
    return this.updateEntity<Settlement>(stores.settlements, 'settlement', id, 'settlement.update', patch, actor, 'settlement_updated');
  }
  async deleteSettlement(id: string, actor: ActorContext): Promise<Settlement> {
    return this.softDelete<Settlement>(stores.settlements, 'settlement', id, 'settlement.delete', actor, 'settlement_deleted');
  }

  async savePersonalFinanceLink(input: Omit<PersonalFinanceLink, 'revision' | 'localRevision' | 'lastSyncedRevision' | 'payloadHash' | 'lastSyncedHash' | 'causalHeadOperationIds' | 'syncStatus' | 'provenance'>, actor: ActorContext): Promise<PersonalFinanceLink> {
    paise(input.mySharePaise, 'Personal-finance linked share');
    await this.requireGroup(input.groupId);
    const expense = await this.getById<Expense>(stores.expenses, input.groupExpenseId);
    if (!expense || expense.groupId !== input.groupId || expense.deletedAt) throw new RepositoryStorageError('unknown', 'Linked group expense does not exist.');
    const dependencyOperationIds = await this.getDependencyHeads(input.groupId, []);
    dependencyOperationIds.push(...await this.existingOutboxIds(expense.causalHeadOperationIds));
    return this.commitEntity({ kind: 'personal_finance_link', operation: 'personal_finance_link.create', store: stores.links, input: input as WriteInput, actor, activityType: 'personal_finance_link_created', dependencyOperationIds }) as Promise<PersonalFinanceLink>;
  }
  async deletePersonalFinanceLink(id: string, actor: ActorContext): Promise<PersonalFinanceLink> {
    return this.softDelete<PersonalFinanceLink>(stores.links, 'personal_finance_link', id, 'personal_finance_link.delete', actor, 'personal_finance_link_deleted');
  }

  async getFinancialKnownOperationIds(groupId: string, id: string, kind: 'expense' | 'settlement' | 'member'): Promise<Set<string>> {
    const [history, outbox] = await Promise.all([
      this.getExpenseRevisionHistory(groupId, id, kind),
      this.readEntityOutbox(kind, id),
    ]);
    return new Set([...history.map(row => row.operationId), ...outbox.filter(op => op.groupId === groupId).map(op => op.id)]);
  }

  private async readEntityOutbox(kind: EntityKind, id: string): Promise<OutboxOperation[]> {
    await this.initialize();
    const tx = this.createTransaction([stores.outbox], 'readonly');
    const [rows] = await Promise.all([
      requestResult(tx.objectStore(stores.outbox).index('by_entity').getAll([kind, id])) as Promise<OutboxOperation[]>,
      this.transactionCompletion(tx),
    ]);
    return rows;
  }

  async getExpenseRevisionHistory(groupId: string, expenseId: string, kind: 'expense' | 'settlement' | 'member' = 'expense'): Promise<RemoteOperationHistoryRecord[]> {
    await this.initialize();
    const tx = this.createTransaction([stores.remoteOperationHistory], 'readonly');
    const prefix = [groupId, kind, expenseId];
    const rows = await requestResult(tx.objectStore(stores.remoteOperationHistory).index('by_group_entity')
      .getAll(IDBKeyRange.bound(prefix, [...prefix, []])));
    await this.transactionCompletion(tx);
    return rows as RemoteOperationHistoryRecord[];
  }

  async applyRemoteRecord(record: RemoteRecord): Promise<void> {
    await this.initialize();
    const { store, entityKind, value, groupId, entityId, children } = this.remoteParts(record);
    const remoteEntity = value as TrackedEntity;
    if (record.kind === 'expense' && remoteEntity.snapshotHashVersion !== 2) {
      throw new RepositoryStorageError('conflict', 'Unversioned or unsupported expense snapshots must use the explicit legacy quarantine pathway.');
    }
    const integrityValid = record.kind === 'expense'
      ? await hashExpenseSnapshot({ expense: remoteEntity as Expense, payers: children!.payers, splits: children!.splits }) === remoteEntity.payloadHash
      : record.kind === 'settlement'
        ? !record.requireVerifiedCausality || await hashSettlementSnapshot(record.value) === remoteEntity.payloadHash
        : record.kind === 'member' && record.requireVerifiedCausality
          ? (await hashMemberSnapshot(record.value) === remoteEntity.payloadHash ||
            (Boolean(record.verifiedInvitationBinding) &&
              (await hashMemberSnapshot({ ...record.value, status: 'pending', accountUid: null }) === remoteEntity.payloadHash ||
                (record.verifiedInvitationOriginalPhone === null &&
                  await hashMemberSnapshot({ ...record.value, status: 'pending', accountUid: null, phone: null }) === remoteEntity.payloadHash))))
          : true;
    const requiresCausality = (record.kind === 'expense' || record.kind === 'settlement' || record.kind === 'member') && record.requireVerifiedCausality;
    const computedEnvelopeHash = record.causalEnvelopeVersion === 1 ? await hashRemoteCausalEnvelope(record) : undefined;
    const envelopeValid = Boolean(computedEnvelopeHash && computedEnvelopeHash === record.causalEnvelopeHash);
    const names: StoreName[] = [store, stores.conflicts, stores.activity, stores.outbox, stores.remoteOperationHistory,
      stores.groupTombstones, stores.deletionJournal,
      ...(children ? [stores.payers, stores.splits, stores.groups, stores.members] : [])];
    let conflict: RepositoryConflict | undefined;
    let changed = false;
    let validationFailure: unknown;
    let historyFailure: unknown;
    let blockedByTombstone = false;
    const now = this.clockNow();
    const suppliedHistory = await Promise.all((record.kind === 'expense' || record.kind === 'settlement' || record.kind === 'member' ? record.ancestorProofs ?? [] : []).map(async (item): Promise<RemoteOperationHistoryRecord> => {
      const kindForProof = record.kind === 'settlement' ? 'settlement' : record.kind === 'member' ? 'member' : 'expense';
      if (item.groupId !== groupId || item.entityId !== entityId || item.operationId === record.operationId ||
          await hashExpenseRevisionProof(item, kindForProof) !== item.envelopeHash) {
        throw new RepositoryStorageError('conflict', 'Invalid remote expense ancestor receipt.');
      }
      return {
        recordKey: item.operationId + ':' + item.envelopeHash, operationId: item.operationId,
        groupId, entityKind, entityId, parentOperationIds: [...item.parentOperationIds].sort(),
        resultRevision: item.resultRevision, payloadHash: item.payloadHash, envelopeHash: item.envelopeHash, recordedAt: now,
      };
    }));
    const tx = this.createTransaction([...new Set(names)]);
    const remoteHeads = [...new Set([...(record.operationId ? [record.operationId] : []), ...(remoteEntity.causalHeadOperationIds ?? [])])].sort();
    const remoteSnapshot = children ? { entity: remoteEntity, payers: children.payers, splits: children.splits } : remoteEntity;
    let outboxRows: OutboxOperation[] | undefined;
    let historyRows: RemoteOperationHistoryRecord[] | undefined;
    let tombstoneChecked = false;
    let expenseValidationComplete = record.kind !== 'expense';
    const maybeApply = () => {
      if (blockedByTombstone || !tombstoneChecked || !outboxRows || !historyRows || !expenseValidationComplete || validationFailure) return;
      const proof = envelopeValid
        ? verifyCausalGraph(record, record.causalEnvelopeHash, outboxRows, [...historyRows, ...suppliedHistory])
        : { verified: false, ancestors: new Set<string>() };
      const saveHistory = () => {
        if (!proof.verified || !proof.descriptor || !record.operationId || !computedEnvelopeHash) return;
        const head: RemoteOperationHistoryRecord = {
          recordKey: record.operationId + ':' + computedEnvelopeHash,
          operationId: record.operationId, groupId, entityKind, entityId,
          parentOperationIds: [...proof.descriptor.parentOperationIds],
          resultRevision: proof.descriptor.resultRevision, payloadHash: proof.descriptor.payloadHash,
          envelopeHash: computedEnvelopeHash, recordedAt: now,
        };
        const historyStore = tx.objectStore(stores.remoteOperationHistory);
        const records = new Map([...suppliedHistory.filter(item => proof.ancestors.has(item.operationId)), head]
          .map(item => [item.recordKey, item]));
        for (const item of records.values()) {
          const lookup = historyStore.get(item.recordKey);
          lookup.onsuccess = () => {
            const prior = lookup.result as RemoteOperationHistoryRecord | undefined;
            if (prior) {
              if (!sameCausalDescriptor(prior, item) || prior.envelopeHash !== item.envelopeHash) {
                historyFailure = new RepositoryStorageError('conflict', 'Immutable remote operation history key has divergent content.');
                tx.abort();
              }
              return;
            }
            const addRequest = historyStore.add(item);
            addRequest.onerror = () => { historyFailure = classifyError(addRequest.error); };
          };
        }
      };
      const get = tx.objectStore(store).get(entityKind === 'member' ? [groupId, entityId] : entityId);
      get.onsuccess = () => {
        const existing = get.result as TrackedEntity | undefined;
        const localHeads = existing?.causalHeadOperationIds ?? [];
        const localKnownAncestors = existing
          ? knownAncestorSet(localHeads, groupId, entityKind, entityId, outboxRows!, historyRows!)
          : undefined;
        const sameVersion = Boolean(existing && integrityValid &&
          existing.payloadHash === remoteEntity.payloadHash && existing.revision === remoteEntity.revision &&
          localHeads.length > 0 && localHeads.length === remoteHeads.length &&
          localHeads.every((head) => remoteHeads.includes(head)));
        const idempotentSelfJoinMember = Boolean(
          record.kind === 'member' && !requiresCausality && record.operationId?.startsWith('join_') &&
          existing && integrityValid && existing.revision === remoteEntity.revision &&
          existing.payloadHash === remoteEntity.payloadHash && !existing.deletedAt &&
          (existing as Member).accountUid === record.value.accountUid && (existing as Member).status === record.value.status,
        );
        const remoteDescendsFromLocal = Boolean(proof.verified && existing && localHeads.length > 0 &&
          (!requiresCausality || remoteEntity.revision > existing.revision) &&
          localHeads.every((head) => proof.ancestors.has(head)));
        const localDescendsFromRemote = Boolean(existing && localKnownAncestors && remoteHeads.length > 0 &&
          remoteHeads.every((head) => localKnownAncestors.has(head)));
        const pendingLocal = existing?.syncStatus === 'pending' || existing?.syncStatus === 'conflict';
        if (!integrityValid) {
          const error = new RepositoryStorageError('conflict', 'Remote financial snapshot does not match its integrity hash.');
          if (existing && children) {
            this.persistRemoteConflict(tx, store, entityKind, groupId, entityId, existing, remoteSnapshot, remoteEntity, remoteHeads, children, now, (completed) => { conflict = completed; });
          } else {
            validationFailure = error;
            try { tx.abort(); } catch { /* already aborting */ }
          }
        } else if (record.kind === 'member' && record.verifiedInvitationBinding && existing && !pendingLocal &&
            (existing as Member).groupId === groupId &&
            record.value.status === 'active' && record.value.accountUid &&
            ((existing as Member).role === record.value.role || record.value.role === 'member') &&
            (
              (
                !existing.deletedAt &&
                (
                  ((existing as Member).status === 'pending' && !(existing as Member).accountUid) ||
                  ((existing as Member).status === 'active' && (existing as Member).accountUid === record.value.accountUid)
                ) &&
                existing.revision === record.value.revision && localHeads.length === 1 &&
                remoteHeads.length === 1 && localHeads[0] === remoteHeads[0]
              ) ||
              (
                ((existing as Member).status === 'removed' || (existing as Member).status === 'left' || (existing as Member).status === 'pending') &&
                (!(existing as Member).accountUid || (existing as Member).accountUid === record.value.accountUid) &&
                Boolean((record.value as Member).reinvitedAt) &&
                remoteEntity.revision >= existing.revision &&
                (!requiresCausality || proof.verified || remoteDescendsFromLocal)
              )
            )) {
          // Rules bind identity as a separate transition (both initial join and verified re-invite rejoin).
          const existingMember = existing as Member;
          const isReactivatingDepartedSlot =
            existingMember.status === 'removed' ||
            existingMember.status === 'left' ||
            Boolean(existingMember.deletedAt) ||
            remoteEntity.revision > existingMember.revision;
          if (isReactivatingDepartedSlot) {
            // A re-invited slot starts a new active period but retains the prior
            // departure boundary so older financial facts remain protected.
            const { deletedAt: _d, ...cleanExisting } = existingMember;
            tx.objectStore(store).put({
              ...cleanExisting,
              displayName: record.value.displayName,
              role: record.value.role,
              status: 'active',
              accountUid: record.value.accountUid,
              updatedAt: record.value.updatedAt,
              revision: remoteEntity.revision,
              localRevision: Math.max(existingMember.localRevision, remoteEntity.localRevision),
              ...(remoteEntity.payloadHash ? { payloadHash: remoteEntity.payloadHash } : {}),
              ...(record.value.reinvitedAt !== undefined ? { reinvitedAt: record.value.reinvitedAt } : {}),
              ...(record.value.reinvitedBy !== undefined ? { reinvitedBy: record.value.reinvitedBy } : {}),
              ...(record.value.email !== undefined ? { email: record.value.email } : {}),
              ...(record.value.phone !== undefined ? { phone: record.value.phone } : {}),
              ...(record.value.photoURL !== undefined ? { photoURL: record.value.photoURL } : {}),
              causalHeadOperationIds: remoteHeads.length > 0 ? remoteHeads : existingMember.causalHeadOperationIds,
              ...(remoteEntity.causalAncestorOperationIds !== undefined
                ? { causalAncestorOperationIds: remoteEntity.causalAncestorOperationIds }
                : {}),
              syncStatus: 'synced',
              lastSyncedRevision: remoteEntity.revision,
              ...(remoteEntity.payloadHash ? { lastSyncedHash: remoteEntity.payloadHash } : {}),
            });
            saveHistory();
            changed = true;
          } else if (existingMember.status !== 'active' || existingMember.accountUid !== record.value.accountUid ||
              (record.value.email !== undefined && existingMember.email !== record.value.email) ||
              (record.value.photoURL !== undefined && existingMember.photoURL !== record.value.photoURL)) {
            tx.objectStore(store).put({
              ...existing,
              status: 'active',
              accountUid: record.value.accountUid,
              syncStatus: 'synced',
              ...(record.value.email !== undefined ? { email: record.value.email } : {}),
              ...(record.value.photoURL !== undefined ? { photoURL: record.value.photoURL } : {}),
            });
            changed = true;
          }
        } else if (record.kind === 'member' && record.verifiedIdentityCorrectionId && existing &&
            !pendingLocal && !existing.deletedAt && (existing as Member).groupId === groupId) {
          const existingMember = existing as Member;
          if (remoteEntity.revision > existing.revision) {
            tx.objectStore(store).put({
              ...existingMember,
              status: record.value.status,
              accountUid: record.value.accountUid,
              ...(record.value.email !== undefined ? { email: record.value.email } : {}),
              ...(record.value.photoURL !== undefined ? { photoURL: record.value.photoURL } : {}),
              updatedAt: record.value.updatedAt,
              revision: record.value.revision,
              localRevision: Math.max(existing.localRevision, record.value.localRevision),
              payloadHash: record.value.payloadHash,
              syncStatus: 'synced',
              lastSyncedRevision: record.value.revision,
              lastSyncedHash: record.value.payloadHash,
            });
            changed = true;
          } else if (remoteEntity.revision === existing.revision &&
              existingMember.status === record.value.status &&
              existingMember.accountUid === record.value.accountUid) {
            // Identity correction already reflected locally
          } else {
            this.persistRemoteConflict(tx, store, entityKind, groupId, entityId, existing, remoteSnapshot, remoteEntity, remoteHeads, children, now, (completed) => { conflict = completed; });
          }
        } else if (sameVersion || idempotentSelfJoinMember) {
          // The snapshot is byte-for-byte equivalent after canonicalization.
        } else if (!existing) {
          if (requiresCausality && !proof.verified) {
            validationFailure = new ExpenseIngestionError('legacy-ancestry', 'Remote expense ancestry could not be verified.');
            try { tx.abort(); } catch { /* already aborting */ }
            return;
          }
          tx.objectStore(store).put({ ...remoteEntity, syncStatus: 'synced',
            ...(requiresCausality ? { lastSyncedRevision: remoteEntity.revision, lastSyncedHash: remoteEntity.payloadHash } : {}) });
          if (children) this.replaceExpenseChildren(tx, entityId, children);
          changed = true;
        } else if (localDescendsFromRemote) {
          // The operation is a proven ancestor in the stored immutable operation graph.
        } else if (pendingLocal) {
          const canAdoptShared = record.acceptVerifiedSharedHead && requiresCausality && proof.verified &&
            existing.syncStatus !== 'synced' && (existing as Expense | Settlement | Member).groupId === groupId &&
            remoteEntity.revision >= (existing.lastSyncedRevision ?? 0);
          this.persistRemoteConflict(tx, store, entityKind, groupId, entityId, existing, remoteSnapshot, remoteEntity, remoteHeads, children, now, completed => {
            if (!canAdoptShared) { conflict = completed; return; }
            const obsolete = outboxRows!.filter(op => op.groupId === groupId && op.entityKind === entityKind &&
              op.entityId === entityId && op.status !== 'acknowledged' &&
              !proof.ancestors.has(op.id) && !remoteHeads.includes(op.id) &&
              [...localHeads, ...(existing.causalAncestorOperationIds ?? [])].includes(op.id)).map(op => op.id);
            this.retireFinancialBranch(tx, { groupId, entityKind, entityId }, obsolete, 'stale-base');
            tx.objectStore(store).put({ ...remoteEntity, syncStatus: 'synced',
              lastSyncedRevision: remoteEntity.revision, lastSyncedHash: remoteEntity.payloadHash });
            if (children) this.replaceExpenseChildren(tx, entityId, children);
            tx.objectStore(stores.conflicts).put({ ...completed, adoptedSharedHead: true });
            changed = true;
          });
        } else if (remoteDescendsFromLocal && (
          existing.deletedAt === undefined ||
          remoteEntity.deletedAt !== undefined ||
          (entityKind === 'member' && (existing as Member).status !== 'active' && (remoteEntity as Member).status === 'pending')
        )) {
          tx.objectStore(store).put({ ...remoteEntity, syncStatus: 'synced',
            ...(requiresCausality ? { lastSyncedRevision: remoteEntity.revision, lastSyncedHash: remoteEntity.payloadHash } : {}) });
          if (children) this.replaceExpenseChildren(tx, entityId, children);
          changed = true;
        } else {
          // Missing, inconsistent, or incomparable ancestry is a conflict; numeric revisions and timestamps do not establish causality.
          this.persistRemoteConflict(tx, store, entityKind, groupId, entityId, existing, remoteSnapshot, remoteEntity, remoteHeads, children, now, (completed) => { conflict = completed; });
        }
        if (integrityValid) {
          saveHistory();
          if (
            tombRecord &&
            tombRecord.clearedAt === undefined &&
            tombRecord.deletionMode === 'keep_ledger' &&
            record.kind === 'group' &&
            record.allowExplicitRejoin &&
            !validationFailure
          ) {
            tx.objectStore(stores.groupTombstones).put({ ...tombRecord, clearedAt: now });
          }
        }
        if (record.activity) tx.objectStore(stores.activity).put(record.activity);
      };
    };
    const outboxRequest = tx.objectStore(stores.outbox).getAll();
    outboxRequest.onsuccess = () => {
      outboxRows = outboxRequest.result as OutboxOperation[];
      if (record.kind === 'expense' && children) {
        const checkHistoricalMember = record.requireVerifiedCausality && envelopeValid && integrityValid
          ? (member: Member) => this.validateHistoricalMember(member, record.value.expense, outboxRows!, record.historicalMemberReceipts ?? [])
          : undefined;
        this.validateExpenseInTransaction(tx, record.value, error => {
          if (error) { validationFailure = error; tx.abort(); }
          else { expenseValidationComplete = true; maybeApply(); }
        }, false, checkHistoricalMember);
      }
      maybeApply();
    };
    const historyRequest = tx.objectStore(stores.remoteOperationHistory).getAll();
    historyRequest.onsuccess = () => { historyRows = historyRequest.result as RemoteOperationHistoryRecord[]; maybeApply(); };
    const tombstoneRequest = tx.objectStore(stores.groupTombstones).get([this.activeAccountKey, groupId]);
    const journalRequest = tx.objectStore(stores.deletionJournal).get([this.activeAccountKey, groupId]);
    let tombstoneLoaded = false;
    let journalLoaded = false;
    let tombRecord: GroupTombstoneRecord | undefined;
    let jourRecord: GroupDeletionJournalRecord | undefined;
    const finishBarrierCheck = () => {
      if (!tombstoneLoaded || !journalLoaded) return;
      const hasActiveTombstone = Boolean(tombRecord && tombRecord.clearedAt === undefined);
      const canClearModeARejoin =
        hasActiveTombstone &&
        tombRecord!.deletionMode === 'keep_ledger' &&
        record.kind === 'group' &&
        Boolean(record.allowExplicitRejoin);
      if (jourRecord?.status === 'in_progress' || (hasActiveTombstone && !canClearModeARejoin)) {
        blockedByTombstone = true;
      }
      tombstoneChecked = true;
      maybeApply();
    };
    tombstoneRequest.onsuccess = () => { tombRecord = tombstoneRequest.result as GroupTombstoneRecord | undefined; tombstoneLoaded = true; finishBarrierCheck(); };
    journalRequest.onsuccess = () => { jourRecord = journalRequest.result as GroupDeletionJournalRecord | undefined; journalLoaded = true; finishBarrierCheck(); };
    try { await this.transactionCompletion(tx); } catch (error) {
      if (blockedByTombstone) return;
      if (validationFailure) throw validationFailure;
      if (historyFailure) throw historyFailure;
      throw error;
    }
    if (blockedByTombstone) return;
    if (historyFailure) throw historyFailure;
    if (changed || conflict) this.notify({ groupId, source: 'remote', entityKind, entityId });
    if (conflict) {
      if (record.kind === 'expense' && record.requireVerifiedCausality) {
        throw new ExpenseIngestionError('local-conflict', 'Remote expense branch was retained for conflict resolution.');
      }
      throw new RepositoryStorageError('conflict', 'Remote branch retained as a conflict; causal proof was missing, inconsistent, or incomparable.', conflict);
    }
  }

  private replaceExpenseChildren(tx: IDBTransaction, expenseId: string, children: { payers: ExpensePayer[]; splits: ExpenseSplit[] }): void {
    const replace = (storeName: StoreName, rows: ExpensePayer[] | ExpenseSplit[]) => {
      const request = tx.objectStore(storeName).index('by_expense').openCursor(expenseId);
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) { cursor.delete(); cursor.continue(); }
        else for (const row of rows) tx.objectStore(storeName).put(row);
      };
    };
    replace(stores.payers, children.payers);
    replace(stores.splits, children.splits);
  }

  private persistRemoteConflict(
    tx: IDBTransaction, store: StoreName, entityKind: EntityKind, groupId: string, entityId: string,
    local: TrackedEntity, remoteSnapshot: unknown, remote: TrackedEntity, remoteHeads: string[],
    children: { payers: ExpensePayer[]; splits: ExpenseSplit[] } | undefined, now: number,
    onSaved: (conflict: RepositoryConflict) => void,
  ): void {
    if (!children) {
      const conflict = this.makeConflict(entityKind, groupId, entityId, local, remoteSnapshot, remoteHeads, now);
      this.persistConflict(tx, conflict, false, onSaved);
      return;
    }
    const localPayers = tx.objectStore(stores.payers).index('by_expense').getAll(entityId);
    const localSplits = tx.objectStore(stores.splits).index('by_expense').getAll(entityId);
    let payers: ExpensePayer[] | undefined;
    let splits: ExpenseSplit[] | undefined;
    const save = () => {
      if (!payers || !splits) return;
      const localSnapshot = { entity: local, payers, splits };
      const conflict = this.makeConflict(entityKind, groupId, entityId, localSnapshot, remoteSnapshot, remoteHeads, now);
      conflict.revisions = { local: local.revision, remote: remote.revision };
      conflict.payloadHashes = { local: local.payloadHash, remote: remote.payloadHash };
      conflict.versionTimestamps = { local: entityTimestamp(local), remote: entityTimestamp(remote) };
      conflict.sourceOperationIds = { local: [...local.causalHeadOperationIds], remote: remoteHeads };
      this.persistConflict(tx, conflict, true, onSaved);
    };
    localPayers.onsuccess = () => { payers = localPayers.result as ExpensePayer[]; save(); };
    localSplits.onsuccess = () => { splits = localSplits.result as ExpenseSplit[]; save(); };
  }

  private makeConflict(entityKind: EntityKind, groupId: string, entityId: string, localValue: unknown, remoteValue: unknown, remoteHeads: string[], now: number): RepositoryConflict {
    const localEntity = (localValue as { entity?: TrackedEntity }).entity ?? localValue as TrackedEntity;
    const id = `remote:${entityKind}:${groupId}:${entityId}:${remoteHeads.join(',') || now}`;
    return {
      id, groupId, entityKind, entityId, reason: 'concurrent_revision', localValue, remoteValue,
      operationIds: [...new Set([...(localEntity.causalHeadOperationIds ?? []), ...remoteHeads])],
      sourceOperationIds: { local: [...(localEntity.causalHeadOperationIds ?? [])], remote: remoteHeads },
      revisions: { local: localEntity.revision, remote: (remoteValue as { entity?: TrackedEntity }).entity?.revision ?? (remoteValue as TrackedEntity).revision },
      payloadHashes: { local: localEntity.payloadHash, remote: (remoteValue as { entity?: TrackedEntity }).entity?.payloadHash ?? (remoteValue as TrackedEntity).payloadHash },
      versionTimestamps: { local: entityTimestamp(localEntity), remote: entityTimestamp(((remoteValue as { entity?: TrackedEntity }).entity ?? remoteValue) as TrackedEntity) },
      createdAt: now,
    };
  }

  private persistConflict(tx: IDBTransaction, conflict: RepositoryConflict, _isExpense: boolean, onSaved: (value: RepositoryConflict) => void): void {
    try {
      this.faultInjector?.('during_conflict_write');
      const store = tx.objectStore(stores.conflicts);
      const existingRequest = store.get(conflict.id);
      existingRequest.onsuccess = () => {
        const existing = existingRequest.result as RepositoryConflict | undefined;
        if (existing && conflictContent(existing) === conflictContent(conflict)) {
          onSaved(existing);
          return;
        }
        const preserved = existing ? { ...conflict, id: `${conflict.id}:branch:${newId()}` } : conflict;
        const request = existing ? store.add(preserved) : store.add(preserved);
        request.onsuccess = () => onSaved(preserved);
      };
    } catch {
      try { tx.abort(); } catch { /* transaction is already aborting */ }
    }
  }

  async putMigrationMetadata(metadata: MigrationMetadata): Promise<void> {
    const tx = this.createTransaction([stores.migration]);
    tx.objectStore(stores.migration).put(metadata);
    await this.transactionCompletion(tx);
  }

  async importLegacyBatch(batch: import('./repository').LegacyImportBatch): Promise<void> {
    await this.initialize();
    const allStores = [
      stores.groups, stores.members, stores.expenses, stores.payers, stores.splits,
      stores.settlements, stores.activity, stores.outbox, stores.conflicts,
      stores.migration, stores.links, stores.idempotency, stores.quarantine,
      stores.remoteOperationHistory
    ] as StoreName[];
    const tx = this.createTransaction(allStores, 'readwrite');
    let importError: unknown;
    tx.onabort = () => { importError = tx.error ?? new RepositoryStorageError('transaction_aborted', 'Migration import transaction aborted.'); };
    tx.onerror = () => { importError = tx.error ?? new RepositoryStorageError('unknown', 'Migration import transaction failed.'); };

    const putIntoStore = (storeName: StoreName, items: any[]) => {
      const store = tx.objectStore(storeName);
      for (const item of items) {
        if (!item || typeof item.id !== 'string' || !item.id.trim()) {
          throw new RepositoryStorageError('conflict', 'Item missing required non-empty string identifier for import.');
        }
        store.put(item);
      }
    };

    try {
      putIntoStore(stores.groups, batch.groups);
      putIntoStore(stores.members, batch.members);
      for (const exp of batch.expenses) {
        tx.objectStore(stores.expenses).put(exp.expense);
        for (const p of exp.payers) tx.objectStore(stores.payers).put(p);
        for (const s of exp.splits) tx.objectStore(stores.splits).put(s);
      }
      putIntoStore(stores.settlements, batch.settlements);
      putIntoStore(stores.activity, batch.activity);
      putIntoStore(stores.links, batch.links);
      putIntoStore(stores.outbox, batch.outbox);
      putIntoStore(stores.idempotency, batch.idempotencyMappings);
      tx.objectStore(stores.migration).put(batch.migrationMetadata);
    } catch (err) {
      importError = err;
      try { tx.abort(); } catch {}
    }

    await this.transactionCompletion(tx);
    if (importError) throw classifyError(importError);
  }

  async exportBackupSnapshot(accountKey = this.activeAccountKey): Promise<GroupExpenseRepositorySnapshot> {
    await this.initialize();
    const readStores: StoreName[] = [
      stores.groups, stores.members, stores.expenses, stores.payers, stores.splits,
      stores.settlements, stores.activity, stores.links,
      stores.groupTombstones, stores.deletionJournal, stores.outbox, stores.conflicts, stores.idempotency,
    ];
    const tx = this.createTransaction(readStores, 'readonly');
    const [
      allGroups,
      allMembers,
      allExpenses,
      allPayers,
      allSplits,
      allSettlements,
      allActivity,
      allLinks,
      tombstones,
      journals,
      outbox,
      conflicts,
      idempotencyMappings,
    ] = await Promise.all([
      requestResult(tx.objectStore(stores.groups).getAll()) as Promise<Group[]>,
      requestResult(tx.objectStore(stores.members).getAll()) as Promise<Member[]>,
      requestResult(tx.objectStore(stores.expenses).getAll()) as Promise<Expense[]>,
      requestResult(tx.objectStore(stores.payers).getAll()) as Promise<ExpensePayer[]>,
      requestResult(tx.objectStore(stores.splits).getAll()) as Promise<ExpenseSplit[]>,
      requestResult(tx.objectStore(stores.settlements).getAll()) as Promise<Settlement[]>,
      requestResult(tx.objectStore(stores.activity).getAll()) as Promise<Activity[]>,
      requestResult(tx.objectStore(stores.links).getAll()) as Promise<PersonalFinanceLink[]>,
      requestResult(tx.objectStore(stores.groupTombstones).index('by_account').getAll(accountKey)) as Promise<GroupTombstoneRecord[]>,
      requestResult(tx.objectStore(stores.deletionJournal).index('by_account').getAll(accountKey)) as Promise<GroupDeletionJournalRecord[]>,
      requestResult(tx.objectStore(stores.outbox).getAll()) as Promise<OutboxOperation[]>,
      requestResult(tx.objectStore(stores.conflicts).getAll()) as Promise<RepositoryConflict[]>,
      requestResult(tx.objectStore(stores.idempotency).getAll()) as Promise<IdempotencyMapping[]>,
    ]);
    await this.transactionCompletion(tx);

    const blockedGroupIds = new Set<string>();
    for (const tomb of tombstones) {
      if (tomb.clearedAt === undefined) blockedGroupIds.add(tomb.groupId);
    }
    for (const journal of journals) {
      if (journal.status === 'in_progress' || journal.status === 'completed') {
        blockedGroupIds.add(journal.groupId);
      }
    }

    const restoredAccountUid = accountKey.startsWith('account:') ? accountKey.slice('account:'.length) : 'user_me';
    const includedGroups = allGroups.filter(group => {
      if (blockedGroupIds.has(group.id)) return false;
      const localOnly = group.publicationState === 'local_only' ||
        (!group.publicationState && !group.publicationIntent && group.provenance.kind === 'local');
      if (localOnly) return !group.publicationIntent && (
        group.provenance.localIdentityId === restoredAccountUid ||
        group.provenance.authenticatedUploaderUid === restoredAccountUid
      );
      return Boolean(group.localRetainedBy?.[accountKey] || group.publicationIntent?.ownerUid === restoredAccountUid ||
        allMembers.some(member => member.groupId === group.id && member.accountUid === restoredAccountUid));
    });
    const includedGroupIds = new Set(includedGroups.map(g => g.id));
    const includedOperationIds = new Set(outbox
      .filter(op => includedGroupIds.has(op.groupId) && op.status !== 'rejected')
      .map(op => op.id));

    return {
      version: 1,
      exportedAt: this.clockNow(),
      groups: cloneAndFreeze(includedGroups),
      members: cloneAndFreeze(allMembers.filter(m => includedGroupIds.has(m.groupId))),
      expenses: cloneAndFreeze(allExpenses.filter(e => includedGroupIds.has(e.groupId))),
      payers: cloneAndFreeze(allPayers.filter(p => includedGroupIds.has(p.groupId))),
      splits: cloneAndFreeze(allSplits.filter(s => includedGroupIds.has(s.groupId))),
      settlements: cloneAndFreeze(allSettlements.filter(s => includedGroupIds.has(s.groupId))),
      activity: cloneAndFreeze(allActivity.filter(a => includedGroupIds.has(a.groupId))),
      links: cloneAndFreeze(allLinks.filter(l => includedGroupIds.has(l.groupId))),
      recoveryOutbox: cloneAndFreeze(outbox.filter(op => includedGroupIds.has(op.groupId) && op.status !== 'rejected')
        .map(op => op.status === 'leased'
          ? { ...op, status: 'pending' as const, leaseOwner: undefined, leaseToken: undefined, leaseExpiresAt: undefined }
          : op)),
      unresolvedConflicts: cloneAndFreeze(conflicts.filter(conflict => includedGroupIds.has(conflict.groupId) && !conflict.resolvedAt)),
      idempotencyMappings: cloneAndFreeze(idempotencyMappings.filter(mapping => includedOperationIds.has(mapping.operationId))),
      deletionTombstones: cloneAndFreeze(tombstones),
      deletionJournals: cloneAndFreeze(journals),
    };
  }

  async restoreBackupSnapshot(params: {
    snapshot: GroupExpenseRepositorySnapshot | undefined;
    deletedGroupIds: ReadonlySet<string>;
    accountKey?: string;
    notify?: boolean;
    expectedRemovedUnpublishedGroupIds?: ReadonlySet<string>;
    restoreId?: string;
    tombstonesToApply?: readonly GroupTombstoneRecord[];
  }): Promise<{ restoredGroupIds: string[]; skippedDeletedGroupIds: string[]; alreadyApplied?: boolean }> {
    await this.initialize();
    const snapshot = params.snapshot;
    if (!snapshot || !Array.isArray(snapshot.groups)) {
      if (params.restoreId) throw new RepositoryStorageError('conflict', 'The prepared group backup is incomplete.');
      return { restoredGroupIds: [], skippedDeletedGroupIds: [] };
    }
    const accountKey = params.accountKey ?? this.activeAccountKey;
    const tombstonesToApply = params.tombstonesToApply ?? [];
    if (tombstonesToApply.some(row => row.accountKey !== accountKey || !params.deletedGroupIds.has(row.groupId))) {
      throw new RepositoryStorageError('conflict', 'Restore tombstones do not match the prepared account and groups.');
    }
    const receiptKey = `backup-restore:${accountKey}`;
    const fingerprint = params.restoreId ? await hashPayload({
      accountKey,
      snapshot: JSON.parse(JSON.stringify(snapshot)),
      deletedGroupIds: [...params.deletedGroupIds].sort(),
      expectedRemoved: params.expectedRemovedUnpublishedGroupIds
        ? [...params.expectedRemovedUnpublishedGroupIds].sort() : null,
      tombstonesToApply: JSON.parse(JSON.stringify(tombstonesToApply)),
    }) : undefined;
    const writeStores: StoreName[] = [
      stores.groups, stores.members, stores.expenses, stores.payers, stores.splits,
      stores.settlements, stores.activity, stores.links,
      stores.outbox, stores.conflicts, stores.remoteOperationHistory,
      stores.idempotency, stores.quarantine, stores.groupTombstones, stores.deletionJournal,
      stores.groupSyncCheckpoints, stores.migration,
    ];
    const tx = this.createTransaction(writeStores, 'readwrite');
    const completion = this.transactionCompletion(tx);

    try {
      if (params.restoreId) {
        const receipt = await requestResult(tx.objectStore(stores.migration).get(receiptKey));
        if (receipt?.restoreId === params.restoreId) {
          if (receipt.fingerprint !== fingerprint) {
            throw new RepositoryStorageError('conflict', 'The applied group restore does not match the prepared backup.');
          }
          await completion;
          return { restoredGroupIds: [], skippedDeletedGroupIds: [], alreadyApplied: true };
        }
      }
      const [existingTombstones, existingJournals, existingOutbox, existingConflicts, existingGroups] = await Promise.all([
        requestResult(tx.objectStore(stores.groupTombstones).index('by_account').getAll(accountKey)) as Promise<GroupTombstoneRecord[]>,
        requestResult(tx.objectStore(stores.deletionJournal).index('by_account').getAll(accountKey)) as Promise<GroupDeletionJournalRecord[]>,
        requestResult(tx.objectStore(stores.outbox).getAll()) as Promise<OutboxOperation[]>,
        requestResult(tx.objectStore(stores.conflicts).getAll()) as Promise<RepositoryConflict[]>,
        requestResult(tx.objectStore(stores.groups).getAll()) as Promise<Group[]>,
      ]);

      const blockedIds = new Set<string>(params.deletedGroupIds);
      for (const tomb of existingTombstones) {
        if (tomb.clearedAt === undefined) blockedIds.add(tomb.groupId);
      }
      for (const journal of existingJournals) {
        if (journal.status === 'in_progress' || journal.status === 'completed') {
          blockedIds.add(journal.groupId);
        }
      }
      for (const tombstone of snapshot.deletionTombstones ?? []) {
        if (tombstone.accountKey === accountKey && tombstone.clearedAt === undefined) {
          blockedIds.add(tombstone.groupId);
          if (!existingTombstones.some(row => row.groupId === tombstone.groupId)) {
            tx.objectStore(stores.groupTombstones).put(tombstone);
          }
        }
      }
      for (const journal of snapshot.deletionJournals ?? []) {
        if (journal.accountKey === accountKey && journal.status === 'completed') blockedIds.add(journal.groupId);
      }

      const restoredAccountUid = accountKey.startsWith('account:') ? accountKey.slice('account:'.length) : 'user_me';
      const isUnpublishedLocal = (group: Group) =>
        !group.publicationIntent &&
        (group.publicationState === 'local_only' || (!group.publicationState && group.provenance.kind === 'local'));
      const belongsToAccount = (group: Group) => isUnpublishedLocal(group) && (
        group.provenance.localIdentityId === restoredAccountUid ||
        group.provenance.authenticatedUploaderUid === restoredAccountUid
      ) && !Object.keys(group.localRetainedBy ?? {}).some(key => key !== accountKey);
      const currentGroupById = new Map(existingGroups.map(group => [group.id, group]));
      // A scoped tombstone hides shared history for this account without purging it.
      const tombstonedLocalIds = tombstonesToApply.filter(row => {
        const current = currentGroupById.get(row.groupId);
        return current && belongsToAccount(current) && !existingTombstones.some(tombstone => tombstone.groupId === row.groupId);
      }).map(row => row.groupId);
      const localSnapshotGroups = snapshot.groups.filter(group => group && belongsToAccount(group));
      const snapshotLocalIds = new Set(localSnapshotGroups.map(group => group.id));
      const snapshotGroupIds = new Set(snapshot.groups.filter(Boolean).map(group => group.id));
      const publishedSnapshotGroups = snapshot.groups.filter(group => group && !isUnpublishedLocal(group) &&
        (group.publicationState === 'published' || Boolean(group.publicationIntent) || group.provenance.kind === 'remote'));
      const missingPublishedGroups = publishedSnapshotGroups.filter(group =>
        !currentGroupById.has(group.id) && !blockedIds.has(group.id));
      const replaceableCurrentIds = new Set(existingGroups.filter(belongsToAccount).map(group => group.id));
      const removedUnpublishedIds = new Set(
        [...replaceableCurrentIds].filter(groupId => !snapshotGroupIds.has(groupId) && !blockedIds.has(groupId)),
      );
      if (params.expectedRemovedUnpublishedGroupIds) {
        const expected = [...params.expectedRemovedUnpublishedGroupIds].sort();
        const actual = [...removedUnpublishedIds].sort();
        if (expected.length !== actual.length || expected.some((groupId, index) => groupId !== actual[index])) {
          throw new RepositoryStorageError('conflict', 'Unpublished groups changed while restore was prepared. Retry the restore after current group updates finish.');
        }
      }
      const replacedIds = new Set<string>();
      for (const group of localSnapshotGroups) {
        const current = currentGroupById.get(group.id);
        if (!blockedIds.has(group.id) && (!current || belongsToAccount(current))) replacedIds.add(group.id);
      }
      for (const group of missingPublishedGroups) replacedIds.add(group.id);
      const affectedIds = new Set([...replacedIds, ...removedUnpublishedIds, ...tombstonedLocalIds]);
      const hasPendingOperation = existingOutbox.some(operation => affectedIds.has(operation.groupId) &&
        (operation.status === 'pending' || operation.status === 'leased'));
      const hasSnapshotPendingOperation = (snapshot.recoveryOutbox ?? []).some(operation => affectedIds.has(operation.groupId) &&
        (operation.status === 'pending' || operation.status === 'leased'));
      const hasUnresolvedConflict = existingConflicts.some(conflict => affectedIds.has(conflict.groupId) && !conflict.resolvedAt) ||
        (snapshot.unresolvedConflicts ?? []).some(conflict => affectedIds.has(conflict.groupId) && !conflict.resolvedAt);
      if (hasPendingOperation || hasSnapshotPendingOperation || hasUnresolvedConflict) {
        throw new RepositoryStorageError('conflict', 'Resolve pending synchronization operations and conflicts for affected unpublished groups before restoring this backup.');
      }

      const restoredGroupIds: string[] = [];
      const skippedDeletedGroupIds = snapshot.groups
        .filter(group => group && blockedIds.has(group.id))
        .map(group => group.id);
      const restoredIdSet = new Set<string>();

      const groupsToRestore = [...localSnapshotGroups, ...missingPublishedGroups];
      for (const group of groupsToRestore) {
        if (!group || typeof group.id !== 'string' || !group.id) continue;
        if (blockedIds.has(group.id)) {
          continue;
        }
        restoredGroupIds.push(group.id);
        restoredIdSet.add(group.id);
      }

      // Leave shared and other-account outbox history untouched.
      const staleOperationGroupIds = affectedIds;
      for (const op of existingOutbox) {
        if (staleOperationGroupIds.has(op.groupId)) {
          tx.objectStore(stores.outbox).delete(op.id);
        }
      }
      for (const conflict of existingConflicts) {
        if (staleOperationGroupIds.has(conflict.groupId)) {
          tx.objectStore(stores.conflicts).delete(conflict.id);
        }
      }

      // Replace the selected account's unpublished groups as one group-database transaction.
      // Published groups stay untouched and are reconciled against cloud state by the caller.
      await Promise.all([...affectedIds].map(gid => this.purgeGroupEntitiesInTransaction(tx, gid)));
      for (const tombstone of tombstonesToApply) {
        if (!existingTombstones.some(row => row.groupId === tombstone.groupId)) {
          tx.objectStore(stores.groupTombstones).put(tombstone);
        }
      }

      for (const group of groupsToRestore) {
        if (!restoredIdSet.has(group.id)) continue;
        tx.objectStore(stores.groups).put(cloneAndFreeze(group));
      }
      for (const member of snapshot.members || []) {
        if (member && restoredIdSet.has(member.groupId)) {
          tx.objectStore(stores.members).put(cloneAndFreeze(member));
        }
      }
      for (const exp of snapshot.expenses || []) {
        if (exp && restoredIdSet.has(exp.groupId)) {
          tx.objectStore(stores.expenses).put(cloneAndFreeze(exp));
        }
      }
      for (const payer of snapshot.payers || []) {
        if (payer && restoredIdSet.has(payer.groupId)) {
          tx.objectStore(stores.payers).put(cloneAndFreeze(payer));
        }
      }
      for (const split of snapshot.splits || []) {
        if (split && restoredIdSet.has(split.groupId)) {
          tx.objectStore(stores.splits).put(cloneAndFreeze(split));
        }
      }
      for (const settlement of snapshot.settlements || []) {
        if (settlement && restoredIdSet.has(settlement.groupId)) {
          tx.objectStore(stores.settlements).put(cloneAndFreeze(settlement));
        }
      }
      for (const act of snapshot.activity || []) {
        if (act && restoredIdSet.has(act.groupId)) {
          tx.objectStore(stores.activity).put(cloneAndFreeze(act));
        }
      }
      for (const link of snapshot.links || []) {
        if (link && restoredIdSet.has(link.groupId)) {
          tx.objectStore(stores.links).put(cloneAndFreeze(link));
        }
      }
      const restoredOperationIds = new Set((snapshot.recoveryOutbox ?? [])
        .filter(operation => restoredIdSet.has(operation.groupId) && operation.status === 'acknowledged')
        .map(operation => operation.id));
      for (const mapping of snapshot.idempotencyMappings ?? []) {
        if (restoredOperationIds.has(mapping.operationId)) tx.objectStore(stores.idempotency).put(cloneAndFreeze(mapping));
      }

      if (params.restoreId) {
        tx.objectStore(stores.migration).put({
          key: receiptKey, version: 1, status: 'completed', restoreId: params.restoreId, fingerprint,
        });
      }
      await completion;
      for (const gid of restoredGroupIds) {
        resetExpenseSyncCursor(gid);
        if (params.notify !== false) this.notify({ groupId: gid, source: 'local', entityKind: 'group', entityId: gid });
      }
      return { restoredGroupIds, skippedDeletedGroupIds };
    } catch (error) {
      try { tx.abort(); } catch { /* already ended */ }
      await completion.catch(() => {});
      throw classifyError(error);
    }
  }

  async purgeAccountSharedGroupCache(accountKey: string, accountUid: string): Promise<void> {
    if (!accountUid || accountUid === 'user_me' || accountKey !== `account:${accountUid}`) {
      throw new RepositoryStorageError('conflict', 'Account cache cleanup requires a matching authenticated UID.');
    }
    await this.initialize();
    const storeList: StoreName[] = [
      stores.groups, stores.members, stores.expenses, stores.payers, stores.splits,
      stores.settlements, stores.activity, stores.outbox, stores.conflicts, stores.links,
      stores.idempotency, stores.quarantine, stores.remoteOperationHistory,
      stores.deletionJournal, stores.cloudDeleteQueue, stores.groupSyncCheckpoints,
    ];
    const tx = this.createTransaction(storeList, 'readwrite');
    const completion = this.transactionCompletion(tx);

    try {
      const [allGroups, allJournals, allQueue] = await Promise.all([
        requestResult(tx.objectStore(stores.groups).getAll()) as Promise<Group[]>,
        requestResult(tx.objectStore(stores.deletionJournal).getAll()) as Promise<GroupDeletionJournalRecord[]>,
        requestResult(tx.objectStore(stores.cloudDeleteQueue).getAll()) as Promise<CloudDeleteQueueRecord[]>,
      ]);

      const checkpointStore = tx.objectStore(stores.groupSyncCheckpoints);
      const accountCheckpoints = await requestResult(checkpointStore.index('by_account').getAll(accountKey)) as GroupFinancialSyncCheckpoint[];
      for (const checkpoint of accountCheckpoints) checkpointStore.delete([checkpoint.accountKey, checkpoint.groupId]);

      const purgedGroupIds: string[] = [];
      for (const group of allGroups) {
        if (group.publicationState !== 'published') continue;
        const retainedKeys = Object.keys(group.localRetainedBy ?? {});
        const members = await requestResult(tx.objectStore(stores.members).index('by_group').getAll(group.id)) as Member[];
        const belongsToAccount = retainedKeys.includes(accountKey) ||
          group.publicationIntent?.ownerUid === accountUid || members.some(member => member.accountUid === accountUid);
        if (!belongsToAccount && !group.locallyArchivedBy?.[accountKey]) continue;
        const retainedElsewhere = retainedKeys.some(key => key !== accountKey) ||
          members.some(member => member.accountUid && member.accountUid !== accountUid &&
            member.status === 'active' && member.deletedAt === undefined);
        if (belongsToAccount && !retainedElsewhere && !group.isTerminal) {
          await this.purgeGroupEntitiesInTransaction(tx, group.id);
          purgedGroupIds.push(group.id);
        } else {
          const nextRetainedBy = { ...(group.localRetainedBy ?? {}) };
          delete nextRetainedBy[accountKey];
          const nextArchivedBy = group.locallyArchivedBy ? { ...group.locallyArchivedBy } : undefined;
          if (nextArchivedBy) delete nextArchivedBy[accountKey];
          tx.objectStore(stores.groups).put({
            ...group,
            localRetainedBy: nextRetainedBy,
            ...(nextArchivedBy ? { locallyArchivedBy: nextArchivedBy } : {}),
          });
        }
      }

      const pendingCleanup = new Set(allQueue.filter(record => record.accountUid === accountUid).map(record => record.groupId));
      for (const journal of allJournals) {
        if (journal.accountKey === accountKey && !pendingCleanup.has(journal.groupId)) {
          tx.objectStore(stores.deletionJournal).delete([journal.accountKey, journal.groupId]);
        }
      }

      await completion;
      for (const gid of purgedGroupIds) {
        resetExpenseSyncCursor(gid);
        this.notify({ groupId: gid, source: 'local', entityKind: 'group', entityId: gid });
      }
    } catch (error) {
      try { tx.abort(); } catch { /* already ended */ }
      await completion.catch(() => {});
      throw classifyError(error);
    }
  }

  private async getUnresolvedExpenseConflicts(expenseId: string): Promise<RepositoryConflict[]> {
    return this.getUnresolvedEntityConflicts('expense', expenseId);
  }

  private async getUnresolvedEntityConflicts(entityKind: EntityKind, entityId: string): Promise<RepositoryConflict[]> {
    await this.initialize();
    const tx = this.createTransaction([stores.conflicts], 'readonly');
    const request = tx.objectStore(stores.conflicts).index('by_entity_created').getAll(
      IDBKeyRange.bound([entityKind, entityId, 0, ''], [entityKind, entityId, Number.MAX_SAFE_INTEGER, '\\uffff']),
    );
    const rows = await requestResult(request) as RepositoryConflict[];
    await this.transactionCompletion(tx);
    return rows.filter((conflict) => !conflict.resolvedAt).sort((a, b) => a.id.localeCompare(b.id));
  }

  async reviewAdoptedConflict(id: string, reapply: boolean, actor: ActorContext): Promise<void> {
    const conflict = await this.getById<RepositoryConflict>(stores.conflicts, id);
    if (!conflict?.adoptedSharedHead || conflict.resolvedAt) return;
    const { groupId, entityId, entityKind } = conflict;
    const draft = conflict.localValue as ExpenseDetails & { entity?: Expense };
    const original = entityKind === 'expense' ? (draft.entity ?? draft.expense) : conflict.localValue as Settlement;
    const uid = actor.authenticatedUploaderUid ?? actor.localIdentityId;
    if (!original || (original.provenance.authenticatedUploaderUid ?? original.provenance.localIdentityId) !== uid) {
      throw new RepositoryStorageError('conflict', 'Only the local draft author can review this change.');
    }
    let resolutionOperationId: string | undefined;
    if (reapply) {
      const group = await this.getGroup(groupId);
      const tx = this.createTransaction([stores.members], 'readonly');
      const [members] = await Promise.all([
        requestResult(tx.objectStore(stores.members).index('by_group').getAll(groupId)) as Promise<Member[]>,
        this.transactionCompletion(tx),
      ]);
      const intent = group?.publicationIntent;
      const self = members.filter(member => member.status === 'active' && member.deletedAt === undefined &&
        (intent?.creatorMemberId === member.id ? intent.ownerUid : member.accountUid) === uid);
      if (!group || group.deletedAt !== undefined || self.length !== 1) {
        throw new RepositoryStorageError('conflict', 'You do not have permission to reapply this draft.');
      }
      const expectedFinancialHead = conflict.sourceOperationIds?.remote[0];
      if (!expectedFinancialHead) throw new RepositoryStorageError('conflict', 'The accepted shared head is unavailable.');
      const nextActor = { ...actor, expectedFinancialHead };
      if (entityKind === 'expense') {
        const expense = original as Expense;
        if (expense.deletedAt !== undefined) {
          resolutionOperationId = (await this.deleteExpense(entityId, nextActor)).causalHeadOperationIds[0];
        } else {
          const updated = await this.updateExpense(entityId, {
          title: expense.title, amountPaise: expense.amountPaise, currency: expense.currency,
          splitMode: expense.splitMode, date: expense.date, description: expense.description, categoryId: expense.categoryId,
          }, draft.payers, draft.splits, nextActor);
          resolutionOperationId = updated.expense.causalHeadOperationIds[0];
        }
      } else if (entityKind === 'settlement') {
        const settlement = original as Settlement;
        if (settlement.deletedAt !== undefined) {
          resolutionOperationId = (await this.deleteSettlement(entityId, nextActor)).causalHeadOperationIds[0];
        } else {
          resolutionOperationId = (await this.updateSettlement(entityId, {
          amountPaise: settlement.amountPaise, status: settlement.status, confirmedAt: settlement.confirmedAt,
          rejectedAt: settlement.rejectedAt, reversedAt: settlement.reversedAt,
          }, nextActor)).causalHeadOperationIds[0];
        }
      }
    }
    const tx = this.createTransaction([stores.conflicts]);
    tx.objectStore(stores.conflicts).put({ ...conflict, resolvedAt: this.clockNow(),
      resolutionChoice: reapply ? 'keep_local' : 'accept_remote', resolutionOperationId });
    await this.transactionCompletion(tx);
    this.notify({ groupId, entityId, entityKind: 'conflict', source: 'local' });
  }

  async resolveConflict(id: string, resolution: ConflictResolution): Promise<RepositoryConflict> {
    if (resolution.choice !== 'keep_local' && resolution.choice !== 'accept_remote' && resolution.choice !== 'merged') {
      throw new RepositoryStorageError('unknown', 'An explicit conflict resolution choice is required.');
    }
    const { current: mapKey, legacy: legacyMapKey } = mutationIdempotencyKeys(resolution.actor);
    const logicalHash = mapKey ? await hashPayload({
      conflictId: id, choice: resolution.choice, expectedRevision: resolution.expectedRevision,
      value: resolution.choice === 'merged' ? resolution.value : undefined,
    }) : undefined;
    if (mapKey && logicalHash) {
      const previousRequest = await this.getById<IdempotencyMapping>(stores.idempotency, mapKey);
      if (previousRequest) {
        if (previousRequest.payloadHash !== logicalHash) throw new RepositoryStorageError('conflict', 'Idempotency key was already used with a different resolution.');
        return previousRequest.resultSnapshot as RepositoryConflict;
      }
    }
    const initialConflict = await this.getById<RepositoryConflict>(stores.conflicts, id);
    const rawUnresolved = initialConflict
      ? (initialConflict.entityKind === 'expense'
        ? await this.getUnresolvedExpenseConflicts(initialConflict.entityId)
        : await this.getUnresolvedEntityConflicts(initialConflict.entityKind, initialConflict.entityId))
      : [];
    const unresolvedConflicts = initialConflict
      ? rawUnresolved.filter(c => c.groupId === initialConflict.groupId)
      : [];
    const conflict = unresolvedConflicts.find((candidate) => candidate.id === id);
    if (!conflict) throw new RepositoryStorageError('unknown', 'Conflict is missing or already resolved.');
    if (conflict.entityKind !== 'expense') {
      return this.resolveNonExpenseConflict(id, conflict, unresolvedConflicts, resolution, mapKey, logicalHash);
    }
    const current = await this.getById<Expense>(stores.expenses, conflict.entityId);
    if (!current || current.revision !== resolution.expectedRevision) throw new RepositoryStorageError('conflict', 'Expense revision changed; reload both branches before resolving.');
    const currentDetails = await this.getExpenseDetails(current.id);
    if (!currentDetails) throw new RepositoryStorageError('unknown', 'Current expense version is unavailable.');
    const toDetails = (value: unknown): ExpenseDetails | undefined => {
      if (!value || typeof value !== 'object') return undefined;
      const branch = value as { entity?: Expense; expense?: Expense; payers?: ExpensePayer[]; splits?: ExpenseSplit[] };
      const expense = branch.entity ?? branch.expense;
      return expense && Array.isArray(branch.payers) && Array.isArray(branch.splits)
        ? { expense, payers: branch.payers, splits: branch.splits } : undefined;
    };
    const chosen = resolution.choice === 'keep_local'
      ? currentDetails
      : resolution.choice === 'accept_remote'
        ? toDetails(conflict.remoteValue)
        : resolution.value;
    if (!chosen) throw new RepositoryStorageError('conflict', 'The stored remote branch is incomplete and cannot be safely accepted.');
    if (resolution.choice === 'accept_remote') {
      if (chosen.expense.snapshotHashVersion !== 2 || typeof chosen.expense.payloadHash !== 'string') {
        throw new RepositoryStorageError('conflict', 'Only a version-2 integrity-verified remote snapshot can be accepted.');
      }
      const claimedRemoteHash = chosen.expense.payloadHash;
      if (await hashExpenseSnapshot(chosen) !== claimedRemoteHash) {
        throw new RepositoryStorageError('conflict', 'Remote conflict snapshot failed its original version-2 integrity check.');
      }
    }
    this.validateExpenseSnapshot(chosen);
    if (chosen.expense.id !== current.id || chosen.expense.groupId !== current.groupId) {
      throw new RepositoryStorageError('conflict', 'Resolution must retain the conflicted expense and group IDs.');
    }
    await this.requireMembers(current.groupId, [...chosen.payers, ...chosen.splits].map((row) => row.memberId));

    const now = resolution.actor.createdAt ?? Date.now();
    const operationId = newId();
    const groupId = current.groupId;
    const provenance: Provenance = {
      kind: 'local', localIdentityId: resolution.actor.localIdentityId, deviceId: resolution.actor.deviceId,
      actorMemberId: resolution.actor.actorMemberId, authenticatedUploaderUid: resolution.actor.authenticatedUploaderUid,
    };
    const payers = chosen.payers.map((row) => ({ ...row }));
    const splits = chosen.splits.map((row) => ({ ...row }));
    const base = {
      ...chosen.expense, id: current.id, groupId, revision: current.revision + 1,
      localRevision: current.localRevision + 1, updatedAt: now, syncStatus: 'pending' as const, provenance,
      causalAncestorOperationIds: [...new Set([...(current.causalAncestorOperationIds ?? []), ...current.causalHeadOperationIds, ...unresolvedConflicts.flatMap((item) => item.operationIds)])],
      causalHeadOperationIds: [operationId], snapshotHashVersion: 2 as const,
    };
    const dependencyOperationIds = await this.getDependencyHeads(groupId, [...payers, ...splits].map((row) => row.memberId));
    const payloadHash = await hashExpenseSnapshot({ expense: base as Expense, payers, splits });
    const resolvedExpense = { ...base, payloadHash } as Expense;
    const completeSnapshot = { expense: resolvedExpense, payers, splits };
    const operation: OutboxOperation = {
      id: operationId, groupId, entityKind: 'expense', entityId: current.id, operationKind: 'expense.resolve_conflict',
      parentOperationIds: [...new Set([...current.causalHeadOperationIds, ...unresolvedConflicts.flatMap((item) => item.operationIds), ...unresolvedConflicts.flatMap((item) => [...(item.sourceOperationIds?.local ?? []), ...(item.sourceOperationIds?.remote ?? [])])])],
      dependencyOperationIds: [...new Set([...(await this.existingOutboxIds(current.causalHeadOperationIds)), ...dependencyOperationIds])],
      baseRevision: current.revision, resultRevision: resolvedExpense.revision,
      actorMemberId: resolution.actor.actorMemberId, authenticatedUploaderUid: resolution.actor.authenticatedUploaderUid,
      localIdentityId: resolution.actor.localIdentityId, deviceId: resolution.actor.deviceId,
      createdAt: now, payloadHash,
      payload: { conflictId: id, includedConflictIds: unresolvedConflicts.map((item) => item.id), sourceOperationIds: [...new Set(unresolvedConflicts.flatMap((item) => item.operationIds))], conflictBranches: unresolvedConflicts.map((item) => ({ id: item.id, localValue: item.localValue, remoteValue: item.remoteValue, operationIds: item.operationIds, sourceOperationIds: item.sourceOperationIds })), choice: resolution.choice, ...completeSnapshot },
      status: 'pending', attemptCount: 0,
    };
    const activity: Activity = {
      id: operationId, groupId, operationId, actorMemberId: resolution.actor.actorMemberId,
      localIdentityId: resolution.actor.localIdentityId, deviceId: resolution.actor.deviceId,
      type: 'expense_conflict_resolved', entityKind: 'expense', entityId: current.id,
      description: `expense conflict resolved (${resolution.choice})`, createdAt: now, source: 'local',
      metadata: { conflictId: id, includedConflictIds: unresolvedConflicts.map((item) => item.id), sourceOperationIds: [...new Set(unresolvedConflicts.flatMap((item) => item.operationIds))], choice: resolution.choice },
    };
    const hasV7Stores = this.hasDeletionStores();
    const storeNames: StoreName[] = [
      stores.conflicts, stores.expenses, stores.payers, stores.splits, stores.activity,
      stores.outbox, stores.groups, stores.members,
      ...(hasV7Stores ? [stores.deletionJournal, stores.groupTombstones] : []),
    ];
    if (mapKey) storeNames.push(stores.idempotency);
    const tx = this.createTransaction(storeNames);
    let result: RepositoryConflict | undefined;
    let keyError: RepositoryStorageError | undefined;
    const commit = () => {
      const conflictsRequest = tx.objectStore(stores.conflicts).index('by_entity_created').getAll(
        IDBKeyRange.bound(['expense', current.id, 0, ''], ['expense', current.id, Number.MAX_SAFE_INTEGER, '\\uffff']),
      );
      const groupReq = tx.objectStore(stores.groups).get(groupId);
      const journalReq = hasV7Stores ? tx.objectStore(stores.deletionJournal).get([this.activeAccountKey, groupId]) : undefined;
      const tombReq = hasV7Stores ? tx.objectStore(stores.groupTombstones).get([this.activeAccountKey, groupId]) : undefined;
      let barrierReads = 0;
      const requiredReads = hasV7Stores ? 4 : 2;
      const onBarrier = () => {
        if (++barrierReads < requiredReads) return;
        const activeJournal = journalReq?.result as GroupDeletionJournalRecord | undefined;
        const activeTomb = tombReq?.result as GroupTombstoneRecord | undefined;
        const currentGroup = groupReq.result as Group | undefined;
        if (activeJournal?.status === 'in_progress' || (activeTomb && activeTomb.clearedAt === undefined)) {
          keyError = new RepositoryStorageError('conflict', 'Group deletion is in progress or finalized; concurrent mutations are blocked.');
          try { tx.abort(); } catch { /* already aborting */ }
          return;
        }
        if (isGroupFrozenOrTerminal(currentGroup)) {
          keyError = new RepositoryStorageError('conflict', 'This group is financially frozen for deletion consensus or terminated; mutations are blocked.');
          try { tx.abort(); } catch { /* already aborting */ }
          return;
        }
        const currentUnresolved = (conflictsRequest.result as RepositoryConflict[]).filter((item) => !item.resolvedAt).sort((a, b) => a.id.localeCompare(b.id));
        if (stableStringify(currentUnresolved) !== stableStringify(unresolvedConflicts)) {
          keyError = new RepositoryStorageError('conflict', 'The set of unresolved expense conflicts changed; reload and resolve every branch together.');
          try { tx.abort(); } catch { /* already aborting */ }
          return;
        }
        const latestConflict = currentUnresolved.find((item) => item.id === id);
        const expenseRequest = tx.objectStore(stores.expenses).get(current.id);
        expenseRequest.onsuccess = () => {
          const latest = expenseRequest.result as Expense | undefined;
          if (!latestConflict || latestConflict.resolvedAt || !latest || latest.revision !== resolution.expectedRevision || latest.payloadHash !== current.payloadHash) {
            keyError = new RepositoryStorageError('conflict', 'Conflict or expense revision changed before resolution committed.');
            return;
          }
          this.validateExpenseInTransaction(tx, { expense: resolvedExpense, payers, splits }, (validationError) => {
            if (validationError) { keyError = validationError as RepositoryStorageError; try { tx.abort(); } catch { /* already aborting */ } return; }
            try {
            tx.objectStore(stores.expenses).put(resolvedExpense);
            this.faultInjector?.('after_entity');
            for (const storeName of [stores.payers, stores.splits]) {
              const request = tx.objectStore(storeName).index('by_expense').openCursor(current.id);
              request.onsuccess = () => {
                const cursor = request.result;
                if (cursor) { cursor.delete(); cursor.continue(); }
                else {
                  const rows = storeName === stores.payers ? payers : splits;
                  for (const row of rows) tx.objectStore(storeName).put(row);
                }
              };
            }
            this.faultInjector?.('after_children');
            tx.objectStore(stores.activity).put(activity);
            this.faultInjector?.('after_activity');
            this.faultInjector?.('before_outbox');
            tx.objectStore(stores.outbox).put(operation);
            for (const included of currentUnresolved) {
              tx.objectStore(stores.conflicts).put({
                ...included, resolvedAt: now, resolutionChoice: resolution.choice, resolutionOperationId: operationId,
              });
            }
            const resolved = {
              ...latestConflict!, resolvedAt: now, resolutionChoice: resolution.choice,
              resolutionOperationId: operationId,
            };
            if (mapKey && logicalHash) tx.objectStore(stores.idempotency).put({
              key: mapKey, payloadHash: logicalHash, operationId, resultSnapshot: resolved, createdAt: now,
              entityKind: 'expense', entityId: current.id,
              localIdentityId: resolution.actor.localIdentityId, deviceId: resolution.actor.deviceId,
              actorMemberId: resolution.actor.actorMemberId, authenticatedUploaderUid: resolution.actor.authenticatedUploaderUid,
            } satisfies IdempotencyMapping);
            result = resolved;
            } catch { try { tx.abort(); } catch { /* abort already requested */ } }
          });
        };
      };
      conflictsRequest.onsuccess = onBarrier;
      groupReq.onsuccess = onBarrier;
      if (journalReq) journalReq.onsuccess = onBarrier;
      if (tombReq) tombReq.onsuccess = onBarrier;
    };
    if (mapKey) {
      const useMapping = (mapping: IdempotencyMapping | undefined, requireActorMatch: boolean) => {
        if (!mapping || (requireActorMatch && !mappingBelongsToActor(mapping, resolution.actor))) return false;
        const mappedConflict = mapping.resultSnapshot as RepositoryConflict;
        if ((mapping.entityKind && mapping.entityKind !== 'expense') ||
          (mapping.entityId ?? mappedConflict?.entityId) !== current.id) {
          keyError = new RepositoryStorageError('conflict', 'Idempotency key belongs to a different expense conflict.');
        } else if (mapping.payloadHash !== logicalHash) {
          keyError = new RepositoryStorageError('conflict', 'Idempotency key was already used with a different resolution.');
        } else result = mappedConflict;
        return true;
      };
      const recoverPriorMemberMapping = () => {
        const allRequest = tx.objectStore(stores.idempotency).getAll();
        allRequest.onsuccess = () => {
          const prior = (allRequest.result as IdempotencyMapping[]).find((item) =>
            isPriorMemberScopedKey(item.key, resolution.actor) && mappingBelongsToActor(item, resolution.actor));
          if (prior) useMapping(prior, true);
          else commit();
        };
      };
      const request = tx.objectStore(stores.idempotency).get(mapKey);
      request.onsuccess = () => {
        if (useMapping(request.result as IdempotencyMapping | undefined, false)) return;
        if (!legacyMapKey) { recoverPriorMemberMapping(); return; }
        const legacyRequest = tx.objectStore(stores.idempotency).get(legacyMapKey);
        legacyRequest.onsuccess = () => {
          const legacy = legacyRequest.result as IdempotencyMapping | undefined;
          if (!legacy) { recoverPriorMemberMapping(); return; }
          const operationRequest = tx.objectStore(stores.outbox).get(legacy.operationId);
          operationRequest.onsuccess = () => {
            const operation = operationRequest.result as OutboxOperation | undefined;
            if (outboxOperationBelongsToActor(operation, resolution.actor)) useMapping(legacy, false);
            else recoverPriorMemberMapping();
          };
        };
      };
    } else commit();
    try { await this.transactionCompletion(tx); } catch (error) { if (keyError) throw keyError; throw error; }
    if (keyError) throw keyError;
    if (!result) throw new RepositoryStorageError('transaction_aborted', 'Conflict resolution did not commit.');
    if (!mapKey || result.resolutionOperationId === operationId) this.notify({ groupId, source: 'local', entityKind: 'expense', entityId: current.id });
    return result;
  }

  private async resolveNonExpenseConflict(
    id: string,
    conflict: RepositoryConflict,
    unresolvedConflicts: RepositoryConflict[],
    resolution: ConflictResolution,
    mapKey?: string,
    logicalHash?: string,
  ): Promise<RepositoryConflict> {
    if (conflict.entityKind !== 'settlement' && conflict.entityKind !== 'member' && conflict.entityKind !== 'group') {
      throw new RepositoryStorageError('unknown', `Unsupported conflict entity kind: ${conflict.entityKind}.`);
    }
    if (resolution.choice === 'merged') {
      throw new RepositoryStorageError('unknown', `Custom merge is only supported for expenses; choose keep_local or accept_remote for ${conflict.entityKind} conflicts.`);
    }
    const entityKind = conflict.entityKind;
    const entityStore = this.storeForEntityKind(entityKind);
    const key: IDBValidKey = entityKind === 'member' ? [conflict.groupId, conflict.entityId] : conflict.entityId;
    const current = await this.getById<Group | Member | Settlement>(entityStore, key);
    if (!current || current.revision !== resolution.expectedRevision) {
      throw new RepositoryStorageError('conflict', `${entityKind} revision changed; reload both branches before resolving.`);
    }
    const remoteBranchRaw = (conflict.remoteValue as { entity?: Group | Member | Settlement })?.entity ?? conflict.remoteValue;
    const remoteBranch = remoteBranchRaw && typeof remoteBranchRaw === 'object' ? remoteBranchRaw as Group | Member | Settlement : undefined;
    if (resolution.choice === 'accept_remote' && !remoteBranch) {
      throw new RepositoryStorageError('conflict', 'The stored remote branch is incomplete and cannot be safely accepted.');
    }
    if (resolution.choice === 'accept_remote' && remoteBranch && typeof remoteBranch.payloadHash === 'string') {
      if (entityKind === 'settlement' && await hashSettlementSnapshot(remoteBranch as Settlement) !== remoteBranch.payloadHash) {
        throw new RepositoryStorageError('conflict', 'Remote settlement snapshot failed integrity verification.');
      }
      if (entityKind === 'member') {
        const m = remoteBranch as Member;
        const ok = await hashMemberSnapshot(m) === m.payloadHash ||
          await hashMemberSnapshot({ ...m, status: 'pending', accountUid: null }) === m.payloadHash;
        if (!ok) {
          throw new RepositoryStorageError('conflict', 'Remote member snapshot failed integrity verification.');
        }
      }
    }

    const now = resolution.actor.createdAt ?? Date.now();
    const groupId = conflict.groupId;
    const operationId = newId();
    const provenance: Provenance = {
      kind: 'local', localIdentityId: resolution.actor.localIdentityId, deviceId: resolution.actor.deviceId,
      actorMemberId: resolution.actor.actorMemberId, authenticatedUploaderUid: resolution.actor.authenticatedUploaderUid,
    };

    const maxRemoteRevision = Math.max(
      current.revision,
      ...unresolvedConflicts.map(item => item.revisions?.remote ?? 0).filter(n => Number.isSafeInteger(n)),
      remoteBranch?.revision ?? 0,
    );
    let nextEntity: Group | Member | Settlement;
    let operation: OutboxOperation | undefined;

    if (resolution.choice === 'accept_remote' && remoteBranch) {
      nextEntity = {
        ...remoteBranch,
        syncStatus: 'synced',
        lastSyncedRevision: remoteBranch.revision,
        ...(remoteBranch.payloadHash ? { lastSyncedHash: remoteBranch.payloadHash } : {}),
      } as Group | Member | Settlement;
    } else {
      const baseRevision = maxRemoteRevision;
      const resultRevision = baseRevision + 1;
      const draft = {
        ...current,
        revision: resultRevision,
        localRevision: current.localRevision + 1,
        updatedAt: now,
        syncStatus: 'pending' as const,
        provenance,
        causalAncestorOperationIds: [
          ...new Set([
            ...(current.causalAncestorOperationIds ?? []),
            ...current.causalHeadOperationIds,
            ...unresolvedConflicts.flatMap(item => item.operationIds),
          ]),
        ],
        causalHeadOperationIds: [operationId],
      };
      const payloadHash = entityKind === 'settlement'
        ? await hashSettlementSnapshot(draft as Settlement)
        : entityKind === 'member'
          ? await hashMemberSnapshot(draft as Member)
          : await hashPayload({ entity: { ...draft, causalHeadOperationIds: current.causalHeadOperationIds } });
      nextEntity = { ...draft, payloadHash } as Group | Member | Settlement;
      const operationKind: OutboxOperation['operationKind'] =
        entityKind === 'settlement'
          ? (nextEntity.deletedAt !== undefined ? 'settlement.delete' : 'settlement.update')
          : entityKind === 'member'
            ? (nextEntity.deletedAt !== undefined ? 'member.delete' : 'member.update')
            : 'group.update';
      const parentOperationIds = [
        ...new Set([
          ...current.causalHeadOperationIds,
          ...unresolvedConflicts.flatMap(item => item.operationIds),
          ...unresolvedConflicts.flatMap(item => [...(item.sourceOperationIds?.local ?? []), ...(item.sourceOperationIds?.remote ?? [])]),
        ]),
      ];
      operation = {
        id: operationId,
        groupId,
        entityKind,
        entityId: conflict.entityId,
        operationKind,
        parentOperationIds,
        dependencyOperationIds: await this.existingOutboxIds(current.causalHeadOperationIds),
        baseRevision,
        resultRevision,
        actorMemberId: resolution.actor.actorMemberId,
        authenticatedUploaderUid: resolution.actor.authenticatedUploaderUid,
        localIdentityId: resolution.actor.localIdentityId,
        deviceId: resolution.actor.deviceId,
        createdAt: now,
        payloadHash,
        payload: { entity: nextEntity, conflictId: id, choice: resolution.choice },
        status: 'pending',
        attemptCount: 0,
      };
    }

    const activity: Activity = {
      id: operationId,
      groupId,
      operationId,
      actorMemberId: resolution.actor.actorMemberId,
      localIdentityId: resolution.actor.localIdentityId,
      deviceId: resolution.actor.deviceId,
      type: `${entityKind}_conflict_resolved`,
      entityKind,
      entityId: conflict.entityId,
      description: `${entityKind} conflict resolved (${resolution.choice})`,
      createdAt: now,
      source: 'local',
      metadata: {
        conflictId: id,
        includedConflictIds: unresolvedConflicts.map(item => item.id),
        choice: resolution.choice,
      },
    };

    const hasV7Stores = this.hasDeletionStores();
    const storeNames: StoreName[] = [
      entityStore, stores.conflicts, stores.activity, stores.outbox, stores.groups,
      ...(hasV7Stores ? [stores.deletionJournal, stores.groupTombstones] : []),
    ];
    if (mapKey) storeNames.push(stores.idempotency);
    const tx = this.createTransaction([...new Set(storeNames)]);
    let result: RepositoryConflict | undefined;
    let keyError: RepositoryStorageError | undefined;

    const conflictsReq = tx.objectStore(stores.conflicts).index('by_entity_created').getAll(
      IDBKeyRange.bound([entityKind, conflict.entityId, 0, ''], [entityKind, conflict.entityId, Number.MAX_SAFE_INTEGER, '\\uffff']),
    );
    const groupReq = tx.objectStore(stores.groups).get(groupId);
    const entityReq = tx.objectStore(entityStore).get(key);
    const journalReq = hasV7Stores ? tx.objectStore(stores.deletionJournal).get([this.activeAccountKey, groupId]) : undefined;
    const tombReq = hasV7Stores ? tx.objectStore(stores.groupTombstones).get([this.activeAccountKey, groupId]) : undefined;
    let reads = 0;
    const needed = 3 + (hasV7Stores ? 2 : 0);
    const onBarrier = () => {
      if (++reads < needed) return;
      const activeJournal = journalReq?.result as GroupDeletionJournalRecord | undefined;
      const activeTomb = tombReq?.result as GroupTombstoneRecord | undefined;
      const currentGroup = groupReq.result as Group | undefined;
      if (activeJournal?.status === 'in_progress' || (activeTomb && activeTomb.clearedAt === undefined)) {
        keyError = new RepositoryStorageError('conflict', 'Group deletion is in progress or finalized; concurrent mutations are blocked.');
        try { tx.abort(); } catch {}
        return;
      }
      if (isGroupFrozenOrTerminal(currentGroup)) {
        keyError = new RepositoryStorageError('conflict', 'This group is financially frozen or terminated; mutations are blocked.');
        try { tx.abort(); } catch {}
        return;
      }
      const currentUnresolved = (conflictsReq.result as RepositoryConflict[])
        .filter(item => !item.resolvedAt && item.groupId === groupId)
        .sort((a, b) => a.id.localeCompare(b.id));
      if (stableStringify(currentUnresolved) !== stableStringify(unresolvedConflicts)) {
        keyError = new RepositoryStorageError('conflict', `The set of unresolved ${entityKind} conflicts changed; reload and try again.`);
        try { tx.abort(); } catch {}
        return;
      }
      const latest = entityReq.result as (Group | Member | Settlement) | undefined;
      if (!latest || latest.revision !== resolution.expectedRevision) {
        keyError = new RepositoryStorageError('conflict', `${entityKind} revision changed before resolution committed.`);
        try { tx.abort(); } catch {}
        return;
      }
      if (resolution.choice === 'accept_remote') {
        const pendingLocalOps = unresolvedConflicts.flatMap(c => c.sourceOperationIds?.local ?? []);
        if (pendingLocalOps.length > 0) {
          this.retireFinancialBranch(tx, { groupId, entityKind, entityId: conflict.entityId }, pendingLocalOps, 'conflict-resolved-accept-remote');
        }
      }
      const savedEntity = entityKind === 'group' && latest
        ? {
            ...nextEntity,
            publicationState: (latest as Group).publicationState,
            publicationIntent: (latest as Group).publicationIntent,
          }
        : nextEntity;
      tx.objectStore(entityStore).put(savedEntity);
      tx.objectStore(stores.activity).put(activity);
      if (operation) tx.objectStore(stores.outbox).put(operation);
      for (const included of currentUnresolved) {
        tx.objectStore(stores.conflicts).put({
          ...included,
          resolvedAt: now,
          resolutionChoice: resolution.choice,
          resolutionOperationId: operationId,
        });
      }
      const latestConflict = currentUnresolved.find(item => item.id === id)!;
      result = {
        ...latestConflict,
        resolvedAt: now,
        resolutionChoice: resolution.choice,
        resolutionOperationId: operationId,
      };
      if (mapKey && logicalHash) {
        tx.objectStore(stores.idempotency).put({
          key: mapKey, payloadHash: logicalHash, operationId, resultSnapshot: result, createdAt: now,
          entityKind, entityId: conflict.entityId,
          localIdentityId: resolution.actor.localIdentityId, deviceId: resolution.actor.deviceId,
          actorMemberId: resolution.actor.actorMemberId, authenticatedUploaderUid: resolution.actor.authenticatedUploaderUid,
        } satisfies IdempotencyMapping);
      }
    };
    conflictsReq.onsuccess = onBarrier;
    groupReq.onsuccess = onBarrier;
    entityReq.onsuccess = onBarrier;
    if (journalReq) journalReq.onsuccess = onBarrier;
    if (tombReq) tombReq.onsuccess = onBarrier;
    try { await this.transactionCompletion(tx); } catch (error) { if (keyError) throw keyError; throw error; }
    if (keyError) throw keyError;
    if (!result) throw new RepositoryStorageError('transaction_aborted', 'Conflict resolution did not commit.');
    this.notify({ groupId, source: 'local', entityKind, entityId: conflict.entityId });
    return result;
  }

  private async updateEntity<T extends TrackedEntity>(
    store: StoreName, kind: EntityKind, id: string, operation: OutboxOperation['operationKind'],
    patch: Record<string, unknown>, actor: ActorContext, activityType: string,
    extra?: { children?: { payers: ExpensePayer[]; splits: ExpenseSplit[] }; oldChildIds?: string[]; childrenStores?: StoreName[]; requestPayload?: unknown; groupId?: string },
  ): Promise<T> {
    const current = await this.getById<T>(store, kind === 'member' ? [extra!.groupId!, id] : id);
    if (!current || current.deletedAt) throw new RepositoryStorageError('unknown', `${kind} does not exist or is deleted.`);
    const groupId = kind === 'group' ? current.id : (current as Exclude<TrackedEntity, Group>).groupId;
    const input = { ...current, ...patch, id: current.id, groupId, updatedAt: actor.createdAt ?? Date.now() } as unknown as WriteInput;
    return this.commitEntity({
      kind, operation, store, input, actor, activityType, expected: current,
      children: extra?.children, oldChildIds: extra?.oldChildIds, childrenStores: extra?.childrenStores, requestPayload: extra?.requestPayload ?? patch,
    }) as Promise<T>;
  }

  private async softDelete<T extends TrackedEntity>(store: StoreName, kind: EntityKind, id: string, operation: OutboxOperation['operationKind'], actor: ActorContext, activityType: string, memberGroupId?: string): Promise<T> {
    const current = await this.getById<T>(store, kind === 'member' ? [memberGroupId!, id] : id);
    if (!current || (current.deletedAt !== undefined && (kind === 'expense' || kind === 'settlement'))) {
      throw new RepositoryStorageError('unknown', `${kind} does not exist or is deleted.`);
    }
    const now = actor.createdAt ?? Date.now();
    const input = { ...current, deletedAt: now, updatedAt: now, ...(kind === 'member' ? { status: 'removed' } : {}) } as unknown as WriteInput;
    const details = kind === 'expense' ? await this.getExpenseDetails(id) : undefined;
    return this.commitEntity({
      kind, operation, store, input, actor, activityType, expected: current,
      previousExpense: details,
      children: details ? { payers: details.payers, splits: details.splits } : undefined,
      childrenStores: details ? [stores.payers, stores.splits] : undefined,
      requestPayload: { id },
    }) as Promise<T>;
  }

  private async commitEntity(args: {
    kind: EntityKind; operation: OutboxOperation['operationKind']; store: StoreName; input: WriteInput;
    actor: ActorContext; activityType: string; expected?: TrackedEntity;
    children?: { payers: ExpensePayer[]; splits: ExpenseSplit[] }; oldChildIds?: string[];
    childrenStores?: StoreName[]; requestPayload?: unknown; legacyRequestPayload?: unknown; dependencyOperationIds?: string[];
    previousExpense?: ExpenseDetails;
  }): Promise<TrackedEntity> {
    await this.initialize();
    const now = args.actor.createdAt ?? Date.now();
    const operationId = newId();
    const previous = args.expected;
    if (args.actor.expectedFinancialHead && !previous?.causalHeadOperationIds.includes(args.actor.expectedFinancialHead)) {
      throw new RepositoryStorageError('conflict', 'The shared version changed again. Review the latest record before reapplying.');
    }
    const groupId = args.kind === 'group' ? args.input.id : args.input.groupId;
    const provenance: Provenance = (args.kind === 'group' ? previous?.provenance : undefined) ?? {
      kind: 'local', localIdentityId: args.actor.localIdentityId, deviceId: args.actor.deviceId,
      actorMemberId: args.actor.actorMemberId, authenticatedUploaderUid: args.actor.authenticatedUploaderUid,
    };
    const baseRevision = previous?.revision ?? 0;
    const draft = { ...args.input, id: args.input.id, ...(args.kind === 'group' ? {} : { groupId }), updatedAt: args.input.updatedAt ?? now };
    const entity = {
      ...draft, revision: baseRevision + 1, localRevision: (previous?.localRevision ?? 0) + 1,
      lastSyncedRevision: previous?.lastSyncedRevision, payloadHash: undefined as string | undefined,
      lastSyncedHash: previous?.lastSyncedHash,
      causalAncestorOperationIds: [...new Set([...(previous?.causalAncestorOperationIds ?? []), ...(previous?.causalHeadOperationIds ?? [])])],
      causalHeadOperationIds: [operationId], syncStatus: 'pending' as const, provenance,
      ...(args.kind === 'expense' ? { snapshotHashVersion: 2 as const } : {}),
    } as unknown as TrackedEntity;
    const payloadHash = args.kind === 'expense'
      ? await hashExpenseSnapshot({ expense: entity as Expense, payers: args.children!.payers, splits: args.children!.splits })
      : args.kind === 'settlement' ? await hashSettlementSnapshot(entity as Settlement)
      : args.kind === 'member' ? await hashMemberSnapshot(entity as Member)
      : await hashPayload({ entity: { ...entity, causalHeadOperationIds: previous?.causalHeadOperationIds ?? [] }, ...(args.children ?? {}) });
    const tracked = { ...entity, payloadHash } as TrackedEntity;
    const payload = { entity: tracked, ...(args.children ?? {}) };
    const activity: Activity = {
      id: operationId, groupId, operationId, actorMemberId: args.actor.actorMemberId,
      localIdentityId: args.actor.localIdentityId, deviceId: args.actor.deviceId,
      type: args.activityType, entityKind: args.kind, entityId: args.input.id,
      description: args.activityType.replaceAll('_', ' '), createdAt: now, source: 'local',
    };
    const operation: OutboxOperation = {
      id: operationId, groupId, entityKind: args.kind, entityId: args.input.id, operationKind: args.operation,
      parentOperationIds: previous?.causalHeadOperationIds ?? [], dependencyOperationIds: [...new Set([...(await this.existingOutboxIds(previous?.causalHeadOperationIds ?? [])), ...(args.dependencyOperationIds ?? [])])], baseRevision, resultRevision: tracked.revision,
      actorMemberId: args.actor.actorMemberId, authenticatedUploaderUid: args.actor.authenticatedUploaderUid,
      localIdentityId: args.actor.localIdentityId, deviceId: args.actor.deviceId,
      createdAt: now, payloadHash, payload, status: 'pending', attemptCount: 0,
      ...(args.previousExpense ? { previousExpense: args.previousExpense } : {}),
      ...(args.kind === 'settlement' && previous ? { previousSettlement: previous as Settlement } : {}),
      ...((args.operation === 'member.delete' || args.operation === 'group.leave') && previous
        ? { previousMember: previous as Member } : {}),
      ...(args.actor.groupPaymentIntent ? { groupPaymentIntent: args.actor.groupPaymentIntent } : {}),
    };
    const { current: mapKey, legacy: legacyMapKey } = mutationIdempotencyKeys(args.actor);
    const logicalHash = mapKey ? await hashPayload({
      entityKind: args.kind, entityId: args.input.id, operation: args.operation,
      request: args.requestPayload ?? { input: args.input, children: args.children },
    }) : undefined;
    const legacyLogicalHash = mapKey ? await hashPayload({
      operation: args.operation,
      request: args.legacyRequestPayload ?? args.requestPayload ?? { input: args.input, children: args.children },
    }) : undefined;
    const hasV7Stores = this.hasDeletionStores();
    const names: StoreName[] = [args.store, stores.activity, stores.outbox, stores.conflicts,
      ...(hasV7Stores ? [stores.deletionJournal, stores.groupTombstones] : []),
      ...(args.childrenStores ?? []),
      ...((args.operation !== 'group.create' && args.kind !== 'personal_finance_link') ? [stores.groups] : []),
      ...((args.kind === 'expense' && args.children) || args.kind === 'settlement' || args.kind === 'member'
        ? [stores.groups, stores.members, stores.expenses, stores.payers, stores.splits, stores.settlements]
        : [])];
    if (mapKey) names.push(stores.idempotency);
    const tx = this.createTransaction([...new Set(names)]);
    let outcome: TrackedEntity | undefined;
    let conflict: RepositoryConflict | undefined;
    let keyError: RepositoryStorageError | undefined;
    let mutationValidationFailure: unknown;

    const readEntity = () => {
      const request = tx.objectStore(args.store).get(args.kind === 'member' ? [groupId, args.input.id] : args.input.id);
      const checkGroupFreeze = args.operation !== 'group.create' && args.kind !== 'personal_finance_link';
      const groupGuardReq = checkGroupFreeze && args.store !== stores.groups
        ? tx.objectStore(stores.groups).get(groupId)
        : undefined;
      const journalReq = hasV7Stores ? tx.objectStore(stores.deletionJournal).get([this.activeAccountKey, groupId]) : undefined;
      const tombReq = hasV7Stores ? tx.objectStore(stores.groupTombstones).get([this.activeAccountKey, groupId]) : undefined;
      let entityReads = 0;
      const requiredReads = 1 + (hasV7Stores ? 2 : 0) + (groupGuardReq ? 1 : 0);
      const onEntityBarrier = () => {
        if (++entityReads < requiredReads) return;
        const activeJournal = journalReq?.result as GroupDeletionJournalRecord | undefined;
        const activeTomb = tombReq?.result as GroupTombstoneRecord | undefined;
        if (activeJournal?.status === 'in_progress' || (activeTomb && activeTomb.clearedAt === undefined)) {
          mutationValidationFailure = new RepositoryStorageError(
            'conflict',
            'Group deletion is in progress or finalized; concurrent mutations are blocked.',
          );
          try { tx.abort(); } catch { /* already aborting */ }
          return;
        }
        const latest = request.result as TrackedEntity | undefined;
        const guardedGroup = args.store === stores.groups
          ? (latest as Group | undefined)
          : (groupGuardReq?.result as Group | undefined);
        if (checkGroupFreeze && isGroupFrozenOrTerminal(guardedGroup)) {
          mutationValidationFailure = new RepositoryStorageError(
            'conflict',
            'This group is permanently closed; financial and membership changes are blocked.',
          );
          try { tx.abort(); } catch { /* already aborting */ }
          return;
        }
        const matches = previous
          ? Boolean(latest && latest.revision === previous.revision && latest.payloadHash === previous.payloadHash)
          : !latest;
        if (!matches) {
          const saveConflict = (localValue: unknown) => {
            const localEntity = (localValue as { entity?: TrackedEntity } | undefined)?.entity ?? localValue as TrackedEntity | undefined;
            const conflictRecord: RepositoryConflict = {
              id: `local:${args.kind}:${groupId}:${args.input.id}:${operationId}`, groupId, entityKind: args.kind,
              entityId: args.input.id, reason: 'concurrent_revision', localValue, remoteValue: payload,
              operationIds: [...new Set([...(latest?.causalHeadOperationIds ?? []), operationId])],
              sourceOperationIds: { local: latest?.causalHeadOperationIds ?? [], remote: [operationId] },
              revisions: { local: latest?.revision, remote: tracked.revision },
              payloadHashes: { local: latest?.payloadHash, remote: tracked.payloadHash },
              versionTimestamps: { local: entityTimestamp(latest), remote: entityTimestamp(tracked) }, createdAt: now,
            };
            try {
              this.faultInjector?.('during_conflict_write');
              const saved = tx.objectStore(stores.conflicts).put(conflictRecord);
              saved.onsuccess = () => { conflict = conflictRecord; };
            } catch { try { tx.abort(); } catch { /* abort already requested */ } }
          };
          if (args.kind === 'expense' && latest) {
            const payerRequest = tx.objectStore(stores.payers).index('by_expense').getAll(args.input.id);
            const splitRequest = tx.objectStore(stores.splits).index('by_expense').getAll(args.input.id);
            let payers: ExpensePayer[] | undefined;
            let splits: ExpenseSplit[] | undefined;
            const saveChildren = () => { if (payers && splits) saveConflict({ entity: latest, payers, splits }); };
            payerRequest.onsuccess = () => { payers = payerRequest.result as ExpensePayer[]; saveChildren(); };
            splitRequest.onsuccess = () => { splits = splitRequest.result as ExpenseSplit[]; saveChildren(); };
          } else saveConflict(latest);
          return;
        }
        const writeMutation = () => {
          try {
            const latestGroup = args.kind === 'group' ? latest as Group | undefined : undefined;
            const saved = latestGroup ? {
              ...tracked, publicationState: latestGroup.publicationState, publicationIntent: latestGroup.publicationIntent,
            } : tracked;
            tx.objectStore(args.store).put(saved);
            this.faultInjector?.('after_entity');
            const payerStore = args.children ? tx.objectStore(stores.payers) : undefined;
            const splitStore = args.children ? tx.objectStore(stores.splits) : undefined;
            let remaining = args.children ? 2 : 1;
            const finishMutation = () => {
              tx.objectStore(stores.activity).put(activity);
              this.faultInjector?.('after_activity');
              this.faultInjector?.('before_outbox');
              tx.objectStore(stores.outbox).put(operation);
              if (mapKey && logicalHash) tx.objectStore(stores.idempotency).put({
                key: mapKey, payloadHash: logicalHash, operationId, resultSnapshot: payload, createdAt: now,
                entityKind: args.kind, entityId: args.input.id,
                localIdentityId: args.actor.localIdentityId, deviceId: args.actor.deviceId,
                actorMemberId: args.actor.actorMemberId, authenticatedUploaderUid: args.actor.authenticatedUploaderUid,
              });
              outcome = saved;
            };
            const writeRows = () => {
              if (--remaining !== 0) return;
              for (const row of args.children?.payers ?? []) payerStore!.put(row);
              for (const row of args.children?.splits ?? []) splitStore!.put(row);
              this.faultInjector?.('after_children');
              finishMutation();
            };
            if (args.children) {
              const clearOwned = (childStore: IDBObjectStore) => {
                const request = childStore.index('by_expense').openCursor(args.input.id);
                request.onsuccess = () => {
                  const cursor = request.result;
                  if (cursor) { cursor.delete(); cursor.continue(); }
                  else writeRows();
                };
              };
              clearOwned(payerStore!);
              clearOwned(splitStore!);
            } else finishMutation();
          } catch { try { tx.abort(); } catch { /* abort already requested */ } }
        };
        if (args.kind === 'expense' && args.children) {
          this.validateExpenseInTransaction(tx, {
            expense: tracked as Expense, payers: args.children.payers, splits: args.children.splits,
          }, (validationError) => {
            if (validationError) {
              mutationValidationFailure = validationError;
              try { tx.abort(); } catch { /* abort already requested */ }
            } else writeMutation();
          }, true, undefined, args.actor, args.previousExpense);
        } else if (args.kind === 'member') {
          const membersReq = tx.objectStore(stores.members).index('by_group').getAll(groupId);
          const candidate = tracked as Member;
          if (args.operation === 'member.delete' || args.operation === 'group.leave') {
            const prefix = IDBKeyRange.bound([groupId], [groupId, []]);
            const expReq = tx.objectStore(stores.expenses).index('by_group').getAll(groupId);
            const payReq = tx.objectStore(stores.payers).index('by_group_member').getAll(prefix);
            const splReq = tx.objectStore(stores.splits).index('by_group_member').getAll(prefix);
            const setReq = tx.objectStore(stores.settlements).index('by_group').getAll(groupId);
            const grpReq = tx.objectStore(stores.groups).get(groupId);
            const conReq = tx.objectStore(stores.conflicts).index('by_group').getAll(groupId);
            const outboxReq = tx.objectStore(stores.outbox).index('by_group').getAll(groupId);
            let doneCount = 0;
            const checkRemoval = () => {
              if (++doneCount < 8) return;
              const allConflicts = conReq.result as RepositoryConflict[];
              if (allConflicts.some(c => c.resolvedAt === undefined)) {
                mutationValidationFailure = new RepositoryStorageError(
                  'conflict',
                  'Resolve all unresolved sync conflicts before changing group membership.',
                );
                try { tx.abort(); } catch { /* already aborting */ }
                return;
              }
              const allMembers = membersReq.result as Member[];
              const storedGroup = grpReq.result as Group | undefined;
              const intent = storedGroup?.publicationIntent;
              const roster = allMembers.map(m => ({
                memberId: m.id,
                displayName: m.displayName,
                uid: intent?.creatorMemberId === m.id ? intent.ownerUid : (m.accountUid ?? null),
                role: m.role,
                status: m.status,
              }));
              const allExpenses = expReq.result as Expense[];
              const allPayers = payReq.result as ExpensePayer[];
              const allSplits = splReq.result as ExpenseSplit[];
              const allSettlements = setReq.result as Settlement[];
              const mapByExpense = <R extends { expenseId: string; memberId: string; displayName: string; amountPaise: number }>(rows: R[]) => {
                const map = new Map<string, { uid: string; displayName: string; amountPaise: number }[]>();
                for (const row of rows) {
                  const arr = map.get(row.expenseId) ?? [];
                  arr.push({ uid: row.memberId, displayName: row.displayName, amountPaise: row.amountPaise });
                  map.set(row.expenseId, arr);
                }
                return map;
              };
              const payerByExp = mapByExpense(allPayers);
              const splitByExp = mapByExpense(allSplits);
              const summary = computeGroupBalanceSummary(
                groupId,
                roster.map(r => r.memberId),
                roster,
                allExpenses.map(e => ({
                  groupId, amountPaise: e.amountPaise, isDeleted: e.deletedAt !== undefined,
                  payers: payerByExp.get(e.id) ?? [], splits: splitByExp.get(e.id) ?? [],
                })),
                allSettlements.filter(s => s.deletedAt === undefined).map(s => ({
                  id: s.id, groupId, amountPaise: s.amountPaise, currency: s.currency, status: s.status,
                  createdAt: s.createdAt, updatedAt: s.updatedAt, payerUID: s.payerMemberId, receiverUID: s.receiverMemberId,
                  payerName: '', receiverName: '', date: s.date ?? '', createdBy: s.provenance.localIdentityId,
                })),
              );
              if (!summary.isReconciled) {
                mutationValidationFailure = new RepositoryStorageError(
                  'conflict',
                  'Group ledger reconciliation failed; resolve discrepancies before modifying membership.',
                );
                try { tx.abort(); } catch { /* already aborting */ }
                return;
              }
              const actorUid = args.actor.authenticatedUploaderUid ?? args.actor.localIdentityId;
              const isLocalOnlyGroup =
                !intent && (!storedGroup?.publicationState || storedGroup.publicationState === 'local_only');
              const resolvedActorMemberId = args.actor.actorMemberId ?? (
                actorUid
                  ? (roster.find(r => r.uid === actorUid && r.status === 'active')?.memberId ??
                     roster.find(r => r.uid === actorUid)?.memberId ??
                     (intent?.ownerUid === actorUid ? intent?.creatorMemberId : undefined) ??
                     (isLocalOnlyGroup && actorUid === 'user_me'
                       ? roster.find(
                           r =>
                             (r.memberId === 'user_me' || r.memberId === 'm_user_me') &&
                             (!r.uid || r.uid === 'user_me'),
                         )?.memberId
                       : undefined))
                  : undefined
              );
              const validation = args.operation === 'group.leave'
                ? validateMemberLeave({
                    targetMemberId: candidate.id,
                    actorUid,
                    creatorMemberId: intent?.creatorMemberId,
                    members: roster,
                    memberBalances: summary.memberBalances,
                  })
                : validateMemberRemoval({
                    targetMemberId: candidate.id,
                    actorMemberId: resolvedActorMemberId,
                    members: roster,
                    memberBalances: summary.memberBalances,
                  });
              if (!validation.valid) {
                mutationValidationFailure = new RepositoryStorageError('conflict', validation.error || 'Member status change is not allowed.');
                try { tx.abort(); } catch { /* already aborting */ }
                return;
              }
              const isPublishedOrPublishing = Boolean(
                storedGroup &&
                (storedGroup.publicationState === 'published' ||
                  storedGroup.publicationState === 'publication_pending' ||
                  storedGroup.publicationIntent),
              );
              if (isPublishedOrPublishing) {
                const groupOutbox = (outboxReq.result as OutboxOperation[]).filter(
                  op => op.entityKind !== 'personal_finance_link' && op.operationKind !== 'group.delete',
                );
                const pendingOps = groupOutbox.filter(op => op.status === 'pending' || op.status === 'leased');
                const rejectedOps = groupOutbox.filter(op => op.status === 'rejected' &&
                  op.rejectionCode !== 'membership-balance-changed');
                if (pendingOps.length > 0 || rejectedOps.length > 0) {
                  mutationValidationFailure = new RepositoryStorageError(
                    'conflict',
                    'Complete pending cloud sync operations and resolve failed uploads before changing group membership.',
                  );
                  try { tx.abort(); } catch { /* already aborting */ }
                  return;
                }
              }
              writeMutation();
            };
            membersReq.onsuccess = checkRemoval;
            expReq.onsuccess = checkRemoval;
            payReq.onsuccess = checkRemoval;
            splReq.onsuccess = checkRemoval;
            setReq.onsuccess = checkRemoval;
            grpReq.onsuccess = checkRemoval;
            conReq.onsuccess = checkRemoval;
            outboxReq.onsuccess = checkRemoval;
          } else {
            membersReq.onsuccess = () => {
              const allPeers = membersReq.result as Member[];
              if (args.operation === 'member.update' && previous) {
                const prevMember = previous as Member;
                const prevEmail = prevMember.email?.trim().toLowerCase() || null;
                const nextEmail = candidate.email?.trim().toLowerCase() || null;
                if (prevEmail !== nextEmail && (prevMember.status !== 'pending' || Boolean(prevMember.accountUid))) {
                  mutationValidationFailure = new RepositoryStorageError('conflict', 'Assigned email can only be changed on unclaimed pending slots. Use Re-invite or Correct Member Linking instead.');
                  try { tx.abort(); } catch { /* already aborting */ }
                  return;
                }
              }
              const peers = allPeers.filter(m => m.id !== candidate.id && m.deletedAt === undefined);
              if (candidate.deletedAt === undefined && candidate.email) {
                const normEmail = candidate.email.trim().toLowerCase();
                if (peers.some(p => p.email && p.email.trim().toLowerCase() === normEmail)) {
                  mutationValidationFailure = new RepositoryStorageError('conflict', `Another member already uses ${normEmail} in this group.`);
                  try { tx.abort(); } catch { /* already aborting */ }
                  return;
                }
              }
              if (candidate.deletedAt === undefined && (candidate.status === 'active' || candidate.status === 'pending') && candidate.accountUid) {
                if (peers.some(p => (p.status === 'active' || p.status === 'pending') && p.accountUid === candidate.accountUid)) {
                  mutationValidationFailure = new RepositoryStorageError('conflict', 'This Google account is already linked to another member in this group.');
                  try { tx.abort(); } catch { /* already aborting */ }
                  return;
                }
              }
              writeMutation();
            };
          }
        } else if (args.kind === 'settlement') {
          const prefix = IDBKeyRange.bound([groupId], [groupId, []]);
          const groupReq = tx.objectStore(stores.groups).get(groupId);
          const membersReq = tx.objectStore(stores.members).index('by_group').getAll(groupId);
          const expReq = tx.objectStore(stores.expenses).index('by_group').getAll(groupId);
          const payReq = tx.objectStore(stores.payers).index('by_group_member').getAll(prefix);
          const splReq = tx.objectStore(stores.splits).index('by_group_member').getAll(prefix);
          const setReq = tx.objectStore(stores.settlements).index('by_group').getAll(groupId);
          let settleReads = 0;
          const onSettleRead = () => {
            if (++settleReads < 6) return;
            const storedGroup = groupReq.result as Group | undefined;
            const intent = storedGroup?.publicationIntent;
            const uid = args.actor.authenticatedUploaderUid ?? args.actor.localIdentityId;
            const settlement = tracked as Settlement;
            const allMembers = membersReq.result as Member[];
            const payerMember = allMembers.find(m => m.id === settlement.payerMemberId);
            const receiverMember = allMembers.find(m => m.id === settlement.receiverMemberId);
            const previousSettlement = previous as Settlement | undefined;
            const historicalSettlementAt = previousSettlement?.createdAt ?? settlement.createdAt;
            const historicallyDepartedMemberIds = new Set(
              allMembers
                .filter(member => isHistoricalDepartedMemberForRecord(member, historicalSettlementAt))
                .map(member => member.id),
            );
            const historicalSettlementCheck = validateHistoricalDepartedSettlementInvariant({
              departedMemberIds: historicallyDepartedMemberIds,
              previousSettlement,
              nextSettlement: settlement,
            });
            if (!historicalSettlementCheck.valid) {
              mutationValidationFailure = new RepositoryStorageError(
                'conflict',
                historicalSettlementCheck.error ?? 'Historical settlement protection rejected this mutation.',
              );
              try { tx.abort(); } catch { /* already aborting */ }
              return;
            }
            if (settlement.deletedAt === undefined && (
              !payerMember ||
              !receiverMember ||
              isCurrentlyDepartedMember(payerMember) ||
              isCurrentlyDepartedMember(receiverMember)
            )) {
              mutationValidationFailure = new RepositoryStorageError('conflict', 'Departed or removed members cannot participate in new settlements.');
              try { tx.abort(); } catch { /* already aborting */ }
              return;
            }
            const self = allMembers.filter(member => member.status === 'active' &&
              member.deletedAt === undefined &&
              (intent?.creatorMemberId === member.id ? intent.ownerUid : member.accountUid) === uid);
            if (!storedGroup || storedGroup.deletedAt !== undefined || self.length !== 1 ||
                (args.actor.actorMemberId ? args.actor.actorMemberId !== self[0].id :
                  ![settlement.payerMemberId, settlement.receiverMemberId].includes(self[0].id))) {
              mutationValidationFailure = new RepositoryStorageError('conflict', 'An active settlement party or other active group member must record this payment.');
              try { tx.abort(); } catch { /* already aborting */ }
              return;
            }
            if (args.actor.groupPaymentIntent?.debtLedgerAdjustment?.counterpartyMemberId === self[0].id) {
              mutationValidationFailure = new RepositoryStorageError('conflict', 'The Debt Ledger adjustment must be for the other settlement party.');
              try { tx.abort(); } catch { /* already aborting */ }
              return;
            }
            if (settlement.deletedAt === undefined && settlement.status === 'confirmed') {
              const allExpenses = expReq.result as Expense[];
              const allPayers = payReq.result as ExpensePayer[];
              const allSplits = splReq.result as ExpenseSplit[];
              const allSettlements = setReq.result as Settlement[];
              const mapByExpense = <R extends { expenseId: string; memberId: string; displayName: string; amountPaise: number }>(rows: R[]) => {
                const map = new Map<string, { uid: string; displayName: string; amountPaise: number }[]>();
                for (const row of rows) {
                  const arr = map.get(row.expenseId) ?? [];
                  arr.push({ uid: row.memberId, displayName: row.displayName, amountPaise: row.amountPaise });
                  map.set(row.expenseId, arr);
                }
                return map;
              };
              const payerByExp = mapByExpense(allPayers);
              const splitByExp = mapByExpense(allSplits);
              const roster = allMembers.map(m => ({ memberId: m.id, displayName: m.displayName, uid: m.accountUid ?? null }));
              const validation = validateDirectSettlement({
                groupId,
                memberUIDs: roster.map(r => r.memberId),
                members: roster,
                expenses: allExpenses.map(e => ({
                  groupId, amountPaise: e.amountPaise, isDeleted: e.deletedAt !== undefined,
                  payers: payerByExp.get(e.id) ?? [], splits: splitByExp.get(e.id) ?? [],
                })),
                settlements: allSettlements.filter(s => s.deletedAt === undefined).map(s => ({
                  id: s.id, groupId, amountPaise: s.amountPaise, currency: s.currency, status: s.status,
                  createdAt: s.createdAt, updatedAt: s.updatedAt, payerUID: s.payerMemberId, receiverUID: s.receiverMemberId,
                  payerName: '', receiverName: '', date: s.date ?? '', createdBy: s.provenance.localIdentityId,
                })),
                payerMemberId: settlement.payerMemberId,
                receiverMemberId: settlement.receiverMemberId,
                amountPaise: settlement.amountPaise,
                excludeSettlementId: args.operation === 'settlement.update' ? settlement.id : undefined,
              });
              if (!validation.valid) {
                mutationValidationFailure = new RepositoryStorageError('conflict', validation.error || 'Settlement violates group balance constraints.');
                try { tx.abort(); } catch { /* already aborting */ }
                return;
              }
            }
            writeMutation();
          };
          groupReq.onsuccess = onSettleRead;
          membersReq.onsuccess = onSettleRead;
          expReq.onsuccess = onSettleRead;
          payReq.onsuccess = onSettleRead;
          splReq.onsuccess = onSettleRead;
          setReq.onsuccess = onSettleRead;
        } else writeMutation();
      };
      request.onsuccess = onEntityBarrier;
      if (groupGuardReq) groupGuardReq.onsuccess = onEntityBarrier;
      if (journalReq) journalReq.onsuccess = onEntityBarrier;
      if (tombReq) tombReq.onsuccess = onEntityBarrier;
    };

    if (mapKey) {
      const useMapping = (mapping: IdempotencyMapping | undefined, requireActorMatch: boolean) => {
        if (!mapping || (requireActorMatch && !mappingBelongsToActor(mapping, args.actor))) return false;
        const mappedEntity = (mapping.resultSnapshot as { entity?: TrackedEntity })?.entity;
        const mappedId = mapping.entityId ?? mappedEntity?.id;
        if ((mapping.entityKind && mapping.entityKind !== args.kind) || mappedId !== args.input.id) {
          keyError = new RepositoryStorageError('conflict', 'Idempotency key belongs to a different entity.');
        } else if (mapping.payloadHash === logicalHash || (legacyLogicalHash && mapping.payloadHash === legacyLogicalHash)) {
          outcome = mappedEntity;
        } else keyError = new RepositoryStorageError('conflict', 'Idempotency key was already used with a different mutation payload.');
        return true;
      };
      const mappingRequest = tx.objectStore(stores.idempotency).get(mapKey);
      mappingRequest.onsuccess = () => {
        const mapping = mappingRequest.result as IdempotencyMapping | undefined;
        if (useMapping(mapping, false)) return;
        const recoverPriorMemberMapping = () => {
          const allRequest = tx.objectStore(stores.idempotency).getAll();
          allRequest.onsuccess = () => {
            const prior = (allRequest.result as IdempotencyMapping[]).find((item) =>
              isPriorMemberScopedKey(item.key, args.actor) && mappingBelongsToActor(item, args.actor));
            if (prior) useMapping(prior, false);
            else readEntity();
          };
        };
        if (!legacyMapKey) { recoverPriorMemberMapping(); return; }
        const legacyRequest = tx.objectStore(stores.idempotency).get(legacyMapKey);
        legacyRequest.onsuccess = () => {
          const legacy = legacyRequest.result as IdempotencyMapping | undefined;
          if (!legacy) { recoverPriorMemberMapping(); return; }
          const operationRequest = tx.objectStore(stores.outbox).get(legacy.operationId);
          operationRequest.onsuccess = () => {
            const operation = operationRequest.result as OutboxOperation | undefined;
            if (outboxOperationBelongsToActor(operation, args.actor)) useMapping(legacy, false);
            else recoverPriorMemberMapping();
          };
        };
      };
    } else readEntity();

    try { await this.transactionCompletion(tx); } catch (error) {
      if (mutationValidationFailure) throw mutationValidationFailure;
      throw error;
    }
    if (keyError) throw keyError;
    if (conflict) throw new RepositoryStorageError('conflict', 'Entity revision raced. Both complete expense versions were retained for explicit resolution.', conflict);
    if (!outcome) throw new RepositoryStorageError('transaction_aborted', 'The transaction completed without committing the entity and outbox operation.');
    if (!mapKey || outcome.causalHeadOperationIds.includes(operationId)) this.notify({ groupId, source: 'local', entityKind: args.kind, entityId: args.input.id });
    return outcome;
  }

  private validateExpenseSnapshot(details: ExpenseDetails): void {
    const expense = details.expense;
    if (!expense.id || !expense.groupId || expense.id.length === 0 || expense.groupId.length === 0) throw new RepositoryStorageError('conflict', 'Remote expense must include valid expense and group IDs.');
    paise(expense.amountPaise, 'Remote expense amount');
    if (expense.amountPaise === 0) throw new RepositoryStorageError('conflict', 'Remote expense amount must be greater than zero.');
    const validateRows = (rows: Array<ExpensePayer | ExpenseSplit>, label: string) => {
      const ids = new Set<string>(); let total = 0;
      for (const row of rows) {
        if (!row.id || ids.has(row.id)) throw new RepositoryStorageError('conflict', `${label} IDs must be present and unique.`);
        ids.add(row.id);
        if (row.expenseId !== expense.id || row.groupId !== expense.groupId || !row.memberId) throw new RepositoryStorageError('conflict', `${label} relationship fields do not match the parent expense.`);
        paise(row.amountPaise, `${label} amount`);
        total += row.amountPaise;
        if (!Number.isSafeInteger(total)) throw new RepositoryStorageError('conflict', `${label} total exceeds safe paise precision.`);
      }
      if (total !== expense.amountPaise) throw new RepositoryStorageError('conflict', `${label} amounts must total the expense amount exactly.`);
    };
    validateRows(details.payers, 'Remote payer'); validateRows(details.splits, 'Remote split');
  }

  private validateHistoricalMember(member: Member, expense: Expense, operations: OutboxOperation[], receipts: HistoricalMemberReceipt[]): ExpenseIngestionError | undefined {
    const departure = member.deletedAt ?? member.updatedAt;
    const ancestors = knownAncestorSet(member.causalHeadOperationIds, member.groupId, 'member', member.id, operations, []);
    const latestAtExpense = operations.filter(op => {
      const prior = (op.payload as { entity?: Member } | undefined)?.entity;
      return ancestors?.has(op.id) && prior?.id === member.id && prior.groupId === member.groupId &&
        prior.updatedAt <= expense.createdAt;
    }).sort((a, b) => b.resultRevision - a.resultRevision)[0];
    const candidates = latestAtExpense ? [latestAtExpense].filter(op => {
      const prior = (op.payload as { entity?: Member } | undefined)?.entity;
      return op.status === 'acknowledged' &&
        (op.operationKind === 'member.create' || op.operationKind === 'member.update') &&
        prior?.status === 'active' && prior.deletedAt === undefined &&
        prior.accountUid === member.accountUid && Boolean(member.accountUid) &&
        op.authenticatedUploaderUid === member.accountUid &&
        prior.createdAt <= expense.createdAt && prior.updatedAt <= expense.createdAt && expense.createdAt < departure;
    }) : [];
    for (const op of candidates) {
      if (receipts.some(receipt => receipt.operationId === op.id && receipt.entityType === 'member' &&
          receipt.groupId === member.groupId && receipt.entityId === member.id &&
          receipt.operationType === op.operationKind && receipt.payloadHash === op.payloadHash &&
          receipt.authenticatedUploaderUid === member.accountUid &&
          Number.isSafeInteger(receipt.appliedAt) && receipt.appliedAt >= 0 && receipt.appliedAt <= expense.createdAt)) return;
    }
    return new ExpenseIngestionError('legacy-ancestry', 'Former member lacks verified historical membership for this expense.',
      member.id, candidates.map(op => op.id));
  }

  private validateExpenseInTransaction(tx: IDBTransaction, details: ExpenseDetails, done: (error?: unknown) => void,
    requireActiveMembers = false, checkHistoricalMember?: (member: Member) => ExpenseIngestionError | undefined,
    actorForMutation?: ActorContext, previousExpense?: ExpenseDetails): void {
    try { this.validateExpenseSnapshot(details); } catch (error) { done(error); return; }
    const membersRequest = tx.objectStore(stores.members).index('by_group').getAll(details.expense.groupId);
    const groupRequest = tx.objectStore(stores.groups).get(details.expense.groupId);
    const parentRequest = tx.objectStore(stores.expenses).get(details.expense.id);
    const existingPayersRequest = tx.objectStore(stores.payers).index('by_expense').getAll(details.expense.id);
    const existingSplitsRequest = tx.objectStore(stores.splits).index('by_expense').getAll(details.expense.id);
    const isLocalHistoricalEditOrDelete = Boolean(actorForMutation && (previousExpense || details.expense.deletedAt !== undefined));
    const groupExpensesRequest = isLocalHistoricalEditOrDelete
      ? tx.objectStore(stores.expenses).index('by_group').getAll(details.expense.groupId)
      : undefined;
    const groupPrefix = IDBKeyRange.bound([details.expense.groupId], [details.expense.groupId, []]);
    const groupPayersRequest = isLocalHistoricalEditOrDelete
      ? tx.objectStore(stores.payers).index('by_group_member').getAll(groupPrefix)
      : undefined;
    const groupSplitsRequest = isLocalHistoricalEditOrDelete
      ? tx.objectStore(stores.splits).index('by_group_member').getAll(groupPrefix)
      : undefined;
    const groupSettlementsRequest = isLocalHistoricalEditOrDelete
      ? tx.objectStore(stores.settlements).index('by_group').getAll(details.expense.groupId)
      : undefined;
    const childChecks: Array<{ store: StoreName; row: ExpensePayer | ExpenseSplit; result?: ExpensePayer | ExpenseSplit }> = [
      ...details.payers.map((row) => ({ store: stores.payers, row })),
      ...details.splits.map((row) => ({ store: stores.splits, row })),
    ];
    let remaining = 5 + (isLocalHistoricalEditOrDelete ? 4 : 0) + childChecks.length;
    let members: Member[] | undefined; let group: Group | undefined; let parent: Expense | undefined;
    let existingPayers: ExpensePayer[] | undefined; let existingSplits: ExpenseSplit[] | undefined; let finished = false;
    const complete = () => {
      if (finished || --remaining !== 0) return;
      finished = true;
      const fail = (message: string) => done(new RepositoryStorageError('conflict', message));
      if (!group) { done(new ExpenseIngestionError('missing-dependency', 'Expense references a missing group.', details.expense.groupId)); return; }
      if (group.deletedAt !== undefined || group.id !== details.expense.groupId) { fail('Expense references a deleted or invalid group.'); return; }
      if (parent && parent.groupId !== details.expense.groupId) { fail('Existing expense parent belongs to a different group.'); return; }
      if (actorForMutation) {
        const uid = actorForMutation.authenticatedUploaderUid ?? actorForMutation.localIdentityId;
        const intent = group.publicationIntent;
        const matchingAny = (members ?? []).filter(member =>
          (intent?.creatorMemberId === member.id ? intent.ownerUid : member.accountUid) === uid);
        const authorized = matchingAny.filter(member => member.status === 'active' && member.deletedAt === undefined);
        if (details.expense.deletedAt !== undefined && authorized.length !== 1) {
          fail('Only an active group member can delete an expense.');
          return;
        }
        if (matchingAny.length > 0 && authorized.length !== 1) {
          fail('Only an active group member can edit an expense.');
          return;
        }
      }
      const validMembers = new Map((members ?? []).map((member) => [member.id, member]));
      const prevMemberIds = new Set([
        ...(existingPayers ?? []).map(r => r.memberId),
        ...(existingSplits ?? []).map(r => r.memberId),
      ]);
      const departedMemberIds = new Set<string>();
      const historicalRecordCreatedAt = parent?.createdAt ?? details.expense.createdAt;
      for (const prevRow of [...(existingPayers ?? []), ...(existingSplits ?? [])]) {
        const prevMember = validMembers.get(prevRow.memberId);
        if (prevMember && isHistoricalDepartedMemberForRecord(prevMember, historicalRecordCreatedAt)) {
          departedMemberIds.add(prevMember.id);
        }
      }
      for (const row of [...details.payers, ...details.splits]) {
        const member = validMembers.get(row.memberId);
        if (!member) {
          done(new ExpenseIngestionError('missing-dependency', `Expense references missing member ${row.memberId}.`, row.memberId));
          return;
        }
        if (isHistoricalDepartedMemberForRecord(member, details.expense.createdAt)) {
          departedMemberIds.add(member.id);
        }
        if (isCurrentlyDepartedMember(member)) {
          if (details.expense.deletedAt !== undefined && (parent || !requireActiveMembers)) continue;
          if (requireActiveMembers && parent && prevMemberIds.has(member.id)) continue;
          if (!checkHistoricalMember || requireActiveMembers) { fail(`Expense references an ineligible member ${row.memberId}.`); return; }
          const error = checkHistoricalMember(member);
          if (error) { done(error); return; }
        } else if (member.status !== 'active' && member.status !== 'pending') {
          fail(`Expense references an invalid member ${row.memberId}.`);
          return;
        }
      }
      if (isLocalHistoricalEditOrDelete && departedMemberIds.size > 0) {
        const allExpenses = (groupExpensesRequest!.result as Expense[]).filter(e => e.id !== details.expense.id);
        const allPayers = (groupPayersRequest!.result as ExpensePayer[]).filter(p => p.expenseId !== details.expense.id);
        const allSplits = (groupSplitsRequest!.result as ExpenseSplit[]).filter(s => s.expenseId !== details.expense.id);
        const allSettlements = groupSettlementsRequest!.result as Settlement[];
        const nextExpensesList = details.expense.deletedAt !== undefined ? allExpenses : [...allExpenses, details.expense];
        const nextPayersList = details.expense.deletedAt !== undefined ? allPayers : [...allPayers, ...details.payers];
        const nextSplitsList = details.expense.deletedAt !== undefined ? allSplits : [...allSplits, ...details.splits];
        const mapByExp = <R extends { expenseId: string; memberId: string; displayName: string; amountPaise: number }>(rows: R[]) => {
          const map = new Map<string, { uid: string; displayName: string; amountPaise: number }[]>();
          for (const r of rows) {
            const arr = map.get(r.expenseId) ?? [];
            arr.push({ uid: r.memberId, displayName: r.displayName, amountPaise: r.amountPaise });
            map.set(r.expenseId, arr);
          }
          return map;
        };
        const pMap = mapByExp(nextPayersList);
        const sMap = mapByExp(nextSplitsList);
        const roster = (members ?? []).map(m => ({ memberId: m.id, displayName: m.displayName, uid: m.accountUid ?? null }));
        const nextSummary = computeGroupBalanceSummary(
          details.expense.groupId,
          roster.map(r => r.memberId),
          roster,
          nextExpensesList.map(e => ({
            groupId: details.expense.groupId, amountPaise: e.amountPaise, isDeleted: e.deletedAt !== undefined,
            payers: pMap.get(e.id) ?? [], splits: sMap.get(e.id) ?? [],
          })),
          allSettlements.filter(s => s.deletedAt === undefined).map(s => ({
            id: s.id, groupId: details.expense.groupId, amountPaise: s.amountPaise, currency: s.currency,
            status: s.status, createdAt: s.createdAt, updatedAt: s.updatedAt,
            payerUID: s.payerMemberId, receiverUID: s.receiverMemberId, payerName: '', receiverName: '',
            date: s.date ?? '', createdBy: s.provenance.localIdentityId,
          })),
        );
        const isSoftDelete = details.expense.deletedAt !== undefined;
        const departedCheck = validateHistoricalDepartedMemberInvariant({
          departedMemberIds,
          previousExpense: { payers: existingPayers ?? [], splits: existingSplits ?? [] },
          nextExpense: isSoftDelete ? { payers: [], splits: [] } : { payers: details.payers, splits: details.splits },
          resultingBalances: nextSummary.memberBalances,
        });
        if (!departedCheck.valid) {
          fail(departedCheck.error || 'Historical change violates departed member balance invariance.');
          return;
        }
      }
      const collision = childChecks.find((check) => check.result &&
        (check.result.expenseId !== details.expense.id || check.result.groupId !== details.expense.groupId));
      if (collision) { fail(`Child ID ${collision.row.id} collides with a different expense/group.`); return; }
      const allExisting = [...(existingPayers ?? []), ...(existingSplits ?? [])];
      if (allExisting.length && !parent) { fail('Orphaned child rows exist without their parent expense; preserve them for repair.'); return; }
      if (allExisting.some((row) => row.expenseId !== details.expense.id || row.groupId !== details.expense.groupId)) {
        fail('Existing child rows have inconsistent expense/group ownership; replacement was aborted.');
        return;
      }
      if (parent) {
        try {
          this.validateExpenseSnapshot({ expense: parent, payers: existingPayers ?? [], splits: existingSplits ?? [] });
        } catch {
          fail('Existing expense snapshot is malformed; preserve it for explicit repair before replacement.');
          return;
        }
      }
      done();
    };
    membersRequest.onsuccess = () => { members = membersRequest.result as Member[]; complete(); };
    groupRequest.onsuccess = () => { group = groupRequest.result as Group | undefined; complete(); };
    parentRequest.onsuccess = () => { parent = parentRequest.result as Expense | undefined; complete(); };
    existingPayersRequest.onsuccess = () => { existingPayers = existingPayersRequest.result as ExpensePayer[]; complete(); };
    existingSplitsRequest.onsuccess = () => { existingSplits = existingSplitsRequest.result as ExpenseSplit[]; complete(); };
    if (isLocalHistoricalEditOrDelete) {
      groupExpensesRequest!.onsuccess = () => complete();
      groupPayersRequest!.onsuccess = () => complete();
      groupSplitsRequest!.onsuccess = () => complete();
      groupSettlementsRequest!.onsuccess = () => complete();
    }
    for (const check of childChecks) {
      const request = tx.objectStore(check.store).get(check.row.id);
      request.onsuccess = () => { check.result = request.result as ExpensePayer | ExpenseSplit | undefined; complete(); };
    }
  }

  private validateExpense(input: ExpenseWrite): void {
    paise(input.expense.amountPaise, 'Expense amount');
    if (input.expense.amountPaise === 0) throw new RepositoryStorageError('unknown', 'Expense amount must be greater than zero.');
    const validateRows = (rows: ExpenseWrite['payers'] | ExpenseWrite['splits'], label: string): void => {
      const ids = new Set<string>();
      let total = 0;
      for (const row of rows) {
        if (!row.memberId) throw new RepositoryStorageError('conflict', `${label} member ID is required.`);
        const id = row.id ?? `${input.expense.id}:${row.memberId}`;
        if (!id || ids.has(id)) throw new RepositoryStorageError('conflict', `${label} IDs must be present and unique.`);
        ids.add(id);
        paise(row.amountPaise, `${label} amount`);
        total += row.amountPaise;
        if (!Number.isSafeInteger(total)) throw new RepositoryStorageError('conflict', `${label} total exceeds safe paise precision.`);
      }
      if (total !== input.expense.amountPaise) throw new RepositoryStorageError('conflict', `${label} amounts must total the expense amount exactly.`);
    };
    validateRows(input.payers, 'Payer');
    validateRows(input.splits, 'Split');
  }

  private prepareExpenseParts(
    expense: Omit<Expense, keyof import('./domain').RevisionMetadata>,
    payersInput: ExpenseWrite['payers'],
    splitsInput: ExpenseWrite['splits'],
  ): { payers: ExpensePayer[]; splits: ExpenseSplit[] } {
    return {
      payers: payersInput.map((row) => ({
        ...row, id: row.id ?? `${expense.id}:${row.memberId}`, groupId: expense.groupId, expenseId: expense.id,
      })),
      splits: splitsInput.map((row) => ({
        ...row, id: row.id ?? `${expense.id}:${row.memberId}`, groupId: expense.groupId, expenseId: expense.id,
      })),
    };
  }

  private async requireGroup(groupId: string): Promise<void> {
    const group = await this.getById<Group>(stores.groups, groupId);
    if (!group || group.deletedAt) throw new RepositoryStorageError('unknown', 'Group does not exist or is deleted.');
    if (isGroupFrozenOrTerminal(group)) {
      throw new RepositoryStorageError('conflict', 'This group is permanently closed; mutations are blocked.');
    }
  }

  private async getDependencyHeads(groupId: string, memberIds: string[]): Promise<string[]> {
    const unique = [...new Set(memberIds)];
    const [group, ...members] = await Promise.all([this.getById<Group>(stores.groups, groupId), ...unique.map((id) => this.getById<Member>(stores.members, [groupId, id]))]);
    return this.existingOutboxIds([...(group?.causalHeadOperationIds ?? []), ...members.flatMap((member) => member?.causalHeadOperationIds ?? [])]);
  }

  private async existingOutboxIds(operationIds: string[]): Promise<string[]> {
    const unique = [...new Set(operationIds)];
    const operations = await Promise.all(unique.map((id) => this.getById<OutboxOperation>(stores.outbox, id)));
    return unique.filter((_, index) => Boolean(operations[index]));
  }

  private async requireMembers(groupId: string, memberIds: string[], allowExistingDepartedIds?: ReadonlySet<string>): Promise<void> {
    const unique = [...new Set(memberIds)];
    const members = await Promise.all(unique.map((id) => this.getById<Member>(stores.members, [groupId, id])));
    if (members.some((member) => {
      if (!member || member.groupId !== groupId) return true;
      if (member.deletedAt || member.status === 'removed' || member.status === 'left') {
        return !allowExistingDepartedIds?.has(member.id);
      }
      return member.status !== 'active' && member.status !== 'pending';
    })) {
      throw new RepositoryStorageError('unknown', 'Every payer, split participant and settlement party must be an active or pending group member.');
    }
  }

  private async getById<T>(store: StoreName, id: IDBValidKey): Promise<T | undefined> {
    await this.initialize();
    const tx = this.createTransaction([store], 'readonly');
    const result = await requestResult(tx.objectStore(store).get(id)) as T | undefined;
    await this.transactionCompletion(tx);
    return result;
  }

  private async getChildren<T>(store: StoreName, expenseId: string): Promise<T[]> {
    await this.initialize();
    const tx = this.createTransaction([store], 'readonly');
    const result = await requestResult(tx.objectStore(store).index('by_expense').getAll(expenseId)) as T[];
    await this.transactionCompletion(tx);
    return result;
  }

  private async page<T>(store: StoreName, index: string, prefix: IDBValidKey[], request: PageRequest): Promise<Page<T>> {
    await this.initialize();
    const limit = Math.max(1, Math.min(250, Math.floor(request.limit || 50)));
    const range = makeRange(index, prefix, request.cursor);
    const tx = this.createTransaction([store], 'readonly');
    const cursorRequest = tx.objectStore(store).index(index).openCursor(range, 'next');
    const values: T[] = [];
    let more = false;
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) return;
      if (values.length === limit) {
        more = true;
        return;
      }
      values.push(cursor.value as T);
      cursor.continue();
    };
    await this.transactionCompletion(tx);
    const last = values.at(-1) as unknown as Record<string, unknown> | undefined;
    let indexKey: IDBValidKey[] | undefined;
    if (last) {
      const keyForIndex: Record<string, IDBValidKey[]> = {
        by_attempt_created: [last.importAttemptId as string, last.quarantinedAt as number, last.id as string],
        by_entity_created: [last.originalEntityId as string, last.quarantinedAt as number, last.id as string],
        by_created: ['quarantinedAt' in last ? last.quarantinedAt as number : last.createdAt as number, last.id as string],
        by_group_name: [last.groupId as string, last.displayName as string, last.id as string],
        by_group_created: [last.groupId as string, (last.createdAt ?? last.linkedAt) as number, last.id as string],
        by_group_date: [last.groupId as string, last.date as string, last.id as string],
        by_status_created: [last.status as string, last.createdAt as number, last.id as string],
        by_status: [last.status as string, last.key as string],
      };
      indexKey = keyForIndex[index];
    }
    return { items: values, nextCursor: more && indexKey !== undefined ? encodePageCursor(index, prefix, indexKey) : undefined };
  }

  private hasDeletionStores(): boolean {
    return Boolean(
      this.database &&
      this.database.objectStoreNames.contains(stores.deletionJournal) &&
      this.database.objectStoreNames.contains(stores.groupTombstones)
    );
  }

  private createTransaction(names: StoreName[], mode: IDBTransactionMode = 'readwrite'): IDBTransaction {
    if (!this.database) throw new RepositoryStorageError('unavailable', 'Repository is not initialized.');
    try {
      if (mode === 'readonly') return this.database.transaction(names, mode);
      if (this.strictDurability) {
        try {
          return this.database.transaction(names, mode, { durability: 'strict' });
        } catch (error) {
          const name = error instanceof DOMException ? error.name : (error as { name?: string })?.name;
          if (name !== 'TypeError' && name !== 'NotSupportedError') throw error;
          this.strictDurability = false;
          this.diagnostics.transactionDurability = 'default';
        }
      }
      return this.database.transaction(names, mode);
    } catch (error) {
      throw classifyError(error);
    }
  }

  private transactionCompletion(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(classifyError(tx.error ?? new DOMException('Transaction aborted.', 'AbortError')));
      tx.onerror = () => {
        // IndexedDB normally follows a request error with abort; wait for the terminal event.
      };
    });
  }

  private notify(change: RepositoryChange): void {
    for (const listener of this.listeners.get(change.groupId) ?? []) listener(change);
    for (const listener of this.allListeners) listener(change);
    this.channel?.postMessage(change);
  }

  private attachChannel(): void {
    if (typeof BroadcastChannel === 'undefined' || this.channel) return;
    try {
      this.channel = new BroadcastChannel(`${channelName}:${this.databaseName}`);
      this.channel.onmessage = (event: MessageEvent<RepositoryChange>) => {
        const change = event.data;
        for (const listener of this.listeners.get(change.groupId) ?? []) listener(change);
        for (const listener of this.allListeners) listener(change);
      };
    } catch {
      this.channel = undefined;
    }
  }

  private storeForEntityKind(kind: EntityKind): StoreName {
    switch (kind) {
      case 'group': return stores.groups;
      case 'member': return stores.members;
      case 'expense': return stores.expenses;
      case 'settlement': return stores.settlements;
      case 'personal_finance_link': return stores.links;
      case 'invitation': throw new RepositoryStorageError('unknown', 'Invitations do not have a local entity store.');
      default: {
        const exhaustive: never = kind;
        throw new Error(`Unsupported entity kind: ${String(exhaustive)}`);
      }
    }
  }

  private remoteParts(record: RemoteRecord): {
    store: StoreName; entityKind: EntityKind; value: unknown; groupId: string; entityId: string;
    children?: { payers: ExpensePayer[]; splits: ExpenseSplit[] };
  } {
    switch (record.kind) {
      case 'group': return { store: stores.groups, entityKind: 'group', value: record.value, groupId: record.value.id, entityId: record.value.id };
      case 'member': return { store: stores.members, entityKind: 'member', value: record.value, groupId: record.value.groupId, entityId: record.value.id };
      case 'expense': return { store: stores.expenses, entityKind: 'expense', value: record.value.expense, children: { payers: record.value.payers, splits: record.value.splits }, groupId: record.value.expense.groupId, entityId: record.value.expense.id };
      case 'settlement': return { store: stores.settlements, entityKind: 'settlement', value: record.value, groupId: record.value.groupId, entityId: record.value.id };
      case 'personal_finance_link': return { store: stores.links, entityKind: 'personal_finance_link', value: record.value, groupId: record.value.groupId, entityId: record.value.id };
    }
  }
}

let globalRepo: IndexedDbGroupExpenseRepository | undefined;
export function getGlobalGroupRepository(): IndexedDbGroupExpenseRepository {
  if (!globalRepo) {
    globalRepo = new IndexedDbGroupExpenseRepository({
      databaseName: getGroupRepositoryDatabaseName(getRuntimeFirebaseEnvironment()),
    });
  }
  return globalRepo;
}

export async function initializeRepositorySingleton(): Promise<GroupExpenseRepository> {
  const repo = getGlobalGroupRepository();
  await repo.initialize();
  return repo;
}
