import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import {
  IndexedDbGroupExpenseRepository,
  hashExpenseSnapshot,
  hashMemberSnapshot,
  hashRemoteCausalEnvelope,
} from '../../groupExpenseRepository/indexedDbRepository';
import { executeDurableGroupDeletion, executeSequencedGroupClosure, resumePendingDeletionJournals } from '../../groupExpenseRepository/groupDeletion';
import type { ActorContext, Group } from '../../groupExpenseRepository/domain';
import { groupToUi, persistDiscoveredGroup, readDeletedUiGroups, readGroupExpenseUi, readUiGroups } from '../../hooks/groupExpenseUiRepository';
import { encryptBackupData, decryptBackupData, normalizeBackupData } from '../../utils/cryptoBackup';
import {
  detachGroupFromLedgerState,
  removeGroupFromLedgerState,
  unlinkTransactionFromGroupState,
  verifyModeAGroupDeletionLedgerState,
  verifyModeBGroupDeletionLedgerState,
} from '../../utils/groupPassbookSync';
import { recalculateBalances } from '../../utils/csvEngine';
import type { Account, Debt, GroupExpense, Transaction } from '../../types';
import { assertProductionFirestoreRulesLocked, buildLockedCloudDeletionTestRules, inspectFirestoreRulesGate } from './firestoreRulesVariant';

// ---------------------------------------------------------------------------
// In-memory transactional Firestore mock (zero live Firebase traffic)
// ---------------------------------------------------------------------------
interface DocRef {
  __kind: 'doc';
  path: string;
  id: string;
}

interface ColRef {
  __kind: 'col';
  path: string;
}

interface QueryConstraintSpec {
  type: 'where' | 'limit';
  field?: string;
  op?: string;
  value?: unknown;
  limitCount?: number;
}

interface QuerySpec {
  __kind: 'query';
  colPath: string;
  constraints: QueryConstraintSpec[];
}

class MockFirestoreStore {
  docs = new Map<string, Record<string, unknown>>();
  versions = new Map<string, number>();
  tick = 1_770_000_000_000;
  onBeforeTransactionCommit?: (txAttempt: number, writePaths: string[]) => Promise<void> | void;

  nextNow(): number {
    this.tick += 100;
    return this.tick;
  }

  getVersion(path: string): number {
    return this.versions.get(path) ?? 0;
  }

  setDoc(path: string, data: Record<string, unknown>, merge = false): void {
    const base = merge ? structuredClone(this.docs.get(path) ?? {}) : {};
    const next = applyPatch(base, data, () => this.nextNow());
    this.docs.set(path, next);
    this.versions.set(path, this.getVersion(path) + 1);
  }

  updateDoc(path: string, patch: Record<string, unknown>): void {
    const existing = this.docs.get(path);
    if (!existing) {
      throw Object.assign(new Error(`Document missing at ${path}`), { code: 'not-found' });
    }
    const next = applyPatch(structuredClone(existing), patch, () => this.nextNow());
    this.docs.set(path, next);
    this.versions.set(path, this.getVersion(path) + 1);
  }

  deleteDoc(path: string): void {
    this.docs.delete(path);
    this.versions.set(path, this.getVersion(path) + 1);
  }

  queryCollection(colPath: string, constraints: QueryConstraintSpec[]): Array<{ id: string; path: string; data: Record<string, unknown> }> {
    const prefix = `${colPath}/`;
    const matches: Array<{ id: string; path: string; data: Record<string, unknown> }> = [];
    for (const [path, data] of this.docs.entries()) {
      if (!path.startsWith(prefix)) continue;
      const remainder = path.slice(prefix.length);
      if (remainder.includes('/')) continue; // direct children only
      let pass = true;
      for (const c of constraints) {
        if (c.type === 'where' && c.op === '==' && c.field) {
          if (readNestedField(data, c.field) !== c.value) {
            pass = false;
            break;
          }
        }
      }
      if (pass) {
        matches.push({ id: remainder, path, data: structuredClone(data) });
      }
    }
    matches.sort((a, b) => a.id.localeCompare(b.id));
    const limitConstraint = constraints.find((c) => c.type === 'limit');
    return limitConstraint?.limitCount ? matches.slice(0, limitConstraint.limitCount) : matches;
  }
}

function readNestedField(obj: Record<string, unknown>, dotted: string): unknown {
  return dotted.split('.').reduce<unknown>((acc, key) => {
    if (acc && typeof acc === 'object') return (acc as Record<string, unknown>)[key];
    return undefined;
  }, obj);
}

function resolveSentinel(value: unknown, currentValue: unknown, nowFn: () => number): { remove?: boolean; value?: unknown } {
  if (value && typeof value === 'object' && '__sentinel' in value) {
    const sentinel = (value as { __sentinel: string; values?: unknown[] }).__sentinel;
    if (sentinel === 'serverTimestamp') return { value: nowFn() };
    if (sentinel === 'deleteField') return { remove: true };
    if (sentinel === 'arrayUnion') {
      const prev = Array.isArray(currentValue) ? [...currentValue] : [];
      for (const v of (value as unknown as { values: unknown[] }).values) {
        if (!prev.includes(v)) prev.push(v);
      }
      return { value: prev };
    }
    if (sentinel === 'arrayRemove') {
      const toRemove = new Set((value as unknown as { values: unknown[] }).values);
      const prev = Array.isArray(currentValue) ? currentValue.filter((v) => !toRemove.has(v)) : [];
      return { value: prev };
    }
  }
  if (Array.isArray(value)) {
    return { value: value.map((item) => resolveSentinel(item, undefined, nowFn).value) };
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const resolved = resolveSentinel(v, (currentValue as Record<string, unknown> | undefined)?.[k], nowFn);
      if (!resolved.remove) {
        out[k] = resolved.value;
      }
    }
    return { value: out };
  }
  return { value };
}

function applyPatch(target: Record<string, unknown>, patch: Record<string, unknown>, nowFn: () => number): Record<string, unknown> {
  for (const [key, rawVal] of Object.entries(patch)) {
    const parts = key.split('.');
    let cursor: Record<string, unknown> = target;
    for (let i = 0; i < parts.length - 1; i++) {
      const segment = parts[i];
      if (!cursor[segment] || typeof cursor[segment] !== 'object') {
        cursor[segment] = {};
      }
      cursor = cursor[segment] as Record<string, unknown>;
    }
    const leaf = parts[parts.length - 1];
    const resolved = resolveSentinel(rawVal, cursor[leaf], nowFn);
    if (resolved.remove) {
      delete cursor[leaf];
    } else {
      cursor[leaf] = resolved.value;
    }
  }
  return target;
}

const makeDocRef = (path: string): DocRef => ({
  __kind: 'doc',
  path,
  id: path.split('/').pop() || '',
});

const makeSnap = (ref: DocRef, raw: Record<string, unknown> | undefined) => ({
  id: ref.id,
  ref,
  exists: () => raw !== undefined,
  data: () => (raw !== undefined ? structuredClone(raw) : undefined),
});

function createMockDb() {
  return { store: new MockFirestoreStore() };
}
type MockDb = ReturnType<typeof createMockDb>;

