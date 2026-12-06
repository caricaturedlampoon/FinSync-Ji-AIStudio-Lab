import { deleteUser, type Auth, type User } from 'firebase/auth';
import { collection, deleteDoc, doc, getDocsFromServer, limit, query, where, type Firestore } from 'firebase/firestore';
import type { GroupExpenseRepository } from '../../groupExpenseRepository/repository';
import type { Debt, Transaction } from '../../types';
import { getDebtContactSummary } from '../../utils/formatters';
import { getFirebaseAuth, getFirestoreDB } from './firebaseConfig';
import { clearRegisteredProfileCache } from './userRegistration';
import { reauthenticateGoogleUser } from './authService';
import { clearDriveAccessToken } from '../googleAuthService';
import { clearNativeGoogleCredential } from '../nativeGoogle';
import { CLOUD_GROUP_DELETION_ENABLED, processCloudDeleteQueue } from './cloudGroupDeletion';
import { stopAccountGroupSyncBridges, waitForSharedGroupServerSync } from './groupSyncBridge';
import { processOutboxQueue } from './outboxWorker';

function readConfiguredSupportEmail(): string | null {
  try {
    const env = (import.meta as ImportMeta & { env?: Record<string, string | boolean | undefined> }).env;
    const raw = typeof env?.VITE_FINSYNC_SUPPORT_EMAIL === 'string' ? env.VITE_FINSYNC_SUPPORT_EMAIL.trim() : '';
    return raw || null;
  } catch {
    return null;
  }
}

export const ACCOUNT_DELETION_SUPPORT_EMAIL: string | null = readConfiguredSupportEmail();

export function validateAccountDeletionRequestUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export const ACCOUNT_DELETION_REQUEST_URL = validateAccountDeletionRequestUrl(import.meta.env?.VITE_FINSYNC_ACCOUNT_DELETION_URL);

export const ACCOUNT_DELETION_LIVE_ACTIVATION_ENABLED = true;
const runningAccountDeletions = new Set<string>();

export function isAccountDeletionInProgress(uid: string): boolean {
  const stage = loadAccountDeletionJournal(uid)?.stage;
  return runningAccountDeletions.has(uid) || stage === 'firestore_cleaned' || stage === 'local_cleaned';
}

export type AccountDeletionStage =
  | 'eligible'
  | 'firestore_cleaned'
  | 'local_cleaned';

export interface AccountDeletionJournal {
  uid: string;
  accountKey: string;
  startedAt: number;
  updatedAt: number;
  stage: AccountDeletionStage;
  groupIds?: string[];
  lastError?: string;
}

export interface UnsettledGroupObligation {
  groupId: string;
  groupName: string;
  selfNetPaise: number;
}

