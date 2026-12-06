import type {
  Activity, ActorContext, Expense, ExpensePayer, ExpenseSplit, ExpenseWrite, Group,
  GroupDeletionJournalRecord, GroupTombstoneRecord, LegacyQuarantineRecord, Member, MigrationMetadata,
  OutboxOperation, Page, PageRequest, PersonalFinanceLink, RepositoryConflict, Settlement,
} from './domain';

export interface ExpenseDetails {
  expense: Expense;
  payers: ExpensePayer[];
  splits: ExpenseSplit[];
}

export interface ExpenseRevisionProof {
  operationId: string;
  groupId: string;
  entityId: string;
  resultRevision: number;
  parentOperationIds: string[];
  causalAncestorOperationIds: string[];
  payloadHash: string;
  envelopeHash: string;
}

export type ExpenseIngestionFailureKind =
  | 'missing-dependency' | 'transient' | 'missing-ancestor' | 'invalid-data' | 'legacy-ancestry' | 'local-conflict';

export class ExpenseIngestionError extends Error {
  constructor(readonly kind: ExpenseIngestionFailureKind, message: string,
    readonly referenceId?: string, readonly membershipOperationIds?: string[]) {
    super(message);
    this.name = 'ExpenseIngestionError';
  }
}

export interface HistoricalMemberReceipt {
  operationId: string;
  groupId: string;
  entityId: string;
  entityType: 'member';
  operationType: 'member.create' | 'member.update';
  authenticatedUploaderUid: string;
  payloadHash: string;
  appliedAt: number;
}

export class FinancialHeadConflict extends Error {
  constructor(readonly code: 'stale-base' | 'terminal-tombstone', readonly head: Record<string, unknown>) {
    super('The expense or settlement cloud head changed or is deleted.');
  }
}

export type RemoteRecord = (
  | { kind: 'group'; value: Group; activity?: Activity; operationId?: string; parentOperationIds?: string[]; causalAncestorOperationIds?: string[]; allowExplicitRejoin?: boolean }
  | { kind: 'member'; value: Member; verifiedInvitationBinding?: true; verifiedInvitationOriginalPhone?: null; verifiedIdentityCorrectionId?: string; activity?: Activity; operationId?: string; parentOperationIds?: string[]; causalAncestorOperationIds?: string[]; requireVerifiedCausality?: true; ancestorProofs?: ExpenseRevisionProof[] }
  | { kind: 'expense'; value: ExpenseDetails; activity?: Activity; operationId?: string; parentOperationIds?: string[]; causalAncestorOperationIds?: string[]; resurrectionOfOperationIds?: string[]; requireVerifiedCausality?: true; ancestorProofs?: ExpenseRevisionProof[]; historicalMemberReceipts?: HistoricalMemberReceipt[] }
  | { kind: 'settlement'; value: Settlement; activity?: Activity; operationId?: string; parentOperationIds?: string[]; causalAncestorOperationIds?: string[]; requireVerifiedCausality?: true; ancestorProofs?: ExpenseRevisionProof[] }
  | { kind: 'personal_finance_link'; value: PersonalFinanceLink; activity?: Activity; operationId?: string; parentOperationIds?: string[]; causalAncestorOperationIds?: string[] }
) & { causalEnvelopeVersion?: 1; causalEnvelopeHash?: string; acceptVerifiedSharedHead?: true };

export interface OutboxLeaseRequest {
  /** The authenticated cloud account. Local repository tools may omit it. */
  publisherUid?: string;
  owner: string;
  /** @deprecated Ignored. Lease time is taken from the repository-controlled clock. */
  now?: number;
  leaseMs: number;
  limit: number;
  operationId?: string;
  groupId?: string;
  invitationGroupId?: string;
}
export interface InvitationPublicationRequest {
  id: string;
  token: string;
  groupId: string;
  targetMemberId: string;
  createdByUID: string;
  allowedEmail?: string | null;
  expiresAt: number;
  protocolVersion?: 2;
  slots?: Record<string, string>;
}

