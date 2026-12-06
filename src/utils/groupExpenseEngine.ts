import type { ExpenseGroup, GroupExpense, GroupExpenseSplit, Debt } from '../types';
import type { GroupMember, SettlementRecord, SharedExpense, SimplifiedSettlement } from '../types/groupExpense';
import { paiseToRupees, rupeesToPaise } from '../types/groupExpense';
import { formatINR, toInputDate } from './formatters';
import { buildWhatsAppShareUrl, buildSmsShareUrl } from './phoneUtils';
import {
  calculateAdjustmentSplitPaise,
  calculateEqualSplitPaise,
  calculateExpenseSplitsPaise,
  calculatePercentageSplitPaise,
  calculateSharesSplitPaise,
  calculateSimplifiedSettlements,
  computeGroupBalanceSummary,
  createGroupMemberIdResolver,
  parseGroupRupeesToPaise,
  parseGroupSignedRupeesToPaise,
} from './groupBalanceEngine';

/**
 * Deduplicate a list of GroupMember objects so that each unique person (by uid or normalized memberId) appears exactly once.
 */
export function deduplicateMembers(members: GroupMember[]): GroupMember[] {
  const map = new Map<string, GroupMember>();
  for (const m of members) {
    if (!m) continue;
    const rawUid = m.uid;
    const cleanMemberId = m.memberId ? m.memberId.replace(/^m_/, '') : '';
    const canonicalKey = rawUid || cleanMemberId || m.memberId || 'unknown';

    if (!map.has(canonicalKey)) {
      map.set(canonicalKey, {
        ...m,
        memberId: m.memberId && m.memberId.startsWith('m_') ? m.memberId : `m_${m.memberId || canonicalKey}`,
      });
    } else {
      const existing = map.get(canonicalKey)!;
      if (!existing.uid && m.uid) {
        map.set(canonicalKey, { ...existing, ...m });
      }
    }
  }
  return Array.from(map.values());
}

export interface MemberBalance {
  memberId: string;
  memberName: string;
  phone?: string;
  paid: number;
  owes: number;
  net: number; // > 0: owed money (creditor), < 0: owes money (debtor)
}

export interface SimplifiedDebtTransfer {
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  amount: number;
}

export interface MemberDisplayLookup {
  uid?: string | null;
  memberId?: string;
  displayName: string;
  phone?: string | null;
  upiId?: string | null;
  status?: GroupMember['status'];
}

/**
 * Get human-readable display name for group member
 */
export function getMemberDisplayName(
  memberId: string,
  debts: Debt[],
  userProfileName: string = 'You',
  activeMembers?: readonly MemberDisplayLookup[]
): string {
  if (!memberId) return 'Member';
  if (memberId === 'user_me') return userProfileName || 'You';

  // 1. Match from activeMembers list (by uid or memberId)
  if (activeMembers && activeMembers.length > 0) {
    const member = activeMembers.find(
      (m) =>
        (m.uid && m.uid === memberId) ||
        (m.memberId && m.memberId === memberId) ||
        (m.memberId && m.memberId === `m_${memberId}`) ||
        (m.uid && memberId === `m_${m.uid}`) ||
        (m.memberId && memberId === m.memberId.replace(/^m_/, ''))
    );
    if (member) {
      if (member.status === 'removed' || member.status === 'left' || member.uid && member.uid !== 'user_me') {
        return member.displayName?.trim() || 'Former Member';
      }
      return member.displayName?.trim() || 'Member';
    }
  }

  // 2. Match from debts contact list
  const direct = debts.find((d) => d.id === memberId);
  if (direct?.personName) return direct.personName;

  // 3. Fallback: Never display raw internal m_179532... IDs in the UI
  if (memberId.startsWith('m_') || memberId.startsWith('user_') || memberId.length > 20) {
    return 'Former Member';
  }

  return memberId;
}

/** Local-only alias for unregistered slots, resolved by the durable group-to-contact mapping. */
export function getLocalGroupMemberDisplayName(
  groupId: string,
  member: MemberDisplayLookup,
  debts: readonly Debt[],
): string {
  if (member.status === 'removed' || member.status === 'left' || member.uid && member.uid !== 'user_me') {
    return member.displayName?.trim() || 'Former Member';
  }
  const matches = debts.filter(debt => debt.groupMemberships?.some(slot =>
    slot.groupId === groupId && slot.memberId === member.memberId));
  return matches.length === 1 && matches[0].personName.trim()
    ? matches[0].personName
    : member.displayName?.trim() || 'Member';
}

