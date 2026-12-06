import type {
  SharedExpense,
  SettlementRecord,
  MemberBalancePaise,
  SimplifiedSettlement,
  GroupBalanceSummary,
  GroupMember,
  GroupSplitMode,
} from '../types/groupExpense';
import { formatPaiseINR } from '../types/groupExpense';

type MemberIdentity = Pick<GroupMember, 'memberId' | 'uid' | 'displayName'>;
type ExpenseAmounts = Pick<SharedExpense, 'groupId' | 'amountPaise' | 'isDeleted' | 'payers' | 'splits'>;

export interface SplitInput {
  uid: string;
  amountPaise?: number;
  percentage?: number;
  shares?: number;
  adjustmentPaise?: number;
}

// Compare stable IDs without depending on the device's locale.
const compareIds = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const isAmount = (paise: number): boolean => Number.isSafeInteger(paise) && paise >= 0;
const isSignedPaise = (paise: number): boolean => Number.isSafeInteger(paise);

function parseHundredths(value: string | number, label: string): number {
  const text = String(value).trim();
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) {
    throw new Error(label + ' must be a non-negative number with up to two decimal places.');
  }
  const [whole, fraction = ''] = text.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(amount)) throw new Error(label + ' is too large.');
  return amount;
}

function parseSignedHundredths(value: string | number, label: string): number {
  const text = String(value).trim();
  if (!/^[+-]?(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) {
    throw new Error(label + ' must be a number with up to two decimal places.');
  }
  const sign = text.startsWith('-') ? -1 : 1;
  const unsigned = text.replace(/^[+-]/, '');
  const [whole, fraction = ''] = unsigned.split('.');
  const magnitude = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  const signed = sign * magnitude;
  if (!Number.isSafeInteger(signed)) throw new Error(label + ' is too large.');
  return signed === 0 ? 0 : signed;
}

export function parseGroupRupeesToPaise(value: string | number): number {
  return parseHundredths(value, 'Amount');
}

export function parseGroupSignedRupeesToPaise(value: string | number): number {
  return parseSignedHundredths(value, 'Adjustment');
}

function requireUniqueMembers(rows: readonly { uid: string }[], label: string): void {
  const seen = new Set<string>();
  for (const { uid } of rows) {
    if (!uid || seen.has(uid)) throw new Error(label + ' must reference distinct group members.');
    seen.add(uid);
  }
}

/**
 * Validate the existing FinSync payer/split contract and return allocations in paise.
 * Equal, percentage and share allocations use Hamilton's largest-remainder method.
 */
export function calculateExpenseSplitsPaise(
  totalPaise: number,
  mode: GroupSplitMode,
  participants: readonly SplitInput[],
): Map<string, number> {
  if (!isAmount(totalPaise) || totalPaise === 0) throw new Error('Enter an amount greater than zero in whole paise.');
  if (participants.length === 0) throw new Error('Select at least one member to split with.');
  requireUniqueMembers(participants, 'Split participants');

  if (mode === 'exact') {
    const amounts = participants.map(({ uid, amountPaise = 0 }) => ({ uid, amountPaise }));
    const validation = validateSplitAmounts(totalPaise, amounts);
    if (!validation.valid) throw new Error(validation.error);
    return new Map(amounts.map(({ uid, amountPaise }) => [uid, amountPaise]));
  }

  if (mode === 'adjustment') {
    const adjustments = participants.map(({ uid, adjustmentPaise = 0 }) => {
      if (!isSignedPaise(adjustmentPaise)) {
        throw new Error('Adjustment amounts must be whole paise.');
      }
      return { uid, adjustmentPaise };
    });
    const adjustmentSum = adjustments.reduce((sum, row) => sum + BigInt(row.adjustmentPaise), 0n);
    const remainingToSplit = BigInt(totalPaise) - adjustmentSum;
    const count = BigInt(adjustments.length);
    // Euclidean floor division (BigInt `/` truncates toward 0; shift down by 1 if negative with remainder)
    let baseFloor = remainingToSplit / count;
    let remainder = remainingToSplit % count;
    if (remainder < 0n) {
      baseFloor -= 1n;
      remainder += count;
    }
    const sorted = [...adjustments].sort((a, b) => compareIds(a.uid, b.uid));
    const result = new Map<string, number>();
    sorted.forEach((row, index) => {
      const equalPart = baseFloor + (BigInt(index) < remainder ? 1n : 0n);
      const finalBig = equalPart + BigInt(row.adjustmentPaise);
      if (finalBig < 0n) {
        throw new Error('Adjustments cannot make any member share negative.');
      }
      const finalPaise = Number(finalBig);
      if (!Number.isSafeInteger(finalPaise)) {
        throw new Error('Split allocation exceeds safe paise precision.');
      }
      result.set(row.uid, finalPaise);
    });
    return result;
  }

  const weights = participants.map(({ uid, percentage, shares }) => {
    switch (mode) {
      case 'equal': return { uid, weight: 1n };
      case 'percentage': return { uid, weight: BigInt(parseHundredths(percentage ?? 0, 'Percentage')) };
      case 'shares': return { uid, weight: BigInt(parseHundredths(shares ?? 1, 'Shares')) };
      default: throw new Error('Unknown split mode.');
    }
  });
  const denominator = weights.reduce((sum, { weight }) => sum + weight, 0n);
  if (mode === 'percentage' && denominator !== 10_000n) {
    throw new Error('Percentages must add up to 100%.');
  }
  if (denominator === 0n) throw new Error('Enter at least one positive share weight.');

  const total = BigInt(totalPaise);
  const allocations = weights.map(({ uid, weight }) => {
    const numerator = total * weight;
    return { uid, amountPaise: Number(numerator / denominator), remainder: numerator % denominator };
  });
  const leftover = totalPaise - allocations.reduce((sum, row) => sum + row.amountPaise, 0);
  const ranked = [...allocations].sort((a, b) => {
    if (a.remainder === b.remainder) return compareIds(a.uid, b.uid);
    return a.remainder > b.remainder ? -1 : 1;
  });
  for (let index = 0; index < leftover; index++) ranked[index].amountPaise++;
  return new Map(allocations.map(({ uid, amountPaise }) => [uid, amountPaise]));
}

export function calculateEqualSplitPaise(totalPaise: number, memberUIDs: string[]): Map<string, number> {
  if (totalPaise <= 0 || memberUIDs.length === 0) return new Map();
  return calculateExpenseSplitsPaise(totalPaise, 'equal', memberUIDs.map(uid => ({ uid })));
}

export function calculatePercentageSplitPaise(
  totalPaise: number,
  memberPercentages: Array<{ uid: string; percentage: number }>,
): Map<string, number> {
  if (totalPaise <= 0 || memberPercentages.length === 0) return new Map();
  return calculateExpenseSplitsPaise(totalPaise, 'percentage', memberPercentages);
}

export function calculateSharesSplitPaise(
  totalPaise: number,
  memberShares: Array<{ uid: string; shares: number }>,
): Map<string, number> {
  if (totalPaise <= 0 || !memberShares.some(row => row.shares > 0)) return new Map();
  return calculateExpenseSplitsPaise(totalPaise, 'shares', memberShares);
}

export function calculateAdjustmentSplitPaise(
  totalPaise: number,
  memberAdjustments: Array<{ uid: string; adjustmentPaise: number }>,
): Map<string, number> {
  if (totalPaise <= 0 || memberAdjustments.length === 0) return new Map();
  return calculateExpenseSplitsPaise(totalPaise, 'adjustment', memberAdjustments);
}

/** Exact member IDs take precedence over legacy UID aliases. */
export function createGroupMemberIdResolver(members: readonly MemberIdentity[]): (id: string) => string {
  const memberIds = new Set(members.map(member => member.memberId));
  const aliases = new Map<string, string | null>();
  for (const { uid, memberId } of members) {
    const candidates = uid ? [uid, `m_${uid}`] : [];
    if (memberId.startsWith('m_')) candidates.push(memberId.slice(2));
    for (const alias of candidates) {
      const previous = aliases.get(alias);
      aliases.set(alias, previous === undefined || previous === memberId ? memberId : null);
    }
  }
  return (id) => memberIds.has(id) ? id : aliases.get(id) ?? id;
}

type NetBalance = Pick<MemberBalancePaise, 'uid' | 'displayName' | 'netBalancePaise'>;

function addPaise(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) throw new Error('Group balance exceeds safe paise precision.');
  return sum;
}

