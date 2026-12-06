/**
 * FinSync Monthly Budget Engine
 * Provides budget state persistence, progress calculation with strict Green/Orange/Red color-coding,
 * and automated offline background alerts when user goes off track.
 */

import {
  MonthlyBudget,
  MonthlyBudgetOverview,
  CategoryBudgetProgress,
  BudgetHealthColor,
  Transaction,
  Category,
} from '../types';
import { dispatchLocalNotification, getStoredNotificationSettings } from './offlineNotificationEngine';
import { getBudgetForMonth, type MonthlyBudgets } from '../utils/monthlyBudgetState';

const ALERTS_CACHE_KEY = 'finsync_budget_alerts_sent_v1';

/**
 * Return current month key in 'YYYY-MM' format
 */
export function getCurrentMonthKey(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

/**
 * Get human-friendly label for monthKey (e.g. "October 2026")
 */
export function formatMonthKey(monthKey: string): string {
  const [yearStr, monthStr] = monthKey.split('-');
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10) - 1;
  const date = new Date(year, month, 1);
  return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

/**
 * Calculate previous month key (e.g. 2026-10 -> 2026-09)
 */
export function getPreviousMonthKey(monthKey: string): string {
  const [yearStr, monthStr] = monthKey.split('-');
  let year = parseInt(yearStr, 10);
  let month = parseInt(monthStr, 10) - 1; // 0-indexed
  if (month === 0) {
    month = 12;
    year -= 1;
  }
  return `${year}-${String(month).padStart(2, '0')}`;
}

/**
 * Calculate next month key (e.g. 2026-10 -> 2026-11)
 */
export function getNextMonthKey(monthKey: string): string {
  const [yearStr, monthStr] = monthKey.split('-');
  let year = parseInt(yearStr, 10);
  let month = parseInt(monthStr, 10) + 1; // 1-13
  if (month > 12) {
    month = 1;
    year += 1;
  }
  return `${year}-${String(month).padStart(2, '0')}`;
}

/**
 * Prepare a copy of the previous month's budget for the personal ledger action.
 */
export function copyBudgetFromPreviousMonth(budgets: MonthlyBudgets, currentMonthKey: string): MonthlyBudget | null {
  const prevKey = getPreviousMonthKey(currentMonthKey);
  const prevBudget = budgets[prevKey];
  if (!prevBudget) return null;

  return {
    monthKey: currentMonthKey,
    totalSpendCap: prevBudget.totalSpendCap,
    categoryBudgets: { ...prevBudget.categoryBudgets },
    selectedCategoryIds: [...prevBudget.selectedCategoryIds],
    updatedAt: prevBudget.updatedAt,
  };
}

/**
 * Determine health color based on spending ratio:
 * - Green: in budget (< 75%)
 * - Orange: nearing budget (75% to 99.9%)
 * - Red: at or over budget (>= 100%)
 */
export function determineBudgetHealth(spent: number, limit: number): BudgetHealthColor {
  if (limit <= 0) {
    return spent > 0 ? 'red' : 'green';
  }
  const ratio = spent / limit;
  if (ratio >= 1.0) return 'red';
  if (ratio >= 0.75) return 'orange';
  return 'green';
}

/**
 * Calculate full Monthly Budget overview for a given month
 */
export function computeMonthlyBudgetOverview(
  budget: MonthlyBudget,
  transactions: Transaction[],
  categories: Category[]
): MonthlyBudgetOverview {
  const { monthKey } = budget;
  const categoriesMap = new Map<string, Category>(categories.map((c) => [c.id, c]));

  // 1. Filter expense transactions for this month
  const monthExpenses = transactions.filter(
    (t) => t.type === 'expense' && t.date && t.date.startsWith(monthKey)
  );

  // Total month spending
  const totalSpent = monthExpenses.reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
  const totalSpendCap = budget.totalSpendCap || 0;
  const totalLeft = Math.max(0, totalSpendCap - totalSpent);
  const totalPercentUsed = totalSpendCap > 0 ? (totalSpent / totalSpendCap) * 100 : totalSpent > 0 ? 100 : 0;
  const overallHealth = determineBudgetHealth(totalSpent, totalSpendCap);

  // 2. Compute category-specific progress ONLY for selected categories
  const categoryProgress: CategoryBudgetProgress[] = [];

  for (const catId of budget.selectedCategoryIds || []) {
    const cat = categoriesMap.get(catId) || {
      id: catId,
      name: 'Other',
      type: 'expense',
      icon: 'Tag',
      color: '#64748b',
    };

    const spent = monthExpenses
      .filter((t) => t.categoryId === catId)
      .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);

    const limit = budget.categoryBudgets[catId] || 0;
    const left = limit - spent;
    const percentUsed = limit > 0 ? (spent / limit) * 100 : spent > 0 ? 100 : 0;
    const health = determineBudgetHealth(spent, limit);

    categoryProgress.push({
      categoryId: catId,
      categoryName: cat.name,
      categoryIcon: cat.icon || 'Tag',
      categoryColor: cat.color || '#3b82f6',
      limit,
      spent,
      left,
      percentUsed,
      health,
    });
  }

  // Sort: Over-budget categories first, then nearing budget, then descending by spent
  categoryProgress.sort((a, b) => {
    if (a.health === 'red' && b.health !== 'red') return -1;
    if (b.health === 'red' && a.health !== 'red') return 1;
    if (a.health === 'orange' && b.health !== 'orange') return -1;
    if (b.health === 'orange' && a.health !== 'orange') return 1;
    return b.spent - a.spent;
  });

  return {
    monthKey,
    totalSpendCap,
    totalSpent,
    totalLeft,
    totalPercentUsed,
    overallHealth,
    categoryProgress,
  };
}

