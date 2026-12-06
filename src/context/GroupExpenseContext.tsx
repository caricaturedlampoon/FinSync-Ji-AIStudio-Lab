/**
 * GroupExpenseContext - React Context Provider for Multi-User Group Expenses
 * Wraps useGroupExpenses hook to make group expense state available throughout the app.
 * Initializes the canonical repository and worker.
 */

import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useGroupExpenses, UseGroupExpensesReturn } from '../hooks/useGroupExpenses';
import { getGlobalGroupRepository, initializeRepositorySingleton } from '../groupExpenseRepository/indexedDbRepository';
import { resumePendingDeletionJournals } from '../groupExpenseRepository/groupDeletion';
import { startOutboxWorker } from '../services/firebase/outboxWorker';
import { CLOUD_GROUP_DELETION_ENABLED, confirmSharedGroupClosure } from '../services/firebase/cloudGroupDeletion';
import { stopGroupSyncBridgeNow } from '../services/firebase/groupSyncBridge';
import { initFirebase } from '../services/firebase/firebaseConfig';
import { firebaseEnvironmentDiagnostic, getRuntimeFirebaseEnvironment } from '../services/firebase/firebaseEnvironment';

import { useAppActions, useAppData } from './AppContext';
import { readGroupAccountingPages, readGroupPosting, readGroupPostingMembership } from '../utils/groupAccountingProjection';
import type { RepositoryChange } from '../groupExpenseRepository/repository';

import { useDebtGroupInputs } from '../hooks/useDebtGroupInputs';
import type { GroupMember } from '../types/groupExpense';

type FinancialChange = Pick<RepositoryChange, 'groupId' | 'entityKind' | 'entityId'>;

interface AndroidGroupExpenseContext extends UseGroupExpensesReturn {
  verifySettlementPosting: (groupId: string, settlementId: string, accountId: string) => Promise<boolean>;
  addMemberToGroup: (groupId: string, member: GroupMember, contactId?: string) => Promise<void>;
  debtGroupInputs: ReturnType<typeof useDebtGroupInputs>;
}

const GroupExpenseContext = createContext<AndroidGroupExpenseContext | null>(null);