function sortTransfers(a: SimplifiedSettlement, b: SimplifiedSettlement): number {
  return b.amountPaise - a.amountPaise || compareIds(a.fromUID, b.fromUID) || compareIds(a.toUID, b.toUID);
}

/**
 * Simplify group net balances using exact-pair pre-matching followed by a largest-debtor/largest-creditor
 * greedy heuristic. Preserves zero-sum balance invariants exactly in integer paise, without claiming
 * a global NP-hard minimum transaction count on arbitrary subset-sum partitions.
 */
export function calculateSimplifiedSettlements(
  memberBalances: readonly NetBalance[],
): SimplifiedSettlement[] {
  const debtors: Array<NetBalance & { remaining: number }> = [];
  const creditors: typeof debtors = [];
  let netTotal = 0n;
  for (const member of memberBalances) {
    const net = member.netBalancePaise;
    if (!Number.isSafeInteger(net)) return [];
    netTotal += BigInt(net);
    if (net < 0) debtors.push({ ...member, remaining: -net });
    if (net > 0) creditors.push({ ...member, remaining: net });
  }
  if (netTotal !== 0n) return [];

  const transfers: SimplifiedSettlement[] = [];
  const byRemaining = (a: (typeof debtors)[number], b: (typeof debtors)[number]) =>
    b.remaining - a.remaining || compareIds(a.uid, b.uid);

  function match(debtor: (typeof debtors)[number], creditor: (typeof creditors)[number]) {
    const amountPaise = Math.min(debtor.remaining, creditor.remaining);
    transfers.push({
      fromUID: debtor.uid,
      fromName: debtor.displayName,
      toUID: creditor.uid,
      toName: creditor.displayName,
      amountPaise,
    });
    debtor.remaining -= amountPaise;
    creditor.remaining -= amountPaise;
  }

  debtors.sort(byRemaining);
  creditors.sort(byRemaining);
  for (const debtor of debtors) {
    const exact = creditors.find(creditor => creditor.remaining === debtor.remaining);
    if (exact) match(debtor, exact);
  }

  let remainingDebtors = debtors.filter(debtor => debtor.remaining > 0);
  let remainingCreditors = creditors.filter(creditor => creditor.remaining > 0);
  while (remainingDebtors.length && remainingCreditors.length) {
    remainingDebtors.sort(byRemaining);
    remainingCreditors.sort(byRemaining);
    match(remainingDebtors[0], remainingCreditors[0]);
    if (remainingDebtors[0].remaining === 0) remainingDebtors.shift();
    if (remainingCreditors[0].remaining === 0) remainingCreditors.shift();
  }

  return transfers.sort(sortTransfers);
}

