/**
 * FinSync - Personal Finance & Investment Tracker
 * Tagline: Log Split Track Analyse Grow
 * Fully offline-capable, responsive, and customizable.
 * Specialized for Indian Rupee (₹ / INR) notation and DD/MM/YYYY dates.
 */

import React, { Suspense, memo } from 'react';
import { AppProvider, useAppData, useAppNav, useAppUI, useAppActions } from './context/AppContext';
import type { ActiveTab } from './types';
import { normalizeNavigationTabs } from './utils/navigationPreference';
import { Header } from './components/layout/Header';
import { BottomNav } from './components/layout/BottomNav';
import { HomeView } from './views/HomeView';
import { ToastContainer } from './components/common/ToastContainer';
import { AppLockScreen } from './components/security/AppLockScreen';
import { ResetConfirmationDialog } from './components/settings/ResetConfirmationDialog';
import { canResetAndroidApp } from './services/androidAppReset';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts';
import { RetainedTabPanel } from './navigation/RetainedTabPanel';
import { NavigationProvider, useRegisterModal, useRegisterSubscreen } from './navigation/NavigationContext';
import { navigationManager } from './navigation/navigationManager';
import { hapticsService } from './services/hapticsService';
import { capacitorLifecycle } from './services/capacitorLifecycle';
import { observeNotificationActions } from './services/offlineNotificationEngine';
import { queueGroupNotificationNavigation } from './services/groupExpenseNotifications';
import { dismissChartTooltips, installChartTooltipInteraction } from './services/chartTooltipInteraction';
import { invitationInbox } from './services/invitationLinks';
import { TransactionModal } from './components/transactions/TransactionModal';
import { SearchModal } from './components/search/SearchModal';
import { ClaimExpenseModal } from './components/debts/ClaimExpenseModal';
import { OnboardingWelcomeModal } from './components/common/OnboardingWelcomeModal';
import { DuplicateEntriesModal } from './components/common/DuplicateEntriesModal';
import { LiveAppTourOverlay } from './components/common/LiveAppTourOverlay';
import { FileSpreadsheet } from 'lucide-react';
import { GroupExpenseProvider } from './context/GroupExpenseContext';
import {
  createCachedLazyComponent,
  isComponentReady,
  subscribeToolPreload,
  loadAccountsLedgerView,
  loadInvestmentsPortfolioView,
  loadAnalyticsView,
  loadDebtsLedgerView,
  loadSplitExpensesView,
  loadAllTransactionsModal,
  loadProfileHubModal,
  loadDebtsModal,
  loadSettingsModal,
  loadRecurringModal,
  loadProfileModal,
  loadCustomizeAppModal,
  loadCategoriesModal,
  loadInvestmentCSVModal,
  loadSipManagerModal,
  loadEncryptedBackupModal,
  loadBinModal,
  loadAnalysisExportModal,
  loadNetWorthModal,
  loadExtendedToolsModal,
  loadBulkActionsModal,
  loadLoansModal,
  loadNotificationManagerModal,
  loadTradeExecutionModal,
  loadMonthlyBudgetModal,
  loadSpendIncomeCalendarModal,
  loadHtmlReportViewerModal,
  schedulePostLoadToolPreload,
} from './utils/toolPreloader';

const AccountsLedgerView = createCachedLazyComponent(
  'AccountsLedgerView',
  loadAccountsLedgerView,
  'AccountsLedgerView'
);
const InvestmentsPortfolioView = createCachedLazyComponent(
  'InvestmentsPortfolioView',
  loadInvestmentsPortfolioView,
  'InvestmentsPortfolioView'
);
const AnalyticsView = createCachedLazyComponent(
  'AnalyticsView',
  loadAnalyticsView,
  'AnalyticsView'
);
const DebtsLedgerView = createCachedLazyComponent(
  'DebtsLedgerView',
  loadDebtsLedgerView,
  'DebtsLedgerView'
);
const SplitExpensesView = createCachedLazyComponent(
  'SplitExpensesView',
  loadSplitExpensesView,
  'SplitExpensesView'
);

