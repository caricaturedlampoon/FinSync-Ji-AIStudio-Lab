import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';
import type { OutboxOperation } from '../../groupExpenseRepository/domain';
import { publishExpenseInTransaction } from './expensePublication';
import { decodeExpenseDocument, loadExpenseAncestorProofs } from './expenseWire';

const group = 'trip';
const expenseId = 'tea';
const actor = { localIdentityId: 'alice', deviceId: 'test', authenticatedUploaderUid: 'alice' };
const repos: IndexedDbGroupExpenseRepository[] = [];
afterEach(() => repos.splice(0).forEach(repo => repo.close()));

async function repository() {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  repos.push(repo);
  await repo.createGroup({ id: group, name: 'Trip', currency: 'INR', createdAt: 1, updatedAt: 1 }, actor);
  await repo.createMember({
    id: 'alice', groupId: group, displayName: 'Alice', role: 'admin', status: 'active', accountUid: 'alice', createdAt: 1, updatedAt: 1,
  }, actor);
  return repo;
}

async function revisions() {
  const repo = await repository();
  const row = { memberId: 'alice', displayName: 'Alice', amountPaise: 101 };
  const created = await repo.createExpense({
    expense: { id: expenseId, groupId: group, title: 'Tea', amountPaise: 101, currency: 'INR',
      splitMode: 'exact', date: '2026-01-01', createdAt: 2, updatedAt: 2 },
    payers: [{ ...row, id: 'payer-1' }], splits: [{ ...row, id: 'split-1' }],
  }, { ...actor, createdAt: 2 });
  await repo.updateExpense(expenseId, { title: 'Tea and snacks' }, created.payers, created.splits, { ...actor, createdAt: 3 });
  await repo.deleteExpense(expenseId, { ...actor, createdAt: 4 });
  const pending = (await repo.listPendingOutbox({ limit: 30 })).items.filter(op => op.entityKind === 'expense');
  assert.equal(pending.length, 3);
  return pending;
}

type Document = Record<string, unknown>;
function cloudFixture() {
  let head: Document | undefined;
  const receipts = new Map<string, Document>();
  let generation = 0;
  const calls = { receiptReads: 0, headReads: 0, writes: 0 };
  return {
    calls, receipts, head: () => head,
    async publish(op: OutboxOperation, beforeCommit?: () => void | Promise<void>) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const version = generation;
        let stagedHead: Document | undefined;
        let stagedReceipt: Document | undefined;
        await publishExpenseInTransaction(op, {
          readReceipt: async () => { calls.receiptReads++; return receipts.get(op.id); },
          readHead: async () => { calls.headReads++; return head; },
          writeReceipt: value => { stagedReceipt = value; },
          writeHead: value => { stagedHead = value; },
        });
        if (attempt === 0) await beforeCommit?.();
        if (version !== generation) continue;
        if (stagedReceipt) { receipts.set(op.id, stagedReceipt); calls.writes++; }
        if (stagedHead) { head = stagedHead; calls.writes++; }
        if (stagedHead || stagedReceipt) generation++;
        return;
      }
      throw new Error('Mock transaction exhausted retries');
    },
  };
}

test('creates, edits and tombstones with stable IDs and matching receipt replays', async () => {
  const [create, edit, remove] = await revisions();
  const cloud = cloudFixture();
  await cloud.publish(create);
  await cloud.publish(edit);
  await cloud.publish(create);
  assert.equal(cloud.head()?.title, 'Tea and snacks');
  assert.equal(cloud.calls.headReads, 2);
  await cloud.publish(remove);
  await cloud.publish(remove);
  const head = await decodeExpenseDocument(group, expenseId, cloud.head()!);
  assert.equal(head.value.expense.deletedAt, 4);
  assert.equal(head.value.payers[0].id, 'payer-1');
  assert.equal(head.value.splits[0].id, 'split-1');
  assert.equal(cloud.calls.writes, 6);
  assert.equal(cloud.receipts.size, 3);
  await assert.rejects(cloud.publish({ ...remove, payloadHash: 'wrong' }), /different receipt/);
});

test('a stale edit from a concurrent transaction cannot overwrite the winning revision', async () => {
  const [create, edit, remove] = await revisions();
  const cloud = cloudFixture();
  await cloud.publish(create);
  const winner = { ...edit };
  const snapshot = await decodeExpenseDocument(group, expenseId, await (async () => {
    const other = cloudFixture();
    await other.publish(create);
    await other.publish(edit);
    return other.head()!;
  })());
  // The canonical business hash excludes the head ID. A distinct operation can carry the same edit.
  const competingEdit = {
    ...winner, id: 'competing-edit',
    payload: {
      entity: { ...snapshot.value.expense, causalHeadOperationIds: ['competing-edit'] },
      payers: snapshot.value.payers, splits: snapshot.value.splits,
    },
  };
  await assert.rejects(cloud.publish(competingEdit, () => cloud.publish(winner)), /cloud head changed/);
  assert.equal(cloud.head()?.lastOperationId, winner.id);
  assert.equal(cloud.receipts.has(competingEdit.id), false);
  await cloud.publish(remove);
  await assert.rejects(cloud.publish(competingEdit), /cloud head changed or is deleted/);
  assert.equal(cloud.head()?.isDeleted, true);
});

test('an interrupted commit leaves the immutable operation safe to retry', async () => {
  const [create, edit] = await revisions();
  const cloud = cloudFixture();
  await cloud.publish(create);
  await assert.rejects(cloud.publish(edit, () => { throw new Error('network disconnected'); }), /disconnected/);
  assert.equal(cloud.receipts.has(edit.id), false);
  assert.equal(cloud.head()?.lastOperationId, create.id);
  await cloud.publish(edit);
  await cloud.publish(edit);
  assert.equal(cloud.calls.writes, 4);
  assert.equal(cloud.head()?.lastOperationId, edit.id);
});

test('a late joiner verifies receipt ancestry, persists it and avoids repeat reads', async () => {
  const cloud = cloudFixture();
  for (const op of await revisions()) await cloud.publish(op);
  const receiver = await repository();
  const head = await decodeExpenseDocument(group, expenseId, cloud.head()!);
  let reads = 0;
  const readReceipt = async (id: string) => { reads++; return cloud.receipts.get(id); };
  const proofs = await loadExpenseAncestorProofs(head, new Set(), readReceipt);
  assert.equal(reads, 2);
  await receiver.applyRemoteRecord({ ...head, ancestorProofs: proofs });
  assert.equal((await receiver.getExpenseDetails(expenseId))?.expense.deletedAt, 4);
  const known = await receiver.getExpenseRevisionHistory(group, expenseId);
  assert.equal(known.length, 3);
  assert.deepEqual(await loadExpenseAncestorProofs(head, new Set(known.map(record => record.operationId)), readReceipt), []);
  assert.equal(reads, 2);
  await assert.rejects(loadExpenseAncestorProofs(head, new Set(), async () => undefined), /missing or invalid/);
  await assert.rejects(loadExpenseAncestorProofs(head, new Set(), async id => {
    const receipt = cloud.receipts.get(id)!;
    return { ...receipt, expenseRevision: { ...receipt.expenseRevision as object, resultRevision: 99 } };
  }), /ancestor digest mismatch/);
});
