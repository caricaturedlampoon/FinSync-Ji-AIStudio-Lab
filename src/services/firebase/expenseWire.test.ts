import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';
import { decodeExpenseDocument, encodeExpenseDocument } from './expenseWire';

const repositories: IndexedDbGroupExpenseRepository[] = [];
const actor = { localIdentityId: 'alice', deviceId: 'test', authenticatedUploaderUid: 'alice' };
const group = 'wire-group';
const expenseId = 'wire-expense';

afterEach(() => {
  for (const repo of repositories.splice(0)) repo.close();
});

async function makeRepo(withMember = true) {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  repositories.push(repo);
  await repo.createGroup({ id: group, name: 'Trip', currency: 'INR', createdAt: 10, updatedAt: 10 }, actor);
  if (withMember) await repo.createMember({
    id: 'member', groupId: group, displayName: 'Alice', role: 'admin', status: 'active', accountUid: 'alice', createdAt: 10, updatedAt: 10,
  }, actor);
  return repo;
}

async function wireFixtures(withUndefined = true) {
  const sender = await makeRepo();
  const details = await sender.createExpense({
    expense: {
      id: expenseId, groupId: group, title: 'Tea', amountPaise: 101, currency: 'INR',
      date: '2026-01-01', splitMode: 'equal', createdAt: 11, updatedAt: 12,
      ...(withUndefined ? { description: undefined } : {}),
    },
    payers: [{ id: 'stable-payer', memberId: 'member', displayName: 'Alice', amountPaise: 101 }],
    splits: [{
      id: 'stable-split', memberId: 'member', displayName: 'Alice', amountPaise: 101,
      ...(withUndefined ? { shares: undefined } : {}),
    }],
  }, { ...actor, createdAt: 12 });
  await sender.updateExpense(expenseId, { title: 'Tea and snacks' }, details.payers, details.splits, { ...actor, createdAt: 13 });
  await sender.deleteExpense(expenseId, { ...actor, createdAt: 14 });
  const operations = (await sender.listPendingOutbox({ limit: 20 })).items.filter(op => op.entityKind === 'expense');
  assert.equal(operations.length, 3);
  return Promise.all(operations.map(async op => {
    const doc = await encodeExpenseDocument(op);
    // Model Firestore transport and the publisher's separate, server-controlled timestamp.
    assert.deepEqual(JSON.parse(JSON.stringify(doc)), doc);
    return { ...doc, synchronizedAt: { seconds: 1000, nanoseconds: 0 } };
  }));
}

test('publisher-shaped create, edit and tombstone round-trip as verified revisions', async () => {
  const receiver = await makeRepo();
  const documents = await wireFixtures();
  const pendingBefore = (await receiver.listPendingOutbox({ limit: 20 })).items.length;

  for (const [index, document] of documents.entries()) {
    const record = await decodeExpenseDocument(group, expenseId, document);
    await receiver.applyRemoteRecord(record);
    const saved = await receiver.getExpenseDetails(expenseId);
    assert.ok(saved);
    assert.equal(saved.expense.createdAt, 11);
    assert.equal(saved.expense.updatedAt, 12 + index);
    assert.equal(saved.expense.revision, 1 + index);
    assert.equal(saved.expense.deletedAt, index === 2 ? 14 : undefined);
    assert.equal(saved.expense.payloadHash, record.value.expense.payloadHash);
    assert.equal(saved.payers[0].id, 'stable-payer');
    assert.equal(saved.splits[0].id, 'stable-split');
    assert.equal(saved.splits[0].amountPaise, 101);
    assert.equal(Object.hasOwn(saved.expense, 'description'), true);
    assert.equal(Object.hasOwn(saved.splits[0], 'shares'), true);
  }

  const deleted = await receiver.getExpenseDetails(expenseId);
  await receiver.applyRemoteRecord(await decodeExpenseDocument(group, expenseId, documents[2]));
  await receiver.applyRemoteRecord(await decodeExpenseDocument(group, expenseId, documents[0]));
  assert.deepEqual(await receiver.getExpenseDetails(expenseId), deleted);
  assert.equal((await receiver.listPendingOutbox({ limit: 20 })).items.length, pendingBefore);
});

test('rejects missing ancestry, missing references, malformed envelopes and tampered business fields', async () => {
  const [first, edit, tombstone] = await wireFixtures();
  const receiver = await makeRepo();
  await assert.rejects(receiver.applyRemoteRecord(await decodeExpenseDocument(group, expenseId, edit)), /ancestry/);
  assert.equal(await receiver.getExpenseDetails(expenseId), undefined);
  const noMember = await makeRepo(false);
  await assert.rejects(noMember.applyRemoteRecord(await decodeExpenseDocument(group, expenseId, first)), /member/);
  const { expenseSync, ...withoutEnvelope } = first;
  await assert.rejects(decodeExpenseDocument(group, expenseId, withoutEnvelope), /causal envelope/);
  await assert.rejects(decodeExpenseDocument(group, expenseId, { ...first, updatedAt: 1000 }), /business digest/);
  await assert.rejects(decodeExpenseDocument(group, expenseId, { ...first, amountPaise: 100.5 }), /business fields/);
  await assert.rejects(decodeExpenseDocument(group, expenseId, { ...tombstone, deletedAt: 15 }), /business digest/);
  await assert.rejects(decodeExpenseDocument(group, expenseId, {
    ...edit, expenseSync: { ...(edit.expenseSync as object), parentOperationIds: ['unrelated-parent'] },
  }), /causal digest/);
});

test('accepts a flat historical document only when its original snapshot and envelope verify', async () => {
  const [first] = await wireFixtures(false);
  const { expenseSync, ...flat } = first;
  const envelope = expenseSync as { causalEnvelopeVersion: number; causalEnvelopeHash: string; parentOperationIds: string[] };
  const historical = {
    ...flat,
    causalEnvelopeVersion: envelope.causalEnvelopeVersion,
    causalEnvelopeHash: envelope.causalEnvelopeHash,
    parentOperationIds: envelope.parentOperationIds,
  };
  const receiver = await makeRepo();
  await receiver.applyRemoteRecord(await decodeExpenseDocument(group, expenseId, historical));
  assert.equal((await receiver.getExpenseDetails(expenseId))?.expense.title, 'Tea');
});