function tallyLedger(
  memberUIDs: readonly string[],
  members: readonly MemberIdentity[],
  expenses: readonly ExpenseAmounts[],
  settlements: readonly SettlementRecord[],
) {
  const resolveMember = createGroupMemberIdResolver(members);
  const memberNames = new Map(members.map(member => [member.memberId, member.displayName]));
  const balances = new Map<string, MemberBalancePaise>();
  let isReconciled = true;
  let totalExpensesPaise = 0;

  function getBalance(id: string, fallbackName?: string): MemberBalancePaise {
    const uid = resolveMember(id);
    let balance = balances.get(uid);
    if (!balance) {
      balance = {
        uid,
        displayName: memberNames.get(uid) || fallbackName || uid,
        totalPaidPaise: 0,
        totalOwedPaise: 0,
        settledOutgoingPaise: 0,
        settledIncomingPaise: 0,
        netBalancePaise: 0,
      };
      balances.set(uid, balance);
    } else if (fallbackName && balance.displayName === uid) {
      balance.displayName = fallbackName;
    }
    return balance;
  }

  memberUIDs.forEach(uid => getBalance(uid));
  for (const expense of expenses) {
    if (expense.isDeleted) continue;
    if (!isAmount(expense.amountPaise)) {
      isReconciled = false;
      continue;
    }
    totalExpensesPaise = addPaise(totalExpensesPaise, expense.amountPaise);
    let paid = 0;
    let owed = 0;

    function post(rows: SharedExpense['payers'], field: 'totalPaidPaise' | 'totalOwedPaise'): number {
      let sum = 0;
      for (const { uid, displayName, amountPaise } of rows) {
        if (!uid || !isAmount(amountPaise)) {
          isReconciled = false;
          continue;
        }
        const balance = getBalance(uid, displayName);
        balance[field] = addPaise(balance[field], amountPaise);
        sum = addPaise(sum, amountPaise);
      }
      return sum;
    }

    paid = post(expense.payers, 'totalPaidPaise');
    owed = post(expense.splits, 'totalOwedPaise');
    if (paid !== expense.amountPaise || owed !== expense.amountPaise) {
      isReconciled = false;
      continue;
    }
  }

  for (const settlement of settlements) {
    if (settlement.status !== 'confirmed') continue;
    if (!isAmount(settlement.amountPaise) || !settlement.payerUID || !settlement.receiverUID) {
      isReconciled = false;
      continue;
    }
    const sender = getBalance(settlement.payerUID, settlement.payerName);
    const receiver = getBalance(settlement.receiverUID, settlement.receiverName);
    sender.settledOutgoingPaise = addPaise(sender.settledOutgoingPaise, settlement.amountPaise);
    receiver.settledIncomingPaise = addPaise(receiver.settledIncomingPaise, settlement.amountPaise);
  }

  for (const balance of balances.values()) {
    const { totalPaidPaise, totalOwedPaise, settledOutgoingPaise, settledIncomingPaise } = balance;
    balance.netBalancePaise = addPaise(totalPaidPaise - totalOwedPaise, settledOutgoingPaise - settledIncomingPaise);
  }

  return {
    totalExpensesPaise,
    memberBalances: [...balances.values()],
    isReconciled,
  };
}