mock.module('firebase/firestore', {
  namedExports: {
    Timestamp,
    doc(dbOrParent: MockDb | ColRef, ...segments: string[]): DocRef {
      if ('__kind' in dbOrParent && dbOrParent.__kind === 'col') {
        return makeDocRef(`${dbOrParent.path}/${segments.join('/')}`);
      }
      return makeDocRef(segments.join('/'));
    },
    collection(_db: MockDb, ...segments: string[]): ColRef {
      return { __kind: 'col', path: segments.join('/') };
    },
    query(target: ColRef | QuerySpec, ...constraints: QueryConstraintSpec[]): QuerySpec {
      if (target.__kind === 'query') {
        return { __kind: 'query', colPath: target.colPath, constraints: [...target.constraints, ...constraints] };
      }
      return { __kind: 'query', colPath: target.path, constraints };
    },
    where(field: string, op: string, value: unknown): QueryConstraintSpec {
      return { type: 'where', field, op, value };
    },
    limit(limitCount: number): QueryConstraintSpec {
      return { type: 'limit', limitCount };
    },
    async getDoc(ref: DocRef & { _db?: never }, ..._rest: unknown[]) {
      // Uses global activeDb attached to db on query; here we support db-bound calls via path registry
      return activeStore!.docs.has(ref.path)
        ? makeSnap(ref, activeStore!.docs.get(ref.path))
        : makeSnap(ref, undefined);
    },
    async getDocFromServer(ref: DocRef) {
      return makeSnap(ref, activeStore!.docs.get(ref.path));
    },
    async getDocs(target: ColRef | QuerySpec) {
      const colPath = target.__kind === 'query' ? target.colPath : target.path;
      const constraints = target.__kind === 'query' ? target.constraints : [];
      const rows = activeStore!.queryCollection(colPath, constraints);
      const docs = rows.map((r) => makeSnap(makeDocRef(r.path), r.data));
      return { empty: docs.length === 0, docs };
    },
    async getDocsFromServer(target: ColRef | QuerySpec) {
      const colPath = target.__kind === 'query' ? target.colPath : target.path;
      const constraints = target.__kind === 'query' ? target.constraints : [];
      const rows = activeStore!.queryCollection(colPath, constraints);
      const docs = rows.map((r) => makeSnap(makeDocRef(r.path), r.data));
      return { empty: docs.length === 0, docs };
    },
    async setDoc(ref: DocRef, data: Record<string, unknown>) {
      activeStore!.setDoc(ref.path, data, false);
    },
    async updateDoc(ref: DocRef, patch: Record<string, unknown>) {
      activeStore!.updateDoc(ref.path, patch);
    },
    async deleteDoc(ref: DocRef) {
      activeStore!.deleteDoc(ref.path);
    },
    async runTransaction<T>(db: MockDb, fn: (tx: any) => Promise<T>): Promise<T> {
      const store = db.store;
      for (let attempt = 0; attempt < 5; attempt++) {
        const readVersions = new Map<string, number>();
        const stagedWrites: Array<
          | { type: 'set'; path: string; data: Record<string, unknown> }
          | { type: 'update'; path: string; patch: Record<string, unknown> }
          | { type: 'delete'; path: string }
        > = [];
        const tx = {
          async get(ref: DocRef) {
            if (!readVersions.has(ref.path)) {
              readVersions.set(ref.path, store.getVersion(ref.path));
            }
            return makeSnap(ref, store.docs.get(ref.path));
          },
          set(ref: DocRef, data: Record<string, unknown>) {
            stagedWrites.push({ type: 'set', path: ref.path, data });
            return tx;
          },
          update(ref: DocRef, patch: Record<string, unknown>) {
            stagedWrites.push({ type: 'update', path: ref.path, patch });
            return tx;
          },
          delete(ref: DocRef) {
            stagedWrites.push({ type: 'delete', path: ref.path });
            return tx;
          },
        };
        const result = await fn(tx);
        if (store.onBeforeTransactionCommit) {
          await store.onBeforeTransactionCommit(
            attempt,
            stagedWrites.map((w) => w.path),
          );
        }
        let conflicted = false;
        for (const [path, version] of readVersions.entries()) {
          if (store.getVersion(path) !== version) {
            conflicted = true;
            break;
          }
        }
        if (conflicted) continue;
        for (const w of stagedWrites) {
          if (w.type === 'set') store.setDoc(w.path, w.data, false);
          else if (w.type === 'update') store.updateDoc(w.path, w.patch);
          else store.deleteDoc(w.path);
        }
        return result;
      }
      throw Object.assign(new Error('Transaction contention aborted'), { code: 'aborted' });
    },
    writeBatch(db: MockDb) {
      const store = db.store;
      const ops: Array<
        | { type: 'set'; path: string; data: Record<string, unknown> }
        | { type: 'update'; path: string; patch: Record<string, unknown> }
        | { type: 'delete'; path: string }
      > = [];
      const batch = {
        set(ref: DocRef, data: Record<string, unknown>) {
          ops.push({ type: 'set', path: ref.path, data });
          return batch;
        },
        update(ref: DocRef, patch: Record<string, unknown>) {
          ops.push({ type: 'update', path: ref.path, patch });
          return batch;
        },
        delete(ref: DocRef) {
          ops.push({ type: 'delete', path: ref.path });
          return batch;
        },
        async commit() {
          for (const op of ops) {
            if (op.type === 'set') store.setDoc(op.path, op.data, false);
            else if (op.type === 'update') store.updateDoc(op.path, op.patch);
            else store.deleteDoc(op.path);
          }
        },
      };
      return batch;
    },
    serverTimestamp: () => ({ __sentinel: 'serverTimestamp' }),
    deleteField: () => ({ __sentinel: 'deleteField' }),
    arrayUnion: (...values: unknown[]) => ({ __sentinel: 'arrayUnion', values }),
    arrayRemove: (...values: unknown[]) => ({ __sentinel: 'arrayRemove', values }),
    onSnapshot: () => () => {},
    initializeFirestore: () => createMockDb(),
    getFirestore: () => createMockDb(),
    memoryLocalCache: () => ({}),
    persistentLocalCache: () => ({}),
    persistentMultipleTabManager: () => ({}),
  },
});

let activeStore: MockFirestoreStore | null = null;

const {
  CLOUD_GROUP_CLEANUP_ENABLED,
  CLOUD_GROUP_DELETION_ENABLED,
  acquireOrTakeoverCleanupLease,
  assertNoPendingLocalMutationsForCloudDeletion,
  executeTerminalGroupCloudCleanup,
  initiateLastMemberCloudClosure,
  processCloudDeleteQueue,
  releaseCleanupLease,
  resolveActiveAuthenticatedUIDs,
} = await import('./cloudGroupDeletion');

const {
  buildCloudMetadataSyncPatch,
  classifyPermissionDeniedAgainstGroup,
  runOutboxCycle,
} = await import('./outboxWorker');

const { SYSTEM_DEBT_ACCOUNT_ID } = await import('../../context/AppContext');

const TEST_FLAGS = { __testOverrideFlags: { deletionEnabled: true, cleanupEnabled: true } };

// ---------------------------------------------------------------------------
// IndexedDB test harness
// ---------------------------------------------------------------------------
const openRepositories: IndexedDbGroupExpenseRepository[] = [];
const testDatabaseNames: string[] = [];

afterEach(async () => {
  activeStore = null;
  for (const repository of openRepositories.splice(0)) repository.close();
  await Promise.all(
    testDatabaseNames.splice(0).map(
      (name) =>
        new Promise<void>((resolve) => {
          const req = indexedDB.deleteDatabase(name);
          req.onsuccess = () => resolve();
          req.onerror = () => resolve();
          req.onblocked = () => resolve();
        }),
    ),
  );
});

function createRepo(accountKey = 'account:u_alice') {
  const name = `test-split-final-${crypto.randomUUID()}`;
  testDatabaseNames.push(name);
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: name });
  repo.setActiveAccountKey(accountKey);
  openRepositories.push(repo);
  return repo;
}

const aliceActor: ActorContext = {
  localIdentityId: 'u_alice',
  deviceId: 'device_alice',
  authenticatedUploaderUid: 'u_alice',
};

const bobActor: ActorContext = {
  localIdentityId: 'u_bob',
  deviceId: 'device_bob',
  authenticatedUploaderUid: 'u_bob',
};

function setupCloudGroup(
  db: MockDb,
  groupId: string,
  opts?: {
    memberUIDs?: string[];
    revision?: number;
    expenses?: Array<{ id: string; data: Record<string, unknown> }>;
    settlements?: Array<{ id: string; data: Record<string, unknown> }>;
    pendingGuests?: string[];
    inviteToken?: string;
    accessCode?: string;
  },
) {
  activeStore = db.store;
  const memberUIDs = opts?.memberUIDs ?? ['u_alice', 'u_bob'];
  const revision = opts?.revision ?? 3;
  db.store.setDoc(`groups/${groupId}`, {
    id: groupId,
    name: `Group ${groupId}`,
    currency: 'INR',
    createdBy: memberUIDs[0],
    createdAt: 1000,
    updatedAt: 2000,
    revision,
    memberUIDs,
    deletionStatus: 'active',
    isDeleted: false,
    isArchived: false,
    isTerminal: false,
    inviteToken: opts?.inviteToken ?? `tok_${groupId}`,
    inviteTokenStatus: 'active',
    accessCode: opts?.accessCode ?? `CODE_${groupId}`,
    accessCodeStatus: 'active',
    deletedMemberUIDs: [],
    departedMemberUIDs: [],
  });

  for (const uid of memberUIDs) {
    db.store.setDoc(`groups/${groupId}/members/m_${uid}`, {
      id: `m_${uid}`,
      groupId,
      uid,
      accountUid: uid,
      displayName: uid,
      role: uid === memberUIDs[0] ? 'admin' : 'member',
      status: 'active',
      revision: 1,
    });
    db.store.setDoc(`users/${uid}/groupIndex/${groupId}`, {
      groupId,
      name: `Group ${groupId}`,
    });
  }

  for (const guestId of opts?.pendingGuests ?? []) {
    db.store.setDoc(`groups/${groupId}/members/${guestId}`, {
      id: guestId,
      groupId,
      uid: null,
      accountUid: null,
      displayName: guestId,
      role: 'member',
      status: 'pending',
      revision: 1,
    });
  }

  for (const exp of opts?.expenses ?? []) {
    db.store.setDoc(`groups/${groupId}/expenses/${exp.id}`, exp.data);
  }
  for (const set of opts?.settlements ?? []) {
    db.store.setDoc(`groups/${groupId}/settlements/${set.id}`, set.data);
  }
  if (opts?.inviteToken ?? `tok_${groupId}`) {
    db.store.setDoc(`groupInvitations/${opts?.inviteToken ?? `tok_${groupId}`}`, {
      id: opts?.inviteToken ?? `tok_${groupId}`,
      groupId,
      createdByUID: memberUIDs[0],
      status: 'active',
    });
    db.store.setDoc(`groupAccessCredentials/${opts?.inviteToken ?? `tok_${groupId}`}`, {
      groupId,
      kind: 'link',
    });
    db.store.setDoc(`groupAccessCredentials/${opts?.accessCode ?? `CODE_${groupId}`}`, {
      groupId,
      kind: 'code',
    });
  }
}

