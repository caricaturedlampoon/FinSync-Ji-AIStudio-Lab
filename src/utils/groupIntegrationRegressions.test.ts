import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { IndexedDbGroupExpenseRepository } from '../groupExpenseRepository/indexedDbRepository';
import { readGroupExpenseUi } from '../hooks/groupExpenseUiRepository';
import { decodeExpenseDocument, encodeExpenseDocument } from '../services/firebase/expenseWire';
import { readGroupPosting } from './groupAccountingProjection';
import { DEFAULT_SYSTEM_DEBT_ACCOUNT, syncGroupSettlementToLedgerState } from './groupPassbookSync';
import { generateGroupReportCSV, generateGroupReportHTML, type GroupReportData } from './groupReportEngine';
import { DebouncedStorageWriter, idbGet, idbSet } from './storageEngine';

const groupId = 'trip';
const day = '2026-11-25';
const actor = (uid: string) => ({ localIdentityId: uid, authenticatedUploaderUid: uid, deviceId: uid, createdAt: 100 });
async function createRepository(t: TestContext) {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  t.after(() => repo.close());
  await repo.createGroup({ id: groupId, name: 'Trip', currency: 'INR', createdAt: 1, updatedAt: 1 }, actor('alice'));
  for (const id of ['alice', 'bob', 'charlie']) {
    await repo.createMember({ id, groupId, displayName: id, accountUid: id, status: 'active', role: 'member',
      createdAt: 1, updatedAt: 1 }, actor('alice'));
  }
  return repo;
}

test('verified shared heads retire the losing chain and reapply from the live cloud base', async t => {
  const sender = await createRepository(t);
  const receiver = await createRepository(t);
  const id = 'meal';
  const payers = [{ memberId: 'alice', displayName: 'Alice', amountPaise: 100_000 }];
  const splits = [{ memberId: 'bob', displayName: 'Bob', amountPaise: 100_000 }];
  const input = { expense: { id, groupId, title: 'Meal', amountPaise: 100_000, date: day,
    currency: 'INR', splitMode: 'exact' as const, createdAt: 2, updatedAt: 2 }, payers, splits };
  const ingest = async (operationKind: string) => {
    const op = (await sender.listPendingOutbox({ limit: 100 })).items.find(row => row.entityId === id && row.operationKind === operationKind)!;
    const record = await decodeExpenseDocument(groupId, id, await encodeExpenseDocument(op));
    await receiver.applyRemoteRecord({ ...record, acceptVerifiedSharedHead: true });
  };
  await sender.createExpense(input, actor('alice'));
  await ingest('expense.create');
  await receiver.updateExpense(id, { title: 'Losing edit' }, payers, splits, actor('alice'));
  const child = await receiver.updateExpense(id, { title: 'Losing child' }, payers, splits, actor('alice'));
  await sender.updateExpense(id, { title: 'Shared winner' }, payers, splits, actor('alice'));
  await ingest('expense.update');
  assert.equal((await receiver.getExpenseDetails(id))?.expense.title, 'Shared winner');
  assert.ok(!(await receiver.listPendingOutbox({ limit: 100 })).items.some(op => op.entityId === id));
  const draft = (await receiver.listConflicts(groupId, { limit: 100 })).items.find(row => row.adoptedSharedHead)!;
  assert.ok(draft);
  await receiver.reviewAdoptedConflict(draft.id, true, actor('alice'));
  const next = (await receiver.listPendingOutbox({ limit: 100 })).items.find(op => op.entityId === id)!;
  const reviewed = (await receiver.listConflicts(groupId, { limit: 100 })).items.find(row => row.id === draft.id)!;
  assert.equal(reviewed.resolutionOperationId, next.id);
  assert.equal(next.baseRevision, 2);
  assert.deepEqual(next.parentOperationIds, draft.sourceOperationIds?.remote);
  assert.ok(!next.dependencyOperationIds?.includes(child.expense.causalHeadOperationIds[0]));

  await sender.deleteExpense(id, actor('alice'));
  await ingest('expense.delete');
  assert.ok((await receiver.getExpenseDetails(id))?.expense.deletedAt);
  assert.ok(!(await receiver.listPendingOutbox({ limit: 100 })).items.some(op => op.entityId === id));
  await assert.rejects(receiver.updateExpense(id, { title: 'Resurrected' }, payers, splits, actor('alice')), /deleted/);
});

