import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { IndexedDbGroupExpenseRepository, hashExpenseSnapshot } from './indexedDbRepository';
import {
  DeletionCrashSimulationError,
  executeDurableGroupDeletion,
  resumePendingDeletionJournals,
} from './groupDeletion';
import type { ActorContext, DeletionJournalStage } from './domain';
import { encryptBackupData, decryptBackupData, normalizeBackupData } from '../utils/cryptoBackup';
import {
  removeGroupFromLedgerState,
  syncGroupExpenseToLedgerState,
  unlinkTransactionFromGroupState,
  verifyModeBGroupDeletionLedgerState,
} from '../utils/groupPassbookSync';
import { recalculateBalances } from '../utils/csvEngine';
import { SYSTEM_DEBT_ACCOUNT_ID } from '../context/AppContext';
import type { Account, Debt, GroupExpense, Transaction } from '../types';

const openRepositories: IndexedDbGroupExpenseRepository[] = [];
const testDatabaseNames: string[] = [];

afterEach(async () => {
  for (const repository of openRepositories.splice(0)) repository.close();
  await Promise.all(
    testDatabaseNames.splice(0).map(
      (name) =>
        new Promise<void>((resolve) => {
          const request = indexedDB.deleteDatabase(name);
          request.onsuccess = () => resolve();
          request.onerror = () => resolve();
          request.onblocked = () => resolve();
        }),
    ),
  );
});

function createRepository(options: ConstructorParameters<typeof IndexedDbGroupExpenseRepository>[0] = {}) {
  const name = options?.databaseName ?? `test-finsync-postimpl-${crypto.randomUUID()}`;
  testDatabaseNames.push(name);
  const repository = new IndexedDbGroupExpenseRepository({ ...options, databaseName: name });
  openRepositories.push(repository);
  return repository;
}

const aliceActor: ActorContext = {
  localIdentityId: 'u_alice',
  deviceId: 'device_alice',
  authenticatedUploaderUid: 'u_alice',
};

const bobActor: ActorContext = {
  localIdentityId: 'u_bob',
  deviceId: 'device_bob',
  authenticatedUploaderUid: 'u_bob',
};

function makeLedgerFixtures(): {
  accounts: Account[];
  debts: Debt[];
  transactions: Transaction[];
  groupExpenses: GroupExpense[];
} {
  const accounts: Account[] = [
    {
      id: 'acc_hdfc',
      name: 'HDFC Bank',
      type: 'bank',
      initialBalance: 10000,
      balance: 9500,
      icon: 'Landmark',
      color: '#059669',
      includeInNetLiquid: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      order: 1,
    },
    {
      id: SYSTEM_DEBT_ACCOUNT_ID,
      name: 'Debt Loan',
      type: 'debt',
      initialBalance: 0,
      balance: 0,
      icon: 'Coins',
      color: '#8b5cf6',
      includeInNetLiquid: false,
      isSystemDebtAccount: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      order: 99,
    },
  ];
  const debts: Debt[] = [
    {
      id: 'debt_group_["u_alice","g_trip","m_bob"]',
      personName: 'Bob',
      type: 'lent',
      principalAmount: 0,
      currentBalance: 0,
      status: 'settled',
      notes: 'Group friend',
      createdAt: '2026-02-01T00:00:00.000Z',
    },
    {
      id: 'debt_user_charlie',
      personName: 'Charlie (Personal)',
      type: 'lent',
      principalAmount: 200,
      currentBalance: 200,
      status: 'active',
      notes: 'Unrelated personal loan',
      createdAt: '2026-01-15T00:00:00.000Z',
    },
  ];
  const transactions: Transaction[] = [
    {
      id: 'tx_personal_coffee',
      type: 'expense',
      amount: 100,
      date: '2026-02-01',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC Bank',
      categoryId: 'cat_food',
      tags: [],
      createdAt: '2026-02-01T08:00:00.000Z',
      note: 'Personal morning coffee',
    },
    {
      id: 'tx_personal_charlie',
      type: 'transfer',
      amount: 200,
      date: '2026-01-15',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC Bank',
      toAccountId: SYSTEM_DEBT_ACCOUNT_ID,
      debtId: 'debt_user_charlie',
      tags: [],
      createdAt: '2026-01-15T10:00:00.000Z',
      note: 'Loan to Charlie',
    },
    {
      id: 'tx_ge_["ge","g_trip","exp_1","u_alice"]',
      type: 'expense',
      amount: 200,
      date: '2026-02-02',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC Bank',
      categoryId: 'cat_food',
      groupId: 'g_trip',
      groupExpenseId: 'exp_1',
      groupPostingKey: '["ge","g_trip","exp_1","u_alice"]',
      tags: ['GroupExpense'],
      createdAt: '2026-02-02T12:00:00.000Z',
      note: '[Trip] Lunch',
    },
  ];
  const groupExpenses: GroupExpense[] = [
    {
      id: 'exp_1',
      groupId: 'g_trip',
      title: 'Lunch',
      totalAmount: 200,
      paidBy: 'm_alice',
      splits: [{ memberId: 'm_alice', amount: 200 }],
      splitType: 'EQUAL',
      date: '2026-02-02',
      linkedPersonalTxId: 'tx_ge_["ge","g_trip","exp_1","u_alice"]',
      createdAt: '2026-02-02T12:00:00.000Z',
    },
  ];
  return {
    accounts: recalculateBalances(accounts, transactions, []),
    debts,
    transactions,
    groupExpenses,
  };
}

