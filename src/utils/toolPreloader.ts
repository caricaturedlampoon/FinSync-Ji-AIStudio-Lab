import React, { lazy, memo } from 'react';

type AnyModule = Record<string, unknown>;
type ModuleImporter = () => Promise<AnyModule>;

const promiseCache = new Map<string, Promise<AnyModule>>();
const resolvedComponentCache = new Map<string, React.ComponentType<any>>();
const listeners = new Set<() => void>();

function notifyPreloadListeners(): void {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {}
  });
}

export function subscribeToolPreload(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isComponentReady(key: string): boolean {
  return resolvedComponentCache.has(key);
}

function loadModuleCached<T extends AnyModule>(
  key: string,
  importer: () => Promise<T>,
  exportName?: string
): Promise<T> {
  const existing = promiseCache.get(key) as Promise<T> | undefined;
  if (existing) return existing;

  const promise = importer()
    .then((mod) => {
      if (exportName && mod[exportName] && !resolvedComponentCache.has(key)) {
        resolvedComponentCache.set(key, mod[exportName] as React.ComponentType<any>);
        notifyPreloadListeners();
      }
      return mod;
    })
    .catch((err) => {
      promiseCache.delete(key);
      throw err;
    });

  promiseCache.set(key, promise);
  return promise;
}

/**
 * Creates a component that renders SYNCHRONOUSLY with zero React.lazy / Suspense
 * overhead once preloaded into `resolvedComponentCache`, and gracefully falls back
 * to React.lazy only on an uncached first-frame open.
 */
export function createCachedLazyComponent<P extends object>(
  key: string,
  loader: () => Promise<Record<string, any>>,
  exportName: string
): React.ComponentType<P> {
  const LazyFallback = lazy(() =>
    loader().then((mod) => {
      const comp = mod[exportName] as React.ComponentType<P>;
      if (comp && !resolvedComponentCache.has(key)) {
        resolvedComponentCache.set(key, comp);
      }
      return { default: comp };
    })
  );

  const CachedWrapper: React.FC<P> = (props) => {
    const Resolved = resolvedComponentCache.get(key) as React.ComponentType<P> | undefined;
    if (Resolved) {
      return React.createElement(Resolved, props);
    }
    return React.createElement(LazyFallback as React.ComponentType<P>, props);
  };

  CachedWrapper.displayName = `Cached(${exportName})`;
  return memo(CachedWrapper) as unknown as React.ComponentType<P>;
}

// View chunk loaders
export const loadAccountsLedgerView = () =>
  loadModuleCached('AccountsLedgerView', () => import('../views/AccountsLedgerView'), 'AccountsLedgerView');
export const loadInvestmentsPortfolioView = () =>
  loadModuleCached('InvestmentsPortfolioView', () => import('../views/InvestmentsPortfolioView'), 'InvestmentsPortfolioView');
export const loadAnalyticsView = () =>
  loadModuleCached('AnalyticsView', () => import('../views/AnalyticsView'), 'AnalyticsView');
export const loadDebtsLedgerView = () =>
  loadModuleCached('DebtsLedgerView', () => import('../views/DebtsLedgerView'), 'DebtsLedgerView');
export const loadSplitExpensesView = () =>
  loadModuleCached('SplitExpensesView', () => import('../views/SplitExpensesView'), 'SplitExpensesView');

// Modal tool chunk loaders
export const loadExtendedToolsModal = () =>
  loadModuleCached('ExtendedToolsModal', () => import('../components/layout/ExtendedToolsModal'), 'ExtendedToolsModal');
export const loadAllTransactionsModal = () =>
  loadModuleCached('AllTransactionsModal', () => import('../components/transactions/AllTransactionsModal'), 'AllTransactionsModal');
export const loadProfileHubModal = () =>
  loadModuleCached('ProfileHubModal', () => import('../components/profile/ProfileHubModal'), 'ProfileHubModal');
export const loadDebtsModal = () =>
  loadModuleCached('DebtsModal', () => import('../components/debts/DebtsModal'), 'DebtsModal');
export const loadSettingsModal = () =>
  loadModuleCached('SettingsModal', () => import('../components/settings/SettingsModal'), 'SettingsModal');
export const loadRecurringModal = () =>
  loadModuleCached('RecurringModal', () => import('../components/recurring/RecurringModal'), 'RecurringModal');
export const loadProfileModal = () =>
  loadModuleCached('ProfileModal', () => import('../components/profile/ProfileModal'), 'ProfileModal');
export const loadCustomizeAppModal = () =>
  loadModuleCached('CustomizeAppModal', () => import('../components/settings/CustomizeAppModal'), 'CustomizeAppModal');
export const loadCategoriesModal = () =>
  loadModuleCached('CategoriesModal', () => import('../components/categories/CategoriesModal'), 'CategoriesModal');
export const loadInvestmentCSVModal = () =>
  loadModuleCached('InvestmentCSVModal', () => import('../components/investments/InvestmentCSVModal'), 'InvestmentCSVModal');
export const loadSipManagerModal = () =>
  loadModuleCached('SipManagerModal', () => import('../components/investments/SipManagerModal'), 'SipManagerModal');
export const loadEncryptedBackupModal = () =>
  loadModuleCached('EncryptedBackupModal', () => import('../components/settings/EncryptedBackupModal'), 'EncryptedBackupModal');
export const loadBinModal = () =>
  loadModuleCached('BinModal', () => import('../components/settings/BinModal'), 'BinModal');
export const loadAnalysisExportModal = () =>
  loadModuleCached('AnalysisExportModal', () => import('../components/analytics/AnalysisExportModal'), 'AnalysisExportModal');
export const loadNetWorthModal = () =>
  loadModuleCached('NetWorthModal', () => import('../components/analytics/NetWorthModal'), 'NetWorthModal');
export const loadBulkActionsModal = () =>
  loadModuleCached('BulkActionsModal', () => import('../components/settings/BulkActionsModal'), 'BulkActionsModal');
export const loadLoansModal = () =>
  loadModuleCached('LoansModal', () => import('../components/loans/LoansModal'), 'LoansModal');
export const loadNotificationManagerModal = () =>
  loadModuleCached('NotificationManagerModal', () => import('../components/notifications/NotificationManagerModal'), 'NotificationManagerModal');
export const loadTradeExecutionModal = () =>
  loadModuleCached('TradeExecutionModal', () => import('../components/investments/TradeExecutionModal'), 'TradeExecutionModal');
export const loadMonthlyBudgetModal = () =>
  loadModuleCached('MonthlyBudgetModal', () => import('../components/budget/MonthlyBudgetModal'), 'MonthlyBudgetModal');
export const loadSpendIncomeCalendarModal = () =>
  loadModuleCached('SpendIncomeCalendarModal', () => import('../components/calendar/SpendIncomeCalendarModal'), 'SpendIncomeCalendarModal');
export const loadHtmlReportViewerModal = () =>
  loadModuleCached('HtmlReportViewerModal', () => import('../components/common/HtmlReportViewerModal'), 'HtmlReportViewerModal');

const TOOL_ID_ENTRY_MAP: Record<string, { key: string; load: ModuleImporter }> = {
  bank: { key: 'AccountsLedgerView', load: loadAccountsLedgerView },
  all_transactions: { key: 'AllTransactionsModal', load: loadAllTransactionsModal },
  investments: { key: 'InvestmentsPortfolioView', load: loadInvestmentsPortfolioView },
  net_worth: { key: 'NetWorthModal', load: loadNetWorthModal },
  analytics: { key: 'AnalyticsView', load: loadAnalyticsView },
  budget: { key: 'MonthlyBudgetModal', load: loadMonthlyBudgetModal },
  spend_calendar: { key: 'SpendIncomeCalendarModal', load: loadSpendIncomeCalendarModal },
  loans: { key: 'LoansModal', load: loadLoansModal },
  split_expenses: { key: 'SplitExpensesView', load: loadSplitExpensesView },
  debts: { key: 'DebtsLedgerView', load: loadDebtsLedgerView },
  recurring: { key: 'RecurringModal', load: loadRecurringModal },
  notifications: { key: 'NotificationManagerModal', load: loadNotificationManagerModal },
  bin: { key: 'BinModal', load: loadBinModal },
  bulk_actions: { key: 'BulkActionsModal', load: loadBulkActionsModal },
  help: { key: 'SettingsModal', load: loadSettingsModal },
  settings: { key: 'SettingsModal', load: loadSettingsModal },
};

// Ordered by likelihood of tap from Extended Tools & bottom nav
const IDLE_WARMUP_BATCHES: Array<Array<{ key: string; load: ModuleImporter }>> = [
  [
    { key: 'ExtendedToolsModal', load: loadExtendedToolsModal },
    { key: 'AllTransactionsModal', load: loadAllTransactionsModal },
    { key: 'SettingsModal', load: loadSettingsModal },
  ],
  [
    { key: 'MonthlyBudgetModal', load: loadMonthlyBudgetModal },
    { key: 'SpendIncomeCalendarModal', load: loadSpendIncomeCalendarModal },
    { key: 'LoansModal', load: loadLoansModal },
  ],
  [
    { key: 'RecurringModal', load: loadRecurringModal },
    { key: 'NotificationManagerModal', load: loadNotificationManagerModal },
    { key: 'BinModal', load: loadBinModal },
    { key: 'BulkActionsModal', load: loadBulkActionsModal },
  ],
  [
    { key: 'NetWorthModal', load: loadNetWorthModal },
    { key: 'AccountsLedgerView', load: loadAccountsLedgerView },
    { key: 'AnalyticsView', load: loadAnalyticsView },
  ],
  [
    { key: 'DebtsLedgerView', load: loadDebtsLedgerView },
    { key: 'SplitExpensesView', load: loadSplitExpensesView },
    { key: 'InvestmentsPortfolioView', load: loadInvestmentsPortfolioView },
  ],
  [
    { key: 'ProfileHubModal', load: loadProfileHubModal },
    { key: 'DebtsModal', load: loadDebtsModal },
    { key: 'ProfileModal', load: loadProfileModal },
    { key: 'CustomizeAppModal', load: loadCustomizeAppModal },
    { key: 'CategoriesModal', load: loadCategoriesModal },
  ],
  [
    { key: 'EncryptedBackupModal', load: loadEncryptedBackupModal },
    { key: 'AnalysisExportModal', load: loadAnalysisExportModal },
    { key: 'SipManagerModal', load: loadSipManagerModal },
    { key: 'InvestmentCSVModal', load: loadInvestmentCSVModal },
    { key: 'TradeExecutionModal', load: loadTradeExecutionModal },
    { key: 'HtmlReportViewerModal', load: loadHtmlReportViewerModal },
  ],
];

function safeLoad(key: string, load: ModuleImporter): void {
  if (promiseCache.has(key)) return;
  void load().catch(() => {});
}

export function preloadExtendedTools(): void {
  safeLoad('ExtendedToolsModal', loadExtendedToolsModal);
}

export function preloadToolById(toolId: string): void {
  const entry = TOOL_ID_ENTRY_MAP[toolId];
  if (entry) {
    safeLoad(entry.key, entry.load);
  }
}

function scheduleIdle(cb: () => void, timeout = 800): number {
  if (
    typeof window !== 'undefined' &&
    typeof (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback === 'function'
  ) {
    return (
      window as Window & { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number }
    ).requestIdleCallback(cb, { timeout });
  }
  return window.setTimeout(cb, 16);
}

let isQueueScheduled = false;
let isQueueCompleted = false;

/**
 * Warms all Extended Tools and view modules in compact idle batches so every
 * component resolves synchronously with zero Suspense/loading flash on tap.
 */
export function warmupExtendedToolChunks(): void {
  if (typeof window === 'undefined' || isQueueScheduled || isQueueCompleted) return;
  isQueueScheduled = true;

  let batchIdx = 0;
  const step = () => {
    while (
      batchIdx < IDLE_WARMUP_BATCHES.length &&
      IDLE_WARMUP_BATCHES[batchIdx].every((entry) => promiseCache.has(entry.key))
    ) {
      batchIdx++;
    }

    if (batchIdx >= IDLE_WARMUP_BATCHES.length) {
      isQueueCompleted = true;
      isQueueScheduled = false;
      notifyPreloadListeners();
      return;
    }

    const batch = IDLE_WARMUP_BATCHES[batchIdx++];
    for (let i = 0; i < batch.length; i++) {
      safeLoad(batch[i].key, batch[i].load);
    }

    window.setTimeout(() => {
      scheduleIdle(step, 800);
    }, 20);
  };

  scheduleIdle(step, 400);
}

let postLoadScheduled = false;

/**
 * Immediately prepares Extended Tools and its sub-tool chunks right after app
 * startup hydration & unlock.
 */
export function schedulePostLoadToolPreload(): void {
  if (typeof window === 'undefined' || postLoadScheduled) return;
  postLoadScheduled = true;

  window.setTimeout(() => {
    preloadExtendedTools();
    scheduleIdle(() => {
      warmupExtendedToolChunks();
    }, 400);
  }, 40);
}
