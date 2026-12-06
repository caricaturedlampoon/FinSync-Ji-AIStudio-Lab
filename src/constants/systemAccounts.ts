import type { Account } from '../types';

export const SYSTEM_DEBT_ACCOUNT_ID = 'acc_debt_ledger';
export const SYSTEM_DEMAT_ACCOUNT_ID = 'acc_zerodha';

export const DEFAULT_DEBT_ACCOUNT: Account = {
  id: SYSTEM_DEBT_ACCOUNT_ID,
  name: 'Debt Loan',
  type: 'debt',
  initialBalance: 0,
  balance: 0,
  icon: 'Coins',
  color: '#8b5cf6',
  includeInNetLiquid: false,
  notes: 'Dedicated system account for tracking loans lent, borrowed liabilities and repayments',
  isSystemDebtAccount: true,
  createdAt: '2026-09-01T00:00:00.000Z',
  order: 99,
};

export const DEFAULT_DEMAT_ACCOUNT: Account = {
  id: SYSTEM_DEMAT_ACCOUNT_ID,
  name: 'Demat',
  type: 'demat',
  initialBalance: 0,
  balance: 0,
  icon: 'TrendingUp',
  color: '#0ea5e9',
  includeInNetLiquid: false,
  notes: 'Primary trading and depository participant account',
  createdAt: '2026-09-01T00:00:00.000Z',
  order: 2,
};

export type CanonicalDematProvisionResult =
  | { status: 'present'; accounts: Account[] }
  | { status: 'provisioned'; accounts: Account[] }
  | { status: 'ambiguous'; accounts: Account[]; conflictingIds: string[] };

/**
 * Add the canonical Demat only when no other Demat identity exists. Existing
 * canonical or historical accounts are intentionally left byte-for-byte
 * intact so holdings and trade history cannot be silently remapped.
 */
export function ensureCanonicalDematAccount(accounts: Account[]): CanonicalDematProvisionResult {
  if (accounts.some((account) => account.id === SYSTEM_DEMAT_ACCOUNT_ID)) {
    return { status: 'present', accounts };
  }

  const conflictingIds = accounts
    .filter((account) => account.type === 'demat')
    .map((account) => account.id);
  if (conflictingIds.length > 0) {
    return { status: 'ambiguous', accounts, conflictingIds };
  }

  const nextOrder = accounts.reduce((max, account) => Math.max(max, account.order ?? -1), -1) + 1;
  return {
    status: 'provisioned',
    accounts: [...accounts, { ...DEFAULT_DEMAT_ACCOUNT, order: Math.max(DEFAULT_DEMAT_ACCOUNT.order ?? 0, nextOrder) }],
  };
}
