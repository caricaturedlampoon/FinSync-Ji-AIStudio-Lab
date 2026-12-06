import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Account, Debt, Transaction } from '../types';
import {
  DEFAULT_SYSTEM_DEBT_ACCOUNT,
  isTransactionLinkedToGroupExpense,
  removeGroupExpenseFromLedgerState,
  removeGroupFromLedgerState,
  removeGroupSettlementFromLedgerState,
  syncGroupExpenseToLedgerState,
} from './groupPassbookSync';
import { getDebtContactSummary, SYSTEM_DEBT_ACCOUNT_ID } from './formatters';

function createBaseState() {
  const bankAccount: Account = {
    id: 'acc_hdfc',
    name: 'HDFC Bank',
    type: 'bank',
    initialBalance: 10000,
    balance: 10000,
    icon: 'Landmark',
    color: '#2563eb',
    includeInNetLiquid: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  const debtAccount: Account = { ...DEFAULT_SYSTEM_DEBT_ACCOUNT };

  const rahulDebt: Debt = {
    id: 'debt_rahul',
    personName: 'Rahul',
    phone: '9876543210',
    type: 'lent',
    principalAmount: 0,
    currentBalance: 0,
    status: 'settled',
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  return {
    accounts: [bankAccount, debtAccount],
    transactions: [] as Transaction[],
    debts: [rahulDebt],
    groupExpenses: [],
    holdings: [],
  };
}

describe('groupPassbookSync — Group Expense ↔ Passbook ↔ Debts', () => {
  it('creates genuine Passbook Expense (my share) + Paid-for-group Transfer without synthesizing Individual Debt contacts when user pays', () => {
    const baseState = createBaseState();

    const result = syncGroupExpenseToLedgerState(
      {
        expenseId: 'exp_1',
        groupId: 'grp_goa',
        groupName: 'Goa Trip',
        title: 'Beach Shack Dinner',
        totalAmount: 1500,
        date: '2026-04-10',
        time: '08:30 PM',
        splitType: 'EQUAL',
        categoryId: 'cat_dining',
        categoryName: 'Dining & Food',
        accountId: 'acc_hdfc',
        includeMyShareInPersonal: true,
        selfMemberIds: ['uid_self'],
        payers: [{ memberId: 'uid_self', displayName: 'You', amount: 1500, uid: 'uid_self' }],
        splits: [
          { memberId: 'uid_self', displayName: 'You', amount: 500, uid: 'uid_self' },
          { memberId: 'debt_rahul', displayName: 'Rahul', amount: 500 },
          { memberId: 'm_priya', displayName: 'Priya', phone: '9123456789', amount: 500 },
        ],
      },
      baseState
    );

    // 1. Individual Debts stay untouched (zero synthetic Priya Debt contact; Rahul stays 0)
    assert.equal(result.nextDebts.length, 1);
    const rahul = result.nextDebts.find((d) => d.id === 'debt_rahul')!;
    assert.equal(rahul.currentBalance, 0);
    assert.equal(result.nextDebts.some((d) => d.personName === 'Priya'), false);

    // 2. Passbook transactions: 1 personal expense (500) + 1 paid-for-group cashflow transfer (1000) with zero debtId
    assert.equal(result.nextTransactions.length, 2);
    const personalExpense = result.nextTransactions.find((t) => t.type === 'expense')!;
    const groupFlowTransfer = result.nextTransactions.find((t) => t.type === 'transfer')!;
    assert.equal(personalExpense.amount, 500);
    assert.equal(personalExpense.fromAccountId, 'acc_hdfc');
    assert.equal(personalExpense.groupExpenseId, 'exp_1');
    assert.equal(groupFlowTransfer.amount, 1000);
    assert.equal(groupFlowTransfer.fromAccountId, 'acc_hdfc');
    assert.equal(groupFlowTransfer.toAccountId, SYSTEM_DEBT_ACCOUNT_ID);
    assert.equal(groupFlowTransfer.debtId, undefined);
    assert.equal(groupFlowTransfer.groupExpenseId, 'exp_1');
    assert.equal(groupFlowTransfer.groupId, 'grp_goa');

    // 3. Bank balance deducted full 1500 (500 expense + 1000 transfer), Debt Loan account +1000
    const hdfc = result.nextAccounts.find((a) => a.id === 'acc_hdfc')!;
    const debtAcc = result.nextAccounts.find((a) => a.id === SYSTEM_DEBT_ACCOUNT_ID)!;
    assert.equal(hdfc.balance, 8500);
    assert.equal(debtAcc.balance, 1000);
  });

  it('keeps the bank balance and Individual Debts unchanged when the payer has no verified account attribution', () => {
    const state = createBaseState();
    const result = syncGroupExpenseToLedgerState({
      expenseId: 'unattributed-expense', groupId: 'grp_goa', groupName: 'Goa Trip',
      title: 'Dinner', totalAmount: 1000, date: '2026-04-10',
      payers: [{ memberId: 'user_me', displayName: 'You', amount: 1000 }],
      splits: [
        { memberId: 'user_me', displayName: 'You', amount: 500 },
        { memberId: 'debt_rahul', displayName: 'Rahul', amount: 500 },
      ],
    }, state);
    assert.equal(result.nextAccounts.find(account => account.id === 'acc_hdfc')?.balance, 10000);
    assert.equal(result.nextDebts.find(debt => debt.id === 'debt_rahul')?.currentBalance, 0);
  });

  it('never merges group member slots into existing contacts solely by display name or mobile number and never creates synthetic Debt rows', () => {
    const baseState = createBaseState(); // Contains debt_rahul (Rahul, phone 9876543210)
    const result = syncGroupExpenseToLedgerState(
      {
        expenseId: 'exp_no_name_merge',
        groupId: 'grp_goa',
        groupName: 'Goa Trip',
        title: 'Snacks',
        totalAmount: 400,
        date: '2026-04-10',
        accountId: 'acc_hdfc',
        selfMemberIds: ['uid_self'],
        payers: [{ memberId: 'uid_self', displayName: 'You', amount: 400, uid: 'uid_self' }],
        splits: [
          { memberId: 'uid_self', displayName: 'You', amount: 200, uid: 'uid_self' },
          // Distinct memberId 'm_other_rahul' shares same name & phone as debt_rahul
          { memberId: 'm_other_rahul', displayName: 'Rahul', phone: '9876543210', email: 'rahul.two@gmail.com', amount: 200 },
        ],
      },
      baseState,
    );

    assert.equal(result.nextDebts.length, 1);
    const existingRahul = result.nextDebts.find(d => d.id === 'debt_rahul')!;
    assert.equal(existingRahul.currentBalance, 0);
    assert.equal(result.nextTransactions.every(tx => !tx.debtId), true);
  });

  it('records Debt-backed Personal Expense without mutating Individual Debts when a friend pays', () => {
    const baseState = createBaseState();

    const result = syncGroupExpenseToLedgerState(
      {
        expenseId: 'exp_2',
        groupId: 'grp_goa',
        groupName: 'Goa Trip',
        title: 'Cab Ride',
        totalAmount: 900,
        date: '2026-04-11',
        splitType: 'EQUAL',
        categoryId: 'cat_travel',
        categoryName: 'Travel',
        accountId: 'acc_hdfc',
        includeMyShareInPersonal: true,
        selfMemberIds: ['user_me'],
        payers: [{ memberId: 'debt_rahul', displayName: 'Rahul', amount: 900 }],
        splits: [
          { memberId: 'user_me', displayName: 'You', amount: 300 },
          { memberId: 'debt_rahul', displayName: 'Rahul', amount: 600 },
        ],
      },
      baseState
    );

    const hdfc = result.nextAccounts.find((a) => a.id === 'acc_hdfc')!;
    assert.equal(hdfc.balance, 10000, 'Bank account should not be deducted when friend pays');

    const rahul = result.nextDebts.find((d) => d.id === 'debt_rahul')!;
    assert.equal(rahul.currentBalance, 0);
    const rahulSummary = getDebtContactSummary(rahul, result.nextTransactions);
    assert.equal(rahulSummary.status, 'settled');
    assert.equal(rahulSummary.netBalance, 0);

    assert.equal(result.nextTransactions.length, 1);
    const personalExpense = result.nextTransactions.find((t) => t.type === 'expense')!;
    assert.equal(personalExpense.amount, 300);
    assert.equal(personalExpense.fromAccountId, SYSTEM_DEBT_ACCOUNT_ID);
    assert.equal(personalExpense.debtId, undefined);
  });

  it('idempotently updates Passbook cashflows without polluting Individual Debts when a group expense is edited', () => {
    const baseState = createBaseState();

    const first = syncGroupExpenseToLedgerState(
      {
        expenseId: 'exp_edit',
        groupId: 'grp_goa',
        groupName: 'Goa Trip',
        title: 'Hotel',
        totalAmount: 2000,
        date: '2026-04-12',
        accountId: 'acc_hdfc',
        selfMemberIds: ['user_me'],
        payers: [{ memberId: 'user_me', displayName: 'You', amount: 2000 }],
        splits: [
          { memberId: 'user_me', displayName: 'You', amount: 1000 },
          { memberId: 'debt_rahul', displayName: 'Rahul', amount: 1000 },
        ],
      },
      baseState
    );

    const second = syncGroupExpenseToLedgerState(
      {
        expenseId: 'exp_edit',
        groupId: 'grp_goa',
        groupName: 'Goa Trip',
        title: 'Hotel Updated',
        totalAmount: 1200,
        date: '2026-04-12',
        accountId: 'acc_hdfc',
        selfMemberIds: ['user_me'],
        payers: [{ memberId: 'user_me', displayName: 'You', amount: 1200 }],
        splits: [
          { memberId: 'user_me', displayName: 'You', amount: 600 },
          { memberId: 'debt_rahul', displayName: 'Rahul', amount: 600 },
        ],
      },
      {
        accounts: first.nextAccounts,
        transactions: first.nextTransactions,
        debts: first.nextDebts,
        groupExpenses: first.nextGroupExpenses,
        holdings: [],
      }
    );

    assert.equal(second.nextTransactions.length, 2, 'Old transactions replaced rather than duplicated');
    const hdfc = second.nextAccounts.find((a) => a.id === 'acc_hdfc')!;
    assert.equal(hdfc.balance, 8800);
    const rahul = second.nextDebts.find((d) => d.id === 'debt_rahul')!;
    assert.equal(rahul.currentBalance, 0);
  });

  it('cascade-deletes linked Passbook Expense & Transfer transactions and resets balances when group expense is deleted', () => {
    const baseState = createBaseState();

    const synced = syncGroupExpenseToLedgerState(
      {
        expenseId: 'exp_del',
        groupId: 'grp_goa',
        groupName: 'Goa Trip',
        title: 'Ferry',
        totalAmount: 1000,
        date: '2026-04-13',
        accountId: 'acc_hdfc',
        selfMemberIds: ['user_me'],
        payers: [{ memberId: 'user_me', displayName: 'You', amount: 1000 }],
        splits: [
          { memberId: 'user_me', displayName: 'You', amount: 500 },
          { memberId: 'debt_rahul', displayName: 'Rahul', amount: 500 },
        ],
      },
      baseState
    );

    // Every created Passbook transaction must be flagged as protected from standalone Passbook deletion
    assert.equal(synced.nextTransactions.length, 2);
    for (const tx of synced.nextTransactions) {
      assert.equal(
        isTransactionLinkedToGroupExpense(tx, synced.nextGroupExpenses),
        true,
        `Transaction ${tx.id} must be recognized as linked to a group expense`
      );
    }

    // Normal transactions must NOT be flagged
    const normalTx: Transaction = {
      id: 'tx_normal',
      date: '2026-04-13',
      amount: 100,
      type: 'expense',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC Bank',
      note: 'Coffee',
      tags: [],
      createdAt: '2026-04-13T10:00:00.000Z',
    };
    assert.equal(isTransactionLinkedToGroupExpense(normalTx, synced.nextGroupExpenses), false);

    // Cascade delete from group expense
    const removed = removeGroupExpenseFromLedgerState('exp_del', {
      accounts: synced.nextAccounts,
      transactions: [normalTx, ...synced.nextTransactions],
      debts: synced.nextDebts,
      groupExpenses: synced.nextGroupExpenses,
      holdings: [],
    });

    assert.equal(removed.linkedTransactions.length, 2);
    assert.equal(removed.nextTransactions.length, 1);
    assert.equal(removed.nextTransactions[0].id, 'tx_normal');
    assert.equal(removed.nextGroupExpenses.length, 0);

    const hdfcAfter = removed.nextAccounts.find((a) => a.id === 'acc_hdfc')!;
    const debtAccAfter = removed.nextAccounts.find((a) => a.id === SYSTEM_DEBT_ACCOUNT_ID)!;
    assert.equal(hdfcAfter.balance, 9900, 'HDFC balance restored minus only normal coffee tx');
    assert.equal(debtAccAfter.balance, 0);

    const rahulAfter = removed.nextDebts.find((d) => d.id === 'debt_rahul')!;
    assert.equal(rahulAfter.currentBalance, 0);
    assert.equal(rahulAfter.principalAmount, 0);
    assert.equal(rahulAfter.status, 'settled');
  });

  it('protects both new and legacy group settle-up transactions from Passbook deletion and removes them via removeGroupSettlementFromLedgerState', () => {
    const baseState = createBaseState();

    const settleWithId: Transaction = {
      id: 'tx_debt_settle_1',
      date: '2026-04-15',
      amount: 500,
      type: 'transfer',
      fromAccountId: SYSTEM_DEBT_ACCOUNT_ID,
      fromAccountName: 'Debt Loan',
      toAccountId: 'acc_hdfc',
      toAccountName: 'HDFC Bank',
      note: '[Goa Trip] Settle Up from Rahul',
      tags: ['Debt', 'Received', 'GroupSettlement', 'Goa Trip', 'Rahul'],
      debtId: 'debt_rahul',
      debtActionType: 'settle',
      groupSettlementId: 'set_1',
      groupId: 'grp_goa',
      createdAt: '2026-04-15T12:00:00.000Z',
    };

    const legacySettleWithoutId: Transaction = {
      id: 'tx_debt_settle_legacy',
      date: '2026-04-14',
      amount: 250,
      type: 'transfer',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC Bank',
      toAccountId: SYSTEM_DEBT_ACCOUNT_ID,
      toAccountName: 'Debt Loan',
      note: '[Goa Trip] Settle Up to Rahul',
      tags: ['Debt', 'Paid', 'GroupSettlement', 'Goa Trip', 'Rahul'],
      debtId: 'debt_rahul',
      debtActionType: 'settle',
      groupId: 'grp_goa',
      createdAt: '2026-04-14T12:00:00.000Z',
    };

    const personalDebtRepayment: Transaction = {
      id: 'tx_personal_repay',
      date: '2026-04-14',
      amount: 100,
      type: 'transfer',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC Bank',
      toAccountId: SYSTEM_DEBT_ACCOUNT_ID,
      toAccountName: 'Debt Loan',
      note: 'Personal repayment',
      tags: ['Debt', 'Paid'],
      debtId: 'debt_rahul',
      debtActionType: 'settle',
      createdAt: '2026-04-14T11:00:00.000Z',
    };

    assert.equal(isTransactionLinkedToGroupExpense(settleWithId, []), true);
    assert.equal(isTransactionLinkedToGroupExpense(legacySettleWithoutId, []), true);
    assert.equal(isTransactionLinkedToGroupExpense(personalDebtRepayment, []), false);

    const removed = removeGroupSettlementFromLedgerState('set_1', {
      ...baseState,
      transactions: [settleWithId, personalDebtRepayment],
    });
    assert.equal(removed.removedTransactions.length, 1);
    assert.equal(removed.removedTransactions[0].id, 'tx_debt_settle_1');
    assert.equal(removed.nextTransactions.length, 1);
    assert.equal(removed.nextTransactions[0].id, 'tx_personal_repay');
  });

  it('purges all linked expenses, settlements, and orphan synthetic group contacts while preserving personal Debts via removeGroupFromLedgerState', () => {
    const baseState = createBaseState();

    // Sync an expense in grp_goa -> creates genuine Passbook cashflow without synthetic Priya Debt contact
    const synced = syncGroupExpenseToLedgerState(
      {
        expenseId: 'exp_purge_1',
        groupId: 'grp_goa',
        groupName: 'Goa Trip',
        title: 'Resort Stay',
        totalAmount: 1500,
        date: '2026-04-10',
        accountId: 'acc_hdfc',
        selfMemberIds: ['uid_self'],
        payers: [{ memberId: 'uid_self', displayName: 'You', amount: 1500, uid: 'uid_self' }],
        splits: [
          { memberId: 'uid_self', displayName: 'You', amount: 500, uid: 'uid_self' },
          { memberId: 'debt_rahul', displayName: 'Rahul', amount: 500 },
          { memberId: 'm_priya', displayName: 'Priya', phone: '9123456789', amount: 500 },
        ],
      },
      baseState
    );

    assert.equal(synced.nextDebts.length, 1);

    // Add a group settlement and an unrelated normal expense + personal loan to Rahul
    const groupSettlementTx: Transaction = {
      id: 'tx_grp_settle',
      date: '2026-04-12',
      amount: 500,
      type: 'transfer',
      fromAccountId: SYSTEM_DEBT_ACCOUNT_ID,
      fromAccountName: 'Debt Loan',
      toAccountId: 'acc_hdfc',
      toAccountName: 'HDFC Bank',
      note: '[Goa Trip] Settle Up from Priya',
      tags: ['GroupSettlement', 'VerifiedPayment'],
      groupSettlementId: 'set_priya',
      groupId: 'grp_goa',
      createdAt: '2026-04-12T10:00:00.000Z',
    };
    const normalTx: Transaction = {
      id: 'tx_normal_keep',
      date: '2026-04-12',
      amount: 200,
      type: 'expense',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC Bank',
      note: 'Groceries',
      tags: [],
      createdAt: '2026-04-12T11:00:00.000Z',
    };
    const personalRahulTx: Transaction = {
      id: 'tx_rahul_personal',
      date: '2026-04-12',
      amount: 300,
      type: 'transfer',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC Bank',
      toAccountId: SYSTEM_DEBT_ACCOUNT_ID,
      toAccountName: 'Debt Loan',
      note: 'Personal lunch loan',
      tags: ['Debt', 'Lent'],
      debtId: 'debt_rahul',
      debtActionType: 'lent',
      createdAt: '2026-04-12T12:00:00.000Z',
    };

    const debtsWithPersonalRahul = synced.nextDebts.map((d) =>
      d.id === 'debt_rahul'
        ? { ...d, principalAmount: 300, currentBalance: 300, status: 'active' as const }
        : d
    );

    const purged = removeGroupFromLedgerState('grp_goa', {
      accounts: synced.nextAccounts,
      transactions: [...synced.nextTransactions, groupSettlementTx, normalTx, personalRahulTx],
      debts: debtsWithPersonalRahul,
      groupExpenses: synced.nextGroupExpenses,
      holdings: [],
    });

    assert.equal(purged.removedTransactionsCount, 3); // personal share + paid-for-group transfer + group settlement
    assert.equal(purged.removedGroupExpensesCount, 1);
    assert.deepEqual(
      purged.nextTransactions.map((t) => t.id),
      ['tx_normal_keep', 'tx_rahul_personal']
    );
    assert.equal(purged.nextGroupExpenses.length, 0);

    // Rahul had a personal transaction -> retained intact with personal balance (300)
    const rahulAfter = purged.nextDebts.find((d) => d.id === 'debt_rahul')!;
    assert.ok(rahulAfter);
    assert.equal(rahulAfter.currentBalance, 300);
    assert.equal(getDebtContactSummary(rahulAfter, purged.nextTransactions).netBalance, 300);

    const hdfcAfter = purged.nextAccounts.find((a) => a.id === 'acc_hdfc')!;
    const debtAccAfter = purged.nextAccounts.find((a) => a.id === SYSTEM_DEBT_ACCOUNT_ID)!;
    assert.equal(hdfcAfter.balance, 9500); // 10000 - 200 groceries - 300 Rahul loan
    assert.equal(debtAccAfter.balance, 300);
  });
});