const AllTransactionsModal = createCachedLazyComponent(
  'AllTransactionsModal',
  loadAllTransactionsModal,
  'AllTransactionsModal'
);
const ProfileHubModal = createCachedLazyComponent(
  'ProfileHubModal',
  loadProfileHubModal,
  'ProfileHubModal'
);
const DebtsModal = createCachedLazyComponent(
  'DebtsModal',
  loadDebtsModal,
  'DebtsModal'
);
const SettingsModal = createCachedLazyComponent(
  'SettingsModal',
  loadSettingsModal,
  'SettingsModal'
);
const RecurringModal = createCachedLazyComponent(
  'RecurringModal',
  loadRecurringModal,
  'RecurringModal'
);
const ProfileModal = createCachedLazyComponent(
  'ProfileModal',
  loadProfileModal,
  'ProfileModal'
);
const CustomizeAppModal = createCachedLazyComponent(
  'CustomizeAppModal',
  loadCustomizeAppModal,
  'CustomizeAppModal'
);
const CategoriesModal = createCachedLazyComponent(
  'CategoriesModal',
  loadCategoriesModal,
  'CategoriesModal'
);
const InvestmentCSVModal = createCachedLazyComponent(
  'InvestmentCSVModal',
  loadInvestmentCSVModal,
  'InvestmentCSVModal'
);
const SipManagerModal = createCachedLazyComponent(
  'SipManagerModal',
  loadSipManagerModal,
  'SipManagerModal'
);
const EncryptedBackupModal = createCachedLazyComponent(
  'EncryptedBackupModal',
  loadEncryptedBackupModal,
  'EncryptedBackupModal'
);
const BinModal = createCachedLazyComponent(
  'BinModal',
  loadBinModal,
  'BinModal'
);
const AnalysisExportModal = createCachedLazyComponent(
  'AnalysisExportModal',
  loadAnalysisExportModal,
  'AnalysisExportModal'
);
const NetWorthModal = createCachedLazyComponent<React.ComponentProps<any>>(
  'NetWorthModal',
  loadNetWorthModal,
  'NetWorthModal'
);
const ExtendedToolsModal = createCachedLazyComponent<{
  isOpen: boolean;
  isObscured?: boolean;
  onClose: () => void;
}>('ExtendedToolsModal', loadExtendedToolsModal, 'ExtendedToolsModal');
const BulkActionsModal = createCachedLazyComponent<{
  isOpen: boolean;
  onClose: () => void;
}>('BulkActionsModal', loadBulkActionsModal, 'BulkActionsModal');
const LoansModal = createCachedLazyComponent<{
  isOpen: boolean;
  onClose: () => void;
}>('LoansModal', loadLoansModal, 'LoansModal');
const NotificationManagerModal = createCachedLazyComponent<{
  isOpen: boolean;
  onClose: () => void;
}>('NotificationManagerModal', loadNotificationManagerModal, 'NotificationManagerModal');
const TradeExecutionModal = createCachedLazyComponent<React.ComponentProps<any>>(
  'TradeExecutionModal',
  loadTradeExecutionModal,
  'TradeExecutionModal'
);
const MonthlyBudgetModal = createCachedLazyComponent<{
  isOpen: boolean;
  onClose: () => void;
}>('MonthlyBudgetModal', loadMonthlyBudgetModal, 'MonthlyBudgetModal');
const SpendIncomeCalendarModal = createCachedLazyComponent<{
  isOpen: boolean;
  onClose: () => void;
}>('SpendIncomeCalendarModal', loadSpendIncomeCalendarModal, 'SpendIncomeCalendarModal');
const HtmlReportViewerModal = createCachedLazyComponent(
  'HtmlReportViewerModal',
  loadHtmlReportViewerModal,
  'HtmlReportViewerModal'
);

const MemoHomeView = memo(HomeView);
const MemoAccountsLedgerView = memo(AccountsLedgerView);
const MemoInvestmentsPortfolioView = memo(InvestmentsPortfolioView);
const MemoAnalyticsView = memo(AnalyticsView);
const MemoDebtsLedgerView = memo(DebtsLedgerView);
const MemoSplitExpensesView = memo(SplitExpensesView);

const ModalSuspenseFallback: React.FC = () => (
  <div className="fixed inset-0 z-[70] bg-slate-50/95 dark:bg-slate-950/95 flex flex-col items-center justify-center gap-3 pointer-events-auto">
    <div className="w-8 h-8 rounded-full border-3 border-emerald-500/25 border-t-emerald-600 animate-spin" />
    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Opening tool...</span>
  </div>
);

const ViewSuspenseFallback: React.FC = () => (
  <div className="w-full min-h-[55vh] flex flex-col items-center justify-center gap-3">
    <div className="w-7 h-7 rounded-full border-3 border-emerald-500/25 border-t-emerald-600 animate-spin" />
    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Loading view...</span>
  </div>
);

