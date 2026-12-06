import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findMissingMemberUids, inspectFinancialReceiptRange } from './groupRevisionReconciliation';

test('membership recovery selects only cloud UIDs missing an active local binding', () => {
  assert.deepEqual(findMissingMemberUids(['u_owner', 'u_joined', 'u_joined'], [
    { accountUid: 'u_owner', status: 'active' },
    { accountUid: null, status: 'pending' },
  ]), ['u_joined']);
  assert.deepEqual(findMissingMemberUids(['u_owner'], [
    { accountUid: 'u_owner', status: 'active' },
  ]), []);
  assert.deepEqual(findMissingMemberUids(['u_rejoined'], [
    { accountUid: 'u_rejoined', status: 'left' },
  ]), ['u_rejoined']);
});

test('a complete receipt range deduplicates repeated entity heads and retains receipt proofs', () => {
  const result = inspectFinancialReceiptRange(4, 6, [
    { id: 'op-five', data: { financialRevision: 5, entityType: 'expense', entityId: 'meal' } },
    { id: 'op-six', data: { financialRevision: 6, entityType: 'expense', entityId: 'meal' } },
  ]);
  assert.equal(result.complete, true);
  assert.deepEqual([...result.affected.get('expense')!], ['meal']);
  assert.equal(result.receiptCache.size, 2);
});

test('an unstamped legacy receipt or a missing revision forces full recovery', () => {
  const legacy = inspectFinancialReceiptRange(0, 1, [{ id: 'legacy', data: { entityType: 'expense', entityId: 'meal' } }]);
  assert.equal(legacy.complete, false);
  const gap = inspectFinancialReceiptRange(2, 4, [{ id: 'op-four', data: { financialRevision: 4, entityType: 'settlement', entityId: 'payment' } }]);
  assert.equal(gap.complete, false);
});

test('a zero-length receipt range has no affected entities', () => {
  const emptyRange = inspectFinancialReceiptRange(9, 9, []);
  assert.equal(emptyRange.complete, true);
  assert.equal(emptyRange.affected.size, 0);
});
