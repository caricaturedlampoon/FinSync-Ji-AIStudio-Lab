import { doc, getDocFromServer, runTransaction, type Firestore, type Transaction } from 'firebase/firestore';

export type FinancialRevisionCommit = ((fields?: Record<string, unknown>) => void) & { financialRevision: number };

/** Read the shared revision before any balance reads. Firestore retries if it changes before commit. */
export async function runFinancialTransaction<T>(
  db: Firestore, groupId: string, operationId: string,
  run: (tx: Transaction, prepareRevision: () => Promise<FinancialRevisionCommit>) => Promise<T>,
): Promise<T> {
  const group = doc(db, 'groups', groupId);
  const attempts = 5;
  for (let attempt = 1; ; attempt++) {
    let observed: number | undefined;
    try {
      return await runTransaction(db, tx => {
        observed = undefined;
        return run(tx, async () => {
          const snapshot = await tx.get(group);
          if (!snapshot.exists() || snapshot.get('isDeleted') || snapshot.get('isTerminal')) {
            throw new Error('The shared group is unavailable for financial synchronization.');
          }
          const previous = snapshot.get('financialRevision') ?? 0;
          if (!Number.isSafeInteger(previous) || previous < 0 || previous >= Number.MAX_SAFE_INTEGER) {
            throw new Error('The shared financial revision is invalid.');
          }
          observed = previous;
          return Object.assign((fields?: Record<string, unknown>) => tx.update(group, {
            ...fields,
            financialRevision: previous + 1,
            financialOperationId: operationId,
          }), { financialRevision: previous + 1 });
        });
      });
    } catch (error) {
      if (attempt === attempts || observed === undefined ||
          (error as { code?: string })?.code !== 'permission-denied') throw error;
      // Rules can reject a stale revision before Firestore reports the transaction contention.
      // Retry only when a fresh, authorized group read proves the revision actually advanced.
      const current = await getDocFromServer(group).catch(() => null);
      if (!current?.exists() || current.get('isDeleted') || current.get('isTerminal') ||
          !(current.get('financialRevision') > observed)) throw error;
    }
  }
}