export interface AccountDeletionEligibility {
  eligible: boolean;
  isAuthenticated: boolean;
  uid: string | null;
  blockingReasons: string[];
  unsettledGroups: UnsettledGroupObligation[];
  pendingOutboxCount: number;
  failedOutboxCount: number;
  unresolvedConflictsCount: number;
  individualDebtsUnsettledCount: number;
  individualDebtsSummaryText: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export class AccountDeletionError extends Error {
  readonly code: 'not-eligible' | 'requires-recent-login' | 'not-authenticated' | 'cleanup-failed' | 'disabled';
  readonly journal?: AccountDeletionJournal;

  constructor(
    code: AccountDeletionError['code'],
    message: string,
    journal?: AccountDeletionJournal,
  ) {
    super(message);
    this.name = 'AccountDeletionError';
    this.code = code;
    this.journal = journal;
  }
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function journalStorageKey(uid: string): string {
  return `finsync_account_deletion_journal:${uid}`;
}

export function loadAccountDeletionJournal(
  uid: string | null | undefined,
  storage: StorageLike | null = defaultStorage(),
): AccountDeletionJournal | null {
  if (!uid || uid === 'user_me' || !storage) return null;
  try {
    const raw = storage.getItem(journalStorageKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AccountDeletionJournal>;
    if (!parsed || parsed.uid !== uid || parsed.accountKey !== `account:${uid}` ||
        (parsed.stage !== 'eligible' && parsed.stage !== 'firestore_cleaned' && parsed.stage !== 'local_cleaned') ||
        (parsed.groupIds !== undefined && (!Array.isArray(parsed.groupIds) || parsed.groupIds.some(id => typeof id !== 'string')))) return null;
    return parsed as AccountDeletionJournal;
  } catch {
    return null;
  }
}

function saveAccountDeletionJournal(
  journal: AccountDeletionJournal,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) throw new Error('Account deletion progress could not be saved on this device.');
  storage.setItem(journalStorageKey(journal.uid), JSON.stringify(journal));
}

function clearAccountDeletionJournal(
  uid: string,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(journalStorageKey(uid));
  } catch {
    // Ignore storage removal errors
  }
}

/**
 * Preview the canonical eligibility of the account's active shared memberships.
 * Execution repeats this after synchronizing the authoritative membership list.
 */
export async function evaluateAccountDeletionEligibility(params: {
  repo: GroupExpenseRepository;
  uid: string | null | undefined;
  accountKey: string;
  activeSharedGroupIds?: ReadonlySet<string>;
  debts?: ReadonlyArray<Debt>;
  transactions?: ReadonlyArray<Transaction>;
}): Promise<AccountDeletionEligibility> {
  const { repo, uid, accountKey, activeSharedGroupIds, debts = [], transactions = [] } = params;
  const normalizedUid = uid && uid !== 'user_me' && accountKey === `account:${uid}` ? uid : null;
  const blockingReasons: string[] = [];
  const unsettledGroups: UnsettledGroupObligation[] = [];
  let pendingOutboxCount = 0;
  let failedOutboxCount = 0;
  let unresolvedConflictsCount = 0;

  if (!normalizedUid) {
    blockingReasons.push('Sign in with your Google account to verify ownership and delete your cloud account.');
  } else {
    await repo.initialize();
    const checked = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await repo.listGroups({ limit: 200, cursor });
      cursor = page.nextCursor;
      for (const group of page.items) {
        if (activeSharedGroupIds && !activeSharedGroupIds.has(group.id)) continue;
        if ((!group.publicationIntent && group.publicationState !== 'published') ||
            group.isTerminal || group.deletionStatus === 'terminal' || group.deletionStatus === 'cleanup_in_progress' ||
            group.deletionStatus === 'cleanup_complete') continue;
        const eligibility = await repo.evaluateGroupDeletionEligibility(group.id, accountKey, normalizedUid);
        if (!eligibility.hasActiveOrUnconfirmedMembership) continue;
        checked.add(group.id);
        pendingOutboxCount += eligibility.pendingCloudOutboxCount;
        failedOutboxCount += eligibility.rejectedCloudOutboxCount;
        unresolvedConflictsCount += eligibility.unresolvedConflictCount;
        if (!eligibility.eligible) {
          blockingReasons.push(...eligibility.reasons.map(reason => `${group.name}: ${reason}`));
        }
        const { selfMemberId, selfNetBalancePaise } = eligibility;
        if (eligibility.actionType === 'leave' && selfMemberId && selfNetBalancePaise) {
          unsettledGroups.push({ groupId: group.id, groupName: group.name, selfNetPaise: selfNetBalancePaise });
        }
      }
    } while (cursor);
    if (activeSharedGroupIds && [...activeSharedGroupIds].some(id => !checked.has(id))) {
      blockingReasons.push('Your active cloud memberships could not be verified locally. Sync your shared groups and retry.');
    }
  }

  let individualDebtsUnsettledCount = 0;
  for (const debt of debts) {
    if (debt.isArchived) continue;
    const { status } = getDebtContactSummary(debt, transactions as Transaction[]);
    if (status === 'owes_you' || status === 'you_owe') individualDebtsUnsettledCount++;
  }

