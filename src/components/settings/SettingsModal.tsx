import React, { useRef, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useAppData, useAppUI, useAppActions } from '../../context/AppContext';
import { formatINR } from '../../utils/formatters';
import { calculateStockDeliveryCharges, calculateMutualFundCharges } from '../../utils/statutoryCharges';
import { Account, DashboardWidgetConfig, DashboardWidgetId, ActiveTab, DEFAULT_NETWORTH_CARDS, CardConfig } from '../../types';
import { AVAILABLE_NAV_TABS, DEFAULT_NAVIGATION_TABS } from '../layout/BottomNav';
import { AccountAvatar } from '../common/AccountAvatar';
import { AccountModal } from '../accounts/AccountModal';
import { AccountCreationFlow } from '../accounts/AccountCreationFlow';
import { HelpFacilitiesGuide } from './HelpFacilitiesGuide';
import { BinView } from './BinView';
import { ImageCropPreviewModal } from '../common/ImageCropPreviewModal';
import { useRegisterSubscreen, useRegisterOverlay } from '../../navigation/NavigationContext';
import {
  enrollDeviceBiometrics,
  getBiometricStatus,
  getBiometricStatusAsync,
  authenticateDeviceBiometrics,
} from '../../services/biometricAuthService';
import {
  X,
  ArrowLeft,
  ChevronRight,
  ChevronDown,
  FileSpreadsheet,
  Download,
  Upload,
  RefreshCw,
  Sun,
  Moon,
  ShieldCheck,
  Database,
  Cloud,
  HardDriveDownload,
  HardDriveUpload,
  RotateCcw,
  Trash2,
  Archive,
  AlertTriangle,
  CreditCard,
  Laptop,
  TrendingUp,
  Sliders,
  Scale,
  Check,
  Eye,
  EyeOff,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  Plus,
  Edit2,
  Layers,
  Coins,
  Sparkles,
  Tags,
  User,
  ReceiptText,
  Camera,
  LayoutDashboard,
  PieChart,
  Landmark,
  Users,
  Navigation,
  Lock,
  Unlock,
  KeyRound,
  CheckCircle2,
  HelpCircle,
  BookOpen,
  Compass,
  Lightbulb,
  PlayCircle,
  ExternalLink,
  ArrowRight,
  Zap,
  Fingerprint,
  Search,
  Info,
  Share2,
  Phone,
} from 'lucide-react';
import { AppFeatureId } from '../../types';
import { ALL_APP_FEATURES, getDefaultFeatureLocks } from '../../constants/appFeatures';
import { ProfileAuthCard } from '../profile/ProfileAuthCard';
import { DeleteAccountModal } from '../profile/DeleteAccountModal';
import { ResetConfirmationDialog } from './ResetConfirmationDialog';
import { canResetAndroidApp } from '../../services/androidAppReset';
import { isValidIndianMobile, sanitizePhoneDigits } from '../../utils/phoneUtils';
import { getConfirmedRegisteredProfile, isRegisteredIdentityComplete, validateRegistrationInput } from '../../services/firebase/userRegistration';
import { confirmGoogleRegistration } from '../../services/firebase/authService';
import { Capacitor } from '@capacitor/core';
import { LEGAL_LINKS, RegistrationLegalAcceptance } from '../profile/RegistrationLegalAcceptance';
import { SYSTEM_DEMAT_ACCOUNT_ID, SYSTEM_DEBT_ACCOUNT_ID } from '../../constants/systemAccounts';
import { isValidNavigationTabs } from '../../utils/navigationPreference';

export type SettingsSectionId =
  | 'help_guide'
  | 'profile'
  | 'customize'
  | 'theme'
  | 'feature_lock'
  | 'security'
  | 'bank_accounts'
  | 'liquid_wealth'
  | 'data'
  | 'csv_engine'
  | 'bin'
  | 'investment_csv'
  | 'regional'
  | 'maintenance';

function resolveInitialSettingsSection(
  tab: string | undefined
): SettingsSectionId | null {
  switch (tab) {
    case 'help_guide':
    case 'profile':
    case 'customize':
    case 'theme':
    case 'csv_engine':
    case 'security':
    case 'bank_accounts':
    case 'liquid_wealth':
    case 'maintenance':
      return tab;
    default:
      return null;
  }
}