export interface OutboxClaimResult {
  claimed: OutboxOperation[];
  blocked: Array<{ operation: OutboxOperation; reason: 'waiting' | 'missing_dependency' | 'dependency_cycle' | 'publication_not_authorized'; dependencyIds: string[] }>;
  permanentlyRejected: OutboxOperation[];
}
export interface OutboxAcknowledgement { operationId: string; acknowledgementId: string; leaseOwner: string; leaseToken: string; acknowledgedAt?: number; }
export interface OutboxLeaseMutation { operationId: string; leaseOwner: string; leaseToken: string; error?: string; nextAttemptAt?: number; code?: string; message?: string; }
export interface MutationResult<T> { value: T; operationId: string; duplicate: boolean; }
export type ConflictResolution =
  | { choice: 'keep_local'; expectedRevision: number; actor: ActorContext }
  | { choice: 'accept_remote'; expectedRevision: number; actor: ActorContext }
  | { choice: 'merged'; expectedRevision: number; actor: ActorContext; value: ExpenseDetails };

export interface RepositoryChange {
  groupId: string;
  source: 'local' | 'remote';
  entityKind: string;
  entityId: string;
}

export interface CloudGroupMetadataPatch {
  name?: string;
  logoDataUrl?: string | null;
  description?: string;
  currency?: string;
  archivedAt?: number;
  deletedAt?: number;
  deletedBy?: string;
  deletedByName?: string;
  updatedAt: number;
  inviteToken?: string;
  inviteTokenStatus?: 'active' | 'revoked';
  accessCode?: string;
  accessCodeStatus?: 'active' | 'revoked';
  revision?: number;
  lastOperationId?: string;
  cloudDeletedMemberUIDs?: string[];
  departedMemberUIDs?: string[];
  departedMemberIds?: string[];
  isTerminal?: boolean;
  terminalClosedAt?: number;
  terminalClosedBy?: string;
  terminalReason?: string;
  deletionStatus?: import('./domain').CloudDeletionStatus;
  cleanupStatus?: import('./domain').Group['cleanupStatus'];
  cleanupLease?: import('./domain').CleanupLeaseRecord | null;
}

/**
 * Idempotency is local to a stable actor/device namespace. A future sync engine must retain immutable
 * operation IDs, retry the same ID, and surface cross-device duplicate intent as a conflict; it cannot
 * claim exactly-once cloud execution from this repository contract.
 */
export interface GroupExpenseRepository {
  initialize(): Promise<void>;
  close(): void;
  subscribe(groupId: string, listener: (change: RepositoryChange) => void): () => void;
  subscribeAll(listener: (change: RepositoryChange) => void): () => void;

  getGroup(id: string): Promise<Group | undefined>;
  listGroups(page: PageRequest): Promise<Page<Group>>;
  listMembers(groupId: string, page: PageRequest): Promise<Page<Member>>;
  listExpenses(groupId: string, page: PageRequest): Promise<Page<Expense>>;
  getExpenseDetails(id: string): Promise<ExpenseDetails | undefined>;
  listSettlements(groupId: string, page: PageRequest): Promise<Page<Settlement>>;
  getSettlement(id: string): Promise<Settlement | undefined>;
  listActivity(groupId: string, page: PageRequest): Promise<Page<Activity>>;
  listPendingOutbox(page: PageRequest): Promise<Page<OutboxOperation>>;
  readGroupPaymentOperations(operationIds: string[]): Promise<OutboxOperation[]>;
  requestInvitationPublication(invitation: InvitationPublicationRequest): Promise<OutboxOperation>;
  requestGroupPublication(groupId: string, uid: string, credentials?: { inviteToken: string; accessCode: string }): Promise<Group>;
  cacheGroupJoinCredentials(groupId: string, credentials: { inviteToken?: string; accessCode?: string }): Promise<Group | undefined>;
  claimOutboxOperations(request: OutboxLeaseRequest): Promise<OutboxClaimResult>;
  acknowledgeOutboxOperation(acknowledgement: OutboxAcknowledgement): Promise<OutboxOperation>;
  recordOutboxRetryableFailure(input: OutboxLeaseMutation): Promise<OutboxOperation>;
  recordOutboxPermanentRejection(input: OutboxLeaseMutation): Promise<OutboxOperation>;
  clearRejectedOutboxErrors(groupId: string): Promise<number>;
  getCloudOutboxDetails(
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
  }>;
  recoverExpiredOutboxLeases(now?: number): Promise<number>;
  listConflicts(groupId: string, page: PageRequest): Promise<Page<RepositoryConflict>>;
  getMigrationMetadata(key: string): Promise<MigrationMetadata | undefined>;
  listMigrationMetadata(page: PageRequest): Promise<Page<MigrationMetadata>>;
  quarantineLegacyRecord(input: Omit<LegacyQuarantineRecord, 'id' | 'quarantinedAt' | 'sourcePayloadHash' | 'sourcePayloadHashVersion' | 'repairStatus' | 'repairHistory'> & { id?: string; quarantinedAt?: number }): Promise<LegacyQuarantineRecord>;
  getQuarantinedRecord(id: string): Promise<LegacyQuarantineRecord | undefined>;
  listQuarantinedRecordsByAttempt(importAttemptId: string, page: PageRequest): Promise<Page<LegacyQuarantineRecord>>;
  listQuarantinedRecordsByEntity(originalEntityId: string, page: PageRequest): Promise<Page<LegacyQuarantineRecord>>;
  listQuarantinedRecords(page: PageRequest): Promise<Page<LegacyQuarantineRecord>>;
  markQuarantineReviewed(id: string): Promise<LegacyQuarantineRecord>;
  markQuarantineRepaired(id: string, repairedCanonical: unknown): Promise<LegacyQuarantineRecord>;
  listPersonalFinanceLinks(groupId: string, page: PageRequest): Promise<Page<PersonalFinanceLink>>;

