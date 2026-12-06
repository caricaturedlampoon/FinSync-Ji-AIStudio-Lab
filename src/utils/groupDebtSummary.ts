import type { Debt, Transaction } from '../types';
import { getDebtContactSummary } from './formatters';
import { resolveGroupDebtContact } from './groupDebtContact';
import type {
  GroupMember,
  SettlementRecord,
  SharedExpense,
  SharedGroup,
} from '../types/groupExpense';
import {
  calculateSimplifiedSettlements,
  computeGroupBalanceSummary,
} from './groupBalanceEngine';

export type DerivedSummaryEntryKind =
  | 'expense_obligation'
  | 'settlement_net'
  | 'simplification_adjustment';

export interface DerivedGroupSummaryEntry {
  kind: DerivedSummaryEntryKind;
  label: string;
  /** Signed paise from self's perspective: + means counterparty owes self, - means self owes counterparty. */
  amountPaise: number;
  detail?: string;
}

interface GroupExpenseObligation {
  id: string;
  title: string;
  date: string;
  amountPaise: number;
}

export interface GroupCounterpartyObligationSummary {
  groupId: string;
  groupName: string;
  selfMemberId: string;
  counterpartyMemberId: string;
  counterpartyName: string;
  counterpartyUid: string | null;
  counterpartyStatus: string;
  contactId: string;
  /** Individual Debt ID matched by verified UID or explicit group member slot. */
  matchedDebtId?: string;
  /** Direct pairwise net from consolidated non-deleted expenses (+ counterparty owes self, - self owes counterparty). */
  consolidatedExpensePaise: number;
  expenseObligations: GroupExpenseObligation[];
  /** Direct pairwise net from confirmed settlements (+ self paid counterparty, - self received from counterparty). */
  consolidatedSettlementPaise: number;
  /** Local derived adjustment when multilateral payments or indirect simplification shift counterparties/amounts. */
  simplificationAdjustmentPaise: number;
  /** Authoritative simplified outstanding net between self and counterparty (+ owes you, - you owe). */
  simplifiedNetPaise: number;
  /** Direct settlement cap permitted between self and counterparty by validateDirectSettlement. */
  maxDirectSettlementPaise: number;
  /** Preferred 2 derived summary rows (+ optional simplification adjustment row ONLY when adjustment !== 0). */
  entries: DerivedGroupSummaryEntry[];
  direction: 'owes_you' | 'you_owe' | 'settled';
}

export interface GroupDerivedDebtOverview {
  groupId: string;
  groupName: string;
  selfMemberId: string;
  isReconciled: boolean;
  selfNetBalancePaise: number;
  counterparties: GroupCounterpartyObligationSummary[];
  confirmedSettlements: SettlementRecord[];
}

export interface DerivedGroupLedgerInput {
  group: SharedGroup;
  members: GroupMember[];
  expenses: SharedExpense[];
  settlements: SettlementRecord[];
  selfMemberId: string;
}

/**
 * Matches a group member strictly to a local Individual Debt contact using verified Firebase UID only.
 * Never merges by display name, phone number, or email alone.
 */
export function matchUidConfirmedDebtContact(
  memberUid: string | null | undefined,
  debts: ReadonlyArray<Debt>,
): Debt | undefined {
  if (!memberUid || memberUid === 'user_me') return undefined;
  return debts.find(d => Boolean(d.linkedUid) && d.linkedUid === memberUid);
}

/**
 * Computes derived consolidated group debt summaries for one group without creating synthetic
 * Debt records, Personal Bank/Cash movements, or Firestore writes.
 *
 * Uses the integer-paise group balance and simplification engine (`computeGroupBalanceSummary`
 * and `calculateSimplifiedSettlements`) and preserves separate per-group obligations.
 */
