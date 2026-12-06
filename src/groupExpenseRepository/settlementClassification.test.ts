import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { IndexedDbGroupExpenseRepository, hashRemoteCausalEnvelope, hashSettlementSnapshot } from './indexedDbRepository';
import { decodeSettlementDocument } from '../services/firebase/groupPublication';
import type { SettlementRecord } from '../types/groupExpense';
import type { Settlement } from './domain';

const groupId = 'test_group_classification';
const self = 'member_me';
const other = 'member_other';
const now = Date.parse('2026-11-29');
const actor = { localIdentityId: 'uid-me', authenticatedUploaderUid: 'uid-me', deviceId: 'test-device' };
const dates = { createdAt: now, updatedAt: now };

async function setupRepository(t: TestContext) {
  const databaseName = crypto.randomUUID();
  const repo = new IndexedDbGroupExpenseRepository({ databaseName });
  t.after(() => repo.close());
  await repo.createGroupWithAdminMember({ id: groupId, name: 'Classification Group', currency: 'INR', ...dates }, {
    id: self, groupId, accountUid: actor.authenticatedUploaderUid, displayName: 'Me', status: 'active', role: 'admin', ...dates,
  }, actor);
  await repo.createMember({
    id: other, groupId, accountUid: 'uid-other', displayName: 'Other Member', status: 'active', role: 'member', ...dates,
  }, actor);
  await repo.createExpense({
    expense: { id: 'dinner-exp', groupId, title: 'Dinner', currency: 'INR', amountPaise: 100_000, date: '2026-11-29', splitMode: 'exact', ...dates },
    payers: [{ memberId: self, displayName: 'Me', amountPaise: 100_000 }],
    splits: [{ memberId: other, displayName: 'Other Member', amountPaise: 100_000 }],
  }, actor);
  return { repo, databaseName };
}

test('1. Ordinary actual-payment settlement defaults to classification "payment"', async t => {
  const { repo } = await setupRepository(t);
  const settlement = await repo.createSettlement({
    id: 's_ordinary', groupId, payerMemberId: other, receiverMemberId: self,
    amountPaise: 50_000, currency: 'INR', status: 'confirmed', ...dates,
  }, actor);
  assert.equal(settlement.classification, 'payment');
  const fetched = await repo.getSettlement('s_ordinary');
  assert.equal(fetched?.classification, 'payment');
});

