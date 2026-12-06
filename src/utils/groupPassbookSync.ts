import type { GroupSettlementPosting } from './groupAccountingProjection';
import { resolveGroupDebtContact } from './groupDebtContact';
import type {
  Account,
  Debt,
  ExpenseGroup,
  GroupExpense,
  GroupExpenseSplit,
  GroupSettlementLocalLink,
  GroupSplitType,
  InvestmentHolding,
  Transaction,
} from '../types';
import { formatPaiseINR } from '../types/groupExpense';
import { recalculateBalances } from './csvEngine';
import { getDebtContactSummary, SYSTEM_DEBT_ACCOUNT_ID } from './formatters';
import type { AdjustmentReviewNotice } from '../services/offlineNotificationEngine';
import { calculateSimplifiedSettlements, parseGroupRupeesToPaise } from './groupBalanceEngine';
import { normalizeIndianMobile } from './phoneUtils';

export const DEFAULT_SYSTEM_DEBT_ACCOUNT: Account = {
  id: SYSTEM_DEBT_ACCOUNT_ID,
  name: 'Debt Loan',
  type: 'debt',
  initialBalance: 0,
  balance: 0,
  icon: 'Coins',
  color: '#8b5cf6',
  includeInNetLiquid: false,
  notes: 'Dedicated system account for tracking loans lent, borrowed liabilities and repayments',
  isSystemDebtAccount: true,
  createdAt: '2026-09-01T00:00:00.000Z',
  order: 99,
};

export interface GroupLedgerMemberInput {
  memberId: string;
  displayName: string;
  phone?: string;
  email?: string;
  uid?: string | null;
}

export interface GroupLedgerPayerInput extends GroupLedgerMemberInput {
  amount: number;
  amountPaise?: number;
}

export interface GroupLedgerSplitInput extends GroupLedgerMemberInput {
  amount: number;
  amountPaise?: number;
  percentage?: number;
  shares?: number;
  adjustmentPaise?: number;
}

export interface SyncGroupExpenseParams {
  expenseId: string;
  groupId: string;
  groupName: string;
  title: string;
  totalAmount: number;
  date: string;
  time?: string;
  note?: string;
  splitType?: GroupSplitType;
  categoryId?: string;
  categoryName?: string;
  accountId?: string;
  includeMyShareInPersonal?: boolean;
  payers: GroupLedgerPayerInput[];
  splits: GroupLedgerSplitInput[];
  selfMemberIds?: string[];
  existingCreatedAt?: string;
  projection?: GroupPostingHead;
  verifiedPayment?: { accountId: string; paid: number; share: number; date: string; title: string;
    time?: string; categoryId?: string; createdAt: string };
}

function groupDebtContactId(accountUid: string, groupId: string, memberId: string): string {
  return `debt_group_${JSON.stringify([accountUid, groupId, memberId])}`;
}

export interface GroupPostingHead {
  key: string;
  version: string;
  memberId: string;
  accountUid: string;
  inactive?: boolean;
  previousKey?: string;
  removePayment?: boolean;
  finalizeDeletion?: boolean;
}

function matchesPostingKey(head: GroupPostingHead, key: string | undefined): boolean {
  return key !== undefined && (key === head.key || key === head.previousKey);
}

export function executeSerializedPassbookMutation<T>(mutation: () => T): T {
  return mutation();
}

export interface LedgerStateInput {
  accounts: Account[];
  transactions: Transaction[];
  debts: Debt[];
  groupExpenses: GroupExpense[];
  holdings?: InvestmentHolding[];
  groupSettlementLinks?: Record<string, GroupSettlementLocalLink>;
}

export interface SyncGroupExpenseResult {
  nextTransactions: Transaction[];
  nextAccounts: Account[];
  nextDebts: Debt[];
  nextGroupExpenses: GroupExpense[];
  linkedPersonalTxId?: string;
  linkedDebtTxIds: string[];
  memberToDebtId: Record<string, string>;
}

const GENERIC_MEMBER_NAMES = new Set(['member', 'contact', 'admin', 'you', 'me', 'unknown']);

function roundRupees(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function allocationPaise(row: GroupLedgerPayerInput | GroupLedgerSplitInput): number {
  return row.amountPaise ?? parseGroupRupeesToPaise(roundRupees(row.amount));
}

function normalizePhoneDigits(phone?: string): string {
  if (!phone) return '';
  const digits = phone.replace(/[^0-9]/g, '');
  if (digits.length < 7) return '';
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export function isSelfMemberId(memberId: string, selfMemberIds: ReadonlySet<string>): boolean {
  if (!memberId) return false;
  if (memberId === 'user_me') return true;
  if (selfMemberIds.has(memberId)) return true;
  if (memberId.startsWith('m_') && selfMemberIds.has(memberId.slice(2))) return true;
  return false;
}

export function parseGroupIdFromPostingKey(postingKey?: string): string | undefined {
  if (!postingKey || typeof postingKey !== 'string') return undefined;
  const trimmed = postingKey.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed) && parsed.length >= 2 && typeof parsed[1] === 'string' && parsed[1]) {
        return parsed[1];
      }
    } catch {
      // Fall through to delimiter parsing
    }
  }
  const parts = trimmed.split(':');
  if (parts.length >= 4 && parts[1]) {
    return parts[1];
  }
  return undefined;
}

