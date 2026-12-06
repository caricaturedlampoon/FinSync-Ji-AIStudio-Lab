import type { MonthlyBudget } from '../types';

export type MonthlyBudgets = Record<string, MonthlyBudget>;
export type MonthlyBudgetUpdate = (budget: MonthlyBudget) => Partial<Pick<
  MonthlyBudget, 'totalSpendCap' | 'categoryBudgets' | 'selectedCategoryIds'
>>;

export const EMPTY_MONTHLY_BUDGETS: MonthlyBudgets = Object.freeze({});
const LEGACY_BUDGET_KEY = 'finsync_monthly_budgets_v1';

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function isLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function normalizeMonthlyBudgets(value: unknown): MonthlyBudgets | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const budgets: MonthlyBudgets = {};
  for (const [monthKey, entry] of Object.entries(record)) {
    const budget = asRecord(entry);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey) || !budget) continue;
    const limits = asRecord(budget.categoryBudgets);
    const selected = Array.isArray(budget.selectedCategoryIds) ? budget.selectedCategoryIds : [];
    budgets[monthKey] = {
      monthKey,
      totalSpendCap: isLimit(budget.totalSpendCap) ? budget.totalSpendCap : 0,
      categoryBudgets: Object.fromEntries(Object.entries(limits ?? {}).filter(
        (entry): entry is [string, number] => isLimit(entry[1]),
      )),
      selectedCategoryIds: [...new Set(selected.filter((id): id is string => typeof id === 'string' && id.length > 0))],
      updatedAt: typeof budget.updatedAt === 'string' ? budget.updatedAt : '',
    };
  }
  if (!Object.keys(budgets).length && Object.keys(record).length) return undefined;
  return budgets;
}

export function getBudgetForMonth(budgets: MonthlyBudgets, monthKey: string): MonthlyBudget {
  if (Object.hasOwn(budgets, monthKey)) return budgets[monthKey];
  return {
    monthKey,
    totalSpendCap: 0,
    categoryBudgets: {},
    selectedCategoryIds: [],
    updatedAt: '',
  };
}

export function updateMonthlyBudget(
  budgets: MonthlyBudgets, monthKey: string, update: MonthlyBudgetUpdate, updatedAt: string,
): MonthlyBudgets {
  const current = getBudgetForMonth(budgets, monthKey);
  const updated = normalizeMonthlyBudgets({ [monthKey]: { ...current, ...update(current), updatedAt } });
  return { ...budgets, ...updated };
}

interface BudgetSnapshot {
  monthlyBudgets?: unknown;
  resetToZeroVersion?: number;
}

interface LegacyBudgetSource {
  raw: string | null;
  budgets: MonthlyBudgets;
  storage: Pick<Storage, 'getItem' | 'removeItem'>;
}

export function readLegacyBudgetSource(
  getStorage: () => LegacyBudgetSource['storage'] = () => window.localStorage,
): LegacyBudgetSource | undefined {
  try {
    const storage = getStorage();
    const raw = storage.getItem(LEGACY_BUDGET_KEY);
    let budgets = EMPTY_MONTHLY_BUDGETS;
    if (raw !== null) {
      try { budgets = normalizeMonthlyBudgets(JSON.parse(raw)) ?? budgets; } catch { /* ignore malformed legacy JSON */ }
    }
    return { raw, budgets, storage };
  } catch {
    // Leave the field absent when the legacy source could not be checked.
    return undefined;
  }
}

export function startupMonthlyBudgets(snapshot: BudgetSnapshot | null, legacy: LegacyBudgetSource | undefined) {
  if (snapshot?.monthlyBudgets !== undefined) {
    return normalizeMonthlyBudgets(snapshot.monthlyBudgets) ?? EMPTY_MONTHLY_BUDGETS;
  }
  // Older Reset to Zero checkpoints predate the explicit budget field.
  return snapshot?.resetToZeroVersion === 1 ? EMPTY_MONTHLY_BUDGETS : legacy?.budgets;
}

export function restoredMonthlyBudgets(snapshot: BudgetSnapshot, active: MonthlyBudgets | undefined): MonthlyBudgets {
  return normalizeMonthlyBudgets(snapshot.monthlyBudgets) ?? active ?? EMPTY_MONTHLY_BUDGETS;
}

/** Retire only the legacy copy that was read, and only after the whole ledger is durable. */
export async function finishBudgetMigration<T extends { monthlyBudgets?: MonthlyBudgets }>(
  snapshot: T, legacy: LegacyBudgetSource | undefined, persist: (snapshot: T) => Promise<boolean>,
): Promise<boolean> {
  if (snapshot.monthlyBudgets === undefined || legacy?.raw == null || !await persist(snapshot)) return false;
  try {
    if (legacy.storage.getItem(LEGACY_BUDGET_KEY) === legacy.raw) legacy.storage.removeItem(LEGACY_BUDGET_KEY);
  } catch { /* The authoritative snapshot already prevents another import. */ }
  return true;
}
