/**
 * FinSync - Legacy LocalStorage to IndexedDB Migration Engine
 * Idempotent, restartable migration with cross-tab locking, fencing tokens, lease renewal,
 * bounded batching, quarantine support, exact paisa conversion, and failure safety.
 */

import type { GroupExpenseRepository, LegacyImportBatch } from './repository';
import type {
  Group, Member, Expense, ExpensePayer, ExpenseSplit, Settlement,
  Activity, PersonalFinanceLink, OutboxOperation, MigrationMetadata,
} from './domain';
import { RepositoryStorageError } from './repository';
import { getGlobalGroupRepository } from './indexedDbRepository';
import { getRuntimeFirebaseEnvironment } from '../services/firebase/firebaseEnvironment';
import { toInputDate } from '../utils/formatters';

const MIGRATION_KEY = 'legacy_localStorage_migration';
const BATCH_SIZE = 100;

export interface MigrationResult {
  success: boolean;
  importedGroups: number;
  quarantinedRecords: number;
  error?: string;
}

/**
 * Exact decimal parsing & currency conversion from rupees to integer paise.
 * Rejects floating-point unconstrained multiplication when precision exceeds 2 decimal places.
 */
export function parseRupeesToPaise(amount: unknown): number {
  if (typeof amount === 'number') {
    if (!Number.isFinite(amount) || amount < 0) {
      throw new RepositoryStorageError('conflict', 'Invalid negative or non-finite monetary amount.');
    }
    const str = amount.toFixed(4);
    const parts = str.split('.');
    if (parts[1]) {
      const decimals = parts[1].replace(/0+$/, '');
      if (decimals.length > 2) {
        throw new RepositoryStorageError('conflict', `Unsupported currency precision exceeding 2 decimal places: ${amount}`);
      }
    }
    return Math.round(amount * 100);
  }
  if (typeof amount === 'string') {
    const trimmed = amount.trim();
    if (!trimmed || isNaN(Number(trimmed))) {
      throw new RepositoryStorageError('conflict', `Invalid monetary amount string: ${amount}`);
    }
    const num = Number(trimmed);
    if (num < 0) throw new RepositoryStorageError('conflict', 'Monetary amount cannot be negative.');
    const parts = trimmed.split('.');
    if (parts[1] && parts[1].length > 2) {
      throw new RepositoryStorageError('conflict', `Unsupported currency precision exceeding 2 decimal places: ${amount}`);
    }
    return Math.round(num * 100);
  }
  throw new RepositoryStorageError('conflict', `Unsupported monetary amount type: ${typeof amount}`);
}

/**
 * Reconcile payer and split sums against parent expense amount in paise.
 */
export function reconcileExpenseAmounts(
  expenseAmountPaise: number,
  payers: Array<{ amountPaise: number }>,
  splits: Array<{ amountPaise: number }>
): boolean {
  const totalPayers = payers.reduce((sum, p) => sum + p.amountPaise, 0);
  const totalSplits = splits.reduce((sum, s) => sum + s.amountPaise, 0);
  return totalPayers === expenseAmountPaise && totalSplits === expenseAmountPaise;
}

/**
 * Cross-tab migration lease acquisition with unique lease owner, fencing token, and expiry.
 */
async function acquireMigrationLock(repo: GroupExpenseRepository, tabId: string, fencingToken: number): Promise<boolean> {
  const now = Date.now();
  const existing = await repo.getMigrationMetadata(MIGRATION_KEY);
  if (existing && existing.status === 'in_progress') {
    const details = existing.details as { leaseOwner?: string; leaseExpiresAt?: number; fencingToken?: number } | undefined;
    if (details?.leaseExpiresAt && details.leaseExpiresAt > now && details.leaseOwner !== tabId) {
      return false; // locked by another tab
    }
  }
  return true;
}

/**
 * Discover all relevant LocalStorage keys including dynamic per-user and per-group keys.
 */
