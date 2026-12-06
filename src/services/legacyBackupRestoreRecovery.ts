export interface LegacyResetRecoveryCheckpoint {
  groupRestoreMode?: 'coordinated' | 'legacy-retain' | 'legacy-reset';
  restoreId?: string;
  restorePhase?: 'prepared' | 'group-applied' | 'personal-applied';
  legacyResetGroupIds?: string[];
}

export interface LegacyResetEligibilityReport {
  eligibleGroupIds: string[];
  blockingReason?: string;
}

export async function validateLegacyResetBeforeCheckpoint(
  repository: Pick<GroupExpenseRepository, 'inspectUnpublishedGroupsForReset'>,
  ownerUid: string,
): Promise<string[]> {
  const report = await repository.inspectUnpublishedGroupsForReset(ownerUid);
  if (report.blockingReason) throw new Error(report.blockingReason);
  return report.eligibleGroupIds;
}

/**
 * A legacy-reset checkpoint can be abandoned automatically only when the
 * group transaction is still provably untouched. The old coordinator checked
 * the reset guard before any group write and saved personal data afterward.
 */
export function canAbandonBlockedLegacyReset(
  checkpoint: LegacyResetRecoveryCheckpoint,
  report: LegacyResetEligibilityReport,
): boolean {
  if (checkpoint.groupRestoreMode !== 'legacy-reset' || !checkpoint.restoreId) return false;
  if (checkpoint.restorePhase && checkpoint.restorePhase !== 'prepared') return false;
  if (!report.blockingReason) return false;
  const expected = checkpoint.legacyResetGroupIds;
  return expected
    ? expected.length > 0 && expected.every(groupId => report.eligibleGroupIds.includes(groupId))
    : report.eligibleGroupIds.length > 0;
}
import type { GroupExpenseRepository } from '../groupExpenseRepository/repository';
