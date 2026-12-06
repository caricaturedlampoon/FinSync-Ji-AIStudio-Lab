import type { Account, Category, Debt, Transaction } from '../types';
import {
  getAffectedDebtIds,
  getDebtRestoreBlock,
  getDebtTransactionDeletionBlock,
  getIndividualDebtEditEligibility,
  isProtectedGroupPosting,
  type IndividualDebtEdit,
  type IndividualDebtEditLedger,
} from './individualDebtEdit';
import { isInvestmentPosting } from './investmentPosting';
import { recalculateBalances } from './csvEngine';
import { syncDebtsWithTransactions } from './groupPassbookSync';
import { parseClockTime, parseLocalCalendarDate, SYSTEM_DEBT_ACCOUNT_ID } from './formatters';

const investmentMessage = 'Manage financial details for this posting in Investments. You can edit the passbook note here.';
const groupMessage = 'Manage this linked transaction in Split Expenses.';

type OrdinaryTransactionLedger = { accounts: readonly Account[]; categories: readonly Category[] };
type OrdinaryTransactionFields = Pick<Transaction, 'type' | 'amount' | 'date' | 'time' | 'fromAccountId' | 'toAccountId' | 'categoryId' | 'isInvestmentTransfer'>;

export const invalidTransactionAmount = 'Please enter an amount greater than ₹0.';
export const invalidTransactionPrecision = 'Enter an amount with at most two decimal places.';

export function isOrdinaryTransactionAccount(account: Account): boolean {
  return !account.isArchived && account.id !== SYSTEM_DEBT_ACCOUNT_ID && !account.isSystemDebtAccount && account.type !== 'debt' &&
    !account.isLocked && !account.isSystemLoanAccount;
}

export function getOrdinaryTransactionIssue(
  ledger: OrdinaryTransactionLedger,
  tx: OrdinaryTransactionFields,
  previous?: Pick<Transaction, 'time'>,
): string | undefined {
  const valueIssue = getTransactionValueIssue(tx, previous);
  if (valueIssue) return valueIssue;
  if (tx.type !== 'expense' && tx.type !== 'income' && tx.type !== 'transfer') return 'Choose a transaction type.';
  const isEligible = (id: string | undefined, allowInvestmentDemat = false) => Boolean(id && ledger.accounts.some(account =>
    account.id === id && (isOrdinaryTransactionAccount(account) ||
      (allowInvestmentDemat && account.type === 'demat' && !account.isArchived)),
  ));
  if (!isEligible(tx.fromAccountId)) {
    return tx.type === 'transfer' ? 'Choose an eligible From account.' : 'Choose an eligible account.';
  }
  if (tx.type === 'transfer') {
    if (!isEligible(tx.toAccountId, Boolean(tx.isInvestmentTransfer))) return 'Choose an eligible To account.';
    if (tx.toAccountId === tx.fromAccountId) return 'Choose different From and To accounts.';
  } else if (!tx.categoryId || !ledger.categories.some(category => category.id === tx.categoryId && category.type === tx.type)) {
    return `Choose a valid ${tx.type} category.`;
  }
}

function getTransactionValueIssue(
  tx: Pick<Transaction, 'amount' | 'date' | 'time'>,
  previous?: Pick<Transaction, 'time'>,
): string | undefined {
  if (!Number.isFinite(tx.amount) || tx.amount <= 0) return invalidTransactionAmount;
  const paise = Math.round(tx.amount * 100);
  if (!Number.isSafeInteger(paise) || paise / 100 !== tx.amount) return invalidTransactionPrecision;
  if (!parseLocalCalendarDate(tx.date)) return 'Choose a valid transaction date.';
  // Some existing rows have no explicit time. Keep their createdAt-based ordering unless the user sets a time.
  const retainsMissingTime = previous && !previous.time && tx.time === previous.time;
  if (!retainsMissingTime && (typeof tx.time !== 'string' || !parseClockTime(tx.time))) {
    return 'Choose a valid transaction time.';
  }
}

