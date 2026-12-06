export type SyncStatus = 'local' | 'pending' | 'synced' | 'conflict' | 'rejected';
export type ProvenanceKind = 'local' | 'remote' | 'migration';

export interface Provenance {
  kind: ProvenanceKind;
  localIdentityId: string;
  deviceId: string;
  actorMemberId?: string;
  authenticatedUploaderUid?: string;
}

export interface RevisionMetadata {
  revision: number;
  localRevision: number;
  lastSyncedRevision?: number;
  payloadHash?: string;
  lastSyncedHash?: string;
  /** Expense snapshot integrity format. Missing values are legacy schema-v3 hashes. */
  snapshotHashVersion?: 2;
  causalHeadOperationIds: string[];
  /** Known causal ancestors retained to distinguish descendants from concurrent revisions. */
  causalAncestorOperationIds?: string[];
  syncStatus: SyncStatus;
  provenance: Provenance;
}

export interface Group extends RevisionMetadata {
  id: string;
  name: string;
  logoDataUrl?: string | null;
  description?: string;
  currency: string;
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
  deletedAt?: number;
  deletedBy?: string;
  deletedByName?: string;
  localRetainedAt?: number;
  localRetainedBy?: Record<string, number>;
  locallyArchivedBy?: Record<string, true>;
  publicationState?: 'local_only' | 'publication_pending' | 'published';
  publicationIntent?: { ownerUid: string; creatorMemberId: string; groupOperationId: string };
  lastMutationAt?: number;
  inviteToken?: string;
  inviteTokenStatus?: 'active' | 'revoked';
  accessCode?: string;
  accessCodeStatus?: 'active' | 'revoked';
  cloudDeletedMemberUIDs?: string[];
  departedMemberUIDs?: string[];
  /** Stable member-slot ids whose departure makes historical allocation facts protected. */
  departedMemberIds?: string[];
  isTerminal?: boolean;
  terminalClosedAt?: number;
  terminalClosedBy?: string;
  terminalReason?: string;
  deletionStatus?: CloudDeletionStatus;
  cleanupStatus?: 'pending' | 'partial' | 'cleanup_in_progress' | 'cleanup_complete';
  cleanupLease?: CleanupLeaseRecord;
}

export interface CleanupLeaseRecord {
  ownerUid: string;
  leaseId: string;
  fenceToken: number;
  acquiredAt: number;
  expiresAt: number;
}

export type CloudDeletionStatus =
  | 'active'
  | 'terminal'
  | 'cleanup_in_progress'
  | 'cleanup_complete';

