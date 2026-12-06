import type { Expense, ExpensePayer, ExpenseSplit, OutboxOperation } from '../../groupExpenseRepository/domain';
import { hashExpenseSnapshot, hashExpenseRevisionProof, hashRemoteCausalEnvelope } from '../../groupExpenseRepository/indexedDbRepository';
import { ExpenseIngestionError, type ExpenseDetails, type ExpenseRevisionProof, type RemoteRecord } from '../../groupExpenseRepository/repository';

type ExpenseRecord = Extract<RemoteRecord, { kind: 'expense' }>;
type Fields = Record<string, unknown>;
const businessFields = ['id', 'groupId', 'title', 'amountPaise', 'currency', 'splitMode', 'date', 'createdAt', 'updatedAt', 'revision'] as const;
const optionalFields = ['categoryId', 'description', 'time', 'deletedAt'] as const;
const splitFields = ['percentage', 'shares', 'adjustmentPaise'] as const;
const rowFields = ['id', 'groupId', 'expenseId', 'memberId', 'displayName', 'amountPaise'] as const;

function requireWire(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new ExpenseIngestionError('invalid-data', 'Invalid expense synchronization record: ' + reason);
}

const object = (value: unknown): value is Fields => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const nonnegative = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const ids = (value: unknown): value is string[] => Array.isArray(value) && value.every(id) && new Set(value).size === value.length;

function pick(from: Fields, keys: readonly string[]): Fields {
  return Object.fromEntries(keys.filter(key => from[key] !== undefined).map(key => [key, from[key]]));
}

function undefinedFields(from: object, keys: readonly string[]): string[] {
  return keys.filter(key => Object.hasOwn(from, key) && (from as Fields)[key] === undefined);
}

function restoreUndefined(fields: Fields, encoded: unknown, allowed: readonly string[]) {
  requireWire(Array.isArray(encoded) && encoded.every(key => allowed.includes(key) && !Object.hasOwn(fields, key)),
    'invalid undefined-field metadata');
  for (const key of encoded) fields[key] = undefined;
}

function decodeRows(value: unknown, groupId: string, expenseId: string, split: boolean): Fields[] {
  requireWire(Array.isArray(value) && value.length > 0, 'missing payer or split rows');
  return value.map(row => {
    requireWire(object(row) && id(row.id) && id(row.memberId) && typeof row.displayName === 'string' &&
      row.groupId === groupId && row.expenseId === expenseId && nonnegative(row.amountPaise), 'invalid expense child');
    const fields = pick(row, split ? [...rowFields, ...splitFields] : rowFields);
    if (split && row.undefinedFields !== undefined) restoreUndefined(fields, row.undefinedFields, splitFields);
    for (const key of splitFields) {
      if (fields[key] === undefined) continue;
      if (key === 'adjustmentPaise') {
        requireWire(Number.isSafeInteger(fields[key]), 'invalid adjustment amount');
      } else {
        requireWire(typeof fields[key] === 'number' && Number.isFinite(fields[key]), 'invalid split weight');
      }
    }
    return fields;
  });
}

