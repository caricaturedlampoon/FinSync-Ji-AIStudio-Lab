import {
  ExpenseIngestionError, type ExpenseIngestionFailureKind, type ExpenseRevisionProof, type HistoricalMemberReceipt,
} from '../../groupExpenseRepository/repository';
import type { IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';
import { decodeExpenseDocument, loadExpenseAncestorProofs } from './expenseWire';
import { decodeSettlementDocument } from './groupPublication';

type Fields = Record<string, unknown>;
type FinancialRecord = Awaited<ReturnType<typeof decodeExpenseDocument> | ReturnType<typeof decodeSettlementDocument>>;
type Timer = ReturnType<typeof setTimeout>;
type IngestionRepository = Pick<IndexedDbGroupExpenseRepository, 'applyRemoteRecord' | 'getExpenseRevisionHistory'> &
  Partial<Pick<IndexedDbGroupExpenseRepository, 'getFinancialKnownOperationIds'>>;

export interface ExpenseIngestionDiagnostics {
  temporary: number;
  recovery: number;
  listenerUnavailable: boolean;
}

const transientCodes = new Set(['aborted', 'cancelled', 'deadline-exceeded', 'internal', 'resource-exhausted', 'unavailable', 'transaction_aborted']);
export function isTransientSyncError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return typeof code === 'string' && transientCodes.has(code.replace(/^firestore\//, ''));
}

export const retryDelay = (attempt: number) => Math.min(1000 * 2 ** attempt, 16000);
export const maxRetries = 5;

export function restartableListener<T>(options: {
  listen: (next: (snapshot: T) => void, fail: (error: unknown) => void) => () => void;
  next: (snapshot: T) => void;
  isServerSnapshot: (snapshot: T) => boolean;
  setUnavailable: (unavailable: boolean) => void;
  online: () => boolean;
  schedule?: typeof setTimeout;
  cancel?: typeof clearTimeout;
}) {
  const schedule = options.schedule ?? setTimeout;
  const cancel = options.cancel ?? clearTimeout;
  let generation = 0;
  let stopListening: (() => void) | undefined;
  let timer: Timer | undefined;
  let attempts = 0;
  let stopped = false;
  let canRestart = true;

  function start() {
    if (stopped || stopListening || timer !== undefined || !canRestart) return;
    const current = ++generation;
    const fail = (error: unknown) => {
      if (stopped || current !== generation) return;
      generation++;
      stopListening?.();
      stopListening = undefined;
      canRestart = isTransientSyncError(error);
      options.setUnavailable(true);
      if (canRestart && options.online() && attempts < maxRetries) {
        timer = schedule(() => {
          timer = undefined;
          if (options.online()) start();
        }, retryDelay(attempts++));
      }
    };
    try {
      const unsubscribe = options.listen(snapshot => {
        if (stopped || current !== generation) return;
        if (options.isServerSnapshot(snapshot)) {
          attempts = 0;
          options.setUnavailable(false);
        }
        options.next(snapshot);
      }, fail);
      if (generation === current && !stopped) stopListening = unsubscribe;
      else unsubscribe();
    } catch (error) { fail(error); }
  }

  start();
  return {
    reconnect() {
      if (stopListening || !canRestart || stopped) return;
      if (timer !== undefined) cancel(timer);
      timer = undefined;
      attempts = 0;
      start();
    },
    stop() {
      stopped = true;
      generation++;
      if (timer !== undefined) cancel(timer);
      stopListening?.();
      stopListening = undefined;
    },
  };
}

interface Entry {
  fingerprint: string;
  record?: FinancialRecord;
  proofs?: Map<string, ExpenseRevisionProof>;
  memberReceipts?: HistoricalMemberReceipt[];
  failure?: ExpenseIngestionError;
  retryAt?: number;
  attempts: number;
  removed?: boolean;
}

function historicalReceipt(data: Fields, operationId: string): HistoricalMemberReceipt | undefined {
  const appliedAt = data.appliedAt as { toMillis?: () => number } | number | undefined;
  const millis = typeof appliedAt === 'number' ? appliedAt : appliedAt?.toMillis?.();
  if (data.operationId !== operationId || data.entityType !== 'member' ||
      (data.operationType !== 'member.create' && data.operationType !== 'member.update') ||
      typeof data.groupId !== 'string' || typeof data.entityId !== 'string' ||
      typeof data.authenticatedUploaderUid !== 'string' || typeof data.payloadHash !== 'string' ||
      typeof millis !== 'number' || !Number.isSafeInteger(millis)) return;
  return {
    operationId, entityType: 'member', operationType: data.operationType, groupId: data.groupId,
    entityId: data.entityId, authenticatedUploaderUid: data.authenticatedUploaderUid, payloadHash: data.payloadHash,
    appliedAt: millis,
  };
}

export function createExpenseIngestion(options: {
  groupId: string;
  kind?: 'expense' | 'settlement';
  acceptVerifiedSharedHead?: true;
  repo: IngestionRepository;
  readReceipt: (id: string) => Promise<Fields | undefined>;
  online: () => boolean;
  report: (diagnostics: ExpenseIngestionDiagnostics) => void;
  schedule?: typeof setTimeout;
  cancel?: typeof clearTimeout;
  now?: () => number;
}) {
  const schedule = options.schedule ?? setTimeout;
  const cancel = options.cancel ?? clearTimeout;
  const now = options.now ?? Date.now;
  const entries = new Map<string, Entry>();
  const inFlight = new Map<string, Promise<Fields | undefined>>();
  const membershipReceipts = new Map<string, HistoricalMemberReceipt>();
  let tail = Promise.resolve();
  let timer: Timer | undefined;
  let closed = false;
  let listenerUnavailable = false;

  function readReceipt(id: string) {
    if (closed) return Promise.reject(new Error('Expense ingestion was stopped.'));
    const existing = inFlight.get(id);
    if (existing) return existing;
    const request = options.readReceipt(id).finally(() => inFlight.delete(id));
    inFlight.set(id, request);
    return request;
  }

  function report() {
    let temporary = 0;
    let recovery = 0;
    for (const { failure } of entries.values()) {
      if (failure?.kind === 'missing-dependency' || failure?.kind === 'transient') temporary++;
      else if (failure) recovery++;
    }
    options.report({ temporary, recovery, listenerUnavailable });
  }

  function enqueue(task: () => Promise<void>) {
    tail = tail.then(async () => { if (!closed) await task(); }).catch(error => {
      console.warn('[SyncBridge] Unexpected ingestion error:', error);
    });
    return tail;
  }

  function armRetry() {
    if (timer !== undefined) cancel(timer);
    timer = undefined;
    if (closed || !options.online()) return;
    const times = [...entries.values()].flatMap(entry => entry.retryAt === undefined ? [] : [entry.retryAt]);
    if (!times.length) return;
    timer = schedule(() => {
      timer = undefined;
      void enqueue(async () => {
        if (options.online()) {
          for (const entry of entries.values()) {
            if (entry.retryAt !== undefined && entry.retryAt <= now()) await apply(entry);
          }
        }
        armRetry();
      });
    }, Math.max(0, Math.min(...times) - now()));
  }

  async function apply(entry: Entry) {
    if (closed || entry.removed || !entry.record) return;
    const record = entry.record;
    entry.retryAt = undefined;
    try {
      if (!record.ancestorProofs && record.parentOperationIds?.length) {
        const id = record.kind === 'expense' ? record.value.expense.id : record.value.id;
        const known = options.repo.getFinancialKnownOperationIds
          ? await options.repo.getFinancialKnownOperationIds(options.groupId, id, record.kind)
          : new Set((await options.repo.getExpenseRevisionHistory(options.groupId, id, record.kind)).map(item => item.operationId));
        record.ancestorProofs = await loadExpenseAncestorProofs(
          record, known, readReceipt,
          entry.proofs ??= new Map(),
        );
        entry.proofs = undefined;
      }
      const checkedMemberOperations = new Set(entry.memberReceipts?.map(receipt => receipt.operationId));
      while (!closed) {
        try {
          await options.repo.applyRemoteRecord(record.kind === 'expense'
            ? { ...record, historicalMemberReceipts: entry.memberReceipts, acceptVerifiedSharedHead: options.acceptVerifiedSharedHead }
            : { ...record, acceptVerifiedSharedHead: options.acceptVerifiedSharedHead });
          entry.failure = undefined;
          entry.record = undefined;
          entry.memberReceipts = undefined;
          break;
        } catch (error) {
          if (!(error instanceof ExpenseIngestionError) || !error.membershipOperationIds?.length) throw error;
          let added = false;
          for (const id of error.membershipOperationIds) {
            if (closed) return;
            if (checkedMemberOperations.has(id)) continue;
            checkedMemberOperations.add(id);
            let proof = membershipReceipts.get(id);
            if (!proof) {
              const data = await readReceipt(id);
              proof = data && historicalReceipt(data, id);
              if (proof) membershipReceipts.set(id, proof);
            }
            if (proof) {
              (entry.memberReceipts ??= []).push(proof);
              added = true;
            }
          }
          if (!added) throw error;
        }
      }
    } catch (error) {
      if (closed) return;
      const kind: ExpenseIngestionFailureKind = isTransientSyncError(error) ? 'transient' : 'invalid-data';
      entry.failure = error instanceof ExpenseIngestionError ? error
        : new ExpenseIngestionError(kind, error instanceof Error ? error.message : String(error));
      if (entry.failure.kind === 'transient' && entry.attempts < maxRetries) {
        entry.retryAt = now() + retryDelay(entry.attempts++);
      }
      if (entry.failure.kind !== 'transient' && entry.failure.kind !== 'missing-dependency') {
        entry.record = undefined;
        entry.proofs = undefined;
        entry.memberReceipts = undefined;
      }
    }
  }

  return {
    receive(changes: ReadonlyArray<{ id: string; data?: Fields }>, serverIds?: ReadonlySet<string>) {
      return enqueue(async () => {
        if (serverIds) {
          for (const [id, entry] of entries) {
            if (!serverIds.has(id)) {
              if (entry.failure) entries.set(id, { ...entry, removed: true, record: undefined, proofs: undefined, memberReceipts: undefined, retryAt: undefined });
              else entries.delete(id);
            }
          }
        }
        for (const { id, data } of changes) {
          if (closed) return;
          const prior = entries.get(id);
          if (!data) {
            if (prior?.failure) entries.set(id, { ...prior, removed: true, record: undefined, proofs: undefined, memberReceipts: undefined, retryAt: undefined });
            else entries.delete(id);
            continue;
          }
          const fingerprint = JSON.stringify(data);
          if (!prior?.removed && prior?.fingerprint === fingerprint) continue;
          const entry: Entry = { fingerprint, attempts: 0 };
          entries.set(id, entry);
          try {
            entry.record = options.kind === 'settlement'
            ? await decodeSettlementDocument(options.groupId, id, data)
            : await decodeExpenseDocument(options.groupId, id, data);
            await apply(entry);
          } catch (error) {
            entry.failure = error instanceof ExpenseIngestionError ? error
              : new ExpenseIngestionError('invalid-data', String(error));
          }
        }
        if (!closed) report();
        armRetry();
      });
    },
    failureFor(id: string): ExpenseIngestionError | undefined {
      return entries.get(id)?.failure;
    },
    dependencyCommitted(id: string) {
      return enqueue(async () => {
        for (const entry of entries.values()) {
          if (entry.failure?.kind === 'missing-dependency' && entry.failure.referenceId === id) await apply(entry);
        }
        if (!closed) report();
        armRetry();
      });
    },
    reconnect() {
      return enqueue(async () => {
        if (!options.online()) return;
        for (const entry of entries.values()) {
          if (entry.failure?.kind === 'transient' && entry.record) {
            entry.attempts = 0;
            await apply(entry);
          }
        }
        if (!closed) report();
        armRetry();
      });
    },
    setListenerUnavailable(unavailable: boolean) {
      if (listenerUnavailable !== unavailable && !closed) {
        listenerUnavailable = unavailable;
        report();
      }
    },
    stop() {
      closed = true;
      if (timer !== undefined) cancel(timer);
      entries.clear();
      membershipReceipts.clear();
      inFlight.clear();
    },
  };
}
