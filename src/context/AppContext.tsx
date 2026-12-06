import React, { createContext, useContext, useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { clearResetMonthlyBudgets } from '../utils/resetToZeroState';
import {
  EMPTY_MONTHLY_BUDGETS, finishBudgetMigration, normalizeMonthlyBudgets, readLegacyBudgetSource,
  restoredMonthlyBudgets, startupMonthlyBudgets, updateMonthlyBudget,
  type MonthlyBudgets, type MonthlyBudgetUpdate,
} from '../utils/monthlyBudgetState';
import { flushSync } from 'react-dom';
import {
  getFreshInstallData,
  INITIAL_HOLDINGS,
  INITIAL_TRANSACTIONS,
} from '../data/seedData';
import {
  Account,
  AppSettings,
  AppTheme,
  Category,
  Debt,
  DebtRepayment,
  ExpenseGroup,
  GroupExpense,
  GroupExpenseSplit,
  InvestmentHolding,
  InvestmentTransaction,
  PassbookRow,
  RecurringTransaction,
  SipSchedule,
  SipExecutionRecord,
  Transaction,
  TransactionType,
  UserProfile,
  ActiveTab,
  AppFeatureId,
  DemergedStockAllocation,
  BinItem,
  BinItemType,
  Loan,
  AccountAdjustment,
  BulkAction,
  BulkActionStatus,
  BulkActionType,
  HtmlReportPayload,
  ModeBRemovedGroupTombstone,
  DeletedGroupTombstoneRecord,
  GroupSettlementLocalLink,
} from '../types';
import type { GroupDeletionMode, GroupTombstoneRecord } from '../groupExpenseRepository/domain';
import { archiveClosedGroupHistory } from '../utils/closedGroupHistory';
import { getGlobalGroupRepository } from '../groupExpenseRepository/indexedDbRepository';
import { generateHistoricalEmiCatchup } from '../utils/loanAmortizationEngine';
import {
  evaluateOfflineReminders, syncAllNativeScheduledReminders, NOTIFICATION_SETTINGS_CHANGED,
  notifyAutoAdjustmentResult, setNotificationAccountUid, type AdjustmentReviewNotice,
} from '../services/offlineNotificationEngine';
import { setGroupExpenseNotificationAccountUid } from '../services/groupExpenseNotifications';
import { dismissChartTooltips } from '../services/chartTooltipInteraction';
import {
  beginCloudBackupListRequest,
  markCloudBackupListFailed,
  reconcileAvailableCloudBackups,
  recordDeletedCloudBackup,
  recordSuccessfulCloudBackup,
} from '../services/cloudBackupStatus';
import { getStepsForTrack, LiveTourTrackId } from '../config/liveTourSteps';
import { exportToStrictCSV, parseStrictCSV, recalculateBalances, DuplicateEntryItem, CSVParseResult } from '../utils/csvEngine';
import {
  downloadCSVFile,
  exportMutualFundsCSV,
  exportStocksCSV,
  importMutualFundsCSV,
  importStocksCSV,
} from '../utils/investmentCsvEngine';
import { formatINR, formatDate, parseDate, toInputDate, formatDayOrdinal, advanceRecurringDate, getDebtContactSummary, getLatestTransactionPrice, getHoldingSharesAsOfDate, getHoldingStateAsOfDate, getTransactionTimestamp } from '../utils/formatters';
import { computeHoldingFifo } from '../utils/fifoCalculator';
import {
  applyIndividualDebtEdit, getAffectedDebtIds, getDebtTransactionDeletionBlock, getRemovedDebtRepaymentIds,
  isProtectedGroupPosting, type IndividualDebtEdit, type IndividualDebtEditResult,
} from '../utils/individualDebtEdit';
import { getOrdinaryTransactionCreationIssue, getTransactionDeletionBlock, isOrdinaryTransactionAccount, planTransactionEdit, preparePersonalTransactionRestore } from '../utils/transactionIntegrity';
import { isInvestmentPosting } from '../utils/investmentPosting';
import { normalizeNavigationTabs } from '../utils/navigationPreference';
import {
  isTransactionLinkedToGroupExpense,
  syncGroupExpenseToLedgerState,
  syncGroupSettlementToLedgerState,
  attributeGroupSettlementToLocalAccountInLedgerState,
  linkGroupSettlementToExistingTransactionInLedgerState,
  unlinkGroupSettlementFromLedgerState,
  removeGroupExpenseFromLedgerState,
  removeGroupSettlementFromLedgerState,
  removeGroupFromLedgerState,
  detachGroupFromLedgerState,
  computeModeBDeletionImpactPreview,
  unlinkTransactionFromGroupState,
  extractTransactionGroupId,
  parseGroupIdFromPostingKey,
  syncDebtsWithTransactions,
  verifyModeAGroupDeletionLedgerState,
  verifyModeBGroupDeletionLedgerState,
  executeSerializedPassbookMutation,
  type ModeBDeletionImpactPreview,
  type SyncGroupExpenseParams,
  type GroupLedgerMemberInput,
} from '../utils/groupPassbookSync';
import type { GroupSettlementPosting } from '../utils/groupAccountingProjection';
import { getCurrentUID, verifyGoogleSession } from '../services/firebase/authService';
import { getFirebaseAuth } from '../services/firebase/firebaseConfig';
import { navigationManager } from '../navigation/navigationManager';
import {
  executePendingSips,
  updateMutualFundsNavFromAmfi,
  fetchSchemeLatestNav,
  searchAmfiSchemes,
  KNOWN_MF_ALIASES,
  MutualFundNavUpdateResult,
  isSipExecutionMatchingTx,
  pruneOrphanSipExecutions,
  reconcileSipSchedules,
  saveAmfiSchemesToCache,
} from '../utils/amfiSipEngine';
import { saveStockToDynamicCache } from '../data/offlineStockDirectory';
import {
  getAllAssetMeta,
  getAssetMeta,
  getHistoricalPrices,
  AssetPriceMeta,
  pruneUnheldAssets,
} from '../services/historicalPriceDb';
import { idbDelete, idbGet, idbSet, loadPersistedState, DebouncedStorageWriter } from '../utils/storageEngine';
import { capacitorLifecycle } from '../services/capacitorLifecycle';
import { commitCoordinatedBackupRestore, ensurePreparedRestoreIdentity, resumeCoordinatedBackupRestore } from '../services/coordinatedBackupRestore';
import {
  syncActiveAssetsPrices,
  handlePostImportHistoricalSync,
  getAssetIdentification,
  getPreviousTradingDay,
  getMostRecentTradingDay,
} from '../services/marketPriceFetcher';
import { User } from 'firebase/auth';
import { encryptBackupData, decryptBackupData } from '../utils/cryptoBackup';
import {
  classifyBackupCompatibility,
  COORDINATED_BACKUP_FORMAT,
} from '../utils/backupCompatibility';
import { hashPin, verifyPin, isHashedPin } from '../utils/pinHash';
import { isAndroidAppResetRequested } from '../services/androidAppResetState';
import {
  initGoogleAuth,
  signInWithGoogle,
  signInWithEmail,
  signUpWithEmail,
  signOutGoogle,
  uploadEncryptedBackupToDrive,
  listDriveBackups,
  downloadDriveBackup,
  deleteDriveBackup,
  DriveBackupFile,
  getGoogleAccessToken,
  getOrRefreshDriveToken,
} from '../services/googleDriveService';
import { checkAndDispatchBudgetAlerts } from '../services/budgetEngine';
import {
  checkAndExecuteAutoBackup,
  createLocalEncryptedSnapshot,
  MANUAL_BACKUP_SUBFOLDER,
} from '../services/autoBackupEngine';
import { fileService, FILE_EXPORT_FAILED_EVENT } from '../services/fileService';
import {
  fetchRegisteredUserProfile,
  syncRegisteredUserProfile,
  trackUserSignIn,
} from '../services/firebase/userTracker';
import {
  getConfirmedRegisteredProfile,
  loadRegisteredProfileCache,
  saveRegisteredProfileCache,
} from '../services/firebase/userRegistration';
import { isAccountDeletionInProgress } from '../services/firebase/accountLifecycle';
import { contactDeletionBlockReason, findImportedContactByStableId, mergeApprovedDebtContacts } from '../utils/contactManager';
import { getGroupContactMemberId, linkGroupMember, reconcileGroupContacts } from '../utils/groupDebtContact';
import type { DerivedGroupLedgerInput } from '../utils/groupDebtSummary';
import { isValidIndianMobile, normalizeIndianMobile } from '../utils/phoneUtils';
import {
  deduplicateRestoredGroupTransactions,
  getUnpublishedGroupsAbsentFromBackup,
  reconcileRestoredGroupsWithCloud,
} from '../services/backupGroupReconciliation';
import { canAbandonBlockedLegacyReset, validateLegacyResetBeforeCheckpoint } from '../services/legacyBackupRestoreRecovery';
import {
  DEFAULT_DEBT_ACCOUNT,
  DEFAULT_DEMAT_ACCOUNT,
  SYSTEM_DEBT_ACCOUNT_ID,
  SYSTEM_DEMAT_ACCOUNT_ID,
  ensureCanonicalDematAccount,
} from '../constants/systemAccounts';

export { DEFAULT_DEBT_ACCOUNT, DEFAULT_DEMAT_ACCOUNT, SYSTEM_DEBT_ACCOUNT_ID, SYSTEM_DEMAT_ACCOUNT_ID } from '../constants/systemAccounts';

const STORAGE_KEY = 'finsync_store_v1';
const BACKUP_RESTORE_CHECKPOINT_KEY = 'finsync_backup_restore_checkpoint_v1';
const RESET_TO_ZERO_CHECKPOINT_KEY = 'finsync_reset_to_zero_checkpoint_v1';
const storageWriter = new DebouncedStorageWriter<any>(STORAGE_KEY, 0);

interface BackupRestoreCheckpoint {
  version: 1;
  status: 'prepared' | 'completed';
  restorePhase?: 'prepared' | 'group-applied' | 'personal-applied';
  restoreId?: string;
  accountKey?: string;
  groupRestoreMode?: 'coordinated' | 'legacy-retain' | 'legacy-reset';
  groupAccountUid?: string;
  legacyResetGroupIds?: string[];
  personalData?: any;
  groupSnapshot?: any;
  deletedGroupIds?: string[];
  removedUnpublishedGroupIds?: string[];
  tombstonesToApply?: GroupTombstoneRecord[];
}

async function restorePreparedGroupSnapshot(checkpoint: BackupRestoreCheckpoint) {
  const repo = getGlobalGroupRepository();
  if (checkpoint.groupRestoreMode === 'legacy-retain') {
    return { restoredGroupIds: [], skippedDeletedGroupIds: [], alreadyApplied: true };
  }
  if (checkpoint.groupRestoreMode === 'legacy-reset') {
    const ownerUid = checkpoint.groupAccountUid ?? 'user_me';
    const cleared = await repo.purgeUnpublishedGroupsForReset(ownerUid, checkpoint.restoreId);
    return { restoredGroupIds: [], skippedDeletedGroupIds: cleared, alreadyApplied: false };
  }
  return repo.restoreBackupSnapshot({
    snapshot: checkpoint.groupSnapshot,
    deletedGroupIds: new Set(checkpoint.deletedGroupIds ?? []),
    accountKey: checkpoint.accountKey,
    notify: false,
    expectedRemovedUnpublishedGroupIds: new Set(checkpoint.removedUnpublishedGroupIds ?? []),
    restoreId: checkpoint.restoreId,
    tombstonesToApply: checkpoint.tombstonesToApply,
  });
}

function stripResetGroupMirrors(personalData: any, groupIds: readonly string[]) {
  for (const groupId of groupIds) {
    const stripped = removeGroupFromLedgerState(groupId, personalData, {
      groupPostingHeads: personalData.groupPostingHeads,
      groupSettlementLinks: personalData.groupSettlementLinks,
    });
    personalData.accounts = stripped.nextAccounts;
    personalData.transactions = stripped.nextTransactions;
    personalData.debts = stripped.nextDebts.map(debt =>
      debt.groupMemberships?.some(slot => slot.groupId === groupId)
        ? { ...debt, groupMemberships: debt.groupMemberships.filter(slot => slot.groupId !== groupId) }
        : debt,
    );
    personalData.groupExpenses = stripped.nextGroupExpenses;
    personalData.groupPostingHeads = stripped.nextGroupPostingHeads;
    personalData.groupSettlementLinks = stripped.nextGroupSettlementLinks;
    personalData.groups = personalData.groups.filter((group: ExpenseGroup) => group.id !== groupId);
  }
}

export type BackupRestoreConfirmationKind = 'coordinated' | 'legacy-personal';
export type BackupRestoreDecision = boolean | 'retain' | 'reset';

interface ResetToZeroCheckpoint {
  version: 1;
  status: 'prepared' | 'completed' | 'cancelled';
  ownerUid: string;
  clearLocalGroups: boolean;
  personalData: any;
  kind?: 'reset' | 'onboarding';
}

export type OnboardingAccountInput = Omit<Account, 'id' | 'balance' | 'createdAt'>;
export interface LocalLedgerInitializationOptions {
  starterAccounts?: OnboardingAccountInput[];
  ensureDebtLedger?: boolean;
  ensureDematAccount?: boolean;
  provisionStarterAccounts?: boolean;
}

export type { ActiveTab } from '../types';

interface Toast {
  id: string;
  message: string;
  type: 'success' | 'error' | 'info';
}

interface AppContextType {
  // Data
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  monthlyBudgets: MonthlyBudgets;
  holdings: InvestmentHolding[];
  debts: Debt[];
  recurring: RecurringTransaction[];
  settings: AppSettings;
  loans: Loan[];
  accountAdjustments: AccountAdjustment[];
  bulkActions: BulkAction[];
  modeBRemovedGroupTombstones: Record<string, ModeBRemovedGroupTombstone>;
  deletedGroupTombstones: Record<string, DeletedGroupTombstoneRecord>;
  groupSettlementLinks: Record<string, GroupSettlementLocalLink>;
  isStorageHydrated: boolean;
  isFreshInstall: boolean;
  storageRecoveryIssue: string | null;
  storageRecoverySettings: AppSettings | null;
  groupAccountingRestoreVersion: number;

  // Navigation & Modals
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab, options?: { preserveAccountId?: boolean; accountId?: string | null }) => void;
  selectedAccountId: string | null;
  setSelectedAccountId: (id: string | null) => void;
  selectedHoldingId: string | null;
  setSelectedHoldingId: (id: string | null) => void;
  drilldownCategory: any | null;
  setDrilldownCategory: (cat: any | null) => void;
  selectedDebtId: string | null;
  setSelectedDebtId: (id: string | null) => void;
  selectedGroupId: string | null;
  setSelectedGroupId: (id: string | null) => void;

  isLoansModalOpen: boolean;
  setIsLoansModalOpen: (open: boolean) => void;
  isExtendedToolsOpen: boolean;
  setIsExtendedToolsOpen: (open: boolean) => void;
  modalOpenedFromTools: string | null;
  markModalOpenedFromTools: (modalId: string) => void;
  clearModalOpenedFromTools: () => void;
  handleModalToolClosed: (modalId: string) => void;
  isNotificationsModalOpen: boolean;
  setIsNotificationsModalOpen: (open: boolean) => void;
  isNetWorthModalOpen: boolean;
  setIsNetWorthModalOpen: (open: boolean) => void;
  isBulkActionsModalOpen: boolean;
  setIsBulkActionsModalOpen: (open: boolean) => void;
  isBudgetModalOpen: boolean;
  setIsBudgetModalOpen: (open: boolean) => void;
  openBudgetModal: () => void;
  isCalendarModalOpen: boolean;
  setIsCalendarModalOpen: (open: boolean) => void;
  openCalendarModal: () => void;

  isTransactionModalOpen: boolean;
  closeTransactionModal: () => void;
  transactionOpening: { id: number; type: TransactionType; accountId: string | null; autofocusAmount: boolean } | null;
  openTransactionModal: (initialType?: TransactionType, initialAccountId?: string, options?: { autofocusAmount?: boolean }) => void;
  isSearchModalOpen: boolean;
  setIsSearchModalOpen: (open: boolean) => void;
  isDebtsModalOpen: boolean;
  setIsDebtsModalOpen: (open: boolean) => void;
  openSplitExpenses: () => void;
  openDebts: () => void;
  isRecurringModalOpen: boolean;
  setIsRecurringModalOpen: (open: boolean) => void;
  isSettingsModalOpen: boolean;
  setIsSettingsModalOpen: (open: boolean) => void;
  settingsInitialTab: 'help_guide' | 'profile' | 'customize' | 'theme' | 'csv_engine' | 'security' | 'bank_accounts' | 'liquid_wealth' | 'data' | 'maintenance' | 'all';
  setSettingsInitialTab: (tab: 'help_guide' | 'profile' | 'customize' | 'theme' | 'csv_engine' | 'security' | 'bank_accounts' | 'liquid_wealth' | 'data' | 'maintenance' | 'all') => void;
  settingsTargetSection: 'home' | 'analytics' | 'networth' | 'investments' | 'navigation' | 'defaults' | null;
  setSettingsTargetSection: (section: 'home' | 'analytics' | 'networth' | 'investments' | 'navigation' | 'defaults' | null) => void;
  openSettingsTab: (tab: 'help_guide' | 'profile' | 'customize' | 'theme' | 'csv_engine' | 'security' | 'bank_accounts' | 'liquid_wealth' | 'data' | 'maintenance' | 'all', targetSection?: 'home' | 'analytics' | 'networth' | 'investments' | 'navigation' | 'defaults') => void;
  isCustomizeModalOpen: boolean;
  setIsCustomizeModalOpen: (open: boolean) => void;
  isCategoriesModalOpen: boolean;
  setIsCategoriesModalOpen: (open: boolean) => void;
  isInvestmentCSVModalOpen: boolean;
  setIsInvestmentCSVModalOpen: (open: boolean) => void;
  isTradeModalOpen: boolean;
  setIsTradeModalOpen: (open: boolean) => void;
  tradeModalInitialType: 'stock' | 'mutual_fund';
  tradeModalInitialHoldingId?: string;
  tradeModalInitialAction?: 'buy' | 'sell';
  openTradeModal: (
    type?: 'stock' | 'mutual_fund',
    holdingId?: string,
    action?: 'buy' | 'sell'
  ) => void;
  isProfileModalOpen: boolean;
  setIsProfileModalOpen: (open: boolean) => void;
  isProfileHubOpen: boolean;
  setIsProfileHubOpen: (open: boolean) => void;
  isAllTransactionsModalOpen: boolean;
  setIsAllTransactionsModalOpen: (open: boolean) => void;
  allTransactionsTypeFilter: 'all' | 'expense' | 'income';
  allTransactionsDateFilter: string;
  allTransactionsStartDate?: string;
  allTransactionsEndDate?: string;
  openAllTransactionsFiltered: (type?: 'all' | 'expense' | 'income', dateFilter?: string, startDate?: string, endDate?: string) => void;
  isAnalysisExportModalOpen: boolean;
  setIsAnalysisExportModalOpen: (open: boolean) => void;
  analysisExportInitialScope: 'all' | 'analytics' | 'investments';
  setAnalysisExportInitialScope: (scope: 'all' | 'analytics' | 'investments') => void;
  openAnalysisExportModal: (scope?: 'all' | 'analytics' | 'investments') => void;
  isHtmlReportViewerOpen: boolean;
  setIsHtmlReportViewerOpen: (open: boolean) => void;
  htmlReportPayload: HtmlReportPayload | null;
  setHtmlReportPayload: (payload: HtmlReportPayload | null) => void;
  openHtmlReportViewer: (payload: HtmlReportPayload) => void;
  closeHtmlReportViewer: () => void;
  userProfile: UserProfile;
  updateUserProfile: (profile: Partial<UserProfile>, options?: { silent?: boolean; registrationConfirmed?: boolean }) => void;

  addLoan: (params: {
    name: string;
    totalAmount: number;
    interestRate: number;
    emiAmount: number;
    startDate: string;
    paymentDay: number;
    fundingAccountId: string;
    tenureMonths?: number;
    notes?: string;
  }) => void;
  updateLoan: (id: string, updates: Partial<Loan>) => void;
  deleteLoan: (id: string) => void;
  payLoanEmi: (params: {
    loanId: string;
    date: string;
    fundingAccountId?: string;
  }) => void;
  prepayLoan: (params: {
    loanId: string;
    amount: number;
    date: string;
    feeAmount?: number;
    fundingAccountId?: string;
  }) => void;

  // Passbook & Liquid Wealth Computations
  netLiquidWealth: number;
  getAccountPassbook: (accountId: string) => PassbookRow[];

  // Mutations
  addTransaction: (tx: Omit<Transaction, 'id' | 'createdAt'>, onReject?: (reason: string) => void) => boolean;
  saveMonthlyBudget: (monthKey: string, update: MonthlyBudgetUpdate) => boolean;
  updateTransaction: (id: string, updates: Partial<Transaction>, onReject?: (reason: string) => void) => boolean;
  deleteTransaction: (id: string) => boolean;

  addAccount: (acc: Omit<Account, 'id' | 'balance' | 'createdAt'>) => void;
  updateAccount: (id: string, updates: Partial<Account>) => void;
  deleteAccount: (id: string) => void;
  reorderAccounts: (orderedIds: string[]) => void;
  archiveAccount: (accountId: string) => void;
  unarchiveAccount: (accountId: string) => void;
  reconcileAccountBalance: (id: string, newBalance: number, note?: string) => void;
  adjustAccountBalance: (id: string, newBalance: number, note?: string) => void;
  updateAccountAdjustment: (id: string, updates: Partial<AccountAdjustment>) => void;
  deleteAccountAdjustment: (id: string) => void;
  getAccountAdjustments: (accountId: string) => AccountAdjustment[];
  payCreditCardBill: (params: {
    creditCardAccountId: string;
    payingAccountId: string;
    amount: number;
    date: string;
    note?: string;
  }) => void;

  addCategory: (cat: Omit<Category, 'id'>) => void;
  updateCategory: (id: string, updates: Partial<Category>) => void;
  deleteCategory: (id: string) => void;
  reorderCategories: (orderedIds: string[]) => void;

  addHolding: (
    holding: Omit<InvestmentHolding, 'id'>,
    transferOptions?: {
      isTransfer?: boolean;
      fromAccountId?: string;
      toAccountId?: string;
      transferDate?: string;
      notes?: string;
    }
  ) => string;
  updateHolding: (id: string, updates: Partial<InvestmentHolding>) => void;
  deleteHolding: (id: string) => void;
  addHoldingTransaction: (holdingId: string, tx: Omit<InvestmentTransaction, 'id' | 'holdingId'>) => void;
  addMultipleHoldingTransactions: (
    holdingId: string,
    txs: Array<Omit<InvestmentTransaction, 'id' | 'holdingId'>>,
    linkPassbook?: boolean,
    accountId?: string
  ) => void;
  updateHoldingTransaction: (holdingId: string, updatedTx: InvestmentTransaction) => void;
  deleteHoldingTransaction: (holdingId: string, txId: string) => void;
  recordInvestmentAction: (params: {
    holdingId: string;
    action:
      | 'buy'
      | 'sell'
      | 'dividend'
      | 'split'
      | 'bonus'
      | 'demerger'
      | 'interest'
      | 'coupon'
      | 'principal_repayment';
    quantity: number;
    price: number;
    accountId?: string;
    targetDematAccountId?: string;
    asTransfer?: boolean;
    date: string;
    note?: string;
    categorizeProfitAsIncome?: boolean;
    categorizeLossAsExpense?: boolean;
    profitCategoryId?: string;
    lossCategoryId?: string;
    splitRatio?: string;
    bonusRatio?: string;
    demergerRatio?: string;
    costAllocationPercentage?: number;
    demergedSymbol?: string;
    demergedName?: string;
    demergedInitialPrice?: number;
    demergedEntities?: DemergedStockAllocation[];
    demergerOutcome?: 'keep_original' | 'extinguish_original';
    oldQuantity?: number;
    newQuantity?: number;
    adjustCMP?: boolean;
    chargesAmount?: number;
    logChargesAsExpense?: boolean;
    chargesNote?: string;
  }) => void;

  // Investment CSV Import & Export
  importStocksWithTransfers: (
    csvContent: string,
    bankAccountId?: string,
    options?: { includeCharges?: boolean; fileName?: string; dematAccountId?: string }
  ) => { success: boolean; message: string; importedCount?: number; bulkActionId?: string };
  importMutualFundsWithTransfers: (
    csvContent: string,
    bankAccountId?: string,
    options?: { includeCharges?: boolean; fileName?: string; dematAccountId?: string }
  ) => { success: boolean; message: string; importedCount?: number; bulkActionId?: string };
  exportStocksCSVData: (options?: { includeCharges?: boolean }) => void;
  exportMutualFundsCSVData: (options?: { includeCharges?: boolean }) => void;

  addDebt: (debt: Omit<Debt, 'id' | 'createdAt'> & { fundingAccountId?: string; date?: string }) => void;
  updateDebt: (id: string, updates: Partial<Debt>) => void;
  deleteDebt: (id: string) => boolean;
  reserveGroupContactMemberId: (contactId: string, groupId: string) => Promise<string>;
  syncGroupContacts: (inputs: readonly DerivedGroupLedgerInput[]) => void;
  addDebtContact: (contact: {
    personName: string;
    phone?: string;
    email?: string;
    linkedUid?: string;
    contactSource?: 'manual' | 'phone_import' | 'group_slot';
    phoneContactId?: string;
    dueDate?: string;
    notes?: string;
  }) => string;
  mergeDuplicateDebtContacts: (params: {
    targetDebtId: string;
    sourceDebtIds: string[];
  }) => boolean;
  recordDebtTransaction: (params: {
    debtId: string;
    type: 'paid' | 'received' | 'adjustment';
    amount: number;
    accountId?: string;
    date: string;
    time?: string;
    note?: string;
  }) => void;
  updateDebtTransaction: (txId: string, updates: IndividualDebtEdit) => boolean;
  deleteDebtRecord: (txId: string) => void;
  archiveDebtContact: (debtId: string) => void;
  unarchiveDebtContact: (debtId: string) => void;

  // Groups & Split Expenses
  groups: ExpenseGroup[];
  groupExpenses: GroupExpense[];
  deleteGroupExpense: (id: string, options?: { silentToast?: boolean }) => void;
  deleteGroupSettlement: (
    settlementId: string,
    options?: { silentToast?: boolean; fallback?: { groupId?: string; amount?: number; date?: string } }
  ) => void;
  hardDeleteGroupFromLedger: (groupId: string) => void;
  previewGroupLedgerRemoval: (
    groupId: string,
    knownIds?: { knownExpenseIds?: string[]; knownSettlementIds?: string[]; groupName?: string }
  ) => ModeBDeletionImpactPreview;
  applyGroupDeletionToPersonalLedger: (params: {
    groupId: string;
    mode: GroupDeletionMode;
    knownExpenseIds?: string[];
    knownSettlementIds?: string[];
    groupName?: string;
  }) => Promise<void>;
  clearModeBGroupTombstone: (groupId: string) => void;
  clearModeAGroupTombstone: (groupId: string) => void;
  markGroupTombstonedLocally: (groupId: string, tombstoned: boolean) => void;
  verifyGroupDeletionLedgerState: (params: {
    groupId: string;
    mode?: GroupDeletionMode;
    knownExpenseIds?: string[];
    knownSettlementIds?: string[];
  }) => Promise<{ ok: boolean; reason?: string }>;
  unlinkTransactionFromDeletedGroup: (txId: string) => Promise<boolean>;
  isLinkedGroupDeletedLocally: (tx: Transaction | null | undefined) => Promise<boolean>;
  syncGroupExpenseToPassbookAndDebts: (params: SyncGroupExpenseParams) => Promise<boolean>;
  syncGroupSettlementToPassbookAndDebts: (params: GroupSettlementPosting, expectedAccountId?: string) => Promise<boolean>;
  attributeGroupSettlementToLocalAccount: (params: {
    settlement: GroupSettlementPosting;
    accountId: string;
    date?: string;
    note?: string;
    debtLedgerAdjustment?: { counterpartyMemberId: string; debtId: string; amountPaise?: number };
  }) => void;
  linkGroupSettlementToExistingTransaction: (params: {
    settlement: GroupSettlementPosting;
    transactionId: string;
  }) => void;
  unlinkGroupSettlementFromTransaction: (params: {
    postingKey: string;
    settlementId: string;
  }) => void;
  isGroupExpenseLinkedTransaction: (tx: Transaction | null | undefined) => boolean;

  addRecurring: (rec: Omit<RecurringTransaction, 'id'>) => void;
  updateRecurring: (id: string, updates: Partial<RecurringTransaction>) => void;
  deleteRecurring: (id: string) => void;
  executeRecurringNow: (id: string) => void;
  upcoming24hRecurring: RecurringTransaction[];
  isRecurringAlreadyExecuted: (rec: RecurringTransaction, targetDate?: string) => boolean;

  // SIP Management with AMFI Integration
  sipSchedules: SipSchedule[];
  sipExecutions: SipExecutionRecord[];
  isSipManagerOpen: boolean;
  setIsSipManagerOpen: (open: boolean) => void;
  addSipSchedule: (sip: Omit<SipSchedule, 'id' | 'createdAt'>) => void;
  updateSipSchedule: (id: string, updates: Partial<SipSchedule>) => void;
  deleteSipSchedule: (id: string) => void;
  deleteSipExecution: (id: string) => void;
  clearSipExecutions: () => void;
  toggleSipStatus: (id: string) => void;
  runSipWorkerNow: (options?: { forceCheck?: boolean }) => Promise<{ success: boolean; message: string; count: number }>;
  // Automated Historical Price Resolution Engine
  priceMetaMap: Map<string, AssetPriceMeta>;
  isSyncingPrices: boolean;
  syncMarketPrices: (forceRefresh?: boolean, targetHoldingId?: string) => Promise<{ success: boolean; count: number; message: string }>;
  getHoldingMarketPrice: (holding: InvestmentHolding) => {
    price: number;
    previousPrice: number;
    date: string;
    previousDate?: string;
    isOffline: boolean;
    isUpdating: boolean;
    change1D: number;
    change1DPercent: number;
  };
  autoUpdateMutualFundsNav: (silent?: boolean, openModal?: boolean) => Promise<{ success: boolean; count: number; message: string; result?: MutualFundNavUpdateResult }>;
  updateSingleHoldingNav: (holdingId: string, schemeCodeOverride?: string) => Promise<{ success: boolean; message: string; nav?: number }>;
  linkHoldingAmfiScheme: (holdingId: string, schemeCode: string, schemeName: string, autoFetchNav?: boolean) => Promise<{ success: boolean; message: string; nav?: number }>;
  isUpdatingNavs: boolean;

  updateSettings: (updates: Partial<AppSettings>, options?: { silent?: boolean }) => void;
  theme: AppTheme;
  resolvedTheme: 'dark' | 'black' | 'light';
  isDark: boolean;
  setTheme: (theme: AppTheme) => void;
  toggleTheme: () => void;

  // Feature Lock / Unlock System
  isFeatureUnlocked: (featureId: AppFeatureId) => boolean;
  toggleFeatureLock: (featureId: AppFeatureId) => void;
  setFeatureLock: (featureId: AppFeatureId, unlocked: boolean) => void;
  unlockAllFeatures: () => void;

  // Strict CSV & Encrypted Backup
  exportCSV: () => void;
  importCSVFile: (file: File) => Promise<boolean>;
  isImportingCSV: boolean;
  pendingCsvDuplicates: DuplicateEntryItem[] | null;
  setPendingCsvDuplicates: (dups: DuplicateEntryItem[] | null) => void;
  handleConfirmSkipDuplicates: () => void;
  handleConfirmImportAll: () => void;
  revertBulkAction: (bulkActionId: string) => { success: boolean; message: string };
  deleteBulkActionLog: (bulkActionId: string) => void;
  addBulkTransactions: (
    actionName: string,
    rawTxs: Array<{ date: string; amount: number; type: TransactionType; categoryId?: string; categoryName?: string; fromAccountId: string; toAccountId?: string; note?: string }>
  ) => void;
  exportEncryptedBackup: (passphrase?: string) => Promise<boolean>;
  restoreEncryptedBackup: (
    fileOrContent: File | string,
    passphrase?: string,
    confirmRestore?: (kind: BackupRestoreConfirmationKind) => Promise<BackupRestoreDecision> | BackupRestoreDecision,
  ) => Promise<{ success: boolean; requiresPassword?: boolean; message?: string }>;
  createLocalSnapshotNow: (note?: string) => Promise<boolean>;
  isBackupModalOpen: boolean;
  setIsBackupModalOpen: (open: boolean) => void;
  backupModalInitialTab: 'file' | 'drive' | 'auto' | 'bin';
  openBackupModal: (tab?: 'file' | 'drive' | 'auto' | 'bin') => void;

  // User Authentication & Cloud Sync (Direct to User's Own Google Drive via OAuth)
  googleUser: User | null;
  isGoogleDriveConnected: boolean;
  loginWithGoogle: () => Promise<User | null>;
  loginWithEmail: (email: string, pass: string) => Promise<User | null>;
  registerWithEmail: (email: string, pass: string, name?: string) => Promise<User | null>;
  linkEmailAccount: (name: string, email: string) => boolean;
  logoutAccount: () => Promise<void>;
  connectGoogleDrive: () => Promise<void>;
  disconnectGoogleDrive: () => Promise<void>;
  backupToGoogleDrive: (passphrase?: string) => Promise<DriveBackupFile>;
  restoreFromGoogleDrive: (
    fileId: string,
    passphrase?: string,
    confirmRestore?: (kind: BackupRestoreConfirmationKind) => Promise<BackupRestoreDecision> | BackupRestoreDecision,
  ) => Promise<{ success: boolean; requiresPassword?: boolean; message?: string }>;
  listGoogleDriveBackups: () => Promise<DriveBackupFile[]>;
  deleteGoogleDriveBackup: (fileId: string) => Promise<void>;
  downloadDriveBackupFile: (fileId: string, fileName: string) => Promise<void>;

  recalculateAllBalances: () => void;
  initializeLocalLedger: (
    settingsOverrides: Partial<AppSettings>,
    options?: LocalLedgerInitializationOptions,
  ) => Promise<void>;
  clearLocalAccountAfterDeletion: (uid: string) => Promise<void>;

  // Startup App Lock (Biometric / PIN)
  isAppLocked: boolean;
  unlockApp: (enteredPin?: string, options?: { biometricVerified?: boolean }) => boolean;
  lockApp: () => void;
  setAppLockConfig: (enabled: boolean, pin?: string, useBiometrics?: boolean) => void;

  // Toast System
  toasts: Toast[];
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  dismissToast: (id: string) => void;

  // 30-Day Recycle Bin System
  bin: BinItem[];
  restoreFromBin: (binItemId: string) => boolean;
  deletePermanentlyFromBin: (binItemId: string) => void;
  emptyBin: () => void;
  restoreAllFromBin: (itemType?: BinItemType) => void;
  isBinOpen: boolean;
  setIsBinOpen: (open: boolean) => void;
  openBin: () => void;

  // Live Interactive In-App Tour
  liveTourState: { trackId: LiveTourTrackId; stepIndex: number } | null;
  isLiveTourActive: boolean;
  startLiveTour: (trackId?: LiveTourTrackId, startIndex?: number) => void;
  nextLiveTourStep: () => void;
  prevLiveTourStep: () => void;
  goToLiveTourStep: (index: number) => void;
  stopLiveTour: () => void;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

type AppDataContextType = Pick<
  AppContextType,
  | 'accounts'
  | 'categories'
  | 'transactions'
  | 'monthlyBudgets'
  | 'holdings'
  | 'debts'
  | 'recurring'
  | 'settings'
  | 'loans'
  | 'accountAdjustments'
  | 'bulkActions'
  | 'modeBRemovedGroupTombstones'
  | 'deletedGroupTombstones'
  | 'groupSettlementLinks'
  | 'isStorageHydrated'
  | 'isFreshInstall'
  | 'storageRecoveryIssue'
  | 'storageRecoverySettings'
  | 'groupAccountingRestoreVersion'
  | 'userProfile'
  | 'netLiquidWealth'
  | 'groups'
  | 'groupExpenses'
  | 'upcoming24hRecurring'
  | 'sipSchedules'
  | 'sipExecutions'
  | 'priceMetaMap'
  | 'isSyncingPrices'
  | 'isUpdatingNavs'
  | 'theme'
  | 'resolvedTheme'
  | 'isDark'
  | 'googleUser'
  | 'isGoogleDriveConnected'
  | 'isAppLocked'
  | 'bin'
>;

type AppUIContextType = Pick<
  AppContextType,
  | 'activeTab'
  | 'selectedAccountId'
  | 'selectedHoldingId'
  | 'drilldownCategory'
  | 'selectedDebtId'
  | 'selectedGroupId'
  | 'isTransactionModalOpen'
  | 'transactionOpening'
  | 'isSearchModalOpen'
  | 'isDebtsModalOpen'
  | 'isRecurringModalOpen'
  | 'isSettingsModalOpen'
  | 'settingsInitialTab'
  | 'settingsTargetSection'
  | 'isCustomizeModalOpen'
  | 'isCategoriesModalOpen'
  | 'isInvestmentCSVModalOpen'
  | 'isTradeModalOpen'
  | 'tradeModalInitialType'
  | 'tradeModalInitialHoldingId'
  | 'tradeModalInitialAction'
  | 'isProfileModalOpen'
  | 'isProfileHubOpen'
  | 'isAllTransactionsModalOpen'
  | 'allTransactionsTypeFilter'
  | 'allTransactionsDateFilter'
  | 'allTransactionsStartDate'
  | 'allTransactionsEndDate'
  | 'isAnalysisExportModalOpen'
  | 'analysisExportInitialScope'
  | 'isHtmlReportViewerOpen'
  | 'htmlReportPayload'
  | 'isLoansModalOpen'
  | 'isExtendedToolsOpen'
  | 'modalOpenedFromTools'
  | 'isNotificationsModalOpen'
  | 'isNetWorthModalOpen'
  | 'isBulkActionsModalOpen'
  | 'isBudgetModalOpen'
  | 'isCalendarModalOpen'
  | 'isSipManagerOpen'
  | 'isImportingCSV'
  | 'pendingCsvDuplicates'
  | 'isBackupModalOpen'
  | 'backupModalInitialTab'
  | 'isBinOpen'
  | 'liveTourState'
  | 'isLiveTourActive'
>;

type AppActionsContextType = Omit<AppContextType, keyof AppDataContextType | keyof AppUIContextType | 'toasts'>;

type AppNavContextType = Pick<
  AppContextType,
  | 'activeTab'
  | 'selectedAccountId'
  | 'selectedHoldingId'
  | 'drilldownCategory'
  | 'selectedDebtId'
  | 'selectedGroupId'
>;

const AppDataContext = createContext<AppDataContextType | undefined>(undefined);
const AppUIContext = createContext<AppUIContextType | undefined>(undefined);
const AppActionsContext = createContext<AppActionsContextType | undefined>(undefined);
const AppNavContext = createContext<AppNavContextType | undefined>(undefined);

const AppToastsStateContext = createContext<Toast[]>([]);
const AppToastsDispatchContext = createContext<{
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  dismissToast: (id: string) => void;
} | undefined>(undefined);

const EMPTY_TOASTS: Toast[] = [];

const AppToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const recentToastsRef = useRef<Map<string, number>>(new Map());

  const showToast = useCallback((message: string, type: 'success' | 'error' | 'info' = 'info') => {
    if (!message || !message.trim()) return;

    const cleanMsg = message.trim();
    const now = Date.now();
    const lastShown = recentToastsRef.current.get(cleanMsg);

    if (lastShown && now - lastShown < 2500) {
      return;
    }
    recentToastsRef.current.set(cleanMsg, now);

    if (recentToastsRef.current.size > 25) {
      for (const [msg, time] of recentToastsRef.current.entries()) {
        if (now - time > 6000) recentToastsRef.current.delete(msg);
      }
    }

    const id = `toast_${now}_${Math.random().toString(36).substring(2, 6)}`;
    setToasts((prev) => {
      if (prev.some((t) => t.message === cleanMsg)) {
        return prev;
      }
      const trimmed = prev.length >= 2 ? prev.slice(-1) : prev;
      return [...trimmed, { id, message: cleanMsg, type }];
    });

    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3200);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const dispatchValue = useMemo(() => ({ showToast, dismissToast }), [showToast, dismissToast]);

  return (
    <AppToastsDispatchContext.Provider value={dispatchValue}>
      <AppToastsStateContext.Provider value={toasts}>{children}</AppToastsStateContext.Provider>
    </AppToastsDispatchContext.Provider>
  );
};

/**
 * Recompute holding quantity, cost basis, and current market price (CMP) from full transaction ledger.
 * Follows strict FIFO (First-In, First-Out) principle for share sales:
 * - Buys enqueue chronological lots of [quantity, price, date].
 * - Sells deplete the earliest open buy lots first.
 * - Remaining holding average buy price is strictly derived from the remaining un-sold lots.
 * - Stock splits adjust existing open lots proportionally.
 * - Bonus shares add zero-cost lots (or proportionately distribute cost).
 * - CMP is determined by the latest chronological transaction price.
 */
export const recomputeHoldingFromLedger = (
  holding: InvestmentHolding,
  ledger: InvestmentTransaction[]
): InvestmentHolding => {
  const safeLedger = ledger || [];

  // Sanitize any demerger transactions on parent holding:
  // Parent quantity delta must be 0 (spinoff shares belong strictly to demerged child holdings)
  const sanitizedLedger = safeLedger.map((t) => {
    if (t.type === 'demerger') {
      return {
        ...t,
        quantity: 0,
      };
    }
    return t;
  });

  // Always keep stored ledger in true chronological sequence by trade date
  const sortedLedger = [...sanitizedLedger].sort((a, b) => {
    const timeA = parseDate(a.date).getTime() || 0;
    const timeB = parseDate(b.date).getTime() || 0;
    return timeA - timeB;
  });

  // Specialized recalculation for Provident Fund (PF) holdings
  if (holding.assetType === 'pf') {
    let pfRunning = 0; // Opening balance is always 0
    let netContributions = 0;

    sortedLedger.forEach((t) => {
      const isWithdrawal = t.type === 'sell' || t.type === 'withdrawal';
      const isInterest = t.type === 'interest' || t.type === 'coupon';
      const amt = t.totalAmount || (t.price * t.quantity) || t.quantity || 0;

      if (isWithdrawal) {
        pfRunning = Math.max(0, pfRunning - amt);
        netContributions = Math.max(0, netContributions - amt);
      } else if (isInterest) {
        pfRunning += amt;
      } else {
        const emp = t.employeeAmount || 0;
        const empyr = t.employerAmount || 0;
        const vol = t.voluntaryAmount || 0;
        const contr = (emp || empyr || vol) ? (emp + empyr + vol) : amt;
        pfRunning += contr;
        netContributions += contr;
      }
    });

    const resolvedPfQty = Number(Math.max(0, pfRunning).toFixed(2));
    const resolvedNetContrib = Number(Math.max(0, netContributions).toFixed(2));
    const resolvedAvgBuyPrice = resolvedPfQty > 0 ? Number((resolvedNetContrib / resolvedPfQty).toFixed(6)) : 1;

    return {
      ...holding,
      quantity: resolvedPfQty,
      openingBalance: 0, // Opening balance is always 0
      averageBuyPrice: resolvedAvgBuyPrice,
      currentPrice: 1,
      transactions: sortedLedger,
    };
  }

  // Specialized recalculation for Bonds (Fixed Income) holdings
  if (holding.assetType === 'bond') {
    let unitsRemaining = 0;
    let totalInvestedCost = 0;

    sortedLedger.forEach((t) => {
      const amt = t.totalAmount || (t.price * t.quantity) || 0;
      if (t.type === 'buy') {
        unitsRemaining += t.quantity;
        totalInvestedCost += amt;
      } else if (t.type === 'sell') {
        const avgCost = unitsRemaining > 0 ? totalInvestedCost / unitsRemaining : 0;
        unitsRemaining = Math.max(0, unitsRemaining - t.quantity);
        totalInvestedCost = Math.max(0, totalInvestedCost - t.quantity * avgCost);
      } else if (t.type === 'principal_repayment') {
        if (t.quantity > 0 && t.quantity < unitsRemaining && (!t.totalAmount || t.totalAmount === t.quantity * t.price)) {
          unitsRemaining = Math.max(0, unitsRemaining - t.quantity);
        }
        // principal_repayment does not reduce purchase price per unit; capital return is handled centrally in computeBondMetrics
      }
    });

    const resolvedQty = Number(Math.max(0, unitsRemaining).toFixed(4));
    const resolvedAvgPrice = resolvedQty > 0 ? Number((totalInvestedCost / resolvedQty).toFixed(2)) : (holding.averageBuyPrice || 1000);

    return {
      ...holding,
      quantity: resolvedQty,
      averageBuyPrice: resolvedAvgPrice,
      currentPrice: resolvedAvgPrice,
      transactions: sortedLedger,
    };
  }

  if (sanitizedLedger.length === 0) {
    return {
      ...holding,
      quantity: 0,
      averageBuyPrice: 0,
      transactions: [],
    };
  }

  // Calculate FIFO strictly from the remaining ledger history without stale carryovers
  const fifoResult = computeHoldingFifo(sanitizedLedger, 0);
  const { currentPrice, lastPriceUpdate } = getLatestTransactionPrice(
    sanitizedLedger,
    holding.currentPrice,
    holding.lastPriceUpdate,
    holding.assetType
  );

  // Preserve automated current price from market DB if positive, otherwise fallback to latest transaction price
  const finalPrice = holding.currentPrice > 0 ? holding.currentPrice : currentPrice;
  const finalPriceDate = holding.currentPrice > 0 ? (holding.lastPriceUpdate || lastPriceUpdate) : lastPriceUpdate;

  const resolvedQty = fifoResult.remainingQuantity > 0.00001 ? Number(fifoResult.remainingQuantity.toFixed(4)) : 0;
  const resolvedAvgPrice = resolvedQty > 0 ? fifoResult.averageBuyPrice : 0;

  return {
    ...holding,
    quantity: resolvedQty,
    averageBuyPrice: resolvedAvgPrice,
    currentPrice: finalPrice,
    lastPriceUpdate: finalPriceDate,
    transactions: sortedLedger,
  };
};

// Helper: Check if a recurring item has already been executed for a specific date or cycle
export const isRecurringAlreadyExecuted = (
  rec: RecurringTransaction,
  targetDate: string,
  transactionsList: Transaction[]
): boolean => {
  if (!rec) return false;
  const todayStr = toInputDate(new Date());

  // 1. Direct check on schedule's lastExecutedDate
  if (rec.lastExecutedDate && (rec.lastExecutedDate === targetDate || rec.lastExecutedDate === todayStr)) {
    return true;
  }

  // 2. Scan transactions list for tagged recurringId or matching signature
  return (transactionsList || []).some((tx) => {
    // If tagged directly with recurringId
    if (tx.recurringId && tx.recurringId === rec.id) {
      if (tx.recurringExecutionDate === targetDate || tx.date === targetDate || tx.date === todayStr) {
        return true;
      }
    }
    // Strict fallback signature to prevent duplicate entries from multiple clicks or auto runs
    const matchesAccount = tx.fromAccountId === rec.fromAccountId;
    const matchesAmount = Math.abs(tx.amount - rec.amount) < 0.01;
    const matchesType = tx.type === rec.type;
    const matchesDate = tx.date === targetDate || tx.date === todayStr;
    const matchesName =
      Boolean(tx.note && tx.note.toLowerCase().includes(rec.name.toLowerCase())) ||
      Boolean(tx.tags && tx.tags.includes('Scheduled'));

    if (matchesAccount && matchesAmount && matchesType && matchesDate && matchesName) {
      return true;
    }
    return false;
  });
};

// Helper: Identify recurring transactions due within the next 24 hours
export const getUpcomingRecurring24h = (recurringList: RecurringTransaction[]): RecurringTransaction[] => {
  const now = new Date();
  const todayStr = toInputDate(now);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowStr = toInputDate(tomorrow);

  return (recurringList || []).filter((rec) => {
    if (!rec.isActive) return false;
    return rec.nextExecutionDate === todayStr || rec.nextExecutionDate === tomorrowStr;
  });
};

// Helper: 30-Day Auto Retention Period for Recycle Bin
export const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export const pruneExpiredBinItems = (binItems: BinItem[]): BinItem[] => {
  const now = Date.now();
  return (binItems || []).filter((item) => {
    if (!item.deletedAt) return false;
    const deletedTime = new Date(item.deletedAt).getTime();
    if (isNaN(deletedTime)) return false;
    return now - deletedTime <= THIRTY_DAYS_MS;
  });
};

export function sanitizeLoadedAppData(parsed: any) {
  if (!parsed || !parsed.accounts || !parsed.transactions) {
    const zero = getFreshInstallData();
    return { ...zero, loans: [], monthlyBudgets: undefined };
  }

  // Ensure system debt account exists in accounts array
  let rawAccounts: Account[] = parsed.accounts || [];
  const hasDebtAccount = rawAccounts.some(
    (a: Account) => a.isSystemDebtAccount || a.id === SYSTEM_DEBT_ACCOUNT_ID || a.type === 'debt'
  );
  if (!hasDebtAccount && parsed.resetToZeroVersion !== 1) {
    rawAccounts = [...rawAccounts, DEFAULT_DEBT_ACCOUNT];
  }
  if (parsed.resetToZeroVersion !== 1) {
    rawAccounts = ensureCanonicalDematAccount(rawAccounts).accounts;
  }

  // Ensure sequential display order on all accounts and heal legacy 180000 bug
  rawAccounts = rawAccounts.map((a: Account, idx: number) => {
    let initialBal = a.initialBalance !== undefined ? a.initialBalance : a.balance;
    if (a.id === 'acc_hdfc' && initialBal === 180000) {
      initialBal = 95000;
    }
    return {
      ...a,
      initialBalance: initialBal,
      balance: a.balance,
      order: a.order !== undefined ? a.order : idx,
    };
  });

  // Reconcile and heal missing transactions for sample debts so contacts have full transaction records
  let finalTransactions: Transaction[] = Array.isArray(parsed.transactions) ? [...parsed.transactions] : [];
  const rawDebts: Debt[] = Array.isArray(parsed.debts) ? [...parsed.debts] : [];

  const hasDebtHarshit = rawDebts.some((d) => d.id === 'debt_harshit');
  if (hasDebtHarshit && !finalTransactions.some((tx) => tx.debtId === 'debt_harshit')) {
    const seedHarshitTx = INITIAL_TRANSACTIONS.find((tx) => tx.id === 'tx_seed_debt_harshit');
    if (seedHarshitTx) finalTransactions.push(seedHarshitTx);
  }

  const hasDebtPriya = rawDebts.some((d) => d.id === 'debt_priya');
  if (hasDebtPriya && !finalTransactions.some((tx) => tx.debtId === 'debt_priya')) {
    const seedPriyaTx = INITIAL_TRANSACTIONS.find((tx) => tx.id === 'tx_seed_debt_priya');
    if (seedPriyaTx) finalTransactions.push(seedPriyaTx);
  }

  const hasDebtRahul = rawDebts.some((d) => d.id === 'debt_rahul');
  if (hasDebtRahul) {
    if (!finalTransactions.some((tx) => tx.id === 'tx_seed_debt_rahul_lend')) {
      const lendTx = INITIAL_TRANSACTIONS.find((tx) => tx.id === 'tx_seed_debt_rahul_lend');
      if (lendTx) finalTransactions.unshift(lendTx);
    }
    const oldSeed9Idx = finalTransactions.findIndex((tx) => tx.id === 'tx_seed_9');
    const newSeed9 = INITIAL_TRANSACTIONS.find((tx) => tx.id === 'tx_seed_9');
    if (newSeed9) {
      if (oldSeed9Idx >= 0 && finalTransactions[oldSeed9Idx].type !== 'transfer') {
        finalTransactions[oldSeed9Idx] = newSeed9;
      } else if (oldSeed9Idx < 0 && !finalTransactions.some((tx) => tx.debtId === 'debt_rahul' && tx.tags?.includes('Received'))) {
        finalTransactions.push(newSeed9);
      }
    }
  }

  const hasDebtAutoLoan = rawDebts.some((d) => d.id === 'debt_auto_loan');
  if (hasDebtAutoLoan && !finalTransactions.some((tx) => tx.debtId === 'debt_auto_loan')) {
    const autoSeedTxs = INITIAL_TRANSACTIONS.filter(
      (tx) => tx.debtId === 'debt_auto_loan' || tx.id === 'tx_seed_auto_dealer_payment'
    );
    finalTransactions.push(...autoSeedTxs);
  }

  // Update debts principal and currentBalance from getDebtContactSummary
  let updatedDebts = rawDebts;
  if (updatedDebts.length > 0) {
    updatedDebts = updatedDebts.map((d: Debt) => {
      const summary = getDebtContactSummary(d, finalTransactions);
      return {
        ...d,
        currentBalance: Math.abs(summary.netBalance),
        type: summary.netBalance >= 0 ? 'lent' : 'borrowed',
        status: Math.abs(summary.netBalance) <= 0.001 ? 'settled' : 'active',
        principalAmount: Math.max(d.principalAmount || 0, Math.abs(summary.netBalance)),
      };
    });
  }

  // Dedicated Audit Ledger Migration (Isolate balance adjustments from transactions)
  let finalAdjustments: AccountAdjustment[] = Array.isArray(parsed.accountAdjustments)
    ? [...parsed.accountAdjustments]
    : [];
  const existingAdjIds = new Set(finalAdjustments.map((a) => a.id));

  const legacyAdjustmentTxs: Transaction[] = [];
  const cleanTransactions: Transaction[] = [];

  finalTransactions.forEach((tx) => {
    const isLegacyAdj =
      tx.isBalanceAdjustment === true ||
      tx.categoryName === 'Adjustment' ||
      (tx.tags && tx.tags.includes('BalanceAdjustment'));

    if (isLegacyAdj) {
      legacyAdjustmentTxs.push(tx);
    } else {
      cleanTransactions.push(tx);
    }
  });

  if (legacyAdjustmentTxs.length > 0) {
    const accountBalanceDiffMap = new Map<string, number>();

    legacyAdjustmentTxs.forEach((tx) => {
      const diff = tx.type === 'income' ? tx.amount : -tx.amount;
      const targetAccId = tx.fromAccountId;
      if (targetAccId) {
        accountBalanceDiffMap.set(
          targetAccId,
          (accountBalanceDiffMap.get(targetAccId) || 0) + diff
        );
      }

      const adjId = `adj_${tx.id}`;
      if (!existingAdjIds.has(adjId)) {
        let parsedNewBalance: number | null = null;
        const match = tx.note?.match(/Balance Adjustment to ₹\s*([0-9,.]+)/i);
        if (match) {
          const num = parseFloat(match[1].replace(/,/g, ''));
          if (!isNaN(num)) parsedNewBalance = num;
        }

        const fallbackNewBalance = parsedNewBalance !== null ? parsedNewBalance : tx.amount;
        const oldBalance = fallbackNewBalance - diff;

        finalAdjustments.push({
          id: adjId,
          accountId: targetAccId || '',
          oldBalance,
          newBalance: fallbackNewBalance,
          difference: diff,
          timestamp: tx.createdAt || tx.date,
          note: tx.note ? tx.note.replace(/^Adjustment:\s*/i, '') : 'Balance adjustment',
        });
        existingAdjIds.add(adjId);
      }
    });

    // Update rawAccounts initialBalance with diff so recalculateBalances without legacy tx keeps exact balance
    rawAccounts = rawAccounts.map((acc) => {
      const diff = accountBalanceDiffMap.get(acc.id) || 0;
      if (diff !== 0) {
        return {
          ...acc,
          initialBalance: (acc.initialBalance || 0) + diff,
        };
      }
      return acc;
    });

    finalTransactions = cleanTransactions;
  }

  // Remove legacy system adjustment categories from categories list
  let finalCategories: Category[] = Array.isArray(parsed.categories) ? [...parsed.categories] : [];
  finalCategories = finalCategories.filter(
    (c) => c.name.toLowerCase() !== 'adjustment' && c.id !== 'cat_adjustment'
  );

  // Ensure essential investment categorization categories exist
  if (!finalCategories.some((c) => c.id === 'cat_capital_gains')) {
    finalCategories.push({
      id: 'cat_capital_gains',
      name: 'Capital Gains & Profit Booked',
      type: 'income',
      icon: 'TrendingUp',
      color: '#10b981',
      isDefault: true,
    });
  }
  if (!finalCategories.some((c) => c.id === 'cat_investment_loss')) {
    finalCategories.push({
      id: 'cat_investment_loss',
      name: 'Investment Losses',
      type: 'expense',
      icon: 'TrendingDown',
      color: '#ef4444',
      isDefault: true,
    });
  }
  if (!finalCategories.some((c) => c.id === 'cat_investment_taxes')) {
    finalCategories.push({
      id: 'cat_investment_taxes',
      name: 'Investment Charges & Taxes',
      type: 'expense',
      icon: 'Receipt',
      color: '#8b5cf6',
      isDefault: true,
    });
  }
  if (!finalCategories.some((c) => c.id === 'cat_bond_interest')) {
    finalCategories.push({
      id: 'cat_bond_interest',
      name: 'Bonds Interest',
      type: 'income',
      icon: 'Landmark',
      color: '#f59e0b',
      isDefault: true,
    });
  }

  // Migration: Convert any old PF subscription transactions logged as expenses into transfers
  const tempRecalcHoldings = (parsed.holdings || []).map((h: InvestmentHolding) =>
    h.transactions && h.transactions.length > 0 ? recomputeHoldingFromLedger(h, h.transactions) : h
  );
  const pfHoldingIds = new Set(tempRecalcHoldings.filter((h: InvestmentHolding) => h.assetType === 'pf').map((h: InvestmentHolding) => h.id));
  const dematAcc = rawAccounts.find((a: Account) => a.type === 'demat') || rawAccounts[0];

  finalTransactions = finalTransactions.map((tx: Transaction) => {
    if (tx.investmentId && pfHoldingIds.has(tx.investmentId) && tx.type === 'expense' && !tx.toAccountId) {
      return {
        ...tx,
        type: 'transfer' as const,
        toAccountId: dematAcc ? dematAcc.id : tx.fromAccountId,
        toAccountName: dematAcc ? dematAcc.name : 'Investment Account',
        categoryName: 'Transfer',
      };
    }
    return tx;
  });

  // Re-sync all account balances from transactions to ensure 100% consistency with passbook
  const recalculatedAccounts = recalculateBalances(rawAccounts, finalTransactions);

  // Re-sync holdings from transaction ledgers so CMP reflects the transaction with latest date
  const recalculatedHoldings = (parsed.holdings || []).map((h: InvestmentHolding) => {
    const recomputed = h.transactions && h.transactions.length > 0
      ? recomputeHoldingFromLedger(h, h.transactions)
      : h;

    // Hydrate missing previousClosePrice (e.g. from prior localStorage schema or legacy data)
    if (!recomputed.previousClosePrice || recomputed.previousClosePrice <= 0) {
      const seedMatch = INITIAL_HOLDINGS.find(
        (ih) => ih.id === recomputed.id || ih.symbol === recomputed.symbol
      );
      if (seedMatch?.previousClosePrice) {
        return {
          ...recomputed,
          previousClosePrice: seedMatch.previousClosePrice,
          previousCloseDate: seedMatch.previousCloseDate || '2026-10-15',
        };
      }
    }
    return recomputed;
  });

  let finalHoldings = recalculatedHoldings;

  finalHoldings = finalHoldings.map((h: InvestmentHolding) => {
    if (h.id === 'inv_sgb' || h.symbol === 'SGB2028IV') {
      return {
        ...h,
        couponRate: h.couponRate || 2.5,
        couponFrequency: h.couponFrequency || 'semi_annually',
        faceValue: h.faceValue || 5120,
        maturityDate: h.maturityDate || '2028-11-12',
      };
    }
    if (h.id === 'inv_quant' || h.symbol === 'QUANT_SC') {
      return {
        ...h,
        requiresConfirmation: false,
        confirmationReason: undefined,
        notes: h.notes && h.notes.includes('pending')
          ? 'High alpha small cap fund - Direct Plan Growth'
          : h.notes,
      };
    }
    return h;
  });

  const rawSips: SipSchedule[] =
    Array.isArray(parsed.sips) ? parsed.sips : [];
  const rawSipExecutions: SipExecutionRecord[] = parsed.sipExecutions || [];

  // Clean up any historical orphan executed logs whose transactions were deleted
  const sanitizedSipExecutions = pruneOrphanSipExecutions(rawSipExecutions, finalHoldings);
  const sanitizedSips = reconcileSipSchedules(rawSips, finalHoldings);

  const rawGroups: ExpenseGroup[] =
    Array.isArray(parsed.groups) ? parsed.groups : [];
  const rawGroupExpenses: GroupExpense[] =
    Array.isArray(parsed.groupExpenses) ? parsed.groupExpenses : [];

  // A valid Split Expenses choice is user data, not a broken legacy value.
  let rawSettings: AppSettings = parsed.settings || {};
  rawSettings = { ...rawSettings, navigationTabs: normalizeNavigationTabs(rawSettings.navigationTabs) };

  // Strip any legacy plaintext backup password before hydrating settings
  if ('autoBackupPassword' in (rawSettings as unknown as Record<string, unknown>)) {
    const { autoBackupPassword: _strippedPassword, ...restSettings } = rawSettings as AppSettings & {
      autoBackupPassword?: unknown;
    };
    rawSettings = restSettings;
  }

  // Ensure automatic backup defaults are active unless explicitly turned off
  if (!rawSettings.autoBackupSchedule) {
    rawSettings = { ...rawSettings, autoBackupSchedule: 'daily' };
  }
  if (!rawSettings.autoBackupTarget) {
    rawSettings = { ...rawSettings, autoBackupTarget: 'both' };
  }

  return {
    ...parsed,
    monthlyBudgets: normalizeMonthlyBudgets(parsed.monthlyBudgets),
    settings: rawSettings,
    transactions: finalTransactions,
    accounts: recalculatedAccounts,
    holdings: finalHoldings,
    debts: updatedDebts,
    sips: sanitizedSips,
    sipExecutions: sanitizedSipExecutions,
    groups: rawGroups,
    groupExpenses: rawGroupExpenses,
    modeBRemovedGroupTombstones:
      parsed.modeBRemovedGroupTombstones && typeof parsed.modeBRemovedGroupTombstones === 'object'
        ? parsed.modeBRemovedGroupTombstones
        : {},
    deletedGroupTombstones:
      parsed.deletedGroupTombstones && typeof parsed.deletedGroupTombstones === 'object'
        ? parsed.deletedGroupTombstones
        : {},
    groupSettlementLinks:
      parsed.groupSettlementLinks && typeof parsed.groupSettlementLinks === 'object'
        ? parsed.groupSettlementLinks
        : {},
    loans: Array.isArray(parsed.loans) ? parsed.loans : [],
    bin: Array.isArray(parsed.bin) ? pruneExpiredBinItems(parsed.bin) : [],
    categories: finalCategories,
    accountAdjustments: finalAdjustments,
    bulkActions: Array.isArray(parsed.bulkActions) ? parsed.bulkActions : [],
  };
}


const AppProviderInner: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const toastDispatch = useContext(AppToastsDispatchContext);
  const showToast = toastDispatch!.showToast;
  useEffect(() => {
    const onFailure = (event: Event) => showToast((event as CustomEvent<string>).detail, 'error');
    window.addEventListener(FILE_EXPORT_FAILED_EVENT, onFailure);
    return () => window.removeEventListener(FILE_EXPORT_FAILED_EVENT, onFailure);
  }, [showToast]);
  const dismissToast = toastDispatch!.dismissToast;
  // Synchronous initial state from localStorage or seed
  const [data, setData] = useState(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (stored) {
          const parsed = JSON.parse(stored);
          return sanitizeLoadedAppData(parsed);
        }
      }
    } catch (e) {
      console.error('Failed to parse cached FinSync data', e);
    }
    const zero = getFreshInstallData();
    return { ...zero, loans: [], monthlyBudgets: undefined };
  });

  const [isStorageHydrated, setIsStorageHydrated] = useState(false);
  const [isFreshInstall, setIsFreshInstall] = useState(true);
  // A fresh runtime starts with no accounts.  This ref distinguishes that
  // transient state from a persisted, possibly inactive ledger so onboarding
  // can provision starters without ever replacing user data.
  const persistedLedgerRef = useRef(false);
  const [storageRecoveryIssue, setStorageRecoveryIssue] = useState<string | null>(null);
  const [storageRecoverySettings, setStorageRecoverySettings] = useState<AppSettings | null>(null);
  const backupRestoreRunningRef = useRef(false);
  const resetToZeroPendingRef = useRef(false);
  const [groupAccountingRestoreVersion, setGroupAccountingRestoreVersion] = useState(0);
  const tombstonedGroupIdsRef = useRef<Set<string>>(new Set());

  const getActiveGroupAccountKey = useCallback(() => {
    const uid = getCurrentUID();
    return uid && uid !== 'user_me' ? `account:${uid}` : 'local:user_me';
  }, []);

  const hasScopedModeBTombstone = (
    tombstones: Record<string, ModeBRemovedGroupTombstone> | undefined,
    groupId: string,
    accountKey: string,
  ): boolean => {
    if (!tombstones || !groupId) return false;
    const scoped = tombstones[`${accountKey}::${groupId}`];
    if (scoped && (!scoped.accountKey || scoped.accountKey === accountKey)) return true;
    const legacy = tombstones[groupId];
    if (legacy && (!legacy.accountKey || legacy.accountKey === accountKey)) return true;
    return Object.values(tombstones).some((entry) => entry?.groupId === groupId && entry.accountKey === accountKey);
  };

  const hasScopedDeletedTombstone = (
    tombstones: Record<string, DeletedGroupTombstoneRecord> | undefined,
    groupId: string,
    accountKey: string,
  ): boolean => {
    if (!tombstones || !groupId) return false;
    const scoped = tombstones[`${accountKey}::${groupId}`];
    if (scoped && (!scoped.accountKey || scoped.accountKey === accountKey)) return true;
    const legacy = tombstones[groupId];
    if (legacy && (!legacy.accountKey || legacy.accountKey === accountKey)) return true;
    return Object.values(tombstones).some((entry) => entry?.groupId === groupId && entry.accountKey === accountKey);
  };

  // Select the surviving personal generation before any restore or startup write.
  useEffect(() => {
    let recoveryStep = 'Personal ledger';
    let recoverySettings: AppSettings | null = null;
    let recovered = false;
    let restoreCancelled = false;
    loadPersistedState(STORAGE_KEY, null).then(async (persisted: any) => {
      recoverySettings = persisted?.settings ?? data.settings;
      storageWriter.adoptPersistedGeneration(persisted);
      const legacyBudget = readLegacyBudgetSource();
      const checkpoint = await idbGet<BackupRestoreCheckpoint>(BACKUP_RESTORE_CHECKPOINT_KEY, { fresh: true });
      const resetCheckpoint = await idbGet<ResetToZeroCheckpoint>(RESET_TO_ZERO_CHECKPOINT_KEY, { fresh: true });
      const persistedLedger = Boolean(persisted && !(persisted as any)?.resetToZeroVersion);
      const preparedRestore = checkpoint?.status === 'prepared';
      const preparedNonOnboardingReset = resetCheckpoint?.status === 'prepared' && resetCheckpoint.kind !== 'onboarding';
      persistedLedgerRef.current = persistedLedger || preparedRestore || preparedNonOnboardingReset;
      setIsFreshInstall(!persistedLedgerRef.current);
      if (checkpoint?.version === 1 && checkpoint.status === 'prepared') {
        recoveryStep = 'Backup restore';
        setStorageRecoverySettings(recoverySettings);
        const hasLegacyGroupMode = checkpoint.groupRestoreMode === 'legacy-retain' || checkpoint.groupRestoreMode === 'legacy-reset';
        if (!checkpoint.personalData || !checkpoint.accountKey || (!checkpoint.groupSnapshot && !hasLegacyGroupMode)) {
          throw new Error('The prepared restore is incomplete.');
        }
        if (hasLegacyGroupMode) await getFirebaseAuth()?.authStateReady();
        const currentUid = getCurrentUID();
        if (hasLegacyGroupMode && (
          checkpoint.accountKey !== (currentUid ? `account:${currentUid}` : 'local:user_me') ||
          (checkpoint.groupAccountUid ?? 'user_me') !== (currentUid ?? 'user_me')
        )) {
          throw new Error('The signed-in account changed before backup recovery.');
        }
        if (currentUid && checkpoint.accountKey !== `account:${currentUid}`) {
          throw new Error('The signed-in account changed before backup recovery.');
        }
        if (checkpoint.groupAccountUid && currentUid && checkpoint.groupAccountUid !== currentUid) {
          throw new Error('The signed-in account changed before Group Expenses recovery.');
        }
        const prepared = await ensurePreparedRestoreIdentity(checkpoint,
          value => idbSet(BACKUP_RESTORE_CHECKPOINT_KEY, value));
        if (prepared.groupRestoreMode === 'legacy-reset' &&
            !prepared.restorePhase &&
            prepared.restoreId) {
          const report = await getGlobalGroupRepository().inspectUnpublishedGroupsForReset(prepared.groupAccountUid ?? 'user_me');
          const knownResetIds = prepared.legacyResetGroupIds;
          if (canAbandonBlockedLegacyReset({
            groupRestoreMode: prepared.groupRestoreMode,
            restoreId: prepared.restoreId,
            restorePhase: prepared.restorePhase,
            legacyResetGroupIds: knownResetIds,
          }, report)) {
            // The old coordinator guarded the group transaction before any write and
            // persisted personal data only after that transaction. Existing DB-13
            // checkpoints without a phase marker are therefore safe to abandon only
            // when every reset target is still present.
            await idbDelete(BACKUP_RESTORE_CHECKPOINT_KEY);
            restoreCancelled = true;
          }
        }
        if (!restoreCancelled) {
          const personalData = {
            ...prepared.personalData,
            monthlyBudgets: restoredMonthlyBudgets(prepared.personalData, startupMonthlyBudgets(persisted, legacyBudget)),
          };
          let phase: BackupRestoreCheckpoint['restorePhase'] = prepared.restorePhase;
          let resetGroupIds: string[] = prepared.legacyResetGroupIds ?? [];
          await resumeCoordinatedBackupRestore({
            preparedCheckpoint: prepared,
            completedCheckpoint: { version: 1, status: 'completed' },
            writeCheckpoint: value => idbSet(BACKUP_RESTORE_CHECKPOINT_KEY, value),
            clearCheckpoint: async () => { await idbDelete(BACKUP_RESTORE_CHECKPOINT_KEY); },
            restoreGroupData: async () => {
              const result = await restorePreparedGroupSnapshot(prepared);
              resetGroupIds = result.skippedDeletedGroupIds;
              if (prepared.groupRestoreMode === 'legacy-reset') {
                stripResetGroupMirrors(personalData, resetGroupIds);
              }
            },
            markGroupApplied: async () => {
              phase = 'group-applied';
              return idbSet(BACKUP_RESTORE_CHECKPOINT_KEY, {
                ...prepared,
                restorePhase: phase,
                legacyResetGroupIds: resetGroupIds,
              });
            },
            persistPersonalData: async () => {
              if (hasLegacyGroupMode && getCurrentUID() !== currentUid) {
                throw new Error('The signed-in account changed before saving the recovered ledger.');
              }
              storageWriter.scheduleSave(personalData);
              return storageWriter.flushDurable();
            },
            markPersonalApplied: async () => {
              phase = 'personal-applied';
              return idbSet(BACKUP_RESTORE_CHECKPOINT_KEY, {
                ...prepared,
                restorePhase: phase,
                legacyResetGroupIds: resetGroupIds,
              });
            },
          });
          persisted = personalData;
        }
      }
      if (checkpoint?.status === 'completed') await idbDelete(BACKUP_RESTORE_CHECKPOINT_KEY);
      if (resetCheckpoint?.version === 1 && resetCheckpoint.status === 'prepared') {
        recoveryStep = 'Reset to Zero';
        setStorageRecoverySettings(recoverySettings);
        const signedInUid = getCurrentUID();
        if (signedInUid && signedInUid !== resetCheckpoint.ownerUid) {
          throw new Error('The signed-in account changed before Reset to Zero recovery.');
        }
        if (resetCheckpoint.clearLocalGroups) {
          await getGlobalGroupRepository().purgeUnpublishedGroupsForReset(resetCheckpoint.ownerUid);
        }
        const personalData = clearResetMonthlyBudgets(resetCheckpoint.personalData);
        storageWriter.scheduleSave(personalData);
        if (!await storageWriter.flushDurable()) throw new Error('Could not finish saving Reset to Zero.');
        if (!await idbSet(RESET_TO_ZERO_CHECKPOINT_KEY, { ...resetCheckpoint, status: 'completed' })) {
          throw new Error('Could not finalize Reset to Zero recovery.');
        }
        persisted = personalData;
      }
      if (resetCheckpoint) await idbDelete(RESET_TO_ZERO_CHECKPOINT_KEY);
      const monthlyBudgets = startupMonthlyBudgets(persisted, legacyBudget);
      const hydrated = persisted
        ? { ...sanitizeLoadedAppData(persisted), monthlyBudgets }
        : { ...getFreshInstallData(), loans: [], monthlyBudgets };
      const savedMigration = await finishBudgetMigration(hydrated, legacyBudget, snapshot => {
        storageWriter.scheduleSave(snapshot);
        return storageWriter.flushDurable();
      });
      if (savedMigration) scheduledPersonalStateRef.current = hydrated;
      setData(hydrated);
      try {
        if (hydrated.settings?.isAppLockEnabled && sessionStorage.getItem('app_vault_unlocked') !== 'true') {
          setIsAppLocked(true);
        }
      } catch {}
      recovered = true;
    }).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : 'Local storage is unavailable.';
      setStorageRecoverySettings(recoverySettings);
      setStorageRecoveryIssue(`${recoveryStep} recovery stopped. ${reason}`);
    }).finally(() => {
      if (recovered) setIsStorageHydrated(true);
      capacitorLifecycle.hideSplashScreen();
    });

    // Android Lifecycle: flush state immediately when app is backgrounded or minimized
    capacitorLifecycle.setOnAppPause(() => {
      if (isAndroidAppResetRequested()) return;
      console.log('[Lifecycle]: App paused / backgrounded -> flushing storage immediately');
      dismissChartTooltips();
      storageWriter.flushImmediate();
    });
  }, []);

  const [activeTab, setActiveTabRaw] = useState<ActiveTab>('home');
  const activeTabRef = useRef<ActiveTab>(activeTab);
  activeTabRef.current = activeTab;
  const [modalOpenedFromTools, setModalOpenedFromTools] = useState<string | null>(null);
  const [tabWhenToolOpened, setTabWhenToolOpened] = useState<ActiveTab | null>(null);
  const [isExtendedToolsOpen, setIsExtendedToolsOpen] = useState(false);

  const markModalOpenedFromTools = useCallback((modalId: string) => {
    setModalOpenedFromTools(modalId);
    setTabWhenToolOpened(activeTabRef.current);
  }, []);

  const clearModalOpenedFromTools = useCallback(() => {
    setModalOpenedFromTools(null);
    setTabWhenToolOpened(null);
  }, []);

  const setActiveTab = useCallback((tab: ActiveTab, options?: { preserveAccountId?: boolean; accountId?: string | null }) => {
    dismissChartTooltips();
    // Capture current active tab scroll before switching tabs
    navigationManager.saveTabScroll(activeTab);
    navigationManager.startTransition(tab);
    // When switching active tab explicitly, clear any tool modal origin so it doesn't reopen extended tools
    setModalOpenedFromTools(null);
    setTabWhenToolOpened(null);
    setIsExtendedToolsOpen(false);
    setSelectedHoldingId(null);
    setDrilldownCategory(null);
    setSelectedDebtId(null);
    setSelectedGroupId(null);

    if (options?.accountId !== undefined) {
      setSelectedAccountId(options.accountId);
    } else if (!options?.preserveAccountId) {
      setSelectedAccountId(null);
    }

    setActiveTabRaw(tab);
  }, [activeTab]);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [selectedHoldingId, setSelectedHoldingId] = useState<string | null>(null);
  const [drilldownCategory, setDrilldownCategory] = useState<any | null>(null);
  const [selectedDebtId, setSelectedDebtId] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);

  // Modals
  const [transactionOpening, setTransactionOpening] = useState<AppContextType['transactionOpening']>(null);
  const transactionOpeningId = useRef(0);
  const isTransactionModalOpen = transactionOpening !== null;

  const openTransactionModal = (initialType: TransactionType = 'expense', initialAccountId?: string, options?: { autofocusAmount?: boolean }) => {
    const opening = {
      id: ++transactionOpeningId.current,
      type: initialType,
      accountId: initialAccountId ?? null,
      autofocusAmount: options?.autofocusAmount === true,
    };
    setTransactionOpening(current => current ?? opening);
    window.dispatchEvent(new CustomEvent('finsync:open-transaction-modal', { detail: { type: initialType, accountId: initialAccountId } }));
  };
  const closeTransactionModal = () => setTransactionOpening(null);
  const [isSearchModalOpen, setIsSearchModalOpen] = useState(false);
  const [isDebtsModalOpen, setIsDebtsModalOpen] = useState(false);

  const openSplitExpenses = () => {
    setActiveTab('split_expenses');
  };

  const openDebts = () => {
    setActiveTab('debts');
  };
  const [isRecurringModalOpen, setIsRecurringModalOpen] = useState(false);
  const [isSipManagerOpen, setIsSipManagerOpen] = useState(false);
  const [isUpdatingNavs, setIsUpdatingNavs] = useState(false);
  const [priceMetaMap, setPriceMetaMap] = useState<Map<string, AssetPriceMeta>>(new Map());
  const [isSyncingPrices, setIsSyncingPrices] = useState(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'help_guide' | 'profile' | 'customize' | 'theme' | 'csv_engine' | 'security' | 'bank_accounts' | 'liquid_wealth' | 'data' | 'maintenance' | 'all'>('all');
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [driveAuthorizedUid, setDriveAuthorizedUid] = useState<string | null>(null);
  useEffect(() => {
    setNotificationAccountUid(googleUser?.uid ?? null);
    setGroupExpenseNotificationAccountUid(googleUser?.uid ?? null);
  }, [googleUser?.uid]);

  useEffect(() => {
    let cancelled = false;
    setDriveAuthorizedUid(null);
    if (googleUser) {
      void getOrRefreshDriveToken().then(token => {
        if (token && !cancelled) setDriveAuthorizedUid(googleUser.uid);
      }).catch(() => {});
    }
    return () => { cancelled = true; };
  }, [googleUser]);

  const [isBackupModalOpen, setIsBackupModalOpen] = useState(false);
  const [backupModalInitialTab, setBackupModalInitialTab] = useState<'file' | 'drive' | 'auto' | 'bin'>('file');

  const openBackupModal = (tab: 'file' | 'drive' | 'auto' | 'bin' = 'file') => {
    setBackupModalInitialTab(tab);
    setIsBackupModalOpen(true);
  };

  const [isBinOpen, setIsBinOpen] = useState(false);

  const openBin = () => setIsBinOpen(true);

  const [liveTourState, setLiveTourState] = useState<{ trackId: LiveTourTrackId; stepIndex: number } | null>(null);
  const isLiveTourActive = Boolean(liveTourState);

  const stopLiveTour = useCallback(() => {
    setLiveTourState(null);
  }, []);

  const startLiveTour = useCallback(
    (trackId: LiveTourTrackId = 'full', startIndex = 0) => {
      const steps = getStepsForTrack(trackId);
      if (steps.length === 0) return;
      const clampedIndex = Math.max(0, Math.min(startIndex, steps.length - 1));
      setIsSettingsModalOpen(false);
      setIsProfileHubOpen(false);
      setIsExtendedToolsOpen(false);
      setIsSearchModalOpen(false);
      setLiveTourState({ trackId, stepIndex: clampedIndex });
    },
    []
  );

  const nextLiveTourStep = useCallback(() => {
    setLiveTourState((prev) => {
      if (!prev) return null;
      const steps = getStepsForTrack(prev.trackId);
      if (prev.stepIndex + 1 >= steps.length) {
        return null;
      }
      return { ...prev, stepIndex: prev.stepIndex + 1 };
    });
  }, []);

  const prevLiveTourStep = useCallback(() => {
    setLiveTourState((prev) => {
      if (!prev) return null;
      return { ...prev, stepIndex: Math.max(0, prev.stepIndex - 1) };
    });
  }, []);

  const goToLiveTourStep = useCallback((index: number) => {
    setLiveTourState((prev) => {
      if (!prev) return null;
      const steps = getStepsForTrack(prev.trackId);
      const clamped = Math.max(0, Math.min(index, steps.length - 1));
      return { ...prev, stepIndex: clamped };
    });
  }, []);

  // Automated 30-Day Recycle Bin Prune on mount
  useEffect(() => {
    if (data.bin && data.bin.length > 0) {
      const pruned = pruneExpiredBinItems(data.bin);
      if (pruned.length !== data.bin.length) {
        setData((prev: any) => ({ ...prev, bin: pruned }));
      }
    }
  }, []);

  // Initialize client-side Firebase Auth listener for Google Drive session
  useEffect(() => {
    const unsubscribe = initGoogleAuth(
      (user) => setGoogleUser(user),
      () => setGoogleUser(null)
    );
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, []);

  // Hydrate registered identity profile per Firebase Auth UID on sign-in / auth restore (single targeted read, no continuous listener)
  useEffect(() => {
    if (!isStorageHydrated) return;
    if (!googleUser?.uid) return;
    let cancelled = false;
    const uid = googleUser.uid;
    if (isAccountDeletionInProgress(uid)) return;
    const authEmail = (googleUser.email || '').trim().toLowerCase();
    const authName = (googleUser.displayName || '').trim();
    const emailVerified = googleUser.emailVerified !== false && Boolean(authEmail);

    const cached = loadRegisteredProfileCache(uid);
    if (cached) {
      updateUserProfile(
        {
          uid,
          email: authEmail || cached.email,
          name: authName || cached.name || data.settings?.userProfile?.name || '',
          mobile: cached.mobile || data.settings?.userProfile?.mobile || '',
          emailVerified,
          registrationCompleted: cached.registrationCompleted,
          registeredAt: cached.registeredAt || data.settings?.userProfile?.registeredAt,
        },
        { silent: true, registrationConfirmed: true }
      );
    }

    const profileAtStart = loadRegisteredProfileCache(uid)?.updatedAt;
    const canApplyProfile = () => !cancelled && getCurrentUID() === uid && !isAccountDeletionInProgress(uid) &&
      loadRegisteredProfileCache(uid)?.updatedAt === profileAtStart;
    void fetchRegisteredUserProfile(uid, () => false).then((remote) => {
      if (!canApplyProfile()) return;
      const mergedName =
        (remote?.name || authName || cached?.name || data.settings?.userProfile?.name || '').trim();
      const mergedEmail = (authEmail || remote?.email || cached?.email || '').trim().toLowerCase();
      const mergedMobile = (remote?.mobile || cached?.mobile || '').trim();
      const validMobile = isValidIndianMobile(mergedMobile) ? mergedMobile : '';
      const isComplete = Boolean(remote?.registrationCompleted && remote.email === mergedEmail &&
        mergedName && mergedEmail && emailVerified && validMobile);
      const registeredAt =
        remote?.registeredAt || cached?.registeredAt || data.settings?.userProfile?.registeredAt || '';

      if (mergedEmail) {
        saveRegisteredProfileCache({
          uid,
          name: mergedName || mergedEmail.split('@')[0],
          email: mergedEmail,
          mobile: validMobile,
          emailVerified,
          registrationCompleted: isComplete,
          registeredAt,
        });
      }

      setData((prev: any) => {
        const prevProfile: UserProfile = prev.settings?.userProfile || defaultUserProfile;
        const nextProfile: UserProfile = {
          ...prevProfile,
          uid,
          name: mergedName || prevProfile.name,
          email: mergedEmail || prevProfile.email,
          mobile: validMobile || prevProfile.mobile || '',
          emailVerified,
          registrationCompleted: isComplete,
          registeredAt: registeredAt || prevProfile.registeredAt,
        };
        const nextData = {
          ...prev,
          settings: {
            ...(prev.settings || {}),
            userProfile: nextProfile,
          },
        };
        storageWriter.scheduleSave(nextData);
        return nextData;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [isStorageHydrated, googleUser?.uid]);

  // Automated Daily & Weekly Scheduled Encrypted Backups Engine
  const latestDataForBackupRef = useRef(data);
  latestDataForBackupRef.current = data;
  const latestGoogleUserRef = useRef(googleUser);
  latestGoogleUserRef.current = googleUser;
  const autoBackupRunningRef = useRef(false);

  const runScheduledAutoBackupCheck = useCallback(async () => {
    if (!isStorageHydrated || autoBackupRunningRef.current || isAndroidAppResetRequested()) return;
    const currentData = latestDataForBackupRef.current;
    // Do not capture the transient fresh-install/onboarding shell.  Existing
    // ledgers without a historical completion marker remain eligible.
    if (currentData?.settings?.onboardingInProgress === true) return;
    if (!persistedLedgerRef.current && !currentData?.settings?.hasCompletedOnboarding) return;
    const effectiveSchedule = currentData?.settings?.autoBackupSchedule || 'daily';
    if (effectiveSchedule === 'off') return;

    autoBackupRunningRef.current = true;
    try {
      const activeUser = latestGoogleUserRef.current;
      const exportPayload = await buildExportStateWithActiveTombstones(currentData);
      if (isAndroidAppResetRequested()) return;
      await checkAndExecuteAutoBackup(exportPayload, currentData.settings, {
        user: activeUser
          ? { uid: activeUser.uid, email: activeUser.email, displayName: activeUser.displayName }
          : null,
        onBackupResult: (res) => {
          if (!res.executed) return;
          const settingUpdates: Partial<AppSettings> = {
            lastAutoBackupTimestamp: res.timestamp,
          };
          if (res.localSucceeded) {
            settingUpdates.lastAutoLocalBackupTimestamp = res.timestamp;
          }
          if (res.driveSucceeded) {
            settingUpdates.lastAutoDriveBackupTimestamp = res.timestamp;
          }
          updateSettings(settingUpdates, { silent: true });
        },
        onDriveBackupSuccess: (file) => {
          const user = latestGoogleUserRef.current;
          if (!user || getCurrentUID() !== user.uid) return;
          recordSuccessfulCloudBackup(user.uid, file);
        },
      });
    } finally {
      autoBackupRunningRef.current = false;
    }
  }, [isStorageHydrated]);

  useEffect(() => {
    if (!isStorageHydrated) return;
    void runScheduledAutoBackupCheck();
  }, [
    isStorageHydrated,
    googleUser?.uid,
    data.settings.autoBackupSchedule,
    data.settings.autoBackupTarget,
    data.settings.lastAutoLocalBackupTimestamp,
    data.settings.lastAutoDriveBackupTimestamp,
    runScheduledAutoBackupCheck,
  ]);

  useEffect(() => {
    if (!isStorageHydrated || typeof window === 'undefined') return;
    const handleOnlineOrResume = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void runScheduledAutoBackupCheck();
    };
    window.addEventListener('online', handleOnlineOrResume);
    document.addEventListener('visibilitychange', handleOnlineOrResume);
    const intervalId = window.setInterval(() => {
      void runScheduledAutoBackupCheck();
    }, 15 * 60 * 1000);

    return () => {
      window.removeEventListener('online', handleOnlineOrResume);
      document.removeEventListener('visibilitychange', handleOnlineOrResume);
      window.clearInterval(intervalId);
    };
  }, [isStorageHydrated, runScheduledAutoBackupCheck]);

  // Automated Historical Price Resolution Engine: Initial Load & Active Holdings Sync
  useEffect(() => {
    if (!isStorageHydrated) return;
    let isMounted = true;

    const initAndSync = async () => {
      try {
        const metaMap = await getAllAssetMeta();
        if (isMounted && metaMap.size > 0) {
          setPriceMetaMap(metaMap);
          // Sync existing holdings with latest prices from IndexedDB
          setData((prev: any) => {
            const nextHoldings = (prev.holdings || []).map((h: InvestmentHolding) => {
              const ident = getAssetIdentification(h);
              if (ident && metaMap.has(ident.assetKey)) {
                const m = metaMap.get(ident.assetKey)!;
                if (m.latestPrice > 0) {
                  return {
                    ...h,
                    currentPrice: m.latestPrice,
                    lastPriceUpdate: m.latestDate,
                    previousClosePrice: m.previousClosePrice || h.previousClosePrice,
                    previousCloseDate: m.previousCloseDate || h.previousCloseDate,
                  };
                }
              }
              return h;
            });
            return { ...prev, holdings: nextHoldings };
          });
        }

        // Trigger smart holiday & offline aware background sync for active holdings (quantity > 0)
        setIsSyncingPrices(true);
        setIsUpdatingNavs(true);
        const updatedMeta = await syncActiveAssetsPrices(data.holdings || []);
        if (isMounted) {
          setPriceMetaMap(updatedMeta);
          setData((prev: any) => {
            const nextHoldings = (prev.holdings || []).map((h: InvestmentHolding) => {
              const ident = getAssetIdentification(h);
              if (ident && updatedMeta.has(ident.assetKey)) {
                const m = updatedMeta.get(ident.assetKey)!;
                if (m.latestPrice > 0) {
                  return {
                    ...h,
                    currentPrice: m.latestPrice,
                    lastPriceUpdate: m.latestDate,
                    previousClosePrice: m.previousClosePrice || h.previousClosePrice,
                    previousCloseDate: m.previousCloseDate || h.previousCloseDate,
                  };
                }
              }
              return h;
            });
            return { ...prev, holdings: nextHoldings };
          });
        }
      } catch (err) {
        console.warn('[PriceSync] Silent fallback to local cache:', err);
      } finally {
        if (isMounted) {
          setIsSyncingPrices(false);
          setIsUpdatingNavs(false);
        }
      }
    };

    initAndSync();

    return () => {
      isMounted = false;
    };
  }, []);

  const [settingsTargetSection, setSettingsTargetSection] = useState<'home' | 'analytics' | 'networth' | 'investments' | 'navigation' | 'defaults' | null>(null);

  const openSettingsTab = (
    tab: 'help_guide' | 'profile' | 'customize' | 'theme' | 'csv_engine' | 'security' | 'bank_accounts' | 'liquid_wealth' | 'data' | 'maintenance' | 'all',
    targetSection?: 'home' | 'analytics' | 'networth' | 'investments' | 'navigation' | 'defaults'
  ) => {
    setSettingsInitialTab(tab);
    if (targetSection) {
      setSettingsTargetSection(targetSection);
    } else {
      setSettingsTargetSection(null);
    }
    setIsSettingsModalOpen(true);
  };

  const [isCustomizeModalOpen, setIsCustomizeModalOpen] = useState(false);
  const [isCategoriesModalOpen, setIsCategoriesModalOpen] = useState(false);
  const [isInvestmentCSVModalOpen, setIsInvestmentCSVModalOpen] = useState(false);
  const [isTradeModalOpen, setIsTradeModalOpen] = useState(false);
  const [tradeModalInitialType, setTradeModalInitialType] = useState<'stock' | 'mutual_fund'>('stock');
  const [tradeModalInitialHoldingId, setTradeModalInitialHoldingId] = useState<string | undefined>(undefined);
  const [tradeModalInitialAction, setTradeModalInitialAction] = useState<'buy' | 'sell' | undefined>(undefined);

  const openTradeModal = (
    type: 'stock' | 'mutual_fund' = 'stock',
    holdingId?: string,
    action?: 'buy' | 'sell'
  ) => {
    setTradeModalInitialType(type);
    setTradeModalInitialHoldingId(holdingId);
    setTradeModalInitialAction(action);
    setIsTradeModalOpen(true);
  };
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [isProfileHubOpen, setIsProfileHubOpen] = useState(false);
  const [isAllTransactionsModalOpen, setIsAllTransactionsModalOpen] = useState(false);
  const [allTransactionsTypeFilter, setAllTransactionsTypeFilter] = useState<'all' | 'expense' | 'income'>('all');
  const [allTransactionsDateFilter, setAllTransactionsDateFilter] = useState<string>('all');
  const [allTransactionsStartDate, setAllTransactionsStartDate] = useState<string>('');
  const [allTransactionsEndDate, setAllTransactionsEndDate] = useState<string>('');

  const openAllTransactionsFiltered = (
    type: 'all' | 'expense' | 'income' = 'all',
    dateFilter: string = 'all',
    startDate?: string,
    endDate?: string
  ) => {
    setAllTransactionsTypeFilter(type);
    setAllTransactionsDateFilter(dateFilter);
    setAllTransactionsStartDate(startDate || '');
    setAllTransactionsEndDate(endDate || '');
    setIsAllTransactionsModalOpen(true);
  };

  const [isAnalysisExportModalOpen, setIsAnalysisExportModalOpen] = useState(false);
  const [analysisExportInitialScope, setAnalysisExportInitialScope] = useState<'all' | 'analytics' | 'investments'>('all');

  const openAnalysisExportModal = (scope: 'all' | 'analytics' | 'investments' = 'all') => {
    setAnalysisExportInitialScope(scope);
    setIsAnalysisExportModalOpen(true);
  };

  const [isHtmlReportViewerOpen, setIsHtmlReportViewerOpen] = useState(false);
  const [htmlReportPayload, setHtmlReportPayload] = useState<HtmlReportPayload | null>(null);

  const openHtmlReportViewer = useCallback((payload: HtmlReportPayload) => {
    setHtmlReportPayload(payload);
    setIsHtmlReportViewerOpen(true);
  }, []);

  const closeHtmlReportViewer = useCallback(() => {
    setIsHtmlReportViewerOpen(false);
  }, []);

  const [isLoansModalOpen, setIsLoansModalOpen] = useState(false);
  const [isNotificationsModalOpen, setIsNotificationsModalOpen] = useState(false);
  const [isNetWorthModalOpen, setIsNetWorthModalOpen] = useState(false);
  const [isBulkActionsModalOpen, setIsBulkActionsModalOpen] = useState(false);
  const [isBudgetModalOpen, setIsBudgetModalOpen] = useState(false);
  const [isCalendarModalOpen, setIsCalendarModalOpen] = useState(false);

  const openBudgetModal = () => setIsBudgetModalOpen(true);
  const openCalendarModal = () => setIsCalendarModalOpen(true);

  const handleModalToolClosed = useCallback((modalId: string) => {
    setModalOpenedFromTools((current) => {
      if (current === modalId) {
        setIsExtendedToolsOpen(true);
        return null;
      }
      return current;
    });
  }, []);



  // One owner for active-app reminders. Wake at the next enabled deadline,
  // or recheck when the app becomes visible or the underlying data changes.
  useEffect(() => {
    if (!isStorageHydrated) return;
    const reminderData = {
      accountUid: googleUser?.uid ?? null,
      accounts: data.accounts, transactions: data.transactions, holdings: data.holdings,
      recurring: data.recurring, sips: data.sips, loans: data.loans, debts: data.debts,
    };
    let current = true;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const evaluate = () => {
      clearTimeout(timer);
      if (!current || document.hidden) return;
      const nextAt = evaluateOfflineReminders(reminderData);
      if (Number.isFinite(nextAt)) timer = setTimeout(evaluate, Math.max(1, nextAt - Date.now()));
    };
    const refresh = () => {
      if (!current || document.hidden) return;
      evaluate();
      const request = ++generation;
      void syncAllNativeScheduledReminders(reminderData, () => current && generation === request);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener(NOTIFICATION_SETTINGS_CHANGED, refresh);
    return () => {
      current = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener(NOTIFICATION_SETTINGS_CHANGED, refresh);
    };
  }, [isStorageHydrated, googleUser?.uid, data.accounts, data.transactions, data.holdings, data.recurring, data.debts, data.sips, data.loans]);

  const pendingAdjustmentReviews = useRef(new Map<string, AdjustmentReviewNotice>());

  // User Profile
  const defaultUserProfile: UserProfile = {
    name: 'FinSync User',
    avatarUrl: '',
    email: '',
    tagline: 'Personal Account',
  };

  const userProfile: UserProfile = data.settings?.userProfile || defaultUserProfile;

  const updateUserProfile = (profileUpdates: Partial<UserProfile>, options?: { silent?: boolean; registrationConfirmed?: boolean }) => {
    let computedProfileForSync: UserProfile | null = null;
    const activeUid = profileUpdates.uid || googleUser?.uid;

    setData((prev: any) => {
      const prevProfile: UserProfile = prev.settings?.userProfile || defaultUserProfile;
      const rawMobile =
        profileUpdates.mobile !== undefined ? profileUpdates.mobile : prevProfile.mobile;
      const trimmedMobile = typeof rawMobile === 'string' ? rawMobile.trim() : '';
      const validMobile = isValidIndianMobile(trimmedMobile) ? trimmedMobile : trimmedMobile;
      const nextEmail = (
        profileUpdates.email !== undefined
          ? profileUpdates.email
          : prevProfile.email || googleUser?.email || ''
      )
        .trim()
        .toLowerCase();
      const nextEmailVerified =
        profileUpdates.emailVerified !== undefined
          ? profileUpdates.emailVerified
          : googleUser?.uid
          ? googleUser.emailVerified !== false && Boolean(nextEmail)
          : prevProfile.emailVerified;
      const nextName = (
        profileUpdates.name !== undefined ? profileUpdates.name : prevProfile.name
      ).trim();
      const confirmed = getConfirmedRegisteredProfile(activeUid, nextEmail);
      const isComplete = Boolean(
        confirmed &&
          nextName &&
          nextEmailVerified &&
          isValidIndianMobile(validMobile)
      );
      const nextRegisteredAt = isComplete
        ? confirmed?.registeredAt || profileUpdates.registeredAt
        : undefined;

      const nextProfile: UserProfile = {
        ...prevProfile,
        ...profileUpdates,
        uid: activeUid || prevProfile.uid,
        name: nextName || prevProfile.name,
        email: nextEmail,
        mobile: validMobile,
        emailVerified: nextEmailVerified,
        registrationCompleted: isComplete,
        registeredAt: nextRegisteredAt,
      };
      computedProfileForSync = nextProfile;

      const nextData = {
        ...prev,
        settings: {
          ...(prev.settings || {}),
          userProfile: nextProfile,
        },
      };
      storageWriter.scheduleSave(nextData);
      return nextData;
    });

    if (activeUid && computedProfileForSync) {
      const syncProfile: UserProfile = computedProfileForSync;
      if (syncProfile.email) {
        saveRegisteredProfileCache({
          uid: activeUid,
          name: syncProfile.name,
          email: syncProfile.email,
          mobile: isValidIndianMobile(syncProfile.mobile) ? syncProfile.mobile!.trim() : '',
          emailVerified: Boolean(syncProfile.emailVerified),
          registrationCompleted: Boolean(syncProfile.registrationCompleted),
          registeredAt: syncProfile.registeredAt || '',
        });
      }
      if (!options?.registrationConfirmed && googleUser?.uid === activeUid && syncProfile.registrationCompleted && syncProfile.email && syncProfile.mobile) {
        void syncRegisteredUserProfile({
          uid: activeUid,
          displayName: syncProfile.name,
          email: syncProfile.email,
          mobile: syncProfile.mobile,
          emailVerified: Boolean(syncProfile.emailVerified),
          registeredAt: syncProfile.registeredAt,
        });
      }
    }

    if (!options?.silent) {
      showToast('Profile updated successfully', 'success');
    }
  };

  const scheduledPersonalStateRef = useRef<typeof data>();
  // Persist immediately to hard storage on every change once initial storage hydration finishes
  useEffect(() => {
    if (!isStorageHydrated || backupRestoreRunningRef.current ||
        isAndroidAppResetRequested() || scheduledPersonalStateRef.current === data) return;
    scheduledPersonalStateRef.current = data;
    storageWriter.scheduleSave(data);
  }, [data, isStorageHydrated]);

  const saveMonthlyBudget = (monthKey: string, update: MonthlyBudgetUpdate): boolean => {
    if (!isStorageHydrated || backupRestoreRunningRef.current || resetToZeroPendingRef.current) {
      showToast('Wait for the personal ledger to finish loading, restoring or resetting.', 'info');
      return false;
    }
    const updatedAt = new Date().toISOString();
    setData((previous: typeof data) => ({
      ...previous,
      monthlyBudgets: updateMonthlyBudget(previous.monthlyBudgets ?? EMPTY_MONTHLY_BUDGETS, monthKey, update, updatedAt),
    }));
    return true;
  };

  // Track system OS color-scheme preference for real-time reactivity
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return true;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => {
      setSystemPrefersDark(e.matches);
    };
    mediaQuery.addEventListener('change', handler);
    return () => mediaQuery.removeEventListener('change', handler);
  }, []);

  const themePreference: AppTheme = data.settings?.theme || 'light';
  const isDark: boolean =
    themePreference === 'system'
      ? systemPrefersDark
      : themePreference === 'dark' || themePreference === 'black';
  const isBlack: boolean = themePreference === 'black';
  const resolvedTheme: 'dark' | 'black' | 'light' = !isDark ? 'light' : (isBlack ? 'black' : 'dark');

  // Synchronize .dark and .theme-black classes on html element, native color-scheme, data-theme, and meta theme-color
  useEffect(() => {
    const root = document.documentElement;
    const surfaceColor = isBlack ? '#000000' : (isDark ? '#090d16' : '#f8fafc');
    root.classList.toggle('dark', isDark);
    root.classList.toggle('theme-black', isBlack);
    root.style.colorScheme = isDark ? 'dark' : 'light';
    root.dataset.theme = resolvedTheme;
    root.style.setProperty('--app-bg', surfaceColor);
    root.style.backgroundColor = surfaceColor;

    // Update browser chrome / Android navigation status bar color
    const themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', surfaceColor);
    }

    void capacitorLifecycle.setSystemBarTheme(resolvedTheme);
  }, [isDark, isBlack, resolvedTheme]);

  const autoRecToastCountRef = useRef(0);

  // Check and auto-execute due recurring transactions once IndexedDB hydration completes
  useEffect(() => {
    if (!isStorageHydrated) return;
    if (!data.settings?.autoProcessRecurring) return;

    const todayStr = toInputDate(new Date());
    const MAX_CATCHUP_CYCLES = 24;
    let shouldNotify = false;

    setData((prev: any) => {
      if (!prev.settings?.autoProcessRecurring) return prev;
      let executedCount = 0;
      let changed = false;
      const newTransactions: Transaction[] = [];
      let workingTransactions: Transaction[] = [...(prev.transactions || [])];

      const updatedRecurring = (prev.recurring || []).map((rec: RecurringTransaction, idx: number) => {
        if (!rec.isActive || !rec.autoExecute) return rec;
        let cursorDate = rec.nextExecutionDate;
        if (!cursorDate || cursorDate > todayStr) return rec;

        let cyclesProcessed = 0;
        let lastExecutedDate = rec.lastExecutedDate;

        while (cursorDate <= todayStr && cyclesProcessed < MAX_CATCHUP_CYCLES) {
          cyclesProcessed++;
          const alreadyDone = isRecurringAlreadyExecuted(rec, cursorDate, workingTransactions);
          const nextCursor = advanceRecurringDate(cursorDate, rec.frequency, rec.startDate);

          if (!alreadyDone) {
            executedCount++;
            const newTx: Transaction = {
              id: `tx_rec_${Date.now()}_${idx}_${cyclesProcessed}`,
              date: cursorDate,
              amount: rec.amount,
              type: rec.type,
              categoryId: rec.categoryId || 'cat_misc',
              categoryName: rec.categoryName || 'Recurring',
              fromAccountId: rec.fromAccountId,
              fromAccountName: rec.fromAccountName,
              toAccountId: rec.toAccountId,
              toAccountName: rec.toAccountName,
              note: `[Auto-Recurring] ${rec.name}${rec.note ? ' - ' + rec.note : ''}`,
              tags: [...(rec.tags || []), 'Scheduled', 'AutoRecurring'],
              recurringId: rec.id,
              recurringExecutionDate: cursorDate,
              createdAt: new Date().toISOString(),
            };
            newTransactions.push(newTx);
            workingTransactions = [newTx, ...workingTransactions];
            lastExecutedDate = cursorDate;
            changed = true;
          } else {
            changed = true;
          }

          if (nextCursor <= cursorDate) break;
          cursorDate = nextCursor;
        }

        return {
          ...rec,
          lastExecutedDate,
          nextExecutionDate: cursorDate,
        };
      });

      if (!changed && executedCount === 0) return prev;

      if (executedCount > 0) {
        autoRecToastCountRef.current = executedCount;
        shouldNotify = true;
      }

      const recalculated = executedCount > 0
        ? recalculateBalances(prev.accounts, workingTransactions, prev.holdings)
        : prev.accounts;

      return {
        ...prev,
        accounts: recalculated,
        transactions: workingTransactions,
        recurring: updatedRecurring,
      };
    });

    const timer = setTimeout(() => {
      if (shouldNotify && autoRecToastCountRef.current > 0) {
        const count = autoRecToastCountRef.current;
        autoRecToastCountRef.current = 0;
        showToast(`Processed ${count} scheduled recurring transaction(s)`, 'success');
      }
    }, 0);

    return () => clearTimeout(timer);
  }, [isStorageHydrated]);

  // Periodic (weekly or on-connect) background sync for market directories and holdings
  useEffect(() => {
    if (!isStorageHydrated) return;
    if (typeof window === 'undefined') return;
    const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
    const LAST_WEEKLY_SYNC_KEY = 'finsync_last_weekly_market_sync';
    const lastSync = Number(localStorage.getItem(LAST_WEEKLY_SYNC_KEY) || '0');
    const now = Date.now();

    if (navigator.onLine && (now - lastSync > WEEK_MS)) {
      // Delay slightly after app initialization so UI renders smoothly
      const timer = setTimeout(() => {
        if (data.holdings && data.holdings.length > 0) {
          syncMarketPrices(false).then(() => {
            localStorage.setItem(LAST_WEEKLY_SYNC_KEY, String(Date.now()));
          }).catch(() => {});
        } else {
          localStorage.setItem(LAST_WEEKLY_SYNC_KEY, String(Date.now()));
        }
      }, 3500);
      return () => clearTimeout(timer);
    }
  }, [isStorageHydrated, data.holdings]);

  // Compute Net Liquid Wealth
  // Rule: (Total of Selected Bank Accounts + Cash Wallets) - (Outstanding of Selected Credit Cards)
  const netLiquidWealth = useMemo(
    () =>
      data.accounts
        .filter((acc: Account) => acc.includeInNetLiquid)
        .reduce((sum: number, acc: Account) => {
          if (acc.type === 'credit') {
            const outstanding = acc.balance < 0 ? -acc.balance : 0;
            return sum - outstanding;
          }
          return sum + acc.balance;
        }, 0),
    [data.accounts]
  );

  // Compute individual account passbook chronologically
  const getAccountPassbook = (accountId: string): PassbookRow[] => {
    const acc = data.accounts.find((a: Account) => a.id === accountId);
    if (!acc) return [];

    const relevant = data.transactions.filter(
      (tx: Transaction) => tx.fromAccountId === accountId || tx.toAccountId === accountId
    );

    // Sort chronologically (oldest first) taking date and timestamp into account to compute running balances correctly
    const sorted = [...relevant].sort((a, b) => {
      const timeA = getTransactionTimestamp(a);
      const timeB = getTransactionTimestamp(b);
      return timeA - timeB;
    });

    let running = acc.initialBalance || 0;
    const rows: PassbookRow[] = [];

    for (const tx of sorted) {
      let debit: number | null = null;
      let credit: number | null = null;
      const isAdjustment = Boolean(tx.isBalanceAdjustment);

      let description = tx.note || tx.categoryName || (tx.type === 'transfer' ? 'Transfer' : 'Transaction');

      if (isAdjustment) {
        description = tx.note || 'Balance Adjustment';
        if (tx.type === 'income') {
          credit = tx.amount;
          running += tx.amount;
        } else {
          debit = tx.amount;
          running -= tx.amount;
        }
      } else if (tx.type === 'income') {
        // Income is credited into the account (deposit / inflow)
        credit = tx.amount;
        running += tx.amount;
        description = tx.note || tx.categoryName || 'Income Credit';
      } else if (tx.type === 'expense') {
        // Expense is debited from the account (withdrawal / outflow)
        debit = tx.amount;
        running -= tx.amount;
        description = tx.note || tx.categoryName || 'Expense';
      } else if (tx.type === 'transfer') {
        if (tx.fromAccountId === accountId && tx.toAccountId === accountId) {
          // Group obligations have a direction, even when the ledger is both sides of the posting.
          // Cash balance changes only for transfers that cross accounts.
          if (tx.groupPostingKey && tx.debtActionType) {
            if (tx.tags.includes('Lent') || tx.tags.includes('Paid')) credit = tx.amount;
            else if (tx.tags.includes('Received')) debit = tx.amount;
          }
          description = tx.note || 'Internal Transfer';
        } else if (tx.fromAccountId === accountId) {
          // Outflow from this account to destination
          debit = tx.amount;
          running -= tx.amount;
          description = tx.note || `Transfer to ${tx.toAccountName || 'Account'}`;
        } else if (tx.toAccountId === accountId) {
          // Inflow into this account from source
          credit = tx.amount;
          running += tx.amount;
          description = tx.note || `Transfer from ${tx.fromAccountName || 'Account'}`;
        }
      }

      rows.push({
        transaction: tx,
        dateFormatted: formatDate(tx.date),
        description,
        debit,
        credit,
        balanceAfter: running,
        isAdjustment,
      });
    }

    // Return reversed so newest transaction is at top
    return rows.reverse();
  };

  // Add Transaction
  const addTransaction = (
    txData: Omit<Transaction, 'id' | 'createdAt'>,
    onReject = (reason: string) => showToast(reason, 'error'),
  ) => {
    const issue = getOrdinaryTransactionCreationIssue(data, txData);
    if (issue) {
      onReject(issue);
      return false;
    }
    const newTx: Transaction = {
      ...txData,
      id: `tx_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      createdAt: new Date().toISOString(),
    };

    const nextTransactions = [newTx, ...data.transactions];
    const nextAccounts = recalculateBalances(data.accounts, nextTransactions);

    setData((prev: any) => ({
      ...prev,
      transactions: nextTransactions,
      accounts: nextAccounts,
    }));

    if (newTx.type === 'expense') {
      checkAndDispatchBudgetAlerts(data.monthlyBudgets ?? EMPTY_MONTHLY_BUDGETS, nextTransactions, data.categories).catch(() => {});
    }

    showToast('Transaction recorded successfully', 'success');
    return true;
  };

  // Update Transaction
  const updateTransaction = (id: string, updates: Partial<Transaction>, onReject = (reason: string) => showToast(reason, 'error')) => {
    const plan = planTransactionEdit(data, id, updates);
    if (plan.kind === 'reject') {
      onReject(plan.reason);
      return false;
    }
    if (plan.kind === 'debt') return updateDebtTransaction(id, plan.edit, onReject);
    if (data.transactions.includes(plan.transaction)) return true;
    const transactions = data.transactions.map((tx: Transaction) => tx.id === id ? plan.transaction : tx);
    const accounts = plan.kind === 'metadata' ? data.accounts : recalculateBalances(data.accounts, transactions, data.holdings);
    setData((prev: typeof data) => ({ ...prev, transactions, accounts }));
    if (plan.kind === 'update') {
      checkAndDispatchBudgetAlerts(data.monthlyBudgets ?? EMPTY_MONTHLY_BUDGETS, transactions, data.categories).catch(() => {});
    }
    showToast('Transaction updated', 'info');
    return true;
  };

  // Remove a personal posting and its companion rows in the same snapshot.
  const deleteTransaction = (id: string) => {
    const targetTx = data.transactions.find((t: Transaction) => t.id === id);
    if (!targetTx) return false;

    // Preserve existing companion links, including the older same-day loan grouping.
    const companionIds = new Set<string>();
    data.transactions.forEach((tx: Transaction) => {
      if (tx.parentTransactionId === id || (targetTx?.parentTransactionId && tx.id === targetTx.parentTransactionId)) {
        companionIds.add(tx.id);
      }
      if (
        targetTx?.loanId &&
        tx.loanId === targetTx.loanId &&
        tx.date === targetTx.date &&
        tx.id !== id &&
        ((targetTx.tags?.includes('emi') && tx.tags?.includes('emi')) ||
         (targetTx.tags?.includes('prepayment') && tx.tags?.includes('prepayment')))
      ) {
        companionIds.add(tx.id);
      }
    });

    const nextTransactions = data.transactions.filter(
      (tx: Transaction) => tx.id !== id && !companionIds.has(tx.id)
    );
    const removed = data.transactions.filter((tx: Transaction) => tx.id === id || companionIds.has(tx.id));
    const blocked = getTransactionDeletionBlock(data, removed, nextTransactions);
    if (blocked) {
      showToast(blocked, 'error');
      return false;
    }

    const nextAccounts = recalculateBalances(data.accounts, nextTransactions, data.holdings);

    // Remove matching execution records from SIP execution logs
    const removedSipExecutions = (data.sipExecutions || []).filter((exec: SipExecutionRecord) =>
      isSipExecutionMatchingTx(exec, undefined, targetTx, undefined));
    const removedSipExecIds = new Set(removedSipExecutions.map((e: SipExecutionRecord) => e.id));
    const nextSipExecutions = (data.sipExecutions || []).filter(
      (e: SipExecutionRecord) => !removedSipExecIds.has(e.id)
    );
    const nextSips = reconcileSipSchedules(data.sips || [], data.holdings);

    // Synchronize debts: strictly recalculate debt balances from remaining transactions
    const nextDebts = syncDebtsWithTransactions(data.debts, nextTransactions, data.transactions, getAffectedDebtIds(data.debts, removed));

    const nextGroupExpenses = data.groupExpenses || [];

    // Record into Recycle Bin (30-day retention)
    let nextBin = pruneExpiredBinItems(data.bin || []);
    if (targetTx) {
      const companions = data.transactions.filter((tx: Transaction) => companionIds.has(tx.id));
      const binItem: BinItem = {
        id: `bin_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        originalId: id,
        itemType: 'transaction',
        title: targetTx.note || targetTx.categoryName || `${targetTx.type === 'transfer' ? 'Transfer' : targetTx.type === 'income' ? 'Income' : 'Expense'} Transaction`,
        subtitle: `${targetTx.type.toUpperCase()} • ₹${targetTx.amount.toLocaleString('en-IN')} • ${targetTx.fromAccountName}${targetTx.toAccountName ? ` → ${targetTx.toAccountName}` : ''} • Date: ${targetTx.date}`,
        amount: targetTx.amount,
        deletedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
        payload: {
          transaction: targetTx,
          companionTransactions: companions,
          linkedSipExecutions: removedSipExecutions,
          debtRepaymentIds: getRemovedDebtRepaymentIds(data, removed),
        },
        metadata: {
          type: targetTx.type,
          fromAccountId: targetTx.fromAccountId,
          fromAccountName: targetTx.fromAccountName,
          toAccountId: targetTx.toAccountId,
          toAccountName: targetTx.toAccountName,
          date: targetTx.date,
          categoryName: targetTx.categoryName,
          debtId: targetTx.debtId,
          investmentId: targetTx.investmentId,
          investmentTransactionId: targetTx.investmentTransactionId,
          notes: targetTx.note,
        },
      };
      nextBin = [binItem, ...nextBin];
    }

    setData((prev: any) => ({
      ...prev,
      transactions: nextTransactions,
      accounts: nextAccounts,
      debts: nextDebts,
      groupExpenses: nextGroupExpenses,
      sips: nextSips,
      sipExecutions: nextSipExecutions,
      bin: nextBin,
    }));

    showToast('Transaction moved to Bin (recoverable for 30 days)', 'info');
    return true;
  };

  // ===================== LOAN & EMI MANAGEMENT MODULE =====================
  const addLoan = (params: {
    name: string;
    totalAmount: number;
    interestRate: number;
    emiAmount: number;
    startDate: string;
    paymentDay: number;
    fundingAccountId: string;
    tenureMonths?: number;
    notes?: string;
  }) => {
    const loanAccountId = `acc_loan_${Date.now()}`;
    const loanId = `loan_${Date.now()}`;

    // 1. Auto-create locked system account
    const loanAccount: Account = {
      id: loanAccountId,
      name: `${params.name}`,
      type: 'debt',
      initialBalance: -params.totalAmount, // Starts at negative balance equal to -Loan Amount
      balance: -params.totalAmount,
      icon: 'Calculator',
      color: '#6366f1',
      includeInNetLiquid: false,
      notes: `System-managed loan liability account for ${params.name}`,
      isLocked: true, // locked
      isSystemLoanAccount: true,
      loanId,
      createdAt: new Date().toISOString(),
      order: data.accounts.length,
    };

    // 2. Ensure "Interest Paid" expense category exists
    let existingCat = data.categories.find(
      (c: Category) => c.name.toLowerCase() === 'interest paid' && c.type === 'expense'
    );
    let updatedCategories = [...data.categories];
    if (!existingCat) {
      existingCat = {
        id: `cat_interest_paid_${Date.now()}`,
        name: 'Interest Paid',
        type: 'expense',
        icon: 'Percent',
        color: '#dc2626',
        isDefault: true,
      };
      updatedCategories.push(existingCat);
    }

    const fundingAccount =
      data.accounts.find((a: Account) => a.id === params.fundingAccountId) || data.accounts[0];

    const newLoan: Loan = {
      id: loanId,
      name: params.name,
      totalAmount: params.totalAmount,
      interestRate: params.interestRate,
      emiAmount: params.emiAmount,
      startDate: params.startDate,
      paymentDay: params.paymentDay,
      fundingAccountId: params.fundingAccountId,
      loanAccountId,
      tenureMonths: params.tenureMonths,
      notes: params.notes,
      createdAt: new Date().toISOString(),
      isActive: true,
    };

    // 3. Historical Auto-Catchup
    const catchup = generateHistoricalEmiCatchup({
      loan: newLoan,
      fundingAccount,
      loanAccount,
      interestCategory: existingCat,
    });

    const newTxs: Transaction[] = catchup.transactions.map((txData, index) => ({
      ...txData,
      id: `tx_loan_${Date.now()}_${index}`,
      loanId: newLoan.id,
      tags: txData.tags || [],
      createdAt: new Date().toISOString(),
    }));

    const combinedTxs = [...data.transactions, ...newTxs];
    const combinedAccounts = [...data.accounts, loanAccount];
    const recalculated = recalculateBalances(combinedAccounts, combinedTxs);

    setData((prev: any) => ({
      ...prev,
      loans: [...(prev.loans || []), newLoan],
      accounts: recalculated,
      categories: updatedCategories,
      transactions: combinedTxs,
    }));

    showToast(
      `Loan "${newLoan.name}" created with ${newTxs.length} historical catch-up records`,
      'success'
    );
  };

  const updateLoan = (id: string, updates: Partial<Loan>) => {
    setData((prev: any) => {
      const nextLoans = (prev.loans || []).map((l: Loan) =>
        l.id === id ? { ...l, ...updates } : l
      );
      return { ...prev, loans: nextLoans };
    });
    showToast('Loan parameters updated', 'success');
  };

  const deleteLoan = (id: string) => {
    const targetLoan = (data.loans || []).find((l: Loan) => l.id === id);
    if (!targetLoan) return;

    // Remove locked loan account
    const nextAccounts = data.accounts.filter((a: Account) => a.id !== targetLoan.loanAccountId);
    const nextLoans = (data.loans || []).filter((l: Loan) => l.id !== id);

    // Identify ALL transactions associated with this loan:
    // 1. Direct loanId match
    // 2. Either fromAccountId or toAccountId is the loan's system account
    // 3. Transactions with 'loan' tag and the loan's name / ID
    // 4. Notes matching this loan's EMI or prepayment payments
    const loanTxIdsToDelete = new Set<string>();
    const loanNameLower = targetLoan.name.trim().toLowerCase();

    data.transactions.forEach((tx: Transaction) => {
      const isDirectLoanId = tx.loanId === targetLoan.id;
      const isLoanAccount =
        tx.fromAccountId === targetLoan.loanAccountId || tx.toAccountId === targetLoan.loanAccountId;

      const noteLower = (tx.note || '').toLowerCase();
      const tags = (tx.tags || []).map((t) => t.toLowerCase());
      const isLoanTag = tags.includes('loan');
      const isNameMatch = noteLower.includes(loanNameLower) || tags.includes(loanNameLower);
      const isEmiOrPrepayNote =
        noteLower.includes('emi') ||
        noteLower.includes('prepayment') ||
        noteLower.includes('principal repayment') ||
        noteLower.includes('interest component');

      const isHeuristicLoanTx = isLoanTag && isNameMatch && isEmiOrPrepayNote;

      if (isDirectLoanId || isLoanAccount || isHeuristicLoanTx) {
        loanTxIdsToDelete.add(tx.id);
      }
    });

    // Cascade to companion transactions (e.g. fees or interest linked via parentTransactionId)
    data.transactions.forEach((tx: Transaction) => {
      if (tx.parentTransactionId && loanTxIdsToDelete.has(tx.parentTransactionId)) {
        loanTxIdsToDelete.add(tx.id);
      }
    });

    const deletedTxs = data.transactions.filter((tx: Transaction) => loanTxIdsToDelete.has(tx.id));
    const nextTxs = data.transactions.filter((tx: Transaction) => !loanTxIdsToDelete.has(tx.id));
    const recalculated = recalculateBalances(nextAccounts, nextTxs, data.holdings);

    // Save to Recycle Bin for 30-day recovery
    let nextBin = pruneExpiredBinItems(data.bin || []);
    const binItem: BinItem = {
      id: `bin_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      originalId: id,
      itemType: 'loan',
      title: `Loan: ${targetLoan.name}`,
      subtitle: `Total Facility: ₹${targetLoan.totalAmount.toLocaleString('en-IN')} • ${deletedTxs.length} linked transactions`,
      amount: targetLoan.totalAmount,
      deletedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
      payload: {
        loan: targetLoan,
        loanAccount: data.accounts.find((a: Account) => a.id === targetLoan.loanAccountId),
        linkedTransactions: deletedTxs,
      },
      metadata: {
        loanName: targetLoan.name,
        totalAmount: targetLoan.totalAmount,
        interestRate: targetLoan.interestRate,
      },
    };
    nextBin = [binItem, ...nextBin];

    setData((prev: any) => ({
      ...prev,
      loans: nextLoans,
      accounts: recalculated,
      transactions: nextTxs,
      bin: nextBin,
    }));

    showToast(
      `Loan "${targetLoan.name}" and all ${deletedTxs.length} associated expenses & transactions deleted`,
      'info'
    );
  };

  const prepayLoan = (params: {
    loanId: string;
    amount: number;
    date: string;
    feeAmount?: number;
    fundingAccountId?: string;
  }) => {
    const loan = (data.loans || []).find((l: Loan) => l.id === params.loanId);
    if (!loan) return;

    const fundingAccId = params.fundingAccountId || loan.fundingAccountId;
    const fundingAcc = data.accounts.find((a: Account) => a.id === fundingAccId) || data.accounts[0];
    const loanAcc = data.accounts.find((a: Account) => a.id === loan.loanAccountId);
    if (!fundingAcc || !loanAcc) return;

    const newTransactions: Transaction[] = [];
    const prepayTxId = `tx_prepay_${Date.now()}_1`;
    const feeTxId = `tx_prepay_${Date.now()}_2`;

    // 1. Principal prepayment -> Transfer from funding bank to loan account
    newTransactions.push({
      id: prepayTxId,
      amount: params.amount,
      type: 'transfer',
      fromAccountId: fundingAcc.id,
      fromAccountName: fundingAcc.name,
      toAccountId: loanAcc.id,
      toAccountName: loanAcc.name,
      date: params.date,
      note: `${loan.name} - Lump-sum Principal Prepayment`,
      tags: ['loan', 'prepayment', 'principal', loan.name.toLowerCase()],
      loanId: loan.id,
      createdAt: new Date().toISOString(),
    });

    // 2. Excess fee/charges -> Expense under "Interest Paid"
    if (params.feeAmount && params.feeAmount > 0) {
      const interestCat =
        data.categories.find(
          (c: Category) => c.name.toLowerCase() === 'interest paid' && c.type === 'expense'
        ) || data.categories[0];

      newTransactions.push({
        id: feeTxId,
        amount: params.feeAmount,
        type: 'expense',
        fromAccountId: fundingAcc.id,
        fromAccountName: fundingAcc.name,
        categoryId: interestCat.id,
        categoryName: interestCat.name,
        date: params.date,
        note: `${loan.name} - Prepayment Processing Fee`,
        tags: ['loan', 'prepayment', 'fee', loan.name.toLowerCase()],
        loanId: loan.id,
        parentTransactionId: prepayTxId,
        createdAt: new Date().toISOString(),
      });
    }

    const combinedTxs = [...data.transactions, ...newTransactions];
    const recalculated = recalculateBalances(data.accounts, combinedTxs);

    setData((prev: any) => ({
      ...prev,
      accounts: recalculated,
      transactions: combinedTxs,
    }));

    showToast(`Prepayment of ₹${params.amount.toLocaleString('en-IN')} recorded`, 'success');
  };

  const payLoanEmi = (params: {
    loanId: string;
    date: string;
    fundingAccountId?: string;
  }) => {
    const loanSnapshot = (data.loans || []).find((l: Loan) => l.id === params.loanId);
    if (!loanSnapshot) return;

    setData((prev: any) => {
      const loan = (prev.loans || []).find((l: Loan) => l.id === params.loanId);
      if (!loan) return prev;

      const fundingAccId = params.fundingAccountId || loan.fundingAccountId;
      const fundingAcc = prev.accounts.find((a: Account) => a.id === fundingAccId) || prev.accounts[0];
      const loanAcc = prev.accounts.find((a: Account) => a.id === loan.loanAccountId);
      if (!fundingAcc || !loanAcc) return prev;

      const remainingPrincipal = Math.abs(loanAcc.balance);
      const monthlyRate = (loan.interestRate || 0) / (12 * 100);
      const interestComponent = Math.round(remainingPrincipal * monthlyRate * 100) / 100;
      const principalComponent = Math.min(loan.emiAmount - interestComponent, remainingPrincipal);

      const newTransactions: Transaction[] = [];
      const prTxId = `tx_emi_pr_${Date.now()}`;
      const intTxId = `tx_emi_int_${Date.now()}`;

      if (principalComponent > 0) {
        newTransactions.push({
          id: prTxId,
          amount: principalComponent,
          type: 'transfer',
          fromAccountId: fundingAcc.id,
          fromAccountName: fundingAcc.name,
          toAccountId: loanAcc.id,
          toAccountName: loanAcc.name,
          date: params.date,
          note: `${loan.name} - Monthly EMI Principal Repayment`,
          tags: ['loan', 'emi', 'principal', loan.name.toLowerCase()],
          loanId: loan.id,
          parentTransactionId: intTxId,
          createdAt: new Date().toISOString(),
        });
      }

      if (interestComponent > 0) {
        const interestCat =
          prev.categories.find(
            (c: Category) => c.name.toLowerCase() === 'interest paid' && c.type === 'expense'
          ) || prev.categories[0];

        newTransactions.push({
          id: intTxId,
          amount: interestComponent,
          type: 'expense',
          fromAccountId: fundingAcc.id,
          fromAccountName: fundingAcc.name,
          categoryId: interestCat.id,
          categoryName: interestCat.name,
          date: params.date,
          note: `${loan.name} - Monthly EMI Interest Component (${loan.interestRate}% p.a.)`,
          tags: ['loan', 'emi', 'interest', loan.name.toLowerCase()],
          loanId: loan.id,
          parentTransactionId: prTxId,
          createdAt: new Date().toISOString(),
        });
      }

      const combinedTxs = [...prev.transactions, ...newTransactions];
      const recalculated = recalculateBalances(prev.accounts, combinedTxs, prev.holdings);

      return {
        ...prev,
        accounts: recalculated,
        transactions: combinedTxs,
      };
    });

    showToast(`EMI of ₹${loanSnapshot.emiAmount.toLocaleString('en-IN')} paid for ${loanSnapshot.name}`, 'success');
  };

  // Add Account
  const addAccount = (accData: Omit<Account, 'id' | 'balance' | 'createdAt'>) => {
    const newId = `acc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    setData((prev: any) => {
      const newAcc: Account = {
        ...accData,
        id: newId,
        balance: accData.initialBalance,
        openingDate: accData.openingDate || toInputDate(new Date()),
        order: accData.order !== undefined ? accData.order : prev.accounts.length,
        createdAt: new Date().toISOString(),
      };
      const nextAccounts = recalculateBalances([...prev.accounts, newAcc], prev.transactions, prev.holdings);
      return { ...prev, accounts: nextAccounts };
    });
    showToast(`Account "${accData.name}" created`, 'success');
  };

  // Update Account
  const updateAccount = (id: string, updates: Partial<Account>) => {
    setData((prev: any) => {
      const existing = prev.accounts.find((acc: Account) => acc.id === id);
      const safeUpdates = existing?.id === SYSTEM_DEMAT_ACCOUNT_ID
        ? Object.fromEntries(
            Object.entries({
              name: updates.name,
              icon: updates.icon,
              customLogoUrl: updates.customLogoUrl,
              color: updates.color,
            }).filter(([, value]) => value !== undefined),
          )
        : updates;
      const nextAccounts = prev.accounts.map((acc: Account) =>
        acc.id === id ? { ...acc, ...safeUpdates } : acc
      );
      const recalculated = recalculateBalances(nextAccounts, prev.transactions, prev.holdings);
      return { ...prev, accounts: recalculated };
    });
    showToast('Account details updated', 'info');
  };

  // Reorder accounts display sequence
  const reorderAccounts = (orderedIds: string[]) => {
    setData((prev: any) => {
      const accountMap = new Map<string, Account>(
        prev.accounts.map((a: Account) => [a.id, a] as [string, Account])
      );
      const reordered: Account[] = [];
      orderedIds.forEach((id, index) => {
        const acc = accountMap.get(id);
        if (acc) {
          reordered.push({ ...acc, order: index });
          accountMap.delete(id);
        }
      });
      // Append any remaining accounts
      let nextOrder = orderedIds.length;
      accountMap.forEach((acc) => {
        reordered.push({ ...acc, order: nextOrder++ });
      });
      return { ...prev, accounts: reordered };
    });
    showToast('Bank accounts sequence updated', 'success');
  };

  // Archive Account facility
  const archiveAccount = (accountId: string) => {
    const acc = data.accounts.find((a: Account) => a.id === accountId);
    if (acc?.isSystemDebtAccount || acc?.id === SYSTEM_DEBT_ACCOUNT_ID) {
      showToast('The dedicated Debt Account cannot be archived.', 'error');
      return;
    }
    if (acc?.id === SYSTEM_DEMAT_ACCOUNT_ID) {
      showToast('The canonical Demat account cannot be archived.', 'error');
      return;
    }
    setData((prev: any) => ({
      ...prev,
      accounts: prev.accounts.map((a: Account) =>
        a.id === accountId ? { ...a, isArchived: true } : a
      ),
    }));
    showToast(`Account "${acc?.name || ''}" archived. Hidden from active view.`, 'info');
  };

  // Unarchive Account facility
  const unarchiveAccount = (accountId: string) => {
    const acc = data.accounts.find((a: Account) => a.id === accountId);
    setData((prev: any) => ({
      ...prev,
      accounts: prev.accounts.map((a: Account) =>
        a.id === accountId ? { ...a, isArchived: false } : a
      ),
    }));
    showToast(`Account "${acc?.name || ''}" restored to active accounts.`, 'success');
  };

  const archiveDebtContact = (debtId: string) => {
    const contact = data.debts.find((d: Debt) => d.id === debtId);
    setData((prev: any) => ({
      ...prev,
      debts: prev.debts.map((d: Debt) => (d.id === debtId ? { ...d, isArchived: true } : d)),
    }));
    showToast(`Debt contact "${contact?.personName || ''}" archived.`, 'info');
  };

  const unarchiveDebtContact = (debtId: string) => {
    const contact = data.debts.find((d: Debt) => d.id === debtId);
    setData((prev: any) => ({
      ...prev,
      debts: prev.debts.map((d: Debt) => (d.id === debtId ? { ...d, isArchived: false } : d)),
    }));
    showToast(`Debt contact "${contact?.personName || ''}" restored to active.`, 'success');
  };

  // Delete Account
  const deleteAccount = (id: string) => {
    const acc = data.accounts.find((a: Account) => a.id === id);
    if (acc?.isSystemDebtAccount || acc?.id === SYSTEM_DEBT_ACCOUNT_ID) {
      showToast('The dedicated Debt Account cannot be deleted.', 'error');
      return;
    }
    if (acc?.id === SYSTEM_DEMAT_ACCOUNT_ID) {
      showToast('The canonical Demat account cannot be deleted.', 'error');
      return;
    }
    // Remove transactions linked to this account
    const linkedTxs = data.transactions.filter(
      (tx: Transaction) => tx.fromAccountId === id || tx.toAccountId === id
    );
    const hasActiveGroupLinkedTx = linkedTxs.some((tx: Transaction) => isProtectedGroupPosting(tx, data));
    if (hasActiveGroupLinkedTx) {
      showToast(
        'Cannot delete an account with active linked Split Group transactions. Settle or delete those group entries first.',
        'error'
      );
      return;
    }
    const nextAccounts = data.accounts.filter((a: Account) => a.id !== id);
    const fallbackAccountId = nextAccounts[0]?.id || '';
    // Remap any holdings that had this demat account
    const nextHoldings = data.holdings.map((h: InvestmentHolding) =>
      h.dematAccountId === id ? { ...h, dematAccountId: fallbackAccountId } : h
    );
    const nextTransactions = data.transactions.filter(
      (tx: Transaction) => tx.fromAccountId !== id && tx.toAccountId !== id
    );
    const blocked = getDebtTransactionDeletionBlock(data, linkedTxs, nextTransactions);
    if (blocked) {
      showToast(blocked, 'error');
      return;
    }
    const nextDebts = syncDebtsWithTransactions(data.debts, nextTransactions, data.transactions, getAffectedDebtIds(data.debts, linkedTxs));
    const recalculated = recalculateBalances(nextAccounts, nextTransactions);

    let nextBin = pruneExpiredBinItems(data.bin || []);
    if (acc) {
      const binItem: BinItem = {
        id: `bin_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        originalId: id,
        itemType: 'account',
        title: acc.name,
        subtitle: `${acc.type.toUpperCase()} • Balance: ₹${acc.balance.toLocaleString('en-IN')}${acc.accountNumber ? ` • Acc: ••••${acc.accountNumber}` : ''}`,
        amount: acc.balance,
        deletedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
        payload: {
          account: acc,
          linkedTransactions: linkedTxs,
          debtRepaymentIds: getRemovedDebtRepaymentIds(data, linkedTxs),
        },
        metadata: {
          accountName: acc.name,
          accountType: acc.type,
          accountNumber: acc.accountNumber,
          balance: acc.balance,
        },
      };
      nextBin = [binItem, ...nextBin];
    }

    setData((prev: any) => ({
      ...prev,
      accounts: recalculated,
      transactions: nextTransactions,
      holdings: nextHoldings,
      debts: nextDebts,
      bin: nextBin,
    }));
    if (selectedAccountId === id) setSelectedAccountId(null);
    showToast(`Account "${acc?.name || ''}" moved to Bin (recoverable for 30 days)`, 'info');
  };

  // Dedicated Audit Ledger: Reconcile Account Balance
  const reconcileAccountBalance = (accountId: string, newBalance: number, note?: string) => {
    const targetAccount = data.accounts.find((a: Account) => a.id === accountId);
    if (!targetAccount) return;

    const diff = newBalance - targetAccount.balance;
    if (Math.abs(diff) < 0.000001) {
      showToast('Account balance is already equal to this value', 'info');
      return;
    }

    const adjustmentRecord: AccountAdjustment = {
      id: `adj_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      accountId,
      oldBalance: targetAccount.balance,
      newBalance,
      difference: diff,
      timestamp: new Date().toISOString(),
      note: note?.trim() || undefined,
    };

    // Atomic update: calculate delta, insert record into account_adjustments, and update Account balance directly
    const nextAccounts = data.accounts.map((a: Account) => {
      if (a.id === accountId) {
        return {
          ...a,
          balance: newBalance,
          initialBalance: (a.initialBalance || 0) + diff,
        };
      }
      return a;
    });

    const nextAdjustments = [adjustmentRecord, ...(data.accountAdjustments || [])];

    setData((prev: any) => ({
      ...prev,
      accounts: nextAccounts,
      accountAdjustments: nextAdjustments,
    }));

    showToast(
      `Reconciled balance of "${targetAccount.name}" to ${formatINR(newBalance)} (Audit ledger logged)`,
      'success'
    );
  };

  // Backward-compatible alias
  const adjustAccountBalance = reconcileAccountBalance;

  const getAccountAdjustments = (accountId: string): AccountAdjustment[] => {
    return (data.accountAdjustments || []).filter((a: AccountAdjustment) => a.accountId === accountId);
  };

  // Update an individual Account Adjustment record (e.g. adjust reconciled value, note, timestamp)
  const updateAccountAdjustment = (id: string, updates: Partial<AccountAdjustment>) => {
    const targetAdj = (data.accountAdjustments || []).find((a: AccountAdjustment) => a.id === id);
    if (!targetAdj) return;

    let delta = 0;
    let updatedDiff = targetAdj.difference;

    if (updates.newBalance !== undefined && updates.newBalance !== targetAdj.newBalance) {
      updatedDiff = updates.newBalance - targetAdj.oldBalance;
      delta = updates.newBalance - targetAdj.newBalance;
    }

    const updatedAdj: AccountAdjustment = {
      ...targetAdj,
      ...updates,
      difference: updatedDiff,
    };

    const nextAdjustments = (data.accountAdjustments || []).map((a: AccountAdjustment) =>
      a.id === id ? updatedAdj : a
    );

    const nextAccounts = delta !== 0
      ? data.accounts.map((acc: Account) => {
          if (acc.id === targetAdj.accountId) {
            return {
              ...acc,
              balance: acc.balance + delta,
              initialBalance: (acc.initialBalance || 0) + delta,
            };
          }
          return acc;
        })
      : data.accounts;

    setData((prev: any) => ({
      ...prev,
      accounts: nextAccounts,
      accountAdjustments: nextAdjustments,
    }));

    showToast('Adjustment record updated', 'info');
  };

  // Delete an individual Account Adjustment record and restore account balance
  const deleteAccountAdjustment = (id: string) => {
    const targetAdj = (data.accountAdjustments || []).find((a: AccountAdjustment) => a.id === id);
    if (!targetAdj) return;

    const delta = targetAdj.difference;
    const nextAccounts = data.accounts.map((acc: Account) => {
      if (acc.id === targetAdj.accountId) {
        return {
          ...acc,
          balance: acc.balance - delta,
          initialBalance: (acc.initialBalance || 0) - delta,
        };
      }
      return acc;
    });

    const nextAdjustments = (data.accountAdjustments || []).filter((a: AccountAdjustment) => a.id !== id);

    setData((prev: any) => ({
      ...prev,
      accounts: nextAccounts,
      accountAdjustments: nextAdjustments,
    }));

    showToast('Adjustment removed and account balance restored', 'info');
  };

  // Pay Credit Card Bill with auto-logged transfer
  const payCreditCardBill = (params: {
    creditCardAccountId: string;
    payingAccountId: string;
    amount: number;
    date: string;
    note?: string;
  }) => {
    const cc = data.accounts.find((a: Account) => a.id === params.creditCardAccountId);
    const payingAcc = data.accounts.find((a: Account) => a.id === params.payingAccountId);
    if (!cc || !payingAcc) return;

    const newTx: Transaction = {
      id: `tx_cc_pay_${Date.now()}`,
      date: params.date,
      amount: params.amount,
      type: 'transfer',
      categoryId: undefined,
      categoryName: 'Bill Payment',
      fromAccountId: payingAcc.id,
      fromAccountName: payingAcc.name,
      toAccountId: cc.id,
      toAccountName: cc.name,
      note: params.note || `Credit Card Bill Payment (${cc.name})`,
      tags: ['CreditCardPayment', 'Bill'],
      createdAt: new Date().toISOString(),
    };

    const nextTransactions = [newTx, ...data.transactions];
    const nextAccounts = recalculateBalances(data.accounts, nextTransactions);

    setData((prev: any) => ({
      ...prev,
      transactions: nextTransactions,
      accounts: nextAccounts,
    }));

    showToast(`Credit card bill payment of ₹${params.amount} recorded!`, 'success');
  };

  // Category mutations
  const addCategory = (catData: Omit<Category, 'id'>) => {
    const newCat: Category = {
      ...catData,
      id: `cat_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    };
    setData((prev: any) => ({ ...prev, categories: [...prev.categories, newCat] }));
    showToast(`Category "${newCat.name}" added`, 'success');
  };

  const updateCategory = (id: string, updates: Partial<Category>) => {
    setData((prev: any) => ({
      ...prev,
      categories: prev.categories.map((c: Category) => (c.id === id ? { ...c, ...updates } : c)),
    }));
    showToast('Category updated', 'info');
  };

  const deleteCategory = (id: string) => {
    const catSnapshot = data.categories.find((c: Category) => c.id === id);
    setData((prev: any) => {
      const cat = prev.categories.find((c: Category) => c.id === id);
      let nextBin = pruneExpiredBinItems(prev.bin || []);
      if (cat) {
        const binItem: BinItem = {
          id: `bin_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          originalId: id,
          itemType: 'category',
          title: `Category: ${cat.name}`,
          subtitle: `${cat.type.toUpperCase()} Category`,
          deletedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
          payload: { category: cat },
          metadata: { categoryName: cat.name, type: cat.type },
        };
        nextBin = [binItem, ...nextBin];
      }
      return {
        ...prev,
        categories: prev.categories.filter((c: Category) => c.id !== id),
        bin: nextBin,
      };
    });
    showToast(`Category "${catSnapshot?.name || ''}" moved to Bin (recoverable for 30 days)`, 'info');
  };

  const reorderCategories = (orderedIds: string[]) => {
    setData((prev: any) => {
      const catMap = new Map<string, Category>(
        (prev.categories || []).map((c: Category) => [c.id, c] as [string, Category])
      );
      const reordered: Category[] = [];
      orderedIds.forEach((id, index) => {
        const cat = catMap.get(id);
        if (cat) {
          reordered.push({ ...cat, order: index });
          catMap.delete(id);
        }
      });
      // Append any remaining categories
      let nextOrder = orderedIds.length;
      catMap.forEach((cat) => {
        reordered.push({ ...cat, order: nextOrder++ });
      });
      return { ...prev, categories: reordered };
    });
    showToast('Categories sequence updated', 'success');
  };

  // Investment holding mutations
  const addHolding = (
    holdingData: Omit<InvestmentHolding, 'id'>,
    transferOptions?: {
      isTransfer?: boolean;
      fromAccountId?: string;
      toAccountId?: string;
      transferDate?: string;
      notes?: string;
    }
  ): string => {
    const newHoldingId = `inv_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const effectiveDate = transferOptions?.transferDate || holdingData.purchaseDate || toInputDate(new Date());
    const initialTxs: InvestmentTransaction[] =
      holdingData.transactions && holdingData.transactions.length > 0
        ? holdingData.transactions.map((t) => ({ ...t, holdingId: newHoldingId }))
        : holdingData.quantity > 0
        ? [
            {
              id: `inv_tx_${Date.now()}_init`,
              holdingId: newHoldingId,
              date: effectiveDate,
              type: 'buy',
              quantity: holdingData.quantity,
              price: holdingData.averageBuyPrice,
              totalAmount: Number((holdingData.quantity * holdingData.averageBuyPrice).toFixed(2)),
              accountingType: transferOptions?.isTransfer ? 'transfer' : 'corporate_action',
              notes: transferOptions?.notes || 'Initial asset acquisition',
            },
          ]
        : [];

    const newHolding: InvestmentHolding = {
      ...holdingData,
      id: newHoldingId,
      transactions: initialTxs,
    };

    let holdingsForPriceSync: InvestmentHolding[] = [newHolding];

    setData((prev: any) => {
      const prevHoldings: InvestmentHolding[] = prev.holdings || [];
      const prevTransactions: Transaction[] = prev.transactions || [];
      const prevAccounts: Account[] = prev.accounts || [];

      const nextHoldings = [...prevHoldings, newHolding];
      holdingsForPriceSync = nextHoldings;

      let nextTransactions = prevTransactions;
      if (transferOptions?.isTransfer && transferOptions.fromAccountId && transferOptions.toAccountId) {
        const totalCost = Number((holdingData.quantity * holdingData.averageBuyPrice).toFixed(2));
        if (totalCost > 0) {
          const fromAcc = prevAccounts.find((a: Account) => a.id === transferOptions.fromAccountId);
          const toAcc = prevAccounts.find((a: Account) => a.id === transferOptions.toAccountId);
          const transferTx: Transaction = {
            id: `tx_transfer_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
            amount: totalCost,
            type: 'transfer',
            categoryId: 'cat_investments',
            categoryName: 'Investments',
            date: effectiveDate,
            fromAccountId: transferOptions.fromAccountId,
            fromAccountName: fromAcc?.name || 'Bank',
            toAccountId: transferOptions.toAccountId,
            toAccountName: toAcc?.name || 'Demat',
            note: transferOptions.notes || `Investment Transfer: ${holdingData.symbol} (${holdingData.quantity} units @ ₹${holdingData.averageBuyPrice})`,
            tags: ['Investment', 'Transfer', holdingData.symbol],
            isInvestmentTransfer: true,
            investmentId: newHoldingId,
            createdAt: new Date().toISOString(),
          };
          nextTransactions = [transferTx, ...prevTransactions];
        }
      }

      const nextAccounts = recalculateBalances(prevAccounts, nextTransactions, nextHoldings);
      return { ...prev, holdings: nextHoldings, transactions: nextTransactions, accounts: nextAccounts };
    });

    showToast(`Holding "${newHolding.symbol}" added`, 'success');

    // Trigger automated background price fetching for the newly added active asset
    setTimeout(() => {
      syncActiveAssetsPrices(holdingsForPriceSync, { singleNewAsset: newHolding }).then((updatedMeta) => {
        setPriceMetaMap(updatedMeta);
        setData((prev: any) => {
          const next = (prev.holdings || []).map((h: InvestmentHolding) => {
            const ident = getAssetIdentification(h);
            if (ident && updatedMeta.has(ident.assetKey)) {
              const m = updatedMeta.get(ident.assetKey)!;
              if (m.latestPrice > 0) {
                return {
                  ...h,
                  currentPrice: m.latestPrice,
                  lastPriceUpdate: m.latestDate,
                  previousClosePrice: m.previousClosePrice || h.previousClosePrice,
                  previousCloseDate: m.previousCloseDate || h.previousCloseDate,
                };
              }
            }
            return h;
          });
          const refreshedAccounts = recalculateBalances(prev.accounts, prev.transactions, next);
          return { ...prev, holdings: next, accounts: refreshedAccounts };
        });
      });
    }, 0);

    return newHoldingId;
  };

  const updateHolding = (id: string, updates: Partial<InvestmentHolding>) => {
    setData((prev: any) => {
      const nextHoldings = prev.holdings.map((h: InvestmentHolding) =>
        h.id === id
          ? {
              ...h,
              ...updates,
              lastPriceUpdate:
                updates.lastPriceUpdate ||
                (updates.currentPrice !== undefined ? toInputDate(new Date()) : h.lastPriceUpdate),
            }
          : h
      );
      const nextAccounts = recalculateBalances(prev.accounts, prev.transactions, nextHoldings);
      return {
        ...prev,
        holdings: nextHoldings,
        accounts: nextAccounts,
      };
    });
    showToast('Holding updated', 'info');
  };

  const deleteHolding = (id: string) => {
    const targetSnapshot = data.holdings.find((h: InvestmentHolding) => h.id === id);
    let nextHoldingsForSync: InvestmentHolding[] | null = null;

    setData((prev: any) => {
      const target = prev.holdings.find((h: InvestmentHolding) => h.id === id);
      if (!target) return prev;
      const nextHoldings = prev.holdings.filter((h: InvestmentHolding) => h.id !== id);
      nextHoldingsForSync = nextHoldings;

      const holdingTxIdsToDelete = new Set<string>();
      const symLower = target.symbol.trim().toLowerCase();
      const removedHoldingTxs = target.transactions || [];

      removedHoldingTxs.forEach((ht: InvestmentTransaction) => {
        if (ht.linkedTransactionId) holdingTxIdsToDelete.add(ht.linkedTransactionId);
        if (ht.linkedFeeTransactionId) holdingTxIdsToDelete.add(ht.linkedFeeTransactionId);
      });

      prev.transactions.forEach((tx: Transaction) => {
        if (tx.investmentId === id) {
          holdingTxIdsToDelete.add(tx.id);
        }
        if (tx.investmentTransactionId && removedHoldingTxs.some((ht: InvestmentTransaction) => ht.id === tx.investmentTransactionId)) {
          holdingTxIdsToDelete.add(tx.id);
        }
        if (symLower) {
          const noteLower = (tx.note || '').toLowerCase();
          const tags = (tx.tags || []).map((t) => t.toLowerCase());
          const isSymMatch = tags.includes(symLower) || noteLower.includes(symLower);
          const isTradeOrIncome =
            tx.isInvestmentTransfer ||
            tx.isInvestmentProfit ||
            tx.isInvestmentLoss ||
            tx.categoryId === 'cat_investment_taxes' ||
            tags.includes('dividend') ||
            tags.includes('coupon') ||
            tags.includes('interest');
          if (isSymMatch && isTradeOrIncome) {
            holdingTxIdsToDelete.add(tx.id);
          }
        }
      });

      prev.transactions.forEach((tx: Transaction) => {
        if (tx.parentTransactionId && holdingTxIdsToDelete.has(tx.parentTransactionId)) {
          holdingTxIdsToDelete.add(tx.id);
        }
      });

      const linkedTxs = prev.transactions.filter((tx: Transaction) => holdingTxIdsToDelete.has(tx.id));
      const nextTransactions = prev.transactions.filter((tx: Transaction) => !holdingTxIdsToDelete.has(tx.id));
      const nextAccounts = recalculateBalances(prev.accounts, nextTransactions, nextHoldings);

      const removedSipExecutions = (prev.sipExecutions || []).filter((exec: SipExecutionRecord) => {
        if (exec.holdingId === id) return true;
        if (exec.schemeCode === target.amfiSchemeCode || exec.schemeCode === target.symbol) return true;
        return removedHoldingTxs.some((ht: InvestmentTransaction) => isSipExecutionMatchingTx(exec, ht, undefined, target));
      });
      const removedSipExecIds = new Set(removedSipExecutions.map((e: SipExecutionRecord) => e.id));
      const nextSipExecutions = (prev.sipExecutions || []).filter(
        (e: SipExecutionRecord) => !removedSipExecIds.has(e.id)
      );
      const nextSips = reconcileSipSchedules(prev.sips || [], nextHoldings);

      let nextBin = pruneExpiredBinItems(prev.bin || []);
      const worth = target.quantity * (target.currentPrice || target.averageBuyPrice);
      const binItem: BinItem = {
        id: `bin_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        originalId: id,
        itemType: 'holding',
        title: `${target.symbol} - ${target.name}`,
        subtitle: `${target.assetType.toUpperCase()} • ${target.quantity} Units • Current Price: ₹${target.currentPrice || target.averageBuyPrice}`,
        amount: worth,
        deletedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
        payload: {
          holding: target,
          linkedTransactions: linkedTxs,
          linkedSipExecutions: removedSipExecutions,
        },
        metadata: {
          symbol: target.symbol,
          holdingName: target.name,
          assetType: target.assetType,
          quantity: target.quantity,
          price: target.currentPrice,
        },
      };
      nextBin = [binItem, ...nextBin];

      return {
        ...prev,
        holdings: nextHoldings,
        transactions: nextTransactions,
        accounts: nextAccounts,
        sips: nextSips,
        sipExecutions: nextSipExecutions,
        bin: nextBin,
      };
    });

    showToast(`Holding "${targetSnapshot?.symbol || ''}" moved to Bin (recoverable for 30 days)`, 'info');

    // Prune unheld or deleted assets from local IndexedDB storage
    const fallbackHoldings = nextHoldingsForSync || data.holdings.filter((h: InvestmentHolding) => h.id !== id);
    syncActiveAssetsPrices(fallbackHoldings).then((updatedMeta) => {
      setPriceMetaMap(updatedMeta);
    });
  };

  const addHoldingTransaction = (holdingId: string, tx: Omit<InvestmentTransaction, 'id' | 'holdingId'>) => {
    if (!data.holdings.some((h: InvestmentHolding) => h.id === holdingId)) return;

    const newTx: InvestmentTransaction = {
      ...tx,
      id: `inv_tx_${Date.now()}`,
      holdingId,
    };

    setData((prev: any) => {
      const target = prev.holdings.find((h: InvestmentHolding) => h.id === holdingId);
      if (!target) return prev;
      const nextLedger = [...(target.transactions || []), newTx];
      const updatedHolding = recomputeHoldingFromLedger(target, nextLedger);
      const nextHoldings = prev.holdings.map((h: InvestmentHolding) =>
        h.id === holdingId ? updatedHolding : h
      );
      const nextAccounts = recalculateBalances(prev.accounts, prev.transactions, nextHoldings);
      return { ...prev, holdings: nextHoldings, accounts: nextAccounts };
    });
    showToast('Ledger entry added', 'success');
  };

  const addMultipleHoldingTransactions = (
    holdingId: string,
    txs: Array<Omit<InvestmentTransaction, 'id' | 'holdingId'>>,
    linkPassbook?: boolean,
    accountId?: string
  ) => {
    const targetSnapshot = data.holdings.find((h: InvestmentHolding) => h.id === holdingId);
    if (!targetSnapshot || txs.length === 0) return;

    const baseTime = Date.now();
    const bulkActionId = `bulk_pf_${baseTime}`;
    const newTxs: InvestmentTransaction[] = txs.map((tx, idx) => {
      const txId = `inv_tx_${baseTime}_${idx}_${Math.random().toString(36).substring(2, 5)}`;
      const linkedPassbookId = linkPassbook && accountId ? `tx_passbook_${baseTime}_${idx}` : undefined;
      return {
        ...tx,
        id: txId,
        holdingId,
        linkedTransactionId: linkedPassbookId,
        bulkActionId,
      };
    });

    setData((prev: any) => {
      const target = prev.holdings.find((h: InvestmentHolding) => h.id === holdingId);
      if (!target) return prev;

      const nextLedger = [...(target.transactions || []), ...newTxs];
      const updatedHolding = recomputeHoldingFromLedger(target, nextLedger);

      const nextHoldings = prev.holdings.map((h: InvestmentHolding) =>
        h.id === holdingId ? updatedHolding : h
      );

      const nextTransactions = [...prev.transactions];
      let nextAccounts = prev.accounts;

      if (linkPassbook && accountId) {
        const account = prev.accounts.find((a: Account) => a.id === accountId);
        const dematAccount = prev.accounts.find((a: Account) => a.type === 'demat') || prev.accounts[0];
        if (account) {
          newTxs.forEach((t) => {
            const isInterest = t.type === 'interest';
            const isPf = target.assetType === 'pf';
            // PF interest compounds internally into corpus without hitting bank passbook
            if (isPf && isInterest) return;

            const passbookTx: Transaction = {
              id: t.linkedTransactionId!,
              date: t.date,
              amount: t.totalAmount,
              type: isInterest ? 'income' : (isPf ? 'transfer' : 'expense'),
              fromAccountId: account.id,
              fromAccountName: account.name,
              toAccountId: isInterest ? undefined : (dematAccount ? dematAccount.id : account.id),
              toAccountName: isInterest ? undefined : (dematAccount ? dematAccount.name : account.name),
              categoryName: isInterest ? 'Interest Credit' : (isPf ? 'Transfer' : 'Investment'),
              note: t.notes || `${isInterest ? 'Interest Credited' : 'Monthly Contribution'} for ${target.name || target.symbol}`,
              tags: [isPf ? 'Provident Fund' : 'Bond', target.symbol],
              investmentId: holdingId,
              investmentTransactionId: t.id,
              bulkActionId,
              createdAt: new Date().toISOString(),
            };
            nextTransactions.push(passbookTx);
          });
          nextAccounts = recalculateBalances(prev.accounts, nextTransactions, nextHoldings);
        } else {
          nextAccounts = recalculateBalances(prev.accounts, nextTransactions, nextHoldings);
        }
      } else {
        nextAccounts = recalculateBalances(prev.accounts, nextTransactions, nextHoldings);
      }

      const bulkRecord: BulkAction = {
        id: bulkActionId,
        actionType: 'TRANSACTION_CSV',
        fileName: `PF Bulk Subscriptions (${target.symbol || target.name})`,
        timestamp: Date.now(),
        totalRows: newTxs.length,
        status: 'COMPLETED',
        importedHoldingIds: [holdingId],
      };

      return {
        ...prev,
        holdings: nextHoldings,
        transactions: nextTransactions,
        accounts: nextAccounts,
        bulkActions: [bulkRecord, ...(prev.bulkActions || [])],
      };
    });
    showToast(`Added ${newTxs.length} entries for ${targetSnapshot.symbol}`, 'success');
  };

  const deleteHoldingTransaction = (holdingId: string, txId: string) => {
    const targetSnapshot = data.holdings.find((h: InvestmentHolding) => h.id === holdingId);
    if (!targetSnapshot) return;
    const removedSnapshot = targetSnapshot.transactions?.find((t: InvestmentTransaction) => t.id === txId);
    const hadSipExec = (data.sipExecutions || []).some((exec: SipExecutionRecord) =>
      isSipExecutionMatchingTx(exec, removedSnapshot, undefined, targetSnapshot)
    );

    setData((prev: any) => {
      const targetHolding = prev.holdings.find((h: InvestmentHolding) => h.id === holdingId);
      if (!targetHolding) return prev;

      const removedTx = targetHolding.transactions?.find((t: InvestmentTransaction) => t.id === txId);
      const nextLedger = targetHolding.transactions?.filter((t: InvestmentTransaction) => t.id !== txId) || [];
      const updatedHolding = recomputeHoldingFromLedger(targetHolding, nextLedger);

      const nextHoldings = prev.holdings.map((h: InvestmentHolding) =>
        h.id === holdingId ? updatedHolding : h
      );

      const txIdsToDelete = new Set<string>();
      if (removedTx?.linkedTransactionId) {
        txIdsToDelete.add(removedTx.linkedTransactionId);
      }
      if (removedTx?.linkedFeeTransactionId) {
        txIdsToDelete.add(removedTx.linkedFeeTransactionId);
      }

      prev.transactions.forEach((tx: Transaction) => {
        if (tx.investmentTransactionId === txId) {
          txIdsToDelete.add(tx.id);
        }
        if (removedTx?.linkedTransactionId && tx.id === removedTx.linkedTransactionId) {
          txIdsToDelete.add(tx.id);
        }
        if (removedTx?.id && tx.investmentTransactionId === removedTx.id) {
          txIdsToDelete.add(tx.id);
        }
        if (
          removedTx &&
          tx.investmentId === holdingId &&
          tx.date === removedTx.date &&
          tx.categoryId === 'cat_investment_taxes' &&
          removedTx.charges &&
          Math.abs(tx.amount - removedTx.charges) < 0.05
        ) {
          txIdsToDelete.add(tx.id);
        }
      });

      const linkedPassbookTxs = prev.transactions.filter((tx: Transaction) => txIdsToDelete.has(tx.id));
      const nextTransactions = prev.transactions.filter(
        (tx: Transaction) => !txIdsToDelete.has(tx.id)
      );
      const nextAccounts = recalculateBalances(prev.accounts, nextTransactions, nextHoldings);

      const removedSipExecutions = (prev.sipExecutions || []).filter((exec: SipExecutionRecord) =>
        isSipExecutionMatchingTx(exec, removedTx, undefined, targetHolding)
      );
      const removedSipExecIds = new Set(removedSipExecutions.map((e: SipExecutionRecord) => e.id));
      const nextSipExecutions = (prev.sipExecutions || []).filter(
        (e: SipExecutionRecord) => !removedSipExecIds.has(e.id)
      );
      const nextSips = reconcileSipSchedules(prev.sips || [], nextHoldings);

      let nextBin = pruneExpiredBinItems(prev.bin || []);
      if (removedTx) {
        const tradeAmount = removedTx.totalAmount || (removedTx.quantity * removedTx.price) || 0;
        const binItem: BinItem = {
          id: `bin_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          originalId: txId,
          itemType: 'trade_action',
          title: `${removedTx.type.toUpperCase()} ${removedTx.quantity} units of ${targetHolding.symbol}`,
          subtitle: `${targetHolding.name} • Price: ₹${removedTx.price} • Amount: ₹${tradeAmount.toLocaleString('en-IN')} • Date: ${removedTx.date}`,
          amount: tradeAmount,
          deletedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
          payload: {
            holdingId,
            holdingSymbol: targetHolding.symbol,
            holdingName: targetHolding.name,
            tradeTransaction: removedTx,
            linkedPassbookTransactions: linkedPassbookTxs,
            linkedSipExecutions: removedSipExecutions,
          },
          metadata: {
            holdingSymbol: targetHolding.symbol,
            holdingName: targetHolding.name,
            holdingId,
            tradeType: removedTx.type,
            quantity: removedTx.quantity,
            price: removedTx.price,
            date: removedTx.date,
            notes: removedTx.notes,
          },
        };
        nextBin = [binItem, ...nextBin];
      }

      return {
        ...prev,
        holdings: nextHoldings,
        transactions: nextTransactions,
        accounts: nextAccounts,
        sips: nextSips,
        sipExecutions: nextSipExecutions,
        bin: nextBin,
      };
    });
    storageWriter.flushImmediate();
    showToast(
      hadSipExec
        ? `Trade action & corresponding SIP execution log removed for "${targetSnapshot.symbol}"`
        : `Trade action on "${targetSnapshot.symbol}" moved to Bin (recoverable for 30 days)`,
      'info'
    );
  };

  const updateHoldingTransaction = (holdingId: string, updatedTx: InvestmentTransaction) => {
    if (!data.holdings.some((h: InvestmentHolding) => h.id === holdingId)) return;

    setData((prev: any) => {
      const targetHolding = prev.holdings.find((h: InvestmentHolding) => h.id === holdingId);
      if (!targetHolding) return prev;

      const nextLedger = (targetHolding.transactions || []).map((t: InvestmentTransaction) =>
        t.id === updatedTx.id ? updatedTx : t
      );
      const updatedHolding = recomputeHoldingFromLedger(targetHolding, nextLedger);

      const nextHoldings = prev.holdings.map((h: InvestmentHolding) =>
        h.id === holdingId ? updatedHolding : h
      );

      let nextTransactions = prev.transactions;
      if (updatedTx.linkedTransactionId) {
        nextTransactions = prev.transactions.map((tx: Transaction) => {
          if (tx.id === updatedTx.linkedTransactionId) {
            return {
              ...tx,
              date: updatedTx.date,
              amount: updatedTx.totalAmount,
              note: `${updatedTx.type.toUpperCase()}: ${targetHolding.name || targetHolding.symbol} (${updatedTx.quantity} units)`,
            };
          }
          return tx;
        });
      }
      const nextAccounts = recalculateBalances(prev.accounts, nextTransactions, nextHoldings);

      return {
        ...prev,
        holdings: nextHoldings,
        transactions: nextTransactions,
        accounts: nextAccounts,
      };
    });
    showToast('Ledger entry updated', 'success');
  };

  // Record investment purchase, sale, dividend, split, bonus shares, demerger spinoff, bond coupon interest, or principal repayment
  const recordInvestmentAction = (params: {
    holdingId: string;
    action:
      | 'buy'
      | 'sell'
      | 'dividend'
      | 'split'
      | 'bonus'
      | 'demerger'
      | 'interest'
      | 'coupon'
      | 'principal_repayment';
    quantity: number;
    price: number;
    accountId?: string;
    targetDematAccountId?: string;
    asTransfer?: boolean;
    date: string;
    note?: string;
    categorizeProfitAsIncome?: boolean;
    categorizeLossAsExpense?: boolean;
    profitCategoryId?: string;
    lossCategoryId?: string;
    splitRatio?: string;
    bonusRatio?: string;
    demergerRatio?: string;
    costAllocationPercentage?: number;
    demergedSymbol?: string;
    demergedName?: string;
    demergedInitialPrice?: number;
    demergedEntities?: DemergedStockAllocation[];
    demergerOutcome?: 'keep_original' | 'extinguish_original';
    oldQuantity?: number;
    newQuantity?: number;
    adjustCMP?: boolean;
    chargesAmount?: number;
    logChargesAsExpense?: boolean;
    chargesNote?: string;
  }) => {
    let toastPayload: { msg: string; type: 'success' | 'info' | 'error' } | null = null;

    setData((prev: any) => {
      const prevHoldings: InvestmentHolding[] = prev.holdings || [];
      const prevAccounts: Account[] = prev.accounts || [];
      const prevTransactions: Transaction[] = prev.transactions || [];

      const holding = prevHoldings.find((h: InvestmentHolding) => h.id === params.holdingId);
      if (!holding) return prev;

      const action = params.action;
      const isDemerger = action === 'demerger';
      const isCorporateAction = action === 'split' || action === 'bonus' || isDemerger;
      const isDividend = action === 'dividend';
      const isInterest = action === 'interest' || action === 'coupon';
      const isPrincipalRepayment = action === 'principal_repayment';
      const isBuy = action === 'buy';
      const isSell = action === 'sell';

      const account = params.accountId
        ? prevAccounts.find((a: Account) => a.id === params.accountId)
        : prevAccounts.find((a: Account) => a.id === holding.dematAccountId) || prevAccounts[0];

      // For buy/sell/dividend/interest: totalAmount is cash amount.
      // For split, bonus, and demerger: totalAmount is 0 (cost-free corporate action).
      const totalAmount = isDividend || isInterest
        ? params.price
        : isPrincipalRepayment
        ? (params.quantity > 0 && params.price > 0 ? params.quantity * params.price : params.price)
        : isCorporateAction
        ? 0
        : params.quantity * params.price;

      const txId = `tx_inv_${Date.now()}`;
      const ledgerTxId = `inv_tx_${Date.now()}`;

      // For corporate actions (split/bonus/demerger), compute adjusted prices
      let corpActionPrice = params.price;
      let corpActionNewQty: number | undefined = undefined;

      if (isCorporateAction) {
        const sharesAsOfDate = params.oldQuantity !== undefined && params.oldQuantity > 0
          ? params.oldQuantity
          : (getHoldingSharesAsOfDate(holding, params.date) || holding.quantity);

        if (action === 'split') {
          const oldQty = sharesAsOfDate;
          const newQty = params.newQuantity && params.newQuantity > 0
            ? params.newQuantity
            : params.quantity > 0
            ? oldQty + params.quantity
            : oldQty;
          corpActionNewQty = newQty;
          if (params.price && params.price > 0) {
            corpActionPrice = params.price;
          } else if (params.adjustCMP !== false && oldQty > 0 && newQty > 0) {
            const splitRatio = newQty / oldQty;
            corpActionPrice = Number((holding.currentPrice / splitRatio).toFixed(2));
          } else {
            corpActionPrice = holding.currentPrice;
          }
        } else if (action === 'bonus') {
          const oldQty = sharesAsOfDate;
          const bonusShares = params.quantity;
          const newQty = oldQty + bonusShares;
          corpActionNewQty = newQty;
          if (params.price && params.price > 0) {
            corpActionPrice = params.price;
          } else if (params.adjustCMP !== false && newQty > 0) {
            corpActionPrice = Number(((holding.currentPrice * oldQty) / newQty).toFixed(2));
          } else {
            corpActionPrice = holding.currentPrice;
          }
        }
      }

      // Handle Demerger (supports single or MULTIPLE spinoff companies)
      if (isDemerger) {
        let rawEntities: DemergedStockAllocation[] = [];

        if (params.demergedEntities && params.demergedEntities.length > 0) {
          rawEntities = params.demergedEntities;
        } else {
          const ratioStr = params.demergerRatio || '1:1';
          let rA = 1;
          let rB = 1;
          if (ratioStr.includes(':')) {
            const parts = ratioStr.split(':').map(Number);
            if (parts[0] > 0 && parts[1] > 0) {
              rA = parts[0];
              rB = parts[1];
            }
          }
          rawEntities = [
            {
              symbol: (params.demergedSymbol || `${holding.symbol}-NEW`).toUpperCase().trim(),
              name: params.demergedName || `${holding.name} Demerged Spinoff`,
              ratioA: rA,
              ratioB: rB,
              costAllocationPercentage: params.costAllocationPercentage !== undefined ? params.costAllocationPercentage : 20,
              listingPrice: params.demergedInitialPrice || params.price,
            },
          ];
        }

        const { quantity: asOfDateShares, averageBuyPrice: asOfDateAvgPrice } = getHoldingStateAsOfDate(holding, params.date);
        const eligibleParentShares = params.oldQuantity !== undefined && params.oldQuantity > 0
          ? params.oldQuantity
          : (asOfDateShares > 0 ? asOfDateShares : holding.quantity);
        const eligibleParentAvgBuyPrice = asOfDateAvgPrice > 0 ? asOfDateAvgPrice : holding.averageBuyPrice;
        const parentTotalCost = eligibleParentShares * eligibleParentAvgBuyPrice;
        let totalCostAllocatedPct = 0;
        let nextHoldings = [...prevHoldings];
        const processedEntities: DemergedStockAllocation[] = [];

        for (let i = 0; i < rawEntities.length; i++) {
          const item = rawEntities[i];
          if (!item.symbol || !item.symbol.trim()) continue;

          const costAllocPct = Math.min(100, Math.max(0, item.costAllocationPercentage || 0));
          totalCostAllocatedPct += costAllocPct;

          const rA = item.ratioA > 0 ? item.ratioA : 1;
          const rB = item.ratioB > 0 ? item.ratioB : 1;
          const rMultiplier = rA / rB;
          const demergedShares = Math.floor(eligibleParentShares * rMultiplier);
          const allocatedCostToDemerged = Number((parentTotalCost * (costAllocPct / 100)).toFixed(2));
          const demergedAvgBuyPrice = demergedShares > 0 ? Number((allocatedCostToDemerged / demergedShares).toFixed(2)) : 0;
          const demergedCMP = (item.listingPrice && item.listingPrice > 0)
            ? item.listingPrice
            : (demergedAvgBuyPrice > 0 ? demergedAvgBuyPrice : 100);

          const demergedSym = item.symbol.toUpperCase().trim();
          const demergedName = item.name?.trim() || `${holding.name} Spinoff`;
          let targetDemergedId = `inv_${demergedSym.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${Date.now()}_${i}`;

          const existingIdx = nextHoldings.findIndex((h) => h.symbol.toUpperCase() === demergedSym);

          const demergedInboundTx: InvestmentTransaction = {
            id: `inv_tx_demerger_in_${Date.now()}_${i}`,
            holdingId: targetDemergedId,
            date: params.date,
            type: 'buy',
            quantity: demergedShares,
            price: demergedAvgBuyPrice,
            totalAmount: allocatedCostToDemerged,
            accountingType: 'corporate_action',
            notes: `Allotted in ${holding.symbol} demerger (${rA}:${rB} ratio, ${costAllocPct}% cost allocation)`,
          };

          if (existingIdx >= 0) {
            targetDemergedId = nextHoldings[existingIdx].id;
            demergedInboundTx.holdingId = targetDemergedId;
            const existingH = nextHoldings[existingIdx];
            const updatedExisting = recomputeHoldingFromLedger(existingH, [
              ...(existingH.transactions || []),
              demergedInboundTx,
            ]);
            nextHoldings[existingIdx] = updatedExisting;
          } else {
            const newDemergedHolding: InvestmentHolding = {
              id: targetDemergedId,
              symbol: demergedSym,
              name: demergedName,
              assetType: 'stock',
              dematAccountId: holding.dematAccountId,
              quantity: demergedShares,
              averageBuyPrice: demergedAvgBuyPrice,
              currentPrice: demergedCMP,
              previousClosePrice: demergedCMP,
              lastPriceUpdate: params.date,
              notes: `Demerged from ${holding.name} (${holding.symbol}) on ${params.date}. Cost of acquisition: ${costAllocPct}% apportioned.`,
              transactions: [demergedInboundTx],
              isVerified: true,
            };
            nextHoldings.push(newDemergedHolding);
          }

          processedEntities.push({
            ...item,
            ratioA: rA,
            ratioB: rB,
            demergedHoldingId: targetDemergedId,
            allottedShares: demergedShares,
            allocatedCost: allocatedCostToDemerged,
            calculatedAvgPrice: demergedAvgBuyPrice,
          });
        }

        const isExtinguishOriginal =
          params.demergerOutcome === 'extinguish_original' ||
          (params.demergerOutcome === undefined && totalCostAllocatedPct >= 99.99);

        const totalSharesAdded = processedEntities.reduce((sum, e) => sum + (e.allottedShares || 0), 0);

        if (isExtinguishOriginal) {
          nextHoldings = nextHoldings.filter((h) => h.id !== holding.id);
          toastPayload = {
            msg: `Demerger completed! ${processedEntities.length} new company stocks created (+${totalSharesAdded} shares). Original (${holding.symbol}) was extinguished and replaced.`,
            type: 'success',
          };
          return { ...prev, holdings: nextHoldings };
        }

        const retainedCostMultiplier = Math.max(0, (100 - totalCostAllocatedPct) / 100);
        const retainedParentCost = Number((parentTotalCost * retainedCostMultiplier).toFixed(2));
        const postDemergerParentAvgBuyPrice =
          eligibleParentShares > 0
            ? Number((retainedParentCost / eligibleParentShares).toFixed(2))
            : holding.averageBuyPrice;

        const primaryEntity = processedEntities[0];
        const summaryNotes =
          params.note ||
          (processedEntities.length === 1
            ? `Demerger: ${primaryEntity?.symbol} (${primaryEntity?.ratioA}:${primaryEntity?.ratioB}, ${primaryEntity?.costAllocationPercentage}% cost)`
            : `Demerger (${processedEntities.length} spinoffs): ${processedEntities
                .map((e) => `${e.symbol} (${e.costAllocationPercentage}%)`)
                .join(', ')}`);

        const parentDemergerLedgerTx: InvestmentTransaction = {
          id: ledgerTxId,
          holdingId: holding.id,
          date: params.date,
          type: 'demerger',
          quantity: 0,
          price: postDemergerParentAvgBuyPrice,
          totalAmount: 0,
          accountingType: 'corporate_action',
          notes: summaryNotes,
          demergerRatio: primaryEntity ? `${primaryEntity.ratioA}:${primaryEntity.ratioB}` : '1:1',
          demergerOutcome: 'keep_original',
          costAllocationPercentage: totalCostAllocatedPct,
          demergedHoldingId: primaryEntity?.demergedHoldingId,
          demergedSymbol: primaryEntity?.symbol,
          demergedName: primaryEntity?.name,
          demergedEntities: processedEntities,
          oldQuantity: eligibleParentShares,
          newQuantity: eligibleParentShares,
        };

        const updatedParent = recomputeHoldingFromLedger(holding, [
          ...(holding.transactions || []),
          parentDemergerLedgerTx,
        ]);
        nextHoldings = nextHoldings.map((h) => (h.id === holding.id ? updatedParent : h));

        toastPayload = {
          msg: `Demerger completed! ${processedEntities.length} spinoff stock(s) added (+${totalSharesAdded} shares). ${holding.symbol} retained with adjusted avg cost ₹${postDemergerParentAvgBuyPrice}.`,
          type: 'success',
        };
        return { ...prev, holdings: nextHoldings };
      }

      const feeTxId = `tx_fee_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const hasFee = Boolean(params.logChargesAsExpense && params.chargesAmount && params.chargesAmount > 0);

      const holdingLedgerEntry: InvestmentTransaction = {
        id: ledgerTxId,
        holdingId: holding.id,
        date: params.date,
        type: action,
        quantity: isDividend || isInterest ? 1 : isPrincipalRepayment ? (params.quantity > 0 ? params.quantity : 1) : params.quantity,
        price: isDividend || isInterest ? 0 : isCorporateAction ? corpActionPrice : params.price,
        totalAmount,
        linkedTransactionId: isCorporateAction ? undefined : txId,
        linkedFeeTransactionId: (!isCorporateAction && hasFee) ? feeTxId : undefined,
        accountingType: isDividend || isInterest ? 'income' : isPrincipalRepayment ? 'transfer' : isCorporateAction ? 'corporate_action' : params.asTransfer ? 'transfer' : isBuy ? 'expense' : 'income',
        notes: params.note,
        splitRatio: params.splitRatio,
        bonusRatio: params.bonusRatio,
        oldQuantity: isCorporateAction ? holding.quantity : undefined,
        newQuantity: isCorporateAction ? corpActionNewQty : undefined,
        charges: params.chargesAmount && params.chargesAmount > 0 ? Number(params.chargesAmount.toFixed(2)) : undefined,
      };

      const nextLedger = [...(holding.transactions || []), holdingLedgerEntry];
      const updatedHolding = recomputeHoldingFromLedger(holding, nextLedger);

      let nextTransactions = [...prevTransactions];
      let nextAccounts = prevAccounts;

      if (!isCorporateAction && account) {
        const dematAccount =
          (params.targetDematAccountId ? prevAccounts.find((a: Account) => a.id === params.targetDematAccountId) : null) ||
          (holding.dematAccountId ? prevAccounts.find((a: Account) => a.id === holding.dematAccountId) : null) ||
          prevAccounts.find((a: Account) => a.type === 'demat') ||
          DEFAULT_DEMAT_ACCOUNT;

        if (dematAccount && updatedHolding.dematAccountId !== dematAccount.id) {
          updatedHolding.dematAccountId = dematAccount.id;
        }

        if (isBuy) {
          const buyTransferTx: Transaction = {
            id: txId,
            date: params.date,
            amount: totalAmount,
            type: 'transfer',
            categoryId: 'cat_investment',
            categoryName: 'Investment Purchase',
            fromAccountId: account.id,
            fromAccountName: account.name,
            toAccountId: dematAccount.id,
            toAccountName: dematAccount.name,
            note: params.note || `Investment Purchase: Bought ${params.quantity} ${holding.symbol} @ ₹${params.price} (Transferred to ${dematAccount.name})`,
            tags: ['Investment', holding.assetType, holding.symbol, dematAccount.name],
            investmentId: holding.id,
            investmentTransactionId: ledgerTxId,
            isInvestmentTransfer: true,
            createdAt: new Date().toISOString(),
          };
          nextTransactions = [buyTransferTx, ...nextTransactions];
        } else if (isSell) {
          const costPerUnit = holding.averageBuyPrice > 0 ? holding.averageBuyPrice : params.price;
          const totalCostBasis = Number((params.quantity * costPerUnit).toFixed(2));
          const grossProceeds = Number((params.quantity * params.price).toFixed(2));
          const totalFee = params.chargesAmount || 0;
          const feeDeduction = params.logChargesAsExpense ? 0 : totalFee;
          const netProceeds = Math.max(0, Number((grossProceeds - feeDeduction).toFixed(2)));
          const realizedGainLoss = Number((netProceeds - totalCostBasis).toFixed(2));

          const isProfit = realizedGainLoss > 0;
          const isLoss = realizedGainLoss < 0;

          const shouldCategorizeProfit = isProfit && params.categorizeProfitAsIncome !== false;
          const shouldCategorizeLoss = isLoss && params.categorizeLossAsExpense !== false;

          if (shouldCategorizeProfit) {
            const profitTx: Transaction = {
              id: `${txId}_profit`,
              date: params.date,
              amount: realizedGainLoss,
              type: 'income',
              categoryId: params.profitCategoryId || 'cat_capital_gains',
              categoryName: 'Capital Gains & Profit Booked',
              fromAccountId: account.id,
              fromAccountName: account.name,
              note: `Profit booked on selling ${params.quantity} of ${holding.symbol} @ ₹${params.price} (Cost Basis: ₹${totalCostBasis})${params.note ? ` (${params.note})` : ''}`,
              tags: ['Profit', 'CapitalGains', 'Investment', holding.symbol],
              investmentId: holding.id,
              investmentTransactionId: ledgerTxId,
              isInvestmentProfit: true,
              realizedGainLoss: realizedGainLoss,
              createdAt: new Date().toISOString(),
            };

            const capitalReturnTx: Transaction = {
              id: txId,
              date: params.date,
              amount: totalCostBasis,
              type: 'transfer',
              fromAccountId: dematAccount.id,
              fromAccountName: dematAccount.name,
              toAccountId: account.id,
              toAccountName: account.name,
              note: `Invested capital returned on selling ${params.quantity} of ${holding.symbol} from ${dematAccount.name}`,
              tags: ['Investment', 'CapitalReturn', holding.symbol],
              investmentId: holding.id,
              investmentTransactionId: ledgerTxId,
              isInvestmentTransfer: true,
              createdAt: new Date().toISOString(),
            };

            nextTransactions = [profitTx, capitalReturnTx, ...nextTransactions];
          } else if (shouldCategorizeLoss) {
            const lossAmt = Math.abs(realizedGainLoss);
            const lossTx: Transaction = {
              id: `${txId}_loss`,
              date: params.date,
              amount: lossAmt,
              type: 'expense',
              categoryId: params.lossCategoryId || 'cat_investment_loss',
              categoryName: 'Investment Losses',
              fromAccountId: account.id,
              fromAccountName: account.name,
              note: `Loss booked on selling ${params.quantity} of ${holding.symbol} @ ₹${params.price} (Cost Basis: ₹${totalCostBasis})${params.note ? ` (${params.note})` : ''}`,
              tags: ['Loss', 'InvestmentLoss', 'Investment', holding.symbol],
              investmentId: holding.id,
              investmentTransactionId: ledgerTxId,
              isInvestmentLoss: true,
              realizedGainLoss: realizedGainLoss,
              createdAt: new Date().toISOString(),
            };

            const capitalReturnTx: Transaction = {
              id: txId,
              date: params.date,
              amount: totalCostBasis,
              type: 'transfer',
              fromAccountId: dematAccount.id,
              fromAccountName: dematAccount.name,
              toAccountId: account.id,
              toAccountName: account.name,
              note: `Capital released on selling ${params.quantity} of ${holding.symbol} from ${dematAccount.name}`,
              tags: ['Investment', 'CapitalReturn', holding.symbol],
              investmentId: holding.id,
              investmentTransactionId: ledgerTxId,
              isInvestmentTransfer: true,
              createdAt: new Date().toISOString(),
            };

            nextTransactions = [lossTx, capitalReturnTx, ...nextTransactions];
          } else {
            const proceedsTx: Transaction = {
              id: txId,
              date: params.date,
              amount: netProceeds,
              type: 'transfer',
              fromAccountId: dematAccount.id,
              fromAccountName: dematAccount.name,
              toAccountId: account.id,
              toAccountName: account.name,
              note: `Sale proceeds for ${params.quantity} ${holding.symbol} credited to ${account.name}`,
              tags: ['Investment', 'Sale', holding.symbol],
              investmentId: holding.id,
              investmentTransactionId: ledgerTxId,
              isInvestmentTransfer: true,
              createdAt: new Date().toISOString(),
            };
            nextTransactions = [proceedsTx, ...nextTransactions];
          }
        } else if (isDividend || isInterest || isPrincipalRepayment) {
          if (!(holding.assetType === 'pf' && isInterest)) {
            if (isPrincipalRepayment) {
              const principalTransferTx: Transaction = {
                id: txId,
                date: params.date,
                amount: totalAmount,
                type: 'transfer',
                fromAccountId: dematAccount.id,
                fromAccountName: dematAccount.name,
                toAccountId: account.id,
                toAccountName: account.name,
                note: `Principal Repayment received for ${params.quantity} units of ${holding.symbol}${params.note ? ` (${params.note})` : ''}`,
                tags: ['Investment', 'PrincipalBack', holding.symbol],
                investmentId: holding.id,
                investmentTransactionId: ledgerTxId,
                isInvestmentTransfer: true,
                createdAt: new Date().toISOString(),
              };
              nextTransactions = [principalTransferTx, ...nextTransactions];
            } else {
              const isBondInterest = (holding.assetType === 'bond' || holding.assetType === 'sgb') && isInterest;

              const incNote = isInterest
                ? `${holding.assetType === 'bond' ? 'Bond Coupon' : 'Coupon'} Interest received for ${holding.symbol}${params.note ? ` (${params.note})` : ''}`
                : `Dividend received for ${holding.symbol}${params.note ? ` (${params.note})` : ''}`;

              const incCategory = isBondInterest
                ? 'cat_bond_interest'
                : 'cat_dividend';

              const incCategoryName = isBondInterest
                ? 'Bonds Interest'
                : 'Dividends & Interest';

              const incomeTx: Transaction = {
                id: txId,
                date: params.date,
                amount: totalAmount,
                type: 'income',
                categoryId: incCategory,
                categoryName: incCategoryName,
                fromAccountId: account.id,
                fromAccountName: account.name,
                note: incNote,
                tags: ['Investment', holding.assetType, holding.symbol, isBondInterest ? 'BondsInterest' : 'Interest'],
                investmentId: holding.id,
                investmentTransactionId: ledgerTxId,
                createdAt: new Date().toISOString(),
              };
              nextTransactions = [incomeTx, ...nextTransactions];
            }
          }
        }

        if (hasFee && params.chargesAmount) {
          const feeTx: Transaction = {
            id: feeTxId,
            date: params.date,
            amount: Number(params.chargesAmount.toFixed(2)),
            type: 'expense',
            categoryId: 'cat_investment_taxes',
            categoryName: 'Investment Charges & Taxes',
            fromAccountId: account.id,
            fromAccountName: account.name,
            note: params.chargesNote || `Investment Charges & Taxes: ${action.toUpperCase()} ${holding.symbol}`,
            tags: ['Charges', 'Taxes', 'Investment', holding.symbol],
            investmentId: holding.id,
            investmentTransactionId: ledgerTxId,
            parentTransactionId: txId,
            createdAt: new Date().toISOString(),
          };
          nextTransactions = [feeTx, ...nextTransactions];
        }

        const intermediateHoldings = prevHoldings.map((h: InvestmentHolding) =>
          h.id === holding.id ? updatedHolding : h
        );
        nextAccounts = recalculateBalances(prevAccounts, nextTransactions, intermediateHoldings);
      }

      const nextHoldings = prevHoldings.map((h: InvestmentHolding) =>
        h.id === holding.id ? updatedHolding : h
      );

      if (action === 'split') {
        toastPayload = { msg: `Stock split applied for ${holding.symbol}: Shares updated from ${holding.quantity} to ${updatedHolding.quantity}`, type: 'success' };
      } else if (action === 'bonus') {
        toastPayload = { msg: `Bonus shares credited for ${holding.symbol}: +${params.quantity} free shares (Total: ${updatedHolding.quantity})`, type: 'success' };
      } else if (isDividend) {
        toastPayload = { msg: `Dividend of ₹${totalAmount} credited as income to ${account?.name || 'account'}`, type: 'success' };
      } else if (isInterest) {
        toastPayload = { msg: `Coupon Interest of ₹${totalAmount} credited as income to ${account?.name || 'account'}`, type: 'success' };
      } else if (isPrincipalRepayment) {
        toastPayload = { msg: `Principal Back of ₹${params.price} logged successfully`, type: 'success' };
      } else {
        toastPayload = { msg: `${isBuy ? 'Purchased' : 'Sold'} ${params.quantity} units of ${holding.symbol} (CMP: ₹${updatedHolding.currentPrice})`, type: 'success' };
      }

      return {
        ...prev,
        holdings: nextHoldings,
        transactions: nextTransactions,
        accounts: nextAccounts,
      };
    });

    setTimeout(() => {
      storageWriter.flushImmediate();
      if (toastPayload) {
        showToast(toastPayload.msg, toastPayload.type);
      }
    }, 0);
  };

  // Investment CSV Import & Export with Bank Account Transfer Integration
  const importStocksWithTransfers = (
    csvContent: string,
    bankAccountId?: string,
    options?: { includeCharges?: boolean; fileName?: string; dematAccountId?: string }
  ) => {
    const isNoneBank = !bankAccountId || bankAccountId === 'none';
    const bankAccount = isNoneBank ? undefined : data.accounts.find((a: Account) => a.id === bankAccountId);
    const dematAccount =
      (options?.dematAccountId ? data.accounts.find((a: Account) => a.id === options.dematAccountId) : undefined) ||
      data.accounts.find((a: Account) => a.type === 'demat') ||
      bankAccount ||
      data.accounts[0];

    const bulkActionId = `bulk_stock_${Date.now()}`;
    const result = importStocksCSV(
      csvContent,
      dematAccount ? dematAccount.id : 'acc_zerodha',
      data.holdings,
      bankAccount ? { id: bankAccount.id, name: bankAccount.name } : undefined,
      {
        includeCharges: options?.includeCharges !== false,
        linkToBankAccount: !isNoneBank,
        bulkActionId,
      }
    );

    if (!result.success) {
      showToast(result.errorMessage || 'Failed to parse Stocks CSV', 'error');
      return { success: false, message: result.errorMessage || 'Error' };
    }

    const nextTransactions = [...result.generatedTransactions, ...data.transactions];
    const nextAccounts = recalculateBalances(data.accounts, nextTransactions, result.updatedHoldings);

    const bulkRecord: BulkAction = {
      id: bulkActionId,
      actionType: 'STOCK_CSV',
      fileName: options?.fileName || `Stocks_Import_${toInputDate(new Date())}.csv`,
      timestamp: Date.now(),
      totalRows: result.importedTransactionsCount,
      status: 'COMPLETED',
      importedTransactionIds: result.generatedTransactions.map((t) => t.id),
      importedHoldingIds: result.updatedHoldings.filter((h) => h.bulkActionId === bulkActionId).map((h) => h.id),
      affectedAccountIds: [bankAccount?.id, dematAccount?.id].filter(Boolean) as string[],
      createdAt: new Date().toISOString(),
    };

    setData((prev: any) => ({
      ...prev,
      holdings: result.updatedHoldings,
      transactions: nextTransactions,
      accounts: nextAccounts,
      bulkActions: [bulkRecord, ...(prev.bulkActions || [])],
    }));

    // Post-Import Trigger Hook:
    // Extract unique symbols from successfully imported dataset and trigger background historical price sync
    handlePostImportHistoricalSync(result.updatedHoldings).then(() => {
      getAllAssetMeta().then((metaMap) => {
        setPriceMetaMap(metaMap);
        setData((prev: any) => {
          const nextHoldings = (prev.holdings || []).map((h: InvestmentHolding) => {
            const ident = getAssetIdentification(h);
            if (ident && metaMap.has(ident.assetKey)) {
              const m = metaMap.get(ident.assetKey)!;
              if (m.latestPrice > 0) {
                return {
                  ...h,
                  currentPrice: m.latestPrice,
                  lastPriceUpdate: m.latestDate,
                  previousClosePrice: m.previousClosePrice || h.previousClosePrice,
                  previousCloseDate: m.previousCloseDate || h.previousCloseDate,
                };
              }
            }
            return h;
          });
          return { ...prev, holdings: nextHoldings };
        });
      });
    });

    if (result.duplicateEntries && result.duplicateEntries.length > 0) {
      setPendingCsvDuplicates(
        result.duplicateEntries.map((d) => ({
          incoming: {
            id: d.incoming.id,
            date: d.incoming.date,
            amount: d.incoming.totalAmount,
            type: d.incoming.type === 'sell' ? 'income' : 'expense',
            fromAccountId: bankAccount?.id || dematAccount.id,
            fromAccountName: bankAccount?.name || dematAccount.name,
            categoryId: 'cat_investments',
            categoryName: 'Investment',
            note: `[${d.incoming.holdingId}] ${d.incoming.notes || 'CSV Import'}`,
            tags: [d.incoming.holdingId, d.incoming.type],
            createdAt: new Date().toISOString(),
          },
          matchedExistingNote: d.matchedExistingNote,
        }))
      );
    }

    showToast(result.summaryMessage || 'Stocks imported successfully', 'success');
    return {
      success: true,
      message: result.summaryMessage || 'Success',
      importedCount: result.importedTransactionsCount,
      bulkActionId,
    };
  };

  const importMutualFundsWithTransfers = (
    csvContent: string,
    bankAccountId?: string,
    options?: { includeCharges?: boolean; fileName?: string; dematAccountId?: string }
  ) => {
    const isNoneBank = !bankAccountId || bankAccountId === 'none';
    const bankAccount = isNoneBank ? undefined : data.accounts.find((a: Account) => a.id === bankAccountId);
    const dematAccount =
      (options?.dematAccountId ? data.accounts.find((a: Account) => a.id === options.dematAccountId) : undefined) ||
      data.accounts.find((a: Account) => a.type === 'demat') ||
      bankAccount ||
      data.accounts[0];

    const bulkActionId = `bulk_mf_${Date.now()}`;
    const result = importMutualFundsCSV(
      csvContent,
      dematAccount ? dematAccount.id : 'acc_zerodha',
      data.holdings,
      bankAccount ? { id: bankAccount.id, name: bankAccount.name } : undefined,
      {
        includeCharges: options?.includeCharges !== false,
        linkToBankAccount: !isNoneBank,
        bulkActionId,
      }
    );

    if (!result.success) {
      showToast(result.errorMessage || 'Failed to parse Mutual Funds CSV', 'error');
      return { success: false, message: result.errorMessage || 'Error' };
    }

    const nextTransactions = [...result.generatedTransactions, ...data.transactions];
    const nextAccounts = recalculateBalances(data.accounts, nextTransactions, result.updatedHoldings);

    const bulkRecord: BulkAction = {
      id: bulkActionId,
      actionType: 'MUTUAL_FUND_CSV',
      fileName: options?.fileName || `Mutual_Funds_Import_${toInputDate(new Date())}.csv`,
      timestamp: Date.now(),
      totalRows: result.importedTransactionsCount,
      status: 'COMPLETED',
      importedTransactionIds: result.generatedTransactions.map((t) => t.id),
      importedHoldingIds: result.updatedHoldings.filter((h) => h.bulkActionId === bulkActionId).map((h) => h.id),
      affectedAccountIds: bankAccount ? [bankAccount.id] : [],
      createdAt: new Date().toISOString(),
    };

    setData((prev: any) => ({
      ...prev,
      holdings: result.updatedHoldings,
      transactions: nextTransactions,
      accounts: nextAccounts,
      bulkActions: [bulkRecord, ...(prev.bulkActions || [])],
    }));

    // Post-Import Trigger Hook:
    // Extract unique mutual fund scheme codes and trigger background historical NAV sync
    handlePostImportHistoricalSync(result.updatedHoldings).then(() => {
      getAllAssetMeta().then((metaMap) => {
        setPriceMetaMap(metaMap);
        setData((prev: any) => {
          const nextHoldings = (prev.holdings || []).map((h: InvestmentHolding) => {
            const ident = getAssetIdentification(h);
            if (ident && metaMap.has(ident.assetKey)) {
              const m = metaMap.get(ident.assetKey)!;
              if (m.latestPrice > 0) {
                return {
                  ...h,
                  currentPrice: m.latestPrice,
                  lastPriceUpdate: m.latestDate,
                  previousClosePrice: m.previousClosePrice || h.previousClosePrice,
                  previousCloseDate: m.previousCloseDate || h.previousCloseDate,
                };
              }
            }
            return h;
          });
          return { ...prev, holdings: nextHoldings };
        });
      });
    });

    if (result.duplicateEntries && result.duplicateEntries.length > 0) {
      setPendingCsvDuplicates(
        result.duplicateEntries.map((d) => ({
          incoming: {
            id: d.incoming.id,
            date: d.incoming.date,
            amount: d.incoming.totalAmount,
            type: d.incoming.type === 'sell' ? 'income' : 'expense',
            fromAccountId: bankAccount?.id || dematAccount.id,
            fromAccountName: bankAccount?.name || dematAccount.name,
            categoryId: 'cat_investments',
            categoryName: 'Investment',
            note: `[${d.incoming.holdingId}] ${d.incoming.notes || 'CSV Import'}`,
            tags: [d.incoming.holdingId, d.incoming.type],
            createdAt: new Date().toISOString(),
          },
          matchedExistingNote: d.matchedExistingNote,
        }))
      );
    }

    showToast(result.summaryMessage || 'Mutual funds imported successfully', 'success');
    return {
      success: true,
      message: result.summaryMessage || 'Success',
      importedCount: result.importedTransactionsCount,
      bulkActionId,
    };
  };

  const exportStocksCSVData = async (options?: { includeCharges?: boolean }) => {
    const includeCharges = options?.includeCharges !== false;
    const content = exportStocksCSV(data.holdings, { includeCharges });
    const dateStr = formatDate(new Date()).replace(/\//g, '-');
    const suffix = includeCharges ? '_With_Charges' : '_Clean';
    const result = await downloadCSVFile(`Stocks_Portfolio_${dateStr}${suffix}.csv`, content);
    if (result.success) showToast(`Stocks CSV (${includeCharges ? 'with charges' : 'without charges'}) exported successfully`, 'success');
  };

  const exportMutualFundsCSVData = async (options?: { includeCharges?: boolean }) => {
    const includeCharges = options?.includeCharges !== false;
    const content = exportMutualFundsCSV(data.holdings, { includeCharges });
    const dateStr = formatDate(new Date()).replace(/\//g, '-');
    const suffix = includeCharges ? '_With_Charges' : '_Clean';
    const result = await downloadCSVFile(`Mutual_Funds_Portfolio_${dateStr}${suffix}.csv`, content);
    if (result.success) showToast(`Mutual Funds CSV (${includeCharges ? 'with charges' : 'without charges'}) exported successfully`, 'success');
  };

  // Debt Mutations with Dedicated Debt Account Passbook Transfer Integration
  const addDebt = (
    debtData: Omit<Debt, 'id' | 'createdAt'> & { fundingAccountId?: string; date?: string }
  ) => {
    const debtId = `debt_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const newDebt: Debt = {
      id: debtId,
      personName: debtData.personName,
      type: debtData.type,
      principalAmount: debtData.principalAmount,
      currentBalance: debtData.principalAmount,
      dueDate: debtData.dueDate,
      interestRate: debtData.interestRate,
      status: 'active',
      notes: debtData.notes,
      accountId: debtData.fundingAccountId || debtData.accountId,
      createdAt: new Date().toISOString(),
    };

    let debtAccount = data.accounts.find(
      (a: Account) => a.isSystemDebtAccount || a.id === SYSTEM_DEBT_ACCOUNT_ID || a.type === 'debt'
    );
    let currentAccounts = [...data.accounts];
    if (!debtAccount) {
      debtAccount = DEFAULT_DEBT_ACCOUNT;
      currentAccounts.push(debtAccount);
    }

    const fundingAccId = debtData.fundingAccountId || debtData.accountId;
    const fundingAccount = currentAccounts.find((a: Account) => a.id === fundingAccId);

    let nextTransactions = [...data.transactions];

    // If a user account was selected for lend or borrow, create the transfer transaction!
    if (fundingAccount) {
      const isLent = debtData.type === 'lent';
      const txId = `tx_debt_${Date.now()}`;
      const txDate = debtData.date || toInputDate(new Date());

      const transferTx: Transaction = {
        id: txId,
        date: txDate,
        amount: debtData.principalAmount,
        type: 'transfer',
        fromAccountId: isLent ? fundingAccount.id : debtAccount.id,
        fromAccountName: isLent ? fundingAccount.name : debtAccount.name,
        toAccountId: isLent ? debtAccount.id : fundingAccount.id,
        toAccountName: isLent ? debtAccount.name : fundingAccount.name,
        note: isLent
          ? `Lent to ${debtData.personName}${debtData.notes ? ` (${debtData.notes})` : ''}`
          : `Borrowed from ${debtData.personName}${debtData.notes ? ` (${debtData.notes})` : ''}`,
        tags: ['Debt', isLent ? 'Lent' : 'Borrowed', debtData.personName],
        debtId: debtId,
        createdAt: new Date().toISOString(),
      };

      newDebt.initialTransactionId = txId;
      nextTransactions = [transferTx, ...nextTransactions];
    }

    const nextAccounts = recalculateBalances(currentAccounts, nextTransactions);

    setData((prev: any) => ({
      ...prev,
      debts: [...prev.debts, newDebt],
      transactions: nextTransactions,
      accounts: nextAccounts,
    }));

    showToast(
      debtData.type === 'lent'
        ? `Recorded loan of ₹${debtData.principalAmount} lent to ${debtData.personName}`
        : `Recorded ₹${debtData.principalAmount} borrowed from ${debtData.personName}`,
      'success'
    );
  };

  const updateDebt = (id: string, updates: Partial<Debt>) => {
    setData((prev: any) => ({
      ...prev,
      debts: prev.debts.map((d: Debt) => (d.id === id ? { ...d, ...updates } : d)),
    }));
    showToast('Debt details updated', 'info');
  };

  const deleteDebt = (id: string) => {
    const targetDebt = data.debts.find((d: Debt) => d.id === id);
    if (!targetDebt) return false;
    const deletionBlockReason = contactDeletionBlockReason(targetDebt, data.transactions);
    if (deletionBlockReason) {
      showToast(deletionBlockReason, 'error');
      return false;
    }
    const hasLinkedGroupTx = data.transactions.some(
      (tx: Transaction) =>
        tx.debtId === id && isTransactionLinkedToGroupExpense(tx, data.groupExpenses || [])
    );
    if (hasLinkedGroupTx) {
      showToast(
        'Cannot delete contact with active Split Expenses. Delete the group expenses first.',
        'error'
      );
      return false;
    }

    const nextDebts = data.debts.filter((d: Debt) => d.id !== id);

    // Identify ALL transactions associated with this debt:
    // 1. Direct debtId match
    // 2. Initial transaction logged upon creation
    // 3. Companion transactions
    const debtTxIdsToDelete = new Set<string>();
    if (targetDebt?.initialTransactionId) {
      debtTxIdsToDelete.add(targetDebt.initialTransactionId);
    }
    data.transactions.forEach((tx: Transaction) => {
      if (tx.debtId === id) {
        debtTxIdsToDelete.add(tx.id);
      }
    });
    data.transactions.forEach((tx: Transaction) => {
      if (tx.parentTransactionId && debtTxIdsToDelete.has(tx.parentTransactionId)) {
        debtTxIdsToDelete.add(tx.id);
      }
    });

    const linkedTxs = data.transactions.filter((tx: Transaction) => debtTxIdsToDelete.has(tx.id));
    const nextTransactions = data.transactions.filter((tx: Transaction) => !debtTxIdsToDelete.has(tx.id));
    const nextAccounts = recalculateBalances(data.accounts, nextTransactions, data.holdings);

    let nextBin = pruneExpiredBinItems(data.bin || []);
    if (targetDebt) {
      const binItem: BinItem = {
        id: `bin_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        originalId: id,
        itemType: 'debt',
        title: `Debt: ${targetDebt.personName}`,
        subtitle: `${targetDebt.type === 'lent' ? 'Lent (Asset)' : 'Borrowed (Liability)'} • Balance: ₹${targetDebt.currentBalance.toLocaleString('en-IN')}`,
        amount: targetDebt.currentBalance,
        deletedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
        payload: { debt: targetDebt, linkedTransactions: linkedTxs, debtRepaymentIds: getRemovedDebtRepaymentIds(data, linkedTxs) },
        metadata: { personName: targetDebt.personName, debtType: targetDebt.type },
      };
      nextBin = [binItem, ...nextBin];
    }

    setData((prev: any) => ({
      ...prev,
      debts: nextDebts,
      transactions: nextTransactions,
      accounts: nextAccounts,
      bin: nextBin,
    }));
    if (selectedDebtId === id) setSelectedDebtId(null);
    showToast(`Debt ledger for "${targetDebt?.personName || ''}" moved to Bin (recoverable for 30 days)`, 'info');
    return true;
  };



  const reserveGroupContactMemberId = async (contactId: string, groupId: string): Promise<string> => {
    const current = latestDataForBackupRef.current;
    const contact = (current.debts as Debt[]).find(debt => debt.id === contactId);
    if (!contact) throw new Error('This contact is no longer available.');
    const existingSlot = getGroupContactMemberId(contact, groupId);
    const repo = getGlobalGroupRepository();
    await repo.initialize();
    const members = await repo.listMembers(groupId, { limit: 500 });
    if (members.items.some(member => (existingSlot ? member.id === existingSlot : member.id === contactId) ||
      Boolean(contact.linkedUid && member.accountUid === contact.linkedUid))) {
      throw new Error('This contact is already a member of this group.');
    }
    const memberId = existingSlot ?? ('m_' + crypto.randomUUID());
    const attach = (state: typeof current) => ({
      ...state,
      debts: (state.debts as Debt[]).map(debt => debt.id === contactId ? linkGroupMember(debt, groupId, memberId) : debt),
    });
    const next = attach(current);
    latestDataForBackupRef.current = next;
    setData(attach);
    storageWriter.scheduleSave(next);
    if (!await storageWriter.flushDurable()) throw new Error('Could not save the contact association on this device.');
    return memberId;
  };

  const syncGroupContacts = (inputs: readonly DerivedGroupLedgerInput[]) => {
    setData((previous: typeof data) => {
      const debts = inputs.reduce((contacts, { group, members, selfMemberId }) =>
        reconcileGroupContacts(contacts, group.id, members, selfMemberId), previous.debts as Debt[]);
      return debts === previous.debts ? previous : { ...previous, debts };
    });
  };

  // Add Debt Contact (Screen 2: "Add debt")
  const addDebtContact = (contactData: {
    personName: string;
    phone?: string;
    email?: string;
    linkedUid?: string;
    contactSource?: 'manual' | 'phone_import' | 'group_slot';
    phoneContactId?: string;
    dueDate?: string;
    notes?: string;
  }): string => {
    const confirmedUid = contactData.linkedUid && contactData.linkedUid !== 'user_me'
      ? contactData.linkedUid.trim() : '';
    const phoneContactId = contactData.phoneContactId?.trim();
    const currentDebts = latestDataForBackupRef.current.debts as Debt[];
    const stableMatch = phoneContactId ? findImportedContactByStableId(phoneContactId, currentDebts) : { status: 'none' as const };
    const attachConfirmedIdentity = (contact: Debt) => {
      const newDeviceId = Boolean(phoneContactId && contact.phoneContactId !== phoneContactId &&
        !contact.phoneContactIds?.includes(phoneContactId));
      if ((!confirmedUid || contact.linkedUid === confirmedUid) && !newDeviceId) return;
      setData((prev: typeof data) => ({ ...prev, debts: prev.debts.map(debt => debt.id === contact.id
        ? { ...debt, linkedUid: confirmedUid || debt.linkedUid,
          phoneContactId: debt.phoneContactId || phoneContactId,
          phoneContactIds: newDeviceId ? [...new Set([...(debt.phoneContactIds ?? []), phoneContactId!])]
            : debt.phoneContactIds } : debt) }));
    };
    if (confirmedUid) {
      const matches = currentDebts.filter(debt => debt.linkedUid === confirmedUid);
      if (matches.length === 1) {
        if (stableMatch.status === 'matched' && stableMatch.contact.id !== matches[0].id) {
          throw new Error('Verified account and Android contact identity point to different contacts. Review duplicates first.');
        }
        attachConfirmedIdentity(matches[0]);
        return matches[0].id;
      }
      if (matches.length > 1) throw new Error('Several contacts share this verified account. Review duplicate contacts first.');
    }
    if (phoneContactId) {
      const match = stableMatch;
      if (match.status === 'matched') {
        if (confirmedUid && match.contact.linkedUid && match.contact.linkedUid !== confirmedUid) {
          throw new Error('This Android contact is already linked to a different verified account.');
        }
        attachConfirmedIdentity(match.contact);
        return match.contact.id;
      }
      if (match.status === 'ambiguous') throw new Error('This phone contact identity is linked to multiple records. Select the correct existing contact before importing again.');
      const binnedMatch = ((latestDataForBackupRef.current.bin || []) as BinItem[]).find(item =>
        item.itemType === 'debt' && item.payload?.debt?.phoneContactId === phoneContactId);
      if (binnedMatch) throw new Error('This contact is in the Recycle Bin. Restore the existing contact before importing it again.');
    }
    const debtId = `debt_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const trimmedPhone = contactData.phone?.trim() || '';
    const normalized10 = normalizeIndianMobile(trimmedPhone);
    const newDebt: Debt = {
      id: debtId,
      personName: contactData.personName.trim(),
      phone: normalized10 || undefined,
      email: contactData.email?.trim().toLowerCase() || undefined,
      linkedUid:
        contactData.linkedUid && contactData.linkedUid !== 'user_me'
          ? contactData.linkedUid.trim()
          : undefined,
      contactSource: contactData.contactSource || 'manual',
      phoneContactId: phoneContactId || undefined,
      type: 'lent',
      principalAmount: 0,
      currentBalance: 0,
      dueDate: contactData.dueDate || undefined,
      status: 'active',
      notes: contactData.notes?.trim() || undefined,
      createdAt: new Date().toISOString(),
    };

    setData((prev: any) => ({
      ...prev,
      debts: [newDebt, ...prev.debts],
    }));

    showToast(`Contact "${newDebt.personName}" added`, 'success');
    return debtId;
  };

  // Explicit user-approved local contact merge; source history and references move together.
  const mergeDuplicateDebtContacts = (params: {
    targetDebtId: string;
    sourceDebtIds: string[];
  }): boolean => {
    try {
      const current = latestDataForBackupRef.current;
      const protectedMemberIds = new Set<string>();
      for (const group of current.groups || []) for (const id of group.memberIds || []) protectedMemberIds.add(id);
      for (const expense of current.groupExpenses || []) {
        protectedMemberIds.add(expense.paidBy);
        for (const split of expense.splits || []) protectedMemberIds.add(split.memberId);
        for (const payer of expense.payers || []) protectedMemberIds.add(payer.memberId);
      }
      const result = mergeApprovedDebtContacts({
        debts: current.debts || [], transactions: current.transactions || [],
        targetDebtId: params.targetDebtId, sourceDebtIds: params.sourceDebtIds,
        protectedMemberIds: [...protectedMemberIds],
      });
      if (result.mergedCount === 0) return true;
      const next = { ...current, debts: result.debts, transactions: result.transactions };
      latestDataForBackupRef.current = next;
      storageWriter.scheduleSave(next);
      setData(next);
      if (params.sourceDebtIds.includes(selectedDebtId || '')) {
        setSelectedDebtId(params.targetDebtId);
      }
      showToast(`Merged ${result.mergedCount} duplicate contact ledger${result.mergedCount > 1 ? 's' : ''} cleanly`, 'success');
      return true;
    } catch (err: any) {
      showToast(err?.message || 'Unable to merge contacts', 'error');
      return false;
    }
  };

  // Record Debt Transaction (Screen 4: "Add record")
  // All debts to be recorded as a transfer from chosen account to dedicated Debt ledger account
  const recordDebtTransaction = (params: {
    debtId: string;
    type: 'paid' | 'received' | 'adjustment';
    amount: number;
    accountId?: string;
    date: string;
    time?: string;
    note?: string;
  }) => {
    const targetDebt = data.debts.find((d: Debt) => d.id === params.debtId);
    if (!targetDebt) return;

    let debtAccount = data.accounts.find(
      (a: Account) => a.isSystemDebtAccount || a.id === SYSTEM_DEBT_ACCOUNT_ID || a.type === 'debt'
    );
    let currentAccounts = [...data.accounts];
    if (!debtAccount) {
      debtAccount = DEFAULT_DEBT_ACCOUNT;
      currentAccounts.push(debtAccount);
    }

    const userAccount = params.accountId
      ? currentAccounts.find((a: Account) => a.id === params.accountId)
      : currentAccounts.find((a: Account) => !a.isArchived && !a.isSystemDebtAccount && a.type !== 'debt') || currentAccounts[0];

    const txId = `tx_debt_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const isPaid = params.type === 'paid';
    const isAdjustment = params.type === 'adjustment';

    let transferTx: Transaction;

    if (isAdjustment) {
      transferTx = {
        id: txId,
        date: params.date,
        amount: params.amount,
        type: 'income',
        fromAccountId: debtAccount.id,
        fromAccountName: debtAccount.name,
        note: params.note ? `Adjustment: ${params.note}` : `Debt Adjustment for ${targetDebt.personName}`,
        tags: ['Debt', 'Adjustment', targetDebt.personName],
        debtId: targetDebt.id,
        isBalanceAdjustment: true,
        createdAt: new Date().toISOString(),
      };
    } else {
      // Paid: user gave money to contact. Outflow from userAccount to debtAccount.
      // Received: user collected money from contact. Inflow from debtAccount to userAccount.
      const fromAcc = isPaid ? userAccount! : debtAccount;
      const toAcc = isPaid ? debtAccount : userAccount!;
      const directionTag = isPaid ? 'Paid' : 'Received';
      const defaultNote = isPaid
        ? `Paid to ${targetDebt.personName}`
        : `Received from ${targetDebt.personName}`;

      transferTx = {
        id: txId,
        date: params.date,
        amount: params.amount,
        type: 'transfer',
        fromAccountId: fromAcc.id,
        fromAccountName: fromAcc.name,
        toAccountId: toAcc.id,
        toAccountName: toAcc.name,
        note: params.note?.trim() || defaultNote,
        tags: ['Debt', directionTag, targetDebt.personName],
        debtId: targetDebt.id,
        createdAt: new Date().toISOString(),
      };
    }

    const nextTransactions = [transferTx, ...data.transactions];
    const nextAccounts = recalculateBalances(currentAccounts, nextTransactions);

    // Compute updated net balance for this debt
    const summary = getDebtContactSummary(targetDebt, nextTransactions);
    const updatedDebt: Debt = {
      ...targetDebt,
      currentBalance: Math.abs(summary.netBalance),
      type: summary.netBalance >= 0 ? 'lent' : 'borrowed',
      status: Math.abs(summary.netBalance) <= 0.001 ? 'settled' : 'active',
      principalAmount: Math.max(targetDebt.principalAmount, Math.abs(summary.netBalance)),
    };

    const nextDebts = data.debts.map((d: Debt) => (d.id === targetDebt.id ? updatedDebt : d));

    setData((prev: any) => ({
      ...prev,
      debts: nextDebts,
      transactions: nextTransactions,
      accounts: nextAccounts,
    }));

    showToast(`Record of ₹${params.amount} saved for ${targetDebt.personName}`, 'success');
  };

  // Delete a specific debt transaction record
  const deleteDebtRecord = (txId: string) => {
    const txToDelete = data.transactions.find((t: Transaction) => t.id === txId);
    if (!txToDelete) return;

    if (!txToDelete.debtId) return;
    const nextTransactions = data.transactions.filter((t: Transaction) => t.id !== txId);
    const blocked = getTransactionDeletionBlock(data, [txToDelete], nextTransactions);
    if (blocked) {
      showToast(blocked, 'error');
      return;
    }
    const nextAccounts = recalculateBalances(data.accounts, nextTransactions, data.holdings);

    const targetDebt = data.debts.find((d: Debt) => d.id === txToDelete.debtId);
    const nextDebts = targetDebt
      ? syncDebtsWithTransactions(data.debts, nextTransactions, data.transactions, new Set([targetDebt.id]))
      : data.debts;

    let nextBin = pruneExpiredBinItems(data.bin || []);
    const binItem: BinItem = {
      id: `bin_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      originalId: txId,
      itemType: 'debt_record',
      title: `Debt Record for ${targetDebt?.personName || 'Contact'}`,
      subtitle: `₹${txToDelete.amount.toLocaleString('en-IN')} • ${txToDelete.note || 'Debt payment/record'} • Date: ${txToDelete.date}`,
      amount: txToDelete.amount,
      deletedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
      payload: { transaction: txToDelete, debtId: txToDelete.debtId, debtRepaymentIds: getRemovedDebtRepaymentIds(data, [txToDelete]) },
      metadata: { debtPersonName: targetDebt?.personName, date: txToDelete.date, notes: txToDelete.note },
    };
    nextBin = [binItem, ...nextBin];

    setData((prev: any) => ({
      ...prev,
      debts: nextDebts,
      transactions: nextTransactions,
      accounts: nextAccounts,
      bin: nextBin,
    }));

    showToast('Debt record moved to Bin (recoverable for 30 days)', 'info');
  };

  const updateDebtTransaction = (txId: string, updates: IndividualDebtEdit, onReject?: (reason: string) => void): boolean => {
    if (!isStorageHydrated) {
      const reason = 'Wait for the personal ledger to finish loading.';
      if (onReject) onReject(reason);
      else showToast(reason, 'info');
      return false;
    }
    const run: { result?: IndividualDebtEditResult } = {};
    flushSync(() => setData((previous: typeof data) => {
      const outcome = applyIndividualDebtEdit(previous, txId, updates);
      run.result = outcome;
      return outcome.ok && outcome.changed ? { ...previous, ...outcome.ledger } : previous;
    }));
    // The existing personal writer persists the complete snapshot and retries an aborted write.
    const outcome = run.result;
    if (!outcome?.ok) {
      const reason = outcome?.ok === false ? outcome.reason : 'Could not update this debt entry.';
      if (onReject) onReject(reason);
      else showToast(reason, 'error');
      return false;
    }
    if (outcome.changed) showToast('Debt entry updated', 'success');
    return true;
  };

  const isGroupExpenseLinkedTransaction = useCallback(
    (tx: Transaction | null | undefined) =>
      isTransactionLinkedToGroupExpense(tx, data.groupExpenses || []),
    [data.groupExpenses]
  );

  const persistGroupPosting = async (
    groupId: string,
    head: SyncGroupExpenseParams['projection'],
    transform: (previous: any) => Record<string, unknown>,
  ): Promise<boolean> => {
    if (!isStorageHydrated || backupRestoreRunningRef.current) return false;
    const accountKey = getActiveGroupAccountKey();
    const eligible = (state: any) =>
      !tombstonedGroupIdsRef.current.has(`${accountKey}::${groupId}`) &&
      !hasScopedModeBTombstone(state.modeBRemovedGroupTombstones, groupId, accountKey) &&
      !hasScopedDeletedTombstone(state.deletedGroupTombstones, groupId, accountKey) &&
      (!head || (getCurrentUID() ?? 'user_me') === head.accountUid);

    // Commit against current React state so concurrent personal changes are included in the same snapshot.
    flushSync(() => setData((previous: any) => {
      if (!eligible(previous) || (head && previous.groupPostingHeads?.[head.key] === head.version)) return previous;
      return {
        ...previous,
        ...transform(previous),
        ...(head ? { groupPostingHeads: { ...previous.groupPostingHeads, [head.key]: head.version } } : {}),
      };
    }));
    const current = latestDataForBackupRef.current;
    if (!eligible(current) || (head && current.groupPostingHeads?.[head.key] !== head.version)) return false;
    if (scheduledPersonalStateRef.current !== current) {
      scheduledPersonalStateRef.current = current;
      storageWriter.scheduleSave(current);
    }
    // The head and its transactions are persisted together. Even an in-memory replay must verify the flush.
    if (!await storageWriter.flushDurable()) throw new Error('Group posting is waiting for local storage.');
    return true;
  };

  const syncGroupExpenseToPassbookAndDebts = (params: SyncGroupExpenseParams) =>
    persistGroupPosting(params.groupId, params.projection, previous => {
      const categoryName = (previous.categories as Category[] | undefined)?.find(category => category.id === params.categoryId)?.name;
      const synced = syncGroupExpenseToLedgerState({ ...params, categoryName: params.categoryName ?? categoryName }, {
        accounts: previous.accounts || [],
        transactions: previous.transactions || [],
        debts: previous.debts || [],
        groupExpenses: previous.groupExpenses || [],
        holdings: previous.holdings || [],
      });
      return {
        accounts: synced.nextAccounts,
        transactions: synced.nextTransactions,
        debts: synced.nextDebts,
        groupExpenses: synced.nextGroupExpenses,
      };
    });

  const syncGroupSettlementToPassbookAndDebts = async (params: GroupSettlementPosting, expectedAccountId?: string) => {
    const head = params.projection;
    const current = latestDataForBackupRef.current;
    const localLink = current.groupSettlementLinks?.[head.key] ??
      (head.previousKey ? current.groupSettlementLinks?.[head.previousKey] : undefined);
    const localAccount = localLink?.mode === 'account' ? localLink.accountId : params.verifiedPayment?.accountId;
    if (!head.inactive && localAccount && !(current.accounts as Account[]).some(account => account.id === localAccount) &&
        !(current.transactions as Transaction[]).some(tx => tx.isHistoricalGroupPayment &&
          tx.groupId === params.groupId && tx.groupSettlementId === params.settlementId)) return false;
    const reviewKey = JSON.stringify([head.key, head.version]);
    const durable = await persistGroupPosting(params.groupId, head, previous =>
      executeSerializedPassbookMutation(() => syncGroupSettlementToLedgerState(params, {
        accounts: previous.accounts || [], debts: previous.debts || [], transactions: previous.transactions || [],
        groupExpenses: previous.groupExpenses || [], holdings: previous.holdings || [],
        groupSettlementLinks: previous.groupSettlementLinks || {},
      }, review => pendingAdjustmentReviews.current.set(reviewKey, review))));
    if (durable && !head.inactive && (getCurrentUID() ?? 'user_me') === head.accountUid &&
        latestDataForBackupRef.current.groupPostingHeads?.[head.key] === head.version) {
      const review = pendingAdjustmentReviews.current.get(reviewKey);
      if (review) notifyAutoAdjustmentResult({ ...review, version: head.version });
    }
    pendingAdjustmentReviews.current.delete(reviewKey);
    if (!durable || !expectedAccountId) return durable;
    if (head.inactive) return false;
    const isPayer = params.fromMember.memberId === head.memberId;
    return (latestDataForBackupRef.current.transactions as Transaction[]).some(tx => {
      if (!tx.groupPostingKey || (tx.groupPostingKey !== head.key && tx.groupPostingKey !== head.previousKey)) return false;
      if (expectedAccountId === SYSTEM_DEBT_ACCOUNT_ID) {
        return tx.groupSettlementAdjustmentPaise !== undefined &&
          Math.abs(tx.groupSettlementAdjustmentPaise) === Math.round(params.amount * 100);
      }
      return tx.isHistoricalGroupPayment && tx.amount === params.amount &&
        (isPayer ? tx.fromAccountId : tx.toAccountId) === expectedAccountId;
    });
  };

  const attributeGroupSettlementToLocalAccount = (params: {
    settlement: GroupSettlementPosting;
    accountId: string;
    date?: string;
    note?: string;
    debtLedgerAdjustment?: { counterpartyMemberId: string; debtId: string; amountPaise?: number };
  }) => {
    setData((prev: any) => {
      const accountKey = getActiveGroupAccountKey();
      if (
        hasScopedModeBTombstone(prev.modeBRemovedGroupTombstones, params.settlement.groupId, accountKey) ||
        hasScopedDeletedTombstone(prev.deletedGroupTombstones, params.settlement.groupId, accountKey)
      ) {
        return prev;
      }
      const next = executeSerializedPassbookMutation(() => attributeGroupSettlementToLocalAccountInLedgerState(params, {
        accounts: prev.accounts || [],
        debts: prev.debts || [],
        transactions: prev.transactions || [],
        groupExpenses: prev.groupExpenses || [],
        holdings: prev.holdings || [],
        groupSettlementLinks: prev.groupSettlementLinks || {},
      }));
      return {
        ...prev,
        transactions: next.transactions,
        accounts: next.accounts,
        debts: next.debts,
        groupSettlementLinks: next.nextGroupSettlementLinks,
        groupPostingHeads: {
          ...prev.groupPostingHeads,
          [params.settlement.projection.key]: params.settlement.projection.version,
        },
      };
    });
  };

  const linkGroupSettlementToExistingTransaction = (params: {
    settlement: GroupSettlementPosting;
    transactionId: string;
  }) => {
    setData((prev: any) => {
      const accountKey = getActiveGroupAccountKey();
      if (
        hasScopedModeBTombstone(prev.modeBRemovedGroupTombstones, params.settlement.groupId, accountKey) ||
        hasScopedDeletedTombstone(prev.deletedGroupTombstones, params.settlement.groupId, accountKey)
      ) {
        return prev;
      }
      const next = linkGroupSettlementToExistingTransactionInLedgerState(params, {
        accounts: prev.accounts || [],
        debts: prev.debts || [],
        transactions: prev.transactions || [],
        groupExpenses: prev.groupExpenses || [],
        holdings: prev.holdings || [],
        groupSettlementLinks: prev.groupSettlementLinks || {},
      });
      return {
        ...prev,
        transactions: next.transactions,
        accounts: next.accounts,
        debts: next.debts,
        groupSettlementLinks: next.nextGroupSettlementLinks,
        groupPostingHeads: {
          ...prev.groupPostingHeads,
          [params.settlement.projection.key]: params.settlement.projection.version,
        },
      };
    });
  };

  const unlinkGroupSettlementFromTransaction = (params: {
    postingKey: string;
    settlementId: string;
  }) => {
    setData((prev: any) => {
      const next = unlinkGroupSettlementFromLedgerState(params, {
        accounts: prev.accounts || [],
        debts: prev.debts || [],
        transactions: prev.transactions || [],
        groupExpenses: prev.groupExpenses || [],
        holdings: prev.holdings || [],
        groupSettlementLinks: prev.groupSettlementLinks || {},
      });
      return {
        ...prev,
        transactions: next.transactions,
        accounts: next.accounts,
        debts: next.debts,
        groupSettlementLinks: next.nextGroupSettlementLinks,
      };
    });
  };

  const deleteGroupExpense = (id: string, options?: { silentToast?: boolean }) => {
    let deletedTitle: string | undefined;

    setData((prev: any) => {
      const removed = removeGroupExpenseFromLedgerState(id, {
        accounts: prev.accounts || [],
        transactions: prev.transactions || [],
        debts: prev.debts || [],
        groupExpenses: prev.groupExpenses || [],
        holdings: prev.holdings || [],
      });

      if (!removed.targetExpense && removed.linkedTransactions.length === 0) {
        return prev;
      }

      deletedTitle = removed.targetExpense?.title;

      let nextBin = pruneExpiredBinItems(prev.bin || []);
      if (removed.targetExpense) {
        const binItem: BinItem = {
          id: `bin_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          originalId: id,
          itemType: 'group_expense',
          title: `Group Expense: ${removed.targetExpense.title}`,
          subtitle: `Total: ₹${removed.targetExpense.totalAmount.toLocaleString('en-IN')} • Date: ${removed.targetExpense.date}`,
          amount: removed.targetExpense.totalAmount,
          deletedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
          payload: {
            groupExpense: removed.targetExpense,
            linkedTransactions: removed.linkedTransactions,
          },
          metadata: { notes: removed.targetExpense.note, date: removed.targetExpense.date },
        };
        nextBin = [binItem, ...nextBin];
      }

      return {
        ...prev,
        groupExpenses: removed.nextGroupExpenses,
        transactions: removed.nextTransactions,
        accounts: removed.nextAccounts,
        debts: removed.nextDebts,
        bin: nextBin,
      };
    });

    if (!options?.silentToast && deletedTitle) {
      showToast(`Group expense "${deletedTitle}" moved to Bin (recoverable for 30 days)`, 'info');
    }
  };

  const deleteGroupSettlement = (
    settlementId: string,
    options?: { silentToast?: boolean; fallback?: { groupId?: string; amount?: number; date?: string } }
  ) => {
    let removedCount = 0;
    setData((prev: any) => {
      const removed = removeGroupSettlementFromLedgerState(
        settlementId,
        {
          accounts: prev.accounts || [],
          transactions: prev.transactions || [],
          debts: prev.debts || [],
          groupExpenses: prev.groupExpenses || [],
          holdings: prev.holdings || [],
        },
        options?.fallback
      );
      if (removed.removedTransactions.length === 0) return prev;
      removedCount = removed.removedTransactions.length;
      return {
        ...prev,
        transactions: removed.nextTransactions,
        accounts: removed.nextAccounts,
        debts: removed.nextDebts,
      };
    });
    if (!options?.silentToast && removedCount > 0) {
      showToast('Group settlement removed from Passbook and Debts', 'info');
    }
  };

  const hardDeleteGroupFromLedger = (groupId: string) => {
    const accountKey = getActiveGroupAccountKey();
    tombstonedGroupIdsRef.current.add(`${accountKey}::${groupId}`);
    // Mode A (Keep Ledger Entries): removing a group removes only the group entry, retaining personal accounting history.
    setData((prev: any) => ({
      ...prev,
      groups: (prev.groups || []).filter((group: ExpenseGroup) => group.id !== groupId),
      deletedGroupTombstones: {
        ...(prev.deletedGroupTombstones || {}),
        [`${accountKey}::${groupId}`]: {
          groupId,
          deletedAt: Date.now(),
          deletionMode: 'keep_ledger',
          accountKey,
        },
      },
    }));
  };

  const previewGroupLedgerRemoval = (
    groupId: string,
    knownIds?: { knownExpenseIds?: string[]; knownSettlementIds?: string[]; groupName?: string }
  ): ModeBDeletionImpactPreview => {
    const current = latestDataForBackupRef.current;
    const legacyGroupName = (current.groups || []).find((g: ExpenseGroup) => g.id === groupId)?.name;
    return computeModeBDeletionImpactPreview(
      groupId,
      {
        accounts: current.accounts || [],
        transactions: current.transactions || [],
        debts: current.debts || [],
        groupExpenses: current.groupExpenses || [],
        holdings: current.holdings || [],
      },
      {
        knownExpenseIds: knownIds?.knownExpenseIds,
        knownSettlementIds: knownIds?.knownSettlementIds,
        groupPostingHeads: current.groupPostingHeads,
        groupName: knownIds?.groupName ?? legacyGroupName,
      }
    );
  };

  const applyGroupDeletionToPersonalLedger = async (params: {
    groupId: string;
    mode: GroupDeletionMode;
    knownExpenseIds?: string[];
    knownSettlementIds?: string[];
    groupName?: string;
    closedGroupHistory?: import('../types').ClosedGroupHistoryEntry[];
  }): Promise<void> => {
    const { groupId, mode, knownExpenseIds, knownSettlementIds, groupName } = params;
    const accountKey = getActiveGroupAccountKey();
    const scopedKey = `${accountKey}::${groupId}`;
    tombstonedGroupIdsRef.current.add(scopedKey);
    const now = Date.now();

    const applyTransform = (prev: any) => {
      const deletedRecord: DeletedGroupTombstoneRecord = {
        groupId,
        deletedAt: now,
        deletionMode: mode,
        accountKey,
      };
      const legacyGroupName = (prev.groups || []).find((group: ExpenseGroup) => group.id === groupId)?.name;
      if (mode === 'keep_ledger') {
        const detached = detachGroupFromLedgerState(
          groupId,
          {
            accounts: prev.accounts || [],
            transactions: prev.transactions || [],
            debts: archiveClosedGroupHistory(prev.debts || [], params.closedGroupHistory || []),
            groupExpenses: prev.groupExpenses || [],
          },
          {
            knownExpenseIds,
            knownSettlementIds,
            groupPostingHeads: prev.groupPostingHeads,
            groupSettlementLinks: prev.groupSettlementLinks,
            nowIso: new Date(now).toISOString(),
          }
        );
        return {
          ...prev,
          groups: (prev.groups || []).filter((group: ExpenseGroup) => group.id !== groupId),
          transactions: detached.nextTransactions,
          groupExpenses: detached.nextGroupExpenses,
          groupPostingHeads: detached.nextGroupPostingHeads,
          groupSettlementLinks: detached.nextGroupSettlementLinks,
          deletedGroupTombstones: {
            ...(prev.deletedGroupTombstones || {}),
            [scopedKey]: deletedRecord,
          },
        };
      }

      const removed = removeGroupFromLedgerState(
        groupId,
        {
          accounts: prev.accounts || [],
          transactions: prev.transactions || [],
          debts: prev.debts || [],
          groupExpenses: prev.groupExpenses || [],
          holdings: prev.holdings || [],
          groupSettlementLinks: prev.groupSettlementLinks,
        },
        {
          knownExpenseIds,
          knownSettlementIds,
          groupPostingHeads: prev.groupPostingHeads,
          groupSettlementLinks: prev.groupSettlementLinks,
          groupName: groupName ?? legacyGroupName,
        }
      );

      const tombstone: ModeBRemovedGroupTombstone = {
        groupId,
        removedAt: now,
        accountKey,
      };

      return {
        ...prev,
        groups: (prev.groups || []).filter((group: ExpenseGroup) => group.id !== groupId),
        groupExpenses: removed.nextGroupExpenses,
        transactions: removed.nextTransactions,
        accounts: removed.nextAccounts,
        debts: removed.nextDebts,
        groupPostingHeads: removed.nextGroupPostingHeads,
        groupSettlementLinks: removed.nextGroupSettlementLinks,
        modeBRemovedGroupTombstones: {
          ...(prev.modeBRemovedGroupTombstones || {}),
          [scopedKey]: tombstone,
        },
        deletedGroupTombstones: {
          ...(prev.deletedGroupTombstones || {}),
          [scopedKey]: deletedRecord,
        },
      };
    };

    const nextStateSnapshot = applyTransform(latestDataForBackupRef.current);
    storageWriter.scheduleSave(nextStateSnapshot);
    const persisted = await storageWriter.flushDurable();
    if (!persisted) {
      throw new Error('Failed to durably persist personal ledger deletion to IndexedDB.');
    }
    latestDataForBackupRef.current = nextStateSnapshot;
    setData((prev: any) => {
      const next = applyTransform(prev);
      latestDataForBackupRef.current = next;
      return next;
    });
  };

  const verifyGroupDeletionLedgerState = async (params: {
    groupId: string;
    mode?: GroupDeletionMode;
    knownExpenseIds?: string[];
    knownSettlementIds?: string[];
  }): Promise<{ ok: boolean; reason?: string }> => {
    const accountKey = getActiveGroupAccountKey();
    const current = latestDataForBackupRef.current;
    const scopedKey = `${accountKey}::${params.groupId}`;
    const effectiveMode: GroupDeletionMode =
      params.mode ??
      (hasScopedModeBTombstone(current.modeBRemovedGroupTombstones, params.groupId, accountKey)
        ? 'remove_ledger'
        : current.deletedGroupTombstones?.[scopedKey]?.deletionMode ?? 'remove_ledger');

    if (effectiveMode === 'keep_ledger') {
      if ((current.groups || []).some((g: ExpenseGroup) => g.id === params.groupId)) {
        return { ok: false, reason: `Group ${params.groupId} still exists in personal legacy groups list.` };
      }
      if (!hasScopedDeletedTombstone(current.deletedGroupTombstones, params.groupId, accountKey)) {
        return { ok: false, reason: `Mode A deletion tombstone is missing for ${params.groupId}.` };
      }
      const modeACheck = verifyModeAGroupDeletionLedgerState(
        params.groupId,
        {
          accounts: current.accounts || [],
          transactions: current.transactions || [],
          debts: current.debts || [],
          groupExpenses: current.groupExpenses || [],
          groupPostingHeads: current.groupPostingHeads,
          deletedGroupTombstones: current.deletedGroupTombstones,
        },
        {
          accountKey,
          knownExpenseIds: params.knownExpenseIds,
          knownSettlementIds: params.knownSettlementIds,
        }
      );
      if (!modeACheck.ok) {
        return modeACheck;
      }
      const expectedAccounts = recalculateBalances(
        current.accounts || [],
        current.transactions || [],
        current.holdings || []
      );
      const expectedMap = new Map(expectedAccounts.map((a) => [a.id, a.balance]));
      for (const acc of (current.accounts || []) as Account[]) {
        const expected = expectedMap.get(acc.id);
        if (expected === undefined || Math.abs(acc.balance - expected) > 0.01) {
          return { ok: false, reason: `Account balance mismatch for ${acc.name} after Mode A deletion.` };
        }
      }
      for (const debt of (current.debts || []) as Debt[]) {
        const summary = getDebtContactSummary(debt, current.transactions || []);
        if (Math.abs((debt.currentBalance ?? 0) - Math.abs(summary.netBalance)) > 0.01) {
          return { ok: false, reason: `Debt balance mismatch for ${debt.personName} after Mode A deletion.` };
        }
      }
      return { ok: true };
    }

    return verifyModeBGroupDeletionLedgerState(
      params.groupId,
      {
        accounts: current.accounts || [],
        transactions: current.transactions || [],
        debts: current.debts || [],
        groupExpenses: current.groupExpenses || [],
        holdings: current.holdings || [],
        groupPostingHeads: current.groupPostingHeads,
        modeBRemovedGroupTombstones: current.modeBRemovedGroupTombstones,
      },
      {
        accountKey,
        knownExpenseIds: params.knownExpenseIds,
        knownSettlementIds: params.knownSettlementIds,
      }
    );
  };

  const clearModeBGroupTombstone = (groupId: string) => {
    const accountKey = getActiveGroupAccountKey();
    const scopedKey = `${accountKey}::${groupId}`;
    tombstonedGroupIdsRef.current.delete(scopedKey);
    setData((prev: any) => {
      const nextModeB = { ...(prev.modeBRemovedGroupTombstones || {}) };
      const nextDeleted = { ...(prev.deletedGroupTombstones || {}) };
      let changed = false;
      if (scopedKey in nextModeB) { delete nextModeB[scopedKey]; changed = true; }
      if (nextModeB[groupId] && (!nextModeB[groupId].accountKey || nextModeB[groupId].accountKey === accountKey)) {
        delete nextModeB[groupId];
        changed = true;
      }
      if (scopedKey in nextDeleted) { delete nextDeleted[scopedKey]; changed = true; }
      if (!changed) return prev;
      return { ...prev, modeBRemovedGroupTombstones: nextModeB, deletedGroupTombstones: nextDeleted };
    });
  };

  const clearModeAGroupTombstone = (groupId: string) => {
    const accountKey = getActiveGroupAccountKey();
    const scopedKey = `${accountKey}::${groupId}`;
    tombstonedGroupIdsRef.current.delete(scopedKey);
    setData((prev: any) => {
      const prevDeleted = prev.deletedGroupTombstones || {};
      const entry = prevDeleted[scopedKey];
      if (!entry || entry.deletionMode !== 'keep_ledger') return prev;
      const nextDeleted = { ...prevDeleted };
      delete nextDeleted[scopedKey];
      return { ...prev, deletedGroupTombstones: nextDeleted };
    });
  };

  const markGroupTombstonedLocally = (groupId: string, tombstoned: boolean) => {
    const accountKey = getActiveGroupAccountKey();
    const scopedKey = `${accountKey}::${groupId}`;
    if (tombstoned) tombstonedGroupIdsRef.current.add(scopedKey);
    else tombstonedGroupIdsRef.current.delete(scopedKey);
  };

  const isLinkedGroupDeletedLocally = async (tx: Transaction | null | undefined): Promise<boolean> => {
    if (!tx) return false;
    const current = latestDataForBackupRef.current;
    if (!isTransactionLinkedToGroupExpense(tx, current.groupExpenses || [])) return false;
    const groupId = extractTransactionGroupId(tx, current.groupExpenses || []);
    if (!groupId) return false;
    const accountKey = getActiveGroupAccountKey();
    if (
      hasScopedModeBTombstone(current.modeBRemovedGroupTombstones, groupId, accountKey) ||
      hasScopedDeletedTombstone(current.deletedGroupTombstones, groupId, accountKey)
    ) {
      return true;
    }
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      if (await repo.isGroupTombstoned(groupId, accountKey)) return true;
      const idbGroup = await repo.getGroup(groupId);
      if (idbGroup) return Boolean(idbGroup.deletedAt);
    } catch {
      // Fallback to positive deleted flag in legacy groups array below
    }
    const legacyGroup = (current.groups || []).find((g: ExpenseGroup) => g.id === groupId);
    return Boolean((legacyGroup as (ExpenseGroup & { isDeleted?: boolean }) | undefined)?.isDeleted);
  };

  const unlinkTransactionFromDeletedGroup = async (txId: string): Promise<boolean> => {
    const current = latestDataForBackupRef.current;
    const targetTx = (current.transactions as Transaction[]).find((t) => t.id === txId);
    if (!targetTx) {
      showToast('Transaction not found.', 'error');
      return false;
    }
    const isDeletedLocally = await isLinkedGroupDeletedLocally(targetTx);
    const result = unlinkTransactionFromGroupState(
      txId,
      { transactions: current.transactions || [], groupExpenses: current.groupExpenses || [] },
      { isGroupDeletedLocally: isDeletedLocally }
    );
    if (result.ok === false) {
      showToast(result.error, 'error');
      return false;
    }
    const nextSnapshot = {
      ...current,
      transactions: result.nextTransactions,
    };
    storageWriter.scheduleSave(nextSnapshot);
    const persisted = await storageWriter.flushDurable();
    if (!persisted) {
      showToast('Could not persist unlinked transaction to storage.', 'error');
      return false;
    }
    latestDataForBackupRef.current = nextSnapshot;
    setData(nextSnapshot);
    showToast('Transaction unlinked from deleted group. You can now edit or delete it independently.', 'success');
    return true;
  };

  // Recurring Transactions Mutations
  const addRecurring = (recData: Omit<RecurringTransaction, 'id'>) => {
    const newRec: RecurringTransaction = {
      ...recData,
      id: `rec_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    };
    setData((prev: any) => ({ ...prev, recurring: [...prev.recurring, newRec] }));
    showToast(`Recurring schedule "${newRec.name}" created`, 'success');
  };

  const updateRecurring = (id: string, updates: Partial<RecurringTransaction>) => {
    setData((prev: any) => ({
      ...prev,
      recurring: prev.recurring.map((r: RecurringTransaction) =>
        r.id === id ? { ...r, ...updates } : r
      ),
    }));
    showToast('Recurring schedule updated', 'info');
  };

  const deleteRecurring = (id: string) => {
    const targetRec = data.recurring.find((r: RecurringTransaction) => r.id === id);
    let nextBin = pruneExpiredBinItems(data.bin || []);
    if (targetRec) {
      const binItem: BinItem = {
        id: `bin_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        originalId: id,
        itemType: 'recurring',
        title: `Scheduled: ${targetRec.name}`,
        subtitle: `${targetRec.frequency.toUpperCase()} • ₹${targetRec.amount.toLocaleString('en-IN')} • Next: ${targetRec.nextExecutionDate}`,
        amount: targetRec.amount,
        deletedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
        payload: { recurring: targetRec },
        metadata: { notes: targetRec.note, frequency: targetRec.frequency },
      };
      nextBin = [binItem, ...nextBin];
    }
    setData((prev: any) => ({
      ...prev,
      recurring: prev.recurring.filter((r: RecurringTransaction) => r.id !== id),
      bin: nextBin,
    }));
    showToast(`Recurring schedule "${targetRec?.name || ''}" moved to Bin (recoverable for 30 days)`, 'info');
  };

  const upcoming24hRecurring = useMemo(() => {
    return getUpcomingRecurring24h(data.recurring || []);
  }, [data.recurring]);

  const checkIsRecurringExecuted = (rec: RecurringTransaction, targetDate?: string): boolean => {
    return isRecurringAlreadyExecuted(rec, targetDate || rec.nextExecutionDate, data.transactions || []);
  };

  const executeRecurringNow = (id: string) => {
    const recSnapshot = data.recurring.find((r: RecurringTransaction) => r.id === id);
    if (!recSnapshot) return;

    const todayStr = toInputDate(new Date());

    // STRICT DUPLICATE CHECK: Prevent manual duplicate executions for the same period
    const alreadyDone =
      isRecurringAlreadyExecuted(recSnapshot, recSnapshot.nextExecutionDate, data.transactions) ||
      isRecurringAlreadyExecuted(recSnapshot, todayStr, data.transactions);

    if (alreadyDone) {
      showToast(
        `"${recSnapshot.name}" has already been recorded for this cycle on ${formatDate(recSnapshot.lastExecutedDate || todayStr)}. Duplicate entry prevented.`,
        'info'
      );
      return;
    }

    setData((prev: any) => {
      const rec = (prev.recurring || []).find((r: RecurringTransaction) => r.id === id);
      if (!rec) return prev;
      const prevAlreadyDone =
        isRecurringAlreadyExecuted(rec, rec.nextExecutionDate, prev.transactions) ||
        isRecurringAlreadyExecuted(rec, todayStr, prev.transactions);
      if (prevAlreadyDone) return prev;

      const newTx: Transaction = {
        id: `tx_rec_manual_${Date.now()}`,
        date: todayStr,
        amount: rec.amount,
        type: rec.type,
        categoryId: rec.categoryId || 'cat_misc',
        categoryName: rec.categoryName || 'Recurring',
        fromAccountId: rec.fromAccountId,
        fromAccountName: rec.fromAccountName,
        toAccountId: rec.toAccountId,
        toAccountName: rec.toAccountName,
        note: `[Manual Execution] ${rec.name}${rec.note ? ' - ' + rec.note : ''}`,
        tags: [...(rec.tags || []), 'Scheduled', 'ManualRun'],
        recurringId: rec.id,
        recurringExecutionDate: rec.nextExecutionDate,
        createdAt: new Date().toISOString(),
      };

      const nextTransactions = [newTx, ...prev.transactions];
      const nextAccounts = recalculateBalances(prev.accounts, nextTransactions, prev.holdings);
      const nextExecutionDate = advanceRecurringDate(
        rec.nextExecutionDate || todayStr,
        rec.frequency,
        rec.startDate
      );

      const nextRecurring = prev.recurring.map((r: RecurringTransaction) =>
        r.id === id
          ? {
              ...r,
              lastExecutedDate: todayStr,
              nextExecutionDate,
            }
          : r
      );

      return {
        ...prev,
        transactions: nextTransactions,
        accounts: nextAccounts,
        recurring: nextRecurring,
      };
    });

    showToast(`Executed "${recSnapshot.name}" for ₹${recSnapshot.amount} (1x entry logged)`, 'success');
  };

  // Mutual Fund Systematic Investment Plan (SIP) Tracker Mutations
  const sipSchedules: SipSchedule[] = data.sips || [];
  const sipExecutions: SipExecutionRecord[] = data.sipExecutions || [];

  const addSipSchedule = (sip: Omit<SipSchedule, 'id' | 'createdAt'>) => {
    const newSip: SipSchedule = {
      ...sip,
      id: `sip-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      createdAt: new Date().toISOString(),
    };
    setData((prev: any) => ({
      ...prev,
      sips: [...(prev.sips || []), newSip],
    }));
    showToast(`SIP for "${sip.schemeName}" scheduled on ${formatDayOrdinal(sip.sipDate)}`, 'success');
  };

  const updateSipSchedule = (id: string, updates: Partial<SipSchedule>) => {
    setData((prev: any) => ({
      ...prev,
      sips: (prev.sips || []).map((s: SipSchedule) => (s.id === id ? { ...s, ...updates } : s)),
    }));
    showToast('SIP schedule updated', 'info');
  };

  const deleteSipSchedule = (id: string) => {
    const targetSnapshot = (data.sips || []).find((s: SipSchedule) => s.id === id);
    setData((prev: any) => {
      const targetSip = (prev.sips || []).find((s: SipSchedule) => s.id === id);
      let nextBin = pruneExpiredBinItems(prev.bin || []);
      if (targetSip) {
        const binItem: BinItem = {
          id: `bin_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          originalId: id,
          itemType: 'sip',
          title: `SIP: ${targetSip.schemeName}`,
          subtitle: `Monthly ₹${targetSip.installmentAmount.toLocaleString('en-IN')} on ${formatDayOrdinal(targetSip.sipDate)} • ${targetSip.status}`,
          amount: targetSip.installmentAmount,
          deletedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
          payload: { sip: targetSip },
          metadata: { schemeName: targetSip.schemeName, schemeCode: targetSip.schemeCode },
        };
        nextBin = [binItem, ...nextBin];
      }
      return {
        ...prev,
        sips: (prev.sips || []).filter((s: SipSchedule) => s.id !== id),
        bin: nextBin,
      };
    });
    showToast(`SIP schedule "${targetSnapshot?.schemeName || ''}" moved to Bin (recoverable for 30 days)`, 'info');
  };

  const deleteSipExecution = (logId: string) => {
    const targetLogSnapshot = (data.sipExecutions || []).find((l: SipExecutionRecord) => l.id === logId);
    if (!targetLogSnapshot) return;
    const txRemovedSnapshot = (data.holdings || []).some((h: InvestmentHolding) =>
      (h.transactions || []).some((t: InvestmentTransaction) => isSipExecutionMatchingTx(targetLogSnapshot, t, undefined, h))
    );

    setData((prev: any) => {
      const targetLog = (prev.sipExecutions || []).find((l: SipExecutionRecord) => l.id === logId);
      if (!targetLog) return prev;

      const nextExecutions = (prev.sipExecutions || []).filter((l: SipExecutionRecord) => l.id !== logId);
      let nextTransactions = prev.transactions;
      let nextAccounts = prev.accounts;

      const nextHoldings = (prev.holdings || []).map((h: InvestmentHolding) => {
        const hasMatch = (h.transactions || []).some((t: InvestmentTransaction) =>
          isSipExecutionMatchingTx(targetLog, t, undefined, h)
        );
        if (!hasMatch) return h;

        const remaining = (h.transactions || []).filter(
          (t: InvestmentTransaction) => !isSipExecutionMatchingTx(targetLog, t, undefined, h)
        );
        return recomputeHoldingFromLedger(h, remaining);
      });

      const matchingPassbookTxs = (prev.transactions || []).filter((t: Transaction) =>
        isSipExecutionMatchingTx(targetLog, undefined, t, undefined)
      );
      if (matchingPassbookTxs.length > 0) {
        const idsToDelete = new Set(matchingPassbookTxs.map((t: Transaction) => t.id));
        nextTransactions = prev.transactions.filter((t: Transaction) => !idsToDelete.has(t.id));
      }
      nextAccounts = recalculateBalances(prev.accounts, nextTransactions, nextHoldings);

      const nextSips = reconcileSipSchedules(prev.sips || [], nextHoldings);

      return {
        ...prev,
        sipExecutions: nextExecutions,
        holdings: nextHoldings,
        transactions: nextTransactions,
        accounts: nextAccounts,
        sips: nextSips,
      };
    });

    showToast(
      txRemovedSnapshot
        ? `Execution log and portfolio allotment entry for "${targetLogSnapshot.schemeName}" removed`
        : `Execution log for "${targetLogSnapshot.schemeName}" removed`,
      'info'
    );
  };

  const clearSipExecutions = () => {
    setData((prev: any) => ({
      ...prev,
      sipExecutions: [],
    }));
    showToast('SIP execution logs cleared', 'info');
  };

  // =========================================================================
  // 30-DAY RECYCLE BIN RESTORATION & PURGE ENGINE
  // =========================================================================

  const restoreFromBin = (binItemId: string) => {
    const item = (data.bin || []).find((b: BinItem) => b.id === binItemId);
    if (!item) {
      showToast('Item not found in Bin', 'error');
      return false;
    }

    const nextBin = (data.bin || []).filter((b: BinItem) => b.id !== binItemId);
    const preparePersonalRestore = (rows: Transaction[], debts: Debt[] = data.debts, accounts: Account[] = data.accounts) => {
      const repaymentIds: string[] = Array.isArray(item.payload.debtRepaymentIds) ? item.payload.debtRepaymentIds : [];
      const result = preparePersonalTransactionRestore(data, rows, debts, accounts, repaymentIds);
      if (!result.ok) showToast(result.reason, 'error');
      return result.ok ? result.ledger : undefined;
    };

    switch (item.itemType) {
      case 'transaction': {
        const tx: Transaction = item.payload.transaction;
        const companions: Transaction[] = item.payload.companionTransactions || [];
        const restoredTxs = [tx, ...companions];
        if (restoredTxs.some(row => !data.transactions.some((active: Transaction) => active.id === row.id) &&
            isInvestmentPosting(row, [...restoredTxs, ...data.transactions], data.holdings))) {
          showToast('This old Bin entry contains investment postings. Review the original trade or holding in Investments.', 'error');
          return false;
        }

        // Ensure fromAccount exists in accounts, fallback to first active if deleted
        const fallbackAccId = data.accounts[0]?.id || '';
        const fallbackAccName = data.accounts[0]?.name || 'Primary Account';
        const sanitizedTxs = restoredTxs.map((t) => {
          if (t.debtId || data.debts.some((debt: Debt) => debt.initialTransactionId === t.id)) return t;
          let fromId = t.fromAccountId;
          let fromName = t.fromAccountName;
          if (!data.accounts.some((a: Account) => a.id === fromId)) {
            fromId = fallbackAccId;
            fromName = fallbackAccName;
          }
          return { ...t, fromAccountId: fromId, fromAccountName: fromName };
        });

        const next = preparePersonalRestore(sanitizedTxs);
        if (!next) return false;

        const restoredSipExecs: SipExecutionRecord[] = item.payload.linkedSipExecutions || [];
        const existingExecIds = new Set((data.sipExecutions || []).map((e: SipExecutionRecord) => e.id));
        const newExecsToAdd = restoredSipExecs.filter((e) => !existingExecIds.has(e.id));
        const nextSipExecutions = [...newExecsToAdd, ...(data.sipExecutions || [])];
        const nextSips = reconcileSipSchedules(data.sips || [], data.holdings || []);

        setData((prev: any) => ({
          ...prev,
          ...next,
          sips: nextSips,
          sipExecutions: nextSipExecutions,
          bin: nextBin,
        }));
        showToast(`Transaction "${item.title}" restored successfully`, 'success');
        break;
      }

      case 'trade_action': {
        const { holdingId, tradeTransaction, linkedPassbookTransactions, linkedSipExecutions } = item.payload;
        const targetHolding = data.holdings.find(
          (h: InvestmentHolding) => h.id === holdingId || h.symbol === item.metadata?.holdingSymbol
        );

        let nextHoldings = data.holdings;
        if (targetHolding) {
          const nextLedger = [...(targetHolding.transactions || []), tradeTransaction];
          const updatedHolding = recomputeHoldingFromLedger(targetHolding, nextLedger);
          nextHoldings = data.holdings.map((h: InvestmentHolding) =>
            h.id === targetHolding.id ? updatedHolding : h
          );
        } else {
          // Re-create holding if it was deleted
          const restoredHolding: InvestmentHolding = {
            id: holdingId || `inv_${Date.now()}`,
            symbol: item.metadata?.holdingSymbol || 'RESTORED',
            name: item.metadata?.holdingName || item.metadata?.holdingSymbol || 'Restored Asset',
            assetType: 'stock',
            dematAccountId: data.accounts.find((a: Account) => a.type === 'demat')?.id || data.accounts[0]?.id || '',
            quantity: tradeTransaction.quantity || 0,
            averageBuyPrice: tradeTransaction.price || 0,
            currentPrice: tradeTransaction.price || 0,
            lastPriceUpdate: tradeTransaction.date || toInputDate(new Date()),
            transactions: [tradeTransaction],
          };
          nextHoldings = [...data.holdings, recomputeHoldingFromLedger(restoredHolding, [tradeTransaction])];
        }

        const existingTxIds = new Set(data.transactions.map((t: Transaction) => t.id));
        const passbookTxsToAdd = (linkedPassbookTransactions || []).filter(
          (t: Transaction) => !existingTxIds.has(t.id)
        );
        const nextTransactions = [...passbookTxsToAdd, ...data.transactions];
        const nextAccounts = recalculateBalances(data.accounts, nextTransactions);

        const restoredTradeSipExecs: SipExecutionRecord[] = linkedSipExecutions || [];
        const existingTradeExecIds = new Set((data.sipExecutions || []).map((e: SipExecutionRecord) => e.id));
        const newTradeExecsToAdd = restoredTradeSipExecs.filter((e) => !existingTradeExecIds.has(e.id));
        const nextSipExecutions = [...newTradeExecsToAdd, ...(data.sipExecutions || [])];
        const nextSips = reconcileSipSchedules(data.sips || [], nextHoldings);

        setData((prev: any) => ({
          ...prev,
          holdings: nextHoldings,
          transactions: nextTransactions,
          accounts: nextAccounts,
          sips: nextSips,
          sipExecutions: nextSipExecutions,
          bin: nextBin,
        }));
        showToast(`Trade action "${item.title}" restored to portfolio`, 'success');
        break;
      }

      case 'account': {
        const { account, linkedTransactions } = item.payload;
        // Avoid duplicate ID
        const filteredAccounts = data.accounts.filter((a: Account) => a.id !== account.id);
        const nextAccountsList = [...filteredAccounts, account];

        const next = preparePersonalRestore(linkedTransactions || [], data.debts, nextAccountsList);
        if (!next) return false;

        setData((prev: any) => ({
          ...prev,
          ...next,
          bin: nextBin,
        }));
        showToast(`Bank account "${item.title}" restored successfully`, 'success');
        break;
      }

      case 'holding': {
        const { holding, linkedTransactions } = item.payload;
        const filteredHoldings = data.holdings.filter((h: InvestmentHolding) => h.id !== holding.id);
        const nextHoldings = [...filteredHoldings, holding];

        const existingTxIds = new Set(data.transactions.map((t: Transaction) => t.id));
        const restoredTxs = (linkedTransactions || []).filter((t: Transaction) => !existingTxIds.has(t.id));
        const nextTransactions = [...restoredTxs, ...data.transactions];
        const nextAccounts = recalculateBalances(data.accounts, nextTransactions);

        setData((prev: any) => ({
          ...prev,
          holdings: nextHoldings,
          transactions: nextTransactions,
          accounts: nextAccounts,
          bin: nextBin,
        }));
        showToast(`Investment holding "${item.title}" restored`, 'success');
        break;
      }

      case 'category': {
        const { category } = item.payload;
        const filteredCategories = data.categories.filter((c: Category) => c.id !== category.id);
        setData((prev: any) => ({
          ...prev,
          categories: [...filteredCategories, category],
          bin: nextBin,
        }));
        showToast(`Category "${category.name}" restored`, 'success');
        break;
      }

      case 'debt': {
        const { debt, linkedTransactions } = item.payload;
        const debtBin = nextBin.filter((row: BinItem) => !(row.itemType === 'debt' && row.originalId === debt.id));
        if (data.debts.some((row: Debt) => row.id === debt.id)) {
          setData((prev: any) => ({ ...prev, bin: debtBin }));
          showToast(`Contact "${debt.personName}" is already restored`, 'info');
          break;
        }
        const next = preparePersonalRestore(linkedTransactions || [], [...data.debts, debt]);
        if (!next) return false;

        setData((prev: any) => ({
          ...prev,
          ...next,
          bin: debtBin,
        }));
        showToast(`Debt ledger for "${debt.personName}" restored`, 'success');
        break;
      }

      case 'debt_record': {
        const { transaction } = item.payload;
        const next = preparePersonalRestore([transaction]);
        if (!next) return false;

        setData((prev: any) => ({
          ...prev,
          ...next,
          bin: nextBin,
        }));
        showToast('Debt record restored', 'success');
        break;
      }

      case 'recurring': {
        const { recurring } = item.payload;
        const filteredRecurring = data.recurring.filter((r: RecurringTransaction) => r.id !== recurring.id);
        setData((prev: any) => ({
          ...prev,
          recurring: [...filteredRecurring, recurring],
          bin: nextBin,
        }));
        showToast(`Recurring schedule "${recurring.name}" restored`, 'success');
        break;
      }

      case 'sip': {
        const { sip } = item.payload;
        const filteredSips = (data.sips || []).filter((s: SipSchedule) => s.id !== sip.id);
        setData((prev: any) => ({
          ...prev,
          sips: [...filteredSips, sip],
          bin: nextBin,
        }));
        showToast(`SIP schedule "${sip.schemeName}" restored`, 'success');
        break;
      }

      case 'group': {
        const { group, groupExpenses, linkedTransactions } = item.payload;
        const accountKey = getActiveGroupAccountKey();
        if (
          hasScopedModeBTombstone(data.modeBRemovedGroupTombstones, group.id, accountKey) ||
          hasScopedDeletedTombstone(data.deletedGroupTombstones, group.id, accountKey) ||
          tombstonedGroupIdsRef.current.has(`${accountKey}::${group.id}`)
        ) {
          showToast('This group was permanently deleted and cannot be restored from Bin.', 'error');
          return false;
        }
        const filteredGroups = (data.groups || []).filter((g: ExpenseGroup) => g.id !== group.id);
        const filteredGroupExpenses = (data.groupExpenses || []).filter(
          (e: GroupExpense) => e.groupId !== group.id
        );

        const nextGroups = [...filteredGroups, group];
        const nextGroupExpenses = [...filteredGroupExpenses, ...(groupExpenses || [])];

        const existingTxIds = new Set(data.transactions.map((t: Transaction) => t.id));
        const restoredTxs = (linkedTransactions || []).filter((t: Transaction) => !existingTxIds.has(t.id));
        const nextTransactions = [...restoredTxs, ...data.transactions];
        const nextAccounts = recalculateBalances(data.accounts, nextTransactions);
        const nextDebts = syncDebtsWithTransactions(data.debts, nextTransactions, data.transactions);

        setData((prev: any) => ({
          ...prev,
          groups: nextGroups,
          groupExpenses: nextGroupExpenses,
          transactions: nextTransactions,
          accounts: nextAccounts,
          debts: nextDebts,
          bin: nextBin,
        }));
        showToast(`Group "${group.name}" restored`, 'success');
        break;
      }

      case 'group_expense': {
        const { groupExpense, linkedTransactions } = item.payload;
        const targetGroupId = groupExpense?.groupId;
        const accountKey = getActiveGroupAccountKey();
        if (
          targetGroupId &&
          (hasScopedModeBTombstone(data.modeBRemovedGroupTombstones, targetGroupId, accountKey) ||
            hasScopedDeletedTombstone(data.deletedGroupTombstones, targetGroupId, accountKey) ||
            tombstonedGroupIdsRef.current.has(`${accountKey}::${targetGroupId}`))
        ) {
          showToast('Expenses belonging to a permanently deleted group cannot be restored.', 'error');
          return false;
        }
        const filteredExpenses = (data.groupExpenses || []).filter(
          (e: GroupExpense) => e.id !== groupExpense.id
        );
        const nextGroupExpenses = [...filteredExpenses, groupExpense];

        const existingTxIds = new Set(data.transactions.map((t: Transaction) => t.id));
        const restoredTxs = (linkedTransactions || []).filter((t: Transaction) => !existingTxIds.has(t.id));
        const nextTransactions = [...restoredTxs, ...data.transactions];
        const nextAccounts = recalculateBalances(data.accounts, nextTransactions);
        const nextDebts = syncDebtsWithTransactions(data.debts, nextTransactions, data.transactions);

        setData((prev: any) => ({
          ...prev,
          groupExpenses: nextGroupExpenses,
          transactions: nextTransactions,
          accounts: nextAccounts,
          debts: nextDebts,
          bin: nextBin,
        }));
        showToast(`Group expense "${groupExpense.title}" restored`, 'success');
        break;
      }

      case 'loan': {
        const { loan, loanAccount, linkedTransactions } = item.payload;
        const filteredLoans = (data.loans || []).filter((l: Loan) => l.id !== loan.id);
        const nextLoans = [...filteredLoans, loan];

        // Restore loan account if it was removed
        let nextAccounts = data.accounts;
        if (loanAccount && !data.accounts.some((a: Account) => a.id === loanAccount.id)) {
          nextAccounts = [...data.accounts, loanAccount];
        }

        const existingTxIds = new Set(data.transactions.map((t: Transaction) => t.id));
        const restoredTxs = (linkedTransactions || []).filter((t: Transaction) => !existingTxIds.has(t.id));
        const nextTransactions = [...restoredTxs, ...data.transactions];
        const recalculated = recalculateBalances(nextAccounts, nextTransactions, data.holdings);

        setData((prev: any) => ({
          ...prev,
          loans: nextLoans,
          accounts: recalculated,
          transactions: nextTransactions,
          bin: nextBin,
        }));
        showToast(`Loan "${loan.name}" and ${restoredTxs.length} associated transactions restored`, 'success');
        break;
      }

      default:
        showToast('Unknown item type in Bin', 'error');
        return false;
    }
    return true;
  };

  const deletePermanentlyFromBin = (binItemId: string) => {
    setData((prev: any) => ({
      ...prev,
      bin: (prev.bin || []).filter((b: BinItem) => b.id !== binItemId),
    }));
    showToast('Item permanently removed from Bin', 'info');
  };

  const emptyBin = () => {
    setData((prev: any) => ({
      ...prev,
      bin: [],
    }));
    showToast('All items in Bin have been permanently deleted', 'info');
  };

  const restoreAllFromBin = (itemType?: BinItemType) => {
    const itemsToRestore = itemType
      ? (data.bin || []).filter((b: BinItem) => b.itemType === itemType)
      : [...(data.bin || [])];

    if (itemsToRestore.length === 0) {
      showToast('No items to restore in Bin', 'info');
      return;
    }

    let restored = 0;
    for (const item of itemsToRestore) {
      // Each action must see the rows and dependencies restored by the preceding item.
      flushSync(() => {
        if (latestActionsRef.current.restoreFromBin(item.id)) restored += 1;
      });
    }
    if (restored === itemsToRestore.length) {
      showToast(`Restored ${restored} items from Bin`, 'success');
    } else {
      showToast(`Restored ${restored} of ${itemsToRestore.length} items. Review the remaining items in Bin.`, 'info');
    }
  };

  const toggleSipStatus = (id: string) => {
    setData((prev: any) => {
      const target = (prev.sips || []).find((s: SipSchedule) => s.id === id);
      const nextStatus = target?.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
      return {
        ...prev,
        sips: (prev.sips || []).map((s: SipSchedule) =>
          s.id === id ? { ...s, status: nextStatus } : s
        ),
      };
    });
  };

  const runSipWorkerNow = async (_options?: { forceCheck?: boolean }) => {
    try {
      const allExistingTxs = (data.holdings || []).flatMap(
        (h: InvestmentHolding) => h.transactions || []
      );

      const result = await executePendingSips({
        sips: sipSchedules,
        existingTransactions: allExistingTxs,
        holdings: data.holdings || [],
      });

      if (result.executedSips.length > 0) {
        setData((prev: any) => {
          const updatedSipsMap = new Map(result.executedSips.map((s) => [s.id, s]));
          const nextSips = (prev.sips || []).map(
            (s: SipSchedule) => updatedSipsMap.get(s.id) || s
          );

          // Append newly executed transaction into the matched holding ledger
          const nextHoldings = (prev.holdings || []).map((h: InvestmentHolding) => {
            const newTxsForHolding = result.createdTransactions.filter(
              (tx) => tx.holdingId === h.id
            );
            if (newTxsForHolding.length > 0) {
              const updatedLedger = [...(h.transactions || []), ...newTxsForHolding];
              return recomputeHoldingFromLedger(h, updatedLedger);
            }
            return h;
          });

          return {
            ...prev,
            sips: nextSips,
            holdings: nextHoldings,
            sipExecutions: [...result.executionRecords, ...(prev.sipExecutions || [])].slice(0, 50),
          };
        });

        showToast(result.summaryMessage, 'success');
        return { success: true, message: result.summaryMessage, count: result.executedSips.length };
      } else {
        if (result.executionRecords.length > 0) {
          setData((prev: any) => ({
            ...prev,
            sipExecutions: [...result.executionRecords, ...(prev.sipExecutions || [])].slice(0, 50),
          }));
        }
        showToast(result.summaryMessage, result.isHolidayOrWeekend ? 'info' : 'info');
        return { success: true, message: result.summaryMessage, count: 0 };
      }
    } catch (err: any) {
      showToast(`SIP worker failed: ${err?.message || 'Network error'}`, 'error');
      return { success: false, message: err?.message || 'Network error', count: 0 };
    }
  };

  // Automated Historical Price Resolution Engine
  const getHoldingMarketPrice = (holding: InvestmentHolding) => {
    const ident = getAssetIdentification(holding);
    const meta = ident ? priceMetaMap.get(ident.assetKey) : null;
    let livePrice = holding.currentPrice;
    let updateDate = holding.lastPriceUpdate || toInputDate(new Date());
    let prevPrice = holding.previousClosePrice;
    let prevDate = holding.previousCloseDate;
    let isOffline = true;
    let isUpdating = false;

    if (meta && meta.latestPrice > 0) {
      livePrice = meta.latestPrice;
      updateDate = meta.latestDate;
      if (meta.previousClosePrice && meta.previousClosePrice > 0) {
        prevPrice = meta.previousClosePrice;
        prevDate = meta.previousCloseDate;
      }
      isOffline = meta.status === 'cached';
      isUpdating = meta.status === 'updating';
    }

    // Fallback 1: match with INITIAL_HOLDINGS seed data if previousClosePrice is not set
    if (!prevPrice || prevPrice <= 0) {
      const seedMatch = INITIAL_HOLDINGS.find(
        (ih) => ih.id === holding.id || ih.symbol === holding.symbol
      );
      if (seedMatch?.previousClosePrice) {
        prevPrice = seedMatch.previousClosePrice;
        prevDate = seedMatch.previousCloseDate;
      }
    }

    // Fallback 2: check if holding has a transaction specifically on the previous trading day
    if (!prevPrice || prevPrice <= 0) {
      const expectedPrevTradingDay = getPreviousTradingDay(updateDate);
      const prevDayTxs = (holding.transactions || [])
        .filter((t) => t.price > 0 && t.date && t.date === expectedPrevTradingDay)
        .sort((a, b) => b.date.localeCompare(a.date));
      if (prevDayTxs.length > 0) {
        prevPrice = prevDayTxs[0].price;
        prevDate = prevDayTxs[0].date;
      }
    }

    // Final fallback: if previous close is still not found, default to livePrice (0% change)
    if (!prevPrice || prevPrice <= 0) {
      prevPrice = livePrice;
    }

    // Always ensure previousDate is defined
    if (!prevDate) {
      prevDate = getPreviousTradingDay(updateDate);
    }

    const diff = livePrice - prevPrice;
    const diffPercent = prevPrice > 0 ? (diff / prevPrice) * 100 : 0;

    return {
      price: livePrice,
      previousPrice: prevPrice,
      date: updateDate,
      previousDate: prevDate,
      isOffline,
      isUpdating,
      change1D: diff,
      change1DPercent: diffPercent,
    };
  };

  const syncMarketPrices = async (forceRefresh = false, targetHoldingId?: string) => {
    setIsSyncingPrices(true);
    setIsUpdatingNavs(true);
    try {
      let targets = data.holdings || [];
      if (targetHoldingId) {
        targets = targets.filter((h: InvestmentHolding) => h.id === targetHoldingId);
      }
      const updatedMeta = await syncActiveAssetsPrices(targets, { forceRefresh: true });
      setPriceMetaMap(updatedMeta);

      // Pre-calculate updated count synchronously so toasts never show 0 after successful updates
      let updatedCount = 0;
      let mfCount = 0;
      let stockCount = 0;
      let sgbCount = 0;

      const nextHoldings = (data.holdings || []).map((h: InvestmentHolding) => {
        if (targetHoldingId && h.id !== targetHoldingId) return h;
        const ident = getAssetIdentification(h);
        if (ident && updatedMeta.has(ident.assetKey)) {
          const m = updatedMeta.get(ident.assetKey)!;
          if (m.latestPrice > 0) {
            updatedCount++;
            if (h.assetType === 'mutual_fund') mfCount++;
            else if (h.assetType === 'stock') stockCount++;
            else if (h.assetType === 'sgb') sgbCount++;

            if (h.assetType === 'sgb') {
              return {
                ...h,
                currentPrice: m.latestPrice,
                goldReferencePrice: m.latestPrice,
                goldPriceDate: m.latestDate,
                goldPriceSource: 'IBJA Domestic Benchmark (24K / 999 Parity)',
                lastPriceUpdate: m.latestDate,
                previousClosePrice: m.previousClosePrice || h.previousClosePrice,
                previousCloseDate: m.previousCloseDate || h.previousCloseDate,
              };
            }
            return {
              ...h,
              currentPrice: m.latestPrice,
              lastPriceUpdate: m.latestDate,
              previousClosePrice: m.previousClosePrice || h.previousClosePrice,
              previousCloseDate: m.previousCloseDate || h.previousCloseDate,
            };
          }
        }
        return h;
      });

      // Fallback: If updatedCount is 0, check how many entries in updatedMeta have positive latestPrice
      if (updatedCount === 0 && updatedMeta.size > 0) {
        for (const m of updatedMeta.values()) {
          if (m && m.latestPrice > 0) updatedCount++;
        }
      }

      setData((prev: any) => ({
        ...prev,
        holdings: (prev.holdings || []).map((h: InvestmentHolding) => {
          if (targetHoldingId && h.id !== targetHoldingId) return h;
          const ident = getAssetIdentification(h);
          if (ident && updatedMeta.has(ident.assetKey)) {
            const m = updatedMeta.get(ident.assetKey)!;
            if (m.latestPrice > 0) {
              if (h.assetType === 'sgb') {
                return {
                  ...h,
                  currentPrice: m.latestPrice,
                  goldReferencePrice: m.latestPrice,
                  goldPriceDate: m.latestDate,
                  goldPriceSource: 'IBJA Domestic Benchmark (24K / 999 Parity)',
                  lastPriceUpdate: m.latestDate,
                  previousClosePrice: m.previousClosePrice || h.previousClosePrice,
                  previousCloseDate: m.previousCloseDate || h.previousCloseDate,
                };
              }
              return {
                ...h,
                currentPrice: m.latestPrice,
                lastPriceUpdate: m.latestDate,
                previousClosePrice: m.previousClosePrice || h.previousClosePrice,
                previousCloseDate: m.previousCloseDate || h.previousCloseDate,
              };
            }
          }
          return h;
        }),
      }));

      // Update local database with freshly synced online data so offline search stays enriched
      try {
        const syncedMfList: any[] = [];
        for (const h of targets) {
          const ident = getAssetIdentification(h);
          const meta = ident ? updatedMeta.get(ident.assetKey) : null;
          const price = meta?.latestPrice || h.currentPrice || 0;
          if (h.assetType === 'stock' && h.symbol) {
            saveStockToDynamicCache({
              symbol: h.symbol.toUpperCase().trim(),
              name: h.name || h.symbol,
              exchange: (h.exchange as any) === 'BSE' ? 'BSE' : 'NSE',
              category: 'Large Cap',
              sector: 'Equity',
              referencePrice: price > 0 ? price : 0,
            });
          } else if (h.assetType === 'mutual_fund') {
            const sCode = h.amfiSchemeCode || (h as any).schemeCode;
            if (sCode) {
              syncedMfList.push({
                schemeCode: String(sCode),
                schemeName: h.name || (h as any).amfiSchemeName || `Mutual Fund ${sCode}`,
              });
            }
          }
        }
        if (syncedMfList.length > 0) {
          saveAmfiSchemesToCache(syncedMfList);
        }
      } catch (cacheErr) {
        console.warn('[syncMarketPrices] Could not update local offline directories:', cacheErr);
      }

      const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
      let msg = '';
      if (!isOnline) {
        msg = 'Offline mode: Using cached prices from local database';
      } else if (targetHoldingId) {
        const singleTarget = targets.find((h: InvestmentHolding) => h.id === targetHoldingId);
        const ident = singleTarget ? getAssetIdentification(singleTarget) : null;
        const meta = ident ? updatedMeta.get(ident.assetKey) : null;
        if (singleTarget && meta && meta.latestPrice > 0) {
          const formattedPrice = `₹${meta.latestPrice.toLocaleString('en-IN')}`;
          const source = singleTarget.assetType === 'mutual_fund' ? 'AMFI NAV' : 'Yahoo Finance';
          msg = `Synced quote for ${singleTarget.name}: ${formattedPrice} via ${source}`;
        } else {
          msg = `Market quotes verified for ${singleTarget?.name || 'asset'}`;
        }
      } else if (updatedCount > 0) {
        const parts: string[] = [];
        if (stockCount > 0) parts.push(`${stockCount} stock(s) [Yahoo]`);
        if (mfCount > 0) parts.push(`${mfCount} mutual fund(s) [AMFI]`);
        if (sgbCount > 0) parts.push(`${sgbCount} gold bond(s) [IBJA]`);
        msg = `Synced latest quotes: ${parts.length > 0 ? parts.join(', ') : `${updatedCount} asset(s)`}`;
      } else {
        msg = 'All stock prices and mutual fund NAVs are already up to date';
      }

      showToast(msg, isOnline ? 'success' : 'info');
      return { success: true, count: updatedCount, message: msg };
    } catch (err: any) {
      console.warn('[SyncMarketPrices] Fallback to cache:', err);
      showToast('Using cached prices (offline mode)', 'info');
      return { success: false, count: 0, message: err?.message || 'Offline' };
    } finally {
      setIsSyncingPrices(false);
      setIsUpdatingNavs(false);
    }
  };

  const autoUpdateMutualFundsNav = async (silent = false, _openModal = false) => {
    const res = await syncMarketPrices(true);
    return {
      success: res.success,
      count: res.count,
      message: res.message,
    };
  };

  // Link official AMFI Scheme Code & Name to a holding and optionally fetch live closing NAV
  const linkHoldingAmfiScheme = async (
    holdingId: string,
    schemeCode: string,
    schemeName: string,
    autoFetchNav = true
  ) => {
    setIsUpdatingNavs(true);
    try {
      let nav = 0;
      let navDateStr = toInputDate(new Date());

      if (autoFetchNav) {
        const navRecord = await fetchSchemeLatestNav(schemeCode, true);
        if (navRecord && navRecord.nav > 0) {
          nav = Number(navRecord.nav.toFixed(4));
          if (navRecord.parsedDate) {
            navDateStr = toInputDate(navRecord.parsedDate);
          }
        }
      }

      setData((prev: any) => ({
        ...prev,
        holdings: (prev.holdings || []).map((h: InvestmentHolding) => {
          if (h.id !== holdingId) return h;
          return {
            ...h,
            amfiSchemeCode: schemeCode,
            amfiSchemeName: schemeName,
            currentPrice: nav > 0 ? nav : h.currentPrice,
            lastPriceUpdate: nav > 0 ? navDateStr : h.lastPriceUpdate,
          };
        }),
      }));

      // Also trigger historical sync for this newly linked scheme
      syncMarketPrices(true, holdingId);

      const msg = nav > 0
        ? `Linked "${schemeName}" & updated NAV to ₹${nav.toFixed(4)}`
        : `Linked "${schemeName}" [AMFI: ${schemeCode}]`;
      showToast(msg, 'success');
      return { success: true, message: msg, nav };
    } catch (err: any) {
      const errMsg = `Failed to link AMFI scheme: ${err?.message || 'Error'}`;
      showToast(errMsg, 'error');
      return { success: false, message: errMsg };
    } finally {
      setIsUpdatingNavs(false);
    }
  };

  // Update a single holding's CMP / NAV from AMFI or Yahoo Finance
  const updateSingleHoldingNav = async (holdingId: string, _schemeCodeOverride?: string) => {
    const res = await syncMarketPrices(true, holdingId);
    return { success: res.success, message: res.message, nav: undefined };
  };

  // Automatic daily SIP background check & Mutual Fund CMP auto-update
  useEffect(() => {
    if (!isStorageHydrated) return;
    const todayStr = toInputDate(new Date());
    const key = `sip_mf_last_check_${todayStr}`;
    if (!sessionStorage.getItem(key)) {
      sessionStorage.setItem(key, 'checked');
      // Silent background SIP run
      executePendingSips({
        sips: sipSchedules,
        existingTransactions: (data.holdings || []).flatMap(
          (h: InvestmentHolding) => h.transactions || []
        ),
        holdings: data.holdings || [],
      })
        .then((res) => {
          if (res.executedSips.length > 0) {
            setData((prev: any) => {
              const map = new Map(res.executedSips.map((s) => [s.id, s]));
              const nextSips = (prev.sips || []).map((s: SipSchedule) => map.get(s.id) || s);
              const nextHoldings = (prev.holdings || []).map((h: InvestmentHolding) => {
                const txs = res.createdTransactions.filter((tx) => tx.holdingId === h.id);
                return txs.length > 0
                  ? recomputeHoldingFromLedger(h, [...(h.transactions || []), ...txs])
                  : h;
              });
              return {
                ...prev,
                sips: nextSips,
                holdings: nextHoldings,
                sipExecutions: [...res.executionRecords, ...(prev.sipExecutions || [])].slice(0, 50),
              };
            });
          }
        })
        .catch(() => {});

      // Silent background MF CMP auto-update using the same AMFI feed
      updateMutualFundsNavFromAmfi(data.holdings || [])
        .then((mfRes) => {
          if (mfRes.updatedCount > 0) {
            setData((prev: any) => {
              const updatedById = new Map(mfRes.updatedHoldings.map((h) => [h.id, h]));
              const mergedHoldings = (prev.holdings || []).map((h: InvestmentHolding) => {
                const u = updatedById.get(h.id);
                return u
                  ? {
                      ...h,
                      currentPrice: u.currentPrice,
                      lastPriceUpdate: u.lastPriceUpdate,
                      previousClosePrice: u.previousClosePrice ?? h.previousClosePrice,
                      previousCloseDate: u.previousCloseDate ?? h.previousCloseDate,
                    }
                  : h;
              });
              return {
                ...prev,
                holdings: mergedHoldings,
              };
            });
          }
        })
        .catch(() => {});
    }
  }, [isStorageHydrated]);

  // Settings
  const updateSettings = (updates: Partial<AppSettings>, options?: { silent?: boolean }) => {
    const safeUpdates: Record<string, unknown> = { ...(updates as Record<string, unknown>) };
    delete safeUpdates.autoBackupPassword;
    setData((prev: any) => {
      const nextSettings: Record<string, unknown> = { ...prev.settings, ...safeUpdates };
      delete nextSettings.autoBackupPassword;
      const nextData = {
        ...prev,
        settings: nextSettings,
      };
      storageWriter.scheduleSave(nextData);
      return nextData;
    });
    if (!options?.silent) {
      showToast('Preferences updated', 'info');
    }
  };

  // Startup App Lock (Biometric / PIN)
  const [isAppLocked, setIsAppLocked] = useState<boolean>(() => {
    try {
      const isLockConfigured = Boolean(data.settings?.isAppLockEnabled);
      if (!isLockConfigured) return false;
      const sessionUnlocked = sessionStorage.getItem('app_vault_unlocked');
      return sessionUnlocked !== 'true';
    } catch {
      return false;
    }
  });

  const unlockApp = (enteredPin?: string, options?: { biometricVerified?: boolean }): boolean => {
    if (!data.settings?.isAppLockEnabled) {
      setIsAppLocked(false);
      return true;
    }
    const storedPin = data.settings?.appLockPin;
    if (options?.biometricVerified === true) {
      try { sessionStorage.setItem('app_vault_unlocked', 'true'); } catch {}
      setIsAppLocked(false);
      showToast('Vault unlocked via Biometrics', 'success');
      return true;
    }
    const cleanPin = typeof enteredPin === 'string' ? enteredPin.trim() : '';
    if (!cleanPin || !storedPin) {
      return false;
    }
    if (verifyPin(cleanPin, storedPin)) {
      if (!isHashedPin(storedPin)) {
        updateSettings({ appLockPin: hashPin(cleanPin) }, { silent: true });
      }
      try { sessionStorage.setItem('app_vault_unlocked', 'true'); } catch {}
      setIsAppLocked(false);
      showToast('Vault unlocked successfully', 'success');
      return true;
    }
    return false;
  };

  const lockApp = () => {
    try { sessionStorage.removeItem('app_vault_unlocked'); } catch {}
    setIsAppLocked(true);
    showToast('Vault locked', 'info');
  };

  const setAppLockConfig = (enabled: boolean, pin?: string, useBiometrics = true) => {
    const cleanInputPin = typeof pin === 'string' ? pin.trim() : undefined;
    const existingPin = data.settings?.appLockPin;

    if (enabled && !cleanInputPin && !existingPin) {
      showToast('Please set a 4-digit security PIN before enabling App Lock', 'error');
      return;
    }

    const resolvedSourcePin = cleanInputPin || existingPin;
    const nextPin = resolvedSourcePin
      ? (isHashedPin(resolvedSourcePin) ? resolvedSourcePin : hashPin(resolvedSourcePin))
      : undefined;

    updateSettings({
      isAppLockEnabled: enabled,
      ...(nextPin !== undefined ? { appLockPin: nextPin } : {}),
      useBiometricsIfAvailable: useBiometrics,
    });
    if (!enabled) {
      try { sessionStorage.removeItem('app_vault_unlocked'); } catch {}
      setIsAppLocked(false);
      showToast('Startup lock disabled (open access)', 'info');
    } else {
      try { sessionStorage.setItem('app_vault_unlocked', 'true'); } catch {}
      showToast('Startup lock enabled with PIN & Biometrics', 'success');
    }
  };

  const setTheme = (newTheme: AppTheme) => {
    updateSettings({ theme: newTheme });
    const label =
      newTheme === 'system'
        ? 'System theme (Auto)'
        : newTheme === 'black'
        ? 'Pure Black (AMOLED)'
        : newTheme === 'dark'
        ? 'Dark Mode (OLED)'
        : 'Light Mode (Daylight)';
    showToast(`Applied ${label}`, 'info');
  };

  const toggleTheme = () => {
    // Toggle between light and dark based on the current resolved theme
    const nextTheme: AppTheme = isDark ? 'light' : 'dark';
    updateSettings({ theme: nextTheme });
    showToast(`Switched to ${nextTheme === 'dark' ? 'Dark Mode' : 'Light Mode'}`, 'info');
  };

  // Feature Lock / Unlock System
  const isFeatureUnlocked = (featureId: AppFeatureId): boolean => {
    if (data.settings?.featureLocks && data.settings.featureLocks[featureId] === false) {
      return false;
    }
    return true;
  };

  const toggleFeatureLock = (featureId: AppFeatureId) => {
    const current = isFeatureUnlocked(featureId);
    const nextUnlocked = !current;
    setData((prev: any) => {
      const nextLocks = {
        ...(prev.settings?.featureLocks || {}),
        [featureId]: nextUnlocked,
      };
      const nextData = {
        ...prev,
        settings: {
          ...(prev.settings || {}),
          featureLocks: nextLocks,
        },
      };
      storageWriter.scheduleSave(nextData);
      return nextData;
    });
    const nameMap: Record<AppFeatureId, string> = {
      expense_entry: 'Expense/Income Entry',
      analytics: 'Analytics',
      accounts: 'Bank Accounts',
      investments: 'Investments',
      debts: 'Debts',
      split_expenses: 'Split Expenses',
      recurring: 'Recurring Transactions',
    };
    showToast(
      nextUnlocked
        ? `Unlocked "${nameMap[featureId] || featureId}" (visible)`
        : `Locked "${nameMap[featureId] || featureId}" (hidden from app)`,
      'info'
    );
  };

  const setFeatureLock = (featureId: AppFeatureId, unlocked: boolean) => {
    setData((prev: any) => {
      const nextLocks = {
        ...(prev.settings?.featureLocks || {}),
        [featureId]: unlocked,
      };
      const nextData = {
        ...prev,
        settings: {
          ...(prev.settings || {}),
          featureLocks: nextLocks,
        },
      };
      storageWriter.scheduleSave(nextData);
      return nextData;
    });
  };

  const unlockAllFeatures = () => {
    updateSettings({
      featureLocks: {
        expense_entry: true,
        analytics: true,
        accounts: true,
        investments: true,
        debts: true,
        split_expenses: true,
        recurring: true,
      },
    });
    showToast('All app features unlocked & visible', 'success');
  };

  // Recalculate all balances manually and purge abandoned transactions from deleted loans, holdings, debts, or accounts
  const recalculateAllBalances = () => {
    // 1. Gather all currently existing valid entity IDs
    const validAccountIds = new Set(data.accounts.map((a: Account) => a.id));
    const validLoanIds = new Set((data.loans || []).map((l: Loan) => l.id));
    const validHoldingIds = new Set((data.holdings || []).map((h: InvestmentHolding) => h.id));
    const validDebtIds = new Set((data.debts || []).map((d: Debt) => d.id));

    // Also collect names for heuristic orphan detection
    const validLoanNames = (data.loans || []).map((l: Loan) => l.name.trim().toLowerCase());
    const validHoldingSymbols = (data.holdings || []).map((h: InvestmentHolding) => h.symbol.trim().toLowerCase());

    // 2. Identify abandoned / orphaned transactions
    const abandonedTxIds = new Set<string>();

    data.transactions.forEach((tx: Transaction) => {
      // Rule A: Non-existent account references (fromAccountId must exist; transfer toAccountId must exist)
      if (!validAccountIds.has(tx.fromAccountId)) {
        abandonedTxIds.add(tx.id);
        return;
      }
      if (tx.type === 'transfer' && tx.toAccountId && !validAccountIds.has(tx.toAccountId)) {
        abandonedTxIds.add(tx.id);
        return;
      }

      // Rule B: Orphaned loan transaction (explicit loanId points to deleted loan)
      if (tx.loanId && !validLoanIds.has(tx.loanId)) {
        abandonedTxIds.add(tx.id);
        return;
      }

      // Rule C: Heuristic orphan loan transaction (tagged loan/emi/prepayment with no matching existing loan)
      const tags = (tx.tags || []).map((t) => t.toLowerCase());
      const noteLower = (tx.note || '').toLowerCase();
      const isLoanTagged = tags.includes('loan');
      const isEmiOrPrepay =
        tags.includes('emi') ||
        tags.includes('prepayment') ||
        noteLower.includes('emi') ||
        noteLower.includes('prepayment') ||
        noteLower.includes('interest component') ||
        noteLower.includes('principal repayment');

      if (isLoanTagged && isEmiOrPrepay) {
        const matchesAnyActiveLoan = validLoanNames.some(
          (name: string) => name && (noteLower.includes(name) || tags.includes(name))
        );
        if (!matchesAnyActiveLoan && validLoanNames.length > 0) {
          abandonedTxIds.add(tx.id);
          return;
        } else if (!matchesAnyActiveLoan && validLoanNames.length === 0) {
          // If 0 active loans exist in the database, all loan EMI/prepay transactions are abandoned
          abandonedTxIds.add(tx.id);
          return;
        }
      }

      // Rule D: Orphaned holding transaction (investmentId points to deleted holding)
      if (tx.investmentId && !validHoldingIds.has(tx.investmentId)) {
        abandonedTxIds.add(tx.id);
        return;
      }

      // Rule E: Orphaned debt transaction (debtId points to deleted debt contact)
      if (tx.debtId && !validDebtIds.has(tx.debtId)) {
        abandonedTxIds.add(tx.id);
        return;
      }

      // Rule F: Orphaned investment statutory taxes whose trade parent/holding was removed
      if (tx.categoryId === 'cat_investment_taxes') {
        const hasParent =
          tx.parentTransactionId &&
          data.transactions.some((t: Transaction) => t.id === tx.parentTransactionId && !abandonedTxIds.has(t.id));
        const hasHolding = tx.investmentId && validHoldingIds.has(tx.investmentId);
        const matchesHoldingSymbol = validHoldingSymbols.some((sym: string) => sym && noteLower.includes(sym));
        if (!hasParent && !hasHolding && !matchesHoldingSymbol) {
          abandonedTxIds.add(tx.id);
          return;
        }
      }
    });

    // Cascade: companion transactions whose parent is abandoned
    data.transactions.forEach((tx: Transaction) => {
      if (tx.parentTransactionId && abandonedTxIds.has(tx.parentTransactionId)) {
        abandonedTxIds.add(tx.id);
      }
    });

    const cleanTransactions = data.transactions.filter((tx: Transaction) => !abandonedTxIds.has(tx.id));

    // 3. Recompute holding ledgers from remaining transactions
    const recalculatedHoldings = (data.holdings || []).map((h: InvestmentHolding) =>
      h.transactions && h.transactions.length > 0
        ? recomputeHoldingFromLedger(h, h.transactions)
        : h
    );

    // 4. Recalculate all account balances from initial balances + clean transactions + holdings
    const recalculatedAccounts = recalculateBalances(data.accounts, cleanTransactions, recalculatedHoldings);

    // 5. Synchronize all active debt contact summaries strictly from clean transactions
    const recalculatedDebts = (data.debts || []).map((d: Debt) => {
      const summary = getDebtContactSummary(d, cleanTransactions);
      return {
        ...d,
        currentBalance: Math.abs(summary.netBalance),
        type: summary.netBalance >= 0 ? 'lent' : 'borrowed',
        status: Math.abs(summary.netBalance) <= 0.001 ? 'settled' : 'active',
      } as Debt;
    });

    // 6. Clean dangling transaction references in groupExpenses
    const cleanTxIdsSet = new Set(cleanTransactions.map((t: Transaction) => t.id));
    const cleanGroupExpenses = (data.groupExpenses || []).map((ge: GroupExpense) => ({
      ...ge,
      linkedPersonalTxId:
        ge.linkedPersonalTxId && cleanTxIdsSet.has(ge.linkedPersonalTxId) ? ge.linkedPersonalTxId : undefined,
      linkedDebtTxIds: (ge.linkedDebtTxIds || []).filter((id: string) => cleanTxIdsSet.has(id)),
    }));

    setData((prev: any) => ({
      ...prev,
      transactions: cleanTransactions,
      accounts: recalculatedAccounts,
      holdings: recalculatedHoldings,
      debts: recalculatedDebts,
      groupExpenses: cleanGroupExpenses,
    }));

    if (abandonedTxIds.size > 0) {
      showToast(
        `Recalculation complete: Purged ${abandonedTxIds.size} abandoned old transaction${abandonedTxIds.size === 1 ? '' : 's'} and resynchronized all passbooks & ledgers`,
        'success'
      );
    } else {
      showToast(
        'All passbook balances, investment portfolios, debts, and loan records successfully verified and recalculated from source',
        'success'
      );
    }
  };

  // Strict CSV Export
  const exportCSV = async () => {
    try {
      const csvStr = exportToStrictCSV(data.transactions);
      const filename = `FinSync_Transactions_${toInputDate(new Date())}.csv`;
      const result = await fileService.exportAndShare({
        filename,
        content: csvStr,
        mimeType: 'text/csv;charset=utf-8;',
        title: 'FinSync Transactions Ledger',
        dialogTitle: 'Save or Share Transactions CSV',
      });
      if (result.success) showToast('Strict CSV export started', 'success');
    } catch (e) {
      console.error(e);
      showToast('Failed to export CSV', 'error');
    }
  };

  // Strict CSV Import State & Handlers
  const [isImportingCSV, setIsImportingCSV] = useState(false);
  const [pendingCsvDuplicates, setPendingCsvDuplicates] = useState<DuplicateEntryItem[] | null>(null);
  const [pendingCsvResult, setPendingCsvResult] = useState<CSVParseResult | null>(null);
  const [pendingCsvFileName, setPendingCsvFileName] = useState<string>('');

  const finalizeCsvImport = (result: CSVParseResult, fileName: string, includeDuplicates: boolean) => {
    const bulkActionId = `bulk_tx_${Date.now()}`;
    const allImported = [
      ...(result.transactions || []),
      ...(includeDuplicates ? (result.duplicateEntries || []).map((d) => d.incoming) : []),
    ];

    const mergedAccounts = [...data.accounts, ...(result.createdAccounts || [])];
    const mergedCategories = [...data.categories, ...(result.createdCategories || [])];
    const mergedTransactions = [...allImported, ...data.transactions];

    const recalculated = recalculateBalances(mergedAccounts, mergedTransactions);

    const bulkRecord: BulkAction = {
      id: bulkActionId,
      actionType: 'TRANSACTION_CSV',
      fileName,
      timestamp: Date.now(),
      totalRows: result.totalParsed || allImported.length,
      status: 'COMPLETED',
      importedTransactionIds: allImported.map((t) => t.id),
      affectedAccountIds: Array.from(new Set(allImported.map((t) => t.fromAccountId).filter(Boolean))),
      createdAt: new Date().toISOString(),
    };

    setData((prev: any) => ({
      ...prev,
      accounts: recalculated,
      categories: mergedCategories,
      transactions: mergedTransactions,
      bulkActions: [bulkRecord, ...(prev.bulkActions || [])],
    }));

    showToast(`Successfully imported ${allImported.length} transaction(s)!`, 'success');
  };

  const handleConfirmSkipDuplicates = () => {
    if (!pendingCsvResult) return;
    setIsImportingCSV(true);
    setTimeout(() => {
      finalizeCsvImport(pendingCsvResult, pendingCsvFileName, false);
      setPendingCsvDuplicates(null);
      setPendingCsvResult(null);
      setIsImportingCSV(false);
    }, 150);
  };

  const handleConfirmImportAll = () => {
    if (!pendingCsvResult) return;
    setIsImportingCSV(true);
    setTimeout(() => {
      finalizeCsvImport(pendingCsvResult, pendingCsvFileName, true);
      setPendingCsvDuplicates(null);
      setPendingCsvResult(null);
      setIsImportingCSV(false);
    }, 150);
  };

  const importCSVFile = async (file: File): Promise<boolean> => {
    setIsImportingCSV(true);
    return new Promise<boolean>((resolve) => {
      setTimeout(async () => {
        try {
          const text = await file.text();
          const bulkActionId = `bulk_tx_${Date.now()}`;
          const result = parseStrictCSV(text, data.accounts, data.categories, bulkActionId, data.transactions, true);

          if (!result.success || !result.transactions) {
            showToast(result.errorMessage || 'Failed to parse CSV.', 'error');
            setIsImportingCSV(false);
            resolve(false);
            return;
          }

          if (result.duplicateEntries && result.duplicateEntries.length > 0) {
            setPendingCsvDuplicates(result.duplicateEntries);
            setPendingCsvResult(result);
            setPendingCsvFileName(file.name);
            setIsImportingCSV(false);
            resolve(true);
            return;
          }

          finalizeCsvImport(result, file.name, false);
          setIsImportingCSV(false);
          resolve(true);
        } catch (err: any) {
          console.error(err);
          showToast(`Error reading CSV: ${err.message || 'Corrupt file'}`, 'error');
          setIsImportingCSV(false);
          resolve(false);
        }
      }, 150);
    });
  };

  // Safe Reversion of Bulk Actions
  const revertBulkAction = (bulkActionId: string): { success: boolean; message: string } => {
    const bulkActionSnapshot = (data.bulkActions || []).find((b: BulkAction) => b.id === bulkActionId);
    if (!bulkActionSnapshot) {
      showToast('Bulk action not found', 'error');
      return { success: false, message: 'Bulk action not found' };
    }
    if (bulkActionSnapshot.status === 'REVERTED') {
      showToast('This bulk action has already been reverted', 'info');
      return { success: false, message: 'Already reverted' };
    }

    const expectedRemovedTxs = (data.transactions || []).filter((tx: Transaction) => tx.bulkActionId === bulkActionId).length;
    const expectedRemovedHoldingTxs = (data.holdings || []).reduce(
      (sum: number, h: InvestmentHolding) =>
        sum + (h.transactions || []).filter((t: InvestmentTransaction) => t.bulkActionId === bulkActionId).length,
      0
    );

    setData((prev: any) => {
      const bulkAction = (prev.bulkActions || []).find((b: BulkAction) => b.id === bulkActionId);
      if (!bulkAction || bulkAction.status === 'REVERTED') return prev;

      const remainingTransactions = (prev.transactions || []).filter(
        (tx: Transaction) => tx.bulkActionId !== bulkActionId
      );

      const nextHoldings = (prev.holdings || [])
        .map((h: InvestmentHolding) => {
          const remainingLedger = (h.transactions || []).filter(
            (t: InvestmentTransaction) => t.bulkActionId !== bulkActionId
          );

          if (remainingLedger.length === 0 && h.bulkActionId === bulkActionId) {
            return null;
          }

          return recomputeHoldingFromLedger(h, remainingLedger);
        })
        .filter((h: InvestmentHolding | null): h is InvestmentHolding => h !== null);

      const recalculatedAccounts = recalculateBalances(prev.accounts, remainingTransactions, nextHoldings);

      const nextBulkActions = (prev.bulkActions || []).map((b: BulkAction) =>
        b.id === bulkActionId ? { ...b, status: 'REVERTED' as BulkActionStatus } : b
      );

      return {
        ...prev,
        transactions: remainingTransactions,
        holdings: nextHoldings,
        accounts: recalculatedAccounts,
        bulkActions: nextBulkActions,
      };
    });

    const totalDeleted = expectedRemovedTxs + expectedRemovedHoldingTxs;
    const successMsg = `Successfully reverted "${bulkActionSnapshot.fileName}": ${totalDeleted} record(s) removed and account balances adjusted.`;
    showToast(successMsg, 'success');
    return { success: true, message: successMsg };
  };

  const deleteBulkActionLog = (bulkActionId: string) => {
    setData((prev: any) => ({
      ...prev,
      bulkActions: (prev.bulkActions || []).filter((b: BulkAction) => b.id !== bulkActionId),
    }));
    showToast('Bulk action audit record removed from history', 'info');
  };

  const addBulkTransactions = (
    actionName: string,
    rawTxs: Array<{ date: string; amount: number; type: TransactionType; categoryId?: string; categoryName?: string; fromAccountId: string; toAccountId?: string; note?: string }>
  ) => {
    const bulkActionId = `bulk_tx_gen_${Date.now()}`;
    const baseTimestamp = Date.now();

    setData((prev: any) => {
      const newTxs: Transaction[] = rawTxs.map((r, i) => {
        const fromAcc = prev.accounts.find((a: Account) => a.id === r.fromAccountId);
        const toAcc = r.toAccountId ? prev.accounts.find((a: Account) => a.id === r.toAccountId) : undefined;
        return {
          id: `tx_bulk_gen_${baseTimestamp}_${i}`,
          date: r.date,
          amount: r.amount,
          type: r.type,
          categoryId: r.categoryId,
          categoryName: r.categoryName || (r.type === 'transfer' ? 'Transfer' : 'General'),
          fromAccountId: r.fromAccountId,
          fromAccountName: fromAcc?.name || 'Account',
          toAccountId: r.toAccountId,
          toAccountName: toAcc?.name,
          note: r.note || actionName,
          tags: [],
          bulkActionId,
          createdAt: new Date().toISOString(),
        };
      });

      const nextTransactions = [...newTxs, ...prev.transactions];
      const nextAccounts = recalculateBalances(prev.accounts, nextTransactions, prev.holdings);

      const bulkRecord: BulkAction = {
        id: bulkActionId,
        actionType: 'TRANSACTION_CSV',
        fileName: actionName,
        timestamp: baseTimestamp,
        totalRows: newTxs.length,
        status: 'COMPLETED',
        importedTransactionIds: newTxs.map((t) => t.id),
      };

      return {
        ...prev,
        transactions: nextTransactions,
        accounts: nextAccounts,
        bulkActions: [bulkRecord, ...(prev.bulkActions || [])],
      };
    });

    showToast(`Successfully generated ${rawTxs.length} bulk transactions`, 'success');
  };


  const buildExportStateWithActiveTombstones = async (sourceData: any) => {
    const accountKey = getActiveGroupAccountKey();
    if (latestDataForBackupRef.current !== sourceData) {
      throw new Error('Backup could not capture a stable personal finance snapshot. Retry after current changes finish.');
    }
    storageWriter.scheduleSave(sourceData);
    if (!await storageWriter.flushDurable()) {
      throw new Error('Backup could not confirm durable personal finance storage.');
    }
    const mergedDeleted: Record<string, DeletedGroupTombstoneRecord> = {
      ...(sourceData.deletedGroupTombstones && typeof sourceData.deletedGroupTombstones === 'object'
        ? sourceData.deletedGroupTombstones
        : {}),
    };
    const mergedModeB: Record<string, ModeBRemovedGroupTombstone> = {
      ...(sourceData.modeBRemovedGroupTombstones && typeof sourceData.modeBRemovedGroupTombstones === 'object'
        ? sourceData.modeBRemovedGroupTombstones
        : {}),
    };
    let groupExpenseRepoSnapshot;
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const idbTombstones = await repo.listGroupTombstones(accountKey);
      for (const tomb of idbTombstones) {
        if (tomb.clearedAt !== undefined) continue;
        const scopedKey = `${tomb.accountKey}::${tomb.groupId}`;
        mergedDeleted[scopedKey] = {
          groupId: tomb.groupId,
          deletedAt: tomb.deletedAt,
          deletionMode: tomb.deletionMode,
          accountKey: tomb.accountKey,
        };
        if (tomb.deletionMode === 'remove_ledger' && !hasScopedModeBTombstone(mergedModeB, tomb.groupId, tomb.accountKey)) {
          mergedModeB[scopedKey] = {
            groupId: tomb.groupId,
            removedAt: tomb.deletedAt,
            accountKey: tomb.accountKey,
          };
        }
      }
      groupExpenseRepoSnapshot = await repo.exportBackupSnapshot(accountKey);
      if (latestDataForBackupRef.current !== sourceData) {
        throw new Error('Backup state changed during coordinated capture. Retry after current changes finish.');
      }
    } catch (error) {
      throw new Error(
        `Backup could not include Group Expenses data: ${error instanceof Error ? error.message : 'Repository unavailable'}`,
      );
    }
    return {
      ...sourceData,
      backupFormat: COORDINATED_BACKUP_FORMAT,
      backupSchemaVersion: 1,
      monthlyBudgets: sourceData.monthlyBudgets ?? EMPTY_MONTHLY_BUDGETS,
      deletedGroupTombstones: mergedDeleted,
      modeBRemovedGroupTombstones: mergedModeB,
      ...(groupExpenseRepoSnapshot ? { groupExpenseRepoSnapshot } : {}),
    };
  };

  // App-Exclusive Encrypted Backup Engine (AES-256-GCM with User Account Multi-Wrapping)
  const exportEncryptedBackup = async (passphrase?: string): Promise<boolean> => {
    try {
      const exportPayload = await buildExportStateWithActiveTombstones(latestDataForBackupRef.current);
      const encryptedStr = await encryptBackupData(exportPayload, {
        user: googleUser
          ? { uid: googleUser.uid, email: googleUser.email, displayName: googleUser.displayName }
          : null,
        customPassword: passphrase,
      });
      const now = new Date();
      const dateStr = toInputDate(now);
      const timeStr = now.toTimeString().slice(0, 8).replace(/:/g, '-');
      const fileName = `FinSync_Backup_${dateStr}_${timeStr}.finsync.enc`;
      const exportResult = await fileService.exportAndShare({
        filename: fileName,
        content: encryptedStr,
        mimeType: 'application/octet-stream',
        title: 'FinSync Encrypted Vault Backup',
        dialogTitle: 'Save or Share FinSync Backup',
        subfolder: MANUAL_BACKUP_SUBFOLDER,
      });
      if (!exportResult.success) {
        showToast('Failed to save encrypted backup file.', 'error');
        return false;
      }
      const accountMsg = googleUser?.email
        ? `Encrypted backup saved to ${MANUAL_BACKUP_SUBFOLDER} (${googleUser.email})`
        : `App-locked encrypted backup saved to ${MANUAL_BACKUP_SUBFOLDER}`;
      showToast(accountMsg, 'success');
      return true;
    } catch (e: any) {
      console.warn('[ExportEncrypted]', e);
      showToast(e?.message || 'Failed to export encrypted backup', 'error');
      return false;
    }
  };

  const restoreEncryptedBackup = async (
    fileOrContent: File | string,
    passphrase?: string,
    confirmRestore?: (kind: BackupRestoreConfirmationKind) => Promise<BackupRestoreDecision> | BackupRestoreDecision,
  ): Promise<{ success: boolean; requiresPassword?: boolean; message?: string }> => {
    if (!isStorageHydrated || backupRestoreRunningRef.current || resetToZeroPendingRef.current) {
      return { success: false, message: 'Wait for the current ledger recovery or restore to finish.' };
    }
    backupRestoreRunningRef.current = true;
    let preparedDurably = false;
    try {
      const previousRestore = await idbGet<BackupRestoreCheckpoint>(BACKUP_RESTORE_CHECKPOINT_KEY, { fresh: true });
      if (previousRestore?.status === 'prepared') {
        throw new Error('A backup restoration is incomplete. Reopen the app to recover it before starting another.');
      }
      let rawContent: string;
      if (typeof fileOrContent === 'string') {
        rawContent = fileOrContent;
      } else {
        rawContent = await fileOrContent.text();
      }

      const decryptResult = await decryptBackupData(rawContent, {
        user: googleUser
          ? { uid: googleUser.uid, email: googleUser.email, displayName: googleUser.displayName }
          : null,
        password: passphrase,
      });

      if (!decryptResult.success || !decryptResult.data) {
        if (decryptResult.requiresPassword) {
          // Graceful prompt for password/account without throwing
          return {
            success: false,
            requiresPassword: true,
            message: decryptResult.message || 'Password, PIN, or Account login required to decrypt backup.',
          };
        }
        showToast(decryptResult.message || 'Failed to read backup file.', 'error');
        return {
          success: false,
          requiresPassword: false,
          message: decryptResult.message || 'Failed to read backup file.',
        };
      }

      const restored = decryptResult.data;
      const compatibility = classifyBackupCompatibility(restored);
      if (compatibility.kind === 'incomplete-modern' || compatibility.kind === 'corrupted' || compatibility.kind === 'unsupported') {
        throw new Error(compatibility.message);
      }
      const isLegacyPersonal = compatibility.kind === 'legacy-personal';
      const restoredGroupSnapshot: any = compatibility.kind === 'modern-coordinated' ? compatibility.snapshot : undefined;
      const confirmation = confirmRestore
        ? await confirmRestore(isLegacyPersonal ? 'legacy-personal' : 'coordinated')
        : typeof window !== 'undefined' && typeof window.confirm === 'function'
          ? window.confirm(isLegacyPersonal
            ? 'This backup contains personal finance data but does not include Group Expenses data. Existing Group Expenses will be retained.'
            : 'Restoring this backup replaces newer local data. Unpublished local groups absent from the backup, and their generated group records, will be removed. Pending synchronization operations or unresolved conflicts will stop the restore. Published groups remain governed by current cloud state. Continue?')
          : (isLegacyPersonal ? 'retain' : true);
      if (confirmation === false || confirmation === undefined) {
        return { success: false, requiresPassword: false, message: 'Backup restoration was cancelled.' };
      }
      const legacyGroupRestoreMode: 'legacy-retain' | 'legacy-reset' =
        isLegacyPersonal && confirmation === 'reset' ? 'legacy-reset' : 'legacy-retain';
      const accountKey = getActiveGroupAccountKey();
      const uid = getCurrentUID() || 'user_me';
      let legacyResetGroupIds: string[] | undefined;
      if (legacyGroupRestoreMode === 'legacy-reset') {
        legacyResetGroupIds = await validateLegacyResetBeforeCheckpoint(getGlobalGroupRepository(), uid);
      }

      // Ensure raw accounts list exists and has system debt account
      let rawAccounts: Account[] = Array.isArray(restored.accounts) ? [...restored.accounts] : [...data.accounts];
      const hasDebtAccount = rawAccounts.some(
        (a: Account) => a.isSystemDebtAccount || a.id === SYSTEM_DEBT_ACCOUNT_ID || a.type === 'debt'
      );
      if (!hasDebtAccount) {
        rawAccounts = [...rawAccounts, DEFAULT_DEBT_ACCOUNT];
      }
      rawAccounts = ensureCanonicalDematAccount(rawAccounts).accounts;

      rawAccounts = rawAccounts.map((a: Account, idx: number) => ({
        ...a,
        order: a.order !== undefined ? a.order : idx,
      }));

      let rawTransactions: Transaction[] = Array.isArray(restored.transactions) ? [...restored.transactions] : [];
      let rawDebts: Debt[] = Array.isArray(restored.debts) ? [...restored.debts] : [];
      let rawGroupExpenses: GroupExpense[] = Array.isArray(restored.groupExpenses) ? [...restored.groupExpenses] : [];
      let rawPostingHeads: Record<string, string> =
        restored.groupPostingHeads && typeof restored.groupPostingHeads === 'object'
          ? { ...restored.groupPostingHeads }
          : {};
      let rawSettlementLinks: Record<string, GroupSettlementLocalLink> =
        restored.groupSettlementLinks && typeof restored.groupSettlementLinks === 'object'
          ? { ...restored.groupSettlementLinks }
          : {};

      // Personal-only backups never contained the Group Expenses mirror. Keep the
      // current group-linked ledger and projection data in both legacy modes so a
      // personal restore cannot silently orphan existing shared-group history.
      if (isLegacyPersonal) {
        const currentData = latestDataForBackupRef.current;
        const currentGroupExpenses = Array.isArray(currentData.groupExpenses) ? currentData.groupExpenses : [];
        const currentGroupTransactions = (currentData.transactions || []).filter(tx =>
          isTransactionLinkedToGroupExpense(tx, currentGroupExpenses),
        );
        const currentGroupTransactionIds = new Set<string>(currentGroupTransactions.map(tx => tx.id));
        rawTransactions = [
          ...currentGroupTransactions,
          ...rawTransactions.filter(tx => !currentGroupTransactionIds.has(tx.id)),
        ];
        const restoredAccountIds = new Set(rawAccounts.map(account => account.id));
        const currentGroupAccountIds = new Set(
          currentGroupTransactions.flatMap(tx => [tx.fromAccountId, tx.toAccountId]).filter(Boolean),
        );
        for (const account of currentData.accounts || []) {
          if (currentGroupAccountIds.has(account.id) && !restoredAccountIds.has(account.id)) {
            rawAccounts.push(account);
            restoredAccountIds.add(account.id);
          }
        }

        const referencedDebtIds = new Set(currentGroupTransactions.map(tx => tx.debtId));
        const currentGroupDebts = (currentData.debts || []).filter(debt =>
          referencedDebtIds.has(debt.id) || Boolean(debt.groupMemberships?.length) || debt.id.startsWith('debt_group_'),
        );
        const debtsById = new Map(rawDebts.map(debt => [debt.id, debt]));
        for (const debt of currentGroupDebts) {
          const backedUpDebt = debtsById.get(debt.id);
          if (backedUpDebt?.linkedUid && debt.linkedUid && backedUpDebt.linkedUid !== debt.linkedUid) {
            throw new Error('A retained group contact and a backup contact use the same ID for different accounts.');
          }
          debtsById.set(debt.id, debt);
        }
        rawDebts = [...debtsById.values()];
        rawGroupExpenses = currentGroupExpenses;
        rawPostingHeads = { ...(currentData.groupPostingHeads || {}) };
        rawSettlementLinks = { ...(currentData.groupSettlementLinks || {}) };
      }

      const mergedModeBTombstones: Record<string, ModeBRemovedGroupTombstone> = {
        ...((restored.modeBRemovedGroupTombstones && typeof restored.modeBRemovedGroupTombstones === 'object')
          ? restored.modeBRemovedGroupTombstones
          : {}),
        ...((latestDataForBackupRef.current.modeBRemovedGroupTombstones &&
          typeof latestDataForBackupRef.current.modeBRemovedGroupTombstones === 'object')
          ? latestDataForBackupRef.current.modeBRemovedGroupTombstones
          : {}),
      };
      const mergedDeletedTombstones: Record<string, DeletedGroupTombstoneRecord> = {
        ...((restored.deletedGroupTombstones && typeof restored.deletedGroupTombstones === 'object')
          ? restored.deletedGroupTombstones
          : {}),
        ...((latestDataForBackupRef.current.deletedGroupTombstones &&
          typeof latestDataForBackupRef.current.deletedGroupTombstones === 'object')
          ? latestDataForBackupRef.current.deletedGroupTombstones
          : {}),
      };

      // Include active IDB tombstones so deleted Mode A & Mode B groups cannot resurrect from older backups.
      let idbTombstones: Array<{ groupId: string; deletionMode: GroupDeletionMode; deletedAt: number; accountKey: string }> = [];
      let currentGroupRepoSnapshot: any;
      if (!isLegacyPersonal || legacyGroupRestoreMode === 'legacy-reset') {
        try {
          const repo = getGlobalGroupRepository();
          await repo.initialize();
          const existingIdb = await repo.listGroupTombstones(accountKey);
          currentGroupRepoSnapshot = await repo.exportBackupSnapshot(accountKey);
          idbTombstones = existingIdb.filter((row) => row.clearedAt === undefined);
          for (const tomb of idbTombstones) {
            const scopedKey = `${accountKey}::${tomb.groupId}`;
            mergedDeletedTombstones[scopedKey] = {
              groupId: tomb.groupId,
              deletedAt: tomb.deletedAt,
              deletionMode: tomb.deletionMode,
              accountKey,
            };
            if (tomb.deletionMode === 'remove_ledger' && !hasScopedModeBTombstone(mergedModeBTombstones, tomb.groupId, accountKey)) {
              mergedModeBTombstones[scopedKey] = {
                groupId: tomb.groupId,
                removedAt: tomb.deletedAt,
                accountKey,
              };
            }
          }
        } catch (error) {
          if (typeof indexedDB !== 'undefined') {
            throw new Error(`Could not prepare a coordinated group restore: ${error instanceof Error ? error.message : 'Group repository unavailable'}`);
          }
        }
      }

      const modeBGroupIds = new Set<string>();
      for (const entry of Object.values(mergedModeBTombstones)) {
        if (entry?.groupId && (!entry.accountKey || entry.accountKey === accountKey)) {
          modeBGroupIds.add(entry.groupId);
        }
      }
      const allDeletedGroupIds = new Set<string>(modeBGroupIds);
      for (const entry of Object.values(mergedDeletedTombstones)) {
        if (entry?.groupId && (!entry.accountKey || entry.accountKey === accountKey)) {
          allDeletedGroupIds.add(entry.groupId);
          if (entry.deletionMode === 'remove_ledger') modeBGroupIds.add(entry.groupId);
        }
      }

      const removedUnpublishedGroupIds = restoredGroupSnapshot
        ? getUnpublishedGroupsAbsentFromBackup(
          currentGroupRepoSnapshot?.groups ?? [],
          restoredGroupSnapshot.groups,
          accountKey,
        )
        : new Set<string>();
      for (const gid of allDeletedGroupIds) removedUnpublishedGroupIds.delete(gid);
      for (const row of restoredGroupSnapshot?.deletionTombstones ?? []) {
        if (row.accountKey === accountKey && row.clearedAt === undefined) removedUnpublishedGroupIds.delete(row.groupId);
      }
      for (const row of restoredGroupSnapshot?.deletionJournals ?? []) {
        if (row.accountKey === accountKey && row.status === 'completed') removedUnpublishedGroupIds.delete(row.groupId);
      }
      const backupLocalGroupIds = new Set((restoredGroupSnapshot?.groups ?? []).filter((group: any) =>
        !group.publicationIntent && (group.publicationState === 'local_only' ||
          (!group.publicationState && group.provenance?.kind === 'local')),
      ).map((group: any) => group.id));
      const currentGroupIds = new Set((currentGroupRepoSnapshot?.groups ?? []).map((group: any) => group.id));
      const backupPublishedMissingIds = new Set((restoredGroupSnapshot?.groups ?? []).filter((group: any) =>
        !backupLocalGroupIds.has(group.id) && !currentGroupIds.has(group.id) && !allDeletedGroupIds.has(group.id) &&
        (group.publicationState === 'published' || Boolean(group.publicationIntent) || group.provenance?.kind === 'remote'),
      ).map((group: any) => group.id));
      const backupSnapshotAffectedIds = new Set([...backupLocalGroupIds, ...backupPublishedMissingIds]);
      const currentAffectedLocalGroupIds = new Set((currentGroupRepoSnapshot?.groups ?? []).filter((group: any) => {
        const localOnly = !group.publicationIntent && (group.publicationState === 'local_only' ||
          (!group.publicationState && group.provenance?.kind === 'local'));
        return localOnly && (backupLocalGroupIds.has(group.id) || removedUnpublishedGroupIds.has(group.id));
      }).map((group: any) => group.id));
      const pendingRestoreOperation = [
        ...(currentGroupRepoSnapshot?.recoveryOutbox ?? []).filter((operation: any) => currentAffectedLocalGroupIds.has(operation.groupId)),
        ...(restoredGroupSnapshot?.recoveryOutbox ?? []).filter((operation: any) => backupSnapshotAffectedIds.has(operation.groupId)),
      ].some((operation: any) => operation.status === 'pending' || operation.status === 'leased');
      const unresolvedRestoreConflict = [
        ...(currentGroupRepoSnapshot?.unresolvedConflicts ?? []).filter((conflict: any) => currentAffectedLocalGroupIds.has(conflict.groupId)),
        ...(restoredGroupSnapshot?.unresolvedConflicts ?? []).filter((conflict: any) => backupSnapshotAffectedIds.has(conflict.groupId)),
      ].some((conflict: any) => !conflict.resolvedAt);
      if ((pendingRestoreOperation || unresolvedRestoreConflict) && !isLegacyPersonal) {
        throw new Error('Resolve pending synchronization operations and conflicts for affected unpublished groups before restoring this backup.');
      }

      const existingUnlinkedKeys = new Set(
        rawTransactions
          .map((tx) => tx.originalGroupPostingKey)
          .filter((key): key is string => Boolean(key))
      );
      const paymentIds = new Set(rawTransactions.map(tx => tx.id));
      const retainedPayments = (latestDataForBackupRef.current.transactions as Transaction[]).filter(tx => {
        if (!tx.isHistoricalGroupPayment || paymentIds.has(tx.id)) return false;
        const paymentGroupId = tx.groupId || parseGroupIdFromPostingKey(tx.groupPostingKey);
        if (paymentGroupId && modeBGroupIds.has(paymentGroupId)) return false;
        if (paymentGroupId && removedUnpublishedGroupIds.has(paymentGroupId)) return false;
        if (tx.groupPostingKey && existingUnlinkedKeys.has(tx.groupPostingKey)) return false;
        return true;
      });
      const existingAccounts: Account[] = latestDataForBackupRef.current.accounts;
      const restoredAccountIds = new Set(rawAccounts.map(account => account.id));
      let missingPaymentAccount = false;
      for (const payment of retainedPayments) {
        for (const accountId of [payment.fromAccountId, payment.toAccountId]) {
          if (!accountId || restoredAccountIds.has(accountId)) continue;
          const originalAccount = existingAccounts.find(account => account.id === accountId);
          if (originalAccount) {
            rawAccounts.push(originalAccount);
            restoredAccountIds.add(accountId);
          } else missingPaymentAccount = true;
        }
        rawTransactions.push(payment);
      }

      const recalculatedHoldings = (restored.holdings || []).map((h: InvestmentHolding) =>
        h.transactions && h.transactions.length > 0
          ? recomputeHoldingFromLedger(h, h.transactions)
          : h
      );

      // Strip any Mode B group ledger entries that originated from an older pre-deletion backup.
      for (const deletedGroupId of modeBGroupIds) {
        const stripped = removeGroupFromLedgerState(
          deletedGroupId,
          {
            accounts: rawAccounts,
            transactions: rawTransactions,
            debts: rawDebts,
            groupExpenses: rawGroupExpenses,
            holdings: recalculatedHoldings,
            groupSettlementLinks: rawSettlementLinks,
          },
          { groupPostingHeads: rawPostingHeads, groupSettlementLinks: rawSettlementLinks }
        );
        rawAccounts = stripped.nextAccounts;
        rawTransactions = stripped.nextTransactions;
        rawDebts = stripped.nextDebts;
        rawGroupExpenses = stripped.nextGroupExpenses;
        rawPostingHeads = stripped.nextGroupPostingHeads;
        rawSettlementLinks = stripped.nextGroupSettlementLinks;
      }

      rawTransactions = deduplicateRestoredGroupTransactions(
        rawTransactions,
        modeBGroupIds,
        rawSettlementLinks,
      );

      const recalculated = recalculateBalances(rawAccounts, rawTransactions, recalculatedHoldings);

      const fullData = {
        accounts: recalculated,
        monthlyBudgets: restoredMonthlyBudgets(restored, latestDataForBackupRef.current.monthlyBudgets),
        categories: Array.isArray(restored.categories) && restored.categories.length > 0 ? restored.categories : data.categories,
        transactions: rawTransactions,
        holdings: recalculatedHoldings,
        debts: rawDebts,
        recurring: Array.isArray(restored.recurring) ? restored.recurring : [],
        loans: Array.isArray(restored.loans) ? restored.loans : [],
        bulkActions: Array.isArray(restored.bulkActions) ? restored.bulkActions : [],
        groups: (isLegacyPersonal
          ? (latestDataForBackupRef.current.groups || [])
          : (Array.isArray(restored.groups) ? restored.groups : [])
        ).filter((g: ExpenseGroup) => !allDeletedGroupIds.has(g.id)),
        groupExpenses: rawGroupExpenses.filter((ge: GroupExpense) => !allDeletedGroupIds.has(ge.groupId)),
        groupPostingHeads: rawPostingHeads,
        groupSettlementLinks: rawSettlementLinks,
        modeBRemovedGroupTombstones: mergedModeBTombstones,
        deletedGroupTombstones: mergedDeletedTombstones,
        sips: Array.isArray(restored.sips) ? restored.sips : [],
        sipExecutions: Array.isArray(restored.sipExecutions) ? restored.sipExecutions : [],
        userProfile: restored.userProfile || data.userProfile,
        bin: Array.isArray(restored.bin) ? pruneExpiredBinItems(restored.bin) : (data.bin || []),
        accountAdjustments: Array.isArray(restored.accountAdjustments) ? restored.accountAdjustments : [],
        settings: {
          ...data.settings,
          ...(restored.settings || {}),
        },
      };

      const existingIdbSet = new Set(idbTombstones.map(t => t.groupId));
      const restoreCheckpoint: BackupRestoreCheckpoint = {
        version: 1,
        status: 'prepared',
        restorePhase: 'prepared',
        restoreId: crypto.randomUUID(),
        accountKey,
        groupRestoreMode: isLegacyPersonal ? legacyGroupRestoreMode : 'coordinated',
        groupAccountUid: uid,
        ...(legacyResetGroupIds ? { legacyResetGroupIds } : {}),
        personalData: fullData,
        ...(restoredGroupSnapshot ? { groupSnapshot: restoredGroupSnapshot } : {}),
        deletedGroupIds: [...allDeletedGroupIds],
        removedUnpublishedGroupIds: [...removedUnpublishedGroupIds],
        tombstonesToApply: [...allDeletedGroupIds].filter(gid => !existingIdbSet.has(gid)).map(gid => {
          const deleted = Object.values(mergedDeletedTombstones).find(row => row.groupId === gid &&
            (!row.accountKey || row.accountKey === accountKey));
          const modeB = Object.values(mergedModeBTombstones).find(row => row.groupId === gid &&
            (!row.accountKey || row.accountKey === accountKey));
          return {
            groupId: gid, accountKey, deletedBy: uid,
            deletedAt: modeB?.removedAt ?? deleted?.deletedAt ?? Date.now(),
            deletionMode: modeBGroupIds.has(gid) ? 'remove_ledger' : deleted?.deletionMode ?? 'keep_ledger',
          };
        }),
      };
      if (typeof indexedDB === 'undefined') {
        throw new Error('Could not durably prepare the coordinated restore checkpoint. No backup data was replaced.');
      }

      let reconcileReport: Awaited<ReturnType<typeof reconcileRestoredGroupsWithCloud>> | null = null;
      let reconcileWarning: string | null = null;
      // Mirror restored Mode A / Mode B tombstones and restore active group snapshot into IDB
      // so deleted groups never resurrect and restored published groups reconcile safely with cloud.
      await commitCoordinatedBackupRestore({
        preparedCheckpoint: restoreCheckpoint,
        completedCheckpoint: { version: 1, status: 'completed' },
        writeCheckpoint: async checkpoint => {
          const saved = await idbSet(BACKUP_RESTORE_CHECKPOINT_KEY, checkpoint);
          if (saved) preparedDurably = checkpoint.status === 'prepared';
          return saved;
        },
        clearCheckpoint: async () => { await idbDelete(BACKUP_RESTORE_CHECKPOINT_KEY); },
        restoreGroupData: async () => {
          if ((getCurrentUID() ?? 'user_me') !== uid) throw new Error('The signed-in account changed before restoring groups.');
          const result = await restorePreparedGroupSnapshot(restoreCheckpoint);
          if (isLegacyPersonal && legacyGroupRestoreMode === 'legacy-reset') {
            stripResetGroupMirrors(fullData, result.skippedDeletedGroupIds);
          }
          for (const gid of allDeletedGroupIds) {
            tombstonedGroupIdsRef.current.add(`${accountKey}::${gid}`);
          }
          if (!isLegacyPersonal && uid !== 'user_me' && !result.alreadyApplied && getCurrentUID() === uid) {
            try {
              reconcileReport = await reconcileRestoredGroupsWithCloud({ repo: getGlobalGroupRepository(), uid, accountKey });
            } catch (reconErr) {
              reconcileWarning = reconErr instanceof Error
                ? reconErr.message
                : 'Could not verify cloud group status right now; local backup state preserved.';
            }
          }
        },
        markGroupApplied: async () => idbSet(BACKUP_RESTORE_CHECKPOINT_KEY, {
          ...restoreCheckpoint,
          restorePhase: 'group-applied',
          ...(legacyGroupRestoreMode === 'legacy-reset' ? { legacyResetGroupIds: restoreCheckpoint.legacyResetGroupIds ?? [] } : {}),
        }),
        persistPersonalData: async () => {
          if ((getCurrentUID() ?? 'user_me') !== uid) throw new Error('The signed-in account changed before restoring the personal ledger.');
          storageWriter.scheduleSave(fullData);
          return storageWriter.flushDurable();
        },
        markPersonalApplied: async () => idbSet(BACKUP_RESTORE_CHECKPOINT_KEY, {
          ...restoreCheckpoint,
          restorePhase: 'personal-applied',
          ...(legacyGroupRestoreMode === 'legacy-reset' ? { legacyResetGroupIds: restoreCheckpoint.legacyResetGroupIds ?? [] } : {}),
        }),
      });
      latestDataForBackupRef.current = fullData;
      setData(fullData);
      setGroupAccountingRestoreVersion(version => version + 1);

      const unlockNote = decryptResult.unlockedVia === 'account'
        ? `Unlocked with account (${googleUser?.email || 'credentials'})`
        : 'Recalculated balances from source';

      let restoreMessage = `Encrypted backup verified & restored successfully! (${unlockNote})`;
      let restoreTone: 'success' | 'info' = 'success';
      if (missingPaymentAccount) {
        restoreMessage = 'Backup restored. A retained group payment has a missing account.';
        restoreTone = 'info';
      } else if (reconcileWarning) {
        restoreMessage = `Backup restored locally. ${reconcileWarning}`;
        restoreTone = 'info';
      } else if (reconcileReport && reconcileReport.lockedTerminalCount > 0) {
        restoreMessage = `Backup restored. ${reconcileReport.lockedTerminalCount} cloud-closed group${reconcileReport.lockedTerminalCount === 1 ? ' stays' : 's stay'} read-only local history.`;
        restoreTone = 'info';
      } else if (reconcileReport && reconcileReport.networkDeferredCount > 0) {
        restoreMessage = 'Backup restored locally. Cloud group checks will complete once back online.';
        restoreTone = 'info';
      }

      showToast(restoreMessage, restoreTone);
      return { success: true, message: restoreMessage };
    } catch (e: any) {
      console.warn('[BackupRestore]', e);
      const msg = e?.message || 'Failed to decrypt and restore backup file';
      if (preparedDurably) {
        setStorageRecoveryIssue(`Backup restore is incomplete. ${msg}`);
        setIsStorageHydrated(false);
      }
      showToast(msg, 'error');
      return { success: false, requiresPassword: false, message: msg };
    } finally {
      backupRestoreRunningRef.current = false;
    }
  };

  const createLocalSnapshotNow = async (note?: string): Promise<boolean> => {
    try {
      const exportPayload = await buildExportStateWithActiveTombstones(latestDataForBackupRef.current);
      const snap = await createLocalEncryptedSnapshot(
        exportPayload,
        note,
        googleUser
          ? { uid: googleUser.uid, email: googleUser.email, displayName: googleUser.displayName }
          : null
      );
      showToast(`Encrypted local snapshot saved: ${snap.fileName}`, 'success');
      return true;
    } catch (e: any) {
      console.warn('[CreateSnapshotNow]', e);
      showToast('Failed to create encrypted snapshot', 'error');
      return false;
    }
  };

  // User Authentication & Cloud Sync Actions
  const loginWithGoogle = async (): Promise<User | null> => {
    try {
      const { user } = await signInWithGoogle();
      setGoogleUser(user);
      if (user && !isAccountDeletionInProgress(user.uid)) {
        const cleanEmail = user.email ? user.email.toLowerCase().trim() : '';
        const cleanName = user.displayName?.trim() || '';
        const emailVerified = user.emailVerified !== false && Boolean(cleanEmail);
        const tracked = await trackUserSignIn({
          uid: user.uid,
          email: cleanEmail || null,
          displayName: cleanName || data.settings?.userProfile?.name || null,
          photoURL: user.photoURL,
          emailVerified,
          mobile: data.settings?.userProfile?.uid === user.uid && isValidIndianMobile(data.settings?.userProfile?.mobile)
            ? data.settings?.userProfile?.mobile
            : null,
        });
        const cached = tracked || loadRegisteredProfileCache(user.uid);
        if (cleanEmail) {
          const resolvedMobile = cached?.mobile || '';
          const resolvedName = cleanName || cached?.name || data.settings?.userProfile?.name || cleanEmail.split('@')[0];
          updateUserProfile({
            uid: user.uid,
            name: resolvedName,
            email: cleanEmail,
            mobile: resolvedMobile,
            emailVerified,
            registrationCompleted: cached?.registrationCompleted === true,
            registeredAt: cached?.registeredAt,
          }, { silent: true, registrationConfirmed: true });
        }
        showToast(`Signed in with Google as ${cleanName ? cleanName + ' (' + cleanEmail + ')' : cleanEmail}`, 'success');
      }
      return user;
    } catch (err: any) {
      const code = String(err?.code || '');
      const msg = String(err?.message || '');
      const isCancelled =
        Boolean(err?.isCancelled) ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        msg.includes('popup-closed-by-user') ||
        msg.includes('cancelled-popup-request');

      if (isCancelled) {
        showToast('Google sign-in was cancelled.', 'info');
        return null;
      }

      console.warn('Google sign-in notice:', err);
      showToast(err?.message || 'Google sign-in failed. Please try again.', 'error');
      return null;
    }
  };

  const loginWithEmail = async (email: string, pass: string): Promise<User | null> => {
    try {
      const user = await signInWithEmail(email, pass);
      setGoogleUser(user);
      if (user?.email) {
        const cleanEmail = user.email.toLowerCase().trim();
        updateUserProfile({
          email: cleanEmail,
          name: user.displayName || data.settings?.userProfile?.name || cleanEmail.split('@')[0],
        });
      }
      showToast(`Signed in as ${user.email}`, 'success');
      return user;
    } catch (err: any) {
      console.warn('Email sign-in error:', err);
      showToast(err?.message || 'Email or password incorrect', 'error');
      return null;
    }
  };

  const registerWithEmail = async (email: string, pass: string, name?: string): Promise<User | null> => {
    try {
      const user = await signUpWithEmail(email, pass, name);
      setGoogleUser(user);
      if (user?.email) {
        const cleanEmail = user.email.toLowerCase().trim();
        updateUserProfile({
          email: cleanEmail,
          name: name?.trim() || user.displayName || data.settings?.userProfile?.name || cleanEmail.split('@')[0],
        });
      }
      showToast(`Account created for ${user.email}`, 'success');
      return user;
    } catch (err: any) {
      console.warn('Email registration error:', err);
      showToast(err?.message || 'Registration failed', 'error');
      return null;
    }
  };

  const linkEmailAccount = (name: string, email: string): boolean => {
    const cleanEmail = (email || '').toLowerCase().trim();
    const cleanName = (name || '').trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      showToast('Please enter a valid email address', 'error');
      return false;
    }
    const resolvedName = cleanName || data.settings?.userProfile?.name || cleanEmail.split('@')[0];
    updateUserProfile({
      name: resolvedName,
      email: cleanEmail,
    });
    showToast(`Updated profile email to ${cleanEmail}`, 'info');
    return true;
  };

  const logoutAccount = async () => {
    try {
      await signOutGoogle();
      setGoogleUser(null);
      updateUserProfile({
        uid: undefined,
        email: '',
        mobile: '',
        emailVerified: false,
        registrationCompleted: false,
      }, { silent: true });
      showToast('Logged out of account', 'info');
    } catch (err: any) {
      console.warn('Logout error:', err);
      setGoogleUser(null);
      updateUserProfile({
        uid: undefined,
        email: '',
        mobile: '',
        emailVerified: false,
        registrationCompleted: false,
      }, { silent: true });
      showToast('Logged out of account', 'info');
    }
  };

  const connectGoogleDrive = async () => {
    try {
      const user = await verifyGoogleSession(googleUser) ?? await loginWithGoogle();
      if (!user) return;
      const token = await getOrRefreshDriveToken(false, true);
      if (!token || getCurrentUID() !== user.uid) throw new Error('Drive file access was not granted.');
      setDriveAuthorizedUid(user.uid);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Google Drive authorization failed.', 'error');
    }
  };

  const disconnectGoogleDrive = async () => {
    try {
      await signOutGoogle();
      setGoogleUser(null);
      updateUserProfile({
        uid: undefined,
        email: '',
        mobile: '',
        emailVerified: false,
        registrationCompleted: false,
      }, { silent: true });
      showToast('Disconnected from Google Drive', 'info');
    } catch (err: any) {
      console.warn('Disconnect Drive error:', err);
      setGoogleUser(null);
      updateUserProfile({
        uid: undefined,
        email: '',
        mobile: '',
        emailVerified: false,
        registrationCompleted: false,
      }, { silent: true });
    }
  };

  const isGoogleDriveConnected = Boolean(googleUser && driveAuthorizedUid === googleUser.uid && getGoogleAccessToken());

  const backupToGoogleDrive = async (passphrase?: string): Promise<DriveBackupFile> => {
    const token = await getOrRefreshDriveToken(false, true);
    if (!token || !googleUser || getCurrentUID() !== googleUser.uid) {
      throw new Error('Google Drive is not connected. Please sign in with Google first.');
    }
    setDriveAuthorizedUid(googleUser.uid);
    const exportPayload = await buildExportStateWithActiveTombstones(latestDataForBackupRef.current);
    const encryptedContent = await encryptBackupData(exportPayload, {
      user: googleUser
        ? { uid: googleUser.uid, email: googleUser.email, displayName: googleUser.displayName }
        : null,
      customPassword: passphrase,
    });
    const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const fileName = `FinSync_Cloud_${dateStr}.finsync.enc`;
    const res = await uploadEncryptedBackupToDrive(fileName, encryptedContent, token, {
      isAutoBackup: false,
      onConfirmedUpload: (file) => {
        if (googleUser && getCurrentUID() === googleUser.uid) {
          recordSuccessfulCloudBackup(googleUser.uid, file);
        }
      },
    });
    if (!googleUser || getCurrentUID() !== googleUser.uid) {
      throw new Error('The Google Drive account changed during the backup.');
    }
    showToast('Encrypted backup successfully uploaded to Google Drive!', 'success');
    return res;
  };

  const downloadDriveBackupFile = async (fileId: string, fileName: string): Promise<void> => {
    let token = await getOrRefreshDriveToken();
    if (!token) {
      throw new Error('Google Drive is not connected.');
    }
    const encryptedContent = await downloadDriveBackup(fileId, token);
    const result = await fileService.exportAndShare({
      filename: fileName || `FinSync_Backup_${fileId}.finsync.enc`,
      content: encryptedContent,
      mimeType: 'application/octet-stream',
      title: 'FinSync Google Drive Backup',
      dialogTitle: 'Download / Save Backup',
      subfolder: MANUAL_BACKUP_SUBFOLDER,
    });
    if (!result.success) throw new Error('The backup file could not be saved.');
    showToast('Backup file export completed', 'success');
  };

  const restoreFromGoogleDrive = async (
    fileId: string,
    passphrase?: string,
    confirmRestore?: (kind: BackupRestoreConfirmationKind) => Promise<BackupRestoreDecision> | BackupRestoreDecision,
  ): Promise<{ success: boolean; requiresPassword?: boolean; message?: string }> => {
    const token = await getOrRefreshDriveToken();
    if (!token) {
      throw new Error('Google Drive is not connected. Please sign in with Google first.');
    }
    const encryptedContent = await downloadDriveBackup(fileId, token);
    return await restoreEncryptedBackup(encryptedContent, passphrase, confirmRestore);
  };

  const listGoogleDriveBackups = async (): Promise<DriveBackupFile[]> => {
    // Use the auth service as the cold-start source of truth: onboarding may
    // call this immediately after login before the React user state rerenders.
    const requestedUid = googleUser?.uid ?? getCurrentUID();
    if (!requestedUid || getCurrentUID() !== requestedUid) return [];
    let token: string;
    try {
      token = await getOrRefreshDriveToken();
    } catch (error) {
      if (getCurrentUID() === requestedUid) markCloudBackupListFailed(requestedUid);
      throw error;
    }
    if (getCurrentUID() !== requestedUid) return [];
    if (!token) {
      markCloudBackupListFailed(requestedUid);
      throw new Error('Google Drive is not connected.');
    }

    const request = beginCloudBackupListRequest(requestedUid);
    try {
      const files = await listDriveBackups(token);
      if (getCurrentUID() === requestedUid) {
        reconcileAvailableCloudBackups(requestedUid, files, request);
      }
      return files;
    } catch (error) {
      if (getCurrentUID() === requestedUid) markCloudBackupListFailed(requestedUid);
      throw error;
    }
  };

  const deleteGoogleDriveBackup = async (fileId: string): Promise<void> => {
    const requestedUid = googleUser?.uid;
    if (!requestedUid || getCurrentUID() !== requestedUid) return;
    let token = await getOrRefreshDriveToken();
    if (!token) return;
    await deleteDriveBackup(fileId, token);
    if (getCurrentUID() === requestedUid) recordDeletedCloudBackup(requestedUid, fileId);
    showToast('Backup removed from Google Drive', 'info');
  };

  const initializeLocalLedger = async (
    settingsOverrides: Partial<AppSettings>,
    options: LocalLedgerInitializationOptions = {},
  ) => {
    if (backupRestoreRunningRef.current) throw new Error('Finish the pending backup restore before completing setup.');
    if (resetToZeroPendingRef.current) throw new Error('Local setup is already being saved.');
    const uid = getCurrentUID() ?? 'user_me';
    const backupCheckpoint = await idbGet<BackupRestoreCheckpoint>(BACKUP_RESTORE_CHECKPOINT_KEY);
    if (backupCheckpoint?.status === 'prepared') throw new Error('Finish the pending backup restore before completing setup.');
    const previousCheckpoint = await idbGet<ResetToZeroCheckpoint>(RESET_TO_ZERO_CHECKPOINT_KEY);
    if ((getCurrentUID() ?? 'user_me') !== uid) throw new Error('The signed-in account changed during setup.');
    if (previousCheckpoint?.status === 'prepared' &&
        (previousCheckpoint.ownerUid !== uid || previousCheckpoint.clearLocalGroups || previousCheckpoint.kind !== 'onboarding')) {
      throw new Error('Finish local recovery before completing setup.');
    }

    const current = latestDataForBackupRef.current;
    const isFreshInstall = !persistedLedgerRef.current;
    const shouldProvisionStarterAccounts = options.provisionStarterAccounts ??
      (isFreshInstall || current.settings?.onboardingInProgress === true);
    const starterAccounts = options.starterAccounts ?? [];
    const shouldEnsureDebt = options.ensureDebtLedger ?? shouldProvisionStarterAccounts;
    const shouldEnsureDemat = options.ensureDematAccount ?? shouldProvisionStarterAccounts;
    const roundCurrency = (value: unknown) => {
      const numeric = typeof value === 'number' ? value : Number(value);
      return Number.isFinite(numeric) ? Math.round(numeric * 100) / 100 : 0;
    };
    const existingAccounts: Account[] = Array.isArray(current.accounts) ? current.accounts : [];
    const nextAccounts = [...existingAccounts];
    const accountKey = (name: string, type: string) => `${name.trim().toLowerCase()}::${type}`;
    const existingKeys = new Set(nextAccounts.map(account => accountKey(account.name, account.type)));
    let hasEligibleCashWallet = nextAccounts.some(account =>
      (account.type === 'cash' || account.type === 'wallet') && isOrdinaryTransactionAccount(account),
    );

    if (shouldProvisionStarterAccounts) {
      for (const starter of starterAccounts) {
        const name = starter.name.trim();
        if (!name) continue;
        if (starter.type === 'cash' && hasEligibleCashWallet) continue;
        const key = accountKey(name, starter.type);
        if (existingKeys.has(key) && !(starter.type === 'cash' && !nextAccounts.some(account =>
          accountKey(account.name, account.type) === key && isOrdinaryTransactionAccount(account),
        ))) continue;
        const initialBalance = roundCurrency(starter.initialBalance);
        nextAccounts.push({
          ...starter,
          name,
          id: `acc_onboarding_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          initialBalance,
          balance: initialBalance,
          openingDate: starter.openingDate || toInputDate(new Date()),
          createdAt: new Date().toISOString(),
          order: nextAccounts.length,
        });
        existingKeys.add(key);
        if (starter.type === 'cash') hasEligibleCashWallet = true;
      }
    }

    if (shouldEnsureDebt && !nextAccounts.some(account =>
      account.id === SYSTEM_DEBT_ACCOUNT_ID || account.isSystemDebtAccount || account.type === 'debt')) {
      nextAccounts.push({ ...DEFAULT_DEBT_ACCOUNT, order: nextAccounts.length, createdAt: new Date().toISOString() });
    }

    if (shouldEnsureDemat) {
      const dematResult = ensureCanonicalDematAccount(nextAccounts);
      nextAccounts.splice(0, nextAccounts.length, ...dematResult.accounts);
    }

    const preparedData = previousCheckpoint?.status === 'prepared'
      ? previousCheckpoint.personalData
      : {
          ...current,
          resetToZeroVersion: undefined,
          accounts: recalculateBalances(nextAccounts, current.transactions || [], current.holdings || []),
          settings: { ...(current.settings || {}), ...settingsOverrides },
        };
    const checkpoint: ResetToZeroCheckpoint = previousCheckpoint?.status === 'prepared'
      ? previousCheckpoint
      : {
          version: 1,
          status: 'prepared',
          kind: 'onboarding',
          ownerUid: uid,
          clearLocalGroups: false,
          personalData: preparedData,
        };
    if (!await idbSet(RESET_TO_ZERO_CHECKPOINT_KEY, checkpoint)) {
      throw new Error('Could not prepare local ledger setup.');
    }

    resetToZeroPendingRef.current = true;
    try {
      if ((getCurrentUID() ?? 'user_me') !== uid) throw new Error('The signed-in account changed during setup.');
      setSelectedAccountId(null);
      setSelectedDebtId(null);
      const personalData = clearResetMonthlyBudgets(preparedData);
      latestDataForBackupRef.current = personalData;
      setData(personalData);
      storageWriter.scheduleSave(personalData);
      if (!await storageWriter.flushDurable()) {
        throw new Error('Could not save the local ledger. Retry setup.');
      }
      if (!await idbSet(RESET_TO_ZERO_CHECKPOINT_KEY, { ...checkpoint, status: 'completed' })) {
        throw new Error('Could not finish saving local ledger setup. Retry setup.');
      }
      await idbDelete(RESET_TO_ZERO_CHECKPOINT_KEY);
      persistedLedgerRef.current = true;
      setIsFreshInstall(false);
    } finally {
      resetToZeroPendingRef.current = false;
    }
  };

  const clearLocalAccountAfterDeletion = async (uid: string) => {
    if (getCurrentUID() !== uid || latestGoogleUserRef.current?.uid !== uid) {
      throw new Error('The signed-in account changed before local cleanup.');
    }
    setDriveAuthorizedUid(null);
    const email = latestGoogleUserRef.current.email?.trim().toLowerCase();
    const clearProfile = (current: typeof data) => {
      const profile: UserProfile | undefined = current.settings?.userProfile;
      if (!profile || (profile.uid !== uid &&
          (profile.uid || !email || profile.email?.trim().toLowerCase() !== email))) return current;
      return { ...current, settings: { ...current.settings, userProfile: defaultUserProfile } };
    };
    const current = latestDataForBackupRef.current;
    const cleaned = clearProfile(current);
    if (cleaned === current) return;
    storageWriter.scheduleSave(cleaned);
    if (!await storageWriter.flushDurable()) {
      throw new Error('Could not save the local profile cleanup. Retry to finish account deletion.');
    }
    if (getCurrentUID() !== uid) throw new Error('The signed-in account changed during local cleanup.');
    setData((prev: typeof data) => {
      const next = clearProfile(prev);
      latestDataForBackupRef.current = next;
      return next;
    });
  };

  const latestActionsRef = useRef<AppActionsContextType>(null as unknown as AppActionsContextType);
  latestActionsRef.current = {
    setActiveTab,
    setSelectedAccountId,
    setSelectedHoldingId,
    setDrilldownCategory,
    setSelectedDebtId,
    setSelectedGroupId,
    closeTransactionModal,
    openTransactionModal,
    setIsSearchModalOpen,
    setIsDebtsModalOpen,
    openSplitExpenses,
    openDebts,
    setIsRecurringModalOpen,
    setIsSettingsModalOpen,
    setSettingsInitialTab,
    setSettingsTargetSection,
    openSettingsTab,
    setIsCustomizeModalOpen,
    setIsCategoriesModalOpen,
    setIsInvestmentCSVModalOpen,
    setIsTradeModalOpen,
    openTradeModal,
    setIsProfileModalOpen,
    setIsProfileHubOpen,
    setIsAllTransactionsModalOpen,
    openAllTransactionsFiltered,
    setIsAnalysisExportModalOpen,
    setAnalysisExportInitialScope,
    openAnalysisExportModal,
    setIsHtmlReportViewerOpen,
    setHtmlReportPayload,
    openHtmlReportViewer,
    closeHtmlReportViewer,
    setIsLoansModalOpen,
    setIsExtendedToolsOpen,
    markModalOpenedFromTools,
    clearModalOpenedFromTools,
    handleModalToolClosed,
    setIsNotificationsModalOpen,
    setIsNetWorthModalOpen,
    setIsBulkActionsModalOpen,
    setIsBudgetModalOpen,
    openBudgetModal,
    setIsCalendarModalOpen,
    openCalendarModal,
    updateUserProfile,
    addLoan,
    updateLoan,
    deleteLoan,
    payLoanEmi,
    prepayLoan,
    getAccountPassbook,
    addTransaction,
    saveMonthlyBudget,
    updateTransaction,
    deleteTransaction,
    addAccount,
    updateAccount,
    deleteAccount,
    reorderAccounts,
    archiveAccount,
    unarchiveAccount,
    reconcileAccountBalance,
    adjustAccountBalance,
    updateAccountAdjustment,
    deleteAccountAdjustment,
    getAccountAdjustments,
    payCreditCardBill,
    addCategory,
    updateCategory,
    deleteCategory,
    reorderCategories,
    addHolding,
    updateHolding,
    deleteHolding,
    addHoldingTransaction,
    addMultipleHoldingTransactions,
    updateHoldingTransaction,
    deleteHoldingTransaction,
    recordInvestmentAction,
    importStocksWithTransfers,
    importMutualFundsWithTransfers,
    exportStocksCSVData,
    exportMutualFundsCSVData,
    addDebt,
    updateDebt,
    deleteDebt,
    reserveGroupContactMemberId,
    syncGroupContacts,
    addDebtContact,
    mergeDuplicateDebtContacts,
    recordDebtTransaction,
    updateDebtTransaction,
    deleteDebtRecord,
    archiveDebtContact,
    unarchiveDebtContact,
    deleteGroupExpense,
    deleteGroupSettlement,
    hardDeleteGroupFromLedger,
    previewGroupLedgerRemoval,
    applyGroupDeletionToPersonalLedger,
    clearModeBGroupTombstone,
    clearModeAGroupTombstone,
    markGroupTombstonedLocally,
    verifyGroupDeletionLedgerState,
    unlinkTransactionFromDeletedGroup,
    isLinkedGroupDeletedLocally,
    syncGroupExpenseToPassbookAndDebts,
    syncGroupSettlementToPassbookAndDebts,
    attributeGroupSettlementToLocalAccount,
    linkGroupSettlementToExistingTransaction,
    unlinkGroupSettlementFromTransaction,
    isGroupExpenseLinkedTransaction,
    addRecurring,
    updateRecurring,
    deleteRecurring,
    executeRecurringNow,
    isRecurringAlreadyExecuted: checkIsRecurringExecuted,
    setIsSipManagerOpen,
    addSipSchedule,
    updateSipSchedule,
    deleteSipSchedule,
    deleteSipExecution,
    clearSipExecutions,
    toggleSipStatus,
    runSipWorkerNow,
    syncMarketPrices,
    getHoldingMarketPrice,
    autoUpdateMutualFundsNav,
    updateSingleHoldingNav,
    linkHoldingAmfiScheme,
    updateSettings,
    setTheme,
    toggleTheme,
    isFeatureUnlocked,
    toggleFeatureLock,
    setFeatureLock,
    unlockAllFeatures,
    exportCSV,
    importCSVFile,
    setPendingCsvDuplicates,
    handleConfirmSkipDuplicates,
    handleConfirmImportAll,
    revertBulkAction,
    deleteBulkActionLog,
    addBulkTransactions,
    exportEncryptedBackup,
    restoreEncryptedBackup,
    createLocalSnapshotNow,
    setIsBackupModalOpen,
    openBackupModal,
    loginWithGoogle,
    loginWithEmail,
    registerWithEmail,
    linkEmailAccount,
    logoutAccount,
    connectGoogleDrive,
    disconnectGoogleDrive,
    backupToGoogleDrive,
    restoreFromGoogleDrive,
    listGoogleDriveBackups,
    deleteGoogleDriveBackup,
    downloadDriveBackupFile,
    recalculateAllBalances,
    initializeLocalLedger,
    clearLocalAccountAfterDeletion,
    unlockApp,
    lockApp,
    setAppLockConfig,
    showToast,
    dismissToast,
    restoreFromBin,
    deletePermanentlyFromBin,
    emptyBin,
    restoreAllFromBin,
    setIsBinOpen,
    openBin,
    startLiveTour,
    nextLiveTourStep,
    prevLiveTourStep,
    goToLiveTourStep,
    stopLiveTour,
  };

  const actionsValue = useMemo<AppActionsContextType>(
    () => ({
      setActiveTab: (...args) => latestActionsRef.current.setActiveTab(...args),
      setSelectedAccountId: (...args) => latestActionsRef.current.setSelectedAccountId(...args),
      setSelectedHoldingId: (...args) => latestActionsRef.current.setSelectedHoldingId(...args),
      setDrilldownCategory: (...args) => latestActionsRef.current.setDrilldownCategory(...args),
      setSelectedDebtId: (...args) => latestActionsRef.current.setSelectedDebtId(...args),
      setSelectedGroupId: (...args) => latestActionsRef.current.setSelectedGroupId(...args),
      closeTransactionModal: () => latestActionsRef.current.closeTransactionModal(),
      openTransactionModal: (...args) => latestActionsRef.current.openTransactionModal(...args),
      setIsSearchModalOpen: (...args) => latestActionsRef.current.setIsSearchModalOpen(...args),
      setIsDebtsModalOpen: (...args) => latestActionsRef.current.setIsDebtsModalOpen(...args),
      openSplitExpenses: (...args) => latestActionsRef.current.openSplitExpenses(...args),
      openDebts: (...args) => latestActionsRef.current.openDebts(...args),
      setIsRecurringModalOpen: (...args) => latestActionsRef.current.setIsRecurringModalOpen(...args),
      setIsSettingsModalOpen: (...args) => latestActionsRef.current.setIsSettingsModalOpen(...args),
      setSettingsInitialTab: (...args) => latestActionsRef.current.setSettingsInitialTab(...args),
      setSettingsTargetSection: (...args) => latestActionsRef.current.setSettingsTargetSection(...args),
      openSettingsTab: (...args) => latestActionsRef.current.openSettingsTab(...args),
      setIsCustomizeModalOpen: (...args) => latestActionsRef.current.setIsCustomizeModalOpen(...args),
      setIsCategoriesModalOpen: (...args) => latestActionsRef.current.setIsCategoriesModalOpen(...args),
      setIsInvestmentCSVModalOpen: (...args) => latestActionsRef.current.setIsInvestmentCSVModalOpen(...args),
      setIsTradeModalOpen: (...args) => latestActionsRef.current.setIsTradeModalOpen(...args),
      openTradeModal: (...args) => latestActionsRef.current.openTradeModal(...args),
      setIsProfileModalOpen: (...args) => latestActionsRef.current.setIsProfileModalOpen(...args),
      setIsProfileHubOpen: (...args) => latestActionsRef.current.setIsProfileHubOpen(...args),
      setIsAllTransactionsModalOpen: (...args) => latestActionsRef.current.setIsAllTransactionsModalOpen(...args),
      openAllTransactionsFiltered: (...args) => latestActionsRef.current.openAllTransactionsFiltered(...args),
      setIsAnalysisExportModalOpen: (...args) => latestActionsRef.current.setIsAnalysisExportModalOpen(...args),
      setAnalysisExportInitialScope: (...args) => latestActionsRef.current.setAnalysisExportInitialScope(...args),
      openAnalysisExportModal: (...args) => latestActionsRef.current.openAnalysisExportModal(...args),
      setIsHtmlReportViewerOpen: (...args) => latestActionsRef.current.setIsHtmlReportViewerOpen(...args),
      setHtmlReportPayload: (...args) => latestActionsRef.current.setHtmlReportPayload(...args),
      openHtmlReportViewer: (...args) => latestActionsRef.current.openHtmlReportViewer(...args),
      closeHtmlReportViewer: (...args) => latestActionsRef.current.closeHtmlReportViewer(...args),
      setIsLoansModalOpen: (...args) => latestActionsRef.current.setIsLoansModalOpen(...args),
      setIsExtendedToolsOpen: (...args) => latestActionsRef.current.setIsExtendedToolsOpen(...args),
      markModalOpenedFromTools: (...args) => latestActionsRef.current.markModalOpenedFromTools(...args),
      clearModalOpenedFromTools: (...args) => latestActionsRef.current.clearModalOpenedFromTools(...args),
      handleModalToolClosed: (...args) => latestActionsRef.current.handleModalToolClosed(...args),
      setIsNotificationsModalOpen: (...args) => latestActionsRef.current.setIsNotificationsModalOpen(...args),
      setIsNetWorthModalOpen: (...args) => latestActionsRef.current.setIsNetWorthModalOpen(...args),
      setIsBulkActionsModalOpen: (...args) => latestActionsRef.current.setIsBulkActionsModalOpen(...args),
      setIsBudgetModalOpen: (...args) => latestActionsRef.current.setIsBudgetModalOpen(...args),
      openBudgetModal: (...args) => latestActionsRef.current.openBudgetModal(...args),
      setIsCalendarModalOpen: (...args) => latestActionsRef.current.setIsCalendarModalOpen(...args),
      openCalendarModal: (...args) => latestActionsRef.current.openCalendarModal(...args),
      updateUserProfile: (...args) => latestActionsRef.current.updateUserProfile(...args),
      addLoan: (...args) => latestActionsRef.current.addLoan(...args),
      updateLoan: (...args) => latestActionsRef.current.updateLoan(...args),
      deleteLoan: (...args) => latestActionsRef.current.deleteLoan(...args),
      payLoanEmi: (...args) => latestActionsRef.current.payLoanEmi(...args),
      prepayLoan: (...args) => latestActionsRef.current.prepayLoan(...args),
      getAccountPassbook: (...args) => latestActionsRef.current.getAccountPassbook(...args),
      addTransaction: (...args) => latestActionsRef.current.addTransaction(...args),
      saveMonthlyBudget: (...args) => latestActionsRef.current.saveMonthlyBudget(...args),
      updateTransaction: (...args) => latestActionsRef.current.updateTransaction(...args),
      deleteTransaction: (...args) => latestActionsRef.current.deleteTransaction(...args),
      addAccount: (...args) => latestActionsRef.current.addAccount(...args),
      updateAccount: (...args) => latestActionsRef.current.updateAccount(...args),
      deleteAccount: (...args) => latestActionsRef.current.deleteAccount(...args),
      reorderAccounts: (...args) => latestActionsRef.current.reorderAccounts(...args),
      archiveAccount: (...args) => latestActionsRef.current.archiveAccount(...args),
      unarchiveAccount: (...args) => latestActionsRef.current.unarchiveAccount(...args),
      reconcileAccountBalance: (...args) => latestActionsRef.current.reconcileAccountBalance(...args),
      adjustAccountBalance: (...args) => latestActionsRef.current.adjustAccountBalance(...args),
      updateAccountAdjustment: (...args) => latestActionsRef.current.updateAccountAdjustment(...args),
      deleteAccountAdjustment: (...args) => latestActionsRef.current.deleteAccountAdjustment(...args),
      getAccountAdjustments: (...args) => latestActionsRef.current.getAccountAdjustments(...args),
      payCreditCardBill: (...args) => latestActionsRef.current.payCreditCardBill(...args),
      addCategory: (...args) => latestActionsRef.current.addCategory(...args),
      updateCategory: (...args) => latestActionsRef.current.updateCategory(...args),
      deleteCategory: (...args) => latestActionsRef.current.deleteCategory(...args),
      reorderCategories: (...args) => latestActionsRef.current.reorderCategories(...args),
      addHolding: (...args) => latestActionsRef.current.addHolding(...args),
      updateHolding: (...args) => latestActionsRef.current.updateHolding(...args),
      deleteHolding: (...args) => latestActionsRef.current.deleteHolding(...args),
      addHoldingTransaction: (...args) => latestActionsRef.current.addHoldingTransaction(...args),
      addMultipleHoldingTransactions: (...args) => latestActionsRef.current.addMultipleHoldingTransactions(...args),
      updateHoldingTransaction: (...args) => latestActionsRef.current.updateHoldingTransaction(...args),
      deleteHoldingTransaction: (...args) => latestActionsRef.current.deleteHoldingTransaction(...args),
      recordInvestmentAction: (...args) => latestActionsRef.current.recordInvestmentAction(...args),
      importStocksWithTransfers: (...args) => latestActionsRef.current.importStocksWithTransfers(...args),
      importMutualFundsWithTransfers: (...args) => latestActionsRef.current.importMutualFundsWithTransfers(...args),
      exportStocksCSVData: (...args) => latestActionsRef.current.exportStocksCSVData(...args),
      exportMutualFundsCSVData: (...args) => latestActionsRef.current.exportMutualFundsCSVData(...args),
      addDebt: (...args) => latestActionsRef.current.addDebt(...args),
      updateDebt: (...args) => latestActionsRef.current.updateDebt(...args),
      deleteDebt: (...args) => latestActionsRef.current.deleteDebt(...args),
      reserveGroupContactMemberId: (...args) => latestActionsRef.current.reserveGroupContactMemberId(...args),
      syncGroupContacts: (...args) => latestActionsRef.current.syncGroupContacts(...args),
      addDebtContact: (...args) => latestActionsRef.current.addDebtContact(...args),
      mergeDuplicateDebtContacts: (...args) => latestActionsRef.current.mergeDuplicateDebtContacts(...args),
      recordDebtTransaction: (...args) => latestActionsRef.current.recordDebtTransaction(...args),
      updateDebtTransaction: (...args) => latestActionsRef.current.updateDebtTransaction(...args),
      deleteDebtRecord: (...args) => latestActionsRef.current.deleteDebtRecord(...args),
      archiveDebtContact: (...args) => latestActionsRef.current.archiveDebtContact(...args),
      unarchiveDebtContact: (...args) => latestActionsRef.current.unarchiveDebtContact(...args),
      deleteGroupExpense: (...args) => latestActionsRef.current.deleteGroupExpense(...args),
      deleteGroupSettlement: (...args) => latestActionsRef.current.deleteGroupSettlement(...args),
      hardDeleteGroupFromLedger: (...args) => latestActionsRef.current.hardDeleteGroupFromLedger(...args),
      previewGroupLedgerRemoval: (...args) => latestActionsRef.current.previewGroupLedgerRemoval(...args),
      applyGroupDeletionToPersonalLedger: (...args) => latestActionsRef.current.applyGroupDeletionToPersonalLedger(...args),
      clearModeBGroupTombstone: (...args) => latestActionsRef.current.clearModeBGroupTombstone(...args),
      clearModeAGroupTombstone: (...args) => latestActionsRef.current.clearModeAGroupTombstone(...args),
      markGroupTombstonedLocally: (...args) => latestActionsRef.current.markGroupTombstonedLocally(...args),
      verifyGroupDeletionLedgerState: (...args) => latestActionsRef.current.verifyGroupDeletionLedgerState(...args),
      unlinkTransactionFromDeletedGroup: (...args) => latestActionsRef.current.unlinkTransactionFromDeletedGroup(...args),
      isLinkedGroupDeletedLocally: (...args) => latestActionsRef.current.isLinkedGroupDeletedLocally(...args),
      syncGroupExpenseToPassbookAndDebts: (...args) => latestActionsRef.current.syncGroupExpenseToPassbookAndDebts(...args),
      syncGroupSettlementToPassbookAndDebts: (...args) => latestActionsRef.current.syncGroupSettlementToPassbookAndDebts(...args),
      attributeGroupSettlementToLocalAccount: (...args) => latestActionsRef.current.attributeGroupSettlementToLocalAccount(...args),
      linkGroupSettlementToExistingTransaction: (...args) => latestActionsRef.current.linkGroupSettlementToExistingTransaction(...args),
      unlinkGroupSettlementFromTransaction: (...args) => latestActionsRef.current.unlinkGroupSettlementFromTransaction(...args),
      isGroupExpenseLinkedTransaction: (...args) => latestActionsRef.current.isGroupExpenseLinkedTransaction(...args),
      addRecurring: (...args) => latestActionsRef.current.addRecurring(...args),
      updateRecurring: (...args) => latestActionsRef.current.updateRecurring(...args),
      deleteRecurring: (...args) => latestActionsRef.current.deleteRecurring(...args),
      executeRecurringNow: (...args) => latestActionsRef.current.executeRecurringNow(...args),
      isRecurringAlreadyExecuted: (...args) => latestActionsRef.current.isRecurringAlreadyExecuted(...args),
      setIsSipManagerOpen: (...args) => latestActionsRef.current.setIsSipManagerOpen(...args),
      addSipSchedule: (...args) => latestActionsRef.current.addSipSchedule(...args),
      updateSipSchedule: (...args) => latestActionsRef.current.updateSipSchedule(...args),
      deleteSipSchedule: (...args) => latestActionsRef.current.deleteSipSchedule(...args),
      deleteSipExecution: (...args) => latestActionsRef.current.deleteSipExecution(...args),
      clearSipExecutions: (...args) => latestActionsRef.current.clearSipExecutions(...args),
      toggleSipStatus: (...args) => latestActionsRef.current.toggleSipStatus(...args),
      runSipWorkerNow: (...args) => latestActionsRef.current.runSipWorkerNow(...args),
      syncMarketPrices: (...args) => latestActionsRef.current.syncMarketPrices(...args),
      getHoldingMarketPrice: (...args) => latestActionsRef.current.getHoldingMarketPrice(...args),
      autoUpdateMutualFundsNav: (...args) => latestActionsRef.current.autoUpdateMutualFundsNav(...args),
      updateSingleHoldingNav: (...args) => latestActionsRef.current.updateSingleHoldingNav(...args),
      linkHoldingAmfiScheme: (...args) => latestActionsRef.current.linkHoldingAmfiScheme(...args),
      updateSettings: (...args) => latestActionsRef.current.updateSettings(...args),
      setTheme: (...args) => latestActionsRef.current.setTheme(...args),
      toggleTheme: (...args) => latestActionsRef.current.toggleTheme(...args),
      isFeatureUnlocked: (...args) => latestActionsRef.current.isFeatureUnlocked(...args),
      toggleFeatureLock: (...args) => latestActionsRef.current.toggleFeatureLock(...args),
      setFeatureLock: (...args) => latestActionsRef.current.setFeatureLock(...args),
      unlockAllFeatures: (...args) => latestActionsRef.current.unlockAllFeatures(...args),
      exportCSV: (...args) => latestActionsRef.current.exportCSV(...args),
      importCSVFile: (...args) => latestActionsRef.current.importCSVFile(...args),
      setPendingCsvDuplicates: (...args) => latestActionsRef.current.setPendingCsvDuplicates(...args),
      handleConfirmSkipDuplicates: (...args) => latestActionsRef.current.handleConfirmSkipDuplicates(...args),
      handleConfirmImportAll: (...args) => latestActionsRef.current.handleConfirmImportAll(...args),
      revertBulkAction: (...args) => latestActionsRef.current.revertBulkAction(...args),
      deleteBulkActionLog: (...args) => latestActionsRef.current.deleteBulkActionLog(...args),
      addBulkTransactions: (...args) => latestActionsRef.current.addBulkTransactions(...args),
      exportEncryptedBackup: (...args) => latestActionsRef.current.exportEncryptedBackup(...args),
      restoreEncryptedBackup: (...args) => latestActionsRef.current.restoreEncryptedBackup(...args),
      createLocalSnapshotNow: (...args) => latestActionsRef.current.createLocalSnapshotNow(...args),
      setIsBackupModalOpen: (...args) => latestActionsRef.current.setIsBackupModalOpen(...args),
      openBackupModal: (...args) => latestActionsRef.current.openBackupModal(...args),
      loginWithGoogle: (...args) => latestActionsRef.current.loginWithGoogle(...args),
      loginWithEmail: (...args) => latestActionsRef.current.loginWithEmail(...args),
      registerWithEmail: (...args) => latestActionsRef.current.registerWithEmail(...args),
      linkEmailAccount: (...args) => latestActionsRef.current.linkEmailAccount(...args),
      logoutAccount: (...args) => latestActionsRef.current.logoutAccount(...args),
      connectGoogleDrive: (...args) => latestActionsRef.current.connectGoogleDrive(...args),
      disconnectGoogleDrive: (...args) => latestActionsRef.current.disconnectGoogleDrive(...args),
      backupToGoogleDrive: (...args) => latestActionsRef.current.backupToGoogleDrive(...args),
      restoreFromGoogleDrive: (...args) => latestActionsRef.current.restoreFromGoogleDrive(...args),
      listGoogleDriveBackups: (...args) => latestActionsRef.current.listGoogleDriveBackups(...args),
      deleteGoogleDriveBackup: (...args) => latestActionsRef.current.deleteGoogleDriveBackup(...args),
      downloadDriveBackupFile: (...args) => latestActionsRef.current.downloadDriveBackupFile(...args),
      recalculateAllBalances: (...args) => latestActionsRef.current.recalculateAllBalances(...args),
      initializeLocalLedger: (...args) => latestActionsRef.current.initializeLocalLedger(...args),
      clearLocalAccountAfterDeletion: (...args) => latestActionsRef.current.clearLocalAccountAfterDeletion(...args),
      unlockApp: (...args) => latestActionsRef.current.unlockApp(...args),
      lockApp: (...args) => latestActionsRef.current.lockApp(...args),
      setAppLockConfig: (...args) => latestActionsRef.current.setAppLockConfig(...args),
      showToast: (...args) => latestActionsRef.current.showToast(...args),
      dismissToast: (...args) => latestActionsRef.current.dismissToast(...args),
      restoreFromBin: (...args) => latestActionsRef.current.restoreFromBin(...args),
      deletePermanentlyFromBin: (...args) => latestActionsRef.current.deletePermanentlyFromBin(...args),
      emptyBin: (...args) => latestActionsRef.current.emptyBin(...args),
      restoreAllFromBin: (...args) => latestActionsRef.current.restoreAllFromBin(...args),
      setIsBinOpen: (...args) => latestActionsRef.current.setIsBinOpen(...args),
      openBin: (...args) => latestActionsRef.current.openBin(...args),
      startLiveTour: (...args) => latestActionsRef.current.startLiveTour(...args),
      nextLiveTourStep: (...args) => latestActionsRef.current.nextLiveTourStep(...args),
      prevLiveTourStep: (...args) => latestActionsRef.current.prevLiveTourStep(...args),
      goToLiveTourStep: (...args) => latestActionsRef.current.goToLiveTourStep(...args),
      stopLiveTour: (...args) => latestActionsRef.current.stopLiveTour(...args),
    }),
    []
  );

  const dataValue = useMemo<AppDataContextType>(
    () => ({
      accounts: data.accounts,
      categories: data.categories,
      transactions: data.transactions,
      monthlyBudgets: data.monthlyBudgets ?? EMPTY_MONTHLY_BUDGETS,
      holdings: data.holdings,
      debts: data.debts,
      recurring: data.recurring,
      settings: data.settings,
      loans: data.loans || [],
      accountAdjustments: data.accountAdjustments || [],
      bulkActions: data.bulkActions || [],
      modeBRemovedGroupTombstones: data.modeBRemovedGroupTombstones || {},
      deletedGroupTombstones: data.deletedGroupTombstones || {},
      groupSettlementLinks: data.groupSettlementLinks || {},
      isStorageHydrated,
      isFreshInstall,
      storageRecoveryIssue,
      storageRecoverySettings,
      groupAccountingRestoreVersion,
      userProfile,
      netLiquidWealth,
      groups: data.groups || [],
      groupExpenses: data.groupExpenses || [],
      upcoming24hRecurring,
      sipSchedules,
      sipExecutions,
      priceMetaMap,
      isSyncingPrices,
      isUpdatingNavs: isSyncingPrices || isUpdatingNavs,
      theme: themePreference,
      resolvedTheme,
      isDark,
      googleUser,
      isGoogleDriveConnected,
      isAppLocked,
      bin: data.bin || [],
    }),
    [
      data.accounts,
      data.categories,
      data.transactions,
      data.monthlyBudgets,
      data.holdings,
      data.debts,
      data.recurring,
      data.settings,
      data.loans,
      data.accountAdjustments,
      data.bulkActions,
      data.modeBRemovedGroupTombstones,
      data.deletedGroupTombstones,
      data.groupSettlementLinks,
      data.groups,
      data.groupExpenses,
      data.bin,
      isStorageHydrated,
      isFreshInstall,
      storageRecoveryIssue,
      storageRecoverySettings,
      groupAccountingRestoreVersion,
      userProfile,
      netLiquidWealth,
      upcoming24hRecurring,
      sipSchedules,
      sipExecutions,
      priceMetaMap,
      isSyncingPrices,
      isUpdatingNavs,
      themePreference,
      resolvedTheme,
      isDark,
      googleUser,
      isGoogleDriveConnected,
      isAppLocked,
    ]
  );

  const uiValue = useMemo<AppUIContextType>(
    () => ({
      activeTab,
      selectedAccountId,
      selectedHoldingId,
      drilldownCategory,
      selectedDebtId,
      selectedGroupId,
      isTransactionModalOpen,
      transactionOpening,
      isSearchModalOpen,
      isDebtsModalOpen,
      isRecurringModalOpen,
      isSettingsModalOpen,
      settingsInitialTab,
      settingsTargetSection,
      isCustomizeModalOpen,
      isCategoriesModalOpen,
      isInvestmentCSVModalOpen,
      isTradeModalOpen,
      tradeModalInitialType,
      tradeModalInitialHoldingId,
      tradeModalInitialAction,
      isProfileModalOpen,
      isProfileHubOpen,
      isAllTransactionsModalOpen,
      allTransactionsTypeFilter,
      allTransactionsDateFilter,
      allTransactionsStartDate,
      allTransactionsEndDate,
      isAnalysisExportModalOpen,
      analysisExportInitialScope,
      isHtmlReportViewerOpen,
      htmlReportPayload,
      isLoansModalOpen,
      isExtendedToolsOpen,
      modalOpenedFromTools,
      isNotificationsModalOpen,
      isNetWorthModalOpen,
      isBulkActionsModalOpen,
      isBudgetModalOpen,
      isCalendarModalOpen,
      isSipManagerOpen,
      isImportingCSV,
      pendingCsvDuplicates,
      isBackupModalOpen,
      backupModalInitialTab,
      isBinOpen,
      liveTourState,
      isLiveTourActive,
    }),
    [
      activeTab,
      selectedAccountId,
      selectedHoldingId,
      drilldownCategory,
      selectedDebtId,
      selectedGroupId,
      isTransactionModalOpen,
      transactionOpening,
      isSearchModalOpen,
      isDebtsModalOpen,
      isRecurringModalOpen,
      isSettingsModalOpen,
      settingsInitialTab,
      settingsTargetSection,
      isCustomizeModalOpen,
      isCategoriesModalOpen,
      isInvestmentCSVModalOpen,
      isTradeModalOpen,
      tradeModalInitialType,
      tradeModalInitialHoldingId,
      tradeModalInitialAction,
      isProfileModalOpen,
      isProfileHubOpen,
      isAllTransactionsModalOpen,
      allTransactionsTypeFilter,
      allTransactionsDateFilter,
      allTransactionsStartDate,
      allTransactionsEndDate,
      isAnalysisExportModalOpen,
      analysisExportInitialScope,
      isHtmlReportViewerOpen,
      htmlReportPayload,
      isLoansModalOpen,
      isExtendedToolsOpen,
      modalOpenedFromTools,
      isNotificationsModalOpen,
      isNetWorthModalOpen,
      isBulkActionsModalOpen,
      isBudgetModalOpen,
      isCalendarModalOpen,
      isSipManagerOpen,
      isImportingCSV,
      pendingCsvDuplicates,
      isBackupModalOpen,
      backupModalInitialTab,
      isBinOpen,
      liveTourState,
      isLiveTourActive,
    ]
  );

  const navValue = useMemo<AppNavContextType>(
    () => ({
      activeTab,
      selectedAccountId,
      selectedHoldingId,
      drilldownCategory,
      selectedDebtId,
      selectedGroupId,
    }),
    [
      activeTab,
      selectedAccountId,
      selectedHoldingId,
      drilldownCategory,
      selectedDebtId,
      selectedGroupId,
    ]
  );

  const contextValue = useMemo<AppContextType>(
    () => ({
      ...dataValue,
      ...uiValue,
      ...actionsValue,
      toasts: EMPTY_TOASTS,
    }),
    [dataValue, uiValue, actionsValue]
  );

  return (
    <AppActionsContext.Provider value={actionsValue}>
      <AppDataContext.Provider value={dataValue}>
        <AppNavContext.Provider value={navValue}>
          <AppUIContext.Provider value={uiValue}>
            <AppContext.Provider value={contextValue}>
              {children}
            </AppContext.Provider>
          </AppUIContext.Provider>
        </AppNavContext.Provider>
      </AppDataContext.Provider>
    </AppActionsContext.Provider>
  );
};

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <AppToastProvider>
    <AppProviderInner>{children}</AppProviderInner>
  </AppToastProvider>
);

export const useAppData = () => {
  const context = useContext(AppDataContext);
  if (!context) {
    throw new Error('useAppData must be used within an AppProvider');
  }
  return context;
};

export const useAppNav = () => {
  const context = useContext(AppNavContext);
  if (!context) {
    throw new Error('useAppNav must be used within an AppProvider');
  }
  return context;
};

export const useAppUI = () => {
  const context = useContext(AppUIContext);
  if (!context) {
    throw new Error('useAppUI must be used within an AppProvider');
  }
  return context;
};

export const useAppActions = () => {
  const context = useContext(AppActionsContext);
  if (!context) {
    throw new Error('useAppActions must be used within an AppProvider');
  }
  return context;
};

export const useAppToasts = () => {
  const toasts = useContext(AppToastsStateContext);
  const dispatch = useContext(AppToastsDispatchContext);
  if (!dispatch) {
    throw new Error('useAppToasts must be used within an AppProvider');
  }
  return { toasts, ...dispatch };
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
