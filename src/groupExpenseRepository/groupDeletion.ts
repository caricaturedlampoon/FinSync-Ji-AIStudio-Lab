import type { GroupExpenseRepository } from './repository';
import type {
  ActorContext,
  DeletionJournalStage,
  GroupDeletionJournalRecord,
  GroupDeletionMode,
} from './domain';

const STAGE_ORDER: Record<DeletionJournalStage, number> = {
  INTENT_RECORDED: 1,
  SYNC_SHUTDOWN: 2,
  PERSONAL_LEDGER_APPLIED: 3,
  IDB_GROUP_PURGED: 4,
  BALANCES_VERIFIED: 5,
  DELETION_FINALIZED: 6,
  COMPLETED: 7,
};

function reachedStage(
  current: DeletionJournalStage | undefined,
  target: DeletionJournalStage,
): boolean {
  if (!current) return false;
  return STAGE_ORDER[current] >= STAGE_ORDER[target];
}

const groupDeletionEpochs = new Map<string, number>();
const groupAbortControllers = new Map<string, Set<AbortController>>();

export function getGroupDeletionEpoch(groupId: string): number {
  return groupDeletionEpochs.get(groupId) ?? 0;
}

export function registerGroupAbortController(groupId: string, controller: AbortController): () => void {
  let set = groupAbortControllers.get(groupId);
  if (!set) {
    set = new Set();
    groupAbortControllers.set(groupId, set);
  }
  set.add(controller);
  return () => {
    const existing = groupAbortControllers.get(groupId);
    if (!existing) return;
    existing.delete(controller);
    if (existing.size === 0) groupAbortControllers.delete(groupId);
  };
}

export function abortGroupDeletionOperations(groupId: string): number {
  const nextEpoch = getGroupDeletionEpoch(groupId) + 1;
  groupDeletionEpochs.set(groupId, nextEpoch);
  const controllers = groupAbortControllers.get(groupId);
  if (controllers) {
    for (const controller of controllers) {
      try {
        controller.abort();
      } catch {
        /* ignore abort errors */
      }
    }
    groupAbortControllers.delete(groupId);
  }
  return nextEpoch;
}

