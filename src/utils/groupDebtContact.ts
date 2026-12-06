import type { Debt } from '../types';

interface ContactMember {
  memberId: string;
  uid?: string | null;
  status?: string;
}

const confirmedUid = (uid?: string | null) => uid && uid !== 'user_me' ? uid : undefined;

export function resolveGroupDebtContact(groupId: string, member: ContactMember, debts: readonly Debt[]) {
  const uid = member.status && member.status !== 'active' && member.status !== 'left' && member.status !== 'removed'
    ? undefined : confirmedUid(member.uid);
  const slotId = `group_contact_${JSON.stringify(['slot', groupId, member.memberId])}`;
  const fallbackId = uid ? `group_contact_${JSON.stringify(['uid', uid])}` : slotId;
  const matches = uid ? debts.filter(debt => debt.linkedUid === uid) : [];
  const associated = debts.find(debt =>
    (debt.groupMemberships?.some(slot => slot.groupId === groupId && slot.memberId === member.memberId) ||
      debt.id === member.memberId || debt.id === slotId) &&
    (!uid || !debt.linkedUid || debt.linkedUid === uid));
  // A confirmed account binding is stronger than a legacy slot association. When
  // two local records have the same UID, retain the slot association until the
  // user reviews a safe merge instead of silently moving its financial history.
  const contact = matches.length === 1 ? matches[0] : associated;
  return { id: contact?.id ?? fallbackId, contact, uid, ambiguous: !associated && matches.length > 1 };
}

export function linkGroupMember(debt: Debt, groupId: string, memberId: string): Debt {
  if (debt.groupMemberships?.some(slot => slot.groupId === groupId && slot.memberId === memberId)) return debt;
  return { ...debt, groupMemberships: [...(debt.groupMemberships ?? []), { groupId, memberId }] };
}

export function getGroupContactMemberId(debt: Debt, groupId: string): string | undefined {
  return debt.groupMemberships?.find(slot => slot.groupId === groupId)?.memberId;
}

interface DirectoryMember extends ContactMember {
  displayName: string;
  joinedAt: number;
  email?: string | null;
  phone?: string | null;
}

export function reconcileGroupContacts(debts: Debt[], groupId: string, members: readonly DirectoryMember[], selfMemberId: string): Debt[] {
  let next = debts;
  for (const member of members) {
    if (member.memberId === selfMemberId || member.uid === 'user_me' ||
        member.status === 'left' || member.status === 'removed') continue;
    const { id, contact, uid } = resolveGroupDebtContact(groupId, member, next);
    const linkedUid = uid && !next.some(debt => debt.id !== id && debt.linkedUid === uid) ? uid : undefined;
    const staleSlot = (debt: Debt) => debt.id !== id && debt.groupMemberships?.some(slot =>
      slot.groupId === groupId && slot.memberId === member.memberId);
    const linked = contact && linkGroupMember(contact, groupId, member.memberId);
    if (linked && linked === contact && (!linkedUid || linkedUid === contact.linkedUid) && !next.some(staleSlot)) continue;
    next = next.map(debt => {
      if (linked && debt.id === id) return linkedUid ? { ...linked, linkedUid } : linked;
      if (!staleSlot(debt)) return debt;
      return { ...debt, groupMemberships: debt.groupMemberships?.filter(slot =>
        slot.groupId !== groupId || slot.memberId !== member.memberId) };
    });
    if (!contact) {
      // A conflicting legacy UID may already occupy the UID fallback ID.
      const occupied = next.some(debt => debt.id === id);
      const newId = occupied ? `group_contact_${JSON.stringify(['slot', groupId, member.memberId])}` : id;
      if (next.some(debt => debt.id === newId)) continue;
      next = [...next, linkGroupMember({
        id: newId, personName: member.displayName || 'Member',
        phone: member.phone || undefined, email: member.email || undefined,
        linkedUid, contactSource: 'group_slot', type: 'lent', principalAmount: 0, currentBalance: 0,
        status: 'settled', createdAt: new Date(member.joinedAt || 0).toISOString(),
      }, groupId, member.memberId)];
    }
  }
  return next;
}