export function deriveGroupDebtOverview(
  input: DerivedGroupLedgerInput,
  debts: ReadonlyArray<Debt> = [],
): GroupDerivedDebtOverview {
  const { group, members, expenses, settlements, selfMemberId } = input;
  const activeExpenses = expenses.filter(e => !e.isDeleted);
  const confirmedSettlements = settlements.filter(s => s.status === 'confirmed');
  const memberIds = members.map(m => m.memberId);

  const summary = computeGroupBalanceSummary(
    group.id,
    memberIds,
    members,
    activeExpenses,
    settlements,
  );

  // Accumulate exact direct pairwise expense obligations using each expense's own net payer-split balances.
  const directExpenseByCounterparty = new Map<string, GroupExpenseObligation[]>();
  for (const exp of activeExpenses) {
    const netByMember = new Map<string, { uid: string; displayName: string; netBalancePaise: number }>();
    for (const payer of exp.payers) {
      const prev = netByMember.get(payer.uid);
      netByMember.set(payer.uid, {
        uid: payer.uid,
        displayName: payer.displayName || prev?.displayName || 'Member',
        netBalancePaise: (prev?.netBalancePaise ?? 0) + payer.amountPaise,
      });
    }
    for (const split of exp.splits) {
      const prev = netByMember.get(split.uid);
      netByMember.set(split.uid, {
        uid: split.uid,
        displayName: split.displayName || prev?.displayName || 'Member',
        netBalancePaise: (prev?.netBalancePaise ?? 0) - split.amountPaise,
      });
    }
    const pairwiseTransfers = calculateSimplifiedSettlements([...netByMember.values()]);
    for (const edge of pairwiseTransfers) {
      const receives = edge.toUID === selfMemberId;
      const pays = edge.fromUID === selfMemberId;
      if (!receives && !pays) continue;
      const counterpartyId = receives ? edge.fromUID : edge.toUID;
      const obligations = directExpenseByCounterparty.get(counterpartyId) ?? [];
      obligations.push({ id: exp.id, title: exp.title, date: exp.date, amountPaise: receives ? edge.amountPaise : -edge.amountPaise });
      directExpenseByCounterparty.set(counterpartyId, obligations);
    }
  }

  // Accumulate exact direct pairwise confirmed settlements between self and each counterparty.
  // +amountPaise when self pays counterparty (offsets a negative expense owe),
  // -amountPaise when self receives from counterparty (offsets a positive expense receivable).
  const directSettlementByCounterparty = new Map<string, number>();
  for (const s of confirmedSettlements) {
    if (s.payerUID === selfMemberId && s.receiverUID !== selfMemberId) {
      directSettlementByCounterparty.set(
        s.receiverUID,
        (directSettlementByCounterparty.get(s.receiverUID) ?? 0) + s.amountPaise,
      );
    } else if (s.receiverUID === selfMemberId && s.payerUID !== selfMemberId) {
      directSettlementByCounterparty.set(
        s.payerUID,
        (directSettlementByCounterparty.get(s.payerUID) ?? 0) - s.amountPaise,
      );
    }
  }

  // Authoritative simplified obligations involving self.
  const simplifiedByCounterparty = new Map<string, number>();
  for (const suggestion of summary.suggestedSettlements) {
    if (suggestion.toUID === selfMemberId && suggestion.fromUID !== selfMemberId) {
      simplifiedByCounterparty.set(
        suggestion.fromUID,
        (simplifiedByCounterparty.get(suggestion.fromUID) ?? 0) + suggestion.amountPaise,
      );
    } else if (suggestion.fromUID === selfMemberId && suggestion.toUID !== selfMemberId) {
      simplifiedByCounterparty.set(
        suggestion.toUID,
        (simplifiedByCounterparty.get(suggestion.toUID) ?? 0) - suggestion.amountPaise,
      );
    }
  }

  const netBalanceByMemberId = new Map(
    summary.memberBalances.map(mb => [mb.uid, mb.netBalancePaise]),
  );
  const selfNetBalancePaise = netBalanceByMemberId.get(selfMemberId) ?? 0;

  const counterparties: GroupCounterpartyObligationSummary[] = [];
  for (const member of members) {
    if (member.memberId === selfMemberId) continue;

    const expenseObligations = directExpenseByCounterparty.get(member.memberId) ?? [];
    const consolidatedExpensePaise = expenseObligations.reduce((sum, entry) => sum + entry.amountPaise, 0);
    const consolidatedSettlementPaise = directSettlementByCounterparty.get(member.memberId) ?? 0;
    const simplifiedNetPaise = simplifiedByCounterparty.get(member.memberId) ?? 0;

    if (
      !directExpenseByCounterparty.has(member.memberId) &&
      !directSettlementByCounterparty.has(member.memberId) &&
      simplifiedNetPaise === 0
    ) {
      continue;
    }

    const directPairwiseNetPaise = consolidatedExpensePaise + consolidatedSettlementPaise;
    const simplificationAdjustmentPaise = simplifiedNetPaise - directPairwiseNetPaise;

    const otherNet = netBalanceByMemberId.get(member.memberId) ?? 0;
    let maxDirectSettlementPaise = 0;
    if (selfNetBalancePaise < 0 && otherNet > 0) {
      maxDirectSettlementPaise = Math.min(-selfNetBalancePaise, otherNet);
    } else if (selfNetBalancePaise > 0 && otherNet < 0) {
      maxDirectSettlementPaise = Math.min(selfNetBalancePaise, -otherNet);
    }

    const entries: DerivedGroupSummaryEntry[] = [];
    if (directExpenseByCounterparty.has(member.memberId) || directSettlementByCounterparty.has(member.memberId)) {
      entries.push({
        kind: 'expense_obligation',
        label: 'Consolidated expense obligation',
        amountPaise: consolidatedExpensePaise,
      });
      entries.push({
        kind: 'settlement_net',
        label: 'Consolidated settlements',
        amountPaise: consolidatedSettlementPaise,
      });
    }
    if (simplificationAdjustmentPaise !== 0) {
      entries.push({
        kind: 'simplification_adjustment',
        label: 'Derived simplification adjustment',
        amountPaise: simplificationAdjustmentPaise,
        detail: 'Reassigned through simplified multi-member group balances',
      });
    }

    const { id: contactId, contact } = resolveGroupDebtContact(group.id, member, debts);
    const direction: GroupCounterpartyObligationSummary['direction'] =
      simplifiedNetPaise > 0
        ? 'owes_you'
        : simplifiedNetPaise < 0
        ? 'you_owe'
        : 'settled';

    counterparties.push({
      groupId: group.id,
      groupName: group.name,
      selfMemberId,
      counterpartyMemberId: member.memberId,
      counterpartyName: member.displayName || 'Member',
      counterpartyUid: member.uid ?? null,
      counterpartyStatus: member.status,
      contactId,
      matchedDebtId: contact?.id,
      consolidatedExpensePaise,
      expenseObligations,
      consolidatedSettlementPaise,
      simplificationAdjustmentPaise,
      simplifiedNetPaise,
      maxDirectSettlementPaise,
      entries,
      direction,
    });
  }

  counterparties.sort((a, b) => {
    const absA = Math.abs(a.simplifiedNetPaise);
    const absB = Math.abs(b.simplifiedNetPaise);
    if (absA !== absB) return absB - absA;
    return a.counterpartyName.localeCompare(b.counterpartyName);
  });

  return {
    groupId: group.id,
    groupName: group.name,
    selfMemberId,
    isReconciled: summary.isReconciled,
    selfNetBalancePaise,
    counterparties,
    confirmedSettlements,
  };
}