export function getTransactionDeletionBlock(ledger: IndividualDebtEditLedger, removed: Transaction[], remaining: Transaction[]) {
  if (removed.some(tx => isProtectedGroupPosting(tx, ledger))) return 'Delete this linked posting in Split Expenses.';
  if (removed.some(tx => isInvestmentPosting(tx, ledger.transactions, ledger.holdings))) {
    return 'Delete this linked posting from its trade or holding in Investments.';
  }
  return getDebtTransactionDeletionBlock(ledger, removed, remaining);
}

export function preparePersonalTransactionRestore(
  ledger: IndividualDebtEditLedger,
  candidates: Transaction[],
  debts: Debt[] = ledger.debts,
  accounts: Account[] = ledger.accounts,
  repaymentIds: readonly string[] = [],
) {
  const ids = new Set(ledger.transactions.map(tx => tx.id));
  const restored = candidates.filter(tx => {
    if (ids.has(tx.id)) return false;
    ids.add(tx.id);
    return true;
  });
  const transactions = [...restored, ...ledger.transactions];
  const blocked = getDebtRestoreBlock(ledger, restored, transactions, debts, accounts, new Set(repaymentIds));
  if (blocked) return { ok: false as const, reason: blocked };
  return {
    ok: true as const,
    ledger: {
      transactions,
      accounts: recalculateBalances(accounts, transactions, ledger.holdings),
      debts: syncDebtsWithTransactions(debts, transactions, ledger.transactions, getAffectedDebtIds(debts, restored)),
    },
  };
}

export function getTransactionEditPolicy(ledger: IndividualDebtEditLedger, tx: Transaction) {
  const group = isProtectedGroupPosting(tx, ledger);
  const investment = isInvestmentPosting(tx, ledger.transactions, ledger.holdings);
  const debt = Boolean(tx.debtId || tx.debtActionType || ledger.debts.some(row => row.initialTransactionId === tx.id));
  if (group) return { kind: 'group' as const, noteOnly: investment || debt, reason: groupMessage };
  if (investment) return { kind: 'investment' as const, reason: investmentMessage };
  if (debt) return { kind: 'debt' as const, eligibility: getIndividualDebtEditEligibility(ledger, tx.id) };
  if (tx.loanId || ledger.accounts.some(account => account.isSystemLoanAccount &&
    (account.id === tx.fromAccountId || account.id === tx.toAccountId))) {
    return { kind: 'managed' as const, reason: 'Manage this linked payment in Loans. You can edit its Passbook note here.' };
  }
  if (tx.isBalanceAdjustment) {
    return { kind: 'managed' as const, reason: 'Manage this balance adjustment in the account Passbook. You can edit its note here.' };
  }
  // The payment action owns this ID prefix. Editable notes or tags cannot mark a row as a card payment.
  if (tx.id.startsWith('tx_cc_pay_') && tx.type === 'transfer') return { kind: 'cardPayment' as const };
  return { kind: 'independent' as const };
}

const generalFields = new Set<keyof Transaction>([
  'amount', 'date', 'time', 'note', 'tags', 'type', 'categoryId', 'categoryName',
  'fromAccountId', 'fromAccountName', 'toAccountId', 'toAccountName', 'isInvestmentTransfer',
]);
const groupTags = (tx: Pick<Transaction, 'tags'>) => (tx.tags ?? []).map(tag => tag.toLowerCase())
  .filter(tag => tag === 'groupexpense' || tag === 'groupsettlement').sort().join(',');

export function getOrdinaryTransactionCreationIssue(
  ledger: OrdinaryTransactionLedger,
  tx: Omit<Transaction, 'id' | 'createdAt'>,
): string | undefined {
  if (groupTags(tx) || Object.keys(tx).some(key => !generalFields.has(key as keyof Transaction))) {
    return 'Use the original workflow to create a linked financial posting.';
  }
  return getOrdinaryTransactionIssue(ledger, tx);
}

type TransactionEditPlan =
  | { kind: 'reject'; reason: string }
  | { kind: 'debt'; edit: IndividualDebtEdit }
  | { kind: 'metadata' | 'update'; transaction: Transaction };