test('settlement retries reuse identity and permanent rejection preserves only real cash', async t => {
  const repo = await createRepository(t);
  const worker = { owner: 'worker', leaseMs: 20_000, limit: 20 };
  const acknowledge = async () => {
    while (true) {
      const { claimed } = await repo.claimOutboxOperations(worker);
      if (!claimed.length) return;
      for (const op of claimed) await repo.acknowledgeOutboxOperation({
        operationId: op.id, leaseOwner: worker.owner, leaseToken: op.leaseToken!, acknowledgementId: op.id,
      });
    }
  };
  const reject = async (operationId: string) => {
    const { claimed: [op] } = await repo.claimOutboxOperations({ ...worker, operationId });
    assert.ok(op);
    await repo.recordOutboxPermanentRejection({
      operationId, leaseOwner: worker.owner, leaseToken: op.leaseToken!, code: 'permission-denied',
    });
  };
  await repo.createExpense({
    expense: { id: 'seed-debt', groupId, title: 'Advance', amountPaise: 60_000, currency: 'INR',
      splitMode: 'exact', date: day, createdAt: 1, updatedAt: 1 },
    payers: [{ memberId: 'alice', displayName: 'alice', amountPaise: 60_000 }],
    splits: [{ memberId: 'bob', displayName: 'bob', amountPaise: 60_000 }],
  }, actor('alice'));
  await acknowledge();
  const payment = { id: 'payment', groupId, payerMemberId: 'bob', receiverMemberId: 'alice',
    amountPaise: 60_000, status: 'confirmed' as const, date: day, createdAt: 2, updatedAt: 2, currency: 'INR' };
  const receiver = { ...actor('alice'), groupPaymentIntent: { accountId: 'cash' }, idempotencyKey: 'payment' };
  const first = await repo.createSettlement(payment, receiver);
  assert.equal((await repo.createSettlement({ ...payment, createdAt: 3, updatedAt: 3 }, receiver)).causalHeadOperationIds[0],
    first.causalHeadOperationIds[0]);
  await reject(first.causalHeadOperationIds[0]);
  const posting = await readGroupPosting(repo, 'alice', { groupId, entityKind: 'settlement', entityId: payment.id });
  assert.ok(posting && 'settlement' in posting);
  const ledger = syncGroupSettlementToLedgerState(posting.settlement, {
    accounts: [DEFAULT_SYSTEM_DEBT_ACCOUNT, { ...DEFAULT_SYSTEM_DEBT_ACCOUNT, id: 'cash', name: 'Cash',
      type: 'cash', isSystemDebtAccount: false, initialBalance: 5_000, balance: 5_000 }],
    transactions: [], debts: [], groupExpenses: [],
  });
  assert.equal(ledger.accounts.find(account => account.id === 'cash')?.balance, 5_600);
  assert.equal(ledger.debts.length, 0);
  assert.ok(ledger.transactions[0].tags.includes('SharedSettlementDiffers'));

  const accepted = await repo.createSettlement({ ...payment, id: 'accepted' }, actor('bob'));
  await acknowledge();
  const revised = await repo.updateSettlement(accepted.id, { status: 'reversed' }, actor('alice'));
  await reject(revised.causalHeadOperationIds[0]);
  assert.equal((await repo.getSettlement(accepted.id))?.status, 'confirmed');
  assert.equal((await repo.getSettlement(accepted.id))?.revision, 1);
  await assert.rejects(repo.createSettlement({ ...payment, id: 'outsider' }, actor('outsider')), /active group member/);
});