export function calculateGroupBalancesPaise(
  memberUIDs: readonly string[],
  members: readonly MemberIdentity[],
  expenses: readonly ExpenseAmounts[],
  settlements: readonly SettlementRecord[],
): MemberBalancePaise[] {
  return tallyLedger(memberUIDs, members, expenses, settlements).memberBalances;
}

export function computeGroupBalanceSummary(
  groupId: string,
  memberUIDs: readonly string[],
  members: readonly MemberIdentity[],
  expenses: readonly ExpenseAmounts[],
  settlements: readonly SettlementRecord[],
): GroupBalanceSummary & { isReconciled: boolean } {
  const ledger = tallyLedger(
    memberUIDs,
    members,
    expenses.filter(expense => expense.groupId === groupId),
    settlements.filter(settlement => settlement.groupId === groupId),
  );
  return {
    groupId,
    ...ledger,
    suggestedSettlements: ledger.isReconciled ? calculateSimplifiedSettlements(ledger.memberBalances) : [],
    calculatedAt: Date.now(),
  };
}

export interface DirectSettlementValidationResult {
  valid: boolean;
  error?: string;
  maxAllowedPaise: number;
  suggestedPaise: number;
  payerNetBeforePaise: number;
  receiverNetBeforePaise: number;
  possibleDuplicate: boolean;
}

