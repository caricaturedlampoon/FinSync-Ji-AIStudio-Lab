import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';
import type { OutboxLeaseRequest } from '../../groupExpenseRepository/repository';
import { createExpenseIngestion, restartableListener, type ExpenseIngestionDiagnostics } from './expenseIngestion';
import { publishExpenseInTransaction } from './expensePublication';

const actor = { localIdentityId: 'alice', deviceId: 'test', authenticatedUploaderUid: 'alice' };
const repos: IndexedDbGroupExpenseRepository[] = [];
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup.splice(0).reverse().forEach(stop => stop());
  repos.splice(0).forEach(repo => repo.close());
});
const groupId = 'trip';
const member = { id: 'alice', groupId, displayName: 'Alice', role: 'member' as const, status: 'active' as const,
  accountUid: 'alice', createdAt: 1, updatedAt: 1 };
const group = { id: groupId, name: 'Trip', currency: 'INR', createdAt: 1, updatedAt: 1 };
type Fields = Record<string, unknown>;

function repository() {
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  repos.push(repo);
  return repo;
}

async function seed(repo: IndexedDbGroupExpenseRepository) {
  await repo.createGroup(group, actor);
  await repo.createMember(member, actor);
}

async function fixture() {
  const source = repository();
  await seed(source);
  const row = { memberId: member.id, displayName: member.displayName, amountPaise: 101 };
  const root = await source.createExpense({
    expense: { id: 'tea', groupId, title: 'Tea', amountPaise: 101, currency: 'INR',
      splitMode: 'exact', date: '2026-01-01', createdAt: 30, updatedAt: 30 },
    payers: [row], splits: [row],
  }, { ...actor, createdAt: 30 });
  await source.updateExpense('tea', { title: 'Tea and snacks' }, root.payers, root.splits, { ...actor, createdAt: 40 });
  await source.deleteExpense('tea', { ...actor, createdAt: 50 });
  const operations = (await source.listPendingOutbox({ limit: 20 })).items.filter(op => op.entityKind === 'expense');
  const receipts = new Map<string, Fields>();
  const revisions: Fields[] = [];
  let head: Fields | undefined;
  for (const op of operations) {
    await publishExpenseInTransaction(op, {
      readHead: async () => head,
      readReceipt: async () => receipts.get(op.id),
      writeHead: value => { head = value; },
      writeReceipt: value => { receipts.set(op.id, value); },
    });
    revisions.push(head!);
  }
  return { revisions, receipts, ids: operations.map(op => op.id) };
}

function harness(repo: IndexedDbGroupExpenseRepository, readReceipt: (id: string) => Promise<Fields | undefined>, online = () => true) {
  let diagnostics: ExpenseIngestionDiagnostics | undefined;
  const ingestion = createExpenseIngestion({ groupId, repo, readReceipt, online, report: value => { diagnostics = value; } });
  const stop = repo.subscribe(groupId, change => {
    if (change.entityKind === 'group' || change.entityKind === 'member') void ingestion.dependencyCommitted(change.entityId);
  });
  cleanup.push(stop, ingestion.stop);
  return { ...ingestion, diagnostics: () => diagnostics,
    deliver: (data: Fields) => ingestion.receive([{ id: 'tea', data }]) };
}

test('out-of-order expense waits for both repository commits and duplicate delivery adds no revision', async () => {
  const { revisions } = await fixture();
  const repo = repository();
  const bridge = harness(repo, async () => { throw new Error('Root needs no receipts'); });
  await bridge.deliver(revisions[0]);
  assert.equal(bridge.diagnostics()?.temporary, 1);
  await repo.createGroup(group, actor);
  await bridge.deliver(revisions[0]);
  assert.equal(bridge.diagnostics()?.temporary, 1);
  assert.equal(await repo.getExpenseDetails('tea'), undefined);
  await repo.createMember(member, actor);
  await bridge.deliver(revisions[0]);
  assert.equal((await repo.getExpenseDetails('tea'))?.expense.revision, 1);
  assert.equal(bridge.diagnostics()?.temporary, 0);
  assert.equal((await repo.getExpenseRevisionHistory(groupId, 'tea')).length, 1);
});

