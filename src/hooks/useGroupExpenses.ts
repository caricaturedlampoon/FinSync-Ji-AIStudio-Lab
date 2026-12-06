/**
 * FinSync Group Expenses - React Hook
 * Central state management for multi-user group expenses.
 * Refactored in Phase 2 to use IndexedDbRepository (finsync_group_repository, schema v5)
 * as the authoritative local-first persistence store.
 */

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  SharedGroup,
  GroupMember,
  SharedExpense,
  SettlementRecord,
  GroupActivity,
  GroupBalanceSummary,
  GroupMemberRole,
  ExpensePayer,
  ExpenseSplit,
  GroupSplitMode,
  EmailSlotInvite,
  IdentityCorrectionRequest,
  MemberRemovalNotice,
  DetailedSyncState,
} from '../types/groupExpense';
import {
  getCurrentGroupUser,
  getCurrentUID,
  sharedRegistrationBlockReason,
  onGroupAuthStateChanged,
  ensureAuthenticated,
  requireSharedGroupSession,
  initFirebaseAuth,
  GroupAuthUser,
} from '../services/firebase/authService';
import { collection, doc, getDocFromServer, onSnapshot, query, where } from 'firebase/firestore';
import { startGroupSyncBridge, stopGroupSyncBridgeNow } from '../services/firebase/groupSyncBridge';
import { reconcileGroupFromServer, reconcileGroupsBounded } from '../services/firebase/groupRevisionReconciliation';
import { synchronizeGroupManually } from '../services/firebase/manualGroupSync';
import { decodeMemberDocument } from '../services/firebase/groupPublication';
import { loadExpenseAncestorProofs } from '../services/firebase/expenseWire';
import type { ExpenseIngestionDiagnostics } from '../services/firebase/expenseIngestion';
import {
  getGroupCloudStatus,
  getUserGroups,
  restoreGroupInCloud,
  type GroupOperationResult,
} from '../services/firebase/groupRepository';
import {
  computeGroupBalanceSummary,
  calculateExpenseSplitsPaise,
  createGroupMemberIdResolver,
  normalizeExpensePayers,
  parseGroupRupeesToPaise,
  parseGroupSignedRupeesToPaise,
  validateDirectSettlement,
} from '../utils/groupBalanceEngine';
import {
  ensureConstantGroupJoinCredentials,
  loadJoinTarget,
  redeemConstantJoinCredential,
  redeemInvitation,
  revokeInvitation,
  type ConstantGroupJoinCredentials,
} from '../services/firebase/invitationService';
import {
  acceptEmailSlotInvite as acceptEmailSlotInviteCloud,
  declineEmailSlotInvite as declineEmailSlotInviteCloud,
  subscribePendingEmailInvites,
} from '../services/firebase/emailSlotInviteService';
import {
  dismissRemovalNotice as dismissRemovalNoticeCloud,
  subscribeRemovalNotices,
} from '../services/firebase/removalNoticeService';
import {
  approveOrExecuteIdentityCorrection,
  cancelOrRejectIdentityCorrection,
  createIdentityCorrectionRequest,
  subscribeIdentityCorrectionRequests,
} from '../services/firebase/identityCorrectionService';
import { generateJoiningCode, generateSecretInviteToken } from '../services/invitationLinks';
import {
  buildCloudMetadataSyncPatch,
  processOutboxQueue,
  type ProcessOutboxResult,
} from '../services/firebase/outboxWorker';
import {
  CLOUD_GROUP_DELETION_ENABLED, assertNoPendingLocalMutationsForCloudDeletion, cleanupStaleUserGroupIndexEntry,
  confirmSharedGroupClosure, verifyServerGroupFinancialZero,
} from '../services/firebase/cloudGroupDeletion';
import {
  fetchAuthoritativeGroupCloudState,
  reconcileRestoredGroupsWithCloud,
  type AuthoritativeCloudGroupResult,
} from '../services/backupGroupReconciliation';
import { getFirestoreDB, isFirebaseAvailable } from '../services/firebase/firebaseConfig';
import { getGlobalGroupRepository } from '../groupExpenseRepository/indexedDbRepository';
import { executeSequencedGroupClosure } from '../groupExpenseRepository/groupDeletion';
import type {
  ActorContext,
  GroupDeletionEligibilityResult,
  GroupDeletionJournalRecord,
  GroupDeletionMode,
  GroupPaymentIntent,
  Page,
  PageRequest,
} from '../groupExpenseRepository/domain';
import type { ModeBDeletionImpactPreview } from '../utils/groupPassbookSync';
import {
  fetchSuggestedGroupsFromCloud,
  type SuggestedGroupCandidate,
} from '../services/firebase/suggestedGroups';
import { getRegistrationBlockReason, loadRegisteredProfileCache } from '../services/firebase/userRegistration';
import { isValidIndianMobile } from '../utils/phoneUtils';
import {
  createLatestRefresh,
  getGroupSettlementActor,
  getGroupHistoricalViewerMember,
  getGroupViewerMember,
  persistDiscoveredGroup,
  publicationMemberUid,
  readDeletedUiGroups,
  readGroupExpenseUi,
  readUiGroups,
} from './groupExpenseUiRepository';
import { buildClosedGroupHistory } from '../utils/closedGroupHistory';

export interface UseGroupExpensesReturn {
  // Auth & Registration
  groupUser: GroupAuthUser | null;
  isGroupAuthReady: boolean;
  registrationBlockReason: string | null;
  ensureGroupAuth: (guestName?: string) => Promise<GroupAuthUser>;

  // Groups
  myGroups: SharedGroup[];
  deletedGroups: SharedGroup[];
  multiDeviceDeletedGroups: SharedGroup[];
  isLoadingGroups: boolean;
  createGroup: (name: string, description?: string, avatarColor?: string) => Promise<GroupOperationResult | null>;
  updateGroup: (groupId: string, updates: Partial<SharedGroup>) => Promise<void>;
  archiveGroup: (groupId: string) => Promise<void>;
  unarchiveGroup: (groupId: string) => Promise<void>;
  deleteGroup: (groupId: string) => Promise<void>;
  restoreGroup: (groupId: string) => Promise<void>;
  hardDeleteGroupPermanently: (groupId: string) => Promise<void>;
  evaluateDeletionEligibility: (groupId: string) => Promise<GroupDeletionEligibilityResult>;
  computeModeBImpactPreview: (groupId: string) => Promise<ModeBDeletionImpactPreview>;
  deleteGroupWithMode: (params: {
    groupId: string;
    mode: GroupDeletionMode;
    expectedFingerprint?: string;
    unresolvedOperationDiscardConsent?: boolean;
    unresolvedOperationDiscardReason?: string;
  }) => Promise<GroupDeletionJournalRecord>;
  refreshGroups: () => Promise<void>;

  // Active Group
  activeGroupId: string | null;
  setActiveGroupId: (id: string | null) => void;
  activeGroup: SharedGroup | null;
  activeMembers: GroupMember[];
  activeExpenses: SharedExpense[];
  expenseIngestion: ExpenseIngestionDiagnostics;
  activeSettlements: SettlementRecord[];
  activeBalanceSummary: GroupBalanceSummary | null;
  activeActivities: GroupActivity[];
  isLoadingGroupDetail: boolean;

  // Members
  addMemberToGroup: (groupId: string, member: GroupMember) => Promise<void>;
  updateMemberEmail: (groupId: string, memberId: string, email: string | null) => Promise<void>;
  reinviteMember: (groupId: string, memberId: string, params: { email?: string | null; displayName?: string }) => Promise<void>;
  leaveGroup: (groupId: string, memberId: string) => Promise<void>;
  removeMemberFromGroup: (groupId: string, uid: string) => Promise<void>;
  updateMemberRoleInGroup: (groupId: string, uid: string, role: GroupMemberRole) => Promise<void>;

  // Identity Correction & Notices
  identityCorrectionRequests: IdentityCorrectionRequest[];
  requestIdentityCorrection: (params: {
    groupId: string;
    mode: 'transfer' | 'swap';
    sourceMemberId: string;
    targetMemberId?: string;
    targetEmail?: string;
  }) => Promise<IdentityCorrectionRequest>;
  confirmIdentityCorrection: (groupId: string, requestId: string) => Promise<{ status: 'approved' | 'completed' }>;
  cancelIdentityCorrection: (groupId: string, requestId: string, action: 'cancelled' | 'rejected', reason?: string) => Promise<void>;
  removalNotices: MemberRemovalNotice[];
  dismissRemovalNotice: (groupId: string) => Promise<void>;

  // Expenses
  addExpense: (params: {
    groupId: string;
    title: string;
    amountRupees: number | string;
    payers: Array<{ uid: string; displayName: string; amountRupees: number | string }>;
    splitMode: GroupSplitMode;
    participants: Array<{
      uid: string;
      displayName: string;
      amountRupees?: number | string;
      percentage?: number;
      shares?: number;
      adjustmentRupees?: number | string;
    }>;
    date: string;
    time?: string;
    categoryId?: string;
    categoryName?: string;
    description?: string;
    paymentIntent?: GroupPaymentIntent;
  }) => Promise<string | null>;
  editExpense: (groupId: string, expenseId: string, updates: Partial<SharedExpense>, intent?: GroupPaymentIntent) => Promise<void>;
  deleteExpense: (groupId: string, expenseId: string) => Promise<void>;

  // Settlements
  reviewSettlement: (groupId: string, payer: string, receiver: string, amount: string, date: string, simplified?: boolean) =>
    Promise<{
      valid: boolean;
      error?: string;
      outstandingPaise: number;
      maxAllowedPaise: number;
      suggestedPaise: number;
      possibleDuplicate: boolean;
      duplicateCandidates: SettlementRecord[];
    }>;
  createSettlement: (params: {
    groupId: string;
    settlementId: string;
    payerUID: string;
    payerName: string;
    receiverUID: string;
    receiverName: string;
    amountRupees: number | string;
    date: string;
    note?: string;
    paymentIntent?: GroupPaymentIntent;
  }) => Promise<string | null>;
  confirmSettlement: (groupId: string, settlementId: string) => Promise<void>;
  rejectSettlement: (groupId: string, settlementId: string, reason?: string) => Promise<void>;
  deleteSettlement: (groupId: string, settlementId: string) => Promise<void>;

