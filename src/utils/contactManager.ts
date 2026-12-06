/**
 * Reusable Local Contact Management & Duplicate-UID Merge Utilities
 *
 * Rules enforced:
 * - Reusable local contacts shared across Individual Debts and Groups.
 * - Supports manual contacts, Contact Picker API import, and unregistered/name-only slots.
 * - Links registered users strictly through confirmed Firebase Auth UID identity.
 * - Never merges contacts solely by name or mobile number.
 * - Possible duplicate contacts require explicit user approval before merging,
 *   preserving all historical financial references and stable GroupMember IDs.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import type { Debt, Transaction } from '../types';
import { normalizeIndianMobile, sanitizePhoneDigits } from './phoneUtils';
import { syncDebtsWithTransactions } from './groupPassbookSync';
import { getDebtContactSummary } from './formatters';

export interface FinSyncContactsPluginInterface {
  isAvailable(): Promise<{ available: boolean }>;
  pickContact(): Promise<{ cancelled?: boolean; name?: string; phone?: string; email?: string; contactId?: string }>;
  pickContacts(options: { multiple: boolean; existingContactIds: string[] }): Promise<{ contacts?: Array<{ name?: string; phone?: string; email?: string; contactId?: string }> }>;
}

const FinSyncContacts = registerPlugin<FinSyncContactsPluginInterface>('FinSyncContacts');

export interface PickedPhoneContact {
  name: string;
  mobile: string;
  rawPhone?: string;
  email?: string;
  contactId?: string;
}

export interface DuplicateUidContactGroup {
  uid: string;
  contacts: Debt[];
}

export type ContactMatchReason = 'uid' | 'device' | 'email' | 'mobile' | 'name' | 'similar_name';
export interface ContactMatch { contact: Debt; reasons: ContactMatchReason[]; }
export interface DuplicateContactPair { first: Debt; second: Debt; reasons: ContactMatchReason[]; key: string; }

export const normalizeContactName = (name: string) => name.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
const normalizedEmail = (email?: string) => email?.trim().toLocaleLowerCase() || '';
function closeNames(a: string, b: string): boolean {
  if (!a || !b || Math.min(a.length, b.length) < 4) return false;
  if (a.startsWith(`${b} `) || b.startsWith(`${a} `)) return true;
  if (Math.abs(a.length - b.length) > 2) return false;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) current[j] = Math.min(
      current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length] <= 2;
}

/** Local suggestions only. Email is a hint unless the caller has established verification. */
export function findContactMatches(input: Pick<Debt, 'personName' | 'phone' | 'email' | 'linkedUid' | 'phoneContactId'>,
  contacts: readonly Debt[]): ContactMatch[] {
  const name = normalizeContactName(input.personName);
  const mobile = normalizeIndianMobile(input.phone);
  const email = normalizedEmail(input.email);
  const uid = input.linkedUid && input.linkedUid !== 'user_me' ? input.linkedUid : '';
  const order: ContactMatchReason[] = ['uid', 'device', 'email', 'mobile', 'name', 'similar_name'];
  return contacts.filter(c => !c.isArchived).map(contact => {
    const reasons: ContactMatchReason[] = [];
    if (uid && contact.linkedUid === uid) reasons.push('uid');
    if (input.phoneContactId && (contact.phoneContactId === input.phoneContactId ||
      contact.phoneContactIds?.includes(input.phoneContactId))) reasons.push('device');
    if (email && normalizedEmail(contact.email) === email && (!uid || !contact.linkedUid || contact.linkedUid === uid)) reasons.push('email');
    if (mobile && normalizeIndianMobile(contact.phone) === mobile) reasons.push('mobile');
    const otherName = normalizeContactName(contact.personName);
    if (name && otherName === name) reasons.push('name');
    else if (closeNames(name, otherName)) reasons.push('similar_name');
    return { contact, reasons };
  }).filter(m => m.reasons.length > 0 && (!uid || !m.contact.linkedUid || m.contact.linkedUid === uid))
    .sort((a, b) => order.indexOf(a.reasons[0]) - order.indexOf(b.reasons[0]));
}

export function findDuplicateContactPairs(contacts: readonly Debt[]): DuplicateContactPair[] {
  const pairs: DuplicateContactPair[] = [];
  for (let index = 0; index < contacts.length; index++) {
    const first = contacts[index];
    if (first.isArchived) continue;
    for (const match of findContactMatches(first, contacts.slice(index + 1))) {
      const second = match.contact;
      pairs.push({ first, second, reasons: match.reasons, key: [first.id, second.id].sort().join('|') });
    }
  }
  return pairs;
}

export interface MergeDuplicateUidResult {
  debts: Debt[];
  transactions: Transaction[];
  mergedCount: number;
  uid: string;
}