describe('Post-Implementation Verification & Release Regression Suite', () => {
  it('recovers Mode A and Mode B deletion cleanly from crashes at every one of the 7 journal stages', async () => {
    const stages: DeletionJournalStage[] = [
      'INTENT_RECORDED',
      'SYNC_SHUTDOWN',
      'PERSONAL_LEDGER_APPLIED',
      'IDB_GROUP_PURGED',
      'BALANCES_VERIFIED',
      'DELETION_FINALIZED',
      'COMPLETED',
    ];

    for (const stage of stages) {
      const repo = createRepository();
      const groupId = `g_stage_${stage}`;
      await repo.createGroupWithAdminMember(
        {
          id: groupId,
          name: `Stage ${stage}`,
          currency: 'INR',
          publicationState: 'published',
          createdAt: 1000,
          updatedAt: 1000,
        },
        {
          id: 'm_alice',
          groupId,
          accountUid: 'u_alice',
          displayName: 'Alice',
          role: 'admin',
          status: 'active',
          createdAt: 1000,
          updatedAt: 1000,
        },
        aliceActor,
      );

      await repo.requestGroupPublication(groupId, 'u_alice');
      while (true) {
        const { claimed } = await repo.claimOutboxOperations({ owner: 'worker', leaseMs: 10000, limit: 20 });
        if (!claimed.length) break;
        for (const op of claimed) {
          await repo.acknowledgeOutboxOperation({
            operationId: op.id,
            leaseOwner: 'worker',
            leaseToken: op.leaseToken!,
            acknowledgementId: op.id,
          });
        }
      }

      let ledgerApplied = 0;
      let verifiedMode: string | undefined;

      await assert.rejects(
        executeDurableGroupDeletion({
          repo,
          groupId,
          mode: 'remove_ledger',
          accountKey: 'account:u_alice',
          actorUid: 'u_alice',
          accountUid: 'u_alice',
          applyPersonalLedgerDeletion: async () => {
            ledgerApplied++;
          },
          verifyPersonalLedgerBalances: async ({ mode }) => {
            verifiedMode = mode;
            return { ok: true };
          },
          simulateCrashAfterStage: stage,
        }),
        DeletionCrashSimulationError,
      );

      if (stage !== 'COMPLETED') {
        // Cloud delete queue must NEVER be populated before Stage 7 COMPLETED
        assert.equal((await repo.listCloudDeleteQueue('u_alice')).length, 0);
      }

      const resumed = await resumePendingDeletionJournals({
        repo,
        accountKey: 'account:u_alice',
        actorUid: 'u_alice',
        accountUid: 'u_alice',
        applyPersonalLedgerDeletion: async () => {
          ledgerApplied++;
        },
        verifyPersonalLedgerBalances: async ({ mode }) => {
          verifiedMode = mode;
          return { ok: true };
        },
      });

      if (stage === 'COMPLETED') {
        assert.equal(resumed.length, 0);
      } else {
        assert.equal(resumed.length, 1);
        assert.equal(resumed[0].stage, 'COMPLETED');
        assert.equal(resumed[0].status, 'completed');
      }

      assert.equal(ledgerApplied, 1, `ledger apply should execute once across crash at ${stage}`);
      assert.equal(verifiedMode, 'remove_ledger');
      assert.equal(await repo.getGroup(groupId), undefined);
      assert.equal(await repo.isGroupTombstoned(groupId, 'account:u_alice'), true);
      assert.equal((await repo.listCloudDeleteQueue('u_alice')).length, 1);
    }
  });

  it('requires balance verification for Mode B and halts Stage 7 enqueue if personal balance verification fails', async () => {
    const repo = createRepository();
    await repo.createGroupWithAdminMember(
      {
        id: 'g_verify_fail',
        name: 'Verify Fail Group',
        currency: 'INR',
        publicationState: 'published',
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: 'm_alice',
        groupId: 'g_verify_fail',
        accountUid: 'u_alice',
        displayName: 'Alice',
        role: 'admin',
        status: 'active',
        createdAt: 1000,
        updatedAt: 1000,
      },
      aliceActor,
    );

    await assert.rejects(
      executeDurableGroupDeletion({
        repo,
        groupId: 'g_verify_fail',
        mode: 'remove_ledger',
        accountKey: 'account:u_alice',
        actorUid: 'u_alice',
        applyPersonalLedgerDeletion: async () => {},
      }),
      /verification callback is required/i,
    );

    await assert.rejects(
      executeDurableGroupDeletion({
        repo,
        groupId: 'g_verify_fail',
        mode: 'remove_ledger',
        accountKey: 'account:u_alice',
        actorUid: 'u_alice',
        accountUid: 'u_alice',
        applyPersonalLedgerDeletion: async () => {},
        verifyPersonalLedgerBalances: async () => ({ ok: false, reason: 'HDFC Bank balance mismatch' }),
      }),
      /HDFC Bank balance mismatch/,
    );

    const journal = await repo.getDeletionJournal('g_verify_fail', 'account:u_alice');
    assert.equal(journal?.status, 'in_progress');
    assert.equal(journal?.stage, 'IDB_GROUP_PURGED');
    assert.equal((await repo.listCloudDeleteQueue('u_alice')).length, 0);
  });

  it('isolates outbox claims, group creation barriers, conflict resolution, and tombstones per active account on the same browser', async () => {
    const repo = createRepository();
    const sharedGroupId = 'g_shared_browser';

    repo.setActiveAccountKey('account:u_alice');
    await repo.createGroupWithAdminMember(
      { id: sharedGroupId, name: 'Shared Room', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_alice', groupId: sharedGroupId, accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.createMember(
      { id: 'm_bob', groupId: sharedGroupId, accountUid: 'u_bob', displayName: 'Bob', role: 'member', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    await repo.requestGroupPublication(sharedGroupId, 'u_alice');

    // Alice marks group in_progress deletion journal
    await repo.putDeletionJournal({
      accountKey: 'account:u_alice',
      groupId: sharedGroupId,
      groupName: 'Shared Room',
      mode: 'keep_ledger',
      stage: 'INTENT_RECORDED',
      status: 'in_progress',
      actorUid: 'u_alice',
      startedAt: 2000,
      updatedAt: 2000,
      knownExpenseIds: [],
      knownSettlementIds: [],
    });

    // Under Alice's active account, outbox claims for that group must be suppressed
    repo.setActiveAccountKey('account:u_alice');
    const aliceClaims = await repo.claimOutboxOperations({ owner: 'worker', leaseMs: 10000, limit: 20 });
    assert.equal(aliceClaims.claimed.some((op) => op.groupId === sharedGroupId), false);

    // Under Bob's active account on the SAME browser, Alice's journal does NOT block Bob's outbox!
    repo.setActiveAccountKey('account:u_bob');
    const bobClaims = await repo.claimOutboxOperations({ owner: 'worker', leaseMs: 10000, limit: 20 });
    assert.equal(bobClaims.claimed.some((op) => op.groupId === sharedGroupId), true);

    // Tombstone blocks re-creation for Alice, while Bob (with a separate ID) stays clean
    await repo.purgeGroupStoresAndRecordTombstone({
      groupId: sharedGroupId,
      accountKey: 'account:u_alice',
      deletedBy: 'u_alice',
      mode: 'remove_ledger',
      deletedAt: 3000,
      enqueueCloudNotification: false,
    });
    repo.setActiveAccountKey('account:u_alice');
    await assert.rejects(
      repo.createGroupWithAdminMember(
        { id: sharedGroupId, name: 'Recreate Blocked', currency: 'INR', createdAt: 4000, updatedAt: 4000 },
        { id: 'm_alice2', groupId: sharedGroupId, accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 4000, updatedAt: 4000 },
        aliceActor,
      ),
      /in progress or finalized/i,
    );

    // Hide Locally (archive) creates zero outbox entries and zero tombstones
    await repo.createGroupWithAdminMember(
      { id: 'g_bob_hide', name: 'Bob Hide Group', currency: 'INR', createdAt: 5000, updatedAt: 5000 },
      { id: 'm_bob_h', groupId: 'g_bob_hide', accountUid: 'u_bob', displayName: 'Bob', role: 'admin', status: 'active', createdAt: 5000, updatedAt: 5000 },
      bobActor,
    );
    const outboxBeforeHide = (await repo.listPendingOutbox({ limit: 50 })).items.length;
    await repo.setGroupArchivedLocally('g_bob_hide', 'account:u_bob', true);
    assert.equal((await repo.listPendingOutbox({ limit: 50 })).items.length, outboxBeforeHide);
    assert.equal(await repo.isGroupTombstoned('g_bob_hide', 'account:u_bob'), false);
    const bobHidden = await repo.getGroup('g_bob_hide');
    assert.deepEqual(bobHidden?.locallyArchivedBy, { 'account:u_bob': true });
  });

  it('blocks resolveConflict while group is tombstoned or mid-deletion for the active account', async () => {
    const repo = createRepository();
    repo.setActiveAccountKey('account:u_alice');
    await repo.createGroupWithAdminMember(
      { id: 'g_conflict_barrier', name: 'Conflict Group', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { id: 'm_a', groupId: 'g_conflict_barrier', accountUid: 'u_alice', displayName: 'Alice', role: 'admin', status: 'active', createdAt: 1000, updatedAt: 1000 },
      aliceActor,
    );
    const created = await repo.createExpense(
      {
        expense: {
          id: 'exp_c1',
          groupId: 'g_conflict_barrier',
          title: 'Dinner',
          amountPaise: 500,
          currency: 'INR',
          splitMode: 'equal',
          date: '2026-02-01',
          createdAt: 1000,
          updatedAt: 1000,
        },
        payers: [{ memberId: 'm_a', displayName: 'Alice', amountPaise: 500 }],
        splits: [{ memberId: 'm_a', displayName: 'Alice', amountPaise: 500 }],
      },
      aliceActor,
    );
    const remotePayers = created.payers;
    const remoteSplits = created.splits;
    const remoteExpense = {
      ...created.expense,
      title: 'Dinner Remote',
      updatedAt: 1500,
      revision: 2,
      localRevision: 2,
      syncStatus: 'synced' as const,
      snapshotHashVersion: 2 as const,
      causalHeadOperationIds: ['remote_c1'],
      provenance: { kind: 'remote' as const, localIdentityId: 'cloud', deviceId: 'server' },
    };
    remoteExpense.payloadHash = await hashExpenseSnapshot({
      expense: remoteExpense,
      payers: remotePayers,
      splits: remoteSplits,
    });
    await assert.rejects(
      repo.applyRemoteRecord({
        kind: 'expense',
        operationId: 'remote_c1',
        value: {
          expense: remoteExpense,
          payers: remotePayers,
          splits: remoteSplits,
        },
      }),
    );
    const conflicts = await repo.listConflicts('g_conflict_barrier', { limit: 10 });
    assert.equal(conflicts.items.length, 1);

    await repo.putDeletionJournal({
      accountKey: 'account:u_alice',
      groupId: 'g_conflict_barrier',
      groupName: 'Conflict Group',
      mode: 'keep_ledger',
      stage: 'INTENT_RECORDED',
      status: 'in_progress',
      actorUid: 'u_alice',
      startedAt: 2000,
      updatedAt: 2000,
      knownExpenseIds: ['exp_c1'],
      knownSettlementIds: [],
    });

    await assert.rejects(
      repo.resolveConflict(conflicts.items[0].id, {
        choice: 'keep_local',
        expectedRevision: 1,
        actor: aliceActor,
      }),
      /in progress or finalized/i,
    );
  });

  it('preserves tombstones and unrelated personal data across encrypted backup roundtrip and repeated restores from older backups', async () => {
    const ledger = makeLedgerFixtures();
    const accountKey = 'account:u_alice';
    const preDeletionPayload = {
      ...ledger,
      categories: [],
      holdings: [],
      recurring: [],
      loans: [{ id: 'loan_1', name: 'Home Loan' }],
      accountAdjustments: [{ id: 'adj_1', accountId: 'acc_hdfc', amount: 100 }],
      bulkActions: [{ id: 'bulk_1', actionType: 'TRANSACTION_CSV', totalRows: 1 }],
      bin: [{ id: 'bin_1', type: 'transaction' }],
      groups: [{ id: 'g_trip', name: 'Goa Trip', memberIds: ['u_alice', 'm_bob'], createdAt: '2026-02-01' }],
      groupPostingHeads: { '["ge","g_trip","exp_1","u_alice"]': 'op_1' },
      deletedGroupTombstones: {
        [`${accountKey}::g_mode_a`]: {
          groupId: 'g_mode_a',
          deletedAt: 5000,
          deletionMode: 'keep_ledger',
          accountKey,
        },
      },
      modeBRemovedGroupTombstones: {
        [`${accountKey}::g_trip`]: {
          groupId: 'g_trip',
          removedAt: 6000,
          accountKey,
        },
      },
      settings: { currency: 'INR' },
    };

    const encrypted = await encryptBackupData(preDeletionPayload, {
      user: { uid: 'u_alice', email: 'alice@example.com', displayName: 'Alice' },
      customPassword: 'test-backup-password',
    });
    const decrypted = await decryptBackupData(encrypted, {
      user: { uid: 'u_alice', email: 'alice@example.com', displayName: 'Alice' },
      password: 'test-backup-password',
    });

    assert.equal(decrypted.success, true);
    assert.ok(decrypted.data);

    const normalized = normalizeBackupData(decrypted.data);
    assert.equal(normalized.loans.length, 1);
    assert.equal(normalized.accountAdjustments.length, 1);
    assert.equal(normalized.bulkActions.length, 1);
    assert.equal(normalized.bin.length, 1);
    assert.ok(normalized.modeBRemovedGroupTombstones[`${accountKey}::g_trip`]);
    assert.ok(normalized.deletedGroupTombstones[`${accountKey}::g_mode_a`]);

    // Simulate restoring an older backup (that still contains g_trip) while Mode B tombstone is active
    const stripped = removeGroupFromLedgerState(
      'g_trip',
      {
        accounts: normalized.accounts,
        transactions: normalized.transactions,
        debts: normalized.debts,
        groupExpenses: normalized.groupExpenses,
        holdings: normalized.holdings,
      },
      { groupPostingHeads: normalized.groupPostingHeads },
    );

    const verified = verifyModeBGroupDeletionLedgerState(
      'g_trip',
      {
        accounts: stripped.nextAccounts,
        transactions: stripped.nextTransactions,
        debts: stripped.nextDebts,
        groupExpenses: stripped.nextGroupExpenses,
        holdings: normalized.holdings,
        groupPostingHeads: stripped.nextGroupPostingHeads,
        modeBRemovedGroupTombstones: normalized.modeBRemovedGroupTombstones,
      },
      { accountKey },
    );
    assert.equal(verified.ok, true);

    // Unrelated personal coffee & personal debt to Charlie MUST remain intact
    assert.equal(stripped.nextTransactions.some((t) => t.id === 'tx_personal_coffee'), true);
    assert.equal(stripped.nextTransactions.some((t) => t.id === 'tx_personal_charlie'), true);
    assert.equal(stripped.nextDebts.some((d) => d.id === 'debt_user_charlie'), true);
    assert.equal(stripped.nextAccounts.find((a) => a.id === 'acc_hdfc')?.balance, 9700);

    // Explicit Mode A unlink preserves user entry even if group is later Mode B removed
    const unlinked = unlinkTransactionFromGroupState(
      'tx_ge_["ge","g_trip","exp_1","u_alice"]',
      { transactions: ledger.transactions, groupExpenses: ledger.groupExpenses },
      { isGroupDeletedLocally: true },
    );
    assert.equal(unlinked.ok, true);
    if (!unlinked.ok) return;

    const afterModeBWithUnlink = removeGroupFromLedgerState(
      'g_trip',
      {
        accounts: ledger.accounts,
        transactions: unlinked.nextTransactions,
        debts: ledger.debts,
        groupExpenses: ledger.groupExpenses,
      },
      { groupPostingHeads: preDeletionPayload.groupPostingHeads },
    );
    assert.equal(afterModeBWithUnlink.nextTransactions.some((t) => t.id === unlinked.unlinkedTx.id), true);

    // Explicit Mode A rejoin re-projection does not duplicate already projected entries
    const projectionRes = syncGroupExpenseToLedgerState(
      {
        groupId: 'g_trip',
        groupName: 'Goa Trip',
        expenseId: 'exp_1',
        title: 'Lunch',
        totalAmount: 200,
        date: '2026-02-02',
        payers: [{ memberId: 'm_alice', uid: 'u_alice', displayName: 'Alice', amount: 200 }],
        splits: [{ memberId: 'm_alice', uid: 'u_alice', displayName: 'Alice', amount: 200 }],
        selfMemberIds: ['m_alice', 'u_alice'],
        projection: {
          key: '["ge","g_trip","exp_1","u_alice"]',
          version: 'v1',
          accountUid: 'u_alice',
          memberId: 'm_alice',
        },
        verifiedPayment: {
          accountId: 'acc_hdfc',
          paid: 20000,
          share: 20000,
          date: '2026-02-02',
          createdAt: '2026-02-02T12:00:00.000Z',
          title: 'Lunch',
        },
      },
      {
        accounts: ledger.accounts,
        transactions: unlinked.nextTransactions,
        debts: ledger.debts,
        groupExpenses: ledger.groupExpenses,
      },
    );
    assert.equal(
      projectionRes.nextTransactions.filter((t) => t.id === unlinked.unlinkedTx.id || t.groupExpenseId === 'exp_1').length,
      1,
    );
  });
});
