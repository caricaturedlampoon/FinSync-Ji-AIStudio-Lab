import 'fake-indexeddb/auto';

import assert from 'node:assert/strict';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential, type Auth } from 'firebase/auth';
import {
  collection,
  connectFirestoreEmulator,
  doc,
  getDocFromServer,
  getDocsFromServer,
  getFirestore,
  setDoc,
  type Firestore,
} from 'firebase/firestore';

import { IndexedDbGroupExpenseRepository } from '../../../src/groupExpenseRepository/indexedDbRepository';
import type { ActorContext, Expense, ExpensePayer, ExpenseSplit, OutboxOperation, Settlement } from '../../../src/groupExpenseRepository/domain';
import { claimConstantInvitation } from '../../../src/services/firebase/constantInvitation';
import { persistVerifiedInvitationJoin } from '../../../src/services/firebase/sharedInvitationClaim';
import { publishExpenseOperation } from '../../../src/services/firebase/expensePublication';
import { publishGroupRelatedOperation } from '../../../src/services/firebase/groupPublication';
import { runOutboxCycle, type ProcessOutboxResult } from '../../../src/services/firebase/outboxWorker';
import { reconcileGroupFromServer } from '../../../src/services/firebase/groupRevisionReconciliation';
import { synchronizeGroupManually } from '../../../src/services/firebase/manualGroupSync';
import type { SharedInvitationClaim, SettlementRecord } from '../../../src/types/groupExpense';
import {
  calculateAdjustmentSplitPaise,
  calculateExpenseSplitsPaise,
  computeGroupBalanceSummary,
  validateDirectSettlement,
} from '../../../src/utils/groupBalanceEngine';
import { SYSTEM_DEBT_ACCOUNT_ID } from '../../../src/utils/formatters';
import {
  DEFAULT_SYSTEM_DEBT_ACCOUNT,
  syncGroupExpenseToLedgerState,
  syncGroupSettlementToLedgerState,
  type LedgerStateInput,
} from '../../../src/utils/groupPassbookSync';
import { readGroupPosting } from '../../../src/utils/groupAccountingProjection';

const PROJECT_ID = 'demo-finsync-task001a-financial-diversity';
const AUTH_HOST = '127.0.0.1';
const FIRESTORE_HOST = '127.0.0.1';
const AUTH_PORT = 9099;
const FIRESTORE_PORT = 8085;
const GROUP_ID = 'task001a_financial_diversity';
const MEMBERS = ['A', 'B', 'C', 'D', 'E'] as const;
const DATE = '2026-12-05';
const NOW = Date.parse(DATE);

if (
  process.env.GCLOUD_PROJECT !== PROJECT_ID ||
  process.env.FIREBASE_AUTH_EMULATOR_HOST !== AUTH_HOST + ':' + AUTH_PORT ||
  process.env.FIRESTORE_EMULATOR_HOST !== FIRESTORE_HOST + ':' + FIRESTORE_PORT
) {
  throw new Error('Run with the isolated financial-diversity demo project and loopback Auth/Firestore emulators.');
}

type Client = {
  label: 'A' | 'B';
  uid: string;
  email: string;
  auth: Auth;
  db: Firestore;
  app: ReturnType<typeof initializeApp>;
  repo: IndexedDbGroupExpenseRepository;
  databaseName: string;
};

type Row = {
  memberId: string;
  displayName: string;
  amountPaise: number;
  percentage?: number;
  shares?: number;
  adjustmentPaise?: number;
};

type ModelExpense = {
  id: string;
  title: string;
  amountPaise: number;
  splitMode: Expense['splitMode'];
  payers: Row[];
  splits: Row[];
  deleted: boolean;
  createdAt: number;
};

type ModelSettlement = {
  id: string;
  payerMemberId: string;
  receiverMemberId: string;
  amountPaise: number;
  status: Settlement['status'];
  classification: Settlement['classification'];
  deleted: boolean;
};

const apps: Client[] = [];
const modelExpenses = new Map<string, ModelExpense>();
const modelSettlements = new Map<string, ModelSettlement>();
const auditLog: Array<Record<string, unknown>> = [];
const unsupported: Array<Record<string, unknown>> = [];

const groupRef = (db: Firestore) => doc(db, 'groups', GROUP_ID);
const memberRef = (db: Firestore, id: string) => doc(groupRef(db), 'members', id);
const collectionRef = (db: Firestore, name: string) => collection(groupRef(db), name);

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