  return {
    eligible: Boolean(normalizedUid) && blockingReasons.length === 0,
    isAuthenticated: Boolean(normalizedUid),
    uid: normalizedUid,
    blockingReasons,
    unsettledGroups,
    pendingOutboxCount,
    failedOutboxCount,
    unresolvedConflictsCount,
    individualDebtsUnsettledCount,
    individualDebtsSummaryText: individualDebtsUnsettledCount === 0
      ? 'Your Individual Debts stay on this device.'
      : `${individualDebtsUnsettledCount} unsettled Individual Debt contacts stay on this device and do not affect your eligibility.`,
  };
}

export interface FirestoreAccountCleanupDeps {
  reauthenticate: (user: User) => Promise<void>;
  deleteUserOwnedDocs: (uid: string) => Promise<void>;
  flushSharedGroup: (groupId: string, uid: string) => Promise<void>;
  syncSharedGroup: (groupId: string, uid: string) => Promise<void>;
  completeTerminalCleanup: () => Promise<unknown>;
  clearCredentials: () => Promise<void>;
  deleteAuthAccount: (user: User) => Promise<void>;
  getActiveSharedGroupIds: (uid: string) => Promise<string[]>;
}

async function getActiveSharedGroupIds(db: Firestore, uid: string): Promise<string[]> {
  const snap = await getDocsFromServer(query(collection(db, 'groups'), where('memberUIDs', 'array-contains', uid)));
  return snap.docs.filter(row => row.get('isTerminal') !== true).map(row => row.id);
}

async function defaultDeleteUserOwnedFirestoreDocs(
  db: Firestore, uid: string, assertCurrentAccount: () => void,
): Promise<void> {
  const userSubcollections = [
    'groupIndex', 'removalNotices', 'accounts', 'categories', 'transactions',
    'holdings', 'debts', 'recurring', 'budget',
  ] as const;
  for (const sub of userSubcollections) {
    const page = query(collection(db, 'users', uid, sub), limit(100));
    for (;;) {
      assertCurrentAccount();
      const snap = await getDocsFromServer(page);
      if (snap.empty) break;
      for (const row of snap.docs) {
        assertCurrentAccount();
        await deleteDoc(row.ref);
      }
    }
  }
  assertCurrentAccount();
  await deleteDoc(doc(db, 'users', uid));
}

/**
 * All required cleanup runs while the original Google identity can still authorize it.
 * A failed stage keeps its checkpoint so a confirmed retry can continue safely.
 */