/** Decode the persisted business snapshot. Transport and legacy display fields are outside the digest. */
export async function decodeExpenseDocument(groupId: string, expenseId: string, data: Fields): Promise<ExpenseRecord> {
  const sync = data.expenseSync;
  requireWire(sync === undefined || (object(sync) && sync.version === 1), 'unsupported wire version');
  const envelope: Fields = object(sync) ? sync : data;
  if (sync === undefined && (data.snapshotHashVersion === undefined || envelope.causalEnvelopeVersion === undefined)) {
    throw new ExpenseIngestionError('legacy-ancestry', 'Legacy expense lacks a versioned snapshot or causal envelope.');
  }
  requireWire(data.id === expenseId && data.groupId === groupId && data.snapshotHashVersion === 2 &&
    digest(data.payloadHash) && id(data.lastOperationId), 'missing expense identity or version-2 digest');
  requireWire(nonnegative(data.createdAt) && nonnegative(data.updatedAt) && nonnegative(data.revision) &&
    data.revision > 0 && nonnegative(data.amountPaise) && data.amountPaise > 0 &&
    typeof data.title === 'string' && id(data.currency) && id(data.date) &&
    ['equal', 'exact', 'percentage', 'shares', 'adjustment'].includes(String(data.splitMode)), 'invalid business fields');
  requireWire(data.deletedAt === undefined || nonnegative(data.deletedAt), 'invalid tombstone timestamp');
  requireWire(data.isDeleted === undefined || data.isDeleted === (data.deletedAt !== undefined), 'inconsistent tombstone');
  requireWire(envelope.causalEnvelopeVersion === 1 && digest(envelope.causalEnvelopeHash) &&
    ids(envelope.parentOperationIds) && ids(data.causalHeadOperationIds) &&
    data.causalHeadOperationIds.length === 1 && data.causalHeadOperationIds[0] === data.lastOperationId &&
    (data.revision === 1 ? envelope.parentOperationIds.length === 0 : envelope.parentOperationIds.length > 0) &&
    !envelope.parentOperationIds.includes(data.lastOperationId), 'missing or inconsistent causal envelope');
  requireWire(data.causalAncestorOperationIds === undefined || ids(data.causalAncestorOperationIds),
    'invalid ancestor IDs');

  const optional = sync === undefined ? optionalFields : envelope.optionalFields;
  requireWire(Array.isArray(optional) && optional.every(key => optionalFields.includes(key)), 'invalid optional field list');
  const business = pick(data, [...businessFields, ...optional]);
  if (sync !== undefined) restoreUndefined(business, envelope.undefinedFields, optional);
  requireWire(!Object.hasOwn(data, 'deletedAt') || business.deletedAt === data.deletedAt, 'tombstone missing from business snapshot');
  for (const key of ['categoryId', 'description', 'time']) {
    requireWire(business[key] === undefined || typeof business[key] === 'string', 'invalid expense description field');
  }
  const expense = {
    ...business, payloadHash: data.payloadHash, snapshotHashVersion: 2, localRevision: data.revision,
    causalHeadOperationIds: data.causalHeadOperationIds,
    causalAncestorOperationIds: data.causalAncestorOperationIds,
    syncStatus: 'synced',
    provenance: { kind: 'remote', localIdentityId: 'cloud', deviceId: 'server' },
  } as Expense;
  const record: ExpenseRecord = {
    kind: 'expense',
    value: {
      expense,
      payers: decodeRows(data.payers, groupId, expenseId, false) as unknown as ExpensePayer[],
      splits: decodeRows(data.splits, groupId, expenseId, true) as unknown as ExpenseSplit[],
    },
    operationId: data.lastOperationId,
    parentOperationIds: envelope.parentOperationIds,
    causalEnvelopeVersion: 1,
    causalEnvelopeHash: envelope.causalEnvelopeHash,
    requireVerifiedCausality: true,
  };
  requireWire(await hashExpenseSnapshot(record.value) === expense.payloadHash, 'business digest mismatch');
  requireWire(await hashRemoteCausalEnvelope(record) === record.causalEnvelopeHash, 'causal digest mismatch');
  return record;
}