async function makeClient(label: 'A' | 'B', suffix: string): Promise<Client> {
  const app = initializeApp(
    { projectId: PROJECT_ID, apiKey: 'fake-api-key', appId: '1:001a:web:financial-diversity-' + label },
    'task001a-financial-diversity-' + label + '-' + suffix,
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://' + AUTH_HOST + ':' + AUTH_PORT, { disableWarnings: true });
  const db = getFirestore(app, '(default)');
  connectFirestoreEmulator(db, FIRESTORE_HOST, FIRESTORE_PORT);
  const email = label.toLowerCase() + '.' + suffix + '@example.test';
  const credential = GoogleAuthProvider.credential(JSON.stringify({
    sub: label + '-' + suffix, email, email_verified: true, name: label,
  }));
  const signedIn = await signInWithCredential(auth, credential);
  await setDoc(doc(db, 'users', signedIn.user.uid), {
    uid: signedIn.user.uid, email, emailVerified: true, displayName: label,
    mobile: label === 'A' ? '9876543210' : '9123456789', registrationCompleted: true,
  });
  const databaseName = 'task001a-financial-diversity-' + label + '-' + suffix;
  const repo = new IndexedDbGroupExpenseRepository({ databaseName });
  await repo.initialize();
  repo.setActiveAccountKey('account:' + signedIn.user.uid);
  const client: Client = { label, uid: signedIn.user.uid, email, auth, db, app, repo, databaseName };
  apps.push(client);
  return client;
}

function actor(client: Client, extras: Partial<ActorContext> = {}): ActorContext {
  return {
    localIdentityId: client.uid,
    authenticatedUploaderUid: client.uid,
    actorMemberId: client.label,
    deviceId: 'task001a-financial-diversity-' + client.label,
    createdAt: Date.now(),
    ...extras,
  };
}

async function flushRepo(repo: IndexedDbGroupExpenseRepository, publisher: Client): Promise<{
  pushed: number;
  pending: number;
  failed: number;
  lastError?: string;
}> {
  let pushed = 0;
  for (let attempt = 0; attempt < 100; attempt++) {
    const count = await runOutboxCycle(
      repo,
      publisher.uid,
      async operation => {
        if (operation.entityKind === 'expense') {
          await publishExpenseOperation(publisher.db, operation);
        } else {
          await publishGroupRelatedOperation(
            publisher.db,
            operation,
            (await repo.getGroup(operation.groupId))?.publicationIntent,
          );
        }
        await repo.acknowledgeOutboxOperation({
          operationId: operation.id,
          acknowledgementId: 'task001a-diversity-ack-' + operation.id,
          leaseOwner: operation.leaseOwner!,
          leaseToken: operation.leaseToken!,
        });
      },
      undefined,
      undefined,
      undefined,
    );
    pushed += count;
    if (count === 0) break;
  }
  const details = await repo.getCloudOutboxDetails(undefined, GROUP_ID);
  return { pushed, pending: details.pendingCount, failed: details.failedCount, lastError: details.lastError };
}

function syncDependencies(client: Client) {
  return {
    db: client.db,
    repo: client.repo,
    currentUid: () => client.auth.currentUser?.uid ?? null,
    online: () => true,
    validateSession: async (uid: string) => {
      assert.equal(client.auth.currentUser?.uid, uid);
      const profile = await getDocFromServer(doc(client.db, 'users', uid));
      assert.equal(profile.get('registrationCompleted'), true);
      assert.equal(profile.get('emailVerified'), true);
    },
  };
}

async function manualSync(client: Client): Promise<ProcessOutboxResult> {
  return synchronizeGroupManually(
    GROUP_ID,
    client.uid,
    async (id, uid) => {
      assert.equal(id, GROUP_ID);
      assert.equal(uid, client.uid);
      const result = await flushRepo(client.repo, client);
      return {
        ok: result.pending === 0 && result.failed === 0,
        reason: result.failed > 0 ? 'partial_failure' : undefined,
        pushedCount: result.pushed,
        pendingCount: result.pending,
        failedCount: result.failed,
        lastError: result.lastError,
        message: result.failed > 0 ? 'Financial-diversity outbound sync failed.' : 'Financial-diversity outbound sync complete.',
      };
    },
    syncDependencies(client),
  );
}

function row(memberId: string, amountPaise: number, extras: Partial<Row> = {}): Row {
  return { memberId, displayName: memberId, amountPaise, ...extras };
}

function expectedBalances(): Record<string, number> {
  const balances = new Map<string, number>(MEMBERS.map(id => [id, 0]));
  for (const expense of modelExpenses.values()) {
    if (expense.deleted) continue;
    for (const payer of expense.payers) balances.set(payer.memberId, (balances.get(payer.memberId) ?? 0) + payer.amountPaise);
    for (const split of expense.splits) balances.set(split.memberId, (balances.get(split.memberId) ?? 0) - split.amountPaise);
  }
  for (const settlement of modelSettlements.values()) {
    if (settlement.deleted || settlement.status !== 'confirmed') continue;
    balances.set(settlement.payerMemberId, (balances.get(settlement.payerMemberId) ?? 0) + settlement.amountPaise);
    balances.set(settlement.receiverMemberId, (balances.get(settlement.receiverMemberId) ?? 0) - settlement.amountPaise);
  }
  return Object.fromEntries([...balances.entries()].sort());
}

function independentlyCalculate(expenses: Array<{ deleted: boolean; amountPaise: number; payers: Row[]; splits: Row[] }>, settlements: ModelSettlement[]) {
  const balances = new Map<string, number>(MEMBERS.map(id => [id, 0]));
  let totalExpensesPaise = 0;
  for (const expense of expenses) {
    const payerTotal = expense.payers.reduce((sum, item) => sum + item.amountPaise, 0);
    const splitTotal = expense.splits.reduce((sum, item) => sum + item.amountPaise, 0);
    assert.equal(payerTotal, expense.amountPaise);
    assert.equal(splitTotal, expense.amountPaise);
    if (expense.deleted) continue;
    totalExpensesPaise += expense.amountPaise;
    for (const payer of expense.payers) balances.set(payer.memberId, (balances.get(payer.memberId) ?? 0) + payer.amountPaise);
    for (const split of expense.splits) balances.set(split.memberId, (balances.get(split.memberId) ?? 0) - split.amountPaise);
  }
  for (const settlement of settlements) {
    if (settlement.deleted || settlement.status !== 'confirmed') continue;
    balances.set(settlement.payerMemberId, (balances.get(settlement.payerMemberId) ?? 0) + settlement.amountPaise);
    balances.set(settlement.receiverMemberId, (balances.get(settlement.receiverMemberId) ?? 0) - settlement.amountPaise);
  }
  return { totalExpensesPaise, balances: Object.fromEntries([...balances.entries()].sort()) };
}

async function readLocal(repo: IndexedDbGroupExpenseRepository) {
  const expenses = await allPages(cursor => repo.listExpenses(GROUP_ID, { limit: 200, cursor }));
  const details = (await Promise.all(expenses.map(async expense => {
    const full = await repo.getExpenseDetails(expense.id);
    assert.ok(full);
    return {
      id: expense.id,
      title: expense.title,
      amountPaise: expense.amountPaise,
      splitMode: expense.splitMode,
      revision: expense.revision,
      createdAt: expense.createdAt,
      deleted: expense.deletedAt !== undefined,
      payers: full!.payers.map(item => row(item.memberId, item.amountPaise)),
      splits: full!.splits.map(item => row(item.memberId, item.amountPaise, {
        percentage: item.percentage,
        shares: item.shares,
        adjustmentPaise: item.adjustmentPaise,
      })),
    };
  }))).sort((a, b) => a.id.localeCompare(b.id));
  const settlements = (await allPages(cursor => repo.listSettlements(GROUP_ID, { limit: 200, cursor })))
    .map(item => ({
      id: item.id,
      payerMemberId: item.payerMemberId,
      receiverMemberId: item.receiverMemberId,
      amountPaise: item.amountPaise,
      status: item.status,
      classification: item.classification ?? 'payment',
      deleted: item.deletedAt !== undefined,
      revision: item.revision,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const members = await allPages(cursor => repo.listMembers(GROUP_ID, { limit: 50, cursor }));
  return { expenses, details, settlements, members };
}

async function assertAccounting(repo: IndexedDbGroupExpenseRepository, label: string) {
  const actual = await readLocal(repo);
  assert.equal(actual.details.length, modelExpenses.size, label + ': expense count');
  assert.equal(actual.settlements.length, modelSettlements.size, label + ': settlement count');
  for (const expected of modelExpenses.values()) {
    const found = actual.details.find(item => item.id === expected.id);
    assert.ok(found, label + ': missing expense ' + expected.id);
    assert.equal(found!.title, expected.title);
    assert.equal(found!.amountPaise, expected.amountPaise);
    assert.equal(found!.splitMode, expected.splitMode);
    assert.equal(found!.deleted, expected.deleted);
    assert.equal(found!.createdAt, expected.createdAt);
    assert.deepEqual(found!.payers.map(item => [item.memberId, item.amountPaise]), expected.payers.map(item => [item.memberId, item.amountPaise]));
    assert.deepEqual(found!.splits.map(item => [item.memberId, item.amountPaise]), expected.splits.map(item => [item.memberId, item.amountPaise]));
  }
  for (const expected of modelSettlements.values()) {
    const found = actual.settlements.find(item => item.id === expected.id);
    assert.ok(found, label + ': missing settlement ' + expected.id);
    assert.equal(found!.payerMemberId, expected.payerMemberId);
    assert.equal(found!.receiverMemberId, expected.receiverMemberId);
    assert.equal(found!.amountPaise, expected.amountPaise);
    assert.equal(found!.status, expected.status);
    assert.equal(found!.classification, expected.classification);
    assert.equal(found!.deleted, expected.deleted);
  }

  const roster = actual.members.map(member => ({
    memberId: member.id,
    uid: member.accountUid,
    displayName: member.displayName,
  }));
  const summary = computeGroupBalanceSummary(
    GROUP_ID,
    roster.map(member => member.memberId),
    roster,
    actual.details.map(item => ({
      groupId: GROUP_ID,
      amountPaise: item.amountPaise,
      isDeleted: item.deleted,
      payers: item.payers.map(value => ({ uid: value.memberId, displayName: value.displayName, amountPaise: value.amountPaise })),
      splits: item.splits.map(value => ({ uid: value.memberId, displayName: value.displayName, amountPaise: value.amountPaise })),
    })),
    actual.settlements.map(item => ({
      id: item.id,
      groupId: GROUP_ID,
      amountPaise: item.amountPaise,
      currency: 'INR',
      status: item.status,
      createdAt: NOW,
      updatedAt: NOW,
      payerUID: item.payerMemberId,
      receiverUID: item.receiverMemberId,
      payerName: item.payerMemberId,
      receiverName: item.receiverMemberId,
      date: DATE,
      createdBy: 'audit',
    })) as SettlementRecord[],
  );
  const independent = independentlyCalculate(
    actual.details.map(item => ({ deleted: item.deleted, amountPaise: item.amountPaise, payers: item.payers, splits: item.splits })),
    actual.settlements.map(item => ({
      id: item.id,
      payerMemberId: item.payerMemberId,
      receiverMemberId: item.receiverMemberId,
      amountPaise: item.amountPaise,
      status: item.status,
      classification: item.classification,
      deleted: item.deleted,
    })),
  );
  const actualBalances = Object.fromEntries(summary.memberBalances.map(item => [item.uid, item.netBalancePaise]).sort(([a], [b]) => a.localeCompare(b)));
  assert.deepEqual(actualBalances, independent.balances, label + ': independent balance mismatch');
  assert.deepEqual(actualBalances, expectedBalances(), label + ': model balance mismatch');
  assert.equal(summary.totalExpensesPaise, independent.totalExpensesPaise, label + ': total expense mismatch');
  assert.equal(summary.isReconciled, true, label + ': application reconciliation flag');
  assert.equal(Object.values(actualBalances).reduce((sum, value) => sum + value, 0), 0, label + ': conservation');
  assert.equal(Object.values(actualBalances).every(Number.isSafeInteger), true, label + ': integer paise');
  assert.ok(actual.details.every(item => item.payers.reduce((sum, value) => sum + value.amountPaise, 0) === item.amountPaise), label + ': payer totals');
  assert.ok(actual.details.every(item => item.splits.reduce((sum, value) => sum + value.amountPaise, 0) === item.amountPaise), label + ': split totals');
  return { actual, summary, independent };
}

async function cloudMatches(client: Client, label: string) {
  const [expenses, settlements, root] = await Promise.all([
    getDocsFromServer(collectionRef(client.db, 'expenses')),
    getDocsFromServer(collectionRef(client.db, 'settlements')),
    getDocFromServer(groupRef(client.db)),
  ]);
  for (const expected of modelExpenses.values()) {
    const docRow = expenses.docs.find(item => item.id === expected.id);
    assert.ok(docRow, label + ': cloud expense missing ' + expected.id);
    const data = docRow!.data();
    assert.equal(Number(data.amountPaise), expected.amountPaise);
    assert.equal(data.deletedAt !== undefined, expected.deleted);
    assert.equal(data.splitMode, expected.splitMode);
  }
  for (const expected of modelSettlements.values()) {
    const docRow = settlements.docs.find(item => item.id === expected.id);
    assert.ok(docRow, label + ': cloud settlement missing ' + expected.id);
    const data = docRow!.data();
    assert.equal(Number(data.amountPaise), expected.amountPaise);
    assert.equal(data.payerMemberId, expected.payerMemberId);
    assert.equal(data.receiverMemberId, expected.receiverMemberId);
    assert.equal(data.status, expected.status);
    assert.equal(data.classification ?? 'payment', expected.classification);
    assert.equal(data.deletedAt !== undefined, expected.deleted);
  }
  const revision = Number(root.data()?.financialRevision);
  assert.ok(Number.isSafeInteger(revision) && revision >= 0, label + ': cloud revision');
  return revision;
}

function settlementInput(id: string, payerMemberId: string, receiverMemberId: string, amountPaise: number, status: Settlement['status'], classification: Settlement['classification'] = 'payment') {
  return {
    id, groupId: GROUP_ID, payerMemberId, receiverMemberId, amountPaise,
    currency: 'INR', status, classification, date: DATE, createdAt: NOW, updatedAt: NOW,
  } as const;
}

function financialInputs(actual: Awaited<ReturnType<typeof readLocal>>) {
  const roster = actual.members.map(member => ({ memberId: member.id, uid: member.accountUid, displayName: member.displayName }));
  const expenses = actual.details.map(item => ({
    groupId: GROUP_ID, amountPaise: item.amountPaise, isDeleted: item.deleted,
    payers: item.payers.map(value => ({ uid: value.memberId, displayName: value.displayName, amountPaise: value.amountPaise })),
    splits: item.splits.map(value => ({ uid: value.memberId, displayName: value.displayName, amountPaise: value.amountPaise })),
  }));
  const settlements = actual.settlements.map(item => ({
    id: item.id, groupId: GROUP_ID, amountPaise: item.amountPaise, currency: 'INR',
    status: item.status, createdAt: NOW, updatedAt: NOW, payerUID: item.payerMemberId,
    receiverUID: item.receiverMemberId, payerName: item.payerMemberId, receiverName: item.receiverMemberId,
    date: DATE, createdBy: 'audit',
  })) as SettlementRecord[];
  return { roster, expenses, settlements };
}

function initialLedgerState(): LedgerStateInput {
  const unrelated = {
    id: 'personal-unrelated',
    date: DATE,
    createdAt: DATE,
    note: 'Unrelated personal record',
    type: 'expense',
    amount: 42,
    tags: ['Personal'],
    fromAccountId: 'cash',
    fromAccountName: 'Cash',
  } as any;
  return {
    accounts: [
      DEFAULT_SYSTEM_DEBT_ACCOUNT,
      { ...DEFAULT_SYSTEM_DEBT_ACCOUNT, id: 'cash', name: 'Cash', type: 'cash', isSystemDebtAccount: false, initialBalance: 5000, balance: 5000 },
    ],
    debts: [],
    transactions: [unrelated],
    groupExpenses: [],
  };
}

function assertPersonalBoundary(state: LedgerStateInput, label: string, expectExpenseId?: string, expectSettlementId?: string) {
  const unrelated = state.transactions.find(item => item.id === 'personal-unrelated');
  assert.ok(unrelated, label + ': unrelated personal record disappeared');
  assert.equal(unrelated!.amount, 42, label + ': unrelated personal record changed');
  if (expectExpenseId) {
    assert.ok(state.transactions.some(item => item.groupExpenseId === expectExpenseId), label + ': expected group posting missing');
  }
  if (expectSettlementId) {
    assert.ok(state.transactions.some(item => item.groupSettlementId === expectSettlementId || item.groupPostingKey?.includes(expectSettlementId) || item.groupSettlementAdjustmentPaise !== undefined), label + ': expected settlement posting missing');
  }
}

async function applyExpensePersonal(repo: IndexedDbGroupExpenseRepository, client: Client, expenseId: string, state: LedgerStateInput) {
  const posting = await readGroupPosting(repo, client.uid, { groupId: GROUP_ID, entityKind: 'expense', entityId: expenseId });
  assert.ok(posting && 'expense' in posting);
  const result = syncGroupExpenseToLedgerState(posting.expense, state);
  return { ...state, accounts: result.nextAccounts, debts: result.nextDebts, transactions: result.nextTransactions, groupExpenses: result.nextGroupExpenses };
}

async function applySettlementPersonal(repo: IndexedDbGroupExpenseRepository, client: Client, settlementId: string, state: LedgerStateInput) {
  const posting = await readGroupPosting(repo, client.uid, { groupId: GROUP_ID, entityKind: 'settlement', entityId: settlementId });
  assert.ok(posting && 'settlement' in posting);
  return { ...state, ...syncGroupSettlementToLedgerState(posting.settlement, state) };
}

async function checkpoint(owner: Client, publisher: Client, label: string, personalState?: LedgerStateInput) {
  const before = await getDocFromServer(groupRef(owner.db));
  const beforeRevision = Number(before.data()?.financialRevision ?? 0);
  const result = await flushRepo(owner.repo, publisher);
  assert.equal(result.failed, 0, label + ': outbox failed: ' + (result.lastError ?? 'unknown'));
  const afterRevision = await cloudMatches(publisher, label);
  assert.ok(afterRevision >= beforeRevision, label + ': revision regressed');
  auditLog.push({ label, financialRevision: afterRevision, balancesPaise: expectedBalances(), personalRecordCount: personalState?.transactions.length });
}

async function createExpenseMutation(owner: Client, publisher: Client, input: ModelExpense, paymentIntent?: ActorContext['groupPaymentIntent']) {
  const created = await owner.repo.createExpense({
    expense: {
      id: input.id, groupId: GROUP_ID, title: input.title, amountPaise: input.amountPaise,
      currency: 'INR', splitMode: input.splitMode, date: DATE, createdAt: NOW, updatedAt: NOW,
    },
    payers: input.payers,
    splits: input.splits,
  }, actor(owner, paymentIntent ? { groupPaymentIntent: paymentIntent } : {}));
  assert.equal(created.expense.id, input.id);
  assert.equal(created.expense.createdAt, NOW);
  modelExpenses.set(input.id, input);
  return created;
}

async function setupGroup(owner: Client, member: Client, token: string) {
  await owner.repo.createGroupWithAdminMember(
    { id: GROUP_ID, name: 'Financial diversity audit', currency: 'INR', createdAt: NOW, updatedAt: NOW },
    { id: 'A', groupId: GROUP_ID, displayName: 'A', role: 'admin', status: 'active', accountUid: owner.uid, email: owner.email, createdAt: NOW, updatedAt: NOW },
    actor(owner),
  );
  for (const id of MEMBERS.slice(1)) {
    await owner.repo.createMember({
      id, groupId: GROUP_ID, displayName: id, role: 'member', status: 'pending',
      accountUid: null, email: id === 'B' ? member.email : null, createdAt: NOW, updatedAt: NOW,
    }, actor(owner));
  }
  await owner.repo.requestGroupPublication(GROUP_ID, owner.uid, { inviteToken: token, accessCode: 'DIVERSITY2026' });
  const published = await flushRepo(owner.repo, owner);
  assert.equal(published.failed, 0);
  const root = await getDocFromServer(groupRef(owner.db));
  assert.ok(root.exists());
  const joined = await claimConstantInvitation(
    member.db,
    { kind: 'link', key: token },
    GROUP_ID,
    { uid: member.uid, email: member.email, displayName: 'B' },
    'B',
  );
  assert.equal(joined.memberId, 'B');
  const cloudRoot = await getDocFromServer(groupRef(member.db));
  const cloudMember = await getDocFromServer(memberRef(member.db, 'B'));
  const claimReceipt = await getDocFromServer(doc(groupRef(member.db), 'joinReceipts', member.uid));
  assert.ok(cloudRoot.exists() && cloudMember.exists() && claimReceipt.exists());
  const claim = { ...(claimReceipt.data() as SharedInvitationClaim), role: 'member' as const, status: 'completed' as const };
  await persistVerifiedInvitationJoin(
    member.repo,
    { ...cloudRoot.data(), id: GROUP_ID },
    claim,
    { ...cloudMember.data(), id: 'B', groupId: GROUP_ID },
    { accountKey: 'account:' + member.uid },
  );
  assert.ok((await manualSync(owner)).ok);
  assert.ok((await manualSync(member)).ok);
  const members = await allPages(cursor => owner.repo.listMembers(GROUP_ID, { limit: 50, cursor }));
  assert.deepEqual(members.map(item => item.id).sort(), [...MEMBERS].sort());
  assert.equal(members.filter(item => item.status === 'active').length, 2);
  assert.equal(members.filter(item => item.status === 'pending').length, 3);
}

async function main() {
  const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
  const owner = await makeClient('A', suffix);
  const member = await makeClient('B', suffix);
  assert.notEqual(owner.databaseName, member.databaseName);
  assert.notEqual(owner.repo, member.repo);
  await setupGroup(owner, member, 'Diversity' + suffix + 'Invite2026');

  const modeCoverage: Record<string, string> = {};
  const e1Splits = calculateExpenseSplitsPaise(10001, 'equal', [{ uid: 'A' }, { uid: 'B' }, { uid: 'C' }]);
  assert.deepEqual([...e1Splits.entries()], [['A', 3334], ['B', 3334], ['C', 3333]]);
  modeCoverage.equal = 'PASS';
  const e2Splits = [
    row('A', 1000), row('B', 2345), row('C', 3456), row('D', 5544),
  ];
  const e3Splits = calculateExpenseSplitsPaise(10001, 'percentage', [
    { uid: 'A', percentage: 33.33 }, { uid: 'B', percentage: 33.33 }, { uid: 'C', percentage: 33.34 },
  ]);
  assert.deepEqual([...e3Splits.entries()], [['A', 3333], ['B', 3333], ['C', 3335]]);
  modeCoverage.percentage = 'PASS';
  const e4Splits = calculateExpenseSplitsPaise(10001, 'shares', [
    { uid: 'A', shares: 1 }, { uid: 'B', shares: 2 }, { uid: 'C', shares: 3 },
  ]);
  assert.deepEqual([...e4Splits.entries()], [['A', 1667], ['B', 3334], ['C', 5000]]);
  modeCoverage.shares = 'PASS';
  const e5Splits = calculateAdjustmentSplitPaise(10001, [
    { uid: 'A', adjustmentPaise: 1 }, { uid: 'B', adjustmentPaise: 0 }, { uid: 'C', adjustmentPaise: -1 },
  ]);
  assert.deepEqual([...e5Splits.entries()], [['A', 3335], ['B', 3334], ['C', 3332]]);
  modeCoverage.adjustment = 'PASS';

  const originalE1CreatedAt = NOW;
  const e1: ModelExpense = {
    id: 'div_equal', title: 'Equal selected multi-payer', amountPaise: 10001, splitMode: 'equal',
    payers: [row('A', 6000), row('B', 4001)],
    splits: [...e1Splits.entries()].map(([memberId, amountPaise]) => row(memberId, amountPaise)),
    deleted: false, createdAt: originalE1CreatedAt,
  };
  await createExpenseMutation(owner, owner, e1, { accountId: 'cash', includeMyShareInPersonal: true });
  await assertAccounting(owner.repo, 'after equal create');
  let personal = await applyExpensePersonal(owner.repo, owner, e1.id, initialLedgerState());
  assertPersonalBoundary(personal, 'after equal create', e1.id);
  await checkpoint(owner, owner, 'after equal create', personal);

  const e2: ModelExpense = {
    id: 'div_exact', title: 'Exact invited-only allocation', amountPaise: 12345, splitMode: 'exact',
    payers: [row('A', 10000), row('B', 2345)], splits: e2Splits,
    deleted: false, createdAt: NOW,
  };
  await createExpenseMutation(owner, owner, e2);
  await assertAccounting(owner.repo, 'after exact create');
  await checkpoint(owner, owner, 'after exact create', personal);

  const e3: ModelExpense = {
    id: 'div_percentage', title: 'Percentage one-paise rounding', amountPaise: 10001, splitMode: 'percentage',
    payers: [row('C', 10001)], splits: [...e3Splits.entries()].map(([memberId, amountPaise]) => row(memberId, amountPaise)),
    deleted: false, createdAt: NOW,
  };
  await createExpenseMutation(owner, owner, e3);
  await assertAccounting(owner.repo, 'after percentage create');
  await checkpoint(owner, owner, 'after percentage create', personal);

  const e4: ModelExpense = {
    id: 'div_shares', title: 'Shares one-paise rounding', amountPaise: 10001, splitMode: 'shares',
    payers: [row('A', 5000), row('B', 5001)],
    splits: [...e4Splits.entries()].map(([memberId, amountPaise]) => row(memberId, amountPaise)),
    deleted: false, createdAt: NOW,
  };
  await createExpenseMutation(owner, owner, e4);
  await assertAccounting(owner.repo, 'after shares create');
  await checkpoint(owner, owner, 'after shares create', personal);

  const e5: ModelExpense = {
    id: 'div_adjustment', title: 'Adjustment one-paise rounding', amountPaise: 10001, splitMode: 'adjustment',
    payers: [row('B', 10001)], splits: [...e5Splits.entries()].map(([memberId, amountPaise]) => row(memberId, amountPaise)),
    deleted: false, createdAt: NOW,
  };
  await createExpenseMutation(owner, owner, e5);
  await assertAccounting(owner.repo, 'after adjustment create');
  await checkpoint(owner, owner, 'after adjustment create', personal);

  const e1UpdateSplits = [row('A', 2000), row('B', 3000), row('C', 5001)];
  const updatedE1 = await owner.repo.updateExpense(
    e1.id,
    { title: 'Edited payer and allocation', amountPaise: 10001, splitMode: 'exact' },
    [row('B', 10001)],
    e1UpdateSplits,
    actor(owner, { groupPaymentIntent: { accountId: 'cash', includeMyShareInPersonal: true } }),
  );
  assert.equal(updatedE1.expense.revision, 2);
  assert.equal(updatedE1.expense.createdAt, originalE1CreatedAt);
  modelExpenses.set(e1.id, { ...e1, title: 'Edited payer and allocation', splitMode: 'exact', payers: [row('B', 10001)], splits: e1UpdateSplits });
  await assertAccounting(owner.repo, 'after payer/allocation edit');
  personal = await applyExpensePersonal(owner.repo, owner, e1.id, personal);
  assertPersonalBoundary(personal, 'after payer/allocation edit', e1.id);
  await checkpoint(owner, owner, 'after payer/allocation edit', personal);

  const e3UpdateSplits = calculateExpenseSplitsPaise(10003, 'percentage', [
    { uid: 'A', percentage: 33.33 }, { uid: 'B', percentage: 33.33 }, { uid: 'C', percentage: 33.34 },
  ]);
  assert.deepEqual([...e3UpdateSplits.entries()], [['A', 3334], ['B', 3334], ['C', 3335]]);
  const updatedE3 = await owner.repo.updateExpense(
    e3.id,
    { title: 'Edited payer and rounded amount', amountPaise: 10003, splitMode: 'percentage' },
    [row('A', 10003)],
    [...e3UpdateSplits.entries()].map(([memberId, amountPaise]) => row(memberId, amountPaise)),
    actor(owner),
  );
  assert.equal(updatedE3.expense.revision, 2);
  assert.equal(updatedE3.expense.createdAt, NOW);
  modelExpenses.set(e3.id, {
    ...e3, title: 'Edited payer and rounded amount', amountPaise: 10003,
    payers: [row('A', 10003)], splits: [...e3UpdateSplits.entries()].map(([memberId, amountPaise]) => row(memberId, amountPaise)),
  });
  await assertAccounting(owner.repo, 'after second edit');
  await checkpoint(owner, owner, 'after second edit', personal);

  const deletedE1 = await owner.repo.deleteExpense(e1.id, actor(owner));
  assert.equal(deletedE1.deletedAt !== undefined, true);
  modelExpenses.set(e1.id, { ...modelExpenses.get(e1.id)!, deleted: true });
  await assertAccounting(owner.repo, 'after expense deletion');
  personal = await applyExpensePersonal(owner.repo, owner, e1.id, personal);
  assertPersonalBoundary(personal, 'after expense deletion');
  assert.equal(personal.transactions.some(item => item.groupExpenseId === e1.id), false);
  await checkpoint(owner, owner, 'after expense deletion', personal);

  const actualBeforeSettlement = await readLocal(owner.repo);
  const inputs = financialInputs(actualBeforeSettlement);
  const eligible = validateDirectSettlement({
    groupId: GROUP_ID,
    memberUIDs: inputs.roster.map(item => item.memberId),
    members: inputs.roster,
    expenses: inputs.expenses,
    settlements: inputs.settlements,
    payerMemberId: 'C',
    receiverMemberId: 'A',
    amountPaise: 5001,
  });
  assert.equal(eligible.valid, true);
  assert.equal(eligible.maxAllowedPaise, 15123, JSON.stringify({ eligible, independentModel: expectedBalances() }));
  const over = validateDirectSettlement({
    groupId: GROUP_ID,
    memberUIDs: inputs.roster.map(item => item.memberId),
    members: inputs.roster,
    expenses: inputs.expenses,
    settlements: inputs.settlements,
    payerMemberId: 'C',
    receiverMemberId: 'A',
    amountPaise: 15124,
  });
  assert.equal(over.valid, false);
  unsupported.push({ operation: 'confirmed settlement above outstanding balance', status: 'REJECTED_BY_FINANCIAL_POLICY', error: over.error });
  await assert.rejects(
    owner.repo.createSettlement(settlementInput('settlement_overpay', 'C', 'A', 15124, 'confirmed'), actor(owner)),
    /balance|outstanding|exceed/i,
  );

  const invalidClassification = settlementInput('settlement_invalid_classification', 'C', 'A', 1, 'proposed', 'payment') as any;
  invalidClassification.classification = 'crypto';
  await assert.rejects(owner.repo.createSettlement(invalidClassification, actor(owner)), /Invalid settlement classification/i);
  unsupported.push({ operation: 'settlement classification crypto', status: 'REJECTED_BY_SCHEMA_POLICY' });

  const thirdPartySettlement = await owner.repo.createSettlement(
    settlementInput('settlement_third_party', 'C', 'A', 5001, 'confirmed'),
    actor(member),
  );
  assert.equal(thirdPartySettlement.provenance.actorMemberId, 'B');
  modelSettlements.set(thirdPartySettlement.id, {
    id: thirdPartySettlement.id, payerMemberId: 'C', receiverMemberId: 'A', amountPaise: 5001,
    status: 'confirmed', classification: 'payment', deleted: false,
  });
  await assertAccounting(owner.repo, 'after third-party payment');
  await checkpoint(owner, member, 'after third-party payment', personal);
  assert.ok((await manualSync(member)).ok);
  assert.ok((await allPages(cursor => member.repo.listSettlements(GROUP_ID, { limit: 50, cursor })).then(rows => rows.some(item => item.id === thirdPartySettlement.id))));

  const nonCashSettlement = await member.repo.createSettlement(
    settlementInput('settlement_non_cash', 'D', 'B', 3001, 'confirmed', 'non_cash_adjustment'),
    actor(member, { groupPaymentIntent: {
      accountId: SYSTEM_DEBT_ACCOUNT_ID,
      debtLedgerAdjustment: { counterpartyMemberId: 'D', debtId: 'diversity-debt-D' },
    } }),
  );
  modelSettlements.set(nonCashSettlement.id, {
    id: nonCashSettlement.id, payerMemberId: 'D', receiverMemberId: 'B', amountPaise: 3001,
    status: 'confirmed', classification: 'non_cash_adjustment', deleted: false,
  });
  await assertAccounting(member.repo, 'after non-cash settlement');
  let personalB = initialLedgerState();
  personalB = await applySettlementPersonal(member.repo, member, nonCashSettlement.id, personalB);
  assertPersonalBoundary(personalB, 'after non-cash settlement on receiver', undefined, nonCashSettlement.id);
  await checkpoint(member, member, 'after non-cash settlement', personalB);
  await manualSync(owner);
  await assertAccounting(owner.repo, 'after non-cash settlement owner convergence');

  const proposed = await owner.repo.createSettlement(
    settlementInput('settlement_rejected', 'B', 'A', 1000, 'proposed'),
    actor(owner),
  );
  modelSettlements.set(proposed.id, {
    id: proposed.id, payerMemberId: 'B', receiverMemberId: 'A', amountPaise: 1000,
    status: 'proposed', classification: 'payment', deleted: false,
  });
  await assertAccounting(owner.repo, 'after proposed settlement');
  await checkpoint(owner, owner, 'after proposed settlement', personal);

  await owner.repo.updateSettlement(proposed.id, { status: 'rejected' }, actor(owner));
  modelSettlements.set(proposed.id, { ...modelSettlements.get(proposed.id)!, status: 'rejected' });
  await assertAccounting(owner.repo, 'after rejected settlement');
  await checkpoint(owner, owner, 'after rejected settlement', personal);

  const reversedPayment = await owner.repo.createSettlement(
    settlementInput('settlement_reversed', 'C', 'A', 1001, 'confirmed'),
    actor(owner, { groupPaymentIntent: { accountId: 'cash', includeMyShareInPersonal: false } }),
  );
  modelSettlements.set(reversedPayment.id, {
    id: reversedPayment.id, payerMemberId: 'C', receiverMemberId: 'A', amountPaise: 1001,
    status: 'confirmed', classification: 'payment', deleted: false,
  });
  await assertAccounting(owner.repo, 'after reversible payment create');
  personal = await applySettlementPersonal(owner.repo, owner, reversedPayment.id, personal);
  assertPersonalBoundary(personal, 'after reversible payment create', undefined, reversedPayment.id);
  await checkpoint(owner, owner, 'after reversible payment create', personal);

  await owner.repo.updateSettlement(reversedPayment.id, { status: 'reversed' }, actor(owner));
  modelSettlements.set(reversedPayment.id, { ...modelSettlements.get(reversedPayment.id)!, status: 'reversed' });
  await assertAccounting(owner.repo, 'after settlement reversal');
  personal = await applySettlementPersonal(owner.repo, owner, reversedPayment.id, personal);
  assertPersonalBoundary(personal, 'after settlement reversal');
  const preservedReversal = personal.transactions.find(item => item.groupSettlementId === reversedPayment.id);
  assert.ok(preservedReversal, 'reversed settlement history was lost');
  assert.ok(preservedReversal!.tags.includes('SharedSettlementDiffers'), 'reversed settlement was not marked as historical discrepancy');
  await checkpoint(owner, owner, 'after settlement reversal', personal);

  await manualSync(member);
  const ownerFinal = await assertAccounting(owner.repo, 'final owner accounting');
  const memberFinal = await assertAccounting(member.repo, 'final member accounting');
  assert.deepEqual(memberFinal.independent.balances, ownerFinal.independent.balances);
  assert.deepEqual(memberFinal.independent.balances, expectedBalances());

  const root = await getDocFromServer(groupRef(owner.db));
  const financialRevision = Number(root.data()?.financialRevision);
  const receipts = (await getDocsFromServer(collectionRef(owner.db, 'operationReceipts'))).docs
    .map(item => item.data())
    .filter(data => Number.isSafeInteger(data.financialRevision));
  const revisions = receipts.map(data => Number(data.financialRevision)).sort((a, b) => a - b);
  assert.deepEqual(revisions, Array.from({ length: financialRevision }, (_, index) => index + 1));
  assert.ok(receipts.every(data => data.groupId === GROUP_ID && typeof data.operationId === 'string' && typeof data.payloadHash === 'string'));

  const outbox = await owner.repo.getCloudOutboxDetails(undefined, GROUP_ID);
  assert.equal(outbox.pendingCount, 0);
  assert.equal(outbox.failedCount, 0);
  assert.equal((await owner.repo.listConflicts(GROUP_ID, { limit: 50 })).items.filter(item => !item.resolvedAt).length, 0);

  const summary = {
    run: {
      project: PROJECT_ID,
      auth: AUTH_HOST + ':' + AUTH_PORT,
      firestore: FIRESTORE_HOST + ':' + FIRESTORE_PORT,
      group: GROUP_ID,
      authenticatedUsers: { A: owner.uid, B: member.uid },
      independentRepositories: { A: owner.databaseName, B: member.databaseName },
    },
    fixture: {
      members: MEMBERS,
      authenticatedMembers: ['A', 'B'],
      invitedOnlyMembers: ['C', 'D', 'E'],
      publication: 'published',
    },
    modeCoverage,
    mutations: auditLog,
    settlements: {
      supported: ['payment by third party', 'cash/account-attributed payment', 'Debt Ledger non_cash_adjustment', 'proposed to rejected', 'confirmed to reversed'],
      unsupported,
    },
    final: {
      financialRevision,
      receiptCount: receipts.length,
      expenseCount: ownerFinal.actual.details.length,
      activeExpenseCount: ownerFinal.actual.details.filter(item => !item.deleted).length,
      settlementCount: ownerFinal.actual.settlements.length,
      balancesPaise: ownerFinal.independent.balances,
      totalExpensesPaise: ownerFinal.independent.totalExpensesPaise,
      groupInvariantPaise: Object.values(ownerFinal.independent.balances).reduce((sum, value) => sum + value, 0),
      personalUnrelatedPreserved: personal.transactions.some(item => item.id === 'personal-unrelated'),
      ownerOutbox: { pending: outbox.pendingCount, failed: outbox.failedCount },
    },
    findings: {
      financialDiversity: 'PASS',
      integerPaiseAndConservation: 'PASS',
      settlementEligibilityAndOverpaymentPrevention: 'PASS',
      historicalFinancialIntegrity: 'PASS',
      personalLedgerBoundary: 'PASS',
      unsupportedOperations: 'RECORDED_SEPARATELY',
    },
  };
  console.log(JSON.stringify(summary, null, 2));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  for (const client of apps.reverse()) {
    client.repo.close();
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    await deleteApp(client.app).catch(() => {});
  }
});