async function readAllPages<T>(
  readPage: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await readPage(cursor);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

export interface ExecuteDurableGroupDeletionParams {
  repo: GroupExpenseRepository;
  groupId: string;
  mode: GroupDeletionMode;
  accountKey: string;
  actorUid: string;
  accountUid?: string;
  expectedFingerprint?: string;
  computeFingerprint?: (params: {
    groupId: string;
    knownExpenseIds: string[];
    knownSettlementIds: string[];
  }) => string;
  stopSyncBridge?: (groupId: string) => void;
  applyPersonalLedgerDeletion: (params: {
    groupId: string;
    mode: GroupDeletionMode;
    knownExpenseIds: string[];
    knownSettlementIds: string[];
  }) => Promise<void>;
  verifyPersonalLedgerBalances?: (params: {
    groupId: string;
    mode?: GroupDeletionMode;
    knownExpenseIds: string[];
    knownSettlementIds: string[];
  }) => Promise<{ ok: boolean; reason?: string }>;
  /** Skips enqueueing cloudDeleteQueue (used when group.leave was already synced & confirmed prior to purge). */
  skipCloudDeleteQueue?: boolean;
  requireCloudClosure?: boolean;
  confirmCloudClosure?: (groupId: string) => Promise<{ ok: boolean; reason?: string }>;
  /** Testing hook to simulate an abrupt crash right after completing a given stage. */
  simulateCrashAfterStage?: DeletionJournalStage;
  /** Set only after authoritative server lookup returned not_found. */
  cloudAbsenceStatus?: 'not_found';
  /** Required only for exceptional local removal when unresolved outbox operations exist. */
  unresolvedOperationDiscardConsent?: boolean;
  unresolvedOperationDiscardReason?: string;
}

export interface ExecuteSequencedGroupClosureParams extends ExecuteDurableGroupDeletionParams {
  actor: ActorContext;
  cloudDeletionEnabled?: boolean;
  syncGroupOutbox?: (groupId: string) => Promise<void>;
  onBeforeLocalPurge?: (groupId: string) => void;
}

export class DeletionCrashSimulationError extends Error {
  constructor(readonly stage: DeletionJournalStage) {
    super(`Simulated crash after stage ${stage}`);
    this.name = 'DeletionCrashSimulationError';
  }
}

export async function executeDurableGroupDeletion(
  params: ExecuteDurableGroupDeletionParams,
): Promise<GroupDeletionJournalRecord> {
  const {
    repo,
    groupId,
    mode,
    accountKey,
    actorUid,
    accountUid,
    expectedFingerprint,
    computeFingerprint,
    stopSyncBridge,
    confirmCloudClosure,
    applyPersonalLedgerDeletion,
    verifyPersonalLedgerBalances,
    simulateCrashAfterStage,
    unresolvedOperationDiscardConsent,
    unresolvedOperationDiscardReason,
  } = params;

  await repo.initialize();
  const now = Date.now();
  const savedJournal = await repo.getDeletionJournal(groupId, accountKey);
  const existingJournal = savedJournal?.status === 'failed' && savedJournal.cloudClosureRequired &&
    savedJournal.stage === 'INTENT_RECORDED' ? undefined : savedJournal;
  if (existingJournal?.status === 'completed' && existingJournal.stage === 'COMPLETED') {
    return existingJournal;
  }

  const effectiveMode = existingJournal?.mode ?? mode;
  if (effectiveMode === 'remove_ledger' && !verifyPersonalLedgerBalances) {
    throw new Error('Personal ledger balance verification callback is required for remove_ledger deletion.');
  }

  let group = await repo.getGroup(groupId);
  let knownExpenseIds = existingJournal?.knownExpenseIds;
  let knownSettlementIds = existingJournal?.knownSettlementIds;
  let unresolvedOperationIds = existingJournal?.unresolvedOperationIds ?? [];
  let unresolvedOperationOriginalStatuses = existingJournal?.unresolvedOperationOriginalStatuses ?? {};
  let journal: GroupDeletionJournalRecord;

  // Gate 1 / Stage 1: Atomically verify eligibility, check fingerprint, and record INTENT_RECORDED in a single IDB transaction.
  if (!existingJournal) {
    const intent = await repo.verifyEligibilityAndRecordDeletionIntent({
      groupId,
      accountKey,
      mode: effectiveMode,
      actorUid,
      startedAt: now,
      requireCloudClosure: params.requireCloudClosure,
      expectedFingerprint: effectiveMode === 'remove_ledger' ? expectedFingerprint : undefined,
      computeFingerprint: effectiveMode === 'remove_ledger' ? computeFingerprint : undefined,
      cloudRecoveryStatus: params.cloudAbsenceStatus ?? undefined,
      unresolvedOperationDiscardConsent,
      unresolvedOperationDiscardReason,
    });
    group = intent.group;
    knownExpenseIds = intent.knownExpenseIds;
    knownSettlementIds = intent.knownSettlementIds;
    unresolvedOperationIds = intent.unresolvedOperationIds;
    unresolvedOperationOriginalStatuses = intent.unresolvedOperationOriginalStatuses;
    journal = intent.journal;
    if (simulateCrashAfterStage === 'INTENT_RECORDED') {
      throw new DeletionCrashSimulationError('INTENT_RECORDED');
    }
  } else {
    if (existingJournal.unresolvedOperationIds?.length && existingJournal.unresolvedOperationDiscardConsent !== true) {
      throw new Error('Explicit discard confirmation is required before resuming local removal with unresolved operations.');
    }
    if (!knownExpenseIds || !knownSettlementIds) {
      const [expenses, settlements] = await Promise.all([
        readAllPages((cursor) => repo.listExpenses(groupId, { limit: 200, cursor })),
        readAllPages((cursor) => repo.listSettlements(groupId, { limit: 200, cursor })),
      ]);
      knownExpenseIds = expenses.map((e) => e.id);
      knownSettlementIds = settlements.map((s) => s.id);
    }
    if (!reachedStage(existingJournal.stage, 'PERSONAL_LEDGER_APPLIED')) {
      if (!group) {
        throw new Error('This group is no longer present locally.');
      }
      const eligibility = await repo.evaluateGroupDeletionEligibility(
        groupId,
        accountKey,
        actorUid,
        existingJournal.cloudRecoveryStatus === 'not_found'
          ? { verifiedCloudAbsence: true, cloudRecoveryStatus: 'not_found' }
          : undefined,
      );
      if (!eligibility.eligible) {
        throw new Error(eligibility.reasons[0] || 'This group is not eligible for deletion.');
      }
      if (effectiveMode === 'remove_ledger' && expectedFingerprint && computeFingerprint && !existingJournal.snapshotFingerprint) {
        const currentFingerprint = computeFingerprint({ groupId, knownExpenseIds, knownSettlementIds });
        if (currentFingerprint !== expectedFingerprint) {
          throw new Error('Balances or transactions changed since the preview was generated. Please review the updated preview and confirm again.');
        }
      }
    }
    journal = { ...existingJournal, updatedAt: now };
  }

  const checkpoint = async (stage: DeletionJournalStage, extra?: Partial<GroupDeletionJournalRecord>) => {
    journal = {
      ...journal,
      ...extra,
      stage,
      updatedAt: Date.now(),
    };
    await repo.putDeletionJournal(journal);
    if (simulateCrashAfterStage === stage) {
      throw new DeletionCrashSimulationError(stage);
    }
  };

  try {
    if (journal.cloudClosureRequired && !journal.cloudClosureConfirmed) {
      if (!confirmCloudClosure) throw new Error('Cloud closure must be confirmed before local deletion can resume.');
      const result = await confirmCloudClosure(groupId);
      if (!result.ok) {
        journal = { ...journal, status: 'failed' };
        throw new Error(result.reason ?? 'Shared terminal closure was blocked.');
      }
      journal = { ...journal, cloudClosureConfirmed: true, updatedAt: Date.now() };
      await repo.putDeletionJournal(journal);
    }
    // Stage 2: Sync shutdown & abort inflight outbox / listeners
    abortGroupDeletionOperations(groupId);
    stopSyncBridge?.(groupId);
    if (!reachedStage(existingJournal?.stage, 'SYNC_SHUTDOWN')) {
      await checkpoint('SYNC_SHUTDOWN');
    }

    // Stage 3: Apply personal ledger impact (Mode A: clear group reference; Mode B: strip & recalc)
    if (!reachedStage(existingJournal?.stage, 'PERSONAL_LEDGER_APPLIED')) {
      await applyPersonalLedgerDeletion({
        groupId,
        mode: effectiveMode,
        knownExpenseIds,
        knownSettlementIds,
      });
      await checkpoint('PERSONAL_LEDGER_APPLIED');
    }

    // Stage 4: Atomically purge (or detach multi-account) group IDB stores & record account tombstone
    // The cleanup worker requires the completed journal as well as this tombstone.
    if (!reachedStage(existingJournal?.stage, 'IDB_GROUP_PURGED')) {
      await repo.purgeGroupStoresAndRecordTombstone({
        groupId,
        accountKey,
        deletedBy: actorUid,
        mode: effectiveMode,
        deletedAt: journal.startedAt,
        enqueueCloudNotification: false,
        financialRevision: group?.revision,
        unresolvedOperationIds,
        unresolvedOperationOriginalStatuses,
        unresolvedOperationDisposition: journal.unresolvedOperationDisposition,
        unresolvedOperationDiscardConsent: journal.unresolvedOperationDiscardConsent,
        unresolvedOperationDiscardReason: journal.unresolvedOperationDiscardReason,
      });
      await checkpoint('IDB_GROUP_PURGED');
    }

    // Stage 5: Verify personal ledger consistency (mandatory for Mode B)
    if (!reachedStage(existingJournal?.stage, 'BALANCES_VERIFIED')) {
      if (effectiveMode === 'remove_ledger' && !verifyPersonalLedgerBalances) {
        throw new Error('Personal ledger balance verification callback is required for remove_ledger deletion.');
      }
      if (verifyPersonalLedgerBalances) {
        const verification = await verifyPersonalLedgerBalances({
          groupId,
          mode: effectiveMode,
          knownExpenseIds,
          knownSettlementIds,
        });
        if (!verification.ok) {
          throw new Error(verification.reason || 'Personal balance verification failed after deletion.');
        }
      }
      await checkpoint('BALANCES_VERIFIED');
    }

    // Stage 6: Finalize deletion barrier
    if (!reachedStage(existingJournal?.stage, 'DELETION_FINALIZED')) {
      await checkpoint('DELETION_FINALIZED');
    }

    // Stage 7: Persist the cleanup job before marking the journal complete. The worker
    // waits for completion, so a crash cannot lose the job or start it before local purge.
    const completedAt = Date.now();
    const completedJournal: GroupDeletionJournalRecord = {
      ...journal,
      stage: 'COMPLETED',
      status: 'completed',
      completedAt,
      lastError: undefined,
      updatedAt: completedAt,
    };

    const pubState = group?.publicationState ?? completedJournal.publicationState;
    const isShared = (pubState !== undefined && pubState !== 'local_only') || Boolean(group?.publicationIntent);
    const effectiveAccountUid =
      accountUid && accountUid !== 'user_me'
        ? accountUid
        : (actorUid && actorUid !== 'user_me' ? actorUid : undefined);
    const resolvedAction = completedJournal.actionType;
    if (!params.skipCloudDeleteQueue && isShared && effectiveAccountUid && resolvedAction !== 'local_remove') {
      await repo.enqueueCloudDeletionNotification({
        groupId,
        accountUid: effectiveAccountUid,
        financialRevision: group?.revision ?? 0,
        action: resolvedAction === 'leave' ? 'leave' : 'terminal_close',
      });
    }
    await repo.putDeletionJournal(completedJournal);
    journal = completedJournal;

    if (simulateCrashAfterStage === 'COMPLETED') {
      throw new DeletionCrashSimulationError('COMPLETED');
    }
    return journal;
  } catch (error) {
    if (error instanceof DeletionCrashSimulationError) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    await repo.putDeletionJournal({
      ...journal,
      status: journal.status === 'failed' ? 'failed' : 'in_progress',
      lastError: message,
      updatedAt: Date.now(),
    }).catch(() => {});
    throw error;
  }
}

/**
 * Enforces strict group closure sequencing before performing local deletion/purge:
 * - For non-last active members of published/shared groups (`actionType === 'leave'`):
 *   1. Validate departing member's exact ₹0.00 balance & zero conflicts;
 *   2. Run final synchronization for any pending financial outbox operations;
 *   3. Check the release gate before any local mutation or purge;
 *   4. Commit `repo.leaveGroup` and sync `group.leave` to cloud;
 *   5. Confirm `group.leave` acknowledged & member status `'left'` synced (`pendingCount === 0 && failedCount === 0`);
 *   6. Only then invoke `executeDurableGroupDeletion` (Mode A `keep_ledger` or Mode B `remove_ledger`).
 * - Shared terminal closure syncs first and confirms the cloud transition before applying local deletion.
 */
export async function executeSequencedGroupClosure(
  params: ExecuteSequencedGroupClosureParams,
): Promise<GroupDeletionJournalRecord> {
  const {
    repo,
    groupId,
    accountKey,
    actorUid,
    actor,
    cloudAbsenceStatus,
    cloudDeletionEnabled = false,
    syncGroupOutbox,
    onBeforeLocalPurge,
    ...durableParams
  } = params;

  await repo.initialize();
  const existingJournal = await repo.getDeletionJournal(groupId, accountKey);
  if (existingJournal?.status === 'completed' && existingJournal.stage === 'COMPLETED') {
    return existingJournal;
  }

  // If a crash happened mid-purge during an already-authorized deletion journal, resume directly.
  if (existingJournal?.status === 'in_progress') {
    onBeforeLocalPurge?.(groupId);
    return executeDurableGroupDeletion({ ...durableParams, repo, groupId, accountKey, actorUid });
  }

  const group = await repo.getGroup(groupId);
  if (!group) {
    throw new Error('This group is no longer present locally.');
  }
  const isSharedGroup =
    (group.publicationState !== undefined && group.publicationState !== 'local_only') ||
    Boolean(group.publicationIntent);

  let eligibility = await repo.evaluateGroupDeletionEligibility(
    groupId,
    accountKey,
    actorUid,
    cloudAbsenceStatus === 'not_found'
      ? { verifiedCloudAbsence: true, cloudRecoveryStatus: 'not_found' }
      : undefined,
  );
  const isVerifiedMissingCloud = cloudAbsenceStatus === 'not_found' && eligibility.actionType === 'local_remove';
  if (!isVerifiedMissingCloud && isSharedGroup && cloudDeletionEnabled && eligibility.actionType === 'terminal_close') {
    if (!syncGroupOutbox || !durableParams.confirmCloudClosure) {
      throw new Error('Shared terminal closure requires final synchronization and cloud confirmation.');
    }
    await syncGroupOutbox(groupId);
    onBeforeLocalPurge?.(groupId);
    return executeDurableGroupDeletion({ ...durableParams, repo, groupId, accountKey, actorUid, requireCloudClosure: true });
  }

  if (!isVerifiedMissingCloud && isSharedGroup && eligibility.actionType === 'leave') {
    if (!cloudDeletionEnabled) {
      throw new Error(
        'Shared cloud departure is disabled in this release.',
      );
    }

    if (eligibility.unresolvedConflictCount > 0) {
      throw new Error(eligibility.reasons[0] || 'Resolve all unresolved sync conflicts before leaving this group.');
    }
    if (eligibility.rejectedCloudOutboxCount > 0) {
      throw new Error(eligibility.reasons[0] || 'Resolve failed cloud sync operations before leaving this group.');
    }

    if (!syncGroupOutbox) {
      throw new Error('Cloud synchronization is required before leaving this group.');
    }
    await syncGroupOutbox(groupId);
    eligibility = await repo.evaluateGroupDeletionEligibility(groupId, accountKey, actorUid);

    if (eligibility.actionType === 'leave' && (eligibility.selfNetBalancePaise ?? 0) !== 0) {
      throw new Error(
        eligibility.reasons[0] ||
          'Your group balance is not settled (non-zero balance remaining). Settle your obligations before leaving this group.',
      );
    }
    if (!eligibility.isReconciled) {
      throw new Error(eligibility.reasons[0] || 'Group ledger reconciliation failed; resolve discrepancies before deleting.');
    }

    const selfMemberId = eligibility.selfMemberId;
    if (!selfMemberId) {
      throw new Error('Active group member record not found for your account.');
    }
    const members = await readAllPages(cursor => repo.listMembers(groupId, { limit: 200, cursor }));
    const currentMember = members.find(m => m.id === selfMemberId);
    if (!currentMember) {
      throw new Error('Active group member record not found for your account.');
    }

    if (currentMember.status !== 'left' && currentMember.status !== 'removed') {
      await repo.leaveGroup(groupId, selfMemberId, actor);
    }

    await syncGroupOutbox(groupId);

    const [confirmedMembers, outboxDetails, pendingOperations] = await Promise.all([
      readAllPages(cursor => repo.listMembers(groupId, { limit: 200, cursor })),
      repo.getCloudOutboxDetails(actorUid, groupId),
      readAllPages(cursor => repo.listPendingOutbox({ limit: 200, cursor })),
    ]);
    const confirmedMember = confirmedMembers.find(m => m.id === selfMemberId);
    const hasBlockingOutboxOps = pendingOperations.some(
      (op) =>
        op.groupId === groupId &&
        op.entityKind !== 'personal_finance_link' &&
        op.operationKind !== 'group.delete',
    );
    const confirmedLeft =
      confirmedMember?.status === 'left' &&
      confirmedMember.syncStatus === 'synced' &&
      outboxDetails.pendingCount === 0 &&
      outboxDetails.failedCount === 0 &&
      !hasBlockingOutboxOps;

    if (!confirmedLeft) {
      throw new Error(
        'Cloud membership departure could not be confirmed yet. Your local group data and balances remain intact; please retry when online.',
      );
    }

    onBeforeLocalPurge?.(groupId);
    return executeDurableGroupDeletion({
      ...durableParams,
      repo,
      groupId,
      accountKey,
      actorUid,
      cloudAbsenceStatus,
      skipCloudDeleteQueue: true,
    });
  }

  onBeforeLocalPurge?.(groupId);
  return executeDurableGroupDeletion({
    ...durableParams,
    repo,
    groupId,
    accountKey,
    actorUid,
    cloudAbsenceStatus,
    skipCloudDeleteQueue: isSharedGroup && !cloudDeletionEnabled,
  });
}

export async function resumePendingDeletionJournals(params: {
  repo: GroupExpenseRepository;
  accountKey: string;
  actorUid: string;
  accountUid?: string;
  confirmCloudClosure?: ExecuteDurableGroupDeletionParams['confirmCloudClosure'];
  stopSyncBridge?: (groupId: string) => void;
  applyPersonalLedgerDeletion: (input: {
    groupId: string;
    mode: GroupDeletionMode;
    knownExpenseIds: string[];
    knownSettlementIds: string[];
  }) => Promise<void>;
  verifyPersonalLedgerBalances?: (input: {
    groupId: string;
    mode?: GroupDeletionMode;
    knownExpenseIds: string[];
    knownSettlementIds: string[];
  }) => Promise<{ ok: boolean; reason?: string }>;
}): Promise<GroupDeletionJournalRecord[]> {
  await params.repo.initialize();
  const journals = await params.repo.listDeletionJournals(params.accountKey);
  const pending = journals.filter((j) => j.status === 'in_progress' && j.stage !== 'COMPLETED');
  const resumed: GroupDeletionJournalRecord[] = [];
  for (const entry of pending) {
    try {
      const done = await executeDurableGroupDeletion({
        repo: params.repo,
        groupId: entry.groupId,
        mode: entry.mode,
        accountKey: params.accountKey,
        actorUid: entry.actorUid || params.actorUid,
        accountUid: params.accountUid,
        confirmCloudClosure: params.confirmCloudClosure,
        stopSyncBridge: params.stopSyncBridge,
        applyPersonalLedgerDeletion: params.applyPersonalLedgerDeletion,
        verifyPersonalLedgerBalances: params.verifyPersonalLedgerBalances,
      });
      resumed.push(done);
    } catch (err) {
      console.warn('[GroupDeletion] Failed to resume pending deletion journal for', entry.groupId, err);
    }
  }
  return resumed;
}
