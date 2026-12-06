import { deleteField, doc, serverTimestamp, type Firestore } from 'firebase/firestore';
import type { OutboxOperation } from '../../groupExpenseRepository/domain';
import { FinancialHeadConflict, type ExpenseRevisionProof } from '../../groupExpenseRepository/repository';
import { decodeExpenseDocument, encodeExpenseDocument } from './expenseWire';
import { runFinancialTransaction } from './financialRevision';

type Fields = Record<string, unknown>;
interface ExpenseTransaction {
  readReceipt(): Promise<Fields | undefined>;
  readHead(): Promise<Fields | undefined>;
  writeReceipt(receipt: Fields): void;
  writeHead(head: Fields, previous: Fields | undefined): void;
  beforeWrite?(): Promise<void>;
}

export async function publishExpenseOperation(db: Firestore, op: OutboxOperation): Promise<void> {
  const receipt = doc(db, 'groups', op.groupId, 'operationReceipts', op.id);
  const head = doc(db, 'groups', op.groupId, 'expenses', op.entityId);
  let assignedFinancialRevision: number | undefined;
  await runFinancialTransaction(db, op.groupId, op.id, (tx, prepareRevision) => publishExpenseInTransaction(op, {
    readReceipt: async () => (await tx.get(receipt)).data(),
    readHead: async () => (await tx.get(head)).data(),
    beforeWrite: async () => { const commit = await prepareRevision(); assignedFinancialRevision = commit.financialRevision; commit(); },
    writeReceipt: data => tx.set(receipt, { ...data, ...(assignedFinancialRevision === undefined ? {} : { financialRevision: assignedFinancialRevision }), appliedAt: serverTimestamp() }),
    writeHead: (data, previous) => {
      const next = { ...data, synchronizedAt: serverTimestamp() };
      if (previous) {
        // Preserve older display-only metadata while clearing removed canonical fields.
        for (const key of ['categoryId', 'description', 'deletedAt', 'causalAncestorOperationIds']) {
          if (Object.hasOwn(previous, key) && !Object.hasOwn(data, key)) (next as Fields)[key] = deleteField();
        }
        tx.set(head, next, { merge: true });
      } else {
        tx.set(head, next);
      }
    },
  }));
}

export async function publishExpenseInTransaction(op: OutboxOperation, tx: ExpenseTransaction): Promise<void> {
  const prior = await tx.readReceipt();
  if (prior) {
    if (prior.operationId !== op.id || prior.groupId !== op.groupId || prior.entityId !== op.entityId ||
        prior.entityType !== 'expense' || prior.payloadHash !== op.payloadHash || prior.operationType !== op.operationKind) {
      throw new Error('Expense operation ID already has a different receipt.');
    }
    if (prior.expenseRevision !== undefined) {
      const envelope = (await encodeExpenseDocument(op)).expenseSync;
      const revision = prior.expenseRevision as ExpenseRevisionProof | null;
      if (revision?.envelopeHash !== envelope.causalEnvelopeHash) {
        throw new Error('Expense operation ID already has a different causal receipt.');
      }
    }
    return;
  }

  const next = await encodeExpenseDocument(op);
  if (!Number.isSafeInteger(op.baseRevision) || op.baseRevision < 0 || op.resultRevision !== op.baseRevision + 1 ||
      (op.operationKind === 'expense.create') !== (op.baseRevision === 0) ||
      (op.operationKind === 'expense.delete' && !next.isDeleted) || (op.baseRevision === 0 && next.isDeleted)) {
    throw new Error('Expense operation revision or tombstone does not match its mutation.');
  }

  const receiptRevision: ExpenseRevisionProof = {
    operationId: op.id, groupId: op.groupId, entityId: op.entityId, resultRevision: op.resultRevision,
    payloadHash: op.payloadHash, envelopeHash: next.expenseSync.causalEnvelopeHash,
    parentOperationIds: op.parentOperationIds,
    causalAncestorOperationIds: (next as Fields).causalAncestorOperationIds as string[] ?? [],
  };

  const current = await tx.readHead();
  if (current) {
    const previous = await decodeExpenseDocument(op.groupId, op.entityId, current);
    if (previous.operationId === op.id) {
      // A matching head without its receipt cannot prove which account authored it.
      throw new Error('Expense head is missing its immutable receipt and requires recovery.');
    } else if (previous.value.expense.revision !== op.baseRevision ||
        !op.parentOperationIds.includes(previous.operationId!) || previous.value.expense.deletedAt !== undefined) {
      throw new FinancialHeadConflict(previous.value.expense.deletedAt !== undefined ? 'terminal-tombstone' : 'stale-base', current);
    }
  } else if (op.baseRevision !== 0 || op.parentOperationIds.length !== 0) {
    throw new Error('Expense base revision is missing from Firestore.');
  }

  await tx.beforeWrite?.();
  tx.writeReceipt({
    operationId: op.id, groupId: op.groupId, entityId: op.entityId, entityType: 'expense',
    payloadHash: op.payloadHash, operationType: op.operationKind,
    authenticatedUploaderUid: op.authenticatedUploaderUid || 'user_me',
    expenseRevision: receiptRevision,
  });
  tx.writeHead(next, current);
}
