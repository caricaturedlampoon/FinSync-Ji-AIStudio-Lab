import type { GroupExpenseRepository } from '../groupExpenseRepository/repository';
import { dispatchLocalNotification } from './offlineNotificationEngine';

const PREFERENCES_KEY = 'finsync_group_expense_notification_preferences_v1';
const CLAIMS_KEY = 'finsync_group_expense_notification_claims_v1';
const MAX_CLAIMS = 500;
export const GROUP_NOTIFICATION_NAVIGATION = 'finsync_group_notification_navigation';

export interface GroupExpenseNotificationPreferences {
  enabled: boolean;
  mutedGroupIds: string[];
}

export interface ReconciledExpenseReceipt {
  operationId: string;
  data: Record<string, unknown>;
}

const DEFAULT_PREFERENCES: GroupExpenseNotificationPreferences = {
  enabled: true,
  mutedGroupIds: [],
};

let activeAccountUid: string | null = null;
let pendingNavigation: { accountUid: string; groupId: string; expenseIds: string[] } | undefined;

function scopedKey(base: string, uid: string): string {
  return `${base}:${encodeURIComponent(uid)}`;
}

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* optional local preference */ }
}

function emitPreferenceChange(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('finsync_group_notification_preferences_updated'));
}

export function setGroupExpenseNotificationAccountUid(uid: string | null | undefined): void {
  const next = uid || null;
  // A native notification tap can queue before AppContext publishes the
  // authenticated UID during cold start. Preserve only that exact account's
  // pending intent when the first matching UID arrives; a real account switch
  // still clears it immediately.
  const isMatchingColdStart = activeAccountUid === null && pendingNavigation?.accountUid === next;
  if (next !== activeAccountUid && !isMatchingColdStart) pendingNavigation = undefined;
  activeAccountUid = next;
}

export function getGroupExpenseNotificationAccountUid(): string | null {
  return activeAccountUid;
}

export function getGroupExpenseNotificationPreferences(uid: string | null | undefined): GroupExpenseNotificationPreferences {
  if (!uid) return { ...DEFAULT_PREFERENCES };
  const stored = readStorage<Partial<GroupExpenseNotificationPreferences> | null>(scopedKey(PREFERENCES_KEY, uid), null);
  return {
    enabled: stored?.enabled !== false,
    mutedGroupIds: Array.isArray(stored?.mutedGroupIds)
      ? [...new Set(stored!.mutedGroupIds!.filter((id): id is string => typeof id === 'string' && id.length > 0))].slice(0, MAX_CLAIMS)
      : [],
  };
}

export function setGroupExpenseNotificationsEnabled(uid: string | null | undefined, enabled: boolean): void {
  if (!uid) return;
  const current = getGroupExpenseNotificationPreferences(uid);
  writeStorage(scopedKey(PREFERENCES_KEY, uid), { ...current, enabled: Boolean(enabled) });
  emitPreferenceChange();
}

export function isGroupExpenseNotificationsMuted(uid: string | null | undefined, groupId: string): boolean {
  return Boolean(uid && getGroupExpenseNotificationPreferences(uid).mutedGroupIds.includes(groupId));
}

export function setGroupExpenseNotificationsMuted(uid: string | null | undefined, groupId: string, muted: boolean): void {
  if (!uid || !groupId) return;
  const current = getGroupExpenseNotificationPreferences(uid);
  const groups = new Set(current.mutedGroupIds);
  if (muted) groups.add(groupId); else groups.delete(groupId);
  writeStorage(scopedKey(PREFERENCES_KEY, uid), { ...current, mutedGroupIds: [...groups].slice(0, MAX_CLAIMS) });
  emitPreferenceChange();
}

function claim(operationId: string, uid: string, groupId: string): boolean {
  const key = scopedKey(CLAIMS_KEY, uid);
  const identity = `${uid}|${groupId}|${operationId}`;
  try {
    const existing = readStorage<unknown>(key, []);
    const claims = Array.isArray(existing) ? existing.filter((item): item is string => typeof item === 'string') : [];
    if (claims.includes(identity)) return false;
    localStorage.setItem(key, JSON.stringify([...claims.slice(Math.max(0, claims.length - MAX_CLAIMS + 1)), identity]));
    return true;
  } catch {
    return false;
  }
}

function stableHash(value: string): string {
  let hash = 0;
  for (const character of value) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) | 0;
  return Math.abs(hash).toString(36);
}

export function queueGroupNotificationNavigation(accountUid: string, groupId: string, expenseIds: string[] = []): void {
  if (!accountUid || !groupId || (activeAccountUid !== null && accountUid !== activeAccountUid)) return;
  pendingNavigation = { accountUid, groupId, expenseIds: [...new Set(expenseIds)].slice(0, 20) };
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(GROUP_NOTIFICATION_NAVIGATION));
}