test('missing and legacy receipts require recovery and are not reread on duplicate delivery or reconnect', async () => {
  const { revisions, receipts, ids } = await fixture();
  for (const legacy of [false, true]) {
    const repo = repository();
    await seed(repo);
    let reads = 0;
    const bridge = harness(repo, async id => {
      reads++;
      if (!legacy) return undefined;
      const { expenseRevision: _proof, ...receipt } = receipts.get(id)!;
      return receipt;
    });
    await bridge.deliver(revisions[1]);
    await bridge.deliver(revisions[1]);
    await bridge.reconnect();
    assert.equal(reads, 1);
    assert.equal(bridge.diagnostics()?.recovery, 1);
    assert.equal(await repo.getExpenseDetails('tea'), undefined);
    assert.equal(bridge.failureFor('tea')?.kind, legacy ? 'legacy-ancestry' : 'missing-ancestor');
    assert.equal(bridge.failureFor('tea')?.referenceId, ids[0]);
  }
});

test('reconnect resumes an interrupted ancestor download and preserves verified progress and the tombstone', async () => {
  const { revisions, receipts, ids } = await fixture();
  const repo = repository();
  await seed(repo);
  const reads: string[] = [];
  let online = true;
  const bridge = harness(repo, async id => {
    reads.push(id);
    if (id === ids[0] && reads.filter(read => read === id).length === 1) {
      online = false;
      throw Object.assign(new Error('Offline'), { code: 'unavailable' });
    }
    return receipts.get(id);
  }, () => online);
  await bridge.deliver(revisions[2]);
  assert.equal(bridge.diagnostics()?.temporary, 1);
  assert.equal(bridge.failureFor('tea')?.kind, 'transient');
  assert.equal(await repo.getExpenseDetails('tea'), undefined);
  online = true;
  await bridge.reconnect();
  assert.deepEqual(reads, [ids[1], ids[0], ids[0]]);
  assert.equal(bridge.diagnostics()?.temporary, 0);
  assert.equal((await repo.getExpenseDetails('tea'))?.expense.deletedAt, 50);
  await bridge.deliver(revisions[0]);
  assert.equal((await repo.getExpenseDetails('tea'))?.expense.deletedAt, 50);
});

test('historical delivery preserves a pending local edit and a later local tombstone', async () => {
  const { revisions, receipts } = await fixture();
  const repo = repository();
  await seed(repo);
  const bridge = harness(repo, async id => receipts.get(id));
  await bridge.deliver(revisions[0]);
  const saved = (await repo.getExpenseDetails('tea'))!;
  await repo.updateExpense('tea', { title: 'Local edit' }, saved.payers, saved.splits, { ...actor, createdAt: 42 });
  await bridge.deliver(revisions[1]);
  await bridge.reconnect();
  assert.equal((await repo.getExpenseDetails('tea'))?.expense.title, 'Local edit');
  await repo.deleteExpense('tea', { ...actor, createdAt: 55 });
  await bridge.deliver(revisions[0]);
  assert.equal((await repo.getExpenseDetails('tea'))?.expense.deletedAt, 55);
});