  // Invitations & Smart Discovery
  pendingEmailInvites: EmailSlotInvite[];
  suggestedGroups: SuggestedGroupCandidate[];
  isLoadingSuggestedGroups: boolean;
  refreshSuggestedGroups: () => Promise<void>;
  joinSuggestedGroup: (suggestion: SuggestedGroupCandidate) => Promise<string>;
  acceptEmailInvite: (inviteId: string) => Promise<string>;
  declineEmailInvite: (inviteId: string) => Promise<void>;
  createInvitation: (groupId: string, groupName: string) => Promise<string>;
  getConstantJoinCredentials: (groupId: string, groupName: string) => Promise<ConstantGroupJoinCredentials>;
  revokeInvitation: (token: string) => Promise<void>;
  joinGroupViaInvite: (token: string, selectedMemberId: string) => Promise<string>;

  // Sync
  syncStatus: {
    pendingCount: number;
    failedCount: number;
    isAllSynced: boolean;
    byGroup: Record<string, {
      pendingCount: number;
      failedCount: number;
      lastError?: string;
      synchronizingCount?: number;
      temporaryFailureCount?: number;
      rejectedCount?: number;
      conflictCount?: number;
      publicationState?: 'local_only' | 'publication_pending' | 'published';
      detailedState?: DetailedSyncState;
    }>;
  };
  retrySyncFailures: (groupId?: string) => Promise<ProcessOutboxResult>;
  dismissGroupSyncErrors: (groupId: string) => Promise<number>;

  // Migration Status
  isMigrated: boolean;
  migrationError: string | null;

  // Errors
  lastError: string | null;
  clearError: () => void;
}

async function syncSharedLifecycle(groupId: string, expectedUid?: string) {
  const result = await processOutboxQueue({ groupId, expectedUid });
  if (!result.ok) throw new Error(result.lastError || result.message || 'Final group synchronization did not complete.');
}

async function prepareSharedMemberChange(
  repo: ReturnType<typeof getGlobalGroupRepository>, groupId: string, memberId: string,
  uid: string, leaving: boolean,
) {
  await requireSharedGroupSession(uid);
  const db = getFirestoreDB();
  if (!db) throw new Error('Shared membership changes require a Firebase connection.');
  await syncSharedLifecycle(groupId);
  const synced = await assertNoPendingLocalMutationsForCloudDeletion(repo, uid, groupId);
  if (!synced.ok) throw new Error(synced.reason);
  const financial = await verifyServerGroupFinancialZero(db, groupId, {
    targetMemberId: memberId,
    ...(leaving ? { targetUid: uid } : {}),
  });
  if (!financial.ok) throw new Error(financial.reason);
}

function getActorContext(groupUser: GroupAuthUser | null): ActorContext {
  const uid = groupUser?.uid || 'user_me';
  return {
    localIdentityId: uid,
    deviceId: 'device_default',
    authenticatedUploaderUid: uid !== 'user_me' ? uid : undefined,
  };
}

async function readLedgerPages<T>(readPage: (request: PageRequest) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await readPage({ limit: 200, cursor });
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

function toUiSplits(
  rows: ReadonlyArray<{ memberId: string; displayName: string; amountPaise: number; percentage?: number; shares?: number; adjustmentPaise?: number }>,
): ExpenseSplit[] {
  return rows.map(({ memberId, displayName, amountPaise, percentage, shares, adjustmentPaise }) => ({
    uid: memberId, displayName, amountPaise, percentage, shares, adjustmentPaise,
  }));
}

const HARD_DELETED_TOMBSTONES_KEY = 'finsync_hard_deleted_groups';

function hardDeletedTombstoneKey(groupId: string, accountKey?: string): string {
  return accountKey ? `${accountKey}::${groupId}` : groupId;
}

function readHardDeletedTombstones(): Record<string, number> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(HARD_DELETED_TOMBSTONES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function hasHardDeletedTombstone(groupId: string, accountKey: string): boolean {
  const current = readHardDeletedTombstones();
  return Number(current[hardDeletedTombstoneKey(groupId, accountKey)] || 0) > 0;
}

function markGroupHardDeletedTombstone(groupId: string, accountKey?: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const current = readHardDeletedTombstones();
    current[hardDeletedTombstoneKey(groupId, accountKey)] = Date.now();
    localStorage.setItem(HARD_DELETED_TOMBSTONES_KEY, JSON.stringify(current));
  } catch { /* ignore storage errors */ }
}

function clearHardDeletedTombstone(groupId: string, accountKey?: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const current = readHardDeletedTombstones();
    const scopedKey = hardDeletedTombstoneKey(groupId, accountKey);
    let changed = false;
    if (scopedKey in current) {
      delete current[scopedKey];
      changed = true;
    }
    if (accountKey && groupId in current) {
      delete current[groupId];
      changed = true;
    }
    if (changed) {
      localStorage.setItem(HARD_DELETED_TOMBSTONES_KEY, JSON.stringify(current));
    }
  } catch { /* ignore storage errors */ }
}

function toTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    const ms = (value as { toMillis: () => number }).toMillis();
    if (Number.isSafeInteger(ms) && ms >= 0) return ms;
  }
  return undefined;
}

export interface UseGroupExpensesLedgerCallbacks {
  previewGroupLedgerRemoval?: (
    groupId: string,
    knownIds?: { knownExpenseIds?: string[]; knownSettlementIds?: string[]; groupName?: string },
  ) => ModeBDeletionImpactPreview;
  applyGroupDeletionToPersonalLedger?: (params: {
    groupId: string;
    mode: GroupDeletionMode;
    knownExpenseIds?: string[];
    knownSettlementIds?: string[];
    groupName?: string;
    closedGroupHistory?: import('../types').ClosedGroupHistoryEntry[];
  }) => Promise<void>;
  clearModeBGroupTombstone?: (groupId: string) => void;
  clearModeAGroupTombstone?: (groupId: string) => void;
  markGroupTombstonedLocally?: (groupId: string, tombstoned: boolean) => void;
  verifyGroupDeletionLedgerState?: (params: {
    groupId: string;
    mode?: GroupDeletionMode;
    knownExpenseIds?: string[];
    knownSettlementIds?: string[];
  }) => Promise<{ ok: boolean; reason?: string }>;
}