export function peekGroupNotificationNavigation(expectedAccountUid: string | null | undefined): { groupId: string; expenseIds: string[] } | undefined {
  const pending = pendingNavigation;
  if (!pending || pending.accountUid !== (expectedAccountUid || null) || pending.accountUid !== activeAccountUid) return undefined;
  return { groupId: pending.groupId, expenseIds: pending.expenseIds };
}

export function takeGroupNotificationNavigation(
  expectedAccountUid: string | null | undefined,
  checked?: ReturnType<typeof peekGroupNotificationNavigation>,
): { groupId: string; expenseIds: string[] } | undefined {
  const pending = peekGroupNotificationNavigation(expectedAccountUid);
  if (checked && (pending?.groupId !== checked.groupId || pending.expenseIds !== checked.expenseIds)) return undefined;
  if (pending) pendingNavigation = undefined;
  return pending;
}

async function readAllMembers(repo: GroupExpenseRepository, groupId: string) {
  const members = [] as Awaited<ReturnType<GroupExpenseRepository['listMembers']>>['items'];
  let cursor: string | undefined;
  do {
    const page = await repo.listMembers(groupId, { limit: 200, ...(cursor ? { cursor } : {}) });
    members.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return members;
}

/**
 * Called only after an incremental reconciliation has committed its local
 * financial checkpoint. It reads existing local state and receipt evidence;
 * it never performs a cloud read or changes synchronization state.
 */
export async function notifyReconciledGroupExpenses(params: {
  uid: string;
  groupId: string;
  receipts: Iterable<ReconciledExpenseReceipt>;
  repo: GroupExpenseRepository;
}): Promise<void> {
  const { uid, groupId, repo } = params;
  if (!uid || uid !== activeAccountUid) return;
  const preferences = getGroupExpenseNotificationPreferences(uid);
  if (!preferences.enabled || preferences.mutedGroupIds.includes(groupId)) return;

  const group = await repo.getGroup(groupId);
  if (!group || group.deletedAt !== undefined || group.isTerminal || group.deletionStatus !== undefined && group.deletionStatus !== 'active' || group.cleanupStatus === 'cleanup_complete') return;
  const members = await readAllMembers(repo, groupId);
  if (uid !== activeAccountUid || !members.some(member => member.accountUid === uid && member.status === 'active' && member.deletedAt === undefined)) return;

  const candidates = [...params.receipts]
    .filter(({ data }) => data.operationType === 'expense.create' && data.entityType === 'expense'
      && data.groupId === groupId && typeof data.entityId === 'string'
      && typeof data.authenticatedUploaderUid === 'string'
      && data.authenticatedUploaderUid.length > 0 && data.authenticatedUploaderUid !== uid)
    .map(({ operationId, data }) => ({ operationId, entityId: data.entityId as string }))
    .filter((candidate, index, list) => list.findIndex(item => item.operationId === candidate.operationId) === index);
  if (!candidates.length) return;

  const eligible: typeof candidates = [];
  for (const candidate of candidates) {
    if (uid !== activeAccountUid) return;
    const details = await repo.getExpenseDetails(candidate.entityId);
    if (!details || details.expense.groupId !== groupId || details.expense.deletedAt !== undefined) continue;
    eligible.push(candidate);
  }
  if (!eligible.length || uid !== activeAccountUid) return;
  const currentMembers = await readAllMembers(repo, groupId);
  if (uid !== activeAccountUid || !currentMembers.some(member => member.accountUid === uid && member.status === 'active' && member.deletedAt === undefined)) return;

  const claimed = eligible.filter(candidate => claim(candidate.operationId, uid, groupId));
  if (!claimed.length || uid !== activeAccountUid) return;
  const expenseIds = claimed.map(candidate => candidate.entityId);
  const key = `group-expense:${groupId}:${stableHash(`${uid}|${groupId}|${claimed.map(item => item.operationId).sort().join('|')}`)}`;
  const count = claimed.length;
  await dispatchLocalNotification({
    key,
    title: count === 1 ? `New expense in ${group.name}` : `${count} new expenses in ${group.name}`,
    message: count === 1 ? 'A member added a new expense. Tap to review.' : 'Your group has new expenses. Tap to review.',
    type: 'group_expense',
    actionType: 'view_group',
    accountUid: uid,
    extra: { groupId, expenseIds },
    canPost: () => uid === activeAccountUid
      && getGroupExpenseNotificationPreferences(uid).enabled
      && !isGroupExpenseNotificationsMuted(uid, groupId),
  }).catch(error => {
    // Notification delivery is best effort and must never affect reconciliation.
    console.warn('[Group notifications] Local dispatch failed', error);
  });
}