export const SettingsModal: React.FC = () => {
  const keyboardFormId = React.useId();
  const {
    userProfile,
    settings,
    isDark,
    resolvedTheme,
    accounts,
    categories,
    recurring,
    bin,
    isGoogleDriveConnected,
    googleUser,
  } = useAppData();
  const {
    isSettingsModalOpen,
    settingsInitialTab,
    settingsTargetSection,
  } = useAppUI();
  const {
    setIsSettingsModalOpen,
    setSettingsInitialTab,
    updateUserProfile,
    setIsProfileModalOpen,
    setIsProfileHubOpen,
    updateSettings,
    setTheme,
    toggleTheme,
    updateAccount,
    deleteAccount,
    showToast,
    recalculateAllBalances,
    exportCSV,
    importCSVFile,
    setIsInvestmentCSVModalOpen,
    setIsCategoriesModalOpen,
    setIsRecurringModalOpen,
    exportStocksCSVData,
    exportMutualFundsCSVData,
    setIsCustomizeModalOpen,
    isFeatureUnlocked,
    toggleFeatureLock,
    unlockAllFeatures,
    openTradeModal,
    setActiveTab,
    setIsBackupModalOpen,
    openBackupModal,
    lockApp,
    setAppLockConfig,
    openAnalysisExportModal,
    setIsNetWorthModalOpen,
    setIsLoansModalOpen,
    setIsDebtsModalOpen,
    openSplitExpenses,
    setIsBudgetModalOpen,
    setIsCalendarModalOpen,
    setIsNotificationsModalOpen,
    setIsBulkActionsModalOpen,
    setIsAllTransactionsModalOpen,
    reorderAccounts,
  } = useAppActions();

  const unlockedFeatureCount = ALL_APP_FEATURES.filter((f) => isFeatureUnlocked(f.id)).length;

  const [selectedSection, setSelectedSection] = useState<SettingsSectionId | null>(() =>
    resolveInitialSettingsSection(settingsInitialTab)
  );

  // Register settings drilldown subscreen with dynamic navigation stack
  useRegisterSubscreen(
    isSettingsModalOpen && selectedSection !== null,
    `settings_section_${selectedSection}`,
    `Settings: ${selectedSection}`,
    () => {
      setSelectedSection(null);
    }
  );

  // Category Accordion Dropdown State (collapsed by default)
  const [expandedCategories, setExpandedCategories] = useState<{ [key: string]: boolean }>({
    customization: false,
    security: false,
    backup: false,
    automation: false,
  });

  const toggleCategory = (catKey: string) => {
    setExpandedCategories((prev) => ({
      ...prev,
      [catKey]: !prev[catKey],
    }));
  };

  // Profile editing state inside Settings
  const [profileName, setProfileName] = useState(userProfile.name || '');
  const [profileMobile, setProfileMobile] = useState(userProfile.mobile || '');
  const [profileTagline, setProfileTagline] = useState(userProfile.tagline || '');
  const [profileAcceptedUid, setProfileAcceptedUid] = useState<string | null>(null);
  const [isSavingProfileRegistration, setIsSavingProfileRegistration] = useState(false);
  const savingProfileRegistration = useRef(false);
  const requiresProfileAcceptance = Boolean(googleUser?.uid && !getConfirmedRegisteredProfile(googleUser.uid, googleUser.email));
  const profileLegalAccepted = Boolean(googleUser?.uid && profileAcceptedUid === googleUser.uid);
  const legalLinkTarget = Capacitor.isNativePlatform() ? undefined : '_blank';
  const profileDraftEdited = useRef(false);
  useEffect(() => {
    setProfileAcceptedUid(null);
    profileDraftEdited.current = false;
  }, [isSettingsModalOpen, selectedSection, googleUser?.uid]);
  const [profileEmail, setProfileEmail] = useState(userProfile.email || '');
  const [profileAvatar, setProfileAvatar] = useState(userProfile.avatarUrl || '');
  const [isProcessingProfilePhoto, setIsProcessingProfilePhoto] = useState(false);
  const [isSettingsCropModalOpen, setIsSettingsCropModalOpen] = useState(false);
  const [isDeleteAccountOpen, setIsDeleteAccountOpen] = useState(false);
  const [settingsCropImageSrc, setSettingsCropImageSrc] = useState('');
  const profileFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (userProfile && !profileDraftEdited.current) {
      setProfileName(userProfile.name || '');
      setProfileMobile(userProfile.mobile || '');
      setProfileTagline(userProfile.tagline || '');
      setProfileEmail(googleUser?.email || userProfile.email || '');
      setProfileAvatar(userProfile.avatarUrl || '');
    }
  }, [isSettingsModalOpen, userProfile, googleUser?.uid, googleUser?.email, selectedSection]);

  const didSyncInitialTabRef = useRef(false);
  useEffect(() => {
    if (!didSyncInitialTabRef.current) {
      didSyncInitialTabRef.current = true;
      if (isSettingsModalOpen && settingsInitialTab === 'data') {
        setIsBackupModalOpen(true);
      }
      return;
    }
    if (isSettingsModalOpen) {
      if (settingsInitialTab === 'data') {
        setIsBackupModalOpen(true);
        setSelectedSection(null);
      } else {
        setSelectedSection(resolveInitialSettingsSection(settingsInitialTab));
      }
      requestAnimationFrame(() => {
        if (rootContentRef.current) {
          rootContentRef.current.scrollTop = 0;
        }
      });
    } else {
      setSelectedSection(null);
      setIsResetConfirmationOpen(false);
      setAccountToDelete(null);
      setIsReorderModalOpen(false);
      setIsAccountModalOpen(false);
      setIsAccountCreationFlowOpen(false);
      setEditingAccount(null);
      setIsSettingsCropModalOpen(false);
    }
  }, [isSettingsModalOpen, settingsInitialTab]);

  // Containers for auto-scroll and scroll preservation when navigating within settings
  const rootContentRef = useRef<HTMLDivElement>(null);
  const sectionContentRef = useRef<HTMLDivElement>(null);
  const savedSettingsRootScrollRef = useRef<number>(0);
  const prevSectionRef = useRef<SettingsSectionId | null>(null);

  useEffect(() => {
    if (selectedSection && !prevSectionRef.current) {
      // Just entered a section from the root list: save root scroll position
      if (rootContentRef.current) {
        savedSettingsRootScrollRef.current = rootContentRef.current.scrollTop;
      }
      sectionContentRef.current?.scrollTo({ top: 0, behavior: 'instant' });
    } else if (!selectedSection && prevSectionRef.current) {
      // Returning to root list from a section: restore root scroll position!
      requestAnimationFrame(() => {
        if (rootContentRef.current && savedSettingsRootScrollRef.current > 0) {
          rootContentRef.current.scrollTop = savedSettingsRootScrollRef.current;
        }
      });
    }
    prevSectionRef.current = selectedSection;
  }, [selectedSection]);

  useEffect(() => {
    if (selectedSection === 'customize' && settingsTargetSection) {
      const timer = setTimeout(() => {
        const el = document.getElementById(`customize-section-${settingsTargetSection}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          el.classList.add('ring-2', 'ring-purple-500', 'ring-offset-2', 'transition-all');
          setTimeout(() => {
            el.classList.remove('ring-2', 'ring-purple-500', 'ring-offset-2');
          }, 2200);
        }
      }, 180);
      return () => clearTimeout(timer);
    }
  }, [selectedSection, settingsTargetSection]);

  // Account editing & deleting for Bank & Credit Card Security Management
  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);
  const [isAccountCreationFlowOpen, setIsAccountCreationFlowOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [accountToDelete, setAccountToDelete] = useState<Account | null>(null);
  const [isReorderModalOpen, setIsReorderModalOpen] = useState(false);
  const [reorderList, setReorderList] = useState<Account[]>([]);

  const handleMoveUp = (index: number) => {
    if (index <= 0) return;
    const nextList = [...reorderList];
    const temp = nextList[index];
    nextList[index] = nextList[index - 1];
    nextList[index - 1] = temp;
    setReorderList(nextList);
  };

  const handleMoveDown = (index: number) => {
    if (index >= reorderList.length - 1) return;
    const nextList = [...reorderList];
    const temp = nextList[index];
    nextList[index] = nextList[index + 1];
    nextList[index + 1] = temp;
    setReorderList(nextList);
  };

  const handleSaveReorder = () => {
    const orderedIds = reorderList.map((a) => a.id);
    reorderAccounts(orderedIds);
    setIsReorderModalOpen(false);
    showToast('Account sequence saved successfully!', 'success');
  };

  const csvInputRef = useRef<HTMLInputElement>(null);

  // App Lock local PIN draft state
  const [newPinInput, setNewPinInput] = useState('');
  const [pinConfirmInput, setPinConfirmInput] = useState('');
  const [showNewPinInput, setShowNewPinInput] = useState(false);
  const [isSettingNewPin, setIsSettingNewPin] = useState(false);
  const [bioStatus, setBioStatus] = useState(() => getBiometricStatus());
  const [isTestingBio, setIsTestingBio] = useState(false);

  useEffect(() => {
    if (!isSettingsModalOpen || selectedSection !== 'security') return;
    let active = true;
    void getBiometricStatusAsync().then((status) => {
      if (active) {
        setBioStatus(status);
      }
    });
    return () => {
      active = false;
    };
  }, [isSettingsModalOpen, selectedSection]);

  // Safety confirmation dialog state
  const [isResetConfirmationOpen, setIsResetConfirmationOpen] = useState(false);

  useRegisterOverlay(
    isSettingsModalOpen && Boolean(accountToDelete),
    'settings_account_delete_confirm',
    'Delete Account',
    () => setAccountToDelete(null)
  );
  useRegisterOverlay(
    isSettingsModalOpen && isReorderModalOpen,
    'settings_reorder_accounts',
    'Reorder Accounts',
    () => setIsReorderModalOpen(false)
  );

  // Local state for dashboard widgets customization (draft)
  const [widgets, setWidgets] = useState<DashboardWidgetConfig[]>(() => {
    return [...(settings.dashboardWidgets || [])].sort((a, b) => a.order - b.order);
  });

  const DEFAULT_ANALYTICS_CARDS = [
    { id: 'cashflow_summary', name: 'Cashflow Summary Card', visible: true, order: 1 },
    { id: 'spend_income_toggle', name: 'Spend vs Income Toggle & Header', visible: true, order: 2 },
    { id: 'category_breakdown', name: 'Category Breakdown & Treemap', visible: true, order: 3 },
    { id: 'comparative_trend', name: 'Comparative Trend Analysis', visible: true, order: 4 },
    { id: 'day_wise_spending', name: 'Day-Wise Spending Curve', visible: true, order: 5 },
    { id: 'six_month_comparison', name: '6-Month Income vs Expense', visible: true, order: 6 },
  ];

  const DEFAULT_INVESTMENT_CARDS = [
    { id: 'valuation_trajectory', name: 'Valuation Trajectory Graph', visible: true, order: 1 },
    { id: 'asset_allocation', name: 'Asset Allocation Breakdown Charts', visible: true, order: 2 },
    { id: 'stocks_vs_mf', name: 'Stocks vs MF Comparative Analysis', visible: true, order: 3 },
    { id: 'growth_bar_analytics', name: 'Growth Bar Analytics', visible: true, order: 4 },
    { id: 'holdings_table', name: 'Holdings Table & Filters', visible: true, order: 5 },
  ];

  const sanitizeSettingsInvestmentCards = (rawCards?: any[]) => {
    if (!rawCards || !Array.isArray(rawCards) || rawCards.length === 0) {
      return [...DEFAULT_INVESTMENT_CARDS];
    }
    const filtered = rawCards.filter((c) => c && c.id && c.id !== 'portfolio_master_summary');
    const existingIds = new Set(filtered.map((c) => c.id));
    const merged = [...filtered];
    DEFAULT_INVESTMENT_CARDS.forEach((def) => {
      if (!existingIds.has(def.id)) {
        merged.push({ ...def, order: merged.length + 1 });
      }
    });
    return merged.sort((a, b) => a.order - b.order);
  };

  const [analyticsCards, setAnalyticsCards] = useState<any[]>(() => {
    return (settings.analyticsCards && settings.analyticsCards.length > 0)
      ? [...settings.analyticsCards].sort((a, b) => a.order - b.order)
      : [...DEFAULT_ANALYTICS_CARDS];
  });

  const [investmentCards, setInvestmentCards] = useState<any[]>(() => {
    return sanitizeSettingsInvestmentCards(settings.investmentCards);
  });

  const [netWorthCards, setNetWorthCards] = useState<CardConfig[]>(() => {
    return settings.netWorthCards && settings.netWorthCards.length > 0
      ? [...settings.netWorthCards].sort((a, b) => a.order - b.order)
      : [...DEFAULT_NETWORTH_CARDS];
  });

  useEffect(() => {
    if (settings.dashboardWidgets) {
      setWidgets([...settings.dashboardWidgets].sort((a, b) => a.order - b.order));
    }
  }, [settings.dashboardWidgets, isSettingsModalOpen]);

  // Local state for bottom navigation customization (draft)
  const [navTabs, setNavTabs] = useState<ActiveTab[]>(() => {
    return isValidNavigationTabs(settings.navigationTabs)
      ? [...settings.navigationTabs]
      : [...DEFAULT_NAVIGATION_TABS];
  });

  // Default accounts & categories (draft)
  const [defaultAccountId, setDefaultAccountId] = useState<string>(settings.defaultAccountId || '');
  const [defaultExpenseCategoryId, setDefaultExpenseCategoryId] = useState<string>(
    settings.defaultExpenseCategoryId || ''
  );
  const [defaultIncomeCategoryId, setDefaultIncomeCategoryId] = useState<string>(
    settings.defaultIncomeCategoryId || ''
  );

  useEffect(() => {
    if (isSettingsModalOpen) {
      if (isValidNavigationTabs(settings.navigationTabs)) {
        setNavTabs([...settings.navigationTabs]);
      } else {
        setNavTabs([...DEFAULT_NAVIGATION_TABS]);
      }
      if (settings.analyticsCards && settings.analyticsCards.length > 0) {
        setAnalyticsCards([...settings.analyticsCards].sort((a, b) => a.order - b.order));
      }
      if (settings.netWorthCards && settings.netWorthCards.length > 0) {
        setNetWorthCards([...settings.netWorthCards].sort((a, b) => a.order - b.order));
      } else {
        setNetWorthCards([...DEFAULT_NETWORTH_CARDS]);
      }
      setInvestmentCards(sanitizeSettingsInvestmentCards(settings.investmentCards));
      setDefaultAccountId(settings.defaultAccountId || '');
      setDefaultExpenseCategoryId(settings.defaultExpenseCategoryId || '');
      setDefaultIncomeCategoryId(settings.defaultIncomeCategoryId || '');
    }
  }, [settings, isSettingsModalOpen]);

  // Draft state for Feature Lock / Unlock
  const [draftFeatureLocks, setDraftFeatureLocks] = useState<Record<AppFeatureId, boolean>>(
    getDefaultFeatureLocks
  );

  useEffect(() => {
    if (selectedSection === 'feature_lock' || isSettingsModalOpen) {
      setDraftFeatureLocks({
        expense_entry: isFeatureUnlocked('expense_entry'),
        analytics: isFeatureUnlocked('analytics'),
        accounts: isFeatureUnlocked('accounts'),
        investments: isFeatureUnlocked('investments'),
        debts: isFeatureUnlocked('debts'),
        split_expenses: isFeatureUnlocked('split_expenses'),
        recurring: isFeatureUnlocked('recurring'),
      });
    }
  }, [selectedSection, isFeatureUnlocked, isSettingsModalOpen]);

  const handleToggleDraftFeature = (fId: AppFeatureId) => {
    setDraftFeatureLocks((prev) => ({
      ...prev,
      [fId]: !prev[fId],
    }));
  };

  const handleSaveFeatureLocks = () => {
    updateSettings({
      featureLocks: draftFeatureLocks,
    });
    showToast('Feature lock preferences saved successfully', 'success');
  };

  const handleUnlockAllDraftFeatures = () => {
    setDraftFeatureLocks(getDefaultFeatureLocks());
  };

  const [draftLiquidAccounts, setDraftLiquidAccounts] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (selectedSection === 'liquid_wealth' || isSettingsModalOpen) {
      const initialMap: Record<string, boolean> = {};
      accounts.forEach((acc) => {
        initialMap[acc.id] = acc.includeInNetLiquid ?? true;
      });
      setDraftLiquidAccounts(initialMap);
    }
  }, [selectedSection, accounts, isSettingsModalOpen]);

  const handleToggleDraftLiquidAccount = (accountId: string) => {
    setDraftLiquidAccounts((prev) => ({
      ...prev,
      [accountId]: !prev[accountId],
    }));
  };

  const handleSaveLiquidWealth = () => {
    accounts.forEach((acc) => {
      const draftVal = draftLiquidAccounts[acc.id];
      if (draftVal !== undefined && draftVal !== acc.includeInNetLiquid) {
        updateAccount(acc.id, { includeInNetLiquid: draftVal });
      }
    });
    showToast('Liquid wealth account preferences saved successfully', 'success');
  };

  const ALL_POSSIBLE_TABS: { id: ActiveTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'home', label: 'Home Dashboard', icon: LayoutDashboard },
    { id: 'analytics', label: 'Analytics', icon: PieChart },
    { id: 'accounts', label: 'Bank Accounts', icon: Landmark },
    { id: 'investments', label: 'Investments', icon: TrendingUp },
    { id: 'debts', label: 'Debts & Loans', icon: Coins },
    { id: 'split_expenses', label: 'Split Expenses', icon: Users },
  ];

  const handleNavSlotChange = (slotIndex: number, newTabId: ActiveTab) => {
    const next = [...navTabs];
    const existingIndex = next.indexOf(newTabId);
    if (existingIndex !== -1 && existingIndex !== slotIndex) {
      next[existingIndex] = next[slotIndex];
    }
    next[slotIndex] = newTabId;
    setNavTabs(next);
  };

  const handleNavMoveUp = (index: number) => {
    if (index === 0) return;
    const next = [...navTabs];
    const temp = next[index];
    next[index] = next[index - 1];
    next[index - 1] = temp;
    setNavTabs(next);
  };

  const handleNavMoveDown = (index: number) => {
    if (index === navTabs.length - 1) return;
    const next = [...navTabs];
    const temp = next[index];
    next[index] = next[index + 1];
    next[index + 1] = temp;
    setNavTabs(next);
  };

  const handleApplyNavPreset = (presetTabs: ActiveTab[]) => {
    setNavTabs([...presetTabs]);
  };

  const handleResetNavTabs = () => {
    const defaultTabs = [...DEFAULT_NAVIGATION_TABS];
    setNavTabs(defaultTabs);
  };

  const handleSaveCustomize = () => {
    updateSettings({
      navigationTabs: navTabs,
      dashboardWidgets: widgets,
      analyticsCards,
      investmentCards,
      netWorthCards,
      defaultAccountId: defaultAccountId || undefined,
      defaultExpenseCategoryId: defaultExpenseCategoryId || undefined,
      defaultIncomeCategoryId: defaultIncomeCategoryId || undefined,
    });
    showToast('Customization preferences saved successfully', 'success');
  };

  const handleClose = () => {
    setIsResetConfirmationOpen(false);
    setAccountToDelete(null);
    setSelectedSection(null);
    setIsSettingsModalOpen(false);
  };

  const handleCSVSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      await importCSVFile(file);
      e.target.value = '';
    }
  };


  const handleProfilePhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('Please upload a valid image file (PNG, JPG, WebP)', 'error');
      return;
    }

    setIsProcessingProfilePhoto(true);
    showToast('Loading photo for cropping...', 'info');
    const reader = new FileReader();
    reader.onload = (ev) => {
      const rawSrc = ev.target?.result as string;
      const img = new Image();
      img.onload = () => {
        const maxDim = 1024;
        let w = img.width;
        let h = img.height;

        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          const downsampledSrc = canvas.toDataURL('image/jpeg', 0.92);
          setSettingsCropImageSrc(downsampledSrc);
        } else {
          setSettingsCropImageSrc(rawSrc);
        }

        setIsSettingsCropModalOpen(true);
        setIsProcessingProfilePhoto(false);
      };

      img.onerror = () => {
        setIsProcessingProfilePhoto(false);
        showToast('Error processing image', 'error');
      };

      img.src = rawSrc;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleRemoveProfilePhoto = () => {
    setProfileAvatar('');
    showToast('Photo removed. Initials will be used.', 'info');
  };

  const handleSettingsAvatarClick = () => {
    if (profileAvatar) {
      setSettingsCropImageSrc(profileAvatar);
      setIsSettingsCropModalOpen(true);
    } else {
      profileFileInputRef.current?.click();
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingProfileRegistration.current) return;
    const trimmed = profileName.trim();
    const trimmedMobile = profileMobile.trim();
    const isSignedInWithGoogle = Boolean(googleUser?.uid);

    if (!trimmed) {
      showToast('Please enter your full name', 'error');
      return;
    }

    if (isSignedInWithGoogle) {
      const check = validateRegistrationInput({
        uid: googleUser?.uid,
        name: trimmed,
        email: googleUser?.email || profileEmail || userProfile.email,
        mobile: trimmedMobile,
        emailVerified: googleUser?.emailVerified,
      });
      if (!check.valid) {
        showToast(check.error || 'Complete your name and 10-digit Indian mobile number to finish registration.', 'error');
        return;
      }
    } else if (trimmedMobile && !isValidIndianMobile(trimmedMobile)) {
      showToast('Enter a valid 10-digit Indian mobile number (digits 6-9 start, no +91 or 0).', 'error');
      return;
    }

    const changes = {
      name: trimmed,
      mobile: trimmedMobile,
      tagline: profileTagline.trim(),
      email: isSignedInWithGoogle ? (googleUser?.email || profileEmail).trim().toLowerCase() : profileEmail.trim(),
      avatarUrl: profileAvatar,
    };
    if (googleUser?.uid && requiresProfileAcceptance) {
      if (!profileLegalAccepted) {
        showToast('Agree to the Terms of Service and acknowledge the Privacy Policy to continue.', 'error');
        return;
      }
      savingProfileRegistration.current = true;
      setIsSavingProfileRegistration(true);
      try {
        const saved = await confirmGoogleRegistration(googleUser.uid, {
          name: trimmed, mobile: trimmedMobile, legalAccepted: profileLegalAccepted,
        });
        updateUserProfile({
          ...changes, uid: saved.uid, email: saved.email, emailVerified: saved.emailVerified, registeredAt: saved.registeredAt,
        }, { silent: true, registrationConfirmed: true });
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not complete registration. Try again when online.', 'error');
        return;
      } finally {
        savingProfileRegistration.current = false;
        setIsSavingProfileRegistration(false);
      }
    } else {
      updateUserProfile(changes);
    }
    showToast('Profile updated successfully!', 'success');
    setIsSettingsModalOpen(false);
    setIsProfileModalOpen(false);
    setIsProfileHubOpen(false);
    setActiveTab('home');
  };

  // Widget customizer handlers (saved via handleSaveCustomize)
  const handleToggleWidget = (id: DashboardWidgetId) => {
    const nextWidgets = widgets.map((w) => (w.id === id ? { ...w, visible: !w.visible } : w));
    setWidgets(nextWidgets);
  };

  const handleMoveWidgetUp = (index: number) => {
    if (index === 0) return;
    const nextWidgets = [...widgets];
    const temp = nextWidgets[index];
    nextWidgets[index] = nextWidgets[index - 1];
    nextWidgets[index - 1] = temp;
    nextWidgets.forEach((w, idx) => {
      w.order = idx + 1;
    });
    setWidgets(nextWidgets);
  };

  const handleMoveWidgetDown = (index: number) => {
    if (index === widgets.length - 1) return;
    const nextWidgets = [...widgets];
    const temp = nextWidgets[index];
    nextWidgets[index] = nextWidgets[index + 1];
    nextWidgets[index + 1] = temp;
    nextWidgets.forEach((w, idx) => {
      w.order = idx + 1;
    });
    setWidgets(nextWidgets);
  };

  const handleResetLayoutToDefault = () => {
    const defaultWidgets: DashboardWidgetConfig[] = [
      { id: 'summary_highlight', title: 'Monthly Summary Highlight', visible: true, order: 1 },
      { id: 'net_liquid_wealth', title: 'Net Liquid Wealth Card', visible: true, order: 2 },
      { id: 'accounts_strip', title: 'Bank Accounts & Passbooks', visible: true, order: 3 },
      { id: 'investment_highlights', title: 'Investment & Securities Snapshot', visible: true, order: 4 },
      { id: 'category_insight', title: 'Top Category Spending Insights', visible: true, order: 5 },
      { id: 'recent_transactions', title: 'Recent Passbook Transactions', visible: true, order: 6 },
      { id: 'debts_card', title: 'Debts & Loans Overview', visible: true, order: 7 },
    ];
    setWidgets(defaultWidgets);
    showToast('Dashboard layout reset to default. Tap "Save Customization" to apply.', 'info');
  };

  // Filter user accounts for settings management (including active and archived accounts)
  const bankAndCreditAccounts = accounts.filter(
    (acc) => !acc.isSystemDebtAccount && acc.id !== 'acc_debt_ledger' && acc.type !== 'debt'
  );

  const getSectionTitle = (id: SettingsSectionId): string => {
    switch (id) {
      case 'profile':
        return 'User Profile & Identity';
      case 'customize':
        return 'Personalization & Customization';
      case 'theme':
        return 'Theme & Visual Styling';
      case 'liquid_wealth':
        return 'Net Liquid Wealth Selectors';
      case 'security':
        return 'App Lock';
      case 'bank_accounts':
        return 'Bank Settings';
      case 'feature_lock':
        return 'Feature Lock / Unlock';
      case 'data':
        return 'Backup and Restore';
      case 'csv_engine':
        return 'Passbook CSV Engine';
      case 'bin':
        return 'Recycle Bin (30-Day Auto Retention)';
      case 'investment_csv':
        return 'Investment CSV Engine';
      case 'regional':
        return 'Currency, Date & Automation';
      case 'maintenance':
        return 'Audit & Ledger Maintenance';
      case 'help_guide':
        return 'Help';
      default:
        return 'Settings';
    }
  };

  return (
    <>
      <div
        className={`fixed inset-0 z-50 bg-slate-50 dark:bg-slate-950 flex flex-col h-screen w-screen overflow-hidden animate-in fade-in duration-150 ${selectedSection === 'profile' ? 'keyboard-aware-screen keyboard-aware-overlay' : ''} ${
          isSettingsModalOpen ? '' : 'hidden pointer-events-none'
        }`}
        aria-hidden={!isSettingsModalOpen || undefined}
      >
        {/* ========================================================= */}
        {/* TOP BAR HEADER                                            */}
        {/* ========================================================= */}
        <header className="sticky top-0 z-20 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 px-4 sm:px-8 py-3.5 flex items-center justify-between gap-4 shrink-0 pt-safe keyboard-form-heading">
          <div className="flex items-center gap-3">
            {selectedSection ? (
              <button
                type="button"
                onClick={() => setSelectedSection(null)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
                title="Back to all settings"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Settings</span>
              </button>
            ) : (
              <div className="w-9 h-9 rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-400 flex items-center justify-center font-bold">
                <Sliders className="w-5 h-5" />
              </div>
            )}

            <div>
              <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white leading-tight">
                {selectedSection ? getSectionTitle(selectedSection) : 'Settings & Preferences'}
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {selectedSection !== 'help_guide' && (
              <button
                type="button"
                onClick={() => setSelectedSection('help_guide')}
                className="w-9 h-9 flex items-center justify-center rounded-xl bg-slate-100 hover:bg-indigo-50 dark:bg-slate-800 dark:hover:bg-indigo-950/60 text-slate-600 hover:text-indigo-600 dark:text-slate-300 dark:hover:text-indigo-400 transition-all cursor-pointer shadow-2xs group"
                title="Help & Facilities Guide"
                aria-label="Help Guide"
              >
                <HelpCircle className="w-4.5 h-4.5 text-slate-500 group-hover:text-indigo-600 dark:text-slate-400 dark:group-hover:text-indigo-400 transition-colors" />
              </button>
            )}
            {selectedSection === 'profile' ? (
              <button
                type="button"
                onClick={handleSaveProfile}
                disabled={isSavingProfileRegistration}
                className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-xs transition-all cursor-pointer active:scale-95"
                title="Save profile and exit settings"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Save</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleClose}
                className="w-9 h-9 flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
                title="Close"
              >
                <X className="w-5 h-5" />
              </button>
            )}
          </div>
        </header>

        {/* ========================================================= */}
        {/* ROOT VIEW: VERTICAL SCROLLED LIST OF SETTINGS             */}
        {/* ========================================================= */}
        {selectedSection === null && (
          <div ref={rootContentRef} className="p-4 sm:p-6 overflow-y-auto flex-1 max-w-3xl mx-auto w-full space-y-6 pb-safe pb-28">
            {/* 1. START WITH PROFILE: User Profile & Identity (Hero Profile Card) */}
            <div className="space-y-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 px-1">
                User Profile & Identity
              </span>
              <div
                data-tour="settings-profile-card"
                onClick={() => setSelectedSection('profile')}
                className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs flex items-center justify-between gap-4 cursor-pointer hover:border-emerald-500/50 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-all group"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="relative shrink-0">
                    {userProfile.avatarUrl ? (
                      <img
                        src={userProfile.avatarUrl}
                        alt={userProfile.name}
                        className="w-14 h-14 sm:w-16 sm:h-16 rounded-full object-cover transition-all shadow-sm ring-3 ring-emerald-500/30 group-hover:ring-emerald-500"
                      />
                    ) : (
                      <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-full text-white font-bold text-lg flex items-center justify-center shadow-sm transition-all bg-gradient-to-tr from-emerald-600 via-teal-600 to-emerald-500 ring-3 ring-emerald-500/20 group-hover:ring-emerald-500">
                        {userProfile.name ? userProfile.name.slice(0, 2).toUpperCase() : 'ME'}
                      </div>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2">
                      <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white line-clamp-2 leading-snug break-words group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
                        {userProfile.name}
                      </h3>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 w-fit">
                        Primary Profile
                      </span>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedSection('profile');
                  }}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shrink-0 transition-colors cursor-pointer shadow-xs active:scale-95"
                >
                  Edit Profile
                </button>
              </div>
            </div>

            {/* 2. GROUP TOGETHER: Personalization, Customization, Themes & Net Liquid Wealth */}
            {/* ======================================================= */}
            {/* 2. CATEGORY 1: CUSTOMIZATION AND PERSONALIZATION         */}
            {/* ======================================================= */}
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden transition-all">
              {/* Category Dropdown Header */}
              <button
                type="button"
                data-tour="settings-customization-group"
                onClick={() => toggleCategory('customization')}
                className="w-full p-4 sm:p-4.5 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/40 hover:bg-slate-100/70 dark:hover:bg-slate-800/80 transition-colors text-left cursor-pointer group select-none"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-400 flex items-center justify-center shrink-0">
                    <Sliders className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-purple-600 dark:group-hover:text-purple-400 transition-colors">
                        Customization and Personalization
                      </span>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-purple-100 dark:bg-purple-950/70 text-purple-700 dark:text-purple-300">
                        5 Options
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <div className={`w-7 h-7 rounded-lg flex items-center justify-center bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-500 transition-transform duration-200 ${
                    expandedCategories.customization ? 'rotate-180' : 'rotate-0'
                  }`}>
                    <ChevronDown className="w-4 h-4" />
                  </div>
                </div>
              </button>

              {/* Collapsible Content */}
              {expandedCategories.customization && (
                <div className="divide-y divide-slate-100 dark:divide-slate-800/70 border-t border-slate-200 dark:border-slate-800 animate-in fade-in duration-150">
                  {/* 1. Personalization & Customization (Direct Full Customizer Launch) */}
                  <button
                    type="button"
                    onClick={() => setIsCustomizeModalOpen(true)}
                    className="w-full p-4 flex items-center justify-between gap-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors text-left cursor-pointer group"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-400 flex items-center justify-center shrink-0">
                        <Sliders className="w-4.5 h-4.5" />
                      </div>
                      <div className="min-w-0">
                        <span className="text-sm font-bold text-slate-900 dark:text-white block group-hover:text-purple-600 dark:group-hover:text-purple-400 transition-colors">
                          Personalization & Customization
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300">
                        {widgets.filter((w) => w.visible).length} Active Widgets
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
                    </div>
                  </button>

                  {/* 2. Feature Lock / Unlock (Moved to Customization) */}
                  <button
                    type="button"
                    onClick={() => setSelectedSection('feature_lock')}
                    className="w-full p-4 flex items-center justify-between gap-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors text-left cursor-pointer group"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                        <Lock className="w-4.5 h-4.5" />
                      </div>
                      <div className="min-w-0">
                        <span className="text-sm font-bold text-slate-900 dark:text-white block group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
                          Feature Lock / Unlock
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300">
                        {unlockedFeatureCount} of 7 Active
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
                    </div>
                  </button>

                  {/* 3. Theme & Visual Styling */}
                  <button
                    type="button"
                    onClick={() => setSelectedSection('theme')}
                    className="w-full p-4 flex items-center justify-between gap-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors text-left cursor-pointer group"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                        {settings.theme === 'system' ? (
                          <Laptop className="w-4.5 h-4.5" />
                        ) : isDark ? (
                          <Moon className="w-4.5 h-4.5" />
                        ) : (
                          <Sun className="w-4.5 h-4.5" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <span className="text-sm font-bold text-slate-900 dark:text-white block group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
                          Theme & Visual Styling
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 capitalize">
                        {settings.theme === 'system'
                          ? `Auto (${isDark ? 'Dark' : 'Light'})`
                          : settings.theme === 'black'
                          ? 'Pure Black'
                          : settings.theme === 'dark'
                          ? 'Dark Mode'
                          : 'Light Mode'}
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
                    </div>
                  </button>

                  {/* 4. Net Liquid Wealth Selectors */}
                  <button
                    type="button"
                    onClick={() => setSelectedSection('liquid_wealth')}
                    className="w-full p-4 flex items-center justify-between gap-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors text-left cursor-pointer group"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-teal-500/10 text-teal-600 dark:text-teal-400 flex items-center justify-center shrink-0">
                        <Coins className="w-4.5 h-4.5" />
                      </div>
                      <div className="min-w-0">
                        <span className="text-sm font-bold text-slate-900 dark:text-white block group-hover:text-teal-600 dark:group-hover:text-teal-400 transition-colors">
                          Net Liquid Wealth Selectors
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300">
                        {accounts.filter((a) => a.includeInNetLiquid).length} Included
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
                    </div>
                  </button>

                  {/* 5. Categories & Tags Manager */}
                  <button
                    type="button"
                    onClick={() => setIsCategoriesModalOpen(true)}
                    className="w-full p-4 flex items-center justify-between gap-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors text-left cursor-pointer group"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                        <Tags className="w-4.5 h-4.5" />
                      </div>
                      <div className="min-w-0">
                        <span className="text-sm font-bold text-slate-900 dark:text-white block group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
                          Category Manager
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                        {categories.length} Categories
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
                    </div>
                  </button>
                </div>
              )}
            </div>

            {/* ======================================================= */}
            {/* 3. DIRECT CARDS: APP LOCK & BANK SETTINGS               */}
            {/* ======================================================= */}
            <div data-tour="settings-security-banks" className="space-y-6">
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden transition-all">
              <button
                type="button"
                onClick={() => setSelectedSection('security')}
                className="w-full p-4 sm:p-4.5 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/40 hover:bg-slate-100/70 dark:hover:bg-slate-800/80 transition-colors text-left cursor-pointer group select-none"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
                        App Lock
                      </span>
                      {settings.isAppLockEnabled && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300">
                          Active
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <span className={`text-xs font-semibold px-2.5 py-1 rounded-lg ${
                    settings.isAppLockEnabled
                      ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-mono'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                  }`}>
                    {settings.isAppLockEnabled ? '🔒 PIN & Bio' : '🔓 Off'}
                  </span>
                  <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            </div>

            {/* ======================================================= */}
            {/* DIRECT CARD: STANDALONE BANK SETTINGS                   */}
            {/* ======================================================= */}
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden transition-all">
              <button
                type="button"
                onClick={() => setSelectedSection('bank_accounts')}
                className="w-full p-4 sm:p-4.5 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/40 hover:bg-slate-100/70 dark:hover:bg-slate-800/80 transition-colors text-left cursor-pointer group select-none"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                    <Landmark className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                      Bank Settings
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300">
                    {bankAndCreditAccounts.length} Configured
                  </span>
                  <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            </div>



            </div>

            {/* ======================================================= */}
            {/* 4. DIRECT CARDS: BACKUP, CSV ENGINE & MAINTENANCE       */}
            {/* ======================================================= */}
            <div data-tour="settings-data-maintenance" className="space-y-6">
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden transition-all">
              <button
                type="button"
                onClick={() => setIsBackupModalOpen(true)}
                className="w-full p-4 sm:p-4.5 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/40 hover:bg-slate-100/70 dark:hover:bg-slate-800/80 transition-colors text-left cursor-pointer group select-none"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
                      Backup and Restore
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-mono">
                    AES-256 & Drive
                  </span>
                  <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            </div>

            {/* ======================================================= */}
            {/* 5. DIRECT CARD: STANDALONE PASSBOOK CSV ENGINE          */}
            {/* ======================================================= */}
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden transition-all">
              <button
                type="button"
                onClick={() => setSelectedSection('csv_engine')}
                className="w-full p-4 sm:p-4.5 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/40 hover:bg-slate-100/70 dark:hover:bg-slate-800/80 transition-colors text-left cursor-pointer group select-none"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                    <ReceiptText className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-sky-600 dark:group-hover:text-sky-400 transition-colors">
                      Passbook CSV Engine
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 font-mono">
                    CSV Export / Import
                  </span>
                  <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            </div>

            {/* ======================================================= */}
            {/* 5. DIRECT CARD: AUDIT & LEDGER MAINTENANCE              */}
            {/* ======================================================= */}
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden transition-all">
              <button
                type="button"
                onClick={() => setSelectedSection('maintenance')}
                className="w-full p-4 sm:p-4.5 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/40 hover:bg-slate-100/70 dark:hover:bg-slate-800/80 transition-colors text-left cursor-pointer group select-none"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                    <RefreshCw className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-rose-600 dark:group-hover:text-rose-400 transition-colors">
                      Audit & Ledger Maintenance
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300">
                    Maintenance
                  </span>
                  <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            </div>
            </div>

            {/* 6. GROUP: Help & User Guides */}
            <div className="space-y-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 px-1">
                Help & Reference
              </span>
              <div
                onClick={() => setSelectedSection('help_guide')}
                className="p-4 sm:p-5 rounded-2xl bg-gradient-to-br from-indigo-500/10 via-purple-500/10 to-emerald-500/10 border border-indigo-500/20 shadow-xs flex items-center justify-between gap-4 cursor-pointer hover:border-indigo-500/40 hover:scale-[1.005] transition-all group"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-gradient-to-tr from-indigo-600 to-purple-600 text-white flex items-center justify-center shadow-md shadow-indigo-600/20 shrink-0">
                    <BookOpen className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-sm sm:text-base font-bold text-slate-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
                      Help
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs transition-colors shadow-xs">
                  <span>Open</span>
                  <ChevronRight className="w-4 h-4" />
                </div>
              </div>
            </div>

            <section aria-label="Legal and support" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
              <h3 className="mb-2 text-sm font-bold">Legal and support</h3>
              <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                <a className="underline" href={LEGAL_LINKS.privacy} target={legalLinkTarget} rel="noopener noreferrer">Privacy Policy</a>
                <a className="underline" href={LEGAL_LINKS.terms} target={legalLinkTarget} rel="noopener noreferrer">Terms of Service</a>
                <a className="underline" href={LEGAL_LINKS.accountDeletion} target={legalLinkTarget} rel="noopener noreferrer">Account deletion information</a>
                <a className="underline" href={LEGAL_LINKS.support}>Support email</a>
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                <span className="text-xs text-slate-500 dark:text-slate-400">Review your shared memberships and sync before deleting your account.</span>
                <button
                  type="button"
                  onClick={() => setIsDeleteAccountOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-950/40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete My Account
                </button>
              </div>
            </section>
          </div>
        )}

        {/* ========================================================= */}
        {/* DRILL-DOWN: OPEN THAT PARTICULAR SETTING SCREEN IN FULL   */}
        {/* ========================================================= */}
        {selectedSection !== null && (
          <div ref={sectionContentRef} className={`p-4 sm:p-8 overflow-y-auto flex-1 max-w-4xl mx-auto w-full space-y-6 text-xs sm:text-sm ${selectedSection === 'profile' ? 'keyboard-aware-scroll overscroll-contain' : 'pb-safe pb-28'}`}>
            {/* ----------------------------------------------------- */}
            {/* SCREEN: Help                                          */}
            {/* ----------------------------------------------------- */}
            {selectedSection === 'help_guide' && (
              <HelpFacilitiesGuide
                onClose={handleClose}
                onNavigateTab={(tab) => {
                  handleClose();
                  setActiveTab(tab);
                }}
                onOpenBackup={() => {
                  handleClose();
                  setIsBackupModalOpen(true);
                }}
                onOpenRecurring={() => {
                  handleClose();
                  setIsRecurringModalOpen(true);
                }}
                onOpenSection={(section) => {
                  setSelectedSection(section);
                }}
                onOpenNetWorth={() => {
                  handleClose();
                  setIsNetWorthModalOpen(true);
                }}
                onOpenLoans={() => {
                  handleClose();
                  setIsLoansModalOpen(true);
                }}
                onOpenDebts={() => {
                  handleClose();
                  setIsDebtsModalOpen(true);
                }}
                onOpenSplitExpenses={() => {
                  handleClose();
                  openSplitExpenses();
                }}
                onOpenAnalysisExport={() => {
                  handleClose();
                  openAnalysisExportModal('all');
                }}
                onOpenBudget={() => {
                  handleClose();
                  setIsBudgetModalOpen(true);
                }}
                onOpenCalendar={() => {
                  handleClose();
                  setIsCalendarModalOpen(true);
                }}
                onOpenNotifications={() => {
                  handleClose();
                  setIsNotificationsModalOpen(true);
                }}
                onOpenBulkActions={() => {
                  handleClose();
                  setIsBulkActionsModalOpen(true);
                }}
                onOpenAllTransactions={() => {
                  handleClose();
                  setIsAllTransactionsModalOpen(true);
                }}
                onOpenCategories={() => {
                  handleClose();
                  setIsCategoriesModalOpen(true);
                }}
              />
            )}

            {/* ----------------------------------------------------- */}
            {/* SCREEN: User Profile & Identity                       */}
            {/* ----------------------------------------------------- */}
            {selectedSection === 'profile' && (
              <div className="space-y-6">
                <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-emerald-500/10 via-teal-500/10 to-blue-500/10 border border-emerald-500/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-md shadow-emerald-600/30 shrink-0">
                      <User className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                        User Profile & Identity
                      </h3>
                    </div>
                  </div>
                </div>

                {/* Form Body */}
                <form id={keyboardFormId} onSubmit={handleSaveProfile} className="space-y-6">
                  {/* Avatar Upload Card */}
                  <div className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider block">
                          Profile Photo & Avatar
                        </span>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          Upload directly from your device. Image is cropped circular and saved offline.
                        </p>
                      </div>
                      <Camera className="w-4 h-4 text-slate-400" />
                    </div>

                    <div className="flex flex-col sm:flex-row items-center gap-5 pt-2">
                      <div
                        className="relative group shrink-0 cursor-pointer"
                        onClick={handleSettingsAvatarClick}
                        title="Tap image to crop, adjust or change photo"
                      >
                        {profileAvatar ? (
                          <img
                            src={profileAvatar}
                            alt={profileName || 'Profile Photo'}
                            className="w-24 h-24 sm:w-28 sm:h-28 rounded-full object-cover ring-4 ring-emerald-500/30 shadow-md"
                          />
                        ) : (
                          <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-full bg-gradient-to-tr from-emerald-600 via-teal-600 to-emerald-500 text-white font-extrabold text-2xl sm:text-3xl flex items-center justify-center shadow-md ring-4 ring-emerald-500/20">
                            {profileName ? profileName.slice(0, 2).toUpperCase() : 'ME'}
                          </div>
                        )}
                        <div className="absolute inset-0 rounded-full bg-black/40 flex flex-col items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity text-white text-[10px] font-bold">
                          <Camera className="w-5 h-5 mb-0.5 text-white" />
                          <span>Tap to Edit</span>
                        </div>
                        {isProcessingProfilePhoto && (
                          <div className="absolute inset-0 rounded-full bg-black/50 flex items-center justify-center text-white text-xs font-semibold">
                            Processing...
                          </div>
                        )}
                      </div>

                      <div className="flex flex-col gap-2.5 w-full sm:w-auto">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            ref={profileFileInputRef}
                            type="file"
                            accept="image/*"
                            onChange={handleProfilePhotoChange}
                            className="opacity-0 w-0 h-0 absolute pointer-events-none"
                          />
                          <button
                            type="button"
                            onClick={() => profileFileInputRef.current?.click()}
                            disabled={isProcessingProfilePhoto}
                            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors cursor-pointer shadow-xs disabled:opacity-50"
                          >
                            <Camera className="w-3.5 h-3.5" />
                            <span>Upload from Device</span>
                          </button>

                          {profileAvatar && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setSettingsCropImageSrc(profileAvatar);
                                  setIsSettingsCropModalOpen(true);
                                }}
                                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 text-xs font-semibold transition-colors cursor-pointer border border-indigo-200 dark:border-indigo-800"
                              >
                                <span>Crop & Adjust</span>
                              </button>
                              <button
                                type="button"
                                onClick={handleRemoveProfilePhoto}
                                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400 text-xs font-semibold transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Remove</span>
                              </button>
                            </>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400">
                          Recommended: Square image (PNG, JPG, or WebP). Compressed locally to maintain ultra-fast app load times.
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Personal Information Inputs */}
                  <div className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
                    <span className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider block">
                      Account Details
                    </span>

                    <div className="space-y-4">
                      {/* Name input */}
                      <div>
                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                          Display Name <span className="text-rose-500">*</span>
                        </label>
                        <input
                          type="text"
                          required
                          value={profileName}
                          onChange={(e) => {
                            profileDraftEdited.current = true;
                            setProfileName(e.target.value);
                          }}
                          placeholder="e.g. Alex Morgan"
                          className="w-full px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
                        />
                      </div>

                      {/* 10-Digit Indian Mobile input (No OTP / No Country Code Input) */}
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <label className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                            <Phone className="w-3.5 h-3.5 text-emerald-600" />
                            <span>
                              10-Digit Indian Mobile {googleUser?.uid && <span className="text-rose-500">*</span>}
                            </span>
                          </label>
                          {googleUser?.uid && (() => {
                            const ready = isRegisteredIdentityComplete({
                              uid: googleUser.uid,
                              email: googleUser.email || profileEmail || userProfile.email,
                              emailVerified: googleUser.emailVerified,
                              name: profileName.trim(),
                              profile: { mobile: profileMobile.trim(), email: googleUser.email || profileEmail || userProfile.email },
                            });
                            return (
                              <span
                                className={`text-[10px] font-bold inline-flex items-center gap-1 ${
                                  ready ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
                                }`}
                              >
                                {ready ? (
                                  <>
                                    <ShieldCheck className="w-3 h-3" />
                                    Shared Groups Ready
                                  </>
                                ) : (
                                  <>
                                    <AlertTriangle className="w-3 h-3" />
                                    Required for Shared Groups
                                  </>
                                )}
                              </span>
                            );
                          })()}
                        </div>
                        <input
                          type="tel"
                          inputMode="numeric"
                          maxLength={10}
                          required={Boolean(googleUser?.uid)}
                          value={profileMobile}
                          onChange={(e) => {
                            profileDraftEdited.current = true;
                            setProfileMobile(sanitizePhoneDigits(e.target.value).slice(0, 10));
                          }}
                          placeholder="10-digit mobile e.g. 9876543210"
                          className="w-full px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white text-sm font-semibold font-mono focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
                        />
                        <p className="text-[11px] text-slate-400 mt-1.5 leading-relaxed">
                          Entered as 10 digits without OTP or country code. Mobile numbers are unverified and may be shared with authorized group members. Personal finances and local-only groups work without sign-in.
                        </p>
                      </div>

                      {/* Tagline / Bio input */}
                      <div>
                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                          Tagline or Role
                        </label>
                        <input
                          type="text"
                          value={profileTagline}
                          onChange={(e) => setProfileTagline(e.target.value)}
                          placeholder="e.g. Personal Account, Freelancer, Investor"
                          className="w-full px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
                        />
                      </div>

                      {/* Email input (verified Google identity when signed in, or optional offline-only) */}
                      <div>
                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                          Email Address{' '}
                          <span className="text-slate-400 font-normal">
                            {googleUser?.uid ? '(Verified Google Account)' : '(Optional, offline-only)'}
                          </span>
                        </label>
                        <input
                          type="email"
                          value={googleUser?.email || profileEmail}
                          readOnly={Boolean(googleUser?.uid)}
                          onChange={(e) => {
                            if (!googleUser?.uid) setProfileEmail(e.target.value);
                          }}
                          placeholder="e.g. user@example.com"
                          className={`w-full px-4 py-2.5 rounded-xl border text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/50 ${
                            googleUser?.uid
                              ? 'bg-slate-100 dark:bg-slate-800/60 border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                              : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white'
                          }`}
                        />
                      </div>
                    </div>
                  </div>

                  {requiresProfileAcceptance && (
                    <RegistrationLegalAcceptance
                      checked={profileLegalAccepted}
                      onChange={checked => setProfileAcceptedUid(checked ? googleUser?.uid || null : null)}
                      disabled={isSavingProfileRegistration}
                      openInNewTab={Boolean(legalLinkTarget)}
                    />
                  )}

                  {/* Cloud Backup & Identity Card */}
                  <ProfileAuthCard />

                  {/* Save Button */}
                </form>
              </div>
            )}

            {/* ----------------------------------------------------- */}
            {/* SCREEN: Personalization & Dashboard Layout            */}
            {/* ----------------------------------------------------- */}
            {selectedSection === 'customize' && (
              <div className="space-y-6">
                {/* Header with Quick Switcher to Dedicated Customizer */}
                <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-purple-500/10 via-indigo-500/10 to-teal-500/10 border border-purple-500/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-purple-600 text-white flex items-center justify-center shadow-md shadow-purple-600/30 shrink-0">
                      <Sliders className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                        Personalization & Customization
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Customize bottom buttons, reorder dashboard widgets, and set transaction defaults
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 self-start sm:self-auto shrink-0 flex-wrap">
                    <button
                      type="button"
                      onClick={handleSaveCustomize}
                      className="text-xs font-bold px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white shadow-md shadow-purple-600/20 active:scale-95 cursor-pointer flex items-center gap-1.5 transition-all"
                    >
                      <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                      <span>Save Changes</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        handleClose();
                        setIsCustomizeModalOpen(true);
                      }}
                      className="text-xs font-semibold px-3 py-2 rounded-xl border border-purple-200 dark:border-purple-800 bg-white/80 dark:bg-slate-800/80 text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-slate-800 shadow-2xs cursor-pointer flex items-center gap-1.5 transition-all"
                    >
                      <Sliders className="w-3.5 h-3.5" />
                      <span>Full Customizer</span>
                    </button>
                  </div>
                </div>

                {/* BOTTOM NAVIGATION BAR (4 SLOTS) CUSTOMIZER */}
                <div id="customize-section-navigation" className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                        <Navigation className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                        <span>Bottom Navigation Buttons (4 Slots)</span>
                      </h4>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Customize your 4 primary quick-access buttons. Swap Investments, Debts, or Split Expenses into any slot!
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={handleResetNavTabs}
                      className="px-2.5 py-1 text-[11px] font-semibold text-slate-500 hover:text-purple-600 flex items-center gap-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      title="Reset to default tabs (Home, Accounts, Investments, Analytics)"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reset Default</span>
                    </button>
                  </div>

                  {/* Quick Presets */}
                  <div className="space-y-1.5 pt-1">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                      Quick Presets
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => handleApplyNavPreset(['home', 'accounts', 'investments', 'analytics'])}
                        className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-800/80 hover:border-purple-400 text-left cursor-pointer transition-all hover:shadow-xs group"
                      >
                        <div className="text-xs font-bold text-slate-900 dark:text-white group-hover:text-purple-600 dark:group-hover:text-purple-400">
                          Core Finance (Default)
                        </div>
                        <div className="text-[10px] text-slate-400 truncate mt-0.5">
                          Home, Accounts, Investments, Analytics
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleApplyNavPreset(['home', 'accounts', 'split_expenses', 'analytics'])}
                        className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-800/80 hover:border-purple-400 text-left cursor-pointer transition-all hover:shadow-xs group"
                      >
                        <div className="text-xs font-bold text-slate-900 dark:text-white group-hover:text-purple-600 dark:group-hover:text-purple-400">
                          Split Bills & Trips
                        </div>
                        <div className="text-[10px] text-slate-400 truncate mt-0.5">
                          Home, Accounts, Split Exp, Analytics
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleApplyNavPreset(['home', 'accounts', 'debts', 'analytics'])}
                        className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-800/80 hover:border-purple-400 text-left cursor-pointer transition-all hover:shadow-xs group"
                      >
                        <div className="text-xs font-bold text-slate-900 dark:text-white group-hover:text-purple-600 dark:group-hover:text-purple-400">
                          Debts & Loans Ledger
                        </div>
                        <div className="text-[10px] text-slate-400 truncate mt-0.5">
                          Home, Accounts, Debts, Analytics
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleApplyNavPreset(['home', 'investments', 'accounts', 'analytics'])}
                        className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-800/80 hover:border-purple-400 text-left cursor-pointer transition-all hover:shadow-xs group"
                      >
                        <div className="text-xs font-bold text-slate-900 dark:text-white group-hover:text-purple-600 dark:group-hover:text-purple-400">
                          Portfolio & Trader
                        </div>
                        <div className="text-[10px] text-slate-400 truncate mt-0.5">
                          Home, Investments, Accounts, Analytics
                        </div>
                      </button>
                    </div>
                  </div>

                  {/* Live Preview */}
                  <div className="p-3.5 bg-slate-100/80 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-700/80">
                    <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider block mb-2 text-center">
                      Live Bottom Bar Preview
                    </span>
                    <div className="grid grid-cols-5 items-center gap-1 bg-white dark:bg-slate-900 rounded-xl p-2.5 border border-slate-200 dark:border-slate-800 shadow-2xs">
                      {(() => {
                        const c = AVAILABLE_NAV_TABS[navTabs[0]] || AVAILABLE_NAV_TABS.home;
                        const Icon = c.icon;
                        return (
                          <div className="flex flex-col items-center justify-center text-center">
                            <Icon className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                            <span className="text-[9px] font-bold text-slate-700 dark:text-slate-300 mt-0.5 truncate max-w-[55px]">
                              {c.label}
                            </span>
                          </div>
                        );
                      })()}

                      {(() => {
                        const c = AVAILABLE_NAV_TABS[navTabs[1]] || AVAILABLE_NAV_TABS.accounts;
                        const Icon = c.icon;
                        return (
                          <div className="flex flex-col items-center justify-center text-center">
                            <Icon className="w-4 h-4 text-slate-500" />
                            <span className="text-[9px] font-semibold text-slate-500 mt-0.5 truncate max-w-[55px]">
                              {c.label}
                            </span>
                          </div>
                        );
                      })()}

                      <div className="flex flex-col items-center justify-center">
                        <div className="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center text-xs font-bold shadow-xs">
                          +
                        </div>
                        <span className="text-[8px] text-slate-400 uppercase font-medium mt-0.5">
                          Add
                        </span>
                      </div>

                      {(() => {
                        const c = AVAILABLE_NAV_TABS[navTabs[2]] || AVAILABLE_NAV_TABS.investments;
                        const Icon = c.icon;
                        return (
                          <div className="flex flex-col items-center justify-center text-center">
                            <Icon className="w-4 h-4 text-slate-500" />
                            <span className="text-[9px] font-semibold text-slate-500 mt-0.5 truncate max-w-[55px]">
                              {c.label}
                            </span>
                          </div>
                        );
                      })()}

                      {(() => {
                        const c = AVAILABLE_NAV_TABS[navTabs[3]] || AVAILABLE_NAV_TABS.analytics;
                        const Icon = c.icon;
                        return (
                          <div className="flex flex-col items-center justify-center text-center">
                            <Icon className="w-4 h-4 text-slate-500" />
                            <span className="text-[9px] font-semibold text-slate-500 mt-0.5 truncate max-w-[55px]">
                              {c.label}
                            </span>
                          </div>
                        );
                      })()}
                    </div>
                  </div>

                  {/* 4 Slots */}
                  <div className="space-y-2.5">
                    {navTabs.map((tabId, index) => {
                      const currentTabInfo = ALL_POSSIBLE_TABS.find((t) => t.id === tabId) || ALL_POSSIBLE_TABS[0];
                      const Icon = currentTabInfo.icon;

                      const slotLabels = [
                        'Slot 1: Far Left',
                        'Slot 2: Left of Add (+)',
                        'Slot 3: Right of Add (+)',
                        'Slot 4: Far Right',
                      ];

                      return (
                        <div
                          key={`slot-${index}`}
                          className="p-3 rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-slate-50 dark:bg-slate-850 flex items-center justify-between gap-3 shadow-2xs"
                        >
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <span className="w-6 h-6 rounded-lg bg-purple-500/10 text-purple-600 dark:text-purple-400 text-xs font-black flex items-center justify-center shrink-0">
                              {index + 1}
                            </span>

                            <div className="w-8 h-8 rounded-xl bg-slate-200/70 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-300/60 dark:border-slate-700/60 flex items-center justify-center shrink-0 shadow-2xs">
                              <Icon className="w-4 h-4" />
                            </div>

                            <div className="min-w-0 flex-1">
                              <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-slate-500 tracking-wider block">
                                {slotLabels[index]}
                              </span>

                              <select
                                value={tabId}
                                onChange={(e) => handleNavSlotChange(index, e.target.value as ActiveTab)}
                                className="w-full mt-1 px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-900 dark:text-white outline-none cursor-pointer focus:ring-2 focus:ring-purple-500 shadow-2xs"
                              >
                                {ALL_POSSIBLE_TABS.map((option) => (
                                  <option key={option.id} value={option.id}>
                                    {option.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={index === 0}
                              onClick={() => handleNavMoveUp(index)}
                              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                              title="Move Up"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={index === navTabs.length - 1}
                              onClick={() => handleNavMoveDown(index)}
                              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                              title="Move Down"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Default Bank Account & Categories Card */}
                <div id="customize-section-defaults" className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
                  <div>
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <CreditCard className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                      <span>Default Accounts & Categories for Transactions</span>
                    </h4>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Choose which bank account and categories are pre-selected when creating new transactions.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1">
                    {/* Default Bank Account */}
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
                        Default Bank Account
                      </label>
                      <select
                        value={settings.defaultAccountId || ''}
                        onChange={(e) => updateSettings({ defaultAccountId: e.target.value || undefined })}
                        className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-medium text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-purple-500 cursor-pointer"
                      >
                        <option value="">First Available Account (Default)</option>
                        {accounts
                          .filter((a) => !a.isArchived)
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name} ({a.type})
                            </option>
                          ))}
                      </select>
                    </div>

                    {/* Default Expense Category */}
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
                        Default Expense Category
                      </label>
                      <select
                        value={settings.defaultExpenseCategoryId || ''}
                        onChange={(e) => updateSettings({ defaultExpenseCategoryId: e.target.value || undefined })}
                        className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-medium text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-purple-500 cursor-pointer"
                      >
                        <option value="">First Expense Category (Default)</option>
                        {categories
                          .filter((c) => c.type === 'expense')
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </select>
                    </div>

                    {/* Default Income Category */}
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
                        Default Income Category
                      </label>
                      <select
                        value={settings.defaultIncomeCategoryId || ''}
                        onChange={(e) => updateSettings({ defaultIncomeCategoryId: e.target.value || undefined })}
                        className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-medium text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-purple-500 cursor-pointer"
                      >
                        <option value="">First Income Category (Default)</option>
                        {categories
                          .filter((c) => c.type === 'income')
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </select>
                    </div>
                  </div>
                </div>

                <div id="customize-section-home" className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-purple-500/10 via-indigo-500/10 to-teal-500/10 border border-purple-500/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-purple-600 text-white flex items-center justify-center shadow-md shadow-purple-600/30 shrink-0">
                      <Sliders className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                        Personalization & Dashboard Layout
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Reorder modules on your home dashboard using the arrows, and toggle visibility on or off.
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleResetLayoutToDefault}
                    className="text-xs font-semibold px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-purple-600 dark:text-purple-400 hover:bg-slate-50 shadow-xs cursor-pointer self-start sm:self-auto"
                  >
                    Reset Layout to Default
                  </button>
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden shadow-xs">
                  {widgets.map((widget, index) => (
                    <div
                      key={widget.id}
                      className={`p-4 flex items-center justify-between gap-3 transition-colors ${
                        widget.visible ? '' : 'bg-slate-50/50 dark:bg-slate-900/40 opacity-70'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-7 h-7 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 flex items-center justify-center font-mono font-bold text-xs shrink-0">
                          #{index + 1}
                        </div>

                        <div className="min-w-0">
                          <span className="text-sm font-bold text-slate-900 dark:text-white truncate block">
                            {widget.title}
                          </span>
                          <span className="text-xs text-slate-400">
                            {widget.visible ? 'Displayed on Dashboard' : 'Hidden from Dashboard'}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleToggleWidget(widget.id)}
                          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                            widget.visible
                              ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700'
                          }`}
                        >
                          {widget.visible ? (
                            <>
                              <Eye className="w-3.5 h-3.5" />
                              <span>Visible</span>
                            </>
                          ) : (
                            <>
                              <EyeOff className="w-3.5 h-3.5" />
                              <span>Hidden</span>
                            </>
                          )}
                        </button>

                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            disabled={index === 0}
                            onClick={() => handleMoveWidgetUp(index)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-purple-600 dark:hover:text-purple-400 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-20 disabled:pointer-events-none transition-colors cursor-pointer"
                            title="Move up"
                          >
                            <ArrowUp className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={index === widgets.length - 1}
                            onClick={() => handleMoveWidgetDown(index)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-purple-600 dark:hover:text-purple-400 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-20 disabled:pointer-events-none transition-colors cursor-pointer"
                            title="Move down"
                          >
                            <ArrowDown className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {/* ANALYTICS TAB CARDS CUSTOMIZER */}
                <div id="customize-section-analytics" className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
                  <div>
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <PieChart className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                      <span>Analytics Tab Display Cards</span>
                    </h4>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Reorder display cards on your Analytics tab or toggle visibility on/off.
                    </p>
                  </div>

                  <div className="space-y-3">
                    {analyticsCards.map((card, index) => (
                      <div
                        key={card.id}
                        className={`p-4 sm:p-5 rounded-2xl border transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                          card.visible
                            ? 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                            : 'bg-slate-100/50 dark:bg-slate-800/40 border-dashed border-slate-200 dark:border-slate-800 opacity-60'
                        }`}
                      >
                        <div className="flex items-center gap-3.5 min-w-0 flex-1">
                          <span className="w-9 h-9 rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-400 text-xs font-black flex items-center justify-center shrink-0">
                            #{index + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white block whitespace-normal break-words leading-snug">
                              {card.name}
                            </span>
                            <span className="text-[10px] text-slate-400 mt-0.5 block">Order: #{index + 1}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                          <button
                            type="button"
                            onClick={() => {
                              setAnalyticsCards((prev) =>
                                prev.map((c) => (c.id === card.id ? { ...c, visible: !c.visible } : c))
                              );
                            }}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
                              card.visible
                                ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-400'
                            }`}
                          >
                            {card.visible ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                            <span>{card.visible ? 'Visible' : 'Hidden'}</span>
                          </button>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={index === 0}
                              onClick={() => {
                                const next = [...analyticsCards];
                                const temp = next[index];
                                next[index] = next[index - 1];
                                next[index - 1] = temp;
                                next.forEach((c, idx) => (c.order = idx + 1));
                                setAnalyticsCards(next);
                              }}
                              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                              title="Move Up"
                            >
                              <ArrowUp className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              disabled={index === analyticsCards.length - 1}
                              onClick={() => {
                                const next = [...analyticsCards];
                                const temp = next[index];
                                next[index] = next[index + 1];
                                next[index + 1] = temp;
                                next.forEach((c, idx) => (c.order = idx + 1));
                                setAnalyticsCards(next);
                              }}
                              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                              title="Move Down"
                            >
                              <ArrowDown className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* NET WORTH TAB CARDS CUSTOMIZER */}
                <div id="customize-section-networth" className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
                  <div>
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <Scale className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                      <span>Net Worth Screen Display Cards</span>
                    </h4>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Reorder display cards on your Net Worth screen or toggle visibility on/off.
                    </p>
                  </div>

                  <div className="space-y-3">
                    {netWorthCards.map((card, index) => (
                      <div
                        key={card.id}
                        className={`p-4 sm:p-5 rounded-2xl border transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                          card.visible
                            ? 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                            : 'bg-slate-100/50 dark:bg-slate-800/40 border-dashed border-slate-200 dark:border-slate-800 opacity-60'
                        }`}
                      >
                        <div className="flex items-center gap-3.5 min-w-0 flex-1">
                          <span className="w-9 h-9 rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-400 text-xs font-black flex items-center justify-center shrink-0">
                            #{index + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white block whitespace-normal break-words leading-snug">
                              {card.name}
                            </span>
                            <span className="text-[10px] text-slate-400 mt-0.5 block">Order: #{index + 1}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                          <button
                            type="button"
                            onClick={() => {
                              setNetWorthCards((prev) =>
                                prev.map((c) => (c.id === card.id ? { ...c, visible: !c.visible } : c))
                              );
                            }}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
                              card.visible
                                ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-400'
                            }`}
                          >
                            {card.visible ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                            <span>{card.visible ? 'Visible' : 'Hidden'}</span>
                          </button>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={index === 0}
                              onClick={() => {
                                const next = [...netWorthCards];
                                const temp = next[index];
                                next[index] = next[index - 1];
                                next[index - 1] = temp;
                                next.forEach((c, idx) => (c.order = idx + 1));
                                setNetWorthCards(next);
                              }}
                              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                              title="Move Up"
                            >
                              <ArrowUp className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              disabled={index === netWorthCards.length - 1}
                              onClick={() => {
                                const next = [...netWorthCards];
                                const temp = next[index];
                                next[index] = next[index + 1];
                                next[index + 1] = temp;
                                next.forEach((c, idx) => (c.order = idx + 1));
                                setNetWorthCards(next);
                              }}
                              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                              title="Move Down"
                            >
                              <ArrowDown className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* INVESTMENTS TAB CARDS CUSTOMIZER */}
                <div id="customize-section-investments" className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
                  <div>
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <TrendingUp className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                      <span>Investments Tab Display Cards</span>
                    </h4>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Reorder display cards on your Investments tab or toggle visibility on/off:
                    </p>
                  </div>

                  <div className="p-3.5 rounded-2xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/60 flex items-start gap-3">
                    <div className="w-7 h-7 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0 mt-0.5">
                      <Sparkles className="w-4 h-4" />
                    </div>
                    <div className="text-xs space-y-0.5">
                      <div className="font-bold text-emerald-900 dark:text-emerald-300">
                        Essential Controls Pinned on Top
                      </div>
                      <p className="text-emerald-700 dark:text-emerald-400/90 leading-relaxed">
                        Your asset navigation and master portfolio summary are permanently pinned at the top for quick access. You can customize the visibility and order of the remaining analysis and holdings cards.
                      </p>
                    </div>
                  </div>

                  {/* Permanently Pinned Controls Indicator */}
                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/60 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 text-[10px] font-black uppercase tracking-wider border border-emerald-300 dark:border-emerald-700 shrink-0">
                        Pinned
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          Asset Type Navigation & Master Portfolio Summary Header
                        </div>
                        <div className="text-[10px] text-slate-400 truncate">
                          Fixed at top: Asset Switcher, Valuation, 1-Day Change, Returns, & Quick Actions
                        </div>
                      </div>
                    </div>
                    <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-1 rounded-lg shrink-0">
                      Always Visible
                    </span>
                  </div>

                  <div className="space-y-3">
                    {investmentCards.map((card, index) => (
                      <div
                        key={card.id}
                        className={`p-4 sm:p-5 rounded-2xl border transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                          card.visible
                            ? 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                            : 'bg-slate-100/50 dark:bg-slate-800/40 border-dashed border-slate-200 dark:border-slate-800 opacity-60'
                        }`}
                      >
                        <div className="flex items-center gap-3.5 min-w-0 flex-1">
                          <span className="w-9 h-9 rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-400 text-xs font-black flex items-center justify-center shrink-0">
                            #{index + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white block whitespace-normal break-words leading-snug">
                              {card.name}
                            </span>
                            <span className="text-[10px] text-slate-400 mt-0.5 block">Order: #{index + 1}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                          <button
                            type="button"
                            onClick={() => {
                              setInvestmentCards((prev) =>
                                prev.map((c) => (c.id === card.id ? { ...c, visible: !c.visible } : c))
                              );
                            }}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
                              card.visible
                                ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-400'
                            }`}
                          >
                            {card.visible ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                            <span>{card.visible ? 'Visible' : 'Hidden'}</span>
                          </button>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={index === 0}
                              onClick={() => {
                                const next = [...investmentCards];
                                const temp = next[index];
                                next[index] = next[index - 1];
                                next[index - 1] = temp;
                                next.forEach((c, idx) => (c.order = idx + 1));
                                setInvestmentCards(next);
                              }}
                              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                              title="Move Up"
                            >
                              <ArrowUp className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              disabled={index === investmentCards.length - 1}
                              onClick={() => {
                                const next = [...investmentCards];
                                const temp = next[index];
                                next[index] = next[index + 1];
                                next[index + 1] = temp;
                                next.forEach((c, idx) => (c.order = idx + 1));
                                setInvestmentCards(next);
                              }}
                              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                              title="Move Down"
                            >
                              <ArrowDown className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Save Customization Action Bar */}
                <div className="pt-6 mt-6 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={handleResetLayoutToDefault}
                    className="px-3 py-2 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer transition-colors"
                  >
                    Reset Layout to Default
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveCustomize}
                    className="flex items-center gap-1.5 px-5 py-2.5 bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold rounded-xl shadow-md shadow-purple-600/20 active:scale-95 transition-all cursor-pointer"
                  >
                    <Check className="w-4 h-4 stroke-[2.5]" />
                    <span>Save Customization</span>
                  </button>
                </div>
              </div>
            )}

            {/* ----------------------------------------------------- */}
            {/* SCREEN: Theme & Visual Styling                        */}
            {/* ----------------------------------------------------- */}
            {selectedSection === 'theme' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                    Theme & Visual Appearance
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Select your preferred contrast and aesthetic theme. Changes are applied instantly across the entire application and saved offline.
                  </p>
                </div>

                {/* 4 Theme Options */}
                <div data-tour="settings-theme-options" className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
                  {/* Option 1: Dark Mode (Current Slate) */}
                  <div
                    onClick={() => setTheme('dark')}
                    className={`p-3.5 sm:p-5 rounded-2xl border-2 transition-all cursor-pointer bg-slate-900 text-white space-y-2 sm:space-y-3 relative overflow-hidden group ${
                      settings.theme === 'dark'
                        ? 'border-emerald-500 ring-4 ring-emerald-500/20 shadow-lg'
                        : 'border-slate-800 opacity-80 hover:opacity-100 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="w-10 h-10 rounded-xl bg-slate-800 text-amber-400 flex items-center justify-center border border-slate-700">
                        <Moon className="w-5 h-5" />
                      </div>
                      {settings.theme === 'dark' && (
                        <span className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-400 text-xs font-bold border border-emerald-500/30">
                          <Check className="w-3.5 h-3.5 stroke-[2.5]" /> Active
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="font-bold text-sm block text-white">Dark Mode</span>
                      <span className="text-[11px] font-semibold text-emerald-400 block mt-0.5">OLED Midnight</span>
                      <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                        Deep slate-charcoal palette with gentle typography. Comfortable and easy on the eyes in low light.
                      </p>
                    </div>
                  </div>

                  {/* Option 2: AMOLED Pure Black Mode (New) */}
                  <div
                    onClick={() => setTheme('black')}
                    className={`p-3.5 sm:p-5 rounded-2xl border-2 transition-all cursor-pointer bg-black text-white space-y-2 sm:space-y-3 relative overflow-hidden group ${
                      settings.theme === 'black'
                        ? 'border-emerald-500 ring-4 ring-emerald-500/20 shadow-lg'
                        : 'border-zinc-800 opacity-80 hover:opacity-100 hover:border-zinc-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="w-10 h-10 rounded-xl bg-zinc-900 text-emerald-400 flex items-center justify-center border border-zinc-800">
                        <Sparkles className="w-5 h-5" />
                      </div>
                      {settings.theme === 'black' && (
                        <span className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-400 text-xs font-bold border border-emerald-500/30">
                          <Check className="w-3.5 h-3.5 stroke-[2.5]" /> Active
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="font-bold text-sm block text-white">Pure Black</span>
                      <span className="text-[11px] font-semibold text-emerald-400 block mt-0.5">AMOLED Pitch Black</span>
                      <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                        100% pitch black surfaces (#000000). Maximum battery savings on OLED displays with high-contrast emerald details.
                      </p>
                    </div>
                  </div>

                  {/* Option 3: Light Mode */}
                  <div
                    onClick={() => setTheme('light')}
                    className={`p-3.5 sm:p-5 rounded-2xl border-2 transition-all cursor-pointer bg-white text-slate-900 space-y-2 sm:space-y-3 relative overflow-hidden group ${
                      settings.theme === 'light'
                        ? 'border-emerald-600 ring-4 ring-emerald-500/20 shadow-lg'
                        : 'border-slate-200 opacity-80 hover:opacity-100 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center border border-amber-200/60">
                        <Sun className="w-5 h-5" />
                      </div>
                      {settings.theme === 'light' && (
                        <span className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-bold border border-emerald-200">
                          <Check className="w-3.5 h-3.5 stroke-[2.5]" /> Active
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="font-bold text-sm block text-slate-900">Light Mode</span>
                      <span className="text-[11px] font-semibold text-amber-600 block mt-0.5">Daylight Paper</span>
                      <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                        Crisp white paper theme optimized for bright daylight conditions and high clarity outdoor readability.
                      </p>
                    </div>
                  </div>

                  {/* Option 4: System Default */}
                  <div
                    onClick={() => setTheme('system')}
                    className={`p-3.5 sm:p-5 rounded-2xl border-2 transition-all cursor-pointer bg-slate-100 dark:bg-slate-900 text-slate-900 dark:text-white space-y-2 sm:space-y-3 relative overflow-hidden group ${
                      settings.theme === 'system'
                        ? 'border-emerald-500 ring-4 ring-emerald-500/20 shadow-lg'
                        : 'border-slate-200 dark:border-slate-800 opacity-80 hover:opacity-100 hover:border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="w-10 h-10 rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-400 flex items-center justify-center border border-purple-500/20">
                        <Laptop className="w-5 h-5" />
                      </div>
                      {settings.theme === 'system' && (
                        <span className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs font-bold border border-emerald-500/30">
                          <Check className="w-3.5 h-3.5 stroke-[2.5]" /> Auto
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="font-bold text-sm block">System Auto</span>
                      <span className="text-[11px] font-semibold text-purple-600 dark:text-purple-400 block mt-0.5">
                        Matches Device OS ({isDark ? 'Dark' : 'Light'})
                      </span>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                        Automatically switches between light and dark according to your device's sunrise/sunset or system schedule.
                      </p>
                    </div>
                  </div>
                </div>

                {/* Live Theme Preview Box */}
                <div className="p-4 sm:p-5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Live Preview ({resolvedTheme === 'black' ? 'Pure Black Mode Active' : resolvedTheme === 'dark' ? 'Dark Mode Active' : 'Light Mode Active'})
                    </span>
                    <button
                      type="button"
                      onClick={toggleTheme}
                      className="px-2.5 py-1 text-xs font-semibold rounded-lg bg-white dark:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-600 transition-colors flex items-center gap-1.5 cursor-pointer shadow-2xs"
                    >
                      {isDark ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5 text-slate-600" />}
                      <span>Quick Switch Mode</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
                      <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 block">Sample Bank Account</span>
                      <span className="text-xl font-extrabold text-slate-900 dark:text-white tabular-nums block mt-1">₹45,280.00</span>
                      <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold mt-1 inline-block">● Active Asset</span>
                    </div>

                    <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs flex items-center justify-between">
                      <div>
                        <span className="text-xs font-bold text-slate-900 dark:text-white block">Grocery & Supplies</span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">HDFC Bank · 18/10/2026</span>
                      </div>
                      <span className="text-sm font-extrabold text-rose-600 dark:text-rose-400 tabular-nums">-₹1,450.00</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ----------------------------------------------------- */}
            {/* SCREEN: Feature Lock & Module Manager                 */}
            {/* ----------------------------------------------------- */}
            {selectedSection === 'feature_lock' && (
              <div className="space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                      <Lock className="w-4 h-4 text-emerald-600" />
                      <span>Feature Lock & Module Manager</span>
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Toggle active modules to customize your workspace. Locked modules hide tabs and dashboard cards.
                    </p>
                  </div>

                  <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
                    <button
                      type="button"
                      onClick={handleUnlockAllDraftFeatures}
                      className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 cursor-pointer transition-colors"
                    >
                      Unlock All
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveFeatureLocks}
                      className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl shadow-md shadow-emerald-600/20 active:scale-95 transition-all cursor-pointer"
                    >
                      <Check className="w-4 h-4 stroke-[2.5]" />
                      <span>Save Features</span>
                    </button>
                  </div>
                </div>

                {/* Modules Grid */}
                <div className="space-y-3">
                  {ALL_APP_FEATURES.map((feature) => {
                    const isUnlocked = draftFeatureLocks[feature.id] ?? true;
                    const FeatureIcon = feature.icon;
                    return (
                      <div
                        key={feature.id}
                        onClick={() => handleToggleDraftFeature(feature.id)}
                        className={`p-4 rounded-2xl border transition-all cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 group ${
                          isUnlocked
                            ? 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-emerald-500/50'
                            : 'bg-slate-50/60 dark:bg-slate-900/40 border-slate-200/60 dark:border-slate-800/60 opacity-75'
                        }`}
                      >
                        <div className="flex items-start gap-3.5 min-w-0">
                          <div
                            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                              isUnlocked ? feature.colorClass : 'bg-slate-200 dark:bg-slate-800 text-slate-400'
                            }`}
                          >
                            <FeatureIcon className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-sm text-slate-900 dark:text-white">
                                {feature.name}
                              </span>
                              <span
                                className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                  isUnlocked
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-400'
                                }`}
                              >
                                {isUnlocked ? 'Unlocked' : 'Locked'}
                              </span>
                            </div>
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                              {feature.description}
                            </p>
                            <span className="text-[11px] text-slate-400 dark:text-slate-500 block mt-1">
                              {feature.hides}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                          <span
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all ${
                              isUnlocked
                                ? 'bg-emerald-600 text-white shadow-xs'
                                : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {isUnlocked ? (
                              <>
                                <Unlock className="w-3.5 h-3.5" />
                                <span>Active</span>
                              </>
                            ) : (
                              <>
                                <Lock className="w-3.5 h-3.5" />
                                <span>Locked</span>
                              </>
                            )}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Bottom Save Button */}
                <div className="pt-6 mt-6 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={handleUnlockAllDraftFeatures}
                    className="px-3 py-2 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer transition-colors"
                  >
                    Unlock All Modules
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveFeatureLocks}
                    className="flex items-center gap-1.5 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl shadow-md shadow-emerald-600/20 active:scale-95 transition-all cursor-pointer"
                  >
                    <Check className="w-4 h-4 stroke-[2.5]" />
                    <span>Save Feature Configuration</span>
                  </button>
                </div>
              </div>
            )}

            {/* ----------------------------------------------------- */}
            {/* ----------------------------------------------------- */}
            {/* SCREEN: Security, App Lock & Biometrics               */}
            {/* ----------------------------------------------------- */}
            {selectedSection === 'security' && (
              <div className="space-y-6">
                {/* ----------------------------------------------------- */}
                {/* 1. STARTUP APP LOCK & BIOMETRIC VAULT (FEATURED TOP)  */}
                {/* ----------------------------------------------------- */}
                <div className="p-5 sm:p-6 rounded-3xl bg-gradient-to-br from-emerald-500/10 via-teal-500/10 to-slate-900/10 border-2 border-emerald-500/30 dark:border-emerald-500/25 space-y-5 shadow-sm">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-start sm:items-center gap-3.5">
                      <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 shadow-md transition-all ${
                        settings.isAppLockEnabled
                          ? 'bg-gradient-to-tr from-emerald-600 to-teal-500 text-white shadow-emerald-600/30 ring-4 ring-emerald-500/20'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-500'
                      }`}>
                        <Fingerprint className="w-6 h-6" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                            App Lock
                          </h3>
                          <span className={`text-[10px] font-extrabold px-2.5 py-0.5 rounded-full uppercase tracking-wider ${
                            settings.isAppLockEnabled
                              ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                              : 'bg-slate-200 dark:bg-slate-800 text-slate-500'
                          }`}>
                            {settings.isAppLockEnabled ? 'Active (Secured)' : 'Off (Open Access)'}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          if (settings.isAppLockEnabled) {
                            setAppLockConfig(false);
                            setIsSettingNewPin(false);
                          } else if (settings.appLockPin) {
                            setAppLockConfig(true, undefined, settings.useBiometricsIfAvailable ?? true);
                          } else {
                            setNewPinInput('');
                            setPinConfirmInput('');
                            setIsSettingNewPin(true);
                          }
                        }}
                        className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer shadow-xs active:scale-95 ${
                          settings.isAppLockEnabled
                            ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 hover:bg-rose-100 border border-rose-200 dark:border-rose-900/50'
                            : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-md shadow-emerald-600/20'
                        }`}
                      >
                        {settings.isAppLockEnabled ? (
                          <>
                            <Unlock className="w-3.5 h-3.5" />
                            <span>Disable Lock</span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-3.5 h-3.5" />
                            <span>Enable App Lock</span>
                          </>
                        )}
                      </button>

                      {settings.isAppLockEnabled && (
                        <button
                          type="button"
                          onClick={() => {
                            handleClose();
                            lockApp();
                          }}
                          className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs shadow-md shadow-amber-500/20 active:scale-95 transition-all cursor-pointer"
                          title="Immediately test the App Lock screen"
                        >
                          <Lock className="w-3.5 h-3.5" />
                          <span>Lock Now (Test)</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {settings.isAppLockEnabled || isSettingNewPin ? (
                    <div className="pt-4 border-t border-emerald-500/20 dark:border-slate-800 space-y-4 animate-in fade-in duration-150">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                        {/* PIN Configuration Card */}
                        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs space-y-2.5">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <KeyRound className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                              <span className="text-xs font-bold text-slate-900 dark:text-white">
                                4-Digit Security PIN
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400 px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60">
                                {isSettingNewPin ? 'Configuring' : 'PIN: • • • •'}
                              </span>
                            </div>
                          </div>

                          {isSettingNewPin ? (
                            <div className="space-y-3 pt-1">
                              <div className="grid grid-cols-2 gap-2">
                                <div>
                                  <label className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                                    New 4-Digit PIN
                                  </label>
                                  <div className="relative">
                                    <input
                                      type={showNewPinInput ? 'text' : 'password'}
                                      maxLength={4}
                                      value={newPinInput}
                                      onChange={(e) => setNewPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                                      placeholder="••••"
                                      className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-emerald-500 rounded-xl text-sm font-mono font-bold text-center tracking-widest text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                                      autoFocus
                                    />
                                  </div>
                                </div>
                                <div>
                                  <label className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                                    Confirm PIN
                                  </label>
                                  <div className="relative">
                                    <input
                                      type={showNewPinInput ? 'text' : 'password'}
                                      maxLength={4}
                                      value={pinConfirmInput}
                                      onChange={(e) => setPinConfirmInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                                      placeholder="••••"
                                      className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-emerald-500 rounded-xl text-sm font-mono font-bold text-center tracking-widest text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                                    />
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center justify-between">
                                <button
                                  type="button"
                                  onClick={() => setShowNewPinInput((prev) => !prev)}
                                  className="text-[11px] text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 flex items-center gap-1 cursor-pointer"
                                >
                                  {showNewPinInput ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                                  <span>{showNewPinInput ? 'Hide Digits' : 'Show Digits'}</span>
                                </button>

                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setIsSettingNewPin(false);
                                      setNewPinInput('');
                                      setPinConfirmInput('');
                                    }}
                                    className="px-3 py-1.5 text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (newPinInput.length !== 4) {
                                        showToast('PIN must be exactly 4 digits', 'error');
                                        return;
                                      }
                                      if (newPinInput !== pinConfirmInput) {
                                        showToast('PINs do not match. Please re-enter.', 'error');
                                        return;
                                      }
                                      setAppLockConfig(true, newPinInput, settings.useBiometricsIfAvailable ?? true);
                                      setIsSettingNewPin(false);
                                      setNewPinInput('');
                                      setPinConfirmInput('');
                                      showToast('Security PIN updated successfully', 'success');
                                    }}
                                    className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl cursor-pointer transition-colors shadow-xs"
                                  >
                                    Save PIN
                                  </button>
                                </div>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between pt-1">
                              <p className="text-xs text-slate-500 dark:text-slate-400">
                                Protected by your private 4-digit code.
                              </p>
                              <button
                                type="button"
                                onClick={() => {
                                  setNewPinInput('');
                                  setPinConfirmInput('');
                                  setIsSettingNewPin(true);
                                }}
                                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-200 cursor-pointer transition-colors"
                              >
                                Change PIN
                              </button>
                            </div>
                          )}
                        </div>

                        {/* Hardware Biometrics (Touch ID / Face ID) */}
                        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs space-y-2.5">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <Fingerprint className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                              <span className="text-xs font-bold text-slate-900 dark:text-white">
                                Device Biometrics
                              </span>
                            </div>
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                              !bioStatus.supported
                                ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                                : bioStatus.enrolled
                                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                            }`}>
                              {!bioStatus.supported
                                ? 'Unavailable'
                                : bioStatus.enrolled
                                  ? 'Enrolled'
                                  : 'Ready to Enroll'}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                            {bioStatus.supported
                              ? "Uses your phone's native fingerprint or face sensor (Android Biometrics / Touch ID) with 4-digit PIN fallback."
                              : bioStatus.reason || 'No biometric hardware or screen lock is currently configured on this device. 4-digit FinSync PIN remains active.'}
                          </p>
                          <div className="flex items-center justify-between pt-1">
                            <div className={`flex items-center gap-1.5 text-[11px] font-semibold ${
                              bioStatus.supported
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-amber-600 dark:text-amber-400'
                            }`}>
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              <span>{bioStatus.supported ? 'Hardware Authenticator' : 'PIN Fallback Active'}</span>
                            </div>
                            <button
                              type="button"
                              disabled={isTestingBio || !bioStatus.supported}
                              onClick={async () => {
                                setIsTestingBio(true);
                                try {
                                  if (bioStatus.enrolled) {
                                    const res = await authenticateDeviceBiometrics();
                                    if (res.success) {
                                      showToast('Fingerprint sensor verified successfully!', 'success');
                                    } else {
                                      showToast(res.error || 'Biometric verification cancelled', 'error');
                                    }
                                  } else {
                                    const res = await enrollDeviceBiometrics();
                                    if (res.success) {
                                      setBioStatus(await getBiometricStatusAsync());
                                      showToast('Fingerprint registered for FinSync!', 'success');
                                    } else {
                                      showToast(res.error || 'Biometric enrollment cancelled', 'error');
                                    }
                                  }
                                } catch (e: any) {
                                  showToast(e.message || 'Biometric operation failed', 'error');
                                } finally {
                                  setIsTestingBio(false);
                                  setBioStatus(await getBiometricStatusAsync());
                                }
                              }}
                              className="px-3 py-1.5 rounded-xl border border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/50 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-colors"
                            >
                              {isTestingBio
                                ? 'Scanning...'
                                : !bioStatus.supported
                                  ? 'Unavailable'
                                  : bioStatus.enrolled
                                    ? 'Test Biometrics'
                                    : 'Enable Biometrics'}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="p-3.5 rounded-2xl bg-white/80 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400">
                      <div className="flex items-center gap-2">
                        <Lock className="w-4 h-4 text-slate-400" />
                        <span>Startup lock is currently off. Anyone opening this app can view balances directly.</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (settings.appLockPin) {
                            setAppLockConfig(true, undefined, true);
                          } else {
                            setNewPinInput('');
                            setPinConfirmInput('');
                            setIsSettingNewPin(true);
                          }
                        }}
                        className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline shrink-0 cursor-pointer"
                      >
                        Enable App Lock
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ----------------------------------------------------- */}
            {/* SCREEN: Bank Account Settings                         */}
            {/* ----------------------------------------------------- */}
            {selectedSection === 'bank_accounts' && (
              <div className="space-y-6">
                <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                      <Landmark className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                        Bank Settings
                      </h3>
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                        Configure bank accounts, credit card limits, credentials, archiving, and deletion safely.
                      </p>
                    </div>
                  </div>

                  <button
                    onClick={() => setIsAccountCreationFlowOpen(true)}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-md shadow-emerald-600/20 transition-all shrink-0 cursor-pointer self-start sm:self-auto"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Add Account</span>
                  </button>
                </div>

                {/* Reorder Account Sequence Card */}
                <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-400 flex items-center justify-center shrink-0">
                      <ArrowUpDown className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                        Reorder Account Sequence
                      </h3>
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                        Customize the exact display order of bank accounts across the app
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setReorderList([...accounts]);
                      setIsReorderModalOpen(true);
                    }}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold shadow-md shadow-purple-600/20 transition-all shrink-0 cursor-pointer self-start sm:self-auto"
                  >
                    <ArrowUpDown className="w-4 h-4" />
                    <span>Reorder Accounts</span>
                  </button>
                </div>

                <div className="space-y-3">
                  {bankAndCreditAccounts.length === 0 ? (
                    <div className="p-8 text-center bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-slate-400">
                      <p className="text-xs font-semibold">No bank accounts or credit cards registered yet.</p>
                    </div>
                  ) : (
                    bankAndCreditAccounts.map((account) => {
                      const isCredit = account.type === 'credit';
                      const isProtectedSystemAccount = account.id === SYSTEM_DEMAT_ACCOUNT_ID || account.id === SYSTEM_DEBT_ACCOUNT_ID || account.isSystemDebtAccount;
                      return (
                        <div
                          key={account.id}
                          className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:border-emerald-500/40 transition-all"
                        >
                          <div className="flex items-center gap-3.5 min-w-0">
                            <AccountAvatar account={account} size="md" className="rounded-xl shrink-0" />
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <h4 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                                  {account.name}
                                </h4>
                                <span
                                  className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md ${
                                    isCredit
                                      ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400'
                                      : account.type === 'demat'
                                        ? 'bg-cyan-50 text-cyan-700 dark:bg-cyan-950/60 dark:text-cyan-400'
                                        : 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-400'
                                  }`}
                                >
                                  {isCredit ? 'Credit Card' : account.type === 'demat' ? 'Demat' : 'Bank Account'}
                                </span>
                                {account.isArchived && (
                                  <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 border border-amber-300/60 dark:border-amber-800/60">
                                    Archived
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-2 text-xs text-slate-400 dark:text-slate-500 mt-0.5">
                                {account.accountNumber ? (
                                  <span className="font-mono">Account •••• {account.accountNumber}</span>
                                ) : (
                                  <span>Standard Account</span>
                                )}
                                <span>·</span>
                                <span>
                                  Balance:{' '}
                                  <strong className="font-bold text-slate-800 dark:text-slate-200 tabular-nums">
                                    {formatINR(account.balance)}
                                  </strong>
                                </span>
                                {isCredit && account.creditLimit && (
                                  <>
                                    <span>·</span>
                                    <span>
                                      Limit:{' '}
                                      <strong className="text-slate-700 dark:text-slate-300 tabular-nums">
                                        {formatINR(account.creditLimit)}
                                      </strong>
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 self-end sm:self-auto shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100 dark:border-slate-800 w-full sm:w-auto justify-end">
                            <button
                              type="button"
                              onClick={() => {
                                if (isProtectedSystemAccount) {
                                  showToast('The canonical system account cannot be archived.', 'error');
                                  return;
                                }
                                updateAccount(account.id, { isArchived: !account.isArchived });
                                showToast(
                                  account.isArchived
                                    ? `Restored "${account.name}" to active accounts`
                                    : `Archived "${account.name}"`,
                                  'success'
                                );
                              }}
                              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                                account.isArchived
                                  ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 border border-emerald-200 dark:border-emerald-800'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                              }`}
                              title={account.isArchived ? 'Restore to active accounts' : 'Archive account'}
                              disabled={isProtectedSystemAccount}
                            >
                              <Archive className="w-3.5 h-3.5" />
                              <span>{account.isArchived ? 'Restore' : 'Archive'}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setEditingAccount(account);
                                setIsAccountModalOpen(true);
                              }}
                              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
                              title="Edit account credentials"
                            >
                              <Edit2 className="w-3.5 h-3.5 text-blue-500" />
                              <span>Edit</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                if (isProtectedSystemAccount) {
                                  showToast('The canonical Demat and Debt accounts cannot be deleted.', 'error');
                                  return;
                                }
                                if (accounts.length <= 1) {
                                  showToast('Cannot delete the only remaining account.', 'error');
                                  return;
                                }
                                setAccountToDelete(account);
                              }}
                              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/40 text-rose-600 dark:text-rose-400 text-xs font-semibold transition-colors cursor-pointer"
                              title="Delete account with safety check"
                              disabled={isProtectedSystemAccount}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete</span>
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="p-4 rounded-2xl bg-slate-100/70 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 flex items-start gap-3 text-xs text-slate-600 dark:text-slate-400">
                  <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                  <p>
                    Passbook balance integrity is protected. Modifying initial balances or deleting accounts preserves historical ledger integrity via automatic recalculation.
                  </p>
                </div>
              </div>
            )}

            {/* ----------------------------------------------------- */}
            {/* SCREEN: Net Liquid Wealth Selectors                   */}
            {/* ----------------------------------------------------- */}
            {selectedSection === 'liquid_wealth' && (
              <div className="space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                      Net Liquid Wealth Selectors
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Select which accounts contribute to your liquid wealth summary. Tap any account to toggle its inclusion, then tap Save Changes.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleSaveLiquidWealth}
                    className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl shadow-md shadow-emerald-600/20 active:scale-95 transition-all cursor-pointer self-start sm:self-auto shrink-0"
                  >
                    <Check className="w-4 h-4 stroke-[2.5]" />
                    <span>Save Changes</span>
                  </button>
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden shadow-xs">
                  {accounts.map((acc) => {
                    const isIncluded = draftLiquidAccounts[acc.id] ?? (acc.includeInNetLiquid ?? true);
                    return (
                      <div
                        key={acc.id}
                        onClick={() => handleToggleDraftLiquidAccount(acc.id)}
                        className="p-4 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer transition-colors"
                      >
                        <div className="flex items-center gap-3.5 min-w-0">
                          <AccountAvatar account={acc} size="md" className="rounded-xl shrink-0" />
                          <div className="min-w-0">
                            <span className="font-bold text-slate-900 dark:text-white block text-sm truncate">
                              {acc.name}
                            </span>
                            <span className="text-xs text-slate-400 capitalize">
                              {acc.type} · Balance:{' '}
                              <strong className="font-bold text-slate-700 dark:text-slate-300 tabular-nums">
                                {formatINR(acc.balance)}
                              </strong>
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all ${
                              isIncluded
                                ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                            }`}
                          >
                            {isIncluded ? (
                              <>
                                <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                                <span>Included</span>
                              </>
                            ) : (
                              <span>Excluded</span>
                            )}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Bottom Save Action Bar */}
                <div className="pt-6 mt-6 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={handleSaveLiquidWealth}
                    className="flex items-center gap-1.5 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl shadow-md shadow-emerald-600/20 active:scale-95 transition-all cursor-pointer"
                  >
                    <Check className="w-4 h-4 stroke-[2.5]" />
                    <span>Save Liquid Wealth Accounts</span>
                  </button>
                </div>
              </div>
            )}



            {/* ----------------------------------------------------- */}
            {/* SCREEN: Standalone Passbook CSV Engine                */}
            {/* ----------------------------------------------------- */}
            {selectedSection === 'csv_engine' && (
              <div className="space-y-6">
                {/* Header Banner */}
                <div className="p-5 rounded-2xl bg-gradient-to-r from-emerald-500/10 via-teal-500/10 to-sky-500/10 border border-emerald-500/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-md shadow-emerald-600/30 shrink-0">
                      <ReceiptText className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                        Passbook CSV Engine
                      </h3>
                    </div>
                  </div>
                </div>

                {/* Export & Import Action Cards */}
                <div data-tour="settings-csv-actions" className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 shadow-2xs">
                  <span className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider block">
                    Export & Import Passbook Entries
                  </span>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={exportCSV}
                      className="flex items-center justify-center gap-2 p-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-md shadow-emerald-600/20 transition-all cursor-pointer active:scale-95"
                    >
                      <Download className="w-4 h-4" />
                      <span>Export Passbook CSV</span>
                    </button>

                    <label className="flex items-center justify-center gap-2 p-4 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 font-bold text-xs transition-colors cursor-pointer border border-slate-200 dark:border-slate-700">
                      <Upload className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      <span>Import Passbook CSV (Auto-Sync)</span>
                      <input
                        ref={csvInputRef}
                        type="file"
                        accept=".csv,text/csv"
                        onChange={handleCSVSelect}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>

                {/* CSV Format Schema & Specification Table */}
                <div data-tour="settings-csv-schema" className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 shadow-2xs">
                  <span className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider block">
                    Required CSV Schema Format
                  </span>

                  <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-300 font-bold border-b border-slate-200/80 dark:border-slate-800">
                        <tr>
                          <th className="p-2.5">Date</th>
                          <th className="p-2.5">Category</th>
                          <th className="p-2.5">Amount</th>
                          <th className="p-2.5">Note</th>
                          <th className="p-2.5">Type</th>
                          <th className="p-2.5">Payment mode</th>
                          <th className="p-2.5">To payment Mode</th>
                          <th className="p-2.5">Tags</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 text-[11px] text-slate-600 dark:text-slate-300 font-mono">
                        <tr>
                          <td className="p-2.5">18/10/2026 14:30</td>
                          <td className="p-2.5 font-sans">Groceries</td>
                          <td className="p-2.5">1450.00</td>
                          <td className="p-2.5 font-sans">Supermarket</td>
                          <td className="p-2.5 font-sans">Expense</td>
                          <td className="p-2.5 font-sans">HDFC Bank</td>
                          <td className="p-2.5 font-sans">-</td>
                          <td className="p-2.5 font-sans">home;food</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* ----------------------------------------------------- */}
            {/* SCREEN: Recycle Bin (30-Day Auto Retention)           */}
            {/* ----------------------------------------------------- */}
            {selectedSection === 'bin' && (
              <div className="space-y-4">
                <BinView onClose={() => setSelectedSection(null)} isOpen={isSettingsModalOpen && selectedSection === 'bin'} />
              </div>
            )}

            {/* ----------------------------------------------------- */}
            {/* SCREEN: Investment CSV Engine                         */}
            {/* ----------------------------------------------------- */}
            {selectedSection === 'investment_csv' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                    Investment CSV Engine (Stocks & Mutual Funds)
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Import broker trade books (Zerodha, Groww, AngelOne) with automated bank transfers and CMP derivation.
                  </p>
                </div>

                <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <span className="font-bold text-slate-900 dark:text-white text-sm block">
                        Broker CSV Import Manager
                      </span>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Select a funding bank account and upload your trade statement.
                      </p>
                    </div>

                    <button
                      onClick={() => setIsInvestmentCSVModalOpen(true)}
                      className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-md shadow-blue-600/20 transition-all shrink-0 cursor-pointer"
                    >
                      <Upload className="w-4 h-4" />
                      <span>Open Investment CSV Importer</span>
                    </button>
                  </div>

                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => exportStocksCSVData({ includeCharges: true })}
                      className="flex items-center justify-center gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 font-semibold text-xs transition-colors cursor-pointer"
                    >
                      <Download className="w-4 h-4 text-blue-500" />
                      <span>Export Stocks CSV</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => exportMutualFundsCSVData({ includeCharges: true })}
                      className="flex items-center justify-center gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 font-semibold text-xs transition-colors cursor-pointer"
                    >
                      <Download className="w-4 h-4 text-emerald-500" />
                      <span>Export Mutual Funds CSV</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* ----------------------------------------------------- */}
            {/* SCREEN: Currency, Regional & Automation               */}
            {/* ----------------------------------------------------- */}
            {selectedSection === 'regional' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                    Currency, Date & Automation
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Configured for Indian Rupee notation (₹ Lakhs & Crores) and standard DD/MM/YYYY formatting.
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden shadow-xs">
                  <div className="p-4 flex items-center justify-between gap-3">
                    <div>
                      <span className="font-bold text-slate-900 dark:text-white block text-sm">
                        Currency Notation
                      </span>
                      <span className="text-xs text-slate-400">
                        Indian Rupee (₹) grouped by Thousands, Lakhs, and Crores
                      </span>
                    </div>
                    <span className="px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-xs font-bold font-mono shrink-0">
                      ₹ INR (Standard)
                    </span>
                  </div>

                  <div className="p-4 flex items-center justify-between gap-3">
                    <div>
                      <span className="font-bold text-slate-900 dark:text-white block text-sm">
                        Date Format
                      </span>
                      <span className="text-xs text-slate-400">
                        Indian Standard Day/Month/Year chronological notation
                      </span>
                    </div>
                    <span className="px-3 py-1.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 text-xs font-bold font-mono shrink-0">
                      DD/MM/YYYY
                    </span>
                  </div>

                  <div
                    onClick={() => {
                      updateSettings({ autoProcessRecurring: !settings.autoProcessRecurring });
                      showToast(
                        settings.autoProcessRecurring
                          ? 'Automatic recurring execution disabled'
                          : 'Automatic recurring execution enabled',
                        'info'
                      );
                    }}
                    className="p-4 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer transition-colors"
                  >
                    <div>
                      <span className="font-bold text-slate-900 dark:text-white block text-sm">
                        Auto-Process Due Recurring Transactions
                      </span>
                      <span className="text-xs text-slate-400">
                        Automatically post scheduled SIPs and monthly bills when due date arrives
                      </span>
                    </div>
                    <span
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 shrink-0 ${
                        settings.autoProcessRecurring
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                      }`}
                    >
                      {settings.autoProcessRecurring ? (
                        <>
                          <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                          <span>Enabled</span>
                        </>
                      ) : (
                        <span>Disabled</span>
                      )}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* ----------------------------------------------------- */}
            {/* SCREEN: Audit & Ledger Maintenance                    */}
            {/* ----------------------------------------------------- */}
            {selectedSection === 'maintenance' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                    Audit & Ledger Maintenance
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Recompute passbook balances or erase FinSync Ji’s local app data.
                  </p>
                </div>

                <div className="space-y-3">
                  {/* Force Recalculate */}
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
                    <div>
                      <span className="font-semibold text-slate-900 dark:text-white block text-sm">
                        Recalculate Balances & Purge Abandoned Transactions
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        Recomputes every account, holding, debt & loan balance from source while detecting and purging abandoned transactions from deleted loans, holdings, or accounts.
                      </span>
                    </div>
                    <button
                      onClick={recalculateAllBalances}
                      className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white text-xs font-semibold hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors shrink-0 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Recalculate Balances</span>
                    </button>
                  </div>

                  {canResetAndroidApp() && <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 p-4 rounded-2xl bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/40">
                    <div>
                      <span className="font-semibold text-amber-900 dark:text-amber-200 block text-sm flex items-center gap-1.5">
                        <Trash2 className="w-4 h-4 text-amber-600" />
                        <span>Erase local app data</span>
                      </span>
                      <span className="text-xs text-amber-700/80 dark:text-amber-300/70">
                        Erases app data and sign-in on this device, including unsynchronized changes. Shared online groups and Google Drive backups are kept.
                      </span>
                    </div>
                    <button
                      onClick={() => setIsResetConfirmationOpen(true)}
                      className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 text-white text-xs font-semibold hover:bg-amber-500 transition-colors shrink-0 shadow-xs cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Reset to Zero</span>
                    </button>
                  </div>}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Crisp Compact Footer Bar with safe area padding */}
        {selectedSection === 'profile' ? (
          <div className="flex items-center justify-between gap-3 keyboard-form-actions modal-bottom-actions px-4 py-3 text-xs">
            <button
              type="button"
              onClick={() => setSelectedSection(null)}
              className="px-5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs sm:text-sm font-bold transition-colors cursor-pointer"
            >
              Back to Settings
            </button>

            <button
              type="submit" form={keyboardFormId}
              className="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold shadow-md shadow-emerald-600/30 transition-all cursor-pointer active:scale-95"
            >
              <Check className="w-4 h-4" />
              <span>Save Profile Changes</span>
            </button>
          </div>
        ) : (
          <footer className="border-t border-slate-200/80 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-4 sm:px-8 pt-3 pb-8 sm:pb-4 flex items-center justify-between shrink-0 shadow-lg z-20 modal-bottom-actions">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {selectedSection ? getSectionTitle(selectedSection) : 'FinSync Configuration & Preferences'}
          </span>
          <button
            type="button"
            onClick={handleClose}
            className="px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-bold cursor-pointer transition-colors shadow-2xs active:scale-95"
          >
            Close
          </button>
        </footer>
        )}
      </div>

      {/* AccountModal for Bank & Credit Card Creation/Editing */}
      <AccountModal
        isOpen={isSettingsModalOpen && isAccountModalOpen}
        initialAccount={editingAccount}
        onClose={() => {
          setIsAccountModalOpen(false);
          setEditingAccount(null);
        }}
      />

      <AccountCreationFlow
        isOpen={isSettingsModalOpen && isAccountCreationFlowOpen}
        onClose={() => setIsAccountCreationFlowOpen(false)}
      />

      {/* Safe Account Deletion Confirmation Dialog */}
      {isSettingsModalOpen && accountToDelete && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 animate-in fade-in">
          <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>

            <div className="text-center">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Delete "{accountToDelete.name}"?
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                This is a critical bank account with a current balance of <strong className="text-slate-700 dark:text-slate-300">{formatINR(accountToDelete.balance)}</strong>. Deleting it will remove linked passbook transactions.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAccountToDelete(null)}
                className="py-2.5 px-4 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  deleteAccount(accountToDelete.id);
                  setAccountToDelete(null);
                }}
                className="py-2.5 px-4 rounded-xl text-xs font-bold text-white bg-rose-600 hover:bg-rose-500 shadow-md shadow-rose-600/20 transition-all cursor-pointer"
              >
                Yes, Delete Account
              </button>
            </div>
          </div>
        </div>
      )}

      {isSettingsModalOpen && isResetConfirmationOpen && (
        <ResetConfirmationDialog settings={settings} onCancel={() => setIsResetConfirmationOpen(false)} />
      )}

      {/* Image Cropper Modal for Settings Profile Section */}
      <ImageCropPreviewModal
        isOpen={isSettingsModalOpen && isSettingsCropModalOpen}
        imageSrc={settingsCropImageSrc}
        title="Crop & Adjust Profile Picture"
        onClose={() => setIsSettingsCropModalOpen(false)}
        onCropComplete={(croppedUrl) => {
          setProfileAvatar(croppedUrl);
          showToast('Profile photo adjusted and ready to save!', 'success');
        }}
      />

      {/* Account Sequence Reordering Fullscreen Screen */}
      {isSettingsModalOpen && isReorderModalOpen && createPortal(
        <div className="fixed inset-0 z-[280] bg-slate-50 dark:bg-slate-950 flex flex-col h-full w-full overflow-hidden isolate animate-in slide-in-from-bottom duration-200 overscroll-contain font-sans">
          <header className="sticky top-0 z-20 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 px-4 sm:px-8 py-3.5 pt-safe flex items-center justify-between gap-4 shrink-0">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setIsReorderModalOpen(false)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
                title="Back to Settings"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Settings</span>
              </button>
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white leading-tight">
                  Customize Account Sequence
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Arrange the order in which bank accounts appear across the app
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsReorderModalOpen(false)}
              className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
              title="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </header>

          <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6 max-w-2xl mx-auto w-full space-y-3 pb-safe pb-28">
            {reorderList.map((acc, index) => (
              <div
                key={acc.id}
                className="flex items-center justify-between p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs"
              >
                <div className="flex items-center gap-3 min-w-0 pr-3">
                  <span className="w-6 text-center text-xs font-bold text-slate-400 shrink-0 tabular-nums">
                    #{index + 1}
                  </span>
                  <AccountAvatar account={acc} size="md" className="shrink-0 rounded-xl" />
                  <div className="min-w-0">
                    <span className="text-sm font-bold text-slate-900 dark:text-white truncate block">
                      {acc.name}
                    </span>
                    <span className="text-xs text-slate-400 capitalize">
                      {acc.type} · {formatINR(acc.balance)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={index === 0}
                    onClick={() => handleMoveUp(index)}
                    className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                    title="Move Up"
                  >
                    <ArrowUp className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={index === reorderList.length - 1}
                    onClick={() => handleMoveDown(index)}
                    className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                    title="Move Down"
                  >
                    <ArrowDown className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="sticky bottom-0 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 px-4 sm:px-8 py-3.5 pb-safe flex items-center justify-end gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setIsReorderModalOpen(false)}
              className="px-4 py-2.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveReorder}
              className="flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-md shadow-emerald-600/20 active:scale-95 transition-all cursor-pointer"
            >
              <Check className="w-4 h-4" />
              <span>Save Sequence</span>
            </button>
          </div>
        </div>,
        document.body
      )}

      <DeleteAccountModal
        isOpen={isDeleteAccountOpen}
        onClose={() => setIsDeleteAccountOpen(false)}
      />
    </>
  );
};