export const GroupExpenseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isMigrated, setIsMigrated] = useState(false);
  const [migrationError, setMigrationError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    let stopWorker: (() => void) | undefined;
    (async () => {
      try {
        const environment = getRuntimeFirebaseEnvironment();
        await initializeRepositorySingleton();
        if (!mounted) return;
        if (!environment.verified) {
          console.info('[FinSync:Firebase]', firebaseEnvironmentDiagnostic(environment), environment.reason);
          if (mounted) setIsMigrated(true);
          return;
        }
        if (!initFirebase()) {
          if (mounted) setMigrationError('Firebase application identity mismatch; cloud synchronization blocked.');
          return;
        }
        setIsMigrated(true);
        stopWorker = startOutboxWorker();
      } catch (err: any) {
        if (mounted) {
          setMigrationError(err?.message || 'Migration initialization failed');
        }
      }
    })();
    return () => { mounted = false; stopWorker?.(); };
  }, []);

  const { debts, isStorageHydrated, groupAccountingRestoreVersion } = useAppData();
  const {
    syncGroupExpenseToPassbookAndDebts,
    syncGroupSettlementToPassbookAndDebts,
    reserveGroupContactMemberId,
    syncGroupContacts,
    previewGroupLedgerRemoval,
    applyGroupDeletionToPersonalLedger,
    clearModeBGroupTombstone,
    clearModeAGroupTombstone,
    markGroupTombstonedLocally,
    verifyGroupDeletionLedgerState,
  } = useAppActions();

  const ledgerCallbacks = useMemo(() => ({
    previewGroupLedgerRemoval,
    applyGroupDeletionToPersonalLedger,
    clearModeBGroupTombstone,
    clearModeAGroupTombstone,
    markGroupTombstonedLocally,
    verifyGroupDeletionLedgerState,
  }), [
    previewGroupLedgerRemoval,
    applyGroupDeletionToPersonalLedger,
    clearModeBGroupTombstone,
    clearModeAGroupTombstone,
    markGroupTombstonedLocally,
    verifyGroupDeletionLedgerState,
  ]);

  const groupExpenses = useGroupExpenses(ledgerCallbacks);
  const uid = groupExpenses.groupUser?.uid ?? 'user_me';
  const debtGroupInputs = useDebtGroupInputs(uid, isStorageHydrated && groupExpenses.isGroupAuthReady);
  useEffect(() => {
    if (debtGroupInputs.inputs.length) syncGroupContacts(debtGroupInputs.inputs);
  }, [debtGroupInputs.inputs, syncGroupContacts, debts]);

  const addMember = groupExpenses.addMemberToGroup;
  const addMemberToGroup = useCallback(async (groupId: string, member: GroupMember, contactId?: string) => {
    const memberId = contactId ? await reserveGroupContactMemberId(contactId, groupId) : member.memberId;
    await addMember(groupId, { ...member, memberId });
  }, [addMember, reserveGroupContactMemberId]);

  const verifySettlementPostingRef = useRef<AndroidGroupExpenseContext['verifySettlementPosting']>();
  const verifySettlementPosting = useCallback<AndroidGroupExpenseContext['verifySettlementPosting']>(
    (groupId, settlementId, accountId) =>
      verifySettlementPostingRef.current?.(groupId, settlementId, accountId) ?? Promise.resolve(false),
    [],
  );

  useEffect(() => {
    if (!isStorageHydrated || !groupExpenses.isGroupAuthReady) return;
    const repo = getGlobalGroupRepository();
    const accountKey = uid && uid !== 'user_me' ? `account:${uid}` : 'local:user_me';
    repo.setActiveAccountKey(accountKey);
    let stopped = false;
    let queue = Promise.resolve();
    const schedule = <T,>(work: () => Promise<T>) => {
      const result = queue.then(() => stopped ? undefined : work());
      queue = result.then(() => undefined, error => console.warn('[Group accounting] Local reconciliation failed', error));
      return result;
    };
    const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const isBlockedByDeletion = async (groupId: string): Promise<boolean> => {
      if (await repo.isGroupTombstoned(groupId, accountKey)) return true;
      const journal = await repo.getDeletionJournal(groupId, accountKey);
      return journal?.status === 'in_progress';
    };
    const apply = async (change: FinancialChange,
      membership?: NonNullable<Awaited<ReturnType<typeof readGroupPostingMembership>>>,
      expectedAccountId?: string): Promise<boolean> => {
      if (stopped) return false;
      const retryKey = JSON.stringify([change.groupId, change.entityKind, change.entityId]);
      const timer = retryTimers.get(retryKey);
      if (timer !== undefined) clearTimeout(timer);
      retryTimers.delete(retryKey);
      try {
        if (await isBlockedByDeletion(change.groupId)) return false;
        const posting = await readGroupPosting(repo, uid, change, membership);
        if (stopped || !posting) return false;
        return 'expense' in posting
          ? await syncGroupExpenseToPassbookAndDebts(posting.expense)
          : await syncGroupSettlementToPassbookAndDebts(posting.settlement, expectedAccountId);
      } catch (error) {
        if (!stopped) retryTimers.set(retryKey, setTimeout(() => {
          void schedule(() => apply(change));
        }, 2_000));
        if (expectedAccountId) throw error;
        console.warn('[Group accounting] Retrying local posting', error);
        return false;
      }
    };

    verifySettlementPostingRef.current = async (groupId, entityId, accountId) => {
      try {
        return (await schedule(() => apply({ groupId, entityId, entityKind: 'settlement' }, undefined, accountId))) === true;
      } catch {
        return false;
      }
    };
    const catchUp = async (groupId: string) => {
      if (await isBlockedByDeletion(groupId)) return;
      const membership = await readGroupPostingMembership(repo, uid, groupId);
      if (stopped || !membership) return;
      const [expenses, settlements] = await Promise.all([
        readGroupAccountingPages(page => repo.listExpenses(groupId, page)),
        readGroupAccountingPages(page => repo.listSettlements(groupId, page)),
      ]);
      for (const row of expenses) await apply({ groupId, entityKind: 'expense', entityId: row.id }, membership);
      for (const row of settlements) await apply({ groupId, entityKind: 'settlement', entityId: row.id }, membership);
    };
    const stop = repo.subscribeAll(change => {
      if (change.entityKind === 'expense' || change.entityKind === 'settlement') schedule(() => apply(change));
      if (change.entityKind === 'member' || change.entityKind === 'group') schedule(() => catchUp(change.groupId));
    });
    schedule(async () => {
      await repo.initialize();
      if (stopped) return;
      const journals = await repo.listDeletionJournals(accountKey);
      for (const journal of journals) {
        if (journal.status === 'completed' || journal.status === 'in_progress') {
          markGroupTombstonedLocally(journal.groupId, true);
        }
      }
      const resumed = await resumePendingDeletionJournals({
        repo,
        accountKey,
        actorUid: uid,
        accountUid: uid !== 'user_me' ? uid : undefined,
        confirmCloudClosure: CLOUD_GROUP_DELETION_ENABLED ? groupId => confirmSharedGroupClosure(repo, groupId, uid) : undefined,
        stopSyncBridge: stopGroupSyncBridgeNow,
        applyPersonalLedgerDeletion: async (input) => {
          if (stopped) throw new Error('Account context changed before ledger deletion could apply.');
          await applyGroupDeletionToPersonalLedger(input);
        },
        verifyPersonalLedgerBalances: async (input) => {
          if (stopped) return { ok: false, reason: 'Account context changed before balance verification.' };
          return verifyGroupDeletionLedgerState(input);
        },
      });
      if (resumed.length > 0 && !stopped) {
        await groupExpenses.refreshGroups().catch(() => {});
      }
      for (const group of await readGroupAccountingPages(page => repo.listGroups(page))) {
        if (stopped) break;
        await catchUp(group.id);
      }
    });
    return () => {
      stopped = true;
      verifySettlementPostingRef.current = undefined;
      for (const timer of retryTimers.values()) clearTimeout(timer);
      stop();
    };
  }, [uid, isStorageHydrated, groupAccountingRestoreVersion, groupExpenses.isGroupAuthReady,
    groupExpenses.refreshGroups, syncGroupExpenseToPassbookAndDebts, syncGroupSettlementToPassbookAndDebts,
    applyGroupDeletionToPersonalLedger, verifyGroupDeletionLedgerState, markGroupTombstonedLocally]);

  return (
    <GroupExpenseContext.Provider value={{ ...groupExpenses, addMemberToGroup, verifySettlementPosting, debtGroupInputs, isMigrated, migrationError }}>
      {children}
    </GroupExpenseContext.Provider>
  );
};

export function useOptionalGroupExpenseContext(): AndroidGroupExpenseContext | null {
  return useContext(GroupExpenseContext);
}

/**
 * Hook to access group expense state and actions.
 * Must be used within GroupExpenseProvider.
 */
export function useGroupExpenseContext(): AndroidGroupExpenseContext {
  const ctx = useContext(GroupExpenseContext);
  if (!ctx) {
    throw new Error('useGroupExpenseContext must be used within GroupExpenseProvider');
  }
  return ctx;
}
