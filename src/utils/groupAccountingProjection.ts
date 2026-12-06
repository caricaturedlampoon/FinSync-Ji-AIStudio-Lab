import type { Expense, ExpensePayer, ExpenseSplit, Member, OutboxOperation, Settlement, SettlementClassification } from '../groupExpenseRepository/domain';
import type { GroupExpenseRepository, RepositoryChange } from '../groupExpenseRepository/repository';
import { publicationMemberUid } from '../hooks/groupExpenseUiRepository';
import type { GroupLedgerMemberInput, GroupPostingHead, SyncGroupExpenseParams } from './groupPassbookSync';
import { toInputDate } from './formatters';

export interface GroupSettlementPosting {
  settlementId: string;
  groupId: string;
  groupName: string;
  fromMember: GroupLedgerMemberInput;
  toMember: GroupLedgerMemberInput;
  amount: number;
  date: string;
  createdAt: string;
  note?: string;
  classification?: SettlementClassification;
  accountId?: string;
  debtLedgerAdjustment?: { debtId: string; counterpartyMemberId: string; counterpartyUid?: string; amountPaise: number };
  verifiedPayment?: { accountId: string; amount: number; date: string; note?: string; createdAt: string };
  projection: GroupPostingHead;
}

export const groupPostingKey = (uid: string, groupId: string, kind: string, id: string) =>
  JSON.stringify([uid, groupId, kind, id]);