const MainContent: React.FC = () => {
  const {
    activeTab,
    selectedAccountId,
    selectedHoldingId,
    drilldownCategory,
    selectedDebtId,
    selectedGroupId,
  } = useAppNav();
  const { settings, isStorageHydrated } = useAppData();
  const { setActiveTab, isFeatureUnlocked } = useAppActions();
  const invitationRevision = React.useSyncExternalStore(invitationInbox.subscribe, invitationInbox.getRoutingSnapshot);
  const canOpenGroupExpenses = isFeatureUnlocked('split_expenses');

  React.useEffect(() => {
    if (isStorageHydrated && canOpenGroupExpenses && invitationInbox.getSnapshot()) {
      setActiveTab('split_expenses');
    }
  }, [isStorageHydrated, invitationRevision, canOpenGroupExpenses, setActiveTab]);

  React.useEffect(() => {
    // Request persistent storage on mount to prevent Android WebView storage eviction on Play Store updates / low memory
    if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().then((persisted) => {
        console.log(`[Storage Persistence] Persistent storage granted: ${persisted}`);
      }).catch((err) => {
        console.warn('[Storage Persistence] Error requesting persistence:', err);
      });
    }
  }, []);
  const [visitedTabs, setVisitedTabs] = React.useState<Set<ActiveTab>>(
    () => new Set<ActiveTab>(['home'])
  );
  const [slideDirection, setSlideDirection] = React.useState<'left' | 'right' | null>(null);

  // Auto-clear swipe transition class after swipe animation completes
  React.useEffect(() => {
    if (slideDirection) {
      const timer = setTimeout(() => setSlideDirection(null), 250);
      return () => clearTimeout(timer);
    }
  }, [slideDirection]);

  const isTabUnlocked = React.useCallback(
    (tabKey: ActiveTab): boolean => {
      if (tabKey === 'home') return true;
      if (tabKey === 'analytics') return isFeatureUnlocked('analytics');
      if (tabKey === 'accounts') return isFeatureUnlocked('accounts');
      if (tabKey === 'investments') return isFeatureUnlocked('investments');
      if (tabKey === 'debts') return isFeatureUnlocked('debts');
      if (tabKey === 'split_expenses') return isFeatureUnlocked('split_expenses');
      return true;
    },
    [isFeatureUnlocked]
  );

  // Touch tracking for ultra smooth bottom navigation swipe
  const touchStartRef = React.useRef<{
    x: number;
    y: number;
    time: number;
    valid: boolean;
  } | null>(null);

  const handleTouchStart = (e: React.TouchEvent) => {
    // Only allow swipe tab navigation when on root level of tabs
    if (
      selectedAccountId !== null ||
      selectedHoldingId !== null ||
      drilldownCategory !== null ||
      selectedDebtId !== null ||
      selectedGroupId !== null ||
      navigationManager.getActiveOverlaysCount() > 0 ||
      navigationManager.getActiveSubscreensCount() > 0
    ) {
      touchStartRef.current = null;
      return;
    }

    const target = e.target as HTMLElement | null;
    if (target) {
      if (
        target.closest(
          'input, textarea, select, button, [role="button"], [role="slider"], .recharts-wrapper, .recharts-surface, .overflow-x-auto, .overflow-x-scroll, [data-swipe-ignore]'
        )
      ) {
        touchStartRef.current = null;
        return;
      }
    }

    const touch = e.touches[0];
    touchStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
      valid: true,
    };
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!touchStartRef.current || !touchStartRef.current.valid) return;
    const touch = e.touches[0];
    const deltaX = touch.clientX - touchStartRef.current.x;
    const deltaY = touch.clientY - touchStartRef.current.y;

    // If vertical scroll exceeds horizontal, cancel swipe to maintain buttery native scroll
    if (Math.abs(deltaY) > 20 && Math.abs(deltaY) > Math.abs(deltaX)) {
      touchStartRef.current.valid = false;
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current || !touchStartRef.current.valid) {
      touchStartRef.current = null;
      return;
    }

    const touch = e.changedTouches[0];
    const deltaX = touch.clientX - touchStartRef.current.x;
    const deltaY = touch.clientY - touchStartRef.current.y;
    const elapsed = Date.now() - touchStartRef.current.time;
    touchStartRef.current = null;

    const velocity = Math.abs(deltaX) / (elapsed || 1);
    const isHorizontalSwipe =
      (Math.abs(deltaX) >= 45 || (Math.abs(deltaX) >= 30 && velocity > 0.3)) &&
      Math.abs(deltaX) > Math.abs(deltaY) * 1.4 &&
      elapsed < 600;

    if (!isHorizontalSwipe) return;

    // Navigation tab order: Home <-> Banks (Accounts) <-> Investments <-> Analytics
    const baseTabs: ActiveTab[] = normalizeNavigationTabs(settings.navigationTabs);
    const activeNavTabs = baseTabs.filter(isTabUnlocked);

    const currentIndex = activeNavTabs.indexOf(activeTab);
    if (currentIndex === -1) return;

    if (deltaX < 0) {
      // Swiped left -> navigate forward to next tab
      if (currentIndex < activeNavTabs.length - 1) {
        const nextTab = activeNavTabs[currentIndex + 1];
        setSlideDirection('left');
        hapticsService.impactLight();
        setActiveTab(nextTab);
      }
    } else {
      // Swiped right -> navigate back to previous tab
      if (currentIndex > 0) {
        const prevTab = activeNavTabs[currentIndex - 1];
        setSlideDirection('right');
        hapticsService.impactLight();
        setActiveTab(prevTab);
      }
    }
  };

  React.useEffect(() => {
    // If current tab is locked by user, immediately switch to home dashboard
    if (activeTab === 'analytics' && !isFeatureUnlocked('analytics')) {
      setActiveTab('home');
    } else if (activeTab === 'accounts' && !isFeatureUnlocked('accounts')) {
      setActiveTab('home');
    } else if (activeTab === 'investments' && !isFeatureUnlocked('investments')) {
      setActiveTab('home');
    } else if (activeTab === 'debts' && !isFeatureUnlocked('debts')) {
      setActiveTab('home');
    } else if (activeTab === 'split_expenses' && !isFeatureUnlocked('split_expenses')) {
      setActiveTab('home');
    }
  }, [activeTab, isFeatureUnlocked, setActiveTab]);

  React.useEffect(() => {
    setVisitedTabs((prev) => {
      if (prev.has(activeTab)) return prev;
      const next = new Set(prev);
      next.add(activeTab);
      return next;
    });
  }, [activeTab]);

  const prevTabRef = React.useRef<ActiveTab>(activeTab);
  React.useLayoutEffect(() => {
    if (prevTabRef.current !== activeTab) {
      navigationManager.setCurrentScreen(activeTab);
      if (navigationManager.isPopping()) {
        navigationManager.restoreTabScroll(activeTab);
      } else {
        const top =
          window.scrollY ||
          document.documentElement.scrollTop ||
          document.body.scrollTop ||
          0;
        if (top > 0) {
          // Forward navigation opens from top
          window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
          document.documentElement.scrollTop = 0;
          document.body.scrollTop = 0;
        }
      }
      navigationManager.endTransition();
      prevTabRef.current = activeTab;
    }
  }, [activeTab]);

  const slideAnimClass =
    slideDirection === 'left'
      ? 'animate-in fade-in slide-in-from-right-3 duration-200'
      : slideDirection === 'right'
      ? 'animate-in fade-in slide-in-from-left-3 duration-200'
      : '';

  return (
    <main
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      className="w-full max-w-6xl mx-auto px-3 sm:px-6 px-safe pt-1 pb-nav-clearance touch-pan-y min-h-screen"
    >
      {visitedTabs.has('home') && (
        <div
          className={activeTab === 'home' ? slideAnimClass : ''}
          style={{ display: activeTab === 'home' ? 'block' : 'none' }}
        >
          <MemoHomeView />
        </div>
      )}
      <Suspense fallback={<ViewSuspenseFallback />}>
        {visitedTabs.has('analytics') && isFeatureUnlocked('analytics') && (
          <div
            className={activeTab === 'analytics' ? slideAnimClass : ''}
            style={{ display: activeTab === 'analytics' ? 'block' : 'none' }}
          >
            <MemoAnalyticsView />
          </div>
        )}
        {visitedTabs.has('accounts') && isFeatureUnlocked('accounts') && (
          <div
            className={activeTab === 'accounts' ? slideAnimClass : ''}
            style={{ display: activeTab === 'accounts' ? 'block' : 'none' }}
          >
            <MemoAccountsLedgerView />
          </div>
        )}
        {visitedTabs.has('investments') && isFeatureUnlocked('investments') && (
          <div
            className={activeTab === 'investments' ? slideAnimClass : ''}
            style={{ display: activeTab === 'investments' ? 'block' : 'none' }}
          >
            <MemoInvestmentsPortfolioView />
          </div>
        )}
        {visitedTabs.has('debts') && isFeatureUnlocked('debts') && (
          <div
            className={activeTab === 'debts' ? slideAnimClass : ''}
            style={{ display: activeTab === 'debts' ? 'block' : 'none' }}
          >
            <MemoDebtsLedgerView />
          </div>
        )}
        {isFeatureUnlocked('split_expenses') && (
          <RetainedTabPanel
            active={activeTab === 'split_expenses'}
            visited={visitedTabs.has('split_expenses')}
            activeClassName={slideAnimClass}>
            <MemoSplitExpensesView />
          </RetainedTabPanel>
        )}
        {visitedTabs.has('net_worth') && (
          <div
            className={activeTab === 'net_worth' ? slideAnimClass : ''}
            style={{ display: activeTab === 'net_worth' ? 'block' : 'none' }}
          >
            <div className="py-4 pb-safe">
              <NetWorthModal isOpen={activeTab === 'net_worth'} onClose={() => setActiveTab('home')} embedded />
            </div>
          </div>
        )}
      </Suspense>
    </main>
  );
};