export function validateDirectSettlement(params: {
  groupId: string;
  memberUIDs: readonly string[];
  members: readonly MemberIdentity[];
  expenses: readonly ExpenseAmounts[];
  settlements: readonly SettlementRecord[];
  payerMemberId: string;
  receiverMemberId: string;
  amountPaise: number;
  date?: string;
  excludeSettlementId?: string;
}): DirectSettlementValidationResult {
  const resolveMember = createGroupMemberIdResolver(params.members);
  const payerId = resolveMember(params.payerMemberId);
  const receiverId = resolveMember(params.receiverMemberId);
  const effectiveSettlements = params.excludeSettlementId
    ? params.settlements.filter(s => s.id !== params.excludeSettlementId)
    : params.settlements;

  const summary = computeGroupBalanceSummary(
    params.groupId,
    params.memberUIDs,
    params.members,
    params.expenses,
    effectiveSettlements,
  );
  const payerBalance = summary.memberBalances.find(b => b.uid === payerId)?.netBalancePaise ?? 0;
  const receiverBalance = summary.memberBalances.find(b => b.uid === receiverId)?.netBalancePaise ?? 0;
  const suggestedPaise = summary.suggestedSettlements.find(
    s => s.fromUID === payerId && s.toUID === receiverId,
  )?.amountPaise ?? 0;
  const maxAllowedPaise = payerBalance < 0 && receiverBalance > 0
    ? Math.min(-payerBalance, receiverBalance)
    : 0;
  const possibleDuplicate = Boolean(
    params.date &&
      effectiveSettlements.some(
        row =>
          row.groupId === params.groupId &&
          row.status === 'confirmed' &&
          resolveMember(row.payerUID) === payerId &&
          resolveMember(row.receiverUID) === receiverId &&
          row.amountPaise === params.amountPaise &&
          row.date === params.date,
      ),
  );

  const baseResult: Omit<DirectSettlementValidationResult, 'valid' | 'error'> = {
    maxAllowedPaise,
    suggestedPaise,
    payerNetBeforePaise: payerBalance,
    receiverNetBeforePaise: receiverBalance,
    possibleDuplicate,
  };

  if (!Number.isSafeInteger(params.amountPaise) || params.amountPaise <= 0) {
    return { ...baseResult, valid: false, error: 'Settlement amount must be greater than ₹0.00 in whole paise.' };
  }
  if (!payerId || !receiverId || payerId === receiverId) {
    return { ...baseResult, valid: false, error: 'Payer and receiver must be two distinct group members.' };
  }
  if (!summary.isReconciled) {
    return { ...baseResult, valid: false, error: 'Group ledger balances do not reconcile. Refresh before recording a settlement.' };
  }
  if (maxAllowedPaise <= 0) {
    return { ...baseResult, valid: false, error: 'No outstanding balance is owed by the selected payer to this receiver.' };
  }
  if (params.amountPaise > maxAllowedPaise) {
    return {
      ...baseResult,
      valid: false,
      error: `Settlement amount (${formatPaiseINR(params.amountPaise)}) exceeds the remaining owed balance (${formatPaiseINR(maxAllowedPaise)}).`,
    };
  }
  return { ...baseResult, valid: true };
}

export function validateHistoricalDepartedMemberInvariant(params: {
  departedMemberIds: ReadonlySet<string>;
  previousExpense?: {
    payers: ReadonlyArray<{ memberId: string; amountPaise: number }>;
    splits: ReadonlyArray<{ memberId: string; amountPaise: number }>;
  };
  nextExpense?: {
    payers: ReadonlyArray<{ memberId: string; amountPaise: number }>;
    splits: ReadonlyArray<{ memberId: string; amountPaise: number }>;
  };
  resultingBalances: readonly MemberBalancePaise[];
}): { valid: boolean; error?: string } {
  const sumByMember = (rows: ReadonlyArray<{ memberId: string; amountPaise: number }>) => {
    const map = new Map<string, number>();
    for (const row of rows) {
      map.set(row.memberId, (map.get(row.memberId) ?? 0) + row.amountPaise);
    }
    return map;
  };

  if (params.previousExpense && params.nextExpense) {
    const prevPaid = sumByMember(params.previousExpense.payers);
    const nextPaid = sumByMember(params.nextExpense.payers);
    const prevSplits = sumByMember(params.previousExpense.splits);
    const nextSplits = sumByMember(params.nextExpense.splits);

    for (const departedId of params.departedMemberIds) {
      if ((prevPaid.get(departedId) ?? 0) !== (nextPaid.get(departedId) ?? 0)) {
        return {
          valid: false,
          error: 'Departed member payer contributions cannot be changed in historical expenses.',
        };
      }
      if ((prevSplits.get(departedId) ?? 0) !== (nextSplits.get(departedId) ?? 0)) {
        return {
          valid: false,
          error: 'Departed member split allocations cannot be changed in historical expenses.',
        };
      }
    }
  }

  for (const departedId of params.departedMemberIds) {
    const balance = params.resultingBalances.find(row => row.uid === departedId);
    if (balance && balance.netBalancePaise !== 0) {
      return {
        valid: false,
        error: 'This historical change would leave a removed or departed member with a non-zero balance.',
      };
    }
  }
  return { valid: true };
}