export async function readGroupAccountingPages<T>(
  read: (page: { limit: number; cursor?: string }) => Promise<{ items: T[]; nextCursor?: string }>,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await read({ limit: 200, cursor });
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

export async function readGroupPostingMembership(repo: GroupExpenseRepository, uid: string, groupId: string) {
  const group = await repo.getGroup(groupId);
  if (!group || group.deletedAt !== undefined) return;
  const members = await readGroupAccountingPages(page => repo.listMembers(groupId, page));
  const verified = members.filter(member => member.status === 'active' && member.deletedAt === undefined &&
    publicationMemberUid(group, member) === uid);
  if (verified.length === 1) return { group, members, memberId: verified[0].id };
  if (verified.length || group.publicationState !== 'local_only' || group.publicationIntent ||
      group.provenance.localIdentityId !== 'user_me') return;
  const guests = members.filter(member => member.status === 'active' && member.deletedAt === undefined &&
    publicationMemberUid(group, member) === 'user_me');
  if (guests.length !== 1) return;
  return { group, members, memberId: guests[0].id };
}

export async function readGroupPosting(
  repo: GroupExpenseRepository, uid: string,
  change: Pick<RepositoryChange, 'groupId' | 'entityKind' | 'entityId'>,
  cachedMembership?: NonNullable<Awaited<ReturnType<typeof readGroupPostingMembership>>>,
): Promise<{ expense: SyncGroupExpenseParams } | { settlement: GroupSettlementPosting } | undefined> {
  const { groupId, entityKind, entityId } = change;
  const membership = cachedMembership ?? await readGroupPostingMembership(repo, uid, groupId);
  if (!membership) return;
  const { group, members, memberId } = membership;
  const key = groupPostingKey(uid, groupId, entityKind, entityId);
  const guestSlot = uid !== 'user_me' && group.provenance.localIdentityId === 'user_me' &&
    ((group.publicationState === 'local_only' && !group.publicationIntent &&
      members.some(member => member.id === memberId && member.accountUid === 'user_me')) ||
      (group.publicationIntent?.ownerUid === uid && group.publicationIntent.creatorMemberId === memberId));
  const ownsPayment = (identity: string | undefined) => identity === uid || (guestSlot && identity === 'user_me');
  const paymentOperations = async (row: { causalHeadOperationIds: string[]; causalAncestorOperationIds?: string[] }) =>
    (await repo.readGroupPaymentOperations([...row.causalHeadOperationIds, ...(row.causalAncestorOperationIds ?? []).slice().reverse()]))
      .filter(op => op.groupId === groupId && op.entityId === entityId && op.entityKind === entityKind &&
        ownsPayment(op.authenticatedUploaderUid ?? op.localIdentityId));
  const memberPayload = (id: string, fallback = 'Member'): GroupLedgerMemberInput => ({
    memberId: id, displayName: members.find((member: Member) => member.id === id)?.displayName || fallback,
  });
  const head = (row: Expense | Settlement, inactive: boolean, operations: OutboxOperation[]): GroupPostingHead => {
    // A rejected creation is tombstoned locally without an acknowledged deletion revision.
    const rejectedCreation = row.provenance.kind === 'local' && row.syncStatus === 'synced' &&
      row.lastSyncedRevision !== row.revision;
    const deleted = row.deletedAt !== undefined && !rejectedCreation;
    // A pending deletion by someone else can still be rejected by shared synchronization.
    const finalizeDeletion = deleted && (
      row.syncStatus === 'synced' || row.provenance.kind === 'remote' ||
      (group.publicationState === 'local_only' && !group.publicationIntent)
    );
    const removePayment = finalizeDeletion || (deleted &&
      ownsPayment(row.provenance.authenticatedUploaderUid ?? row.provenance.localIdentityId));
    const previousKey = guestSlot ? groupPostingKey('user_me', groupId, entityKind, entityId) : undefined;
    return {
      key, previousKey, accountUid: uid, memberId, inactive, removePayment, finalizeDeletion,
      version: JSON.stringify([row.revision, [...row.causalHeadOperationIds].sort(), inactive,
        operations.map(op => op.id), removePayment, finalizeDeletion, previousKey]),
    };
  };
  if (entityKind === 'expense') {
    const details = await repo.getExpenseDetails(entityId);
    if (!details || details.expense.groupId !== groupId) return;
    const { expense, payers, splits } = details;
    const operations = await paymentOperations(expense);
    const options = operations[0]?.groupPaymentIntent;
    const accountOperation = operations.find(op => op.groupPaymentIntent?.accountId);
    const paymentSnapshot = accountOperation?.payload as { entity: Expense; payers: ExpensePayer[]; splits: ExpenseSplit[] } | undefined;
    const currentIntent = operations.find(op => expense.causalHeadOperationIds.includes(op.id));
    const localRevision = expense.provenance.kind === 'local' &&
      ownsPayment(expense.provenance.authenticatedUploaderUid ?? expense.provenance.localIdentityId);
    // Account selections belong to this device. An edit from another member cannot revise that payment.
    const snapshot = currentIntent || (localRevision && expense.deletedAt === undefined)
      ? { entity: expense, payers, splits } : paymentSnapshot;
    const accountId = accountOperation?.groupPaymentIntent?.accountId;
    const paid = snapshot?.payers.find(row => row.memberId === memberId)?.amountPaise ?? 0;
    const share = snapshot?.splits.find(row => row.memberId === memberId)?.amountPaise ?? 0;
    const verifiedPayment = snapshot && accountId ? {
      accountId, paid, share: options?.includeMyShareInPersonal === false ? 0 : Math.min(share, paid),
      date: snapshot.entity.date, title: snapshot.entity.title, time: options?.time,
      categoryId: snapshot.entity.categoryId, createdAt: new Date(snapshot.entity.createdAt).toISOString(),
    } : undefined;
    return { expense: {
      time: expense.time ?? options?.time, includeMyShareInPersonal: options?.includeMyShareInPersonal, verifiedPayment,
      expenseId: entityId, groupId, groupName: group.name, title: expense.title,
      totalAmount: expense.amountPaise / 100, date: expense.date, categoryId: expense.categoryId,
      note: expense.description, splitType: ({ equal: 'EQUAL', exact: 'EXACT', percentage: 'PERCENT', shares: 'SHARES', adjustment: 'ADJUSTMENT' } as const)[expense.splitMode],
      existingCreatedAt: new Date(expense.createdAt).toISOString(), selfMemberIds: [memberId],
      payers: payers.map(row => ({ ...memberPayload(row.memberId, row.displayName), amount: row.amountPaise / 100, amountPaise: row.amountPaise })),
      splits: splits.map(row => ({ ...memberPayload(row.memberId, row.displayName), amount: row.amountPaise / 100,
        amountPaise: row.amountPaise, percentage: row.percentage, shares: row.shares,
        ...(row.adjustmentPaise !== undefined ? { adjustmentPaise: row.adjustmentPaise } : {}) })),
      projection: head(expense, expense.deletedAt !== undefined, operations),
    } };
  }
  if (entityKind !== 'settlement') return;
  const settlement = await repo.getSettlement(entityId);
  if (!settlement || settlement.groupId !== groupId) return;
  const operations = await paymentOperations(settlement);
  // The private adjustment is replayed only from the initiating account's local outbox.
  const debtLedgerOperation = operations.find(op => op.groupPaymentIntent?.debtLedgerAdjustment);
  const adjustment = debtLedgerOperation?.groupPaymentIntent?.debtLedgerAdjustment;
  const original = (debtLedgerOperation?.payload as { entity: Settlement } | undefined)?.entity;
  const otherMemberId = settlement.payerMemberId === memberId ? settlement.receiverMemberId
    : settlement.receiverMemberId === memberId ? settlement.payerMemberId : undefined;
  const counterparty = members.find(member => member.id === otherMemberId);
  const debtLedgerAdjustment = adjustment && debtLedgerOperation?.status !== 'rejected' && original &&
    adjustment.counterpartyMemberId === otherMemberId &&
    original.payerMemberId === settlement.payerMemberId && original.receiverMemberId === settlement.receiverMemberId &&
    original.amountPaise === settlement.amountPaise && settlement.status === 'confirmed' && settlement.deletedAt === undefined
    ? {
        ...adjustment,
        counterpartyUid: counterparty ? publicationMemberUid(group, counterparty) ?? undefined : undefined,
        amountPaise: settlement.amountPaise,
      }
    : undefined;
  const verifiedPayment = operations.slice().reverse().flatMap(op => {
    const accountId = op.groupPaymentIntent?.accountId;
    const original = (op.payload as { entity: Settlement }).entity;
    if (!accountId || op.groupPaymentIntent?.debtLedgerAdjustment || original.status !== 'confirmed' ||
        (original.payerMemberId !== memberId && original.receiverMemberId !== memberId)) return [];
    return [{ accountId, amount: original.amountPaise / 100, note: original.note,
      date: original.date ?? toInputDate(new Date(original.createdAt)), createdAt: new Date(original.createdAt).toISOString() }];
  })[0];
  return { settlement: {
    settlementId: entityId, groupId, groupName: group.name,
    fromMember: memberPayload(settlement.payerMemberId), toMember: memberPayload(settlement.receiverMemberId),
    amount: settlement.amountPaise / 100, date: settlement.date ?? toInputDate(new Date(settlement.createdAt)),
    createdAt: new Date(settlement.createdAt).toISOString(), note: settlement.note, verifiedPayment, debtLedgerAdjustment,
    classification: settlement.classification,
    projection: head(settlement, settlement.deletedAt !== undefined || settlement.status !== 'confirmed',
      operations.filter(op => !op.groupPaymentIntent?.debtLedgerAdjustment || op.status !== 'rejected')),
  } };
}