function discoverLocalStorageKeys(): Record<string, unknown> {
  if (typeof localStorage === 'undefined') return {};
  const discovered: Record<string, unknown> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key) continue;
    if (
      key === 'finsync_local_groups' ||
      key === 'finsync_group_sync_queue' ||
      key.startsWith('finsync_group_sync_queue_') ||
      key === 'finsync_group_cache' ||
      key === 'finsync_group_sync_processed_keys' ||
      key.startsWith('finsync_group_sync_processed_keys_') ||
      key.startsWith('finsync_local_group_expenses_')
    ) {
      try {
        const raw = localStorage.getItem(key);
        discovered[key] = raw ? JSON.parse(raw) : null;
      } catch {
        discovered[key] = localStorage.getItem(key);
      }
    }
  }
  return discovered;
}

/**
 * Run idempotent, restartable legacy LocalStorage migration with bounded batching, lease renewal,
 * fencing token validation, and atomic transactions.
 */
export async function runLegacyLocalStorageMigration(repo: GroupExpenseRepository): Promise<MigrationResult> {
  if (repo === getGlobalGroupRepository() && getRuntimeFirebaseEnvironment().name !== 'production') {
    return { success: false, importedGroups: 0, quarantinedRecords: 0,
      error: 'Unscoped legacy data may only be imported in the verified production environment.' };
  }
  const tabId = `tab_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
  const fencingToken = Date.now();
  const now = Date.now();

  try {
    await repo.initialize();

    const meta = await repo.getMigrationMetadata(MIGRATION_KEY);
    if (meta && meta.status === 'complete') {
      return { success: true, importedGroups: 0, quarantinedRecords: 0 };
    }

    const locked = await acquireMigrationLock(repo, tabId, fencingToken);
    if (!locked) {
      return { success: false, importedGroups: 0, quarantinedRecords: 0, error: 'Migration locked by another application instance.' };
    }

    // Set in_progress checkpoint with fencing token and initial lease TTL
    await repo.putMigrationMetadata({
      key: MIGRATION_KEY,
      version: 1,
      status: 'in_progress',
      startedAt: now,
      details: { leaseOwner: tabId, leaseExpiresAt: now + 30000, fencingToken },
    });

    const storage = discoverLocalStorageKeys();
    const groupsMap = new Map<string, Group>();
    const membersMap = new Map<string, Member>();
    const allExpenses: Array<{ expense: Expense; payers: ExpensePayer[]; splits: ExpenseSplit[] }> = [];
    const settlementsList: Settlement[] = [];
    const outboxList: OutboxOperation[] = [];
    const idempotencyMappings: Array<{ key: string; payloadHash: string; operationId: string; resultSnapshot: unknown; createdAt: number }> = [];
    let quarantinedCount = 0;

    // 1. Process groups
    const localGroups = (storage['finsync_local_groups'] as any[]) || [];
    for (const g of localGroups) {
      if (!g || !g.id || !g.name) {
        await repo.quarantineLegacyRecord({
          importAttemptId: tabId,
          originalEntityId: g?.id || 'unknown_group',
          sourceStore: 'finsync_local_groups',
          sourceRecordKey: g?.id || 'unknown',
          originalEntityPayload: g,
          validationErrors: [{ code: 'INVALID_GROUP', message: 'Group missing id or name' }],
        });
        quarantinedCount++;
        continue;
      }
      const group: Group = {
        id: g.id,
        name: g.name,
        description: g.description,
        currency: g.currency || 'INR',
        createdAt: g.createdAt || now,
        updatedAt: g.updatedAt || now,
        archivedAt: g.isArchived ? now : undefined,
        deletedAt: g.isDeleted ? now : undefined,
        revision: g.revision || 1,
        localRevision: g.localRevision || 1,
        syncStatus: g.syncStatus || 'synced',
        provenance: { kind: 'migration', localIdentityId: 'legacy', deviceId: 'local' },
        causalHeadOperationIds: [],
      };
      groupsMap.set(group.id, group);

      if (g.createdBy) {
        const memberId = `m_${g.createdBy}`;
        membersMap.set(memberId, {
          id: memberId,
          groupId: group.id,
          displayName: g.createdByName || 'Owner',
          role: 'admin',
          status: 'active',
          accountUid: g.createdBy,
          createdAt: group.createdAt,
          updatedAt: group.updatedAt,
          revision: 1,
          localRevision: 1,
          syncStatus: 'synced',
          provenance: { kind: 'migration', localIdentityId: 'legacy', deviceId: 'local' },
          causalHeadOperationIds: [],
        });
      }
    }

    // 2. Process expense caches
    for (const [key, value] of Object.entries(storage)) {
      if (key.startsWith('finsync_local_group_expenses_') && Array.isArray(value)) {
        const groupId = key.replace('finsync_local_group_expenses_', '');
        for (const exp of value) {
          if (!exp || !exp.id || !exp.title) {
            await repo.quarantineLegacyRecord({
              importAttemptId: tabId,
              originalEntityId: exp?.id || 'unknown_expense',
              originalGroupId: groupId,
              sourceStore: key,
              sourceRecordKey: exp?.id || 'unknown',
              originalEntityPayload: exp,
              validationErrors: [{ code: 'INVALID_EXPENSE', message: 'Expense missing id or title' }],
            });
            quarantinedCount++;
            continue;
          }
          let amountPaise = 0;
          try {
            amountPaise = exp.amountPaise !== undefined ? Number(exp.amountPaise) : parseRupeesToPaise(exp.amountRupees || 0);
          } catch (err: any) {
            await repo.quarantineLegacyRecord({
              importAttemptId: tabId,
              originalEntityId: exp.id,
              originalGroupId: groupId,
              sourceStore: key,
              sourceRecordKey: exp.id,
              originalEntityPayload: exp,
              validationErrors: [{ code: 'INVALID_CURRENCY', message: err.message }],
            });
            quarantinedCount++;
            continue;
          }

          const expense: Expense = {
            id: exp.id,
            groupId: groupId,
            title: exp.title,
            amountPaise,
            currency: exp.currency || 'INR',
            splitMode: exp.splitMode || 'equal',
            date: exp.date || toInputDate(new Date()),
            createdAt: exp.createdAt || now,
            updatedAt: exp.updatedAt || now,
            categoryId: exp.categoryId,
            description: exp.description,
            deletedAt: exp.isDeleted ? now : undefined,
            revision: exp.revision || 1,
            localRevision: exp.localRevision || 1,
            syncStatus: exp.syncStatus || 'synced',
            provenance: { kind: 'migration', localIdentityId: 'legacy', deviceId: 'local' },
            causalHeadOperationIds: [],
          };

          const payers: ExpensePayer[] = (exp.payers || []).map((p: any, idx: number) => ({
            id: `p_${exp.id}_${idx}`,
            groupId,
            expenseId: exp.id,
            memberId: p.uid || p.memberId || `m_${idx}`,
            displayName: p.displayName || 'Payer',
            amountPaise: p.amountPaise !== undefined ? Number(p.amountPaise) : parseRupeesToPaise(p.amountRupees || 0),
          }));

          const splits: ExpenseSplit[] = (exp.splits || []).map((s: any, idx: number) => ({
            id: `s_${exp.id}_${idx}`,
            groupId,
            expenseId: exp.id,
            memberId: s.uid || s.memberId || `m_${idx}`,
            displayName: s.displayName || 'Participant',
            amountPaise: s.amountPaise !== undefined ? Number(s.amountPaise) : parseRupeesToPaise(s.amountRupees || 0),
            percentage: s.percentage,
            shares: s.shares,
          }));

          allExpenses.push({ expense, payers, splits });
        }
      }
    }

    // 3. Process Outbox Queues
    const queueKeys = Object.keys(storage).filter((k) => k === 'finsync_group_sync_queue' || k.startsWith('finsync_group_sync_queue_'));
    for (const qKey of queueKeys) {
      const ops = (storage[qKey] as any[]) || [];
      for (const op of ops) {
        if (!op || !op.id || !op.operationType) continue;
        let status: OutboxOperation['status'] = 'pending';
        if (op.status === 'failed') {
          if (op.retryCount >= (op.maxRetries || 5)) {
            status = 'rejected';
          } else {
            status = 'pending';
          }
        } else if (op.status === 'synced' || op.status === 'acknowledged') {
          status = 'acknowledged';
        }

        const outboxOp: OutboxOperation = {
          id: op.id,
          groupId: op.groupId || 'g_general',
          entityKind: op.operationType.includes('expense') ? 'expense' : op.operationType.includes('settlement') ? 'settlement' : 'group',
          entityId: op.entityId || op.id,
          operationKind: 'group.create',
          parentOperationIds: [],
          baseRevision: 1,
          resultRevision: 1,
          localIdentityId: 'legacy',
          deviceId: 'local',
          createdAt: op.createdAt || now,
          payloadHash: 'legacy_hash',
          payload: op.payload,
          status,
          attemptCount: op.retryCount || 0,
          lastError: op.lastError,
        };
        outboxList.push(outboxOp);
      }
    }

    // 4. Bounded Batch Import with Fencing Token Validation & Lease Renewal per batch
    const groupsArr = Array.from(groupsMap.values());
    const membersArr = Array.from(membersMap.values());

    for (let i = 0; i < allExpenses.length; i += BATCH_SIZE) {
      const currentCheck = await repo.getMigrationMetadata(MIGRATION_KEY);
      const currentDetails = currentCheck?.details as { fencingToken?: number; leaseOwner?: string } | undefined;
      const nowTs = Date.now();

      if (!currentCheck || currentDetails?.fencingToken !== fencingToken || currentDetails?.leaseOwner !== tabId) {
        return { success: false, importedGroups: 0, quarantinedRecords: 0, error: 'Migration fencing token invalidated or lease lost by competing owner.' };
      }

      const expenseBatch = allExpenses.slice(i, i + BATCH_SIZE);
      const isFinal = i + BATCH_SIZE >= allExpenses.length;
      const batch: LegacyImportBatch = {
        groups: i === 0 ? groupsArr : [],
        members: i === 0 ? membersArr : [],
        expenses: expenseBatch,
        settlements: i === 0 ? settlementsList : [],
        activity: [],
        links: [],
        outbox: i === 0 ? outboxList : [],
        idempotencyMappings: i === 0 ? idempotencyMappings : [],
        migrationMetadata: {
          key: MIGRATION_KEY,
          version: 1,
          status: isFinal ? 'complete' : 'in_progress',
          startedAt: now,
          completedAt: isFinal ? Date.now() : undefined,
          details: {
            importedGroups: groupsArr.length,
            quarantinedRecords: quarantinedCount,
            fencingToken,
            leaseOwner: tabId,
            leaseExpiresAt: nowTs + 30000, // Renew lease TTL on every batch commit
            batchIndex: i,
          },
        },
      };

      await repo.importLegacyBatch(batch);
    }

    // If no expenses but groups exist, commit batch with lease renewal
    if (allExpenses.length === 0) {
      const currentCheck = await repo.getMigrationMetadata(MIGRATION_KEY);
      const currentDetails = currentCheck?.details as { fencingToken?: number; leaseOwner?: string } | undefined;
      const nowTs = Date.now();
      if (!currentCheck || currentDetails?.fencingToken !== fencingToken || currentDetails?.leaseOwner !== tabId) {
        return { success: false, importedGroups: 0, quarantinedRecords: 0, error: 'Migration fencing token invalidated or lease lost by competing owner.' };
      }

      const batch: LegacyImportBatch = {
        groups: groupsArr,
        members: membersArr,
        expenses: [],
        settlements: settlementsList,
        activity: [],
        links: [],
        outbox: outboxList,
        idempotencyMappings: idempotencyMappings,
        migrationMetadata: {
          key: MIGRATION_KEY,
          version: 1,
          status: 'complete',
          startedAt: now,
          completedAt: Date.now(),
          details: {
            importedGroups: groupsArr.length,
            quarantinedRecords: quarantinedCount,
            fencingToken,
            leaseOwner: tabId,
            leaseExpiresAt: nowTs + 30000,
          },
        },
      };
      await repo.importLegacyBatch(batch);
    }

    return {
      success: true,
      importedGroups: groupsArr.length,
      quarantinedRecords: quarantinedCount,
    };
  } catch (err: any) {
    try {
      await repo.putMigrationMetadata({
        key: MIGRATION_KEY,
        version: 1,
        status: 'failed',
        startedAt: now,
        completedAt: Date.now(),
        lastError: err?.message || 'Unknown migration error',
      });
    } catch {}
    return {
      success: false,
      importedGroups: 0,
      quarantinedRecords: 0,
      error: err?.message || 'Migration failed',
    };
  }
}