test('former member requires matching authenticated historical evidence and cannot make new local expenses', async () => {
  const { revisions } = await fixture();
  for (const valid of [true, false]) {
    const repo = repository();
    await seed(repo);
    await repo.createMember({
      id: 'owner', groupId, displayName: 'Owner', role: 'admin', status: 'active',
      accountUid: 'owner', createdAt: 1, updatedAt: 1,
    }, actor);
    const acknowledge = async (entityKind: 'group' | 'member', entityId?: string) => {
      const op = (await repo.listPendingOutbox({ limit: 20 })).items.find(
        op => op.entityKind === entityKind && (!entityId || op.entityId === entityId),
      )!;
      const request: OutboxLeaseRequest = { owner: 'test', leaseMs: 30_000, limit: 1, operationId: op.id };
      const { claimed: [claimed] } = await repo.claimOutboxOperations(request);
      await repo.acknowledgeOutboxOperation({
        operationId: op.id, acknowledgementId: 'ack-' + op.id, leaseOwner: request.owner, leaseToken: claimed.leaseToken!,
      });
      return op;
    };
    await acknowledge('group');
    const active = await acknowledge('member', member.id);
    await acknowledge('member', 'owner');
    await repo.removeMember(groupId, member.id, {
      localIdentityId: 'owner',
      deviceId: 'test',
      authenticatedUploaderUid: 'owner',
      createdAt: 60,
    });
    const bridge = harness(repo, async id => id === active.id ? {
      operationId: id, groupId, entityId: member.id, entityType: 'member', operationType: 'member.create',
      authenticatedUploaderUid: valid ? 'alice' : 'fabricated', payloadHash: active.payloadHash, appliedAt: 20,
    } : undefined);
    await bridge.deliver(revisions[0]);
    assert.equal(Boolean(await repo.getExpenseDetails('tea')), valid);
    assert.equal(bridge.diagnostics()?.recovery, valid ? 0 : 1);
    assert.equal(bridge.failureFor('tea')?.kind, valid ? undefined : 'legacy-ancestry');
    if (valid) {
      const details = (await repo.getExpenseDetails('tea'))!;
      await assert.rejects(repo.updateExpense('tea', { title: 'New local edit' }, details.payers, details.splits, actor));
    }
  }
});

test('malformed financial snapshots do not enter the retry queue', async () => {
  const { revisions } = await fixture();
  const repo = repository();
  await seed(repo);
  let reads = 0;
  const bridge = harness(repo, async () => { reads++; return undefined; });
  const malformed = { ...revisions[0], amountPaise: -1 };
  await bridge.deliver(malformed);
  await bridge.reconnect();
  await bridge.deliver(malformed);
  assert.equal(bridge.failureFor('tea')?.kind, 'invalid-data');
  assert.equal(bridge.diagnostics()?.recovery, 1);
  assert.equal(await repo.getExpenseDetails('tea'), undefined);
  assert.equal(reads, 0);
});

test('terminal listener failures restart with bounded backoff, never overlap, and stop on cleanup', () => {
  let active = 0;
  let attaches = 0;
  let fail: (error: unknown) => void = () => {};
  let task: (() => void) | undefined;
  const delays: number[] = [];
  const unavailable: boolean[] = [];
  const listener = restartableListener({
    listen: (_next, error) => {
      active++;
      attaches++;
      fail = error;
      assert.equal(active, 1);
      return () => { active--; };
    },
    next: () => {}, isServerSnapshot: () => true, online: () => true,
    setUnavailable: value => unavailable.push(value),
    schedule: ((callback: () => void, delay: number) => {
      task = callback;
      delays.push(delay);
      return 1;
    }) as unknown as typeof setTimeout,
    cancel: () => { task = undefined; },
  });
  const network = { code: 'unavailable' };
  for (let attempt = 0; attempt < 5; attempt++) {
    fail(network);
    assert.equal(active, 0);
    const restart = task!;
    task = undefined;
    restart();
  }
  fail(network);
  assert.equal(task, undefined);
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000]);
  assert.equal(attaches, 6);
  listener.reconnect();
  listener.reconnect();
  assert.equal(attaches, 7);
  fail({ code: 'permission-denied' });
  listener.reconnect();
  assert.equal(attaches, 7);
  listener.stop();
  fail(network);
  assert.equal(task, undefined);
  assert.equal(active, 0);
  assert.ok(unavailable.every(Boolean));
});