/**
 * Departed-member settlement facts are protected even when a later UI operation
 * changes only lifecycle metadata. The balance engine does not make any server
 * authorization claim; it supplies the canonical client invariant used by the
 * repository before an outbox operation is created.
 */
export function validateHistoricalDepartedSettlementInvariant(params: {
  departedMemberIds: ReadonlySet<string>;
  previousSettlement?: {
    payerMemberId: string;
    receiverMemberId: string;
    amountPaise: number;
    classification?: string;
    status: string;
    confirmedAt?: number;
    rejectedAt?: number;
    reversedAt?: number;
    deletedAt?: number;
  };
  nextSettlement?: {
    payerMemberId: string;
    receiverMemberId: string;
    amountPaise: number;
    classification?: string;
    status: string;
    confirmedAt?: number;
    rejectedAt?: number;
    reversedAt?: number;
    deletedAt?: number;
  };
}): { valid: boolean; error?: string } {
  const previous = params.previousSettlement;
  const next = params.nextSettlement;
  if (!previous) {
    if (next && (params.departedMemberIds.has(next.payerMemberId) || params.departedMemberIds.has(next.receiverMemberId))) {
      return { valid: false, error: 'Departed or removed members cannot participate in new settlements.' };
    }
    return { valid: true };
  }

  const historicallyProtected = params.departedMemberIds.has(previous.payerMemberId) ||
    params.departedMemberIds.has(previous.receiverMemberId);
  if (!historicallyProtected) return { valid: true };
  if (!next) return { valid: false, error: 'Settlements involving departed members cannot be deleted.' };

  const same = (left: unknown, right: unknown) => left === right;
  if (!same(previous.payerMemberId, next.payerMemberId) ||
      !same(previous.receiverMemberId, next.receiverMemberId) ||
      !same(previous.amountPaise, next.amountPaise) ||
      !same(previous.classification ?? 'payment', next.classification ?? 'payment') ||
      !same(previous.status, next.status) ||
      !same(previous.confirmedAt, next.confirmedAt) ||
      !same(previous.rejectedAt, next.rejectedAt) ||
      !same(previous.reversedAt, next.reversedAt) ||
      !same(previous.deletedAt, next.deletedAt)) {
    return { valid: false, error: 'Historical settlement facts involving departed members cannot be changed.' };
  }
  return { valid: true };
}

export function validateMemberRemoval(params: {
  targetMemberId: string;
  actorMemberId?: string;
  members: ReadonlyArray<{
    memberId: string;
    displayName: string;
    uid?: string | null;
    status: string;
  }>;
  memberBalances: readonly MemberBalancePaise[];
}): { valid: boolean; error?: string } {
  const rawActorId = params.actorMemberId?.trim();
  if (!rawActorId) {
    return { valid: false, error: 'Only an active group member can remove another member.' };
  }
  const actor =
    params.members.find(m => m.memberId === rawActorId) ??
    (rawActorId === 'user_me'
      ? params.members.find(
          m =>
            (m.memberId === 'm_user_me' || m.uid === 'user_me') &&
            (!m.uid || m.uid === 'user_me'),
        )
      : undefined);
  if (!actor || actor.status !== 'active') {
    return { valid: false, error: 'Only an active group member can remove another member.' };
  }
  const target = params.members.find(m => m.memberId === params.targetMemberId);
  if (!target) {
    return { valid: false, error: 'Member not found in this group.' };
  }
  if (target.status === 'removed' || target.status === 'left') {
    return { valid: false, error: 'This member has already left or been removed from the group.' };
  }
  if (actor.memberId === target.memberId) {
    return { valid: false, error: 'Use Close / Leave Group instead of removing yourself.' };
  }
  const activeAuthenticated = params.members.filter(
    m => m.status === 'active' && Boolean(m.uid) && m.uid !== 'user_me',
  );
  if (
    target.status === 'active' &&
    Boolean(target.uid) &&
    target.uid !== 'user_me' &&
    activeAuthenticated.length <= 1 &&
    activeAuthenticated[0]?.memberId === target.memberId
  ) {
    return {
      valid: false,
      error: 'The last active authenticated member cannot be removed directly. Use Close / Leave Group instead.',
    };
  }
  const balance = params.memberBalances.find(b => b.uid === target.memberId)?.netBalancePaise ?? 0;
  if (balance !== 0) {
    return {
      valid: false,
      error: `Settle ${target.displayName}'s outstanding balance (${formatPaiseINR(Math.abs(balance))}) before removing them from the group.`,
    };
  }
  return { valid: true };
}