export async function executeResumableAccountDeletion(params: {
  repo: GroupExpenseRepository;
  uid: string;
  accountKey: string;
  confirmation: string;
  completeSharedGroup: (groupId: string) => Promise<void>;
  clearLocalState: (uid: string) => Promise<void>;
  auth?: Auth | null;
  db?: Firestore | null;
  storage?: StorageLike | null;
  deps?: Partial<FirestoreAccountCleanupDeps>;
  clock?: () => number;
}): Promise<{ stage: 'completed'; completedAt: number }> {
  const {
    repo, uid, accountKey, confirmation, completeSharedGroup, clearLocalState, deps,
    auth = getFirebaseAuth(), db = getFirestoreDB(), storage = defaultStorage(), clock = Date.now,
  } = params;
  if (confirmation.trim().toUpperCase() !== 'DELETE') {
    throw new AccountDeletionError('not-eligible', 'Type DELETE to confirm permanent account deletion.');
  }
  const currentUser = auth?.currentUser;
  if (!currentUser || uid === 'user_me' || currentUser.uid !== uid || accountKey !== `account:${uid}`) {
    throw new AccountDeletionError('not-authenticated', 'Sign in with your Google account to continue.');
  }
  const assertCurrentAccount = () => {
    if (auth?.currentUser !== currentUser) {
      throw new AccountDeletionError('not-authenticated', 'Your Google account changed. Sign in again to continue.');
    }
  };
  if (!ACCOUNT_DELETION_LIVE_ACTIVATION_ENABLED) {
    throw new AccountDeletionError('disabled', 'Self-serve account deletion is disabled in this release.');
  }
  if (!db && (!deps?.getActiveSharedGroupIds || !deps?.deleteUserOwnedDocs)) {
    throw new AccountDeletionError('cleanup-failed', 'Connect to Firebase before deleting your account.');
  }

  if (runningAccountDeletions.has(uid)) {
    throw new AccountDeletionError('cleanup-failed', 'Account deletion is already in progress.');
  }
  runningAccountDeletions.add(uid);
  const existing = loadAccountDeletionJournal(uid, storage);
  let journal: AccountDeletionJournal = existing ?? {
    uid, accountKey, startedAt: clock(), updatedAt: clock(), stage: 'eligible',
  };
  const checkpoint = (patch: Partial<AccountDeletionJournal>) => {
    journal = { ...journal, lastError: undefined, ...patch, updatedAt: clock() };
    saveAccountDeletionJournal(journal, storage);
  };
  const readActiveGroupIds = async () => {
    assertCurrentAccount();
    const ids = await (deps?.getActiveSharedGroupIds ?? (target => getActiveSharedGroupIds(db!, target)))(uid);
    assertCurrentAccount();
    return new Set(ids);
  };
  const assertNoActiveSharedGroups = async () => {
    if ((await readActiveGroupIds()).size > 0) {
      throw new AccountDeletionError('not-eligible', 'Finish leaving or closing your active shared groups before retrying.', journal);
    }
  };
  const deleteCloudProfile = async () => {
    assertCurrentAccount();
    if (deps?.deleteUserOwnedDocs) await deps.deleteUserOwnedDocs(uid);
    else await defaultDeleteUserOwnedFirestoreDocs(db!, uid, assertCurrentAccount);
    assertCurrentAccount();
  };

  try {
    if (deps?.reauthenticate) await deps.reauthenticate(currentUser);
    else await reauthenticateGoogleUser(currentUser, auth);
    assertCurrentAccount();
    checkpoint({});

    if (journal.stage === 'eligible') {
      const initialGroupIds = await readActiveGroupIds();
      if (initialGroupIds.size && !CLOUD_GROUP_DELETION_ENABLED) {
        throw new AccountDeletionError('disabled', 'Shared group departure is disabled in this release.', journal);
      }
      // Remember the intended groups before a pending departure or closure can be acknowledged.
      const plannedGroups = new Set([...(journal.groupIds ?? []), ...initialGroupIds]);
      checkpoint({ groupIds: [...plannedGroups] });
      for (const groupId of initialGroupIds) {
        assertCurrentAccount();
        if (deps?.flushSharedGroup) await deps.flushSharedGroup(groupId, uid);
        else {
          const result = await processOutboxQueue({ groupId, expectedUid: uid });
          if (!result.ok) throw new Error(result.lastError ?? result.message ?? 'Final group sync did not complete.');
        }
      }
      const activeSharedGroupIds = await readActiveGroupIds();
      for (const groupId of activeSharedGroupIds) {
        assertCurrentAccount();
        await (deps?.syncSharedGroup ?? waitForSharedGroupServerSync)(groupId, uid);
        plannedGroups.add(groupId);
      }
      const eligibility = await evaluateAccountDeletionEligibility({ repo, uid, accountKey, activeSharedGroupIds });
      if (!eligibility.eligible) {
        throw new AccountDeletionError('not-eligible', eligibility.blockingReasons[0], journal);
      }

      checkpoint({ groupIds: [...plannedGroups] });
      for (const groupId of plannedGroups) {
        assertCurrentAccount();
        const groupJournal = await repo.getDeletionJournal(groupId, accountKey);
        const alreadyEndedLocally = !activeSharedGroupIds.has(groupId) && !groupJournal &&
          (await repo.evaluateGroupDeletionEligibility(groupId, accountKey, uid)).actionType === 'local_remove';
        assertCurrentAccount();
        if (activeSharedGroupIds.has(groupId) || groupJournal?.status === 'in_progress' || alreadyEndedLocally) {
          await completeSharedGroup(groupId);
        }
      }
      await assertNoActiveSharedGroups();
      const pendingCleanup = (await repo.listCloudDeleteQueue(uid))
        .some(entry => plannedGroups.has(entry.groupId) && entry.action === 'terminal_close');
      if (pendingCleanup) {
        assertCurrentAccount();
        await (deps?.completeTerminalCleanup ?? (() => processCloudDeleteQueue({ repo, db: db!, uid })))();
        if ((await repo.listCloudDeleteQueue(uid))
          .some(entry => plannedGroups.has(entry.groupId) && entry.action === 'terminal_close')) {
          throw new Error('Group closure is confirmed. Its cloud cleanup needs to finish before deleting your account. Retry while online.');
        }
      }
      await assertNoActiveSharedGroups();
      await deleteCloudProfile();
      checkpoint({ stage: 'firestore_cleaned' });
    }

    if (journal.stage === 'firestore_cleaned') {
      await assertNoActiveSharedGroups();
      stopAccountGroupSyncBridges(uid);
      await repo.purgeAccountSharedGroupCache(accountKey, uid);
      assertCurrentAccount();
      await clearLocalState(uid);
      assertCurrentAccount();
      checkpoint({ stage: 'local_cleaned' });
    }

    await assertNoActiveSharedGroups();
    // A sign-in to resume may have provisioned the profile again.
    if (existing?.stage === 'firestore_cleaned' || existing?.stage === 'local_cleaned') await deleteCloudProfile();
    assertCurrentAccount();
    stopAccountGroupSyncBridges(uid);
    clearRegisteredProfileCache(uid, { requireStorageRemoval: true });
    clearDriveAccessToken();
    await (deps?.clearCredentials ?? clearNativeGoogleCredential)();
    await assertNoActiveSharedGroups();
    if (deps?.deleteAuthAccount) await deps.deleteAuthAccount(currentUser);
    else await deleteUser(currentUser);

    clearAccountDeletionJournal(uid, storage);
    return { stage: 'completed', completedAt: clock() };
  } catch (error: unknown) {
    const recentLoginRequired = (error as { code?: string })?.code === 'auth/requires-recent-login';
    const message = recentLoginRequired
      ? 'Google requires fresh authentication. Select Resume Account Deletion to authenticate again.'
      : error instanceof Error ? error.message : 'Account deletion did not complete.';
    if (loadAccountDeletionJournal(uid, storage)) {
      checkpoint({ lastError: message });
    }
    if (error instanceof AccountDeletionError) throw error;
    throw new AccountDeletionError(recentLoginRequired ? 'requires-recent-login' : 'cleanup-failed', message, journal);
  } finally {
    runningAccountDeletions.delete(uid);
  }
}

