import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Debt, Transaction } from '../types';
import { getDebtContactSummary } from './formatters';
import {
  findDuplicateUidContactGroups,
  mergeApprovedDebtContacts,
  findImportedContactByStableId,
  findImportedPhoneContactCandidates,
  importedDeviceContactIds,
  findContactMatches,
  contactDeletionBlockReason,
  mergeDuplicateUidDebtContacts,
  normalizePickedContactRecord,
  pickPhoneContacts,
} from './contactManager';

describe('contactManager — UID-only contact deduplication & explicit-approval merging', () => {
  it('passes stable device IDs and merge aliases to the native import selector once', () => {
    const contacts = [
      { phoneContactId: 'android:device:1', phoneContactIds: ['android:device:1', 'android:device:old'] },
      { phoneContactId: 'android:device:2', phoneContactIds: [' ', 'android:device:old'] },
    ] as Debt[];
    assert.deepEqual(importedDeviceContactIds(contacts),
      ['android:device:1', 'android:device:old', 'android:device:2']);
  });
  it('suggests normalized and similar names without treating a shared mobile as identity', () => {
    const contacts = [
      { id: 'one', personName: 'Keshav', phone: '9876543210', linkedUid: 'uid-one' },
      { id: 'two', personName: 'Abhishek Singh', phone: '9123456789', linkedUid: 'uid-two' },
    ] as Debt[];
    assert.equal(findContactMatches({ personName: '  KESHAV  ' }, contacts)[0].reasons[0], 'name');
    assert.equal(findContactMatches({ personName: 'Abhishek' }, contacts)[0].reasons[0], 'similar_name');
    assert.deepEqual(findContactMatches({ personName: 'Other', phone: '+91 98765 43210', linkedUid: 'uid-other' }, contacts), []);
    assert.equal(findContactMatches({ personName: 'Other', phone: '9876543210' }, contacts)[0].reasons[0], 'mobile');
  });

  it('merges separate group slots for one UID while preserving no-transaction opening balances and history', () => {
    const base = { principalAmount: 0, status: 'active' as const, createdAt: '2026-01-01' };
    const debts: Debt[] = [
      { ...base, id: 'goa', personName: 'Abhishek', linkedUid: 'same', type: 'lent', currentBalance: 750,
        phoneContactId: 'android:first',
        groupMemberships: [{ groupId: 'goa', memberId: 'm1' }], closedGroupHistory: [{ id: 'past', groupId: 'old' } as any] },
      { ...base, id: 'office', personName: 'Abhishek Singh', linkedUid: 'same', type: 'borrowed', currentBalance: 50,
        phoneContactId: 'android:second',
        groupMemberships: [{ groupId: 'office', memberId: 'm2' }] },
    ];
    const result = mergeDuplicateUidDebtContacts({ debts, transactions: [], targetDebtId: 'goa', sourceDebtIds: ['office'] });
    assert.equal(result.debts.length, 1);
    assert.equal(getDebtContactSummary(result.debts[0], []).netBalance, 700);
    assert.equal(result.debts[0].groupMemberships?.length, 2);
    assert.equal(findImportedContactByStableId('android:second', result.debts).status, 'matched');
    assert.deepEqual(result.debts[0].closedGroupHistory?.map(h => h.id), ['past']);
    const restored = JSON.parse(JSON.stringify(result)) as typeof result;
    assert.equal(getDebtContactSummary(restored.debts[0], restored.transactions).netBalance, 700);
    assert.deepEqual(restored.debts[0].groupMemberships?.map(slot => slot.memberId), ['m1', 'm2']);
    assert.equal(mergeDuplicateUidDebtContacts({ debts: result.debts, transactions: result.transactions,
      targetDebtId: 'goa', sourceDebtIds: [] }).mergedCount, 0);
    assert.throws(() => mergeDuplicateUidDebtContacts({ debts: [debts[0], { ...debts[1], groupMemberships: [{ groupId: 'goa', memberId: 'm2' }] }],
      transactions: [], targetDebtId: 'goa', sourceDebtIds: ['office'] }), /different member slots/);
  });
  it('reuses only a stable imported identity and offers phone matches as user-selected candidates', () => {
    const contacts: Debt[] = [
      { id: 'same-person', personName: 'Alex', phone: '9876543210', phoneContactId: 'android:12', type: 'lent',
        principalAmount: 500, currentBalance: 500, status: 'active', createdAt: '2026-01-01' },
      { id: 'other-person', personName: 'Alex', phone: '9876543210', type: 'lent', principalAmount: 0,
        currentBalance: 0, status: 'settled', createdAt: '2026-01-02' },
    ];
    assert.equal(findImportedContactByStableId('android:12', contacts).status, 'matched');
    assert.equal(findImportedContactByStableId('android:alias', [{ ...contacts[0], phoneContactIds: ['android:alias'] }]).status, 'matched');
    assert.equal(findImportedContactByStableId('android:missing', contacts).status, 'none');
    assert.deepEqual(findImportedPhoneContactCandidates('+91 98765 43210', contacts).map(row => row.id),
      ['same-person', 'other-person']);
  });

  it('blocks deletion of live group-linked contacts and outstanding debt, but permits settled unlinked contacts with closed history', () => {
    const empty: Transaction[] = [];
    const contact: Debt = { id: 'contact', personName: 'Contact', type: 'lent', principalAmount: 0,
      currentBalance: 0, status: 'settled', createdAt: '2026-01-01' };
    assert.equal(contactDeletionBlockReason({ ...contact, groupMemberships: [{ groupId: 'g', memberId: 'm' }] }, empty)?.includes('linked to a group'), true);
    assert.equal(contactDeletionBlockReason({ ...contact, closedGroupHistory: [{ id: 'h' } as any] }, empty), undefined);
    assert.equal(contactDeletionBlockReason({ ...contact, currentBalance: 250, principalAmount: 250, status: 'active' }, empty)?.includes('outstanding'), true);
    assert.equal(contactDeletionBlockReason(contact, empty), undefined);
  });
  it('never groups duplicate contacts solely by identical name or mobile number', () => {
    const contacts: Debt[] = [
      {
        id: 'd_1',
        personName: 'Amit',
        phone: '9876543210',
        type: 'lent',
        principalAmount: 500,
        currentBalance: 500,
        status: 'active',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'd_2',
        personName: 'Amit',
        phone: '9876543210',
        linkedUid: 'u_amit_2',
        type: 'borrowed',
        principalAmount: 200,
        currentBalance: 200,
        status: 'active',
        createdAt: '2026-01-02T00:00:00.000Z',
      },
      {
        id: 'd_3',
        personName: 'Amit (Unverified)',
        phone: '9876543210',
        type: 'lent',
        principalAmount: 100,
        currentBalance: 100,
        status: 'active',
        createdAt: '2026-01-03T00:00:00.000Z',
      },
    ];

    assert.deepEqual(findDuplicateUidContactGroups(contacts), []);
  });

  it('merges explicitly approved duplicate contacts sharing a confirmed UID while preserving group provenance', () => {
    const debts: Debt[] = [
      {
        id: 'd_primary',
        personName: 'Karan',
        linkedUid: 'u_karan',
        email: 'karan@gmail.com',
        type: 'lent',
        principalAmount: 1000,
        currentBalance: 1000,
        status: 'active',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'd_dup',
        personName: 'Karan Old',
        linkedUid: 'u_karan',
        phone: '9822233344',
        type: 'lent',
        principalAmount: 400,
        currentBalance: 400,
        status: 'active',
        createdAt: '2026-01-05T00:00:00.000Z',
      },
    ];
    const transactions: Transaction[] = [
      {
        id: 'tx_1',
        date: '2026-01-01',
        amount: 1000,
        type: 'transfer',
        fromAccountId: 'acc_bank',
        fromAccountName: 'Bank',
        debtId: 'd_primary',
        debtActionType: 'lent',
        note: 'Personal',
        tags: [],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'tx_2',
        date: '2026-01-05',
        amount: 400,
        type: 'transfer',
        fromAccountId: 'acc_bank',
        fromAccountName: 'Bank',
        debtId: 'd_dup',
        debtActionType: 'lent',
        groupId: 'grp_1',
        groupExpenseId: 'exp_1',
        note: 'Goa Dinner',
        tags: ['GroupExpense'],
        createdAt: '2026-01-05T00:00:00.000Z',
      },
    ];

    const groups = findDuplicateUidContactGroups(debts);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].uid, 'u_karan');

    const merged = mergeDuplicateUidDebtContacts({
      debts,
      transactions,
      targetDebtId: 'd_primary',
      sourceDebtIds: ['d_dup'],
    });

    assert.equal(merged.mergedCount, 1);
    assert.equal(merged.debts.length, 1);
    assert.equal(merged.debts[0].id, 'd_primary');
    assert.equal(merged.debts[0].phone, '9822233344');
    assert.equal(merged.debts[0].currentBalance, 1400);
    assert.equal(merged.transactions[1].debtId, 'd_primary');
    assert.equal(merged.transactions[1].groupId, 'grp_1');
    assert.equal(merged.transactions[1].groupExpenseId, 'exp_1');
  });

  it('refuses to merge contacts whose confirmed UIDs do not match', () => {
    const debts: Debt[] = [
      {
        id: 'd_1',
        personName: 'Neha',
        phone: '9876543210',
        linkedUid: 'u_neha_1',
        type: 'lent',
        principalAmount: 0,
        currentBalance: 0,
        status: 'settled',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'd_2',
        personName: 'Neha',
        phone: '9876543210',
        type: 'lent',
        principalAmount: 0,
        currentBalance: 0,
        status: 'settled',
        createdAt: '2026-01-02T00:00:00.000Z',
      },
    ];

    assert.throws(
      () =>
        mergeDuplicateUidDebtContacts({
          debts,
          transactions: [],
          targetDebtId: 'd_1',
          sourceDebtIds: ['d_2'],
        }),
      /confirmed Firebase UID does not match/i,
    );
  });

  it('requires approval for name matches and blocks conflicting UIDs and historical member IDs', () => {
    const base = { personName: 'Same Name', type: 'lent' as const, principalAmount: 0,
      currentBalance: 0, status: 'settled' as const, createdAt: '2026-01-01' };
    const contacts: Debt[] = [{ ...base, id: 'a', linkedUid: 'uid-a' }, { ...base, id: 'b', linkedUid: 'uid-b' }];
    assert.throws(() => mergeApprovedDebtContacts({ debts: contacts, transactions: [], targetDebtId: 'a',
      sourceDebtIds: ['b'] }), /confirmed Firebase UID does not match/i);
    assert.throws(() => mergeApprovedDebtContacts({ debts: [contacts[0], { ...contacts[1], linkedUid: undefined }],
      transactions: [], targetDebtId: 'a', sourceDebtIds: ['b'], protectedMemberIds: ['b'] }), /historical group member/i);
    const result = mergeApprovedDebtContacts({ debts: [contacts[0], { ...contacts[1], linkedUid: undefined }],
      transactions: [], targetDebtId: 'a', sourceDebtIds: ['b'] });
    assert.equal(result.debts.length, 1);
    assert.equal(result.debts[0].linkedUid, 'uid-a');
  });

  it('normalizes imported Indian mobile numbers and falls back safely on missing fields', () => {
    assert.deepEqual(
      normalizePickedContactRecord({ name: '  Rohan Sharma ', phone: '+91 98765-43210' }),
      {
        name: 'Rohan Sharma',
        mobile: '9876543210',
        rawPhone: '+91 98765-43210',
        email: undefined,
      },
    );
    assert.equal(normalizePickedContactRecord({ name: 'Rohan', phone: '9876543210', contactId: '42' })?.contactId, '42');

    assert.deepEqual(
      normalizePickedContactRecord({ name: '', phone: '09811122334' }),
      {
        name: '9811122334',
        mobile: '9811122334',
        rawPhone: '09811122334',
        email: undefined,
      },
    );

    assert.equal(normalizePickedContactRecord({ name: '   ', phone: '  ', email: '' }), null);
  });

  it('handles picker cancellation gracefully and rejects clearly when unavailable', async () => {
    const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const prevWindow = (globalThis as any).window;
    const setNav = (val: any) => {
      Object.defineProperty(globalThis, 'navigator', {
        value: val,
        configurable: true,
        writable: true,
      });
    };

    try {
      const mockWin: any = {};
      mockWin.self = mockWin;
      mockWin.top = mockWin;
      (globalThis as any).window = mockWin;

      // 1. User cancels in browser Contact Picker -> returns empty array
      setNav({
        contacts: {
          select: async () => [],
        },
      });
      const cancelled = await pickPhoneContacts({ multiple: false });
      assert.deepEqual(cancelled, []);

      // 2. AbortError -> also resolves cleanly to empty array
      setNav({
        contacts: {
          select: async () => {
            const err: any = new Error('User cancelled');
            err.name = 'AbortError';
            throw err;
          },
        },
      });
      const aborted = await pickPhoneContacts({ multiple: false });
      assert.deepEqual(aborted, []);

      // 3. Unsupported environment -> throws descriptive manual-entry fallback message
      setNav({});
      await assert.rejects(
        () => pickPhoneContacts({ multiple: false }),
        /manually/i,
      );
    } finally {
      if (prevNavDesc) {
        Object.defineProperty(globalThis, 'navigator', prevNavDesc);
      }
      (globalThis as any).window = prevWindow;
    }
  });
});