export function validateMemberLeave(params: {
  targetMemberId: string;
  actorUid?: string | null;
  creatorMemberId?: string | null;
  members: ReadonlyArray<{
    memberId: string;
    displayName: string;
    uid?: string | null;
    role?: string;
    status: string;
  }>;
  memberBalances: readonly MemberBalancePaise[];
}): { valid: boolean; error?: string } {
  const target = params.members.find(m => m.memberId === params.targetMemberId);
  if (!target) {
    return { valid: false, error: 'Member not found in this group.' };
  }
  if (target.status !== 'active') {
    return { valid: false, error: 'Only an active group member can leave the group.' };
  }
  if (params.actorUid && target.uid && target.uid !== params.actorUid) {
    return { valid: false, error: 'You can only leave the group for your own account.' };
  }
  const activeAuthenticated = params.members.filter(
    m => m.status === 'active' && Boolean(m.uid) && m.uid !== 'user_me',
  );
  if (activeAuthenticated.length <= 1) {
    return { valid: false, error: 'The last active authenticated member cannot leave; close or delete the group instead.' };
  }
  const balance = params.memberBalances.find(b => b.uid === target.memberId)?.netBalancePaise ?? 0;
  if (balance !== 0) {
    return {
      valid: false,
      error: `Settle your remaining balance (${formatPaiseINR(Math.abs(balance))}) before leaving this group.`,
    };
  }
  return { valid: true };
}

function validateAmounts(totalPaise: number, rows: readonly { amountPaise: number }[], label: string) {
  if (!isAmount(totalPaise) || totalPaise === 0 || rows.some(row => !isAmount(row.amountPaise))) {
    return { valid: false, error: label + ' amounts must be non-negative whole paise and the expense must be positive.' };
  }

  const sum = rows.reduce((sum, row) => sum + row.amountPaise, 0);
  if (!Number.isSafeInteger(sum)) return { valid: false, error: label + ' total is too large.' };
  if (sum !== totalPaise) {
    return {
      valid: false,
      error: `${label} amounts (${formatPaiseINR(sum)}) don't match expense total (${formatPaiseINR(totalPaise)}).`,
    };
  }
  return { valid: true };
}

/** A payer contributes positive paise. Zero placeholders are discarded after validation. */
export function normalizeExpensePayers<T extends { uid: string; amountPaise: number }>(
  totalPaise: number,
  payers: readonly T[],
): T[] {
  requireUniqueMembers(payers, 'Payers');
  const validation = validatePayerAmounts(totalPaise, payers);
  if (!validation.valid) throw new Error(validation.error);
  return payers.filter(payer => payer.amountPaise > 0);
}

export function validatePayerAmounts(totalPaise: number, payers: readonly { amountPaise: number }[]) {
  return validateAmounts(totalPaise, payers, 'Payer');
}

export function validateSplitAmounts(totalPaise: number, splits: readonly { amountPaise: number }[]) {
  return validateAmounts(totalPaise, splits, 'Split');
}

export function validatePercentages(percentages: Array<{ percentage: number }>): { valid: boolean; error?: string } {
  try {
    const sum = percentages.reduce((total, row) => total + BigInt(parseHundredths(row.percentage, 'Percentage')), 0n);
    return sum === 10_000n ? { valid: true } : { valid: false, error: 'Percentages must add up to 100%.' };
  } catch (error) {
    return { valid: false, error: (error as Error).message };
  }
}

export function validateNoNegativeSplits(splits: Array<{ amountPaise: number }>): { valid: boolean; error?: string } {
  return splits.some(split => split.amountPaise < 0)
    ? { valid: false, error: 'Split amounts cannot be negative' }
    : { valid: true };
}