export function findImportedPhoneContactCandidates(phone: string | null | undefined, debts: readonly Debt[]): Debt[] {
  const normalized = normalizeIndianMobile(phone);
  if (!normalized) return [];
  return debts.filter(debt => normalizeIndianMobile(debt.phone) === normalized);
}

export function findImportedContactByStableId(contactId: string | null | undefined, debts: readonly Debt[]) {
  const id = contactId?.trim();
  if (!id) return { status: 'none' as const };
  const matches = debts.filter(debt => debt.phoneContactId === id || debt.phoneContactIds?.includes(id));
  if (matches.length === 1) return { status: 'matched' as const, contact: matches[0] };
  if (matches.length > 1) return { status: 'ambiguous' as const, contacts: matches };
  return { status: 'none' as const };
}

/** Only stable local device identifiers are sent to the native selection UI for labels. */
export function importedDeviceContactIds(debts: readonly Debt[]): string[] {
  return [...new Set(debts.flatMap(debt => [debt.phoneContactId, ...(debt.phoneContactIds ?? [])])
    .filter((id): id is string => Boolean(id?.trim())).map(id => id.trim()))];
}

export function contactDeletionBlockReason(debt: Debt, transactions: readonly Transaction[]): string | undefined {
  if ((debt.groupMemberships?.length ?? 0) > 0) {
    return 'Cannot delete this contact while it is linked to a group. Remove the member from the group first.';
  }
  if (Math.abs(getDebtContactSummary(debt, [...transactions]).netBalance) > 0.001) {
    return 'Cannot delete this contact while Individual Debt is outstanding. Settle the balance first.';
  }
  return undefined;
}

interface NavigatorWithContacts {
  contacts?: {
    select?: (
      properties: Array<'name' | 'tel' | 'email'>,
      options?: { multiple?: boolean },
    ) => Promise<Array<{ name?: string[]; tel?: string[]; email?: string[] }>>;
  };
}

export function normalizePickedContactRecord(input: {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  contactId?: string | null;
}): PickedPhoneContact | null {
  const rawName = String(input.name || '').trim();
  const rawPhone = String(input.phone || '').trim();
  const rawEmail = String(input.email || '').trim().toLowerCase();
  const normalizedMobile = normalizeIndianMobile(rawPhone) || sanitizePhoneDigits(rawPhone);
  const displayName = rawName || normalizedMobile || rawEmail;
  if (!displayName) return null;
  return {
    name: displayName,
    mobile: normalizedMobile,
    rawPhone: rawPhone || undefined,
    email: rawEmail || undefined,
    ...(input.contactId?.trim() ? { contactId: input.contactId.trim() } : {}),
  };
}

function isBrowserContactPickerSupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (typeof window !== 'undefined') {
    try {
      if (window.self !== window.top) return false;
    } catch {
      return false;
    }
  }
  const nav = navigator as unknown as NavigatorWithContacts;
  return Boolean(nav.contacts && typeof nav.contacts.select === 'function');
}

function isNativeAndroidContactsPluginAvailable(): boolean {
  try {
    return (
      Capacitor.isNativePlatform() &&
      Capacitor.getPlatform() === 'android' &&
      Capacitor.isPluginAvailable('FinSyncContacts')
    );
  } catch {
    return false;
  }
}

/**
 * Check whether the native Android contact selector or browser Contact Picker API is available.
 * Chromium requires the Web Contacts API to run in the top-level browsing context.
 */
export function isContactPickerSupported(): boolean {
  if (isNativeAndroidContactsPluginAvailable()) {
    return true;
  }
  return isBrowserContactPickerSupported();
}

/**
 * Async capability probe that also checks native Android PackageManager picker resolution.
 */
export async function checkContactPickerAvailability(): Promise<boolean> {
  if (isNativeAndroidContactsPluginAvailable()) {
    try {
      const res = await FinSyncContacts.isAvailable();
      return Boolean(res?.available);
    } catch {
      return isBrowserContactPickerSupported();
    }
  }
  return isBrowserContactPickerSupported();
}

/**
 * Launch the local Android directory selector for multiple contacts, with ACTION_PICK
 * fallback when permission is denied, or the browser Contact Picker API.
 */