/**
 * Derives per-group consolidated debt overviews across multiple groups strictly keeping each
 * group independent (never offsetting or netting balances across groups).
 */
export function deriveGroupDebtOverviews(
  groups: ReadonlyArray<DerivedGroupLedgerInput>,
  debts: ReadonlyArray<Debt> = [],
): GroupDerivedDebtOverview[] {
  const overviews: GroupDerivedDebtOverview[] = [];
  for (const item of groups) {
    if (item.group.isDeleted || item.group.isTerminal || (item.group.deletionStatus && item.group.deletionStatus !== 'active')) continue;
    const overview = deriveGroupDebtOverview(item, debts);
    if (overview.counterparties.length > 0 || overview.confirmedSettlements.length > 0) {
      overviews.push(overview);
    }
  }
  return overviews;
}

export function mergeDebtLedgerContacts(debts: readonly Debt[], transactions: Transaction[], overviews: readonly GroupDerivedDebtOverview[]) {
  const txByDebt = new Map<string, Transaction[]>();
  for (const tx of transactions) {
    if (!tx.debtId) continue;
    const list = txByDebt.get(tx.debtId) ?? [];
    list.push(tx);
    txByDebt.set(tx.debtId, list);
  }
  const rows = new Map(debts.map(contact => [contact.id, {
    contact, isPersonalContact: true, groupNetPaise: 0,
    obligations: [] as { overview: GroupDerivedDebtOverview; counterparty: GroupCounterpartyObligationSummary }[],
  }]));
  for (const overview of overviews) {
    for (const counterparty of overview.counterparties) {
      const id = counterparty.contactId;
      if (!rows.has(id)) {
        rows.set(id, {
          contact: {
            id, personName: counterparty.counterpartyName, linkedUid: counterparty.counterpartyUid ?? undefined,
            contactSource: 'group_slot', type: 'lent', principalAmount: 0, currentBalance: 0, status: 'settled', createdAt: '',
          },
          isPersonalContact: false, groupNetPaise: 0, obligations: [],
        });
      }
      const row = rows.get(id)!;
      row.groupNetPaise += counterparty.simplifiedNetPaise;
      row.obligations.push({ overview, counterparty });
    }
  }
  return [...rows.values()].map(row => {
    const individual = getDebtContactSummary(row.contact, transactions, txByDebt.get(row.contact.id) ?? []);
    const netPaise = Math.round(individual.netBalance * 100) + row.groupNetPaise;
    const expenseIds = new Set<string>();
    const settlementIds = new Set<string>();
    for (const { overview, counterparty } of row.obligations) {
      for (const expense of counterparty.expenseObligations) expenseIds.add(JSON.stringify([overview.groupId, expense.id]));
      for (const payment of overview.confirmedSettlements) {
        if ([payment.payerUID, payment.receiverUID].includes(overview.selfMemberId) &&
            [payment.payerUID, payment.receiverUID].includes(counterparty.counterpartyMemberId)) {
          settlementIds.add(JSON.stringify([overview.groupId, payment.id]));
        }
      }
    }
    const displayedTransactions = individual.transactions.filter(tx => !tx.groupSettlementId ||
      !settlementIds.has(JSON.stringify([tx.groupId, tx.groupSettlementId])));
    return {
      ...row, individual, displayedTransactions,
      transactionCount: displayedTransactions.length + expenseIds.size + settlementIds.size + (row.contact.closedGroupHistory?.length ?? 0),
      closedGroupHistory: row.contact.closedGroupHistory ?? [],
      summary: {
        ...individual, netBalance: netPaise / 100,
        status: (netPaise > 0 ? 'owes_you' : netPaise < 0 ? 'you_owe' : 'settled') as typeof individual.status,
      },
    };
  });
}

export function getUnifiedDebtTotals(contacts: ReturnType<typeof mergeDebtLedgerContacts>) {
  let receivablePaise = 0;
  let payablePaise = 0;
  for (const { summary } of contacts) {
    const netPaise = Math.round(summary.netBalance * 100);
    receivablePaise += Math.max(0, netPaise);
    payablePaise += Math.max(0, -netPaise);
  }
  return { totalReceivable: receivablePaise / 100, totalPayable: payablePaise / 100 };
}
