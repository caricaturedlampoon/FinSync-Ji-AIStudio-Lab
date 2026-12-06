import { getZeroSeedData } from '../data/seedData';
import type { AppSettings } from '../types';
import { EMPTY_MONTHLY_BUDGETS } from './monthlyBudgetState';

export function clearResetMonthlyBudgets<T>(snapshot: T) {
  return { ...snapshot, monthlyBudgets: EMPTY_MONTHLY_BUDGETS };
}

/** The marker prevents normal hydration from recreating sample bank and Demat accounts. */
export function createResetToZeroSnapshot(current: { settings?: AppSettings }, overrides?: Partial<AppSettings>) {
  const zero = getZeroSeedData();
  const { defaultAccountId: _discardedDefaultAccount, ...resetSettings } = zero.settings;
  // Retain the backup cadence so clearing the ledger does not immediately trigger retention pruning.
  const backupKeys = ['autoBackupSchedule', 'autoBackupTarget', 'lastAutoBackupTimestamp',
    'lastAutoLocalBackupTimestamp', 'lastAutoDriveBackupTimestamp'] as const;
  const backupSettings = Object.fromEntries(backupKeys.flatMap(key =>
    current.settings?.[key] === undefined ? [] : [[key, current.settings[key]]]));
  return clearResetMonthlyBudgets({
    ...zero,
    accounts: [],
    modeBRemovedGroupTombstones: {},
    deletedGroupTombstones: {},
    groupSettlementLinks: {},
    resetToZeroVersion: 1 as const,
    settings: {
      ...resetSettings,
      ...backupSettings,
      ...(current.settings?.userProfile ? { userProfile: current.settings.userProfile } : {}),
      ...overrides,
    },
  });
}