export async function pickPhoneContacts(
  options: { multiple?: boolean; existingContactIds?: string[] } = { multiple: true },
): Promise<PickedPhoneContact[]> {
  if (isNativeAndroidContactsPluginAvailable()) {
    try {
      const availability = await FinSyncContacts.isAvailable().catch(() => ({ available: true }));
      if (availability && availability.available === false) {
        if (!isBrowserContactPickerSupported()) {
          throw new Error(
            'No system contact picker is available on this device. Enter the contact details manually.',
          );
        }
      } else {
        const batch = await FinSyncContacts.pickContacts({ multiple: options.multiple !== false,
          existingContactIds: options.existingContactIds ?? [] });
        return (batch.contacts ?? []).map(normalizePickedContactRecord)
          .filter((item): item is PickedPhoneContact => item !== null);
      }
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (/unavailable|no compatible system contacts picker/i.test(msg)) {
        throw new Error(
          'No system contact picker is available on this device. Enter the contact details manually.',
        );
      }
      throw new Error(
        msg || 'Unable to import from phone contacts. Enter the contact details manually.',
      );
    }
  }

  if (!isBrowserContactPickerSupported()) {
    throw new Error(
      'Phone contact picker is unavailable in this preview frame or browser. Add the contact details manually.',
    );
  }
  const nav = navigator as unknown as NavigatorWithContacts;
  let selected: Array<{ name?: string[]; tel?: string[]; email?: string[] }>;
  try {
    selected = await nav.contacts!.select!(['name', 'tel', 'email'], {
      multiple: options.multiple ?? true,
    });
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (err?.name === 'InvalidStateError' || /top frame/i.test(msg)) {
      throw new Error(
        'Phone contact picker requires a top-level browser tab or installed app. Enter contact details manually instead.',
      );
    }
    if (err?.name === 'AbortError') {
      return [];
    }
    throw new Error('Unable to open phone contacts on this device. Add the contact details manually.');
  }
  if (!Array.isArray(selected) || selected.length === 0) {
    return [];
  }

  const results: PickedPhoneContact[] = [];
  for (const entry of selected) {
    const normalized = normalizePickedContactRecord({
      name: Array.isArray(entry.name) ? entry.name[0] : '',
      phone: Array.isArray(entry.tel) ? entry.tel[0] : '',
      email: Array.isArray(entry.email) ? entry.email[0] : '',
    });
    if (normalized) {
      results.push(normalized);
    }
  }
  return results;
}

/**
 * Identify duplicate local contacts that share the exact same confirmed Firebase UID.
 * Never groups contacts solely by display name or mobile number.
 */
export function findDuplicateUidContactGroups(debts: readonly Debt[]): DuplicateUidContactGroup[] {
  const byUid = new Map<string, Debt[]>();
  for (const debt of debts) {
    if (!debt || debt.isArchived) continue;
    const uid = typeof debt.linkedUid === 'string' ? debt.linkedUid.trim() : '';
    if (!uid || uid === 'user_me') continue;
    const existing = byUid.get(uid);
    if (existing) {
      existing.push(debt);
    } else {
      byUid.set(uid, [debt]);
    }
  }

  const duplicates: DuplicateUidContactGroup[] = [];
  for (const [uid, contacts] of byUid.entries()) {
    if (contacts.length >= 2) {
      duplicates.push({ uid, contacts });
    }
  }
  return duplicates;
}

/**
 * Merge explicitly user-approved duplicate local contacts sharing the exact same confirmed UID.
 * - Repoints Debt transactions from sourceDebtIds -> targetDebtId without altering group Member.ids
 *   or group transaction provenance fields (groupId, groupExpenseId, groupSettlementId, groupPostingKey).
 * - Recalculates Debt balances deterministically from the merged ledger.
 */
export function mergeDuplicateUidDebtContacts(params: {
  debts: readonly Debt[];
  transactions: readonly Transaction[];
  targetDebtId: string;
  sourceDebtIds: readonly string[];
}): MergeDuplicateUidResult {
  return mergeApprovedDebtContacts(params, true);
}