test('an active third-party recorder can record a capped group-only payment', async t => {
  const repo = await createRepository(t);
  await repo.createMember({ id: 'guest-slot', groupId, displayName: 'Guest', status: 'pending', role: 'member',
    createdAt: 1, updatedAt: 1 }, actor('alice'));
  await repo.createExpense({
    expense: { id: 'third-party-debt', groupId, title: 'Shared meal', amountPaise: 100_000,
      currency: 'INR', splitMode: 'exact', date: day, createdAt: 1, updatedAt: 1 },
    payers: [{ memberId: 'alice', displayName: 'Alice', amountPaise: 100_000 }],
    splits: [{ memberId: 'bob', displayName: 'Bob', amountPaise: 100_000 }],
  }, actor('alice'));
  const payment = { id: 'third-party-payment', groupId, payerMemberId: 'bob', receiverMemberId: 'alice',
    amountPaise: 60_000, status: 'confirmed' as const, date: day, createdAt: 2, updatedAt: 2, currency: 'INR' };
  const recorded = await repo.createSettlement(payment, {
    ...actor('charlie'), actorMemberId: 'charlie', idempotencyKey: payment.id,
  });
  assert.equal(recorded.provenance.actorMemberId, 'charlie');
  const operation = (await repo.listPendingOutbox({ limit: 20 })).items.find(row => row.entityId === payment.id)!;
  assert.equal(operation.actorMemberId, 'charlie');
  assert.equal(operation.groupPaymentIntent, undefined);
  const ui = await readGroupExpenseUi(repo, groupId);
  const activity = ui.activities.find(row => row.id === recorded.causalHeadOperationIds[0]);
  assert.equal(activity?.actorMemberId, 'charlie');
  assert.equal(activity?.actorName, 'charlie');
  assert.deepEqual(activity?.metadata, {
    payerMemberId: 'bob', payerName: 'bob', receiverMemberId: 'alice', receiverName: 'alice',
  });
  const summary = await repo.listSettlements(groupId, { limit: 20 });
  assert.equal(summary.items.filter(item => item.id === payment.id).length, 1);
  await repo.createExpense({
    expense: { id: 'unregistered-member-debt', groupId, title: 'Guest advance', amountPaise: 25_000,
      currency: 'INR', splitMode: 'exact', date: day, createdAt: 1, updatedAt: 1 },
    payers: [{ memberId: 'guest-slot', displayName: 'Guest', amountPaise: 25_000 }],
    splits: [{ memberId: 'bob', displayName: 'Bob', amountPaise: 25_000 }],
  }, actor('alice'));
  const guestPayment = await repo.createSettlement({ ...payment, id: 'guest-slot-payment', receiverMemberId: 'guest-slot',
    amountPaise: 10_000 }, { ...actor('charlie'), actorMemberId: 'charlie', idempotencyKey: 'guest-slot-payment' });
  assert.equal(guestPayment.receiverMemberId, 'guest-slot');
  await assert.rejects(repo.createSettlement({ ...payment, id: 'third-party-overpay', amountPaise: 100_001 }, {
    ...actor('charlie'), actorMemberId: 'charlie', idempotencyKey: 'third-party-overpay',
  }), /balance|exceed/i);
  await assert.rejects(repo.createSettlement({ ...payment, id: 'self-payment', payerMemberId: 'bob', receiverMemberId: 'bob' }, {
    ...actor('charlie'), actorMemberId: 'charlie', idempotencyKey: 'self-payment',
  }), /distinct members/);
});

