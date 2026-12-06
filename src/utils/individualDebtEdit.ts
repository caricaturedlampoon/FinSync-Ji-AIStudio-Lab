import type { Account, Debt, GroupExpense, GroupSettlementLocalLink, InvestmentHolding, Transaction } from '../types';
import { recalculateBalances } from './csvEngine';
import { getDebtContactSummary, getTransactionTimestamp, SYSTEM_DEBT_ACCOUNT_ID } from './formatters';
import { isTransactionLinkedToGroupExpense, syncDebtsWithTransactions } from './groupPassbookSync';
import { isInvestmentPosting } from './investmentPosting';

export interface IndividualDebtEdit {
  amount: number;
  date: string;
  note?: string;
  accountId?: string;
}

export interface IndividualDebtEditLedger {
  accounts: Account[];
  debts: Debt[];
  transactions: Transaction[];
  holdings?: InvestmentHolding[];
  groupExpenses?: GroupExpense[];
  groupSettlementLinks?: Record<string, GroupSettlementLocalLink>;
}

export type IndividualDebtEditResult =
  | { ok: true; changed: false }
  | { ok: true; changed: true; ledger: Pick<IndividualDebtEditLedger, 'accounts' | 'debts' | 'transactions'> }
  | { ok: false; reason: string };

function isDebtAccount(account: Account): boolean {
  return account.isSystemDebtAccount || account.id === SYSTEM_DEBT_ACCOUNT_ID || account.type === 'debt';
}

export function isDebtFundingAccount(account: Account): boolean {
  return !account.isArchived && !account.isLocked && !account.isSystemLoanAccount && !isDebtAccount(account) &&
    (account.type === 'bank' || account.type === 'cash');
}

export function isProtectedGroupPosting(tx: Transaction, ledger: IndividualDebtEditLedger): boolean {
  return Boolean(tx.groupSettlementAdjustmentPaise !== undefined || tx.linkedExistingSettlement ||
    isTransactionLinkedToGroupExpense(tx, ledger.groupExpenses) ||
    (!tx.unlinkedFromGroupId && Object.values(ledger.groupSettlementLinks ?? {}).some(link => link.transactionId === tx.id)));
}

