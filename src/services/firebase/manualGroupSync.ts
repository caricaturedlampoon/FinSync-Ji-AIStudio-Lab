import type { ProcessOutboxResult } from './outboxWorker';
import { processOutboxQueue } from './outboxWorker';
import { reconcileGroupFromServer, type GroupRevisionReconciliationDependencies } from './groupRevisionReconciliation';

function failedResult(uid: string | null, status: 'failed' | 'offline' | 'ineligible', pendingCount: number, failedCount: number): ProcessOutboxResult {
  const offline = status === 'offline';
  return {
    ok: false,
    reason: offline ? 'offline' : uid ? 'partial_failure' : 'unauthenticated',
    pushedCount: 0,
    pendingCount,
    failedCount,
    message: offline ? 'You are offline. Remote changes will sync when you reconnect.'
      : status === 'ineligible' ? 'Group access could not be verified. No cloud sync status is claimed.'
      : 'Remote changes could not be reconciled. Try again shortly.',
  };
}

/** Manual inbound → outbound → inbound sync. It does not rely on an active detail listener. */
export async function synchronizeGroupManually(
  groupId: string,
  uid: string,
  processOutbound: (groupId: string, uid: string) => Promise<ProcessOutboxResult> = (id, expectedUid) =>
    processOutboxQueue({ groupId: id, expectedUid, manual: true }),
  dependencies: GroupRevisionReconciliationDependencies = {},
): Promise<ProcessOutboxResult> {
  const before = await reconcileGroupFromServer(groupId, uid, dependencies);
  if (before.status === 'failed' || before.status === 'offline' || before.status === 'ineligible') {
    return failedResult(uid, before.status, 0, 0);
  }
  const outbound = await processOutbound(groupId, uid);
  if (!outbound.ok) return outbound;
  const after = await reconcileGroupFromServer(groupId, uid, dependencies);
  if (after.status === 'failed' || after.status === 'offline' || after.status === 'ineligible') {
    return { ...outbound, ok: false, reason: after.status === 'offline' ? 'offline' : 'partial_failure',
      message: 'Outbound changes were processed, but remote reconciliation remains incomplete.' };
  }
  return { ...outbound, message: outbound.pushedCount
    ? `${outbound.message} Remote changes were verified.`
    : 'All changes are synced with cloud.' };
}