  createGroup(input: Omit<Group, 'revision' | 'localRevision' | 'lastSyncedRevision' | 'payloadHash' | 'lastSyncedHash' | 'causalHeadOperationIds' | 'syncStatus' | 'provenance'>, actor: ActorContext): Promise<Group>;
  createGroupWithAdminMember(
    groupInput: Omit<Group, 'revision' | 'localRevision' | 'lastSyncedRevision' | 'payloadHash' | 'lastSyncedHash' | 'causalHeadOperationIds' | 'syncStatus' | 'provenance'>,
    memberInput: Omit<Member, 'revision' | 'localRevision' | 'lastSyncedRevision' | 'payloadHash' | 'lastSyncedHash' | 'causalHeadOperationIds' | 'syncStatus' | 'provenance'>,
    actor: ActorContext
  ): Promise<{ group: Group; member: Member }>;
  updateGroup(id: string, patch: Partial<Pick<Group, 'name' | 'logoDataUrl' | 'description' | 'currency' | 'archivedAt' | 'localRetainedAt' | 'localRetainedBy' | 'inviteToken' | 'accessCode' | 'inviteTokenStatus' | 'accessCodeStatus'>>, actor: ActorContext): Promise<Group>;
  deleteGroup(id: string, actor: ActorContext): Promise<Group>;
  retainGroupLocally(id: string): Promise<Group>;
  retainGroupLocallyForAccount(groupId: string, accountId: string): Promise<Group>;
  setGroupArchivedLocally(groupId: string, accountId: string, archived: boolean): Promise<void>;
  syncCloudGroupMetadata(groupId: string, patch: CloudGroupMetadataPatch): Promise<Group | undefined>;
  markGroupDeletedLocally(groupId: string, info: { deletedAt: number; deletedBy?: string; deletedByName?: string; unpublishedOnly?: boolean }): Promise<Group>;
  restoreGroupLocally(groupId: string, updatedAt?: number): Promise<Group>;
  hardDeleteGroupPermanently(groupId: string, unpublishedOwnerUid?: string): Promise<void>;
  inspectUnpublishedGroupsForReset(ownerUid: string): Promise<{
    eligibleGroupIds: string[];
    blockingReason?: string;
  }>;
  purgeUnpublishedGroupsForReset(ownerUid: string, restoreId?: string): Promise<string[]>;