export function getMemberDisplayLabel(
  memberId: string,
  debts: Debt[],
  userProfileName: string = 'You',
  activeMembers?: readonly MemberDisplayLookup[]
): string {
  const baseName = getMemberDisplayName(memberId, debts, userProfileName, activeMembers);
  const member = activeMembers?.find(
    (m) =>
      (m.uid && m.uid === memberId) ||
      (m.memberId && m.memberId === memberId) ||
      (m.memberId && m.memberId === `m_${memberId}`),
  );
  if (member?.status === 'removed') return `${baseName} (Removed)`;
  if (member?.status === 'left') return `${baseName} (Left)`;
  return baseName;
}

export function getMemberPhone(
  memberId: string,
  debts: Debt[],
  activeMembers?: readonly MemberDisplayLookup[],
): string | undefined {
  if (memberId === 'user_me') return undefined;
  const member = activeMembers?.find(
    (m) =>
      (m.uid && m.uid === memberId) ||
      (m.memberId && m.memberId === memberId) ||
      (m.memberId && m.memberId === `m_${memberId}`),
  );
  if (member?.phone) return member.phone;
  const found = debts.find((d) => d.id === memberId);
  return found?.phone;
}

/** Rupee-based adapters for the existing Group Expenses views. */
export function calculateEqualSplits(totalAmount: number, memberIds: string[]): GroupExpenseSplit[] {
  const splits = calculateEqualSplitPaise(rupeesToPaise(totalAmount), memberIds);
  return Array.from(splits, ([memberId, paise]) => ({ memberId, amount: paiseToRupees(paise) }));
}

export function calculateSharesSplits(
  totalAmount: number,
  memberShares: { memberId: string; shares: number }[],
): GroupExpenseSplit[] {
  const splits = calculateSharesSplitPaise(
    rupeesToPaise(totalAmount),
    memberShares.map(({ memberId, shares }) => ({ uid: memberId, shares })),
  );
  return memberShares.flatMap(({ memberId, shares }) => {
    const paise = splits.get(memberId);
    return paise === undefined ? [] : [{ memberId, shares, amount: paiseToRupees(paise) }];
  });
}

export function calculatePercentageSplits(
  totalAmount: number,
  memberPercents: { memberId: string; percentage: number }[],
): GroupExpenseSplit[] {
  const splits = calculatePercentageSplitPaise(
    rupeesToPaise(totalAmount),
    memberPercents.map(({ memberId, percentage }) => ({ uid: memberId, percentage })),
  );
  return memberPercents.flatMap(({ memberId, percentage }) => {
    const paise = splits.get(memberId);
    return paise === undefined ? [] : [{ memberId, percentage, amount: paiseToRupees(paise) }];
  });
}

export function calculateAdjustmentSplits(
  totalAmount: number,
  memberAdjustments: { memberId: string; adjustmentRupees: number | string }[],
): GroupExpenseSplit[] {
  const splits = calculateAdjustmentSplitPaise(
    rupeesToPaise(totalAmount),
    memberAdjustments.map(({ memberId, adjustmentRupees }) => ({
      uid: memberId,
      adjustmentPaise: parseGroupSignedRupeesToPaise(adjustmentRupees),
    })),
  );
  return memberAdjustments.flatMap(({ memberId, adjustmentRupees }) => {
    const paise = splits.get(memberId);
    return paise === undefined
      ? []
      : [{ memberId, adjustment: paiseToRupees(parseGroupSignedRupeesToPaise(adjustmentRupees)), amount: paiseToRupees(paise) }];
  });
}

export interface ExactSplitResult {
  splits: GroupExpenseSplit[];
  isValid: boolean;
  errorMsg?: string;
  fixedMemberIds: string[];
  unfixedMemberIds: string[];
  remainder: number;
}