function hasSettlementDependency(ledger: IndividualDebtEditLedger, debtId: string, except: ReadonlySet<string>): boolean {
  const linked = new Set(Object.values(ledger.groupSettlementLinks ?? {}).map(link => link.transactionId));
  return ledger.transactions.some(tx => tx.debtId === debtId && !except.has(tx.id) && (
    tx.groupSettlementId !== undefined || tx.groupSettlementAdjustmentPaise !== undefined || tx.linkedExistingSettlement ||
    tx.isHistoricalGroupPayment || tx.tags?.some(tag => tag.toLowerCase() === 'groupsettlement') || linked.has(tx.id)
  ));
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function contactEffectPaise(debt: Debt, tx: Transaction): number {
  // Use the ledger's classification (including legacy tags) with the opening balance excluded.
  return Math.round(getDebtContactSummary({ ...debt, openingBalancePaise: 0 }, [], [tx]).netBalance * 100);
}

const ordered = (items: Transaction[]) => [...items].sort((a, b) => getTransactionTimestamp(a) - getTransactionTimestamp(b));
const capacity = (net: number, effect: number) => effect > 0 ? Math.max(0, -net) : Math.max(0, net);
const isRepayment = (tx: Transaction) => tx.debtActionType === 'settle' || tx.tags?.includes('Repayment');
const isPrincipal = (debt: Debt, tx: Transaction) => tx.id === debt.initialTransactionId || tx.debtActionType === 'lent' ||
  tx.debtActionType === 'borrowed' || tx.tags?.includes('Lent') || tx.tags?.includes('Borrowed');
const isUnclassifiedTransfer = (debt: Debt, tx: Transaction) => !isPrincipal(debt, tx) && !tx.isBalanceAdjustment &&
  tx.groupSettlementAdjustmentPaise === undefined && tx.type === 'transfer';
const rowsForDebt = (debt: Debt, rows: Transaction[]) => rows.filter(tx => tx.debtId === debt.id || tx.id === debt.initialTransactionId);

function repaymentShortfalls(debt: Debt, rows: Transaction[]) {
  const shortfalls = new Map<string, number>();
  let balance = debt.openingBalancePaise ?? 0;
  for (const tx of ordered(rows)) {
    const effect = contactEffectPaise(debt, tx);
    const available = capacity(balance, effect);
    if (isRepayment(tx) || (isUnclassifiedTransfer(debt, tx) && available > 0)) {
      shortfalls.set(tx.id, Math.max(0, Math.abs(effect) - available));
    }
    balance += effect;
  }
  return shortfalls;
}

function preservesRepayments(debt: Debt, before: Transaction[], after: Transaction[], restoredRepaymentIds: ReadonlySet<string>): boolean {
  const shortfalls = repaymentShortfalls(debt, before);
  const known = new Set(before.map(tx => tx.id));
  let balance = debt.openingBalancePaise ?? 0;
  for (const tx of ordered(after)) {
    const effect = contactEffectPaise(debt, tx);
    // A legacy Paid/Received row has no persisted repayment classification. Without
    // supporting history, restoring it in isolation could silently turn it into principal.
    const newRepayment = !known.has(tx.id) && (restoredRepaymentIds.has(tx.id) || isRepayment(tx) ||
      (isUnclassifiedTransfer(debt, tx) && (balance === 0 || Math.sign(balance) !== Math.sign(effect))));
    const existingShortfall = shortfalls.get(tx.id) ?? (newRepayment ? 0 : undefined);
    if (existingShortfall !== undefined && Math.abs(effect) - capacity(balance, effect) > existingShortfall) return false;
    balance += effect;
  }
  return true;
}

export const DEBT_DEPENDENCY_MESSAGE = 'This change would leave a repayment larger than the debt available on its date.';

export function getAffectedDebtIds(debts: readonly Debt[], transactions: readonly Transaction[]): Set<string> {
  const ids = new Set(transactions.map(tx => tx.id));
  return new Set([
    ...transactions.flatMap(tx => tx.debtId ? [tx.debtId] : []),
    ...debts.filter(debt => debt.initialTransactionId && ids.has(debt.initialTransactionId)).map(debt => debt.id),
  ]);
}

/** Keep the classification available even if the supporting rows change while a repayment is in the Bin. */
export function getRemovedDebtRepaymentIds(ledger: IndividualDebtEditLedger, removed: Transaction[]): string[] {
  const removedIds = new Set(removed.map(tx => tx.id));
  const debtIds = getAffectedDebtIds(ledger.debts, removed);
  return ledger.debts.filter(debt => debtIds.has(debt.id)).flatMap(debt =>
    [...repaymentShortfalls(debt, rowsForDebt(debt, ledger.transactions)).keys()].filter(id => removedIds.has(id)));
}

export function getDebtTransactionDeletionBlock(ledger: IndividualDebtEditLedger, removed: Transaction[], remaining: Transaction[]) {
  const removedIds = new Set(removed.map(tx => tx.id));
  for (const debtId of getAffectedDebtIds(ledger.debts, removed)) {
    if (hasSettlementDependency(ledger, debtId, removedIds)) {
      return 'This entry cannot be deleted while the contact has a linked settlement.';
    }
  }
  return getDebtTransactionChangeBlock(ledger, removed, remaining);
}

/** Check a deletion or Bin restore using the same chronology as an in-place edit. */
export function getDebtTransactionChangeBlock(
  ledger: IndividualDebtEditLedger,
  changed: readonly Transaction[],
  nextTransactions: Transaction[],
  nextDebts = ledger.debts,
  restoredRepaymentIds: ReadonlySet<string> = new Set(),
): string | undefined {
  for (const debtId of getAffectedDebtIds(nextDebts, changed)) {
    const debt = nextDebts.find(row => row.id === debtId);
    if (!debt) {
      if (nextTransactions.some(tx => tx.debtId === debtId)) {
        return 'Restore the debt contact before restoring this transaction.';
      }
      continue;
    }
    const before = rowsForDebt(debt, ledger.transactions);
    const after = rowsForDebt(debt, nextTransactions);
    if (!preservesRepayments(debt, before, after, restoredRepaymentIds)) return DEBT_DEPENDENCY_MESSAGE;
  }
}

export function getDebtRestoreBlock(
  ledger: IndividualDebtEditLedger,
  restored: readonly Transaction[],
  nextTransactions: Transaction[],
  nextDebts = ledger.debts,
  nextAccounts = ledger.accounts,
  restoredRepaymentIds: ReadonlySet<string> = new Set(),
): string | undefined {
  const initialContacts = new Map(nextDebts.filter(debt => debt.initialTransactionId).map(debt => [debt.initialTransactionId, debt.id]));
  const accounts = new Set(nextAccounts.map(account => account.id));
  if (restored.some(tx => initialContacts.has(tx.id) && initialContacts.get(tx.id) !== tx.debtId)) {
    return 'This historical debt transfer has an inconsistent contact link and cannot be restored independently.';
  }
  if (restored.some(tx => tx.debtId && tx.type === 'transfer' &&
      (!accounts.has(tx.fromAccountId) || !tx.toAccountId || !accounts.has(tx.toAccountId)))) {
    return 'Restore the original accounts before restoring this debt transfer.';
  }
  return getDebtTransactionChangeBlock(ledger, restored, nextTransactions, nextDebts, restoredRepaymentIds);
}

export function getIndividualDebtEditEligibility(ledger: IndividualDebtEditLedger, txId: string) {
  const original = ledger.transactions.find(tx => tx.id === txId);
  const debt = ledger.debts.find(item => item.id === original?.debtId);
  if (!original || !debt) return { eligible: false, canEditAmountDate: false, reason: 'This debt entry is no longer available.' };
  if (isProtectedGroupPosting(original, ledger) || original.unlinkedFromGroupId || original.originalGroupPostingKey) return { eligible: false, canEditAmountDate: false, reason: 'This group record or settlement uses its original workflow.' };
  if (original.type !== 'transfer' || original.isBalanceAdjustment || original.loanId || isInvestmentPosting(original, ledger.transactions, ledger.holdings) || original.recurringId || original.tags?.some(tag => tag === 'Adjustment' || tag === 'DebtLedgerAdjustment') || original.parentTransactionId || ledger.transactions.some(tx => tx.parentTransactionId === txId)) {
    return { eligible: false, canEditAmountDate: false, reason: 'This entry is an adjustment or has another financial posting linked to it.' };
  }
  const from = ledger.accounts.find(account => account.id === original.fromAccountId);
  const to = ledger.accounts.find(account => account.id === original.toAccountId);
  if (!from || !to || isDebtAccount(from) === isDebtAccount(to)) return { eligible: false, canEditAmountDate: false, reason: 'This entry does not have a valid debt transfer account pair.' };
  const other = isDebtAccount(from) ? to : from;
  if (other.isSystemLoanAccount) return { eligible: false, canEditAmountDate: false, reason: 'Edit this posting through its loan workflow.' };
  const settlementLocked = hasSettlementDependency(ledger, debt.id, new Set([txId]));
  const legacyDirectionMismatch = Math.sign(contactEffectPaise(debt, original)) !== (isDebtAccount(from) ? -1 : 1);
  return {
    eligible: true,
    fundingSide: isDebtAccount(from) ? 'to' as const : 'from' as const,
    canEditAmountDate: !settlementLocked && !legacyDirectionMismatch,
    reason: settlementLocked ? 'Amount and date are locked while this contact has a linked settlement.'
      : legacyDirectionMismatch ? 'Amount and date are locked because this legacy entry disagrees with its transfer direction.' : undefined,
  };
}

/** Validate and replace one local posting, then project all affected balances from that same row. */
export function applyIndividualDebtEdit(ledger: IndividualDebtEditLedger, txId: string, edit: IndividualDebtEdit): IndividualDebtEditResult {
  const reject = (reason: string): IndividualDebtEditResult => ({ ok: false, reason });
  const eligibility = getIndividualDebtEditEligibility(ledger, txId);
  if (!eligibility.eligible) return reject(eligibility.reason!);
  const matches = ledger.transactions.filter(tx => tx.id === txId);
  const original = matches[0];
  const contacts = ledger.debts.filter(item => item.id === original?.debtId);
  const debt = contacts[0];
  if (matches.length !== 1 || contacts.length !== 1) return reject('This debt entry is missing or its identity is ambiguous.');

  const amountPaise = Math.round(edit.amount * 100);
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || amountPaise / 100 !== edit.amount) {
    return reject('Enter a positive amount with at most two decimal places.');
  }
  if (!isCalendarDate(edit.date)) return reject('Enter a valid transaction date.');

  const from = ledger.accounts.find(account => account.id === original.fromAccountId);
  const to = ledger.accounts.find(account => account.id === original.toAccountId);
  if (!from || !to || isDebtAccount(from) === isDebtAccount(to)) {
    return reject('This entry does not have a valid debt transfer account pair.');
  }
  const received = isDebtAccount(from);
  const originalAccount = received ? to : from;
  if (originalAccount.isSystemLoanAccount) return reject('Edit this posting through its loan workflow.');
  const account = edit.accountId === undefined || edit.accountId === originalAccount.id
    ? originalAccount
    : ledger.accounts.find(candidate => candidate.id === edit.accountId && isDebtFundingAccount(candidate));
  if (!account) return reject('Choose an active bank or cash account.');

  const amountChanged = edit.amount !== original.amount;
  const dateChanged = edit.date !== original.date;
  const accountChanged = account.id !== originalAccount.id;
  const note = edit.note === undefined ? original.note : edit.note.trim();
  if (!amountChanged && !dateChanged && !accountChanged && note === original.note) return { ok: true, changed: false };

  const edited: Transaction = {
    ...original,
    amount: amountPaise / 100,
    date: edit.date,
    note,
    ...(accountChanged && (received
      ? { toAccountId: account.id, toAccountName: account.name }
      : { fromAccountId: account.id, fromAccountName: account.name })),
  };
  const transactions = ledger.transactions.map(tx => tx.id === txId ? edited : tx);
  if (amountChanged || dateChanged) {
    if (!eligibility.canEditAmountDate) return reject(eligibility.reason!);
    const blocked = getDebtTransactionChangeBlock(ledger, [original], transactions);
    if (blocked) return reject(blocked);
  }

  const debts = syncDebtsWithTransactions(ledger.debts, transactions, ledger.transactions, new Set([debt.id]));
  return {
    ok: true,
    changed: true,
    ledger: {
      transactions,
      accounts: recalculateBalances(ledger.accounts, transactions, ledger.holdings),
      debts: accountChanged && debt.initialTransactionId === txId
        ? debts.map(item => item.id === debt.id ? { ...item, accountId: account.id } : item)
        : debts,
    },
  };
}