  createMember(input: Omit<Member, 'revision' | 'localRevision' | 'lastSyncedRevision' | 'payloadHash' | 'lastSyncedHash' | 'causalHeadOperationIds' | 'syncStatus' | 'provenance'>, actor: ActorContext): Promise<Member>;
  updateMember(groupId: string, id: string, patch: Partial<Pick<Member, 'displayName' | 'role' | 'status' | 'accountUid' | 'email' | 'phone' | 'upiId' | 'photoURL' | 'leftAt' | 'removedAt' | 'cloudDeletionConsentAt' | 'reinvitedAt' | 'reinvitedBy'>>, actor: ActorContext): Promise<Member>;
  removeMember(groupId: string, id: string, actor: ActorContext): Promise<Member>;
  leaveGroup(groupId: string, id: string, actor: ActorContext): Promise<Member>;
  reinviteMember(groupId: string, id: string, params: { email?: string | null; displayName?: string; invitedBy?: string }, actor: ActorContext): Promise<Member>;
  applyIdentityCorrectionLocally(groupId: string, patches: Array<{ memberId: string; status: Member['status']; accountUid: string | null; email: string | null; photoURL?: string | null }>, actor: ActorContext): Promise<Member[]>;

  createExpense(input: ExpenseWrite, actor: ActorContext): Promise<ExpenseDetails>;
  updateExpense(id: string, patch: Partial<Pick<Expense, 'title' | 'amountPaise' | 'currency' | 'splitMode' | 'date' | 'time' | 'categoryId' | 'description'>>, payers: ExpenseWrite['payers'], splits: ExpenseWrite['splits'], actor: ActorContext): Promise<ExpenseDetails>;
  deleteExpense(id: string, actor: ActorContext): Promise<Expense>;

  createSettlement(input: Omit<Settlement, 'revision' | 'localRevision' | 'lastSyncedRevision' | 'payloadHash' | 'lastSyncedHash' | 'causalHeadOperationIds' | 'syncStatus' | 'provenance'>, actor: ActorContext): Promise<Settlement>;
  updateSettlement(id: string, patch: Partial<Pick<Settlement, 'status' | 'confirmedAt' | 'rejectedAt' | 'reversedAt' | 'amountPaise' | 'date' | 'note' | 'payerMemberId' | 'receiverMemberId' | 'classification'>>, actor: ActorContext): Promise<Settlement>;
  deleteSettlement(id: string, actor: ActorContext): Promise<Settlement>;

  savePersonalFinanceLink(input: Omit<PersonalFinanceLink, 'revision' | 'localRevision' | 'lastSyncedRevision' | 'payloadHash' | 'lastSyncedHash' | 'causalHeadOperationIds' | 'syncStatus' | 'provenance'>, actor: ActorContext): Promise<PersonalFinanceLink>;
  deletePersonalFinanceLink(id: string, actor: ActorContext): Promise<PersonalFinanceLink>;

  applyRemoteRecord(record: RemoteRecord): Promise<void>;
  putMigrationMetadata(metadata: MigrationMetadata): Promise<void>;
  resolveConflict(id: string, resolution: ConflictResolution): Promise<RepositoryConflict>;
  importLegacyBatch(batch: LegacyImportBatch): Promise<void>;