/** Fill blank exact allocations equally and require the final total to reconcile to the paise. */
export function calculateExactAutoRemainderSplits(
  totalAmount: number,
  activeMemberIds: string[],
  exactAmounts: Record<string, string>,
): ExactSplitResult {
  const fixed = new Map<string, number>();
  const unfixedMemberIds: string[] = [];
  let remainder = 0;
  try {
    const totalPaise = parseGroupRupeesToPaise(totalAmount);
    if (totalPaise <= 0) throw new Error('Enter an amount greater than zero.');
    if (activeMemberIds.length === 0) throw new Error('Select at least one member to split with.');

    for (const memberId of activeMemberIds) {
      const input = exactAmounts[memberId]?.trim();
      if (!input || input === '.') unfixedMemberIds.push(memberId);
      else fixed.set(memberId, parseGroupRupeesToPaise(input));
    }
    const remainingPaise = totalPaise - [...fixed.values()].reduce((sum, amount) => sum + amount, 0);
    remainder = paiseToRupees(remainingPaise);
    const unfixed = calculateEqualSplitPaise(remainingPaise, unfixedMemberIds);
    const amounts = calculateExpenseSplitsPaise(totalPaise, 'exact', activeMemberIds.map(uid => ({
      uid,
      amountPaise: fixed.get(uid) ?? unfixed.get(uid) ?? 0,
    })));
    return {
      splits: activeMemberIds.map(memberId => ({ memberId, amount: paiseToRupees(amounts.get(memberId)!) })),
      isValid: true,
      fixedMemberIds: [...fixed.keys()],
      unfixedMemberIds,
      remainder,
    };
  } catch (error) {
    return {
      splits: activeMemberIds.map(memberId => ({ memberId, amount: paiseToRupees(fixed.get(memberId) ?? 0) })),
      isValid: false,
      errorMsg: (error as Error).message,
      fixedMemberIds: [...fixed.keys()],
      unfixedMemberIds,
      remainder,
    };
  }
}

/** Resolve exact historical member IDs before considering UID and prefix aliases. */
export function resolveCanonicalMemberId(
  id: string,
  activeMembers?: Array<{ uid?: string | null; memberId?: string }>,
): string {
  const members = (activeMembers ?? []).flatMap(({ uid, memberId }) =>
    memberId ? [{ memberId, uid: uid ?? null, displayName: '' }] : []);
  return createGroupMemberIdResolver(members)(id || 'user_me');
}

type BalanceMember = Pick<GroupMember, 'uid' | 'memberId' | 'displayName'>;

const toRupeeTransfer = (row: SimplifiedSettlement): SimplifiedDebtTransfer => ({
  fromId: row.fromUID,
  fromName: row.fromName,
  toId: row.toUID,
  toName: row.toName,
  amount: paiseToRupees(row.amountPaise),
});

/** Adapt legacy rupee records at the boundary and keep shared ledger rows in paise. */
export function calculateGroupBalances(
  group: Pick<ExpenseGroup, 'id' | 'memberIds'>,
  expenses: readonly (GroupExpense | SharedExpense)[],
  debts: Debt[],
  userProfileName: string = 'You',
  activeMembers: readonly BalanceMember[] = [],
  settlements: readonly SettlementRecord[] = [],
  currentMemberId = 'user_me',
) {
  const resolve = createGroupMemberIdResolver(activeMembers);
  const hasLocalMemberId = activeMembers.some(member => member.memberId === 'user_me');
  const resolveLegacyId = (id: string) => id === 'user_me' && !hasLocalMemberId
    ? currentMemberId
    : resolve(id);
  const getName = (id: string) => id === currentMemberId
    ? userProfileName
    : getMemberDisplayName(id, debts, userProfileName, [...activeMembers]);
  const memberIds = [...new Set([...group.memberIds.map(resolveLegacyId), ...activeMembers.map(m => m.memberId)])];
  const members = new Map(activeMembers.map(member => [member.memberId, member]));
  for (const id of memberIds) {
    if (!members.has(id)) members.set(id, { memberId: id, uid: null, displayName: getName(id) });
  }

  const rows = expenses.map(expense => {
    if ('amountPaise' in expense) return expense;
    const amountPaise = rupeesToPaise(expense.totalAmount);
    const payerId = resolveLegacyId(expense.paidBy || 'user_me');
    return {
      groupId: expense.groupId,
      amountPaise,
      isDeleted: false,
      payers: expense.payers ?? [{
        uid: payerId,
        displayName: expense.paidByName || getName(payerId),
        amountPaise,
      }],
      splits: expense.splits.map(split => {
        const uid = resolveLegacyId(split.memberId || 'user_me');
        return { uid, displayName: getName(uid), amountPaise: rupeesToPaise(split.amount) };
      }),
    };
  });
  const ledger = computeGroupBalanceSummary(group.id, memberIds, [...members.values()], rows, settlements);
  const names = new Map(ledger.memberBalances.map(balance => [
    balance.uid,
    balance.uid === currentMemberId ? userProfileName : balance.displayName,
  ]));
  const toTransfer = (row: SimplifiedSettlement) => toRupeeTransfer({
    ...row,
    fromName: names.get(row.fromUID) ?? row.fromName,
    toName: names.get(row.toUID) ?? row.toName,
  });
  const memberBalances: MemberBalance[] = ledger.memberBalances.map(balance => ({
    memberId: balance.uid,
    memberName: names.get(balance.uid) ?? getName(balance.uid),
    phone: getMemberPhone(balance.uid, debts, activeMembers as readonly MemberDisplayLookup[]),
    paid: paiseToRupees(balance.totalPaidPaise),
    owes: paiseToRupees(balance.totalOwedPaise),
    net: paiseToRupees(balance.netBalancePaise),
  }));
  return {
    totalSpent: paiseToRupees(ledger.totalExpensesPaise),
    userNetBalance: memberBalances.find(member => member.memberId === currentMemberId)?.net ?? 0,
    memberBalances,
    suggestedSettlements: ledger.suggestedSettlements.map(toTransfer),
    isReconciled: ledger.isReconciled,
  };
}

