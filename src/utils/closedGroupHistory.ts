import type { ClosedGroupHistoryEntry, Debt } from '../types';
import type { GroupMember, SharedExpense, SharedGroup, SettlementRecord } from '../types/groupExpense';
import { calculateSimplifiedSettlements } from './groupBalanceEngine';
import { resolveGroupDebtContact } from './groupDebtContact';

export function buildClosedGroupHistory(params: {
  group: SharedGroup; members: readonly GroupMember[]; expenses: readonly SharedExpense[];
  settlements: readonly SettlementRecord[]; selfMemberId: string;
}): ClosedGroupHistoryEntry[] {
  const { group, members, expenses, settlements, selfMemberId } = params;
  const memberById = new Map(members.map(member => [member.memberId, member]));
  const entries: ClosedGroupHistoryEntry[] = [];
  for (const expense of expenses) {
    if (expense.isDeleted) continue;
    const net = new Map<string, { uid: string; displayName: string; netBalancePaise: number }>();
    for (const payer of expense.payers) {
      const previous = net.get(payer.uid);
      net.set(payer.uid, { uid: payer.uid, displayName: payer.displayName || previous?.displayName || 'Member',
        netBalancePaise: (previous?.netBalancePaise ?? 0) + payer.amountPaise });
    }
    for (const split of expense.splits) {
      const previous = net.get(split.uid);
      net.set(split.uid, { uid: split.uid, displayName: split.displayName || previous?.displayName || 'Member',
        netBalancePaise: (previous?.netBalancePaise ?? 0) - split.amountPaise });
    }
    for (const edge of calculateSimplifiedSettlements([...net.values()])) {
      const isOwed = edge.toUID === selfMemberId;
      const isOwing = edge.fromUID === selfMemberId;
      if (!isOwed && !isOwing) continue;
      const memberId = isOwed ? edge.fromUID : edge.toUID;
      const member = memberById.get(memberId);
      if (!member) continue;
      entries.push({ id: JSON.stringify([group.id, expense.id, memberId, 'expense']), groupId: group.id,
        groupName: group.name, sourceEntityId: expense.id, kind: 'expense', date: expense.date,
        description: expense.description?.trim() || expense.title, amountPaise: edge.amountPaise,
        direction: isOwed ? 'owes_you' : 'you_owe', selfMemberId, contactMemberId: memberId,
        contactUid: member.uid, contactName: member.displayName || 'Member',
        memberIds: [...new Set([...expense.payers.map(row => row.uid), ...expense.splits.map(row => row.uid)])],
        memberNames: [...new Set([...expense.payers.map(row => row.displayName), ...expense.splits.map(row => row.displayName)])] });
    }
  }
  for (const settlement of settlements) {
    if (settlement.status !== 'confirmed' ||
        (settlement.payerUID !== selfMemberId && settlement.receiverUID !== selfMemberId)) continue;
    const memberId = settlement.payerUID === selfMemberId ? settlement.receiverUID : settlement.payerUID;
    const member = memberById.get(memberId);
    if (!member) continue;
    entries.push({ id: JSON.stringify([group.id, settlement.id, memberId, 'settlement']), groupId: group.id,
      groupName: group.name, sourceEntityId: settlement.id, kind: 'settlement',
      date: settlement.date || new Date(settlement.createdAt || 0).toISOString().slice(0, 10),
      description: settlement.note?.trim() || (settlement.payerUID === selfMemberId ? 'Settlement paid' : 'Settlement received'),
      amountPaise: settlement.amountPaise,
      direction: settlement.payerUID === selfMemberId ? 'you_paid' : 'you_received', selfMemberId,
      contactMemberId: memberId, contactUid: member.uid, contactName: member.displayName || 'Member',
      memberIds: [settlement.payerUID, settlement.receiverUID], memberNames: [settlement.payerName, settlement.receiverName] });
  }
  return entries;
}

export function archiveClosedGroupHistory(debts: readonly Debt[], entries: readonly ClosedGroupHistoryEntry[]): Debt[] {
  if (!entries.length) return debts as Debt[];
  let next = [...debts];
  for (const entry of entries) {
    const resolved = resolveGroupDebtContact(entry.groupId,
      { memberId: entry.contactMemberId, uid: entry.contactUid }, next);
    let index = next.findIndex(debt => debt.id === resolved.id);
    if (index < 0) {
      next.push({ id: resolved.id, personName: entry.contactName, ...(resolved.uid ? { linkedUid: resolved.uid } : {}),
        contactSource: 'group_slot', type: 'lent', principalAmount: 0, currentBalance: 0,
        status: 'settled', createdAt: '' });
      index = next.length - 1;
    }
    const contact = next[index];
    const existing = contact.closedGroupHistory ?? [];
    if (existing.some(item => item.id === entry.id)) continue;
    next[index] = { ...contact,
      groupMemberships: contact.groupMemberships?.filter(slot => slot.groupId !== entry.groupId),
      closedGroupHistory: [...existing, { ...entry }] };
  }
  return next;
}