/** `left` and `removed` remain valid historical references; only `active` and `pending` members may join new local financial operations. */
export interface Member extends RevisionMetadata {
  id: string;
  groupId: string;
  displayName: string;
  role: 'admin' | 'member';
  status: 'active' | 'pending' | 'removed' | 'left';
  accountUid?: string | null;
  email?: string | null;
  phone?: string | null;
  upiId?: string | null;
  photoURL?: string | null;
  invitedBy?: string;
  leftAt?: number;
  removedAt?: number;
  cloudDeletionConsentAt?: number;
  reinvitedAt?: number;
  reinvitedBy?: string;
  /** Monotonic membership period number; absent legacy records are generation 1. */
  membershipGeneration?: number;
  /** Deterministic member-protection manifest id for this membership period. */
  protectionId?: string;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export type SplitMode = 'equal' | 'exact' | 'percentage' | 'shares' | 'adjustment';

export interface Expense extends RevisionMetadata {
  id: string;
  groupId: string;
  title: string;
  amountPaise: number;
  currency: string;
  splitMode: SplitMode;
  date: string;
  time?: string;
  createdAt: number;
  updatedAt: number;
  categoryId?: string;
  description?: string;
  deletedAt?: number;
}

export interface ExpensePayer {
  id: string;
  groupId: string;
  expenseId: string;
  memberId: string;
  displayName: string;
  amountPaise: number;
}

export interface ExpenseSplit {
  id: string;
  groupId: string;
  expenseId: string;
  memberId: string;
  displayName: string;
  amountPaise: number;
  percentage?: number;
  shares?: number;
  adjustmentPaise?: number;
}

export type SettlementStatus = 'proposed' | 'confirmed' | 'rejected' | 'reversed';
export type SettlementClassification = 'payment' | 'non_cash_adjustment';

export interface Settlement extends RevisionMetadata {
  id: string;
  groupId: string;
  payerMemberId: string;
  receiverMemberId: string;
  amountPaise: number;
  currency: string;
  status: SettlementStatus;
  classification?: SettlementClassification;
  date?: string;
  note?: string;
  createdAt: number;
  updatedAt: number;
  confirmedAt?: number;
  rejectedAt?: number;
  reversedAt?: number;
  deletedAt?: number;
}

export interface Activity {
  id: string;
  groupId: string;
  operationId: string;
  actorMemberId?: string;
  localIdentityId: string;
  deviceId: string;
  type: string;
  entityKind: EntityKind;
  entityId: string;
  description: string;
  createdAt: number;
  metadata?: Record<string, unknown>;
  source: ProvenanceKind;
}

export type EntityKind = 'group' | 'member' | 'expense' | 'settlement' | 'personal_finance_link' | 'invitation';

export type OperationKind =
  | 'group.create' | 'group.update' | 'group.delete' | 'group.leave' | 'group.terminal_close'
  | 'member.create' | 'member.update' | 'member.delete' | 'member.reinvite' | 'member.identity_correct'
  | 'expense.create' | 'expense.update' | 'expense.delete'
  | 'settlement.create' | 'settlement.update' | 'settlement.delete'
  | 'personal_finance_link.create' | 'personal_finance_link.delete'
  | 'expense.resolve_conflict'
  | 'invitation.create' | 'invitation.revoke' | 'invitation.credentials';

export interface OutboxOperation {
  id: string;
  groupId: string;
  entityKind: EntityKind;
  entityId: string;
  operationKind: OperationKind;
  parentOperationIds: string[];
  /** Cross-entity prerequisites such as group creation and referenced member creation. */
  dependencyOperationIds?: string[];
  baseRevision: number;
  resultRevision: number;
  actorMemberId?: string;
  authenticatedUploaderUid?: string;
  localIdentityId: string;
  deviceId: string;
  createdAt: number;
  payloadHash: string;
  payload: unknown;
  previousExpense?: { expense: Expense; payers: ExpensePayer[]; splits: ExpenseSplit[] };
  groupPaymentIntent?: GroupPaymentIntent;
  previousSettlement?: Settlement;
  previousMember?: Member;
  status: 'pending' | 'leased' | 'acknowledged' | 'rejected';
  attemptCount: number;
  lastError?: string;
  leaseOwner?: string;
  leaseToken?: string;
  leaseExpiresAt?: number;
  acknowledgedRevision?: number;
  acknowledgedPayloadHash?: string;
  nextAttemptAt?: number;
  acknowledgedAt?: number;
  acknowledgementId?: string;
  rejectedAt?: number;
  rejectionCode?: string;
  rejectionMessage?: string;
}

export interface RepositoryConflict {
  id: string;
  groupId: string;
  entityKind: EntityKind;
  entityId: string;
  reason: 'remote_while_local_pending' | 'concurrent_revision' | 'migration_collision';
  adoptedSharedHead?: boolean;
  /** Full branch snapshots. Expense snapshots include payer and split rows. */
  localValue: unknown;
  remoteValue?: unknown;
  operationIds: string[];
  sourceOperationIds?: { local: string[]; remote: string[] };
  revisions?: { local?: number; remote?: number };
  payloadHashes?: { local?: string; remote?: string };
  versionTimestamps?: { local?: number; remote?: number };
  createdAt: number;
  resolvedAt?: number;
  resolutionChoice?: 'keep_local' | 'accept_remote' | 'merged';
  resolutionOperationId?: string;
}

export interface MigrationMetadata {
  key: string;
  version: number;
  status: 'not_started' | 'in_progress' | 'complete' | 'failed';
  startedAt?: number;
  completedAt?: number;
  lastError?: string;
  details?: Record<string, unknown>;
}

/** Immutable source archive for legacy records that cannot yet be represented canonically. */
export type SourceFieldPresence = 'present' | 'absent' | 'not_captured';
export interface QuarantineRepairRevision {
  repairedAt: number;
  payloadHash: string;
  canonical: unknown;
}

export interface LegacyQuarantineRecord {
  id: string;
  importAttemptId: string;
  originalEntityId: string;
  originalGroupId?: string;
  sourceStore: string;
  sourceRecordKey: IDBValidKey | string | number;
  originalEntityPayload: unknown;
  originalPayers?: unknown[];
  originalSplits?: unknown[];
  originalSettlements?: unknown[];
  originalActivityReferences?: unknown[];
  /** Distinguishes absent source fields from source data the importer did not capture. */
  sourceFieldPresence?: Partial<Record<'entityPayload' | 'payers' | 'splits' | 'settlements' | 'activityReferences', SourceFieldPresence>>;
  validationErrors: Array<{ code: string; message: string; path?: string }>;
  quarantinedAt: number;
  sourcePayloadHash?: string;
  sourcePayloadHashVersion?: 2;
  provenance?: Record<string, unknown>;
  repairStatus: 'unreviewed' | 'reviewed' | 'repaired';
  repairedAt?: number;
  repairedCanonical?: unknown;
  repairHistory?: QuarantineRepairRevision[];
}

/** Immutable snapshot of a verified remote operation envelope used for causal replay. */
export interface RemoteOperationHistoryRecord {
  recordKey: string;
  operationId: string;
  groupId: string;
  entityKind: EntityKind;
  entityId: string;
  parentOperationIds: string[];
  resultRevision: number;
  payloadHash: string;
  envelopeHash: string;
  recordedAt: number;
}

export interface PersonalFinanceLink extends RevisionMetadata {
  id: string;
  groupId: string;
  groupExpenseId: string;
  personalTransactionId: string;
  mySharePaise: number;
  linkedAt: number;
  deletedAt?: number;
}

export interface GroupPaymentIntent {
  accountId?: string;
  debtLedgerAdjustment?: { counterpartyMemberId: string; debtId: string };
  includeMyShareInPersonal?: boolean;
  time?: string;
}

export interface ActorContext {
  groupPaymentIntent?: GroupPaymentIntent;
  expectedFinancialHead?: string;
  localIdentityId: string;
  deviceId: string;
  actorMemberId?: string;
  authenticatedUploaderUid?: string;
  createdAt?: number;
  /**
   * Optional local keyed idempotency only. Callers that retry a logical mutation must reuse the key.
   * This does not deduplicate intent across devices or provide exactly-once cloud execution.
   */
  idempotencyKey?: string;
}

export interface ExpenseWrite {
  expense: Omit<Expense, keyof RevisionMetadata>;
  payers: Array<Omit<ExpensePayer, 'id' | 'groupId' | 'expenseId'> & { id?: string }>;
  splits: Array<Omit<ExpenseSplit, 'id' | 'groupId' | 'expenseId'> & { id?: string }>;
}

export interface PageRequest {
  limit: number;
  cursor?: string;
}
export interface Page<T> {
  items: T[];
  nextCursor?: string;
}

export type GroupDeletionMode = 'keep_ledger' | 'remove_ledger';

export type LocalCloudRecoveryStatus = 'not_found' | 'permission_denied' | 'network_error' | 'terminal' | 'found';

export type DeletionJournalStage =
  | 'INTENT_RECORDED'
  | 'SYNC_SHUTDOWN'
  | 'PERSONAL_LEDGER_APPLIED'
  | 'IDB_GROUP_PURGED'
  | 'BALANCES_VERIFIED'
  | 'DELETION_FINALIZED'
  | 'COMPLETED';

export interface GroupTombstoneRecord {
  accountKey: string;
  groupId: string;
  deletedAt: number;
  deletedBy: string;
  deletionMode: GroupDeletionMode;
  originRevision?: number;
  clearedAt?: number;
  unresolvedOperationIds?: string[];
  unresolvedOperationOriginalStatuses?: Record<string, OutboxOperation['status']>;
  unresolvedOperationDisposition?: 'discarded_non_publishable';
  unresolvedOperationDiscardConsent?: boolean;
  unresolvedOperationDiscardReason?: string;
}

export interface GroupDeletionJournalRecord {
  accountKey: string;
  groupId: string;
  groupName: string;
  mode: GroupDeletionMode;
  stage: DeletionJournalStage;
  status: 'in_progress' | 'completed' | 'failed';
  actorUid: string;
  startedAt: number;
  updatedAt: number;
  completedAt?: number;
  publicationState?: Group['publicationState'];
  knownExpenseIds: string[];
  knownSettlementIds: string[];
  snapshotFingerprint?: string;
  actionType?: 'leave' | 'terminal_close' | 'local_remove';
  cloudClosureRequired?: boolean;
  cloudClosureConfirmed?: boolean;
  /** Authoritative server absence verified before local-only recovery. */
  cloudRecoveryStatus?: 'not_found';
  cloudRecoveryCheckedAt?: number;
  unresolvedOperationIds?: string[];
  unresolvedOperationOriginalStatuses?: Record<string, OutboxOperation['status']>;
  unresolvedOperationDisposition?: 'discarded_non_publishable';
  unresolvedOperationDiscardConsent?: boolean;
  unresolvedOperationDiscardReason?: string;
  lastError?: string;
  cloudCleanupCompletedAt?: number;
}

export interface CloudDeleteQueueRecord {
  accountUid: string;
  groupId: string;
  opId: string;
  action?: 'leave' | 'terminal_close';
  memberId?: string;
  financialRevision: number;
  status: 'pending' | 'departed' | 'closed' | 'cleaned' | 'blocked' | 'failed';
  attemptCount: number;
  nextAttemptAt?: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export interface GroupDeletionEligibilityResult {
  groupId: string;
  eligible: boolean;
  reasons: string[];
  nonZeroMembers: Array<{
    memberId: string;
    displayName: string;
    status: Member['status'];
    netBalancePaise: number;
  }>;
  selfMemberId?: string;
  selfNetBalancePaise?: number;
  hasActiveOrUnconfirmedMembership?: boolean;
  actionType?: 'leave' | 'terminal_close' | 'local_remove';
  localRemovalReason?: 'departed_member' | 'missing_cloud';
  cloudRecoveryStatus?: LocalCloudRecoveryStatus;
  recoveryWarnings?: string[];
  willCloseGroupPermanently?: boolean;
  activeAuthenticatedCount?: number;
  discardedBalancesCount?: number;
  isLastActiveAuthenticatedMember?: boolean;
  otherActiveAuthenticatedCount?: number;
  unclaimedNonZeroMembers?: Array<{
    memberId: string;
    displayName: string;
    status: Member['status'];
    netBalancePaise: number;
  }>;
  suggestedSettlementCount: number;
  unresolvedConflictCount: number;
  unresolvedOperations?: Array<{
    id: string;
    operationKind: OperationKind;
    status: OutboxOperation['status'];
    description?: string;
    amountPaise?: number;
  }>;
  pendingCloudOutboxCount: number;
  rejectedCloudOutboxCount: number;
  isReconciled: boolean;
  publicationState: Group['publicationState'];
  activeDeletionJournalStage?: DeletionJournalStage;
  deletionStatus?: CloudDeletionStatus;
}

