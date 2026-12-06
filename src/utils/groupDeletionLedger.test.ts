import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Account, Debt, GroupExpense, Transaction } from '../types';
import { SYSTEM_DEBT_ACCOUNT_ID } from '../context/AppContext';
import {
  computeModeBDeletionImpactPreview,
  detectGroupLedgerLinkageAmbiguity,
  detachGroupFromLedgerState,
  extractTransactionGroupId,
  isTransactionLinkedToGroupExpense,
  removeGroupFromLedgerState,
  syncGroupExpenseToLedgerState,
  unlinkTransactionFromGroupState,
  verifyModeAGroupDeletionLedgerState,
} from './groupPassbookSync';

function makeAccounts(): Account[] {
  return [
    {
      id: 'acc_hdfc',
      name: 'HDFC Savings',
      type: 'bank',
      initialBalance: 10000,
      balance: 10000,
      icon: 'Landmark',
      color: '#059669',
      includeInNetLiquid: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      order: 1,
    },
    {
      id: 'acc_cc',
      name: 'HDFC Credit Card',
      type: 'credit',
      initialBalance: 0,
      balance: 0,
      icon: 'CreditCard',
      color: '#ef4444',
      includeInNetLiquid: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      order: 2,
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
}

describe('Group Deletion Personal Ledger Integrity', () => {
  it('detects linked transactions and preserves unlinked transactions against duplicate re-projection', () => {
    const accounts = makeAccounts();
    const res = syncGroupExpenseToLedgerState(
      {
        groupId: 'g1',
        groupName: 'Goa Trip',
        expenseId: 'e1',
        title: 'Dinner',
        totalAmount: 1000,
        date: '2026-02-01',
        payers: [{ memberId: 'm_alice', uid: 'u_alice', displayName: 'Alice', amount: 1000 }],
        splits: [
          { memberId: 'm_alice', uid: 'u_alice', displayName: 'Alice', amount: 500 },
          { memberId: 'm_bob', uid: 'u_bob', displayName: 'Bob', amount: 500 },
        ],
        selfMemberIds: ['m_alice', 'u_alice'],
        projection: {
          key: '["ge","g1","e1","u_alice"]',
          version: 'v1',
          accountUid: 'u_alice',
          memberId: 'm_alice',
        },
        verifiedPayment: {
          accountId: 'acc_hdfc',
          paid: 100000,
          share: 50000,
          date: '2026-02-01',
          createdAt: '2026-02-01T00:00:00.000Z',
          title: 'Dinner',
        },
      },
      { accounts, transactions: [], debts: [], groupExpenses: [] },
    );

    const shareTx = res.nextTransactions.find((t) => t.type === 'expense');
    assert.ok(shareTx);
    assert.equal(isTransactionLinkedToGroupExpense(shareTx, res.nextGroupExpenses), true);
    assert.equal(extractTransactionGroupId(shareTx, res.nextGroupExpenses), 'g1');

    // Active group blocks unlink
    const blocked = unlinkTransactionFromGroupState(
      shareTx.id,
      { transactions: res.nextTransactions, groupExpenses: res.nextGroupExpenses },
      { isGroupDeletedLocally: false },
    );
    assert.equal(blocked.ok, false);

    // Deleted group allows explicit unlink
    const unlinked = unlinkTransactionFromGroupState(
      shareTx.id,
      { transactions: res.nextTransactions, groupExpenses: res.nextGroupExpenses },
      { isGroupDeletedLocally: true, nowIso: '2026-02-05T10:00:00.000Z' },
    );
    assert.equal(unlinked.ok, true);
    if (!unlinked.ok) return;

    assert.equal(unlinked.unlinkedTx.unlinkedFromGroupId, 'g1');
    assert.equal(unlinked.unlinkedTx.originalGroupPostingKey, '["ge","g1","e1","u_alice"]');
    assert.equal(unlinked.unlinkedTx.groupId, undefined);
    assert.equal(unlinked.unlinkedTx.groupExpenseId, undefined);
    assert.equal(isTransactionLinkedToGroupExpense(unlinked.unlinkedTx, res.nextGroupExpenses), false);

    // Re-running projection must not recreate an expense with originalGroupPostingKey
    const reprojected = syncGroupExpenseToLedgerState(
      {
        groupId: 'g1',
        groupName: 'Goa Trip',
        expenseId: 'e1',
        title: 'Dinner Updated',
        totalAmount: 1000,
        date: '2026-02-01',
        payers: [{ memberId: 'm_alice', uid: 'u_alice', displayName: 'Alice', amount: 1000 }],
        splits: [
          { memberId: 'm_alice', uid: 'u_alice', displayName: 'Alice', amount: 500 },
          { memberId: 'm_bob', uid: 'u_bob', displayName: 'Bob', amount: 500 },
        ],
        selfMemberIds: ['m_alice', 'u_alice'],
        projection: {
          key: '["ge","g1","e1","u_alice"]',
          version: 'v2',
          accountUid: 'u_alice',
          memberId: 'm_alice',
        },
        verifiedPayment: {
          accountId: 'acc_hdfc',
          paid: 100000,
          share: 50000,
          date: '2026-02-01',
          createdAt: '2026-02-01T00:00:00.000Z',
          title: 'Dinner Updated',
        },
      },
      {
        accounts: res.nextAccounts,
        transactions: unlinked.nextTransactions,
        debts: res.nextDebts,
        groupExpenses: res.nextGroupExpenses,
      },
    );

    const shareAfter = reprojected.nextTransactions.filter((t) => t.id === shareTx.id || t.type === 'expense');
    assert.equal(shareAfter.length, 1);
    assert.equal(shareAfter[0].id, shareTx.id);
    assert.equal(shareAfter[0].unlinkedFromGroupId, 'g1');
  });

  it('removeGroupFromLedgerState applies all 5 fixes: removes custom-noted group contacts, strips heads, handles empty groupExpenses, preserves unlinked & personal debts', () => {
    const accounts = makeAccounts();
    const debts: Debt[] = [
      {
        id: 'debt_group_["u_alice","g1","m_bob"]',
        personName: 'Bob',
        type: 'lent',
        principalAmount: 500,
        currentBalance: 0,
        status: 'settled',
        notes: 'Edited custom note by user!',
        createdAt: '2026-01-10T00:00:00.000Z',
      },
      {
        id: 'debt_personal_charlie',
        personName: 'Charlie Personal',
        type: 'lent',
        principalAmount: 2000,
        currentBalance: 2000,
        status: 'active',
        notes: 'Personal loan unrelated to groups',
        createdAt: '2026-01-05T00:00:00.000Z',
      },
    ];

    const transactions: Transaction[] = [
      {
        id: 'tx_g1_exp',
        type: 'expense',
        amount: 500,
        date: '2026-02-01',
        fromAccountId: 'acc_hdfc',
        fromAccountName: 'HDFC Savings',
        categoryId: 'cat_food',
        tags: ['GroupExpense'],
        createdAt: '2026-02-01T00:00:00.000Z',
        groupPostingKey: '["ge","g1","e1","u_alice"]',
        note: 'Dinner',
      },
      {
        id: 'tx_g1_child',
        type: 'transfer',
        amount: 500,
        date: '2026-02-01',
        fromAccountId: 'acc_hdfc',
        fromAccountName: 'HDFC Savings',
        toAccountId: SYSTEM_DEBT_ACCOUNT_ID,
        debtId: 'debt_group_["u_alice","g1","m_bob"]',
        parentTransactionId: 'tx_g1_exp',
        tags: ['GroupExpense'],
        createdAt: '2026-02-01T00:00:00.000Z',
        note: 'Bob share',
      },
      {
        id: 'tx_g1_settlement',
        type: 'transfer',
        amount: 500,
        date: '2026-02-02',
        fromAccountId: 'acc_hdfc',
        fromAccountName: 'HDFC Savings',
        toAccountId: SYSTEM_DEBT_ACCOUNT_ID,
        debtId: 'debt_group_["u_alice","g1","m_bob"]',
        groupSettlementId: 'settle_g1_1',
        tags: ['GroupSettlement'],
        createdAt: '2026-02-02T00:00:00.000Z',
        note: 'Settled',
      },
      {
        id: 'tx_unlinked_kept',
        type: 'expense',
        amount: 300,
        date: '2026-02-03',
        fromAccountId: 'acc_hdfc',
        fromAccountName: 'HDFC Savings',
        categoryId: 'cat_food',
        unlinkedFromGroupId: 'g1',
        originalGroupPostingKey: '["ge","g1","e2","u_alice"]',
        parentTransactionId: 'tx_g1_exp',
        tags: ['UnlinkedGroupEntry'],
        createdAt: '2026-02-03T00:00:00.000Z',
        note: 'User unlinked entry',
      },
      {
        id: 'tx_personal_charlie',
        type: 'transfer',
        amount: 2000,
        date: '2026-01-05',
        fromAccountId: 'acc_hdfc',
        fromAccountName: 'HDFC Savings',
        toAccountId: SYSTEM_DEBT_ACCOUNT_ID,
        debtId: 'debt_personal_charlie',
        tags: [],
        createdAt: '2026-01-05T00:00:00.000Z',
        note: 'Personal loan to Charlie',
      },
    ];

    // Note: groupExpenses is intentionally empty! Previously this caused an early return bug.
    const groupExpenses: GroupExpense[] = [];
    const groupPostingHeads = {
      '["ge","g1","e1","u_alice"]': 'op_1',
      '["ge","other","e9","u_alice"]': 'op_9',
    };

    const result = removeGroupFromLedgerState(
      'g1',
      { accounts, transactions, debts, groupExpenses },
      { knownSettlementIds: ['settle_g1_1'], groupPostingHeads },
    );

    assert.equal(result.removedTransactionsCount, 3);
    assert.equal(result.removedDebtContactsCount, 1);
    assert.equal(result.removedPostingHeadsCount, 1);
    assert.deepEqual(
      result.nextTransactions.map((t) => t.id),
      ['tx_unlinked_kept', 'tx_personal_charlie'],
    );
    assert.deepEqual(
      result.nextDebts.map((d) => d.id),
      ['debt_personal_charlie'],
    );
    assert.deepEqual(result.nextGroupPostingHeads, { '["ge","other","e9","u_alice"]': 'op_9' });
    assert.ok(result.nextAccounts.some((a) => a.id === SYSTEM_DEBT_ACCOUNT_ID));
  });

  it('computes Mode B dry-run impact preview with credit card bill payment warning and deterministic fingerprint', () => {
    const accounts = makeAccounts().map((a) => (a.id === 'acc_hdfc' ? { ...a, balance: 8800 } : a));
    const transactions: Transaction[] = [
      {
        id: 'tx_cc_group',
        type: 'expense',
        amount: 1200,
        date: '2026-03-01',
        fromAccountId: 'acc_cc',
        fromAccountName: 'HDFC Credit Card',
        groupId: 'g_cc',
        groupExpenseId: 'exp_cc_1',
        isHistoricalGroupPayment: true,
        tags: ['GroupExpense'],
        createdAt: '2026-03-01T00:00:00.000Z',
        note: 'Flight',
      },
      {
        id: 'tx_cc_bill_pay',
        type: 'transfer',
        amount: 1200,
        date: '2026-03-05',
        fromAccountId: 'acc_hdfc',
        fromAccountName: 'HDFC Savings',
        toAccountId: 'acc_cc',
        tags: [],
        createdAt: '2026-03-05T00:00:00.000Z',
        note: 'Credit card bill payment',
      },
    ];

    const preview1 = computeModeBDeletionImpactPreview('g_cc', {
      accounts,
      transactions,
      debts: [],
      groupExpenses: [],
    });

    assert.equal(preview1.affectedTransactionCount, 1);
    assert.equal(preview1.affectedHistoricalPaymentCount, 1);
    assert.equal(preview1.hasCreditCardPaymentsWarning, true);
    assert.equal(preview1.accountImpacts.length, 1);
    assert.equal(preview1.accountImpacts[0].accountId, 'acc_cc');
    assert.equal(preview1.accountImpacts[0].creditSurplusWarning, true);

    const preview2 = computeModeBDeletionImpactPreview('g_cc', {
      accounts,
      transactions: [
        { ...transactions[0], amount: 1500 },
        transactions[1],
      ],
      debts: [],
      groupExpenses: [],
    });
    assert.notEqual(preview1.fingerprint, preview2.fingerprint);
  });

  it('Option 1 (Settle & Close / detachGroupFromLedgerState) preserves balances and safely detaches retained transactions', () => {
    const accounts = makeAccounts();
    const res = syncGroupExpenseToLedgerState(
      {
        groupId: 'g_opt1',
        groupName: 'Office Lunch',
        expenseId: 'e_opt1',
        title: 'Biryani',
        totalAmount: 1000,
        date: '2026-04-01',
        payers: [{ memberId: 'm_alice', uid: 'u_alice', displayName: 'Alice', amount: 1000 }],
        splits: [
          { memberId: 'm_alice', uid: 'u_alice', displayName: 'Alice', amount: 500 },
          { memberId: 'm_bob', uid: 'u_bob', displayName: 'Bob', amount: 500 },
        ],
        selfMemberIds: ['m_alice', 'u_alice'],
        projection: {
          key: '["ge","g_opt1","e_opt1","u_alice"]',
          version: 'v1',
          accountUid: 'u_alice',
          memberId: 'm_alice',
        },
        verifiedPayment: {
          accountId: 'acc_hdfc',
          paid: 100000,
          share: 50000,
          date: '2026-04-01',
          createdAt: '2026-04-01T00:00:00.000Z',
          title: 'Biryani',
        },
      },
      { accounts, transactions: [], debts: [], groupExpenses: [] },
    );

    const beforeAccountBalance = res.nextAccounts.find((a) => a.id === 'acc_hdfc')!.balance;
    const beforeTxCount = res.nextTransactions.length;
    const beforeDebtCount = res.nextDebts.length;

    const detached = detachGroupFromLedgerState(
      'g_opt1',
      {
        accounts: res.nextAccounts,
        transactions: res.nextTransactions,
        debts: res.nextDebts,
        groupExpenses: res.nextGroupExpenses,
      },
      {
        knownExpenseIds: ['e_opt1'],
        groupPostingHeads: { '["ge","g_opt1","e_opt1","u_alice"]': 'op_1', '["ge","g_keep","e_2","u_alice"]': 'op_2' },
        nowIso: '2026-04-02T00:00:00.000Z',
      },
    );

    assert.equal(detached.detachedTransactionsCount, beforeTxCount);
    assert.equal(detached.nextTransactions.length, beforeTxCount);
    assert.equal(res.nextDebts.length, beforeDebtCount);
    assert.equal(res.nextAccounts.find((a) => a.id === 'acc_hdfc')!.balance, beforeAccountBalance);
    assert.equal(detached.nextGroupExpenses.length, 0);
    assert.deepEqual(detached.nextGroupPostingHeads, { '["ge","g_keep","e_2","u_alice"]': 'op_2' });

    for (const tx of detached.nextTransactions) {
      assert.equal(tx.groupId, undefined);
      assert.equal(tx.groupExpenseId, undefined);
      assert.equal(tx.groupPostingKey, undefined);
      assert.equal(tx.unlinkedFromGroupId, 'g_opt1');
      assert.equal(tx.unlinkedAt, '2026-04-02T00:00:00.000Z');
    }

    const verified = verifyModeAGroupDeletionLedgerState(
      'g_opt1',
      {
        accounts: detached.nextAccounts,
        transactions: detached.nextTransactions,
        debts: detached.nextDebts,
        groupExpenses: detached.nextGroupExpenses,
        groupPostingHeads: detached.nextGroupPostingHeads,
        deletedGroupTombstones: {
          'account:u_alice::g_opt1': {
            groupId: 'g_opt1',
            deletedAt: 1_770_000_000_000,
            deletionMode: 'keep_ledger',
            accountKey: 'account:u_alice',
          },
        },
      },
      { accountKey: 'account:u_alice', knownExpenseIds: ['e_opt1'] },
    );
    assert.equal(verified.ok, true);
  });

  it('Option 2 (Complete Deletion) fails closed on ambiguous cross-group or untraceable linkage without deleting unrelated data', () => {
    const accounts = makeAccounts();
    const unrelatedPersonal: Transaction = {
      id: 'tx_personal_coffee',
      type: 'expense',
      amount: 120,
      date: '2026-04-01',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC Savings',
      categoryId: 'cat_food',
      tags: [],
      createdAt: '2026-04-01T10:00:00.000Z',
      note: 'Dinner',
    };

    // Case 1: Conflicting groupId vs groupPostingKey
    const conflictingTx: Transaction = {
      id: 'tx_conflict',
      type: 'expense',
      amount: 500,
      date: '2026-04-01',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC Savings',
      categoryId: 'cat_food',
      groupId: 'g_target',
      groupPostingKey: '["ge","g_other","exp_9","u_alice"]',
      tags: ['GroupExpense'],
      createdAt: '2026-04-01T10:00:00.000Z',
      note: 'Conflicting',
    };
    const ambiguity1 = detectGroupLedgerLinkageAmbiguity(
      'g_target',
      { accounts, debts: [], transactions: [unrelatedPersonal, conflictingTx], groupExpenses: [] },
    );
    assert.equal(ambiguity1.ambiguous, true);
    assert.throws(
      () =>
        computeModeBDeletionImpactPreview('g_target', {
          accounts,
          transactions: [unrelatedPersonal, conflictingTx],
          debts: [],
          groupExpenses: [],
        }),
      /Complete Deletion blocked because reliable group transaction linkage could not be verified/i,
    );

    // Case 2: Untraceable legacy note matching [GroupName] with no structured group identifiers
    const untraceableLegacyTagTx: Transaction = {
      id: 'tx_legacy_ambiguous',
      type: 'expense',
      amount: 300,
      date: '2026-04-02',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC Savings',
      categoryId: 'cat_food',
      tags: ['GroupExpense'],
      createdAt: '2026-04-02T10:00:00.000Z',
      note: '[Goa Trip] Legacy Dinner',
    };
    assert.throws(
      () =>
        removeGroupFromLedgerState(
          'g_target',
          { accounts, transactions: [unrelatedPersonal, untraceableLegacyTagTx], debts: [], groupExpenses: [] },
          { groupName: 'Goa Trip' },
        ),
      /Complete Deletion blocked because reliable group transaction linkage could not be verified/i,
    );

    // Same-amount unrelated personal transaction in a different clean deletion MUST NOT be touched
    const cleanGroupTx: Transaction = {
      id: 'tx_clean_target',
      type: 'expense',
      amount: 120,
      date: '2026-04-01',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC Savings',
      categoryId: 'cat_food',
      groupId: 'g_target',
      groupExpenseId: 'e_clean_1',
      tags: ['GroupExpense'],
      createdAt: '2026-04-01T10:00:00.000Z',
      note: 'Dinner',
    };
    const removed = removeGroupFromLedgerState(
      'g_target',
      { accounts, transactions: [unrelatedPersonal, cleanGroupTx], debts: [], groupExpenses: [] },
      { groupName: 'Goa Trip' },
    );
    assert.deepEqual(
      removed.nextTransactions.map((t) => t.id),
      ['tx_personal_coffee'],
    );
    assert.equal(removed.removedTransactionsCount, 1);
  });
});