test('direct-link member IDs remain independent across groups', async t => {
  const repo = await createRepository(t);
  const id = 'm_joiner';
  for (const gid of [groupId, 'other']) {
    if (gid !== groupId) {
      await repo.createGroup({ id: gid, name: 'Other trip', currency: 'INR', createdAt: 1, updatedAt: 1 }, actor('alice'));
    }
    await repo.applyRemoteRecord({
      kind: 'member', operationId: 'join_joiner',
      value: { id, groupId: gid, displayName: 'Joiner', accountUid: 'joiner', role: 'member', status: 'active',
        createdAt: 1, updatedAt: 1, revision: 1, localRevision: 1, syncStatus: 'synced',
        causalHeadOperationIds: ['join_joiner'],
        provenance: { kind: 'remote', localIdentityId: 'cloud', deviceId: 'server' } },
    });
    await repo.createExpense({
      expense: { id: `meal-${gid}`, groupId: gid, title: 'Meal', amountPaise: 100, currency: 'INR', date: day,
        splitMode: 'exact', createdAt: 2, updatedAt: 2 },
      payers: [{ memberId: id, displayName: 'Joiner', amountPaise: 100 }],
      splits: [{ memberId: id, displayName: 'Joiner', amountPaise: 100 }],
    }, actor('joiner'));
    const projection = await readGroupPosting(repo, 'joiner', { groupId: gid, entityKind: 'expense', entityId: `meal-${gid}` });
    assert.ok(projection && 'expense' in projection);
    assert.equal(projection.expense.projection?.memberId, id);
  }
  await repo.updateMember('other', id, { displayName: 'Other name' }, actor('joiner'));
  assert.equal((await repo.listMembers(groupId, { limit: 20 })).items.find(row => row.id === id)?.displayName, 'Joiner');
  assert.equal((await repo.listMembers('other', { limit: 20 })).items.find(row => row.id === id)?.displayName, 'Other name');
});

test('an IndexedDB request success followed by abort retains the snapshot for retry', async () => {
  const key = 'test-personal-durability';
  const originalWindow = globalThis.window;
  const originalPut = IDBObjectStore.prototype.put;
  let abortWrites = true;
  globalThis.window = {
    indexedDB,
    localStorage: { setItem: () => { throw new Error('Storage quota exceeded'); } },
    addEventListener: () => {},
  } as unknown as Window & typeof globalThis;
  IDBObjectStore.prototype.put = function(value: unknown, localKey?: IDBValidKey) {
    const request = originalPut.call(this, value, localKey);
    if (localKey === key && abortWrites) request.addEventListener('success', () => request.transaction?.abort());
    return request;
  };
  try {
    assert.equal(await idbSet(key, { step: 0 }), false);
    assert.equal(await idbGet(key), null);
    const writer = new DebouncedStorageWriter<{ step: number }>(key);
    writer.scheduleSave({ step: 1 });
    await writer.flush();
    assert.equal(await idbGet(key), null);
    abortWrites = false;
    await writer.flush();
    assert.equal((await idbGet<{ step: number }>(key))?.step, 1);
  } finally {
    IDBObjectStore.prototype.put = originalPut;
    globalThis.window = originalWindow;
  }
});

test('CSV and HTML exports identify both payers and preserve reversed settlement history', () => {
  const report: GroupReportData = {
    group: { id: groupId, name: 'Trip', memberIds: ['alice', 'bob'], createdAt: day } as GroupReportData['group'],
    expenses: [{
      id: 'meal', groupId, title: 'Meal', totalAmount: 100, paidBy: 'alice', date: day, createdAt: day,
      splitType: 'EQUAL', payers: [
        { uid: 'alice', displayName: 'Alice', amountPaise: 6_000 },
        { uid: 'bob', displayName: 'Bob', amountPaise: 4_000 },
      ],
      splits: [{ memberId: 'alice', amount: 50 }, { memberId: 'bob', amount: 50 }],
    }],
    debts: [], categories: [], userProfileName: 'You',
    settlementHistory: [{ id: 'payment', groupId, payerUID: 'bob', payerName: 'Bob', receiverUID: 'alice',
      receiverName: 'Alice', amountPaise: 1_000, currency: 'INR', status: 'reversed',
      date: day, createdBy: 'alice', createdAt: 1, updatedAt: 2 }],
  };
  for (const output of [generateGroupReportCSV(report), generateGroupReportHTML(report)]) {
    assert.match(output, /Alice .*60.*Bob .*40/);
    assert.match(output, /Settlement History/);
    assert.match(output, /reversed/);
  }
});