/** Read only missing immutable ancestors. IndexedDB checks the complete graph again on commit. */
export async function loadExpenseAncestorProofs(
  record: ExpenseRecord | Extract<RemoteRecord, { kind: 'settlement' | 'member' }>,
  knownOperationIds: ReadonlySet<string>,
  readReceipt: (operationId: string) => Promise<Fields | undefined>,
  verifiedProgress = new Map<string, ExpenseRevisionProof>(),
): Promise<ExpenseRevisionProof[]> {
  const { id: entityId, groupId } = record.kind === 'expense' ? record.value.expense : record.value;
  const proofField = record.kind === 'expense'
    ? 'expenseRevision'
    : record.kind === 'settlement'
      ? 'settlementRevision'
      : 'memberRevision';
  const pending = [...(record.parentOperationIds ?? [])];
  const proofs = new Map<string, ExpenseRevisionProof>();
  while (pending.length) {
    const operationId = pending.pop()!;
    requireWire(operationId !== record.operationId, 'expense history contains a cycle to its head');
    if (knownOperationIds.has(operationId) || proofs.has(operationId)) continue;
    const cached = verifiedProgress.get(operationId);
    if (cached && cached.groupId === groupId && cached.entityId === entityId) {
      proofs.set(operationId, cached);
      pending.push(...cached.parentOperationIds);
      continue;
    }
    const receipt = await readReceipt(operationId);
    if (!receipt) {
      throw new ExpenseIngestionError('missing-ancestor', 'missing or invalid expense ancestor receipt ' + operationId, operationId);
    }
    const revision = receipt[proofField];
    if (revision === undefined && receipt.operationId === operationId && receipt.groupId === groupId &&
        receipt.entityId === entityId && receipt.entityType === record.kind) {
      throw new ExpenseIngestionError('legacy-ancestry', 'Legacy receipt lacks revision proof: ' + operationId, operationId);
    }
    requireWire(receipt?.operationId === operationId && receipt.groupId === groupId &&
      receipt.entityId === entityId && receipt.entityType === record.kind &&
      object(revision) && revision.operationId === operationId && revision.groupId === groupId &&
      revision.entityId === entityId && digest(revision.payloadHash) && receipt.payloadHash === revision.payloadHash &&
      digest(revision.envelopeHash) && nonnegative(revision.resultRevision) && revision.resultRevision > 0 &&
      ids(revision.parentOperationIds) && ids(revision.causalAncestorOperationIds),
      'missing or invalid expense ancestor receipt ' + operationId);
    const proof = revision as unknown as ExpenseRevisionProof;
    requireWire(await hashExpenseRevisionProof(proof, record.kind) === proof.envelopeHash, 'expense ancestor digest mismatch');
    verifiedProgress.set(operationId, proof);
    proofs.set(operationId, proof);
    pending.push(...proof.parentOperationIds);
  }
  return [...proofs.values()];
}

/** Build the Firestore document from the immutable operation, never from today's IndexedDB head. */
export async function encodeExpenseDocument(op: OutboxOperation) {
  requireWire(op.entityKind === 'expense' && object(op.payload), 'not an expense operation');
  // Conflict resolution and ordinary mutations currently store the same snapshot under different keys.
  const expense = op.payload.entity ?? op.payload.expense;
  requireWire(object(expense) && expense.payloadHash === op.payloadHash && expense.revision === op.resultRevision &&
    Array.isArray(op.payload.payers) && Array.isArray(op.payload.splits), 'outbox snapshot is incomplete');
  const snapshot = { expense, payers: op.payload.payers, splits: op.payload.splits } as unknown as ExpenseDetails;
  requireWire(await hashExpenseSnapshot(snapshot) === op.payloadHash, 'outbox snapshot digest mismatch');
  const record: ExpenseRecord = {
    kind: 'expense', value: snapshot, operationId: op.id, parentOperationIds: op.parentOperationIds, causalEnvelopeVersion: 1,
  };
  const document = {
    ...pick(expense, [...businessFields, ...optionalFields, 'payloadHash', 'snapshotHashVersion', 'causalHeadOperationIds', 'causalAncestorOperationIds']),
    isDeleted: expense.deletedAt !== undefined,
    // Canonical capture records the stable slot ids touched by this financial head.
    // Rules use this immutable index to protect departed allocations without iterating row maps.
    protectedMemberIds: [...new Set([
      ...snapshot.payers.map(row => row.memberId),
      ...snapshot.splits.map(row => row.memberId),
    ])].sort(),
    payers: snapshot.payers.map(row => pick(row as unknown as Fields, rowFields)),
    splits: snapshot.splits.map(row => ({
      ...pick(row as unknown as Fields, [...rowFields, ...splitFields]),
      undefinedFields: undefinedFields(row, splitFields),
    })),
    lastOperationId: op.id,
    expenseSync: {
      version: 1,
      causalEnvelopeVersion: 1,
      causalEnvelopeHash: await hashRemoteCausalEnvelope(record),
      parentOperationIds: op.parentOperationIds,
      optionalFields: optionalFields.filter(key => Object.hasOwn(expense, key)),
      undefinedFields: undefinedFields(expense, optionalFields),
    },
  };
  await decodeExpenseDocument(op.groupId, op.entityId, document);
  return document;
}