/**
 * Retrieve sent alerts cache to prevent spamming notifications
 */
function getAlertsCache(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(ALERTS_CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

type BudgetThreshold = {
  id: string;
  label: string;
  level: 80 | 100;
};

export function getBudgetThresholds(overview: MonthlyBudgetOverview): BudgetThreshold[] {
  const levels: BudgetThreshold[] = [];
  const check = (id: string, label: string, spent: number, limit: number) => {
    if (!(limit > 0)) return;
    if (spent >= limit) levels.push({ id, label, level: 100 });
    else if (spent >= limit * 0.8) levels.push({ id, label, level: 80 });
  };
  check('total', 'Overall budget', overview.totalSpent, overview.totalSpendCap);
  for (const category of overview.categoryProgress) {
    check(category.categoryId, category.categoryName, category.spent, category.limit);
  }
  return levels;
}

export function claimBudgetThresholds(
  month: string, thresholds: BudgetThreshold[], cache: Record<string, boolean>,
) {
  const key = (id: string, level: number) => [month, id, level].join('_');
  const next = { ...cache };
  const fresh = thresholds.filter(item =>
    !cache[key(item.id, item.level)] && !cache[key(item.id, 100)]);
  for (const item of thresholds) {
    next[key(item.id, 80)] = true;
    if (item.level === 100) next[key(item.id, 100)] = true;
  }
  return { fresh, next };
}

export async function checkAndDispatchBudgetAlerts(
  budgets: MonthlyBudgets, transactions: Transaction[], categories: Category[],
): Promise<void> {
  if (typeof window === 'undefined') return;
  const month = getCurrentMonthKey();
  const overview = computeMonthlyBudgetOverview(getBudgetForMonth(budgets, month), transactions, categories);
  const thresholds = getBudgetThresholds(overview);
  if (!thresholds.length) return;
  const cache = getAlertsCache();
  const { fresh, next } = claimBudgetThresholds(month, thresholds, cache);
  if (Object.keys(next).some(key => next[key] !== cache[key])) {
    try { localStorage.setItem(ALERTS_CACHE_KEY, JSON.stringify(next)); } catch { return; }
  }
  if (!fresh.length) return;
  const reachedLimit = fresh.some(item => item.level === 100);
  const description = fresh.map(item => item.label + ' reached ' + item.level + '%');
  const key = JSON.stringify(['budget', month, fresh.map(item => [item.id, item.level]).sort()]);
  await dispatchLocalNotification({
    key,
    title: reachedLimit ? 'Budget limit reached' : 'Budget nearing its limit',
    message: description.join('. ') + '.',
    type: 'budget_alert',
    actionType: 'view_budget',
    system: reachedLimit,
    canPost: () => getStoredNotificationSettings().budgetLimitAlerts?.enabled === true,
  });
}