export function mergeApprovedDebtContacts(params: {
  debts: readonly Debt[];
  transactions: readonly Transaction[];
  targetDebtId: string;
  sourceDebtIds: readonly string[];
  protectedMemberIds?: readonly string[];
}, requireMatchingUid = false): MergeDuplicateUidResult {
  const { debts, transactions, targetDebtId, sourceDebtIds } = params;
  const targetDebt = debts.find((d) => d.id === targetDebtId);
  if (!targetDebt) {
    throw new Error('Selected primary contact was not found.');
  }

  const targetUid = typeof targetDebt.linkedUid === 'string' ? targetDebt.linkedUid.trim() : '';
  if (requireMatchingUid && (!targetUid || targetUid === 'user_me')) {
    throw new Error('Contacts can only be merged when both share a confirmed Firebase UID.');
  }

  const uniqueSourceIds = Array.from(new Set(sourceDebtIds.filter((id) => id && id !== targetDebtId)));
  if (uniqueSourceIds.some(id => params.protectedMemberIds?.includes(id))) {
    throw new Error('This contact ID is still used as a historical group member. Its ledger cannot be merged safely.');
  }
  if (uniqueSourceIds.length === 0) {
    return {
      debts: [...debts],
      transactions: [...transactions],
      mergedCount: 0,
      uid: targetUid,
    };
  }

  const sourceContacts = uniqueSourceIds.map((id) => {
    const found = debts.find((d) => d.id === id);
    if (!found) {
      throw new Error(`Duplicate contact "${id}" could not be found.`);
    }
    const foundUid = typeof found.linkedUid === 'string' ? found.linkedUid.trim() : '';
    if ((requireMatchingUid && (!foundUid || foundUid !== targetUid)) ||
      (foundUid && targetUid && foundUid !== targetUid)) {
      throw new Error(
        `Refusing to merge "${found.personName}" into "${targetDebt.personName}": confirmed Firebase UID does not match.`,
      );
    }
    return found;
  });
  const boundUids = new Set([targetDebt, ...sourceContacts].map(contact => contact.linkedUid)
    .filter((uid): uid is string => Boolean(uid && uid !== 'user_me')));
  if (boundUids.size > 1) throw new Error('Contacts with different confirmed Firebase UIDs cannot be merged.');

  // A member slot is a financial identity. Never collapse two different slots
  // from one group, even if their local contacts carry the same account UID.

  const combinedSlots = new Map<string, { groupId: string; memberId: string }>();
  for (const debt of [targetDebt, ...sourceContacts]) {
    for (const slot of debt.groupMemberships ?? []) {
      const existing = combinedSlots.get(slot.groupId);
      if (existing && existing.memberId !== slot.memberId) {
        throw new Error(`Cannot merge contacts assigned to different member slots in the same group (${slot.groupId}).`);
      }
      combinedSlots.set(slot.groupId, slot);
    }
  }

  const sourceIdSet = new Set(uniqueSourceIds);
  const combined = [targetDebt, ...sourceContacts];
  const historyById = new Map<string, NonNullable<Debt['closedGroupHistory']>[number]>();
  for (const entry of combined.flatMap(contact => contact.closedGroupHistory ?? [])) {
    const existing = historyById.get(entry.id);
    if (existing && JSON.stringify(existing) !== JSON.stringify(entry)) {
      throw new Error(`Closed-group history ${entry.id} conflicts between contacts.`);
    }
    historyById.set(entry.id, entry);
  }
  const openingBalancePaise = combined.some(debt => debt.openingBalancePaise !== undefined ||
    !transactions.some(tx => tx.debtId === debt.id))
    ? combined.reduce((sum, debt) => sum + (debt.openingBalancePaise ??
      (transactions.some(tx => tx.debtId === debt.id) ? 0 : Math.round(getDebtContactSummary(debt, [], []).netBalance * 100))), 0)
    : undefined;

  // Merge non-financial profile metadata conservatively into primary contact
  let mergedPhone = targetDebt.phone;
  let mergedEmail = targetDebt.email;
  const noteParts = [targetDebt.notes?.trim()].filter(Boolean) as string[];
  for (const src of sourceContacts) {
    if (!mergedPhone && src.phone) mergedPhone = src.phone;
    if (!mergedEmail && src.email) mergedEmail = src.email;
    const srcNote = src.notes?.trim();
    if (srcNote && !noteParts.includes(srcNote)) {
      noteParts.push(srcNote);
    }
  }

  const updatedTransactions = transactions.map((tx) =>
    tx.debtId && sourceIdSet.has(tx.debtId)
      ? { ...tx, debtId: targetDebtId }
      : tx,
  );

  const remainingDebts = debts
    .filter((d) => !sourceIdSet.has(d.id))
    .map((d) =>
      d.id === targetDebtId
        ? {
            ...d,
            phone: mergedPhone,
            email: mergedEmail,
            linkedUid: targetUid || sourceContacts.find(src => src.linkedUid && src.linkedUid !== 'user_me')?.linkedUid,
            groupMemberships: [...combinedSlots.values()],
            closedGroupHistory: [...historyById.values()],
            phoneContactId: d.phoneContactId || sourceContacts.find(src => src.phoneContactId)?.phoneContactId,
            phoneContactIds: [...new Set(combined.flatMap(contact =>
              [contact.phoneContactId, ...(contact.phoneContactIds ?? [])].filter((id): id is string => Boolean(id))))],
            ...(openingBalancePaise !== undefined ? { openingBalancePaise } : {}),
            notes: noteParts.length > 0 ? noteParts.join(' · ') : d.notes,
          }
        : d,
    );

  const touched = new Set<string>([targetDebtId]);
  const recalculatedDebts = syncDebtsWithTransactions(
    remainingDebts,
    updatedTransactions,
    [...transactions],
    touched,
  );

  return {
    debts: recalculatedDebts,
    transactions: updatedTransactions,
    mergedCount: sourceContacts.length,
    uid: targetUid,
  };
}