export function simplifyDebts(memberBalances: MemberBalance[]): SimplifiedDebtTransfer[] {
  return calculateSimplifiedSettlements(memberBalances.map(({ memberId, memberName, net }) => ({
    uid: memberId,
    displayName: memberName,
    netBalancePaise: rupeesToPaise(net),
  }))).map(toRupeeTransfer);
}

export function calculateExactSplitsRemainder(
  totalAmount: number,
  exactSplits: { memberId: string; amount: number }[],
): number {
  const allocated = exactSplits.reduce((sum, split) => sum + rupeesToPaise(split.amount), 0);
  return paiseToRupees(rupeesToPaise(totalAmount) - allocated);
}

export interface ExpenseClaimPayload {
  t: 'GROUP_EXPENSE';
  gName: string;
  title: string;
  amount: number;
  paidBy: string; // Payer name e.g. "Harshit" or "Harshit Sharma"
  shares: { name: string; amount: number; memberId?: string }[];
  date: string;
  time?: string;
  splitType?: string;
  note?: string;
}

/**
 * Public demo app URL for deep linking across devices via WhatsApp
 */
export const DEMO_APP_URL = 'https://ais-dev-q4aw6usgybbw7q2pzn34pg-126073079544.asia-northeast1.run.app';

function formatExpensePayersSummary(
  expense: GroupExpense,
  debts: Debt[],
  userProfileName: string,
  activeMembers?: readonly MemberDisplayLookup[],
): string {
  const activePayers = expense.payers?.filter(p => p.amountPaise > 0) ?? [];
  if (activePayers.length > 1) {
    return activePayers
      .map(p => `${getMemberDisplayName(p.uid, debts, userProfileName, activeMembers)} (${formatINR(paiseToRupees(p.amountPaise))})`)
      .join(', ');
  }
  if (activePayers.length === 1) {
    return getMemberDisplayName(activePayers[0].uid, debts, userProfileName, activeMembers);
  }
  return getMemberDisplayName(expense.paidBy, debts, userProfileName, activeMembers);
}

/**
 * Generate URL-safe base64 encoded claim link for sharing
 */
export function generateShareLink(
  group: ExpenseGroup,
  expense: GroupExpense,
  debts: Debt[],
  userProfileName: string = 'You',
  activeMembers?: readonly MemberDisplayLookup[],
): string {
  const payerName = formatExpensePayersSummary(expense, debts, userProfileName, activeMembers);
  const shares = expense.splits.map((s) => ({
    name: getMemberDisplayName(s.memberId, debts, userProfileName, activeMembers),
    amount: s.amount,
    memberId: s.memberId,
  }));

  const payload: ExpenseClaimPayload = {
    t: 'GROUP_EXPENSE',
    gName: group.name,
    title: expense.title,
    amount: expense.totalAmount,
    paidBy: payerName,
    shares,
    date: expense.date,
    time: expense.time,
    splitType: expense.splitType,
    note: expense.note,
  };

  try {
    const jsonStr = JSON.stringify(payload);
    const encodedData = btoa(unescape(encodeURIComponent(jsonStr)));
    return `${DEMO_APP_URL}?data=${encodedData}`;
  } catch (e) {
    return '';
  }
}

/**
 * Parse incoming base64 encoded claim payload from URL query parameter
 */
