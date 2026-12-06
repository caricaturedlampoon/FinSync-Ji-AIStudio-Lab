import type { GroupExpenseRepository } from '../groupExpenseRepository/repository';
import type { ActorContext, Group, Member } from '../groupExpenseRepository/domain';
import type { SharedGroup, GroupMember, SharedExpense, SettlementRecord, GroupActivity } from '../types/groupExpense';
import { toInputDate } from '../utils/formatters';
import { readGroupLogo } from '../utils/groupLogo';

export interface GroupExpenseUiSnapshot {
  group: SharedGroup | null;
  members: GroupMember[];
  expenses: SharedExpense[];
  settlements: SettlementRecord[];
  activities: GroupActivity[];
}

async function allPages<T>(read: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

export function publicationMemberUid(group: Group | undefined, member: Member): string | null {
  const intent = group?.publicationIntent;
  return intent?.creatorMemberId === member.id ? intent.ownerUid : member.accountUid ?? null;
}

export function getGroupViewerMember(group: SharedGroup, members: readonly GroupMember[], uid: string) {
  const local = group.publicationState === 'local_only';
  if (uid === 'user_me' && !local) return undefined;
  const active = members.filter(member => member.status === 'active');
  const matches = active.filter(member => member.uid === uid);
  if (matches.length) return matches.length === 1 ? matches[0] : undefined;
  const guests = local ? active.filter(member => member.uid === 'user_me') : [];
  return guests.length === 1 ? guests[0] : undefined;
}

/** Resolves the stable historical identity used by local ledger retention after departure. */
export function getGroupHistoricalViewerMember(group: SharedGroup, members: readonly GroupMember[], uid: string) {
  const local = group.publicationState === 'local_only';
  if (uid === 'user_me' && !local) return undefined;
  const historical = members.filter(member => member.status === 'active' || member.status === 'removed' || member.status === 'left');
  const matches = historical.filter(member => member.uid === uid);
  if (matches.length) return matches.length === 1 ? matches[0] : undefined;
  const guests = local ? historical.filter(member => member.uid === 'user_me') : [];
  return guests.length === 1 ? guests[0] : undefined;
}

export function getGroupSettlementActor(
  group: SharedGroup, members: readonly GroupMember[], actor: ActorContext, payerMemberId: string, receiverMemberId: string,
): ActorContext {
  const viewer = getGroupViewerMember(group, members, actor.authenticatedUploaderUid ?? actor.localIdentityId);
  if (!viewer ||
      (viewer.uid !== 'user_me' && !actor.authenticatedUploaderUid)) {
    throw new Error('An active group member must record this payment.');
  }
  // The local creator slot remains the idempotency scope even after sign-in.
  return viewer.uid === 'user_me'
    ? { ...actor, localIdentityId: 'user_me', authenticatedUploaderUid: undefined, actorMemberId: viewer.memberId }
    : { ...actor, actorMemberId: viewer.memberId };
}

export function groupToUi(group: Group, memberCount = 1): SharedGroup {
  return {
    id: group.id, name: group.name, description: group.description, currency: group.currency,
    logoDataUrl: readGroupLogo(group.logoDataUrl),
    createdBy: group.publicationIntent?.ownerUid || group.provenance?.authenticatedUploaderUid || 'user_me',
    createdAt: group.createdAt, updatedAt: group.updatedAt,
    memberUIDs: [], memberCount, totalExpensesPaise: 0,
    isArchived: Boolean(group.archivedAt), isDeleted: Boolean(group.deletedAt),
    ...(group.deletedAt !== undefined ? { deletedAt: group.deletedAt } : {}),
    ...(group.deletedBy !== undefined ? { deletedBy: group.deletedBy } : {}),
    ...(group.deletedByName !== undefined ? { deletedByName: group.deletedByName } : {}),
    inviteToken: group.inviteToken,
    inviteTokenStatus: group.inviteTokenStatus,
    accessCode: group.accessCode,
    accessCodeStatus: group.accessCodeStatus,
    syncStatus: group.syncStatus === 'synced' ? 'synced' : 'pending',
    ...(group.publicationState
      ? {
          publicationState:
            group.publicationIntent && group.publicationState === 'local_only'
              ? 'publication_pending'
              : group.publicationState,
        }
      : group.publicationIntent
        ? { publicationState: 'publication_pending' }
        : {}),
    ...(group.cloudDeletedMemberUIDs ? { cloudDeletedMemberUIDs: group.cloudDeletedMemberUIDs } : {}),
    ...(group.departedMemberUIDs ? { departedMemberUIDs: group.departedMemberUIDs } : {}),
    ...(group.departedMemberIds ? { departedMemberIds: group.departedMemberIds } : {}),
    ...(group.isTerminal !== undefined ? { isTerminal: group.isTerminal } : {}),
    ...(group.deletionStatus !== undefined ? { deletionStatus: group.deletionStatus } : {}),
    ...(group.cleanupStatus !== undefined ? { cleanupStatus: group.cleanupStatus } : {}),
    ...(group.cleanupLease !== undefined ? { cleanupLease: group.cleanupLease } : {}),
  };
}

export async function readUiGroups(repo: GroupExpenseRepository, accountKey: string): Promise<SharedGroup[]> {
  const groups = await allPages(cursor => repo.listGroups({ limit: 200, cursor }));
  const visible: Group[] = [];
  for (const group of groups) {
    if (group.deletedAt !== undefined) continue;
    if (await repo.isGroupTombstoned(group.id, accountKey)) continue;
    visible.push(group);
  }
  return Promise.all(visible.map(async group => {
    const [expenses, members, settlements] = await Promise.all([
      allPages(cursor => repo.listExpenses(group.id, { limit: 200, cursor })),
      allPages(cursor => repo.listMembers(group.id, { limit: 200, cursor })),
      allPages(cursor => repo.listSettlements(group.id, { limit: 200, cursor })),
    ]);
    const totalExpensesPaise = expenses.reduce((sum, expense) => expense.deletedAt === undefined ? sum + expense.amountPaise : sum, 0);
    const activeCount = Math.max(1, members.filter(m => !m.deletedAt && m.status !== 'removed' && m.status !== 'left').length);
    const hasPendingEntities =
      group.syncStatus !== 'synced' ||
      expenses.some(e => e.syncStatus !== 'synced') ||
      members.some(m => m.syncStatus !== 'synced') ||
      settlements.some(s => s.syncStatus !== 'synced');
    const view = groupToUi(group, activeCount);
    return {
      ...view,
      syncStatus: hasPendingEntities ? 'pending' : 'synced',
      isArchived: view.isArchived || group.localRetainedBy?.[accountKey] !== undefined ||
        group.locallyArchivedBy?.[accountKey] === true,
      totalExpensesPaise,
    };
  }));
}

export async function readDeletedUiGroups(_repo: GroupExpenseRepository, _accountKey?: string): Promise<SharedGroup[]> {
  return [];
}

export async function readGroupExpenseUi(
  repo: GroupExpenseRepository,
  groupId: string,
  options?: { includeDeleted?: boolean; accountKey?: string },
): Promise<GroupExpenseUiSnapshot> {
  const group = await repo.getGroup(groupId);
  const tombstoned = options?.accountKey ? await repo.isGroupTombstoned(groupId, options.accountKey) : false;
  const memberRows = await allPages(cursor => repo.listMembers(groupId, { limit: 200, cursor }));
  const members: GroupMember[] = memberRows.map(member => ({
    memberId: member.id,
    uid: publicationMemberUid(group, member),
    displayName: member.displayName,
    email: member.email ?? null,
    phone: member.phone ?? null,
    upiId: member.upiId ?? null,
    photoURL: member.photoURL ?? null,
    role: member.role,
    status: member.status,
    joinedAt: member.createdAt,
    ...(member.invitedBy ? { invitedBy: member.invitedBy } : {}),
    ...(member.leftAt !== undefined ? { leftAt: member.leftAt } : {}),
    ...(member.removedAt !== undefined ? { removedAt: member.removedAt } : {}),
    ...(member.reinvitedAt !== undefined ? { reinvitedAt: member.reinvitedAt } : {}),
    ...(member.reinvitedBy ? { reinvitedBy: member.reinvitedBy } : {}),
    revision: member.revision,
  }));
  const activeViewerUid = options?.accountKey?.startsWith('account:')
    ? options.accountKey.slice('account:'.length)
    : 'user_me';
  const expenseRows = await allPages(cursor => repo.listExpenses(groupId, { limit: 200, cursor }));
  const expenses: SharedExpense[] = [];
  for (const row of expenseRows) {
    const details = await repo.getExpenseDetails(row.id);
    if (!details || details.expense.groupId !== groupId) continue;
    const expense = details.expense;
    const paymentOps = await repo.readGroupPaymentOperations([
      ...expense.causalHeadOperationIds,
      ...(expense.causalAncestorOperationIds ?? []).slice().reverse(),
    ]);
    const ownPaymentIntent = paymentOps.find(
      op =>
        op.groupId === groupId &&
        op.entityId === expense.id &&
        op.entityKind === 'expense' &&
        (op.authenticatedUploaderUid ?? op.localIdentityId) === activeViewerUid &&
        op.groupPaymentIntent,
    )?.groupPaymentIntent;
    expenses.push({
      id: expense.id, groupId: expense.groupId, title: expense.title, amountPaise: expense.amountPaise,
      currency: expense.currency, splitMode: expense.splitMode, date: expense.date,
      ...(expense.time ? { time: expense.time } : {}),
      categoryId: expense.categoryId, description: expense.description,
      payers: details.payers.map(payer => ({ uid: payer.memberId, displayName: payer.displayName, amountPaise: payer.amountPaise })),
      splits: details.splits.map(split => ({
        uid: split.memberId, displayName: split.displayName, amountPaise: split.amountPaise,
        percentage: split.percentage, shares: split.shares,
        ...(split.adjustmentPaise !== undefined ? { adjustmentPaise: split.adjustmentPaise } : {}),
      })),
      ...(ownPaymentIntent?.accountId !== undefined ? { accountId: ownPaymentIntent.accountId } : {}),
      ...(ownPaymentIntent?.includeMyShareInPersonal !== undefined
        ? { includeMyShareInPersonal: ownPaymentIntent.includeMyShareInPersonal }
        : {}),
      createdBy: expense.provenance?.authenticatedUploaderUid || 'user_me',
      createdAt: expense.createdAt, updatedAt: expense.updatedAt,
      isDeleted: Boolean(expense.deletedAt), deletedAt: expense.deletedAt,
      revision: expense.revision, syncStatus: expense.syncStatus === 'synced' ? 'synced' : 'pending',
    });
  }
  const settlementRows = await allPages(cursor => repo.listSettlements(groupId, { limit: 200, cursor }));
  const memberName = new Map(members.map(member => [member.memberId, member.displayName]));
  const settlements: SettlementRecord[] = settlementRows.filter(row => !row.deletedAt).map(row => ({
    id: row.id, groupId: row.groupId, payerUID: row.payerMemberId,
    payerName: memberName.get(row.payerMemberId) || 'Debtor',
    receiverUID: row.receiverMemberId, receiverName: memberName.get(row.receiverMemberId) || 'Creditor',
    amountPaise: row.amountPaise, currency: row.currency,
    status: row.status,
    date: row.date ?? toInputDate(new Date(row.createdAt)),
    ...(row.note ? { note: row.note } : {}),
    createdBy: row.provenance?.authenticatedUploaderUid || 'user_me',
    createdAt: row.createdAt, updatedAt: row.updatedAt,
    syncStatus: row.syncStatus === 'synced' ? 'synced' : 'pending',
  }));
  const activityRows = await allPages(cursor => repo.listActivity(groupId, { limit: 200, cursor }));
  const activities: GroupActivity[] = activityRows.map(row => ({
    id: row.id, groupId: row.groupId, type: row.type as GroupActivity['type'],
    actorUID: row.localIdentityId, actorName: memberName.get(row.actorMemberId ?? '') ?? (row.localIdentityId === 'user_me' ? 'You' : 'Member'),
    ...(row.actorMemberId ? { actorMemberId: row.actorMemberId } : {}),
    ...(row.entityKind === 'settlement' ? (() => {
      const settlement = settlements.find(item => item.id === row.entityId);
      return settlement ? { metadata: {
        payerMemberId: settlement.payerUID, payerName: settlement.payerName,
        receiverMemberId: settlement.receiverUID, receiverName: settlement.receiverName,
      } } : {};
    })() : {}),
    description: row.description, createdAt: row.createdAt,
  }));
  const activeCount = Math.max(1, members.filter(m => m.status !== 'removed' && m.status !== 'left').length);
  const canReturnGroup = Boolean(group && !tombstoned && (!group.deletedAt || options?.includeDeleted));
  const hasPendingEntities = Boolean(
    group && (
      group.syncStatus !== 'synced' ||
      memberRows.some(m => m.syncStatus !== 'synced') ||
      expenseRows.some(e => e.syncStatus !== 'synced') ||
      settlementRows.some(s => s.syncStatus !== 'synced')
    ),
  );
  const groupView = canReturnGroup && group
    ? {
        ...groupToUi(group, activeCount),
        isArchived: Boolean(group.archivedAt || (options?.accountKey && group.locallyArchivedBy?.[options.accountKey])),
        syncStatus: hasPendingEntities ? 'pending' as const : 'synced' as const,
      }
    : null;
  return { group: groupView, members, expenses, settlements, activities };
}

type CloudGroup = Partial<SharedGroup> & {
  causalHeadOperationIds?: unknown;
  lastOperationId?: unknown;
  deletedMemberUIDs?: unknown;
  isTerminal?: unknown;
};
function timestamp(value: unknown): number | undefined {
  const number = typeof value === 'number' ? value :
    value && typeof value === 'object' && 'toMillis' in value && typeof value.toMillis === 'function'
      ? (value.toMillis as () => number)() : undefined;
  return Number.isSafeInteger(number) && number! >= 0 ? number : undefined;
}

/** Persist only a schema-checked discovery result. An existing local group is never replaced here. */
export async function persistDiscoveredGroup(
  repo: GroupExpenseRepository,
  groupId: string,
  cloud: CloudGroup,
  accountKey?: string,
  options?: { allowExplicitRejoin?: boolean },
): Promise<Group> {
  const tombstone = await repo.getGroupTombstone(groupId, accountKey);
  const hasActiveTombstone = tombstone && tombstone.clearedAt === undefined;
  if (hasActiveTombstone) {
    if (tombstone.deletionMode === 'remove_ledger') {
      throw new Error('This group was permanently deleted with its personal ledger entries removed and cannot be rejoined on this account.');
    }
    if (!options?.allowExplicitRejoin) {
      throw new Error('This group was permanently deleted on this device.');
    }
  }
  const existing = await repo.getGroup(groupId);
  if (existing && !hasActiveTombstone) return existing;
  const createdAt = timestamp(cloud.createdAt);
  const updatedAt = timestamp(cloud.updatedAt);
  if (cloud.id !== groupId || cloud.isDeleted === true || cloud.isTerminal === true ||
      cloud.deletionStatus === 'terminal' || cloud.deletionStatus === 'cleanup_complete' ||
      typeof cloud.name !== 'string' || !cloud.name.trim() ||
      typeof cloud.currency !== 'string' || !cloud.currency.trim() || createdAt === undefined ||
      updatedAt === undefined || updatedAt < createdAt ||
      (cloud.revision !== undefined && (!Number.isSafeInteger(cloud.revision) || cloud.revision < 1))) {
    throw new Error('Shared group discovery returned an invalid or deleted group.');
  }
  const revision = cloud.revision ?? 1;
  const cloudDeletedMemberUIDs = Array.isArray(cloud.deletedMemberUIDs)
    ? cloud.deletedMemberUIDs.filter((u): u is string => typeof u === 'string' && u.length > 0)
    : Array.isArray(cloud.cloudDeletedMemberUIDs)
    ? cloud.cloudDeletedMemberUIDs.filter((u): u is string => typeof u === 'string' && u.length > 0)
    : undefined;
  const departedMemberUIDs = Array.isArray(cloud.departedMemberUIDs)
    ? cloud.departedMemberUIDs.filter((u): u is string => typeof u === 'string' && u.length > 0)
    : undefined;
  const group: Group = {
    id: groupId, name: cloud.name, description: typeof cloud.description === 'string' ? cloud.description : undefined,
    ...(cloud.logoDataUrl !== undefined ? { logoDataUrl: readGroupLogo(cloud.logoDataUrl) } : {}),
    currency: cloud.currency, createdAt, updatedAt,
    archivedAt: cloud.isArchived ? updatedAt : undefined,
    publicationState: 'published',
    ...(typeof cloud.inviteToken === 'string' && cloud.inviteToken ? { inviteToken: cloud.inviteToken, inviteTokenStatus: (cloud.inviteTokenStatus === 'revoked' ? 'revoked' : 'active') as 'active' | 'revoked' } : {}),
    ...(typeof cloud.accessCode === 'string' && cloud.accessCode ? { accessCode: cloud.accessCode, accessCodeStatus: (cloud.accessCodeStatus === 'revoked' ? 'revoked' : 'active') as 'active' | 'revoked' } : {}),
    ...(cloudDeletedMemberUIDs?.length ? { cloudDeletedMemberUIDs } : {}),
    ...(departedMemberUIDs?.length ? { departedMemberUIDs } : {}),
    ...(cloud.deletionStatus ? { deletionStatus: cloud.deletionStatus } : {}),
    ...(cloud.cleanupStatus ? { cleanupStatus: cloud.cleanupStatus } : {}),
    revision, localRevision: revision, syncStatus: 'synced',
    provenance: { kind: 'remote', localIdentityId: 'cloud', deviceId: 'server',
      authenticatedUploaderUid: typeof cloud.createdBy === 'string' ? cloud.createdBy : undefined },
    causalHeadOperationIds: typeof cloud.lastOperationId === 'string' && cloud.lastOperationId
      ? [cloud.lastOperationId]
      : Array.isArray(cloud.causalHeadOperationIds) &&
      cloud.causalHeadOperationIds.every(id => typeof id === 'string') ? cloud.causalHeadOperationIds : [],
  };
  await repo.applyRemoteRecord({ kind: 'group', value: group,
    operationId: typeof cloud.lastOperationId === 'string' ? cloud.lastOperationId : undefined,
    parentOperationIds: [],
    ...(options?.allowExplicitRejoin ? { allowExplicitRejoin: true } : {}) });
  const saved = await repo.getGroup(groupId);
  if (!saved) throw new Error('Shared group was not committed locally.');
  return saved;
}

/** Serialize refreshes and discard a read if a newer repository notification arrived mid-read. */
export function createLatestRefresh<T>(read: () => Promise<T>, apply: (value: T) => void, onError: (error: unknown) => void) {
  let requested = 0;
  let running = false;
  let stopped = false;
  const schedule = () => {
    if (stopped) return;
    requested++;
    if (running) return;
    running = true;
    void (async () => {
      let seen = 0;
      while (!stopped && seen !== requested) {
        seen = requested;
        try {
          const value = await read();
          if (!stopped && seen === requested) apply(value);
        } catch (error) {
          if (!stopped && seen === requested) onError(error);
        }
      }
      running = false;
    })();
  };
  return { schedule, stop: () => { stopped = true; } };
}