export function useGroupExpenses(ledgerCallbacks?: UseGroupExpensesLedgerCallbacks): UseGroupExpensesReturn {
  const [groupUser, setGroupUser] = useState<GroupAuthUser | null>(null);
  const [isGroupAuthReady, setIsGroupAuthReady] = useState(false);
  const [myGroups, setMyGroups] = useState<SharedGroup[]>([]);
  const [deletedGroups, setDeletedGroups] = useState<SharedGroup[]>([]);
  const [isLoadingGroups, setIsLoadingGroups] = useState(false);

  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [activeGroup, setActiveGroup] = useState<SharedGroup | null>(null);
  const [activeMembers, setActiveMembers] = useState<GroupMember[]>([]);
  const [activeExpenses, setActiveExpenses] = useState<SharedExpense[]>([]);
  const [expenseIngestion, setExpenseIngestion] = useState<ExpenseIngestionDiagnostics>({ temporary: 0, recovery: 0, listenerUnavailable: false });
  const [activeSettlements, setActiveSettlements] = useState<SettlementRecord[]>([]);
  const [activeActivities, setActiveActivities] = useState<GroupActivity[]>([]);
  const [isLoadingGroupDetail, setIsLoadingGroupDetail] = useState(false);
  const [pendingEmailInvites, setPendingEmailInvites] = useState<EmailSlotInvite[]>([]);
  const [suggestedGroups, setSuggestedGroups] = useState<SuggestedGroupCandidate[]>([]);
  const [isLoadingSuggestedGroups, setIsLoadingSuggestedGroups] = useState(false);
  const [profileRevision, setProfileRevision] = useState(0);
  const [removalNotices, setRemovalNotices] = useState<MemberRemovalNotice[]>([]);
  const [identityCorrectionRequests, setIdentityCorrectionRequests] = useState<IdentityCorrectionRequest[]>([]);

  const [syncStatus, setSyncStatus] = useState<{
    pendingCount: number;
    failedCount: number;
    isAllSynced: boolean;
    byGroup: Record<string, {
      pendingCount: number;
      failedCount: number;
      lastError?: string;
      synchronizingCount?: number;
      temporaryFailureCount?: number;
      rejectedCount?: number;
      conflictCount?: number;
      publicationState?: 'local_only' | 'publication_pending' | 'published';
      detailedState?: DetailedSyncState;
    }>;
  }>({ pendingCount: 0, failedCount: 0, isAllSynced: true, byGroup: {} });
  const [lastError, setLastError] = useState<string | null>(null);
  const localCloudRecoveryRef = useRef<Map<string, AuthoritativeCloudGroupResult>>(new Map());

  // ─── Auth State ────────────────────────────────────────────────

  useEffect(() => {
    const accountKey = groupUser?.uid && groupUser.uid !== 'user_me' ? `account:${groupUser.uid}` : 'local:user_me';
    getGlobalGroupRepository().setActiveAccountKey(accountKey);
  }, [groupUser?.uid]);

  useEffect(() => {
    if (!isFirebaseAvailable()) {
      setIsGroupAuthReady(true);
      return;
    }

    const unsub = onGroupAuthStateChanged((user) => {
      setGroupUser(user);
      setIsGroupAuthReady(true);
    });

    return () => { unsub?.(); };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleProfileUpdate = () => setProfileRevision((prev) => prev + 1);
    window.addEventListener('finsync:profile-registration-updated', handleProfileUpdate);
    return () => window.removeEventListener('finsync:profile-registration-updated', handleProfileUpdate);
  }, []);

  const registrationBlockReason = useMemo(
    () => sharedRegistrationBlockReason(groupUser), [groupUser, profileRevision],
  );
  const sharedGroupUid = isGroupAuthReady && !registrationBlockReason ? groupUser?.uid ?? null : null;

  const ensureGroupAuth = useCallback(async (guestName?: string): Promise<GroupAuthUser> => {
    const current = getCurrentGroupUser();
    if (current) return current;
    if (groupUser) return groupUser;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const fallbackUser: GroupAuthUser = {
        uid: 'user_me',
        displayName: guestName || localStorage.getItem('finsync_username') || 'You',
        email: null,
        photoURL: null,
        providerData: [{ providerId: 'local' }],
      };
      setGroupUser(fallbackUser);
      return fallbackUser;
    }

    const initUser = await initFirebaseAuth().catch(() => null);
    if (initUser) {
      setGroupUser(initUser);
      return initUser;
    }

    const fallbackUser: GroupAuthUser = {
      uid: 'user_me',
      displayName: guestName || localStorage.getItem('finsync_username') || 'You',
      email: null,
      photoURL: null,
      providerData: [{ providerId: 'local' }],
    };
    setGroupUser(fallbackUser);
    return fallbackUser;
  }, [groupUser]);

  // ─── Repository-backed groups and active detail ─────────────

  const groupRefreshVersion = useRef(0);
  const refreshGroups = useCallback(async () => {
    const version = ++groupRefreshVersion.current;
    setIsLoadingGroups(true);
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const accountKey = groupUser?.uid && groupUser.uid !== 'user_me' ? `account:${groupUser.uid}` : 'local:user_me';
      const [groups, deleted] = await Promise.all([
        readUiGroups(repo, accountKey),
        readDeletedUiGroups(repo, accountKey),
      ]);
      if (version === groupRefreshVersion.current) {
        setMyGroups(groups);
        setDeletedGroups(deleted);
      }
    } catch (err: any) {
      setLastError(err?.message || 'Failed to load groups');
    } finally {
      if (version === groupRefreshVersion.current) setIsLoadingGroups(false);
    }
  }, [groupUser?.uid]);

  const refreshSyncStatus = useCallback(async () => {
    const uid = getCurrentGroupUser()?.uid;
    const status = await getGlobalGroupRepository().getCloudOutboxDetails(uid);
    if (getCurrentGroupUser()?.uid === uid) {
      setSyncStatus({
        pendingCount: status.pendingCount,
        failedCount: status.failedCount,
        isAllSynced: status.isAllSynced,
        byGroup: status.byGroup,
      });
    }
  }, []);

  useEffect(() => {
    void refreshGroups();
    const repo = getGlobalGroupRepository();
    const stop = repo.subscribeAll(change => {
      if (['group', 'member', 'expense', 'settlement', 'conflict'].includes(change.entityKind)) {
        void refreshGroups();
        void refreshSyncStatus().catch(() => {});
      }
    });
    return stop;
  }, [refreshGroups, refreshSyncStatus]);

  // Real-time cloud discovery & metadata reconciliation (soft-deletes, restores, joins)
  useEffect(() => {
    const uid = sharedGroupUid;
    if (!uid || uid === 'user_me') return;
    const db = getFirestoreDB();
    if (!db) return;

    let stopped = false;
    const memberSubscriptions = new Map<string, () => void>();
    const eligibleGroupIds = new Set<string>();
    const repo = getGlobalGroupRepository();
    const accountKey = `account:${uid}`;
    repo.setActiveAccountKey(accountKey);

    const fallbackIndexDiscovery = async () => {
      await repo.initialize();
      for (const entry of await getUserGroups(uid)) {
        if (stopped) return;
        if (await repo.isGroupTombstoned(entry.groupId, accountKey)) continue;
        if (await repo.getGroup(entry.groupId)) continue;
        const cloudStatus = await getGroupCloudStatus(entry.groupId);
        if (cloudStatus.status === 'missing' || cloudStatus.status === 'terminal') {
          await cleanupStaleUserGroupIndexEntry(db, uid, entry.groupId, cloudStatus.status).catch(() => {});
          continue;
        }
        const cloud = cloudStatus.group;
        if (!cloud || cloud.isDeleted === true || cloud.isTerminal === true) continue;
        try {
          await persistDiscoveredGroup(repo, entry.groupId, cloud, accountKey);
        } catch (error) {
          console.warn('[GroupExpenses] Shared group could not be validated for local discovery:', error);
        }
      }
      if (!stopped) await refreshGroups();
    };

    const groupsQuery = query(collection(db, 'groups'), where('memberUIDs', 'array-contains', uid));
    const unsubscribe = onSnapshot(
      groupsQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        void (async () => {
          await repo.initialize();
          const eligibleForRevisionSync: string[] = [];
          const snapshotGroupIds = new Set(snapshot.docs.map(row => row.id));
          for (const [knownGroupId, stopMembers] of memberSubscriptions) {
            if (!snapshotGroupIds.has(knownGroupId) || knownGroupId === activeGroupId) { stopMembers(); memberSubscriptions.delete(knownGroupId); }
          }
          for (const knownGroupId of [...eligibleGroupIds]) if (!snapshotGroupIds.has(knownGroupId)) eligibleGroupIds.delete(knownGroupId);
          for (const docSnap of snapshot.docs) {
            if (stopped) return;
            const data = docSnap.data() as Record<string, unknown>;
            if (await repo.isGroupTombstoned(docSnap.id, accountKey)) { eligibleGroupIds.delete(docSnap.id); continue; }

            const updatedAt = toTimestampMs(data.updatedAt) ?? Date.now();
            const deletedAt = data.isDeleted === true ? (toTimestampMs(data.deletedAt) ?? updatedAt) : undefined;
            const deletedBy = data.isDeleted === true && typeof data.deletedBy === 'string' ? data.deletedBy : undefined;
            const deletedByName = data.isDeleted === true && typeof data.deletedByName === 'string' ? data.deletedByName : undefined;
            const inviteToken = typeof data.inviteToken === 'string' && data.inviteToken ? data.inviteToken : undefined;
            const accessCode = typeof data.accessCode === 'string' && data.accessCode ? data.accessCode : undefined;
            const inviteTokenStatus = data.inviteTokenStatus === 'revoked' ? 'revoked' as const : inviteToken ? 'active' as const : undefined;
            const accessCodeStatus = data.accessCodeStatus === 'revoked' ? 'revoked' as const : accessCode ? 'active' as const : undefined;
            const cloudDeletedMemberUIDs = Array.isArray(data.deletedMemberUIDs)
              ? data.deletedMemberUIDs.filter((u): u is string => typeof u === 'string' && u.length > 0)
              : undefined;

            const existing = await repo.getGroup(docSnap.id);
            if (docSnap.id !== activeGroupId && !memberSubscriptions.has(docSnap.id) && data.isTerminal !== true && data.isDeleted !== true) {
              const memberUnsubscribe = onSnapshot(collection(db, 'groups', docSnap.id, 'members'), { includeMetadataChanges: true }, memberSnapshot => {
                if (stopped || memberSnapshot.metadata.fromCache || memberSnapshot.metadata.hasPendingWrites || getCurrentUID() !== uid) return;
                void (async () => {
                  for (const { doc: memberDoc } of memberSnapshot.docChanges().filter(change => change.type === 'added' || change.type === 'modified')) {
                    if (stopped || getCurrentUID() !== uid) return;
                    try {
                      const record = await decodeMemberDocument(docSnap.id, memberDoc.id, memberDoc.data() as Record<string, unknown>);
                      if (record.requireVerifiedCausality && record.parentOperationIds?.length) {
                        const known = await repo.getFinancialKnownOperationIds(docSnap.id, memberDoc.id, 'member');
                        try { record.ancestorProofs = await loadExpenseAncestorProofs(record, known, async operationId =>
                          (await getDocFromServer(doc(db, 'groups', docSnap.id, 'operationReceipts', operationId))).data()); } catch (error) {
                          if ((error as { kind?: string }).kind !== 'legacy-ancestry') throw error;
                          const { requireVerifiedCausality: _required, ancestorProofs: _proofs, ...legacyRecord } = record;
                          await repo.applyRemoteRecord(legacyRecord);
                          continue;
                        }
                      }
                      await repo.applyRemoteRecord({ ...record, acceptVerifiedSharedHead: true });
                    } catch (error) { console.warn('[GroupMembershipSync] Member update could not be applied', { code: typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'invalid-member' }); }
                  }
                })();
              }, error => console.warn('[GroupMembershipSync] Member listener failed', { code: typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'listener-failed' }));
              memberSubscriptions.set(docSnap.id, memberUnsubscribe);
            }
            const cloudSyncPatch = buildCloudMetadataSyncPatch(data, existing);
            if (data.isTerminal === true) {
              eligibleGroupIds.delete(docSnap.id);
              await cleanupStaleUserGroupIndexEntry(db, uid, docSnap.id, 'terminal').catch(() => {});
              if (existing) {
                await repo.syncCloudGroupMetadata(docSnap.id, cloudSyncPatch).catch(() => {});
              }
              continue;
            }

            if (existing) {
              await repo.syncCloudGroupMetadata(docSnap.id, cloudSyncPatch).catch(() => {});
              if (!existing.deletedAt && existing.publicationState !== 'local_only' && data.isDeleted !== true) {
                eligibleGroupIds.add(docSnap.id);
                if (docSnap.id !== activeGroupId) eligibleForRevisionSync.push(docSnap.id);
              } else eligibleGroupIds.delete(docSnap.id);
              continue;
            }

            if (data.isDeleted === true) continue;

            if (hasHardDeletedTombstone(docSnap.id, accountKey)) {
              continue;
            }

            try {
              await persistDiscoveredGroup(repo, docSnap.id, { ...data, id: docSnap.id } as Partial<SharedGroup>, accountKey);
              eligibleGroupIds.add(docSnap.id);
              if (docSnap.id !== activeGroupId) eligibleForRevisionSync.push(docSnap.id);
            } catch (error) {
              console.warn('[GroupExpenses] Shared group could not be validated for local discovery:', error);
            }
          }
          if (!stopped && eligibleForRevisionSync.length) await reconcileGroupsBounded(eligibleForRevisionSync, uid, 2);
          if (!stopped) await refreshGroups();
        })().catch(error => {
          if (!stopped) console.warn('[GroupExpenses] Group discovery reconciliation warning:', error);
        });
      },
      () => {
        if (!stopped) {
          void fallbackIndexDiscovery().catch(error => {
            if (!stopped) console.warn('[GroupExpenses] Group discovery fallback warning:', error);
          });
        }
      },
    );

    const resumeRevisionSync = () => {
      if (stopped || getCurrentUID() !== uid || (typeof navigator !== 'undefined' && !navigator.onLine) ||
          (typeof document !== 'undefined' && document.visibilityState !== 'visible')) return;
      void reconcileGroupsBounded([...eligibleGroupIds].filter(id => id !== activeGroupId), uid, 2);
    };
    if (typeof window !== 'undefined') window.addEventListener('online', resumeRevisionSync);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', resumeRevisionSync);

    void reconcileRestoredGroupsWithCloud({ repo, uid, accountKey }).then(() => {
      if (!stopped) void refreshGroups();
    }).catch(() => {});

    return () => {
      stopped = true;
      unsubscribe();
      if (typeof window !== 'undefined') window.removeEventListener('online', resumeRevisionSync);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', resumeRevisionSync);
      eligibleGroupIds.clear();
      for (const stopMembers of memberSubscriptions.values()) stopMembers();
      memberSubscriptions.clear();
    };
  }, [sharedGroupUid, refreshGroups, activeGroupId]);

  useEffect(() => {
    if (!activeGroupId) {
      setActiveGroup(null);
      setActiveMembers([]);
      setActiveExpenses([]);
      setExpenseIngestion({ temporary: 0, recovery: 0, listenerUnavailable: false });
      setActiveSettlements([]);
      setActiveActivities([]);
      setIsLoadingGroupDetail(false);
      return;
    }

    const groupId = activeGroupId;
    const repo = getGlobalGroupRepository();
    setActiveGroup(null);
    setActiveMembers([]);
    setActiveExpenses([]);
    setActiveSettlements([]);
    setActiveActivities([]);
    setExpenseIngestion({ temporary: 0, recovery: 0, listenerUnavailable: false });
    setIsLoadingGroupDetail(true);
    const refresh = createLatestRefresh(async () => {
      await repo.initialize();
      const accountKey = groupUser?.uid && groupUser.uid !== 'user_me' ? `account:${groupUser.uid}` : 'local:user_me';
      return readGroupExpenseUi(repo, groupId, { includeDeleted: false, accountKey });
    }, snapshot => {
      setActiveGroup(snapshot.group);
      setActiveMembers(snapshot.members);
      setActiveExpenses(snapshot.expenses);
      setActiveSettlements(snapshot.settlements);
      setActiveActivities(snapshot.activities);
      setIsLoadingGroupDetail(false);
    }, (error: unknown) => {
      setIsLoadingGroupDetail(false);
      setLastError(error instanceof Error ? error.message : 'Failed to load group details');
    });

    const stopRepository = repo.subscribe(groupId, change => {
      if (['group', 'member', 'expense', 'settlement'].includes(change.entityKind)) refresh.schedule();
    });
    refresh.schedule();
    return () => {
      refresh.stop();
      stopRepository();
    };
  }, [activeGroupId, groupUser?.uid]);

  // Attach cloud sync bridge & identity correction listener ONLY for authenticated non-local users
  // and shared/publishing groups (publicationState !== 'local_only'). Reacts live when a local group is published.
  const activeGroupSyncEligibility = Boolean(
    activeGroupId &&
    sharedGroupUid &&
    activeGroup?.id === activeGroupId &&
    activeGroup.publicationState !== 'local_only' &&
    !activeGroup.isTerminal &&
    activeGroup.cleanupStatus !== 'cleanup_complete',
  );

  useEffect(() => {
    const uid = sharedGroupUid;
    if (!activeGroupId || !activeGroupSyncEligibility || !uid || uid === 'user_me') {
      setExpenseIngestion({ temporary: 0, recovery: 0, listenerUnavailable: false });
      setIdentityCorrectionRequests([]);
      if (activeGroupId && (!uid || uid === 'user_me')) {
        stopGroupSyncBridgeNow(activeGroupId);
      }
      return;
    }

    const groupId = activeGroupId;
    const stopBridge = startGroupSyncBridge(groupId, setExpenseIngestion);
    const stopIdentity = subscribeIdentityCorrectionRequests(groupId, setIdentityCorrectionRequests);
    return () => {
      stopBridge();
      stopIdentity();
    };
  }, [activeGroupId, activeGroupSyncEligibility, sharedGroupUid]);

  useEffect(() => {
    const email = sharedGroupUid ? groupUser?.email ?? null : null;
    return subscribePendingEmailInvites(email, setPendingEmailInvites);
  }, [sharedGroupUid, groupUser?.email]);

  const refreshSuggestedGroups = useCallback(async () => {
    const uid = sharedGroupUid;
    if (!uid || uid === 'user_me') {
      setSuggestedGroups([]);
      return;
    }
    setIsLoadingSuggestedGroups(true);
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const accountKey = `account:${uid}`;
      const [localActive, localDeleted, tombstones] = await Promise.all([
        readUiGroups(repo, accountKey),
        readDeletedUiGroups(repo, accountKey),
        repo.listGroupTombstones(accountKey),
      ]);
      const existingLocalGroupIds = new Set<string>([
        ...localActive.map((g) => g.id),
        ...localDeleted.map((g) => g.id),
      ]);
      const blockedTombstoneGroupIds = new Set<string>(
        tombstones
          .filter((row) => row.clearedAt === undefined && row.deletionMode === 'remove_ledger')
          .map((row) => row.groupId),
      );
      const candidates = await fetchSuggestedGroupsFromCloud({
        uid,
        email: groupUser?.email,
        emailVerified: groupUser?.emailVerified !== false,
        existingLocalGroupIds,
        blockedTombstoneGroupIds,
      });
      setSuggestedGroups(candidates);
    } catch {
      setSuggestedGroups([]);
    } finally {
      setIsLoadingSuggestedGroups(false);
    }
  }, [sharedGroupUid, groupUser?.email, groupUser?.emailVerified]);

  useEffect(() => {
    void refreshSuggestedGroups();
  }, [refreshSuggestedGroups, myGroups.length, pendingEmailInvites.length]);

  useEffect(() => {
    return subscribeRemovalNotices(sharedGroupUid ?? '', setRemovalNotices);
  }, [sharedGroupUid]);

  // ─── Balance Summary (computed) ───────────────────────────────

  const activeBalanceSummary = useMemo(() => {
    if (!activeGroupId || activeMembers.length === 0) return null;
    const memberUIDs = activeMembers.map(m => m.memberId);
    return computeGroupBalanceSummary(
      activeGroupId,
      memberUIDs,
      activeMembers,
      activeExpenses,
      activeSettlements
    );
  }, [activeGroupId, activeMembers, activeExpenses, activeSettlements]);

  // ─── Sync Status Polling ──────────────────────────────────────

  useEffect(() => {
    const refresh = () => { void refreshSyncStatus().catch(() => {}); };
    refresh();
    const interval = setInterval(refresh, 5000);
    return () => clearInterval(interval);
  }, [groupUser?.uid, refreshSyncStatus]);

  // ─── Group CRUD (IDB Authoritative + Cloud Sync) ──────────────

  const isCreatingGroupRef = useRef(false);

  const createGroupFn = useCallback<UseGroupExpensesReturn['createGroup']>(async (name, description, avatarColor) => {
    if (isCreatingGroupRef.current) {
      console.warn('[FinSync:Safeguard] Group creation already in progress, blocking duplicate call.');
      return null;
    }
    isCreatingGroupRef.current = true;
    try {
      const user = await ensureGroupAuth();
      const repo = getGlobalGroupRepository();
      await repo.initialize();

      const groupId = `g_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      const actor = getActorContext(user);
      const now = Date.now();

      const cachedProfile = user.uid !== 'user_me' ? loadRegisteredProfileCache(user.uid) : null;
      const registeredMobile = cachedProfile?.mobile && isValidIndianMobile(cachedProfile.mobile)
        ? cachedProfile.mobile
        : undefined;

      // 1. Commit atomically to IndexedDB first (Authoritative local-first store, local_only hold-back)
      await repo.createGroupWithAdminMember({
        id: groupId,
        name,
        description: description || '',
        currency: 'INR',
        inviteToken: generateSecretInviteToken(28),
        inviteTokenStatus: 'active',
        accessCode: generateJoiningCode(8),
        accessCodeStatus: 'active',
        createdAt: now,
        updatedAt: now,
      }, {
        id: `m_${groupId}`,
        groupId,
        displayName: cachedProfile?.name || user.displayName || 'Owner',
        ...(registeredMobile ? { phone: registeredMobile } : {}),
        role: 'admin',
        status: 'active',
        accountUid: user.uid,
        createdAt: now,
        updatedAt: now,
      }, actor);

      await refreshGroups();
      setActiveGroupId(groupId);

      return { groupId, status: 'pending', errorMessage: 'Group saved locally (held until invitation shared).' };
    } catch (err: any) {
      setLastError(err?.message || 'Failed to create group');
      throw err;
    } finally {
      isCreatingGroupRef.current = false;
    }
  }, [ensureGroupAuth, refreshGroups, setActiveGroupId]);

  const updateGroupFn = useCallback(async (groupId: string, updates: Partial<SharedGroup>) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const actor = getActorContext(groupUser);
      await repo.updateGroup(groupId, {
        ...(updates.name !== undefined ? { name: updates.name.trim() } : {}),
        ...(updates.logoDataUrl !== undefined ? { logoDataUrl: updates.logoDataUrl } : {}),
        ...(updates.description !== undefined ? { description: updates.description } : {}),
        ...(updates.currency !== undefined ? { currency: updates.currency } : {}),
        ...(updates.isArchived !== undefined ? { archivedAt: updates.isArchived ? Date.now() : undefined } : {}),
      }, actor);

      await refreshGroups();
    } catch (err: any) {
      setLastError(err?.message || 'Failed to update group');
      throw err;
    }
  }, [groupUser, refreshGroups]);

  const archiveGroupFn = useCallback(async (groupId: string) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const accountKey = groupUser?.uid && groupUser.uid !== 'user_me' ? `account:${groupUser.uid}` : 'local:user_me';
      await repo.setGroupArchivedLocally(groupId, accountKey, true);

      await refreshGroups();
    } catch (err: any) {
      setLastError(err?.message || 'Failed to archive group');
      throw err;
    }
  }, [groupUser, refreshGroups]);

  const unarchiveGroupFn = useCallback(async (groupId: string) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const accountKey = groupUser?.uid && groupUser.uid !== 'user_me' ? `account:${groupUser.uid}` : 'local:user_me';
      await repo.setGroupArchivedLocally(groupId, accountKey, false);

      await refreshGroups();
    } catch (err: any) {
      setLastError(err?.message || 'Failed to unarchive group');
      throw err;
    }
  }, [groupUser, refreshGroups]);

  const deleteGroupFn = useCallback(async (groupId: string) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const group = await repo.getGroup(groupId);
      if (group?.publicationState !== 'local_only' || group.publicationIntent) {
        throw new Error('Use Close or Delete Group to check eligibility for a shared group.');
      }
      await repo.markGroupDeletedLocally(groupId, {
        deletedAt: Date.now(),
        deletedBy: groupUser?.uid || 'user_me',
        deletedByName: groupUser?.displayName || 'Member',
        unpublishedOnly: true,
      });

      setActiveGroupId(null);
      await refreshGroups();
    } catch (err: any) {
      setLastError(err?.message || 'Failed to delete group');
      throw err;
    }
  }, [groupUser, refreshGroups, setActiveGroupId]);

  const restoreGroupFn = useCallback(async (groupId: string) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const group = await repo.getGroup(groupId);
      if (!group) throw new Error('Group does not exist.');
      if (group.publicationState !== 'local_only' || group.publicationIntent) {
        await restoreGroupInCloud(repo, groupId, groupUser?.uid);
      }
      const accountKey = groupUser?.uid && groupUser.uid !== 'user_me' ? `account:${groupUser.uid}` : 'local:user_me';
      await repo.restoreGroupLocally(groupId);
      clearHardDeletedTombstone(groupId, accountKey);
      await refreshGroups();
    } catch (err: any) {
      setLastError(err?.message || 'Failed to restore group');
      throw err;
    }
  }, [groupUser?.uid, refreshGroups]);

  const hardDeleteGroupPermanentlyFn = useCallback(async (groupId: string) => {
    try {
      const repo = getGlobalGroupRepository();
      const accountKey = groupUser?.uid && groupUser.uid !== 'user_me' ? `account:${groupUser.uid}` : 'local:user_me';
      await repo.hardDeleteGroupPermanently(groupId, groupUser?.uid || 'user_me');
      stopGroupSyncBridgeNow(groupId);
      markGroupHardDeletedTombstone(groupId, accountKey);
      ledgerCallbacks?.markGroupTombstonedLocally?.(groupId, true);
      setActiveGroupId(prev => (prev === groupId ? null : prev));
      await refreshGroups();
    } catch (err: any) {
      setLastError(err?.message || 'Failed to permanently delete group');
      throw err;
    }
  }, [groupUser?.uid, ledgerCallbacks, refreshGroups, setActiveGroupId]);

  const evaluateDeletionEligibilityFn = useCallback<UseGroupExpensesReturn['evaluateDeletionEligibility']>(async (groupId) => {
    const repo = getGlobalGroupRepository();
    await repo.initialize();
    const uid = groupUser?.uid;
    const accountKey = uid && uid !== 'user_me' ? `account:${uid}` : 'local:user_me';
    repo.setActiveAccountKey(accountKey);
    let result = await repo.evaluateGroupDeletionEligibility(groupId, accountKey, uid);
    if (result.actionType === 'local_remove' || result.publicationState === 'local_only') return result;
    const needsRecoveryProbe = !result.eligible && (
      result.pendingCloudOutboxCount > 0 ||
      result.rejectedCloudOutboxCount > 0 ||
      result.unresolvedConflictCount > 0 ||
      result.actionType === 'terminal_close'
    );
    if (!needsRecoveryProbe) return result;
    const group = await repo.getGroup(groupId);
    if (!group || group.publicationState === 'local_only') return result;

    const cloud = await fetchAuthoritativeGroupCloudState(groupId);
    localCloudRecoveryRef.current.set(groupId, cloud);
    if (cloud.status === 'not_found') {
      result = await repo.evaluateGroupDeletionEligibility(groupId, accountKey, uid, {
        verifiedCloudAbsence: true,
        cloudRecoveryStatus: 'not_found',
      });
      return { ...result, cloudRecoveryStatus: 'not_found' };
    }
    if (cloud.status === 'found') {
      const patch = buildCloudMetadataSyncPatch(cloud.data, group);
      const isTerminal = cloud.data.isTerminal === true ||
        cloud.data.deletionStatus === 'terminal' || cloud.data.deletionStatus === 'cleanup_complete';
      if (isTerminal) await repo.syncCloudGroupMetadata(groupId, patch);
      return { ...result, cloudRecoveryStatus: isTerminal ? 'terminal' : 'found' };
    }
    return {
      ...result,
      eligible: false,
      cloudRecoveryStatus: cloud.status,
      reasons: [...result.reasons, cloud.message],
    };
  }, [groupUser?.uid]);

  const computeModeBImpactPreviewFn = useCallback<UseGroupExpensesReturn['computeModeBImpactPreview']>(async (groupId) => {
    if (!ledgerCallbacks?.previewGroupLedgerRemoval) {
      throw new Error('Personal ledger preview service is unavailable.');
    }
    const repo = getGlobalGroupRepository();
    await repo.initialize();
    const [group, expenses, settlements] = await Promise.all([
      repo.getGroup(groupId),
      readLedgerPages((page) => repo.listExpenses(groupId, page)),
      readLedgerPages((page) => repo.listSettlements(groupId, page)),
    ]);
    return ledgerCallbacks.previewGroupLedgerRemoval(groupId, {
      knownExpenseIds: expenses.map((e) => e.id),
      knownSettlementIds: settlements.map((s) => s.id),
      groupName: group?.name,
    });
  }, [ledgerCallbacks]);

  const deleteGroupWithModeFn = useCallback<UseGroupExpensesReturn['deleteGroupWithMode']>(
    async ({ groupId, mode, expectedFingerprint, unresolvedOperationDiscardConsent, unresolvedOperationDiscardReason }) => {
      const uid = groupUser?.uid || 'user_me';
      const accountKey = uid !== 'user_me' ? `account:${uid}` : 'local:user_me';
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      repo.setActiveAccountKey(accountKey);
      const groupRecord = await repo.getGroup(groupId);
      const groupName = groupRecord?.name;
      const actor = getActorContext(groupUser);
      let cloudAbsenceStatus: 'not_found' | undefined =
        localCloudRecoveryRef.current.get(groupId)?.status === 'not_found' ? 'not_found' : undefined;
      if (cloudAbsenceStatus && groupRecord && groupRecord.publicationState !== 'local_only') {
        const cloud = await fetchAuthoritativeGroupCloudState(groupId);
        localCloudRecoveryRef.current.set(groupId, cloud);
        if (cloud.status !== 'not_found') {
          cloudAbsenceStatus = undefined;
          if (cloud.status === 'permission_denied') throw new Error(`Cloud access was denied; the local group was not removed. ${cloud.message}`);
          if (cloud.status === 'network_error') throw new Error(`Cloud availability could not be verified; the local group was not removed. ${cloud.message}`);
          throw new Error('The group is still present in the cloud; synchronize or complete ordinary group closure before local removal.');
        }
      }

      try {
        const journal = await executeSequencedGroupClosure({
          repo,
          groupId,
          mode,
          accountKey,
          actorUid: uid,
          accountUid: uid !== 'user_me' ? uid : undefined,
          actor,
          cloudDeletionEnabled: CLOUD_GROUP_DELETION_ENABLED,
          cloudAbsenceStatus,
          unresolvedOperationDiscardConsent,
          unresolvedOperationDiscardReason,
          syncGroupOutbox: gid => syncSharedLifecycle(gid, uid),
          confirmCloudClosure: CLOUD_GROUP_DELETION_ENABLED ? gid => confirmSharedGroupClosure(repo, gid, uid) : undefined,
          onBeforeLocalPurge: (gid) => {
            ledgerCallbacks?.markGroupTombstonedLocally?.(gid, true);
          },
          expectedFingerprint,
          computeFingerprint: ledgerCallbacks?.previewGroupLedgerRemoval
            ? ({ groupId: gid, knownExpenseIds, knownSettlementIds }) =>
                ledgerCallbacks.previewGroupLedgerRemoval!(gid, {
                  knownExpenseIds,
                  knownSettlementIds,
                  groupName,
                }).fingerprint
            : undefined,
          stopSyncBridge: stopGroupSyncBridgeNow,
          applyPersonalLedgerDeletion: async ({ groupId: gid, mode: m, knownExpenseIds, knownSettlementIds }) => {
            let closedGroupHistory: import('../types').ClosedGroupHistoryEntry[] | undefined;
            if (m === 'keep_ledger') {
              const snapshot = await readGroupExpenseUi(repo, gid, { accountKey });
              if (!snapshot.group) throw new Error('Group history is unavailable; Keep Ledger could not capture a durable history snapshot.');
              const viewer = getGroupHistoricalViewerMember(snapshot.group, snapshot.members, uid);
              if (!viewer) throw new Error('The current account could not be matched to a group member; Keep Ledger was not started.');
              closedGroupHistory = buildClosedGroupHistory({ ...snapshot, group: snapshot.group, selfMemberId: viewer.memberId });
            }
            if (ledgerCallbacks?.applyGroupDeletionToPersonalLedger) {
              await ledgerCallbacks.applyGroupDeletionToPersonalLedger({
                groupId: gid,
                mode: m,
                knownExpenseIds,
                knownSettlementIds,
                groupName,
                closedGroupHistory,
              });
            }
          },
          verifyPersonalLedgerBalances: ledgerCallbacks?.verifyGroupDeletionLedgerState
            ? ({ groupId: gid, mode: m, knownExpenseIds, knownSettlementIds }) =>
                ledgerCallbacks.verifyGroupDeletionLedgerState!({
                  groupId: gid,
                  mode: m,
                  knownExpenseIds,
                  knownSettlementIds,
                })
            : undefined,
        });
        markGroupHardDeletedTombstone(groupId, accountKey);
        setActiveGroupId((prev) => (prev === groupId ? null : prev));
        await refreshGroups();
        return journal;
      } catch (err: any) {
        const tombstoned = await repo.isGroupTombstoned(groupId, accountKey).catch(() => false);
        if (!tombstoned) {
          ledgerCallbacks?.markGroupTombstonedLocally?.(groupId, false);
        }
        setLastError(err?.message || 'Failed to delete group');
        throw err;
      }
    },
    [groupUser?.uid, ledgerCallbacks, refreshGroups],
  );

  const multiDeviceDeletedGroups = useMemo(() => {
    const uid = groupUser?.uid;
    if (!uid || uid === 'user_me') return [];
    return myGroups.filter((g) => g.cloudDeletedMemberUIDs?.includes(uid));
  }, [myGroups, groupUser?.uid]);

  // ─── Members ──────────────────────────────────────────────────

  const addMemberToGroup = useCallback(async (groupId: string, member: GroupMember) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const actor = getActorContext(groupUser);
      await repo.createMember({
        id: member.memberId,
        groupId,
        displayName: member.displayName,
        role: member.role,
        status: member.status,
        accountUid: member.uid,
        ...(member.email ? { email: member.email.trim().toLowerCase() } : {}),
        ...(member.phone ? { phone: member.phone.trim() } : {}),
        ...(member.upiId ? { upiId: member.upiId.trim() } : {}),
        ...(member.photoURL ? { photoURL: member.photoURL } : {}),
        ...(member.invitedBy ? { invitedBy: member.invitedBy } : {}),
        createdAt: member.joinedAt,
        updatedAt: Date.now(),
      }, actor);
    } catch (err: any) {
      setLastError(err?.message || 'Failed to add member');
      throw err;
    }
  }, [groupUser]);

  const updateMemberEmail = useCallback(async (groupId: string, memberId: string, email: string | null) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const actor = getActorContext(groupUser);
      const normalized = email?.trim().toLowerCase() || null;
      await repo.updateMember(groupId, memberId, { email: normalized }, actor);
    } catch (err: any) {
      setLastError(err?.message || 'Failed to update member email');
      throw err;
    }
  }, [groupUser]);

  const reinviteMember = useCallback(async (groupId: string, memberId: string, params: { email?: string | null; displayName?: string }) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const actor = getActorContext(groupUser);
      await repo.reinviteMember(groupId, memberId, {
        email: params.email,
        displayName: params.displayName,
        invitedBy: groupUser?.uid && groupUser.uid !== 'user_me' ? groupUser.uid : undefined,
      }, actor);
    } catch (err: any) {
      setLastError(err?.message || 'Failed to re-invite member');
      throw err;
    }
  }, [groupUser]);

  const leaveGroup = useCallback(async (groupId: string, memberId: string) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const group = await repo.getGroup(groupId);
      const isSharedGroup = Boolean(group && (group.publicationState !== 'local_only' || group.publicationIntent));
      if (isSharedGroup) {
        if (!CLOUD_GROUP_DELETION_ENABLED) throw new Error('Shared cloud departure is disabled in this release.');
        await prepareSharedMemberChange(repo, groupId, memberId, groupUser?.uid ?? 'user_me', true);
      }
      const accountKey = groupUser?.uid && groupUser.uid !== 'user_me' ? `account:${groupUser.uid}` : 'local:user_me';
      const snapshot = await readGroupExpenseUi(repo, groupId, { accountKey });
      const viewer = snapshot.group ? getGroupViewerMember(snapshot.group, snapshot.members, groupUser?.uid ?? 'user_me') : undefined;
      const actor = {
        ...getActorContext(groupUser),
        ...(viewer ? { actorMemberId: viewer.memberId } : {}),
      };
      await repo.leaveGroup(groupId, memberId, actor);
      if (isSharedGroup) await syncSharedLifecycle(groupId);
    } catch (err: any) {
      setLastError(err?.message || 'Failed to leave group');
      throw err;
    }
  }, [groupUser]);

  const removeMemberFromGroup = useCallback(async (groupId: string, uid: string) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const group = await repo.getGroup(groupId);
      const isSharedGroup = Boolean(group && (group.publicationState !== 'local_only' || group.publicationIntent));
      if (isSharedGroup) {
        if (!CLOUD_GROUP_DELETION_ENABLED) throw new Error('Shared member removal is disabled in this release.');
        await prepareSharedMemberChange(repo, groupId, uid, groupUser?.uid ?? 'user_me', false);
      }
      const accountKey = groupUser?.uid && groupUser.uid !== 'user_me' ? `account:${groupUser.uid}` : 'local:user_me';
      const snapshot = await readGroupExpenseUi(repo, groupId, { accountKey });
      const viewer = snapshot.group ? getGroupViewerMember(snapshot.group, snapshot.members, groupUser?.uid ?? 'user_me') : undefined;
      const actor = {
        ...getActorContext(groupUser),
        ...(viewer ? { actorMemberId: viewer.memberId } : {}),
      };
      await repo.removeMember(groupId, uid, actor);
      if (isSharedGroup) await syncSharedLifecycle(groupId);
    } catch (err: any) {
      setLastError(err?.message || 'Failed to remove member');
      throw err;
    }
  }, [groupUser]);

  const updateMemberRoleInGroup = useCallback(async (groupId: string, uid: string, role: GroupMemberRole) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const actor = getActorContext(groupUser);
      await repo.updateMember(groupId, uid, { role }, actor);
    } catch (err: any) {
      setLastError(err?.message || 'Failed to update role');
    }
  }, [groupUser]);

  const requestIdentityCorrection = useCallback<UseGroupExpensesReturn['requestIdentityCorrection']>(async (params) => {
    try {
      const user = await ensureGroupAuth();
      const repo = getGlobalGroupRepository();
      return await createIdentityCorrectionRequest(repo, params, user);
    } catch (err: any) {
      setLastError(err?.message || 'Failed to request identity correction');
      throw err;
    }
  }, [ensureGroupAuth]);

  const confirmIdentityCorrection = useCallback<UseGroupExpensesReturn['confirmIdentityCorrection']>(async (groupId, requestId) => {
    try {
      const user = await ensureGroupAuth();
      const repo = getGlobalGroupRepository();
      const result = await approveOrExecuteIdentityCorrection(repo, groupId, requestId, user);
      if (result.status === 'completed') {
        await refreshGroups().catch(() => {});
      }
      return { status: result.status };
    } catch (err: any) {
      setLastError(err?.message || 'Failed to confirm identity correction');
      throw err;
    }
  }, [ensureGroupAuth, refreshGroups]);

  const cancelIdentityCorrection = useCallback<UseGroupExpensesReturn['cancelIdentityCorrection']>(async (groupId, requestId, action, reason) => {
    try {
      await cancelOrRejectIdentityCorrection(groupId, requestId, action, reason);
    } catch (err: any) {
      setLastError(err?.message || 'Failed to update identity correction request');
      throw err;
    }
  }, []);

  const dismissRemovalNoticeFn = useCallback(async (groupId: string) => {
    await dismissRemovalNoticeCloud(groupId).catch(() => {});
  }, []);

  // ─── Expenses ─────────────────────────────────────────────────

  const addExpense = useCallback<UseGroupExpensesReturn['addExpense']>(async (params) => {
    try {
      const user = await ensureGroupAuth();
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const groupRecord = await repo.getGroup(params.groupId);
      const actor = getActorContext(user);
      const accountKey = user.uid === 'user_me' ? 'local:user_me' : `account:${user.uid}`;
      if (groupRecord?.archivedAt || groupRecord?.localRetainedBy?.[accountKey] !== undefined ||
          (groupRecord && 'localRetainedAt' in groupRecord && groupRecord.localRetainedAt)) {
        throw new Error('Cannot add expenses to an archived or locally retained group.');
      }
      if (groupRecord?.isTerminal ||
          (groupRecord?.deletionStatus && groupRecord.deletionStatus !== 'active')) {
        throw new Error('Cannot add expenses while this group is permanently closed.');
      }

      const memberRows = await readLedgerPages(page => repo.listMembers(params.groupId, page));
      const resolveMemberId = createGroupMemberIdResolver(memberRows.map(member => ({
        memberId: member.id, uid: publicationMemberUid(groupRecord, member), displayName: member.displayName,
      })));
      const totalPaise = parseGroupRupeesToPaise(params.amountRupees);
      const payers = normalizeExpensePayers(totalPaise, params.payers.map(payer => ({
        uid: resolveMemberId(payer.uid),
        displayName: payer.displayName,
        amountPaise: parseGroupRupeesToPaise(payer.amountRupees),
      })));
      const participants = params.participants.map(participant => ({
        uid: resolveMemberId(participant.uid),
        displayName: participant.displayName,
        amountPaise: params.splitMode === 'exact' ? parseGroupRupeesToPaise(participant.amountRupees ?? 0) : undefined,
        percentage: participant.percentage,
        shares: participant.shares,
        adjustmentPaise: params.splitMode === 'adjustment' ? parseGroupSignedRupeesToPaise(participant.adjustmentRupees ?? 0) : undefined,
      }));
      const allocation = calculateExpenseSplitsPaise(totalPaise, params.splitMode, participants);
      const splits: ExpenseSplit[] = participants.map(({ uid, displayName, percentage, shares, adjustmentPaise }) => ({
        uid,
        displayName,
        amountPaise: allocation.get(uid)!,
        percentage: params.splitMode === 'percentage' ? percentage ?? 0 : undefined,
        shares: params.splitMode === 'shares' ? shares ?? 1 : undefined,
        adjustmentPaise: params.splitMode === 'adjustment' ? adjustmentPaise ?? 0 : undefined,
      }));

      const expenseId = `exp_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      const now = Date.now();

      // Commit transactionally to the authoritative local repository.
      await repo.createExpense({
        expense: {
          id: expenseId,
          groupId: params.groupId,
          title: params.title,
          amountPaise: totalPaise,
          currency: 'INR',
          splitMode: params.splitMode,
          date: params.date,
          ...(params.time?.trim() ? { time: params.time.trim() } : {}),
          createdAt: now,
          updatedAt: now,
          categoryId: params.categoryId,
          description: params.description,
        },
        payers: payers.map((p, idx) => ({ id: `p_${expenseId}_${idx}`, memberId: p.uid, displayName: p.displayName, amountPaise: p.amountPaise })),
        splits: splits.map((s, idx) => ({
          id: `s_${expenseId}_${idx}`,
          memberId: s.uid,
          displayName: s.displayName,
          amountPaise: s.amountPaise,
          percentage: s.percentage,
          shares: s.shares,
          ...(s.adjustmentPaise !== undefined ? { adjustmentPaise: s.adjustmentPaise } : {}),
        })),
      }, { ...actor, groupPaymentIntent: params.paymentIntent });

      return expenseId;
    } catch (err: any) {
      setLastError(err?.message || 'Failed to add expense');
      throw err;
    }
  }, [ensureGroupAuth]);

  const editExpense = useCallback<UseGroupExpensesReturn['editExpense']>(async (groupId, expenseId, updates, intent) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const current = await repo.getExpenseDetails(expenseId);
      if (!current || current.expense.groupId !== groupId || current.expense.deletedAt) {
        throw new Error('Expense does not exist in this group.');
      }

      const amountPaise = updates.amountPaise ?? current.expense.amountPaise;
      const splitMode = updates.splitMode ?? current.expense.splitMode;
      let payers = current.payers;
      if (updates.payers) {
        payers = normalizeExpensePayers(amountPaise, updates.payers).map(({ uid, displayName, amountPaise }) => ({
          id: current.payers.find(row => row.memberId === uid)?.id ?? `${expenseId}:${uid}`,
          groupId, expenseId, memberId: uid, displayName, amountPaise,
        }));
      }

      let splits = current.splits;
      if (updates.splits || amountPaise !== current.expense.amountPaise || splitMode !== current.expense.splitMode) {
        const inputs = updates.splits ?? toUiSplits(current.splits);
        const amounts = calculateExpenseSplitsPaise(amountPaise, splitMode, inputs);
        splits = inputs.map(({ uid, displayName, percentage, shares, adjustmentPaise }) => ({
          id: current.splits.find(row => row.memberId === uid)?.id ?? `${expenseId}:${uid}`,
          groupId, expenseId, memberId: uid, displayName,
          amountPaise: amounts.get(uid)!,
          percentage: splitMode === 'percentage' ? percentage ?? 0 : undefined,
          shares: splitMode === 'shares' ? shares ?? 1 : undefined,
          adjustmentPaise: splitMode === 'adjustment' ? adjustmentPaise ?? 0 : undefined,
        }));
      }

      await repo.updateExpense(
        expenseId,
        {
          title: updates.title ?? current.expense.title,
          amountPaise,
          currency: updates.currency ?? current.expense.currency,
          splitMode,
          date: updates.date ?? current.expense.date,
          ...('time' in updates ? { time: updates.time } : current.expense.time ? { time: current.expense.time } : {}),
          categoryId: 'categoryId' in updates ? updates.categoryId : current.expense.categoryId,
          description: 'description' in updates ? updates.description : current.expense.description,
        },
        payers,
        splits,
        { ...getActorContext(groupUser), groupPaymentIntent: intent },
      );
    } catch (err: any) {
      setLastError(err?.message || 'Failed to edit expense');
      throw err;
    }
  }, [groupUser]);

  const deleteExpense = useCallback(async (groupId: string, expenseId: string) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const actor = getActorContext(groupUser);
      const expense = await repo.getExpenseDetails(expenseId);
      if (expense?.expense.groupId !== groupId) throw new Error('Expense does not exist in this group.');
      await repo.deleteExpense(expenseId, actor);

    } catch (err: any) {
      setLastError(err?.message || 'Failed to delete expense');
      throw err;
    }
  }, [groupUser]);

  // ─── Settlements ──────────────────────────────────────────────

  const reviewSettlement = useCallback<UseGroupExpensesReturn['reviewSettlement']>(async (groupId, payer, receiver, amount, date, _simplified) => {
    const repo = getGlobalGroupRepository();
    await repo.initialize();
    const snapshot = await readGroupExpenseUi(repo, groupId);
    if (!snapshot.group) throw new Error('This group is unavailable.');
    const amountPaise = parseGroupRupeesToPaise(amount);
    const validation = validateDirectSettlement({
      groupId,
      memberUIDs: snapshot.members.map(member => member.memberId),
      members: snapshot.members,
      expenses: snapshot.expenses,
      settlements: snapshot.settlements,
      payerMemberId: payer,
      receiverMemberId: receiver,
      amountPaise,
      date,
    });
    const duplicateCandidates = snapshot.settlements.filter(
      row =>
        row.status === 'confirmed' &&
        row.payerUID === payer &&
        row.receiverUID === receiver &&
        row.amountPaise === amountPaise &&
        row.date === date,
    );
    return {
      valid: validation.valid,
      error: validation.error,
      outstandingPaise: validation.suggestedPaise || validation.maxAllowedPaise,
      maxAllowedPaise: validation.maxAllowedPaise,
      suggestedPaise: validation.suggestedPaise,
      possibleDuplicate: validation.possibleDuplicate || duplicateCandidates.length > 0,
      duplicateCandidates,
    };
  }, []);

  const createSettlement = useCallback<UseGroupExpensesReturn['createSettlement']>(async (params) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const actor = getActorContext(groupUser);

      const amountPaise = parseGroupRupeesToPaise(params.amountRupees);
      if (amountPaise === 0 || params.payerUID === params.receiverUID) {
        throw new Error('A settlement requires a positive amount and two distinct members.');
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(params.date) || (params.note?.trim().length ?? 0) > 500) {
        throw new Error('Enter a settlement date and a note of at most 500 characters.');
      }

      const snapshot = await readGroupExpenseUi(repo, params.groupId);
      if (!snapshot.group) {
        throw new Error('This group is unavailable.');
      }
      const validation = validateDirectSettlement({
        groupId: params.groupId,
        memberUIDs: snapshot.members.map(member => member.memberId),
        members: snapshot.members,
        expenses: snapshot.expenses,
        settlements: snapshot.settlements,
        payerMemberId: params.payerUID,
        receiverMemberId: params.receiverUID,
        amountPaise,
        date: params.date,
        excludeSettlementId: params.settlementId,
      });
      if (!validation.valid) {
        throw new Error(validation.error || 'Settlement violates group balance constraints.');
      }

      const settlementActor = getGroupSettlementActor(snapshot.group, snapshot.members, actor, params.payerUID, params.receiverUID);
      const { settlementId } = params;
      const now = Date.now();

      const isNonCash = Boolean(params.paymentIntent?.debtLedgerAdjustment);
      await repo.createSettlement({
        id: settlementId,
        groupId: params.groupId,
        payerMemberId: params.payerUID,
        receiverMemberId: params.receiverUID,
        amountPaise,
        currency: 'INR',
        status: 'confirmed',
        classification: isNonCash ? 'non_cash_adjustment' : 'payment',
        date: params.date,
        ...(params.note?.trim() ? { note: params.note.trim() } : {}),
        createdAt: now,
        updatedAt: now,
      }, { ...settlementActor, groupPaymentIntent: params.paymentIntent, idempotencyKey: settlementId });

      return settlementId;
    } catch (err: any) {
      setLastError(err?.message || 'Failed to create settlement');
      throw err;
    }
  }, [groupUser]);

  const confirmSettlement = useCallback(async (groupId: string, settlementId: string) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const actor = getActorContext(groupUser);
      await repo.updateSettlement(settlementId, { status: 'confirmed', confirmedAt: Date.now() }, actor);

    } catch (err: any) {
      setLastError(err?.message || 'Failed to confirm settlement');
    }
  }, [groupUser]);

  const rejectSettlement = useCallback(async (groupId: string, settlementId: string, reason?: string) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const actor = getActorContext(groupUser);
      await repo.updateSettlement(settlementId, { status: 'rejected', rejectedAt: Date.now() }, actor);

    } catch (err: any) {
      setLastError(err?.message || 'Failed to reject settlement');
    }
  }, [groupUser]);

  const deleteSettlement = useCallback(async (groupId: string, settlementId: string) => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const actor = getActorContext(groupUser);
      const target = await repo.getSettlement(settlementId);
      if (target?.groupId !== groupId) throw new Error('Settlement does not exist in this group.');
      await repo.deleteSettlement(settlementId, actor);
    } catch (err: any) {
      setLastError(err?.message || 'Failed to delete settlement');
      throw err;
    }
  }, [groupUser]);

  // ─── Invitations ──────────────────────────────────────────────

  const assertRegistrationReady = useCallback((account: GroupAuthUser) => {
    const reason = getRegistrationBlockReason({
      uid: account.uid,
      email: account.email,
      emailVerified: account.emailVerified,
      name: account.displayName,
    });
    if (reason) throw new Error(reason);
  }, []);

  const acceptEmailInvite = useCallback(async (inviteId: string): Promise<string> => {
    const account = await ensureAuthenticated();
    assertRegistrationReady(account);
    const joined = await acceptEmailSlotInviteCloud(inviteId, account);
    const accountKey = account.uid && account.uid !== 'user_me' ? `account:${account.uid}` : 'local:user_me';
    clearHardDeletedTombstone(joined.groupId, accountKey);
    ledgerCallbacks?.clearModeAGroupTombstone?.(joined.groupId);
    await Promise.all([refreshGroups().catch(() => {}), refreshSuggestedGroups().catch(() => {})]);
    return joined.groupId;
  }, [assertRegistrationReady, ledgerCallbacks, refreshGroups, refreshSuggestedGroups]);

  const declineEmailInvite = useCallback(async (inviteId: string): Promise<void> => {
    const account = await ensureAuthenticated();
    await declineEmailSlotInviteCloud(inviteId, account);
    await refreshSuggestedGroups().catch(() => {});
  }, [refreshSuggestedGroups]);

  const joinSuggestedGroup = useCallback(async (suggestion: SuggestedGroupCandidate): Promise<string> => {
    if (suggestion.source === 'email_invite' && suggestion.inviteId) {
      return acceptEmailInvite(suggestion.inviteId);
    }
    const account = await ensureAuthenticated();
    assertRegistrationReady(account);
    const accountKey = `account:${account.uid}`;
    const repo = getGlobalGroupRepository();
    await repo.initialize();
    repo.setActiveAccountKey(accountKey);
    const tombstone = await repo.getGroupTombstone(suggestion.groupId, accountKey);
    if (tombstone && tombstone.clearedAt === undefined && tombstone.deletionMode === 'remove_ledger') {
      throw new Error('This group was permanently deleted with its personal ledger entries removed and cannot be restored on this account.');
    }
    const cloudStatus = await getGroupCloudStatus(suggestion.groupId);
    if (cloudStatus.status !== 'active' || !cloudStatus.group || cloudStatus.group.isDeleted || cloudStatus.group.isTerminal) {
      throw new Error('This group is closed or no longer available.');
    }
    if (!cloudStatus.group.memberUIDs?.includes(account.uid)) {
      throw new Error('Your account is no longer an active member of this group.');
    }
    await persistDiscoveredGroup(repo, suggestion.groupId, cloudStatus.group, accountKey, { allowExplicitRejoin: true });
    clearHardDeletedTombstone(suggestion.groupId, accountKey);
    ledgerCallbacks?.clearModeAGroupTombstone?.(suggestion.groupId);
    await Promise.all([refreshGroups().catch(() => {}), refreshSuggestedGroups().catch(() => {})]);
    setActiveGroupId(suggestion.groupId);
    return suggestion.groupId;
  }, [acceptEmailInvite, assertRegistrationReady, ledgerCallbacks, refreshGroups, refreshSuggestedGroups, setActiveGroupId]);

  const createInvitation = useCallback(async (groupId: string, groupName: string) => {
    const account = await ensureAuthenticated();
    assertRegistrationReady(account);
    return (await ensureConstantGroupJoinCredentials(groupId, groupName)).inviteToken;
  }, [assertRegistrationReady]);

  const getConstantJoinCredentials = useCallback(async (groupId: string, groupName: string) => {
    const account = await ensureAuthenticated();
    assertRegistrationReady(account);
    return ensureConstantGroupJoinCredentials(groupId, groupName);
  }, [assertRegistrationReady]);

  const revokeInvitationFn = useCallback(async (token: string) => {
    return revokeInvitation(token);
  }, []);

  const joinGroupViaInvite = useCallback(async (token: string, selectedMemberId: string) => {
    const account = await ensureAuthenticated();
    assertRegistrationReady(account);
    const target = await loadJoinTarget(token, account.uid);
    const result = target.mode === 'active_member' ? { status: 'joined', groupId: target.groupId }
      : target.mode === 'constant'
      ? await redeemConstantJoinCredential(target.credentialKey, account, selectedMemberId)
      : await redeemInvitation(target.token, account, selectedMemberId);
    if (result.status !== 'joined') throw new Error('Could not complete joining this group.');
    const accountKey = account.uid && account.uid !== 'user_me' ? `account:${account.uid}` : 'local:user_me';
    clearHardDeletedTombstone(result.groupId, accountKey);
    ledgerCallbacks?.clearModeAGroupTombstone?.(result.groupId);
    await Promise.all([refreshGroups().catch(() => {}), refreshSuggestedGroups().catch(() => {})]);
    return result.groupId;
  }, [assertRegistrationReady, ledgerCallbacks, refreshGroups, refreshSuggestedGroups]);

  const retrySyncFailures = useCallback(async (groupId?: string): Promise<ProcessOutboxResult> => {
    try {
      const uid = sharedGroupUid;
      const targets = groupId ? [groupId] : myGroups.filter(group => group.publicationState !== 'local_only').map(group => group.id);
      if (!uid) return { ok: false, reason: 'unauthenticated', pushedCount: 0, pendingCount: syncStatus.pendingCount, failedCount: syncStatus.failedCount, message: 'Sign in to synchronize shared groups.' };
      if (groupId) {
        const result = await synchronizeGroupManually(groupId, uid);
        await Promise.all([refreshSyncStatus().catch(() => {}), refreshGroups().catch(() => {})]);
        if (!result.ok) setLastError(result.lastError || result.message);
        else setLastError(null);
        return result;
      }
      const inbound = (id: string) => reconcileGroupFromServer(id, uid);
      const before = groupId
        ? [await inbound(groupId)]
        : await Promise.all(targets.map(id => inbound(id)));
      const inboundFailure = before.find(result => result.status === 'failed' || result.status === 'offline' || result.status === 'ineligible');
      if (inboundFailure) return { ok: false, reason: inboundFailure.status === 'offline' ? 'offline' : 'partial_failure', pushedCount: 0, pendingCount: syncStatus.pendingCount, failedCount: syncStatus.failedCount, message: inboundFailure.status === 'offline' ? 'You are offline. Remote changes will sync when you reconnect.' : inboundFailure.status === 'ineligible' ? 'Group access could not be verified. No cloud sync status is claimed.' : 'Remote changes could not be reconciled. Try again shortly.' };
      const result = await processOutboxQueue({ groupId, manual: true, expectedUid: uid });
      if (!result.ok) return result;
      const after = groupId
        ? [await inbound(groupId)]
        : await Promise.all(targets.map(inbound));
      const failedAfter = after.find(next => next.status === 'failed' || next.status === 'offline' || next.status === 'ineligible');
      if (failedAfter) return { ...result, ok: false, reason: failedAfter.status === 'offline' ? 'offline' : 'partial_failure', message: 'Outbound changes were processed, but remote reconciliation remains incomplete.' };
      await Promise.all([
        refreshSyncStatus().catch(() => {}),
        refreshGroups().catch(() => {}),
      ]);
      if (!result.ok && result.lastError) {
        setLastError(result.lastError);
      } else if (result.ok) {
        setLastError(null);
      }
      return { ...result, message: result.pushedCount ? result.message : 'All changes are synced with cloud.' };
    } catch (err: any) {
      const message = err?.message || 'Could not process the group outbox.';
      setLastError(message);
      return {
        ok: false,
        reason: 'error',
        pushedCount: 0,
        pendingCount: syncStatus.pendingCount,
        failedCount: syncStatus.failedCount,
        lastError: message,
        message,
      };
    }
  }, [refreshGroups, refreshSyncStatus, syncStatus.failedCount, syncStatus.pendingCount, sharedGroupUid, myGroups, activeGroupId]);

  const dismissGroupSyncErrors = useCallback(async (groupId: string): Promise<number> => {
    const repo = getGlobalGroupRepository();
    await repo.initialize();
    const conflicts = await repo.listConflicts(groupId, { limit: 100 });
    const unresolvedConflicts = conflicts.items.filter((c) => !c.resolvedAt);
    const cleared = await repo.clearRejectedOutboxErrors(groupId);
    await Promise.all([
      refreshSyncStatus().catch(() => {}),
      refreshGroups().catch(() => {}),
    ]);
    if (unresolvedConflicts.length > 0) {
      setLastError(
        `${unresolvedConflicts.length} unresolved offline financial conflict${unresolvedConflicts.length === 1 ? '' : 's'} remain preserved and must be reviewed explicitly.`,
      );
    } else {
      setLastError(null);
    }
    return cleared;
  }, [refreshGroups, refreshSyncStatus]);

  const clearError = useCallback(() => setLastError(null), []);

  return useMemo(() => ({
    groupUser,
    isGroupAuthReady,
    registrationBlockReason,
    ensureGroupAuth,
    myGroups,
    deletedGroups,
    multiDeviceDeletedGroups,
    isLoadingGroups,
    createGroup: createGroupFn,
    updateGroup: updateGroupFn,
    archiveGroup: archiveGroupFn,
    unarchiveGroup: unarchiveGroupFn,
    deleteGroup: deleteGroupFn,
    restoreGroup: restoreGroupFn,
    hardDeleteGroupPermanently: hardDeleteGroupPermanentlyFn,
    evaluateDeletionEligibility: evaluateDeletionEligibilityFn,
    computeModeBImpactPreview: computeModeBImpactPreviewFn,
    deleteGroupWithMode: deleteGroupWithModeFn,
    refreshGroups,
    activeGroupId,
    setActiveGroupId,
    activeGroup,
    activeMembers,
    activeExpenses,
    expenseIngestion,
    activeSettlements,
    activeBalanceSummary,
    activeActivities,
    isLoadingGroupDetail,
    addMemberToGroup,
    updateMemberEmail,
    reinviteMember,
    leaveGroup,
    removeMemberFromGroup,
    updateMemberRoleInGroup,
    identityCorrectionRequests,
    requestIdentityCorrection,
    confirmIdentityCorrection,
    cancelIdentityCorrection,
    removalNotices,
    dismissRemovalNotice: dismissRemovalNoticeFn,
    addExpense,
    editExpense,
    deleteExpense,
    createSettlement,
    reviewSettlement,
    confirmSettlement,
    rejectSettlement,
    deleteSettlement,
    pendingEmailInvites,
    suggestedGroups,
    isLoadingSuggestedGroups,
    refreshSuggestedGroups,
    joinSuggestedGroup,
    acceptEmailInvite,
    declineEmailInvite,
    createInvitation,
    getConstantJoinCredentials,
    revokeInvitation: revokeInvitationFn,
    joinGroupViaInvite,
    syncStatus,
    retrySyncFailures,
    dismissGroupSyncErrors,
    isMigrated: true,
    migrationError: null,
    lastError,
    clearError,
  }), [
    groupUser, isGroupAuthReady, registrationBlockReason, ensureGroupAuth, myGroups, deletedGroups, multiDeviceDeletedGroups, isLoadingGroups,
    createGroupFn, updateGroupFn, archiveGroupFn, unarchiveGroupFn, deleteGroupFn,
    restoreGroupFn, hardDeleteGroupPermanentlyFn, evaluateDeletionEligibilityFn, computeModeBImpactPreviewFn,
    deleteGroupWithModeFn, refreshGroups,
    activeGroupId, activeGroup, activeMembers, activeExpenses, expenseIngestion, activeSettlements,
    activeBalanceSummary, activeActivities, isLoadingGroupDetail,
    addMemberToGroup, updateMemberEmail, reinviteMember, leaveGroup, removeMemberFromGroup, updateMemberRoleInGroup,
    identityCorrectionRequests, requestIdentityCorrection, confirmIdentityCorrection, cancelIdentityCorrection,
    removalNotices, dismissRemovalNoticeFn,
    addExpense, editExpense, deleteExpense, createSettlement, reviewSettlement, confirmSettlement, rejectSettlement, deleteSettlement,
    pendingEmailInvites, suggestedGroups, isLoadingSuggestedGroups, refreshSuggestedGroups, joinSuggestedGroup,
    acceptEmailInvite, declineEmailInvite,
    createInvitation, getConstantJoinCredentials, revokeInvitationFn, joinGroupViaInvite, syncStatus, retrySyncFailures, dismissGroupSyncErrors,
    lastError, clearError,
  ]);
}