export function parseExpenseClaimPayload(encodedData: string): ExpenseClaimPayload | null {
  try {
    const jsonStr = decodeURIComponent(escape(atob(encodedData)));
    const parsed = JSON.parse(jsonStr);
    if (parsed && (parsed.t === 'GROUP_EXPENSE' || parsed.gName || parsed.title)) {
      return {
        t: 'GROUP_EXPENSE',
        gName: parsed.gName || 'Group Expense',
        title: parsed.title || 'Expense',
        amount: Number(parsed.amount) || 0,
        paidBy: parsed.paidBy || 'Contact',
        shares: Array.isArray(parsed.shares) ? parsed.shares : [],
        date: parsed.date || toInputDate(new Date()),
        time: parsed.time,
        splitType: parsed.splitType || 'EQUAL',
        note: parsed.note,
      };
    }
  } catch (err) {
    console.error('Failed to parse claim payload', err);
  }
  return null;
}

/**
 * Generate formatted WhatsApp message and deep link for an expense
 */
export function generateExpenseWhatsAppShare(
  group: ExpenseGroup,
  expense: GroupExpense,
  debts: Debt[],
  userProfileName: string = 'You',
  activeMembers?: readonly MemberDisplayLookup[],
): { messageText: string; universalLink: string; deepLink: string; directLinks: { memberId: string; name: string; url: string; smsUri: string }[] } {
  const payerName = formatExpensePayersSummary(expense, debts, userProfileName, activeMembers);
  const deepLink = generateShareLink(group, expense, debts, userProfileName, activeMembers);

  let text = `✈️ *${group.name}* - Expense Shared\n`;
  text += `━━━━━━━━━━━━━━━━━━━━━\n`;
  text += `📌 *${expense.title}*: ${formatINR(expense.totalAmount)}\n`;
  text += `📅 *Date*: ${expense.date}${expense.time ? ` • ${expense.time}` : ''}\n`;
  text += `💳 *Paid by*: ${payerName}\n`;
  text += `━━━━━━━━━━━━━━━━━━━━━\n`;
  text += `*Split Breakdown*:\n`;

  expense.splits.forEach((s) => {
    const mName = getMemberDisplayLabel(s.memberId, debts, userProfileName, activeMembers);
    text += `▫️ ${mName}: ${formatINR(s.amount)}\n`;
  });

  if (expense.note) {
    text += `\n📝 *Note*: ${expense.note}\n`;
  }

  text += `━━━━━━━━━━━━━━━━━━━━━\n`;

  if (deepLink) {
    text += `🧾 *Open & Sync Receipt in App*:\n${deepLink}\n`;
    text += `━━━━━━━━━━━━━━━━━━━━━\n`;
  }

  text += `⚡ Managed via FinSync · Log Split Track Analyse Grow`;

  const encodedText = encodeURIComponent(text);
  const universalLink = `whatsapp://send?text=${encodedText}`;

  // Direct contact links if phone numbers are available
  const directLinks = expense.splits
    .filter((s) => s.memberId !== 'user_me')
    .map((s) => {
      const name = getMemberDisplayLabel(s.memberId, debts, userProfileName, activeMembers);
      const phone = getMemberPhone(s.memberId, debts, activeMembers);
      const url = phone
        ? buildWhatsAppShareUrl(text, phone, 'deep')
        : universalLink;
      const smsUri = buildSmsShareUrl(text, phone);
      return {
        memberId: s.memberId,
        name,
        url,
        smsUri,
      };
    });

  return {
    messageText: text,
    universalLink,
    deepLink,
    directLinks,
  };
}

/**
 * Generate formatted WhatsApp message for Group Settlement / Settle-Up Reminder
 */
export function generateSettlementWhatsAppShare(
  groupName: string,
  fromName: string,
  toName: string,
  amount: number,
  phone?: string
): { messageText: string; link: string; smsUri: string } {
  const statusFlag = amount > 0 ? '🔴' : '🟢';
  const messageText = [
    `🤝 *${groupName} - Settle Up*`,
    `━━━━━━━━━━━━━━━━━━━━━`,
    `💰 *Amount:* ${formatINR(amount)}`,
    `👤 *From:* ${fromName}`,
    `🎯 *To:* ${toName}`,
    `━━━━━━━━━━━━━━━━━━━━━`,
    `${statusFlag} Please settle this pending balance via UPI or Cash.`,
    `━━━━━━━━━━━━━━━━━━━━━`,
    `⚡ Recorded via FinSync · Log Split Track Analyse Grow`,
  ].join('\n');

  const link = buildWhatsAppShareUrl(messageText, phone, 'deep');
  const smsUri = buildSmsShareUrl(messageText, phone);

  return {
    messageText,
    link,
    smsUri,
  };
}