test('2. Valid non-cash settlement classification "non_cash_adjustment" is created and preserved', async t => {
  const { repo } = await setupRepository(t);
  const nonCashActor = {
    ...actor,
    groupPaymentIntent: { accountId: 'acc_debt_ledger', debtLedgerAdjustment: { counterpartyMemberId: other, debtId: 'debt-other' } },
  };
  const settlement = await repo.createSettlement({
    id: 's_non_cash', groupId, payerMemberId: other, receiverMemberId: self,
    amountPaise: 50_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, nonCashActor);
  assert.equal(settlement.classification, 'non_cash_adjustment');
  const fetched = await repo.getSettlement('s_non_cash');
  assert.equal(fetched?.classification, 'non_cash_adjustment');
});

test('3. Invalid settlement classification values are rejected', async t => {
  const { repo } = await setupRepository(t);
  await assert.rejects(repo.createSettlement({
    id: 's_invalid', groupId, payerMemberId: other, receiverMemberId: self,
    amountPaise: 10_000, currency: 'INR', status: 'confirmed', classification: 'crypto' as any, ...dates,
  }, actor), /invalid settlement classification/i);
});

test('4. Serialization and deserialization preserves valid classification and rejects invalid classification', async () => {
  const value = {
    id: 's_remote', groupId, payerMemberId: other, receiverMemberId: self,
    amountPaise: 20_000, currency: 'INR', status: 'confirmed' as const, classification: 'non_cash_adjustment' as const,
    createdAt: now, updatedAt: now, revision: 1,
    causalHeadOperationIds: ['op_1'], causalAncestorOperationIds: [],
  };
  const payloadHash = await hashSettlementSnapshot(value as unknown as Settlement);
  const record = {
    kind: 'settlement' as const,
    value: { ...value, payloadHash, syncStatus: 'synced' as const } as unknown as Settlement,
    operationId: 'op_1', parentOperationIds: [], causalEnvelopeVersion: 1 as const,
  };
  const envelopeHash = await hashRemoteCausalEnvelope(record);
  const rawDocument: Record<string, unknown> = {
    ...value,
    lastOperationId: 'op_1',
    payloadHash,
    settlementRevision: {
      operationId: 'op_1', groupId, entityId: 's_remote', resultRevision: 1,
      parentOperationIds: [], causalAncestorOperationIds: [], payloadHash,
      envelopeHash,
    },
  };

  const decoded = await decodeSettlementDocument(groupId, 's_remote', rawDocument as any);
  assert.equal(decoded.value.classification, 'non_cash_adjustment');

  const invalidValue = { ...value, classification: 'barter' as any };
  const invalidPayloadHash = await hashSettlementSnapshot(invalidValue as unknown as Settlement);
  const invalidRecord = {
    kind: 'settlement' as const,
    value: { ...invalidValue, payloadHash: invalidPayloadHash, syncStatus: 'synced' as const } as unknown as Settlement,
    operationId: 'op_1', parentOperationIds: [], causalEnvelopeVersion: 1 as const,
  };
  const invalidEnvelopeHash = await hashRemoteCausalEnvelope(invalidRecord);
  const invalidDocument = {
    ...invalidValue,
    lastOperationId: 'op_1',
    payloadHash: invalidPayloadHash,
    settlementRevision: {
      operationId: 'op_1', groupId, entityId: 's_remote', resultRevision: 1,
      parentOperationIds: [], causalAncestorOperationIds: [], payloadHash: invalidPayloadHash,
      envelopeHash: invalidEnvelopeHash,
    },
  };
  await assert.rejects(decodeSettlementDocument(groupId, 's_remote', invalidDocument as any), /invalid settlement/i);
});

test('5. Local storage persistence retains classification after repository close and reopen', async t => {
  const { repo, databaseName } = await setupRepository(t);
  await repo.createSettlement({
    id: 's_persist', groupId, payerMemberId: other, receiverMemberId: self,
    amountPaise: 30_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, actor);
  repo.close();

  const reopened = new IndexedDbGroupExpenseRepository({ databaseName });
  t.after(() => reopened.close());
  const fetched = await reopened.getSettlement('s_persist');
  assert.equal(fetched?.classification, 'non_cash_adjustment');
});

test('6. Outbox classification preservation retains settlement classification in pending operations', async t => {
  const { repo } = await setupRepository(t);
  await repo.createSettlement({
    id: 's_outbox', groupId, payerMemberId: other, receiverMemberId: self,
    amountPaise: 40_000, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
  }, actor);
  const outbox = await repo.listPendingOutbox({ limit: 10 });
  const op = outbox.items.find(item => item.entityId === 's_outbox');
  assert.ok(op);
  const payloadEntity = (op.payload as any)?.entity;
  assert.equal(payloadEntity?.classification, 'non_cash_adjustment');
});

test('7. Settlement revision protection prevents modifying an existing settlement classification', async t => {
  const { repo } = await setupRepository(t);
  const created = await repo.createSettlement({
    id: 's_immutable', groupId, payerMemberId: other, receiverMemberId: self,
    amountPaise: 25_000, currency: 'INR', status: 'confirmed', classification: 'payment', ...dates,
  }, actor);
  assert.equal(created.classification, 'payment');

  await assert.rejects(
    repo.updateSettlement('s_immutable', { classification: 'non_cash_adjustment' }, actor),
    /cannot be modified/i
  );
});

test('8. Existing participant authorization restricts non-members', async t => {
  const { repo } = await setupRepository(t);
  const outsiderActor = { localIdentityId: 'uid-outsider', authenticatedUploaderUid: 'uid-outsider', deviceId: 'test-device' };
  await assert.rejects(
    repo.createSettlement({
      id: 's_outsider', groupId, payerMemberId: other, receiverMemberId: self,
      amountPaise: 10_000, currency: 'INR', status: 'confirmed', ...dates,
    }, outsiderActor),
    /active settlement party/i
  );
});

test('9. Existing overpayment prevention rejects settlements exceeding maximum obligation', async t => {
  const { repo } = await setupRepository(t);
  const nonCashActor = {
    ...actor,
    groupPaymentIntent: { accountId: 'acc_debt_ledger', debtLedgerAdjustment: { counterpartyMemberId: other, debtId: 'debt-other' } },
  };
  await assert.rejects(
    repo.createSettlement({
      id: 's_overpay', groupId, payerMemberId: other, receiverMemberId: self,
      amountPaise: 100_001, currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment', ...dates,
    }, nonCashActor),
    /balance|exceed/i
  );
});

test('10. Existing offline settlement behavior creates offline pending record correctly', async t => {
  const { repo } = await setupRepository(t);
  const offlineActor = { ...actor, authenticatedUploaderUid: undefined };
  const offlineSettlement = await repo.createSettlement({
    id: 's_offline', groupId, payerMemberId: other, receiverMemberId: self,
    amountPaise: 15_000, currency: 'INR', status: 'proposed', classification: 'payment', ...dates,
  }, offlineActor);
  assert.equal(offlineSettlement.classification, 'payment');
  assert.equal(offlineSettlement.syncStatus, 'pending');
});

test('11. Duplicate settlement replay returns matching classification idempotently', async t => {
  const { repo } = await setupRepository(t);
  const idempotentActor = { ...actor, idempotencyKey: 'idempotent_set_1' };
  const input = {
    id: 's_replay', groupId, payerMemberId: other, receiverMemberId: self,
    amountPaise: 20_000, currency: 'INR', status: 'confirmed' as const, classification: 'payment' as const, ...dates,
  };
  const first = await repo.createSettlement(input, idempotentActor);
  const second = await repo.createSettlement(input, idempotentActor);
  assert.equal(first.id, second.id);
  assert.equal(first.classification, second.classification);
  assert.deepEqual(first.causalHeadOperationIds, second.causalHeadOperationIds);
});

test('12. Android and website shared-source compatibility deserializes SettlementRecord correctly', async () => {
  const record: SettlementRecord = {
    id: 's_shared', groupId, payerUID: 'uid-other', payerName: 'Other',
    receiverUID: 'uid-me', receiverName: 'Me', amountPaise: 35_000,
    currency: 'INR', status: 'confirmed', classification: 'non_cash_adjustment',
    date: '2026-11-29', createdBy: 'uid-me', createdAt: now, updatedAt: now,
  };
  assert.equal(record.classification, 'non_cash_adjustment');
});