  setActiveAccountKey(accountKey: string): void;
  evaluateGroupDeletionEligibility(
    groupId: string,
    accountKey?: string,
    actorUid?: string,
    options?: { verifiedCloudAbsence?: boolean; cloudRecoveryStatus?: 'not_found' },
  ): Promise<import('./domain').GroupDeletionEligibilityResult>;
  verifyEligibilityAndRecordDeletionIntent(params: {
    groupId: string;
    accountKey: string;
    mode: import('./domain').GroupDeletionMode;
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
    eligibility: import('./domain').GroupDeletionEligibilityResult;
    group: Group;
    knownExpenseIds: string[];
    knownSettlementIds: string[];
    unresolvedOperationIds: string[];
    unresolvedOperationOriginalStatuses: Record<string, OutboxOperation['status']>;
    journal: import('./domain').GroupDeletionJournalRecord;
  }>;
  isGroupTombstoned(groupId: string, accountKey?: string): Promise<boolean>;
  getFinancialSyncCheckpoint(groupId: string, accountKey?: string): Promise<number | undefined>;
  setFinancialSyncCheckpoint(groupId: string, revision: number, accountKey?: string): Promise<void>;
  clearFinancialSyncCheckpoint(groupId: string, accountKey?: string): Promise<void>;
  getGroupTombstone(groupId: string, accountKey?: string): Promise<import('./domain').GroupTombstoneRecord | undefined>;
  clearTombstoneForExplicitRejoin(groupId: string, accountKey: string): Promise<void>;
  listGroupTombstones(accountKey?: string): Promise<import('./domain').GroupTombstoneRecord[]>;
  listDeletionJournals(accountKey?: string): Promise<import('./domain').GroupDeletionJournalRecord[]>;
  getDeletionJournal(groupId: string, accountKey: string): Promise<import('./domain').GroupDeletionJournalRecord | undefined>;
  putDeletionJournal(record: import('./domain').GroupDeletionJournalRecord): Promise<void>;
  compactCompletedDeletionJournal(groupId: string, accountKey: string, completedAt?: number): Promise<void>;
  purgeGroupStoresAndRecordTombstone(params: {
    groupId: string;
    accountKey: string;
    deletedBy: string;
    mode: import('./domain').GroupDeletionMode;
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
  }): Promise<void>;
  enqueueCloudDeletionNotification(params: {
    groupId: string;
    accountUid: string;
    financialRevision: number;
    opId?: string;
    action?: 'leave' | 'terminal_close';
    memberId?: string;
  }): Promise<void>;
  listCloudDeleteQueue(accountUid?: string): Promise<import('./domain').CloudDeleteQueueRecord[]>;
  putCloudDeleteQueueRecord(record: import('./domain').CloudDeleteQueueRecord): Promise<void>;
  removeCloudDeleteQueueRecord(accountUid: string, groupId: string): Promise<void>;

  exportBackupSnapshot(accountKey?: string): Promise<GroupExpenseRepositorySnapshot>;
  restoreBackupSnapshot(params: {
    snapshot: GroupExpenseRepositorySnapshot | undefined;
    deletedGroupIds: ReadonlySet<string>;
    accountKey?: string;
    notify?: boolean;
    expectedRemovedUnpublishedGroupIds?: ReadonlySet<string>;
    restoreId?: string;
    tombstonesToApply?: readonly GroupTombstoneRecord[];
  }): Promise<{ restoredGroupIds: string[]; skippedDeletedGroupIds: string[]; alreadyApplied?: boolean }>;
  purgeAccountSharedGroupCache(accountKey: string, accountUid: string): Promise<void>;
}

export interface GroupExpenseRepositorySnapshot {
  version: 1;
  exportedAt: number;
  groups: Group[];
  members: Member[];
  expenses: Expense[];
  payers: ExpensePayer[];
  splits: ExpenseSplit[];
  settlements: Settlement[];
  activity: Activity[];
  links: PersonalFinanceLink[];
  /** Non-replayable recovery context; leased operations are exported as pending without leases. */
  recoveryOutbox?: OutboxOperation[];
  unresolvedConflicts?: RepositoryConflict[];
  idempotencyMappings?: Array<{ key: string; payloadHash: string; operationId: string; resultSnapshot: unknown; createdAt: number }>;
  deletionTombstones?: GroupTombstoneRecord[];
  deletionJournals?: GroupDeletionJournalRecord[];
}

export interface LegacyImportBatch {
  groups: Group[];
  members: Member[];
  expenses: Array<{ expense: Expense; payers: ExpensePayer[]; splits: ExpenseSplit[] }>;
  settlements: Settlement[];
  activity: Activity[];
  links: PersonalFinanceLink[];
  outbox: OutboxOperation[];
  idempotencyMappings: Array<{ key: string; payloadHash: string; operationId: string; resultSnapshot: unknown; createdAt: number }>;
  migrationMetadata: MigrationMetadata;
}

export class RepositoryStorageError extends Error {
  readonly code: 'unavailable' | 'quota_exceeded' | 'transaction_aborted' | 'conflict' | 'unknown';
  readonly originalCause?: unknown;

  constructor(code: RepositoryStorageError['code'], message: string, cause?: unknown) {
    super(message);
    this.name = 'RepositoryStorageError';
    this.code = code;
    this.originalCause = cause;
  }
}