export function parseGroupDebtContactGroupId(debtId?: string): string | undefined {
  if (!debtId || !debtId.startsWith('debt_group_')) return undefined;
  const suffix = debtId.slice('debt_group_'.length);
  if (suffix.startsWith('[')) {
    try {
      const parsed = JSON.parse(suffix) as unknown;
      if (Array.isArray(parsed) && parsed.length >= 2 && typeof parsed[1] === 'string' && parsed[1]) {
        return parsed[1];
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Determines whether a transaction is linked to a split/group expense or group settle-up.
 * Transactions linked to a group split or settlement cannot be edited financially or deleted from Passbook alone
 * unless explicitly unlinked after the group is deleted locally.
 */
export function isTransactionLinkedToGroupExpense(
  tx: Transaction | null | undefined,
  groupExpenses?: ReadonlyArray<GroupExpense>
): boolean {
  if (!tx) return false;
  if (
    tx.unlinkedFromGroupId &&
    !tx.groupId &&
    !tx.groupExpenseId &&
    !tx.groupSettlementId &&
    !tx.groupPostingKey &&
    !tx.isHistoricalGroupPayment
  ) {
    return false;
  }
  if (tx.groupExpenseId) return true;
  if (tx.groupSettlementId) return true;
  if (tx.groupPostingKey) return true;
  if (tx.isHistoricalGroupPayment) return true;
  if (tx.groupId) return true;
  if (groupExpenses && groupExpenses.length > 0) {
    for (let i = 0; i < groupExpenses.length; i++) {
      const ge = groupExpenses[i];
      if (ge.linkedPersonalTxId === tx.id) return true;
      if (ge.linkedDebtTxIds && ge.linkedDebtTxIds.includes(tx.id)) return true;
    }
  }
  const tags = (tx.tags || []).map((t) => t.toLowerCase());
  if (tags.includes('groupexpense') || tags.includes('groupsettlement')) return true;
  return false;
}

export function extractTransactionGroupId(
  tx: Transaction | null | undefined,
  groupExpenses?: ReadonlyArray<GroupExpense>
): string | undefined {
  if (!tx) return undefined;
  if (tx.groupId) return tx.groupId;
  const fromKey = parseGroupIdFromPostingKey(tx.groupPostingKey);
  if (fromKey) return fromKey;
  if (tx.groupExpenseId && groupExpenses) {
    const match = groupExpenses.find((ge) => ge.id === tx.groupExpenseId);
    if (match?.groupId) return match.groupId;
  }
  if (groupExpenses) {
    for (const ge of groupExpenses) {
      if (ge.linkedPersonalTxId === tx.id || ge.linkedDebtTxIds?.includes(tx.id)) {
        return ge.groupId;
      }
    }
  }
  return undefined;
}

export function findDebtContactForMember(
  member: GroupLedgerMemberInput,
  debts: ReadonlyArray<Debt>
): Debt | undefined {
  const byId = debts.find(
    (d) =>
      d.id === member.memberId ||
      (member.uid && member.uid !== 'user_me'
        ? d.linkedUid === member.uid || d.id === member.uid
        : false)
  );
  if (byId) return byId;

  // Never match or merge contacts solely by display name or mobile number.
  return undefined;
}

export function syncDebtsWithTransactions(
  debts: Debt[],
  nextTransactions: Transaction[],
  prevTransactions: Transaction[],
  touchedDebtIds?: ReadonlySet<string>
): Debt[] {
  const prevCountByDebt = new Map<string, number>();
  for (const tx of prevTransactions) {
    if (tx.debtId) {
      prevCountByDebt.set(tx.debtId, (prevCountByDebt.get(tx.debtId) || 0) + 1);
    }
  }

  return debts.map((d) => {
    if (touchedDebtIds && !touchedDebtIds.has(d.id)) return d;

    const summary = getDebtContactSummary(d, nextTransactions);
    const hadTxsBefore = (prevCountByDebt.get(d.id) || 0) > 0;
    const isNowEmpty = summary.transactionCount === 0;

    if (isNowEmpty && hadTxsBefore && d.openingBalancePaise === undefined) {
      return {
        ...d,
        principalAmount: 0,
        currentBalance: 0,
        type: 'lent',
        status: 'settled',
      };
    }

    const absNet = roundRupees(Math.abs(summary.netBalance));
    return {
      ...d,
      currentBalance: absNet,
      type: summary.netBalance >= 0 ? 'lent' : 'borrowed',
      status: absNet <= 0.001 ? 'settled' : 'active',
      principalAmount: Math.max(d.principalAmount || 0, absNet),
    };
  });
}

function makeTxId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
}

function ensureDebtAccount(accounts: Account[]): { debtAccount: Account; nextAccounts: Account[] } {
  const existing = accounts.find(
    (a) => a.isSystemDebtAccount || a.id === SYSTEM_DEBT_ACCOUNT_ID || a.type === 'debt'
  );
  if (existing) {
    return { debtAccount: existing, nextAccounts: accounts };
  }
  return {
    debtAccount: DEFAULT_SYSTEM_DEBT_ACCOUNT,
    nextAccounts: [...accounts, DEFAULT_SYSTEM_DEBT_ACCOUNT],
  };
}

function pickPayerAccount(accounts: Account[], preferredAccountId?: string): Account | undefined {
  return preferredAccountId ? accounts.find(account => account.id === preferredAccountId) : undefined;
}

function collectExpenseLinkedTxIds(
  expenseId: string,
  groupExpenses: ReadonlyArray<GroupExpense>,
  transactions: ReadonlyArray<Transaction>
): Set<string> {
  const linkedIds = new Set<string>();
  const target = groupExpenses.find((ge) => ge.id === expenseId);
  if (target?.linkedPersonalTxId) linkedIds.add(target.linkedPersonalTxId);
  if (target?.linkedDebtTxIds) {
    target.linkedDebtTxIds.forEach((id) => linkedIds.add(id));
  }
  for (const tx of transactions) {
    if (tx.groupExpenseId === expenseId) {
      linkedIds.add(tx.id);
    }
  }
  for (const tx of transactions) {
    if (tx.parentTransactionId && linkedIds.has(tx.parentTransactionId)) {
      linkedIds.add(tx.id);
    }
  }
  return linkedIds;
}

/**
 * Synchronizes a split group expense into Passbook (Expense + Transfer transactions)
 * and Individual Debts (contact balances & auto-linked member contacts) atomically.
 * Idempotent for create and edit flows: cleans prior linked transactions for `expenseId`
 * before writing the current set.
 */
export function syncGroupExpenseToLedgerState(
  params: SyncGroupExpenseParams,
  state: LedgerStateInput
): SyncGroupExpenseResult {
  const selfIds = new Set<string>(['user_me', ...(params.selfMemberIds || []).filter(Boolean)]);
  const { debtAccount, nextAccounts: baseAccounts } = ensureDebtAccount(state.accounts);

  // 1. Remove any existing transactions linked to this group expense
  const previousLinkedIds = collectExpenseLinkedTxIds(
    params.expenseId,
    state.groupExpenses,
    state.transactions
  );
  const head = params.projection;
  const payment = params.verifiedPayment;
  const actualAccount = payment && pickPayerAccount(baseAccounts, payment.accountId);
  const canRebuildPayment = Boolean(head && !head.inactive && actualAccount && actualAccount.id !== debtAccount.id);
  const replaceable = (tx: Transaction) => !tx.unlinkedFromGroupId && !tx.linkedExistingSettlement &&
    previousLinkedIds.has(tx.id) && (!head || (matchesPostingKey(head, tx.groupPostingKey) &&
      (!tx.isHistoricalGroupPayment || canRebuildPayment || head.removePayment)));
  const removedOldTxs = state.transactions.filter(replaceable);
  const cleanedTransactions = state.transactions.filter(tx => !replaceable(tx)).map(tx =>
    head?.finalizeDeletion && tx.linkedExistingSettlement && matchesPostingKey(head, tx.groupPostingKey)
      ? detachSingleTransactionRecord(tx, params.groupId, params.existingCreatedAt || tx.createdAt) : tx);
  const historicalPayments = head ? cleanedTransactions.filter(tx =>
    matchesPostingKey(head, tx.groupPostingKey) && tx.isHistoricalGroupPayment) : [];
  const hasUnlinkedOriginal = head
    ? cleanedTransactions.some(tx => matchesPostingKey(head, tx.originalGroupPostingKey) ||
        (tx.linkedExistingSettlement && matchesPostingKey(head, tx.groupPostingKey)))
    : false;
  if (head && !head.removePayment && payment && actualAccount && actualAccount.id !== debtAccount.id &&
      !historicalPayments.length && !hasUnlinkedOriginal) {
    const roleId = (role: string) => removedOldTxs.find(tx =>
      matchesPostingKey(head, tx.groupPostingKey) && tx.isHistoricalGroupPayment && tx.id.endsWith(role))?.id
      ?? `tx_ge_${head.key}${role}`;
    const currentPaid = params.payers.find(row => row.memberId === head.memberId);
    const currentShare = params.splits.find(row => row.memberId === head.memberId);
    const differs = head.inactive || (currentPaid ? allocationPaise(currentPaid) : 0) !== payment.paid ||
      (params.includeMyShareInPersonal !== false &&
        Math.min(currentShare ? allocationPaise(currentShare) : 0, payment.paid) !== payment.share);
    const original: Pick<Transaction, 'date' | 'time' | 'fromAccountId' | 'fromAccountName' | 'note' |
      'tags' | 'groupId' | 'groupExpenseId' | 'groupPostingKey' | 'createdAt' | 'isHistoricalGroupPayment'> = {
      date: payment.date, time: payment.time, fromAccountId: actualAccount.id, fromAccountName: actualAccount.name,
      note: `Group Expense — ${params.groupName} — ${payment.title}`,
      tags: ['GroupExpense', 'VerifiedPayment', params.groupName, ...(differs ? ['SharedExpenseDiffers'] : [])],
      groupId: params.groupId, groupExpenseId: params.expenseId, groupPostingKey: head.key,
      createdAt: payment.createdAt, isHistoricalGroupPayment: true,
    };
    if (payment.share > 0) historicalPayments.push({
      ...original, id: roleId(':actual-share'), type: 'expense', amount: payment.share / 100,
      categoryId: payment.categoryId || 'cat_dining', categoryName: params.categoryName,
    });
    if (payment.paid > payment.share) historicalPayments.push({
      ...original, id: roleId(':actual-payment'), type: 'transfer', amount: (payment.paid - payment.share) / 100,
      toAccountId: debtAccount.id, toAccountName: debtAccount.name,
    });
    cleanedTransactions.push(...historicalPayments);
  }

  if (params.projection && (params.projection.inactive ||
      ![...params.payers, ...params.splits].some(row => row.memberId === params.projection!.memberId && row.amount > 0))) {
    const touched = new Set(removedOldTxs.flatMap(tx => tx.debtId ? [tx.debtId] : []));
    return {
      nextTransactions: cleanedTransactions,
      nextAccounts: recalculateBalances(historicalPayments.length ? baseAccounts : state.accounts, cleanedTransactions, state.holdings),
      nextDebts: syncDebtsWithTransactions(state.debts, cleanedTransactions, state.transactions, touched),
      nextGroupExpenses: state.groupExpenses.filter(expense => expense.id !== params.expenseId),
      linkedDebtTxIds: [], memberToDebtId: {},
    };
  }

  // Resolve actor identifiers cleanly without creating synthetic Debt contacts.
  const memberToDebtId: Record<string, string> = Object.create(null);
  const memberNames = new Map<string, string>();
  const isSelfActor = (m: GroupLedgerMemberInput): boolean =>
    Boolean(
      (params.projection && m.memberId === params.projection.memberId) ||
      isSelfMemberId(m.memberId, selfIds) ||
      (m.uid && isSelfMemberId(m.uid, selfIds))
    );

  const resolveMember = (m: GroupLedgerMemberInput): { debtId: string; personName: string } => {
    if (memberToDebtId[m.memberId]) {
      const id = memberToDebtId[m.memberId];
      return {
        debtId: id,
        personName: memberNames.get(id) || m.displayName || 'Member',
      };
    }
    const self = isSelfActor(m);
    const resolvedId = self ? 'user_me' : m.memberId;
    const personName = self ? (m.displayName || 'You') : (m.displayName || 'Member');
    memberToDebtId[m.memberId] = resolvedId;
    if (m.uid) memberToDebtId[m.uid] = resolvedId;
    memberNames.set(resolvedId, personName);
    return { debtId: resolvedId, personName };
  };

  // Aggregate paid & split amounts in paise per canonical member/self ID
  const paidByActorPaise = new Map<string, number>();
  const splitByActorPaise = new Map<string, number>();
  const resolvedSplitsForMeta: GroupExpenseSplit[] = [];
  let primaryPayerMemberId = 'user_me';
  let primaryPayerName = 'You';

  for (let i = 0; i < params.payers.length; i++) {
    const p = params.payers[i];
    const resolved = resolveMember(p);
    const paise = allocationPaise(p);
    if (i === 0) {
      primaryPayerMemberId = resolved.debtId;
      primaryPayerName = resolved.personName;
    }
    if (paise > 0) {
      paidByActorPaise.set(resolved.debtId, (paidByActorPaise.get(resolved.debtId) || 0) + paise);
    }
  }

  for (const s of params.splits) {
    const resolved = resolveMember(s);
    const paise = allocationPaise(s);
    if (paise > 0) {
      splitByActorPaise.set(resolved.debtId, (splitByActorPaise.get(resolved.debtId) || 0) + paise);
    }
    resolvedSplitsForMeta.push({
      memberId: resolved.debtId,
      amount: roundRupees(s.amount),
      percentage: s.percentage,
      shares: s.shares,
      ...(s.adjustmentPaise !== undefined ? { adjustment: roundRupees(s.adjustmentPaise / 100) } : {}),
    });
  }

  const userPaidPaise = paidByActorPaise.get('user_me') || 0;
  const userSharePaise = splitByActorPaise.get('user_me') || 0;
  const userNetPaise = userPaidPaise - userSharePaise;
  const includePersonal = params.includeMyShareInPersonal !== false;

  const payerAccount = historicalPayments.length ? undefined : pickPayerAccount(baseAccounts, params.accountId);
  const effectiveBankAccount = payerAccount || debtAccount;
  const categoryId = params.categoryId || 'cat_dining';
  const categoryName = params.categoryName || 'Dining & Food';
  const nowIso = params.existingCreatedAt || new Date().toISOString();
  const postingId = (role: string, counterparty = '') => params.projection
    ? `tx_ge_${JSON.stringify([params.projection.key, role, counterparty])}`
    : makeTxId(`tx_ge_${role}`);
  const createdAtFor = (id: string) => removedOldTxs.find(tx => tx.id === id)?.createdAt ?? nowIso;

  const newTransactions: Transaction[] = [];
  const linkedDebtTxIds: string[] = [];
  let linkedPersonalTxId = historicalPayments.find(tx => tx.type === 'expense')?.id;
  const recordedOwnSharePaise = hasUnlinkedOriginal
    ? userSharePaise
    : historicalPayments.filter(tx => tx.type === 'expense')
        .reduce((sum, tx) => sum + parseGroupRupeesToPaise(tx.amount), 0);
  const remainingSharePaise = Math.max(0, userSharePaise - recordedOwnSharePaise);

  // 3. Personal share Expense transaction in Passbook (zero synthetic Debt transfers)
  if (remainingSharePaise > 0 && includePersonal) {
    const userShareRupees = remainingSharePaise / 100;
    if (userNetPaise >= 0) {
      const pTxId = postingId('personal');
      linkedPersonalTxId = pTxId;
      newTransactions.push({
        id: pTxId,
        date: params.date,
        time: params.time,
        amount: userShareRupees,
        type: 'expense',
        categoryId,
        categoryName,
        fromAccountId: effectiveBankAccount.id,
        fromAccountName: effectiveBankAccount.name,
        note: `[${params.groupName}] ${params.title} (My Share)`,
        tags: ['GroupExpense', params.groupName, 'PersonalShare'],
        groupExpenseId: params.expenseId,
        groupId: params.groupId,
        createdAt: createdAtFor(pTxId),
      });
    } else if (userPaidPaise === 0 || historicalPayments.length) {
      // Someone else paid full share -> personal expense recorded against Debt Loan system account (₹0 bank deduction, no synthetic Debt contact)
      const pTxId = postingId('personal');
      linkedPersonalTxId = pTxId;
      newTransactions.push({
        id: pTxId,
        date: params.date,
        time: params.time,
        amount: userShareRupees,
        type: 'expense',
        categoryId,
        categoryName,
        fromAccountId: debtAccount.id,
        fromAccountName: debtAccount.name,
        note: `[${params.groupName}] ${params.title} (My share paid by ${primaryPayerName})`,
        tags: ['GroupExpense', params.groupName, 'PersonalShare', 'UnsettledLiability'],
        groupExpenseId: params.expenseId,
        groupId: params.groupId,
        createdAt: createdAtFor(pTxId),
      });
    } else {
      const bankShareRupees = roundRupees(userPaidPaise / 100);
      const borrowedShareRupees = roundRupees((userSharePaise - userPaidPaise) / 100);
      if (bankShareRupees > 0) {
        const pTxId = postingId('personal');
        linkedPersonalTxId = pTxId;
        newTransactions.push({
          id: pTxId,
          date: params.date,
          time: params.time,
          amount: bankShareRupees,
          type: 'expense',
          categoryId,
          categoryName,
          fromAccountId: effectiveBankAccount.id,
          fromAccountName: effectiveBankAccount.name,
          note: `[${params.groupName}] ${params.title} (My Share Paid)`,
          tags: ['GroupExpense', params.groupName, 'PersonalShare'],
          groupExpenseId: params.expenseId,
          groupId: params.groupId,
          createdAt: createdAtFor(pTxId),
        });
      }
      if (borrowedShareRupees > 0) {
        const liabilityTxId = postingId('liability');
        if (!linkedPersonalTxId) linkedPersonalTxId = liabilityTxId;
        else linkedDebtTxIds.push(liabilityTxId);
        newTransactions.push({
          id: liabilityTxId,
          date: params.date,
          time: params.time,
          amount: borrowedShareRupees,
          type: 'expense',
          categoryId,
          categoryName,
          fromAccountId: debtAccount.id,
          fromAccountName: debtAccount.name,
          note: `[${params.groupName}] ${params.title} (My share owed)`,
          tags: ['GroupExpense', params.groupName, 'PersonalShare', 'UnsettledLiability'],
          groupExpenseId: params.expenseId,
          groupId: params.groupId,
          createdAt: createdAtFor(liabilityTxId),
        });
      }
    }
  }

  // Direct non-projection calls with a real payer account: ensure overpaid amount (paid - personal share)
  // reflects actual bank/cash cashflow without emitting any synthetic Debt contact or debtId transfer.
  if (!params.projection && payerAccount && payerAccount.id !== debtAccount.id && userPaidPaise > 0) {
    const shareRecordedFromBankPaise = includePersonal ? Math.min(userPaidPaise, userSharePaise) : 0;
    const paidForOthersPaise = userPaidPaise - shareRecordedFromBankPaise;
    if (paidForOthersPaise > 0) {
      const flowTxId = postingId('payment');
      linkedDebtTxIds.push(flowTxId);
      newTransactions.push({
        id: flowTxId,
        date: params.date,
        time: params.time,
        amount: paidForOthersPaise / 100,
        type: 'transfer',
        fromAccountId: payerAccount.id,
        fromAccountName: payerAccount.name,
        toAccountId: debtAccount.id,
        toAccountName: debtAccount.name,
        note: `[${params.groupName}] ${params.title} (Paid for group)`,
        tags: ['GroupExpense', 'VerifiedPayment', params.groupName],
        groupExpenseId: params.expenseId,
        groupId: params.groupId,
        isHistoricalGroupPayment: true,
        createdAt: createdAtFor(flowTxId),
      });
    }
  }

  const nextTransactions = [...newTransactions.flatMap(tx => {
    if (!params.projection) return [tx];
    const posting = { ...tx, groupPostingKey: params.projection.key };
    if (tx.fromAccountId === debtAccount.id) return [posting];
    const payment: Transaction = {
      ...posting, id: `${tx.id}:payment`, debtId: undefined, isHistoricalGroupPayment: true,
    };
    if (linkedPersonalTxId === tx.id) linkedPersonalTxId = payment.id;
    return [payment];
  }), ...cleanedTransactions];
  const nextAccounts = recalculateBalances(baseAccounts, nextTransactions, state.holdings);

  // Only recalculate pre-existing Individual Debts if legacy synthetic debt transfers were removed above.
  const touchedDebtIds = new Set<string>();
  removedOldTxs.forEach((tx) => {
    if (tx.debtId) touchedDebtIds.add(tx.debtId);
  });

  const nextDebts = touchedDebtIds.size > 0
    ? syncDebtsWithTransactions(
        state.debts,
        nextTransactions,
        state.transactions,
        touchedDebtIds,
      )
    : state.debts;

  const existingMeta = state.groupExpenses.find((ge) => ge.id === params.expenseId);
  const metadataEntry: GroupExpense = {
    id: params.expenseId,
    groupId: params.groupId,
    title: params.title,
    totalAmount: roundRupees(params.totalAmount),
    paidBy: primaryPayerMemberId,
    paidByName: primaryPayerName,
    payers: params.payers.map((p) => ({
      uid: memberToDebtId[p.memberId] || p.memberId,
      displayName: p.displayName,
      amountPaise: allocationPaise(p),
    })),
    date: params.date,
    time: params.time,
    splitType: params.splitType || existingMeta?.splitType || 'EQUAL',
    splits: resolvedSplitsForMeta,
    note: params.note,
    categoryId,
    accountId: actualAccount?.id ?? payerAccount?.id ?? params.accountId,
    includeMyShareInPersonal: includePersonal,
    linkedPersonalTxId,
    linkedDebtTxIds,
    createdAt: existingMeta?.createdAt || params.existingCreatedAt || nowIso,
    syncStatus: 'pending',
  };

  const nextGroupExpenses = existingMeta
    ? state.groupExpenses.map((ge) => (ge.id === params.expenseId ? metadataEntry : ge))
    : [metadataEntry, ...state.groupExpenses];

  return {
    nextTransactions,
    nextAccounts,
    nextDebts,
    nextGroupExpenses,
    linkedPersonalTxId,
    linkedDebtTxIds,
    memberToDebtId,
  };
}

/**
 * Deletes a group expense and ALL its linked Passbook Expense & Transfer transactions,
 * recalculating account balances and Debt contact balances cleanly.
 */
export function removeGroupExpenseFromLedgerState(
  expenseId: string,
  state: LedgerStateInput
): {
  targetExpense?: GroupExpense;
  linkedTransactions: Transaction[];
  nextTransactions: Transaction[];
  nextAccounts: Account[];
  nextDebts: Debt[];
  nextGroupExpenses: GroupExpense[];
} {
  const targetExpense = state.groupExpenses.find((e) => e.id === expenseId);
  const linkedIds = collectExpenseLinkedTxIds(expenseId, state.groupExpenses, state.transactions);

  const linkedTransactions = state.transactions.filter((tx) => linkedIds.has(tx.id));
  const nextTransactions = state.transactions.filter((tx) => !linkedIds.has(tx.id));
  const nextAccounts = recalculateBalances(state.accounts, nextTransactions, state.holdings);

  const touchedDebtIds = new Set<string>();
  linkedTransactions.forEach((tx) => {
    if (tx.debtId) touchedDebtIds.add(tx.debtId);
  });

  const nextDebts = syncDebtsWithTransactions(
    state.debts,
    nextTransactions,
    state.transactions,
    touchedDebtIds.size > 0 ? touchedDebtIds : undefined
  );

  const nextGroupExpenses = state.groupExpenses.filter((e) => e.id !== expenseId);

  return {
    targetExpense,
    linkedTransactions,
    nextTransactions,
    nextAccounts,
    nextDebts,
    nextGroupExpenses,
  };
}

export function syncGroupSettlementToLedgerState(
  params: GroupSettlementPosting,
  state: LedgerStateInput,
  onAdjustmentReview?: (notice: AdjustmentReviewNotice) => void,
) {
  const head = params.projection;
  const isPaid = params.fromMember.memberId === head.memberId;
  const isReceived = params.toMember.memberId === head.memberId;
  if (head.removePayment) {
    const removed = removeGroupSettlementFromLedgerState(params.settlementId, state, undefined, {
      head, preserveExistingLink: !head.finalizeDeletion,
    });
    const groupSettlementLinks = { ...state.groupSettlementLinks };
    if (head.finalizeDeletion) {
      delete groupSettlementLinks[head.key];
      if (head.previousKey) delete groupSettlementLinks[head.previousKey];
    }
    return {
      transactions: removed.nextTransactions, accounts: removed.nextAccounts,
      debts: removed.nextDebts, groupSettlementLinks,
    };
  }
  const isSameSettlementPayment = (tx: Transaction): boolean =>
    Boolean(
      tx.isHistoricalGroupPayment &&
      (matchesPostingKey(head, tx.groupPostingKey) ||
        (tx.groupId === params.groupId && tx.groupSettlementId === params.settlementId)),
    );
  const replaced = state.transactions.filter(tx => matchesPostingKey(head, tx.groupPostingKey) && !tx.isHistoricalGroupPayment);
  const discrepancyTag = 'SharedSettlementDiffers';
  const kept = state.transactions.filter(tx => !matchesPostingKey(head, tx.groupPostingKey) || tx.isHistoricalGroupPayment);
  const touched = new Set(replaced.flatMap(tx => tx.debtId ? [tx.debtId] : []));
  const { debtAccount, nextAccounts } = ensureDebtAccount(state.accounts);
  const localLink = state.groupSettlementLinks?.[head.key] ??
    (head.previousKey ? state.groupSettlementLinks?.[head.previousKey] : undefined);
  const isReviewFlagged = localLink?.mode === 'non_cash_review' || localLink?.mode === 'unlinked';
  const hasUnlinkedOriginal =
    kept.some(tx => matchesPostingKey(head, tx.originalGroupPostingKey)) ||
    replaced.some(tx => matchesPostingKey(head, tx.originalGroupPostingKey));
  const attributed =
    hasUnlinkedOriginal ||
    kept.some(isSameSettlementPayment) ||
    Boolean(localLink?.mode === 'existing_tx' && localLink.transactionId && kept.some(tx => tx.id === localLink.transactionId));
  const localLinkPayment = !head.inactive && localLink?.mode === 'account' && localLink.accountId
    ? {
        accountId: localLink.accountId,
        amount: localLink.amount ?? params.amount,
        date: localLink.date || params.date,
        note: localLink.note ?? params.note,
        createdAt: localLink.linkedAt || params.createdAt,
      }
    : undefined;
  const payment = localLinkPayment || params.verifiedPayment || (!head.inactive && params.accountId ? {
    accountId: params.accountId, amount: params.amount, date: params.date, note: params.note, createdAt: params.createdAt,
  } : undefined);
  let debts = state.debts;
  const adjustment = params.debtLedgerAdjustment;
  const isNonCashClassification = params.classification === 'non_cash_adjustment';
  const shouldAutoAdjustReceiver = !adjustment && isNonCashClassification && !head.inactive && !attributed && !isReviewFlagged && (isPaid || isReceived);

  if ((adjustment || shouldAutoAdjustReceiver) && !head.inactive && !attributed && (isPaid || isReceived)) {
    const counterparty = isPaid ? params.toMember : params.fromMember;
    const existingAdjustment = replaced.find(tx => tx.groupSettlementAdjustmentPaise !== undefined);
    const target = resolveGroupDebtContact(params.groupId, { ...counterparty, uid: adjustment?.counterpartyUid ?? counterparty.uid }, debts);

    let effectiveDebtId: string | undefined;
    let adjustmentPaiseToApply: number | undefined;

    if (existingAdjustment) {
      effectiveDebtId = existingAdjustment.debtId;
      const requestedPaise = Math.round(params.amount * 100);
      const oldAdjustmentPaise = Math.abs(existingAdjustment.groupSettlementAdjustmentPaise ?? requestedPaise);

      if (requestedPaise <= oldAdjustmentPaise) {
        adjustmentPaiseToApply = requestedPaise;
      } else {
        const debtContact = debts.find(d => d.id === existingAdjustment.debtId);
        if (debtContact) {
          const summary = getDebtContactSummary(debtContact, kept);
          const availableOpposingPaise = isPaid
            ? Math.max(0, Math.round(summary.netBalance * 100))
            : Math.max(0, Math.round(-summary.netBalance * 100));

          if (availableOpposingPaise >= requestedPaise) {
            adjustmentPaiseToApply = requestedPaise;
          } else {
            adjustmentPaiseToApply = oldAdjustmentPaise;
            onAdjustmentReview?.({
              accountUid: head.accountUid,
              groupId: params.groupId,
              settlementId: params.settlementId,
              counterpartyName: counterparty.displayName,
              amountPaise: requestedPaise,
              status: 'review_required',
              reason: 'insufficient_opposing_debt',
            });
          }
        } else {
          adjustmentPaiseToApply = oldAdjustmentPaise;
        }
      }
    } else if (adjustment) {
      const selected = debts.find(debt => debt.id === adjustment.debtId &&
        (debt.id === target.contact?.id || (target.uid && debt.linkedUid === target.uid)));
      effectiveDebtId = selected?.id ?? target.id;
      adjustmentPaiseToApply = adjustment.amountPaise;
    } else if (shouldAutoAdjustReceiver) {
      if (target.ambiguous || !target.contact) {
        onAdjustmentReview?.({
          accountUid: head.accountUid,
          groupId: params.groupId,
          settlementId: params.settlementId,
          counterpartyName: counterparty.displayName,
          amountPaise: Math.round(params.amount * 100),
          status: 'review_required',
          reason: target.ambiguous ? 'ambiguous_contact' : 'missing_contact',
        });
      } else {
        const debtContact = target.contact;
        const individualSummary = getDebtContactSummary(debtContact, state.transactions);
        const opposingNetBalance = individualSummary.netBalance;
        const availableOpposingPaise = isPaid
          ? Math.max(0, Math.round(opposingNetBalance * 100))
          : Math.max(0, Math.round(-opposingNetBalance * 100));

        const requestedPaise = Math.round(params.amount * 100);

        if (availableOpposingPaise >= requestedPaise && requestedPaise > 0) {
          effectiveDebtId = debtContact.id;
          adjustmentPaiseToApply = requestedPaise;
        } else {
          onAdjustmentReview?.({
            accountUid: head.accountUid,
            groupId: params.groupId,
            settlementId: params.settlementId,
            counterpartyName: counterparty.displayName,
            amountPaise: requestedPaise,
            status: 'review_required',
            reason: 'insufficient_opposing_debt',
          });
        }
      }
    }

    if (effectiveDebtId && adjustmentPaiseToApply !== undefined) {
      const debtId = effectiveDebtId;
      const existing = debts.find(debt => debt.id === debtId);
      const debt: Debt = existing ?? {
        id: debtId, personName: counterparty.displayName, linkedUid: adjustment?.counterpartyUid ?? counterparty.uid ?? undefined,
        contactSource: 'group_slot', type: 'lent', status: 'settled', principalAmount: 0, currentBalance: 0,
        createdAt: params.createdAt,
      };
      if (!existing || (existing.openingBalancePaise === undefined && !state.transactions.some(tx => tx.debtId === debtId))) {
        const openingBalancePaise = Math.round(getDebtContactSummary(debt, [], []).netBalance * 100);
        const withOpeningBalance = { ...debt, openingBalancePaise };
        debts = existing ? debts.map(item => item.id === debtId ? withOpeningBalance : item) : [...debts, withOpeningBalance];
      }
      touched.add(debtId);
      kept.unshift({
        id: `tx_group_settlement_${head.key}:debt_adjustment`, groupPostingKey: head.key,
        groupId: params.groupId, groupSettlementId: params.settlementId, debtId,
        groupSettlementAdjustmentPaise: isPaid ? -adjustmentPaiseToApply : adjustmentPaiseToApply,
        date: params.date, amount: adjustmentPaiseToApply / 100, type: 'transfer',
        fromAccountId: SYSTEM_DEBT_ACCOUNT_ID, fromAccountName: debtAccount.name,
        toAccountId: SYSTEM_DEBT_ACCOUNT_ID, toAccountName: debtAccount.name,
        note: `Group Settlement Adjustment · ${params.groupName}`,
        tags: ['GroupSettlement', 'DebtLedgerAdjustment'], createdAt: existingAdjustment?.createdAt ?? params.createdAt,
      });
    }
  }
  const account = !adjustment && !attributed && payment && (params.verifiedPayment ? payment.amount > 0 : !head.inactive && params.amount > 0)
    ? pickPayerAccount(nextAccounts, payment.accountId)
    : undefined;
  if (payment && account && account.id !== debtAccount.id && (isPaid || isReceived)) {
    const from = isPaid ? account : debtAccount;
    const to = isPaid ? debtAccount : account;
    const counterparty = isPaid ? params.toMember : params.fromMember;
    const actionLabel = isPaid ? `Paid to ${counterparty?.displayName || 'Counterparty'}` : `Received from ${counterparty?.displayName || 'Counterparty'}`;
    const settlementNote = payment.note && payment.note !== 'Recorded settlement payment' && !payment.note.startsWith('Recorded settlement')
      ? `${actionLabel} (${payment.note})` : actionLabel;
    kept.unshift({
      id: `tx_group_settlement_${head.key}:payment`, groupPostingKey: head.key, isHistoricalGroupPayment: true,
      date: payment.date, amount: payment.amount, type: 'transfer',
      fromAccountId: from.id, fromAccountName: from.name, toAccountId: to.id, toAccountName: to.name,
      note: `Group Settlement — ${params.groupName} — ${settlementNote}`,
      tags: ['GroupSettlement', 'VerifiedPayment'], groupId: params.groupId,
      groupSettlementId: params.settlementId, createdAt: payment.createdAt,
    });
  }
  for (let index = 0; index < kept.length; index++) {
    const tx = kept[index];
    if (!isSameSettlementPayment(tx)) continue;
    const differs = head.inactive || Math.abs(tx.amount - params.amount) >= 0.01;
    if (differs !== tx.tags.includes(discrepancyTag)) {
      kept[index] = { ...tx, tags: differs ? [...tx.tags, discrepancyTag] : tx.tags.filter(tag => tag !== discrepancyTag) };
    }
  }
  return {
    transactions: kept,
    debts: touched.size > 0
      ? syncDebtsWithTransactions(debts, kept, state.transactions, touched)
      : debts,
    accounts: account || replaced.some(tx => tx.groupSettlementAdjustmentPaise === undefined)
      ? recalculateBalances(account ? nextAccounts : state.accounts, kept, state.holdings)
      : state.accounts,
  };
}

function detachSettlementTransactionRecord(tx: Transaction): Transaction {
  const {
    groupId: _gid,
    groupSettlementId: _sid,
    groupPostingKey: _gpk,
    isHistoricalGroupPayment: _hist,
    linkedExistingSettlement: _linked,
    ...rest
  } = tx;
  return {
    ...rest,
    tags: (tx.tags || []).filter(tag => {
      const lower = tag.toLowerCase();
      return lower !== 'groupsettlement' && lower !== 'verifiedpayment' && lower !== 'sharedsettlementdiffers';
    }),
  };
}

export function attributeGroupSettlementToLocalAccountInLedgerState(
  params: {
    settlement: GroupSettlementPosting;
    accountId: string;
    date?: string;
    note?: string;
    nowIso?: string;
    debtLedgerAdjustment?: { counterpartyMemberId: string; debtId: string; amountPaise?: number };
  },
  state: LedgerStateInput,
): {
  transactions: Transaction[];
  accounts: Account[];
  debts: Debt[];
  nextGroupSettlementLinks: Record<string, GroupSettlementLocalLink>;
} {
  return executeSerializedPassbookMutation(() => {
    const { settlement, accountId } = params;
    const head = settlement.projection;
    const { debtAccount } = ensureDebtAccount(state.accounts);
    const chosenAccount = state.accounts.find(a => a.id === accountId);
    if (!chosenAccount) throw new Error('Selected account does not exist.');

    const isDebtLedger = accountId === SYSTEM_DEBT_ACCOUNT_ID;
    if (!isDebtLedger && (settlement.debtLedgerAdjustment || state.transactions.some(tx =>
      matchesPostingKey(head, tx.groupPostingKey) && tx.groupSettlementAdjustmentPaise !== undefined))) {
      throw new Error('This settlement already has a non-cash Debt Ledger adjustment.');
    }
    const nonCashAdj = params.debtLedgerAdjustment;
    const targetAmountPaise = nonCashAdj?.amountPaise ?? Math.round(settlement.amount * 100);

    if (isDebtLedger) {
      if (!nonCashAdj || !nonCashAdj.debtId || !nonCashAdj.counterpartyMemberId) {
        throw new Error('A valid Debt Ledger adjustment target and contact are required.');
      }
      const debtContact = state.debts.find(d => d.id === nonCashAdj.debtId);
      if (!debtContact) throw new Error('Selected Individual Debt contact does not exist.');
      const isPaid = settlement.fromMember.memberId === head.memberId;
      const summary = getDebtContactSummary(debtContact, state.transactions);
      const opposingNetBalance = summary.netBalance;
      const availableOpposingPaise = isPaid
        ? Math.max(0, Math.round(opposingNetBalance * 100))
        : Math.max(0, Math.round(-opposingNetBalance * 100));

      if (targetAmountPaise > availableOpposingPaise) {
        throw new Error(`Adjustment amount (${formatPaiseINR(targetAmountPaise)}) exceeds available opposing Individual Debt (${formatPaiseINR(availableOpposingPaise)}).`);
      }
    } else {
      if (chosenAccount.id === debtAccount.id || chosenAccount.isSystemDebtAccount || chosenAccount.isSystemLoanAccount) {
        throw new Error('Select a valid local bank, wallet, credit card, or cash account.');
      }
    }

    if (settlement.projection.inactive || settlement.amount <= 0) {
      throw new Error('Only active confirmed settlements with a positive amount can be linked.');
    }

    const cleanedState = unlinkGroupSettlementFromLedgerState(
      { postingKey: head.key, settlementId: settlement.settlementId },
      state,
    );

    const nowIso = params.nowIso || new Date().toISOString();
    const nextLinks: Record<string, GroupSettlementLocalLink> = {
      ...cleanedState.nextGroupSettlementLinks,
      [head.key]: {
        postingKey: head.key,
        groupId: settlement.groupId,
        settlementId: settlement.settlementId,
        mode: 'account',
        accountId: chosenAccount.id,
        amount: targetAmountPaise / 100,
        date: params.date || settlement.date,
        note: params.note ?? settlement.note,
        linkedAt: nowIso,
      },
    };

    const postingInput = isDebtLedger
      ? {
          ...settlement,
          amount: targetAmountPaise / 100,
          classification: 'non_cash_adjustment' as const,
          debtLedgerAdjustment: {
            debtId: nonCashAdj!.debtId,
            counterpartyMemberId: nonCashAdj!.counterpartyMemberId,
            amountPaise: targetAmountPaise,
          },
        }
      : {
          ...settlement,
          verifiedPayment: {
            accountId: chosenAccount.id,
            amount: settlement.amount,
            date: params.date || settlement.date,
            note: params.note ?? settlement.note,
            createdAt: nowIso,
          },
        };

    const synced = syncGroupSettlementToLedgerState(
      postingInput,
      {
        ...state,
        transactions: cleanedState.transactions,
        accounts: cleanedState.accounts,
        debts: cleanedState.debts,
        groupSettlementLinks: nextLinks,
      },
    );

    return {
      transactions: synced.transactions,
      accounts: synced.accounts,
      debts: synced.debts,
      nextGroupSettlementLinks: nextLinks,
    };
  });
}

export function linkGroupSettlementToExistingTransactionInLedgerState(
  params: {
    settlement: GroupSettlementPosting;
    transactionId: string;
    nowIso?: string;
  },
  state: LedgerStateInput,
): {
  transactions: Transaction[];
  accounts: Account[];
  debts: Debt[];
  nextGroupSettlementLinks: Record<string, GroupSettlementLocalLink>;
} {
  const { settlement, transactionId } = params;
  const head = settlement.projection;
  if (settlement.debtLedgerAdjustment || state.transactions.some(tx =>
    tx.groupPostingKey === head.key && tx.groupSettlementAdjustmentPaise !== undefined)) {
    throw new Error('This settlement is already recorded as a non-cash Debt Ledger adjustment.');
  }
  if (head.inactive || settlement.amount <= 0) {
    throw new Error('Only active confirmed settlements can be linked to a personal transaction.');
  }
  const target = state.transactions.find(tx => tx.id === transactionId);
  if (!target) {
    throw new Error('Selected personal transaction was not found.');
  }
  if (target.debtId) {
    throw new Error('Individual Debt entries cannot be linked to group settlements.');
  }
  if (
    isTransactionLinkedToGroupExpense(target, state.groupExpenses) &&
    target.groupSettlementId !== settlement.settlementId &&
    target.groupPostingKey !== head.key
  ) {
    throw new Error('This personal transaction is already linked to another group record.');
  }
  const { debtAccount } = ensureDebtAccount(state.accounts);
  if (target.fromAccountId === debtAccount.id && target.toAccountId === debtAccount.id) {
    throw new Error('Select a genuine bank, cash, wallet, or card passbook transaction.');
  }

  const nowIso = params.nowIso || new Date().toISOString();
  const discrepancyTag = 'SharedSettlementDiffers';
  const differs = Math.abs(target.amount - settlement.amount) >= 0.01;
  const nextTransactions: Transaction[] = [];
  for (const tx of state.transactions) {
    const matchesSameSettlement = tx.groupPostingKey === head.key || tx.groupSettlementId === settlement.settlementId;
    if (tx.id === transactionId) {
      const nextTags = [...new Set([...(tx.tags || []), 'GroupSettlement'])].filter(
        t => differs || t !== discrepancyTag,
      );
      if (differs && !nextTags.includes(discrepancyTag)) {
        nextTags.push(discrepancyTag);
      }
      nextTransactions.push({
        ...tx,
        groupId: settlement.groupId,
        groupSettlementId: settlement.settlementId,
        groupPostingKey: head.key,
        isHistoricalGroupPayment: true,
        linkedExistingSettlement: true,
        tags: nextTags,
      });
      continue;
    }
    if (matchesSameSettlement) {
      if (tx.linkedExistingSettlement) {
        nextTransactions.push(detachSettlementTransactionRecord(tx));
      }
      // Drop previously generated :payment entry for this settlement
      continue;
    }
    nextTransactions.push(tx);
  }

  const nextLinks: Record<string, GroupSettlementLocalLink> = {
    ...(state.groupSettlementLinks ?? {}),
    [head.key]: {
      postingKey: head.key,
      groupId: settlement.groupId,
      settlementId: settlement.settlementId,
      mode: 'existing_tx',
      transactionId: target.id,
      amount: target.amount,
      date: target.date,
      note: target.note,
      linkedAt: nowIso,
    },
  };

  return {
    transactions: nextTransactions,
    accounts: recalculateBalances(state.accounts, nextTransactions, state.holdings),
    debts: state.debts,
    nextGroupSettlementLinks: nextLinks,
  };
}

export function unlinkGroupSettlementFromLedgerState(
  params: {
    postingKey: string;
    settlementId: string;
  },
  state: LedgerStateInput,
): {
  transactions: Transaction[];
  accounts: Account[];
  debts: Debt[];
  nextGroupSettlementLinks: Record<string, GroupSettlementLocalLink>;
} {
  const { postingKey, settlementId } = params;
  const nextLinks: Record<string, GroupSettlementLocalLink> = {
    ...(state.groupSettlementLinks ?? {}),
  };
  delete nextLinks[postingKey];

  let changed = false;
  const nextTransactions: Transaction[] = [];
  for (const tx of state.transactions) {
    const matches =
      tx.groupPostingKey === postingKey ||
      tx.groupSettlementId === settlementId;
    if (!matches) {
      nextTransactions.push(tx);
      continue;
    }
    changed = true;
    if (tx.linkedExistingSettlement) {
      nextTransactions.push(detachSettlementTransactionRecord(tx));
    }
    // Generated `:payment` entries created specifically for this settlement are removed cleanly
  }

  return {
    transactions: changed ? nextTransactions : state.transactions,
    accounts: changed ? recalculateBalances(state.accounts, nextTransactions, state.holdings) : state.accounts,
    debts: state.debts,
    nextGroupSettlementLinks: nextLinks,
  };
}

/**
 * Removes a group settle-up transaction from Passbook & Debts and recalculates balances.
 * Pre-existing personal transactions linked via `linkedExistingSettlement` are cleanly detached
 * rather than deleted so independent user cashflows remain intact.
 */
export function removeGroupSettlementFromLedgerState(
  settlementId: string,
  state: LedgerStateInput,
  fallback?: { groupId?: string; amount?: number; date?: string },
  projection?: { head: GroupPostingHead; preserveExistingLink: boolean },
): {
  removedTransactions: Transaction[];
  nextTransactions: Transaction[];
  nextAccounts: Account[];
  nextDebts: Debt[];
} {
  let matchedTransactions = state.transactions.filter(
    tx => tx.groupSettlementId === settlementId &&
      (!projection || (matchesPostingKey(projection.head, tx.groupPostingKey) &&
        !(projection.preserveExistingLink && tx.linkedExistingSettlement)))
  );

  // Fallback for legacy group settlement transactions created before groupSettlementId existed
  if (matchedTransactions.length === 0 && fallback?.groupId && typeof fallback.amount === 'number') {
    const legacyCandidates = state.transactions.filter((tx) => {
      const isGroupSettle =
        tx.groupId === fallback.groupId &&
        tx.debtActionType === 'settle' &&
        !tx.groupSettlementId &&
        Math.abs(tx.amount - fallback.amount!) < 0.01 &&
        (!fallback.date || tx.date === fallback.date);
      return isGroupSettle;
    });
    if (legacyCandidates.length === 1) {
      matchedTransactions = legacyCandidates;
    }
  }

  if (matchedTransactions.length === 0) {
    return {
      removedTransactions: [],
      nextTransactions: state.transactions,
      nextAccounts: state.accounts,
      nextDebts: state.debts,
    };
  }

  const matchedIds = new Set(matchedTransactions.map((tx) => tx.id));
  const nextTransactions: Transaction[] = [];
  const removedTransactions: Transaction[] = [];

  for (const tx of state.transactions) {
    if (!matchedIds.has(tx.id)) {
      nextTransactions.push(tx);
      continue;
    }
    if (tx.linkedExistingSettlement) {
      nextTransactions.push(detachSettlementTransactionRecord(tx));
    } else {
      removedTransactions.push(tx);
    }
  }

  const changesCash = !projection || removedTransactions.some(tx => tx.groupSettlementAdjustmentPaise === undefined);
  const nextAccounts = changesCash
    ? recalculateBalances(state.accounts, nextTransactions, state.holdings)
    : state.accounts;

  const touchedDebtIds = new Set<string>();
  removedTransactions.forEach((tx) => {
    if (tx.debtId) touchedDebtIds.add(tx.debtId);
  });

  const nextDebts = touchedDebtIds.size > 0
    ? syncDebtsWithTransactions(
        state.debts,
        nextTransactions,
        state.transactions,
        touchedDebtIds,
      )
    : state.debts;

  return {
    removedTransactions,
    nextTransactions,
    nextAccounts,
    nextDebts,
  };
}

export interface RemoveGroupLedgerOptions {
  knownSettlementIds?: Iterable<string>;
  knownExpenseIds?: Iterable<string>;
  groupPostingHeads?: Record<string, string>;
  groupSettlementLinks?: Record<string, GroupSettlementLocalLink>;
  groupName?: string;
}

export interface GroupLedgerAmbiguityResult {
  ambiguous: boolean;
  reasons: string[];
}

export interface RemoveGroupLedgerResult {
  removedTransactionsCount: number;
  removedGroupExpensesCount: number;
  removedPostingHeadsCount: number;
  removedDebtContactsCount: number;
  removedTransactions: Transaction[];
  removedDebts: Debt[];
  nextTransactions: Transaction[];
  nextAccounts: Account[];
  nextDebts: Debt[];
  nextGroupExpenses: GroupExpense[];
  nextGroupPostingHeads: Record<string, string>;
  nextGroupSettlementLinks: Record<string, GroupSettlementLocalLink>;
}

export interface DetachGroupLedgerResult {
  detachedTransactionsCount: number;
  removedGroupExpensesCount: number;
  removedPostingHeadsCount: number;
  detachedTransactions: Transaction[];
  nextTransactions: Transaction[];
  nextAccounts: Account[];
  nextDebts: Debt[];
  nextGroupExpenses: GroupExpense[];
  nextGroupPostingHeads: Record<string, string>;
  nextGroupSettlementLinks: Record<string, GroupSettlementLocalLink>;
}

export function detectGroupLedgerLinkageAmbiguity(
  groupId: string,
  state: LedgerStateInput,
  options?: RemoveGroupLedgerOptions
): GroupLedgerAmbiguityResult {
  const reasons: string[] = [];
  const expenseIds = new Set<string>(options?.knownExpenseIds ?? []);
  const settlementIds = new Set<string>(options?.knownSettlementIds ?? []);
  const txById = new Map(state.transactions.map((t) => [t.id, t]));
  const geById = new Map(state.groupExpenses.map((ge) => [ge.id, ge]));
  const directReferencedByThisGroup = new Set<string>();

  for (const ge of state.groupExpenses) {
    if (ge.groupId !== groupId) continue;
    expenseIds.add(ge.id);
    if (ge.linkedPersonalTxId) directReferencedByThisGroup.add(ge.linkedPersonalTxId);
    for (const id of ge.linkedDebtTxIds ?? []) {
      directReferencedByThisGroup.add(id);
    }

    const checkRef = (txId: string | undefined) => {
      if (!txId) return;
      const linked = txById.get(txId);
      if (!linked || linked.unlinkedFromGroupId) return;
      const keyGroup = parseGroupIdFromPostingKey(linked.groupPostingKey);
      const debtGroup = parseGroupDebtContactGroupId(linked.debtId);
      if (
        (linked.groupId && linked.groupId !== groupId) ||
        (keyGroup && keyGroup !== groupId) ||
        (debtGroup && debtGroup !== groupId)
      ) {
        reasons.push(
          `Group expense "${ge.title}" points to transaction "${linked.id}" which is linked to a different group.`
        );
      }
    };
    checkRef(ge.linkedPersonalTxId);
    for (const id of ge.linkedDebtTxIds ?? []) checkRef(id);
  }

  const matchedTxIds = new Set<string>();
  for (const tx of state.transactions) {
    if (tx.unlinkedFromGroupId) continue;
    const keyGroup = parseGroupIdFromPostingKey(tx.groupPostingKey);
    const debtGroup = parseGroupDebtContactGroupId(tx.debtId);
    const geRecord = tx.groupExpenseId ? geById.get(tx.groupExpenseId) : undefined;
    const geGroup = geRecord?.groupId;

    const touchesThisGroup =
      tx.groupId === groupId ||
      keyGroup === groupId ||
      (Boolean(tx.groupExpenseId) && expenseIds.has(tx.groupExpenseId!)) ||
      (Boolean(tx.groupSettlementId) && settlementIds.has(tx.groupSettlementId!)) ||
      directReferencedByThisGroup.has(tx.id);

    if (touchesThisGroup) {
      matchedTxIds.add(tx.id);
      if (tx.groupId && tx.groupId !== groupId) {
        reasons.push(`Transaction "${tx.id}" has conflicting groupId "${tx.groupId}" instead of "${groupId}".`);
      }
      if (keyGroup && keyGroup !== groupId) {
        reasons.push(`Transaction "${tx.id}" has conflicting groupPostingKey group "${keyGroup}" instead of "${groupId}".`);
      }
      if (geGroup && geGroup !== groupId) {
        reasons.push(`Transaction "${tx.id}" points to expense in another group "${geGroup}".`);
      }
      if (debtGroup && debtGroup !== groupId) {
        reasons.push(`Transaction "${tx.id}" references a group debt contact scoped to "${debtGroup}".`);
      }
    }
  }

  // Check transitive parentTransactionId descendants for cross-group leakage
  const cascadeIds = new Set(matchedTxIds);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const tx of state.transactions) {
      if (tx.unlinkedFromGroupId) continue;
      if (!cascadeIds.has(tx.id) && tx.parentTransactionId && cascadeIds.has(tx.parentTransactionId)) {
        const keyGroup = parseGroupIdFromPostingKey(tx.groupPostingKey);
        const debtGroup = parseGroupDebtContactGroupId(tx.debtId);
        if (
          (tx.groupId && tx.groupId !== groupId) ||
          (keyGroup && keyGroup !== groupId) ||
          (debtGroup && debtGroup !== groupId)
        ) {
          reasons.push(`Child transaction "${tx.id}" under parent "${tx.parentTransactionId}" belongs to a different group.`);
          continue;
        }
        cascadeIds.add(tx.id);
        expanded = true;
      }
    }
  }

  // Detect untraceable legacy group-tagged transactions lacking deterministic group pointers
  const trimmedName = options?.groupName?.trim().toLowerCase();
  const hasGroupExpensesWithoutLinkedTx = state.groupExpenses.some(
    (ge) => ge.groupId === groupId && !ge.linkedPersonalTxId && !(ge.linkedDebtTxIds?.length)
  );
  for (const tx of state.transactions) {
    if (tx.unlinkedFromGroupId || cascadeIds.has(tx.id)) continue;
    const lowerTags = (tx.tags || []).map((t) => t.toLowerCase());
    const hasGroupTag = lowerTags.includes('groupexpense') || lowerTags.includes('groupsettlement');
    if (!hasGroupTag) continue;

    const hasDeterministicPointer =
      Boolean(tx.groupId) ||
      Boolean(parseGroupIdFromPostingKey(tx.groupPostingKey)) ||
      Boolean(tx.groupExpenseId) ||
      Boolean(tx.groupSettlementId) ||
      Boolean(parseGroupDebtContactGroupId(tx.debtId));

    if (!hasDeterministicPointer) {
      const noteMatchesGroupName = Boolean(
        trimmedName && (tx.note || '').toLowerCase().includes(`[${trimmedName}]`)
      );
      if (noteMatchesGroupName || hasGroupExpensesWithoutLinkedTx) {
        reasons.push(
          `Legacy group-tagged transaction "${tx.id}" lacks deterministic group identifiers and cannot be matched safely.`
        );
      }
    }
  }

  return {
    ambiguous: reasons.length > 0,
    reasons,
  };
}

function collectGroupMatchedIds(
  groupId: string,
  state: LedgerStateInput,
  options?: RemoveGroupLedgerOptions
): {
  expenseIds: Set<string>;
  settlementIds: Set<string>;
  directLinkedTxIds: Set<string>;
  matchingPostingKeys: string[];
} {
  const expenseIds = new Set<string>(options?.knownExpenseIds ?? []);
  const settlementIds = new Set<string>(options?.knownSettlementIds ?? []);
  const directLinkedTxIds = new Set<string>();
  const unlinkedTxIds = new Set(
    state.transactions.filter((tx) => Boolean(tx.unlinkedFromGroupId)).map((tx) => tx.id)
  );

  for (const ge of state.groupExpenses) {
    if (ge.groupId === groupId) {
      expenseIds.add(ge.id);
      if (ge.linkedPersonalTxId && !unlinkedTxIds.has(ge.linkedPersonalTxId)) {
        directLinkedTxIds.add(ge.linkedPersonalTxId);
      }
      if (ge.linkedDebtTxIds) {
        for (const txId of ge.linkedDebtTxIds) {
          if (!unlinkedTxIds.has(txId)) {
            directLinkedTxIds.add(txId);
          }
        }
      }
    }
  }

  for (const tx of state.transactions) {
    if (tx.unlinkedFromGroupId) continue;
    const postingGroupId = parseGroupIdFromPostingKey(tx.groupPostingKey);
    const isMatched =
      tx.groupId === groupId ||
      postingGroupId === groupId ||
      (Boolean(tx.groupExpenseId) && expenseIds.has(tx.groupExpenseId!)) ||
      (Boolean(tx.groupSettlementId) && settlementIds.has(tx.groupSettlementId!));

    if (isMatched) {
      directLinkedTxIds.add(tx.id);
      if (tx.groupExpenseId) expenseIds.add(tx.groupExpenseId);
      if (tx.groupSettlementId) settlementIds.add(tx.groupSettlementId);
    }
  }

  // Transitive cascade over parentTransactionId (children, grandchildren, etc.)
  let addedInPass = true;
  while (addedInPass) {
    addedInPass = false;
    for (const tx of state.transactions) {
      if (tx.unlinkedFromGroupId) continue;
      if (!directLinkedTxIds.has(tx.id) && tx.parentTransactionId && directLinkedTxIds.has(tx.parentTransactionId)) {
        directLinkedTxIds.add(tx.id);
        addedInPass = true;
      }
    }
  }

  const matchingPostingKeys: string[] = [];
  if (options?.groupPostingHeads) {
    for (const key of Object.keys(options.groupPostingHeads)) {
      if (parseGroupIdFromPostingKey(key) === groupId || key.includes(`:${groupId}:`)) {
        matchingPostingKeys.push(key);
      }
    }
  }

  return { expenseIds, settlementIds, directLinkedTxIds, matchingPostingKeys };
}

function detachSingleTransactionRecord(
  target: Transaction,
  fallbackGroupId: string,
  nowIso: string
): Transaction {
  const strippedTags = (target.tags || []).filter((tag) => {
    const lower = tag.toLowerCase();
    return (
      lower !== 'groupexpense' &&
      lower !== 'groupsettlement' &&
      lower !== 'verifiedpayment' &&
      lower !== 'sharedsettlementdiffers' &&
      lower !== 'sharedexpensediffers'
    );
  });
  if (!strippedTags.includes('UnlinkedGroupEntry')) {
    strippedTags.push('UnlinkedGroupEntry');
  }

  const {
    groupId: _groupId,
    groupExpenseId: _groupExpenseId,
    groupSettlementId: _groupSettlementId,
    groupPostingKey: originalKey,
    isHistoricalGroupPayment: _hist,
    linkedExistingSettlement: _linkedExisting,
    ...rest
  } = target;

  return {
    ...rest,
    tags: strippedTags,
    unlinkedFromGroupId: _groupId || parseGroupIdFromPostingKey(originalKey) || fallbackGroupId,
    unlinkedAt: nowIso,
    ...(originalKey ? { originalGroupPostingKey: originalKey } : {}),
  };
}

function stripGroupSettlementLinks(
  links: Record<string, GroupSettlementLocalLink> | undefined,
  groupId: string,
  matchingPostingKeys: ReadonlyArray<string>,
): Record<string, GroupSettlementLocalLink> {
  const nextLinks: Record<string, GroupSettlementLocalLink> = { ...(links ?? {}) };
  for (const key of matchingPostingKeys) {
    delete nextLinks[key];
  }
  for (const [key, link] of Object.entries(nextLinks)) {
    if (link?.groupId === groupId || parseGroupIdFromPostingKey(key) === groupId) {
      delete nextLinks[key];
    }
  }
  return nextLinks;
}

/**
 * Settle & Close Group (Option 1): Safely detaches all retained personal passbook and
 * debt ledger transactions from the deleted group and removes group-specific metadata,
 * while preserving 100% of personal transactions, debt contacts, history, and balances.
 */
export function detachGroupFromLedgerState(
  groupId: string,
  state: LedgerStateInput & { groupPostingHeads?: Record<string, string> },
  options?: RemoveGroupLedgerOptions & { nowIso?: string }
): DetachGroupLedgerResult {
  const effectiveHeads = options?.groupPostingHeads ?? state.groupPostingHeads;
  const effectiveLinks = options?.groupSettlementLinks ?? state.groupSettlementLinks;
  const { expenseIds, directLinkedTxIds, matchingPostingKeys } = collectGroupMatchedIds(
    groupId,
    state,
    { ...options, groupPostingHeads: effectiveHeads }
  );
  const nowIso = options?.nowIso || new Date().toISOString();
  const detachedTransactions: Transaction[] = [];

  const nextTransactions = state.transactions.map((tx) => {
    if (!directLinkedTxIds.has(tx.id)) return tx;
    const detached = detachSingleTransactionRecord(tx, groupId, nowIso);
    detachedTransactions.push(detached);
    return detached;
  });

  const nextGroupExpenses = state.groupExpenses.filter(
    (ge) => ge.groupId !== groupId && !expenseIds.has(ge.id)
  );
  const nextGroupPostingHeads: Record<string, string> = { ...(effectiveHeads ?? {}) };
  for (const key of matchingPostingKeys) {
    delete nextGroupPostingHeads[key];
  }
  const nextGroupSettlementLinks = stripGroupSettlementLinks(effectiveLinks, groupId, matchingPostingKeys);

  return {
    detachedTransactionsCount: detachedTransactions.length,
    removedGroupExpensesCount: state.groupExpenses.length - nextGroupExpenses.length,
    removedPostingHeadsCount: matchingPostingKeys.length,
    detachedTransactions,
    nextTransactions,
    nextAccounts: state.accounts,
    nextDebts: state.debts,
    nextGroupExpenses,
    nextGroupPostingHeads,
    nextGroupSettlementLinks,
  };
}

/**
 * Permanently deletes all personal Passbook transactions, settlement transfers,
 * Debt ledger entries, posting heads, and legacy groupExpenses linked to `groupId`,
 * recalculates all account & debt balances, and prunes orphan group-created Debt contacts.
 * Fails closed when group transaction linkage is ambiguous.
 * Pre-existing personal transactions linked via `linkedExistingSettlement` are cleanly
 * detached rather than deleted.
 */
export function removeGroupFromLedgerState(
  groupId: string,
  state: LedgerStateInput,
  options?: RemoveGroupLedgerOptions
): RemoveGroupLedgerResult {
  const ambiguity = detectGroupLedgerLinkageAmbiguity(groupId, state, options);
  if (ambiguity.ambiguous) {
    throw new Error(
      `Complete Deletion blocked because reliable group transaction linkage could not be verified: ${ambiguity.reasons[0]}`
    );
  }

  const { expenseIds, directLinkedTxIds, matchingPostingKeys } = collectGroupMatchedIds(groupId, state, options);

  const removedTransactions: Transaction[] = [];
  const nextTransactions: Transaction[] = [];
  for (const tx of state.transactions) {
    if (!directLinkedTxIds.has(tx.id)) {
      nextTransactions.push(tx);
      continue;
    }
    if (tx.linkedExistingSettlement) {
      nextTransactions.push(detachSettlementTransactionRecord(tx));
    } else {
      removedTransactions.push(tx);
    }
  }
  const nextGroupExpenses = state.groupExpenses.filter(
    (ge) => ge.groupId !== groupId && !expenseIds.has(ge.id)
  );

  const nextGroupPostingHeads: Record<string, string> = { ...(options?.groupPostingHeads ?? {}) };
  for (const key of matchingPostingKeys) {
    delete nextGroupPostingHeads[key];
  }
  const nextGroupSettlementLinks = stripGroupSettlementLinks(
    options?.groupSettlementLinks ?? state.groupSettlementLinks,
    groupId,
    matchingPostingKeys,
  );

  const removedGroupExpensesCount = state.groupExpenses.length - nextGroupExpenses.length;
  const removedTransactionsCount = removedTransactions.length;
  const removedPostingHeadsCount = matchingPostingKeys.length;

  const touchedDebtIds = new Set<string>();
  for (const tx of removedTransactions) {
    if (tx.debtId) touchedDebtIds.add(tx.debtId);
  }
  for (const d of state.debts) {
    if (parseGroupDebtContactGroupId(d.id) === groupId) {
      touchedDebtIds.add(d.id);
    }
  }

  const nextAccounts =
    removedTransactionsCount > 0
      ? recalculateBalances(state.accounts, nextTransactions, state.holdings)
      : state.accounts;

  const syncedDebts =
    touchedDebtIds.size > 0
      ? syncDebtsWithTransactions(state.debts, nextTransactions, state.transactions, touchedDebtIds)
      : state.debts;

  const removedDebts: Debt[] = [];
  const nextDebts = syncedDebts.filter((d) => {
    if (d.groupMemberships?.length) return true;
    const isGroupScopedAutoContact = parseGroupDebtContactGroupId(d.id) === groupId;
    const isLegacyAutoGroupContact =
      touchedDebtIds.has(d.id) &&
      !d.id.startsWith('debt_user_') &&
      Boolean(d.notes?.startsWith('Linked from Split Group'));

    if (!isGroupScopedAutoContact && !isLegacyAutoGroupContact) {
      return true;
    }
    if (d.initialTransactionId) return true;
    const hasRemainingTxs = getDebtContactSummary(d, nextTransactions).transactionCount > 0;
    if (!hasRemainingTxs) {
      removedDebts.push(d);
      return false;
    }
    return true;
  });

  return {
    removedTransactionsCount,
    removedGroupExpensesCount,
    removedPostingHeadsCount,
    removedDebtContactsCount: removedDebts.length,
    removedTransactions,
    removedDebts,
    nextTransactions,
    nextAccounts,
    nextDebts,
    nextGroupExpenses,
    nextGroupPostingHeads,
    nextGroupSettlementLinks,
  };
}

export interface ModeBAccountImpact {
  accountId: string;
  accountName: string;
  accountType: Account['type'];
  beforeBalance: number;
  afterBalance: number;
  delta: number;
  creditSurplusWarning: boolean;
}

export interface ModeBDeletionImpactPreview {
  groupId: string;
  affectedTransactionCount: number;
  affectedPersonalExpenseCount: number;
  affectedHistoricalPaymentCount: number;
  affectedDebtTransferCount: number;
  affectedGroupExpenseCount: number;
  removedDebtContactsCount: number;
  removedDebtContactNames: string[];
  recalculatedDebtContactsCount: number;
  accountImpacts: ModeBAccountImpact[];
  hasCreditCardPaymentsWarning: boolean;
  fingerprint: string;
}

export function computeModeBDeletionImpactPreview(
  groupId: string,
  state: LedgerStateInput,
  options?: RemoveGroupLedgerOptions
): ModeBDeletionImpactPreview {
  const dryRun = removeGroupFromLedgerState(groupId, state, options);

  let affectedPersonalExpenseCount = 0;
  let affectedHistoricalPaymentCount = 0;
  let affectedDebtTransferCount = 0;
  const affectedCreditAccountIds = new Set<string>();

  const accountById = new Map(state.accounts.map((a) => [a.id, a]));
  for (const tx of dryRun.removedTransactions) {
    if (tx.isHistoricalGroupPayment) affectedHistoricalPaymentCount++;
    else if (tx.debtId) affectedDebtTransferCount++;
    else if (tx.type === 'expense') affectedPersonalExpenseCount++;

    const fromAcc = accountById.get(tx.fromAccountId);
    if (fromAcc?.type === 'credit') affectedCreditAccountIds.add(fromAcc.id);
    const toAcc = tx.toAccountId ? accountById.get(tx.toAccountId) : undefined;
    if (toAcc?.type === 'credit') affectedCreditAccountIds.add(toAcc.id);
  }

  const afterAccountMap = new Map(dryRun.nextAccounts.map((a) => [a.id, a]));
  const accountImpacts: ModeBAccountImpact[] = [];
  for (const beforeAcc of state.accounts) {
    const afterAcc = afterAccountMap.get(beforeAcc.id);
    if (!afterAcc) continue;
    const delta = roundRupees(afterAcc.balance - beforeAcc.balance);
    if (Math.abs(delta) > 0.001) {
      const creditSurplusWarning =
        beforeAcc.type === 'credit' && (afterAcc.balance > 0.001 || affectedCreditAccountIds.has(beforeAcc.id));
      accountImpacts.push({
        accountId: beforeAcc.id,
        accountName: beforeAcc.name,
        accountType: beforeAcc.type,
        beforeBalance: beforeAcc.balance,
        afterBalance: afterAcc.balance,
        delta,
        creditSurplusWarning,
      });
    }
  }

  const independentCreditPaymentsExist = state.transactions.some(
    (tx) =>
      !dryRun.removedTransactions.some((r) => r.id === tx.id) &&
      tx.type === 'transfer' &&
      tx.toAccountId !== undefined &&
      affectedCreditAccountIds.has(tx.toAccountId)
  );
  const hasCreditCardPaymentsWarning =
    affectedCreditAccountIds.size > 0 &&
    (independentCreditPaymentsExist || accountImpacts.some((i) => i.accountType === 'credit'));

  const removedDebtIds = new Set(dryRun.removedDebts.map((d) => d.id));
  const touchedDebtIds = new Set(
    dryRun.removedTransactions.map((t) => t.debtId).filter((id): id is string => Boolean(id))
  );
  let recalculatedDebtContactsCount = 0;
  for (const debtId of touchedDebtIds) {
    if (!removedDebtIds.has(debtId) && dryRun.nextDebts.some((d) => d.id === debtId)) {
      recalculatedDebtContactsCount++;
    }
  }

  const fingerprintPayload = {
    groupId,
    txIds: dryRun.removedTransactions.map((t) => `${t.id}:${t.amount}:${t.date}`).sort(),
    geIds: state.groupExpenses.filter((g) => g.groupId === groupId).map((g) => g.id).sort(),
    acct: accountImpacts.map((i) => `${i.accountId}:${i.beforeBalance}->${i.afterBalance}`).sort(),
    debts: dryRun.removedDebts.map((d) => d.id).sort(),
  };

  return {
    groupId,
    affectedTransactionCount: dryRun.removedTransactionsCount,
    affectedPersonalExpenseCount,
    affectedHistoricalPaymentCount,
    affectedDebtTransferCount,
    affectedGroupExpenseCount: dryRun.removedGroupExpensesCount,
    removedDebtContactsCount: dryRun.removedDebtContactsCount,
    removedDebtContactNames: dryRun.removedDebts.map((d) => d.personName),
    recalculatedDebtContactsCount,
    accountImpacts,
    hasCreditCardPaymentsWarning,
    fingerprint: JSON.stringify(fingerprintPayload),
  };
}

export function unlinkTransactionFromGroupState(
  txId: string,
  state: Pick<LedgerStateInput, 'transactions' | 'groupExpenses'>,
  options: { isGroupDeletedLocally: boolean; nowIso?: string }
): {
  ok: true;
  nextTransactions: Transaction[];
  unlinkedTx: Transaction;
  originalGroupId?: string;
} | {
  ok: false;
  error: string;
} {
  const target = state.transactions.find((t) => t.id === txId);
  if (!target) {
    return { ok: false, error: 'Transaction not found.' };
  }
  if (!isTransactionLinkedToGroupExpense(target, state.groupExpenses)) {
    return { ok: false, error: 'This transaction is not linked to a group.' };
  }
  if (!options.isGroupDeletedLocally) {
    return {
      ok: false,
      error: 'Active group transactions cannot be unlinked. Delete or settle the group first.',
    };
  }

  const originalGroupId = extractTransactionGroupId(target, state.groupExpenses);
  const unlinkedTx = detachSingleTransactionRecord(
    target,
    originalGroupId || 'deleted_group',
    options.nowIso || new Date().toISOString()
  );

  return {
    ok: true,
    nextTransactions: state.transactions.map((t) => (t.id === txId ? unlinkedTx : t)),
    unlinkedTx,
    originalGroupId,
  };
}

export function verifyModeAGroupDeletionLedgerState(
  groupId: string,
  state: LedgerStateInput & {
    groupPostingHeads?: Record<string, string>;
    deletedGroupTombstones?: Record<string, { groupId: string; deletedAt: number; deletionMode: string; accountKey: string }>;
  },
  options?: {
    accountKey?: string;
    knownExpenseIds?: string[];
    knownSettlementIds?: string[];
  },
): { ok: boolean; reason?: string } {
  const matched = collectGroupMatchedIds(groupId, state, {
    knownExpenseIds: options?.knownExpenseIds,
    knownSettlementIds: options?.knownSettlementIds,
    groupPostingHeads: state.groupPostingHeads,
  });

  if (matched.directLinkedTxIds.size > 0) {
    return { ok: false, reason: `${matched.directLinkedTxIds.size} personal transaction(s) remain actively attached to closed group ${groupId}.` };
  }
  const leftoverGroupExpenses = state.groupExpenses.filter(
    (ge) => ge.groupId === groupId || matched.expenseIds.has(ge.id),
  );
  if (leftoverGroupExpenses.length > 0) {
    return { ok: false, reason: `${leftoverGroupExpenses.length} group expense metadata record(s) remain for ${groupId}.` };
  }
  if (matched.matchingPostingKeys.length > 0) {
    return { ok: false, reason: `${matched.matchingPostingKeys.length} group posting head(s) remain for ${groupId}.` };
  }

  const expectedAccounts = recalculateBalances(state.accounts, state.transactions, state.holdings);
  const expectedMap = new Map(expectedAccounts.map((a) => [a.id, a.balance]));
  for (const acc of state.accounts) {
    const expected = expectedMap.get(acc.id);
    if (expected === undefined || Math.abs(acc.balance - expected) > 0.01) {
      return { ok: false, reason: `Account balance mismatch for ${acc.name} after Mode A closure.` };
    }
  }
  for (const debt of state.debts) {
    const summary = getDebtContactSummary(debt, state.transactions);
    if (Math.abs((debt.currentBalance ?? 0) - Math.abs(summary.netBalance)) > 0.01) {
      return { ok: false, reason: `Debt balance mismatch for ${debt.personName} after Mode A closure.` };
    }
  }

  const scopedKey = options?.accountKey ? `${options.accountKey}::${groupId}` : undefined;
  const tombstone =
    (scopedKey ? state.deletedGroupTombstones?.[scopedKey] : undefined) ??
    state.deletedGroupTombstones?.[groupId];
  if (!tombstone || (options?.accountKey && tombstone.accountKey !== options.accountKey)) {
    return { ok: false, reason: `Mode A closure tombstone is missing for ${groupId}.` };
  }
  return { ok: true };
}

export function verifyModeBGroupDeletionLedgerState(
  groupId: string,
  state: LedgerStateInput & {
    groupPostingHeads?: Record<string, string>;
    modeBRemovedGroupTombstones?: Record<string, { groupId: string; removedAt: number; accountKey: string }>;
  },
  options?: {
    accountKey?: string;
    knownExpenseIds?: string[];
    knownSettlementIds?: string[];
  },
): { ok: boolean; reason?: string } {
  const matched = collectGroupMatchedIds(groupId, state, {
    knownExpenseIds: options?.knownExpenseIds,
    knownSettlementIds: options?.knownSettlementIds,
    groupPostingHeads: state.groupPostingHeads,
  });

  if (matched.directLinkedTxIds.size > 0) {
    return { ok: false, reason: `${matched.directLinkedTxIds.size} personal transaction(s) remain linked to deleted group ${groupId}.` };
  }
  const leftoverGroupExpenses = state.groupExpenses.filter(
    (ge) => ge.groupId === groupId || matched.expenseIds.has(ge.id),
  );
  if (leftoverGroupExpenses.length > 0) {
    return { ok: false, reason: `${leftoverGroupExpenses.length} group expense metadata record(s) remain for ${groupId}.` };
  }
  if (matched.matchingPostingKeys.length > 0) {
    return { ok: false, reason: `${matched.matchingPostingKeys.length} group posting head(s) remain for ${groupId}.` };
  }
  const orphanGroupDebts = state.debts.filter(
    (d) =>
      parseGroupDebtContactGroupId(d.id) === groupId &&
      !d.initialTransactionId &&
      getDebtContactSummary(d, state.transactions).transactionCount === 0,
  );
  if (orphanGroupDebts.length > 0) {
    return { ok: false, reason: `${orphanGroupDebts.length} orphan group debt contact(s) remain for ${groupId}.` };
  }

  const expectedAccounts = recalculateBalances(state.accounts, state.transactions, state.holdings);
  const expectedMap = new Map(expectedAccounts.map((a) => [a.id, a.balance]));
  for (const acc of state.accounts) {
    const expected = expectedMap.get(acc.id);
    if (expected === undefined || Math.abs(acc.balance - expected) > 0.01) {
      return { ok: false, reason: `Account balance mismatch for ${acc.name} after Mode B deletion.` };
    }
  }

  for (const debt of state.debts) {
    const summary = getDebtContactSummary(debt, state.transactions);
    if (Math.abs((debt.currentBalance ?? 0) - Math.abs(summary.netBalance)) > 0.01) {
      return { ok: false, reason: `Debt balance mismatch for ${debt.personName} after Mode B deletion.` };
    }
  }

  const scopedKey = options?.accountKey ? `${options.accountKey}::${groupId}` : undefined;
  const tombstone =
    (scopedKey ? state.modeBRemovedGroupTombstones?.[scopedKey] : undefined) ??
    state.modeBRemovedGroupTombstones?.[groupId];
  if (!tombstone || (options?.accountKey && tombstone.accountKey !== options.accountKey)) {
    return { ok: false, reason: `Mode B personal tombstone is missing for ${groupId}.` };
  }

  return { ok: true };
}