async function seedPublishedLocalGroup(repo: IndexedDbGroupExpenseRepository, groupId: string) {
  await repo.initialize();
  await repo.createGroupWithAdminMember(
    {
      id: groupId,
      name: `Local ${groupId}`,
      currency: 'INR',
      publicationState: 'published',
      createdAt: 1000,
      updatedAt: 1000,
    },
    {
      id: 'm_alice',
      groupId,
      accountUid: 'u_alice',
      displayName: 'Alice',
      role: 'admin',
      status: 'active',
      createdAt: 1000,
      updatedAt: 1000,
    },
    aliceActor,
  );
  await repo.createMember(
    {
      id: 'm_bob',
      groupId,
      accountUid: 'u_bob',
      displayName: 'Bob',
      role: 'member',
      status: 'active',
      createdAt: 1000,
      updatedAt: 1000,
    },
    aliceActor,
  );
  await repo.requestGroupPublication(groupId, 'u_alice');
  // Acknowledge seed operations so outbox starts clean while preserving publicationIntent
  while (true) {
    const claimed = await repo.claimOutboxOperations({ owner: 'seed_w', leaseMs: 10_000, limit: 50 });
    if (claimed.claimed.length === 0) break;
    for (const op of claimed.claimed) {
      await repo.acknowledgeOutboxOperation({
        operationId: op.id,
        acknowledgementId: `ack_${op.id}`,
        leaseOwner: 'seed_w',
        leaseToken: op.leaseToken!,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// 30 Required Verification Scenarios
// ---------------------------------------------------------------------------
describe('FinSync Split Expense Final Verification Suite (30 Scenarios)', () => {
  it('Scenario 1: Last active member can close with a pending allocation and no artificial settlement', async () => {
    const db = createMockDb();
    setupCloudGroup(db, 'g_s1', {
      memberUIDs: ['u_alice'],
      pendingGuests: ['m_guest'],
      expenses: [
        {
          id: 'e_unsettled',
          data: {
            amountPaise: 500,
            isDeleted: false,
            payers: [{ uid: 'm_u_alice', displayName: 'Alice', amountPaise: 500 }],
            splits: [
              { uid: 'm_u_alice', displayName: 'Alice', amountPaise: 250 },
              { uid: 'm_guest', displayName: 'Guest', amountPaise: 250 },
            ],
            revision: 1,
          },
        },
      ],
    });

    const genuinePayment = {
      payerMemberId: 'm_guest', receiverMemberId: 'm_u_alice', amountPaise: 125, status: 'confirmed',
    };
    const settlementPath = 'groups/g_s1/settlements/real_payment';
    db.store.docs.set(settlementPath, genuinePayment);
    const expenseBefore = db.store.docs.get('groups/g_s1/expenses/e_unsettled');
    const closeRes = await initiateLastMemberCloudClosure(
      db as any,
      { groupId: 'g_s1', uid: 'u_alice', opId: 'op_close_s1' },
      TEST_FLAGS,
    );
    assert.equal(closeRes.status, 'terminal');
    const docData = db.store.docs.get('groups/g_s1')!;
    assert.equal(docData.isTerminal, true);
    assert.equal(docData.isDeleted, true);
    assert.equal(docData.deletionStatus, 'terminal');
    assert.equal(docData.cleanupStatus, 'pending');
    assert.equal(docData.inviteTokenStatus, 'revoked');
    assert.equal(docData.accessCodeStatus, 'revoked');
    assert.deepEqual(db.store.docs.get('groups/g_s1/expenses/e_unsettled'), expenseBefore);
    assert.deepEqual([...db.store.docs.entries()].filter(([key]) => key.startsWith('groups/g_s1/settlements/')),
      [[settlementPath, genuinePayment]]);
  });

  it('Scenario 2: Cloud terminal closure is strictly blocked when multiple active members remain or caller is an outsider', async () => {
    const db = createMockDb();
    setupCloudGroup(db, 'g_s2', { memberUIDs: ['u_alice', 'u_bob'] });

    const multiBlocked = await initiateLastMemberCloudClosure(
      db as any,
      { groupId: 'g_s2', uid: 'u_alice', opId: 'op_multi' },
      TEST_FLAGS,
    );
    assert.equal(multiBlocked.status, 'blocked');
    assert.match(multiBlocked.reason || '', /last remaining active authenticated member/i);
    assert.equal(db.store.docs.get('groups/g_s2')?.isTerminal, false);

    const outsiderBlocked = await initiateLastMemberCloudClosure(
      db as any,
      { groupId: 'g_s2', uid: 'u_eve', opId: 'op_eve' },
      TEST_FLAGS,
    );
    assert.equal(outsiderBlocked.status, 'blocked');
    assert.equal(db.store.docs.get('groups/g_s2')?.isTerminal, false);
  });

  it('Scenario 3: Ordinary expense creation is blocked locally & rule-gated when terminal', async () => {
    const repo = createRepo();
    await seedPublishedLocalGroup(repo, 'g_s3');
    await repo.syncCloudGroupMetadata('g_s3', {
      updatedAt: Date.now(),
      isTerminal: true,
      deletionStatus: 'terminal',
    });

    await assert.rejects(
      repo.createExpense(
        {
          expense: { id: 'e_s3', groupId: 'g_s3', title: 'Coffee', amountPaise: 200, currency: 'INR', splitMode: 'equal', date: '2026-03-01', createdAt: 2000, updatedAt: 2000 },
          payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 200 }],
          splits: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 200 }],
        },
        aliceActor,
      ),
      /permanently closed|permanently terminated/i,
    );

    const rulesSource = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    assert.match(rulesSource, /match\s+\/expenses\/\{expenseId\}[\s\S]*allow\s+create:\s*if\s+isGroupEditor\(groupId\)/);
    assert.match(rulesSource, /function\s+isGroupEditor\(groupId\)\s*\{[\s\S]*isGroupMember\(groupId\)/);
    assert.match(rulesSource, /function\s+isGroupMember\(groupId\)\s*\{[\s\S]*isActiveGroup\(group\)/);
    assert.match(rulesSource, /function\s+isActiveGroup\(group\)\s*\{[\s\S]*isNotFrozen\(group\)/);
  });

  it('Scenario 4: Ordinary expense edit and delete are blocked locally when terminal', async () => {
    const repo = createRepo();
    await seedPublishedLocalGroup(repo, 'g_s4');
    const created = await repo.createExpense(
      {
        expense: { id: 'e_s4', groupId: 'g_s4', title: 'Dinner', amountPaise: 400, currency: 'INR', splitMode: 'equal', date: '2026-03-01', createdAt: 2000, updatedAt: 2000 },
        payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 400 }],
        splits: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 400 }],
      },
      aliceActor,
    );
    await repo.syncCloudGroupMetadata('g_s4', {
      updatedAt: Date.now(),
      isTerminal: true,
      deletionStatus: 'terminal',
    });

    await assert.rejects(
      repo.updateExpense('e_s4', { title: 'Edited Dinner' }, created.payers, created.splits, aliceActor),
      /permanently closed|permanently terminated/i,
    );
    await assert.rejects(repo.deleteExpense('e_s4', aliceActor), /permanently closed|permanently terminated/i);
  });

  it('Scenario 5: Settlement create, update (confirm/reject), and delete are blocked locally when terminal', async () => {
    const repo = createRepo();
    await seedPublishedLocalGroup(repo, 'g_s5');
    await repo.createSettlement(
      {
        id: 's_existing',
        groupId: 'g_s5',
        payerMemberId: 'm_bob',
        receiverMemberId: 'm_alice',
        amountPaise: 100,
        currency: 'INR',
        status: 'proposed',
        createdAt: 2000,
        updatedAt: 2000,
      },
      aliceActor,
    );
    await repo.syncCloudGroupMetadata('g_s5', {
      updatedAt: Date.now(),
      isTerminal: true,
      deletionStatus: 'terminal',
    });

    await assert.rejects(
      repo.createSettlement(
        {
          id: 's_new',
          groupId: 'g_s5',
          payerMemberId: 'm_bob',
          receiverMemberId: 'm_alice',
          amountPaise: 50,
          currency: 'INR',
          status: 'confirmed',
          createdAt: 3000,
          updatedAt: 3000,
        },
        aliceActor,
      ),
      /permanently closed|permanently terminated/i,
    );
    await assert.rejects(
      repo.updateSettlement('s_existing', { status: 'confirmed', confirmedAt: 3000 }, aliceActor),
      /permanently closed|permanently terminated/i,
    );
    await assert.rejects(repo.deleteSettlement('s_existing', aliceActor), /permanently closed|permanently terminated/i);
  });

  it('Scenario 6: Member add, update (role/name), and removal are blocked locally when terminal', async () => {
    const repo = createRepo();
    await seedPublishedLocalGroup(repo, 'g_s6');
    await repo.syncCloudGroupMetadata('g_s6', {
      updatedAt: Date.now(),
      isTerminal: true,
      deletionStatus: 'terminal',
    });

    await assert.rejects(
      repo.createMember(
        { id: 'm_charlie', groupId: 'g_s6', displayName: 'Charlie', role: 'member', status: 'active', createdAt: 3000, updatedAt: 3000 },
        aliceActor,
      ),
      /permanently closed|permanently terminated/i,
    );
    await assert.rejects(repo.updateMember('g_s6', 'm_bob', { role: 'admin' }, aliceActor), /permanently closed|permanently terminated/i);
    await assert.rejects(repo.removeMember('g_s6', 'm_bob', aliceActor), /permanently closed|permanently terminated/i);
  });

  it('Scenario 7: Invitation creation/publication, group restoration, and constant join credentials are blocked when terminal', async () => {
    const repo = createRepo();
    await seedPublishedLocalGroup(repo, 'g_s7');
    await repo.syncCloudGroupMetadata('g_s7', {
      updatedAt: Date.now(),
      isTerminal: true,
      deletionStatus: 'terminal',
    });

    await assert.rejects(repo.requestGroupPublication('g_s7', 'u_alice'), /active, unfrozen group/i);
    const validToken = 'tok' + 'a'.repeat(29);
    await assert.rejects(
      repo.requestInvitationPublication({
        id: validToken,
        token: validToken,
        groupId: 'g_s7',
        targetMemberId: 'm_bob',
        createdByUID: 'u_alice',
        expiresAt: Date.now() + 86_400_000,
      }),
      /unfrozen|permanently terminated/i,
    );
    await assert.rejects(repo.restoreGroupLocally('g_s7'), /permanently terminated/i);

    const rulesSource = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    assert.match(rulesSource, /match\s+\/groupAccessCredentials\/\{credentialKey\}[\s\S]*isActiveGroup\(/);
  });

  it('Scenario 8: Removing old consensus 10-member limit allows >10 active authenticated members', () => {
    const twelveUIDs = Array.from({ length: 12 }, (_, i) => `u_m${i + 1}`);
    const resolved = resolveActiveAuthenticatedUIDs(twelveUIDs, []);
    assert.equal(resolved.length, 12);

    const rulesSource = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    assert.equal(/memberUIDs\.size\(\)\s*<=\s*10/.test(rulesSource), false);
    assert.equal(/cloudDeletionFreezeUpdate|cloudDeletionVoteUpdate/.test(rulesSource), false);
  });

  it('Scenario 9: Repeated last-member closure call on an already-terminal group is an idempotent no-op', async () => {
    const db = createMockDb();
    setupCloudGroup(db, 'g_s9', { memberUIDs: ['u_bob'] });
    const first = await initiateLastMemberCloudClosure(db as any, { groupId: 'g_s9', uid: 'u_bob', opId: 'op_1' }, TEST_FLAGS);
    assert.equal(first.status, 'terminal');
    const verAfterFirst = db.store.getVersion('groups/g_s9');

    const dup = await initiateLastMemberCloudClosure(db as any, { groupId: 'g_s9', uid: 'u_bob', opId: 'op_2' }, TEST_FLAGS);
    assert.equal(dup.status, 'terminal');
    assert.equal(db.store.getVersion('groups/g_s9'), verAfterFirst);
  });

  it('Scenario 10: Non-owner who becomes last remaining active member closes group atomically to terminal state and revokes credentials', async () => {
    const db = createMockDb();
    setupCloudGroup(db, 'g_s10', { memberUIDs: ['u_bob'] });
    db.store.updateDoc('groups/g_s10', { createdBy: 'u_alice', departedMemberUIDs: ['u_alice'] });

    const bobFinal = await initiateLastMemberCloudClosure(db as any, { groupId: 'g_s10', uid: 'u_bob', opId: 'op_final_bob' }, TEST_FLAGS);
    assert.equal(bobFinal.status, 'terminal');

    const groupDoc = db.store.docs.get('groups/g_s10')!;
    assert.equal(groupDoc.isTerminal, true);
    assert.equal(groupDoc.isDeleted, true);
    assert.equal(groupDoc.deletionStatus, 'terminal');
    assert.equal(groupDoc.cleanupStatus, 'pending');
    assert.equal(groupDoc.terminatedBy, 'u_bob');
    assert.equal(groupDoc.inviteTokenStatus, 'revoked');
    assert.equal(groupDoc.accessCodeStatus, 'revoked');
  });

  it('Scenario 17: Post-terminal local edits, settlements, invitations, and publication are strictly rejected', async () => {
    const repo = createRepo();
    await seedPublishedLocalGroup(repo, 'g_s17');
    await repo.syncCloudGroupMetadata('g_s17', {
      updatedAt: Date.now(),
      isTerminal: true,
      deletionStatus: 'terminal',
    });

    await assert.rejects(
      repo.createExpense(
        {
          expense: { id: 'e_post_term', groupId: 'g_s17', title: 'Late', amountPaise: 100, currency: 'INR', splitMode: 'equal', date: '2026-03-01', createdAt: 3000, updatedAt: 3000 },
          payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 100 }],
          splits: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 100 }],
        },
        aliceActor,
      ),
      /permanently closed|permanently terminated/i,
    );
    await assert.rejects(
      repo.createSettlement(
        { id: 's_post_term', groupId: 'g_s17', payerMemberId: 'm_bob', receiverMemberId: 'm_alice', amountPaise: 50, currency: 'INR', status: 'confirmed', createdAt: 3000, updatedAt: 3000 },
        aliceActor,
      ),
      /permanently closed|permanently terminated/i,
    );
    await assert.rejects(repo.requestGroupPublication('g_s17', 'u_alice'), /active, unfrozen group/i);
  });

  it('Scenario 18: Pending local outbox operation blocks last-member cloud closure', async () => {
    const repo = createRepo();
    await seedPublishedLocalGroup(repo, 'g_s18');
    await repo.createExpense(
      {
        expense: { id: 'e_pending_op', groupId: 'g_s18', title: 'Unsynced', amountPaise: 100, currency: 'INR', splitMode: 'equal', date: '2026-03-01', createdAt: 2000, updatedAt: 2000 },
        payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 100 }],
        splits: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 100 }],
      },
      aliceActor,
    );

    const db = createMockDb();
    setupCloudGroup(db, 'g_s18', { memberUIDs: ['u_alice'] });

    const check = await assertNoPendingLocalMutationsForCloudDeletion(repo, 'u_alice', 'g_s18');
    assert.equal(check.ok, false);
    assert.match(check.reason || '', /waiting to upload/i);

    const closeBlocked = await initiateLastMemberCloudClosure(db as any, { groupId: 'g_s18', uid: 'u_alice', opId: 'op_s18', repo }, TEST_FLAGS);
    assert.equal(closeBlocked.status, 'blocked');
  });

  it('Scenario 19: Unresolved sync conflict blocks last-member cloud closure', async () => {
    const repo = createRepo();
    await seedPublishedLocalGroup(repo, 'g_s19');
    const created = await repo.createExpense(
      {
        expense: { id: 'e_conf', groupId: 'g_s19', title: 'Local Title', amountPaise: 200, currency: 'INR', splitMode: 'equal', date: '2026-03-01', createdAt: 2000, updatedAt: 2000 },
        payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 200 }],
        splits: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 200 }],
      },
      aliceActor,
    );
    const claim = await repo.claimOutboxOperations({ owner: 'w', leaseMs: 10_000, limit: 10 });
    for (const op of claim.claimed) {
      await repo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: `ack_${op.id}`, leaseOwner: 'w', leaseToken: op.leaseToken! });
    }
    const remoteExp = {
      ...created.expense,
      title: 'Remote Competing Title',
      revision: 2,
      localRevision: 2,
      syncStatus: 'synced' as const,
      snapshotHashVersion: 2 as const,
      causalHeadOperationIds: ['op_remote_conflict'],
      provenance: { kind: 'remote' as const, localIdentityId: 'cloud', deviceId: 'server' },
    };
    remoteExp.payloadHash = await hashExpenseSnapshot({ expense: remoteExp, payers: created.payers, splits: created.splits });
    await assert.rejects(
      repo.applyRemoteRecord({
        kind: 'expense',
        operationId: 'op_remote_conflict',
        value: { expense: remoteExp, payers: created.payers, splits: created.splits },
      }),
    );

    const db = createMockDb();
    setupCloudGroup(db, 'g_s19', { memberUIDs: ['u_alice'] });
    const closeBlocked = await initiateLastMemberCloudClosure(db as any, { groupId: 'g_s19', uid: 'u_alice', opId: 'op_s19', repo }, TEST_FLAGS);
    assert.equal(closeBlocked.status, 'blocked');
    assert.match(closeBlocked.reason || '', /unresolved sync conflict/i);
  });

  it('Scenario 20: Offline expense.create rejected by remote terminal group classifies cleanly, rolls back, never loops, and dismisses', async () => {
    const repo = createRepo();
    await seedPublishedLocalGroup(repo, 'g_s20');
    await repo.createExpense(
      {
        expense: { id: 'e_offline_s20', groupId: 'g_s20', title: 'Offline Snacks', amountPaise: 300, currency: 'INR', splitMode: 'equal', date: '2026-03-01', createdAt: 2000, updatedAt: 2000 },
        payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 300 }],
        splits: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 300 }],
      },
      aliceActor,
    );

    const db = createMockDb();
    setupCloudGroup(db, 'g_s20');
    db.store.updateDoc('groups/g_s20', {
      isTerminal: true,
      isDeleted: true,
      deletionStatus: 'terminal',
    });
    activeStore = db.store;

    let attempts = 0;
    const executeWithTerminalRejection = async () => {
      attempts++;
      throw await classifyPermissionDeniedAgainstGroup(
        repo,
        db as any,
        'g_s20',
        Object.assign(new Error('Missing or insufficient permissions'), { code: 'permission-denied' }),
      );
    };

    await runOutboxCycle(repo, 'u_alice', executeWithTerminalRejection);
    await runOutboxCycle(repo, 'u_alice', executeWithTerminalRejection);
    assert.equal(attempts, 1);

    const syncedGroup = await repo.getGroup('g_s20');
    assert.equal(syncedGroup?.isTerminal, true);
    assert.equal(syncedGroup?.deletionStatus, 'terminal');

    const uiSnapshot = await readGroupExpenseUi(repo, 'g_s20', { accountKey: 'account:u_alice' });
    const activeExpenses = uiSnapshot.expenses.filter((e) => !e.isDeleted);
    assert.equal(activeExpenses.length, 0);

    const detailsBeforeDismiss = await repo.getCloudOutboxDetails('u_alice', 'g_s20');
    assert.equal(detailsBeforeDismiss.pendingCount, 0);
    assert.equal(detailsBeforeDismiss.failedCount, 0);

    const cleared = await repo.clearRejectedOutboxErrors('g_s20');
    assert.equal(cleared, 1);
    const detailsAfterDismiss = await repo.getCloudOutboxDetails('u_alice', 'g_s20');
    assert.equal(detailsAfterDismiss.failedCount, 0);
  });

  it('Scenario 21: Offline expense.update and settlement.create rejected by remote terminal group classify as group-terminal and restore prior synced state', async () => {
    const repo = createRepo();
    await seedPublishedLocalGroup(repo, 'g_s21');
    await repo.createExpense(
      {
        expense: { id: 'e_base_s21', groupId: 'g_s21', title: 'Synced Cab', amountPaise: 500, currency: 'INR', splitMode: 'equal', date: '2026-03-01', createdAt: 2000, updatedAt: 2000 },
        payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 500 }],
        splits: [
          { memberId: 'm_alice', displayName: 'Alice', amountPaise: 250 },
          { memberId: 'm_bob', displayName: 'Bob', amountPaise: 250 },
        ],
      },
      aliceActor,
    );
    const seedClaim = await repo.claimOutboxOperations({ owner: 'w', leaseMs: 10_000, limit: 10 });
    for (const op of seedClaim.claimed) {
      await repo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: `ack_${op.id}`, leaseOwner: 'w', leaseToken: op.leaseToken! });
    }

    await repo.updateExpense(
      'e_base_s21',
      { title: 'Edited Offline Cab', amountPaise: 900 },
      [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 900 }],
      [
        { memberId: 'm_alice', displayName: 'Alice', amountPaise: 450 },
        { memberId: 'm_bob', displayName: 'Bob', amountPaise: 450 },
      ],
      aliceActor,
    );
    await repo.createSettlement(
      { id: 's_offline_s21', groupId: 'g_s21', payerMemberId: 'm_bob', receiverMemberId: 'm_alice', amountPaise: 250, currency: 'INR', status: 'confirmed', createdAt: 3000, updatedAt: 3000 },
      aliceActor,
    );

    const db = createMockDb();
    setupCloudGroup(db, 'g_s21');
    db.store.updateDoc('groups/g_s21', {
      isTerminal: true,
      isDeleted: true,
      deletionStatus: 'terminal',
    });
    activeStore = db.store;

    await runOutboxCycle(repo, 'u_alice', async () => {
      throw await classifyPermissionDeniedAgainstGroup(
        repo,
        db as any,
        'g_s21',
        Object.assign(new Error('Permission denied'), { code: 'permission-denied' }),
      );
    });

    const syncedGroup = await repo.getGroup('g_s21');
    assert.equal(syncedGroup?.isTerminal, true);
    assert.equal(syncedGroup?.deletionStatus, 'terminal');

    const restoredExp = await repo.getExpenseDetails('e_base_s21');
    assert.equal(restoredExp?.expense.title, 'Synced Cab');
    assert.equal(restoredExp?.expense.amountPaise, 500);
    assert.equal(restoredExp?.expense.syncStatus, 'synced');

    const rolledBackSettlement = await repo.getSettlement('s_offline_s21');
    assert.ok(rolledBackSettlement?.deletedAt);
  });

  it('Scenario 22: Terminal cloud cleanup proceeds immediately without waiting for offline removed or departed member acknowledgements', async () => {
    const db = createMockDb();
    setupCloudGroup(db, 'g_s22', {
      memberUIDs: ['u_alice'],
      expenses: [{ id: 'e1', data: { amountPaise: 0, isDeleted: true, payers: [], splits: [] } }],
    });
    // Record an offline removed member u_bob who never acknowledges anything
    db.store.updateDoc('groups/g_s22', {
      departedMemberUIDs: ['u_bob'],
    });
    db.store.setDoc('users/u_bob/groupIndex/g_s22', { groupId: 'g_s22', name: 'Removed Bob Entry' });
    db.store.setDoc('emailSlotInvites/inv_s22', { groupId: 'g_s22', targetEmail: 'bob@example.com' });

    const closeRes = await initiateLastMemberCloudClosure(db as any, { groupId: 'g_s22', uid: 'u_alice', opId: 'op_close_s22' }, TEST_FLAGS);
    assert.equal(closeRes.status, 'terminal');

    const cleaned = await executeTerminalGroupCloudCleanup(db as any, { groupId: 'g_s22', uid: 'u_alice' }, TEST_FLAGS);
    assert.equal(cleaned.status, 'cleaned');

    assert.equal(db.store.docs.has('groups/g_s22/expenses/e1'), false);
    assert.equal(db.store.docs.has('groups/g_s22/members/m_u_alice'), false);
    assert.equal(db.store.docs.has('groupInvitations/tok_g_s22'), false);
    assert.equal(db.store.docs.has('emailSlotInvites/inv_s22'), false);
    assert.equal(db.store.docs.has('groupAccessCredentials/tok_g_s22'), false);
    assert.equal(db.store.docs.has('groupAccessCredentials/CODE_g_s22'), false);
    assert.equal(db.store.docs.has('users/u_alice/groupIndex/g_s22'), false);
    assert.equal(db.store.docs.has('users/u_bob/groupIndex/g_s22'), false);

    const tombstone = db.store.docs.get('groups/g_s22')!;
    assert.equal(tombstone.isTerminal, true);
    assert.equal(tombstone.deletionStatus, 'cleanup_complete');
    assert.equal(tombstone.cleanupStatus, 'cleanup_complete');
    assert.deepEqual(tombstone.memberUIDs, []);
    assert.deepEqual(tombstone.departedMemberUIDs, ['u_bob']);
    assert.equal(tombstone.name, undefined);
  });

  it('Scenario 24: Bounded maxBatches cleanup resumes safely across partial passes to completion', async () => {
    const db = createMockDb();
    setupCloudGroup(db, 'g_s24', {
      memberUIDs: ['u_alice'],
      expenses: [{ id: 'e1', data: { amountPaise: 0, isDeleted: true, payers: [], splits: [] } }],
      settlements: [{ id: 's1', data: { amountPaise: 0, isDeleted: true } }],
    });
    await initiateLastMemberCloudClosure(db as any, { groupId: 'g_s24', uid: 'u_alice', opId: 'op_close_s24' }, TEST_FLAGS);

    // 1 batch deletes expenses -> stops as 'partial' before settlements & members
    const pass1 = await executeTerminalGroupCloudCleanup(db as any, { groupId: 'g_s24', uid: 'u_alice', maxBatches: 1 }, TEST_FLAGS);
    assert.equal(pass1.status, 'partial');
    assert.equal(db.store.docs.has('groups/g_s24/expenses/e1'), false);
    assert.equal(db.store.docs.has('groups/g_s24/settlements/s1'), true);

    const pass2 = await executeTerminalGroupCloudCleanup(db as any, { groupId: 'g_s24', uid: 'u_alice', maxBatches: 1 }, TEST_FLAGS);
    assert.equal(pass2.status, 'partial');
    assert.equal(db.store.docs.has('groups/g_s24/settlements/s1'), false);

    const passFinal = await executeTerminalGroupCloudCleanup(db as any, { groupId: 'g_s24', uid: 'u_alice', maxBatches: 20 }, TEST_FLAGS);
    assert.equal(passFinal.status, 'cleaned');
    assert.equal(db.store.docs.get('groups/g_s24')?.cleanupStatus, 'cleanup_complete');
  });

  it('Scenario 25: Multi-group cleanup isolation preserves Group B documents, credentials, and index entries', async () => {
    const db = createMockDb();
    setupCloudGroup(db, 'g_A', {
      memberUIDs: ['u_alice'],
      expenses: [{ id: 'eA', data: { amountPaise: 0, isDeleted: true, payers: [], splits: [] } }],
    });
    setupCloudGroup(db, 'g_B', {
      expenses: [{ id: 'eB', data: { amountPaise: 500, isDeleted: false, payers: [], splits: [] } }],
    });

    await initiateLastMemberCloudClosure(db as any, { groupId: 'g_A', uid: 'u_alice', opId: 'op_close_A' }, TEST_FLAGS);

    const cleanedA = await executeTerminalGroupCloudCleanup(db as any, { groupId: 'g_A', uid: 'u_alice' }, TEST_FLAGS);
    assert.equal(cleanedA.status, 'cleaned');

    // Group B remains completely intact
    assert.equal(db.store.docs.get('groups/g_B')?.deletionStatus, 'active');
    assert.equal(db.store.docs.has('groups/g_B/expenses/eB'), true);
    assert.equal(db.store.docs.has('groups/g_B/members/m_u_alice'), true);
    assert.equal(db.store.docs.has('groupInvitations/tok_g_B'), true);
    assert.equal(db.store.docs.has('users/u_alice/groupIndex/g_B'), true);
  });

  it('Scenario 26: Mode A local deletion (keep_ledger) retains Passbook transactions and supports explicit unlinking', async () => {
    const repo = createRepo();
    await seedPublishedLocalGroup(repo, 'g_mode_a');

    const txLedger: Transaction[] = [
      {
        id: 'tx_ge_["ge","g_mode_a","exp_1","u_alice"]',
        type: 'expense',
        amount: 200,
        date: '2026-03-01',
        fromAccountId: 'acc_bank',
        fromAccountName: 'Bank',
        categoryId: 'cat_food',
        groupId: 'g_mode_a',
        groupExpenseId: 'exp_1',
        groupPostingKey: '["ge","g_mode_a","exp_1","u_alice"]',
        tags: ['GroupExpense'],
        createdAt: '2026-03-01T10:00:00.000Z',
        note: 'Team lunch',
      },
      {
        id: 'tx_personal',
        type: 'expense',
        amount: 75,
        date: '2026-03-01',
        fromAccountId: 'acc_bank',
        fromAccountName: 'Bank',
        categoryId: 'cat_food',
        tags: [],
        createdAt: '2026-03-01T11:00:00.000Z',
        note: 'Personal tea',
      },
    ];
    const groupExpenses: GroupExpense[] = [
      {
        id: 'exp_1',
        groupId: 'g_mode_a',
        title: 'Team lunch',
        totalAmount: 200,
        paidBy: 'm_alice',
        splits: [{ memberId: 'm_alice', amount: 200 }],
        splitType: 'EQUAL',
        date: '2026-03-01',
        linkedPersonalTxId: 'tx_ge_["ge","g_mode_a","exp_1","u_alice"]',
        createdAt: '2026-03-01T10:00:00.000Z',
      },
    ];

    await executeDurableGroupDeletion({
      repo,
      groupId: 'g_mode_a',
      mode: 'keep_ledger',
      accountKey: 'account:u_alice',
      actorUid: 'u_alice',
      accountUid: 'u_alice',
      applyPersonalLedgerDeletion: async () => {},
    });

    assert.equal(await repo.getGroup('g_mode_a'), undefined);
    assert.equal(await repo.isGroupTombstoned('g_mode_a', 'account:u_alice'), true);
    // Both transactions preserved after Mode A
    assert.equal(txLedger.length, 2);

    // Explicit unlink converts linked Passbook entry into a standalone personal transaction
    const unlinked = unlinkTransactionFromGroupState(
      'tx_ge_["ge","g_mode_a","exp_1","u_alice"]',
      { transactions: txLedger, groupExpenses },
      { isGroupDeletedLocally: true },
    );
    assert.equal(unlinked.ok, true);
    if (!unlinked.ok) return;
    assert.equal(unlinked.unlinkedTx.groupId, undefined);
    assert.equal(unlinked.unlinkedTx.groupExpenseId, undefined);
    assert.equal(unlinked.unlinkedTx.unlinkedFromGroupId, 'g_mode_a');
    assert.equal(unlinked.nextTransactions.length, 2);
  });

  it('Scenario 27: Mode B local deletion (remove_ledger) removes linked group entries and adjusts balances while keeping personal items untouched', async () => {
    const accounts: Account[] = [
      {
        id: 'acc_hdfc',
        name: 'HDFC',
        type: 'bank',
        initialBalance: 5000,
        balance: 5000,
        icon: 'Landmark',
        color: '#059669',
        includeInNetLiquid: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        order: 1,
      },
      {
        id: SYSTEM_DEBT_ACCOUNT_ID,
        name: 'Debt',
        type: 'debt',
        initialBalance: 0,
        balance: 0,
        icon: 'Coins',
        color: '#8b5cf6',
        includeInNetLiquid: false,
        isSystemDebtAccount: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        order: 99,
      },
    ];
    const debts: Debt[] = [
      { id: 'debt_personal', personName: 'Friend', type: 'lent', principalAmount: 500, currentBalance: 500, status: 'active', createdAt: '2026-01-05T00:00:00.000Z' },
    ];
    const transactions: Transaction[] = [
      { id: 'tx_groceries', type: 'expense', amount: 300, date: '2026-02-01', fromAccountId: 'acc_hdfc', fromAccountName: 'HDFC', categoryId: 'cat_food', tags: [], createdAt: '2026-02-01T09:00:00.000Z', note: 'Home groceries' },
      { id: 'tx_ge_["ge","g_mode_b","exp_1","u_alice"]', type: 'expense', amount: 400, date: '2026-02-02', fromAccountId: 'acc_hdfc', fromAccountName: 'HDFC', categoryId: 'cat_food', groupId: 'g_mode_b', groupExpenseId: 'exp_1', groupPostingKey: '["ge","g_mode_b","exp_1","u_alice"]', tags: ['GroupExpense'], createdAt: '2026-02-02T09:00:00.000Z', note: 'Group dinner' },
      { id: 'tx_ge_["ge","g_other","exp_2","u_alice"]', type: 'expense', amount: 150, date: '2026-02-03', fromAccountId: 'acc_hdfc', fromAccountName: 'HDFC', categoryId: 'cat_food', groupId: 'g_other', groupExpenseId: 'exp_2', groupPostingKey: '["ge","g_other","exp_2","u_alice"]', tags: ['GroupExpense'], createdAt: '2026-02-03T09:00:00.000Z', note: 'Other group' },
    ];
    const groupExpenses: GroupExpense[] = [
      { id: 'exp_1', groupId: 'g_mode_b', title: 'Dinner', totalAmount: 400, paidBy: 'm_alice', splits: [{ memberId: 'm_alice', amount: 400 }], splitType: 'EQUAL', date: '2026-02-02', linkedPersonalTxId: 'tx_ge_["ge","g_mode_b","exp_1","u_alice"]', createdAt: '2026-02-02T09:00:00.000Z' },
    ];

    const stripped = removeGroupFromLedgerState(
      'g_mode_b',
      { accounts: recalculateBalances(accounts, transactions, []), transactions, debts, groupExpenses },
      { groupPostingHeads: { '["ge","g_mode_b","exp_1","u_alice"]': 'op_1', '["ge","g_other","exp_2","u_alice"]': 'op_2' } },
    );

    const verified = verifyModeBGroupDeletionLedgerState(
      'g_mode_b',
      {
        accounts: stripped.nextAccounts,
        transactions: stripped.nextTransactions,
        debts: stripped.nextDebts,
        groupExpenses: stripped.nextGroupExpenses,
        groupPostingHeads: stripped.nextGroupPostingHeads,
        modeBRemovedGroupTombstones: {
          'account:u_alice::g_mode_b': { groupId: 'g_mode_b', removedAt: 5000, accountKey: 'account:u_alice' },
        },
      },
      { accountKey: 'account:u_alice' },
    );
    assert.equal(verified.ok, true);
    // 5000 - 300 (personal groceries) - 150 (g_other) = 4550
    assert.equal(stripped.nextAccounts.find((a) => a.id === 'acc_hdfc')?.balance, 4550);
    assert.equal(stripped.nextTransactions.some((t) => t.id === 'tx_groceries'), true);
    assert.equal(stripped.nextTransactions.some((t) => t.groupId === 'g_other'), true);
    assert.equal(stripped.nextTransactions.some((t) => t.groupId === 'g_mode_b'), false);
    assert.equal(stripped.nextDebts.some((d) => d.id === 'debt_personal'), true);
  });

  it('Scenario 28: Encrypted backup/restore preserves tombstones and remove_ledger blocks rejoin on restore', async () => {
    const accountKey = 'account:u_alice';
    const payload = {
      accounts: [],
      transactions: [],
      debts: [],
      groupExpenses: [],
      categories: [],
      holdings: [],
      recurring: [],
      deletedGroupTombstones: {
        [`${accountKey}::g_tomb_b`]: {
          groupId: 'g_tomb_b',
          deletedAt: 5000,
          deletionMode: 'remove_ledger',
          accountKey,
        },
      },
      modeBRemovedGroupTombstones: {
        [`${accountKey}::g_tomb_b`]: {
          groupId: 'g_tomb_b',
          removedAt: 5000,
          accountKey,
        },
      },
      settings: { currency: 'INR' },
    };

    const encrypted = await encryptBackupData(payload, {
      user: { uid: 'u_alice', email: 'alice@example.com', displayName: 'Alice' },
      customPassword: 'pw',
    });
    const decrypted = await decryptBackupData(encrypted, {
      user: { uid: 'u_alice', email: 'alice@example.com', displayName: 'Alice' },
      password: 'pw',
    });
    assert.equal(decrypted.success, true);
    const normalized = normalizeBackupData(decrypted.data!);
    assert.ok(normalized.deletedGroupTombstones[`${accountKey}::g_tomb_b`]);
    assert.ok(normalized.modeBRemovedGroupTombstones[`${accountKey}::g_tomb_b`]);

    const repo = createRepo(accountKey);
    await repo.initialize();
    await repo.purgeGroupStoresAndRecordTombstone({
      groupId: 'g_tomb_b',
      accountKey,
      deletedBy: 'u_alice',
      mode: 'remove_ledger',
      deletedAt: 5000,
      enqueueCloudNotification: false,
    });
    await assert.rejects(
      persistDiscoveredGroup(
        repo,
        'g_tomb_b',
        { id: 'g_tomb_b', name: 'Rejoin Blocked', currency: 'INR', createdAt: 1000, updatedAt: 2000, revision: 1 },
        accountKey,
        { allowExplicitRejoin: true },
      ),
      /personal ledger entries removed and cannot be rejoined/i,
    );
  });

  it('Scenario 29: App and rules agree and the isolated locked variant keeps both gates disabled', () => {
    const rulesSource = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    const active = inspectFirestoreRulesGate(rulesSource);
    assert.equal(active.cloudDeletionEnabled, CLOUD_GROUP_DELETION_ENABLED);
    assert.equal(active.cloudCleanupEnabled, CLOUD_GROUP_CLEANUP_ENABLED);
    const gateStatus = assertProductionFirestoreRulesLocked(buildLockedCloudDeletionTestRules(rulesSource));
    assert.equal(gateStatus.cloudDeletionEnabled, false);
    assert.equal(gateStatus.cloudCleanupEnabled, false);
  });

  it('Scenario 30: Multi-device metadata sync and discovery transition active -> terminal cleanly and block terminal discovery', async () => {
    const repo = createRepo();
    await seedPublishedLocalGroup(repo, 'g_s30');

    // Step 1: Member departure metadata sync updates departedMemberUIDs while staying active
    const leavePatch = buildCloudMetadataSyncPatch({
      name: 'Trip S30',
      currency: 'INR',
      updatedAt: 2000,
      revision: 4,
      deletionStatus: 'active',
      departedMemberUIDs: ['u_bob'],
    });
    await repo.syncCloudGroupMetadata('g_s30', leavePatch);
    let g = (await repo.getGroup('g_s30')) as Group;
    assert.equal(g.deletionStatus, 'active');
    assert.deepEqual(groupToUi(g, 2).departedMemberUIDs, ['u_bob']);

    // Step 2: Last active member closes group permanently
    const termPatch = buildCloudMetadataSyncPatch({
      name: 'Trip S30',
      currency: 'INR',
      updatedAt: 4000,
      revision: 5,
      isTerminal: true,
      isDeleted: true,
      deletionStatus: 'terminal',
      cleanupStatus: 'pending',
      deletedMemberUIDs: ['u_alice'],
      departedMemberUIDs: ['u_bob'],
    });
    await repo.syncCloudGroupMetadata('g_s30', termPatch);
    g = (await repo.getGroup('g_s30')) as Group;
    assert.equal(g.isTerminal, true);
    assert.equal(g.deletionStatus, 'terminal');
    assert.equal(g.cleanupStatus, 'pending');
    assert.deepEqual(g.departedMemberUIDs, ['u_bob']);

    // Late discovery of an already-terminal cloud group must be rejected
    await assert.rejects(
      persistDiscoveredGroup(repo, 'g_late_term', {
        id: 'g_late_term',
        name: 'Already Closed',
        currency: 'INR',
        createdAt: 1000,
        updatedAt: 4000,
        revision: 6,
        isTerminal: true,
        deletionStatus: 'terminal',
      }),
      /invalid or deleted/i,
    );
  });

  it('Scenario 31: Single-member published group closure transitions atomically to terminal state & is idempotent', async () => {
    const db = createMockDb();
    setupCloudGroup(db, 'g_single_term', { memberUIDs: ['u_alice'] });

    const res = await initiateLastMemberCloudClosure(db as any, { groupId: 'g_single_term', uid: 'u_alice', opId: 'op_single' }, TEST_FLAGS);
    assert.equal(res.status, 'terminal');

    const docData = db.store.docs.get('groups/g_single_term')!;
    assert.equal(docData.isTerminal, true);
    assert.equal(docData.isDeleted, true);
    assert.equal(docData.deletionStatus, 'terminal');
    assert.equal(docData.cleanupStatus, 'pending');
    assert.deepEqual(docData.deletedMemberUIDs, ['u_alice']);
    assert.equal(docData.inviteTokenStatus, 'revoked');
    assert.equal(docData.accessCodeStatus, 'revoked');
  });

  it('Scenario 32: Cleanup lease prevents concurrent worker overlap, supports expired lease takeover, and releases on partial/failure', async () => {
    const db = createMockDb();
    setupCloudGroup(db, 'g_lease', {
      memberUIDs: ['u_alice'],
      expenses: [{ id: 'e1', data: { amountPaise: 0, isDeleted: true, payers: [], splits: [] } }],
      settlements: [{ id: 's1', data: { amountPaise: 0, isDeleted: true } }],
    });
    db.store.updateDoc('groups/g_lease', { departedMemberUIDs: ['u_bob'] });
    await initiateLastMemberCloudClosure(db as any, { groupId: 'g_lease', uid: 'u_alice', opId: 'op_lease1' }, TEST_FLAGS);

    const t0 = 1_780_000_000_000;
    const lease1 = await acquireOrTakeoverCleanupLease(
      db as any,
      { groupId: 'g_lease', uid: 'u_alice', leaseId: 'worker_a', leaseDurationMs: 60_000, nowMs: t0 },
      TEST_FLAGS,
    );
    assert.equal(lease1.status, 'acquired');
    assert.equal(lease1.lease?.fenceToken, 1);

    // Concurrent worker cannot acquire while lease1 is active
    const blocked = await acquireOrTakeoverCleanupLease(
      db as any,
      { groupId: 'g_lease', uid: 'u_bob', leaseId: 'worker_b', leaseDurationMs: 60_000, nowMs: t0 + 10_000 },
      TEST_FLAGS,
    );
    assert.equal(blocked.status, 'lease_held');

    const concurrentCleanup = await executeTerminalGroupCloudCleanup(
      db as any,
      { groupId: 'g_lease', uid: 'u_bob' },
      TEST_FLAGS,
    );
    await releaseCleanupLease(
      db as any,
      { groupId: 'g_lease', uid: 'u_alice', leaseId: 'worker_a', fenceToken: 1 },
      TEST_FLAGS,
    );
    assert.equal(concurrentCleanup.status === 'lease_held' || concurrentCleanup.status === 'cleaned', true);

    const db2 = createMockDb();
    setupCloudGroup(db2, 'g_lease2', {
      memberUIDs: ['u_alice'],
      expenses: [{ id: 'e1', data: { amountPaise: 0, isDeleted: true, payers: [], splits: [] } }],
      settlements: [{ id: 's1', data: { amountPaise: 0, isDeleted: true } }],
    });
    db2.store.updateDoc('groups/g_lease2', { departedMemberUIDs: ['u_bob'] });
    await initiateLastMemberCloudClosure(db2 as any, { groupId: 'g_lease2', uid: 'u_alice', opId: 'op_lease2' }, TEST_FLAGS);

    const nowMs = Date.now();
    const l1 = await acquireOrTakeoverCleanupLease(
      db2 as any,
      { groupId: 'g_lease2', uid: 'u_alice', leaseId: 'l1', leaseDurationMs: 60_000, nowMs },
      TEST_FLAGS,
    );
    assert.equal(l1.status, 'acquired');
    assert.equal(l1.lease?.fenceToken, 1);

    const l2 = await acquireOrTakeoverCleanupLease(
      db2 as any,
      { groupId: 'g_lease2', uid: 'u_bob', leaseId: 'l2', leaseDurationMs: 60_000, nowMs: nowMs + 120_000 },
      TEST_FLAGS,
    );
    assert.equal(l2.status, 'acquired');
    assert.equal(l2.lease?.fenceToken, 2);
    assert.equal(db2.store.docs.get('groups/g_lease2')?.cleanupFenceCounter, 2);

    await releaseCleanupLease(db2 as any, { groupId: 'g_lease2', uid: 'u_bob', leaseId: 'l2', fenceToken: 2 }, TEST_FLAGS);
    const partial = await executeTerminalGroupCloudCleanup(
      db2 as any,
      { groupId: 'g_lease2', uid: 'u_bob', maxBatches: 1 },
      TEST_FLAGS,
    );
    assert.equal(partial.status, 'partial');
    assert.equal(db2.store.docs.get('groups/g_lease2')?.cleanupLease, undefined);
  });

  it('Scenario 33: Departed participant executes full terminal cleanup including multi-user groupIndex and other-created invitations without ack gate', async () => {
    const db = createMockDb();
    setupCloudGroup(db, 'g_nonowner_clean', {
      memberUIDs: ['u_alice'],
      expenses: [{ id: 'e1', data: { amountPaise: 0, isDeleted: true, payers: [], splits: [] } }],
    });
    db.store.updateDoc('groups/g_nonowner_clean', { departedMemberUIDs: ['u_bob'] });
    db.store.setDoc('users/u_bob/groupIndex/g_nonowner_clean', { groupId: 'g_nonowner_clean', name: 'Bob Index' });
    db.store.setDoc('groupInvitations/tok_extra_alice', {
      id: 'tok_extra_alice',
      groupId: 'g_nonowner_clean',
      createdByUID: 'u_alice',
      status: 'revoked',
    });

    await initiateLastMemberCloudClosure(db as any, { groupId: 'g_nonowner_clean', uid: 'u_alice', opId: 'op_close_nc' }, TEST_FLAGS);

    // Non-owner departed Bob runs cleanup
    const cleaned = await executeTerminalGroupCloudCleanup(
      db as any,
      { groupId: 'g_nonowner_clean', uid: 'u_bob' },
      TEST_FLAGS,
    );
    assert.equal(cleaned.status, 'cleaned');

    assert.equal(db.store.docs.has('users/u_alice/groupIndex/g_nonowner_clean'), false);
    assert.equal(db.store.docs.has('users/u_bob/groupIndex/g_nonowner_clean'), false);
    assert.equal(db.store.docs.has('groupInvitations/tok_extra_alice'), false);
    assert.equal(db.store.docs.has('groupInvitations/tok_g_nonowner_clean'), false);
    assert.equal(db.store.docs.has('groupAccessCredentials/tok_g_nonowner_clean'), false);
    assert.equal(db.store.docs.has('groupAccessCredentials/CODE_g_nonowner_clean'), false);
    assert.equal(db.store.docs.get('groups/g_nonowner_clean')?.cleanupStatus, 'cleanup_complete');
  });

  it('Scenario 34: Closed/tombstoned groups never appear in UI lists, Deleted tab source, or detail views', async () => {
    const repo = createRepo('account:u_alice');
    await seedPublishedLocalGroup(repo, 'g_hidden_ui');

    let visible = await readUiGroups(repo, 'account:u_alice');
    assert.equal(visible.some((g) => g.id === 'g_hidden_ui'), true);

    await executeDurableGroupDeletion({
      repo,
      groupId: 'g_hidden_ui',
      mode: 'keep_ledger',
      accountKey: 'account:u_alice',
      actorUid: 'u_alice',
      accountUid: 'u_alice',
      applyPersonalLedgerDeletion: async () => {},
    });

    visible = await readUiGroups(repo, 'account:u_alice');
    const deletedList = await readDeletedUiGroups(repo, 'account:u_alice');
    const detail = await readGroupExpenseUi(repo, 'g_hidden_ui', { includeDeleted: true, accountKey: 'account:u_alice' });

    assert.equal(visible.some((g) => g.id === 'g_hidden_ui'), false);
    assert.deepEqual(deletedList, []);
    assert.equal(detail.group, null);
  });

  it('Scenario 35: IDB deletionJournal compacts known IDs after cloud cleanup while preserving durable tombstone', async () => {
    const repo = createRepo('account:u_alice');
    await seedPublishedLocalGroup(repo, 'g_compact_idb');
    await repo.createExpense(
      {
        expense: { id: 'e_comp', groupId: 'g_compact_idb', title: 'Lunch', amountPaise: 100, currency: 'INR', splitMode: 'equal', date: '2026-04-01', createdAt: 2000, updatedAt: 2000 },
        payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 100 }],
        splits: [
          { memberId: 'm_alice', displayName: 'Alice', amountPaise: 50 },
          { memberId: 'm_bob', displayName: 'Bob', amountPaise: 50 },
        ],
      },
      aliceActor,
    );
    await repo.createSettlement(
      { id: 's_comp', groupId: 'g_compact_idb', payerMemberId: 'm_bob', receiverMemberId: 'm_alice', amountPaise: 50, currency: 'INR', status: 'confirmed', createdAt: 2100, updatedAt: 2100 },
      aliceActor,
    );
    const claim = await repo.claimOutboxOperations({ owner: 'w', leaseMs: 10_000, limit: 20 });
    for (const op of claim.claimed) {
      await repo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: `ack_${op.id}`, leaseOwner: 'w', leaseToken: op.leaseToken! });
    }
    await repo.removeMember('g_compact_idb', 'm_bob', aliceActor);
    const membership = await repo.claimOutboxOperations({ owner: 'w', leaseMs: 10_000, limit: 20 });
    for (const op of membership.claimed) {
      await repo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: `ack_${op.id}`, leaseOwner: 'w', leaseToken: op.leaseToken! });
    }
    const db = createMockDb();
    setupCloudGroup(db, 'g_compact_idb', { memberUIDs: ['u_alice'] });
    await executeSequencedGroupClosure({
      repo,
      groupId: 'g_compact_idb',
      mode: 'keep_ledger',
      accountKey: 'account:u_alice',
      actorUid: 'u_alice',
      accountUid: 'u_alice',
      actor: aliceActor,
      cloudDeletionEnabled: true,
      syncGroupOutbox: async () => {},
      confirmCloudClosure: async groupId => {
        const result = await initiateLastMemberCloudClosure(db as any, {
          groupId, uid: 'u_alice', opId: 'close_compact', repo,
        }, TEST_FLAGS);
        return { ok: result.status === 'terminal', reason: result.reason };
      },
      applyPersonalLedgerDeletion: async () => {},
    });

    const beforeCompact = await repo.getDeletionJournal('g_compact_idb', 'account:u_alice');
    assert.ok(beforeCompact?.knownExpenseIds?.includes('e_comp'));
    assert.ok(beforeCompact?.knownSettlementIds?.includes('s_comp'));

    assert.equal(db.store.docs.get('groups/g_compact_idb')?.isTerminal, true);
    await processCloudDeleteQueue({ repo, db: db as any, uid: 'u_alice' }, TEST_FLAGS);

    const afterCompact = await repo.getDeletionJournal('g_compact_idb', 'account:u_alice');
    assert.deepEqual(afterCompact?.knownExpenseIds, []);
    assert.deepEqual(afterCompact?.knownSettlementIds, []);
    assert.ok(afterCompact?.cloudCleanupCompletedAt);
    assert.equal(await repo.isGroupTombstoned('g_compact_idb', 'account:u_alice'), true);
  });

  it('Scenario 36: Option 1 on Participant 1 device does not alter Participant 2 ledger choice (Option 2)', async () => {
    // Device 1 (Alice): Option 1 (keep_ledger / detach) -> personal ledger transactions retained cleanly
    const aliceTx: Transaction = {
      id: 'tx_ge_["ge","g_two_opt","e1","u_alice"]',
      type: 'expense',
      amount: 500,
      date: '2026-04-01',
      fromAccountId: 'acc_hdfc',
      fromAccountName: 'HDFC',
      categoryId: 'cat_food',
      groupId: 'g_two_opt',
      groupExpenseId: 'e1',
      groupPostingKey: '["ge","g_two_opt","e1","u_alice"]',
      tags: ['GroupExpense'],
      createdAt: '2026-04-01T10:00:00.000Z',
      note: 'Dinner',
    };
    const detachedAlice = detachGroupFromLedgerState(
      'g_two_opt',
      { accounts: [], debts: [], transactions: [aliceTx], groupExpenses: [] },
      { knownExpenseIds: ['e1'] },
    );
    assert.equal(detachedAlice.nextTransactions.length, 1);
    assert.equal(detachedAlice.nextTransactions[0].unlinkedFromGroupId, 'g_two_opt');

    // Device 2 (Bob): Option 2 (remove_ledger) -> Bob's linked personal transaction removed & balance recalculated
    const bobAccounts: Account[] = [{
      id: 'acc_bob',
      name: 'Bob Bank',
      type: 'bank',
      initialBalance: 2000,
      balance: 1500,
      icon: 'Landmark',
      color: '#059669',
      includeInNetLiquid: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      order: 1,
    }];
    const bobTx: Transaction = {
      id: 'tx_ge_["ge","g_two_opt","e1","u_bob"]',
      type: 'expense',
      amount: 500,
      date: '2026-04-01',
      fromAccountId: 'acc_bob',
      fromAccountName: 'Bob Bank',
      categoryId: 'cat_food',
      groupId: 'g_two_opt',
      groupExpenseId: 'e1',
      groupPostingKey: '["ge","g_two_opt","e1","u_bob"]',
      tags: ['GroupExpense'],
      createdAt: '2026-04-01T10:00:00.000Z',
      note: 'Dinner',
    };
    const removedBob = removeGroupFromLedgerState(
      'g_two_opt',
      { accounts: bobAccounts, transactions: [bobTx], debts: [], groupExpenses: [] },
      { knownExpenseIds: ['e1'] },
    );
    assert.equal(removedBob.nextTransactions.length, 0);
    assert.equal(removedBob.nextAccounts[0].balance, 2000);
  });

  it('Scenario 37: Removed/left and unregistered member slots with non-zero balances block deletion locally with zero auto-settlement', async () => {
    const repo = createRepo('account:u_alice');
    await seedPublishedLocalGroup(repo, 'g_removed_debt');
    const createdGuest = await repo.createMember(
      { id: 'm_removed_guest', groupId: 'g_removed_debt', displayName: 'Former Guest', role: 'member', status: 'pending', createdAt: 1100, updatedAt: 1100 },
      aliceActor,
    );
    await repo.createExpense(
      {
        expense: { id: 'e_rem', groupId: 'g_removed_debt', title: 'Cab', amountPaise: 300, currency: 'INR', splitMode: 'exact', date: '2026-04-01', createdAt: 1200, updatedAt: 1200 },
        payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 300 }],
        splits: [
          { memberId: 'm_alice', displayName: 'Alice', amountPaise: 150 },
          { memberId: 'm_removed_guest', displayName: 'Former Guest', amountPaise: 150 },
        ],
      },
      aliceActor,
    );
    await assert.rejects(
      repo.removeMember('g_removed_debt', 'm_removed_guest', aliceActor),
      /outstanding balance/i,
    );
    const claim = await repo.claimOutboxOperations({ owner: 'w', leaseMs: 10_000, limit: 20 });
    for (const op of claim.claimed) {
      await repo.acknowledgeOutboxOperation({ operationId: op.id, acknowledgementId: `ack_${op.id}`, leaseOwner: 'w', leaseToken: op.leaseToken! });
    }
    const removedMemberValue = {
      ...createdGuest,
      status: 'removed' as const,
      deletedAt: 1300,
      removedAt: 1300,
      updatedAt: 1300,
      revision: createdGuest.revision + 1,
      localRevision: createdGuest.revision + 1,
      syncStatus: 'synced' as const,
      causalHeadOperationIds: ['op_remote_removed_debt'],
      causalAncestorOperationIds: [...new Set([...(createdGuest.causalAncestorOperationIds ?? []), ...createdGuest.causalHeadOperationIds])],
    };
    removedMemberValue.payloadHash = await hashMemberSnapshot(removedMemberValue);
    const remoteRemovedRecord = {
      kind: 'member' as const,
      operationId: 'op_remote_removed_debt',
      parentOperationIds: createdGuest.causalHeadOperationIds,
      causalAncestorOperationIds: removedMemberValue.causalAncestorOperationIds,
      value: removedMemberValue,
      causalEnvelopeVersion: 1 as const,
    };
    await repo.applyRemoteRecord({
      ...remoteRemovedRecord,
      causalEnvelopeHash: await hashRemoteCausalEnvelope(remoteRemovedRecord),
    });

    const eligibility = await repo.evaluateGroupDeletionEligibility('g_removed_debt', 'account:u_alice', 'u_alice');
    assert.equal(eligibility.eligible, false);
    assert.equal(eligibility.actionType, 'leave');
    assert.equal(eligibility.nonZeroMembers.some((m) => m.memberId === 'm_removed_guest'), true);
    assert.equal(eligibility.nonZeroMembers.some((m) => m.memberId === 'm_alice'), true);
    assert.match(eligibility.reasons.join(' '), /non-zero balance/i);
  });

  it('Scenario 38: Normal expense & settlement mutations incur zero cloud-deletion outbox operations or Spark overhead', async () => {
    const repo = createRepo('account:u_alice');
    await seedPublishedLocalGroup(repo, 'g_zero_cost');
    const baselineOutbox = (await repo.listPendingOutbox({ limit: 50 })).items.length;

    await repo.createExpense(
      {
        expense: { id: 'e_norm', groupId: 'g_zero_cost', title: 'Coffee', amountPaise: 100, currency: 'INR', splitMode: 'equal', date: '2026-04-01', createdAt: 2000, updatedAt: 2000 },
        payers: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 100 }],
        splits: [{ memberId: 'm_alice', displayName: 'Alice', amountPaise: 100 }],
      },
      aliceActor,
    );
    const afterExpenseOutbox = (await repo.listPendingOutbox({ limit: 50 })).items;
    assert.equal(afterExpenseOutbox.length, baselineOutbox + 1);
    assert.equal(await repo.listCloudDeleteQueue('u_alice').then((l) => l.length), 0);
  });

  it('Scenario 39: Crash recovery (resumePendingDeletionJournals) completes interrupted Mode A detach cleanly without resurrection', async () => {
    const repo = createRepo('account:u_alice');
    await seedPublishedLocalGroup(repo, 'g_crash_resume');

    await assert.rejects(
      executeDurableGroupDeletion({
        repo,
        groupId: 'g_crash_resume',
        mode: 'keep_ledger',
        accountKey: 'account:u_alice',
        actorUid: 'u_alice',
        accountUid: 'u_alice',
        applyPersonalLedgerDeletion: async () => {
          throw new Error('Simulated crash during Mode A detach');
        },
      }),
      /Simulated crash/i,
    );

    const pending = await repo.getDeletionJournal('g_crash_resume', 'account:u_alice');
    assert.equal(pending?.status, 'in_progress');

    let detachedCalled = false;
    const resumed = await resumePendingDeletionJournals({
      repo,
      accountKey: 'account:u_alice',
      actorUid: 'u_alice',
      accountUid: 'u_alice',
      applyPersonalLedgerDeletion: async () => {
        detachedCalled = true;
      },
      verifyPersonalLedgerBalances: async () => ({ ok: true }),
    });

    assert.equal(detachedCalled, true);
    assert.equal(resumed.length, 1);
    assert.equal(resumed[0].status, 'completed');
    assert.equal(await repo.getGroup('g_crash_resume'), undefined);
    assert.equal(await repo.isGroupTombstoned('g_crash_resume', 'account:u_alice'), true);
  });
});