const GlobalModals: React.FC = () => {
  const {
    isTransactionModalOpen,
    isSearchModalOpen,
    isAllTransactionsModalOpen,
    isProfileHubOpen,
    isDebtsModalOpen,
    isSettingsModalOpen,
    isRecurringModalOpen,
    isProfileModalOpen,
    isCustomizeModalOpen,
    isCategoriesModalOpen,
    isInvestmentCSVModalOpen,
    isSipManagerOpen,
    isBackupModalOpen,
    isBinOpen,
    isAnalysisExportModalOpen,
    isTradeModalOpen,
    tradeModalInitialType,
    tradeModalInitialHoldingId,
    tradeModalInitialAction,
    isExtendedToolsOpen,
    isLoansModalOpen,
    isNotificationsModalOpen,
    isNetWorthModalOpen,
    isBulkActionsModalOpen,
    isBudgetModalOpen,
    isCalendarModalOpen,
    isHtmlReportViewerOpen,
    pendingCsvDuplicates,
    isImportingCSV,
  } = useAppUI();

  const {
    setIsSearchModalOpen,
    setIsAllTransactionsModalOpen,
    setIsProfileHubOpen,
    setIsDebtsModalOpen,
    setIsSettingsModalOpen,
    setIsRecurringModalOpen,
    setIsProfileModalOpen,
    setIsCustomizeModalOpen,
    setIsCategoriesModalOpen,
    setIsInvestmentCSVModalOpen,
    setIsSipManagerOpen,
    setIsBackupModalOpen,
    setIsBinOpen,
    setIsAnalysisExportModalOpen,
    setIsTradeModalOpen,
    setIsExtendedToolsOpen,
    setIsLoansModalOpen,
    setIsNotificationsModalOpen,
    setIsNetWorthModalOpen,
    setIsBulkActionsModalOpen,
    setIsBudgetModalOpen,
    setIsCalendarModalOpen,
    closeHtmlReportViewer,
    setPendingCsvDuplicates,
    handleConfirmSkipDuplicates,
    handleConfirmImportAll,
  } = useAppActions();

  const KEEP_ALIVE_TOOL_QUEUE: ReadonlyArray<{ toolKey: string; chunkKey: string }> = React.useMemo(
    () => [
      { toolKey: 'extended_tools', chunkKey: 'ExtendedToolsModal' },
      { toolKey: 'all_transactions', chunkKey: 'AllTransactionsModal' },
      { toolKey: 'settings', chunkKey: 'SettingsModal' },
      { toolKey: 'budget', chunkKey: 'MonthlyBudgetModal' },
      { toolKey: 'spend_calendar', chunkKey: 'SpendIncomeCalendarModal' },
      { toolKey: 'loans', chunkKey: 'LoansModal' },
      { toolKey: 'notifications', chunkKey: 'NotificationManagerModal' },
      { toolKey: 'recurring', chunkKey: 'RecurringModal' },
      { toolKey: 'bin', chunkKey: 'BinModal' },
      { toolKey: 'bulk_actions', chunkKey: 'BulkActionsModal' },
      { toolKey: 'net_worth', chunkKey: 'NetWorthModal' },
    ],
    []
  );

  const [warmedTools, setWarmedTools] = React.useState<Set<string>>(() => new Set());
  const warmedToolsRef = React.useRef(warmedTools);
  warmedToolsRef.current = warmedTools;

  // Mark tools as warmed immediately when opened so they stay mounted in cache on close
  React.useEffect(() => {
    const activeKeys: string[] = [];
    if (isExtendedToolsOpen) activeKeys.push('extended_tools');
    if (isAllTransactionsModalOpen) activeKeys.push('all_transactions');
    if (isSettingsModalOpen) activeKeys.push('settings');
    if (isBudgetModalOpen) activeKeys.push('budget');
    if (isCalendarModalOpen) activeKeys.push('spend_calendar');
    if (isLoansModalOpen) activeKeys.push('loans');
    if (isNotificationsModalOpen) activeKeys.push('notifications');
    if (isRecurringModalOpen) activeKeys.push('recurring');
    if (isBinOpen) activeKeys.push('bin');
    if (isBulkActionsModalOpen) activeKeys.push('bulk_actions');
    if (isNetWorthModalOpen) activeKeys.push('net_worth');

    if (activeKeys.length === 0) return;
    setWarmedTools((prev) => {
      if (activeKeys.every((k) => prev.has(k))) return prev;
      const next = new Set(prev);
      activeKeys.forEach((k) => next.add(k));
      return next;
    });
  }, [
    isExtendedToolsOpen,
    isAllTransactionsModalOpen,
    isSettingsModalOpen,
    isBudgetModalOpen,
    isCalendarModalOpen,
    isLoansModalOpen,
    isNotificationsModalOpen,
    isRecurringModalOpen,
    isBinOpen,
    isBulkActionsModalOpen,
    isNetWorthModalOpen,
  ]);

  // Background idle keep-alive pre-mounting: once a chunk finishes loading into resolvedComponentCache,
  // mount its hidden DOM shell one tool per idle slot so opening ANY tool is an instant CSS toggle (0ms).
  React.useEffect(() => {
    let cancelled = false;
    let timerId: number | undefined;

    const warmNextReadyTool = () => {
      if (cancelled) return;
      const currentWarmed = warmedToolsRef.current;
      const readyUnwarmed = KEEP_ALIVE_TOOL_QUEUE.filter(
        (item) => !currentWarmed.has(item.toolKey) && isComponentReady(item.chunkKey)
      );
      if (readyUnwarmed.length === 0) return;

      const nextReady = readyUnwarmed[0];
      setWarmedTools((prev) => {
        if (prev.has(nextReady.toolKey)) return prev;
        const next = new Set(prev);
        next.add(nextReady.toolKey);
        return next;
      });

      if (readyUnwarmed.length > 1) {
        timerId = window.setTimeout(scheduleNext, 35);
      }
    };

    const scheduleNext = () => {
      if (cancelled) return;
      const currentWarmed = warmedToolsRef.current;
      if (KEEP_ALIVE_TOOL_QUEUE.every((item) => currentWarmed.has(item.toolKey))) {
        return;
      }
      if (
        typeof (
          window as Window & {
            requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
          }
        ).requestIdleCallback === 'function'
      ) {
        (
          window as Window & {
            requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number;
          }
        ).requestIdleCallback(() => warmNextReadyTool(), { timeout: 600 });
      } else {
        timerId = window.setTimeout(warmNextReadyTool, 35);
      }
    };

    const unsubscribe = subscribeToolPreload(() => {
      scheduleNext();
    });

    scheduleNext();

    return () => {
      cancelled = true;
      unsubscribe();
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, [KEEP_ALIVE_TOOL_QUEUE]);

  const isToolOverlayActiveAboveTools =
    isAllTransactionsModalOpen ||
    isSettingsModalOpen ||
    isBinOpen ||
    isNetWorthModalOpen ||
    isLoansModalOpen ||
    isNotificationsModalOpen ||
    isBudgetModalOpen ||
    isCalendarModalOpen ||
    isRecurringModalOpen ||
    isBulkActionsModalOpen ||
    isProfileHubOpen ||
    isAnalysisExportModalOpen ||
    isDebtsModalOpen ||
    isCategoriesModalOpen ||
    isBackupModalOpen ||
    isCustomizeModalOpen ||
    isProfileModalOpen ||
    isHtmlReportViewerOpen;

  React.useEffect(() => {
    dismissChartTooltips();
  }, [
    isTransactionModalOpen,
    isSearchModalOpen,
    isAllTransactionsModalOpen,
    isProfileHubOpen,
    isDebtsModalOpen,
    isSettingsModalOpen,
    isRecurringModalOpen,
    isProfileModalOpen,
    isCustomizeModalOpen,
    isCategoriesModalOpen,
    isInvestmentCSVModalOpen,
    isSipManagerOpen,
    isBackupModalOpen,
    isBinOpen,
    isAnalysisExportModalOpen,
    isTradeModalOpen,
    isExtendedToolsOpen,
    isLoansModalOpen,
    isNotificationsModalOpen,
    isNetWorthModalOpen,
    isBulkActionsModalOpen,
    isBudgetModalOpen,
    isCalendarModalOpen,
    isHtmlReportViewerOpen,
    pendingCsvDuplicates,
    isImportingCSV,
  ]);

  // Register modal & full-screen view handlers (TransactionModal registers 'transaction_modal' internally)
  useRegisterModal(isHtmlReportViewerOpen, 'html_report_viewer', 'HTML Report Viewer', closeHtmlReportViewer);
  useRegisterModal(isSearchModalOpen, 'search', 'Search & Quick Actions', () => setIsSearchModalOpen(false));
  useRegisterSubscreen(isAllTransactionsModalOpen, 'all_transactions', 'All Transactions', () => setIsAllTransactionsModalOpen(false));
  useRegisterSubscreen(isProfileHubOpen, 'profile_hub', 'Profile Hub', () => setIsProfileHubOpen(false));
  useRegisterModal(isDebtsModalOpen, 'debts', 'Debts & IOUs', () => setIsDebtsModalOpen(false));
  useRegisterSubscreen(isSettingsModalOpen, 'settings', 'Settings', () => setIsSettingsModalOpen(false));
  useRegisterModal(isRecurringModalOpen, 'recurring', 'Recurring Automation', () => setIsRecurringModalOpen(false));
  useRegisterModal(isProfileModalOpen, 'profile', 'Edit Profile', () => setIsProfileModalOpen(false));
  useRegisterModal(isCustomizeModalOpen, 'customize', 'Customize Dashboard', () => setIsCustomizeModalOpen(false));
  useRegisterModal(isCategoriesModalOpen, 'categories', 'Manage Categories', () => setIsCategoriesModalOpen(false));
  useRegisterModal(isInvestmentCSVModalOpen, 'investment_csv', 'Investment CSV Importer', () => setIsInvestmentCSVModalOpen(false));
  useRegisterModal(isSipManagerOpen, 'sip_manager', 'SIP Manager', () => setIsSipManagerOpen(false));
  useRegisterModal(isBackupModalOpen, 'backup', 'Backup & Cloud Sync', () => setIsBackupModalOpen(false));
  useRegisterSubscreen(isBinOpen, 'bin', 'Recycle Bin', () => setIsBinOpen(false));
  useRegisterSubscreen(isAnalysisExportModalOpen, 'analysis_export', 'Export Analysis Dossier', () => setIsAnalysisExportModalOpen(false));
  useRegisterSubscreen(isNetWorthModalOpen, 'net_worth', 'Net Worth Balance Sheet', () => setIsNetWorthModalOpen(false));
  useRegisterModal(isBulkActionsModalOpen, 'bulk_actions', 'Bulk History', () => setIsBulkActionsModalOpen(false));
  useRegisterSubscreen(isBudgetModalOpen, 'budget', 'Monthly Budget', () => setIsBudgetModalOpen(false));
  useRegisterSubscreen(isCalendarModalOpen, 'spend_calendar', 'Spend & Income Calendar', () => setIsCalendarModalOpen(false));
  useRegisterSubscreen(isLoansModalOpen, 'loans', 'Loans & EMI Manager', () => setIsLoansModalOpen(false));
  useRegisterSubscreen(isNotificationsModalOpen, 'notifications', 'Notifications', () => setIsNotificationsModalOpen(false));
  useRegisterModal(isTradeModalOpen, 'trade', 'Trade Execution Desk', () => setIsTradeModalOpen(false));
  useRegisterSubscreen(isExtendedToolsOpen, 'extended_tools', 'Extended Tools Matrix', () => setIsExtendedToolsOpen(false));

  return (
    <>
      {isTransactionModalOpen && <TransactionModal />}
      {isSearchModalOpen && <SearchModal />}
      <ClaimExpenseModal />
      <Suspense fallback={<ModalSuspenseFallback />}>
        {(isAllTransactionsModalOpen || warmedTools.has('all_transactions')) && <AllTransactionsModal />}
        {isProfileHubOpen && <ProfileHubModal />}
        {isDebtsModalOpen && <DebtsModal />}
        {(isSettingsModalOpen || warmedTools.has('settings')) && <SettingsModal />}
        {(isRecurringModalOpen || warmedTools.has('recurring')) && <RecurringModal />}
        {isProfileModalOpen && <ProfileModal />}
        {isCustomizeModalOpen && <CustomizeAppModal />}
        {isCategoriesModalOpen && <CategoriesModal />}
        {isInvestmentCSVModalOpen && <InvestmentCSVModal />}
        {isSipManagerOpen && <SipManagerModal />}
        {isBackupModalOpen && <EncryptedBackupModal />}
        {(isBinOpen || warmedTools.has('bin')) && <BinModal />}
        {isAnalysisExportModalOpen && <AnalysisExportModal />}
        {(isNetWorthModalOpen || warmedTools.has('net_worth')) && (
          <NetWorthModal
            isOpen={isNetWorthModalOpen}
            onClose={() => setIsNetWorthModalOpen(false)}
          />
        )}
        {(isBulkActionsModalOpen || warmedTools.has('bulk_actions')) && (
          <BulkActionsModal
            isOpen={isBulkActionsModalOpen}
            onClose={() => setIsBulkActionsModalOpen(false)}
          />
        )}
        {(isExtendedToolsOpen || warmedTools.has('extended_tools')) && (
          <ExtendedToolsModal
            isOpen={isExtendedToolsOpen}
            isObscured={isToolOverlayActiveAboveTools}
            onClose={() => setIsExtendedToolsOpen(false)}
          />
        )}
        {(isLoansModalOpen || warmedTools.has('loans')) && (
          <LoansModal
            isOpen={isLoansModalOpen}
            onClose={() => setIsLoansModalOpen(false)}
          />
        )}
        {(isNotificationsModalOpen || warmedTools.has('notifications')) && (
          <NotificationManagerModal
            isOpen={isNotificationsModalOpen}
            onClose={() => setIsNotificationsModalOpen(false)}
          />
        )}
        {isTradeModalOpen && (
          <TradeExecutionModal
            isOpen={isTradeModalOpen}
            onClose={() => setIsTradeModalOpen(false)}
            initialAssetType={tradeModalInitialType}
            initialHoldingId={tradeModalInitialHoldingId}
            initialAction={tradeModalInitialAction}
          />
        )}
        {(isBudgetModalOpen || warmedTools.has('budget')) && (
          <MonthlyBudgetModal
            isOpen={isBudgetModalOpen}
            onClose={() => setIsBudgetModalOpen(false)}
          />
        )}
        {(isCalendarModalOpen || warmedTools.has('spend_calendar')) && (
          <SpendIncomeCalendarModal
            isOpen={isCalendarModalOpen}
            onClose={() => setIsCalendarModalOpen(false)}
          />
        )}
        {isHtmlReportViewerOpen && <HtmlReportViewerModal />}
      </Suspense>
      {pendingCsvDuplicates && pendingCsvDuplicates.length > 0 && (
        <DuplicateEntriesModal
          isOpen={Boolean(pendingCsvDuplicates && pendingCsvDuplicates.length > 0)}
          duplicates={pendingCsvDuplicates}
          onClose={() => setPendingCsvDuplicates(null)}
          onSkipDuplicates={handleConfirmSkipDuplicates}
          onImportAll={handleConfirmImportAll}
        />
      )}
      {isImportingCSV && (
        <div className="fixed inset-0 z-[160] flex flex-col items-center justify-center bg-slate-950/80 backdrop-blur-md p-6 text-white text-center animate-in fade-in duration-200">
          <div className="relative w-20 h-20 mb-5 flex items-center justify-center">
            <div className="absolute inset-0 rounded-3xl border-4 border-emerald-500/20 border-t-emerald-500 animate-spin" />
            <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center shadow-lg shadow-emerald-500/20">
              <FileSpreadsheet className="w-6 h-6 animate-pulse" />
            </div>
          </div>
          <h3 className="text-base sm:text-lg font-black tracking-tight text-white">
            Importing CSV Transactions...
          </h3>
          <p className="text-xs text-slate-400 mt-1 max-w-xs leading-relaxed font-medium">
            Parsing ledger rows, checking duplicates & recalculating account passbooks.
          </p>
        </div>
      )}
      <ToastContainer />
    </>
  );
};

const AppShell: React.FC = () => {
  const { isAppLocked, settings, isStorageHydrated, storageRecoveryIssue, storageRecoverySettings, googleUser } = useAppData();
  const [isRecoveryResetOpen, setIsRecoveryResetOpen] = React.useState(false);
  const {
    openTransactionModal, setActiveTab, setIsRecurringModalOpen, setIsLoansModalOpen,
    setIsDebtsModalOpen, openBudgetModal, openCalendarModal,
  } = useAppActions();
  useGlobalShortcuts();
  React.useEffect(installChartTooltipInteraction, []);

  React.useEffect(() => {
    if (!isStorageHydrated || isAppLocked || storageRecoveryIssue) return;
    return observeNotificationActions(googleUser?.uid ?? null, action => {
      switch (action.actionType) {
        case 'add_expense': openTransactionModal('expense', undefined, { autofocusAmount: true }); break;
        case 'view_portfolio': setActiveTab('investments'); break;
        case 'view_recurring': setIsRecurringModalOpen(true); break;
        case 'view_loans': setIsLoansModalOpen(true); break;
        case 'view_debts': setIsDebtsModalOpen(true); break;
        case 'view_analytics': setActiveTab('analytics'); break;
        case 'view_budget': openBudgetModal(); break;
        case 'view_calendar': openCalendarModal(); break;
        case 'view_group':
          if (googleUser?.uid && action.groupId) {
            queueGroupNotificationNavigation(googleUser.uid, action.groupId, action.expenseIds ?? []);
            setActiveTab('split_expenses');
          }
          break;
      }
    });
  }, [isStorageHydrated, isAppLocked, storageRecoveryIssue, googleUser?.uid, openTransactionModal, setActiveTab,
    setIsRecurringModalOpen, setIsLoansModalOpen, setIsDebtsModalOpen, openBudgetModal, openCalendarModal]);

  const [isOnboardingOpen, setIsOnboardingOpen] = React.useState<boolean>(false);

  React.useEffect(() => {
    // Retire only the old unsaved transaction draft. Personal ledger recovery is separate.
    try {
      localStorage.removeItem('finsync_draft_transaction');
    } catch {
      // Storage can be unavailable in a restricted WebView.
    }
    capacitorLifecycle.init({
      onHardwareBack: () => { navigationManager.handleHardwareBack(); },
    });
  }, []);

  // Prepare Extended Tools & tool chunks right after app finishes loading and is unlocked
  React.useEffect(() => {
    if (isStorageHydrated && !isAppLocked) {
      schedulePostLoadToolPreload();
    }
  }, [isStorageHydrated, isAppLocked]);

  // Evaluate and sync onboarding state once storage has finished hydrating
  React.useEffect(() => {
    if (!isStorageHydrated) return;
    const isCompletedSettings = Boolean(settings?.hasCompletedOnboarding);

    if (isCompletedSettings) {
      try {
        localStorage.setItem('finsync_onboarding_completed', 'true');
      } catch {}
      setIsOnboardingOpen(false);
    } else {
      // A stale pre-durable-save flag must not bypass setup after an
      // interrupted or failed initialization.
      try { localStorage.removeItem('finsync_onboarding_completed'); } catch {}
      setIsOnboardingOpen(true);
    }
  }, [isStorageHydrated, settings?.hasCompletedOnboarding]);

  if (!isStorageHydrated || isRecoveryResetOpen) {
    return (
      <main className="min-h-screen grid place-items-center px-6 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white">
        <div className="max-w-sm space-y-4 text-center">
          <p role={storageRecoveryIssue ? 'alert' : 'status'}>{storageRecoveryIssue ?? 'Loading the local ledger…'}</p>
          {storageRecoveryIssue && (
            <>
              <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                Resolve the reported issue and retry recovery to keep the data stored on this device.
              </p>
            </>
          )}
          <div className="flex flex-wrap justify-center gap-2">
            {storageRecoveryIssue && (
              <button type="button" onClick={() => window.location.reload()}
                className="rounded-xl bg-emerald-600 px-4 py-2.5 font-semibold text-white">
                Retry Recovery
              </button>
            )}
            {canResetAndroidApp() && storageRecoverySettings && (
              <button type="button" onClick={() => setIsRecoveryResetOpen(true)}
                className="rounded-xl bg-rose-600 px-4 py-2.5 font-semibold text-white">
                Reset to Zero
              </button>
            )}
          </div>
          {isRecoveryResetOpen && storageRecoverySettings && (
            <ResetConfirmationDialog settings={storageRecoverySettings} onCancel={() => setIsRecoveryResetOpen(false)} />
          )}
        </div>
      </main>
    );
  }

  if (isAppLocked) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white flex flex-col font-sans selection:bg-emerald-500 selection:text-white">
        <AppLockScreen />
        <ToastContainer />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col font-sans selection:bg-emerald-500 selection:text-white">
      <Header />
      <div className="flex-1 w-full">
        <MainContent />
      </div>
      <BottomNav />

      {/* Global Modals & Notifications */}
      <GlobalModals />

      {/* Live Interactive Guided App Tour */}
      <LiveAppTourOverlay />

      {/* New Install Onboarding Welcome Modal */}
      {isOnboardingOpen && (
        <OnboardingWelcomeModal
          isOpen={isOnboardingOpen}
          onComplete={() => setIsOnboardingOpen(false)}
        />
      )}
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary fallbackTitle="FinSync App Recovery">
      <AppProvider>
        <GroupExpenseProvider>
          <NavigationProvider>
            <AppShell />
          </NavigationProvider>
        </GroupExpenseProvider>
      </AppProvider>
    </ErrorBoundary>
  );
}