/**
 * Prepares the external account deletion request pathway (Play Store Data Safety / support email when configured).
 */
export function buildExternalAccountDeletionRequest(params: {
  uid?: string | null;
  email?: string | null;
  displayName?: string | null;
  supportEmail?: string | null;
}): {
  supportEmail: string | null;
  subject: string;
  body: string;
  mailtoUrl: string | null;
} {
  const uidText = params.uid && params.uid !== 'user_me' ? params.uid : 'Not signed in';
  const emailText = params.email?.trim() || 'Not provided';
  const nameText = params.displayName?.trim() || 'FinSync User';
  const resolvedSupportEmail = (params.supportEmail === undefined ? ACCOUNT_DELETION_SUPPORT_EMAIL : params.supportEmail)?.trim() || null;
  const subject = `FinSync Ji Account Deletion Request (${emailText !== 'Not provided' ? emailText : uidText})`;
  const body = [
    'Hello FinSync Ji Support,',
    '',
    'I am requesting deletion of my FinSync Ji account and its associated personal data.',
    '',
    `Account Name: ${nameText}`,
    `Registered Email: ${emailText}`,
    `Firebase Auth UID: ${uidText}`,
    '',
    'Note: I understand that shared multi-member group history may remain preserved for other group participants while my personal user profile and index records are removed.',
  ].join('\n');

  const mailtoUrl = resolvedSupportEmail
    ? `mailto:${resolvedSupportEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
    : null;
  return {
    supportEmail: resolvedSupportEmail,
    subject,
    body,
    mailtoUrl,
  };
}