/** Dispatch policy for the shared general editor and its direct AppContext callers. */
export function planTransactionEdit(ledger: IndividualDebtEditLedger & OrdinaryTransactionLedger, id: string, updates: Partial<Transaction>): TransactionEditPlan {
  const reject = (reason: string): TransactionEditPlan => ({ kind: 'reject', reason });
  const matches = ledger.transactions.filter(row => row.id === id);
  if (matches.length !== 1) return reject('This transaction is missing or its identity is ambiguous.');
  const [tx] = matches;
  const policy = getTransactionEditPolicy(ledger, tx);
  const changed = (Object.keys(updates) as (keyof Transaction)[]).filter(key => key === 'tags'
    ? !Array.isArray(updates.tags) || updates.tags.length !== tx.tags?.length || updates.tags.some((tag, i) => tag !== tx.tags[i])
    : !Object.is(tx[key], updates[key]));
  const only = (...allowed: (keyof Transaction)[]) => changed.every(key => allowed.includes(key));
  const next = { ...tx, ...updates };
  if (policy.kind === 'debt') {
    const { eligibility } = policy;
    if (!eligibility.eligible || !eligibility.fundingSide) return reject(eligibility.reason!);
    const accountField = eligibility.fundingSide === 'from' ? 'fromAccountId' : 'toAccountId';
    const accountNameField = eligibility.fundingSide === 'from' ? 'fromAccountName' : 'toAccountName';
    if (!only('amount', 'date', 'note', accountField, accountNameField) ||
        (changed.includes(accountField) && !updates[accountField])) {
      return reject('A debt edit must keep its contact, direction, transaction time and repayment classification.');
    }
    return { kind: 'debt', edit: { amount: next.amount, date: next.date, note: next.note, accountId: next[accountField] } };
  }
  if ((policy.kind === 'investment' || policy.kind === 'managed') && !only('note')) return reject(policy.reason);
  if (policy.kind === 'group' && (policy.noteOnly ? !only('note') : !only('note', 'time', 'tags'))) return reject(policy.reason);
  if (policy.kind === 'cardPayment') {
    if (!only('amount', 'date', 'time', 'note', 'tags', 'fromAccountId', 'fromAccountName', 'toAccountId', 'toAccountName')) {
      return reject('A credit card bill payment must remain a transfer to a credit card.');
    }
    const hasBillMarker = (row: Transaction) => row.tags?.some(tag => tag.toLowerCase() === 'creditcardpayment') ?? false;
    if (hasBillMarker(next) !== hasBillMarker(tx)) return reject('Keep the CreditCardPayment tag on this bill payment.');
    if (!only('note', 'tags')) {
      const fundingAccount = ledger.accounts.find(account => account.id === next.fromAccountId);
      const card = ledger.accounts.find(account => account.id === next.toAccountId);
      if (!fundingAccount || fundingAccount.id === SYSTEM_DEBT_ACCOUNT_ID || fundingAccount.type === 'debt' ||
          fundingAccount.isSystemDebtAccount || fundingAccount.isSystemLoanAccount ||
          (fundingAccount.id !== tx.fromAccountId && !isOrdinaryTransactionAccount(fundingAccount))) {
        return reject('Choose an eligible payment account for this card bill.');
      }
      if (card?.type !== 'credit' || (card.id !== tx.toAccountId && !isOrdinaryTransactionAccount(card))) {
        return reject('Choose an eligible credit card for this bill payment.');
      }
      if (fundingAccount.id === card.id) return reject('Choose different payment and credit card accounts.');
      const issue = getTransactionValueIssue(next, tx);
      if (issue) return reject(issue);
    }
  }
  if (policy.kind === 'independent' && changed.some(key => !generalFields.has(key))) {
    return reject('Transaction identity and financial links cannot be changed here.');
  }
  if (groupTags(next) !== groupTags(tx)) return reject(groupMessage);
  if (policy.kind === 'independent') {
    const issue = getOrdinaryTransactionIssue(ledger, next, tx);
    if (issue) return reject(issue);
  }
  const changesBalances = policy.kind === 'independent' || (policy.kind === 'cardPayment' && !only('note', 'tags', 'time', 'date'));
  return { kind: changesBalances ? 'update' : 'metadata', transaction: changed.length ? next : tx };
}
